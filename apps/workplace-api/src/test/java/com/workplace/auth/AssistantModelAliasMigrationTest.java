package com.workplace.auth;

import static com.workplace.jooq.Tables.TENANT;
import static com.workplace.jooq.Tables.USER;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.support.IntegrationTestBase;
import com.workplace.user.dto.UserKind;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.Map;
import org.jooq.DSLContext;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.core.io.ClassPathResource;
import org.springframework.transaction.annotation.Transactional;

/**
 * WP-3207 V419 — 저장된 비서 모델(model·suggestion_model)을 별칭 sonnet·opus 로 바꾸는 이관. Flyway 는 이미 돌았으므로
 * 마이그레이션 파일을 시드 위에 다시 돌려 본다(PersonalAssistantKeyRevokeMigrationTest 와 같은 방식 — 다른 번호 마이그레이션에 기대지
 * 않는다). assistant_config 는 테넌트 RLS 라 테넌트마다 GUC 를 바꿔 시드·실행·확인한다. @Transactional 롤백으로 흔적이 남지 않는다.
 */
@Transactional
class AssistantModelAliasMigrationTest extends IntegrationTestBase {

  @Autowired private DSLContext dsl;

  /** 바뀌어야 하는 값 → 기대값, 그대로여야 하는 값 → 자기 자신(null 포함). */
  private static final Map<String, String> CASES = new LinkedHashMap<>();

  static {
    CASES.put("claude-sonnet-5-5", "sonnet");
    CASES.put("claude-sonnet-4-5-20250929", "sonnet");
    CASES.put("claude-sonnet-5", "sonnet");
    CASES.put("claude-opus-5-5", "opus");
    CASES.put("claude-opus-4-1", "opus");
    CASES.put("claude-haiku-5-5", "claude-haiku-5-5");
    CASES.put("claude-fable-5-1", "claude-fable-5-1");
    CASES.put("openai/claude-sonnet-5-5", "openai/claude-sonnet-5-5");
    CASES.put("claude-opus-5-5[1m]", "claude-opus-5-5[1m]");
    CASES.put("claude-sonnet-5-5-low", "claude-sonnet-5-5-low");
    CASES.put("NULL", null);
  }

  private void setGuc(long tenantId) {
    dsl.execute("SELECT set_config('app.tenant_id', '" + tenantId + "', true)");
  }

  /** 파일을 JDBC 로 그대로 실행한다 — jOOQ 평문 SQL 의 바인드 해석을 거치지 않게. 테스트 트랜잭션의 같은 커넥션. */
  private void runMigration() throws IOException {
    String sql =
        new ClassPathResource("db/migration/V419__assistant_model_alias.sql")
            .getContentAsString(StandardCharsets.UTF_8);
    dsl.connection(
        c -> {
          try (var st = c.createStatement()) {
            st.execute(sql);
          }
        });
  }

  private long insertTenant() {
    return dsl.insertInto(TENANT)
        .set(TENANT.SLUG, "alias-" + System.nanoTime())
        .set(TENANT.NAME, "ALIAS")
        .set(TENANT.STATUS, "ACTIVE")
        .returning(TENANT.ID)
        .fetchOne()
        .getId();
  }

  /** 케이스마다 AGENT 한 명과 assistant_config 한 행(model·suggestion_model 같은 값)을 현재 GUC 테넌트로 시드한다. */
  private Map<String, Long> seed(String tag) {
    Map<String, Long> ids = new LinkedHashMap<>();
    int i = 0;
    for (String value : CASES.keySet()) {
      String uname = "alias-" + tag + "-" + (i++) + "-" + System.nanoTime();
      long id =
          dsl.insertInto(USER)
              .set(USER.USERNAME, uname)
              .set(USER.NAME, uname)
              .setNull(USER.PASSWORD)
              .setNull(USER.EMAIL)
              .set(USER.KIND, UserKind.AGENT)
              .returning(USER.ID)
              .fetchOne()
              .getId();
      String v = "NULL".equals(value) ? null : value;
      dsl.execute(
          "INSERT INTO assistant_config (agent_user_id, model, suggestion_model) VALUES (?, ?, ?)",
          id,
          v,
          v);
      ids.put(value, id);
    }
    return ids;
  }

  private void assertConverted(Map<String, Long> ids) {
    ids.forEach(
        (value, id) -> {
          var rec =
              dsl.fetchOne(
                  "SELECT model, suggestion_model FROM assistant_config WHERE agent_user_id = ?",
                  id);
          String expected = CASES.get(value);
          assertThat(rec.get("model", String.class)).as("model " + value).isEqualTo(expected);
          assertThat(rec.get("suggestion_model", String.class))
              .as("suggestion_model " + value)
              .isEqualTo(expected);
        });
  }

