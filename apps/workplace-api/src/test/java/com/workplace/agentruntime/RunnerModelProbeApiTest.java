package com.workplace.agentruntime;

import static com.workplace.jooq.Tables.AGENT_ACCOUNT_MODEL_PROBE;
import static com.workplace.jooq.Tables.AGENT_RUNNER_TOKEN;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.agentaccount.dto.AgentAccountRequest;
import com.workplace.agentaccount.probe.ModelProbeRow;
import com.workplace.agentaccount.probe.ModelProbeService;
import com.workplace.agentaccount.service.AgentAccountService;
import com.workplace.agentruntime.dto.CreateAgentLocationRequest;
import com.workplace.agentruntime.service.AgentLocationService;
import com.workplace.agentruntime.service.AgentTemplateRegistry;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.time.OffsetDateTime;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Transactional;

/**
 * WP-3014 runner 모델 목록 받기 계약 통합 테스트 — desired 의 modelProbes(이 위치의 유효 PENDING 만, 이미지는 antigravity
 * 템플릿), 원문 받기(캐시 금지·다른 위치/끝난 행은 404), 결과 보고(READY/FAILED·늦은 결과 무시·다른 위치 404)·원문이 로그에 남지 않음. 로그인 값은
 * 모두 가짜다.
 */
@Transactional
@ExtendWith(OutputCaptureExtension.class)
class RunnerModelProbeApiTest extends IntegrationTestBase {

  private static final String BASE = "/api/v1/agent-runtime/runner";
  private static final String GEMINI_JSON =
      "{\"token\":{\"access_token\":\"a\",\"refresh_token\":\"secret-refresh-xyz\","
          + "\"expiry\":\"2026-12-16T05:00:00Z\"},\"auth_method\":\"oauth\",\"unified\":{\"x\":1}}";

  @Autowired MockMvc mvc;
  @Autowired DSLContext dsl;
  @Autowired AgentLocationService locationService;
  @Autowired AgentAccountService accountService;
  @Autowired ModelProbeService probes;
  @Autowired AgentTemplateRegistry registry;

