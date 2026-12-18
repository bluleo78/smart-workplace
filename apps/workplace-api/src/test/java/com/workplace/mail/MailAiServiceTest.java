package com.workplace.mail;

import static com.workplace.jooq.Tables.EMAIL_ACCOUNT;
import static com.workplace.jooq.Tables.USER;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doReturn;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.workplace.auth.exception.AssistantLimitWaitingException;
import com.workplace.auth.repository.AiAgentCredentialRepository;
import com.workplace.auth.service.AssistantLimitWaitService;
import com.workplace.auth.service.AssistantResolution;
import com.workplace.auth.service.AssistantResolver;
import com.workplace.auth.service.AssistantSpec;
import com.workplace.global.ai.AiMemoryLine;
import com.workplace.global.ai.AiMemoryReader;
import com.workplace.global.ai.SharedAiMemoryReader;
import com.workplace.global.ai.SharedMemories;
import com.workplace.global.ai.SharedMemoryLine;
import com.workplace.global.security.EncryptionService;
import com.workplace.global.tenant.TenantContext;
import com.workplace.mail.dto.EmailAccountRequest;
import com.workplace.mail.dto.MailComposeDraft;
import com.workplace.mail.dto.MailComposeDraftRequest;
import com.workplace.mail.dto.MailDraftCoaching;
import com.workplace.mail.dto.MailDraftCoachingRequest;
import com.workplace.mail.dto.MailSecurity;
import com.workplace.mail.dto.MailSummary;
import com.workplace.mail.dto.MailSummaryStatus;
import com.workplace.mail.dto.ParsedMessage;
import com.workplace.mail.exception.EmailAccountNotFoundException;
import com.workplace.mail.exception.EmailMessageNotFoundException;
import com.workplace.mail.exception.MailAiException;
import com.workplace.mail.exception.MailAiUnavailableException;
import com.workplace.mail.outbound.AiAgentMailClient;
import com.workplace.mail.outbound.MailAiMessages.AnalyzeContentRequest;
import com.workplace.mail.outbound.MailAiMessages.AnalyzeContentResult;
import com.workplace.mail.outbound.MailAiMessages.AnalyzePersonalRequest;
import com.workplace.mail.outbound.MailAiMessages.AnalyzePersonalResult;
import com.workplace.mail.outbound.MailAiMessages.CoachingNoteWire;
import com.workplace.mail.outbound.MailAiMessages.ComposeDraftRequest;
import com.workplace.mail.outbound.MailAiMessages.ComposeDraftResult;
import com.workplace.mail.outbound.MailAiMessages.DraftCoachingRequest;
import com.workplace.mail.outbound.MailAiMessages.DraftCoachingResult;
import com.workplace.mail.outbound.MailAiMessages.ReplyDraftRequest;
import com.workplace.mail.outbound.MailAiMessages.ReplyDraftResult;
import com.workplace.mail.repository.EmailAccountRepository;
import com.workplace.mail.repository.EmailContentRepository;
import com.workplace.mail.repository.EmailFolderRepository;
import com.workplace.mail.repository.EmailMessageRepository;
import com.workplace.mail.service.MailAiService;
import com.workplace.mail.service.MailAnalysisFixtures;
import com.workplace.support.ExternalClientMockedTestBase;
import com.workplace.support.LimitWaitFixtures;
import com.workplace.support.TestFixtures;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.atomic.AtomicReference;
import org.jooq.DSLContext;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.client.HttpServerErrorException;

/** MailAiService 통합 테스트. ai-agent 클라이언트와 비서 해석기는 Mock으로 대체 — 서비스 로직(캐시, gate)만 검증. */
@Transactional
class MailAiServiceTest extends ExternalClientMockedTestBase {

  @Autowired MailAiService mailAiService;
  @Autowired DSLContext dsl;
  @Autowired EmailAccountRepository accountRepo;
  @Autowired EmailFolderRepository folderRepo;
  @Autowired EmailMessageRepository messageRepo;
  @Autowired EmailContentRepository contentRepo;
  @Autowired EncryptionService encryption;
  @Autowired PlatformTransactionManager ptm;
  @Autowired AiAgentCredentialRepository credentialRepo;
  @Autowired AssistantLimitWaitService waitService;

  /** ai-agent 실호출 차단 — 더미 응답으로 고정. */
  @Autowired AiAgentMailClient mailClient;

  /** 비서 해석은 관심 밖 — 더미 사양으로 고정. */
  @Autowired AssistantResolver assistantResolver;

  /** 메일 메모리(WP-381) — 공통 spy(IntegrationTestBase). 스텁하지 않으면 실제로 읽으며, 새 사용자는 메모리가 없어 빈 목록이다. */
  @Autowired AiMemoryReader memoryReader;

  /** 공용 메모리(WP-386) — 공통 spy(IntegrationTestBase). 스텁하지 않으면 실제로 읽는다. */
  @Autowired SharedAiMemoryReader sharedReader;

  private void stubAssistant() {
    AssistantSpec spec = new AssistantSpec(5L, "claude-sonnet-4-6", "NORMAL", 8);
    // coachDraft / replyDraft 는 requireSpec → resolve 경로 사용
    when(assistantResolver.resolve(anyLong())).thenReturn(spec);
    // summarize 는 resolveWorkspaceOrEmpty / resolvePersonalOrEmpty 경로 사용(2-tier)
    when(assistantResolver.resolveWorkspaceOrEmpty()).thenReturn(Optional.of(spec));
    when(assistantResolver.hasWorkspaceAssistant()).thenReturn(true);
    when(assistantResolver.resolvePersonalOrEmpty(anyLong())).thenReturn(Optional.empty());
    when(assistantResolver.hasPersonalAssistant(anyLong())).thenReturn(false);
    when(assistantResolver.resolveOrEmpty(anyLong())).thenReturn(Optional.of(spec));
    when(assistantResolver.hasAssistant(anyLong())).thenReturn(true);
  }

  /** AI 활성화된 계정 생성 헬퍼. */
  private long createAccount(long userId, String email, boolean aiEnabled) {
    EmailAccountRequest req =
        new EmailAccountRequest(
            email,
            "표시명",
            "127.0.0.1",
            MailTestPorts.IMAP,
            MailSecurity.NONE,
            email,
            "127.0.0.1",
            MailTestPorts.SMTP,
            MailSecurity.NONE,
            email,
            "pw",
            aiEnabled);
    return accountRepo.insert(userId, req, encryption.encrypt("pw"));
  }

