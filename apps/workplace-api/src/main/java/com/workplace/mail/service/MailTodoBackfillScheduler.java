package com.workplace.mail.service;

import com.workplace.airun.AiCallTimeouts;
import com.workplace.airun.RoundDeadline;
import com.workplace.global.config.SchedulerLockConfig;
import com.workplace.global.tenant.TenantScopedRunner;
import com.workplace.mail.outbound.MailAiConfig;
import com.workplace.mail.repository.EmailMessageRepository;
import java.time.Clock;
import java.time.Duration;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.Executor;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.atomic.AtomicBoolean;
import lombok.extern.slf4j.Slf4j;
import net.javacrumbs.shedlock.core.ClockProvider;
import net.javacrumbs.shedlock.core.DefaultLockingTaskExecutor;
import net.javacrumbs.shedlock.core.LockConfiguration;
import net.javacrumbs.shedlock.core.LockProvider;
import net.javacrumbs.shedlock.core.LockingTaskExecutor;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * WP-2393 메일 할 일 백필 스케줄러 — 10분마다 최근 {@link MailAnalysisService#TODO_RECENT_DAYS}일 안에 할 일을 뽑지 않은 메일이
 * 있는 사용자를 모아 {@link MailTodoBackfillService#backfillUserNow} 로 사용자별 한 회차씩 돌린다(하루 상한·회차 상한은 서비스가
 * 지킨다).
 *
 * <ul>
 *   <li>tick 은 전용 단일 스레드 실행기(mailTodoBackfillExecutor)에 넘기기만 한다 — 스프링 스케줄러 공용 스레드를 LLM 루프로 잡지 않는다.
 *       실행 중이면 그 tick 은 건너뛴다(running 플래그). {@link MailReanalysisScheduler} 와 같은 틀이다.
 *   <li>① {@link TenantScopedRunner#forEachActiveTenant} 로 테넌트별 짧은 트랜잭션에서 대상 사용자만 모으고, ② 트랜잭션 밖에서
 *       사용자마다 테넌트와 스케줄러 문장 제한 범위를 함께 세워(callInSchedulerScope) 백필한다 — LLM 이 DB 커넥션을 오래 잡지 않게.
 *   <li>workplace.scheduling.enabled=false 면 @Scheduled 자체가 등록되지 않는다(WP-80).
 * </ul>
 *
 * <p>파드 간 중복 방지(WP-2393): 실행기 안에서 ShedLock {@link LockingTaskExecutor} 로 회차 전체를 감싼다 — {@link
 * MailCategoryBackfillScheduler}(WP-185)와 같은 틀이다. tick 에 {@code @SchedulerLock} 을 붙이면 넘기자마자 잠금이 풀려
 * 실제 실행 동안 다른 파드를 막지 못한다. 잠그지 않으면 두 파드가 같은 사용자를 함께 돌아 같은 메일을 LLM 에 두 번 보내고(제안은 추출 표시의 조건부 찍기로 한
 * 벌이지만 호출 비용은 두 배), 하루 상한도 사용량을 읽은 뒤 올리는 사이에 겹쳐 넘칠 수 있다. 잠금을 못 잡은 파드는 그 회차를 건너뛴다. {@code
 * workplace.scheduling.lock-enabled=false}(테스트 프로파일)라 LockProvider 빈이 없으면 잠금 없이 실행한다.
 *
 * <p>회차 마감(WP-2393): 사용자당 최대 {@link MailTodoBackfillService#PER_USER_PER_ROUND}회 × 사용자 수라 개수만으로는
 * 회차가 잠금(30분)을 넘을 수 있다 — 잠금이 먼저 풀리면 다른 파드가 같은 사용자를 겹쳐 돈다. 그래서 {@link RoundDeadline}(잠금 − 2분)을 두고
 * 사용자마다 「남은 시간 ÷ 호출 최악(메일 클라이언트 읽기 상한)」만큼만 서비스에 넘긴다 — 서비스는 그 수를 넘겨 부르지 않으므로 사용자 중간에서도 다음 호출 전에 끊긴다.
 * 남은 시간이 호출 하나에도 모자라면 남은 사용자는 다음 회차로 넘긴다({@link MailCategoryBackfillScheduler} 와 같은 틀).
 */
@Slf4j
@Component
public class MailTodoBackfillScheduler {

  /** ShedLock 작업 이름 — shedlock 테이블의 행 키(WP-2393). */
  static final String LOCK_NAME = "mailTodoBackfill";

  /** 잠금 최대 유지 — 잡은 파드가 죽어도 이 시간 뒤 풀린다(SchedulerLockConfig 기본값과 같다). */
  private static final Duration LOCK_AT_MOST =
      Duration.parse(SchedulerLockConfig.DEFAULT_LOCK_AT_MOST_FOR);

  /** 잠금 최소 유지 — 거의 동시에 깬 다른 파드가 막 끝난 회차를 바로 다시 돌지 않게. */
  private static final Duration LOCK_AT_LEAST = Duration.ofSeconds(10);

  /** 수집 단계 산출 — 어느 테넌트의 어느 사용자인지. */
  private record Target(long tenantId, long userId) {}

  private final TenantScopedRunner tenantRunner;
  private final EmailMessageRepository messageRepo;
  private final MailTodoBackfillService service;
  private final Executor executor;

  /** 파드 간 잠금(WP-2393) — LockProvider 빈이 없으면(잠금 꺼짐) null 이고 잠금 없이 실행한다. */
  private final LockingTaskExecutor lockingExecutor;

  /** AI 호출 실행 상한 표(WP-2393) — 추출 호출 하나의 최악 시간(메일 클라이언트 읽기 상한)을 계산한다. */
  private final AiCallTimeouts timeouts;

  /** 하루 상한 날짜·후보 범위·회차 마감의 기준 시계 — 테스트가 경과 시간을 정한다. */
  private final Clock clock;

  /** 실행 중 표시 — 이전 실행이 끝나기 전에 다음 tick 이 겹쳐 들어가지 않게 한다. */
  private final AtomicBoolean running = new AtomicBoolean(false);

  @Autowired
  public MailTodoBackfillScheduler(
      TenantScopedRunner tenantRunner,
      EmailMessageRepository messageRepo,
      MailTodoBackfillService service,
      @Qualifier("mailTodoBackfillExecutor") Executor executor,
      ObjectProvider<LockProvider> lockProvider,
      AiCallTimeouts timeouts) {
    this(
        tenantRunner,
        messageRepo,
        service,
        executor,
        lockProvider.stream().findFirst().map(DefaultLockingTaskExecutor::new).orElse(null),
        timeouts,
        Clock.systemUTC());
  }

  /** 단위 테스트용 — 실행기와 잠금 실행기(없으면 null)를 직접 넣는다. 상한 표는 기본값, 시계는 시스템 시계. */
  MailTodoBackfillScheduler(
      TenantScopedRunner tenantRunner,
      EmailMessageRepository messageRepo,
      MailTodoBackfillService service,
      Executor executor,
      LockingTaskExecutor lockingExecutor) {
    this(
        tenantRunner,
        messageRepo,
        service,
        executor,
        lockingExecutor,
        AiCallTimeouts.defaults(),
        Clock.systemUTC());
  }

  /** 단위 테스트용 — 상한 표와 시계까지 직접 넣는다(회차 마감 검증, WP-2393). */
  MailTodoBackfillScheduler(
      TenantScopedRunner tenantRunner,
      EmailMessageRepository messageRepo,
      MailTodoBackfillService service,
      Executor executor,
      LockingTaskExecutor lockingExecutor,
      AiCallTimeouts timeouts,
      Clock clock) {
    this.tenantRunner = tenantRunner;
    this.messageRepo = messageRepo;
    this.service = service;
    this.executor = executor;
    this.lockingExecutor = lockingExecutor;
    this.timeouts = timeouts;
    this.clock = clock;
  }

  /** 주기 트리거 — 부팅 4분 뒤부터 10분 간격. 전용 실행기에 넘기기만 하고 바로 돌아온다. 실행 중이면 건너뛴다. */
  @Scheduled(initialDelay = 240_000, fixedDelay = 600_000)
  void tick() {
    if (!running.compareAndSet(false, true)) {
      log.debug("메일 할 일 백필 실행 중 — 이번 주기 건너뜀");
      return;
    }
    try {
      executor.execute(
          () -> {
            try {
              runLocked();
            } catch (RuntimeException e) {
              // 수집 단계 실패(DB·테넌트 순회 등)가 조용히 사라지지 않게 남긴다 — 다음 주기에 다시 시도
              log.warn("메일 할 일 백필 실행 실패 — 다음 주기에 재시도: {}", e.toString());
            } finally {
              running.set(false);
            }
          });
    } catch (RejectedExecutionException e) {
      running.set(false); // 넘기지 못했으면 다음 tick 이 다시 시도하도록 표시를 푼다
      log.warn("메일 할 일 백필 실행기 거절 — 다음 주기에 재시도: {}", e.toString());
    }
  }

  /** 실행기 안 — 파드 간 잠금을 잡은 경우에만 회차를 돈다(못 잡으면 ShedLock 이 조용히 건너뛴다). 잠금이 꺼져 있으면 바로 돈다(WP-2393). */
  private void runLocked() {
    if (lockingExecutor == null) {
      runPendingNow();
      return;
    }
    lockingExecutor.executeWithLock(
        (Runnable) this::runPendingNow,
        new LockConfiguration(ClockProvider.now(), LOCK_NAME, LOCK_AT_MOST, LOCK_AT_LEAST));
  }

  /** 동기 본체(잠금 없음) — 테스트는 이 메서드를 직접 호출한다. 사용자별 실패는 삼키고 다음 사용자로. */
  public void runPendingNow() {
    // WP-2393 회차 마감은 회차 시작(잠금을 잡은 직후, 수집 전)부터 센다 — 수집도 잠금 안에서 흐르므로 마감이 잠금보다 늦게 잡히지 않게 첫 줄에서 잡는다.
    RoundDeadline deadline = RoundDeadline.underLock(clock, LOCK_AT_MOST);
    Duration perCall = MailAiConfig.readTimeout(timeouts);
    // ① 수집: 테넌트별 짧은 트랜잭션(GUC 주입) 안에서 최근 14일 후보가 있는 사용자만 모은다.
    OffsetDateTime since =
        OffsetDateTime.now(clock).minusDays(MailAnalysisService.TODO_RECENT_DAYS);
    LocalDate today =
        LocalDate.ofInstant(
            clock.instant(), MailAnalysisService.SEOUL); // 하루 상한을 다 쓴 사용자 제외 기준(WP-2393)
    List<Target> targets = new ArrayList<>();
    tenantRunner.forEachActiveTenant(
        tenantId -> {
          for (Long userId :
              messageRepo.listTodoBackfillUserIds(
                  since, today, MailTodoBackfillService.DAILY_CAP)) {
            targets.add(new Target(tenantId, userId));
          }
        });
    // ② 실행: 트랜잭션 밖. 테넌트와 스케줄러 문장 제한 범위를 함께 세워 사용자별 한 회차씩(WP-2205).
    int remaining = targets.size();
    for (Target t : targets) {
      // WP-2393 남은 시간에 최악으로 끝나는 호출 수만 넘긴다 — 0 이면 마감이 지났거나 호출 하나도 못 끝내므로 남은 사용자는 다음 회차로
      int fitting = deadline.fittingCalls(perCall);
      if (fitting <= 0) {
        log.info("메일 할 일 백필 회차 마감 — 남은 사용자 {}명은 다음 주기", remaining);
        return;
      }
      remaining--;
      try {
        tenantRunner.callInSchedulerScope(
            t.tenantId(), () -> service.backfillUserNow(t.userId(), clock, fitting));
      } catch (RuntimeException e) {
        log.warn("메일 할 일 백필 실패 tenant={} user={}", t.tenantId(), t.userId(), e);
      }
    }
  }
}
