package com.workplace.mail.service;

import static com.workplace.jooq.Tables.EMAIL_ACCOUNT;
import static com.workplace.jooq.Tables.EMAIL_MESSAGE;
import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_HISTORY;
import static com.workplace.jooq.Tables.MAIL_TODO_SUGGESTION;
import static com.workplace.jooq.Tables.NOTIFICATION;
import static com.workplace.jooq.Tables.PROJECT_STATUS;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.workplace.airun.AiCallTimeouts;
import com.workplace.airun.RoundDeadline;
import com.workplace.auth.service.AssistantResolver;
import com.workplace.auth.service.AssistantSpec;
import com.workplace.global.share.IssueIntegrationStatusPort;
import com.workplace.jooq.tables.records.MailTodoSuggestionRecord;
import com.workplace.mail.dto.MailTodoExtracted;
import com.workplace.mail.exception.MailAiException;
import com.workplace.mail.outbound.AiAgentMailClient;
import com.workplace.mail.outbound.MailAiMessages.ReplyCheckRequest;
import com.workplace.mail.outbound.MailAiMessages.ReplyCheckResult;
import com.workplace.mail.repository.EmailContentRepository;
import com.workplace.mail.repository.MailTodoSuggestionRepository;
import com.workplace.mail.service.MailAnalysisFixtures.Box;
import com.workplace.mail.service.PersonalContextFixtures.IssueSeed;
import com.workplace.support.ExternalClientMockedTestBase;
import com.workplace.support.TestFixtures;
import java.time.Clock;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.AdditionalAnswers;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Transactional;

/**
 * 회신 대기 감시(WP-2394) — 담은 회신 대기의 새 답장을 판정해 이슈를 자동 완료하거나(ANSWERED) 다음 행동만 고치고(INTERIM) 커서만
 * 옮기며(UNRELATED), 답이 없으면 3영업일 뒤 지연 알림을 한 번 낸다. ai-agent 클라이언트·비서 해석은 목이고 이슈 닫기·알림은 실제 빈을 탄다. 회로
 * 차단기는 다른 테스트와 섞이지 않게 테스트마다 새로 만든다.
 */
@Transactional
class MailTodoReplyWatchServiceTest extends ExternalClientMockedTestBase {

  private static final AssistantSpec SPEC = new AssistantSpec(5L, "claude-sonnet-4-6", "NORMAL", 8);

  /** 원본(보낸 요청) 시각 — 2026-11-30 월요일 10:00 KST. */
  private static final OffsetDateTime MONDAY_10 = OffsetDateTime.parse("2026-11-30T10:00:00+09:00");

  private static final String TITLE = "견적 회신 받기";

  @Autowired DSLContext dsl;
  @Autowired EmailContentRepository contentRepo;
  @Autowired MailTodoSuggestionRepository todoRepo;
  @Autowired MailAnalysisService analysis;
  @Autowired IssueIntegrationStatusPort issuePort;
  @Autowired ApplicationEventPublisher publisher;
  @Autowired PlatformTransactionManager txManager;
  @Autowired AiAgentMailClient mailClient;
  @Autowired AssistantResolver assistantResolver;

  /** 원본 메일 + 담은 제안 + 이슈. */
  private record Seed(Box box, long sourceId, String thread, long suggestionId, IssueSeed issue) {}

  @BeforeEach
  void setUp() {
    when(assistantResolver.resolveOrEmpty(anyLong())).thenReturn(Optional.of(SPEC));
    when(assistantResolver.hasAssistant(anyLong())).thenReturn(true);
    when(assistantResolver.resolvePersonalOrEmpty(anyLong())).thenReturn(Optional.empty());
    when(assistantResolver.resolveWorkspaceOrEmpty()).thenReturn(Optional.empty());
  }

  /** 시계를 at 에 고정한 서비스(차단기는 새로). */
  private MailTodoReplyWatchService service(OffsetDateTime at) {
    return new MailTodoReplyWatchService(
        todoRepo,
        analysis,
        issuePort,
        publisher,
        txManager,
        new MailAnalysisBreaker(),
        AiCallTimeouts.defaults(),
        Clock.fixed(at.toInstant(), ZoneOffset.UTC));
  }

  /** 원본 시각 바로 다음 날 — 지연이 나지 않는 회차. */
  private void runSoon() {
    service(MONDAY_10.plusDays(1)).runForCurrentTenant(RoundDeadline.unlimited());
  }

  private long mail(Box box, String thread, OffsetDateTime at, String from) {
    return PersonalContextFixtures.threadMail(
        dsl, contentRepo, box, box.folderId(), thread, at, from, "답장 본문입니다.");
  }

  /** 새 사용자의 원본 메일·회신 대기 제안을 만들어 이슈로 담는다. */
  private Seed seed() {
    return seed(MailAnalysisFixtures.mailbox(dsl, true));
  }

