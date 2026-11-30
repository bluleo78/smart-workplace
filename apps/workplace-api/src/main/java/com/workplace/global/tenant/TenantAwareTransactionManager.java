package com.workplace.global.tenant;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.SQLException;
import java.time.Duration;
import javax.sql.DataSource;
import org.springframework.jdbc.datasource.ConnectionHolder;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.transaction.CannotCreateTransactionException;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionSynchronizationManager;

/**
 * 트랜잭션 시작 직후 active-tenant 를 트랜잭션-로컬 GUC(app.tenant_id)로 주입한다. set_config(...,true) 는 트랜잭션 종료 시 자동
 * 해제되어 커넥션 풀 누수가 없다. TenantContext 가 비면(tenant-less) 설정하지 않으며, RLS 정책은 미설정 GUC 를 NULL 로 보아
 * fail-closed 차단한다.
 *
 * <p>주: 후속 Stage(RLS 테이블 도입)에서 @Primary 트랜잭션 매니저로 배선된다.
 *
 * <p>스케줄러 문장 제한(WP-2203·WP-2205): 현재 스레드에 {@link SchedulerStatementTimeout} 범위가 서 있으면 같은 커넥션에
 * {@code statement_timeout} 도 트랜잭션-로컬로 건다. 범위를 세우는 입구는 {@link
 * TenantScopedRunner#forEachActiveTenant}·{@link
 * TenantScopedRunner#forEachActiveTenantWithoutTx}·{@link
 * TenantScopedRunner#runInSchedulerScope}(테넌트마다 실행기에 넘긴 작업이 스스로 세우는 경우 포함)·{@link
 * TenantScopedRunner#drainInBatches} 이고, 그 동안 같은 스레드에서 여는 모든 트랜잭션(REQUIRES_NEW 포함, 풀의 어느 커넥션이든)이 문장
 * 하나당 상한을 받는다. {@link TenantScopedRunner#runForTenant}(영구 삭제·AiRunRecorder 등)와 {@link
 * TenantScopedRunner#runOutsideStatementLimit} 은 범위 안에서 불려도 실행 동안 제한을 비워 제한 밖으로 돈다. 범위를 세우지 않은 다른
 * 스레드·비동기 실행기의 작업과 요청 스레드에도 걸리지 않는다. 트랜잭션-로컬이라 커밋·롤백 때 풀 커넥션에서 사라진다.
 */
public class TenantAwareTransactionManager extends DataSourceTransactionManager {

  public TenantAwareTransactionManager(DataSource dataSource) {
    super(dataSource);
  }

  @Override
  protected void doBegin(Object transaction, TransactionDefinition definition) {
    super.doBegin(transaction, definition);
    Long tenantId = TenantContext.get();
    Duration statementTimeout = SchedulerStatementTimeout.get();
    if (tenantId == null && statementTimeout == null) {
      return;
    }
    // 테넌트 GUC 와 스케줄러 문장 상한(WP-2203)을 한 문장으로 건다 — 스케줄러 트랜잭션마다 왕복이 한 번 더 늘지 않게.
    // 값이 null 인 쪽은 set_config 를 부르지 않는다(CASE 로 건너뜀). 둘 다 트랜잭션-로컬(true)이라 커밋·롤백 때 사라진다.
    try (PreparedStatement ps =
        obtainBoundConnection()
            .prepareStatement(
                "SELECT CASE WHEN ?::text IS NULL THEN NULL"
                    + " ELSE set_config('app.tenant_id', ?, true) END,"
                    + " CASE WHEN ?::text IS NULL THEN NULL"
                    + " ELSE set_config('statement_timeout', ?, true) END")) {
      String tenant = tenantId == null ? null : tenantId.toString();
      String timeout = statementTimeout == null ? null : statementTimeout.toMillis() + "ms";
      ps.setString(1, tenant);
      ps.setString(2, tenant);
      ps.setString(3, timeout);
      ps.setString(4, timeout);
      ps.execute();
    } catch (SQLException e) {
      throw new CannotCreateTransactionException(
          "트랜잭션 GUC(app.tenant_id·statement_timeout) 설정 실패", e);
    }
  }

  private Connection obtainBoundConnection() {
    ConnectionHolder holder =
        (ConnectionHolder) TransactionSynchronizationManager.getResource(obtainDataSource());
    return holder.getConnection();
  }
}
