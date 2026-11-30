package com.workplace.global.tenant;

import static com.workplace.jooq.Tables.AI_RUN;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.workplace.airun.repository.AiRunRepository;
import com.workplace.support.IntegrationTestBase;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.TestPropertySource;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * WP-2205 — {@code drainInBatches}(보존 정리 묶음 지우기) 검증. 묶음마다 새 트랜잭션에서 돌고, 뒤 묶음이 실패해도 앞 묶음 커밋은 남으며 다른
 * 테넌트는 계속 도는지 본다. 묶음 실패를 문장 제한으로 만들려고 1초 제한을 쓴다.
 */
@TestPropertySource(properties = "workplace.scheduler.tenant-statement-timeout=1s")
class TenantScopedRunnerDrainTest extends IntegrationTestBase {

  @Autowired private TenantScopedRunner runner;
  @Autowired private DSLContext dsl;
  @Autowired private AiRunRepository aiRuns;

  @AfterEach
  void cleanup() {
    cleanupInTenant(1L, () -> baseDsl.deleteFrom(AI_RUN).execute());
  }

  /** 테넌트 1 에 시작 시각이 지정된 ai_run 행을 넣는다. */
  private void seed(OffsetDateTime startedAt) {
    callInTenant(
        1L,
        () ->
            baseDsl
                .insertInto(AI_RUN)
                .set(AI_RUN.RUN_ID, UUID.randomUUID())
                .set(AI_RUN.KIND, "MAIL_SUMMARY")
                .set(AI_RUN.STATUS, "SUCCEEDED")
                .set(AI_RUN.STARTED_AT, startedAt)
                .execute());
  }

  private int countRuns() {
    return callInTenant(1L, () -> baseDsl.fetchCount(AI_RUN));
  }

  /** 테넌트 1 에서만 세는 가짜 삭제 — 남은 수에서 min(batch, 남은) 을 빼고 지운 수를 돌려준다. */
  private static final class FakeOp {
    int remaining;
    int calls;
    final List<Long> txids = new ArrayList<>();
    final DSLContext dsl;

    FakeOp(int remaining, DSLContext dsl) {
      this.remaining = remaining;
      this.dsl = dsl;
    }

    int apply(int batch) {
      if (!Long.valueOf(1L).equals(TenantContext.get())) return 0;
      calls++;
      txids.add(dsl.fetchOne("select txid_current()").get(0, Long.class));
      int n = Math.min(batch, remaining);
      remaining -= n;
      return n;
    }
  }

  @Test
  void drain_deletesAllAcrossBatches() {
    FakeOp op = new FakeOp(7, dsl);
    int total = runner.drainInBatches(op::apply, 3);
    assertThat(total).isEqualTo(7);
    assertThat(op.calls).isEqualTo(3);
    assertThat(new HashSet<>(op.txids)).hasSize(3);
  }

  @Test
  void drain_exactMultiple_stops() {
    FakeOp op = new FakeOp(6, dsl);
    int total = runner.drainInBatches(op::apply, 3);
    assertThat(total).isEqualTo(6);
    assertThat(op.calls).isEqualTo(3);
  }

  @Test
  void drain_failedBatch_keepsEarlierCommits_andContinuesOtherTenants() {
    long tid2 = ensureFixtureTenant("drain-test-tenant");
    OffsetDateTime old = OffsetDateTime.now().minusDays(200);
    for (int i = 0; i < 5; i++) seed(old);

    Set<Long> visited = new HashSet<>();
    AtomicInteger tenant1Calls = new AtomicInteger();
    int total =
        runner.drainInBatches(
            b -> {
              Long t = TenantContext.get();
              visited.add(t);
              if (t != 1L) return 0;
              if (tenant1Calls.incrementAndGet() == 1) return aiRuns.deleteOlderThan(90, b);
              dsl.execute("select pg_sleep(3)"); // 1초 제한에 끊겨 두 번째 묶음이 실패한다
              return 0;
            },
            2);

    assertThat(total).isEqualTo(2);
    assertThat(countRuns()).isEqualTo(3);
    assertThat(visited).contains(1L, tid2);
  }

  @Test
  void aiRunRepo_deleteOlderThan_limitsToBatch_andKeepsRecent() {
    OffsetDateTime old = OffsetDateTime.now().minusDays(200);
    for (int i = 0; i < 5; i++) seed(old);
    seed(OffsetDateTime.now());

    int deleted =
        callInTenant(
            1L,
            () -> new TransactionTemplate(txManager).execute(s -> aiRuns.deleteOlderThan(90, 2)));

    assertThat(deleted).isEqualTo(2);
    assertThat(countRuns()).isEqualTo(4);
  }

  /** 「0 까지」판은 묶음이 덜 차도 멈추지 않고 0 이 나올 때까지 돈다(WP-2209 — 다시 확인해 건너뛴 행이 있는 묶음). */
  @Test
  void drainUntilEmpty_partialBatch_keepsGoingUntilZero() {
    int[] results = {2, 3, 1, 0};
    AtomicInteger calls = new AtomicInteger();
    int total = TenantScopedRunner.drainUntilEmpty(3, size -> results[calls.getAndIncrement()]);
    assertThat(total).isEqualTo(6);
    assertThat(calls.get()).isEqualTo(4);
  }

  /** 「0 까지」판도 묶음 크기 1 미만은 작업을 부르지 않고 거부한다. */
  @Test
  void drainUntilEmpty_rejectsBatchSizeBelowOne() {
    assertThatThrownBy(() -> TenantScopedRunner.drainUntilEmpty(0, b -> 1))
        .isInstanceOf(IllegalArgumentException.class);
  }

  /** 묶음 크기 1 미만은 끝나지 않는 반복을 막으려고 바로 거부한다(WP-2205). */
  @Test
  void drain_rejectsBatchSizeBelowOne() {
    assertThatThrownBy(() -> runner.drainInBatches(b -> 0, 0))
        .isInstanceOf(IllegalArgumentException.class);
  }
}