  /** 주어진 메일함에 원본 메일·회신 대기 제안을 만들어 이슈로 담는다. */
  private Seed seed(Box box) {
    String thread = "th-" + System.nanoTime();
    long source = mail(box, thread, MONDAY_10, box.address());
    todoRepo.insertExtracted(
        box.userId(),
        source,
        thread,
        List.of(new MailTodoExtracted("AWAITING_REPLY", TITLE, null, "견적 부탁드립니다")));
    long sid = todoRepo.list(box.userId(), "SUGGESTED").get(0).id();
    IssueSeed issue = PersonalContextFixtures.linkedIssue(dsl, box.userId(), source, "견적", "TODO");
    todoRepo.markAccepted(sid, issue.issueId());
    return new Seed(box, source, thread, sid, issue);
  }

  /** 원본 하루 뒤 상대(a@x.com) 답장. */
  private long reply(Seed s) {
    return mail(s.box(), s.thread(), MONDAY_10.plusHours(5), "a@x.com");
  }

  private MailTodoSuggestionRecord suggestion(long id) {
    return dsl.selectFrom(MAIL_TODO_SUGGESTION).where(MAIL_TODO_SUGGESTION.ID.eq(id)).fetchOne();
  }

  private String issueStatus(Seed s) {
    return dsl.select(ISSUE.STATUS)
        .from(ISSUE)
        .where(ISSUE.ID.eq(s.issue().issueId()))
        .fetchOne(ISSUE.STATUS);
  }

  private void closeIssueByHuman(Seed s) {
    long projectId =
        dsl.select(ISSUE.PROJECT_ID)
            .from(ISSUE)
            .where(ISSUE.ID.eq(s.issue().issueId()))
            .fetchOne(ISSUE.PROJECT_ID);
    dsl.update(ISSUE)
        .set(ISSUE.STATUS, "DONE")
        .set(ISSUE.STATUS_ID, TestFixtures.defaultStatusId(projectId, "DONE"))
        .where(ISSUE.ID.eq(s.issue().issueId()))
        .execute();
  }

  private int delayedNotices(long userId) {
    return dsl.fetchCount(
        NOTIFICATION,
        NOTIFICATION.RECIPIENT_ID.eq(userId).and(NOTIFICATION.TYPE.eq("MAIL_TODO_DELAYED")));
  }

  @Test
  void answered_reply_closes_issue_and_marks_auto_completed() {
    Seed s = seed();
    long reply = reply(s);
    when(mailClient.replyCheck(any()))
        .thenReturn(new ReplyCheckResult("ANSWERED", null, "견적서 첨부드립니다"));

    runSoon();

    ArgumentCaptor<ReplyCheckRequest> req = ArgumentCaptor.forClass(ReplyCheckRequest.class);
    verify(mailClient).replyCheck(req.capture());
    assertThat(req.getValue().request().action()).isEqualTo(TITLE);
    assertThat(req.getValue().request().evidence()).isEqualTo("견적 부탁드립니다");
    assertThat(req.getValue().reply().fromAddress()).isEqualTo("a@x.com");
    assertThat(req.getValue().reply().body()).contains("답장 본문");
    assertThat(req.getValue().assistantAgentId()).isEqualTo(SPEC.agentUserId());
    assertThat(req.getValue().timeoutMs()).isPositive();

    assertThat(issueStatus(s)).isEqualTo("DONE");
    assertThat(
            dsl.fetchExists(
                ISSUE_HISTORY,
                ISSUE_HISTORY
                    .ISSUE_ID
                    .eq(s.issue().issueId())
                    .and(ISSUE_HISTORY.EVENT_TYPE.eq("STATUS_CHANGED"))
                    .and(ISSUE_HISTORY.ACTOR_LABEL.eq("메일 자동 완료"))))
        .isTrue();
    MailTodoSuggestionRecord r = suggestion(s.suggestionId());
    assertThat(r.getAutoCompletedAt()).isNotNull();
    assertThat(r.getAutoCompleteMessageId()).isEqualTo(reply);
    assertThat(r.getAutoCompleteExcerpt()).isEqualTo("견적서 첨부드립니다");
    assertThat(r.getReplyCheckedMessageId()).isEqualTo(reply);
    assertThat(r.getAutoCloseDoneStatusId()).isNotNull();
    assertThat(r.getAutoClosePrevStatusId()).isNotNull();
  }

  @Test
  void interim_reply_keeps_open_and_updates_title_and_wait_since() {
    Seed s = seed();
    todoRepo.markDelayed(s.suggestionId(), MONDAY_10.plusDays(4));
    long reply = reply(s);
    when(mailClient.replyCheck(any()))
        .thenReturn(new ReplyCheckResult("INTERIM", "금요일까지 견적 받기", "확인 후 드리겠습니다"));

    runSoon();

    assertThat(issueStatus(s)).isEqualTo("TODO");
    MailTodoSuggestionRecord r = suggestion(s.suggestionId());
    assertThat(r.getTitle()).isEqualTo("금요일까지 견적 받기");
    assertThat(r.getWaitSince().toInstant()).isEqualTo(MONDAY_10.plusHours(5).toInstant());
    assertThat(r.getDelayedAt()).isNull();
    assertThat(r.getReplyCheckedMessageId()).isEqualTo(reply);
    assertThat(r.getAutoCompletedAt()).isNull();
  }

