package com.workplace.board;

import static com.workplace.board.BoardFixtures.admin;
import static com.workplace.board.BoardFixtures.board;
import static com.workplace.board.BoardFixtures.human;
import static com.workplace.board.BoardFixtures.member;
import static com.workplace.jooq.Tables.BOARD;
import static com.workplace.jooq.Tables.BOARD_ADMIN;
import static com.workplace.jooq.Tables.BOARD_MEMBER;
import static com.workplace.jooq.Tables.BOARD_MUTE;
import static com.workplace.jooq.Tables.BOARD_POST;
import static com.workplace.jooq.Tables.BOARD_POST_CONFIRMATION;
import static com.workplace.jooq.Tables.NOTIFICATION;
import static com.workplace.jooq.Tables.USER;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.board.dto.PostNotice;
import com.workplace.board.dto.SavePostRequest;
import com.workplace.board.exception.BoardPostAlreadyRemindedException;
import com.workplace.board.exception.BoardPostNotFoundException;
import com.workplace.board.outbound.BoardPostRemindedEvent;
import com.workplace.board.service.BoardPostService;
import com.workplace.board.service.BoardReadStatusService;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.notify.dto.NotificationActor;
import com.workplace.notify.dto.NotificationApp;
import com.workplace.notify.dto.NotificationResponse;
import com.workplace.notify.dto.NotificationSettingItem;
import com.workplace.notify.outbound.NotificationDispatcher;
import com.workplace.notify.push.InboxPushRequestedEvent;
import com.workplace.notify.push.PushContentService;
import com.workplace.notify.push.PushMessage;
import com.workplace.notify.repository.NotificationSettingRepository;
import com.workplace.notify.service.NotificationService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.RowLockWaits;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.util.List;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.event.ApplicationEvents;
import org.springframework.test.context.event.RecordApplicationEvents;
import org.springframework.test.util.AopTestUtils;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * 필독 글의 「다시 알림」(WP-3167) — 받는 사람, 하루(KST) 한 번, 거절할 때 하루치를 쓰지 않는 것, 알림·푸시.
 *
 * <p>@Transactional: 커밋 뒤(AFTER_COMMIT) 리스너는 테스트 트랜잭션 안에서 발화하지 않으므로, 게시판이 낸 이벤트를 꺼내 리스너 본문(@Async
 * 프록시를 벗긴 대상)을 같은 스레드에서 직접 부른다.
 */
@Transactional
@RecordApplicationEvents
class BoardReminderTest extends IntegrationTestBase {

  private static final long TENANT = 1L;
  private static final OffsetDateTime FIXED = OffsetDateTime.parse("2026-01-01T00:00:00Z");

  @Autowired private MockMvc mockMvc;
  @Autowired private JwtTokenProvider jwtTokenProvider;
  @Autowired private ObjectMapper objectMapper;
  @Autowired private BoardReadStatusService readStatus;
  @Autowired private BoardPostService posts;
  @Autowired private NotificationDispatcher dispatcherProxy;
  @Autowired private NotificationService notifications;
  @Autowired private NotificationSettingRepository settings;
  @Autowired private PushContentService pushContent;
  @Autowired private ApplicationEvents events;
  @Autowired private PlatformTransactionManager txManager;

  private NotificationDispatcher dispatcher;

  @BeforeEach
  void unwrapDispatcher() {
    dispatcher = AopTestUtils.getUltimateTargetObject(dispatcherProxy);
    TenantContext.set(TENANT);
  }

