package com.workplace.wiki;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_GROUP;
import static com.workplace.jooq.Tables.USER_GROUP_MEMBER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static com.workplace.jooq.Tables.WIKI_PAGE;
import static com.workplace.jooq.Tables.WIKI_PAGE_ATTACHMENT;
import static com.workplace.jooq.Tables.WIKI_PAGE_SHARE;
import static com.workplace.jooq.Tables.WIKI_SPACE;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.file.storage.FileStore;
import com.workplace.global.org.Departments;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.ProjectDepartmentFixtures;
import com.workplace.support.RowLockWaits;
import com.workplace.support.TestFixtures;
import com.workplace.user.dto.UpdateUserGroupRequest;
import com.workplace.user.service.UserGroupService;
import com.workplace.wiki.dto.CreatePageRequest;
import com.workplace.wiki.dto.SavePageRequest;
import com.workplace.wiki.dto.WikiPageDetail;
import com.workplace.wiki.dto.WikiPageShareRequest;
import com.workplace.wiki.dto.WikiShareResolvedResponse;
import com.workplace.wiki.exception.WikiForbiddenException;
import com.workplace.wiki.exception.WikiPageNotFoundException;
import com.workplace.wiki.exception.WikiShareForbiddenException;
import com.workplace.wiki.exception.WikiSpaceNotFoundException;
import com.workplace.wiki.repository.WikiShareRepository;
import com.workplace.wiki.repository.WikiShareRepository.PolicyLock;
import com.workplace.wiki.service.WikiAttachmentService;
import com.workplace.wiki.service.WikiPageService;
import com.workplace.wiki.service.WikiShareLinkService;
import com.workplace.wiki.service.WikiShareService;
import com.workplace.wiki.service.WikiSpaceMemberGroupService;
import com.workplace.wiki.service.WikiSpaceService;
import java.nio.charset.StandardCharsets;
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
import org.springframework.mock.web.MockMultipartFile;

/**
 * 조직도에서 부서를 떠나는 변경이나 공유 해제·재발급·강등·지정 변경과 겹친 노트 저장은 그 커밋을 기다린 뒤 바뀐 권한으로 판정한다(WP-3525).
 *
 * <p>스페이스에는 최상위 부서 A 만 편집자로 두고, 사람은 A 의 손자 부서 C 에만 속한다(A - B - C). 앞선 변경을 트랜잭션을 연 채(커밋 전) 멈춰 두고 저장을
 * 보내 결정적으로 재현한다.
 */
class WikiSaveDepartmentShareRaceTest extends IntegrationTestBase {

  @Autowired UserGroupService userGroups;
  @Autowired WikiSpaceService spaceService;
  @Autowired WikiSpaceMemberGroupService groupService;
  @Autowired WikiPageService pageService;
  @Autowired WikiShareService shareService;
  @Autowired WikiShareLinkService linkService;
  @Autowired WikiShareRepository shares;
  @Autowired WikiAttachmentService attachmentService;
  @Autowired FileStore fileStore;

  private final List<Long> users = new ArrayList<>();
  private final List<Long> departments = new ArrayList<>();

  /** 스페이스 소유자이자 조직도·공유를 바꾸는 관리자. */
  private long owner;

  /** 부서 C 의 구성원으로만 스페이스 편집자인 사람. */
  private long deptEditor;

  /** 스페이스 멤버가 아닌 사람 — 공유 링크로만 편집한다. */
  private long guest;

