package com.workplace.agentaccount;

import static com.workplace.jooq.Tables.AGENT_ACCOUNT_MODEL_PROBE;
import static com.workplace.jooq.Tables.AGENT_RUNNER_TOKEN;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.authentication;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.agentaccount.dto.AgentAccountRequest;
import com.workplace.agentaccount.dto.AgentAccountUpdateRequest;
import com.workplace.agentaccount.probe.ModelProbeRow;
import com.workplace.agentaccount.probe.ModelProbeService;
import com.workplace.agentaccount.service.AgentAccountBindingService;
import com.workplace.agentaccount.service.AgentAccountService;
import com.workplace.agentruntime.dto.CreateAgentLocationRequest;
import com.workplace.agentruntime.dto.PutAgentRuntimeSettingRequest;
import com.workplace.agentruntime.service.AgentLocationService;
import com.workplace.agentruntime.service.AgentRuntimeSettingService;
import com.workplace.auth.service.AgentApiKeyService;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import com.workplace.support.WebSessionAuth;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Map;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.transaction.annotation.Transactional;

/**
 * WP-3014 관리자 모델 목록 응답·다시 받기·Pod 보고 반영 통합 테스트 — 묶인 gemini 계정의 받기 상태(PENDING/FAILED/READY)가 관리자 모델
 * 목록에 실리고, Pod 보고가 있으면 그것이 이기며(같은 계정의 다른 AI 도 같은 목록), 다시 받기는 PENDING 이면 409·묶인 gemini 가 없으면 400 이다.
 * 결과는 runner 계약( {@code PUT .../model-probes/{id}/result})으로 넣는다. 로그인 값은 모두 가짜다.
 */
@Transactional
class ModelProbeAdminApiTest extends IntegrationTestBase {

  private static final String RUNNER = "/api/v1/agent-runtime/runner";
  private static final String GEMINI_JSON =
      "{\"token\":{\"access_token\":\"a\",\"refresh_token\":\"secret-refresh-xyz\","
          + "\"expiry\":\"2026-12-16T05:00:00Z\"},\"auth_method\":\"oauth\",\"unified\":{\"x\":1}}";
  private static final String ANTHROPIC_TOKEN = "sk-ant-oat01-" + "P".repeat(40);
  private static final String OK_RESULT =
      "{\"ok\":true,\"models\":[{\"id\":\"gemini-x-high\",\"label\":\"Gem X\","
          + "\"efforts\":[\"LOW\",\"HIGH\"]},{\"id\":\"gemini-y\"}]}";

  @Autowired MockMvc mvc;
  @Autowired DSLContext dsl;
  @Autowired AgentLocationService locationService;
  @Autowired AgentAccountService accountService;
  @Autowired AgentAccountBindingService bindingService;
  @Autowired AgentRuntimeSettingService settingService;
  @Autowired AgentApiKeyService keyService;
  @Autowired ModelProbeService probes;