  @Test
  void targets_minus_confirmed_and_sender_ignoring_board_mute() throws Exception {
    long author = human(baseDsl);
    long boardId = mustReadBoard(author);
    long boardAdmin = human(baseDsl);
    long reader = human(baseDsl);
    long confirmed = human(baseDsl);
    long muted = human(baseDsl);
    long newPostOff = human(baseDsl);
    long outsideAdmin = human(baseDsl);
    long agent = createAgentUserWithMembership("board-remind");
    for (long userId : List.of(boardAdmin, reader, confirmed, muted, newPostOff, agent)) {
      member(baseDsl, boardId, userId);
    }
    admin(baseDsl, boardId, boardAdmin);
    admin(baseDsl, boardId, outsideAdmin);
    baseDsl
        .insertInto(BOARD_MUTE)
        .set(BOARD_MUTE.BOARD_ID, boardId)
        .set(BOARD_MUTE.USER_ID, muted)
        .execute();
    settings.upsertCell(
        newPostOff, NotificationSettingItem.BOARD_NEW_POST, NotificationActor.HUMAN, false);
    long postId = mustReadPost(boardId, author, "점검 안내");
    readStatus.confirm(postId, confirmed);

    // 관리자(대상이면서 아직 안 읽음)가 보내면 본인은 빠진다.
    JsonNode result = body(remind(boardAdmin, postId), 200);
    deliver();

    assertThat(result.get("recipientCount").asInt()).isEqualTo(3);
    assertThat(recipients(postId)).containsExactlyInAnyOrder(reader, muted, newPostOff);
    var row =
        baseDsl.selectFrom(NOTIFICATION).where(NOTIFICATION.RECIPIENT_ID.eq(reader)).fetchSingle();
    assertThat(row.getType()).isEqualTo("BOARD_POST_REMINDED");
    assertThat(row.getActorId()).isEqualTo(boardAdmin);
    assertThat(pushEvent().recipientIds()).containsExactlyInAnyOrder(reader, muted, newPostOff);
  }

  @Test
  void notification_setting_off_is_respected() throws Exception {
    long author = human(baseDsl);
    long boardId = mustReadBoard(author);
    long appOff = human(baseDsl);
    long itemOff = human(baseDsl);
    long on = human(baseDsl);
    List.of(appOff, itemOff, on).forEach(u -> member(baseDsl, boardId, u));
    settings.upsertApp(appOff, NotificationApp.BOARD, false);
    settings.upsertCell(
        itemOff, NotificationSettingItem.BOARD_MUST_READ_REMINDER, NotificationActor.HUMAN, false);
    long postId = mustReadPost(boardId, author, "점검 안내");

    // 알림이 실제로 갈 사람만 센다.
    assertThat(body(remind(author, postId), 200).get("recipientCount").asInt()).isEqualTo(1);
    deliver();

    assertThat(recipients(postId)).containsExactly(on);
  }

  /** 안 읽은 사람이 모두 알림을 껐으면 보낼 사람이 없다 — 400 이고 하루치를 쓰지 않으며, 현황도 보낼 수 없다고 알린다. */
  @Test
  void everyone_turned_off_is_rejected_without_spending_the_day() throws Exception {
    long author = human(baseDsl);
    long boardId = mustReadBoard(author);
    long off = human(baseDsl);
    member(baseDsl, boardId, off);
    long postId = mustReadPost(boardId, author, "점검 안내");
    assertThat(readStatus.readStatus(postId, author).canRemind()).isTrue();

    settings.upsertCell(
        off, NotificationSettingItem.BOARD_MUST_READ_REMINDER, NotificationActor.HUMAN, false);

    assertThat(readStatus.readStatus(postId, author).canRemind()).isFalse();
    body(remind(author, postId), 400);
    assertThat(lastRemindedOn(postId)).isNull();
    assertThat(reminded()).isEmpty();
  }

