package com.workplace.agentaccount.usage;

import static com.workplace.jooq.Tables.AGENT_ACCOUNT;
import static com.workplace.jooq.Tables.AGENT_ACCOUNT_USAGE_CHECK;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.authentication;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.agentaccount.dto.AgentAccountRequest;
import com.workplace.agentaccount.dto.AgentUsageReportRequest;
import com.workplace.agentaccount.service.AgentAccountBindingService;
import com.workplace.agentaccount.service.AgentAccountService;
import com.workplace.agentruntime.dto.CreateAgentLocationRequest;
import com.workplace.agentruntime.dto.PutAgentRuntimeSettingRequest;
import com.workplace.agentruntime.service.AgentLocationService;
import com.workplace.agentruntime.service.AgentRuntimeSettingService;
import com.workplace.auth.outbound.AiLimitWaitNoticeEvent;
import com.workplace.auth.service.AgentApiKeyService;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import com.workplace.support.WebSessionAuth;
import java.math.BigDecimal;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Map;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.http.MediaType;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.test.context.event.ApplicationEvents;
import org.springframework.test.context.event.RecordApplicationEvents;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * WP-3042 Pod 사용량 보고 API 통합 테스트 — Antigravity AI 의 Pod 가 `PUT /agent-runtime/me/usage` 로 올린 5시간·주간
 * 사용률이 묶인 Gemini 계정의 사용량으로 저장돼 계정 목록에 보이고, 옛 로그인(버전 불일치)·Gemini 가 아닌 계정의 보고는 저장 없이 204 로 무시되는지 본다.
 * Claude·GPT 계열(secondary) 값은 판정에 쓰이지 않고, 로그엔 키·본문이 남지 않는다. 로그인 값은 모두 가짜다.
 */
@Transactional
@RecordApplicationEvents
@ExtendWith(OutputCaptureExtension.class)
class AgentUsageReportApiTest extends IntegrationTestBase {

  private static final String URL = "/api/v1/agent-runtime/me/usage";
  private static final String GEMINI_JSON =
      "{\"token\":{\"access_token\":\"a\",\"refresh_token\":\"secret-refresh-usage\","
          + "\"expiry\":\"2026-12-16T05:00:00Z\"},\"auth_method\":\"oauth\",\"unified\":{\"x\":1}}";
  private static final String ANTHROPIC_TOKEN = "sk-ant-oat01-" + "R".repeat(40);

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired DSLContext dsl;
  @Autowired AgentAccountService accountService;
  @Autowired AgentAccountBindingService bindingService;
  @Autowired AgentLocationService locationService;
  @Autowired AgentRuntimeSettingService settingService;
  @Autowired AgentApiKeyService keyService;
  @Autowired ApplicationEvents events;
  @Autowired AgentUsageReportService usageReportService;

