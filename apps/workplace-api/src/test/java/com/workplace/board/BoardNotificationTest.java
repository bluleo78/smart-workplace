package com.workplace.board;

import static com.workplace.board.BoardFixtures.admin;
import static com.workplace.board.BoardFixtures.board;
import static com.workplace.board.BoardFixtures.department;
import static com.workplace.board.BoardFixtures.human;
import static com.workplace.board.BoardFixtures.join;
import static com.workplace.board.BoardFixtures.manager;
import static com.workplace.board.BoardFixtures.member;
import static com.workplace.board.BoardFixtures.memberGroup;
import static com.workplace.jooq.Tables.BOARD;
import static com.workplace.jooq.Tables.BOARD_MEMBER;
import static com.workplace.jooq.Tables.BOARD_MUTE;
import static com.workplace.jooq.Tables.NOTIFICATION;
import static com.workplace.jooq.Tables.USER;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.board.dto.CreatePostDraftRequest;
import com.workplace.board.dto.SavePostRequest;
import com.workplace.board.outbound.BoardPostCreatedEvent;
import com.workplace.board.outbound.BoardPostDraftCreatedEvent;
import com.workplace.board.service.BoardPostDraftService;
import com.workplace.board.service.BoardPostService;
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
import com.workplace.support.SqlStatementCounter;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.event.ApplicationEvents;
import org.springframework.test.context.event.RecordApplicationEvents;
import org.springframework.test.util.AopTestUtils;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 새 글 알림(WP-3158) — 받는 사람(범위 안 사람·관리자, 쓴 사람·끈 사람·AI 제외), 알림 설정, 한 번에 여러 행 넣기, 읽을 수 없게 된 알림 숨김, 푸시
 * 문구.
 *
 * <p>@Transactional: 커밋 뒤(AFTER_COMMIT) 리스너는 테스트 트랜잭션 안에서 발화하지 않으므로, 게시판이 낸 이벤트를 꺼내 리스너 본문(@Async
 * 프록시를 벗긴 대상)을 같은 스레드에서 직접 부른다.
 */
@Transactional
@RecordApplicationEvents
class BoardNotificationTest extends IntegrationTestBase {

