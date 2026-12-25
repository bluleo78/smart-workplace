package com.workplace.wiki;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.PROJECT;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_GROUP;
import static com.workplace.jooq.Tables.USER_GROUP_MEMBER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static com.workplace.jooq.Tables.WIKI_HTML_EDIT_LOCK;
import static com.workplace.jooq.Tables.WIKI_PAGE;
import static com.workplace.jooq.Tables.WIKI_PAGE_ATTACHMENT;
import static com.workplace.jooq.Tables.WIKI_PAGE_SHARE;
import static com.workplace.jooq.Tables.WIKI_SPACE;
import static com.workplace.jooq.Tables.WIKI_SPACE_MEMBER;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.file.storage.FileStore;
import com.workplace.global.tenant.TenantContext;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.ProjectDepartmentFixtures;
import com.workplace.support.RowLockWaits;
import com.workplace.support.TestFixtures;
import com.workplace.user.service.UserService;
import com.workplace.wiki.dto.CreateHtmlPageRequest;
import com.workplace.wiki.dto.CreatePageRequest;
import com.workplace.wiki.dto.MovePageRequest;
import com.workplace.wiki.dto.SavePageRequest;
import com.workplace.wiki.dto.StoreCollabDocRequest;
import com.workplace.wiki.dto.WikiPageDetail;
import com.workplace.wiki.dto.WikiPageShareRequest;
import com.workplace.wiki.dto.WikiPageShareResponse;
import com.workplace.wiki.dto.WikiSpaceResponse;
import com.workplace.wiki.exception.WikiEditPermissionLostException;
import com.workplace.wiki.exception.WikiForbiddenException;
import com.workplace.wiki.service.ProjectNoteSpaceService;
import com.workplace.wiki.service.WikiAttachmentService;
import com.workplace.wiki.service.WikiCollabDocService;
import com.workplace.wiki.service.WikiHtmlLockService;
import com.workplace.wiki.service.WikiHtmlPageService;
import com.workplace.wiki.service.WikiPageService;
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
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.mock.web.MockMultipartFile;

/**
 * 구성원 정지와 겹친 노트 쓰기(WP-3512, 저장·올리기·「잠금 풀기」는 WP-3525) — 정지가 먼저면 그 커밋을 기다려 거절하고, 쓰기가 먼저면 정지가 기다렸다가 그
 * 공유까지 해제한다.
 *
 * <p>정지 트랜잭션을 연 채(커밋 전) 멈춰 두고 노트 요청을 보내 결정적으로 재현한다.
 */
class WikiMembershipSuspendRaceTest extends IntegrationTestBase {

  @Autowired UserService userService;
  @Autowired WikiSpaceService spaceService;
  @Autowired WikiSpaceMemberGroupService groupService;
  @Autowired WikiPageService pageService;
  @Autowired WikiShareService shareService;
  @Autowired WikiAttachmentService attachmentService;
  @Autowired WikiHtmlPageService htmlPageService;
  @Autowired WikiHtmlLockService htmlLockService;
  @Autowired FileStore fileStore;
  @Autowired ProjectService projectService;
  @Autowired ProjectNoteSpaceService noteSpaces;
  @Autowired WikiCollabDocService collabDocService;

  private final List<Long> users = new ArrayList<>();
  private final List<Long> departments = new ArrayList<>();
  private final List<Long> projects = new ArrayList<>();

  /** 스페이스 소유자이자 구성원을 정지하는 관리자. */
  private long owner;

  /** 스페이스에 직접 넣은 편집자. */
  private long editor;

  /** 조직도 부서로만 편집자인 사람. */
  private long deptEditor;

  private long spaceId;
  private long pageId;

