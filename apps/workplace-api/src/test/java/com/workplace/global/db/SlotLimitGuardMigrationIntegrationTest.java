package com.workplace.global.db;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.workplace.support.IntegrationTestBase;
import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;
import javax.sql.DataSource;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.core.io.ClassPathResource;

/**
 * WP-2287 — V361(slot_limit 허용 범위 1~20)이 운영 DB 의 옛 제약 상태와 무관하게 통과하는지 검증한다.
 *
 * <p>실제 V361 과 beforeMigrate 가드 콜백을 classpath 에서 임시 폴더로 복사하고, 케이스별 V360 셋업으로 제약 상태(없음·이름대로 옛 제약·다른
 * 이름 옛 제약·이미 넓힘)를 만든 뒤 격리 스키마에서 Flyway 를 돌린다. 운영(public) 스키마는 건드리지 않는다.
 */
class SlotLimitGuardMigrationIntegrationTest extends IntegrationTestBase {

  static final String TEST_SCHEMA = "wp2287_guard_test";
  static final String HISTORY_TABLE = "wp2287_history";
  static final String NAMED = "agent_runtime_setting_slot_limit_check";

  private static final String BASE_TABLE =
      "CREATE TABLE agent_runtime_setting (id BIGINT PRIMARY KEY,"
          + " tenant_id BIGINT NOT NULL CHECK (tenant_id > 0), slot_limit SMALLINT NULL);\n";

  @Autowired private Flyway flyway;

  @TempDir Path dir;

  /** 테스트가 끝나면 격리 스키마를 반드시 지운다. */
  @AfterEach
  void dropSchema() throws Exception {
    try (Connection c = ownerDs().getConnection();
        Statement st = c.createStatement()) {
      st.execute("DROP SCHEMA IF EXISTS " + TEST_SCHEMA + " CASCADE");
    }
  }

  /** 제약이 아예 없는 DB(운영 추정 상태) — 가드가 이름대로의 제약을 만들어 V361 이 통과한다. */
  @Test
  void missingConstraint_migrates() throws Exception {
    assertMigratesToWidened("");
  }

  /** 이름대로의 옛 제약(IN (1,2,3,5)) — 원래 V361 이 기대한 상태. 가드는 손대지 않는다. */
  @Test
  void namedOldConstraint_migrates() throws Exception {
    assertMigratesToWidened(
        "ALTER TABLE agent_runtime_setting ADD CONSTRAINT "
            + NAMED
            + " CHECK (slot_limit IN (1,2,3,5));");
  }

  /** 이름이 다른 옛 제약(수동 조치) — 가드가 지우고 이름대로 만들어 옛 범위 제약이 남지 않는다. */
  @Test
  void differentlyNamedOldConstraint_migrates() throws Exception {
    assertMigratesToWidened(
        "ALTER TABLE agent_runtime_setting ADD CONSTRAINT slot_limit_manual_fix"
            + " CHECK (slot_limit IN (1,2,3,5));");
  }

  /** 이미 새 범위로 넓힌 제약 — 두 번 더해지지 않고 하나만 남는다. */
  @Test
  void alreadyWidened_migrates() throws Exception {
    assertMigratesToWidened(
        "ALTER TABLE agent_runtime_setting ADD CONSTRAINT "
            + NAMED
            + " CHECK (slot_limit BETWEEN 1 AND 20);");
  }

  /** 이름에 slot_limit 이 든 다른 컬럼의 체크는 가드가 지우지 않는다 — slot_limit 컬럼만 다루는 제약만 대상이다. */
  @Test
  void otherColumnCheck_isKept() throws Exception {
    writeLocation(
        dir,
        BASE_TABLE.replace(
            "slot_limit SMALLINT NULL);",
            "slot_limit SMALLINT NULL, max_slot_limit SMALLINT CHECK (max_slot_limit > 0));"));
    migrateWithSetupFirst(dir);

    assertThat(slotLimitChecks()).hasSize(1);
    assertThat(countChecks("position('max_slot_limit' in pg_get_constraintdef(oid)) > 0"))
        .isEqualTo(1);
  }

