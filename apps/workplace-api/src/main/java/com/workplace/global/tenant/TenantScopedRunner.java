package com.workplace.global.tenant;

import com.workplace.tenant.repository.TenantRepository;
import java.sql.SQLException;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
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
 *
 * <p>보존 정리의 회차 상한(WP-2208): {@link #drainInBatches} 는 한 회차(한 호출) 전체가 묶음 수 예산을 공유하고, 그 예산을 남은 테넌트에
 * 나눠 (테넌트마다 최소 1묶음) 앞 테넌트가 뒤 테넌트를 굶기지 않게 한 뒤, 빈 테넌트가 쓰지 못한 남은 예산을 더 남아 있던 테넌트에게 한 번 더 나누고, 그래도 남은
 * 테넌트가 있으면 다음 회차로 넘긴다 — 밀린 양이 커도 한 실행이 무한정 길어지지 않는다. 예산은 <b>호출 하나당</b> 새로 주어지므로, 한 스케줄러 실행에서 {@link
 * #drainInBatches} 를 여러 번 부르는 잡은 부를 때마다 각각의 예산을 받는다(공유하지 않는다).
 */
@Slf4j
@Component
public class TenantScopedRunner {

  private final TenantRepository tenantRepository;
  private final TransactionTemplate txTemplate;
  private final Duration statementTimeout;
  private final int retentionBatchSize;
  private final int retentionMaxBatches;

  /** 보존 정리 묶음 크기 상한 — 고른 키를 IN 바인드로 보내는 묶음 삭제가 드라이버 바인드 한도(65535) 안에 들게 한다(WP-2205 리뷰 후속). */
  static final int MAX_RETENTION_BATCH_SIZE = 10_000;

  /**
   * {@code TenantAwareTransactionManager}(@Primary) 를 쓰는 TransactionTemplate 으로 테넌트별 트랜잭션을 연다.
   *
   * @param statementTimeout 스케줄러 테넌트 반복 안에서 시작되는 트랜잭션의 문장 하나당 제한 시간(기본 30초) — 이 정책은 러너가 정한다.
   * @param retentionBatchSize {@link #drainInBatches} 의 한 묶음 크기(기본 1000) — 1 미만이면 기동 시 거부한다.
   * @param retentionMaxBatches 한 회차(drainInBatches 한 호출)에 지을 수 있는 묶음 수 상한(기본 1000) — 1 미만이면 기동 시
   *     거부한다.
   */
  public TenantScopedRunner(
      TenantRepository tenantRepository,
      PlatformTransactionManager txManager,
      @Value("${workplace.scheduler.tenant-statement-timeout:30s}") Duration statementTimeout,
      @Value("${workplace.scheduler.retention-batch-size:1000}") int retentionBatchSize,
      @Value("${workplace.scheduler.retention-max-batches:1000}") int retentionMaxBatches) {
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
    // 회차당 상한이 1 미만이면 상한 없는 회차가 되어 그대로 둘 수 없다(WP-2208).
    if (retentionMaxBatches < 1) {
      throw new IllegalArgumentException(
          "workplace.scheduler.retention-max-batches 는 1 이상이어야 합니다: " + retentionMaxBatches);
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
    this.retentionMaxBatches = retentionMaxBatches;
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

  /** 보존 정리 한 회차의 묶음 수 상한({@code workplace.scheduler.retention-max-batches}). */
  public int retentionMaxBatches() {
    return retentionMaxBatches;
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
   * 보존 정리 묶음 지우기(WP-2205) — 활성 테넌트마다(문장 제한 범위·실패 격리는 {@link #forEachActiveTenantWithoutTx} 와 같다)
   * 묶음마다 새 트랜잭션에서 {@code batchOp} 를 돌린다. 한 문장이 지울 양이 {@code retention-batch-size} 로 묶여 문장 제한(30초)
   * 안에 끝나고, 묶음마다 커밋해 앞 묶음은 뒤 묶음이 실패해도 남는다. 지운 수가 묶음 크기 미만이면 그 테넌트를 끝낸다. 한 회차에 지을 수 있는 묶음 수는 {@code
   * retention-max-batches} 로 상한하고(WP-2208), 그 예산을 두 번 나눈다 — 먼저 남은 테넌트에 나눠 각 테넌트가 최소 한 묶음은 받도록 하고(앞
   * 테넌트 하나가 예산을 다 쓰면 뒤 테넌트들이 회차마다 한 묶음도 못 지우기 때문, WP-2208 리뷰 1), 이어 빈 테넌트가 쓰지 못하고 남은 예산을 몫을 다 써도 더
   * 남아 있던 테넌트에게 다시 나눈다(한 번만 나누면 밀린 테넌트 하나 + 빈 테넌트 여럿에서 예산 대부분이 쓰이지 않아 처리량이 1/N 이 된다, WP-2208 리뷰 2).
   * 남은 양은 다음 회차가 이어 지운다.
   *
   * <p>{@code batchOp} 는 그 묶음에서 <b>지울 대상으로 고른 수</b>를 돌려준다 — 고른 뒤 바깥 DELETE 재확인으로 남은 행이 있어도 고른 수가 묶음
   * 크기면 다음 묶음으로 간다(지운 수로 판단하면 한 행만 바뀌어도 그 테넌트를 일찍 끝낸다 — WP-2205 리뷰 후속).
   *
   * @param batchOp 묶음 크기를 받아 고른(처리한) 수를 돌려주는 삭제 — 트랜잭션 안에서 불린다.
   * @return 고른 수의 합계(실패한 테넌트의 앞선 묶음 포함) — 동시 변경으로 재확인에서 남은 행이 있으면 실제 지운 수보다 클 수 있다
   */
  public int drainInBatches(IntUnaryOperator batchOp) {
    return drainInBatches(batchOp, retentionBatchSize, retentionMaxBatches);
  }

  /** {@link #drainInBatches(IntUnaryOperator)} 의 묶음 크기 지정판(테스트용). */
  int drainInBatches(IntUnaryOperator batchOp, int batchSize) {
    return drainInBatches(batchOp, batchSize, retentionMaxBatches);
  }

  /** {@link #drainInBatches(IntUnaryOperator, int)} 의 회차당 묶음 수 상한까지 지정한 판(WP-2208) — 테스트용. */
  int drainInBatches(IntUnaryOperator batchOp, int batchSize, int maxBatches) {
    // 테넌트 반복 안에서 던지면 실패 격리에 삼켜지므로 반복 전에 먼저 거부한다.
    requireBatchSize(batchSize);
    requireMaxBatches(maxBatches);
    List<Long> tenantIds = tenantRepository.findActiveTenantIds();
    AtomicInteger total = new AtomicInteger();
    AtomicInteger used = new AtomicInteger(); // 한 회차(이 호출) 전체가 공유하는 묶음 예산
    // 예산이 바뀌어 한 묶음도 받지 못한 테넌트 — 로그에서 먼저 드러내기 위해 모은다(WP-2208 리뷰 2).
    List<Long> skipped = new ArrayList<>();
    // 몫을 다 쓰고 마지막 묶음까지 가득 찬 테넌트 — 그 테넌트엔 더 남아 있다는 뜻이다(WP-2208 리뷰 3)
    List<Long> capped = new ArrayList<>();

    // 1차 패스 — 남은 테넌트에 남은 예산을 나눠 준다. 앞 테넌트 하나가 예산을 다 쓰면 뒤 테넌트들이 회차마다
    // 한 묶음도 못 지우기 때문이다(WP-2208 리뷰 1).
    int remaining = tenantIds.size();
    for (Long tenantId : tenantIds) {
      int left = maxBatches - used.get();
      if (left <= 0) {
        skipped.add(tenantId);
        remaining--;
        continue;
      }
      // 몫은 늘 1 이상이라 앞 테넌트가 몫을 다 못 쓰면 남은 몫이 뒤 테넌트로 넘어간다 — 이미 쓴 앞쪽으론 돌아오지 않아
      // 상한이 테넌트 수보다 작으면 뒤쪽 테넌트가 매 회차 스킵되니, 그때는 상한을 테넌트 수 이상으로 올린다.
      int share = Math.max(1, left / remaining);
      if (drainShare(tenantId, share, batchSize, batchOp, used, total)) {
        capped.add(tenantId);
      }
      remaining--;
    }
    // 2차 패스 — 빈 테넌트가 몫을 다 못 써 남은 예산을 밀린 테넌트가 이어 받는다(WP-2208 리뷰 2).
    capped = redistributeLeftover(capped, batchSize, maxBatches, batchOp, used, total);
    // 회차 예산을 다 썼거나, 2차 패스를 돌렸는데 몫에 모자란 밀린 테넌트가 남았다면 다음 회차로 넘길 양이 있는 것이다 —
    // 예산만 보면 남은 양이 없는 것처럼 보여도(덜 떨어져도) 로그를 남겨야 한다(WP-2208 리뷰 3).
    if (used.get() >= maxBatches || !capped.isEmpty()) {
      logRoundCap(maxBatches, total.get(), skipped, !skipped.isEmpty() || !capped.isEmpty());
    }
    return total.get();
  }

  /**
   * 한 테넌트에 배정된 몫을 돌리고, 그 몫을 다 쓰고도 마지막 묶음이 가득 찼는지(더 남아 있는지) 돌려준다(WP-2208) — 1·2차 패스가 같은 기준으로 쓴다.
   *
   * <p>실패한 묶음도 회차 예산을 쓴다 — 문장 제한으로 터진 묶음이 예산을 아끼지 않아야 상한이 실제 회차 길이를 말하기 때문이다(WP-2208).
   *
   * <p>실패 표시(WP-2208 리뷰 후속 ③): 묶음을 부르기 전에 {@code lastDeleted} 를 -1 로 되돌려 두고 성공했을 때만 수를 채운다. 그렇게 하지
   * 않으면 중간 묶음까지 성공한 뒤 마지막 묶음에서 예외가 나도 앞 묶음의 수가 남아 「더 남아 있다」로 잘못 읽혀, 2차 패스가 이미 실패한 테넌트를 또 시도한다.
   *
   * @return 몫을 다 쓰고 마지막 묶음이 가득 차 더 남아 있다면 true(실패한 테넌트는 늘 false)
   */
  private boolean drainShare(
      long tenantId,
      int share,
      int batchSize,
      IntUnaryOperator batchOp,
      AtomicInteger used,
      AtomicInteger total) {
    int[] batches = {0};
    int[] lastDeleted = {-1};
    runIsolated(
        tenantId,
        () ->
            drain(
                batchSize,
                share,
                size -> {
                  batches[0]++;
                  used.incrementAndGet();
                  // 실패하면 앞 묶음의 수가 남아 「더 남아 있다」로 잘못 읽힌다 — 성공했을 때만 채우게 실행 전에 비워 둔다.
                  lastDeleted[0] = -1;
                  Integer n = txTemplate.execute(status -> batchOp.applyAsInt(size));
                  int deleted = n == null ? 0 : n;
                  lastDeleted[0] = deleted;
                  total.addAndGet(deleted); // 뒤 묶음이 실패해도 앞 묶음 수는 남긴다
                  return deleted;
                }));
    // drain 은 몫을 다 쓰거나 마지막 묶음이 덜 찰 때만 멈춘다 — 전자이면서 마지막 묶음이 가득 차면 더 남아 있다.
    return batches[0] >= share && lastDeleted[0] >= batchSize;
  }

  /**
   * 2차 패스(WP-2208 리뷰 2) — 1차 패스에서 몫을 다 쓰고도 더 남아 있던 테넌트에게, 빈 테넌트가 쓰지 못하고 남은 회차 예산을 다시 나눠 준다. 1차 패스만
   * 하면 밀린 테넌트 하나에 몫(테넌트 수 분의 1)만 주고 나머지 예산은 빈 테넌트의 몫이 공중으로 날아가, 밀린 양이 커도 회차마다 그만큼만 지워진다.
   *
   * <p>남은 예산을 남은 밀린 테넌트 수로 나누면 정수 나눗셈이라 0 이 될 수 있다 — 그때도 테넌트마다 최소 1묶음은 시도하되, 회차 상한을 넘지 않게 예산이 떨어진
   * 뒤에는 새 묶음을 세우지 않는다. 배정받고도 쓰지 못한 테넌트는 그대로 「더 남아 있다」로 남는다.
   *
   * <p>몫은 루프 안에서 매번 다시 계산한다(WP-2208 리뷰 후속 ④) — 한 번만 계산하면 앞 테넌트가 몫을 다 못 쓰고 남긴 예산이 뒤 테넌트로 넘어가지 않아 상한에
   * 가까워질수록 남는 예산이 그대로 버려진다.
   *
   * @return 2차 패스가 끝난 뒤에도 더 남아 있는 테넌트 — 비어 있으면 남은 양이 없다는 뜻
   */
  private List<Long> redistributeLeftover(
      List<Long> capped,
      int batchSize,
      int maxBatches,
      IntUnaryOperator batchOp,
      AtomicInteger used,
      AtomicInteger total) {
    if (capped.isEmpty() || used.get() >= maxBatches) {
      return capped;
    }
    List<Long> stillCapped = new ArrayList<>();
    for (int i = 0; i < capped.size(); i++) {
      Long tenantId = capped.get(i);
      if (used.get() >= maxBatches) {
        // 회차 예산이 떨어졌다 — 배정을 받지 못한 테넌트는 그대로 남아 있다.
        stillCapped.add(tenantId);
        continue;
      }
      // 남은 예산을 남은 테넌트(capped 의 남은 수)로 다시 나눈다 — 앞 테넌트가 덜 쓴 만큼이 뒤 테넌트에게 간다.
      int left = maxBatches - used.get();
      int share = Math.max(1, left / (capped.size() - i));
      if (drainShare(tenantId, share, batchSize, batchOp, used, total)) {
        stillCapped.add(tenantId);
      }
    }
    return stillCapped;
  }

  /**
   * 회차 상한 도달 기록(WP-2208 리뷰 2·3) — 남은 양이 있을 때만 「다음 회차로」 문구를 붙이고, 한 묶음도 못 받은 테넌트가 있으면 운영에서 바로 알아보게
   * warn 으로 남긴다.
   *
   * @param moreRemaining 다음 회차에 넘길 양이 남았는지(건너뛴 테넌트가 있거나 몫에 막힌 테넌트가 있을 때)
   */
  private void logRoundCap(int maxBatches, int deleted, List<Long> skipped, boolean moreRemaining) {
    String suffix = moreRemaining ? ", 남은 양은 다음 회차로" : "";
    if (skipped.isEmpty()) {
      log.info("보존 정리 회차당 묶음 상한({}) 도달 — 지운 수 {}건{}", maxBatches, deleted, suffix);
      return;
    }
    log.warn(
        "보존 정리 회차당 묶음 상한({}) 도달 — 한 묶음도 못 받은 테넌트 {}개{} — 지운 수 {}건{}",
        maxBatches,
        skipped.size(),
        skipped,
        deleted,
        suffix);
  }

  /**
   * 묶음 반복 도우미(WP-2205) — {@code batchOp} 가 돌려준 수가 {@code batchSize} 미만이 될 때까지 되풀이하고 합계를 돌려준다. 묶음
   * 크기가 1 미만이면 limit 0 으로 아무것도 못 지우거나 반복 조건이 늘 참이 되어 끝나지 않으니 바로 거부한다.
   *
   * @param batchOp 묶음 크기를 받아 처리한 수를 돌려주는 작업
   */
  public static int drain(int batchSize, IntUnaryOperator batchOp) {
    // 바깥 호출자는 무제한이어야 기존 동작이 그대로다 — 상한이 필요하면 3인자 판을 쓴다(WP-2208).
    return drain(batchSize, Integer.MAX_VALUE, batchOp);
  }

  /**
   * 묶음 수 상한이 있는 판(WP-2208) — 한 회차에 {@code maxBatches} 번까지만 묶음을 지어 다음 회차로 넘긴다.
   *
   * @param maxBatches 한 회차에 지을 수 있는 묶음 수(1 이상)
   */
  public static int drain(int batchSize, int maxBatches, IntUnaryOperator batchOp) {
    requireBatchSize(batchSize);
    requireMaxBatches(maxBatches);
    int total = 0;
    int batches = 0;
    int n;
    do {
      n = batchOp.applyAsInt(batchSize);
      total += n;
      batches++;
    } while (n >= batchSize && batches < maxBatches);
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
    // 바깥 호출자는 무제한이어야 기존 동작이 그대로다 — 상한이 필요하면 3인자 판을 쓴다(WP-2217).
    return drainUntilEmpty(batchSize, Integer.MAX_VALUE, batchOp);
  }

  /**
   * 「0 까지」판의 묶음 수 상한 오버로드(WP-2217) — {@link #drain(int, int, IntUnaryOperator)} 와 짝을 이루는 {@link
   * #drainUntilEmpty(int, IntUnaryOperator)} 상한판. {@code maxBatches} 번까지만 {@code batchOp} 을 부르고, 0
   * 이 나와 대상이 바닥나면 상한 전에 멈춘다. 왜 짝을 만드는가: 캡이 고정 필드가 아니라 런타임에 정해지는 테넌트 몫이라 인자로 받아야 한다(2인자 판이 무제한이어야 기존
   * 동작이 그대로인 것과 같다).
   *
   * @param batchOp 묶음 크기를 받아 처리한 수를 돌려주는 작업 — 0 보다 클 동안, 상한 안에서만 부른다
   * @param maxBatches 한 회차에 부를 수 있는 batchOp 수(1 이상) — 1 미만이면 상한 없는 회차가 되어 바로 거부한다
   * @return 처리한 수의 합계
   */
  public static int drainUntilEmpty(int batchSize, int maxBatches, IntUnaryOperator batchOp) {
    requireBatchSize(batchSize);
    requireMaxBatches(maxBatches);
    int total = 0;
    int batches = 0;
    int n;
    // 상한에 닿으면 남은 대상이 있어도 다음 회차로 넘기고, 0 을 돌려주면 상한 전에 끝낸다.
    while (batches < maxBatches && (n = batchOp.applyAsInt(batchSize)) > 0) {
      total += n;
      batches++;
    }
    return total;
  }

  private static void requireBatchSize(int batchSize) {
    if (batchSize < 1) {
      throw new IllegalArgumentException("batchSize 는 1 이상이어야 합니다: " + batchSize);
    }
  }

  /** 회차당 묶음 수 상한 검사(WP-2208) — 0 이하면 상한 없는 회차가 되어 무한 루프·과다 삭제 위험을 그대로 두므로 바로 거부한다. */
  private static void requireMaxBatches(int maxBatches) {
    if (maxBatches < 1) {
      throw new IllegalArgumentException("maxBatches 는 1 이상이어야 합니다: " + maxBatches);
    }
  }

  /**
   * 두 공개 메서드의 공통 반복 — 테넌트마다 컨텍스트를 세우고, inTx 면 테넌트별 새 트랜잭션에서, 아니면 그대로 {@code action} 을 실행한다. 한 테넌트의
   * 실패는 경고 로그 후 다음 테넌트로 넘기고, 끝나면(스케줄러 스레드 재사용 시 오염 방지) 컨텍스트를 비운다. 테넌트 컨텍스트와 같은 자리에서 스케줄러 문장 제한 범위도
   * 세우고 비운다(WP-2203) — 콜백 안에서 열리는 트랜잭션까지 상한이 걸리게.
   */
  private void forEachActive(Consumer<Long> action, boolean inTx) {
    for (Long tenantId : tenantRepository.findActiveTenantIds()) {
      runIsolated(
          tenantId,
          () -> {
            if (inTx) {
              txTemplate.executeWithoutResult(status -> action.accept(tenantId));
            } else {
              action.accept(tenantId);
            }
          });
    }
  }

  /**
   * 테넌트 하나를 스케줄러 범위·실패 격리 안에서 돌린다(WP-2208) — {@link #forEachActive} 와 {@link #drainInBatches} 가 함께
   * 쓴다. 한 테넌트의 실패는 경고 로그 후 다음 테넌트로 넘긴다.
   */
  private void runIsolated(long tenantId, Runnable action) {
    try {
      // 바깥 범위(중첩 호출)는 withScope 가 테넌트마다 복원한다(WP-2205).
      withScope(
          tenantId,
          statementTimeout.isZero() ? null : statementTimeout,
          () -> {
            action.run();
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