  private long spaceId;
  private long pageId;
  private long deptA;
  private long deptB;
  private long deptC;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    owner = user();
    TestFixtures.grantRole(baseDsl, owner, "ADMIN");
    deptEditor = user();
    guest = user();
    deptA = department("상위부서", null);
    deptB = department("중간부서", deptA);
    deptC = department("소속부서", deptB);
    join(deptC, deptEditor);
    spaceId = spaceService.createTeamSpace(owner, "저장경합-" + UUID.randomUUID()).id();
    groupService.add(owner, spaceId, deptA, "EDITOR");
    pageId = pageService.create(owner, spaceId, new CreatePageRequest(null, "원래 노트")).id();
  }

  @AfterEach
  void cleanup() {
    cleanupInTenant(
        1L,
        () -> {
          baseDsl.deleteFrom(WIKI_SPACE).where(WIKI_SPACE.OWNER_ID.in(users)).execute();
          baseDsl
              .deleteFrom(USER_GROUP_MEMBER)
              .where(USER_GROUP_MEMBER.GROUP_ID.in(departments))
              .execute();
          baseDsl.deleteFrom(USER_GROUP).where(USER_GROUP.ID.in(departments)).execute();
          TestFixtures.deleteUploadedFiles(baseDsl, fileStore, users);
          baseDsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.in(users)).execute();
        });
    baseDsl.deleteFrom(USER_ROLE).where(USER_ROLE.USER_ID.in(users)).execute();
    baseDsl.deleteFrom(USER).where(USER.ID.in(users)).execute();
    TenantContext.clear();
  }

  /** 편집 권한(상위 부서 A)을 잃게 하는 조직도 변경. */
  enum Leave {
    구성원_빼기,
    다른_부서_밑으로_옮기기,
    최상위로_옮기기,
    상위_부서_옮기기,
    부서_삭제
  }

  /** 공유 편집자의 편집 권한을 없애는 공유 변경. */
  enum ShareChange {
    해제(WikiPageNotFoundException.class),
    재발급(WikiPageNotFoundException.class),
    보기로_강등(WikiForbiddenException.class),
    지정에서_빼기(WikiShareForbiddenException.class);

    private final Class<? extends RuntimeException> rejection;

    ShareChange(Class<? extends RuntimeException> rejection) {
      this.rejection = rejection;
    }
  }

  @ParameterizedTest(name = "{0}")
  @EnumSource(Leave.class)
  void 부서를_떠나는_커밋과_겹친_저장은_거절되고_노트는_그대로다(Leave leave) throws Exception {
    long other = department("다른부서", null);

    Object result = race(() -> leave(leave, other), () -> rename(deptEditor, null));

    assertThat(result).isInstanceOf(WikiSpaceNotFoundException.class);
    assertThat(title(pageId)).isEqualTo("원래 노트");
  }

  @Test
  void 구성원_빼기와_겹친_첨부_올리기는_거절된다() throws Exception {
    MockMultipartFile file =
        new MockMultipartFile(
            "file", "메모.txt", "text/plain", "메모".getBytes(StandardCharsets.UTF_8));

    Object result =
        race(
            this::removeFromDepartment,
            () -> attachmentService.upload(deptEditor, pageId, file, null));

    assertThat(result).isInstanceOf(WikiSpaceNotFoundException.class);
    assertThat(
            callInTenant(
                1L,
                () ->
                    baseDsl.fetchCount(
                        WIKI_PAGE_ATTACHMENT, WIKI_PAGE_ATTACHMENT.PAGE_ID.eq(pageId))))
        .isZero();
  }

  @Test
  void 구성원_빼기가_롤백되면_겹친_저장이_된다() throws Exception {
    Object result =
        RowLockWaits.raceRollingBack(
            txManager, 1L, this::removeFromDepartment, () -> rename(deptEditor, null));

    assertThat(result).isInstanceOf(WikiPageDetail.class);
    assertThat(title(pageId)).isEqualTo("새 제목");
  }

  @Test
  void 직접_멤버이기도_하면_부서에서_빠져도_겹친_저장이_된다() throws Exception {
    spaceService.addMember(owner, spaceId, deptEditor, "EDITOR");

    Object result = race(this::removeFromDepartment, () -> rename(deptEditor, null));

    assertThat(result).isInstanceOf(WikiPageDetail.class);
    assertThat(title(pageId)).isEqualTo("새 제목");
  }

  @ParameterizedTest(name = "{0}")
  @EnumSource(ShareChange.class)
  void 공유_변경과_겹친_공유_편집자의_저장은_거절된다(ShareChange change) throws Exception {
    long listed = user();
    String token =
        change == ShareChange.지정에서_빼기
            ? share(pageId, "PEOPLE", "EDIT", false, List.of(guest, listed), null)
            : workspaceShare("EDIT");

    Object result = race(() -> change(change, listed), () -> rename(guest, token));

    assertThat(result).isInstanceOf(change.rejection);
    assertThat(title(pageId)).isEqualTo("원래 노트");
  }

  @Test
  void 부서_대상_공유의_부서에서_빠지면_겹친_저장은_거절된다() throws Exception {
    long guests = department("공유대상부서", null);
    join(guests, guest);
    String token = share(pageId, "PEOPLE", "EDIT", false, List.of(), List.of(guests));

    Object result =
        race(
            () -> userGroups.removeMember(owner, guests, "MEMBER", guest),
            () -> rename(guest, token));

    assertThat(result).isInstanceOf(WikiShareForbiddenException.class);
    assertThat(title(pageId)).isEqualTo("원래 노트");
  }

  @Test
  void 공유_해제가_롤백되면_겹친_공유_저장이_된다() throws Exception {
    String token = workspaceShare("EDIT");

    Object result =
        RowLockWaits.raceRollingBack(
            txManager, 1L, () -> shareService.revoke(owner, pageId), () -> rename(guest, token));

    assertThat(result).isInstanceOf(WikiPageDetail.class);
    assertThat(title(pageId)).isEqualTo("새 제목");
  }

  @Test
  void 스페이스_편집자는_토큰의_공유가_해제돼도_저장한다() throws Exception {
    String token = workspaceShare("EDIT");

    Object result = race(() -> shareService.revoke(owner, pageId), () -> rename(deptEditor, token));

    assertThat(result).isInstanceOf(WikiPageDetail.class);
    assertThat(title(pageId)).isEqualTo("새 제목");
  }

  @ParameterizedTest(name = "조직도 변경={0}")
  @ValueSource(booleans = {true, false})
  void 저장이_먼저면_조직도_변경과_공유_해제가_기다렸다가_끝난다(boolean org) throws Exception {
    String token = org ? null : workspaceShare("EDIT");
    long saver = org ? deptEditor : guest;

    Object result =
        race(
            () -> rename(saver, token),
            () -> {
              revokeAccess(org);
              return "바뀜";
            });

    assertThat(result).isEqualTo("바뀜");
    assertThat(title(pageId)).isEqualTo("새 제목");
  }

  /** 조직도 락이 행 잠금보다 앞이어야 조직도 변경(배타 락 → 공간 행)과 교착하지 않는다. */
  @Test
  void 조직도_락을_기다리는_동안_공간_행도_노트_행도_쥐지_않는다() throws Exception {
    AtomicBoolean free = new AtomicBoolean();

    Object result =
        raceWhileBlocked(
            () -> Departments.lockTree(baseDsl, 1L),
            () -> rename(deptEditor, null),
            () ->
                free.set(
                    RowLockWaits.canLock(
                            "select 1 from wiki_space where id = ? for update nowait", spaceId)
                        && RowLockWaits.canLock(
                            "select 1 from wiki_page where id = ? for update nowait", pageId)));

    assertThat(free).isTrue();
    assertThat(result).isInstanceOf(WikiPageDetail.class);
  }

  /** 공유 행이 노트 행보다 앞이어야 옮기기·삭제(공유 행 → 노트 행)와 교착하지 않는다. */
  @Test
  void 공유_행을_기다리는_동안_노트_행을_쥐지_않는다() throws Exception {
    String token = workspaceShare("EDIT");
    AtomicBoolean free = new AtomicBoolean();

    Object result =
        raceWhileBlocked(
            () ->
                baseDsl
                    .select(WIKI_PAGE_SHARE.ID)
                    .from(WIKI_PAGE_SHARE)
                    .where(WIKI_PAGE_SHARE.PAGE_ID.eq(pageId))
                    .forUpdate()
                    .fetch(),
            () -> rename(guest, token),
            () ->
                free.set(
                    RowLockWaits.canLock(
                        "select 1 from wiki_page where id = ? for update nowait", pageId)));

    assertThat(free).isTrue();
    assertThat(result).isInstanceOf(WikiPageDetail.class);
  }

  /**
   * 저장은 공유 행을 쥔 채 기록·첨부를 넣으며 FK 검사로 테넌트 행을 잠그고, 외부 공유 끄기는 테넌트 행을 쥔 채 공유 행을 기다린다 — 저장이 테넌트 행에서 기다리면
   * 둘이 교착한다.
   */
  @Test
  void 외부_공유를_끄는_중이어도_수정_잠금은_기다리지_않는다() throws Exception {
    Object result =
        RowLockWaits.whileHolding(
            txManager,
            1L,
            () -> shares.isExternalShareEnabled(1L, PolicyLock.UPDATE),
            () -> pageService.setEditLock(owner, pageId, true, null));

    assertThat(result).isInstanceOf(WikiPageDetail.class);
  }

  @ParameterizedTest(name = "조직도 변경={0}")
  @ValueSource(booleans = {true, false})
  void 권한_없는_사람은_조직도_변경과_공유_변경을_기다리지_않고_거절된다(boolean org) throws Exception {
    long viewer = user();
    spaceService.addMember(owner, spaceId, viewer, "VIEWER");
    String token = org ? null : workspaceShare("VIEW");

    Object result =
        RowLockWaits.whileHolding(
            txManager, 1L, () -> revokeAccess(org), () -> rename(org ? viewer : guest, token));

    assertThat(result).isInstanceOf(WikiForbiddenException.class);
    assertThat(title(pageId)).isEqualTo("원래 노트");
  }

  @Test
  void 같은_공유로_다른_노트를_저장하는_사람끼리는_기다리지_않는다() throws Exception {
    long childId = pageService.create(owner, spaceId, new CreatePageRequest(pageId, "하위 노트")).id();
    String token = share(pageId, "WORKSPACE", "EDIT", true, null, null);
    long otherGuest = user();

    Object result =
        RowLockWaits.whileHolding(
            txManager, 1L, () -> rename(guest, token), () -> rename(otherGuest, childId, token));

    assertThat(result).isInstanceOf(WikiPageDetail.class);
    assertThat(title(childId)).isEqualTo("새 제목");
  }

  /** 저장은 공유 행을 커밋까지 쥔다 — 큰 파일을 올리는 동안 링크를 여는 사람이 화면을 못 받으면 안 된다. */
  @Test
  void 공유_편집자가_저장하는_동안에도_같은_링크가_바로_열리고_열람_수만_건너뛴다() throws Exception {
    String token = workspaceShare("EDIT");
    long visitor = user();

    Object result =
        RowLockWaits.whileHolding(
            txManager, 1L, () -> rename(guest, token), () -> linkService.resolve(visitor, token));

    assertThat(result).isInstanceOf(WikiShareResolvedResponse.class);
    assertThat(viewCount()).isZero();

    // 저장이 끝난 뒤에 연 것은 다시 센다.
    callInTenant(1L, () -> linkService.resolve(visitor, token));
    assertThat(viewCount()).isEqualTo(1);
  }

  private long viewCount() {
    return callInTenant(
        1L,
        () ->
            baseDsl
                .select(WIKI_PAGE_SHARE.VIEW_COUNT)
                .from(WIKI_PAGE_SHARE)
                .where(WIKI_PAGE_SHARE.PAGE_ID.eq(pageId))
                .fetchSingle(WIKI_PAGE_SHARE.VIEW_COUNT)
                .longValue());
  }

  /** 편집 권한을 거두는 변경 — 조직도에서 부서를 빼거나 공유를 해제한다. */
  private void revokeAccess(boolean org) {
    if (org) {
      removeFromDepartment();
    } else {
      shareService.revoke(owner, pageId);
    }
  }

  private void leave(Leave leave, long otherDepartment) {
    switch (leave) {
      case 구성원_빼기 -> removeFromDepartment();
      case 다른_부서_밑으로_옮기기 ->
          userGroups.update(
              owner,
              deptC,
              new UpdateUserGroupRequest(null, otherDepartment, null, null, null, null));
      case 최상위로_옮기기 -> moveToRoot(deptC);
      case 상위_부서_옮기기 -> moveToRoot(deptB);
      case 부서_삭제 -> userGroups.delete(owner, deptC, null);
    }
  }

  private void moveToRoot(long department) {
    userGroups.update(
        owner, department, new UpdateUserGroupRequest(null, null, true, null, null, null));
  }

  private void removeFromDepartment() {
    userGroups.removeMember(owner, deptC, "MEMBER", deptEditor);
  }

  private void change(ShareChange change, long listed) {
    switch (change) {
      case 해제 -> shareService.revoke(owner, pageId);
      case 재발급 -> shareService.regenerate(owner, pageId);
      case 보기로_강등 -> workspaceShare("VIEW");
      case 지정에서_빼기 -> share(pageId, "PEOPLE", "EDIT", false, List.of(listed), null);
    }
  }

  private String workspaceShare(String permission) {
    return share(pageId, "WORKSPACE", permission, false, null, null);
  }

  /** 소유자가 공유를 만들거나 바꾸고 토큰을 돌려준다. */
  private String share(
      long sharedPageId,
      String audience,
      String permission,
      boolean includeChildren,
      List<Long> userIds,
      List<Long> groupIds) {
    return shareService
        .save(
            owner,
            sharedPageId,
            new WikiPageShareRequest(
                audience, permission, includeChildren, userIds, groupIds, null, null))
        .token();
  }

  private WikiPageDetail rename(long callerId, String token) {
    return rename(callerId, pageId, token);
  }

  /** 제목만 저장 — 공유 토큰을 쓰는 저장 경로다. */
  private WikiPageDetail rename(long callerId, long targetId, String token) {
    return pageService.save(
        callerId, targetId, new SavePageRequest("새 제목", null, null, false), false, token);
  }

  private String title(long targetId) {
    return callInTenant(
        1L,
        () ->
            baseDsl
                .select(WIKI_PAGE.TITLE)
                .from(WIKI_PAGE)
                .where(WIKI_PAGE.ID.eq(targetId))
                .fetchSingle(WIKI_PAGE.TITLE));
  }

  private long department(String name, Long parentId) {
    long id = callInTenant(1L, () -> ProjectDepartmentFixtures.department(baseDsl, name, parentId));
    departments.add(id);
    return id;
  }

  private void join(long department, long userId) {
    callInTenant(
        1L,
        () -> {
          ProjectDepartmentFixtures.addToDepartment(baseDsl, department, userId);
          return null;
        });
  }

  /** USER 역할과 테넌트#1 멤버십을 가진 사람 한 명. */
  private long user() {
    long id = TestFixtures.createHuman(baseDsl);
    grantUserRole(id);
    withMembership(id);
    users.add(id);
    return id;
  }

  /** first 를 커밋 전에 멈추고 요청을 보내, 요청이 막힌 순간 {@code whileBlocked} 를 한 번 부른 뒤 놓는다. */
  private Object raceWhileBlocked(Runnable first, Callable<Object> request, Runnable whileBlocked)
      throws Exception {
    return RowLockWaits.raceWhileBlocked(txManager, 1L, first, request, baseDsl, whileBlocked);
  }

  private Object race(Runnable first, Callable<Object> second) throws Exception {
    return RowLockWaits.race(txManager, 1L, first, second);
  }
}
