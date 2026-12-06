package com.workplace.mail.service;

import static com.workplace.jooq.Tables.EMAIL_FOLDER;
import static com.workplace.jooq.Tables.EMAIL_MESSAGE;
import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.MAIL_TODO_SUGGESTION;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.doReturn;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.workplace.airun.AiCallTimeouts;
import com.workplace.airun.RoundDeadline;
import com.workplace.auth.service.AssistantResolver;
import com.workplace.auth.service.AssistantSpec;
import com.workplace.jooq.tables.records.MailTodoSuggestionRecord;
import com.workplace.mail.dto.MailTodoExtracted;
import com.workplace.mail.exception.MailAiException;
import com.workplace.mail.outbound.AiAgentMailClient;
import com.workplace.mail.outbound.MailAiMessages.TaskCheckRequest;
import com.workplace.mail.outbound.MailAiMessages.TaskCheckResult;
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
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Transactional;

/**
 * 내가 할 일 스레드 감시(WP-2395) — 담은 내가 할 일의 스레드에 새로 온 메일 한 통을 보고 「완료된 듯」을 표시한다. 내 회신은 AI 없이 DONE, 남의 메일은
 * AI 판정(CANCELED·DONE_BY_OTHER 면 표시, NONE 이면 커서만). ai-agent 클라이언트·비서 해석은 목이고 판정 준비·저장은 실제 빈을 탄다. 회로
 * 차단기는 다른 테스트와 섞이지 않게 회차마다 새로 만든다.
 */
@Transactional
class MailTodoTaskWatchServiceTest extends ExternalClientMockedTestBase {

  private static final AssistantSpec SPEC = new AssistantSpec(5L, "claude-sonnet-4-6", "NORMAL", 8);

  /** 원본(받은 요청) 시각 — 2026-11-30 월요일 10:00 KST. */
  private static final OffsetDateTime MONDAY_10 = OffsetDateTime.parse("2026-11-30T10:00:00+09:00");

  /** 감시 회차 시각 — 원본 다음 날. */
  private static final OffsetDateTime NOW = MONDAY_10.plusDays(1);

  private static final String TITLE = "견적서 보내기";

  @Autowired DSLContext dsl;
  @Autowired EmailContentRepository contentRepo;
  @Autowired MailTodoSuggestionRepository todoRepo;
  @Autowired MailAnalysisService analysis;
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

  /** 시계를 NOW 에 고정한 서비스(차단기는 새로). */
  private MailTodoTaskWatchService service() {
    return new MailTodoTaskWatchService(
        todoRepo,
        analysis,
        txManager,
        new MailAnalysisBreaker(),
        AiCallTimeouts.defaults(),
        Clock.fixed(NOW.toInstant(), ZoneOffset.UTC));
  }

  /** 감시 한 회차(마감 없음). */
  private void run() {
    service().runForCurrentTenant(RoundDeadline.unlimited());
  }

  /** 받은편지함의 스레드 메일. */
  private long inbox(Seed s, int hours, String from, String body) {
    return PersonalContextFixtures.threadMail(
        dsl,
        contentRepo,
        s.box(),
        s.box().folderId(),
        s.thread(),
        MONDAY_10.plusHours(hours),
        from,
        body);
  }

  /** 계정의 보낸 메일(SENT) 폴더 — 있으면 그것을, 없으면 만든다. */
  private long sentFolder(Seed s) {
    Long id =
        dsl.select(EMAIL_FOLDER.ID)
            .from(EMAIL_FOLDER)
            .where(EMAIL_FOLDER.ACCOUNT_ID.eq(s.box().accountId()))
            .and(EMAIL_FOLDER.NAME.eq("SENT"))
            .fetchOne(EMAIL_FOLDER.ID);
    return id != null ? id : PersonalContextFixtures.folder(dsl, s.box().accountId(), "SENT");
  }

  /** 보낸 메일 폴더의 내 회신. */
  private long myReply(Seed s, int hours, String body) {
    long sent = sentFolder(s);
    return PersonalContextFixtures.threadMail(
        dsl,
        contentRepo,
        s.box(),
        sent,
        s.thread(),
        MONDAY_10.plusHours(hours),
        s.box().address(),
        body);
  }

