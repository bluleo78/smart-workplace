package com.workplace.mail.service;

import java.util.concurrent.Executor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

/**
 * WP-2393 앱에서 메일을 보낸 직후 그 보낸 행에서 회신 대기 할 일을 뽑는 훅.
 *
 * <p>발송 흐름과 떼어 분석 실행기(mailAnalysisExecutor)로 넘긴다 — LLM 호출이 발송 응답을 붙잡지 않고, 실패해도 발송 성공을 뒤집지 않는다(로그만).
 * 호출자 트랜잭션 안에서 불리면(AI 확인카드 경로) 커밋된 뒤에 넘긴다 — 아직 보이지 않는 행을 실행기가 읽지 못하게. 테넌트 맥락은 실행기의
 * TenantContextTaskDecorator 가 호출 스레드에서 워커로 옮긴다(기존 적재 후 분석 넘기기와 같은 방식).
 *
 * <p>회로 차단기(WP-2393): 다른 메일 백필과 같은 {@link MailAnalysisBreaker} 를 거친다 — 모델이 멈춰 회로가 열렸거나 그 메일이 최근
 * 실패했으면 부르지 않고(표시가 안 남아 백필이 나중에 집는다), 성공·모델 실패를 알려 보내기가 몰릴 때 멈춘 모델을 계속 두드리지 않게 한다.
 */
@Slf4j
@Component
public class MailSentTodoHook {

  private final MailAnalysisService analysis;
  private final Executor analysisExecutor;

  /** 메일 백필 회로 차단기(WP-1812) — 적재 후 분석·백필들과 함께 쓰는 하나의 빈(WP-2393). */
  private final BreakerGuardedExtraction guarded;

  public MailSentTodoHook(
      MailAnalysisService analysis,
      @Qualifier("mailAnalysisExecutor") Executor analysisExecutor,
      MailAnalysisBreaker breaker) {
    this.analysis = analysis;
    this.analysisExecutor = analysisExecutor;
    this.guarded = new BreakerGuardedExtraction(breaker);
  }

  /**
   * 보낸 직후 추출을 예약한다. 어떤 예외도 밖으로 내지 않는다.
   *
   * @param localMessageId 로컬 SENT 행 id — 기록 실패로 0 이면 뽑을 행이 없어 건너뛴다
   */
  public void afterSend(long userId, long localMessageId) {
    if (localMessageId <= 0) {
      return;
    }
    try {
      if (TransactionSynchronizationManager.isSynchronizationActive()) {
        TransactionSynchronizationManager.registerSynchronization(
            new TransactionSynchronization() {
              @Override
              public void afterCommit() {
                submit(userId, localMessageId);
              }
            });
      } else {
        submit(userId, localMessageId);
      }
    } catch (RuntimeException e) {
      log.warn("보낸 메일 할 일 추출 예약 실패 (messageId={}): {}", localMessageId, e.toString());
    }
  }

  /** 분석 실행기에 넘긴다 — 가득 차 거절되면 건너뛴다(백필이 다시 집는다). */
  private void submit(long userId, long messageId) {
    try {
      analysisExecutor.execute(() -> extractQuietly(userId, messageId));
    } catch (RuntimeException e) {
      log.warn("보낸 메일 할 일 추출 건너뜀 — 실행기 거절 (messageId={}): {}", messageId, e.toString());
    }
  }

  /** 실행기 스레드 본체 — 차단기를 거치고, 실패는 로그만(표시가 안 남아 백필이 다시 시도한다). */
  private void extractQuietly(long userId, long messageId) {
    // WP-2393 회로가 열렸거나(OPEN) 최근 실패한 메일(SKIP)이면 도우미가 부르지 않는다 — 백필이 나중에 다시 집는다
    guarded.run(
        messageId,
        "보낸 메일 할 일 추출",
        () -> analysis.extractTodosOnly(userId, messageId, analysis.newProfileCache()));
  }
}
