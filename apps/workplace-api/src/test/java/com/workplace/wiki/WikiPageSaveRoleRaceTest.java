package com.workplace.wiki;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_GROUP;
import static com.workplace.jooq.Tables.USER_GROUP_MEMBER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static com.workplace.jooq.Tables.WIKI_HTML_EDIT_LOCK;
import static com.workplace.jooq.Tables.WIKI_SPACE;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.ProjectDepartmentFixtures;
import com.workplace.support.RowLockWaits;
import com.workplace.support.TestFixtures;
import com.workplace.wiki.dto.CreateHtmlPageRequest;
import com.workplace.wiki.dto.CreatePageRequest;
import com.workplace.wiki.dto.MovePageRequest;
import com.workplace.wiki.dto.RevisionReason;
import com.workplace.wiki.dto.SaveHtmlPageRequest;
import com.workplace.wiki.dto.SavePageRequest;
import com.workplace.wiki.dto.WikiPageDetail;
import com.workplace.wiki.dto.WikiPageShareRequest;
import com.workplace.wiki.exception.WikiAccessChangingException;
import com.workplace.wiki.exception.WikiForbiddenException;
import com.workplace.wiki.exception.WikiPageNotFoundException;
import com.workplace.wiki.exception.WikiSpaceNotFoundException;
import com.workplace.wiki.repository.WikiRevisionRepository;
import com.workplace.wiki.repository.WikiSpaceMemberGroupRepository;
import com.workplace.wiki.repository.WikiSpaceMemberRepository;
import com.workplace.wiki.repository.WikiSpaceRepository;
import com.workplace.wiki.service.WikiHtmlLockService;
import com.workplace.wiki.service.WikiHtmlPageService;
import com.workplace.wiki.service.WikiPageService;
import com.workplace.wiki.service.WikiRevisionService;
import com.workplace.wiki.service.WikiShareService;
import com.workplace.wiki.service.WikiSpaceMemberGroupService;
import com.workplace.wiki.service.WikiSpaceService;
import java.sql.Connection;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import java.util.stream.Stream;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.EnumSource;
import org.junit.jupiter.params.provider.MethodSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * 내보내기·강등의 커밋과 겹친 노트 저장·판 되돌리기·수정 잠금은 그 커밋을 기다린 뒤 바뀐 권한으로 판정한다(WP-3498). HTML 편집 「잠금 풀기」도 겹친 소유자
 * 강등·내보내기를 기다린다(WP-3525).
 */
class WikiPageSaveRoleRaceTest extends IntegrationTestBase {

  private static final String MEMBER_ROW =
      "select 1 from wiki_space_member where space_id = ? and user_id = ? for update nowait";

  @Autowired WikiSpaceService spaceService;
  @Autowired WikiSpaceMemberGroupService groupService;
  @Autowired WikiSpaceRepository spaceRepository;
  @Autowired WikiSpaceMemberGroupRepository groupRepository;
  @Autowired WikiPageService pageService;
  @Autowired WikiHtmlPageService htmlPageService;
  @Autowired WikiRevisionService revisionService;
  @Autowired WikiRevisionRepository revisions;
  @Autowired WikiShareService shareService;
  @Autowired WikiHtmlLockService htmlLockService;
  @Autowired WikiSpaceMemberRepository members;
  @Autowired DSLContext dsl;

  private final List<Long> users = new ArrayList<>();
  private final List<Long> spaces = new ArrayList<>();
  private final List<Long> departments = new ArrayList<>();

  private long owner;

  /** 겹친 쓰기를 보내는 편집자. */
  private long editor;

  private long spaceId;
  private long pageId;

