package com.workplace.global.tenant;

import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.support.IntegrationTestBase;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.TestPropertySource;

/**
 * WP-2208 — 설정이 <b>공개 1인자</b> {@code drainInBatches} 경로까지 실제로 도달하는지 검증한다. 기존 상한 테스트는 전부 패키지-프라이빗
 * 3인자 오버로드({@code drainInBatches(op, batchSize, maxBatches)})에 상한을 직접 넘기므로, 상한이 프로덕션 진입점 ({@link
 * TenantScopedRunner#drainInBatches(java.util.function.IntUnaryOperator)})까지 전달하는 배선이 끊겨도(예: 그 줄이
 * {@code Integer.MAX_VALUE} 로 굳어도) 통과해 버렸다. 그래서 이 클래스는 기본 상한(1000)을 쓰는 {@link
 * TenantScopedRunnerDrainTest} 와 분리해 설정값을 바꿔 놓고, 1인자 판만 호출한다.
 */
@TestPropertySource(
    properties = {
      "workplace.scheduler.retention-batch-size=3",
      "workplace.scheduler.retention-max-batches=2"
    })
class TenantScopedRunnerCapConfigTest extends IntegrationTestBase {

  @Autowired private TenantScopedRunner runner;

  /**
   * 설정 → 공개 1인자 경로 → 상한까지 이어지는 배선을 검증한다(WP-2208) — 남은 행 7 개에 묶음 크기 3 · 상한 2 의 설정을 얹으면 6 행에서 멈추고 1
   * 행은 다음 회차로 남긴다. 1인자 판이 설정 대신 무제한을 쓰게 되면(회귀) 7 행을 다 지우고 3회 호출해 이 단언이 곧바로 깨진다. 람다는 테넌트 순서에 기대지 않게
   * 좌우 대칭으로 둔다.
   */
  @Test
  void configuredCap_stopsPublicOneArgDrain() {
    int[] remaining = {7};
    AtomicInteger calls = new AtomicInteger();
    int total =
        runner.drainInBatches(
            b -> {
              calls.incrementAndGet();
              int n = Math.min(b, remaining[0]);
              remaining[0] -= n;
              return n;
            });
    assertThat(total).isEqualTo(6);
    assertThat(calls.get()).isEqualTo(2);
    assertThat(remaining[0]).isEqualTo(1);
  }
}