  @Test
  void unrelated_reply_moves_cursor_only() {
    Seed s = seed();
    long reply = reply(s);
    when(mailClient.replyCheck(any())).thenReturn(new ReplyCheckResult("UNRELATED", null, null));

    runSoon();

    assertThat(issueStatus(s)).isEqualTo("TODO");
    MailTodoSuggestionRecord r = suggestion(s.suggestionId());
    assertThat(r.getReplyCheckedMessageId()).isEqualTo(reply);
    assertThat(r.getTitle()).isEqualTo(TITLE);
    assertThat(r.getWaitSince()).isNull();
    assertThat(r.getAutoCompletedAt()).isNull();
  }

  @Test
  void same_reply_not_judged_twice() {
    Seed s = seed();
    reply(s);
    when(mailClient.replyCheck(any())).thenReturn(new ReplyCheckResult("UNRELATED", null, null));

    runSoon();
    runSoon();

    verify(mailClient, times(1)).replyCheck(any());
  }

  @Test
  void issue_closed_by_human_first_is_not_candidate() {
    Seed s = seed();
    reply(s);
    closeIssueByHuman(s);

    runSoon();

    verify(mailClient, never()).replyCheck(any());
    MailTodoSuggestionRecord r = suggestion(s.suggestionId());
    assertThat(r.getReplyCheckedMessageId()).isNull();
    assertThat(r.getAutoCompletedAt()).isNull();
  }

  /**
   * 닫을 수 없는데(완료 상태 없음) 이슈가 열려 있으면 답은 받았으니 「답 받음」 표시를 남기고 지연 표시를 지운다 — 3영업일이 지나도 「회신 대기 지연」 알림이 가지
   * 않는다(WP-2394 리뷰 후속).
   */
  @Test
  void answered_but_not_closable_marks_answered_and_never_delays() {
    Seed s = seed();
    long reply = reply(s);
    todoRepo.markDelayed(s.suggestionId(), MONDAY_10.plusDays(1));
    long projectId =
        dsl.select(ISSUE.PROJECT_ID)
            .from(ISSUE)
            .where(ISSUE.ID.eq(s.issue().issueId()))
            .fetchOne(ISSUE.PROJECT_ID);
    dsl.deleteFrom(PROJECT_STATUS)
        .where(PROJECT_STATUS.PROJECT_ID.eq(projectId))
        .and(PROJECT_STATUS.CATEGORY.eq("DONE"))
        .execute();
    when(mailClient.replyCheck(any())).thenReturn(new ReplyCheckResult("ANSWERED", null, "보냈습니다"));

    runSoon();

    MailTodoSuggestionRecord r = suggestion(s.suggestionId());
    assertThat(r.getReplyCheckedMessageId()).isEqualTo(reply);
    assertThat(r.getAutoCompletedAt()).isNull();
    assertThat(r.getDelayedAt()).isNull();
    assertThat(r.getAnsweredAt()).isNotNull();
    assertThat(issueStatus(s)).isEqualTo("TODO");

    // 답장 뒤 3영업일이 훨씬 지나도 지연이 아니다
    service(MONDAY_10.plusDays(14)).runForCurrentTenant(RoundDeadline.unlimited());
    assertThat(suggestion(s.suggestionId()).getDelayedAt()).isNull();
    assertThat(delayedNotices(s.box().userId())).isZero();
  }

  /** 「답 받음」 뒤에 새 중간 답이 오면 다시 기다리는 일이다 — 표시를 지워 지연 판정이 다시 돈다. */
  @Test
  void interim_after_answered_clears_answered_mark() {
    Seed s = seed();
    reply(s);
    todoRepo.markAnsweredNotClosed(
        s.suggestionId(), suggestion(s.suggestionId()).getEmailMessageId(), MONDAY_10.plusHours(4));
    when(mailClient.replyCheck(any()))
        .thenReturn(new ReplyCheckResult("INTERIM", "금요일까지 견적 받기", "확인 후 드리겠습니다"));

    runSoon();

    MailTodoSuggestionRecord r = suggestion(s.suggestionId());
    assertThat(r.getAnsweredAt()).isNull();
    assertThat(r.getTitle()).isEqualTo("금요일까지 견적 받기");
  }

