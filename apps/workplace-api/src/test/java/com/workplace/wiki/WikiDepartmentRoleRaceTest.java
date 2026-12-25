package com.workplace.wiki;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.PROJECT;
import static com.workplace.jooq.Tables.PROJECT_MEMBER_GROUP;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_GROUP;
import static com.workplace.jooq.Tables.USER_GROUP_MEMBER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static com.workplace.jooq.Tables.WIKI_PAGE;
import static com.workplace.jooq.Tables.WIKI_PAGE_SHARE;
import static com.workplace.jooq.Tables.WIKI_SPACE;
import static com.workplace.jooq.Tables.WIKI_SPACE_MEMBER_GROUP;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.global.tenant.TenantContext;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.repository.ProjectMemberRepository;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.ProjectDepartmentFixtures;
import com.workplace.support.RowLockWaits;
import com.workplace.support.TestFixtures;
import com.workplace.wiki.dto.CreateHtmlPageRequest;
import com.workplace.wiki.dto.CreatePageRequest;
import com.workplace.wiki.dto.MovePageRequest;
import com.workplace.wiki.dto.WikiPageDetail;
import com.workplace.wiki.dto.WikiPageShareRequest;
import com.workplace.wiki.exception.WikiForbiddenException;
import com.workplace.wiki.exception.WikiSpaceNotFoundException;
import com.workplace.wiki.repository.WikiSpaceMemberGroupRepository;
import com.workplace.wiki.repository.WikiSpaceRepository;
import com.workplace.wiki.service.ProjectNoteSpaceService;
import com.workplace.wiki.service.WikiHtmlPageService;
import com.workplace.wiki.service.WikiPageService;
import com.workplace.wiki.service.WikiShareService;
import com.workplace.wiki.service.WikiSpaceMemberGroupService;
import com.workplace.wiki.service.WikiSpaceService;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.atomic.AtomicBoolean;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * 조직도 부서로 받은 편집 권한을 잃는 순간과 겹친 만들기·옮기기·삭제·공유 저장·해제는 그 커밋을 기다린 뒤 바뀐 권한으로 판정한다(WP-3489).
 *
 * <p>부서 행 변경을 트랜잭션을 연 채(커밋 전) 멈춰 두고 그 부서로만 편집자인 사람의 요청을 보내, 요청이 부서 행 잠금을 기다리게 만들어 결정적으로 재현한다. 잠금
 * 순서(부서 행 group_id 순 → 사람 행)도 프로젝트 멤버 맞추기와 함께 확인한다.
 */
class WikiDepartmentRoleRaceTest extends IntegrationTestBase {

  /** 스페이스의 부서 행 하나를 고르는 select — 뒤에 잠금 절을 붙인다. */
  private static final String DEPARTMENT_ROW =
      "select 1 from wiki_space_member_group where space_id = ? and group_id = ?";

  @Autowired WikiSpaceService spaceService;
  @Autowired WikiSpaceMemberGroupService groupService;
  @Autowired WikiSpaceMemberGroupRepository spaceGroups;
  @Autowired WikiSpaceRepository spaceRepository;
  @Autowired WikiPageService pageService;
  @Autowired WikiHtmlPageService htmlPageService;
  @Autowired WikiShareService shareService;
  @Autowired ProjectService projectService;
  @Autowired ProjectMemberRepository projectMembers;
  @Autowired ProjectNoteSpaceService noteSpaces;

  private final List<Long> users = new ArrayList<>();
  private final List<Long> spaces = new ArrayList<>();
  private final List<Long> departments = new ArrayList<>();
  private final List<Long> projects = new ArrayList<>();

  private long owner;

  /** 부서(EDITOR)로만 스페이스에 들어온 사람 — 겹친 요청을 보낸다. */
  private long deptEditor;