  /** 새 사용자의 원본 메일·내가 할 일 제안을 만들어 이슈로 담는다. */
  private Seed seed() {
    return seed(MailAnalysisFixtures.mailbox(dsl, true));
  }

  /** 주어진 메일함에 상대(a@x.com)가 보낸 원본 메일·내가 할 일 제안을 만들어 이슈로 담는다. */
  private Seed seed(Box box) {
    String thread = "th-" + System.nanoTime();
    long source =
        PersonalContextFixtures.threadMail(
            dsl, contentRepo, box, box.folderId(), thread, MONDAY_10, "a@x.com", "견적서 부탁드립니다.");
    todoRepo.insertExtracted(
        box.userId(),
        source,
        thread,
        List.of(new MailTodoExtracted("MY_TASK", TITLE, null, "견적서 부탁드립니다")));
    long sid = todoRepo.list(box.userId(), "SUGGESTED").get(0).id();
    IssueSeed issue = PersonalContextFixtures.linkedIssue(dsl, box.userId(), source, "견적", "TODO");
    todoRepo.markAccepted(sid, issue.issueId());
    decidedAt(sid, MONDAY_10); // 담은 시각을 원본 시각에 맞춘다(실제 now 면 테스트 메일이 모두 담기 전이 된다)
    return new Seed(box, source, thread, sid, issue);
  }

  /** 제안의 담은 시각을 바꾼다. */
  private void decidedAt(long suggestionId, OffsetDateTime at) {
    dsl.update(MAIL_TODO_SUGGESTION)
        .set(MAIL_TODO_SUGGESTION.DECIDED_AT, at)
        .where(MAIL_TODO_SUGGESTION.ID.eq(suggestionId))
        .execute();
  }

  private MailTodoSuggestionRecord suggestion(long id) {
    return dsl.selectFrom(MAIL_TODO_SUGGESTION).where(MAIL_TODO_SUGGESTION.ID.eq(id)).fetchOne();
  }

  @Test
  void myReply_flagsDoneWithoutAiCall() {
    Seed s = seed();
    String body = "견적서 첨부해 보내드립니다. " + "가".repeat(400);
    long reply = myReply(s, 3, body);

    run();

    verify(mailClient, never()).taskCheck(any());
    MailTodoSuggestionRecord r = suggestion(s.suggestionId());
    assertThat(r.getLikelyDoneKind()).isEqualTo(MailTodoTaskWatchService.LIKELY_DONE);
    assertThat(r.getLikelyDoneKind()).isEqualTo("DONE");
    assertThat(r.getLikelyDoneMessageId()).isEqualTo(reply);
    assertThat(r.getLikelyDoneExcerpt())
        .startsWith("견적서 첨부해 보내드립니다.")
        .hasSize(MailTodoWatchGate.EXCERPT_MAX);
    assertThat(r.getLikelyDoneAt()).isNotNull(); // 표시 시각은 DB 시계라 고정값이 아니다
    assertThat(r.getMineCheckedMessageId()).isEqualTo(reply); // 내 회신 커서만 옮긴다
    assertThat(r.getReplyCheckedMessageId()).isNull();
  }

  @Test
  void othersCanceled_flagsCanceledWithEvidence() {
    Seed s = seed();
    long m = inbox(s, 3, "a@x.com", "견적은 없던 일로 해 주세요.");
    when(mailClient.taskCheck(any()))
        .thenReturn(new TaskCheckResult("CANCELED", "  견적은 없던 일로 해 주세요.  "));

    run();

    ArgumentCaptor<TaskCheckRequest> req = ArgumentCaptor.forClass(TaskCheckRequest.class);
    verify(mailClient).taskCheck(req.capture());
    assertThat(req.getValue().task().action()).isEqualTo(TITLE);
    assertThat(req.getValue().task().evidence()).isEqualTo("견적서 부탁드립니다");
    assertThat(req.getValue().mail().fromAddress()).isEqualTo("a@x.com");
    MailTodoSuggestionRecord r = suggestion(s.suggestionId());
    assertThat(r.getLikelyDoneKind()).isEqualTo(MailTodoTaskWatchService.CANCELED);
    assertThat(r.getLikelyDoneKind()).isEqualTo("CANCELED");
    assertThat(r.getLikelyDoneMessageId()).isEqualTo(m);
    assertThat(r.getLikelyDoneExcerpt()).isEqualTo("견적은 없던 일로 해 주세요.");
    assertThat(r.getReplyCheckedMessageId()).isEqualTo(m);
  }