  /**
   * 판정이 계속 실패하는 답장은 {@link MailTodoReplyWatchService#MAX_REPLY_CHECK_FAILURES}번째에 포기하고 커서를 넘긴다 — 뒤
   * 답장의 판정과 지연 판정을 영영 막지 않는다(WP-2394 리뷰 후속).
   */
  @Test
  void repeatedly_failing_reply_is_given_up_after_max_failures() {
    Seed s = seed();
    long bad = mail(s.box(), s.thread(), MONDAY_10.plusHours(5), "bad@x.com");
    long answer = mail(s.box(), s.thread(), MONDAY_10.plusHours(6), "a@x.com");
    when(mailClient.replyCheck(any()))
        .thenAnswer(
            inv -> {
              ReplyCheckRequest r = inv.getArgument(0);
              if ("bad@x.com".equals(r.reply().fromAddress())) {
                throw new MailAiException("모델 실패", null);
              }
              return new ReplyCheckResult("ANSWERED", null, "견적서 보냅니다");
            });

    // 회차마다 차단기를 새로 만든다(실패한 답장 30분 건너뜀을 넘긴 것과 같다)
    for (int i = 1; i < MailTodoReplyWatchService.MAX_REPLY_CHECK_FAILURES; i++) {
      runSoon();
      MailTodoSuggestionRecord r = suggestion(s.suggestionId());
      assertThat(r.getReplyCheckedMessageId()).isNull();
      assertThat(r.getReplyCheckFailures()).isEqualTo(i);
    }
    runSoon(); // 상한째 실패 — 포기하고 커서를 넘긴다
    MailTodoSuggestionRecord given = suggestion(s.suggestionId());
    assertThat(given.getReplyCheckedMessageId()).isEqualTo(bad);
    assertThat(given.getReplyCheckFailures()).isZero();

    runSoon(); // 뒤 답장이 판정된다
    assertThat(issueStatus(s)).isEqualTo("DONE");
    assertThat(suggestion(s.suggestionId()).getAutoCompleteMessageId()).isEqualTo(answer);
  }

  /**
   * 고르기와 커서가 같은 열쇠(메일 id)다 — 늦게 동기화·백필돼 id 는 크지만 먼저 받은 답장이 있어도, id 가 작은 실제 답을 건너뛰지 않는다(WP-2394 리뷰
   * 후속).
   */
  @Test
  void backfilled_older_reply_does_not_skip_real_answer() {
    Seed s = seed();
    long answer = mail(s.box(), s.thread(), MONDAY_10.plusHours(6), "a@x.com");
    // 나중에 동기화된(id 가 더 큰) 메일이지만 받은 시각은 더 이르다
    mail(s.box(), s.thread(), MONDAY_10.plusHours(5), "b@x.com");
    when(mailClient.replyCheck(any()))
        .thenAnswer(
            inv -> {
              ReplyCheckRequest r = inv.getArgument(0);
              return "a@x.com".equals(r.reply().fromAddress())
                  ? new ReplyCheckResult("ANSWERED", null, "견적서 보냅니다")
                  : new ReplyCheckResult("UNRELATED", null, null);
            });

    runSoon();
    runSoon();

    assertThat(issueStatus(s)).isEqualTo("DONE");
    assertThat(suggestion(s.suggestionId()).getAutoCompleteMessageId()).isEqualTo(answer);
  }

  /**
   * content 가 연결되지 않은(판정 준비 안 된) 답장은 그동안 지연을 막고(답이 왔다), 상한 회차 동안 준비되지 않으면 포기해 커서 맨 앞을 영영 막지 않는다 — 뒤
   * 답장이 판정된다(WP-2394 리뷰 후속).
   */
  @Test
  void not_ready_reply_blocks_delay_then_is_given_up() {
    Seed s = seed();
    long notReady = reply(s);
    dsl.update(EMAIL_MESSAGE)
        .setNull(EMAIL_MESSAGE.CONTENT_ID)
        .where(EMAIL_MESSAGE.ID.eq(notReady))
        .execute();
    long answer = mail(s.box(), s.thread(), MONDAY_10.plusHours(6), "b@x.com");
    when(mailClient.replyCheck(any()))
        .thenReturn(new ReplyCheckResult("ANSWERED", null, "견적서 보냅니다"));
    OffsetDateTime later = MONDAY_10.plusDays(7);

    for (int i = 1; i < MailTodoReplyWatchService.MAX_REPLY_CHECK_FAILURES; i++) {
      service(later).runForCurrentTenant(RoundDeadline.unlimited());
      assertThat(suggestion(s.suggestionId()).getReplyCheckFailures()).isEqualTo(i);
      assertThat(suggestion(s.suggestionId()).getDelayedAt()).isNull(); // 답이 와 있다 — 지연 아님
    }
    service(later).runForCurrentTenant(RoundDeadline.unlimited()); // 상한째 — 포기
    assertThat(suggestion(s.suggestionId()).getReplyCheckedMessageId()).isEqualTo(notReady);
    verify(mailClient, never()).replyCheck(any());

    service(later).runForCurrentTenant(RoundDeadline.unlimited()); // 뒤 답장 판정
    assertThat(issueStatus(s)).isEqualTo("DONE");
    assertThat(suggestion(s.suggestionId()).getAutoCompleteMessageId()).isEqualTo(answer);
  }

  /** DB·연결 같은 모델 밖 오류는 판정 실패로 세지 않는다 — 짧은 장애에 실제 답을 포기하지 않게(WP-2394 리뷰 후속). */
  @Test
  void non_model_failure_is_not_counted() {
    Seed s = seed();
    reply(s);
    when(mailClient.replyCheck(any())).thenThrow(new IllegalStateException("연결 거부"));

    for (int i = 0; i < MailTodoReplyWatchService.MAX_REPLY_CHECK_FAILURES + 1; i++) {
      runSoon();
    }

    MailTodoSuggestionRecord r = suggestion(s.suggestionId());
    assertThat(r.getReplyCheckFailures()).isZero();
    assertThat(r.getReplyCheckedMessageId()).isNull();
  }

