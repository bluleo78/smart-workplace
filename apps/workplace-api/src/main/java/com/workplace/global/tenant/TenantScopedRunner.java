package com.workplace.global.tenant;

import com.workplace.tenant.repository.TenantRepository;
import java.sql.SQLException;
import java.time.Duration;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Consumer;
import java.util.function.IntUnaryOperator;
import java.util.function.Supplier;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 시스템 잡(스케줄러/부팅 잡)이 RLS 적용 테이블에 접근할 수 있도록, 활성 테넌트마다 {@link TenantContext} 를 설정하고 테넌트별 별도 트랜잭션에서 작업을
 * 실행하는 공통 헬퍼.
 *
 * <p>스케줄러 본체는 요청 스레드가 아니므로 GUC(app.tenant_id)가 비어 있다. RLS 는 미설정 GUC 를 fail-closed(0행)로 처리하므로, 감싸지
 * 않은 정리 잡은 "조용히 아무것도 안 하는" 버그가 된다. 이 헬퍼가 트랜잭션 진입 시점에 {@code
 * TenantAwareTransactionManager}(@Primary)가 GUC 를 주입하도록 테넌트별 트랜잭션을 연다.
 *
 * <p>주의: @Transactional 메서드를 같은 빈 안에서 자기-호출(self-invocation)하면 프록시를 우회해 트랜잭션이 시작되지 않는다. 이 함정을 피하려고
 * 스케줄러 본체는 비-트랜잭션으로 두고, 트랜잭션 경계는 반드시 {@link TransactionTemplate} 로 명시적으로 연다.
 *
 * <p>문장 제한(WP-2203): {@link #forEachActiveTenant}·{@link #forEachActiveTenantWithoutTx} 는 테넌트마다
 * {@link SchedulerStatementTimeout} 범위(기본 30초)를 세우고, {@code TenantAwareTransactionManager} 가 그동안 이
 * 스레드에서 시작되는 모든 트랜잭션 — 러너 자신의 트랜잭션과 콜백이 연 REQUIRES_NEW·@Transactional 트랜잭션(다른 풀 커넥션이어도) — 에 {@code
 * statement_timeout} 을 트랜잭션-로컬로 건다. 스케줄러 쿼리 하나가 20~38분 걸리며 34개 테이블 읽기 잠금을 쥐어 배포 마이그레이션을 막은 사고를 막는
 * 문장 하나당 상한이다(트랜잭션 전체 길이 제한이 아님). 트랜잭션-로컬이라 커넥션 풀로 새지 않는다. {@link #runForTenant}(영구 삭제의 대량
 * 삭제·AiRunRecorder 등 정당하게 오래 걸릴 수 있음)와 콜백이 다른 스레드·비동기 실행기로 넘긴 작업에는 걸리지 않는다.
 *
 * <p>제한을 받지 않아야 하는 대량 작업(영구 삭제 등)은 {@link #runForTenant}·{@link #runOutsideStatementLimit} 로
 * 감싼다(WP-2205).
 */
@Slf4j
@Component
public class TenantScopedRunner {

  private final TenantRepository tenantRepository;
  private final TransactionTemplate txTemplate;
  private final Duration statementTimeout;
  private final int retentionBatchSize;

  /** 보존 정리 묶음 크기 상한 — 고른 키를 IN 바인드로 보내는 묶음 삭제가 드라이버 바인드 한도(65535) 안에 들게 한다(WP-2205 리뷰 후속). */
  static final int MAX_RETENTION_BATCH_SIZE = 10_000;

  /**
   * {@code TenantAwareTransactionManager}(@Primary) 를 쓰는 TransactionTemplate 으로 테넌트별 트랜잭션을 연다.
   *
   * @param statementTimeout 스케줄러 테넌트 반복 안에서 시작되는 트랜잭션의 문장 하나당 제한 시간(기본 30초) — 이 정책은 러너가 정한다.
   * @param retentionBatchSize {@link #drainInBatches} 의 한 묶음 크기(기본 1000) — 1 미만이면 기동 시 거부한다.
   */
  public TenantScopedRunner(
      TenantRepository tenantRepository,
      PlatformTransactionManager txManager,
      @Value("${workplace.scheduler.tenant-statement-timeout:30s}") Duration statementTimeout,
      @Value("${workplace.scheduler.retention-batch-size:1000}") int retentionBatchSize) {
    // 묶음 크기 0 이하는 limit 0 으로 아무것도 못 지우고 무한 반복 위험이 있어 기동 시 거부한다(WP-2205).
    // 상한은 묶음 삭제가 고른 키를 IN 목록 바인드로 보내기 때문이다 — 복합 키면 묶음 크기의 두 배가 되어, 너무 크면
    // PostgreSQL 드라이버 바인드 수 한도(65535)를 넘겨 모든 묶음이 실패한다(WP-2205 리뷰 후속).
    if (retentionBatchSize < 1 || retentionBatchSize > MAX_RETENTION_BATCH_SIZE) {
      throw new IllegalArgumentException(
          "workplace.scheduler.retention-batch-size 는 1 이상 "
              + MAX_RETENTION_BATCH_SIZE
              + " 이하여야 합니다: "
              + retentionBatchSize);
    }
    // 음수·1ms 미만(0 제외)은 PG statement_timeout 으로 옮길 수 없어 기동 시 바로 거부한다(WP-2205). 0 = 제한 없음.
    if (statementTimeout.isNegative()
        || (!statementTimeout.isZero() && statementTimeout.toMillis() < 1)) {
      throw new IllegalArgumentException(
          "workplace.scheduler.tenant-statement-timeout 은 0(제한 없음) 이거나 1ms 이상이어야 합니다: "
              + statementTimeout);
    }
    this.tenantRepository = tenantRepository;
    this.statementTimeout = statementTimeout;
    this.retentionBatchSize = retentionBatchSize;
    this.txTemplate = new TransactionTemplate(txManager);
    // 호출자 트랜잭션 유무와 무관하게 테넌트별로 독립된 트랜잭션을 강제한다(테넌트당 GUC 주입 보장).
    this.txTemplate.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
  }

  /**
   * 보존 정리 한 묶음 크기({@code workplace.scheduler.retention-batch-size}) — 묶음을 스스로 도는 정리 잡이 같은 값을 쓰게 한다.
   */
  public int retentionBatchSize() {
    return retentionBatchSize;
  }

  /** 스케줄러 문장 제한(테스트·로그용). 0 이면 제한 없음. */
  public Duration statementTimeout() {
    return statementTimeout;
  }

  /**
   * 지정한 테넌트의 {@link TenantContext} 와 스케줄러 문장 제한 범위를 세우고 {@code action} 을 실행한다(WP-2205). 트랜잭션은 열지
   * 않는다 — action 안에서 여는 트랜잭션마다 GUC 와 문장 제한이 걸린다. 끝나면(예외여도) 이전 컨텍스트·제한으로 복원하고 이전 값이 없으면 비운다. 예외는
   * 전파한다. 제한이 0 이면 제한은 세우지 않는다.
   */
  public void runInSchedulerScope(long tenantId, Runnable action) {
    callInSchedulerScope(
        tenantId,
        () -> {
          action.run();
          return null;
        });
  }

  /**
   * {@link #runInSchedulerScope} 의 반환값 판(WP-2205) — 같은 범위를 세우고 {@code action} 의 결과를 돌려준다. 람다 밖으로
   * 결과를 꺼내려고 배열·holder 를 쓰지 않게 한다. 복원·예외 전파는 {@link #runInSchedulerScope} 와 같다.
   */
  public <T> T callInSchedulerScope(long tenantId, Supplier<T> action) {
    return withScope(tenantId, statementTimeout.isZero() ? null : statementTimeout, action);
  }

  /**
   * 스케줄러 문장 제한 범위 안에서 {@code action} 만 제한 밖으로 돌린다(WP-2205) — 계정 영구 삭제처럼 정당하게 오래 걸릴 수 있는 대량 작업용. 실행
   * 동안 {@link SchedulerStatementTimeout} 만 비우고 {@link TenantContext} 는 그대로 두며, 끝나면(예외여도) 이전
   * 테넌트·제한으로 복원한다. 트랜잭션은 열지 않는다. 예외는 전파한다.
   */
  public void runOutsideStatementLimit(Runnable action) {
    withScope(
        null,
        null,
        () -> {
          action.run();
          return null;
        });
  }

  /**
   * 범위 뼈대 한 곳(WP-2205) — 이전 테넌트·제한을 기억해 두고, {@code tenant} 가 null 이 아니면 컨텍스트를 세우고, {@code timeout}
   * 이 null 이면 제한을 비우고 아니면 세운 뒤 {@code action} 을 실행한다. 끝나면(예외여도) 기억한 이전 값으로 되돌리고 이전 값이 없으면 비운다(스레드
   * 재사용 시 오염 방지). tenant 가 null 이면 {@link TenantContext} 는 그대로 둔다.
   */
  private <T> T withScope(Long tenant, Duration timeout, Supplier<T> action) {
    Long prevTenant = TenantContext.get();
    Duration prevTimeout = SchedulerStatementTimeout.get();
    try {
      if (tenant != null) {
        TenantContext.set(tenant);
      }
      if (timeout == null) {
        SchedulerStatementTimeout.clear();
      } else {
        SchedulerStatementTimeout.set(timeout);
      }
      return action.get();
    } finally {
      if (prevTenant == null) {
        TenantContext.clear();
      } else {
        TenantContext.set(prevTenant);
      }
      if (prevTimeout == null) {
        SchedulerStatementTimeout.clear();
      } else {
        SchedulerStatementTimeout.set(prevTimeout);
      }
    }
  }

  /**
   * 활성 테넌트마다 {@link TenantContext} 를 설정한 뒤 별도 트랜잭션에서 {@code action} 을 실행한다. 트랜잭션 진입 시
   * TenantAwareTransactionManager 가 app.tenant_id GUC 를 주입 → RLS 정책 통과. 한 테넌트의 실패가 나머지를 막지 않도록
   * 격리한다(경고 로그 후 다음 테넌트로 계속).
   *
   * @param action 콜백 — 인자로 현재 테넌트 ID 가 전달된다.
   */
  public void forEachActiveTenant(Consumer<Long> action) {
    forEachActive(action, true);
  }

  /**
   * 활성 테넌트마다 {@link TenantContext} 만 세우고 트랜잭션 없이 {@code action} 을 실행한다 — 작업이 안에서 짧은 트랜잭션을 여러 번 따로
   * 열어 커밋해야 할 때(테넌트 전체를 한 트랜잭션으로 묶으면 행 잠금이 끝까지 남고 커밋 뒤 알림이 늦어진다) 쓴다. 트랜잭션 진입 때마다
   * TenantAwareTransactionManager 가 이 컨텍스트로 GUC 를 주입한다. 트랜잭션 밖에서는 RLS 테이블이 0행이므로 DB 접근은 반드시 action
   * 안의 트랜잭션에서 한다. 한 테넌트의 실패는 경고 로그 후 건너뛴다.
   *
   * @param action 콜백 — 인자로 현재 테넌트 ID 가 전달된다.
   */
  public void forEachActiveTenantWithoutTx(Consumer<Long> action) {
    forEachActive(action, false);
  }

  /**
   * 보존 정리용 묶음 지우기(WP-2205) — 활성 테넌트마다(문장 제한 범위·실패 격리는 {@link #forEachActiveTenantWithoutTx} 와 같다)
   * 묶음마다 새 트랜잭션에서 {@code batchOp} 를 돌린다. 한 문장이 지울 양이 {@code retention-batch-size} 로 묶여 문장 제한(30초)
   * 안에 끝나고, 묶음마다 커밋해 앞 묶음은 뒤 묶음이 실패해도 남는다. 돌려받은 수가 묶음 크기 미만이면 그 테넌트를 끝낸다.
   *
   * <p>{@code batchOp} 는 그 묶음에서 <b>지울 대상으로 고른 수</b>를 돌려준다 — 고른 뒤 바깥 DELETE 재확인으로 남은 행이 있어도 고른 수가 묶음
   * 크기면 다음 묶음으로 간다(지운 수로 판단하면 한 행만 바뀌어도 그 테넌트를 일찍 끝낸다 — WP-2205 리뷰 후속).
   *
   * @param batchOp 묶음 크기를 받아 고른(처리한) 수를 돌려주는 삭제 — 트랜잭션 안에서 불린다.
   * @return 고른 수의 합계(실패한 테넌트의 앞선 묶음 포함) — 동시 변경으로 재확인에서 남은 행이 있으면 실제 지운 수보다 클 수 있다
   */
  public int drainInBatches(IntUnaryOperator batchOp) {
    return drainInBatches(batchOp, retentionBatchSize);
  }

  /** {@link #drainInBatches(IntUnaryOperator)} 의 묶음 크기 지정판(테스트용). */
  int drainInBatches(IntUnaryOperator batchOp, int batchSize) {
    // 테넌트 반복 안에서 던지면 실패 격리에 삼켜지므로 반복 전에 먼저 거부한다.
    requireBatchSize(batchSize);
    AtomicInteger total = new AtomicInteger();
    forEachActiveTenantWithoutTx(
        tenantId ->
            drain(
                batchSize,
                size -> {
                  Integer n = txTemplate.execute(status -> batchOp.applyAsInt(size));
                  int deleted = n == null ? 0 : n;
                  total.addAndGet(deleted); // 뒤 묶음이 실패해도 앞 묶음 수는 남긴다
                  return deleted;
                }));
    return total.get();
  }

  /**
   * 묶음 반복 도우미(WP-2205) — {@code batchOp} 가 돌려준 수가 {@code batchSize} 미만이 될 때까지 되풀이하고 합계를 돌려준다. 묶음
   * 크기가 1 미만이면 limit 0 으로 아무것도 못 지우거나 반복 조건이 늘 참이 되어 끝나지 않으니 바로 거부한다.
   *
   * @param batchOp 묶음 크기를 받아 처리한 수를 돌려주는 작업
   */
  public static int drain(int batchSize, IntUnaryOperator batchOp) {
    requireBatchSize(batchSize);
    int total = 0;
    int n;
    do {
      n = batchOp.applyAsInt(batchSize);
      total += n;
    } while (n >= batchSize);
    return total;
  }

  /**
   * {@link #drain} 의 「지운 수 0 까지」판(WP-2209) — 묶음 크기 미만에서 멈추지 않고 {@code batchOp} 가 0 을 돌려줄 때까지 되풀이한다.
   * 삭제 문장이 조건을 다시 확인해 고른 행 일부를 건너뛸 수 있는 작업용이다 — 그런 작업은 묶음이 덜 차도 대상이 남아 있을 수 있어, {@link #drain} 처럼
   * 멈추면 남은 대상이 다음 회차로 밀린다. 매번 1 건 이상 처리해야 다음 묶음으로 가므로 끝나며, 마지막에 빈 묶음 한 번이 더 돈다.
   *
   * @param batchOp 묶음 크기를 받아 처리한 수를 돌려주는 작업
   */
  public static int drainUntilEmpty(int batchSize, IntUnaryOperator batchOp) {
    requireBatchSize(batchSize);
    int total = 0;
    int n;
    while ((n = batchOp.applyAsInt(batchSize)) > 0) {
      total += n;
    }
    return total;
  }

  private static void requireBatchSize(int batchSize) {
    if (batchSize < 1) {
      throw new IllegalArgumentException("batchSize 는 1 이상이어야 합니다: " + batchSize);
    }
  }

  /**
   * 두 공개 메서드의 공통 반복 — 테넌트마다 컨텍스트를 세우고, inTx 면 테넌트별 새 트랜잭션에서, 아니면 그대로 {@code action} 을 실행한다. 한 테넌트의
   * 실패는 경고 로그 후 다음 테넌트로 넘기고, 끝나면(스케줄러 스레드 재사용 시 오염 방지) 컨텍스트를 비운다. 테넌트 컨텍스트와 같은 자리에서 스케줄러 문장 제한 범위도
   * 세우고 비운다(WP-2203) — 콜백 안에서 열리는 트랜잭션까지 상한이 걸리게.
   */
  private void forEachActive(Consumer<Long> action, boolean inTx) {
    for (Long tenantId : tenantRepository.findActiveTenantIds()) {
      try {
        // 바깥 범위(중첩 호출)는 withScope 가 테넌트마다 복원한다(WP-2205).
        withScope(
            tenantId,
            statementTimeout.isZero() ? null : statementTimeout,
            () -> {
              if (inTx) {
                txTemplate.executeWithoutResult(status -> action.accept(tenantId));
              } else {
                action.accept(tenantId);
              }
              return null;
            });
      } catch (Exception e) {
        if (isStatementTimeout(e)) {
          // 문장 제한(statement_timeout)에 걸려 PG 가 취소한 경우 — 일반 실패와 구분해 운영에서 바로 알아보게 한다.
          log.warn(
              "테넌트 {} 작업의 문장이 스케줄러 문장 제한({}ms)을 넘겼거나 수동 취소(pg_cancel_backend)로 취소됨 — 건너뛰고 계속",
              tenantId,
              statementTimeout.toMillis(),
              e);
        } else {
          log.warn("테넌트 {} 작업 실패 — 건너뛰고 계속", tenantId, e);
        }
      }
    }
  }

  /**
   * 원인 사슬 어디에든 SQLState 57014(query_canceled — statement_timeout 으로 취소됨)가 있으면 true. 스프링이 예외를 감싸므로
   * 사슬 전체를 훑는다.
   */
  private static boolean isStatementTimeout(Throwable e) {
    for (Throwable t = e; t != null; t = t.getCause()) {
      if (t instanceof SQLException sql && "57014".equals(sql.getSQLState())) {
        return true;
      }
    }
    return false;
  }

  /**
   * 지정한 테넌트 하나에 대해 상태와 무관하게 {@link TenantContext} 를 설정하고 새 트랜잭션에서 {@code action} 을 실행한다.
   *
   * <p>{@link #forEachActiveTenant} 와 달리 ACTIVE 필터가 없고(삭제·영구 삭제 중 테넌트도 대상) 예외를 삼키지 않고 호출자에게 전파한다 —
   * 영구 삭제는 실패를 기록하고 상태를 되돌려야 하기 때문이다. 스케줄러 문장 제한 범위 안에서 불려도 실행 동안은 제한을 비워 제한 밖으로 돈다(WP-2205).
   * 성공·실패와 무관하게 끝나면 이전 테넌트 컨텍스트·제한으로 복원한다(없었으면 비운다).
   */
  public void runForTenant(long tenantId, Consumer<Long> action) {
    withScope(
        tenantId,
        null,
        () -> {
          txTemplate.executeWithoutResult(status -> action.accept(tenantId));
          return null;
        });
  }
}