  /**
   * 테스트용 메시지를 INBOX 폴더에 삽입하고 생성된 envelope id 반환.
   *
   * <p>Task9 이후 email_message 에는 subject/body/snippet 컬럼이 없다 — ParsedMessage + insertIgnoreConflict
   * 경로로 email_content 행을 생성하고 content_id 를 연결한다. 이를 통해 MailAiService 가 email_content JOIN 에서
   * subject/body 를 실제로 읽는지 검증할 수 있다.
   */
  private long insertMessage(long accountId, long folderId, String msgId, String threadId) {
    ParsedMessage msg =
        new ParsedMessage(
            System.nanoTime(),
            msgId,
            threadId,
            null,
            null,
            "sender@example.com",
            null,
            null,
            null,
            "테스트 제목", // subject → email_content 에 저장
            Instant.now(),
            Instant.now(),
            false,
            false,
            null,
            null,
            "스니펫",
            List.of());
    long envId = messageRepo.insertIgnoreConflict(accountId, folderId, msg).orElseThrow();
    // content_id 를 통해 본문 적재 — 서비스가 JOIN 으로 읽음을 보장
    Long contentId =
        dsl.select(com.workplace.jooq.tables.EmailMessage.EMAIL_MESSAGE.CONTENT_ID)
            .from(com.workplace.jooq.tables.EmailMessage.EMAIL_MESSAGE)
            .where(com.workplace.jooq.tables.EmailMessage.EMAIL_MESSAGE.ID.eq(envId))
            .fetchOneInto(Long.class);
    contentRepo.updateBody(contentId, "테스트 본문", null, "스니펫");
    TestFixtures.markMailFetched(dsl, envId);
    return envId;
  }

  /** 본문을 지정해 INBOX 메시지 삽입(기존 insertMessage 와 같은 경로). */
  private long insertMessage(
      long accountId, long folderId, String msgId, String threadId, String body) {
    long envId = insertMessage(accountId, folderId, msgId, threadId);
    Long contentId =
        dsl.select(com.workplace.jooq.tables.EmailMessage.EMAIL_MESSAGE.CONTENT_ID)
            .from(com.workplace.jooq.tables.EmailMessage.EMAIL_MESSAGE)
            .where(com.workplace.jooq.tables.EmailMessage.EMAIL_MESSAGE.ID.eq(envId))
            .fetchOneInto(Long.class);
    contentRepo.updateBody(contentId, body, null, "스니펫");
    return envId;
  }

  private Long contentIdOf(long envId) {
    return dsl.select(com.workplace.jooq.tables.EmailMessage.EMAIL_MESSAGE.CONTENT_ID)
        .from(com.workplace.jooq.tables.EmailMessage.EMAIL_MESSAGE)
        .where(com.workplace.jooq.tables.EmailMessage.EMAIL_MESSAGE.ID.eq(envId))
        .fetchOneInto(Long.class);
  }

  /** 공통 티어: 미분석이면 ③ 을 즉시 실행해 READY, 두 번째는 캐시 — LLM 1회. */
  @Test
  void summarize_commonTier_generatesOnce_thenCached() {
    long userId = TestFixtures.createHuman(dsl);
    long accountId = createAccount(userId, "ai-svc@test.local", false);
    long folderId = folderRepo.ensureFolder(accountId, "INBOX").id();
    long msgId =
        insertMessage(
            accountId,
            folderId,
            "svc-msg-1@test.local",
            "svc-thread-1",
            MailAnalysisFixtures.LONG_BODY);
    stubAssistant();
    when(mailClient.analyzeContent(any())).thenReturn(new AnalyzeContentResult("업무", "• 캐시될요약"));

    MailSummary first = mailAiService.summarize(userId, msgId);
    MailSummary second = mailAiService.summarize(userId, msgId);

    assertThat(first).isEqualTo(MailSummary.ready("• 캐시될요약"));
    assertThat(second).isEqualTo(MailSummary.ready("• 캐시될요약"));
    verify(mailClient, times(1)).analyzeContent(any());
  }

  /** #484: LLM 빈 응답 → EMPTY, 재조회 시 재호출 없음. */
  @Test
  void summarize_llmBlank_emptyAndNoRetry() {
    long userId = TestFixtures.createHuman(dsl);
    long accountId = createAccount(userId, "ai-svc-blank@test.local", false);
    long folderId = folderRepo.ensureFolder(accountId, "INBOX").id();
    long msgId =
        insertMessage(
            accountId,
            folderId,
            "svc-blank-1@test.local",
            "svc-blank-t1",
            MailAnalysisFixtures.LONG_BODY);
    stubAssistant();
    when(mailClient.analyzeContent(any())).thenReturn(new AnalyzeContentResult("업무", " \n\t "));

    assertThat(mailAiService.summarize(userId, msgId)).isEqualTo(MailSummary.empty());
    assertThat(mailAiService.summarize(userId, msgId)).isEqualTo(MailSummary.empty());
    verify(mailClient, times(1)).analyzeContent(any());
  }

  /** ai_enabled=false + 공통 비서 없음 → 503(시도조차 못함 — 기존 계약). */
  @Test
  void summarize_aiDisabled_noWorkspace_503() {
    long userId = TestFixtures.createHuman(dsl);
    long accountId = createAccount(userId, "no-ai@test.local", false);
    long folderId = folderRepo.ensureFolder(accountId, "INBOX").id();
    long msgId = insertMessage(accountId, folderId, "svc-msg-2@test.local", "svc-thread-2");

    assertThatThrownBy(() -> mailAiService.summarize(userId, msgId))
        .isInstanceOf(MailAiUnavailableException.class)
        .hasMessageContaining("AI 비서가 아직 설정되지 않았습니다");
    verify(mailClient, never()).analyzeContent(any());
  }

  /** M4: 비서는 있지만 본문이 아직 적재되지 않았으면 "비서 미설정" 이 아닌 일반 문구의 503. */
  @Test
  void summarize_notFetched_503_genericMessage() {
    long userId = TestFixtures.createHuman(dsl);
    long accountId = createAccount(userId, "nf@test.local", false);
    long folderId = folderRepo.ensureFolder(accountId, "INBOX").id();
    long msgId = insertMessage(accountId, folderId, "svc-nf@test.local", "svc-nf-t");
    dsl.update(com.workplace.jooq.tables.EmailMessage.EMAIL_MESSAGE)
        .set(
            com.workplace.jooq.tables.EmailMessage.EMAIL_MESSAGE.FETCHED_AT,
            (java.time.OffsetDateTime) null)
        .where(com.workplace.jooq.tables.EmailMessage.EMAIL_MESSAGE.ID.eq(msgId))
        .execute();
    stubAssistant();

    assertThatThrownBy(() -> mailAiService.summarize(userId, msgId))
        .isInstanceOf(MailAiUnavailableException.class)
        .hasMessageContaining("요약을 아직 만들 수 없습니다")
        .hasMessageNotContaining("설정되지 않았");
  }

