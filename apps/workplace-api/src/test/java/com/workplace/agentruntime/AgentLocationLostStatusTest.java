package com.workplace.agentruntime;

import static com.workplace.jooq.Tables.AGENT_RUNNER_TOKEN;
import static com.workplace.jooq.Tables.AGENT_RUNTIME_SETTING;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.authentication;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.agentruntime.dto.CreateAgentLocationRequest;
import com.workplace.agentruntime.service.AgentLocationService;
import com.workplace.agentruntime.service.AgentRuntimeSettingService;
import com.workplace.agentruntime.service.AgentRuntimeStatusResolver;
import com.workplace.global.ai.AgentRuntimeSummaries;
import com.workplace.global.ai.AgentRuntimeSummary;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import com.workplace.support.WebSessionAuth;
import java.time.OffsetDateTime;
import java.util.List;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * WP-3056 끊긴 실행 위치에서 끈 AI — 위치 토큰을 10분 넘게 쓰지 않은 위치에서 꺼진(STOP) AI 가 「종료 중」에 영영 머물지 않고
 * OFF_UNCONFIRMED 로 읽히는지, 그때 쥔 작업 표시(상세·목록·AI 요약)만 비워지고 DB 칸은 그대로인지 검증한다. 상태는 읽을 때만 계산한다.
 */
@Transactional
class AgentLocationLostStatusTest extends IntegrationTestBase {

  private static final String RUNNER = "/api/v1/agent-runtime/runner";

  @Autowired MockMvc mvc;
  @Autowired DSLContext dsl;
  @Autowired ObjectMapper om;
  @Autowired AgentLocationService locationService;
  @Autowired AgentRuntimeSettingService settingService;
  @Autowired AgentRuntimeSummaries summaries;

  private long admin;
  private AgentRuntimeTestFixtures fx;

  /** 기본 위치(첫 위치) — 지정하지 않은 AI 가 쓴다. */
  private long l1;

