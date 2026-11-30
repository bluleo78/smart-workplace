package com.workplace.global.tenant;

import com.workplace.tenant.repository.TenantRepository;
import java.sql.SQLException;
import java.time.Duration;
import java.util.function.Consumer;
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
 */
@Slf4j
@Component
public class TenantScopedRunner {

  private final TenantRepository tenantRepository;
  private final TransactionTemplate txTemplate;
  private final Duration statementTimeout;

  /**
   * {@code TenantAwareTransactionManager}(@Primary) 를 쓰는 TransactionTemplate 으로 테넌트별 트랜잭션을 연다.
   *
   * @param statementTimeout 스케줄러 테넌트 반복 안에서 시작되는 트랜잭션의 문장 하나당 제한 시간(기본 30초) — 이 정책은 러너가 정한다.
   */
  public TenantScopedRunner(
      TenantRepository tenantRepository,
      PlatformTransactionManager txManager,
      @Value("${workplace.scheduler.tenant-statement-timeout:30s}") Duration statementTimeout) {
    this.tenantRepository = tenantRepository;
    this.statementTimeout = statementTimeout;
    this.txTemplate = new TransactionTemplate(txManager);
    // 호출자 트랜잭션 유무와 무관하게 테넌트별로 독립된 트랜잭션을 강제한다(테넌트당 GUC 주입 보장).
    this.txTemplate.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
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
   * 두 공개 메서드의 공통 반복 — 테넌트마다 컨텍스트를 세우고, inTx 면 테넌트별 새 트랜잭션에서, 아니면 그대로 {@code action} 을 실행한다. 한 테넌트의
   * 실패는 경고 로그 후 다음 테넌트로 넘기고, 끝나면(스케줄러 스레드 재사용 시 오염 방지) 컨텍스트를 비운다. 테넌트 컨텍스트와 같은 자리에서 스케줄러 문장 제한 범위도
   * 세우고 비운다(WP-2203) — 콜백 안에서 열리는 트랜잭션까지 상한이 걸리게.
   */
  private void forEachActive(Consumer<Long> action, boolean inTx) {
    for (Long tenantId : tenantRepository.findActiveTenantIds()) {
      TenantContext.set(tenantId);
      SchedulerStatementTimeout.set(statementTimeout);
      try {
        if (inTx) {
          txTemplate.executeWithoutResult(status -> action.accept(tenantId));
        } else {
          action.accept(tenantId);
        }
      } catch (Exception e) {
        if (isStatementTimeout(e)) {
          // 문장 제한(statement_timeout)에 걸려 PG 가 취소한 경우 — 일반 실패와 구분해 운영에서 바로 알아보게 한다.
          log.warn(
              "테넌트 {} 작업의 문장이 스케줄러 문장 제한({}ms)을 넘겨 취소됨 — 건너뛰고 계속",
              tenantId,
              statementTimeout.toMillis(),
              e);
        } else {
          log.warn("테넌트 {} 작업 실패 — 건너뛰고 계속", tenantId, e);
        }
      } finally {
        SchedulerStatementTimeout.clear();
        TenantContext.clear();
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
   * 영구 삭제는 실패를 기록하고 상태를 되돌려야 하기 때문이다. 성공·실패와 무관하게 끝나면 컨텍스트를 비운다.
   */
  public void runForTenant(long tenantId, Consumer<Long> action) {
    TenantContext.set(tenantId);
    try {
      txTemplate.executeWithoutResult(status -> action.accept(tenantId));
    } finally {
      TenantContext.clear();
    }
  }
}
