package com.workplace.global.db;

import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.support.IntegrationTestBase;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.Statement;
import javax.sql.DataSource;
import org.jooq.DSLContext;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * WP-2203 — API 의 모든 DB 커넥션이 공용(generic) 쿼리 계획을 쓰지 않는지 검증한다.
 *
 * <p>운영에서 스케줄러가 테넌트를 돌며 같은 SQL 문자열을 실행하면 pgjdbc 가 5회 뒤 서버 준비문으로 바꾸고, PG({@code
 * plan_cache_mode=auto})가 빈 테넌트로 만든 공용 계획을 굳혀 큰 테넌트에서 20분 넘게 걸렸다. 설정은 프로필별 URL·테스트 URL 덮어쓰기와 무관하게
 * 걸리도록 base application.yml 의 hikari data-source-properties 에 둔다.
 */
class PlanCacheModeIntegrationTest extends IntegrationTestBase {

  @Autowired private DataSource dataSource;
  @Autowired private DSLContext dsl;

  private static final String EMPTY_TENANT_SLUG = "plan-cache-empty-tenant";

  /** 고정 슬러그로 데이터가 없는 ACTIVE 테넌트를 find-or-create(커밋)하고 id 반환. */
  private long ensureEmptyTenant() {
    return ensureFixtureTenant(EMPTY_TENANT_SLUG);
  }

  /** 앱 DataSource 커넥션의 세션 설정이 force_custom_plan 이어야 한다. */
  @Test
  void appConnection_usesForceCustomPlan() throws Exception {
    try (Connection c = dataSource.getConnection();
        Statement st = c.createStatement();
        ResultSet rs = st.executeQuery("SHOW plan_cache_mode")) {
      assertThat(rs.next()).isTrue();
      assertThat(rs.getString(1)).isEqualTo("force_custom_plan");
    }
  }

  /**
   * 빈 테넌트가 현재 테넌트인 채로 같은 준비문을 여러 번 실행해도 서버가 공용 계획을 쓰지 않아야 한다 (회귀 방지용 — 첫 5회는 pgjdbc 가 비준비문으로 보내고 이후
   * 서버 준비문이 된다).
   */
  @Test
  void preparedStatement_neverUsesGenericPlan() throws Exception {
    long emptyTenant = ensureEmptyTenant();
    String sql =
        "select count(distinct m.content_id) from email_message m"
            + " join email_folder f on f.id = m.folder_id where f.name = ?";
    try (Connection c = dataSource.getConnection()) {
      c.setAutoCommit(false);
      try (PreparedStatement guc =
          c.prepareStatement("select set_config('app.tenant_id', ?, true)")) {
        guc.setString(1, Long.toString(emptyTenant));
        guc.execute();
      }
      for (int i = 0; i < 12; i++) {
        try (PreparedStatement ps = c.prepareStatement(sql)) {
          ps.setString(1, "INBOX");
          try (ResultSet rs = ps.executeQuery()) {
            assertThat(rs.next()).isTrue();
          }
        }
      }
      // 이 준비문만 정확히 찾는다 — 풀에서 다시 쓴 커넥션에는 앞서 다른 코드가 만든 email_message 준비문(파라미터 없는 문장은
      // force_custom_plan 이어도 늘 generic 으로 센다)이 남아 있을 수 있어, like 로 찾으면 그 행을 읽고 깨진다(풀테스트 4c210473c).
      try (PreparedStatement find =
          c.prepareStatement(
              "select generic_plans, custom_plans from pg_prepared_statements where statement = ?")) {
        find.setString(1, sql.replace("?", "$1"));
        ResultSet rs = find.executeQuery();
        assertThat(rs.next()).as("서버 준비문이 만들어져야 한다").isTrue();
        assertThat(rs.getLong("generic_plans")).isZero();
        assertThat(rs.getLong("custom_plans")).isGreaterThanOrEqualTo(3);
      }
      c.rollback();
    }
  }
}
