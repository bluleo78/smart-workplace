package com.workplace.global.tenant;

import static com.workplace.jooq.Tables.AI_RUN;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.workplace.airun.repository.AiRunRepository;
import com.workplace.support.IntegrationTestBase;
import com.workplace.tenant.repository.TenantRepository;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.test.context.TestPropertySource;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * WP-2205 — {@code drainInBatches}(보존 정리 묶음 지우기) 검증. 묶음마다 새 트랜잭션에서 돌고, 뒤 묶음이 실패해도 앞 묶음 커밋은 남으며 다른
 * 테넌트는 계속 도는지 본다. 묶음 실패를 문장 제한으로 만들려고 1초 제한을 쓴다. WP-2208 — 회차당 상한이 남은 테넌트에 나눠져 앞 테넌트가 뒤를 굶기지 않는지,
 * 상한 도달 로그가 남은 양을 정확히 말하는지 본다.
 */
@ExtendWith(OutputCaptureExtension.class)
@TestPropertySource(properties = "workplace.scheduler.tenant-statement-timeout=1s")
class TenantScopedRunnerDrainTest extends IntegrationTestBase {

  @Autowired private TenantScopedRunner runner;
  @Autowired private DSLContext dsl;
  @Autowired private AiRunRepository aiRuns;
  @Autowired private TenantRepository tenantRepository;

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