  /**
   * slot_limit 컬럼을 더하는 V315 이전 DB — 테이블은 있지만 컬럼이 없으면 가드는 아무 일도 하지 않는다(제약을 만들다 42703 으로 막히지 않는다).
   */
  @Test
  void beforeSlotLimitColumn_guardSkips() throws Exception {
    writeLocation(
        dir,
        "CREATE TABLE agent_runtime_setting (id BIGINT PRIMARY KEY,"
            + " tenant_id BIGINT NOT NULL CHECK (tenant_id > 0));\n");
    Flyway upTo360 = upToSetup(dir);
    upTo360.migrate();
    // 대기 마이그레이션이 없어도 beforeMigrate 콜백은 돈다 — 컬럼이 없는 테이블에서 오류 없이 지나가야 한다.
    upTo360.migrate();

    assertThat(countChecks("true")).isEqualTo(1); // tenant_id 체크만
  }

  /** V361 적용 뒤에는 콜백이 아무 것도 건드리지 않는다 — 수동으로 바꾼 제약이 다음 migrate 에서 그대로 남아야 한다. */
  @Test
  void afterV361Applied_guardDoesNothing() throws Exception {
    writeLocation(dir, BASE_TABLE);
    Flyway full = migrateWithSetupFirst(dir);

    try (Connection c = ownerDs().getConnection();
        Statement st = c.createStatement()) {
      st.execute("ALTER TABLE " + TEST_SCHEMA + ".agent_runtime_setting DROP CONSTRAINT " + NAMED);
      st.execute(
          "ALTER TABLE "
              + TEST_SCHEMA
              + ".agent_runtime_setting ADD CONSTRAINT slot_limit_other"
              + " CHECK (slot_limit IN (1,2))");
    }

    // 대기 마이그레이션은 없지만 beforeMigrate 콜백은 다시 돈다.
    full.migrate();

    List<String> checks = slotLimitChecks();
    assertThat(checks).hasSize(1);
    assertThat(checks.get(0)).startsWith("slot_limit_other:");
  }

  /** 셋업 SQL 로 상태를 만들고 migrate 한 뒤, 최종 제약·삽입 동작·다른 제약·public 불변을 확인한다. */
  private void assertMigratesToWidened(String stateSql) throws Exception {
    List<String> publicBefore = publicChecks();
    writeLocation(dir, BASE_TABLE + stateSql);

    migrateWithSetupFirst(dir);

    List<String> checks = slotLimitChecks();
    assertThat(checks).hasSize(1);
    assertThat(checks.get(0)).startsWith(NAMED + ":").contains(">= 1").contains("<= 20");

    try (Connection c = ownerDs().getConnection();
        Statement st = c.createStatement()) {
      st.execute("INSERT INTO " + TEST_SCHEMA + ".agent_runtime_setting VALUES (1, 1, 10)");
      assertThatThrownBy(
              () ->
                  st.execute(
                      "INSERT INTO " + TEST_SCHEMA + ".agent_runtime_setting VALUES (2, 1, 21)"))
          .isInstanceOf(java.sql.SQLException.class);
    }
    // slot_limit 이 아닌 tenant_id 체크 제약은 남아 있어야 한다.
    assertThat(countChecks("position('tenant_id' in pg_get_constraintdef(oid)) > 0")).isEqualTo(1);
    assertThat(publicChecks()).isEqualTo(publicBefore);
  }

  /** 셋업(V360)까지만 적용하는 격리 Flyway. */
  private Flyway upToSetup(Path location) {
    return Flyway.configure()
        .configuration(isolatedFlyway(location).getConfiguration())
        .target("360")
        .load();
  }