  /**
   * 「답 받음」 뒤에, 그 답보다 먼저 받았지만 늦게 동기화된 중간 답이 판정돼도 표시를 지우지 않는다 — 답을 받은 일에 지연 알림이 가지 않는다(WP-2394 리뷰
   * 후속).
   */
  @Test
  void older_interim_after_answered_keeps_answered_mark() {
    Seed s = seed();
    long answered = mail(s.box(), s.thread(), MONDAY_10.plusHours(6), "a@x.com");
    todoRepo.markAnsweredNotClosed(s.suggestionId(), answered, MONDAY_10.plusHours(6));
    mail(s.box(), s.thread(), MONDAY_10.plusHours(5), "b@x.com"); // 늦게 동기화된 옛 중간 답
    when(mailClient.replyCheck(any()))
        .thenReturn(new ReplyCheckResult("INTERIM", "금요일까지 견적 받기", "확인 후 드리겠습니다"));

    runSoon();
    service(MONDAY_10.plusDays(14)).runForCurrentTenant(RoundDeadline.unlimited());

    MailTodoSuggestionRecord r = suggestion(s.suggestionId());
    assertThat(r.getAnsweredAt()).isNotNull();
    assertThat(r.getTitle()).isEqualTo(TITLE);
    assertThat(r.getDelayedAt()).isNull();
    assertThat(delayedNotices(s.box().userId())).isZero();
  }

  /** 판정하는 사이 사람이 먼저 닫았으면 자동 완료로 덮어쓰지 않고 커서만 옮긴다. */
  @Test
  void issue_closed_during_judgement_moves_cursor_only() {
    Seed s = seed();
    long reply = reply(s);
    when(mailClient.replyCheck(any()))
        .thenAnswer(
            inv -> {
              closeIssueByHuman(s);
              return new ReplyCheckResult("ANSWERED", null, "보냈습니다");
            });

    runSoon();

    MailTodoSuggestionRecord r = suggestion(s.suggestionId());
    assertThat(r.getReplyCheckedMessageId()).isEqualTo(reply);
    assertThat(r.getAutoCompletedAt()).isNull();
    assertThat(
            dsl.fetchExists(
                ISSUE_HISTORY,
                ISSUE_HISTORY
                    .ISSUE_ID
                    .eq(s.issue().issueId())
                    .and(ISSUE_HISTORY.ACTOR_LABEL.eq("메일 자동 완료"))))
        .isFalse();
  }

  @Test
  void client_failure_keeps_cursor_and_continues_other_users() {
    Seed failing = seed();
    reply(failing);
    Seed ok = seed();
    long okReply = reply(ok);
    // 실패하는 사용자의 답장은 b@x.com 이 보낸 것으로 바꿔 요청으로 가른다
    dsl.update(EMAIL_MESSAGE)
        .set(EMAIL_MESSAGE.FROM_ADDRESS, "b@x.com")
        .where(
            EMAIL_MESSAGE
                .ACCOUNT_ID
                .eq(failing.box().accountId())
                .and(EMAIL_MESSAGE.FROM_ADDRESS.eq("a@x.com")))
        .execute();
    when(mailClient.replyCheck(any()))
        .thenAnswer(
            inv -> {
              ReplyCheckRequest r = inv.getArgument(0);
              if ("b@x.com".equals(r.reply().fromAddress())) {
                throw new MailAiException("모델 실패", null);
              }
              return new ReplyCheckResult("UNRELATED", null, null);
            });

    runSoon();

    verify(mailClient, times(2)).replyCheck(any());
    assertThat(suggestion(failing.suggestionId()).getReplyCheckedMessageId()).isNull();
    assertThat(suggestion(ok.suggestionId()).getReplyCheckedMessageId()).isEqualTo(okReply);
  }

  @Test
  void no_assistant_skips_user() {
    Seed noAssistant = seed();
    reply(noAssistant);
    Seed other = seed();
    long otherReply = reply(other);
    when(assistantResolver.resolveOrEmpty(noAssistant.box().userId())).thenReturn(Optional.empty());
    when(mailClient.replyCheck(any())).thenReturn(new ReplyCheckResult("UNRELATED", null, null));

    runSoon();

    verify(mailClient, times(1)).replyCheck(any());
    assertThat(suggestion(noAssistant.suggestionId()).getReplyCheckedMessageId()).isNull();
    assertThat(suggestion(other.suggestionId()).getReplyCheckedMessageId()).isEqualTo(otherReply);
  }

  /** 비서 없음은 그 사용자의 판정만 건너뛴다 — 같은 사용자의 답 없는 할 일은 3영업일 뒤 지연 알림이 나간다(답이 온 할 일은 판정 대기라 지연 아님). */
  @Test
  void no_assistant_user_still_gets_delay_check() {
    Seed withReply = seed();
    reply(withReply);
    Seed noReply = seed(withReply.box());
    when(assistantResolver.resolveOrEmpty(withReply.box().userId())).thenReturn(Optional.empty());

    service(MONDAY_10.plusDays(7)).runForCurrentTenant(RoundDeadline.unlimited());

    verify(mailClient, never()).replyCheck(any());
    assertThat(suggestion(withReply.suggestionId()).getReplyCheckedMessageId()).isNull();
    assertThat(suggestion(withReply.suggestionId()).getDelayedAt()).isNull();
    assertThat(suggestion(noReply.suggestionId()).getDelayedAt()).isNotNull();
    assertThat(delayedNotices(withReply.box().userId())).isEqualTo(1);
  }

