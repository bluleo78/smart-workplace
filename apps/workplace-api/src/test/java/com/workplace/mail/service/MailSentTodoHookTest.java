package com.workplace.mail.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.workplace.mail.dto.BodyTarget;
import com.workplace.mail.exception.MailAiException;
import com.workplace.mail.repository.EmailFolderRepository;
import com.workplace.mail.repository.EmailMessageRepository;
import com.workplace.mail.repository.EmailMessageRepository.AnalysisContext;
import com.workplace.mail.service.MailAnalysisBreaker.Admission;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.concurrent.RejectedExecutionException;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.SimpleTransactionStatus;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

/** WP-2393 보내기·보낸편지함 적재 뒤 회신 대기 추출 훅 — 발송 직후 훅, 적재 직후 훅, 대상 범위. */
class MailSentTodoHookTest {

  private static final long USER = 7L;
  private static final long ACCOUNT = 9L;

  private MailAnalysisService analysis;
  private UserMailProfileCache cache;

  /** 적재 직후 훅이 쓰는 회로 차단기 — 기본은 모두 통과(GO). */
  private MailAnalysisBreaker breaker;

  @BeforeEach
  void setUp() {
    analysis = mock(MailAnalysisService.class);
    cache = mock(UserMailProfileCache.class);
    when(analysis.newProfileCache()).thenReturn(cache);
    breaker = mock(MailAnalysisBreaker.class);
    when(breaker.admit(anyLong())).thenReturn(Admission.GO);
  }

  @AfterEach
  void clearSync() {
    if (TransactionSynchronizationManager.isSynchronizationActive()) {
      TransactionSynchronizationManager.clearSynchronization();
    }
  }

  @Test
  void appSend_extractsOnceAfterSend() {
    new MailSentTodoHook(analysis, Runnable::run, breaker).afterSend(USER, 55L);

    verify(analysis, times(1)).extractTodosOnly(USER, 55L, cache);
  }

  @Test
  void appSend_withinTransaction_extractsOnlyAfterCommit() {
    TransactionSynchronizationManager.initSynchronization();
    new MailSentTodoHook(analysis, Runnable::run, breaker).afterSend(USER, 55L);
    verify(analysis, never()).extractTodosOnly(anyLong(), anyLong(), any());

    for (TransactionSynchronization s : TransactionSynchronizationManager.getSynchronizations()) {
      s.afterCommit();
    }
    verify(analysis, times(1)).extractTodosOnly(USER, 55L, cache);
  }

  @Test
  void appSend_recordFailed_skips() {
    new MailSentTodoHook(analysis, Runnable::run, breaker).afterSend(USER, 0L);

    verify(analysis, never()).extractTodosOnly(anyLong(), anyLong(), any());
  }

  @Test
  void appSendExtractionFailure_doesNotFailSend() {
    when(analysis.extractTodosOnly(anyLong(), anyLong(), any()))
        .thenThrow(new IllegalStateException("모델 실패"));

    assertThatCode(
            () -> new MailSentTodoHook(analysis, Runnable::run, breaker).afterSend(USER, 55L))
        .doesNotThrowAnyException();
  }

  @Test
  void appSendExecutorRejected_doesNotFailSend() {
    MailSentTodoHook hook =
        new MailSentTodoHook(
            analysis,
            r -> {
              throw new RejectedExecutionException("full");
            },
            breaker);

    assertThatCode(() -> hook.afterSend(USER, 55L)).doesNotThrowAnyException();
  }

  /** WP-2393 회로가 열렸거나 최근 실패한 메일이면 보낸 직후 추출을 부르지 않는다. */
  @Test
  void appSend_breakerOpenOrSkip_doesNotCall() {
    when(breaker.admit(55L)).thenReturn(Admission.OPEN);
    new MailSentTodoHook(analysis, Runnable::run, breaker).afterSend(USER, 55L);
    when(breaker.admit(56L)).thenReturn(Admission.SKIP);
    new MailSentTodoHook(analysis, Runnable::run, breaker).afterSend(USER, 56L);

    verify(analysis, never()).extractTodosOnly(anyLong(), anyLong(), any());
  }

  /** WP-2393 부른 호출은 성공을, 모델 실패는 차단기에 알린다(부르지 않고 찍기만 했으면 성공으로 세지 않는다). */
  @Test
  void appSend_reportsOutcomeToBreaker() {
    when(analysis.extractTodosOnly(USER, 55L, cache))
        .thenReturn(MailAnalysisService.TodoExtractOutcome.CALLED);
    new MailSentTodoHook(analysis, Runnable::run, breaker).afterSend(USER, 55L);
    verify(breaker, times(1)).recordSuccess();

    MailAiException failure = new MailAiException("모델 실패", null);
    when(analysis.extractTodosOnly(USER, 56L, cache)).thenThrow(failure);
    new MailSentTodoHook(analysis, Runnable::run, breaker).afterSend(USER, 56L);
    verify(breaker).onError(56L, failure);

    when(analysis.extractTodosOnly(USER, 57L, cache))
        .thenReturn(MailAnalysisService.TodoExtractOutcome.MARKED_WITHOUT_CALL);
    new MailSentTodoHook(analysis, Runnable::run, breaker).afterSend(USER, 57L);
    verify(breaker, times(1)).recordSuccess();
  }