  /** 두 테넌트 모두 sonnet·opus 계열 정식 id 만 별칭으로 바뀌고, 그 밖의 값(haiku·fable·접두·변형·NULL)은 그대로다. */
  @Test
  void converts_only_sonnet_and_opus_ids_in_every_tenant() throws IOException {
    long t2 = insertTenant();
    setGuc(1L);
    Map<String, Long> first = seed("t1");
    setGuc(t2);
    Map<String, Long> second = seed("t2");

    setGuc(1L);
    runMigration();
    assertConverted(first);
    setGuc(t2);
    runMigration();
    assertConverted(second);
  }

  /** 별칭 전환 대상 값을 가진 AGENT 한 명과 assistant_config 행을 시드하고 id 를 돌려준다. */
  private long seedAgent(String tag, String model) {
    String uname = "alias-" + tag + "-" + System.nanoTime();
    long id =
        dsl.insertInto(USER)
            .set(USER.USERNAME, uname)
            .set(USER.NAME, uname)
            .setNull(USER.PASSWORD)
            .setNull(USER.EMAIL)
            .set(USER.KIND, UserKind.AGENT)
            .returning(USER.ID)
            .fetchOne()
            .getId();
    dsl.execute(
        "INSERT INTO assistant_config (agent_user_id, model, suggestion_model) VALUES (?, ?, ?)",
        id,
        model,
        model);
    return id;
  }

  private void seedCredential(long agentId, String provider, boolean revoked) {
    dsl.execute(
        "INSERT INTO ai_agent_credential (user_id, encrypted_token, created_by, provider, revoked_at)"
            + " VALUES (?, 'dummy', ?, ?, CASE WHEN ? THEN now() ELSE NULL END)",
        agentId,
        agentId,
        provider,
        revoked);
  }

  private void seedBinding(long agentId, String provider, boolean revoked) {
    long accountId =
        dsl.fetchOne(
                "INSERT INTO agent_account (provider, label, encrypted_secret, revoked_at)"
                    + " VALUES (?, 'acc', 'dummy', CASE WHEN ? THEN now() ELSE NULL END) RETURNING id",
                provider,
                revoked)
            .get(0, Long.class);
    dsl.execute(
        "INSERT INTO agent_account_binding (agent_user_id, account_id) VALUES (?, ?)",
        agentId,
        accountId);
  }

  private String modelOf(long agentId) {
    return dsl.fetchOne("SELECT model FROM assistant_config WHERE agent_user_id = ?", agentId)
        .get("model", String.class);
  }

  /** 다른 provider 연결·계정 묶음의 에이전트는 그대로 두고, anthropic·폐기된 연결·연결 없음은 전환한다. */
  @Test
  void leaves_non_anthropic_connections_untouched() throws IOException {
    setGuc(1L);
    long genia = seedAgent("genia", "claude-sonnet-5-5");
    seedCredential(genia, "genia", false);
    long bound = seedAgent("bound", "claude-opus-5-5");
    seedBinding(bound, "genia", false);
    long anthropic = seedAgent("anthropic", "claude-sonnet-5-5");
    seedCredential(anthropic, "anthropic", false);
    long revoked = seedAgent("revoked", "claude-sonnet-5-5");
    seedCredential(revoked, "genia", true);
    long boundAnthropic = seedAgent("bound-anthropic", "claude-opus-5-5");
    seedBinding(boundAnthropic, "anthropic", false);
    // 옛 genia 연결이 남아 있어도 살아 있는 anthropic 계정 묶음이 우선한다(resolveAgentModels) — 전환 대상.
    long boundOverLegacy = seedAgent("bound-over-legacy", "claude-opus-5-5");
    seedCredential(boundOverLegacy, "genia", false);
    seedBinding(boundOverLegacy, "anthropic", false);

    runMigration();

    assertThat(modelOf(genia)).isEqualTo("claude-sonnet-5-5");
    assertThat(modelOf(bound)).isEqualTo("claude-opus-5-5");
    assertThat(modelOf(anthropic)).isEqualTo("sonnet");
    assertThat(modelOf(revoked)).isEqualTo("sonnet");
    assertThat(modelOf(boundAnthropic)).isEqualTo("opus");
    assertThat(modelOf(boundOverLegacy)).isEqualTo("opus");
  }
}