  /** 판정하지 않은 답장이 둘이면 오래된 것부터 판정한다 — 먼저 온 실제 답이 뒤에 온 무관한 메일 판정에 밀려 건너뛰어지지 않는다. */
  @Test
  void oldest_unjudged_reply_is_judged_first() {
    Seed s = seed();
    long answer = mail(s.box(), s.thread(), MONDAY_10.plusHours(5), "a@x.com");
    mail(s.box(), s.thread(), MONDAY_10.plusHours(6), "b@x.com"); // 나중에 온 무관한 메일
    when(mailClient.replyCheck(any()))
        .thenAnswer(
            inv -> {
              ReplyCheckRequest r = inv.getArgument(0);
              return "a@x.com".equals(r.reply().fromAddress())
                  ? new ReplyCheckResult("ANSWERED", null, "견적서 보냅니다")
                  : new ReplyCheckResult("UNRELATED", null, null);
            });

    runSoon();

    verify(mailClient, times(1)).replyCheck(any()); // 후보마다 회차당 한 통
    assertThat(issueStatus(s)).isEqualTo("DONE");
    MailTodoSuggestionRecord r = suggestion(s.suggestionId());
    assertThat(r.getAutoCompleteMessageId()).isEqualTo(answer);
    assertThat(r.getReplyCheckedMessageId()).isEqualTo(answer);
  }

  /** 판정은 받았는데 기록이 실패하면 그 답장은 포기하고 커서만 옮긴다 — 같은 답장을 LLM 에 다시 보내지 않는다. */
  @Test
  void apply_failure_gives_up_reply_and_does_not_resend() {
    Seed s = seed();
    long reply = reply(s);
    MailTodoSuggestionRepository failing =
        mock(MailTodoSuggestionRepository.class, AdditionalAnswers.delegatesTo(todoRepo));
    doThrow(new IllegalStateException("기록 실패"))
        .when(failing)
        .markInterim(anyLong(), anyLong(), any(), any());
    when(mailClient.replyCheck(any()))
        .thenReturn(new ReplyCheckResult("INTERIM", "금요일까지 견적 받기", "확인 후 드리겠습니다"));
    OffsetDateTime at = MONDAY_10.plusDays(1);
    MailTodoReplyWatchService svc =
        new MailTodoReplyWatchService(
            failing,
            analysis,
            issuePort,
            publisher,
            txManager,
            new MailAnalysisBreaker(),
            AiCallTimeouts.defaults(),
            Clock.fixed(at.toInstant(), ZoneOffset.UTC));

    svc.runForCurrentTenant(RoundDeadline.unlimited());
    svc.runForCurrentTenant(RoundDeadline.unlimited());

    verify(mailClient, times(1)).replyCheck(any());
    MailTodoSuggestionRecord r = suggestion(s.suggestionId());
    assertThat(r.getReplyCheckedMessageId()).isEqualTo(reply);
    assertThat(r.getTitle()).isEqualTo(TITLE);
    assertThat(r.getWaitSince()).isNull();
  }

  /** 후보를 키셋 페이지로 끝까지 본다 — 페이지 크기보다 후보가 많아도 뒤 후보가 굶지 않는다. */
  @Test
  void pages_through_all_candidates() {
    Seed a = seed();
    Seed b = seed(a.box());
    Seed c = seed(a.box());
    MailTodoReplyWatchService svc = service(MONDAY_10.plusDays(7));
    svc.candidatePageSize = 1;

    svc.runForCurrentTenant(RoundDeadline.unlimited());

    assertThat(suggestion(a.suggestionId()).getDelayedAt()).isNotNull();
    assertThat(suggestion(b.suggestionId()).getDelayedAt()).isNotNull();
    assertThat(suggestion(c.suggestionId()).getDelayedAt()).isNotNull();
    assertThat(delayedNotices(a.box().userId())).isEqualTo(3);
  }

  @Test
  void delay_after_three_business_days_notifies_once() {
    Seed s = seed();
    long user = s.box().userId();

    // 월 10:00 + 3영업일 = 목 10:00 — 직전에는 지연이 아니다
    service(MONDAY_10.plusDays(3).minusMinutes(1)).runForCurrentTenant(RoundDeadline.unlimited());
    assertThat(delayedNotices(user)).isZero();
    assertThat(suggestion(s.suggestionId()).getDelayedAt()).isNull();

    service(MONDAY_10.plusDays(3)).runForCurrentTenant(RoundDeadline.unlimited());
    assertThat(delayedNotices(user)).isEqualTo(1);
    assertThat(suggestion(s.suggestionId()).getDelayedAt()).isNotNull();
    assertThat(
            dsl.select(NOTIFICATION.MESSAGE)
                .from(NOTIFICATION)
                .where(NOTIFICATION.RECIPIENT_ID.eq(user))
                .and(NOTIFICATION.TYPE.eq("MAIL_TODO_DELAYED"))
                .fetchOne(NOTIFICATION.MESSAGE))
        .isEqualTo(TITLE);

    // 다시 돌려도 한 번만
    service(MONDAY_10.plusDays(4)).runForCurrentTenant(RoundDeadline.unlimited());
    assertThat(delayedNotices(user)).isEqualTo(1);
    verify(mailClient, never()).replyCheck(any());
  }