  @Test
  void once_per_day_and_version_and_updated_at_stay() throws Exception {
    long author = human(baseDsl);
    long boardId = mustReadBoard(author);
    member(baseDsl, boardId, human(baseDsl));
    long postId = mustReadPost(boardId, author, "점검 안내");

    body(remind(author, postId), 200);
    JsonNode again = body(remind(author, postId), 409);

    assertThat(again.get("errors").get("code").asString()).isEqualTo("BOARD_POST_ALREADY_REMINDED");
    assertThat(reminded()).hasSize(1);
    assertThat(lastRemindedOn(postId)).isEqualTo(today());
    var row = baseDsl.selectFrom(BOARD_POST).where(BOARD_POST.ID.eq(postId)).fetchSingle();
    assertThat(row.getVersion()).isZero();
    assertThat(row.getUpdatedAt().toInstant()).isEqualTo(FIXED.toInstant());

    // 어제 보냈으면 오늘 다시 보낼 수 있다.
    lastReminded(postId, today().minusDays(1));
    body(remind(author, postId), 200);
    assertThat(lastRemindedOn(postId)).isEqualTo(today());
    assertThat(reminded()).hasSize(2);
  }

  /** 하루 한 번은 필독을 껐다가 다시 켜 새로 요청해도 그대로다 — 되풀이해 몇 번이고 보낼 수 없게. 다음 날에는 보낼 수 있다. */
  @Test
  void reopening_on_the_same_day_keeps_the_daily_limit() throws Exception {
    long author = human(baseDsl);
    long boardId = mustReadBoard(author);
    member(baseDsl, boardId, human(baseDsl));
    long postId = mustReadPost(boardId, author, "점검 안내");
    body(remind(author, postId), 200);

    saveMustRead(postId, author, 0L, null);
    saveMustRead(postId, author, 1L, today());

    body(remind(author, postId), 409);
    assertThat(readStatus.readStatus(postId, author).canRemind()).isFalse();
    assertThat(reminded()).hasSize(1);

    lastReminded(postId, today().minusDays(1));
    body(remind(author, postId), 200);
  }

  @Test
  void no_recipient_or_expired_is_rejected_without_spending_the_day() throws Exception {
    long author = human(baseDsl);
    long boardId = mustReadBoard(author);
    long alone = mustReadPost(boardId, author, "혼자");

    for (LocalDate before : new LocalDate[] {null, today().minusDays(1)}) {
      lastReminded(alone, before);
      body(remind(author, alone), 400);
      assertThat(lastRemindedOn(alone)).isEqualTo(before);
    }

    member(baseDsl, boardId, human(baseDsl));
    long expired = mustReadPost(boardId, author, "지난 글");
    baseDsl
        .update(BOARD_POST)
        .set(BOARD_POST.MUST_READ_UNTIL, today().minusDays(1))
        .where(BOARD_POST.ID.eq(expired))
        .execute();
    for (LocalDate before : new LocalDate[] {null, today().minusDays(1)}) {
      lastReminded(expired, before);
      body(remind(author, expired), 400);
      assertThat(lastRemindedOn(expired)).isEqualTo(before);
    }
    assertThat(reminded()).isEmpty();
  }

  @Test
  void only_author_or_manager_with_read_status_may_remind() throws Exception {
    long author = human(baseDsl);
    long boardId = mustReadBoard(author);
    long reader = human(baseDsl);
    long outsider = human(baseDsl);
    member(baseDsl, boardId, reader);
    long postId = mustReadPost(boardId, author, "점검 안내");

    body(remind(reader, postId), 403);
    body(remind(outsider, postId), 403);
    body(remind(author, 999_999_999L), 404);

    baseDsl
        .update(BOARD)
        .set(BOARD.READ_STATUS_ENABLED, false)
        .where(BOARD.ID.eq(boardId))
        .execute();
    body(remind(author, postId), 403);
    assertThat(lastRemindedOn(postId)).isNull();
    assertThat(reminded()).isEmpty();
  }

  @Test
  void push_text_and_link() throws Exception {
    long author = human(baseDsl);
    long boardId = mustReadBoard(author);
    baseDsl.update(BOARD).set(BOARD.NAME, "공지사항").where(BOARD.ID.eq(boardId)).execute();
    baseDsl.update(USER).set(USER.NAME, "홍길동").where(USER.ID.eq(author)).execute();
    member(baseDsl, boardId, human(baseDsl));
    long postId = mustReadPost(boardId, author, "점검 안내");

    body(remind(author, postId), 200);
    deliver();

    PushMessage message = pushContent.forInbox(pushEvent());
    assertThat(message.title()).isEqualTo("홍길동님이 「공지사항」의 필독 글 확인을 요청했습니다");
    assertThat(message.body()).isEqualTo("점검 안내");
    assertThat(message.url()).isEqualTo("/board/posts/" + postId);
  }