  /** M2: ③ 이 안 돈 메일에 강제 요약을 하면 category 도 함께 받아 채우고 같은 원본 사본의 ⑤ 를 재계산한다. */
  @Test
  void forceSummarize_fillsEmptyCategory_andRecomputesNeedsReply() {
    var box = MailAnalysisFixtures.mailbox(dsl, false);
    long content =
        MailAnalysisFixtures.content(dsl, contentRepo, MailAnalysisFixtures.LONG_BODY, "미리보기");
    long env =
        MailAnalysisFixtures.envelope(dsl, box, content, "boss@corp.com", box.address(), null);
    MailAnalysisFixtures.markPersonallyAnalyzed(dsl, env, true); // raw=true, 최종=true
    stubAssistant();
    when(mailClient.analyzeContent(any())).thenReturn(new AnalyzeContentResult("알림", "• 강제 요약"));

    assertThat(mailAiService.forceSummarize(box.userId(), env))
        .isEqualTo(MailSummary.ready("• 강제 요약"));

    ArgumentCaptor<AnalyzeContentRequest> req =
        ArgumentCaptor.forClass(AnalyzeContentRequest.class);
    verify(mailClient).analyzeContent(req.capture());
    assertThat(req.getValue().includeCategory()).isTrue();
    assertThat(
            dsl.select(com.workplace.jooq.tables.EmailContent.EMAIL_CONTENT.AI_CATEGORY)
                .from(com.workplace.jooq.tables.EmailContent.EMAIL_CONTENT)
                .where(com.workplace.jooq.tables.EmailContent.EMAIL_CONTENT.ID.eq(content))
                .fetchOneInto(String.class))
        .isEqualTo("알림");
    assertThat(
            dsl.select(com.workplace.jooq.tables.EmailMessage.EMAIL_MESSAGE.AI_NEEDS_REPLY)
                .from(com.workplace.jooq.tables.EmailMessage.EMAIL_MESSAGE)
                .where(com.workplace.jooq.tables.EmailMessage.EMAIL_MESSAGE.ID.eq(env))
                .fetchOneInto(Boolean.class))
        .isFalse(); // 알림 분류 → ⑤ 가 false 로 재계산
  }

  /** 짧은 본문은 요약 생략 → EMPTY(버튼도 숨김), 두 번째 GET 은 LLM 을 다시 부르지 않는다. */
  @Test
  void summarize_shortBody_emptyAndNoRetry() {
    long userId = TestFixtures.createHuman(dsl);
    long accountId = createAccount(userId, "ai-short@test.local", false);
    long folderId = folderRepo.ensureFolder(accountId, "INBOX").id();
    long msgId = insertMessage(accountId, folderId, "svc-short@test.local", "svc-short-t", "짧은 본문");
    stubAssistant();
    when(mailClient.analyzeContent(any())).thenReturn(new AnalyzeContentResult("업무", null));

    assertThat(mailAiService.summarize(userId, msgId)).isEqualTo(MailSummary.empty());
    assertThat(mailAiService.summarize(userId, msgId)).isEqualTo(MailSummary.empty());
    ArgumentCaptor<AnalyzeContentRequest> req =
        ArgumentCaptor.forClass(AnalyzeContentRequest.class);
    verify(mailClient, times(1)).analyzeContent(req.capture());
    assertThat(req.getValue().includeSummary()).isFalse();
  }

  /** 자동 발송 + 긴 본문 → SKIPPED(버튼). 강제 생성은 미리보기가 아닌 새 본문으로 요약만 요청하고 READY. */
  @Test
  void summarize_autoGeneratedLong_skipped_thenForceReady() {
    long userId = TestFixtures.createHuman(dsl);
    long accountId = createAccount(userId, "ai-auto@test.local", false);
    long folderId = folderRepo.ensureFolder(accountId, "INBOX").id();
    long msgId =
        insertMessage(
            accountId,
            folderId,
            "svc-auto@test.local",
            "svc-auto-t",
            MailAnalysisFixtures.LONG_BODY);
    contentRepo.markAutoGenerated(contentIdOf(msgId));
    stubAssistant();
    when(mailClient.analyzeContent(any()))
        .thenReturn(new AnalyzeContentResult("뉴스레터", null))
        .thenReturn(new AnalyzeContentResult(null, "• 강제 요약"));

    assertThat(mailAiService.summarize(userId, msgId).status())
        .isEqualTo(MailSummaryStatus.SKIPPED);
    assertThat(mailAiService.forceSummarize(userId, msgId)).isEqualTo(MailSummary.ready("• 강제 요약"));

    ArgumentCaptor<AnalyzeContentRequest> req =
        ArgumentCaptor.forClass(AnalyzeContentRequest.class);
    verify(mailClient, times(2)).analyzeContent(req.capture());
    AnalyzeContentRequest forced = req.getAllValues().get(1);
    assertThat(forced.includeSummary()).isTrue();
    assertThat(forced.includeCategory()).isFalse();
    assertThat(forced.body()).contains("배포 일정"); // 미리보기("스니펫")가 아닌 새 본문
    assertThat(mailAiService.summarize(userId, msgId)).isEqualTo(MailSummary.ready("• 강제 요약"));
  }

  /** 개인 티어(AI 사용 + 개인 비서) + 미분석 → ④ 전체 분석으로 개인 요약 READY. */
  @Test
  void summarize_personalTier_notAnalyzed_runsPersonalAnalysis() {
    long userId = TestFixtures.createHuman(dsl);
    long accountId = createAccount(userId, "ai-personal@test.local", true);
    long folderId = folderRepo.ensureFolder(accountId, "INBOX").id();
    long msgId =
        insertMessage(
            accountId, folderId, "svc-p@test.local", "svc-p-t", MailAnalysisFixtures.LONG_BODY);
    stubAssistant();
    AssistantSpec personal = new AssistantSpec(6L, "claude-sonnet-4-6", "NORMAL", 8);
    when(assistantResolver.resolvePersonalOrEmpty(anyLong())).thenReturn(Optional.of(personal));
    when(assistantResolver.hasPersonalAssistant(anyLong())).thenReturn(true);
    when(mailClient.analyzePersonal(any()))
        .thenReturn(new AnalyzePersonalResult(false, "• 핵심: 배포 일정", true, null));

    assertThat(mailAiService.summarize(userId, msgId)).isEqualTo(MailSummary.ready("• 핵심: 배포 일정"));
    verify(mailClient, times(1)).analyzePersonal(any());
    verify(mailClient, never()).analyzeContent(any());
  }

  /** 개인 요약 생략(짧은 본문)은 GET 마다 재생성하지 않는다 — 생략 표시가 "시도함" 역할. */
  @Test
  void summarize_personalSkipped_notRegenerated() {
    long userId = TestFixtures.createHuman(dsl);
    long accountId = createAccount(userId, "ai-pskip@test.local", true);
    long folderId = folderRepo.ensureFolder(accountId, "INBOX").id();
    long msgId = insertMessage(accountId, folderId, "svc-ps@test.local", "svc-ps-t", "짧은 본문");
    stubAssistant();
    when(assistantResolver.resolvePersonalOrEmpty(anyLong()))
        .thenReturn(Optional.of(new AssistantSpec(6L, "claude-sonnet-4-6", "NORMAL", 8)));
    when(assistantResolver.hasPersonalAssistant(anyLong())).thenReturn(true);
    when(mailClient.analyzePersonal(any()))
        .thenReturn(new AnalyzePersonalResult(false, null, false, null));

    assertThat(mailAiService.summarize(userId, msgId)).isEqualTo(MailSummary.empty());
    assertThat(mailAiService.summarize(userId, msgId)).isEqualTo(MailSummary.empty());
    verify(mailClient, times(1)).analyzePersonal(any());
  }

