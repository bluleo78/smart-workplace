package com.workplace.wiki.recording.minutes;

import com.workplace.airun.context.AiRunContext;
import com.workplace.global.tenant.TenantScopedRunner;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import lombok.extern.slf4j.Slf4j;
import net.javacrumbs.shedlock.spring.annotation.SchedulerLock;
import org.springframework.beans.factory.DisposableBean;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.task.TaskRejectedException;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.scheduling.concurrent.ThreadPoolTaskExecutor;
import org.springframework.stereotype.Component;
import org.springframework.transaction.event.TransactionPhase;
import org.springframework.transaction.event.TransactionalEventListener;

/**
 * 회의록 작업 실행기(WP-3233, RecordingScheduler 와 같은 형). 작업을 만든 요청이 커밋되면 바로 전용 실행기에 넘기고, 15초마다 선점이 끝난
 * 작업(서버가 내려가 끊긴 것·동기화 서버를 기다리며 미룬 것)을 찾아 이어 간다. AI 호출이 몇 분씩 걸려 모든 주기 작업이 나눠 쓰는 스케줄 풀에서 돌리지 않는다. 한
 * 시간마다 끝난 지 7일이 지난 작업의 본문·항목을 비운다.
 *
 * <p>ShedLock 은 후보 찾기만 줄 세운다. 한 작업을 한 파드만 처리하는 것은 행 선점(lease)이 맡는다.
 */
@Slf4j
@Component
public class MinutesScheduler implements DisposableBean {

  /** 동시에 진행하는 작업 수(파드마다). */
  private static final int CONCURRENCY = 2;

  /** 실행기 대기열 — 넘치면 버리고 다음 주기에 다시 찾는다. */
  private static final int QUEUE = 50;

  /** 한 주기에 테넌트마다 찾는 작업 수. */
  private static final int PER_TENANT = 10;

  /** 어느 테넌트의 어느 작업인지. actor 는 요청에서 넘어온 실행 주체(다시 찾은 작업은 null). */
  private record Target(long tenantId, long jobId, AiRunContext actor) {}

  private final TenantScopedRunner tenantRunner;
  private final MinutesJobRepository jobs;
  private final MinutesService minutes;

  /** 커밋 뒤 바로 진행할지 — 주기 작업을 끈 환경(테스트)에서는 이것도 끈다. */
  private final boolean enabled;

  private final ThreadPoolTaskExecutor executor;

  /** 이 파드의 대기열에 있거나 진행 중인 작업 — 겹쳐 넣지 않는다. */
  private final Set<Long> inFlight = ConcurrentHashMap.newKeySet();

  public MinutesScheduler(
      TenantScopedRunner tenantRunner,
      MinutesJobRepository jobs,
      MinutesService minutes,
      @Value("${workplace.scheduling.enabled:true}") boolean enabled) {
    this.tenantRunner = tenantRunner;
    this.jobs = jobs;
    this.minutes = minutes;
    this.enabled = enabled;
    this.executor = new ThreadPoolTaskExecutor();
    executor.setCorePoolSize(CONCURRENCY);
    executor.setMaxPoolSize(CONCURRENCY);
    executor.setQueueCapacity(QUEUE);
    executor.setThreadNamePrefix("minutes-");
    // 내려갈 때는 진행 중인 호출을 끊는다 — 선점이 끝나면 다른 파드가 이어 간다.
    executor.setAwaitTerminationSeconds(5);
    executor.initialize();
  }

  /** 이어 갈 작업을 찾아 실행기에 넘긴다. */
  @Scheduled(fixedRate = 15_000)
  @SchedulerLock(name = "MinutesScheduler.runOnce", lockAtMostFor = "PT1M")
  public void runOnce() {
    List<Target> targets = new ArrayList<>();
    tenantRunner.forEachActiveTenant(
        tenantId -> {
          for (long id : jobs.findClaimable(PER_TENANT)) {
            targets.add(new Target(tenantId, id, null));
          }
        });
    targets.forEach(this::dispatch);
  }

  /** 끝난 지 7일이 지난 작업의 본문·항목을 비운다(그 뒤에는 되돌릴 수 없다). */
  @Scheduled(fixedRate = 3_600_000)
  @SchedulerLock(name = "MinutesScheduler.clearExpired", lockAtMostFor = "PT10M")
  public void clearExpired() {
    tenantRunner.forEachActiveTenant(tenantId -> minutes.clearExpired());
  }

  /** 작업을 만든 요청이 커밋되면 바로 한 번 진행한다. 커밋한 스레드에서는 넘기기만 한다. */
  @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT)
  public void onRequested(MinutesAdvanceRequested request) {
    if (enabled) {
      dispatch(new Target(request.tenantId(), request.jobId(), request.actor()));
    }
  }

  private void dispatch(Target target) {
    if (!inFlight.add(target.jobId())) {
      return;
    }
    try {
      executor.execute(() -> run(target));
    } catch (TaskRejectedException e) {
      inFlight.remove(target.jobId());
      log.debug("회의록 작업 대기열이 차서 다음 주기로 미룸 id={}", target.jobId());
    }
  }

  private void run(Target target) {
    try {
      tenantRunner.runInSchedulerScope(
          target.tenantId(), () -> minutes.advance(target.jobId(), target.actor()));
    } catch (RuntimeException e) {
      // 예외 메시지에는 회의 내용이 섞일 수 있어 종류만 남긴다. 선점이 끝나면 다시 진행된다.
      log.warn(
          "회의록 작업 실패 tenant={} id={} cause={}",
          target.tenantId(),
          target.jobId(),
          e.getClass().getSimpleName());
    } finally {
      inFlight.remove(target.jobId());
    }
  }

  @Override
  public void destroy() {
    executor.shutdown();
  }
}
