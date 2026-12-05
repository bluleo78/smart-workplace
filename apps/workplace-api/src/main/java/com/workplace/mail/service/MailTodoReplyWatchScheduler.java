package com.workplace.mail.service;

import com.workplace.airun.RoundDeadline;
import com.workplace.global.config.SchedulerLockConfig;
import com.workplace.global.tenant.TenantScopedRunner;
import java.time.Clock;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.Executor;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Consumer;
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
 * WP-2394 회신 대기 감시 스케줄러 — 5분마다 활성 테넌트마다 {@link MailTodoReplyWatchService#runForCurrentTenant} 를 한
 * 번씩 돌린다(답장 판정·자동 완료·중간 답·지연 알림). 지연 알림은 최대 5분 늦는다. 같은 테넌트 범위에서 이어서 WP-2395 내가 할 일 감시({@link
 * MailTodoTaskWatchService#runForCurrentTenant} — 「완료된 듯」 표시)도 돌린다. 두 감시는 같은 회차 마감·잠금을 나눠 쓰고, 한쪽이
 * 실패해도 다른 쪽은 돈다. 두 감시가 한 {@link RoundDeadline} 을 나눠 쓰므로 늘 같은 쪽이 먼저 돌면 앞 감시가 마감을 다 쓸 때 뒤 감시(특히 AI
 * 판정)가 매 회차 굶는다 — 그래서 회차마다 두 감시의 순서를 번갈아 돈다.
 *
 * <ul>
 *   <li>tick 은 전용 단일 스레드 실행기(mailTodoReplyWatchExecutor)에 넘기기만 한다 — 판정이 LLM 을 부르므로 스프링 스케줄러 공용 스레드를
 *       잡지 않는다. 실행 중이면 그 tick 은 건너뛴다(running 플래그). {@link MailTodoBackfillScheduler} 와 같은 틀이다.
 *   <li>① {@link TenantScopedRunner#forEachActiveTenant} 로 활성 테넌트 id 만 모으고, ② 트랜잭션 밖에서 테넌트마다 테넌트와
 *       스케줄러 문장 제한 범위를 함께 세워(runInSchedulerScope) 감시한다 — LLM 이 DB 커넥션을 오래 잡지 않게. 한 테넌트의 실패는 로그만 남기고
 *       다음 테넌트로 간다.
 *   <li>workplace.scheduling.enabled=false 면 @Scheduled 자체가 등록되지 않는다(WP-80).
 * </ul>
 *
 * <p>파드 간 중복 방지: 실행기 안에서 ShedLock {@link LockingTaskExecutor}(잠금 이름 {@value #LOCK_NAME})로 회차 전체를
 * 감싼다 — tick 에 {@code @SchedulerLock} 을 붙이면 넘기자마자 잠금이 풀려 실제 실행 동안 다른 파드를 막지 못한다. 잠그지 않으면 두 파드가 같은
 * 답장을 두 번 판정한다(커서·조건부 표시로 결과는 한 벌이지만 호출 비용이 두 배). 잠금을 못 잡은 파드는 그 회차를 건너뛴다. LockProvider 빈이 없으면(테스트
 * 프로파일) 잠금 없이 실행한다. 회차는 {@link RoundDeadline}(잠금 − 2분)으로 끊어 잠금이 먼저 풀리지 않게 한다.
 */
@Slf4j
@Component
public class MailTodoReplyWatchScheduler {

  /** ShedLock 작업 이름 — shedlock 테이블의 행 키. */
  static final String LOCK_NAME = "mailTodoReplyWatch";

  /** 잠금 최대 유지 — 잡은 파드가 죽어도 이 시간 뒤 풀린다(SchedulerLockConfig 기본값과 같다). */
  private static final Duration LOCK_AT_MOST =
      Duration.parse(SchedulerLockConfig.DEFAULT_LOCK_AT_MOST_FOR);

  /** 잠금 최소 유지 — 거의 동시에 깬 다른 파드가 막 끝난 회차를 바로 다시 돌지 않게. */
  private static final Duration LOCK_AT_LEAST = Duration.ofSeconds(10);

  private final TenantScopedRunner tenantRunner;
  private final MailTodoReplyWatchService service;

  /** WP-2395 내가 할 일 스레드 감시 — 회신 대기 감시 뒤에 같은 테넌트 범위에서 돈다. */
  private final MailTodoTaskWatchService taskService;

  private final Executor executor;

  /** 파드 간 잠금 — LockProvider 빈이 없으면(잠금 꺼짐) null 이고 잠금 없이 실행한다. */
  private final LockingTaskExecutor lockingExecutor;

  /** 회차 마감의 기준 시계. */
  private final Clock clock;

  /** 이번 회차에 회신 대기 감시를 먼저 돌지 — 회차마다 뒤집어 두 감시가 마감을 번갈아 먼저 쓰게 한다. */
  private final AtomicInteger round = new AtomicInteger();

  /** 실행 중 표시 — 이전 실행이 끝나기 전에 다음 tick 이 겹쳐 들어가지 않게 한다. */
  private final AtomicBoolean running = new AtomicBoolean(false);

  @Autowired
  public MailTodoReplyWatchScheduler(
      TenantScopedRunner tenantRunner,
      MailTodoReplyWatchService service,
      MailTodoTaskWatchService taskService,
      @Qualifier("mailTodoReplyWatchExecutor") Executor executor,
      ObjectProvider<LockProvider> lockProvider) {
    this(
        tenantRunner,
        service,
        taskService,
        executor,
        lockProvider.stream().findFirst().map(DefaultLockingTaskExecutor::new).orElse(null),
        Clock.systemUTC());
  }

  /** 단위 테스트용 — 실행기·잠금 실행기(없으면 null)·시계를 직접 넣는다. */
  MailTodoReplyWatchScheduler(
      TenantScopedRunner tenantRunner,
      MailTodoReplyWatchService service,
      MailTodoTaskWatchService taskService,
      Executor executor,
      LockingTaskExecutor lockingExecutor,
      Clock clock) {
    this.tenantRunner = tenantRunner;
    this.service = service;
    this.taskService = taskService;
    this.executor = executor;
    this.lockingExecutor = lockingExecutor;
    this.clock = clock;
  }

  /** 주기 트리거 — 부팅 5분 뒤부터 5분 간격. 전용 실행기에 넘기기만 하고 바로 돌아온다. 실행 중이면 건너뛴다. */
  @Scheduled(initialDelay = 300_000, fixedDelay = 300_000)
  void tick() {
    if (!running.compareAndSet(false, true)) {
      log.debug("회신 대기 감시 실행 중 — 이번 주기 건너뜀");
      return;
    }
    try {
      executor.execute(
          () -> {
            try {
              runLocked();
            } catch (RuntimeException e) {
              // 수집 단계 실패(DB·테넌트 순회 등)가 조용히 사라지지 않게 남긴다 — 다음 주기에 다시 시도
              log.warn("회신 대기 감시 실행 실패 — 다음 주기에 재시도: {}", e.toString());
            } finally {
              running.set(false);
            }
          });
    } catch (RejectedExecutionException e) {
      running.set(false); // 넘기지 못했으면 다음 tick 이 다시 시도하도록 표시를 푼다
      log.warn("회신 대기 감시 실행기 거절 — 다음 주기에 재시도: {}", e.toString());
    }
  }

  /** 실행기 안 — 파드 간 잠금을 잡은 경우에만 회차를 돈다(못 잡으면 ShedLock 이 조용히 건너뛴다). 잠금이 꺼져 있으면 바로 돈다. */
  private void runLocked() {
    if (lockingExecutor == null) {
      runNow();
      return;
    }
    lockingExecutor.executeWithLock(
        (Runnable) this::runNow,
        new LockConfiguration(ClockProvider.now(), LOCK_NAME, LOCK_AT_MOST, LOCK_AT_LEAST));
  }

  /**
   * 동기 본체(잠금 없음) — 테스트는 이 메서드를 직접 호출한다. 테넌트마다 두 감시를 도는데 회차마다 순서가 번갈아 바뀐다(첫 회차는 회신 대기 먼저). 각 감시의 실패는
   * 따로 삼킨다 — 한쪽 실패가 다른 쪽이나 다음 테넌트를 막지 않게.
   */
  public void runNow() {
    // 회차 마감은 회차 시작(잠금을 잡은 직후)부터 센다
    RoundDeadline deadline = RoundDeadline.underLock(clock, LOCK_AT_MOST);
    List<Long> tenantIds = new ArrayList<>();
    tenantRunner.forEachActiveTenant(tenantIds::add);
    // 회차 안에서는 모든 테넌트가 같은 순서, 다음 회차는 반대 순서
    List<Watch> watches =
        List.of(
            new Watch("회신 대기", service::runForCurrentTenant),
            new Watch("내가 할 일", taskService::runForCurrentTenant));
    if (round.getAndIncrement() % 2 != 0) {
      watches = watches.reversed();
    }
    for (Long tenantId : tenantIds) {
      for (Watch watch : watches) {
        // 실패는 로그만 남기고 삼킨다 — 한쪽 실패가 다른 감시를 막지 않는다
        try {
          tenantRunner.runInSchedulerScope(tenantId, () -> watch.run().accept(deadline));
        } catch (RuntimeException e) {
          log.warn("{} 감시 실패 tenant={}", watch.label(), tenantId, e);
        }
      }
    }
  }

  /** 감시 하나 — 로그 이름과 현재 테넌트에서 한 회차를 도는 함수. */
  private record Watch(String label, Consumer<RoundDeadline> run) {}
}