  /** 타인 메일은 요약 조회·강제 생성 모두 404(EmailMessageNotFoundException) — 존재 노출 금지, LLM 호출 없음. */
  @Test
  void summarizeAndForce_otherUsersMessage_notFound() {
    long owner = TestFixtures.createHuman(dsl);
    long other = TestFixtures.createHuman(dsl);
    long accountId = createAccount(owner, "ai-authz@test.local", false);
    long folderId = folderRepo.ensureFolder(accountId, "INBOX").id();
    long msgId =
        insertMessage(
            accountId,
            folderId,
            "svc-authz@test.local",
            "svc-authz-t",
            MailAnalysisFixtures.LONG_BODY);
    stubAssistant();

    assertThatThrownBy(() -> mailAiService.summarize(other, msgId))
        .isInstanceOf(EmailMessageNotFoundException.class);
    assertThatThrownBy(() -> mailAiService.forceSummarize(other, msgId))
        .isInstanceOf(EmailMessageNotFoundException.class);
    verify(mailClient, never()).analyzeContent(any());
    verify(mailClient, never()).analyzePersonal(any());
  }

  /** 개인 티어 강제 생성: 자동 발송이라 개인 요약이 생략된 메일 → 버튼(POST)이 개인 경로로 새 본문 요약을 만들고 캐시한다. */
  @Test
  void forceSummarize_personalTier_generatesViaPersonalPath() {
    long userId = TestFixtures.createHuman(dsl);
    long accountId = createAccount(userId, "ai-pforce@test.local", true);
    long folderId = folderRepo.ensureFolder(accountId, "INBOX").id();
    long msgId =
        insertMessage(
            accountId, folderId, "svc-pf@test.local", "svc-pf-t", MailAnalysisFixtures.LONG_BODY);
    contentRepo.markAutoGenerated(contentIdOf(msgId));
    stubAssistant();
    when(assistantResolver.resolvePersonalOrEmpty(anyLong()))
        .thenReturn(Optional.of(new AssistantSpec(6L, "claude-sonnet-4-6", "NORMAL", 8)));
    when(assistantResolver.hasPersonalAssistant(anyLong())).thenReturn(true);
    // WP-1812: 자동 발송(규칙 차단)이라 첫 요약 조회의 ④ 는 LLM 을 부르지 않는다 — 호출은 강제 생성 1회뿐이다
    when(mailClient.analyzePersonal(any()))
        .thenReturn(new AnalyzePersonalResult(false, "• 강제 개인 요약", true, null));

    assertThat(mailAiService.summarize(userId, msgId).status())
        .isEqualTo(MailSummaryStatus.SKIPPED);
    assertThat(mailAiService.forceSummarize(userId, msgId))
        .isEqualTo(MailSummary.ready("• 강제 개인 요약"));

    ArgumentCaptor<AnalyzePersonalRequest> req =
        ArgumentCaptor.forClass(AnalyzePersonalRequest.class);
    verify(mailClient, times(1)).analyzePersonal(req.capture());
    AnalyzePersonalRequest forced = req.getAllValues().get(0);
    assertThat(forced.includePersonalSummary()).isTrue();
    assertThat(forced.includeNeedsReply()).isFalse();
    assertThat(forced.body()).contains("배포 일정"); // 미리보기가 아닌 새 본문
    verify(mailClient, never()).analyzeContent(any());
    assertThat(mailAiService.summarize(userId, msgId)).isEqualTo(MailSummary.ready("• 강제 개인 요약"));
    verify(mailClient, times(1)).analyzePersonal(any());
  }

  /** 이미 요약이 있으면 강제 생성은 캐시를 그대로 돌려주고 LLM 을 부르지 않는다. */
  @Test
  void forceSummarize_existingSummary_readyWithoutLlm() {
    long userId = TestFixtures.createHuman(dsl);
    long accountId = createAccount(userId, "ai-fexist@test.local", false);
    long folderId = folderRepo.ensureFolder(accountId, "INBOX").id();
    long msgId =
        insertMessage(
            accountId, folderId, "svc-fe@test.local", "svc-fe-t", MailAnalysisFixtures.LONG_BODY);
    stubAssistant();
    when(mailClient.analyzeContent(any())).thenReturn(new AnalyzeContentResult("업무", "• 기존 요약"));
    mailAiService.summarize(userId, msgId);

    assertThat(mailAiService.forceSummarize(userId, msgId)).isEqualTo(MailSummary.ready("• 기존 요약"));
    verify(mailClient, times(1)).analyzeContent(any());
  }

  /** 강제 생성인데 비서가 없으면 503. */
  @Test
  void forceSummarize_noAssistant_503() {
    long userId = TestFixtures.createHuman(dsl);
    long accountId = createAccount(userId, "ai-force-none@test.local", false);
    long folderId = folderRepo.ensureFolder(accountId, "INBOX").id();
    long msgId = insertMessage(accountId, folderId, "svc-fn@test.local", "svc-fn-t");

    assertThatThrownBy(() -> mailAiService.forceSummarize(userId, msgId))
        .isInstanceOf(MailAiUnavailableException.class);
  }

  /** #484 개인 티어: LLM 이 빈 개인 요약을 내면 EMPTY, 재조회 시 재호출 없음(MailTwoTierSummaryTest 의 같은 검증을 옮김). */
  @Test
  void summarize_personalTier_llmBlank_emptyAndNoRetry() {
    long userId = TestFixtures.createHuman(dsl);
    long accountId = createAccount(userId, "ai-pblank@test.local", true);
    long folderId = folderRepo.ensureFolder(accountId, "INBOX").id();
    long msgId =
        insertMessage(
            accountId, folderId, "svc-pb@test.local", "svc-pb-t", MailAnalysisFixtures.LONG_BODY);
    stubAssistant();
    when(assistantResolver.resolvePersonalOrEmpty(anyLong()))
        .thenReturn(Optional.of(new AssistantSpec(6L, "claude-sonnet-4-6", "NORMAL", 8)));
    when(assistantResolver.hasPersonalAssistant(anyLong())).thenReturn(true);
    when(mailClient.analyzePersonal(any()))
        .thenReturn(new AnalyzePersonalResult(false, " ", true, null));

    assertThat(mailAiService.summarize(userId, msgId)).isEqualTo(MailSummary.empty());
    assertThat(mailAiService.summarize(userId, msgId)).isEqualTo(MailSummary.empty());
    verify(mailClient, times(1)).analyzePersonal(any());
  }

  /**
   * 판단 13: 읽은 메일은 선제 분석 대상이 아니지만, 상세를 열면 GET …/summary 가 "아직 분석 전 → 즉시 생성" 경로로 요약을 만든다 — seen 게이트가
   * analyzeContent 에 들어가면 이 테스트가 깨진다.
   */
  @Test
  void summarize_readMail_analyzedOnOpen() {
    long userId = TestFixtures.createHuman(dsl);
    long accountId = createAccount(userId, "ai-read@test.local", false);
    long folderId = folderRepo.ensureFolder(accountId, "INBOX").id();
    long msgId =
        insertMessage(
            accountId,
            folderId,
            "svc-read@test.local",
            "svc-read-t",
            MailAnalysisFixtures.LONG_BODY);
    messageRepo.markSeen(msgId); // 웹 열람과 같은 읽음 처리(WP-148: seen_push_pending 도 함께 켜짐 — 요약과 무관)
    stubAssistant();
    when(mailClient.analyzeContent(any())).thenReturn(new AnalyzeContentResult("업무", "• 읽은 메일 요약"));

    assertThat(mailAiService.summarize(userId, msgId)).isEqualTo(MailSummary.ready("• 읽은 메일 요약"));
    verify(mailClient, times(1)).analyzeContent(any());
  }

