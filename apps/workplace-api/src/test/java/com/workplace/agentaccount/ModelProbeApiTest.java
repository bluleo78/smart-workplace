package com.workplace.agentaccount;

import static com.workplace.jooq.Tables.AGENT_ACCOUNT;
import static com.workplace.jooq.Tables.AGENT_ACCOUNT_MODEL_PROBE;
import static com.workplace.jooq.Tables.AGENT_RUNNER_TOKEN;
import static org.assertj.core.api.Assertions.assertThat;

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
import com.workplace.auth.dto.ModelOption;
import com.workplace.auth.service.ModelOptionJson;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Map;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;

/**
 * WP-3014 Gemini 계정 모델 목록 받기 행 통합 테스트 — 계정 등록·원문 교체가 secret_version 별 받기 행(PENDING)을 만들고, 라벨만 바꾸거나
 * 다른 종류 계정은 만들지 않으며, 연결된 위치가 없으면 바로 FAILED(no_location)이다. 같은 요청은 한 행만 두고, PENDING 은 5분이 지나면
 * FAILED(timeout)로 본다. 로그인 값은 모두 가짜다.
 */
@Transactional
class ModelProbeApiTest extends IntegrationTestBase {

  private static final String GEMINI_JSON =
      "{\"token\":{\"access_token\":\"a\",\"refresh_token\":\"secret-refresh-xyz\","
          + "\"expiry\":\"2026-12-16T05:00:00Z\"},\"auth_method\":\"oauth\",\"unified\":{\"x\":1}}";
  private static final String GEMINI_JSON_2 =
      "{\"token\":{\"access_token\":\"b\",\"refresh_token\":\"secret-refresh-abc\","
          + "\"expiry\":\"2026-12-17T05:00:00Z\"},\"auth_method\":\"oauth\",\"unified\":{\"x\":2}}";
  private static final String ANTHROPIC_TOKEN = "sk-ant-oat01-" + "P".repeat(40);

  @Autowired DSLContext dsl;
  @Autowired AgentAccountService accountService;
  @Autowired AgentAccountBindingService bindingService;
  @Autowired AgentLocationService locationService;
  @Autowired AgentRuntimeSettingService settingService;
  @Autowired ModelProbeService probes;
  @Autowired ModelOptionJson modelJson;

