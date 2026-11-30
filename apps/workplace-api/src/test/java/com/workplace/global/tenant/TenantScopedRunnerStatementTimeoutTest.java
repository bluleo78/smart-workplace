package com.workplace.global.tenant;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.fail;

import com.workplace.support.IntegrationTestBase;
import java.time.Duration;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.atomic.AtomicReference;
import org.jooq.DSLContext;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.TestPropertySource;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * WP-2203 — 스케줄러 테넌트 트랜잭션({@code forEachActiveTenant})의 문장 제한 시간(statement_timeout)을 검증한다.
 *
 * <p>스케줄러 문장 하나가 20~38분 걸리며 34개 테이블 읽기 잠금을 쥐어 배포 마이그레이션을 막은 사고를 막기 위한 상한이다. 제한은 트랜잭션-로컬이라 커넥션 풀로 새지
 * 않아야 하고, 영구 삭제 등 {@code runForTenant} 경로에는 걸리지 않아야 한다. 기존 테스트 컨텍스트를 흔들지 않도록 1초로 줄인 별도 클래스로 둔다.
 */
@TestPropertySource(properties = "workplace.scheduler.tenant-statement-timeout=1s")
class TenantScopedRunnerStatementTimeoutTest extends IntegrationTestBase {

  @Autowired private TenantScopedRunner runner;
  @Autowired private DSLContext dsl;
  @Autowired private PlatformTransactionManager txManager;

  private static final String TEST_TENANT_SLUG = "runner-timeout-test-tenant";

  /** 고정 슬러그로 두 번째 ACTIVE 테넌트를 find-or-create(커밋 상태)하고 id 반환. */
  private long ensureSecondTenant() {
    return ensureFixtureTenant(TEST_TENANT_SLUG);
  }

  /** 현재 트랜잭션의 statement_timeout 을 PG 가 보여 주는 형식으로 읽는다. */
  private String showTimeout() {
    return dsl.fetchOne("SHOW statement_timeout").get(0, String.class);
  }

  @Test
  void forEachActiveTenant_cancelsLongStatement_andContinues() {
    long tid2 = ensureSecondTenant();

    // 기본 테넌트(1)에서만 3초 sleep → 1초 제한에 끊겨 예외가 러너에서 삼켜지고, 나머지 테넌트는 계속 돈다.
    List<Long> completed = new ArrayList<>();
    runner.forEachActiveTenant(
        tid -> {
          if (tid == 1L) {
            dsl.execute("select pg_sleep(3)");
          }
          completed.add(tid);
        });
    assertThat(completed).doesNotContain(1L).contains(tid2);

    // 끊긴 뒤에도 커넥션·러너가 정상이어야 한다 — 다시 돌리면 두 테넌트 모두 완료.
    List<Long> again = new ArrayList<>();
    runner.forEachActiveTenant(again::add);
    assertThat(again).contains(1L, tid2);
  }

  @Test
  void forEachActiveTenant_setsTimeoutInsideTx() {
    ensureSecondTenant();
    List<String> seen = new ArrayList<>();
    runner.forEachActiveTenant(tid -> seen.add(showTimeout()));
    assertThat(seen).isNotEmpty().allMatch("1s"::equals);
  }

  @Test
  void statementTimeout_doesNotLeakToPool() {
    ensureSecondTenant();
    // 러너 콜백이 실제로 쓴 물리 커넥션(백엔드 pid)을 기록한다.
    Set<Integer> runnerPids = new HashSet<>();
    runner.forEachActiveTenant(tid -> runnerPids.add(backendPid()));
    assertThat(runnerPids).isNotEmpty();

    // 풀(최대 2)이 다른 물리 커넥션을 줄 수 있으므로, 러너가 쓴 커넥션을 다시 받을 때까지 후속 트랜잭션을 반복한다.
    // 같은 pid 를 한 번도 못 받으면 누수 검증이 공허해지므로 통과시키지 않고 실패시킨다.
    TransactionTemplate tx = new TransactionTemplate(txManager);
    for (int i = 0; i < 20; i++) {
      String[] pidAndTimeout =
          tx.execute(status -> new String[] {String.valueOf(backendPid()), showTimeout()});
      if (runnerPids.contains(Integer.valueOf(pidAndTimeout[0]))) {
        // 트랜잭션-로컬이므로 같은 커넥션에서도 0(무제한)으로 돌아와 있어야 한다.
        assertThat(pidAndTimeout[1]).isEqualTo("0");
        return;
      }
    }
    fail("후속 트랜잭션이 러너가 쓴 물리 커넥션(pid " + runnerPids + ")을 받지 못해 누수를 검증하지 못했다");
  }

  /** 현재 커넥션의 PG 백엔드 pid. */
  private int backendPid() {
    return dsl.fetchOne("SELECT pg_backend_pid()").get(0, Integer.class);
  }

  @Test
  void runForTenant_hasNoStatementTimeout() {
    AtomicReference<String> seen = new AtomicReference<>();
    runner.runForTenant(1L, tid -> seen.set(showTimeout()));
    assertThat(seen.get()).isEqualTo("0");
  }

  /** 콜백 안에서 스케줄러가 따로 연 REQUIRES_NEW 트랜잭션(다른 커넥션)에도 문장 제한이 걸려야 한다(WP-2203 리뷰 A). */
  @Test
  void nestedRequiresNewTx_insideForEachActiveTenant_hasTimeout() {
    ensureSecondTenant();
    TransactionTemplate inner = new TransactionTemplate(txManager);
    inner.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
    List<String> seen = new ArrayList<>();
    runner.forEachActiveTenant(tid -> seen.add(inner.execute(status -> showTimeout())));
    assertThat(seen).isNotEmpty().allMatch("1s"::equals);
  }

