package com.workplace.global.db;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.junit.jupiter.api.Assertions.assertTimeoutPreemptively;

import com.workplace.support.IntegrationTestBase;
import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.Statement;
import java.time.Duration;
import javax.sql.DataSource;
import org.flywaydb.core.Flyway;
import org.flywaydb.core.api.FlywayException;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * WP-2203 — 마이그레이션(Flyway)이 락을 10초 넘게 기다리지 않는지 검증한다.
 *
 * <p>운영 배포 때 ALTER TABLE 이 스케줄러의 긴 트랜잭션(읽기 락) 뒤에서 락을 기다리면, 그 뒤 일반 조회까지 ALTER 뒤로 줄을 서 API 가 10분가량
 * 멈췄다. Flyway 커넥션에만 lock_timeout 을 걸어 새 Pod 만 기동 실패하고 옛 Pod 는 계속 서비스하게 한다. 앱 커넥션에는 걸지 않는다.
 */
class FlywayLockTimeoutIntegrationTest extends IntegrationTestBase {

  private static final String TEST_SCHEMA = "wp2203_lock_test";

  @Autowired private Flyway flyway;
  @Autowired private DataSource dataSource;

  /** 자동 구성 Flyway 의 init-sql 에 lock_timeout 10초가 들어 있어야 한다. */
  @Test
  void flywayConfig_setsLockTimeout() {
    assertThat(flyway.getConfiguration().getInitSql()).contains("lock_timeout = '10s'");
  }

  /** 앱(app_tenant) 커넥션은 lock_timeout 이 기본값(0=무제한)이어야 한다 — 일반 요청 동작을 바꾸지 않는다. */
  @Test
  void appConnection_hasNoLockTimeout() throws Exception {
    try (Connection c = dataSource.getConnection();
        Statement st = c.createStatement();
        ResultSet rs = st.executeQuery("SHOW lock_timeout")) {
      assertThat(rs.next()).isTrue();
      assertThat(rs.getString(1)).isEqualTo("0");
    }
  }

  /**
   * 다른 트랜잭션이 테이블에 ACCESS SHARE 락을 쥔 동안 ALTER 마이그레이션(V2)이 무한 대기하지 않고 약 10초 뒤 실패해야 한다. 운영 스키마를 건드리지
   * 않게 격리 스키마·이력 테이블·전용 마이그레이션 위치를 쓰고, 끝에 스키마를 반드시 지운다.
   */
  @Test
  void migrationBlockedByLock_failsAfterAboutTenSeconds() throws Exception {
    // 운영 설정(init-sql 등)은 복사하고, 격리에 방해되는 baseline 설정만 명시적으로 끈다.
    Flyway isolated =
        Flyway.configure()
            .configuration(flyway.getConfiguration())
            .schemas(TEST_SCHEMA)
            .createSchemas(true)
            .defaultSchema(TEST_SCHEMA)
            .table("wp2203_history")
            .locations("classpath:db/wp2203-locktest")
            .baselineOnMigrate(false)
            .target("1")
            .load();
    // 락 커넥션은 Flyway DataSource(소유자 롤)에서 얻는다 — app_tenant 는 새 스키마 권한이 없을 수 있다.
    DataSource ownerDs = flyway.getConfiguration().getDataSource();
    try {
      isolated.migrate(); // V1 만 적용

      Flyway toV2 =
          Flyway.configure().configuration(isolated.getConfiguration()).target("latest").load();

      try (Connection locker = ownerDs.getConnection()) {
        locker.setAutoCommit(false);
        try (Statement st = locker.createStatement()) {
          st.execute("LOCK TABLE " + TEST_SCHEMA + ".wp2203_t IN ACCESS SHARE MODE");
        }
        long start = System.nanoTime();
        // lock_timeout 이 없으면 무한 대기하므로 30초 안에 끝나지 않으면 실패시킨다.
        assertTimeoutPreemptively(
            Duration.ofSeconds(30),
            () -> assertThatThrownBy(toV2::migrate).isInstanceOf(FlywayException.class));
        long elapsedSec = (System.nanoTime() - start) / 1_000_000_000L;
        assertThat(elapsedSec).isBetween(8L, 20L);
        locker.rollback();
      }
    } finally {
      try (Connection c = ownerDs.getConnection();
          Statement st = c.createStatement()) {
        st.execute("DROP SCHEMA IF EXISTS " + TEST_SCHEMA + " CASCADE");
      }
    }
  }
}
