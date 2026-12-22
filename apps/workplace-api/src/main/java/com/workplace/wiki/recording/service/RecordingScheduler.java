package com.workplace.wiki.recording.service;

import com.workplace.global.tenant.TenantScopedRunner;
import com.workplace.wiki.recording.repository.WikiRecordingRepository;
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
 * 녹음 진행 스케줄러(WP-3231) — 15초마다 진행할 녹음을 찾아 전용 실행기에 넘기고 바로 돌아온다. 소리 변환 하나가 20분 넘게 걸릴 수 있어, 모든 주기 작업이
 * 나눠 쓰는 스케줄 풀(4개)에서 돌리지 않는다.
 *
 * <p>ShedLock 은 후보 찾기만 줄 세운다. 한 녹음을 한 파드만 처리하는 것은 행 선점(lease)이 맡는다.
 */
@Slf4j
@Component
public class RecordingScheduler implements DisposableBean {

  /** 동시에 진행하는 녹음 수(파드마다). */
  private static final int CONCURRENCY = 2;

  /** 실행기 대기열 — 넘치면 버리고 다음 주기에 다시 찾는다. */
  private static final int QUEUE = 50;

  /** 한 주기에 테넌트마다 찾는 녹음 수 — 한 테넌트가 대기열을 다 차지하지 않게. */
  private static final int PER_TENANT = 10;

  /** 어느 테넌트의 어느 녹음인지. */
  private record Target(long tenantId, long recordingId) {}

  private final TenantScopedRunner tenantRunner;
  private final WikiRecordingRepository recordings;
  private final RecordingPipeline pipeline;

  /** 커밋 뒤 바로 진행할지 — 주기 작업을 끈 환경(테스트)에서는 이것도 끈다. */
  private final boolean enabled;

  private final ThreadPoolTaskExecutor executor;

  /** 이 파드의 대기열에 있거나 진행 중인 녹음 — 대기 중에는 선점이 없어 주기마다 다시 찾히므로 겹쳐 넣지 않는다. */
  private final Set<Long> inFlight = ConcurrentHashMap.newKeySet();

  public RecordingScheduler(
      TenantScopedRunner tenantRunner,
      WikiRecordingRepository recordings,
      RecordingPipeline pipeline,
      @Value("${workplace.scheduling.enabled:true}") boolean enabled) {
    this.tenantRunner = tenantRunner;
    this.recordings = recordings;
    this.pipeline = pipeline;
    this.enabled = enabled;
    this.executor = new ThreadPoolTaskExecutor();
    executor.setCorePoolSize(CONCURRENCY);
    executor.setMaxPoolSize(CONCURRENCY);
    executor.setQueueCapacity(QUEUE);
    executor.setThreadNamePrefix("recording-");
    // 내려갈 때는 진행 중인 호출을 끊고, 선점을 놓을 시간만 잠깐 기다린다.
    executor.setAwaitTerminationSeconds(5);
    executor.initialize();
  }

  /** 진행할 녹음을 찾아 실행기에 넘긴다. */
  @Scheduled(fixedRate = 15_000)
  @SchedulerLock(name = "RecordingScheduler.runOnce", lockAtMostFor = "PT1M")
  public void runOnce() {
    List<Target> targets = new ArrayList<>();
    tenantRunner.forEachActiveTenant(
        tenantId -> {
          for (long id : recordings.findClaimable(PER_TENANT)) {
            targets.add(new Target(tenantId, id));
          }
        });
    targets.forEach(this::dispatch);
  }

  /** 올리기 완료·다시 시도가 커밋되면 바로 한 번 진행한다. 커밋한 스레드에서는 넘기기만 한다. */
  @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT)
  public void onAdvanceRequested(RecordingAdvanceRequested request) {
    if (enabled) {
      dispatch(new Target(request.tenantId(), request.recordingId()));
    }
  }

  private void dispatch(Target target) {
    if (!inFlight.add(target.recordingId())) {
      return;
    }
    try {
      executor.execute(() -> run(target));
    } catch (TaskRejectedException e) {
      inFlight.remove(target.recordingId());
      log.debug("녹음 진행 대기열이 차서 다음 주기로 미룸 id={}", target.recordingId());
    }
  }

  private void run(Target target) {
    try {
      tenantRunner.runInSchedulerScope(
          target.tenantId(), () -> pipeline.advance(target.recordingId()));
    } catch (RuntimeException e) {
      // DB 오류 메시지에는 회의 내용이 섞일 수 있어 종류만 남긴다. 선점이 끝나면 다시 진행된다.
      log.warn(
          "녹음 진행 실패 tenant={} id={} cause={}",
          target.tenantId(),
          target.recordingId(),
          e.getClass().getSimpleName());
    } finally {
      inFlight.remove(target.recordingId());
    }
  }

  @Override
  public void destroy() {
    executor.shutdown();
  }
}