  private String t1;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    admin = TestFixtures.activeMemberOfCurrentTenant(dsl, TestFixtures.createHuman(dsl));
    TestFixtures.grantRole(dsl, admin, "ADMIN");
    fx = new AgentRuntimeTestFixtures(dsl, om, settingService, admin);
    var first = locationService.create(admin, new CreateAgentLocationRequest("L1", null, 5));
    l1 = first.location().id();
    t1 = first.plaintextToken();
  }

  private ResultActions admin(MockHttpServletRequestBuilder b) throws Exception {
    TenantContext.set(1L);
    ResultActions r =
        mvc.perform(
            b.with(
                authentication(
                    WebSessionAuth.of(admin, List.of(new SimpleGrantedAuthority("user:write"))))));
    TenantContext.set(1L);
    return r;
  }

  /** 그 위치 토큰을 마지막으로 쓴 시각을 직접 쓴다 — null 이면 한 번도 쓰지 않은 토큰. */
  private void lastUsed(long location, OffsetDateTime at) {
    dsl.update(AGENT_RUNNER_TOKEN)
        .set(AGENT_RUNNER_TOKEN.LAST_USED_AT, at)
        .where(AGENT_RUNNER_TOKEN.LOCATION_ID.eq(location))
        .execute();
  }

  /** 끈(STOP) AI — phase 와 쥔 작업(WORKING·WP-1)을 직접 시드한다. */
  private long stoppedAgent(Long location, String phase) {
    long agent = fx.runningAgent(location);
    dsl.update(AGENT_RUNTIME_SETTING)
        .set(AGENT_RUNTIME_SETTING.DESIRED, "STOP")
        .set(AGENT_RUNTIME_SETTING.PHASE, phase)
        .set(AGENT_RUNTIME_SETTING.AGENT_STATE, "WORKING")
        .set(AGENT_RUNTIME_SETTING.AGENT_ISSUE_KEY, "WP-1")
        .set(AGENT_RUNTIME_SETTING.AGENT_ISSUE_KEYS, new String[] {"WP-1"})
        .set(AGENT_RUNTIME_SETTING.AGENT_NEXT_CHECK_AT, OffsetDateTime.now().plusMinutes(5))
        .where(AGENT_RUNTIME_SETTING.AGENT_USER_ID.eq(agent))
        .execute();
    return agent;
  }

  private JsonNode detail(long agent) throws Exception {
    return fx.json(
        admin(get("/api/v1/admin/agents/" + agent + "/runtime-setting"))
            .andExpect(status().isOk()));
  }

  private JsonNode listed(long agent) throws Exception {
    JsonNode list =
        fx.json(admin(get("/api/v1/admin/agent-runtime-summaries")).andExpect(status().isOk()));
    for (JsonNode n : list) if (n.get("agentUserId").asLong() == agent) return n;
    throw new AssertionError("요약 목록에 AI " + agent + " 가 없다");
  }

  /** 상세·목록 두 곳의 상태가 같은 값인지 보고 그 값을 돌려준다. */
  private String statusOf(long agent) throws Exception {
    String d = detail(agent).get("status").asString();
    String l = listed(agent).get("status").asString();
    assertThat(l).isEqualTo(d);
    return d;
  }

  /** 끊긴 위치(11분 전)에서 끈 AI 는 상세·목록 모두 OFF_UNCONFIRMED 이고 목록 사유가 끊김 문구다. */
  @Test
  void lostOverTenMinutesIsOffUnconfirmed() throws Exception {
    long agent = stoppedAgent(l1, "RUNNING");
    lastUsed(l1, OffsetDateTime.now().minusMinutes(11));

    JsonNode detail = detail(agent);
    assertThat(detail.get("status").asString()).isEqualTo("OFF_UNCONFIRMED");
    JsonNode row = listed(agent);
    assertThat(row.get("status").asString()).isEqualTo("OFF_UNCONFIRMED");
    assertThat(row.get("message").asString())
        .isEqualTo(AgentRuntimeStatusResolver.LOCATION_LOST_REASON);
  }

  /** 3분 전까지 연결됐던 위치는 아직 끊김이 아니다 — 「종료 중」 그대로. */
  @Test
  void lostUnderTenMinutesStaysStopping() throws Exception {
    long agent = stoppedAgent(l1, "RUNNING");
    lastUsed(l1, OffsetDateTime.now().minusMinutes(3));

    assertThat(statusOf(agent)).isEqualTo("STOPPING");
  }

  /** 이미 멈췄다고 보고된 AI(phase STOPPED·phase 없음)는 위치가 끊겨도 OFF. */
  @Test
  void stoppedPhaseIsOff() throws Exception {
    lastUsed(l1, OffsetDateTime.now().minusMinutes(11));
    long stopped = stoppedAgent(l1, "STOPPED");
    long never = stoppedAgent(l1, null);

    assertThat(statusOf(stopped)).isEqualTo("OFF");
    assertThat(statusOf(never)).isEqualTo("OFF");
  }

  /** 켜 둔(RUN) AI 는 위치가 끊겨도 상태·쥔 작업이 그대로다. */
  @Test
  void runningAgentOnLostLocationUnchanged() throws Exception {
    long agent = fx.runningAgent(l1);
    dsl.update(AGENT_RUNTIME_SETTING)
        .set(AGENT_RUNTIME_SETTING.PHASE, "RUNNING")
        .set(AGENT_RUNTIME_SETTING.OBSERVED_GENERATION, AGENT_RUNTIME_SETTING.GENERATION)
        .set(AGENT_RUNTIME_SETTING.AGENT_STATE, "WORKING")
        .set(AGENT_RUNTIME_SETTING.AGENT_ISSUE_KEY, "WP-1")
        .set(AGENT_RUNTIME_SETTING.AGENT_ISSUE_KEYS, new String[] {"WP-1"})
        .where(AGENT_RUNTIME_SETTING.AGENT_USER_ID.eq(agent))
        .execute();
    lastUsed(l1, OffsetDateTime.now().minusMinutes(11));

    assertThat(statusOf(agent)).isEqualTo("RUNNING");
    assertThat(detail(agent).get("observed").get("agentState").asString()).isEqualTo("WORKING");
    assertThat(detail(agent).get("observed").get("agentIssueKeys").get(0).asString())
        .isEqualTo("WP-1");
    JsonNode row = listed(agent);
    assertThat(row.get("agentState").asString()).isEqualTo("WORKING");
    assertThat(row.get("agentIssueKeys").get(0).asString()).isEqualTo("WP-1");
    assertThat(summaries.summariesOf(List.of(agent)).get(agent).issueKeys())
        .containsExactly("WP-1");
  }

  /** 토큰을 한 번도 쓰지 않은 위치(last_used_at null)는 끊김이 아니라 아직 연결 전이다. */
  @Test
  void neverUsedTokenStaysStopping() throws Exception {
    long agent = stoppedAgent(l1, "RUNNING");
    lastUsed(l1, null);

    assertThat(statusOf(agent)).isEqualTo("STOPPING");
  }

  /** 위치를 지정하지 않은 AI 는 기본 위치의 연결로 판정한다. */
  @Test
  void defaultLocationLostCounts() throws Exception {
    long agent = stoppedAgent(null, "RUNNING");
    lastUsed(l1, OffsetDateTime.now().minusMinutes(11));

    assertThat(statusOf(agent)).isEqualTo("OFF_UNCONFIRMED");
  }

  /** 다른 위치가 끊겼어도 자기 위치가 연결돼 있으면 영향 없다. */
  @Test
  void otherLocationLostDoesNotAffect() throws Exception {
    long l2 =
        locationService
            .create(admin, new CreateAgentLocationRequest("L2", null, 5))
            .location()
            .id();
    long agent = stoppedAgent(l2, "RUNNING");
    lastUsed(l2, OffsetDateTime.now().minusMinutes(1));
    lastUsed(l1, OffsetDateTime.now().minusMinutes(30));

    assertThat(statusOf(agent)).isEqualTo("STOPPING");
  }

  /** OFF_UNCONFIRMED 면 응답의 쥔 작업 표시를 비우지만 DB 칸은 그대로다 — 읽기 판정만 바꾼다. */
  @Test
  void offUnconfirmedHidesHeldWork() throws Exception {
    long agent = stoppedAgent(l1, "RUNNING");
    lastUsed(l1, OffsetDateTime.now().minusMinutes(11));

    JsonNode row = listed(agent);
    assertThat(row.get("status").asString()).isEqualTo("OFF_UNCONFIRMED");
    assertThat(row.get("agentState").isNull()).isTrue();
    assertThat(row.get("agentIssueKey").isNull()).isTrue();
    assertThat(row.get("agentNextCheckAt").isNull()).isTrue();
    assertThat(row.get("agentIssueKeys").size()).isZero();

    JsonNode observed = detail(agent).get("observed");
    assertThat(observed.get("agentState").isNull()).isTrue();
    assertThat(observed.get("agentIssueKey").isNull()).isTrue();
    assertThat(observed.get("agentNextCheckAt").isNull()).isTrue();
    assertThat(observed.get("agentIssueKeys").size()).isZero();

    AgentRuntimeSummary summary = summaries.summariesOf(List.of(agent)).get(agent);
    assertThat(summary.issueKeys()).isEmpty();

    var stored =
        dsl.select(
                AGENT_RUNTIME_SETTING.AGENT_STATE,
                AGENT_RUNTIME_SETTING.AGENT_ISSUE_KEY,
                AGENT_RUNTIME_SETTING.AGENT_ISSUE_KEYS,
                AGENT_RUNTIME_SETTING.AGENT_NEXT_CHECK_AT)
            .from(AGENT_RUNTIME_SETTING)
            .where(AGENT_RUNTIME_SETTING.AGENT_USER_ID.eq(agent))
            .fetchOne();
    assertThat(stored.value1()).isEqualTo("WORKING");
    assertThat(stored.value2()).isEqualTo("WP-1");
    assertThat(stored.value3()).containsExactly("WP-1");
    assertThat(stored.value4()).isNotNull();
  }

  /** 끊긴 위치가 다시 붙어 STOPPED 를 보고하면 OFF 로 바뀐다(phase 가 OFF 를 정한다). */
  @Test
  void reconnectAndStoppedReportIsOff() throws Exception {
    long agent = stoppedAgent(l1, "RUNNING");
    lastUsed(l1, OffsetDateTime.now().minusMinutes(11));
    assertThat(statusOf(agent)).isEqualTo("OFF_UNCONFIRMED");
    long generation = fx.generationOf(agent);

    useTenant(1L);
    mvc.perform(
            post(RUNNER + "/observed")
                .header("Authorization", "Bearer " + t1)
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    "{\"agents\":[{\"agentUserId\":"
                        + agent
                        + ",\"observedGeneration\":"
                        + generation
                        + ",\"phase\":\"STOPPED\"}]}"))
        .andExpect(status().isOk());
    useTenant(1L);

    assertThat(statusOf(agent)).isEqualTo("OFF");
  }
}