  @Test
  void othersDoneByOther_flagsDoneByOther() {
    Seed s = seed();
    long m = inbox(s, 3, "b@x.com", "김대리가 견적서 보냈습니다.");
    when(mailClient.taskCheck(any()))
        .thenReturn(new TaskCheckResult("DONE_BY_OTHER", "김대리가 견적서 보냈습니다."));

    run();

    MailTodoSuggestionRecord r = suggestion(s.suggestionId());
    assertThat(r.getLikelyDoneKind()).isEqualTo(MailTodoTaskWatchService.DONE_BY_OTHER);
    assertThat(r.getLikelyDoneKind()).isEqualTo("DONE_BY_OTHER");
    assertThat(r.getLikelyDoneMessageId()).isEqualTo(m);
    assertThat(r.getLikelyDoneExcerpt()).isEqualTo("김대리가 견적서 보냈습니다.");
  }

  @Test
  void othersNone_movesCursorOnly() {
    Seed s = seed();
    long m = inbox(s, 3, "a@x.com", "참고로 회의는 목요일입니다.");
    when(mailClient.taskCheck(any())).thenReturn(new TaskCheckResult("NONE", null));

    run();
    run(); // 같은 메일은 다시 판정하지 않는다

    verify(mailClient, times(1)).taskCheck(any());
    MailTodoSuggestionRecord r = suggestion(s.suggestionId());
    assertThat(r.getLikelyDoneKind()).isNull();
    assertThat(r.getLikelyDoneAt()).isNull();
    assertThat(r.getReplyCheckedMessageId()).isEqualTo(m);
  }

  /** 판정이 계속 실패하면 커서를 두고 다시 시도하다가 상한째에 그 메일을 포기하고 커서를 넘긴다 — 뒤 메일이 판정된다. */
  @Test
  void checkFails_keepsCursor_fifthFailureGivesUp() {
    Seed s = seed();
    long bad = inbox(s, 3, "bad@x.com", "판정이 실패하는 메일");
    long next = inbox(s, 4, "b@x.com", "김대리가 견적서 보냈습니다.");
    when(mailClient.taskCheck(any())).thenThrow(new MailAiException("모델 실패", null));

    // 회차마다 차단기를 새로 만든다(실패한 메일 30분 건너뜀을 넘긴 것과 같다)
    for (int i = 1; i < MailTodoWatchGate.MAX_CHECK_FAILURES; i++) {
      run();
      MailTodoSuggestionRecord r = suggestion(s.suggestionId());
      assertThat(r.getReplyCheckedMessageId()).isNull();
      assertThat(r.getReplyCheckFailures()).isEqualTo(i);
      assertThat(r.getLikelyDoneAt()).isNull();
    }
    run(); // 상한째 실패 — 포기하고 커서를 넘긴다
    MailTodoSuggestionRecord given = suggestion(s.suggestionId());
    assertThat(given.getReplyCheckedMessageId()).isEqualTo(bad);
    assertThat(given.getReplyCheckFailures()).isZero();
    assertThat(given.getLikelyDoneAt()).isNull();

    // 뒤 메일은 판정이 성공한다(thenThrow 스텁을 부르지 않게 doReturn 으로 바꾼다)
    doReturn(new TaskCheckResult("DONE_BY_OTHER", "김대리가 견적서 보냈습니다."))
        .when(mailClient)
        .taskCheck(any());
    run(); // 뒤 메일이 판정·표시된다
    MailTodoSuggestionRecord r = suggestion(s.suggestionId());
    assertThat(r.getLikelyDoneKind()).isEqualTo("DONE_BY_OTHER");
    assertThat(r.getLikelyDoneMessageId()).isEqualTo(next);
  }

