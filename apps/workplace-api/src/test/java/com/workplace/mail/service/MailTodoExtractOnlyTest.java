package com.workplace.mail.service;

import static com.workplace.jooq.Tables.EMAIL_FOLDER;
import static com.workplace.jooq.Tables.EMAIL_MESSAGE;
import static com.workplace.mail.service.MailAnalysisFixtures.LONG_BODY;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.Mockito.doReturn;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.workplace.auth.service.AssistantResolution;
import com.workplace.auth.service.AssistantResolver;
import com.workplace.auth.service.AssistantSpec;
import com.workplace.global.ai.AiMemoryReader;
import com.workplace.mail.exception.MailAiException;
import com.workplace.mail.outbound.AiAgentMailClient;
import com.workplace.mail.outbound.MailAiMessages.AnalyzePersonalRequest;
import com.workplace.mail.outbound.MailAiMessages.AnalyzePersonalResult;
import com.workplace.mail.outbound.MailAiMessages.TodoItem;
import com.workplace.mail.repository.EmailContentRepository;
import com.workplace.mail.repository.EmailFolderRepository;
import com.workplace.mail.repository.MailTodoSuggestionRepository;
import com.workplace.mail.repository.MailTodoSuggestionRepository.SuggestionRow;
import com.workplace.mail.service.MailAnalysisFixtures.Box;
import com.workplace.mail.service.MailAnalysisService.TodoExtractOutcome;
import com.workplace.support.ExternalClientMockedTestBase;
import java.time.Duration;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Optional;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.transaction.annotation.Transactional;

/**
 * WP-2393 할 일만 뽑는 추출 전용 호출(extractTodosOnly) — 보낸 메일은 회신 대기만, 읽은 받은 메일은 두 종류 모두 뽑는다. 대상이 아니면 호출 없이
 * 추출 표시(todo_extracted_at)만 찍고, 비서 없음·한도 대기·호출 실패면 찍지 않아 다음 회차에 다시 시도된다. ④ 결과 컬럼(ai_analyzed_at)은
 * 건드리지 않는다.
 */
@Transactional
class MailTodoExtractOnlyTest extends ExternalClientMockedTestBase {

  private static final AssistantSpec SPEC = new AssistantSpec(5L, "claude-sonnet-4-6", "NORMAL", 8);

  /** 보낸 메일 응답에 섞여 와도 MY_TASK 는 버려야 한다. */
  private static final List<TodoItem> BOTH =
      List.of(
          new TodoItem("MY_TASK", "견적서 보내기", null, "보내주세요"),
          new TodoItem("AWAITING_REPLY", "계약서 회신 기다리기", null, "회신 부탁드립니다"));

  @MockitoBean AiMemoryReader memoryReader;

  @Autowired MailAnalysisService analysis;
  @Autowired DSLContext dsl;
  @Autowired EmailContentRepository contentRepo;
  @Autowired AiAgentMailClient mailClient;
  @Autowired AssistantResolver assistantResolver;
  @Autowired MailTodoSuggestionRepository todoRepo;

  @BeforeEach
  void assistants() {
    // 기본: 공통 비서만 있는 사용자(개인 비서 없음)
    when(assistantResolver.resolveOrEmpty(anyLong())).thenReturn(Optional.of(SPEC));
    when(assistantResolver.hasAssistant(anyLong())).thenReturn(true);
    when(assistantResolver.resolvePersonalOrEmpty(anyLong())).thenReturn(Optional.empty());
    when(assistantResolver.hasPersonalAssistant(anyLong())).thenReturn(false);
    when(assistantResolver.resolveWorkspaceOrEmpty()).thenReturn(Optional.empty());
    when(assistantResolver.hasWorkspaceAssistant()).thenReturn(false);
  }

  /** 폴더를 만든다(서버 보낸편지함 여부는 serverSent). */
  private long folder(long accountId, String name, boolean serverSent) {
    return dsl.insertInto(EMAIL_FOLDER)
        .set(EMAIL_FOLDER.TENANT_ID, 1L)
        .set(EMAIL_FOLDER.ACCOUNT_ID, accountId)
        .set(EMAIL_FOLDER.NAME, name)
        .set(EMAIL_FOLDER.SERVER_SENT, serverSent)
        .returning(EMAIL_FOLDER.ID)
        .fetchOne()
        .getId();
  }

  /** 폴더에 메일 한 통(본문 적재 완료). */
  private long mail(Box box, long folderId, String from, String to) {
    long content = MailAnalysisFixtures.content(dsl, contentRepo, LONG_BODY, "미리보기");
    return MailAnalysisFixtures.envelope(dsl, box.accountId(), folderId, content, from, to, null);
  }

  /** 앱 발송 기록 폴더(SENT)에 내가 minsu 에게 보낸 메일. */
  private long sentMail(Box box) {
    long sent = folder(box.accountId(), EmailFolderRepository.LOCAL_SENT, false);
    return mail(box, sent, box.address(), "minsu@acme.com");
  }