  /** 새 메일 초안(inReplyToMessageId=null): thread 빈 리스트로 호출, 결과 매핑. */
  @Test
  void coachDraft_새메일_thread비어있음() {
    stubAssistant();
    long userId = TestFixtures.createHuman(dsl);
    long accountId = createAccount(userId, "ai@test.local", true);
    when(mailClient.coachDraft(any()))
        .thenReturn(
            new DraftCoachingResult(
                List.of(new CoachingNoteWire("TONE", "명령조가 강해요")), "<p>개선</p>"));

    MailDraftCoaching out =
        mailAiService.coachDraft(
            userId, new MailDraftCoachingRequest(accountId, "<p>빨리</p>", "빨리", null));

    assertThat(out.notes()).hasSize(1);
    assertThat(out.notes().get(0).dimension()).isEqualTo("TONE");
    assertThat(out.improvedBodyHtml()).isEqualTo("<p>개선</p>");
    ArgumentCaptor<DraftCoachingRequest> cap = ArgumentCaptor.forClass(DraftCoachingRequest.class);
    verify(mailClient).coachDraft(cap.capture());
    assertThat(cap.getValue().thread()).isEmpty();
    // WP-404: 서식(빈 줄·굵게 등)을 보존하도록 초안은 HTML 로 넘긴다.
    assertThat(cap.getValue().draftBody()).isEqualTo("<p>빨리</p>");
    assertThat(cap.getValue().replyingAs()).isEqualTo("ai@test.local");
  }

  /** WP-404: HTML 이 비어 있으면 텍스트로 대체한다. */
  @Test
  void coachDraft_HTML_없으면_텍스트로_대체() {
    stubAssistant();
    long userId = TestFixtures.createHuman(dsl);
    long accountId = createAccount(userId, "ai@test.local", true);
    when(mailClient.coachDraft(any())).thenReturn(new DraftCoachingResult(List.of(), "<p>개선</p>"));

    mailAiService.coachDraft(userId, new MailDraftCoachingRequest(accountId, "", "빨리", null));

    ArgumentCaptor<DraftCoachingRequest> cap = ArgumentCaptor.forClass(DraftCoachingRequest.class);
    verify(mailClient).coachDraft(cap.capture());
    assertThat(cap.getValue().draftBody()).isEqualTo("빨리");
  }

  /** 답장 초안(inReplyToMessageId 지정): 원문 스레드가 동봉되어 호출된다. */
  @Test
  void coachDraft_답장_스레드동봉() {
    stubAssistant();
    long userId = TestFixtures.createHuman(dsl);
    long accountId = createAccount(userId, "ai2@test.local", true);
    long folderId = folderRepo.ensureFolder(accountId, "INBOX").id();
    long msgId = insertMessage(accountId, folderId, "co-msg-1@test.local", "co-thread-1");
    when(mailClient.coachDraft(any())).thenReturn(new DraftCoachingResult(List.of(), "<p>개선</p>"));

    mailAiService.coachDraft(
        userId, new MailDraftCoachingRequest(accountId, "<p>답장</p>", "답장", msgId));

    ArgumentCaptor<DraftCoachingRequest> cap = ArgumentCaptor.forClass(DraftCoachingRequest.class);
    verify(mailClient).coachDraft(cap.capture());
    assertThat(cap.getValue().thread()).isNotEmpty();
  }

  /** ai_enabled=false 계정 → coachDraft 차단(503). */
  @Test
  void coachDraft_aiEnabled_false_차단() {
    long userId = TestFixtures.createHuman(dsl);
    long accountId = createAccount(userId, "no-ai-co@test.local", false);

    assertThatThrownBy(
            () ->
                mailAiService.coachDraft(
                    userId, new MailDraftCoachingRequest(accountId, "<p>x</p>", "x", null)))
        .isInstanceOf(MailAiUnavailableException.class);
  }

  /** 타 계정 accountId → 404(EmailAccountNotFoundException). */
  @Test
  void coachDraft_타계정_404() {
    long owner = TestFixtures.createHuman(dsl);
    long accountId = createAccount(owner, "owner-co@test.local", true);
    long stranger = TestFixtures.createHuman(dsl);

    assertThatThrownBy(
            () ->
                mailAiService.coachDraft(
                    stranger, new MailDraftCoachingRequest(accountId, "<p>x</p>", "x", null)))
        .isInstanceOf(EmailAccountNotFoundException.class);
  }

  /** WP-576: 새 메일 초안 — 제목이 비어 있으면 AI 제목을 돌려주고, 지시·받는사람·작성자가 요청에 실린다. */
  @Test
  void composeDraft_제목없으면_AI제목_반환하고_전달값을_싣는다() {
    stubAssistant();
    long userId = TestFixtures.createHuman(dsl);
    long accountId = createAccount(userId, "cmp@test.local", true);
    when(mailClient.composeDraft(any()))
        .thenReturn(new ComposeDraftResult(" 회의 일정 안내 ", "안녕하세요.\n\n[ ] 일정입니다."));

    MailComposeDraft out =
        mailAiService.composeDraft(
            userId,
            accountId,
            new MailComposeDraftRequest(
                " 회의 일정 안내해줘 ", List.of("a@x.com"), List.of("b@x.com"), "  "));

    assertThat(out.subject()).isEqualTo("회의 일정 안내");
    assertThat(out.body()).isEqualTo("안녕하세요.\n\n[ ] 일정입니다.");
    ArgumentCaptor<ComposeDraftRequest> cap = ArgumentCaptor.forClass(ComposeDraftRequest.class);
    verify(mailClient).composeDraft(cap.capture());
    assertThat(cap.getValue().instruction()).isEqualTo("회의 일정 안내해줘");
    assertThat(cap.getValue().to()).containsExactly("a@x.com");
    assertThat(cap.getValue().cc()).containsExactly("b@x.com");
    assertThat(cap.getValue().subject()).isEmpty();
    assertThat(cap.getValue().replyingAs()).isEqualTo("cmp@test.local");
    assertThat(cap.getValue().assistantAgentId()).isEqualTo(5L);
    // 맺음 인사용 보내는 사람 이름 — 사용자 이름(게이트와 같은 읽기 트랜잭션에서 읽는다)
    String userName =
        dsl.select(com.workplace.jooq.Tables.USER.NAME)
            .from(com.workplace.jooq.Tables.USER)
            .where(com.workplace.jooq.Tables.USER.ID.eq(userId))
            .fetchOne(com.workplace.jooq.Tables.USER.NAME);
    assertThat(cap.getValue().senderName()).isEqualTo(userName);
  }

  /** WP-576: 요청에 제목이 있으면 AI 가 제목을 지어도 응답 subject 는 null(사용자 제목 보존). 목록 null 은 빈 목록으로. */
  @Test
  void composeDraft_제목있으면_subject_null() {
    stubAssistant();
    long userId = TestFixtures.createHuman(dsl);
    long accountId = createAccount(userId, "cmp2@test.local", true);
    when(mailClient.composeDraft(any())).thenReturn(new ComposeDraftResult("멋대로 만든 제목", "본문"));

    MailComposeDraft out =
        mailAiService.composeDraft(
            userId, accountId, new MailComposeDraftRequest("써줘", null, null, "내 제목"));

    assertThat(out.subject()).isNull();
    assertThat(out.body()).isEqualTo("본문");
    ArgumentCaptor<ComposeDraftRequest> cap = ArgumentCaptor.forClass(ComposeDraftRequest.class);
    verify(mailClient).composeDraft(cap.capture());
    assertThat(cap.getValue().subject()).isEqualTo("내 제목");
    assertThat(cap.getValue().to()).isEmpty();
    assertThat(cap.getValue().cc()).isEmpty();
  }