  /** 비서 없음으로 판정 못 하는 남의 메일이 같은 스레드에 먼저 와 있어도 그 뒤의 내 회신은 표시한다(내 회신은 AI 무관). */
  @Test
  void noAssistant_othersBeforeMyReplyInSameThread_myReplyFlagged() {
    Seed s = seed();
    inbox(s, 3, "a@x.com", "견적 관련 문의드립니다.");
    long reply = myReply(s, 4, "보내드렸습니다.");
    when(assistantResolver.resolveOrEmpty(s.box().userId())).thenReturn(Optional.empty());

    run();

    verify(mailClient, never()).taskCheck(any());
    MailTodoSuggestionRecord r = suggestion(s.suggestionId());
    assertThat(r.getLikelyDoneKind()).isEqualTo("DONE");
    assertThat(r.getLikelyDoneMessageId()).isEqualTo(reply);
    assertThat(r.getMineCheckedMessageId()).isEqualTo(reply);
    assertThat(r.getReplyCheckedMessageId()).isNull(); // 앞선 남의 메일은 아직 보지 않았다
  }

  /** 담기 전에 보낸 「처리하겠습니다」 회신으로는 표시하지 않고, 담은 뒤 회신이 오면 표시한다. */
  @Test
  void myReplyBeforeAccepted_notFlagged_afterAccepted_flagged() {
    Seed s = seed();
    myReply(s, 1, "네, 처리하겠습니다.");
    decidedAt(s.suggestionId(), MONDAY_10.plusHours(2)); // 회신 뒤에 담았다

    run();
    assertThat(suggestion(s.suggestionId()).getLikelyDoneAt()).isNull();

    long after = myReply(s, 3, "견적서 보내드렸습니다.");
    run();
    MailTodoSuggestionRecord r = suggestion(s.suggestionId());
    assertThat(r.getLikelyDoneKind()).isEqualTo("DONE");
    assertThat(r.getLikelyDoneMessageId()).isEqualTo(after);
  }

  /** 비서 없음은 그 사용자의 AI 판정만 건너뛴다 — 같은 사용자의 다른 할 일에 온 내 회신은 AI 없이 표시한다. */
  @Test
  void noAssistant_skipsUserButMyReplyStillFlagged() {
    Seed others = seed();
    inbox(others, 3, "a@x.com", "견적은 취소합니다.");
    Seed mine = seed(others.box());
    long reply = myReply(mine, 3, "보내드렸습니다.");
    when(assistantResolver.resolveOrEmpty(others.box().userId())).thenReturn(Optional.empty());

    run();

    verify(mailClient, never()).taskCheck(any());
    MailTodoSuggestionRecord o = suggestion(others.suggestionId());
    assertThat(o.getReplyCheckedMessageId()).isNull();
    assertThat(o.getReplyCheckFailures()).isZero();
    assertThat(o.getLikelyDoneAt()).isNull();
    MailTodoSuggestionRecord m = suggestion(mine.suggestionId());
    assertThat(m.getLikelyDoneKind()).isEqualTo("DONE");
    assertThat(m.getLikelyDoneMessageId()).isEqualTo(reply);
  }

  /** 사람이 「아직 안 끝남」으로 표시를 지운 뒤에는 같은 메일로 다시 표시하지 않고, 새 내 회신이 오면 다시 표시한다. */
  @Test
  void keepOpen_thenNextRound_doesNotReflagSameMessage() {
    Seed s = seed();
    long first = myReply(s, 3, "일부 보내드렸습니다.");
    run();
    assertThat(suggestion(s.suggestionId()).getLikelyDoneMessageId()).isEqualTo(first);

    todoRepo.clearLikelyDone(s.suggestionId());
    run();
    MailTodoSuggestionRecord kept = suggestion(s.suggestionId());
    assertThat(kept.getLikelyDoneAt()).isNull();
    assertThat(kept.getMineCheckedMessageId()).isEqualTo(first);

    long second = myReply(s, 5, "나머지도 보내드렸습니다.");
    run();
    MailTodoSuggestionRecord r = suggestion(s.suggestionId());
    assertThat(r.getLikelyDoneKind()).isEqualTo("DONE");
    assertThat(r.getLikelyDoneMessageId()).isEqualTo(second);
    verify(mailClient, never()).taskCheck(any());
  }