  /** 판정하지 못한(커서 앞) 답장이 있으면 3영업일이 지나도 지연으로 보지 않는다 — 답을 받아 판정을 기다리는 중이다. */
  @Test
  void no_delay_when_reply_exists() {
    Seed s = seed();
    reply(s);
    when(mailClient.replyCheck(any())).thenThrow(new MailAiException("모델 실패", null));

    service(MONDAY_10.plusDays(7)).runForCurrentTenant(RoundDeadline.unlimited());

    verify(mailClient, times(1)).replyCheck(any());
    assertThat(suggestion(s.suggestionId()).getReplyCheckedMessageId()).isNull();
    assertThat(delayedNotices(s.box().userId())).isZero();
    assertThat(suggestion(s.suggestionId()).getDelayedAt()).isNull();
  }

  /** 무관하다고 판정한 답장(부재중 자동 응답 등)은 지연을 막지 않는다 — 3영업일이 지나면 다음 회차에 지연 알림이 나간다. */
  @Test
  void unrelated_reply_does_not_block_delay() {
    Seed s = seed();
    long reply = reply(s);
    when(mailClient.replyCheck(any())).thenReturn(new ReplyCheckResult("UNRELATED", null, null));
    OffsetDateTime thursday10 = MONDAY_10.plusDays(3);

    service(thursday10).runForCurrentTenant(RoundDeadline.unlimited()); // 판정만 — 커서 이동
    assertThat(suggestion(s.suggestionId()).getReplyCheckedMessageId()).isEqualTo(reply);
    service(thursday10).runForCurrentTenant(RoundDeadline.unlimited()); // 판정할 답장이 없어 지연 판정

    verify(mailClient, times(1)).replyCheck(any());
    assertThat(delayedNotices(s.box().userId())).isEqualTo(1);
    assertThat(suggestion(s.suggestionId()).getDelayedAt()).isNotNull();
  }

  /**
   * 계정 AI 를 끈 메일함의 답장은 AI 로 판정하지 않는다 — 커서·이슈는 그대로. 지연 판정은 계속 돈다: 답장이 온 할 일은 판정을 기다리는 답장이 막아 지연이
   * 아니고, 답장이 없는 할 일은 3영업일 뒤 지연 알림이 나간다.
   */
  @Test
  void ai_off_account_skips_reply_check() {
    Seed withReply = seed();
    reply(withReply);
    Seed noReply = seed(withReply.box());
    dsl.update(EMAIL_ACCOUNT)
        .set(EMAIL_ACCOUNT.AI_ENABLED, false)
        .where(EMAIL_ACCOUNT.ID.eq(withReply.box().accountId()))
        .execute();
    when(mailClient.replyCheck(any())).thenReturn(new ReplyCheckResult("ANSWERED", null, "x"));

    service(MONDAY_10.plusDays(7)).runForCurrentTenant(RoundDeadline.unlimited());

    verify(mailClient, never()).replyCheck(any());
    assertThat(issueStatus(withReply)).isEqualTo("TODO");
    MailTodoSuggestionRecord r = suggestion(withReply.suggestionId());
    assertThat(r.getReplyCheckedMessageId()).isNull();
    assertThat(r.getAutoCompletedAt()).isNull();
    assertThat(r.getDelayedAt()).isNull();
    assertThat(suggestion(noReply.suggestionId()).getDelayedAt()).isNotNull();
    assertThat(delayedNotices(withReply.box().userId())).isEqualTo(1);
  }

