package com.workplace.wiki;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static com.workplace.jooq.Tables.WIKI_PAGE_SHARE;
import static com.workplace.jooq.Tables.WIKI_SPACE;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.RowLockWaits;
import com.workplace.support.TestFixtures;
import com.workplace.wiki.dto.CreatePageRequest;
import com.workplace.wiki.dto.MovePageRequest;
import com.workplace.wiki.dto.WikiPageShareRequest;
import com.workplace.wiki.dto.WikiPageShareResponse;
import com.workplace.wiki.exception.WikiConflictException;
import com.workplace.wiki.exception.WikiForbiddenException;
import com.workplace.wiki.exception.WikiPageNotFoundException;
import com.workplace.wiki.exception.WikiSpaceNotFoundException;
import com.workplace.wiki.repository.WikiPageRepository;
import com.workplace.wiki.service.WikiPageService;
import com.workplace.wiki.service.WikiShareService;
import com.workplace.wiki.service.WikiSpaceService;
import java.sql.Connection;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.Callable;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 노트의 스페이스 이동과 겹친 공유 만들기·넓히기·해제는 옮겨진 뒤의 권한으로 판정한다(WP-3458). 공유가 먼저면 이동이 그 커밋을 기다려 함께 옮기거나 해제한다.
 *
 * <p>앞쪽 작업을 트랜잭션을 연 채(커밋 전) 멈춰 두고 뒤쪽 요청이 그 잠금을 기다리는 것을 확인해 결정적으로 재현한다.
 */
class WikiShareMoveRaceTest extends IntegrationTestBase {

  @Autowired WikiSpaceService spaceService;
  @Autowired WikiPageService pageService;
  @Autowired WikiShareService shareService;
  @Autowired WikiPageRepository pages;

  private final List<Long> users = new ArrayList<>();
  private final List<Long> spaces = new ArrayList<>();

  /** 원본(S1)·대상(S2) 스페이스의 소유자 — 이동을 한다. */
  private long owner;

  /** 원본 스페이스에만 EDITOR 인 사람 — 겹친 공유 변경을 보낸다. */
  private long editor;