  @Test
  void losing_scope_hides_the_reminder() throws Exception {
    long author = human(baseDsl);
    long boardId = mustReadBoard(author);
    long reader = human(baseDsl);
    member(baseDsl, boardId, reader);
    long postId = mustReadPost(boardId, author, "점검 안내");
    body(remind(author, postId), 200);
    deliver();
    TenantContext.set(TENANT);

    NotificationResponse seen = notifications.listRecent(reader, 20, 0).getFirst();
    assertThat(seen.type()).isEqualTo("BOARD_POST_REMINDED");
    assertThat(seen.boardPostId()).isEqualTo(postId);
    assertThat(notifications.countUnread(reader)).isEqualTo(1);

    baseDsl.deleteFrom(BOARD_MEMBER).where(BOARD_MEMBER.USER_ID.eq(reader)).execute();

    assertThat(notifications.listRecent(reader, 20, 0)).isEmpty();
    assertThat(notifications.countUnread(reader)).isZero();
  }

  /**
   * 앞 요청이 커밋하기 전에 온 두 번째 요청은 글 행에서 기다렸다가 409 — 읽고 나서 판정하면 둘 다 성공한다. 커밋 뒤 리스너 배선도 함께 본다(실제 트랜잭션이 필요해
   * 테스트 트랜잭션을 끈다).
   */
  @Test
  @Transactional(propagation = Propagation.NOT_SUPPORTED)
  void concurrent_requests_succeed_exactly_once() throws Exception {
    long[] seeded =
        callInTenant(
            TENANT,
            () -> {
              long author = human(baseDsl);
              long boardId = mustReadBoard(author);
              long reader = human(baseDsl);
              member(baseDsl, boardId, reader);
              long postId = mustReadPost(boardId, author, "동시");
              long boardAdmin =
                  baseDsl
                      .select(BOARD_ADMIN.USER_ID)
                      .from(BOARD_ADMIN)
                      .where(BOARD_ADMIN.BOARD_ID.eq(boardId))
                      .fetchSingle(BOARD_ADMIN.USER_ID);
              return new long[] {boardId, author, reader, postId, boardAdmin};
            });
    long boardId = seeded[0];
    long author = seeded[1];
    long reader = seeded[2];
    long postId = seeded[3];
    long boardAdmin = seeded[4];
    ExecutorService other = Executors.newSingleThreadExecutor();
    try {
      Future<?> second =
          new TransactionTemplate(txManager)
              .execute(
                  tx -> {
                    assertThat(readStatus.remind(postId, author).recipientCount()).isEqualTo(1);
                    Future<?> waiting =
                        other.submit(
                            () -> callInTenant(TENANT, () -> readStatus.remind(postId, author)));
                    // 첫 트랜잭션이 잡은 글 행에서 기다린다.
                    assertThatThrownBy(() -> waiting.get(1, TimeUnit.SECONDS))
                        .isInstanceOf(TimeoutException.class);
                    return waiting;
                  });

      assertThatThrownBy(() -> second.get(10, TimeUnit.SECONDS))
          .isInstanceOf(ExecutionException.class)
          .hasCauseInstanceOf(BoardPostAlreadyRemindedException.class);

      // 리스너는 비동기다 — 성공한 요청의 알림이 올 때까지 기다린다.
      long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(10);
      while (callInTenant(TENANT, () -> recipients(postId)).isEmpty()
          && System.nanoTime() < deadline) {
        Thread.sleep(20);
      }
      assertThat(callInTenant(TENANT, () -> recipients(postId))).containsExactly(reader);
    } finally {
      other.shutdownNow();
      cleanupInTenant(
          TENANT,
          () -> {
            baseDsl.deleteFrom(BOARD).where(BOARD.ID.eq(boardId)).execute();
            baseDsl.deleteFrom(USER).where(USER.ID.in(author, reader, boardAdmin)).execute();
          });
    }
  }