  /**
   * 운영처럼 테이블·옛 제약이 이미 있는 상태에서 V361 이 대기하도록 V360(셋업)을 먼저 적용한 뒤 끝까지 migrate 한다. (beforeMigrate 콜백은 첫
   * 실행에서 테이블이 아직 없어 아무 일도 하지 않는다.) 다시 migrate 할 수 있게 격리 Flyway 를 돌려준다.
   */
  private Flyway migrateWithSetupFirst(Path location) {
    upToSetup(location).migrate();
    Flyway full = isolatedFlyway(location);
    full.migrate();
    return full;
  }

  /** 격리 스키마 agent_runtime_setting 의 체크 제약 중 조건(SQL 식)에 맞는 개수. */
  private int countChecks(String predicate) throws Exception {
    try (Connection c = ownerDs().getConnection();
        Statement st = c.createStatement();
        ResultSet rs =
            st.executeQuery(
                "SELECT count(*) FROM pg_constraint WHERE contype = 'c' AND conrelid = '"
                    + TEST_SCHEMA
                    + ".agent_runtime_setting'::regclass AND "
                    + predicate)) {
      rs.next();
      return rs.getInt(1);
    }
  }

  /** 격리 스키마·이력 테이블·임시 위치를 쓰는 Flyway. 운영 설정(init-sql 등)은 복사한다. */
  Flyway isolatedFlyway(Path location) {
    return Flyway.configure()
        .configuration(flyway.getConfiguration())
        .schemas(TEST_SCHEMA)
        .createSchemas(true)
        .defaultSchema(TEST_SCHEMA)
        .table(HISTORY_TABLE)
        .locations("filesystem:" + location)
        .baselineOnMigrate(false)
        .load();
  }

  /** 위치 폴더에 케이스별 V360 셋업을 쓰고 실제 V361·콜백을 classpath 에서 복사한다. */
  void writeLocation(Path location, String v360SetupSql) throws Exception {
    Files.writeString(location.resolve("V360__setup.sql"), v360SetupSql);
    for (String name :
        List.of(
            "V361__agent_runtime_setting_slot_limit_range.sql",
            "beforeMigrate__wp2287_slot_limit_guard.sql")) {
      try (InputStream in = new ClassPathResource("db/migration/" + name).getInputStream()) {
        Files.copy(in, location.resolve(name), StandardCopyOption.REPLACE_EXISTING);
      }
    }
  }

  /** 격리 스키마 agent_runtime_setting 의 slot_limit 컬럼만 다루는 체크 제약을 "이름: 정의" 로 돌려준다. */
  List<String> slotLimitChecks() throws Exception {
    return checks(TEST_SCHEMA);
  }

  /** public 스키마의 slot_limit 체크 제약 — 격리 스키마 시험이 실제 스키마를 건드리지 않았는지 앞뒤로 비교하려고 읽는다. */
  private List<String> publicChecks() throws Exception {
    return checks("public");
  }

  /**
   * 그 스키마 agent_runtime_setting 에서 slot_limit 한 컬럼만 다루는 체크 제약을 이름순 "이름: 정의" 로 읽는다 — 가드와 같은 conkey
   * 기준으로 고른다.
   */
  private List<String> checks(String schema) throws Exception {
    List<String> out = new ArrayList<>();
    try (Connection c = ownerDs().getConnection();
        Statement st = c.createStatement();
        ResultSet rs =
            st.executeQuery(
                "SELECT conname || ': ' || pg_get_constraintdef(oid) FROM pg_constraint"
                    + " WHERE contype = 'c' AND conrelid = '"
                    + schema
                    + ".agent_runtime_setting'::regclass"
                    + " AND conkey = ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid = conrelid"
                    + " AND attname = 'slot_limit')] ORDER BY conname")) {
      while (rs.next()) {
        out.add(rs.getString(1));
      }
    }
    return out;
  }

  /** 테스트 Flyway 의 데이터소스(스키마 소유자 권한) — 제약을 바꾸고 카탈로그를 읽는 데 쓴다. */
  private DataSource ownerDs() {
    return flyway.getConfiguration().getDataSource();
  }
}