  /** WP-576: ai_enabled=false 계정 → 503, ai-agent 는 호출하지 않는다. */
  @Test
  void composeDraft_aiEnabled_false_차단() {
    long userId = TestFixtures.createHuman(dsl);
    long accountId = createAccount(userId, "no-ai-cmp@test.local", false);

    assertThatThrownBy(
            () ->
                mailAiService.composeDraft(
                    userId, accountId, new MailComposeDraftRequest("써줘", null, null, null)))
        .isInstanceOf(MailAiUnavailableException.class);
    verify(mailClient, never()).composeDraft(any());
  }

  /** WP-576: 타 계정 accountId → 404, ai-agent 는 호출하지 않는다. */
  @Test
  void composeDraft_타계정_404() {
    long owner = TestFixtures.createHuman(dsl);
    long accountId = createAccount(owner, "owner-cmp@test.local", true);
    long stranger = TestFixtures.createHuman(dsl);

    assertThatThrownBy(
            () ->
                mailAiService.composeDraft(
                    stranger, accountId, new MailComposeDraftRequest("써줘", null, null, null)))
        .isInstanceOf(EmailAccountNotFoundException.class);
    verify(mailClient, never()).composeDraft(any());
  }

  /** WP-576: 에이전트가 빈 본문을 돌려주면 성공으로 넘기지 않고 502(MailAiException). */
  @Test
  void composeDraft_빈_본문이면_MailAiException() {
    stubAssistant();
    long userId = TestFixtures.createHuman(dsl);
    long accountId = createAccount(userId, "blank-cmp@test.local", true);
    when(mailClient.composeDraft(any())).thenReturn(new ComposeDraftResult("제목", "  "));

    assertThatThrownBy(
            () ->
                mailAiService.composeDraft(
                    userId, accountId, new MailComposeDraftRequest("써줘", null, null, null)))
        .isInstanceOf(MailAiException.class);
  }

  /** WP-576: AI 꺼짐 503 은 사유 코드 AI_DISABLED 를 싣는다. */
  @Test
  void composeDraft_aiEnabled_false_코드_AI_DISABLED() {
    long userId = TestFixtures.createHuman(dsl);
    long accountId = createAccount(userId, "code-off@test.local", false);

    assertThatThrownBy(
            () ->
                mailAiService.composeDraft(
                    userId, accountId, new MailComposeDraftRequest("써줘", null, null, null)))
        .isInstanceOfSatisfying(
            MailAiUnavailableException.class,
            e -> assertThat(e.code()).isEqualTo(MailAiUnavailableException.AI_DISABLED));
  }

  /** WP-576: 비서 미설정 503 은 사유 코드 ASSISTANT_NOT_CONFIGURED 를 싣는다(coachDraft 도 같다). */
  @Test
  void composeDraft_비서_미설정_코드_ASSISTANT_NOT_CONFIGURED() {
    long userId = TestFixtures.createHuman(dsl);
    long accountId = createAccount(userId, "code-nospec@test.local", true);
    when(assistantResolver.resolve(anyLong())).thenThrow(new IllegalStateException("no assistant"));

    assertThatThrownBy(
            () ->
                mailAiService.composeDraft(
                    userId, accountId, new MailComposeDraftRequest("써줘", null, null, null)))
        .isInstanceOfSatisfying(
            MailAiUnavailableException.class,
            e ->
                assertThat(e.code())
                    .isEqualTo(MailAiUnavailableException.ASSISTANT_NOT_CONFIGURED));
    assertThatThrownBy(
            () ->
                mailAiService.coachDraft(
                    userId, new MailDraftCoachingRequest(accountId, "<p>x</p>", "x", null)))
        .isInstanceOfSatisfying(
            MailAiUnavailableException.class,
            e ->
                assertThat(e.code())
                    .isEqualTo(MailAiUnavailableException.ASSISTANT_NOT_CONFIGURED));
    verify(mailClient, never()).composeDraft(any());
  }

  /** WP-2108: 직접 요청(초안·코칭)은 비서가 한도 대기 중이면 「비서 미설정」 이 아니라 한도 안내로 바로 답한다. */
  @Test
  void 직접_요청은_비서가_대기중이면_한도_안내로_답한다() {
    long userId = TestFixtures.createHuman(dsl);
    long accountId = createAccount(userId, "limit-wait@test.local", true);
    when(assistantResolver.resolve(anyLong()))
        .thenThrow(new AssistantLimitWaitingException(Instant.now().plusSeconds(3600)));

    assertThatThrownBy(
            () ->
                mailAiService.composeDraft(
                    userId, accountId, new MailComposeDraftRequest("써줘", null, null, null)))
        .isInstanceOf(AssistantLimitWaitingException.class)
        .hasMessageStartingWith("사용 한도에 걸렸습니다(");
    assertThatThrownBy(
            () ->
                mailAiService.coachDraft(
                    userId, new MailDraftCoachingRequest(accountId, "<p>x</p>", "x", null)))
        .isInstanceOf(AssistantLimitWaitingException.class)
        .hasMessageStartingWith("사용 한도에 걸렸습니다(");
    verify(mailClient, never()).composeDraft(any());
  }

  /** WP-2108: 「AI 요약」 버튼(강제 요약)도 직접 요청 — 대기 중이면 「요약을 아직 만들 수 없습니다」 가 아니라 한도 안내. */
  @Test
  void 강제요약은_비서가_대기중이면_한도_안내로_답한다() {
    long userId = TestFixtures.createHuman(dsl);
    long accountId = createAccount(userId, "ai-limit-force@test.local", false);
    long folderId = folderRepo.ensureFolder(accountId, "INBOX").id();
    long msgId =
        insertMessage(
            accountId,
            folderId,
            "svc-limit@test.local",
            "svc-limit-t",
            MailAnalysisFixtures.LONG_BODY);
    contentRepo.markAutoGenerated(contentIdOf(msgId));
    stubAssistant();
    doReturn(AssistantResolution.waiting(960L, Instant.now().plusSeconds(3600)))
        .when(assistantResolver)
        .workspaceResolution();

    assertThatThrownBy(() -> mailAiService.forceSummarize(userId, msgId))
        .isInstanceOf(AssistantLimitWaitingException.class)
        .hasMessageStartingWith("사용 한도에 걸렸습니다(");
    verify(mailClient, never()).analyzeContent(any());
  }