  private long admin;
  private String runnerToken;
  private long account;
  private long agentA;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    admin = TestFixtures.activeMemberOfCurrentTenant(dsl, TestFixtures.createHuman(dsl));
    TestFixtures.grantRole(dsl, admin, "ADMIN");
    var first = locationService.create(admin, new CreateAgentLocationRequest("L1", null, 5));
    runnerToken = first.plaintextToken();
    // 위치가 연결돼 있어야(토큰을 한 번 씀) 받기 행이 PENDING 으로 걸린다.
    connect(first.location().id());
    account =
        accountService
            .register(admin, new AgentAccountRequest("gemini", null, null, null, GEMINI_JSON, null))
            .id();
    agentA = newBoundAgent("antigravity", account);
  }

  private void connect(long locationId) {
    dsl.update(AGENT_RUNNER_TOKEN)
        .set(AGENT_RUNNER_TOKEN.LAST_USED_AT, OffsetDateTime.now())
        .where(AGENT_RUNNER_TOKEN.LOCATION_ID.eq(locationId))
        .execute();
  }

  /** 실행 설정을 두고(꺼진 AI) 계정에 묶은 AI 를 만든다. */
  private long newBoundAgent(String template, long accountId) {
    long id = TestFixtures.activeMemberOfCurrentTenant(dsl, TestFixtures.createAgentNoToken(dsl));
    settingService.put(
        admin, id, new PutAgentRuntimeSettingRequest(template, null, Map.of(), null));
    bindingService.bind(admin, id, accountId);
    return id;
  }

  private ModelProbeRow row() {
    return probes.findCurrent(account).orElseThrow();
  }

  private ResultActions adminGet(long agentId) throws Exception {
    useTenant(1L);
    return mvc.perform(
        get("/api/v1/admin/agents/" + agentId + "/models")
            .with(
                authentication(
                    WebSessionAuth.of(admin, List.of(new SimpleGrantedAuthority("user:write"))))));
  }

  private ResultActions adminRefresh(long agentId) throws Exception {
    useTenant(1L);
    return mvc.perform(
        post("/api/v1/admin/agents/" + agentId + "/models/refresh")
            .with(
                authentication(
                    WebSessionAuth.of(admin, List.of(new SimpleGrantedAuthority("user:write"))))));
  }

  /** runner 가 받기 결과를 보고한다 — 호출 전후로 GUC 를 테넌트 1 로 맞춘다. */
  private void runnerResult(String body) throws Exception {
    useTenant(1L);
    mvc.perform(
            put(RUNNER + "/model-probes/" + row().id() + "/result")
                .header("Authorization", "Bearer " + runnerToken)
                .contentType(MediaType.APPLICATION_JSON)
                .content(body))
        .andExpect(status().isNoContent());
    useTenant(1L);
  }

  /** Pod 가 AI 키로 모델 목록을 보고한다(loginVersion = 계정 secret_version). */
  private void podReport(long agentId, String modelsJson) throws Exception {
    String key = keyService.issueManaged(agentId, 1L, null, null, "L1").plaintext();
    long version = row().secretVersion();
    useTenant(1L);
    mvc.perform(
            put("/api/v1/agent-runtime/me/models")
                .header("Authorization", "Bearer " + key)
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"loginVersion\":" + version + ",\"models\":" + modelsJson + "}"))
        .andExpect(status().isNoContent());
    useTenant(1L);
  }

  /** 받는 중에는 빈 목록 + probe PENDING 이고, runner 가 성공을 보고하면 목록과 probe null 이 된다. */
  @Test
  void models_pending_thenReady() throws Exception {
    adminGet(agentA)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.provider").value("gemini"))
        .andExpect(jsonPath("$.models.length()").value(0))
        .andExpect(jsonPath("$.probe").value("PENDING"))
        .andExpect(jsonPath("$.canProbe").value(true));

    runnerResult(OK_RESULT);

    adminGet(agentA)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.models.length()").value(2))
        .andExpect(jsonPath("$.models[0].id").value("gemini-x-high"))
        .andExpect(jsonPath("$.models[0].label").value("Gem X"))
        .andExpect(jsonPath("$.models[0].efforts[1]").value("HIGH"))
        .andExpect(jsonPath("$.models[1].label").value("gemini-y"))
        .andExpect(jsonPath("$.probe").doesNotExist());
  }

  /** runner 가 실패를 보고하면 빈 목록 + probe FAILED. */
  @Test
  void models_failed_showsProbeFailed() throws Exception {
    runnerResult("{\"ok\":false,\"reason\":\"sign_in\"}");

    adminGet(agentA)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.models.length()").value(0))
        .andExpect(jsonPath("$.probe").value("FAILED"));
  }

  /** 5분 넘은 PENDING 은 읽을 때 FAILED 로 보인다(스케줄러 없이). */
  @Test
  void models_stalePending_showsFailed() throws Exception {
    dsl.update(AGENT_ACCOUNT_MODEL_PROBE)
        .set(AGENT_ACCOUNT_MODEL_PROBE.REQUESTED_AT, OffsetDateTime.now().minusMinutes(6))
        .execute();

    adminGet(agentA).andExpect(jsonPath("$.probe").value("FAILED"));
  }

  /** Pod 보고가 받기 목록을 이기고, 받기 행이 덮여 같은 계정의 다른 AI 도 그 목록을 본다. */
  @Test
  void podReport_wins_andSharesAcrossAgents() throws Exception {
    long agentB = newBoundAgent("antigravity", account);
    runnerResult("{\"ok\":true,\"models\":[{\"id\":\"x\",\"label\":\"X\"}]}");
    adminGet(agentA).andExpect(jsonPath("$.models[0].id").value("x"));

    podReport(agentA, "[{\"id\":\"y\",\"label\":\"Y\"}]");

    adminGet(agentA)
        .andExpect(jsonPath("$.models.length()").value(1))
        .andExpect(jsonPath("$.models[0].id").value("y"))
        .andExpect(jsonPath("$.probe").doesNotExist());
    adminGet(agentB)
        .andExpect(jsonPath("$.models.length()").value(1))
        .andExpect(jsonPath("$.models[0].id").value("y"))
        .andExpect(jsonPath("$.probe").doesNotExist());
    assertThat(row().status()).isEqualTo("READY");
  }

  /** 받기가 아직 PENDING 이어도 Pod 보고가 오면 받기 행이 READY 로 바뀐다. */
  @Test
  void podReport_whilePending_marksReady() throws Exception {
    podReport(agentA, "[{\"id\":\"y\"}]");

    assertThat(row().status()).isEqualTo("READY");
    assertThat(row().modelsJson()).contains("\"y\"");
  }

  /** 받는 중(유효 PENDING)에 다시 받기는 409 MODEL_PROBE_IN_PROGRESS 이고 행은 그대로다. */
  @Test
  void refresh_whilePending_409() throws Exception {
    long before = row().id();

    adminRefresh(agentA)
        .andExpect(status().isConflict())
        .andExpect(jsonPath("$.errors.code").value("MODEL_PROBE_IN_PROGRESS"));

    assertThat(row().id()).isEqualTo(before);
    assertThat(row().status()).isEqualTo("PENDING");
  }

  /** 실패한 뒤 다시 받기는 202 + probe PENDING 이고 행이 PENDING 으로 되돌아간다. */
  @Test
  void refresh_afterFailed_202_pending() throws Exception {
    runnerResult("{\"ok\":false,\"reason\":\"sign_in\"}");
    assertThat(row().status()).isEqualTo("FAILED");

    adminRefresh(agentA)
        .andExpect(status().isAccepted())
        .andExpect(jsonPath("$.provider").value("gemini"))
        .andExpect(jsonPath("$.models.length()").value(0))
        .andExpect(jsonPath("$.probe").value("PENDING"));

    ModelProbeRow r = row();
    assertThat(r.status()).isEqualTo("PENDING");
    assertThat(r.failReason()).isNull();
    assertThat(r.finishedAt()).isNull();
    assertThat(r.modelsJson()).isNull();
  }

  /**
   * 다시 받기는 받기 id 를 새로 뽑는다 — runner 리소스 이름(model-probe-&lt;id&gt;)이 옛 받기와 겹치지 않고, 옛 id 로 늦게 온 결과는 새
   * 요청에 올라가지 않는다(404).
   */
  @Test
  void refresh_assignsNewId_andRejectsOldIdResult() throws Exception {
    long oldId = row().id();
    runnerResult("{\"ok\":false,\"reason\":\"sign_in\"}");

    adminRefresh(agentA).andExpect(status().isAccepted());

    long newId = row().id();
    assertThat(newId).isNotEqualTo(oldId);
    useTenant(1L);
    mvc.perform(
            put(RUNNER + "/model-probes/" + oldId + "/result")
                .header("Authorization", "Bearer " + runnerToken)
                .contentType(MediaType.APPLICATION_JSON)
                .content(OK_RESULT))
        .andExpect(status().isNotFound());
    useTenant(1L);
    assertThat(row().status()).isEqualTo("PENDING");
    assertThat(row().modelsJson()).isNull();
  }

  /** 끝난(READY) 뒤 다시 받기도 목록을 비우고 PENDING 으로 되돌린다. */
  @Test
  void refresh_afterReady_clearsModels() throws Exception {
    runnerResult(OK_RESULT);

    adminRefresh(agentA).andExpect(status().isAccepted());

    assertThat(row().status()).isEqualTo("PENDING");
    assertThat(row().modelsJson()).isNull();
    adminGet(agentA)
        .andExpect(jsonPath("$.models.length()").value(0))
        .andExpect(jsonPath("$.probe").value("PENDING"));
  }

  /** 만료된 PENDING 은 실패로 보므로 다시 받기가 걸린다. */
  @Test
  void refresh_afterTimeout_202() throws Exception {
    dsl.update(AGENT_ACCOUNT_MODEL_PROBE)
        .set(AGENT_ACCOUNT_MODEL_PROBE.REQUESTED_AT, OffsetDateTime.now().minusMinutes(6))
        .execute();

    adminRefresh(agentA)
        .andExpect(status().isAccepted())
        .andExpect(jsonPath("$.probe").value("PENDING"));
  }

  /** 연결된 위치가 없으면 다시 받기는 바로 FAILED(no_location)이다. */
  @Test
  void refresh_withoutConnectedLocation_failedNoLocation() throws Exception {
    runnerResult("{\"ok\":false,\"reason\":\"x\"}");
    dsl.update(AGENT_RUNNER_TOKEN).setNull(AGENT_RUNNER_TOKEN.LAST_USED_AT).execute();

    adminRefresh(agentA)
        .andExpect(status().isAccepted())
        .andExpect(jsonPath("$.probe").value("FAILED"));

    assertThat(row().status()).isEqualTo("FAILED");
    assertThat(row().failReason()).isEqualTo("no_location");
  }

  /** gemini 가 아닌 계정이 묶인 AI·묶인 계정이 없는 AI 는 400 MODEL_PROBE_NOT_SUPPORTED. */
  @Test
  void refresh_nonGemini_400() throws Exception {
    long anthropic =
        accountService
            .register(
                admin,
                new AgentAccountRequest("anthropic", ANTHROPIC_TOKEN, null, "팀 구독", null, null))
            .id();
    long claudeAgent = newBoundAgent("claude-code", anthropic);
    long unbound =
        TestFixtures.activeMemberOfCurrentTenant(dsl, TestFixtures.createAgentNoToken(dsl));

    adminRefresh(claudeAgent)
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors.code").value("MODEL_PROBE_NOT_SUPPORTED"));
    adminRefresh(unbound)
        .andExpect(status().isBadRequest())
        .andExpect(jsonPath("$.errors.code").value("MODEL_PROBE_NOT_SUPPORTED"));
  }

  /** 라벨만 수정해도 secret_version 이 그대로라 READY 목록이 유지된다. */
  @Test
  void labelOnlyUpdate_keepsReady() throws Exception {
    runnerResult(OK_RESULT);

    accountService.update(
        admin, account, new AgentAccountUpdateRequest("이름만 변경", null, null, null, null));

    adminGet(agentA)
        .andExpect(jsonPath("$.models.length()").value(2))
        .andExpect(jsonPath("$.probe").doesNotExist());
    assertThat(row().status()).isEqualTo("READY");
  }
}