  /**
   * 본문이 늦게 적재된 앞선 답장(WP-2441) — 나중 답장만 먼저 판정해 커서가 앞선 답장을 건너뛰면 안 된다. 앞선 답장(A)이 적재되기 전(곧 받을 대상)에는 실패로
   * 세지 않고 기다리고(커서·실패 횟수 그대로), 적재된 뒤 다음 회차에 A 가 판정돼 이슈가 완료돼야 한다.
   */
  @Test
  void late_fetched_earlier_reply_is_judged_before_later_reply() {
    Seed s = seed();
    // A 가 B 보다 먼저 받은 답장이고, A 만 본문이 아직 없다(백그라운드 적재 대상)
    long a = mail(s.box(), s.thread(), MONDAY_10.plusHours(5), "a@x.com");
    PersonalContextFixtures.markUnfetchedLoadable(dsl, a, MONDAY_10.plusHours(6));
    mail(s.box(), s.thread(), MONDAY_10.plusHours(6), "b@x.com");
    when(mailClient.replyCheck(any()))
        .thenAnswer(
            inv -> {
              ReplyCheckRequest req = inv.getArgument(0);
              return "a@x.com".equals(req.reply().fromAddress())
                  ? new ReplyCheckResult("ANSWERED", null, "견적서 첨부드립니다")
                  : new ReplyCheckResult("UNRELATED", null, null);
            });

    // 회차를 여러 번 돌려도 A 를 기다린다 — B 를 먼저 판정하지 않고, 기다림은 실패 횟수에 세지 않는다
    for (int i = 0; i < MailTodoReplyWatchService.MAX_REPLY_CHECK_FAILURES + 1; i++) {
      runSoon();
    }
    verify(mailClient, never()).replyCheck(any());
    assertThat(suggestion(s.suggestionId()).getReplyCheckedMessageId()).isNull();
    assertThat(suggestion(s.suggestionId()).getReplyCheckFailures()).isZero();
    assertThat(issueStatus(s)).isEqualTo("TODO");

    // A 본문이 적재된 뒤 회차: A 가 먼저 판정돼 ANSWERED 로 완료
    dsl.update(EMAIL_MESSAGE)
        .set(EMAIL_MESSAGE.FETCHED_AT, OffsetDateTime.now())
        .where(EMAIL_MESSAGE.ID.eq(a))
        .execute();
    runSoon();

    assertThat(issueStatus(s)).isEqualTo("DONE");
    assertThat(suggestion(s.suggestionId()).getAutoCompleteMessageId()).isEqualTo(a);
  }

  /** 곧 적재될 미적재 답장이 있으면 3영업일이 지나도 지연 알림을 내지 않는다 — 답은 받았고 본문이 오면 판정할 것이다. */
  @Test
  void pending_unfetched_reply_blocks_delay_notice() {
    Seed s = seed();
    long a = reply(s);
    PersonalContextFixtures.markUnfetchedLoadable(dsl, a, MONDAY_10.plusHours(6));

    // 월 10:00 + 3일 — 3영업일이 막 지났고 A 는 서버 저장 후 3일이 안 됐다
    service(MONDAY_10.plusDays(3)).runForCurrentTenant(RoundDeadline.unlimited());

    verify(mailClient, never()).replyCheck(any());
    assertThat(delayedNotices(s.box().userId())).isZero();
    assertThat(suggestion(s.suggestionId()).getDelayedAt()).isNull();
    assertThat(suggestion(s.suggestionId()).getReplyCheckFailures()).isZero();
  }

  /**
   * 대기 기간(3일)을 넘기고도 적재되지 않은 앞선 답장(A)은 실패로 세어 상한 뒤 포기한다 — 뒤 답장(B) 판정을 영영 막지 않는다. 포기 전까지는 커서가 A 에
   * 머문다.
   */
  @Test
  void unfetched_reply_past_wait_is_counted_then_given_up() {
    Seed s = seed();
    long a = mail(s.box(), s.thread(), MONDAY_10.plusHours(5), "a@x.com");
    PersonalContextFixtures.markUnfetchedLoadable(dsl, a, MONDAY_10.plusHours(6));
    long b = mail(s.box(), s.thread(), MONDAY_10.plusHours(6), "b@x.com");
    when(mailClient.replyCheck(any()))
        .thenReturn(new ReplyCheckResult("ANSWERED", null, "견적서 첨부드립니다"));
    OffsetDateTime later = MONDAY_10.plusDays(7); // A 는 서버 저장 후 3일을 넘겼다

    for (int i = 1; i < MailTodoReplyWatchService.MAX_REPLY_CHECK_FAILURES; i++) {
      service(later).runForCurrentTenant(RoundDeadline.unlimited());
      assertThat(suggestion(s.suggestionId()).getReplyCheckFailures()).isEqualTo(i);
      assertThat(suggestion(s.suggestionId()).getReplyCheckedMessageId()).isNull();
    }
    service(later).runForCurrentTenant(RoundDeadline.unlimited()); // 상한째 — 포기하고 커서를 넘긴다
    assertThat(suggestion(s.suggestionId()).getReplyCheckedMessageId()).isEqualTo(a);
    verify(mailClient, never()).replyCheck(any());

    service(later).runForCurrentTenant(RoundDeadline.unlimited()); // 뒤 답장 판정
    assertThat(issueStatus(s)).isEqualTo("DONE");
    assertThat(suggestion(s.suggestionId()).getAutoCompleteMessageId()).isEqualTo(b);
  }

  /**
   * 백그라운드 본문 보충 대상 밖인(서버 식별자 없음) 미적재 답장은 기다리지 않는다 — 처음부터 실패로 세고, 내용을 확인할 수 없는 그 답장이 지연 알림을 늦추지도
   * 않는다.
   */
  @Test
  void unloadable_unfetched_reply_is_not_waited_and_does_not_block_delay() {
    Seed s = seed();
    long a = reply(s);
    PersonalContextFixtures.markUnfetched(dsl, a);

    service(MONDAY_10.plusDays(3)).runForCurrentTenant(RoundDeadline.unlimited());

    verify(mailClient, never()).replyCheck(any());
    assertThat(suggestion(s.suggestionId()).getReplyCheckFailures()).isEqualTo(1);
    assertThat(delayedNotices(s.box().userId())).isEqualTo(1);
  }
}