  private MailBackfillService backfill(MailBodyFetcher fetcher, BodyTarget... targets) {
    EmailMessageRepository repo = mock(EmailMessageRepository.class);
    when(repo.listMissingBody(ACCOUNT, MailBackfillService.BATCH_LIMIT))
        .thenReturn(List.of(targets));
    PlatformTransactionManager tx = mock(PlatformTransactionManager.class);
    when(tx.getTransaction(any(TransactionDefinition.class)))
        .thenReturn(new SimpleTransactionStatus());
    return new MailBackfillService(
        repo,
        fetcher,
        mock(MailSyncProgress.class),
        analysis,
        tx,
        mock(MailPushService.class),
        breaker,
        Runnable::run);
  }

  @Test
  void sentFolderLoad_extractsLoadedSentMail() {
    MailBodyFetcher fetcher = mock(MailBodyFetcher.class);
    BodyTarget sent = new BodyTarget(21L, ACCOUNT, 5L, "Sent Items", null, null, 100L, true);
    BodyTarget inbox = new BodyTarget(22L, ACCOUNT, 6L, "INBOX", null, null, 101L, false);
    when(fetcher.fetchBody(USER, sent)).thenReturn(true);
    when(fetcher.fetchBody(USER, inbox)).thenReturn(true);

    backfill(fetcher, sent, inbox).backfillNow(USER, ACCOUNT);

    verify(analysis).extractSentAfterLoad(USER, 21L, cache);
    verify(analysis, never()).extractSentAfterLoad(USER, 22L, cache);
  }

  @Test
  void sentFolderLoad_extractionFailure_isSwallowed() {
    MailBodyFetcher fetcher = mock(MailBodyFetcher.class);
    BodyTarget sent = new BodyTarget(21L, ACCOUNT, 5L, "Sent Items", null, null, 100L, true);
    when(fetcher.fetchBody(USER, sent)).thenReturn(true);
    when(analysis.extractSentAfterLoad(anyLong(), anyLong(), any()))
        .thenThrow(new IllegalStateException("x"));

    assertThatCode(() -> backfill(fetcher, sent).backfillNow(USER, ACCOUNT))
        .doesNotThrowAnyException();
  }

  /** WP-2393 보낸 메일 폴더(앱 발송 기록·server_sent)만 추출한다 — 받은편지함 밖의 다른 폴더는 대상이 아니다. */
  @Test
  void loadNonSentFolder_notExtracted() {
    MailBodyFetcher fetcher = mock(MailBodyFetcher.class);
    BodyTarget other = new BodyTarget(23L, ACCOUNT, 7L, "Projects", null, null, 102L, false);
    BodyTarget local =
        new BodyTarget(24L, ACCOUNT, 8L, EmailFolderRepository.LOCAL_SENT, null, null, 103L, false);
    when(fetcher.fetchBody(USER, other)).thenReturn(true);
    when(fetcher.fetchBody(USER, local)).thenReturn(true);

    backfill(fetcher, other, local).backfillNow(USER, ACCOUNT);

    verify(analysis, never()).extractSentAfterLoad(USER, 23L, cache);
    verify(analysis).extractSentAfterLoad(USER, 24L, cache);
  }

  /** WP-2393 회로가 열려 있으면 적재 직후 보낸 메일 추출을 멈추고, 모델 실패는 차단기에 알린다. */
  @Test
  void sentFolderLoad_respectsBreaker() {
    MailBodyFetcher fetcher = mock(MailBodyFetcher.class);
    BodyTarget sent = new BodyTarget(21L, ACCOUNT, 5L, "Sent Items", null, null, 100L, true);
    when(fetcher.fetchBody(USER, sent)).thenReturn(true);
    when(breaker.admit(21L)).thenReturn(Admission.OPEN);

    backfill(fetcher, sent).backfillNow(USER, ACCOUNT);

    verify(analysis, never()).extractSentAfterLoad(anyLong(), anyLong(), any());
  }

  @Test
  void sentFolderLoad_modelFailure_reportedToBreaker() {
    MailBodyFetcher fetcher = mock(MailBodyFetcher.class);
    BodyTarget sent = new BodyTarget(21L, ACCOUNT, 5L, "Sent Items", null, null, 100L, true);
    when(fetcher.fetchBody(USER, sent)).thenReturn(true);
    MailAiException failure = new MailAiException("모델 실패", null);
    when(analysis.extractSentAfterLoad(anyLong(), anyLong(), any())).thenThrow(failure);

    backfill(fetcher, sent).backfillNow(USER, ACCOUNT);

    verify(breaker).onError(21L, failure);
  }

  private static AnalysisContext ctx(boolean sent, OffsetDateTime at) {
    AnalysisContext c = mock(AnalysisContext.class);
    when(c.sent()).thenReturn(sent);
    when(c.receivedAt()).thenReturn(at);
    return c;
  }

  @Test
  void sentFolderLoad_skipsOlderThanWindow() {
    OffsetDateTime now = OffsetDateTime.now();
    assertThat(MailAnalysisService.isRecentSent(ctx(true, now.minusHours(47)), now)).isTrue();
    assertThat(MailAnalysisService.isRecentSent(ctx(true, now.minusDays(3)), now)).isFalse();
    assertThat(MailAnalysisService.isRecentSent(ctx(true, null), now)).isFalse();
    assertThat(MailAnalysisService.isRecentSent(ctx(false, now), now)).isFalse();
    assertThat(MailAnalysisService.isRecentSent(null, now)).isFalse();
  }
}