  private long admin;
  private long account;
  private long version;
  private long agent;
  private String key;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    admin = TestFixtures.activeMemberOfCurrentTenant(dsl, TestFixtures.createHuman(dsl));
    TestFixtures.grantRole(dsl, admin, "ADMIN");
    locationService.create(admin, new CreateAgentLocationRequest("L1", null, 5));
    account =
        accountService
            .register(admin, new AgentAccountRequest("gemini", null, null, null, GEMINI_JSON, null))
            .id();
    version = secretVersionOf(account);
    agent = agentBoundTo("antigravity", account);
    key = keyService.issueManaged(agent, 1L, null, null, "L1").plaintext();
  }

  private long secretVersionOf(long accountId) {
    return dsl.select(AGENT_ACCOUNT.SECRET_VERSION)
        .from(AGENT_ACCOUNT)
        .where(AGENT_ACCOUNT.ID.eq(accountId))
        .fetchOne(AGENT_ACCOUNT.SECRET_VERSION);
  }

  /** 템플릿을 정한 AI 를 만들어 계정에 묶는다. */
  private long agentBoundTo(String template, long accountId) {
    TenantContext.set(1L);
    long id = TestFixtures.activeMemberOfCurrentTenant(dsl, TestFixtures.createAgentNoToken(dsl));
    settingService.put(
        admin, id, new PutAgentRuntimeSettingRequest(template, null, Map.of(), null));
    bindingService.bind(admin, id, accountId);
    return id;
  }

  /** 5시간 창 하나만 담은 보고 본문. */
  private static String body(long loginVersion, String fiveHour) {
    return "{\"loginVersion\":" + loginVersion + ",\"fiveHour\":" + fiveHour + "}";
  }

  private static String window(String used, String resets, String secUsed) {
    StringBuilder sb = new StringBuilder("{\"usedPercent\":" + used);
    if (resets != null) sb.append(",\"resetsAt\":\"").append(resets).append('"');
    if (secUsed != null) sb.append(",\"secondaryUsedPercent\":").append(secUsed);
    return sb.append('}').toString();
  }

  private ResultActions report(String akKey, String body) throws Exception {
    useTenant(1L);
    ResultActions r =
        mvc.perform(
            put(URL)
                .header("Authorization", "Bearer " + akKey)
                .contentType(MediaType.APPLICATION_JSON)
                .content(body));
    useTenant(1L);
    return r;
  }

  private JsonNode usageOf(long accountId) throws Exception {
    TenantContext.set(1L);
    String list =
        mvc.perform(
                get("/api/v1/admin/agent-accounts")
                    .with(
                        authentication(
                            WebSessionAuth.of(
                                admin, List.of(new SimpleGrantedAuthority("user:write"))))))
            .andExpect(status().isOk())
            .andReturn()
            .getResponse()
            .getContentAsString();
    TenantContext.set(1L);
    for (JsonNode n : om.readTree(list)) {
      if (n.get("id").asLong() == accountId) return n.get("usage");
    }
    throw new AssertionError("목록에 계정이 없다: " + accountId);
  }

  private int windowRows() {
    return dsl.fetchCount(
        com.workplace.jooq.Tables.AGENT_ACCOUNT_USAGE,
        com.workplace.jooq.Tables.AGENT_ACCOUNT_USAGE.ACCOUNT_ID.eq(account));
  }

  @Test
  void report_savesGeminiWindows_andListShowsThem() throws Exception {
    Instant reset = Instant.now().plus(3, ChronoUnit.HOURS).truncatedTo(ChronoUnit.SECONDS);
    String b =
        "{\"loginVersion\":"
            + version
            + ",\"fiveHour\":"
            + window("78", reset.toString(), "12.5")
            + ",\"weekly\":"
            + window("4.1", null, null)
            + "}";

    report(key, b).andExpect(status().isNoContent());

    JsonNode u = usageOf(account);
    assertThat(u.get("status").asString()).isEqualTo("NEAR_LIMIT");
    assertThat(u.get("fiveHour").get("usedPercent").decimalValue())
        .isEqualByComparingTo(new BigDecimal("78.00"));
    assertThat(u.get("fiveHour").get("secondaryUsedPercent").decimalValue())
        .isEqualByComparingTo(new BigDecimal("12.5"));
    assertThat(Instant.parse(u.get("fiveHour").get("resetsAt").asString())).isEqualTo(reset);
    assertThat(u.get("weekly").get("usedPercent").decimalValue())
        .isEqualByComparingTo(new BigDecimal("4.10"));
    assertThat(u.get("checkedAt").isNull()).isFalse();
  }

  @Test
  void report_dropsWindowMissingFromLaterReport() throws Exception {
    // 5시간 창이 초기화 시각 없이 100% 로 보고된 뒤, 다음 보고에는 주간 창만 온다 — 빠진 5시간 창이 한도 도달로 남으면 안 된다.
    report(key, body(version, window("100", null, null))).andExpect(status().isNoContent());
    assertThat(usageOf(account).get("status").asString()).isEqualTo("LIMIT_REACHED");

    String weeklyOnly =
        "{\"loginVersion\":" + version + ",\"weekly\":" + window("20", null, null) + "}";
    report(key, weeklyOnly).andExpect(status().isNoContent());

    JsonNode u = usageOf(account);
    assertThat(u.get("fiveHour").isNull()).isTrue();
    assertThat(u.get("weekly").get("usedPercent").decimalValue())
        .isEqualByComparingTo(new BigDecimal("20.00"));
    assertThat(u.get("status").asString()).isNotEqualTo("LIMIT_REACHED");
    assertThat(windowRows()).isEqualTo(1);
  }

  /** 그 계정의 확인 기록 SUCCEEDED_AT. */
  private OffsetDateTime succeededAt() {
    return dsl.select(AGENT_ACCOUNT_USAGE_CHECK.SUCCEEDED_AT)
        .from(AGENT_ACCOUNT_USAGE_CHECK)
        .where(AGENT_ACCOUNT_USAGE_CHECK.ACCOUNT_ID.eq(account))
        .fetchOne(AGENT_ACCOUNT_USAGE_CHECK.SUCCEEDED_AT);
  }

  @Test
  void report_serviceWithoutWindows_keepsStoredWindows() throws Exception {
    // WP-3090: HTTP 검증(isAnyWindowPresent)을 거치지 않고 서비스를 직접 불러도, 창 없는 보고는 저장된 창과 확인 기록을 건드리지 않는다.
    String both =
        "{\"loginVersion\":"
            + version
            + ",\"fiveHour\":"
            + window("30", null, null)
            + ",\"weekly\":"
            + window("40", null, null)
            + "}";
    report(key, both).andExpect(status().isNoContent());
    assertThat(windowRows()).isEqualTo(2);

    // 테스트가 한 트랜잭션이라 DB now() 가 같다 — 확인 기록이 덮이면 드러나도록 옛 시각으로 고정해 둔다.
    OffsetDateTime fixed = OffsetDateTime.of(2020, 1, 1, 0, 0, 0, 0, ZoneOffset.UTC);
    dsl.update(AGENT_ACCOUNT_USAGE_CHECK)
        .set(AGENT_ACCOUNT_USAGE_CHECK.SUCCEEDED_AT, fixed)
        .where(AGENT_ACCOUNT_USAGE_CHECK.ACCOUNT_ID.eq(account))
        .execute();

    TenantContext.set(1L);
    usageReportService.report(agent, new AgentUsageReportRequest(version, null, null));

    assertThat(windowRows()).isEqualTo(2);
    JsonNode u = usageOf(account);
    assertThat(u.get("fiveHour").get("usedPercent").decimalValue())
        .isEqualByComparingTo(new BigDecimal("30.00"));
    assertThat(u.get("weekly").get("usedPercent").decimalValue())
        .isEqualByComparingTo(new BigDecimal("40.00"));
    assertThat(succeededAt().toInstant()).isEqualTo(fixed.toInstant());
  }

  @Test
  void report_staleLoginVersion_ignored204() throws Exception {
    report(key, body(version + 1000, window("50", null, null))).andExpect(status().isNoContent());

    assertThat(windowRows()).isZero();
    assertThat(usageOf(account).get("status").asString()).isEqualTo("UNKNOWN");
  }

  @Test
  void report_nonGeminiBoundAccount_ignored204() throws Exception {
    long claude =
        accountService
            .register(
                admin,
                new AgentAccountRequest("anthropic", ANTHROPIC_TOKEN, null, "구독", null, null))
            .id();
    long claudeAgent = agentBoundTo("claude-code", claude);
    String claudeKey = keyService.issueManaged(claudeAgent, 1L, null, null, "L1").plaintext();

    report(claudeKey, body(secretVersionOf(claude), window("50", null, null)))
        .andExpect(status().isNoContent());

    assertThat(usageOf(claude).get("status").asString()).isEqualTo("UNKNOWN");
    assertThat(usageOf(claude).get("fiveHour").isNull()).isTrue();
  }

  @Test
  void report_secondaryFull_doesNotReachLimit() throws Exception {
    Instant reset = Instant.now().plus(3, ChronoUnit.HOURS);

    report(key, body(version, window("10", reset.toString(), "100")))
        .andExpect(status().isNoContent());

    assertThat(usageOf(account).get("status").asString()).isEqualTo("OK");
    assertThat(events.stream(AiLimitWaitNoticeEvent.class).toList()).isEmpty();
  }

  @Test
  void report_geminiFull_limitReached() throws Exception {
    Instant reset = Instant.now().plus(3, ChronoUnit.HOURS);

    report(key, body(version, window("100", reset.toString(), null)))
        .andExpect(status().isNoContent());

    assertThat(usageOf(account).get("status").asString()).isEqualTo("LIMIT_REACHED");
    List<AiLimitWaitNoticeEvent> notices = events.stream(AiLimitWaitNoticeEvent.class).toList();
    assertThat(notices).hasSize(1);
    assertThat(notices.get(0).recipientIds()).contains(admin);
  }

  @Test
  void report_noResetTime_storesNullResetsAt() throws Exception {
    report(key, body(version, window("20", null, null))).andExpect(status().isNoContent());

    JsonNode w = usageOf(account).get("fiveHour");
    assertThat(w.get("usedPercent").decimalValue()).isEqualByComparingTo(new BigDecimal("20.00"));
    assertThat(w.get("resetsAt").isNull()).isTrue();
  }

  @Test
  void report_bothWindowsMissing_400() throws Exception {
    report(key, "{\"loginVersion\":" + version + "}").andExpect(status().isBadRequest());
    report(key, "{\"fiveHour\":" + window("10", null, null) + "}")
        .andExpect(status().isBadRequest());

    assertThat(windowRows()).isZero();
  }

  @Test
  void report_percentOutOfRange_400() throws Exception {
    report(key, body(version, window("100.5", null, null))).andExpect(status().isBadRequest());
    report(key, body(version, window("-1", null, null))).andExpect(status().isBadRequest());
    report(key, body(version, window("10", null, "101"))).andExpect(status().isBadRequest());
    report(key, body(version, "{\"resetsAt\":null}")).andExpect(status().isBadRequest());

    assertThat(windowRows()).isZero();
  }

  @Test
  void report_humanToken_403() throws Exception {
    TenantContext.set(1L);
    mvc.perform(
            put(URL)
                .contentType(MediaType.APPLICATION_JSON)
                .content(body(version, window("10", null, null)))
                .with(authentication(WebSessionAuth.of(admin, List.of()))))
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.errors.code").value("AGENT_ONLY"));
  }

  @Test
  void report_logsNoToken(CapturedOutput output) throws Exception {
    report(key, body(version, window("33.337", null, "44.441"))).andExpect(status().isNoContent());

    assertThat(output.getAll())
        .doesNotContain(key)
        .doesNotContain("33.337")
        .doesNotContain("44.441")
        .doesNotContain("secret-refresh-usage");
  }
}