  /** 회로가 열려 있으면 이번 회차의 AI 판정만 멈춘다 — 커서·실패 횟수는 그대로이고, 내 회신 표시는 AI 가 필요 없어 계속한다. */
  @Test
  void breakerOpen_stopsAiJudgingButMyReplyStillFlagged() {
    Seed others = seed();
    inbox(others, 3, "a@x.com", "견적은 취소합니다.");
    Seed mine = seed(others.box());
    long reply = myReply(mine, 3, "보내드렸습니다.");
    MailAnalysisBreaker open = mock(MailAnalysisBreaker.class);
    when(open.admit(anyString(), anyLong())).thenReturn(MailAnalysisBreaker.Admission.OPEN);
    MailTodoTaskWatchService svc =
        new MailTodoTaskWatchService(
            todoRepo,
            analysis,
            txManager,
            open,
            AiCallTimeouts.defaults(),
            Clock.fixed(NOW.toInstant(), ZoneOffset.UTC));

    svc.runForCurrentTenant(RoundDeadline.unlimited());

    verify(mailClient, never()).taskCheck(any());
    MailTodoSuggestionRecord o = suggestion(others.suggestionId());
    assertThat(o.getReplyCheckedMessageId()).isNull();
    assertThat(o.getReplyCheckFailures()).isZero();
    assertThat(o.getLikelyDoneAt()).isNull();
    assertThat(suggestion(mine.suggestionId()).getLikelyDoneMessageId()).isEqualTo(reply);
  }

  /** 판정 준비가 안 된(content 미연결) 남의 메일은 AI 를 부르지 않고 실패로 세어, 상한째에 포기하고 커서를 넘긴다. */
  @Test
  void notReady_countsFailure_thenGivesUp() {
    Seed s = seed();
    long notReady = inbox(s, 3, "a@x.com", "취소합니다.");
    dsl.update(EMAIL_MESSAGE)
        .setNull(EMAIL_MESSAGE.CONTENT_ID)
        .where(EMAIL_MESSAGE.ID.eq(notReady))
        .execute();

    for (int i = 1; i < MailTodoWatchGate.MAX_CHECK_FAILURES; i++) {
      run();
      MailTodoSuggestionRecord r = suggestion(s.suggestionId());
      assertThat(r.getReplyCheckFailures()).isEqualTo(i);
      assertThat(r.getReplyCheckedMessageId()).isNull();
    }
    run(); // 상한째 — 포기
    MailTodoSuggestionRecord r = suggestion(s.suggestionId());
    assertThat(r.getReplyCheckedMessageId()).isEqualTo(notReady);
    assertThat(r.getReplyCheckFailures()).isZero();
    assertThat(r.getLikelyDoneAt()).isNull();
    verify(mailClient, never()).taskCheck(any());
  }

  /** 본문을 곧 받을(PENDING) 남의 메일은 판정도 실패 세기도 하지 않고 커서를 둔 채 기다린다. */
  @Test
  void pendingOthersMail_notCountedNorMoved() {
    Seed s = seed();
    long m = inbox(s, 3, "a@x.com", "견적은 취소합니다.");
    PersonalContextFixtures.markUnfetchedLoadable(dsl, m, NOW.minusHours(1));

    run();
    run();

    verify(mailClient, never()).taskCheck(any());
    MailTodoSuggestionRecord r = suggestion(s.suggestionId());
    assertThat(r.getReplyCheckFailures()).isZero();
    assertThat(r.getReplyCheckedMessageId()).isNull();
    assertThat(r.getLikelyDoneAt()).isNull();
  }

  /** 본문을 받을 가망이 없는(MISSING) 남의 메일은 AI 를 부르지 않고 실패로 세어, 상한째에 포기하고 커서를 넘긴다. */
  @Test
  void missingOthersMail_countedThenGivenUp() {
    Seed s = seed();
    long m = inbox(s, 3, "a@x.com", "견적은 취소합니다.");
    PersonalContextFixtures.markUnfetchedLoadable(dsl, m, NOW.minusDays(4));

    for (int i = 1; i < MailTodoWatchGate.MAX_CHECK_FAILURES; i++) {
      run();
      MailTodoSuggestionRecord r = suggestion(s.suggestionId());
      assertThat(r.getReplyCheckFailures()).isEqualTo(i);
      assertThat(r.getReplyCheckedMessageId()).isNull();
    }
    run(); // 상한째 — 포기
    MailTodoSuggestionRecord r = suggestion(s.suggestionId());
    assertThat(r.getReplyCheckedMessageId()).isEqualTo(m);
    assertThat(r.getReplyCheckFailures()).isZero();
    assertThat(r.getLikelyDoneAt()).isNull();
    verify(mailClient, never()).taskCheck(any());
  }