  /** WP-576: 보내는 사람 이름(사용자 이름)을 요청에 싣는다 — 맺음 인사용, 직함·연락처는 없다. */
  @Test
  void composeDraft_보내는_사람_이름을_싣는다() {
    stubAssistant();
    long userId = TestFixtures.createHuman(dsl);
    String name =
        dsl.select(USER.NAME).from(USER).where(USER.ID.eq(userId)).fetchOneInto(String.class);
    long accountId = createAccount(userId, "name-cmp@test.local", true);
    when(mailClient.composeDraft(any())).thenReturn(new ComposeDraftResult(null, "본문"));

    mailAiService.composeDraft(
        userId, accountId, new MailComposeDraftRequest("써줘", null, null, "제목"));

    ArgumentCaptor<ComposeDraftRequest> cap = ArgumentCaptor.forClass(ComposeDraftRequest.class);
    verify(mailClient).composeDraft(cap.capture());
    assertThat(cap.getValue().senderName()).isEqualTo(name).isNotBlank();
  }

  /** WP-576: 새 메일 초안도 메일 메모리와 조직 공용 메모리(항목 + 더 있는 개수)를 싣는다. */
  @Test
  void composeDraft_메모리와_공용_메모리를_요청에_싣는다() {
    stubAssistant();
    long userId = TestFixtures.createHuman(dsl);
    long accountId = createAccount(userId, "mem-cmp@test.local", true);
    List<AiMemoryLine> lines =
        List.of(new AiMemoryLine(5L, "PREFERENCE", "메일은 존댓말로", "MAIL", null, null));
    var shared = new SharedMemories(List.of(new SharedMemoryLine("조직", "끝인사는 감사합니다")), 2);
    doReturn(lines).when(memoryReader).readForEntry(userId, AiMemoryReader.MAIL, null);
    doReturn(shared).when(sharedReader).readForUser(userId, null, null);
    when(mailClient.composeDraft(any())).thenReturn(new ComposeDraftResult(null, "본문"));

    mailAiService.composeDraft(
        userId, accountId, new MailComposeDraftRequest("써줘", null, null, "제목"));

    ArgumentCaptor<ComposeDraftRequest> cap = ArgumentCaptor.forClass(ComposeDraftRequest.class);
    verify(mailClient).composeDraft(cap.capture());
    assertThat(cap.getValue().memories()).isEqualTo(lines);
    assertThat(cap.getValue().sharedMemories()).isEqualTo(shared.items());
    assertThat(cap.getValue().sharedMemoryMoreCount()).isEqualTo(2);
  }

  /** WP-576: 새 메일 초안도 메모리·이름 조회를 읽기 트랜잭션 밖에서 한다(coachDraft 테스트와 같은 방식). */
  @Test
  @Transactional(propagation = Propagation.NOT_SUPPORTED)
  void composeDraft_메모리는_트랜잭션_밖에서_읽는다() {
    stubAssistant();
    TenantContext.set(1L);
    long[] ids =
        new TransactionTemplate(txManager)
            .execute(
                s -> {
                  long uid = TestFixtures.createHuman(dsl);
                  return new long[] {
                    uid, createAccount(uid, "notx-cmp-" + uid + "@test.local", true)
                  };
                });
    try {
      AtomicReference<Boolean> txActiveAtRead = new AtomicReference<>();
      doAnswer(
              inv -> {
                txActiveAtRead.set(TransactionSynchronizationManager.isActualTransactionActive());
                return List.of();
              })
          .when(memoryReader)
          .readForEntry(ids[0], AiMemoryReader.MAIL, null);
      when(mailClient.composeDraft(any())).thenReturn(new ComposeDraftResult(null, "본문"));

      mailAiService.composeDraft(
          ids[0], ids[1], new MailComposeDraftRequest("써줘", null, null, "제목"));

      assertThat(txActiveAtRead.get()).isFalse();
    } finally {
      cleanupInTenant(
          1L, () -> baseDsl.deleteFrom(EMAIL_ACCOUNT).where(EMAIL_ACCOUNT.ID.eq(ids[1])).execute());
      baseDsl.deleteFrom(USER).where(USER.ID.eq(ids[0])).execute();
      TenantContext.clear();
    }
  }

  /** WP-381: 답장 초안 코칭(AI 검토)에 공통 + 메일(MAIL) 메모리를 싣는다. */
  @Test
  void coachDraft_메일_메모리를_요청에_싣는다() {
    stubAssistant();
    long userId = TestFixtures.createHuman(dsl);
    long accountId = createAccount(userId, "mem@test.local", true);
    List<AiMemoryLine> lines =
        List.of(new AiMemoryLine(5L, "PREFERENCE", "메일은 존댓말로", "MAIL", null, null));
    doReturn(lines).when(memoryReader).readForEntry(userId, AiMemoryReader.MAIL, null);
    when(mailClient.coachDraft(any())).thenReturn(new DraftCoachingResult(List.of(), "<p>개선</p>"));

    mailAiService.coachDraft(
        userId, new MailDraftCoachingRequest(accountId, "<p>빨리</p>", "빨리", null));

    ArgumentCaptor<DraftCoachingRequest> cap = ArgumentCaptor.forClass(DraftCoachingRequest.class);
    verify(mailClient).coachDraft(cap.capture());
    assertThat(cap.getValue().memories()).isEqualTo(lines);
  }

  /** WP-381: 답장 초안에도 공통 + 메일 메모리를 싣는다. */
  @Test
  void replyDraft_메일_메모리를_요청에_싣는다() {
    stubAssistant();
    long userId = TestFixtures.createHuman(dsl);
    long accountId = createAccount(userId, "mem2@test.local", true);
    long folderId = folderRepo.ensureFolder(accountId, "INBOX").id();
    long msgId = insertMessage(accountId, folderId, "mem-msg-1@test.local", "mem-thread-1");
    List<AiMemoryLine> lines =
        List.of(new AiMemoryLine(5L, "PREFERENCE", "메일은 존댓말로", "MAIL", null, null));
    doReturn(lines).when(memoryReader).readForEntry(userId, AiMemoryReader.MAIL, "테스트 제목");
    when(mailClient.replyDraft(any())).thenReturn(new ReplyDraftResult("초안"));

    mailAiService.replyDraft(userId, msgId);

    ArgumentCaptor<ReplyDraftRequest> cap = ArgumentCaptor.forClass(ReplyDraftRequest.class);
    verify(mailClient).replyDraft(cap.capture());
    assertThat(cap.getValue().memories()).isEqualTo(lines);
  }

  /**
   * WP-2108: 직접 요청(답장 초안)이 ai-agent 의 한도 503(PROVIDER_LIMIT)을 받으면 그 비서 자격에 대기가 걸린다 — 다음 요청부터는
   * resolve() 가 즉답하고 자동 호출은 건너뛴다. 예외는 그대로 던져 이번 요청은 기존처럼 실패한다.
   */
  @Test
  void replyDraft_한도_503_이면_비서_자격에_대기를_건다() {
    LimitWaitFixtures fixtures = new LimitWaitFixtures(ptm, dsl, credentialRepo);
    try {
      LimitWaitFixtures.Fixture f = fixtures.create();
      when(assistantResolver.resolve(anyLong())).thenReturn(f.spec());
      long userId = TestFixtures.createHuman(dsl);
      long accountId = createAccount(userId, "limit1@test.local", true);
      long folderId = folderRepo.ensureFolder(accountId, "INBOX").id();
      long msgId = insertMessage(accountId, folderId, "limit-msg-1@test.local", "limit-thread-1");
      var limit503 =
          new HttpServerErrorException(
              HttpStatus.SERVICE_UNAVAILABLE,
              "",
              new HttpHeaders(),
              "{\"reason\":\"PROVIDER_LIMIT\",\"resetsAt\":\"2099-01-01T00:00:00Z\"}"
                  .getBytes(StandardCharsets.UTF_8),
              StandardCharsets.UTF_8);
      when(mailClient.replyDraft(any()))
          .thenThrow(
              new MailAiUnavailableException("AI 비서를 사용할 수 없습니다. 잠시 후 다시 시도해주세요.", limit503));

      assertThatThrownBy(() -> mailAiService.replyDraft(userId, msgId))
          .isInstanceOf(MailAiUnavailableException.class);

      assertThat(waitService.activeUntil(f.credentialId())).isPresent();
    } finally {
      fixtures.cleanup();
    }
  }