  @Autowired private BoardPostService posts;
  @Autowired private BoardPostDraftService drafts;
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
    TenantContext.set(1L);
  }

  @Test
  void scope_members_notified_except_author_muted_and_agents() {
    long boardId = board(baseDsl, "공지", "MEMBERS", null);
    long author = human(baseDsl);
    long reader = human(baseDsl);
    long muted = human(baseDsl);
    long outsideAdmin = human(baseDsl);
    long agent = createAgentUserWithMembership("board-notify");
    member(baseDsl, boardId, author);
    member(baseDsl, boardId, reader);
    member(baseDsl, boardId, muted);
    member(baseDsl, boardId, agent);
    admin(baseDsl, boardId, outsideAdmin);
    baseDsl
        .insertInto(BOARD_MUTE)
        .set(BOARD_MUTE.BOARD_ID, boardId)
        .set(BOARD_MUTE.USER_ID, muted)
        .execute();

    long postId = publish(boardId, author, "점검 안내");

    assertThat(recipients(postId)).containsExactlyInAnyOrder(reader, outsideAdmin);
    var row =
        baseDsl.selectFrom(NOTIFICATION).where(NOTIFICATION.RECIPIENT_ID.eq(reader)).fetchSingle();
    assertThat(row.getType()).isEqualTo("BOARD_POST_CREATED");
    assertThat(row.getActorId()).isEqualTo(author);
    assertThat(row.getIssueId()).isNull();
    assertThat(row.getReadAt()).isNull();
  }

  @Test
  void sub_department_member_notified() {
    long dept = department(baseDsl, "개발본부", null);
    long sub = department(baseDsl, "플랫폼팀", dept);
    long boardId = board(baseDsl, "본부 소식", "DEPARTMENT", dept);
    long author = human(baseDsl);
    long inSub = human(baseDsl);
    join(baseDsl, dept, author);
    join(baseDsl, sub, inSub);

    long postId = publish(boardId, author, "회의");

    assertThat(recipients(postId)).containsExactly(inSub);
  }

  @Test
  void recipient_in_two_member_groups_notified_once() {
    long first = department(baseDsl, "기획팀", null);
    long second = department(baseDsl, "디자인팀", null);
    long boardId = board(baseDsl, "협업", "MEMBERS", null);
    long author = human(baseDsl);
    long both = human(baseDsl);
    member(baseDsl, boardId, author);
    member(baseDsl, boardId, both);
    memberGroup(baseDsl, boardId, first);
    memberGroup(baseDsl, boardId, second);
    join(baseDsl, first, both);
    join(baseDsl, second, both);

    long postId = publish(boardId, author, "일정");

    assertThat(recipients(postId)).containsExactly(both);
  }

  @Test
  void app_switch_off_blocks() {
    long boardId = board(baseDsl, "공지", "MEMBERS", null);
    long author = human(baseDsl);
    long appOff = human(baseDsl);
    long itemOff = human(baseDsl);
    long on = human(baseDsl);
    List.of(author, appOff, itemOff, on).forEach(u -> member(baseDsl, boardId, u));
    settings.upsertApp(appOff, NotificationApp.BOARD, false);
    settings.upsertCell(
        itemOff, NotificationSettingItem.BOARD_NEW_POST, NotificationActor.HUMAN, false);

    long postId = publish(boardId, author, "점검 안내");

    assertThat(recipients(postId)).containsExactly(on);
    assertThat(pushEvent().recipientIds()).containsExactly(on);
  }

  @Test
  void losing_scope_hides_row_and_unread_count() {
    long boardId = board(baseDsl, "비밀", "MEMBERS", null);
    long author = human(baseDsl);
    long reader = human(baseDsl);
    member(baseDsl, boardId, author);
    member(baseDsl, boardId, reader);
    admin(baseDsl, boardId, author);
    // 활성 관리자가 없는 게시판 — board:manage 만으로 읽을 수 있다.
    long orphanId = board(baseDsl, "관리자 없음", "MEMBERS", null);
    long holder = manager(baseDsl);
    member(baseDsl, orphanId, author);
    member(baseDsl, orphanId, holder);
    long postId = publish(boardId, author, "점검 안내");
    publish(orphanId, author, "남은 글");

    NotificationResponse seen = notifications.listRecent(reader, 20, 0).getFirst();
    assertThat(seen.boardPostId()).isEqualTo(postId);
    assertThat(seen.boardPostTitle()).isEqualTo("점검 안내");
    assertThat(seen.boardId()).isEqualTo(boardId);
    assertThat(seen.boardName()).isEqualTo("비밀");
    assertThat(notifications.countUnread(reader)).isEqualTo(1);

    baseDsl.deleteFrom(BOARD_MEMBER).where(BOARD_MEMBER.USER_ID.in(reader, holder)).execute();

    assertThat(notifications.listRecent(reader, 20, 0)).isEmpty();
    assertThat(notifications.countUnread(reader)).isZero();
    assertThat(notifications.listRecent(holder, 20, 0))
        .extracting(NotificationResponse::boardPostTitle)
        .containsExactly("남은 글");
    assertThat(notifications.countUnread(holder)).isEqualTo(1);
    // 보관함도 같은 조건 — 안 보이는 알림은 「읽은 알림 보관」에도 들지 않는다.
    notifications.markAllRead(reader);
    assertThat(notifications.archiveRead(reader)).isEmpty();
    notifications.markAllRead(holder);
    assertThat(notifications.archiveRead(holder)).hasSize(1);
    assertThat(notifications.listArchived(holder, 20, 0, null)).hasSize(1);
  }

  @Test
  void deleting_post_removes_rows() {
    long boardId = board(baseDsl, "공지", "MEMBERS", null);
    long author = human(baseDsl);
    long reader = human(baseDsl);
    member(baseDsl, boardId, author);
    member(baseDsl, boardId, reader);
    long postId = publish(boardId, author, "점검 안내");
    assertThat(recipients(postId)).containsExactly(reader);

    posts.delete(postId, author);

    assertThat(baseDsl.fetchCount(NOTIFICATION, NOTIFICATION.RECIPIENT_ID.eq(reader))).isZero();
  }

  @Test
  void many_recipients_use_single_insert() {
    long boardId = board(baseDsl, "공지", "MEMBERS", null);
    long author = human(baseDsl);
    member(baseDsl, boardId, author);
    List<Long> readers = new ArrayList<>();
    for (int i = 0; i < 50; i++) {
      long reader = human(baseDsl);
      member(baseDsl, boardId, reader);
      readers.add(reader);
    }
    long postId = posts.create(boardId, author, request("점검 안내")).id();
    BoardPostCreatedEvent created = created().getLast();

    List<String> sqls =
        SqlStatementCounter.statements(baseDsl, () -> dispatcher.onBoardPostCreated(created));

    assertThat(recipients(postId)).containsExactlyInAnyOrderElementsOf(readers);
    // 문장 수만으로는 JDBC 배치(한 번 실행에 마지막 한 행짜리 문장만 잡힌다)를 가르지 못해, 그 한 문장이 50행을 담았는지까지 본다.
    List<String> inserts =
        sqls.stream().filter(s -> s.toLowerCase(Locale.ROOT).startsWith("insert into")).toList();
    assertThat(inserts).hasSize(1);
    String rows = inserts.getFirst().split(" values ", 2)[1];
    assertThat(rows.chars().filter(c -> c == '(').count()).isEqualTo(50);
  }

  @Test
  void push_title_and_url() {
    long boardId = board(baseDsl, "사내 공지", "MEMBERS", null);
    long author = human(baseDsl);
    baseDsl.update(USER).set(USER.NAME, "홍길동").where(USER.ID.eq(author)).execute();
    long reader = human(baseDsl);
    member(baseDsl, boardId, author);
    member(baseDsl, boardId, reader);

    long postId = publish(boardId, author, "점검 안내");

    PushMessage message = pushContent.forInbox(pushEvent());
    assertThat(message.title()).isEqualTo("홍길동님이 「사내 공지」에 글을 올렸습니다");
    assertThat(message.body()).isEqualTo("점검 안내");
    assertThat(message.url()).isEqualTo("/board/posts/" + postId);
  }

  @Test
  void editing_post_sends_nothing() {
    long boardId = board(baseDsl, "공지", "MEMBERS", null);
    long author = human(baseDsl);
    long reader = human(baseDsl);
    member(baseDsl, boardId, author);
    member(baseDsl, boardId, reader);
    long postId = publish(boardId, author, "점검 안내");

    posts.update(
        postId, author, new SavePostRequest("고친 제목", "고친 본문", null, 0L, null, null, null, null));

    assertThat(created()).hasSize(1);
    assertThat(recipients(postId)).containsExactly(reader);
  }

  /* ───────── 작성자·작성일 지정(WP-3446) ───────── */

  @Test
  void chosen_author_is_actor_and_neither_author_nor_registrar_is_notified() {
    long boardId = board(baseDsl, "공지", "MEMBERS", null);
    long registrar = manager(baseDsl);
    long author = human(baseDsl);
    long reader = human(baseDsl);
    List.of(registrar, author, reader).forEach(u -> member(baseDsl, boardId, u));

    long postId =
        posts
            .create(
                boardId,
                registrar,
                new SavePostRequest("대신 등록", "본문", null, null, null, null, author, null))
            .id();
    dispatcher.onBoardPostCreated(created().getLast());

    assertThat(created().getLast().actorId()).isEqualTo(author);
    assertThat(recipients(postId)).containsExactly(reader);
  }

  @Test
  void dated_post_and_authorship_edit_send_nothing() {
    long boardId = board(baseDsl, "공지", "MEMBERS", null);
    long registrar = manager(baseDsl);
    long author = human(baseDsl);
    long reader = human(baseDsl);
    List.of(registrar, author, reader).forEach(u -> member(baseDsl, boardId, u));
    OffsetDateTime past = OffsetDateTime.parse("2024-03-04T09:30:00+09:00");

    long postId =
        posts
            .create(
                boardId,
                registrar,
                new SavePostRequest("옛 글", "본문", null, null, null, null, null, past))
            .id();
    assertThat(created()).isEmpty();

    posts.update(
        postId,
        registrar,
        new SavePostRequest("옛 글", "본문", null, 0L, null, null, author, past.minusDays(1)));
    assertThat(created()).isEmpty();
  }

  /** 커밋 뒤 리스너 배선 — 커밋한 글만 알리고, 되돌린 글은 알리지 않는다(실제 트랜잭션이 필요해 테스트 트랜잭션을 끈다). */
  @Test
  @Transactional(propagation = Propagation.NOT_SUPPORTED)
  void notifies_after_commit_only() throws Exception {
    long[] seeded =
        callInTenant(
            1L,
            () -> {
              long boardId = board(baseDsl, "커밋 확인", "MEMBERS", null);
              long author = human(baseDsl);
              long reader = human(baseDsl);
              member(baseDsl, boardId, author);
              member(baseDsl, boardId, reader);
              admin(baseDsl, boardId, author);
              return new long[] {boardId, author, reader};
            });
    long boardId = seeded[0];
    long author = seeded[1];
    long reader = seeded[2];
    TransactionTemplate tx = new TransactionTemplate(txManager);
    try {
      tx.executeWithoutResult(
          status -> {
            posts.create(boardId, author, request("되돌린 글"));
            status.setRollbackOnly();
          });
      long postId = tx.execute(status -> posts.create(boardId, author, request("남는 글")).id());

      // 리스너는 비동기다 — 커밋한 글의 알림이 올 때까지 기다린다.
      long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(10);
      while (callInTenant(1L, () -> recipients(postId)).isEmpty() && System.nanoTime() < deadline) {
        Thread.sleep(20);
      }

      assertThat(callInTenant(1L, () -> recipients(postId))).containsExactly(reader);
      assertThat(
              callInTenant(
                  1L, () -> baseDsl.fetchCount(NOTIFICATION, NOTIFICATION.RECIPIENT_ID.eq(reader))))
          .isEqualTo(1);
    } finally {
      cleanupInTenant(
          1L,
          () -> {
            baseDsl.deleteFrom(BOARD).where(BOARD.ID.eq(boardId)).execute();
            baseDsl.deleteFrom(USER).where(USER.ID.in(author, reader)).execute();
          });
    }
  }

  /* ───────── 초안 확인 부탁(WP-3169) ───────── */

  @Test
  void ai_draft_notifies_only_reviewer_even_if_board_muted() {
    long boardId = board(baseDsl, "사내 공지", "COMPANY", null);
    long reviewer = human(baseDsl);
    long bystander = human(baseDsl);
    admin(baseDsl, boardId, bystander);
    long agent = createAgentUserWithMembership("draft-notify");
    baseDsl
        .insertInto(BOARD_MUTE)
        .set(BOARD_MUTE.BOARD_ID, boardId)
        .set(BOARD_MUTE.USER_ID, reviewer)
        .execute();

    long draftId = draft(boardId, agent, reviewer, "점검 안내");

    assertThat(draftRecipients(draftId)).containsExactly(reviewer);
    NotificationResponse seen = notifications.listRecent(reviewer, 20, 0).getFirst();
    assertThat(seen.type()).isEqualTo("BOARD_POST_DRAFT_REVIEW");
    assertThat(seen.boardPostDraftId()).isEqualTo(draftId);
    assertThat(seen.boardPostId()).isNull();
    assertThat(seen.boardPostTitle()).isEqualTo("점검 안내");
    assertThat(seen.boardId()).isEqualTo(boardId);
    assertThat(seen.boardName()).isEqualTo("사내 공지");
    assertThat(seen.actorId()).isEqualTo(agent);
    assertThat(seen.actorKind()).isEqualTo("AGENT");
    assertThat(notifications.countUnread(reviewer)).isEqualTo(1);

    InboxPushRequestedEvent push = pushEvent();
    assertThat(push.recipientIds()).containsExactly(reviewer);
    PushMessage message = pushContent.forInbox(push);
    assertThat(message.title()).endsWith("님이 「사내 공지」 글 초안 확인을 부탁했습니다");
    assertThat(message.body()).isEqualTo("점검 안내");
    assertThat(message.url()).isEqualTo("/board/drafts/" + draftId);
  }

  @Test
  void own_draft_sends_nothing() {
    long boardId = board(baseDsl, "공지", "COMPANY", null);
    long person = human(baseDsl);

    drafts.create(boardId, person, new CreatePostDraftRequest("내 초안", "본문", null));

    assertThat(events.stream(BoardPostDraftCreatedEvent.class)).isEmpty();
    assertThat(notifications.listRecent(person, 20, 0)).isEmpty();
  }

  @Test
  void draft_setting_off_blocks() {
    long boardId = board(baseDsl, "공지", "COMPANY", null);
    long appOff = human(baseDsl);
    long itemOff = human(baseDsl);
    long agent = createAgentUserWithMembership("draft-notify");
    settings.upsertApp(appOff, NotificationApp.BOARD, false);
    // 만든 쪽이 AI 라 「AI가」 칸을 끈다.
    settings.upsertCell(
        itemOff, NotificationSettingItem.BOARD_DRAFT_REVIEW, NotificationActor.AGENT, false);

    long first = draft(boardId, agent, appOff, "하나");
    long second = draft(boardId, agent, itemOff, "둘");

    assertThat(draftRecipients(first)).isEmpty();
    assertThat(draftRecipients(second)).isEmpty();
    assertThat(events.stream(InboxPushRequestedEvent.class)).isEmpty();
  }

  @Test
  void draft_row_is_visible_to_reviewer_only() {
    long boardId = board(baseDsl, "비밀", "COMPANY", null);
    long reviewer = human(baseDsl);
    long stranger = human(baseDsl);
    long agent = createAgentUserWithMembership("draft-notify");
    long draftId = draft(boardId, agent, reviewer, "비밀 초안");
    // 초안의 확인할 사람이 아닌 받는 사람의 행 — 제목이 새지 않아야 한다.
    baseDsl
        .insertInto(NOTIFICATION)
        .set(NOTIFICATION.RECIPIENT_ID, stranger)
        .set(NOTIFICATION.ACTOR_ID, agent)
        .set(NOTIFICATION.TYPE, "BOARD_POST_DRAFT_REVIEW")
        .set(NOTIFICATION.BOARD_POST_DRAFT_ID, draftId)
        .execute();
    // 게시판을 못 읽게 돼도 확인할 사람에게는 남는다 — 초안은 그 사람에게 온 것이다.
    baseDsl.update(BOARD).set(BOARD.SCOPE, "MEMBERS").where(BOARD.ID.eq(boardId)).execute();

    assertThat(notifications.listRecent(stranger, 20, 0)).isEmpty();
    assertThat(notifications.countUnread(stranger)).isZero();
    assertThat(notifications.listRecent(reviewer, 20, 0))
        .extracting(NotificationResponse::boardPostTitle)
        .containsExactly("비밀 초안");
    assertThat(notifications.countUnread(reviewer)).isEqualTo(1);
  }

  @Test
  void publishing_or_discarding_draft_removes_notification() {
    long boardId = board(baseDsl, "공지", "COMPANY", null);
    long reviewer = human(baseDsl);
    long agent = createAgentUserWithMembership("draft-notify");
    long published = draft(boardId, agent, reviewer, "게시할 초안");
    long discarded = draft(boardId, agent, reviewer, "버릴 초안");
    assertThat(notifications.countUnread(reviewer)).isEqualTo(2);

    posts.create(
        boardId,
        reviewer,
        new SavePostRequest("게시", "본문", null, null, null, published, null, null));
    drafts.discard(discarded, reviewer);

    assertThat(notifications.listRecent(reviewer, 20, 0)).isEmpty();
    assertThat(notifications.countUnread(reviewer)).isZero();
  }

  /* ───────── 실행 ───────── */

  /** 글을 쓰고 게시판이 낸 이벤트를 알림 리스너에 넘긴다. */
  private long publish(long boardId, long authorId, String title) {
    long postId = posts.create(boardId, authorId, request(title)).id();
    dispatcher.onBoardPostCreated(created().getLast());
    return postId;
  }

  /** AI 가 초안을 만들고 게시판이 낸 이벤트를 알림 리스너에 넘긴다. */
  private long draft(long boardId, long agentId, long reviewerId, String title) {
    String username =
        baseDsl
            .select(USER.USERNAME)
            .from(USER)
            .where(USER.ID.eq(reviewerId))
            .fetchSingle()
            .value1();
    long draftId =
        drafts.create(boardId, agentId, new CreatePostDraftRequest(title, "본문", username)).id();
    dispatcher.onBoardPostDraftCreated(
        events.stream(BoardPostDraftCreatedEvent.class).toList().getLast());
    return draftId;
  }

  private List<Long> draftRecipients(long draftId) {
    return baseDsl
        .select(NOTIFICATION.RECIPIENT_ID)
        .from(NOTIFICATION)
        .where(NOTIFICATION.BOARD_POST_DRAFT_ID.eq(draftId))
        .fetch(NOTIFICATION.RECIPIENT_ID);
  }

  private static SavePostRequest request(String title) {
    return new SavePostRequest(title, "본문", null, null, null, null, null, null);
  }

  private List<BoardPostCreatedEvent> created() {
    return events.stream(BoardPostCreatedEvent.class).toList();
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