  /**
   * 내 회신(B)으로 표시한 뒤 사람이 「아직 안 끝남」으로 지우면, B 보다 앞서 왔지만 아직 판정하지 않은 남의 메일(A)을 다음 회차가 판정한다 — 내 회신 표시가 남의
   * 메일 커서를 넘기지 않는다.
   */
  @Test
  void keepOpenAfterMine_thenJudgesEarlierOthers() {
    Seed s = seed();
    long a = inbox(s, 3, "a@x.com", "견적은 없던 일로 해 주세요.");
    long b = myReply(s, 4, "일부 보내드렸습니다.");
    run();
    MailTodoSuggestionRecord flagged = suggestion(s.suggestionId());
    assertThat(flagged.getLikelyDoneKind()).isEqualTo("DONE");
    assertThat(flagged.getLikelyDoneMessageId()).isEqualTo(b);
    verify(mailClient, never()).taskCheck(any());

    todoRepo.clearLikelyDone(s.suggestionId());
    when(mailClient.taskCheck(any()))
        .thenReturn(new TaskCheckResult("CANCELED", "견적은 없던 일로 해 주세요."));
    run();

    verify(mailClient, times(1)).taskCheck(any());
    MailTodoSuggestionRecord r = suggestion(s.suggestionId());
    assertThat(r.getLikelyDoneKind()).isEqualTo("CANCELED");
    assertThat(r.getLikelyDoneMessageId()).isEqualTo(a);
    assertThat(r.getReplyCheckedMessageId()).isEqualTo(a);
    assertThat(r.getMineCheckedMessageId()).isEqualTo(b);
  }

  /** 이슈 상태를 바꾼다(다른 곳에서 닫거나 다시 여는 상황). */
  private void setIssueStatus(Seed s, String status) {
    long projectId =
        dsl.select(ISSUE.PROJECT_ID)
            .from(ISSUE)
            .where(ISSUE.ID.eq(s.issue().issueId()))
            .fetchOne(ISSUE.PROJECT_ID);
    dsl.update(ISSUE)
        .set(ISSUE.STATUS, status)
        .set(ISSUE.STATUS_ID, TestFixtures.defaultStatusId(projectId, status))
        .where(ISSUE.ID.eq(s.issue().issueId()))
        .execute();
  }

  /** 표시 뒤 다른 곳에서 이슈를 닫으면 다음 회차가 표시를 비우고, 다시 열어도 옛 카드가 없으며 새 내 회신이 오면 다시 표시한다. */
  @Test
  void closedElsewhere_clearsFlag_reopenedNotRevived_newReplyFlagsAgain() {
    Seed s = seed();
    long first = myReply(s, 3, "보내드렸습니다.");
    run();
    assertThat(suggestion(s.suggestionId()).getLikelyDoneAt()).isNotNull();

    setIssueStatus(s, "DONE");
    run();
    MailTodoSuggestionRecord cleared = suggestion(s.suggestionId());
    assertThat(cleared.getLikelyDoneAt()).isNull();
    assertThat(cleared.getLikelyDoneKind()).isNull();
    assertThat(cleared.getMineCheckedMessageId()).isEqualTo(first);

    setIssueStatus(s, "TODO");
    run();
    assertThat(suggestion(s.suggestionId()).getLikelyDoneAt()).isNull();

    long second = myReply(s, 5, "추가로 보냈습니다.");
    run();
    MailTodoSuggestionRecord r = suggestion(s.suggestionId());
    assertThat(r.getLikelyDoneKind()).isEqualTo("DONE");
    assertThat(r.getLikelyDoneMessageId()).isEqualTo(second);
  }

  @Test
  void closedIssue_notWatched() {
    Seed s = seed();
    myReply(s, 3, "보내드렸습니다.");
    inbox(s, 4, "a@x.com", "취소합니다.");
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

    run();

    verify(mailClient, never()).taskCheck(any());
    MailTodoSuggestionRecord r = suggestion(s.suggestionId());
    assertThat(r.getLikelyDoneAt()).isNull();
    assertThat(r.getReplyCheckedMessageId()).isNull();
  }
}