  private long admin;
  private long l1;
  private String t1;
  private long l2;
  private long account;
  private long probeId;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    admin = TestFixtures.activeMemberOfCurrentTenant(dsl, TestFixtures.createHuman(dsl));
    TestFixtures.grantRole(dsl, admin, "ADMIN");
    var first = locationService.create(admin, new CreateAgentLocationRequest("L1", null, 5));
    l1 = first.location().id();
    t1 = first.plaintextToken();
    l2 =
        locationService
            .create(admin, new CreateAgentLocationRequest("L2", null, 5))
            .location()
            .id();
    // 위치가 연결돼 있어야(토큰을 한 번 씀) 받기 행이 PENDING 으로 걸린다.
    dsl.update(AGENT_RUNNER_TOKEN)
        .set(AGENT_RUNNER_TOKEN.LAST_USED_AT, OffsetDateTime.now())
        .where(AGENT_RUNNER_TOKEN.LOCATION_ID.eq(l1))
        .execute();
    account =
        accountService
            .register(admin, new AgentAccountRequest("gemini", null, null, null, GEMINI_JSON, null))
            .id();
    ModelProbeRow row = probes.findCurrent(account).orElseThrow();
    assertThat(row.status()).isEqualTo("PENDING");
    assertThat(row.locationId()).isEqualTo(l1);
    probeId = row.id();
  }

  /** runner 토큰으로 부른다 — 호출 전에 GUC 를 테넌트 1 로 맞추고 호출 뒤에도 되돌린다. */
  private ResultActions runner(MockHttpServletRequestBuilder b) throws Exception {
    useTenant(1L);
    ResultActions r = mvc.perform(b.header("Authorization", "Bearer " + t1));
    useTenant(1L);
    return r;
  }

  private ModelProbeRow row() {
    return probes.findCurrent(account).orElseThrow();
  }

  private void moveToLocation(long locationId) {
    dsl.update(AGENT_ACCOUNT_MODEL_PROBE)
        .set(AGENT_ACCOUNT_MODEL_PROBE.LOCATION_ID, locationId)
        .execute();
  }

  private void makeStale() {
    dsl.update(AGENT_ACCOUNT_MODEL_PROBE)
        .set(AGENT_ACCOUNT_MODEL_PROBE.REQUESTED_AT, OffsetDateTime.now().minusMinutes(6))
        .execute();
  }

  /** desired 에 이 위치의 PENDING 이 gemini 로, 이미지는 antigravity 템플릿의 것으로 실린다. */
  @Test
  void desired_includesPendingProbe_withAntigravityImage() throws Exception {
    String image = registry.find("antigravity").orElseThrow().image();

    runner(get(BASE + "/desired"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.modelProbes.length()").value(1))
        .andExpect(jsonPath("$.modelProbes[0].id").value(probeId))
        .andExpect(jsonPath("$.modelProbes[0].provider").value("gemini"))
        .andExpect(jsonPath("$.modelProbes[0].image").value(image));
  }

  /** 6분 지난 PENDING·다른 위치의 PENDING 은 desired 에서 빠진다. */
  @Test
  void desired_excludesExpiredAndOtherLocation() throws Exception {
    moveToLocation(l2);
    runner(get(BASE + "/desired"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.modelProbes.length()").value(0));

    moveToLocation(l1);
    makeStale();
    runner(get(BASE + "/desired"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.modelProbes.length()").value(0));
    // desired 는 읽기만 한다 — 만료를 쓰지 않는다.
    assertThat(row().status()).isEqualTo("PENDING");
  }

  /** 원문 받기는 200 + 캐시 금지 + 저장한 원문 그대로. */
  @Test
  void secret_returnsPayload_noStore() throws Exception {
    runner(get(BASE + "/model-probes/" + probeId + "/secret"))
        .andExpect(status().isOk())
        .andExpect(
            header().string("Cache-Control", org.hamcrest.Matchers.containsString("no-store")))
        .andExpect(jsonPath("$.id").value(probeId))
        .andExpect(jsonPath("$.provider").value("gemini"))
        .andExpect(jsonPath("$.payload").value(GEMINI_JSON));
  }

  /** 다른 위치의 받기 행은 404 RUNNER_SECRET_NOT_FOUND. */
  @Test
  void secret_otherLocation_404() throws Exception {
    moveToLocation(l2);
    runner(get(BASE + "/model-probes/" + probeId + "/secret"))
        .andExpect(status().isNotFound())
        .andExpect(jsonPath("$.errors.code").value("RUNNER_SECRET_NOT_FOUND"));
  }

  /** 끝난(READY) 행·없는 id 는 404. */
  @Test
  void secret_afterReady_404() throws Exception {
    probes.complete(probeId, true, java.util.List.of(), null);
    runner(get(BASE + "/model-probes/" + probeId + "/secret"))
        .andExpect(status().isNotFound())
        .andExpect(jsonPath("$.errors.code").value("RUNNER_SECRET_NOT_FOUND"));
    runner(get(BASE + "/model-probes/" + (probeId + 9999) + "/secret"))
        .andExpect(status().isNotFound());
  }

  /** 만료된 PENDING 은 404 이고, 이때 FAILED(timeout)로 기록된다. */
  @Test
  void secret_afterTimeout_404_andExpires() throws Exception {
    makeStale();
    runner(get(BASE + "/model-probes/" + probeId + "/secret"))
        .andExpect(status().isNotFound())
        .andExpect(jsonPath("$.errors.code").value("RUNNER_SECRET_NOT_FOUND"));
    assertThat(row().status()).isEqualTo("FAILED");
    assertThat(row().failReason()).isEqualTo("timeout");
  }

  /** 성공 보고는 204 이고 행을 READY·목록으로 만든다. */
  @Test
  void result_ok_marksReady_withModels() throws Exception {
    runner(
            put(BASE + "/model-probes/" + probeId + "/result")
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    "{\"ok\":true,\"models\":[{\"id\":\"gemini-x-high\",\"label\":\"Gem X\","
                        + "\"efforts\":[\"LOW\",\"HIGH\"]}]}"))
        .andExpect(status().isNoContent());

    ModelProbeRow r = row();
    assertThat(r.status()).isEqualTo("READY");
    assertThat(r.modelsJson()).contains("gemini-x-high").contains("Gem X");
  }

  /** 성공이라는데 쓸 모델이 없으면(빈 목록·id 없는 항목뿐) READY 가 아니라 FAILED(parse) — 화면이 「다시 받기」를 보일 수 있게. */
  @Test
  void result_okWithoutModels_failsAsParse() throws Exception {
    runner(
            put(BASE + "/model-probes/" + probeId + "/result")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"ok\":true,\"models\":[{\"id\":\" \"}]}"))
        .andExpect(status().isNoContent());

    ModelProbeRow r = row();
    assertThat(r.status()).isEqualTo("FAILED");
    assertThat(r.failReason()).isEqualTo("parse");
    assertThat(r.modelsJson()).isNull();
  }

  /** 만료 뒤에 온 성공 보고는 204 로 받되 행은 FAILED 그대로. */
  @Test
  void result_afterTimeout_ignored() throws Exception {
    makeStale();
    probes.expireIfStale(row(), OffsetDateTime.now());
    runner(
            put(BASE + "/model-probes/" + probeId + "/result")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"ok\":true,\"models\":[{\"id\":\"late\",\"label\":\"L\"}]}"))
        .andExpect(status().isNoContent());

    assertThat(row().status()).isEqualTo("FAILED");
    assertThat(row().modelsJson()).isNull();
  }

  /** 실패 보고는 사유를 저장한다. */
  @Test
  void result_fail_storesReason() throws Exception {
    runner(
            put(BASE + "/model-probes/" + probeId + "/result")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"ok\":false,\"reason\":\"sign_in\"}"))
        .andExpect(status().isNoContent());

    ModelProbeRow r = row();
    assertThat(r.status()).isEqualTo("FAILED");
    assertThat(r.failReason()).isEqualTo("sign_in");
  }

  /** 다른 위치·없는 id 로 보고하면 404. */
  @Test
  void result_otherLocationOrMissing_404() throws Exception {
    moveToLocation(l2);
    runner(
            put(BASE + "/model-probes/" + probeId + "/result")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"ok\":false,\"reason\":\"x\"}"))
        .andExpect(status().isNotFound());
    assertThat(row().status()).isEqualTo("PENDING");
    runner(
            put(BASE + "/model-probes/" + (probeId + 9999) + "/result")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"ok\":false}"))
        .andExpect(status().isNotFound());
  }

  /** 원문 받기 요청이 지나가도 로그에 원문(갱신 토큰)이 남지 않는다. */
  @Test
  void secret_payload_notLogged(CapturedOutput output) throws Exception {
    runner(get(BASE + "/model-probes/" + probeId + "/secret")).andExpect(status().isOk());

    assertThat(output.getAll()).doesNotContain("secret-refresh-xyz");
  }
}