  private long sourceId;
  private long targetId;
  private long pageId;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    owner = user();
    editor = user();
    sourceId = space("원본");
    targetId = space("옮길곳");
    spaceService.addMember(owner, sourceId, editor, "EDITOR");
    pageId = pageService.create(owner, sourceId, new CreatePageRequest(null, "원래 제목")).id();
  }

  @AfterEach
  void cleanup() {
    cleanupInTenant(
        1L,
        () -> {
          baseDsl.deleteFrom(WIKI_SPACE).where(WIKI_SPACE.ID.in(spaces)).execute();
          baseDsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.in(users)).execute();
        });
    baseDsl.deleteFrom(USER_ROLE).where(USER_ROLE.USER_ID.in(users)).execute();
    baseDsl.deleteFrom(USER).where(USER.ID.in(users)).execute();
    TenantContext.clear();
  }

  @Test
  void 새_스페이스_권한이_없으면_겹친_공유_만들기는_거절되고_공유가_남지_않는다() throws Exception {
    Object result = race(this::moveToTarget, () -> share(editor, pageId));

    assertThat(result).isInstanceOf(WikiSpaceNotFoundException.class);
    assertThat(shareSpaces(pageId)).isEmpty();
  }

  @Test
  void 새_스페이스에서_보기만_할_수_있으면_겹친_공유_만들기는_거절된다() throws Exception {
    spaceService.addMember(owner, targetId, editor, "VIEWER");

    Object result = race(this::moveToTarget, () -> share(editor, pageId));

    assertThat(result).isInstanceOf(WikiForbiddenException.class);
    assertThat(shareSpaces(pageId)).isEmpty();
  }

  @Test
  void 새_스페이스도_편집할_수_있으면_겹친_공유가_새_스페이스로_만들어진다() throws Exception {
    spaceService.addMember(owner, targetId, editor, "EDITOR");

    Object result = race(this::moveToTarget, () -> share(editor, pageId));

    assertThat(result).isInstanceOf(WikiPageShareResponse.class);
    assertThat(shareSpaces(pageId)).containsExactly(targetId);
  }

  @Test
  void 먼저_만든_공유가_커밋되기를_이동이_기다렸다가_해제한다() throws Exception {
    Object result = race(() -> share(editor, pageId), this::moveAsValue);

    assertThat(result).isEqualTo("옮김");
    assertThat(shareSpaces(pageId)).isEmpty();
  }

  @Test
  void 먼저_만든_공유가_커밋되기를_이동이_기다렸다가_새_스페이스로_옮긴다() throws Exception {
    spaceService.addMember(owner, targetId, editor, "EDITOR");

    Object result = race(() -> share(editor, pageId), this::moveAsValue);

    assertThat(result).isEqualTo("옮김");
    assertThat(shareSpaces(pageId)).containsExactly(targetId);
  }

  @Test
  void 하위_노트의_공유_만들기도_상위_이동을_기다린다() throws Exception {
    long childId = pageService.create(owner, sourceId, new CreatePageRequest(pageId, "하위")).id();

    Object result = race(this::moveToTarget, () -> share(editor, childId));

    assertThat(result).isInstanceOf(WikiSpaceNotFoundException.class);
    assertThat(shareSpaces(childId)).isEmpty();
  }

  /** 이미 있는 공유를 바꾸는 경로들. */
  enum Change {
    넓히기,
    재발급,
    제외,
    해제
  }

  @ParameterizedTest(name = "{0}")
  @EnumSource(Change.class)
  void 새_스페이스_권한이_없으면_겹친_공유_넓히기_재발급_제외_해제는_거절되고_공유는_그대로다(Change change) throws Exception {
    String token = share(owner, pageId).token();

    Object result = race(this::moveToTarget, () -> apply(change));

    assertThat(result).isInstanceOf(WikiSpaceNotFoundException.class);
    TenantContext.set(1L);
    var state = shareService.state(owner, pageId);
    assertThat(state.share().token()).isEqualTo(token);
    assertThat(state.share().permission()).isEqualTo("VIEW");
    assertThat(state.excludedFromParent()).isFalse();
  }

  @Test
  void 이동이_이미_해제한_공유를_겹쳐_해제해도_새_스페이스_권한이_없으면_거절된다() throws Exception {
    // editor 가 만든 공유는 이동이 해제한다 — 해제할 것이 없어졌어도 성공으로 끝나면 안 된다.
    share(editor, pageId);

    Object result = race(this::moveToTarget, () -> apply(Change.해제));

    assertThat(result).isInstanceOf(WikiSpaceNotFoundException.class);
    assertThat(shareSpaces(pageId)).isEmpty();
  }

  @Test
  void 기다리는_사이_지워진_노트의_공유_해제는_거절된다() throws Exception {
    share(owner, pageId);

    Object result = race(() -> pageService.delete(owner, pageId), () -> apply(Change.해제, owner));

    assertThat(result).isInstanceOf(WikiPageNotFoundException.class);
  }

  @Test
  void 처음부터_권한이_없으면_이동을_기다리지_않고_거절된다() throws Exception {
    long outsider = user();

    Object result =
        RowLockWaits.whileHolding(txManager, 1L, this::moveToTarget, () -> share(outsider, pageId));

    assertThat(result).isInstanceOf(WikiSpaceNotFoundException.class);
  }

  @Test
  void 옮겨진_스페이스의_트리_락을_바로_못_잡으면_충돌로_알리고_공유가_남지_않는다() throws Exception {
    spaceService.addMember(owner, targetId, editor, "EDITOR");
    // 진짜 이동은 두 트리 락을 함께 쥐므로, 새 스페이스 락은 풀 밖의 연결이 쥐고 앞쪽은 옛 스페이스 락과 노트 위치만 바꾼다.
    try (Connection other = RowLockWaits.holdingWikiSpaceTree(targetId)) {
      Object result =
          race(
              () -> {
                pages.lockSpaceTree(sourceId);
                pages.moveToSpace(List.of(pageId), targetId);
              },
              () -> share(editor, pageId));

      assertThat(result).isInstanceOf(WikiConflictException.class);
      other.rollback();
    }
    assertThat(shareSpaces(pageId)).isEmpty();
  }

  @Test
  void 다른_트랜잭션이_쥔_트리_락은_시도가_실패한다() throws Exception {
    Object result =
        RowLockWaits.whileHolding(
            txManager,
            1L,
            () -> pages.lockSpaceTree(sourceId),
            () ->
                new TransactionTemplate(txManager).execute(st -> pages.tryLockSpaceTree(sourceId)));

    assertThat(result).isEqualTo(false);
  }

  private Object apply(Change change) {
    return apply(change, editor);
  }

  /** 공유 변경 한 가지를 보낸다 — race 는 값 또는 예외를 돌려주므로 반환이 없는 경로도 값을 돌려준다. */
  private Object apply(Change change, long callerId) {
    switch (change) {
      case 넓히기 -> shareService.save(callerId, pageId, request("EDIT"));
      case 재발급 -> shareService.regenerate(callerId, pageId);
      case 제외 -> shareService.setExcluded(callerId, pageId, true);
      case 해제 -> shareService.revoke(callerId, pageId);
    }
    return "바뀜";
  }

  /** creator 가 워크스페이스 전체·보기 공유를 만든다. */
  private WikiPageShareResponse share(long creator, long sharedPageId) {
    return shareService.save(creator, sharedPageId, request("VIEW"));
  }

  private static WikiPageShareRequest request(String permission) {
    return new WikiPageShareRequest("WORKSPACE", permission, false, null, null, null, null);
  }

  /** 경합의 앞쪽 — 대상 스페이스의 최상위로 옮긴다. */
  private void moveToTarget() {
    pageService.move(owner, pageId, new MovePageRequest(null, 0, targetId));
  }

  /** 경합의 뒤쪽 이동 — 끝났음을 값으로 알린다. */
  private Object moveAsValue() {
    moveToTarget();
    return "옮김";
  }

  /** 그 노트의 공유 행들이 가리키는 스페이스(공유가 없으면 빈 목록). */
  private List<Long> shareSpaces(long sharedPageId) {
    return callInTenant(
        1L,
        () ->
            baseDsl
                .select(WIKI_PAGE_SHARE.SPACE_ID)
                .from(WIKI_PAGE_SHARE)
                .where(WIKI_PAGE_SHARE.PAGE_ID.eq(sharedPageId))
                .fetch(WIKI_PAGE_SHARE.SPACE_ID));
  }

  /** 소유자의 팀 스페이스를 만들고 끝난 뒤 지울 목록에 넣는다(커밋되는 테스트라 직접 지워야 한다). */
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

  /** first 를 커밋 전에 멈추고 second 가 first 의 잠금을 기다리는 것을 확인한 뒤 커밋한다. */
  private Object race(Runnable first, Callable<Object> second) throws Exception {
    return RowLockWaits.race(txManager, 1L, first, second);
  }
}