  /** 겹친 쓰기 직전의 상세. */
  private WikiPageDetail seeded;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    owner = user();
    editor = user();
    spaceId = space("저장경합");
    pageId = pageService.create(owner, spaceId, new CreatePageRequest(null, "원래 제목")).id();
    seeded = pageService.save(owner, pageId, new SavePageRequest(null, "기준", 1, false));
  }

  @AfterEach
  void cleanup() {
    cleanupInTenant(
        1L,
        () -> {
          baseDsl.deleteFrom(WIKI_SPACE).where(WIKI_SPACE.ID.in(spaces)).execute();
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

  /** 겹쳐 보내는 쓰기. */
  enum Write {
    제목,
    본문,
    판_되돌리기,
    수정_잠금,
    HTML_원본
  }

  /** 편집 권한을 잃는 방법 — 부서 쪽은 editor 가 부서로만 편집자다. */
  enum Lost {
    직접_내보냄,
    직접_강등,
    부서_뺌,
    부서_강등
  }

  static Stream<Arguments> losses() {
    return Stream.of(Write.values())
        .flatMap(w -> Stream.of(Lost.values()).map(l -> Arguments.of(w, l)));
  }

  @ParameterizedTest(name = "{0} / {1}")
  @MethodSource("losses")
  void 권한을_잃는_커밋과_겹친_쓰기는_기다린_뒤_거절되고_노트는_그대로다(Write write, Lost lost) throws Exception {
    Runnable change = join(lost);
    Callable<Object> request = prepare(write);

    Object result = race(change, request);

    boolean removed = lost == Lost.직접_내보냄 || lost == Lost.부서_뺌;
    assertThat(result)
        .isInstanceOf(removed ? WikiSpaceNotFoundException.class : WikiForbiddenException.class);
    WikiPageDetail after = read();
    assertThat(after.title()).isEqualTo(seeded.title());
    assertThat(after.body()).isEqualTo(seeded.body());
    assertThat(after.html()).isEqualTo(seeded.html());
    assertThat(after.version()).isEqualTo(seeded.version());
    assertThat(after.editLocked()).isEqualTo(seeded.editLocked());
  }

  @Test
  void 권한_변경이_롤백되면_겹친_저장이_된다() throws Exception {
    Runnable change = join(Lost.직접_내보냄);

    Object result = RowLockWaits.raceRollingBack(txManager, 1L, change, this::rename);

    assertThat(result).isInstanceOf(WikiPageDetail.class);
    assertThat(read().title()).isEqualTo("새 제목");
  }

  @Test
  void 공유_링크_편집자는_멤버가_아니어도_제목을_저장한다() {
    String token =
        shareService
            .save(
                owner,
                pageId,
                new WikiPageShareRequest("WORKSPACE", "EDIT", false, null, null, null, null))
            .token();

    pageService.save(user(), pageId, new SavePageRequest("새 제목", null, null, false), false, token);

    assertThat(read().title()).isEqualTo("새 제목");
  }

  @Test
  void 멤버_행을_기다리는_동안_노트_행을_쥐지_않는다() throws Exception {
    Runnable change = join(Lost.직접_강등);
    AtomicBoolean pageFree = new AtomicBoolean();

    Object result =
        raceWaiting(
            change,
            this::rename,
            () ->
                pageFree.set(
                    RowLockWaits.canLock(
                        "select 1 from wiki_page where id = ? for update nowait", pageId)));

    assertThat(pageFree).isTrue();
    assertThat(result).isInstanceOf(WikiForbiddenException.class);
  }

  @Test
  void 스페이스_삭제가_쥔_공간_행을_기다리는_동안_멤버_행을_쥐지_않는다() throws Exception {
    // 삭제는 공간 행(FOR UPDATE) → 멤버 행(cascade) 순이다 — 저장이 멤버 행을 쥔 채 공간 행을 기다리면 서로 기다린다.
    join(Lost.직접_내보냄);
    AtomicBoolean memberFree = new AtomicBoolean();

    Object result =
        raceWaiting(
            () -> spaceRepository.lockForDelete(spaceId),
            this::rename,
            () -> memberFree.set(RowLockWaits.canLock(MEMBER_ROW, spaceId, editor)));

    assertThat(memberFree).isTrue();
    assertThat(result).isInstanceOf(WikiPageDetail.class);
  }

  @Test
  void 스페이스_삭제와_겹친_저장은_없는_노트로_끝난다() throws Exception {
    join(Lost.직접_내보냄);

    Object result = race(() -> spaceService.deleteTeamSpace(owner, spaceId), this::rename);

    assertThat(result)
        .isInstanceOfAny(WikiPageNotFoundException.class, WikiSpaceNotFoundException.class);
  }

  @Test
  void 같은_사람의_다른_노트_저장은_서로_기다리지_않는다() throws Exception {
    join(Lost.직접_내보냄);
    long otherId = pageService.create(owner, spaceId, new CreatePageRequest(null, "다른 노트")).id();

    Object result =
        RowLockWaits.whileHolding(
            txManager,
            1L,
            this::rename,
            () ->
                pageService.save(
                    editor, otherId, new SavePageRequest("다른 새 제목", null, null, false)));

    assertThat(result).isInstanceOf(WikiPageDetail.class);
  }

  @Test
  void 옮겨_간_스페이스에서_권한이_바뀌는_중이면_저장은_409_다() throws Exception {
    join(Lost.직접_내보냄);
    long targetId = space("옮길곳");
    spaceService.addMember(owner, targetId, editor, "EDITOR");
    AtomicReference<Connection> changing = new AtomicReference<>();

    try {
      // 저장이 이동의 노트 행을 기다리는 동안 새 스페이스의 editor 멤버 행을 쥔다(권한 변경 중).
      Object result =
          raceWaiting(
              () -> pageService.move(owner, pageId, new MovePageRequest(null, 0, targetId)),
              this::rename,
              () ->
                  changing.set(
                      RowLockWaits.holdingRow(
                          "select 1 from wiki_space_member where space_id = ? and user_id = ? for update",
                          targetId,
                          editor)));

      assertThat(result).isInstanceOf(WikiAccessChangingException.class);
      assertThat(read().title()).isEqualTo("원래 제목");
    } finally {
      if (changing.get() != null) {
        changing.get().close();
      }
    }
  }

  @ParameterizedTest
  @ValueSource(booleans = {true, false})
  void 옮겨_간_스페이스에_편집_권한이_없으면_409_가_아니라_권한_거절이다(boolean viewer) throws Exception {
    join(Lost.직접_내보냄);
    long targetId = space("옮길곳");
    if (viewer) {
      spaceService.addMember(owner, targetId, editor, "VIEWER");
    }

    Object result =
        race(
            () -> pageService.move(owner, pageId, new MovePageRequest(null, 0, targetId)),
            this::rename);

    assertThat(result)
        .isInstanceOf(viewer ? WikiForbiddenException.class : WikiSpaceNotFoundException.class);
    assertThat(read().title()).isEqualTo("원래 제목");
  }

  @Test
  void 공간_행이나_부서_행_하나라도_남이_쥐면_기다리지_않는_잠금은_실패한다() throws Exception {
    // 옮기기도 이 두 행을 쥐어, 겹친 저장으로는 만들 수 없는 순서다 — 잠금 시도만 따로 본다.
    join(Lost.부서_뺌);
    join(Lost.부서_뺌);
    assertThat(tryLockSpace()).isTrue();
    assertThat(tryLockDepartments()).isTrue();

    try (Connection c =
        RowLockWaits.holdingRow("select 1 from wiki_space where id = ? for update", spaceId)) {
      assertThat(tryLockSpace()).isFalse();
    }
    try (Connection c =
        RowLockWaits.holdingRow(
            "select 1 from wiki_space_member_group where space_id = ? and group_id = ? for update",
            spaceId,
            departments.getFirst())) {
      assertThat(tryLockDepartments()).isFalse();
    }
  }

  private boolean tryLockSpace() {
    return callInTenant(1L, () -> spaceRepository.tryLockForKeyShare(spaceId));
  }

  private boolean tryLockDepartments() {
    return callInTenant(1L, () -> groupRepository.tryLockForShare(spaceId));
  }

  /** 소유자 권한을 잃는 방법. */
  enum OwnerLost {
    편집자로_강등,
    내보내기
  }

  @ParameterizedTest(name = "{0}")
  @EnumSource(OwnerLost.class)
  void 소유자를_잃는_커밋과_겹친_잠금_풀기는_거절되고_잠금이_그대로다(OwnerLost lost) throws Exception {
    long second = secondOwnerWithEditingSession();

    Object result = race(loseOwner(second, lost), () -> forceReleaseAs(second));

    assertThat(result)
        .isInstanceOf(
            lost == OwnerLost.내보내기
                ? WikiSpaceNotFoundException.class
                : WikiForbiddenException.class);
    assertThat(htmlLockCount()).isEqualTo(1);
  }

  @Test
  void 소유자_강등이_롤백되면_겹친_잠금_풀기가_된다() throws Exception {
    long second = secondOwnerWithEditingSession();

    Object result =
        RowLockWaits.raceRollingBack(
            txManager, 1L, loseOwner(second, OwnerLost.편집자로_강등), () -> forceReleaseAs(second));

    assertThat(result).isEqualTo("풀림");
    assertThat(htmlLockCount()).isZero();
  }

  @Test
  void 잠금_풀기가_먼저면_소유자_강등이_기다렸다가_끝난다() throws Exception {
    long second = secondOwnerWithEditingSession();

    Object result =
        race(
            () -> forceReleaseAs(second),
            () -> {
              loseOwner(second, OwnerLost.편집자로_강등).run();
              return "강등됨";
            });

    assertThat(result).isEqualTo("강등됨");
    assertThat(htmlLockCount()).isZero();
    assertThat(callInTenant(1L, () -> members.findRole(spaceId, second))).contains("EDITOR");
  }

  @Test
  void 스페이스_삭제와_겹친_잠금_풀기는_없는_노트로_끝난다() throws Exception {
    long second = secondOwnerWithEditingSession();

    Object result =
        race(() -> spaceService.deleteTeamSpace(owner, spaceId), () -> forceReleaseAs(second));

    assertThat(result).isInstanceOf(WikiPageNotFoundException.class);
  }

  /**
   * 둘째 소유자를 넣고, 편집자가 편집 중인 HTML 문서를 경합 대상으로 만든 뒤 둘째 소유자를 돌려준다(마지막 소유자는 강등·내보내기가 막혀 소유자가 둘이어야 한다).
   */
  private long secondOwnerWithEditingSession() {
    long second = user();
    spaceService.addMember(owner, spaceId, second, "OWNER");
    spaceService.addMember(owner, spaceId, editor, "EDITOR");
    pageId =
        htmlPageService
            .create(owner, spaceId, new CreateHtmlPageRequest(null, "HTML 문서", "<p>첫 원본</p>"))
            .id();
    callInTenant(1L, () -> htmlLockService.acquire(editor, pageId));
    return second;
  }

  /** 첫 소유자가 그 사람을 소유자에서 내리는 변경. */
  private Runnable loseOwner(long userId, OwnerLost lost) {
    return lost == OwnerLost.내보내기
        ? () -> spaceService.removeMember(owner, spaceId, userId)
        : () -> spaceService.changeRole(owner, spaceId, userId, "EDITOR");
  }

  /** 겹친 강제 풀기 — 끝났음을 값으로 알린다. */
  private Object forceReleaseAs(long callerId) {
    htmlLockService.forceRelease(callerId, pageId, null);
    return "풀림";
  }

  private int htmlLockCount() {
    return callInTenant(
        1L, () -> baseDsl.fetchCount(WIKI_HTML_EDIT_LOCK, WIKI_HTML_EDIT_LOCK.PAGE_ID.eq(pageId)));
  }

  /** editor 를 편집자로 넣고, 그 권한을 잃게 하는 변경을 돌려준다. */
  private Runnable join(Lost lost) {
    if (lost == Lost.직접_내보냄 || lost == Lost.직접_강등) {
      spaceService.addMember(owner, spaceId, editor, "EDITOR");
      return lost == Lost.직접_내보냄
          ? () -> spaceService.removeMember(owner, spaceId, editor)
          : () -> spaceService.changeRole(owner, spaceId, editor, "VIEWER");
    }
    long groupId =
        callInTenant(1L, () -> ProjectDepartmentFixtures.department(baseDsl, "편집부서", null));
    departments.add(groupId);
    callInTenant(
        1L,
        () -> {
          ProjectDepartmentFixtures.addToDepartment(baseDsl, groupId, editor);
          return null;
        });
    groupService.add(owner, spaceId, groupId, "EDITOR");
    return lost == Lost.부서_뺌
        ? () -> groupService.remove(owner, spaceId, groupId)
        : () -> groupService.changeRole(owner, spaceId, groupId, "VIEWER");
  }

  /** 쓰기에 필요한 노트 상태를 만들고(seeded 갱신) editor 가 보낼 요청을 돌려준다. */
  private Callable<Object> prepare(Write write) {
    return switch (write) {
      case 제목 -> this::rename;
      case 본문 -> {
        int version = seeded.version();
        yield () ->
            pageService.save(editor, pageId, new SavePageRequest(null, "새 본문", version, false));
      }
      case 판_되돌리기 -> {
        // 「기준」 판을 기록해 두고 본문을 바꾼다.
        WikiPageDetail base = seeded;
        callInTenant(
            1L,
            () ->
                revisions.snapshot(
                    base, RevisionReason.SESSION, List.of(owner), null, base.updatedAt()));
        seeded =
            pageService.save(
                owner, pageId, new SavePageRequest(null, "바뀐 본문", base.version(), false));
        yield () -> revisionService.restore(editor, pageId, base.version());
      }
      case 수정_잠금 -> () -> pageService.setEditLock(editor, pageId, true, null);
      case HTML_원본 -> {
        seeded =
            htmlPageService.create(
                owner, spaceId, new CreateHtmlPageRequest(null, "원래 제목", "<p>첫 원본</p>"));
        pageId = seeded.id();
        int version = seeded.version();
        yield () ->
            htmlPageService.save(
                editor, pageId, new SaveHtmlPageRequest(null, "<p>새 원본</p>", version), false);
      }
    };
  }

  /** editor 의 제목만 저장. */
  private Object rename() {
    return pageService.save(editor, pageId, new SavePageRequest("새 제목", null, null, false));
  }

  /** first 를 커밋 전에 멈추고 second 가 그 잠금을 기다리는 것을 확인한 뒤 커밋한다. */
  private Object race(Runnable first, Callable<Object> second) throws Exception {
    return RowLockWaits.race(txManager, 1L, first, second);
  }

  /** {@link #race} 와 같되 second 가 기다리는 동안 whileWaiting 을 한 번 실행한다. */
  private Object raceWaiting(Runnable first, Callable<Object> second, Runnable whileWaiting)
      throws Exception {
    return RowLockWaits.raceWhileBlocked(txManager, 1L, first, second, dsl, whileWaiting);
  }

  /** 커밋된 지금 상태를 소유자로 새로 읽는다. */
  private WikiPageDetail read() {
    TenantContext.set(1L);
    return pageService.get(owner, pageId);
  }

  /** 소유자의 팀 스페이스를 만들고 끝난 뒤 지울 목록에 넣는다. */
  private long space(String prefix) {
    long id = spaceService.createTeamSpace(owner, prefix + "-" + UUID.randomUUID()).id();
    spaces.add(id);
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
}