  /** 받은편지함의 읽은 메일(minsu → 나). */
  private long readInbox(Box box) {
    long env = mail(box, box.folderId(), "minsu@acme.com", box.address());
    MailAnalysisFixtures.markSeen(dsl, env);
    return env;
  }

  private void setMessageId(long id, String messageId) {
    dsl.update(EMAIL_MESSAGE)
        .set(EMAIL_MESSAGE.MESSAGE_ID, messageId)
        .where(EMAIL_MESSAGE.ID.eq(id))
        .execute();
  }

  private static AnalyzePersonalResult withTodos(List<TodoItem> todos) {
    return new AnalyzePersonalResult(null, null, false, null, null, todos);
  }

  private AnalyzePersonalRequest captured() {
    ArgumentCaptor<AnalyzePersonalRequest> req =
        ArgumentCaptor.forClass(AnalyzePersonalRequest.class);
    verify(mailClient).analyzePersonal(req.capture());
    return req.getValue();
  }

  private List<SuggestionRow> suggestions(Box box) {
    return todoRepo.list(box.userId(), "SUGGESTED");
  }

  private OffsetDateTime extractedAt(long id) {
    return dsl.select(EMAIL_MESSAGE.TODO_EXTRACTED_AT)
        .from(EMAIL_MESSAGE)
        .where(EMAIL_MESSAGE.ID.eq(id))
        .fetchOne(EMAIL_MESSAGE.TODO_EXTRACTED_AT);
  }

  private OffsetDateTime analyzedAt(long id) {
    return dsl.select(EMAIL_MESSAGE.AI_ANALYZED_AT)
        .from(EMAIL_MESSAGE)
        .where(EMAIL_MESSAGE.ID.eq(id))
        .fetchOne(EMAIL_MESSAGE.AI_ANALYZED_AT);
  }

  private TodoExtractOutcome extract(Box box, long env) {
    return analysis.extractTodosOnly(box.userId(), env, analysis.newProfileCache());
  }

  @Test
  void sentMail_extractsAwaitingReplyOnly() {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long env = sentMail(box);
    when(mailClient.analyzePersonal(any())).thenReturn(withTodos(BOTH));

    assertThat(extract(box, env)).isEqualTo(TodoExtractOutcome.CALLED);

    AnalyzePersonalRequest req = captured();
    assertThat(req.includeTodos()).isEqualTo(Boolean.TRUE);
    assertThat(req.includeNeedsReply()).isFalse();
    assertThat(req.includePersonalSummary()).isFalse();
    assertThat(req.includeCategory()).isFalse();
    assertThat(req.mailDirection()).isEqualTo("SENT");
    assertThat(req.receivedAt()).isNotBlank();
    List<SuggestionRow> rows = suggestions(box);
    assertThat(rows).hasSize(1);
    assertThat(rows.get(0).kind()).isEqualTo("AWAITING_REPLY");
    assertThat(rows.get(0).title()).isEqualTo("계약서 회신 기다리기");
    assertThat(extractedAt(env)).isNotNull();
    assertThat(analyzedAt(env)).isNull(); // ④ 결과 컬럼은 그대로
  }

  @Test
  void readInboxMail_extractsBoth() {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long env = readInbox(box);
    when(mailClient.analyzePersonal(any())).thenReturn(withTodos(BOTH));

    assertThat(extract(box, env)).isEqualTo(TodoExtractOutcome.CALLED);

    AnalyzePersonalRequest req = captured();
    assertThat(req.mailDirection()).isNull();
    assertThat(req.includeTodos()).isEqualTo(Boolean.TRUE);
    assertThat(req.includeNeedsReply()).isFalse();
    assertThat(suggestions(box))
        .extracting(SuggestionRow::kind)
        .containsExactlyInAnyOrder("MY_TASK", "AWAITING_REPLY");
    assertThat(extractedAt(env)).isNotNull();
    assertThat(analyzedAt(env)).isNull();
  }

  @Test
  void inboxBlockedByRules_isMarkedWithoutCall() {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long env = mail(box, box.folderId(), "noreply@acme.com", box.address());

    assertThat(extract(box, env)).isEqualTo(TodoExtractOutcome.MARKED_WITHOUT_CALL);

    verify(mailClient, never()).analyzePersonal(any());
    assertThat(extractedAt(env)).isNotNull();
    assertThat(suggestions(box)).isEmpty();
  }

  @Test
  void olderThan14Days_isMarkedWithoutCall() {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long inbox = readInbox(box);
    MailAnalysisFixtures.receivedDaysAgo(dsl, inbox, 15);
    long sent = sentMail(box);
    MailAnalysisFixtures.receivedDaysAgo(dsl, sent, 15);

    assertThat(extract(box, inbox)).isEqualTo(TodoExtractOutcome.MARKED_WITHOUT_CALL);
    assertThat(extract(box, sent)).isEqualTo(TodoExtractOutcome.MARKED_WITHOUT_CALL);

    verify(mailClient, never()).analyzePersonal(any());
    assertThat(extractedAt(inbox)).isNotNull();
    assertThat(extractedAt(sent)).isNotNull();
  }

