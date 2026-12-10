package com.workplace.mail.service;

import com.workplace.mail.repository.MailAccountJobRepository;
import com.workplace.mail.repository.MailAccountJobRepository.Kind;
import java.time.Duration;
import java.util.Optional;
import java.util.function.Supplier;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 보낸편지함 동기화 전용 계정별 가드(WP-2625 2회차) — 같은 서버 보낸편지함을 두 곳에서 동시에 증분 동기화하면 커서(last_seen_uid·deltaLink)가
 * 엇갈리므로, 보낸편지함 커서를 쓰는 동기화(정기·수동 동기화의 보낸편지함 단계, 보낸 메일 삭제의 사전 동기화)끼리만 막는다. 받은편지함 동기화 가드(SYNC)와는 독립
 * 종류(SENT_SYNC)라, 삭제가 받은편지함 동기화를 막지 않고 받은편지함 동기화가 삭제를 막지도 않는다.
 *
 * <p>선점·하트비트·테넌트 처리는 공통 골격({@link MailJobTracker})을 재사용한다. 못 풀어도 TTL({@link MailSyncProgress#TTL})
 * 뒤 만료된다.
 */
@Component
public class MailSentSyncGuard {

  private static final Logger log = LoggerFactory.getLogger(MailSentSyncGuard.class);

  /** 진행 행에 적는 단계 이름 — 이 가드는 단계를 구분하지 않는다. */
  private static final String PHASE = "SENT";

  /** 운영 기본 재시도 횟수(시도 총수) — 정기 동기화의 보낸편지함 단계가 끝나길 잠깐 기다린다. */
  static final int DEFAULT_ATTEMPTS = 5;

  /** 운영 기본 재시도 간격. */
  static final Duration DEFAULT_INTERVAL = Duration.ofSeconds(1);

  private final MailJobTracker jobs;
  private final int attempts;
  private final Duration interval;

  /** 스프링 주입용 — 기본 5회·1초. */
  @Autowired
  public MailSentSyncGuard(
      MailAccountJobRepository repo,
      PlatformTransactionManager txManager,
      MailJobHeartbeat heartbeat) {
    this(repo, new TransactionTemplate(txManager), heartbeat, DEFAULT_ATTEMPTS, DEFAULT_INTERVAL);
  }

  /** 재시도 횟수·간격 직접 지정(테스트용 — 간격 0 이면 기다리지 않는다). */
  public MailSentSyncGuard(
      MailAccountJobRepository repo,
      TransactionTemplate txTemplate,
      MailJobHeartbeat heartbeat,
      int attempts,
      Duration interval) {
    this.jobs =
        new MailJobTracker(
            Kind.SENT_SYNC, "보낸편지함 동기화", MailSyncProgress.TTL, repo, txTemplate, heartbeat);
    this.attempts = Math.max(1, attempts);
    this.interval = interval;
  }

  /** 가드를 한 번 시도한다. 이미 쥔 동기화가 있으면(만료 전) empty. 정기 동기화의 보낸편지함 단계처럼 기다리지 않을 때 쓴다. */
  public Optional<MailJobRun> tryAcquire(long accountId) {
    return jobs.tryStart(accountId, PHASE);
  }

  /**
   * 가드를 정해진 횟수까지 간격을 두고 재시도해 잡는다 — 못 잡으면 empty. 요청 스레드가 오래 묶이지 않게 횟수·간격은 작게 고정돼 있다. 기다리다 인터럽트되면
   * 인터럽트 표시를 되살리고 empty.
   */
  public Optional<MailJobRun> acquireWithRetry(long accountId) {
    for (int i = 0; i < attempts; i++) {
      Optional<MailJobRun> run = tryAcquire(accountId);
      if (run.isPresent()) {
        return run;
      }
      if (i < attempts - 1 && !interval.isZero()) {
        try {
          Thread.sleep(interval.toMillis());
        } catch (InterruptedException e) {
          Thread.currentThread().interrupt();
          return Optional.empty();
        }
      }
    }
    return Optional.empty();
  }

  /**
   * 가드를 한 번 시도해 잡았을 때만 본문을 돌리고 반드시 푼다(WP-2625) — 정기 동기화 두 구현(IMAP·Graph)의 보낸편지함 단계가 같이 쓴다. 가드 확인이
   * 실패하거나(경고) 다른 동기화가 쥐고 있으면(정보 로그) 기다리지 않고 본문 없이 null 을 돌려준다. 본문의 실패 처리(로그·커서 정리)는 본문이 맡는다.
   *
   * @param what 로그에 적을 동기화 이름(예: "IMAP 보낸편지함 동기화")
   * @param body 가드를 쥔 동안 돌릴 동기화 본문
   * @return 본문 결과, 가드를 못 잡았으면 null
   */
  public <T> T runIfFree(long accountId, String what, Supplier<T> body) {
    Optional<MailJobRun> guard;
    try {
      guard = tryAcquire(accountId);
    } catch (RuntimeException e) {
      log.warn("{} 가드 확인 실패(받은편지함 결과는 유지): accountId={} {}", what, accountId, e.toString());
      return null;
    }
    if (guard.isEmpty()) {
      log.info("보낸편지함을 다른 동기화가 쓰는 중이라 {} 단계는 건너뜀: accountId={}", what, accountId);
      return null;
    }
    try {
      return body.get();
    } finally {
      release(guard.get());
    }
  }

  /** 가드를 푼다 — 행을 지우고 하트비트에서 뺀다. 실패해도 예외를 던지지 않는다(남은 행은 TTL 뒤 만료되니 본 작업 결과를 깨지 않는다). */
  public void release(MailJobRun run) {
    try {
      jobs.release(run);
    } catch (RuntimeException e) {
      log.warn("보낸편지함 동기화 가드 해제 실패 — 무시(accountId={}). TTL 뒤 만료된다.", run.accountId(), e);
    }
  }
}