  /** 앞선 거래가 끝나기를 기다린 요청은 잠근 뒤의 상태로 판정한다 — 그사이 지워진 글의 다시 알림은 409 가 아니라 없음, 그사이 꺼진 기능은 400. */
  @Test
  @Transactional(propagation = Propagation.NOT_SUPPORTED)
  void waiting_requests_judge_by_the_state_after_the_lock() throws Exception {
    long[] seeded =
        callInTenant(
            TENANT,
            () -> {
              long author = human(baseDsl);
              long boardId = mustReadBoard(author);
              long reader = human(baseDsl);
              member(baseDsl, boardId, reader);
              long boardAdmin =
                  baseDsl
                      .select(BOARD_ADMIN.USER_ID)
                      .from(BOARD_ADMIN)
                      .where(BOARD_ADMIN.BOARD_ID.eq(boardId))
                      .fetchSingle(BOARD_ADMIN.USER_ID);
              return new long[] {
                boardId, author, reader, mustReadPost(boardId, author, "대기"), boardAdmin
              };
            });
    long boardId = seeded[0];
    long author = seeded[1];
    long postId = seeded[3];
    PostNotice later = new PostNotice(today().plusDays(1), null);
    try {
      assertThat(
              RowLockWaits.race(
                  txManager,
                  TENANT,
                  () -> mustReadEnabled(boardId, false),
                  () ->
                      posts.update(
                          postId,
                          author,
                          new SavePostRequest("대기", "본문", null, 0L, later, null, null, null))))
          .isInstanceOf(IllegalArgumentException.class)
          .hasToString("java.lang.IllegalArgumentException: 이 게시판은 필독 지정을 쓰지 않습니다");
      callInTenant(TENANT, () -> mustReadEnabled(boardId, true));
      assertThat(
              RowLockWaits.race(
                  txManager,
                  TENANT,
                  () -> mustReadEnabled(boardId, false),
                  () ->
                      posts.create(
                          boardId,
                          author,
                          new SavePostRequest("새 글", "본문", null, null, later, null, null, null))))
          .isInstanceOf(IllegalArgumentException.class)
          .hasToString("java.lang.IllegalArgumentException: 이 게시판은 필독 지정을 쓰지 않습니다");
      callInTenant(TENANT, () -> mustReadEnabled(boardId, true));
      assertThat(
              RowLockWaits.race(
                  txManager,
                  TENANT,
                  () -> baseDsl.deleteFrom(BOARD_POST).where(BOARD_POST.ID.eq(postId)).execute(),
                  () -> readStatus.remind(postId, author)))
          .isInstanceOf(BoardPostNotFoundException.class);
    } finally {
      cleanupInTenant(
          TENANT,
          () -> {
            baseDsl.deleteFrom(BOARD).where(BOARD.ID.eq(boardId)).execute();
            baseDsl.deleteFrom(USER).where(USER.ID.in(author, seeded[2], seeded[4])).execute();
          });
    }
  }

  /* ───────── 심기·실행 ───────── */

  /** 글쓴이만 지정한 MEMBERS 게시판(필독·읽음 현황 켬). 관리자는 범위 밖의 따로 둔 사람이다. */
  private long mustReadBoard(long author) {
    long id = board(baseDsl, "필독 " + System.nanoTime(), "MEMBERS", null);
    admin(baseDsl, id, human(baseDsl));
    member(baseDsl, id, author);
    baseDsl
        .update(BOARD)
        .set(BOARD.MUST_READ_ENABLED, true)
        .set(BOARD.READ_STATUS_ENABLED, true)
        .where(BOARD.ID.eq(id))
        .execute();
    return id;
  }