  @Test
  void sentServerCopyOfAppSent_isMarkedWithoutCall() {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long appSent = sentMail(box);
    setMessageId(appSent, "<same-2393@corp>");
    long serverSent = folder(box.accountId(), "Sent Items", true);
    long copy = mail(box, serverSent, box.address(), "minsu@acme.com");
    setMessageId(copy, "<same-2393@corp>");

    assertThat(extract(box, copy)).isEqualTo(TodoExtractOutcome.MARKED_WITHOUT_CALL);

    verify(mailClient, never()).analyzePersonal(any());
    assertThat(extractedAt(copy)).isNotNull();
    assertThat(extractedAt(appSent)).isNull();
  }

  @Test
  void sentToOnlyMyself_isMarkedWithoutCall() {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long sent = folder(box.accountId(), EmailFolderRepository.LOCAL_SENT, false);
    long env = mail(box, sent, box.address(), box.address().toUpperCase());

    assertThat(extract(box, env)).isEqualTo(TodoExtractOutcome.MARKED_WITHOUT_CALL);

    verify(mailClient, never()).analyzePersonal(any());
    assertThat(extractedAt(env)).isNotNull();
  }

  @Test
  void limitWait_doesNotMark() {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long env = sentMail(box);
    long credentialId = 970_000_000L + System.nanoTime() % 1_000_000L;
    doReturn(AssistantResolution.waiting(credentialId, Instant.now().plus(Duration.ofHours(1))))
        .when(assistantResolver)
        .resolution(box.userId());

    assertThat(extract(box, env)).isEqualTo(TodoExtractOutcome.SKIPPED_NO_ASSISTANT);

    verify(mailClient, never()).analyzePersonal(any());
    assertThat(extractedAt(env)).isNull();
  }

  @Test
  void noAssistant_doesNotMark() {
    when(assistantResolver.resolveOrEmpty(anyLong())).thenReturn(Optional.empty());
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long env = readInbox(box);

    assertThat(extract(box, env)).isEqualTo(TodoExtractOutcome.SKIPPED_NO_ASSISTANT);

    verify(mailClient, never()).analyzePersonal(any());
    assertThat(extractedAt(env)).isNull();
  }

  @Test
  void accountAiOff_isNotReady() {
    Box box = MailAnalysisFixtures.mailbox(dsl, false);
    long env = readInbox(box);

    assertThat(extract(box, env)).isEqualTo(TodoExtractOutcome.SKIPPED_NOT_READY);

    verify(mailClient, never()).analyzePersonal(any());
    assertThat(extractedAt(env)).isNull();
  }

  @Test
  void emptyBody_isMarkedWithoutCall() {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long sent = folder(box.accountId(), EmailFolderRepository.LOCAL_SENT, false);
    long content = MailAnalysisFixtures.content(dsl, contentRepo, "", "");
    long env =
        MailAnalysisFixtures.envelope(
            dsl, box.accountId(), sent, content, box.address(), "minsu@acme.com", null);

    // 적재됐지만 새 본문이 비었다 — 앞으로도 뽑을 것이 없으니 찍어서 백필 후보에서 뺀다
    assertThat(extract(box, env)).isEqualTo(TodoExtractOutcome.MARKED_WITHOUT_CALL);

    verify(mailClient, never()).analyzePersonal(any());
    assertThat(extractedAt(env)).isNotNull();
  }

  @Test
  void agentFailure_leavesUnmarked() {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long env = sentMail(box);
    when(mailClient.analyzePersonal(any())).thenThrow(new MailAiException("실패", null));

    assertThatThrownBy(() -> extract(box, env)).isInstanceOf(MailAiException.class);

    assertThat(extractedAt(env)).isNull();
    assertThat(suggestions(box)).isEmpty();
  }

  @Test
  void secondExtraction_noDuplicate() {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long env = sentMail(box);
    when(mailClient.analyzePersonal(any())).thenReturn(withTodos(BOTH));

    assertThat(extract(box, env)).isEqualTo(TodoExtractOutcome.CALLED);
    assertThat(extract(box, env)).isEqualTo(TodoExtractOutcome.MARKED_WITHOUT_CALL);

    verify(mailClient, times(1)).analyzePersonal(any());
    assertThat(suggestions(box)).hasSize(1);
  }

  @Test
  void personalAnalysisWithTodos_marksExtracted() {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long env = mail(box, box.folderId(), "minsu@acme.com", box.address()); // 안 읽은 받은 메일
    when(mailClient.analyzePersonal(any()))
        .thenReturn(new AnalyzePersonalResult(true, null, false, null, null, BOTH));

    analysis.analyzePersonal(box.userId(), env, analysis.newProfileCache());

    assertThat(extractedAt(env)).isNotNull();
    assertThat(suggestions(box)).hasSize(2);
    // ④ 가 이미 뽑았으면 추출 전용 호출은 부르지 않는다(제안 한 벌)
    assertThat(extract(box, env)).isEqualTo(TodoExtractOutcome.MARKED_WITHOUT_CALL);
    verify(mailClient, times(1)).analyzePersonal(any());
    assertThat(suggestions(box)).hasSize(2);
  }
}