  /** WP-386: 메일 답장 초안은 조직 공용 메모리를 싣는다(메일은 공간이 없다). */
  @Test
  void replyDraft_조직_공용_메모리를_요청에_싣는다() {
    stubAssistant();
    long userId = TestFixtures.createHuman(dsl);
    long accountId = createAccount(userId, "shared1@test.local", true);
    long folderId = folderRepo.ensureFolder(accountId, "INBOX").id();
    long msgId = insertMessage(accountId, folderId, "shared-msg-1@test.local", "shared-thread-1");
    var shared = new SharedMemories(List.of(new SharedMemoryLine("조직", "메일 끝인사는 감사합니다로 맺는다")), 3);
    doReturn(shared).when(sharedReader).readForUser(userId, null, null);
    when(mailClient.replyDraft(any())).thenReturn(new ReplyDraftResult("초안"));

    mailAiService.replyDraft(userId, msgId);

    ArgumentCaptor<ReplyDraftRequest> cap = ArgumentCaptor.forClass(ReplyDraftRequest.class);
    verify(mailClient).replyDraft(cap.capture());
    assertThat(cap.getValue().sharedMemories()).isEqualTo(shared.items());
    assertThat(cap.getValue().sharedMemoryMoreCount()).isEqualTo(3);
  }

  /** WP-386: 초안 코칭도 조직 공용 메모리를 싣는다. */
  @Test
  void coachDraft_조직_공용_메모리를_요청에_싣는다() {
    stubAssistant();
    long userId = TestFixtures.createHuman(dsl);
    long accountId = createAccount(userId, "shared2@test.local", true);
    var shared = new SharedMemories(List.of(new SharedMemoryLine("조직", "메일 끝인사는 감사합니다로 맺는다")), 0);
    doReturn(shared).when(sharedReader).readForUser(userId, null, null);
    when(mailClient.coachDraft(any())).thenReturn(new DraftCoachingResult(List.of(), "<p>개선</p>"));

    mailAiService.coachDraft(
        userId, new MailDraftCoachingRequest(accountId, "<p>빨리</p>", "빨리", null));

    ArgumentCaptor<DraftCoachingRequest> cap = ArgumentCaptor.forClass(DraftCoachingRequest.class);
    verify(mailClient).coachDraft(cap.capture());
    assertThat(cap.getValue().sharedMemories()).isEqualTo(shared.items());
  }

  /** WP-383: 답장 코칭은 원메일 제목(+요약)으로 메모리를 고른다 — 새 메일이면 질의 없음(고정 + 최신). */
  @Test
  void coachDraft_답장이면_원메일_제목으로_메모리를_고른다() {
    stubAssistant();
    long userId = TestFixtures.createHuman(dsl);
    long accountId = createAccount(userId, "mem3@test.local", true);
    long folderId = folderRepo.ensureFolder(accountId, "INBOX").id();
    long msgId = insertMessage(accountId, folderId, "mem-msg-3@test.local", "mem-thread-3");
    List<AiMemoryLine> lines =
        List.of(new AiMemoryLine(5L, "PREFERENCE", "메일은 존댓말로", "MAIL", null, null));
    doReturn(lines).when(memoryReader).readForEntry(userId, AiMemoryReader.MAIL, "테스트 제목");
    when(mailClient.coachDraft(any())).thenReturn(new DraftCoachingResult(List.of(), "<p>개선</p>"));

    mailAiService.coachDraft(
        userId, new MailDraftCoachingRequest(accountId, "<p>빨리</p>", "빨리", msgId));

    ArgumentCaptor<DraftCoachingRequest> cap = ArgumentCaptor.forClass(DraftCoachingRequest.class);
    verify(mailClient).coachDraft(cap.capture());
    assertThat(cap.getValue().memories()).isEqualTo(lines);
  }

  /**
   * WP-381: 메모리는 읽기 트랜잭션 밖에서 읽는다 — 안에서 읽으면 요청 하나가 커넥션 두 개를 동시에 쥐어, 풀이 포화되면 요청끼리 서로를 기다린다. 테스트 트랜잭션이
   * 있으면 늘 "트랜잭션 중"으로 보이므로 이 테스트만 트랜잭션 없이 돌리고, 시드는 커밋한 뒤 지운다. 소유권·RLS 조회가 서비스 자체 읽기 트랜잭션에서 그대로
   * 통과하는지(거짓 404 없음)도 함께 본다.
   */
  @Test
  @Transactional(propagation = Propagation.NOT_SUPPORTED)
  void coachDraft_메모리는_트랜잭션_밖에서_읽는다() {
    stubAssistant();
    TenantContext.set(1L);
    long[] ids =
        new TransactionTemplate(txManager)
            .execute(
                s -> {
                  long uid = TestFixtures.createHuman(dsl);
                  return new long[] {uid, createAccount(uid, "notx-" + uid + "@test.local", true)};
                });
    try {
      List<AiMemoryLine> lines =
          List.of(new AiMemoryLine(5L, "PREFERENCE", "메일은 존댓말로", "MAIL", null, null));
      AtomicReference<Boolean> txActiveAtRead = new AtomicReference<>();
      doAnswer(
              inv -> {
                txActiveAtRead.set(TransactionSynchronizationManager.isActualTransactionActive());
                return lines;
              })
          .when(memoryReader)
          .readForEntry(ids[0], AiMemoryReader.MAIL, null);
      when(mailClient.coachDraft(any()))
          .thenReturn(new DraftCoachingResult(List.of(), "<p>개선</p>"));

      mailAiService.coachDraft(
          ids[0], new MailDraftCoachingRequest(ids[1], "<p>빨리</p>", "빨리", null));

      assertThat(txActiveAtRead.get()).isFalse();
      ArgumentCaptor<DraftCoachingRequest> cap =
          ArgumentCaptor.forClass(DraftCoachingRequest.class);
      verify(mailClient).coachDraft(cap.capture());
      assertThat(cap.getValue().memories()).isEqualTo(lines);
    } finally {
      cleanupInTenant(
          1L, () -> baseDsl.deleteFrom(EMAIL_ACCOUNT).where(EMAIL_ACCOUNT.ID.eq(ids[1])).execute());
      baseDsl.deleteFrom(USER).where(USER.ID.eq(ids[0])).execute();
      TenantContext.clear();
    }
  }
}