  private long admin;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    admin = TestFixtures.activeMemberOfCurrentTenant(dsl, TestFixtures.createHuman(dsl));
    TestFixtures.grantRole(dsl, admin, "ADMIN");
  }

  /** 위치를 만들고 토큰을 한 번 쓴 것으로 표시해 CONNECTED 로 만든다 — 위치 id 를 돌려준다. */
  private long connectedLocation(String name) {
    long id =
        locationService
            .create(admin, new CreateAgentLocationRequest(name, null, 5))
            .location()
            .id();
    dsl.update(AGENT_RUNNER_TOKEN)
        .set(AGENT_RUNNER_TOKEN.LAST_USED_AT, OffsetDateTime.now())
        .where(AGENT_RUNNER_TOKEN.LOCATION_ID.eq(id))
        .execute();
    return id;
  }

  private long registerGemini(String loginInfo) {
    return accountService
        .register(admin, new AgentAccountRequest("gemini", null, null, null, loginInfo, null))
        .id();
  }

  private long secretVersionOf(long accountId) {
    return dsl.select(AGENT_ACCOUNT.SECRET_VERSION)
        .from(AGENT_ACCOUNT)
        .where(AGENT_ACCOUNT.ID.eq(accountId))
        .fetchOne(AGENT_ACCOUNT.SECRET_VERSION);
  }

  private int probeCount() {
    return dsl.fetchCount(AGENT_ACCOUNT_MODEL_PROBE);
  }

  /** 연결된 위치가 있으면 gemini 계정 등록이 그 위치에 걸린 PENDING 행을 계정의 secret_version 으로 만든다. */
  @Test
  void registerGemini_createsPendingProbe_atConnectedLocation() {
    long loc = connectedLocation("L1");

    long account = registerGemini(GEMINI_JSON);

    assertThat(probeCount()).isEqualTo(1);
    ModelProbeRow row = probes.findCurrent(account).orElseThrow();
    assertThat(row.status()).isEqualTo("PENDING");
    assertThat(row.locationId()).isEqualTo(loc);
    assertThat(row.secretVersion()).isEqualTo(secretVersionOf(account));
    assertThat(row.accountId()).isEqualTo(account);
  }

  /** 원문을 교체하면 새 secret_version 의 행이 생기고, 라벨만 바꾸면 행이 늘지 않는다. */
  @Test
  void replaceSecret_createsNewProbe_labelOnlyDoesNot() {
    connectedLocation("L1");
    long account = registerGemini(GEMINI_JSON);
    long v1 = secretVersionOf(account);

    accountService.update(
        admin, account, new AgentAccountUpdateRequest("이름만 변경", null, null, null, null));
    assertThat(probeCount()).isEqualTo(1);

    accountService.update(
        admin, account, new AgentAccountUpdateRequest(null, null, null, GEMINI_JSON_2, null));
    assertThat(probeCount()).isEqualTo(2);
    long v2 = secretVersionOf(account);
    assertThat(v2).isNotEqualTo(v1);
    ModelProbeRow current = probes.findCurrent(account).orElseThrow();
    assertThat(current.secretVersion()).isEqualTo(v2);
    assertThat(current.status()).isEqualTo("PENDING");
  }

  /** gemini 가 아닌 계정은 받기 행을 만들지 않는다. */
  @Test
  void nonGeminiAccount_noProbe() {
    connectedLocation("L1");

    accountService.register(
        admin, new AgentAccountRequest("anthropic", ANTHROPIC_TOKEN, null, "팀 구독", null, null));

    assertThat(probeCount()).isZero();
  }

  /** 연결된 위치가 없으면(위치는 있어도 한 번도 안 불렸음) 바로 FAILED no_location 이다. */
  @Test
  void noConnectedLocation_failsImmediately() {
    locationService.create(admin, new CreateAgentLocationRequest("L1", null, 5));

    long account = registerGemini(GEMINI_JSON);

    ModelProbeRow row = probes.findCurrent(account).orElseThrow();
    assertThat(row.status()).isEqualTo("FAILED");
    assertThat(row.failReason()).isEqualTo("no_location");
    assertThat(row.locationId()).isNull();
    assertThat(row.finishedAt()).isNotNull();
  }

  /** 같은 (계정, secret_version) 으로 두 번 요청해도 행은 하나다. */
  @Test
  void request_twice_keepsOneRow() {
    connectedLocation("L1");
    long account = registerGemini(GEMINI_JSON);

    probes.request(account, secretVersionOf(account));
    probes.request(account, secretVersionOf(account));

    assertThat(probeCount()).isEqualTo(1);
  }

  /** PENDING 이 5분을 넘기면 유효 상태는 FAILED 이고, expireIfStale 이 DB 에 FAILED timeout 으로 쓴다. */
  @Test
  void effectiveStatus_afterFiveMinutes_isFailed() {
    connectedLocation("L1");
    long account = registerGemini(GEMINI_JSON);
    dsl.update(AGENT_ACCOUNT_MODEL_PROBE)
        .set(AGENT_ACCOUNT_MODEL_PROBE.REQUESTED_AT, OffsetDateTime.now().minusMinutes(6))
        .execute();
    ModelProbeRow row = probes.findCurrent(account).orElseThrow();
    OffsetDateTime now = OffsetDateTime.now();

    assertThat(probes.effectiveStatus(row, now)).isEqualTo("FAILED");
    assertThat(probes.expireIfStale(row, now)).isTrue();

    ModelProbeRow after = probes.findCurrent(account).orElseThrow();
    assertThat(after.status()).isEqualTo("FAILED");
    assertThat(after.failReason()).isEqualTo("timeout");
    assertThat(after.finishedAt()).isNotNull();
    // 이미 끝난 행은 다시 만료 처리하지 않는다.
    assertThat(probes.expireIfStale(after, now)).isFalse();
  }

  /** 5분 안의 PENDING 은 그대로 PENDING 이고 만료시키지 않는다. */
  @Test
  void effectiveStatus_withinFiveMinutes_staysPending() {
    connectedLocation("L1");
    long account = registerGemini(GEMINI_JSON);
    ModelProbeRow row = probes.findCurrent(account).orElseThrow();

    assertThat(probes.effectiveStatus(row, OffsetDateTime.now())).isEqualTo("PENDING");
    assertThat(probes.expireIfStale(row, OffsetDateTime.now())).isFalse();
  }

  /** complete 는 PENDING 일 때만 결과를 쓴다 — READY 는 중복을 덜고 100개로 자르며, 끝난 행은 건드리지 않는다. */
  @Test
  void complete_writesOnlyWhilePending() {
    connectedLocation("L1");
    long account = registerGemini(GEMINI_JSON);
    ModelProbeRow row = probes.findCurrent(account).orElseThrow();

    List<ModelOption> models = new java.util.ArrayList<>();
    models.add(new ModelOption("m-a", "Model A", List.of("LOW", "HIGH")));
    models.add(new ModelOption("m-a", "Model A again", null));
    for (int i = 0; i < 150; i++) models.add(new ModelOption("m-" + i, "M" + i));
    probes.complete(row.id(), true, models, null);

    ModelProbeRow ready = probes.findCurrent(account).orElseThrow();
    assertThat(ready.status()).isEqualTo("READY");
    assertThat(ready.modelsJson()).contains("\"m-a\"").doesNotContain("Model A again");
    int count = new tools.jackson.databind.ObjectMapper().readTree(ready.modelsJson()).size();
    assertThat(count).isEqualTo(100);

    probes.complete(row.id(), false, List.of(), "late");
    assertThat(probes.findCurrent(account).orElseThrow().status()).isEqualTo("READY");
  }

  /** complete(FAILED) 는 모르는 사유 코드를 failed 로 낮추고, 알려진 코드는 그대로 둔다. */
  @Test
  void complete_failed_unknownReason_storesFailed() {
    connectedLocation("L1");
    long account = registerGemini(GEMINI_JSON);
    ModelProbeRow row = probes.findCurrent(account).orElseThrow();

    probes.complete(row.id(), false, null, "x".repeat(100));

    ModelProbeRow failed = probes.findCurrent(account).orElseThrow();
    assertThat(failed.status()).isEqualTo("FAILED");
    assertThat(failed.failReason()).isEqualTo("failed");
  }

  /** 알려진 사유 코드(deadline·image 등)는 그대로 저장한다. */
  @Test
  void complete_failed_knownReason_kept() {
    connectedLocation("L1");
    long account = registerGemini(GEMINI_JSON);
    ModelProbeRow row = probes.findCurrent(account).orElseThrow();

    probes.complete(row.id(), false, null, "deadline");

    assertThat(probes.findCurrent(account).orElseThrow().failReason()).isEqualTo("deadline");
  }

  /** markReady 는 행이 없으면 만들고 있으면 READY·목록으로 덮어쓴다. */
  @Test
  void markReady_upserts() {
    connectedLocation("L1");
    long account = registerGemini(GEMINI_JSON);
    long version = secretVersionOf(account);

    probes.markReady(
        account, version, modelJson.toJson(List.of(new ModelOption("pod-model", "Pod Model"))));

    assertThat(probeCount()).isEqualTo(1);
    ModelProbeRow row = probes.findCurrent(account).orElseThrow();
    assertThat(row.status()).isEqualTo("READY");
    assertThat(row.modelsJson()).contains("pod-model");
  }

  /** 그 계정에 묶인 AI 의 실행 설정 위치가 연결돼 있으면 기본 위치보다 먼저 고른다. */
  @Test
  void pickLocation_prefersBoundAgentLocation() {
    long defaultLoc = connectedLocation("L1");
    long other = connectedLocation("L2");
    long account = registerGemini(GEMINI_JSON);
    long agent =
        TestFixtures.activeMemberOfCurrentTenant(dsl, TestFixtures.createAgentNoToken(dsl));
    settingService.put(
        admin, agent, new PutAgentRuntimeSettingRequest("antigravity", other, Map.of(), null));
    bindingService.bind(admin, agent, account);

    assertThat(probes.pickLocation(account)).contains(other);
    assertThat(defaultLoc).isNotEqualTo(other);
  }
}