  /** 오늘까지 필독인 글을 행으로 심는다 — 새 글 알림 없이, 수정 시각은 고정값. */
  private long mustReadPost(long boardId, long authorId, String title) {
    int postNo = baseDsl.fetchCount(BOARD_POST, BOARD_POST.BOARD_ID.eq(boardId)) + 1;
    long postId =
        baseDsl
            .insertInto(BOARD_POST)
            .set(BOARD_POST.BOARD_ID, boardId)
            .set(BOARD_POST.POST_NO, postNo)
            .set(BOARD_POST.TITLE, title)
            .set(BOARD_POST.BODY, "본문")
            .set(BOARD_POST.AUTHOR_ID, authorId)
            .set(BOARD_POST.MUST_READ_UNTIL, today())
            .set(BOARD_POST.UPDATED_AT, FIXED)
            .returning(BOARD_POST.ID)
            .fetchOne()
            .getId();
    // 실제 글쓰기처럼 글쓴이는 확인된 상태로 둔다.
    baseDsl
        .insertInto(BOARD_POST_CONFIRMATION)
        .set(BOARD_POST_CONFIRMATION.POST_ID, postId)
        .set(BOARD_POST_CONFIRMATION.USER_ID, authorId)
        .execute();
    return postId;
  }

  /** 필독 끝 날짜만 바꿔 저장한다. */
  private void saveMustRead(long postId, long author, long version, LocalDate until) {
    posts.update(
        postId,
        author,
        new SavePostRequest(
            "점검 안내", "본문", null, version, new PostNotice(until, null), null, null, null));
  }

  private int mustReadEnabled(long boardId, boolean enabled) {
    return baseDsl
        .update(BOARD)
        .set(BOARD.MUST_READ_ENABLED, enabled)
        .where(BOARD.ID.eq(boardId))
        .execute();
  }

  private static LocalDate today() {
    return LocalDate.now(ZoneId.of("Asia/Seoul"));
  }

  private void lastReminded(long postId, LocalDate date) {
    baseDsl
        .update(BOARD_POST)
        .set(BOARD_POST.LAST_REMINDED_ON, date)
        .where(BOARD_POST.ID.eq(postId))
        .execute();
  }

  private LocalDate lastRemindedOn(long postId) {
    return baseDsl
        .select(BOARD_POST.LAST_REMINDED_ON)
        .from(BOARD_POST)
        .where(BOARD_POST.ID.eq(postId))
        .fetchSingle(BOARD_POST.LAST_REMINDED_ON);
  }

  private ResultActions remind(long userId, long postId) throws Exception {
    return mockMvc.perform(
        post("/api/v1/board-posts/" + postId + "/remind")
            .header(
                "Authorization",
                "Bearer "
                    + jwtTokenProvider.generateAccessToken(userId, "user-" + userId, TENANT)));
  }

  private JsonNode body(ResultActions result, int expectedStatus) throws Exception {
    return objectMapper.readTree(
        result
            .andExpect(status().is(expectedStatus))
            .andReturn()
            .getResponse()
            .getContentAsString());
  }

  /** 게시판이 낸 마지막 이벤트를 알림 리스너에 넘긴다. */
  private void deliver() {
    dispatcher.onBoardPostReminded(reminded().getLast());
  }

  private List<BoardPostRemindedEvent> reminded() {
    return events.stream(BoardPostRemindedEvent.class).toList();
  }

  private InboxPushRequestedEvent pushEvent() {
    return events.stream(InboxPushRequestedEvent.class).toList().getLast();
  }

  private List<Long> recipients(long postId) {
    return baseDsl
        .select(NOTIFICATION.RECIPIENT_ID)
        .from(NOTIFICATION)
        .where(NOTIFICATION.BOARD_POST_ID.eq(postId))
        .fetch(NOTIFICATION.RECIPIENT_ID);
  }
}