  /** 바깥 트랜잭션이 없는 WithoutTx 경로도 콜백이 여는 트랜잭션마다 문장 제한이 걸려야 한다(WP-2203 리뷰 A). */
  @Test
  void forEachActiveTenantWithoutTx_innerTx_hasTimeout() {
    ensureSecondTenant();
    TransactionTemplate inner = new TransactionTemplate(txManager);
    List<String> seen = new ArrayList<>();
    runner.forEachActiveTenantWithoutTx(tid -> seen.add(inner.execute(status -> showTimeout())));
    assertThat(seen).isNotEmpty().allMatch("1s"::equals);
  }

  /** 범위 도우미 안에서 연 트랜잭션에 문장 제한과 테넌트 GUC 가 걸린다(WP-2205). */
  @Test
  void runInSchedulerScope_setsTimeoutInsideTx() {
    long tid = ensureSecondTenant();
    TransactionTemplate inner = new TransactionTemplate(txManager);
    List<String> seen = new ArrayList<>();
    runner.runInSchedulerScope(
        tid,
        () ->
            inner.executeWithoutResult(
                status -> {
                  seen.add(showTimeout());
                  seen.add(
                      dsl.fetchOne("SELECT current_setting('app.tenant_id')").get(0, String.class));
                }));
    assertThat(seen).containsExactly("1s", String.valueOf(tid));
  }

  /** 범위 전 값이 없었으면 끝난 뒤 둘 다 비워진다(WP-2205). */
  @Test
  void runInSchedulerScope_restoresPreviousContext() {
    long tid = ensureSecondTenant();
    assertThat(TenantContext.get()).isNull();
    runner.runInSchedulerScope(tid, () -> {});
    assertThat(TenantContext.get()).isNull();
    assertThat(SchedulerStatementTimeout.get()).isNull();
  }

  /** 반복 콜백 안에서 부른 중첩 범위가 끝나면 바깥(테넌트 A·1s)으로 복원된다(WP-2205). */
  @Test
  void nestedScope_restoresOuter() {
    long other = ensureSecondTenant();
    List<Boolean> ok = new ArrayList<>();
    runner.forEachActiveTenantWithoutTx(
        a -> {
          runner.runInSchedulerScope(other, () -> {});
          ok.add(
              a.equals(TenantContext.get())
                  && Duration.ofSeconds(1).equals(SchedulerStatementTimeout.get()));
        });
    assertThat(ok).isNotEmpty().allMatch(Boolean::booleanValue);
  }

  /** 범위 안의 runForTenant 는 제한 없이 돌고, 끝나면 바깥 범위(테넌트·1s)로 복원된다(WP-2205). */
  @Test
  void runForTenant_insideScope_hasNoTimeout_andRestores() {
    ensureSecondTenant();
    List<String> timeouts = new ArrayList<>();
    List<Boolean> restored = new ArrayList<>();
    runner.forEachActiveTenantWithoutTx(
        a -> {
          runner.runForTenant(a, tid -> timeouts.add(showTimeout()));
          restored.add(
              a.equals(TenantContext.get())
                  && Duration.ofSeconds(1).equals(SchedulerStatementTimeout.get()));
        });
    assertThat(timeouts).isNotEmpty().allMatch("0"::equals);
    assertThat(restored).isNotEmpty().allMatch(Boolean::booleanValue);
  }

  /** 범위 안의 runOutsideStatementLimit 는 제한 없이 돌고(테넌트는 그대로), 끝나면 바깥 제한(1s)으로 복원된다(WP-2205). */
  @Test
  void runOutsideStatementLimit_insideScope_hasNoTimeout_andRestores() {
    ensureSecondTenant();
    TransactionTemplate inner = new TransactionTemplate(txManager);
    List<String> timeouts = new ArrayList<>();
    List<Boolean> tenantKept = new ArrayList<>();
    List<Boolean> restored = new ArrayList<>();
    runner.forEachActiveTenantWithoutTx(
        a -> {
          runner.runOutsideStatementLimit(
              () -> {
                timeouts.add(inner.execute(status -> showTimeout()));
                tenantKept.add(a.equals(TenantContext.get()));
              });
          restored.add(
              a.equals(TenantContext.get())
                  && Duration.ofSeconds(1).equals(SchedulerStatementTimeout.get()));
        });
    assertThat(timeouts).isNotEmpty().allMatch("0"::equals);
    assertThat(tenantKept).isNotEmpty().allMatch(Boolean::booleanValue);
    assertThat(restored).isNotEmpty().allMatch(Boolean::booleanValue);
  }

  /** 러너가 끝난 뒤 같은 스레드에서 여는 평범한 트랜잭션에는 제한이 없어야 한다 — 스레드 범위가 비워졌는지 확인. */
  @Test
  void plainTransactionOutsideRunner_hasNoTimeout() {
    ensureSecondTenant();
    runner.forEachActiveTenant(tid -> showTimeout());
    runner.forEachActiveTenantWithoutTx(tid -> {});
    String after = new TransactionTemplate(txManager).execute(status -> showTimeout());
    assertThat(after).isEqualTo("0");
  }
}