  private long spaceId;
  private long groupId;
  private long pageId;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    owner = user();
    deptEditor = user();
    spaceId = spaceService.createTeamSpace(owner, "부서경합-" + UUID.randomUUID()).id();
    spaces.add(spaceId);
    groupId = department("편집부서");
    callInTenant(
        1L,
        () -> {
          ProjectDepartmentFixtures.addToDepartment(baseDsl, groupId, deptEditor);
          return null;
        });
    groupService.add(owner, spaceId, groupId, "EDITOR");
    pageId = pageService.create(owner, spaceId, new CreatePageRequest(null, "원래 노트")).id();
  }

  @AfterEach
  void cleanup() {
    cleanupInTenant(
        1L,
        () -> {
          baseDsl.deleteFrom(PROJECT).where(PROJECT.ID.in(projects)).execute();
          // 프로젝트 생성이 만든 노트 공간도 함께 지운다.
          baseDsl
              .deleteFrom(WIKI_SPACE)
              .where(WIKI_SPACE.ID.in(spaces).or(WIKI_SPACE.OWNER_ID.in(users)))
              .execute();
          baseDsl
              .deleteFrom(USER_GROUP_MEMBER)
              .where(USER_GROUP_MEMBER.GROUP_ID.in(departments))
              .execute();
          baseDsl.deleteFrom(USER_GROUP).where(USER_GROUP.ID.in(departments)).execute();
          baseDsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.in(users)).execute();
        });
    baseDsl.deleteFrom(USER_ROLE).where(USER_ROLE.USER_ID.in(users)).execute();
    baseDsl.deleteFrom(USER).where(USER.ID.in(users)).execute();
    TenantContext.clear();
  }

  @Test
  void 부서가_빠지는_커밋과_겹친_노트_만들기는_거절되고_노트가_생기지_않는다() throws Exception {
    Object result = race(this::removeDepartment, this::createAsDeptEditor);

    assertThat(result).isInstanceOf(WikiSpaceNotFoundException.class);
    assertThat(pageCount()).isEqualTo(1);
  }

  @Test
  void 부서가_보기로_내려가는_커밋과_겹친_노트_만들기는_거절된다() throws Exception {
    Object result =
        race(
            () -> groupService.changeRole(owner, spaceId, groupId, "VIEWER"),
            this::createAsDeptEditor);

    assertThat(result).isInstanceOf(WikiForbiddenException.class);
    assertThat(pageCount()).isEqualTo(1);
  }

  @Test
  void 직접_보기_멤버가_부서_편집_권한을_잃으면_겹친_만들기는_403_이다() throws Exception {
    spaceService.addMember(owner, spaceId, deptEditor, "VIEWER");

    Object result = race(this::removeDepartment, this::createAsDeptEditor);

    // 직접 보기 멤버로는 남으므로 404 가 아니라 403 이다.
    assertThat(result).isInstanceOf(WikiForbiddenException.class);
    assertThat(pageCount()).isEqualTo(1);
  }

  @Test
  void 부서_변경이_롤백되면_겹친_만들기가_된다() throws Exception {
    Object result =
        RowLockWaits.raceRollingBack(
            txManager, 1L, this::removeDepartment, this::createAsDeptEditor);

    assertThat(result).isInstanceOf(WikiPageDetail.class);
    assertThat(pageCount()).isEqualTo(2);
  }

  @Test
  void HTML_문서_만들기도_부서가_빠지는_커밋을_기다린다() throws Exception {
    Object result =
        race(
            this::removeDepartment,
            () ->
                htmlPageService.create(
                    deptEditor, spaceId, new CreateHtmlPageRequest(null, "새 문서", "<p>본문</p>")));

    assertThat(result).isInstanceOf(WikiSpaceNotFoundException.class);
    assertThat(pageCount()).isEqualTo(1);
  }

  @Test
  void 부서로만_편집자인_사람의_공유_저장도_부서가_빠지는_커밋을_기다린다() throws Exception {
    Object result = race(this::removeDepartment, () -> shareAs(deptEditor));

    assertThat(result).isInstanceOf(WikiSpaceNotFoundException.class);
    assertThat(shareCount()).isZero();
  }

  @Test
  void 멤버_맞추기와_겹친_만들기는_부서_행을_먼저_기다리고_사람_행은_쥐지_않는다() throws Exception {
    long editor = user();
    spaceService.addMember(owner, spaceId, editor, "EDITOR");

    // 맞추기(부서 행 → 사람 행)를 흉내 내 부서 행을 쥔다 — 만들기가 사람 행을 먼저 쥐면 서로 기다린다.
    Object result =
        raceLeavingFree(
            () -> spaceGroups.lockForUpdate(spaceId),
            () -> pageService.create(editor, spaceId, new CreatePageRequest(null, "새 노트")),
            "select 1 from wiki_space_member where space_id = ? and user_id = ? for update nowait",
            spaceId,
            editor);

    assertThat(result).isInstanceOf(WikiPageDetail.class);
  }

  @Test
  void 프로젝트_멤버_맞추기는_부서_행을_id_순으로_먼저_잠근다() throws Exception {
    long projectId = project();
    long noteSpaceId = noteSpaceOf(projectId);
    long smaller = department("앞부서");
    long larger = department("뒷부서");
    // id 가 큰 부서를 먼저 넣는다 — 잠금 순서를 정하지 않으면 저장 순서(큰 것 먼저)로 지워 순서가 드러난다.
    attachAndSync(projectId, larger);
    attachAndSync(projectId, smaller);
    callInTenant(
        1L,
        () ->
            baseDsl
                .deleteFrom(PROJECT_MEMBER_GROUP)
                .where(PROJECT_MEMBER_GROUP.PROJECT_ID.eq(projectId))
                .execute());

    Object result =
        raceLeavingFree(
            () ->
                baseDsl
                    .selectOne()
                    .from(WIKI_SPACE_MEMBER_GROUP)
                    .where(WIKI_SPACE_MEMBER_GROUP.GROUP_ID.eq(smaller))
                    .forShare()
                    .execute(),
            () -> reconcile(projectId),
            DEPARTMENT_ROW + " for share nowait",
            noteSpaceId,
            larger);

    assertThat(result).isEqualTo("맞춤");
    assertThat(callInTenant(1L, () -> spaceGroups.findRoles(noteSpaceId))).isEmpty();
  }

  @Test
  void 프로젝트_멤버_맞추기는_공간_행을_부서_행보다_먼저_기다린다() throws Exception {
    long projectId = project();
    long noteSpaceId = noteSpaceOf(projectId);
    long before = department("있던부서");
    attachAndSync(projectId, before);
    // 새 부서 행의 INSERT 는 FK 로 공간 행을 잠근다 — 공간 행을 먼저 잡지 않으면 부서 행을 쥔 채 기다리게 된다.
    long added = department("새부서");
    callInTenant(
        1L,
        () -> {
          ProjectDepartmentFixtures.attachDepartment(baseDsl, projectId, added, "MEMBER");
          return null;
        });

    // 공간 삭제(공간 행 → CASCADE 로 부서 행)를 흉내 내 공간 행을 쥔다.
    Object result =
        raceLeavingFree(
            () -> spaceRepository.lockForDelete(noteSpaceId),
            () -> reconcile(projectId),
            DEPARTMENT_ROW + " for update nowait",
            noteSpaceId,
            before);

    assertThat(result).isEqualTo("맞춤");
    assertThat(callInTenant(1L, () -> spaceGroups.findRoles(noteSpaceId)))
        .containsOnlyKeys(before, added);
  }

  @Test
  void 부서가_빠지는_커밋과_겹친_옮기기는_거절된다() throws Exception {
    long parentId = otherPage();

    Object result = race(this::removeDepartment, () -> moveAsDeptEditor(parentId));

    assertThat(result).isInstanceOf(WikiSpaceNotFoundException.class);
    assertThat(parentOfPage()).isNull();
  }

  @Test
  void 부서가_빠지는_커밋과_겹친_삭제는_거절된다() throws Exception {
    Object result = race(this::removeDepartment, this::deleteAsDeptEditor);

    assertThat(result).isInstanceOf(WikiSpaceNotFoundException.class);
    assertThat(pageCount()).isEqualTo(1);
  }

  @ParameterizedTest(name = "삭제={0}")
  @ValueSource(booleans = {false, true})
  void 부서가_보기로_내려가는_커밋과_겹친_옮기기와_삭제는_거절된다(boolean delete) throws Exception {
    long parentId = otherPage();

    Object result =
        race(
            () -> groupService.changeRole(owner, spaceId, groupId, "VIEWER"),
            () -> delete ? deleteAsDeptEditor() : moveAsDeptEditor(parentId));

    assertThat(result).isInstanceOf(WikiForbiddenException.class);
    assertThat(pageCount()).isEqualTo(2);
    assertThat(parentOfPage()).isNull();
  }

  /** 프로젝트 노트 공간에서 겹쳐 보내는 요청. */
  enum Request {
    만들기,
    옮기기,
    삭제
  }

  @ParameterizedTest(name = "{0}")
  @EnumSource(Request.class)
  void 부서로만_편집자인_사람을_프로젝트에_직접_보기로_더하는_커밋과_겹친_요청은_거절된다(Request request) throws Exception {
    long projectId = project();
    long noteSpaceId = noteSpaceOf(projectId);
    attachAndSync(projectId, groupId);
    long noteId =
        pageService.create(owner, noteSpaceId, new CreatePageRequest(null, "프로젝트 노트")).id();
    long parentId =
        pageService.create(owner, noteSpaceId, new CreatePageRequest(null, "새 부모")).id();
    int before = pageCount(noteSpaceId);
    addProjectViewer(projectId, deptEditor);

    // 새로 넣는 직접 행은 커밋 전에 보이지 않는다 — 맞추기가 부서 행을 잠가야 겹친 요청이 기다린다.
    Object result =
        race(
            () -> reconcile(projectId),
            () ->
                switch (request) {
                  case 만들기 ->
                      pageService.create(
                          deptEditor, noteSpaceId, new CreatePageRequest(null, "새 노트"));
                  case 옮기기 -> {
                    pageService.move(deptEditor, noteId, new MovePageRequest(parentId, 0));
                    yield "옮김";
                  }
                  case 삭제 -> {
                    pageService.delete(deptEditor, noteId);
                    yield "삭제됨";
                  }
                });

    assertThat(result).isInstanceOf(WikiForbiddenException.class);
    assertThat(pageCount(noteSpaceId)).isEqualTo(before);
    assertThat(parentOf(noteId)).isNull();
  }

  @Test
  void 부서가_빠지는_커밋과_겹친_남의_공유_해제는_거절되고_공유가_남는다() throws Exception {
    shareAs(owner);

    Object result = race(this::removeDepartment, () -> revokeShare(deptEditor));

    assertThat(result).isInstanceOf(WikiSpaceNotFoundException.class);
    assertThat(shareCount()).isEqualTo(1);
  }

  @Test
  void 직접_편집자의_강등_커밋과_겹친_남의_공유_해제는_거절되고_공유가_남는다() throws Exception {
    long editor = user();
    spaceService.addMember(owner, spaceId, editor, "EDITOR");
    shareAs(owner);

    Object result =
        race(
            () -> spaceService.changeRole(owner, spaceId, editor, "VIEWER"),
            () -> revokeShare(editor));

    assertThat(result).isInstanceOf(WikiForbiddenException.class);
    assertThat(shareCount()).isEqualTo(1);
  }

  @Test
  void 강등이_롤백되면_겹친_공유_해제가_된다() throws Exception {
    shareAs(owner);

    Object result =
        RowLockWaits.raceRollingBack(
            txManager, 1L, this::removeDepartment, () -> revokeShare(deptEditor));

    assertThat(result).isEqualTo("해제됨");
    assertThat(shareCount()).isZero();
  }

  /** 대상 노트를 워크스페이스에 공유한다 — 소유자가 만든 공유는 다른 사람의 강등이 정리하지 않는다. */
  private Object shareAs(long callerId) {
    return shareService.save(
        callerId,
        pageId,
        new WikiPageShareRequest("WORKSPACE", "VIEW", false, null, null, null, null));
  }

  private Object revokeShare(long callerId) {
    shareService.revoke(callerId, pageId);
    return "해제됨";
  }

  /** 대상 노트의 공유 수. */
  private int shareCount() {
    return callInTenant(
        1L, () -> baseDsl.fetchCount(WIKI_PAGE_SHARE, WIKI_PAGE_SHARE.PAGE_ID.eq(pageId)));
  }

  /** 프로젝트에 직접 보기 전용 멤버를 더한다 — 노트 공간에는 아직 반영하지 않는다. */
  private void addProjectViewer(long projectId, long userId) {
    callInTenant(
        1L,
        () -> {
          projectMembers.insert(projectId, userId, "VIEWER");
          return null;
        });
  }

  /** 최상위의 다른 노트 — 옮기기의 새 부모. */
  private long otherPage() {
    return pageService.create(owner, spaceId, new CreatePageRequest(null, "다른 노트")).id();
  }

  private Object moveAsDeptEditor(long parentId) {
    pageService.move(deptEditor, pageId, new MovePageRequest(parentId, 0));
    return "옮김";
  }

  private Object deleteAsDeptEditor() {
    pageService.delete(deptEditor, pageId);
    return "삭제됨";
  }

  /** 대상 노트의 지금 부모 — 최상위면 null. */
  private Long parentOfPage() {
    return parentOf(pageId);
  }

  private Long parentOf(long id) {
    return callInTenant(
        1L,
        () ->
            baseDsl
                .select(WIKI_PAGE.PARENT_ID)
                .from(WIKI_PAGE)
                .where(WIKI_PAGE.ID.eq(id))
                .fetchSingle(WIKI_PAGE.PARENT_ID));
  }

  /** 경합의 앞쪽 — 소유자가 멤버 부서를 뺀다. */
  private void removeDepartment() {
    groupService.remove(owner, spaceId, groupId);
  }

  private Object createAsDeptEditor() {
    return pageService.create(deptEditor, spaceId, new CreatePageRequest(null, "새 노트"));
  }

  /** 프로젝트에 부서를 멤버로 두고 노트 공간에 반영한다. */
  private void attachAndSync(long projectId, long department) {
    callInTenant(
        1L,
        () -> {
          ProjectDepartmentFixtures.attachDepartment(baseDsl, projectId, department, "MEMBER");
          return null;
        });
    noteSpaces.reconcile(projectId, owner);
  }

  /** 팀 프로젝트 하나 — 노트 공간이 함께 생긴다. */
  private long project() {
    long id =
        projectService
            .create(
                owner,
                new CreateProjectRequest(uniqueProjectKey("D"), "부서맞춤-" + UUID.randomUUID(), null))
            .id();
    projects.add(id);
    return id;
  }

  private long noteSpaceOf(long projectId) {
    return callInTenant(1L, () -> spaceRepository.findIdByLinkedProject(projectId).orElseThrow());
  }

  /** 프로젝트 멤버를 노트 공간에 맞춘다. */
  private Object reconcile(long projectId) {
    noteSpaces.reconcile(projectId, owner);
    return "맞춤";
  }

  /**
   * first 의 잠금을 second 가 기다리는 동안 freeRow(NOWAIT 로 잠그는 select)를 second 가 쥐고 있지 않은지 확인하고, second 의
   * 결과를 돌려준다 — 잠금 순서를 확인하는 테스트용.
   */
  private Object raceLeavingFree(
      Runnable first, Callable<Object> second, String freeRow, long... ids) throws Exception {
    AtomicBoolean free = new AtomicBoolean();
    Object result =
        RowLockWaits.race(
            txManager,
            1L,
            first,
            second,
            baseDsl,
            pid -> {
              if (!RowLockWaits.isBlocked(pid)) return false;
              free.set(RowLockWaits.canLock(freeRow, ids));
              return true;
            },
            "잠금을 기다리지 않고 끝났다");
    assertThat(free).isTrue();
    return result;
  }

  private int pageCount() {
    return pageCount(spaceId);
  }

  private int pageCount(long space) {
    return callInTenant(1L, () -> baseDsl.fetchCount(WIKI_PAGE, WIKI_PAGE.SPACE_ID.eq(space)));
  }

  private long department(String name) {
    long id = callInTenant(1L, () -> ProjectDepartmentFixtures.department(baseDsl, name, null));
    departments.add(id);
    return id;
  }

  /** USER 역할과 테넌트#1 멤버십을 가진 사람 한 명. */
  private long user() {
    long id = TestFixtures.createHuman(baseDsl);
    grantUserRole(id);
    withMembership(id);
    users.add(id);
    return id;
  }

  private Object race(Runnable first, Callable<Object> second) throws Exception {
    return RowLockWaits.race(txManager, 1L, first, second);
  }
}