  /** HTML 문서 — 편집 시작·「잠금 풀기」의 대상(쓰는 테스트만 만든다). */
  private long htmlPageId;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    owner = user();
    TestFixtures.grantRole(baseDsl, owner, "ADMIN");
    editor = user();
    deptEditor = user();
    long department =
        callInTenant(1L, () -> ProjectDepartmentFixtures.department(baseDsl, "정지부서", null));
    departments.add(department);
    callInTenant(
        1L,
        () -> {
          ProjectDepartmentFixtures.addToDepartment(baseDsl, department, deptEditor);
          return null;
        });
    spaceId = teamSpace(owner);
    spaceService.addMember(owner, spaceId, editor, "EDITOR");
    groupService.add(owner, spaceId, department, "EDITOR");
    pageId = pageService.create(owner, spaceId, new CreatePageRequest(null, "원래 노트")).id();
  }

  @AfterEach
  void cleanup() {
    cleanupInTenant(
        1L,
        () -> {
          baseDsl.deleteFrom(PROJECT).where(PROJECT.ID.in(projects)).execute();
          // 테스트가 만든 팀 공간과 프로젝트 생성이 만든 노트 공간은 모두 시드한 사람의 것이다.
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

  /** 편집 권한을 얻은 경로. */
  enum Who {
    직접,
    부서
  }

  @ParameterizedTest(name = "{0}")
  @EnumSource(Who.class)
  void 정지_커밋과_겹친_공유_저장은_거절되고_공유가_남지_않는다(Who who) throws Exception {
    long user = userOf(who);

    Object result = race(() -> suspend(user), () -> shareAs(user));

    assertThat(result).isInstanceOf(WikiForbiddenException.class);
    assertThat(shareCount()).isZero();
    assertThat(statusOf(user)).isEqualTo("SUSPENDED");
  }

  @ParameterizedTest(name = "{0}")
  @EnumSource(Who.class)
  void 공유_저장이_먼저면_정지가_기다렸다가_그_공유를_해제한다(Who who) throws Exception {
    long user = userOf(who);

    Object result =
        race(
            () -> shareAs(user),
            () -> {
              suspend(user);
              return "정지됨";
            });

    assertThat(result).isEqualTo("정지됨");
    assertThat(shareCount()).isZero();
    assertThat(statusOf(user)).isEqualTo("SUSPENDED");
  }

  /** 공유 저장 밖의 노트 쓰기. */
  enum Write {
    제목_저장,
    첨부_올리기,
    HTML_편집_시작,
    만들기,
    옮기기,
    삭제,
    남의_공유_해제
  }

  @ParameterizedTest(name = "{0}")
  @EnumSource(Write.class)
  void 정지와_겹친_노트_쓰기는_거절된다(Write write) throws Exception {
    long parentId = pageService.create(owner, spaceId, new CreatePageRequest(null, "새 부모")).id();
    htmlPageId = htmlPage();
    shareAs(owner);

    Object result = race(() -> suspend(editor), () -> write(write, parentId));

    assertThat(result).isInstanceOf(WikiForbiddenException.class);
    assertThat(pageCount()).isEqualTo(3);
    assertThat(parentOfPage()).isNull();
    assertThat(titleOfPage()).isEqualTo("원래 노트");
    assertThat(attachmentCount()).isZero();
    assertThat(htmlLockCount()).isZero();
    assertThat(shareCount()).isEqualTo(1);
    assertThat(statusOf(editor)).isEqualTo("SUSPENDED");
  }

  /** 스페이스 멤버가 아니라 공유 링크로 편집하는 사람도 정지되면 저장하지 못한다(WP-3525). */
  @Test
  void 정지와_겹친_공유_편집자의_저장은_거절된다() throws Exception {
    long guest = user();
    String token =
        shareService
            .save(
                owner,
                pageId,
                new WikiPageShareRequest("WORKSPACE", "EDIT", false, null, null, null, null))
            .token();

    Object result = race(() -> suspend(guest), () -> rename(guest, token));

    assertThat(result).isInstanceOf(WikiForbiddenException.class);
    assertThat(titleOfPage()).isEqualTo("원래 노트");
    assertThat(statusOf(guest)).isEqualTo("SUSPENDED");
  }

  /** 정지된 소유자가 기다리던 「잠금 풀기」를 끝까지 하지 못한다(WP-3525). */
  @Test
  void 소유자의_정지와_겹친_잠금_풀기는_거절되고_잠금이_그대로다() throws Exception {
    long owner2 = user();
    spaceService.addMember(owner, spaceId, owner2, "OWNER");
    htmlPageId = htmlPage();
    callInTenant(1L, () -> htmlLockService.acquire(editor, htmlPageId));

    Object result =
        race(
            () -> suspend(owner2),
            () -> {
              htmlLockService.forceRelease(owner2, htmlPageId, null);
              return "풀림";
            });

    assertThat(result).isInstanceOf(WikiForbiddenException.class);
    assertThat(htmlLockCount()).isEqualTo(1);
    assertThat(statusOf(owner2)).isEqualTo("SUSPENDED");
  }

  /** 동기화 서버로 넘긴 본문의 확정 저장도, 겹친 정지의 커밋을 기다린 뒤 거절한다(WP-3524). */
  @ParameterizedTest(name = "{0}")
  @EnumSource(Who.class)
  void 정지와_겹친_동기화_서버의_확정_저장은_거절되고_본문이_그대로다(Who who) throws Exception {
    long user = userOf(who);
    String before = bodyOfPage();

    Object result =
        race(
            () -> suspend(user),
            () ->
                collabDocService.store(
                    pageId,
                    new StoreCollabDocRequest(
                        "AQ==",
                        "정지 뒤 본문",
                        List.of(user),
                        null,
                        false,
                        null,
                        null,
                        user,
                        null,
                        null),
                    System.nanoTime()));

    assertThat(result).isInstanceOf(WikiEditPermissionLostException.class);
    assertThat(bodyOfPage()).isEqualTo(before);
    assertThat(statusOf(user)).isEqualTo("SUSPENDED");
  }

  @Test
  void 노트_저장이_먼저면_정지가_기다렸다가_끝난다() throws Exception {
    Object result =
        race(
            () -> rename(editor, null),
            () -> {
              suspend(editor);
              return "정지됨";
            });

    assertThat(result).isEqualTo("정지됨");
    assertThat(titleOfPage()).isEqualTo("새 제목");
    assertThat(statusOf(editor)).isEqualTo("SUSPENDED");
  }

  @Test
  void 정지가_롤백되면_겹친_노트_저장이_된다() throws Exception {
    Object result =
        RowLockWaits.raceRollingBack(
            txManager, 1L, () -> suspend(editor), () -> rename(editor, null));

    assertThat(result).isInstanceOf(WikiPageDetail.class);
    assertThat(titleOfPage()).isEqualTo("새 제목");
  }

  @Test
  void 다른_사람의_정지는_노트_저장을_세우지_않는다() throws Exception {
    Object result =
        RowLockWaits.whileHolding(
            txManager, 1L, () -> suspend(deptEditor), () -> rename(editor, null));

    assertThat(result).isInstanceOf(WikiPageDetail.class);
  }

  /** 정지는 소속 행을 쥔 채 커밋 직전에 공유 행을 잠근다 — 저장이 뒤의 행을 쥔 채 소속 행을 기다리면 교착한다(WP-3525). */
  @Test
  void 정지를_기다리는_저장은_공간_행도_공유_행도_노트_행도_쥐지_않는다() throws Exception {
    String token = ((WikiPageShareResponse) shareAs(owner)).token();
    AtomicBoolean free = new AtomicBoolean();

    Object result =
        raceAgainstSuspend(
            editor,
            () -> rename(editor, token),
            () ->
                free.set(
                    RowLockWaits.canLock(
                            "select 1 from wiki_space where id = ? for update nowait", spaceId)
                        && RowLockWaits.canLock(
                            "select 1 from wiki_page_share where page_id = ? for update nowait",
                            pageId)
                        && RowLockWaits.canLock(
                            "select 1 from wiki_page where id = ? for update nowait", pageId)));

    assertThat(free).isTrue();
    assertThat(result).isInstanceOf(WikiForbiddenException.class);
  }

  /** 정지된 소유자가 기다리던 멤버 변경을 끝까지 하지 못한다. */
  @Test
  void 소유자의_정지와_겹친_멤버_변경은_거절된다() throws Exception {
    long owner2 = user();
    spaceService.addMember(owner, spaceId, owner2, "OWNER");

    Object result =
        race(
            () -> suspend(owner2),
            () -> {
              spaceService.changeRole(owner2, spaceId, editor, "OWNER");
              return "바뀜";
            });

    assertThat(result).isInstanceOf(WikiForbiddenException.class);
    assertThat(roleOf(editor)).isEqualTo("EDITOR");
    assertThat(statusOf(owner2)).isEqualTo("SUSPENDED");
  }

  /** 정지된 소유자가 기다리던 공간 삭제를 끝까지 하지 못한다. */
  @Test
  void 소유자의_정지와_겹친_공간_삭제는_거절된다() throws Exception {
    long owner2 = user();
    spaceService.addMember(owner, spaceId, owner2, "OWNER");

    Object result =
        race(
            () -> suspend(owner2),
            () -> {
              spaceService.deleteTeamSpace(owner2, spaceId);
              return "삭제됨";
            });

    assertThat(result).isInstanceOf(WikiForbiddenException.class);
    assertThat(pageCount()).isEqualTo(1);
    assertThat(statusOf(owner2)).isEqualTo("SUSPENDED");
  }

  @Test
  void 정지가_롤백되면_겹친_이름_바꾸기가_된다() throws Exception {
    long owner2 = user();
    spaceService.addMember(owner, spaceId, owner2, "OWNER");
    String after = "바뀐이름-" + UUID.randomUUID();

    Object result =
        RowLockWaits.raceRollingBack(
            txManager,
            1L,
            () -> suspend(owner2),
            () -> spaceService.renameTeamSpace(spaceId, owner2, after));

    assertThat(result).isInstanceOf(WikiSpaceResponse.class);
    assertThat(spaceName()).isEqualTo(after);
    assertThat(statusOf(owner2)).isEqualTo("ACTIVE");
  }

  /** 이름 바꾸기가 먼저면 정지가 그 커밋을 기다린다 — 새 이름이 남는다(WP-3571). */
  @Test
  void 이름_바꾸기가_먼저면_정지가_기다렸다가_끝난다() throws Exception {
    long owner2 = user();
    spaceService.addMember(owner, spaceId, owner2, "OWNER");
    String after = "바뀐이름-" + UUID.randomUUID();

    Object result =
        race(
            () -> spaceService.renameTeamSpace(spaceId, owner2, after),
            () -> {
              suspend(owner2);
              return "정지됨";
            });

    assertThat(result).isEqualTo("정지됨");
    assertThat(spaceName()).isEqualTo(after);
    assertThat(statusOf(owner2)).isEqualTo("SUSPENDED");
  }

  /**
   * 정지된 소유자의 이름 바꾸기는 거절된다. 정지는 커밋 직전에 뒤의 행들을 잠그므로 이름 바꾸기가 공간 행이나 트리 락을 쥔 채 소속 행을 기다리면
   * 교착한다(WP-3571).
   */
  @Test
  void 정지를_기다리는_이름_바꾸기는_공간_행도_트리_락도_쥐지_않는다() throws Exception {
    long owner2 = user();
    spaceService.addMember(owner, spaceId, owner2, "OWNER");
    String before = spaceName();
    AtomicBoolean free = new AtomicBoolean();

    Object result =
        raceAgainstSuspend(
            owner2,
            () -> spaceService.renameTeamSpace(spaceId, owner2, "바뀐이름-" + UUID.randomUUID()),
            () ->
                free.set(
                    RowLockWaits.canLock(
                            "select 1 from wiki_space where id = ? for update nowait", spaceId)
                        && RowLockWaits.canAdvisoryLock(758, spaceId)));

    assertThat(free).isTrue();
    assertThat(result).isInstanceOf(WikiForbiddenException.class);
    assertThat(spaceName()).isEqualTo(before);
    assertThat(statusOf(owner2)).isEqualTo("SUSPENDED");
  }

  @Test
  void 정지가_롤백되면_겹친_공유가_저장된다() throws Exception {
    Object result =
        RowLockWaits.raceRollingBack(txManager, 1L, () -> suspend(editor), () -> shareAs(editor));

    assertThat(result).isInstanceOf(WikiPageShareResponse.class);
    assertThat(shareCount()).isEqualTo(1);
    assertThat(statusOf(editor)).isEqualTo("ACTIVE");
  }

  @Test
  void 다른_사람의_정지는_공유_저장을_세우지_않는다() throws Exception {
    Object result =
        RowLockWaits.whileHolding(txManager, 1L, () -> suspend(deptEditor), () -> shareAs(editor));

    assertThat(result).isInstanceOf(WikiPageShareResponse.class);
    assertThat(shareCount()).isEqualTo(1);
    assertThat(statusOf(deptEditor)).isEqualTo("SUSPENDED");
  }

  /** 소속 행을 기다리는 동안 스페이스 트리 락을 쥐지 않는다 — 소속 행이 트리 락보다 앞선 순서다. */
  @Test
  void 정지를_기다리는_노트_쓰기는_스페이스_트리_락을_쥐지_않는다() throws Exception {
    AtomicBoolean free = new AtomicBoolean();

    Object result =
        raceAgainstSuspend(
            editor,
            () -> shareAs(editor),
            () -> free.set(RowLockWaits.canAdvisoryLock(758, spaceId)));

    assertThat(free).isTrue();
    assertThat(result).isInstanceOf(WikiForbiddenException.class);
    assertThat(statusOf(editor)).isEqualTo("SUSPENDED");
  }

  /** 정지는 소속 행을 쥔 채 커밋 직전에 프로젝트를 잠근다 — 연결이 프로젝트 락이나 트리 락을 쥔 채 소속 행을 기다리면 교착한다. */
  @Test
  void 프로젝트_공간_연결은_프로젝트_락보다_소속_행을_먼저_기다린다() throws Exception {
    long linker = user();
    String key = uniqueProjectKey("S");
    long projectId =
        projectService
            .create(linker, new CreateProjectRequest(key, "정지연결-" + UUID.randomUUID(), null))
            .id();
    projects.add(projectId);
    long targetId = teamSpace(linker);
    AtomicBoolean free = new AtomicBoolean();

    Object result =
        raceAgainstSuspend(
            linker,
            () -> noteSpaces.link(linker, key, targetId),
            // 프로젝트 락(ProjectNoteSpaceRepository)과 대상 공간의 트리 락(758).
            () ->
                free.set(
                    RowLockWaits.canAdvisoryLock(14801, projectId)
                        && RowLockWaits.canAdvisoryLock(758, targetId)));

    assertThat(free).isTrue();
    assertThat(result).isInstanceOf(WikiForbiddenException.class);
    assertThat(statusOf(linker)).isEqualTo("SUSPENDED");
  }

  /** 정지를 커밋 전에 멈추고 요청을 보내, 요청이 막힌 순간 {@code whileBlocked} 를 한 번 부른 뒤 정지를 커밋한다. */
  private Object raceAgainstSuspend(long target, Callable<Object> request, Runnable whileBlocked)
      throws Exception {
    return RowLockWaits.race(
        txManager,
        1L,
        () -> suspend(target),
        request,
        baseDsl,
        pid -> {
          if (!RowLockWaits.isBlocked(pid)) return false;
          whileBlocked.run();
          return true;
        },
        "정지를 기다리지 않고 끝났다");
  }

  private Object race(Runnable first, Callable<Object> second) throws Exception {
    return RowLockWaits.race(txManager, 1L, first, second);
  }

  private void suspend(long userId) {
    userService.setUserActive(userId, false, owner);
  }

  private long userOf(Who who) {
    return who == Who.직접 ? editor : deptEditor;
  }

  private Object write(Write write, long parentId) {
    return switch (write) {
      case 제목_저장 -> rename(editor, null);
      case 첨부_올리기 -> attachmentService.upload(editor, pageId, textFile(), null);
      case HTML_편집_시작 -> htmlLockService.acquire(editor, htmlPageId);
      case 만들기 -> pageService.create(editor, spaceId, new CreatePageRequest(null, "새 노트"));
      case 옮기기 -> {
        pageService.move(editor, pageId, new MovePageRequest(parentId, 0));
        yield "옮김";
      }
      case 삭제 -> {
        pageService.delete(editor, pageId);
        yield "삭제됨";
      }
      case 남의_공유_해제 -> {
        shareService.revoke(editor, pageId);
        yield "해제됨";
      }
    };
  }

  /** 대상 노트를 워크스페이스에 공유한다. */
  private Object shareAs(long callerId) {
    return shareService.save(
        callerId,
        pageId,
        new WikiPageShareRequest("WORKSPACE", "VIEW", false, null, null, null, null));
  }

  /** 제목만 저장한다 — token 이 있으면 공유 링크로. */
  private WikiPageDetail rename(long callerId, String token) {
    return pageService.save(
        callerId, pageId, new SavePageRequest("새 제목", null, null, false), false, token);
  }

  private static MockMultipartFile textFile() {
    return new MockMultipartFile(
        "file", "메모.txt", "text/plain", "메모".getBytes(StandardCharsets.UTF_8));
  }

  /** 소유자가 만든 HTML 문서. */
  private long htmlPage() {
    return htmlPageService
        .create(owner, spaceId, new CreateHtmlPageRequest(null, "HTML 문서", "<p>첫 원본</p>"))
        .id();
  }

  private String titleOfPage() {
    return callInTenant(
        1L,
        () ->
            baseDsl
                .select(WIKI_PAGE.TITLE)
                .from(WIKI_PAGE)
                .where(WIKI_PAGE.ID.eq(pageId))
                .fetchSingle(WIKI_PAGE.TITLE));
  }

  private String bodyOfPage() {
    return callInTenant(
        1L,
        () ->
            baseDsl
                .select(WIKI_PAGE.BODY)
                .from(WIKI_PAGE)
                .where(WIKI_PAGE.ID.eq(pageId))
                .fetchSingle(WIKI_PAGE.BODY));
  }

  private int attachmentCount() {
    return callInTenant(
        1L,
        () -> baseDsl.fetchCount(WIKI_PAGE_ATTACHMENT, WIKI_PAGE_ATTACHMENT.PAGE_ID.eq(pageId)));
  }

  private int htmlLockCount() {
    return callInTenant(
        1L,
        () -> baseDsl.fetchCount(WIKI_HTML_EDIT_LOCK, WIKI_HTML_EDIT_LOCK.PAGE_ID.eq(htmlPageId)));
  }

  private String spaceName() {
    return callInTenant(1L, () -> spaceService.getSpace(owner, spaceId).name());
  }

  private String statusOf(long userId) {
    return TestFixtures.membershipStatus(baseDsl, userId, 1L);
  }

  private String roleOf(long userId) {
    return callInTenant(
        1L,
        () ->
            baseDsl
                .select(WIKI_SPACE_MEMBER.ROLE)
                .from(WIKI_SPACE_MEMBER)
                .where(WIKI_SPACE_MEMBER.SPACE_ID.eq(spaceId))
                .and(WIKI_SPACE_MEMBER.USER_ID.eq(userId))
                .fetchSingle(WIKI_SPACE_MEMBER.ROLE));
  }

  private int shareCount() {
    return callInTenant(
        1L, () -> baseDsl.fetchCount(WIKI_PAGE_SHARE, WIKI_PAGE_SHARE.PAGE_ID.eq(pageId)));
  }

  private int pageCount() {
    return callInTenant(1L, () -> baseDsl.fetchCount(WIKI_PAGE, WIKI_PAGE.SPACE_ID.eq(spaceId)));
  }

  private Long parentOfPage() {
    return callInTenant(
        1L,
        () ->
            baseDsl
                .select(WIKI_PAGE.PARENT_ID)
                .from(WIKI_PAGE)
                .where(WIKI_PAGE.ID.eq(pageId))
                .fetchSingle(WIKI_PAGE.PARENT_ID));
  }

  private long teamSpace(long spaceOwner) {
    return spaceService.createTeamSpace(spaceOwner, "정지경합-" + UUID.randomUUID()).id();
  }

  /** USER 역할과 테넌트#1 멤버십을 가진 사람 한 명. */
  private long user() {
    long id = TestFixtures.createHuman(baseDsl);
    grantUserRole(id);
    withMembership(id);
    users.add(id);
    return id;
  }
}
