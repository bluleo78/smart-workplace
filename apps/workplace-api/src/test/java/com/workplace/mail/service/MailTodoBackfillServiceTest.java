package com.workplace.mail.service;

import static com.workplace.jooq.Tables.EMAIL_FOLDER;
import static com.workplace.jooq.Tables.EMAIL_MESSAGE;
import static com.workplace.jooq.Tables.MAIL_TODO_BACKFILL_USAGE;
import static com.workplace.mail.service.MailAnalysisFixtures.LONG_BODY;
import static org.assertj.core.api.Assertions.assertThat;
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
import com.workplace.mail.outbound.MailAiMessages.AnalyzePersonalResult;
import com.workplace.mail.outbound.MailAiMessages.TodoItem;
import com.workplace.mail.repository.EmailContentRepository;
import com.workplace.mail.repository.EmailFolderRepository;
import com.workplace.mail.repository.EmailMessageRepository;
import com.workplace.mail.repository.MailTodoBackfillUsageRepository;
import com.workplace.mail.repository.MailTodoSuggestionRepository;
import com.workplace.mail.service.MailAnalysisFixtures.Box;
import com.workplace.support.ExternalClientMockedTestBase;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Transactional;

/**
 * WP-2393 최근 14일 메일 할 일 백필 — 읽은 받은 메일·보낸 메일에서 할 일 제안을 뽑되 사용자당 하루(KST) {@link
 * MailTodoBackfillService#DAILY_CAP}회 안에서만 부르고, 한도 대기·비서 없음이면 그 사용자 회차를 끝내며, 부르지 않고 찍기만 한 메일은 상한에
 * 세지 않는다. 회로 차단기는 다른 테스트와 섞이지 않게 테스트마다 새로 만든다.
 */
@Transactional
class MailTodoBackfillServiceTest extends ExternalClientMockedTestBase {

  private static final AssistantSpec SPEC = new AssistantSpec(5L, "claude-sonnet-4-6", "NORMAL", 8);
  private static final ZoneId SEOUL = ZoneId.of("Asia/Seoul");

  /** 받은 메일은 두 종류 모두, 보낸 메일은 회신 대기만 남는다. */
  private static final List<TodoItem> BOTH =
      List.of(
          new TodoItem("MY_TASK", "견적서 보내기", null, "보내주세요"),
          new TodoItem("AWAITING_REPLY", "계약서 회신 기다리기", null, "회신 부탁드립니다"));

  @MockitoBean AiMemoryReader memoryReader;

  @Autowired MailAnalysisService analysis;
  @Autowired DSLContext dsl;
  @Autowired EmailContentRepository contentRepo;
  @Autowired EmailMessageRepository messageRepo;
  @Autowired MailTodoBackfillUsageRepository usageRepo;
  @Autowired MailTodoSuggestionRepository todoRepo;
  @Autowired PlatformTransactionManager txManager;
  @Autowired AiAgentMailClient mailClient;
  @Autowired AssistantResolver assistantResolver;

  private MailTodoBackfillService service;
  private Clock clock;

  @BeforeEach
  void setUp() {
    // 기본: 공통 비서만 있는 사용자(개인 비서 없음)
    when(assistantResolver.resolveOrEmpty(anyLong())).thenReturn(Optional.of(SPEC));
    when(assistantResolver.hasAssistant(anyLong())).thenReturn(true);
    when(assistantResolver.resolvePersonalOrEmpty(anyLong())).thenReturn(Optional.empty());
    when(assistantResolver.hasPersonalAssistant(anyLong())).thenReturn(false);
    when(assistantResolver.resolveWorkspaceOrEmpty()).thenReturn(Optional.empty());
    when(assistantResolver.hasWorkspaceAssistant()).thenReturn(false);
    when(mailClient.analyzePersonal(any()))
        .thenReturn(new AnalyzePersonalResult(null, null, false, null, null, BOTH));
    service =
        new MailTodoBackfillService(
            messageRepo, usageRepo, analysis, txManager, new MailAnalysisBreaker());
    clock = Clock.fixed(Instant.now(), ZoneOffset.UTC);
  }

