package com.workplace.global.tenant;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;

import com.workplace.tenant.repository.TenantRepository;
import java.time.Duration;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.Test;
import org.springframework.transaction.PlatformTransactionManager;

/** WP-2205 — 러너 문장 제한 설정 검증(스프링 없이 생성자 직접). */
class TenantScopedRunnerConfigTest {

  private static TenantScopedRunner runnerWith(Duration timeout) {
    return new TenantScopedRunner(
        mock(TenantRepository.class), mock(PlatformTransactionManager.class), timeout, 1000, 1000);
  }

  @Test
  void negativeTimeout_isRejected() {
    assertThatThrownBy(() -> runnerWith(Duration.ofMillis(-1)))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("workplace.scheduler.tenant-statement-timeout");
  }

  @Test
  void subMillisecondTimeout_isRejected() {
    assertThatThrownBy(() -> runnerWith(Duration.ofNanos(500_000)))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("workplace.scheduler.tenant-statement-timeout");
  }

  @Test
  void batchSizeBelowOne_isRejected() {
    assertThatThrownBy(
            () ->
                new TenantScopedRunner(
                    mock(TenantRepository.class),
                    mock(PlatformTransactionManager.class),
                    Duration.ofSeconds(30),
                    0,
                    1000))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("workplace.scheduler.retention-batch-size");
  }

  /** 회차당 상한이 1 미만이면 회차가 끝나지 않아 기동 시 거부한다(WP-2208). */
  @Test
  void maxBatchesBelowOne_isRejected() {
    assertThatThrownBy(
            () ->
                new TenantScopedRunner(
                    mock(TenantRepository.class),
                    mock(PlatformTransactionManager.class),
                    Duration.ofSeconds(30),
                    1000,
                    0))
        .isInstanceOf(IllegalArgumentException.class)
        .hasMessageContaining("workplace.scheduler.retention-max-batches");
  }

  /** 0 은 제한 없음 — 범위 안에서도 SchedulerStatementTimeout 을 세우지 않는다. */
  @Test
  void zeroTimeout_meansNoLimit() {
    TenantScopedRunner runner = runnerWith(Duration.ZERO);
    AtomicReference<Duration> seen = new AtomicReference<>(Duration.ofSeconds(9));
    runner.runInSchedulerScope(1L, () -> seen.set(SchedulerStatementTimeout.get()));
    assertThat(seen.get()).isNull();
  }
}