  /** 「0 까지」판도 회차당 묶음 수 상한이 있으면 상한만큼만 부른다 — 남은 대상이 계속 있어도(WP-2217). */
  @Test
  void drainUntilEmpty_stopsAtRoundCap() {
    int[] remaining = {7};
    AtomicInteger calls = new AtomicInteger();
    int total =
        TenantScopedRunner.drainUntilEmpty(
            3,
            2,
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

  /** 「0 까지」판의 상한 1 미만은 무한 루프·상한 없는 회차가 되므로 작업을 부르지 않고 거부한다(WP-2217). */
  @Test
  void drainUntilEmpty_rejectsRoundCapBelowOne() {
    assertThatThrownBy(() -> TenantScopedRunner.drainUntilEmpty(10, 0, b -> 1))
        .isInstanceOf(IllegalArgumentException.class);
  }

  /** 상한 안에서 0 이 나오면(대상이 바닥나면) 상한에 도달하지 않아도 그때 멈춘다(WP-2217). */
  @Test
  void drainUntilEmpty_partialBatch_stillStopsWhenEmpty() {
    int[] results = {2, 1, 0};
    AtomicInteger calls = new AtomicInteger();
    int total = TenantScopedRunner.drainUntilEmpty(3, 10, size -> results[calls.getAndIncrement()]);
    assertThat(total).isEqualTo(3);
    assertThat(calls.get()).isEqualTo(3);
  }

  /** 묶음 크기 1 미만은 끝나지 않는 반복을 막으려고 바로 거부한다(WP-2205). */
  @Test
  void drain_rejectsBatchSizeBelowOne() {
    assertThatThrownBy(() -> runner.drainInBatches(b -> 0, 0))
        .isInstanceOf(IllegalArgumentException.class);
  }

  /** 한 회차에 상한만큼만 지운다 — 상한보다 많은 행이 있어도(WP-2208). */
  @Test
  void drain_stopsAtRoundCap() {
    int[] remaining = {7};
    AtomicInteger calls = new AtomicInteger();
    int total =
        runner.drainInBatches(
            b -> {
              calls.incrementAndGet();
              int n = Math.min(b, remaining[0]);
              remaining[0] -= n;
              return n;
            },
            3,
            2);
    assertThat(total).isEqualTo(6);
    assertThat(calls.get()).isEqualTo(2);
    assertThat(remaining[0]).isEqualTo(1);
  }

  /** 앞 테넌트가 상한만큼 밀려 있어도 뒤 테넌트가 같은 회차에 지워진다(WP-2208 리뷰 1). */
  @Test
  void drain_roundCap_isSharedAcrossTenants() {
    ensureFixtureTenant("drain-test-tenant");
    List<Long> active = tenantRepository.findActiveTenantIds();
    assertThat(active).hasSizeGreaterThanOrEqualTo(2);

    Map<Long, Integer> batchesPerTenant = new HashMap<>();
    int[] remaining = {10_000}; // 어느 테넌트도 먼저 바닥나지 않게 크게
    int maxBatches = active.size() * 2; // 테넌트마다 몫 2 — 앞 테넌트가 다 쓰면 뒤는 굶는다
    int total =
        runner.drainInBatches(
            b -> {
              batchesPerTenant.merge(TenantContext.get(), 1, Integer::sum);
              int n = Math.min(b, remaining[0]);
              remaining[0] -= n;
              return n;
            },
            10,
            maxBatches);
    assertThat(total).isEqualTo(maxBatches * 10);
    // 예산은 여전히 한 회차 전체가 공유한다(테넌트마다 상한이 아니다) — 그리고 뒤 테넌트도 굶지 않는다.
    assertThat(batchesPerTenant).containsOnlyKeys(active.toArray(new Long[0]));
    batchesPerTenant.values().forEach(count -> assertThat(count).isEqualTo(2));
  }

  /**
   * 마지막 묶음이 덜 차 더 남은 게 없으면 「남은 양은 다음 회차로」를 쓰지 않는다(WP-2208 리뷰 3). 테넌트마다 몫 1 로 예산을 정확히 소진하므로 활성 테넌트
   * 수와 무관하게 같은 모양이 나온다.
   */
  @Test
  void drain_capLog_omitsNextRoundWhenNothingLeft(CapturedOutput output) {
    int tenants = tenantRepository.findActiveTenantIds().size();
    assertThat(tenants).isPositive();
    // 묶음 10 중 9 만 지워 덜 찬 마지막 묶음으로 끝 — 남은 양이 없다
    assertThat(runner.drainInBatches(b -> b - 1, 10, tenants)).isEqualTo(9 * tenants);
    assertThat(output).contains("보존 정리 회차당 묶음 상한(" + tenants + ") 도달");
    assertThat(output).doesNotContain("남은 양은 다음 회차로");
  }

  /** 마지막 묶음이 가득 차면 남은 양이 있으니 다음 회차로 넘긴다고 적는다(WP-2208 리뷰 3). */
  @Test
  void drain_capLog_saysNextRoundWhenMoreRemains(CapturedOutput output) {
    int tenants = tenantRepository.findActiveTenantIds().size();
    assertThat(tenants).isPositive();
    assertThat(runner.drainInBatches(b -> b, 10, tenants)).isEqualTo(10 * tenants);
    assertThat(output).contains("보존 정리 회차당 묶음 상한(" + tenants + ") 도달");
    assertThat(output).contains("남은 양은 다음 회차로");
  }

  /**
   * 한 묶음도 못 받은 테넌트가 있으면 상한 도달을 warn 으로 남긴다 — 레벨과 건너뛴 id 까지 함께 고정한다(WP-2208 리뷰 2). 기대 개수는 활성 테넌트 수로
   * 계산한다 — 이 클래스 안의 다른 테스트와 다른 클래스의 fixture 테넌트가 ACTIVE 로 남아 활성 테넌트 수가 매 실행 달라진다(풀 테스트에서 고정값 1 이
   * 깨지는 이유). 첫 테넌트만 예산을 받아 나머지 전원이 건너뛴다.
   */
  @Test
  void drain_capLog_warnsWhenTenantGotNoBatch(CapturedOutput output) {
    ensureFixtureTenant("drain-test-tenant");
    int active = tenantRepository.findActiveTenantIds().size();
    assertThat(active).isGreaterThanOrEqualTo(2);
    runner.drainInBatches(b -> b, 10, 1);
    assertThat(output).containsPattern("WARN .*한 묶음도 못 받은 테넌트 " + (active - 1) + "개\\[[\\d, ]*\\]");
    assertThat(output).contains("남은 양은 다음 회차로");
  }

  /**
   * 빈 테넌트가 몫을 다 못 써 남은 예산을 밀린 테넌트가 이어 받는다(WP-2208 리뷰 2) — 1 차 패스만 하면 밀린 테넌트 하나가 몫(테넌트 수 분의 1)만 받고,
   * 빈 테넌트 몫은 공중으로 날아가 회차마다 지우는 양이 1/N 이 된다.
   */
  @Test
  void drain_secondPass_spendsLeftoverBudgetOnBackloggedTenant() {
    ensureFixtureTenant("drain-second-pass-tenant");
    List<Long> active = tenantRepository.findActiveTenantIds();
    assertThat(active).hasSizeGreaterThanOrEqualTo(2);
    int maxBatches = active.size() * 4;
    // 맨 앞 테넌트만 밀려 있고(끝까지 남는다) 나머지는 첫 묶음에서 바닥난다 — id 는 findActiveTenantIds 가 오름차순이라 첫 원소가 첫 테넌트다.
    Long backloggedTenant = active.get(0);
    Map<Long, Integer> batchesPerTenant = new HashMap<>();
    int[] backlog = {1_000_000};
    runner.drainInBatches(
        b -> {
          Long t = TenantContext.get();
          batchesPerTenant.merge(t, 1, Integer::sum);
          if (!backloggedTenant.equals(t)) return 0;
          int n = Math.min(b, backlog[0]);
          backlog[0] -= n;
          return n;
        },
        10,
        maxBatches);
    int batches = batchesPerTenant.values().stream().mapToInt(Integer::intValue).sum();
    // 1 차 패스만 하면 (밀린 테넌트 첫 몫 4) + (빈 테넌트 각 1) 만 쓰고 남은 예산은 그냥 버려진다.
    assertThat(batches).isEqualTo(maxBatches);
    assertThat(batchesPerTenant.get(backloggedTenant)).isGreaterThan(maxBatches / active.size());
  }

  /**
   * 몫의 마지막 묶음에서 실패한 테넌트는 2차 패스가 다시 시도하지 않는다(WP-2208 리뷰 후속 ③) — 실패한 묶음의 지운 수를 앞 묶음 값으로 두면 「더 남아 있다」로
   * 잘못 읽혀, 이미 실패한 테넌트가 회차 예산을 한 번 더 쓰며 반복된다.
   */
  @Test
  void drain_secondPass_skipsTenantWhoseBatchFailed() {
    ensureFixtureTenant("drain-failed-batch-tenant");
    List<Long> active = tenantRepository.findActiveTenantIds();
    assertThat(active).hasSizeGreaterThanOrEqualTo(2);
    int maxBatches = active.size() * 4;
    // 맨 앞 테넌트는 1차 패스에서 (상한 / 테넌트 수) 만큼 받아, 그 마지막 묶음에서 실패시킨다.
    int share = Math.max(1, maxBatches / active.size());
    Long failingTenant = active.get(0);
    Map<Long, Integer> attempts = new HashMap<>();
    int[] backlog = {1_000_000};
    runner.drainInBatches(
        b -> {
          Long t = TenantContext.get();
          int attempt = attempts.merge(t, 1, Integer::sum);
          if (!failingTenant.equals(t)) return 0; // 나머지 테넌트는 첫 묶음에서 바닥난다
          if (attempt >= share) {
            throw new IllegalStateException("마지막 묶음 실패");
          }
          int take = Math.min(b, backlog[0]);
          backlog[0] -= take;
          return take;
        },
        10,
        maxBatches);
    // 실패한 테넌트는 더 남아 있지 않으므로 2차 패스가 같은 테넌트를 다시 부르지 않는다.
    assertThat(attempts.get(failingTenant)).isEqualTo(share);
    // 재시도가 일어나면 회차 예산을 한 번 더 쓰므로 전체 시도 수도 늘어난다 — 두 눈으로 같이 잡는다.
    int totalAttempts = attempts.values().stream().mapToInt(Integer::intValue).sum();
    assertThat(totalAttempts).isEqualTo(share + active.size() - 1);
  }

  /**
   * 2 차 패스가 남은 예산을 다 쓰지 못하고도 밀린 테넌트가 남으면, 회차 예산이 덜 떨어졌어도 다음 회차로 넘긴다고 말한다(WP-2208 리뷰 3) — 예산만 보고
   * 판단하면 남은 양이 있어도 침묵한다.
   */
  @Test
  void drain_capLog_saysNextRoundWhenSecondPassLeavesCappedTenants(CapturedOutput output) {
    ensureFixtureTenant("drain-cap-leftover-a");
    ensureFixtureTenant("drain-cap-leftover-b");
    List<Long> active = tenantRepository.findActiveTenantIds();
    assertThat(active).hasSizeGreaterThanOrEqualTo(3);
    // 앞 두 테넌트만 밀리게 한 뒤, 1 차 패스가 남긴 예산이 홀수가 되게 상한을 정한다 — 짝수면 2 차 패스가
    // 남은 예산을 정확히 나눠 써(남은 0) `used < maxBatches` 로그 경로를 타지 못한다. n 짝수 → 4n+1, n 홀수 → 4n.
    int n = active.size();
    int maxBatches = (n % 2 == 0) ? 4 * n + 1 : 4 * n;
    List<Long> backlogged = active.subList(0, 2);
    int[] backlog = {1_000_000};
    runner.drainInBatches(
        b -> {
          Long t = TenantContext.get();
          if (backlogged.contains(t)) {
            int take = Math.min(b, backlog[0]);
            backlog[0] -= take;
            return take;
          }
          return 0;
        },
        10,
        maxBatches);
    assertThat(output).contains("보존 정리 회차당 묶음 상한(" + maxBatches + ") 도달");
    assertThat(output).contains("남은 양은 다음 회차로");
  }

  /** 남은 행이 상한 × 묶음 크기와 정확히 같으면 상한으로 멈춰도 행이 남지 않는다(WP-2208). */
  @Test
  void drain_exactBudget_stopsAtCapWithoutOverrun() {
    int[] remaining = {6};
    AtomicInteger calls = new AtomicInteger();
    int total =
        runner.drainInBatches(
            b -> {
              calls.incrementAndGet();
              int n = Math.min(b, remaining[0]);
              remaining[0] -= n;
              return n;
            },
            3,
            2);
    assertThat(total).isEqualTo(6);
    assertThat(calls.get()).isEqualTo(2);
    assertThat(remaining[0]).isZero();
  }

  /** 상한에 멈춘 뒤 다음 회차가 남은 양을 이어 지운다(WP-2208). */
  @Test
  void drain_cappedRound_nextRoundFinishes() {
    int[] remaining = {10};
    int first =
        runner.drainInBatches(
            b -> {
              int n = Math.min(b, remaining[0]);
              remaining[0] -= n;
              return n;
            },
            3,
            1);
    int second =
        runner.drainInBatches(
            b -> {
              int n = Math.min(b, remaining[0]);
              remaining[0] -= n;
              return n;
            },
            3,
            10);
    assertThat(first).isEqualTo(3);
    assertThat(second).isEqualTo(7);
    assertThat(remaining[0]).isZero();
  }

  /** 문장 제한으로 터진 묶음도 회차 예산을 쓴다 — 예산 1 이면 첫 실패 묶음 다음 테넌트는 돌아가지 않는다(WP-2208). */
  @Test
  void drain_failedBatch_stillConsumesBudget() {
    ensureFixtureTenant("drain-budget-tenant");
    Set<Long> visited = new HashSet<>();
    int total =
        runner.drainInBatches(
            b -> {
              visited.add(TenantContext.get());
              dsl.execute("select pg_sleep(3)"); // 1초 제한에 걸려 첫 묶음부터 실패한다
              return 0;
            },
            2,
            1);
    assertThat(total).isZero();
    assertThat(visited).hasSize(1); // 활성 테넌트는 둘인데 예산 1 을 첫 실패 묶음이 다 썼다
  }

  /** 바깥 호출자가 쓰는 2인자 정적 도우미는 그대로 무제한이다(WP-2208). */
  @Test
  void drain_staticTwoArg_isUnbounded() {
    int[] remaining = {50};
    int total =
        TenantScopedRunner.drain(
            7,
            b -> {
              int n = Math.min(b, remaining[0]);
              remaining[0] -= n;
              return n;
            });
    assertThat(total).isEqualTo(50);
    assertThat(remaining[0]).isZero();
  }

  /** 상한 0 이하는 무한 루프 대신 바로 거부한다(WP-2208). */
  @Test
  void drain_staticRejectsMaxBatchesBelowOne() {
    assertThatThrownBy(() -> TenantScopedRunner.drain(10, 0, b -> 0))
        .isInstanceOf(IllegalArgumentException.class);
  }
}