  /** 시계 기준 오늘(KST). */
  private LocalDate today(Clock c) {
    return LocalDate.ofInstant(c.instant(), SEOUL);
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

  /** 받은편지함의 읽은 메일(minsu → 나). */
  private long readInbox(Box box) {
    long env = mail(box, box.folderId(), "minsu@acme.com", box.address());
    MailAnalysisFixtures.markSeen(dsl, env);
    return env;
  }

  private OffsetDateTime extractedAt(long id) {
    return dsl.select(EMAIL_MESSAGE.TODO_EXTRACTED_AT)
        .from(EMAIL_MESSAGE)
        .where(EMAIL_MESSAGE.ID.eq(id))
        .fetchOne(EMAIL_MESSAGE.TODO_EXTRACTED_AT);
  }

  /** 오늘 사용량을 calls 로 맞춘다. */
  private void usage(Box box, LocalDate day, int calls) {
    dsl.insertInto(MAIL_TODO_BACKFILL_USAGE)
        .set(MAIL_TODO_BACKFILL_USAGE.USER_ID, box.userId())
        .set(MAIL_TODO_BACKFILL_USAGE.DAY, day)
        .set(MAIL_TODO_BACKFILL_USAGE.CALLS, calls)
        .execute();
  }

  @Test
  void backfill_readInboxAndSentWithin14Days() {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long inbox = readInbox(box);
    long sentFolder = folder(box.accountId(), EmailFolderRepository.LOCAL_SENT, false);
    long sent = mail(box, sentFolder, box.address(), "minsu@acme.com");
    long old = readInbox(box);
    MailAnalysisFixtures.receivedDaysAgo(dsl, old, 15);

    int called = service.backfillUserNow(box.userId(), clock, Integer.MAX_VALUE);

    assertThat(called).isEqualTo(2);
    verify(mailClient, times(2)).analyzePersonal(any());
    assertThat(extractedAt(inbox)).isNotNull();
    assertThat(extractedAt(sent)).isNotNull();
    assertThat(extractedAt(old)).isNull(); // 15일 전 메일은 건드리지 않는다
    // 받은 메일 2종 + 보낸 메일 회신 대기 1종
    assertThat(todoRepo.list(box.userId(), "SUGGESTED"))
        .extracting(MailTodoSuggestionRepository.SuggestionRow::kind)
        .containsExactlyInAnyOrder("MY_TASK", "AWAITING_REPLY", "AWAITING_REPLY");
    assertThat(usageRepo.callsOn(box.userId(), today(clock))).isEqualTo(2);
  }

  @Test
  void dailyCapStopsAndNextDayResumes() {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    readInbox(box);
    readInbox(box);
    readInbox(box);
    usage(box, today(clock), MailTodoBackfillService.DAILY_CAP - 1);

    assertThat(service.backfillUserNow(box.userId(), clock, Integer.MAX_VALUE)).isEqualTo(1);
    assertThat(service.backfillUserNow(box.userId(), clock, Integer.MAX_VALUE))
        .isZero(); // 같은 날은 상한에 막힌다
    verify(mailClient, times(1)).analyzePersonal(any());
    assertThat(usageRepo.callsOn(box.userId(), today(clock)))
        .isEqualTo(MailTodoBackfillService.DAILY_CAP);

    Clock tomorrow = Clock.offset(clock, Duration.ofDays(1));
    assertThat(service.backfillUserNow(box.userId(), tomorrow, Integer.MAX_VALUE))
        .isEqualTo(2); // 다음 KST 날 이어서
    verify(mailClient, times(3)).analyzePersonal(any());
    assertThat(usageRepo.callsOn(box.userId(), today(tomorrow))).isEqualTo(2);
  }

  @Test
  void perRoundCap_limitsCallsPerUser() {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    for (int i = 0; i < MailTodoBackfillService.PER_USER_PER_ROUND + 2; i++) {
      readInbox(box);
    }

    assertThat(service.backfillUserNow(box.userId(), clock, Integer.MAX_VALUE))
        .isEqualTo(MailTodoBackfillService.PER_USER_PER_ROUND);
    assertThat(usageRepo.callsOn(box.userId(), today(clock)))
        .isEqualTo(MailTodoBackfillService.PER_USER_PER_ROUND);
  }

  /**
   * WP-2393 ai-agent 를 불렀다가 실패한 호출도 하루 사용량·회차 호출 수에 센다 — 실패가 이어지면 차단기가 {@link
   * MailAnalysisBreaker#MAX_CONSECUTIVE_FAILURES}회째에 열려 회차가 끝나고, 사용량은 실제 부른 수와 같다.
   */
  @Test
  void agentFailures_countTowardCap() {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    for (int i = 0; i < MailAnalysisBreaker.MAX_CONSECUTIVE_FAILURES + 3; i++) {
      readInbox(box);
    }
    when(mailClient.analyzePersonal(any())).thenThrow(new MailAiException("모델 실패", null));

    int called = service.backfillUserNow(box.userId(), clock, Integer.MAX_VALUE);

    assertThat(called).isEqualTo(MailAnalysisBreaker.MAX_CONSECUTIVE_FAILURES);
    verify(mailClient, times(called)).analyzePersonal(any());
    assertThat(called).isLessThanOrEqualTo(MailTodoBackfillService.PER_USER_PER_ROUND);
    assertThat(usageRepo.callsOn(box.userId(), today(clock))).isEqualTo(called);
  }

  /**
   * WP-2393 같은 메일이 모델 실패를 {@link MailTodoBackfillService#MAX_EXTRACT_FAILURES}회 쌓으면 추출 마침으로 표시돼
   * 후보에서 빠진다. 회로 차단기는 실패한 메일을 한동안 건너뛰므로 회차마다 새 차단기로 돌린다(차단기의 건너뜀 시간이 지난 뒤의 다음 회차와 같다).
   */
  @Test
  void repeatedFailures_markAfterThree() {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long poison = readInbox(box);
    when(mailClient.analyzePersonal(any())).thenThrow(new MailAiException("모델 실패", null));

    for (int i = 1; i < MailTodoBackfillService.MAX_EXTRACT_FAILURES; i++) {
      freshService().backfillUserNow(box.userId(), clock, Integer.MAX_VALUE);
      assertThat(extractedAt(poison)).isNull(); // 아직 상한 전 — 다음 회차에 다시 시도
    }
    freshService().backfillUserNow(box.userId(), clock, Integer.MAX_VALUE);

    assertThat(extractedAt(poison)).isNotNull();
    assertThat(
            messageRepo.listTodoBackfillIds(box.userId(), OffsetDateTime.now().minusDays(14), 10))
        .doesNotContain(poison);
    // 표시된 뒤로는 부르지 않는다
    freshService().backfillUserNow(box.userId(), clock, Integer.MAX_VALUE);
    verify(mailClient, times(MailTodoBackfillService.MAX_EXTRACT_FAILURES)).analyzePersonal(any());
  }

  /** WP-2393 회차 마감에서 받은 호출 수(maxCalls)를 넘겨 부르지 않는다 — 사용자 중간에서도 회차가 끊긴다. */
  @Test
  void maxCalls_boundsUserRound() {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    readInbox(box);
    readInbox(box);
    readInbox(box);

    assertThat(service.backfillUserNow(box.userId(), clock, 1)).isEqualTo(1);
    assertThat(service.backfillUserNow(box.userId(), clock, 0)).isZero();
    verify(mailClient, times(1)).analyzePersonal(any());
  }

  /**
   * WP-2393 리뷰 후속 — 최신 후보가 부르지 않고 넘어가도(모델과 무관한 예외) 더 오래된 메일까지 처리한다. 예전에는 maxCalls=1 이면 창이 2통이라 실패한
   * 최신 두 통이 창을 다 차지해 오래된 메일에 닿지 못했다. 모델과 무관한 예외는 실패 수에 넣지 않는다. 쪽 넘김 조건은 저장소 테스트가 본다.
   */
  @Test
  void skippedNewestCandidates_doNotBlockOlder() {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long older = readInbox(box);
    MailAnalysisFixtures.receivedDaysAgo(dsl, older, 1);
    long newest1 = readInbox(box);
    long newest2 = readInbox(box);
    when(mailClient.analyzePersonal(any()))
        .thenThrow(new IllegalStateException("본문 적재 실패"))
        .thenThrow(new IllegalStateException("본문 적재 실패"))
        .thenReturn(new AnalyzePersonalResult(null, null, false, null, null, BOTH));

    assertThat(service.backfillUserNow(box.userId(), clock, 1)).isEqualTo(1);

    verify(mailClient, times(3)).analyzePersonal(any());
    assertThat(extractedAt(older)).isNotNull();
    assertThat(extractedAt(newest1)).isNull();
    assertThat(extractedAt(newest2)).isNull();
    assertThat(failures(newest1)).isZero(); // 일시 장애일 수 있는 예외는 쌓지 않는다
    assertThat(usageRepo.callsOn(box.userId(), today(clock))).isEqualTo(1);
  }

  /**
   * WP-2393 리뷰 후속 — 모델과 무관한 예외가 {@link MailTodoBackfillService#MAX_ERRORS_IN_ROW}번 잇달아 나면 장애로 보고
   * 회차를 끝낸다.
   */
  @Test
  void errorsInRow_stopUserRound() {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long older = readInbox(box);
    MailAnalysisFixtures.receivedDaysAgo(dsl, older, 1);
    for (int i = 0; i < MailTodoBackfillService.MAX_ERRORS_IN_ROW; i++) {
      readInbox(box);
    }
    when(mailClient.analyzePersonal(any())).thenThrow(new IllegalStateException("본문 적재 실패"));

    assertThat(service.backfillUserNow(box.userId(), clock, 1)).isZero();

    verify(mailClient, times(MailTodoBackfillService.MAX_ERRORS_IN_ROW)).analyzePersonal(any());
    assertThat(extractedAt(older)).isNull();
  }

  private int failures(long id) {
    return dsl.select(EMAIL_MESSAGE.TODO_EXTRACT_FAILURES)
        .from(EMAIL_MESSAGE)
        .where(EMAIL_MESSAGE.ID.eq(id))
        .fetchOne(EMAIL_MESSAGE.TODO_EXTRACT_FAILURES);
  }

  /** 차단기 상태를 새로 둔 서비스 — 실패한 메일의 건너뜀 시간이 지난 다음 회차를 흉내 낸다. */
  private MailTodoBackfillService freshService() {
    return new MailTodoBackfillService(
        messageRepo, usageRepo, analysis, txManager, new MailAnalysisBreaker());
  }

  @Test
  void limitWait_stopsUserRound() {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long a = readInbox(box);
    long b = readInbox(box);
    long credentialId = 970_000_000L + System.nanoTime() % 1_000_000L;
    doReturn(AssistantResolution.waiting(credentialId, Instant.now().plus(Duration.ofHours(1))))
        .when(assistantResolver)
        .resolution(box.userId());

    assertThat(service.backfillUserNow(box.userId(), clock, Integer.MAX_VALUE)).isZero();

    verify(mailClient, never()).analyzePersonal(any());
    assertThat(extractedAt(a)).isNull();
    assertThat(extractedAt(b)).isNull();
    assertThat(usageRepo.callsOn(box.userId(), today(clock))).isZero();
  }

  @Test
  void markedWithoutCall_notCounted() {
    Box box = MailAnalysisFixtures.mailbox(dsl, true);
    long sentFolder = folder(box.accountId(), EmailFolderRepository.LOCAL_SENT, false);
    long toSelf = mail(box, sentFolder, box.address(), box.address()); // 나에게만 보낸 메모
    long fromSelf = mail(box, box.folderId(), box.address(), box.address()); // 자기 발신 — 규칙에 막힘
    MailAnalysisFixtures.markSeen(dsl, fromSelf);

    assertThat(service.backfillUserNow(box.userId(), clock, Integer.MAX_VALUE)).isZero();

    verify(mailClient, never()).analyzePersonal(any());
    assertThat(extractedAt(toSelf)).isNotNull();
    assertThat(extractedAt(fromSelf)).isNotNull();
    assertThat(usageRepo.callsOn(box.userId(), today(clock))).isZero();
  }
}
