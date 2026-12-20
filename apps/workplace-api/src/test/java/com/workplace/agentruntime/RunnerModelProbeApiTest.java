package com.workplace.agentruntime;

import static com.workplace.jooq.Tables.AGENT_ACCOUNT;
import static com.workplace.jooq.Tables.AGENT_ACCOUNT_MODEL_PROBE;
import static com.workplace.jooq.Tables.AGENT_ACCOUNT_USAGE;
import static com.workplace.jooq.Tables.AGENT_LOCATION;
import static com.workplace.jooq.Tables.AGENT_RUNNER_TOKEN;
import static com.workplace.jooq.Tables.MEMBERSHIP;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_ROLE;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doThrow;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.agentaccount.dto.AgentAccountRequest;
import com.workplace.agentaccount.probe.ModelProbeRow;
import com.workplace.agentaccount.probe.ModelProbeService;
import com.workplace.agentaccount.service.AgentAccountService;
import com.workplace.agentaccount.usage.AgentAccountUsageCollector;
import com.workplace.agentaccount.usage.UsageReading;
import com.workplace.agentaccount.usage.UsageSnapshot;
import com.workplace.agentaccount.usage.UsageWindow;
import com.workplace.agentruntime.dto.CreateAgentLocationRequest;
import com.workplace.agentruntime.service.AgentLocationService;
import com.workplace.agentruntime.service.AgentTemplateRegistry;
import com.workplace.global.tenant.TenantContext;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.math.BigDecimal;
import java.time.Duration;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.List;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.http.MediaType;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.context.transaction.TestTransaction;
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
  private boolean committed;

  /** 사용량 저장 실패를 심기 위한 감시 — 평소에는 실제 저장기를 그대로 부른다. */
  @MockitoSpyBean AgentAccountUsageCollector usageCollector;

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
    return callInTenant(1L, () -> probes.findCurrent(account).orElseThrow());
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

  private static final String MODELS = "\"models\":[{\"id\":\"gemini-x\",\"label\":\"G\"}]";

  /** 반복되는 5시간 창 조각 — 사용률 30 하나만 든 usage. */
  private static final String FIVE_HOUR_30 = "{\"fiveHour\":{\"usedPercent\":30}}";

  /** ok + 모델 + usage 본문 — usageJson 은 usage 값 자리에 그대로 들어간다. */
  private static String okWithUsage(String usageJson) {
    return "{\"ok\":true," + MODELS + ",\"usage\":" + usageJson + "}";
  }

  private void putResult(String body) throws Exception {
    runner(
            put(BASE + "/model-probes/" + probeId + "/result")
                .contentType(MediaType.APPLICATION_JSON)
                .content(body))
        .andExpect(status().isNoContent());
  }

  /** 이 계정의 창 키별 저장 사용량 행. */
  private org.jooq.Result<org.jooq.Record> usageRows() {
    return callInTenant(
        1L,
        () ->
            dsl.select()
                .from(AGENT_ACCOUNT_USAGE)
                .where(AGENT_ACCOUNT_USAGE.ACCOUNT_ID.eq(account))
                .orderBy(AGENT_ACCOUNT_USAGE.WINDOW_KEY)
                .fetch());
  }

  /**
   * 결과를 보고한 뒤 테스트 트랜잭션을 커밋한다 — 실제 요청처럼 모델 결과와 사용량이 함께 커밋돼 남는지 본다. 커밋한 행은 {@link #cleanupCommitted}
   * 가 지운다.
   */
  private void putResultCommitted(String body) throws Exception {
    putResult(body);
    committed = true;
    TestTransaction.flagForCommit();
    TestTransaction.end();
  }

  /** 커밋한 테스트가 남긴 계정(받기·사용량은 cascade)·위치(runner 토큰은 cascade)를 지운다. */
  @AfterEach
  void cleanupCommitted() {
    if (!committed) return;
    cleanupInTenant(
        1L,
        () -> {
          dsl.deleteFrom(AGENT_ACCOUNT).where(AGENT_ACCOUNT.ID.eq(account)).execute();
          dsl.deleteFrom(AGENT_LOCATION).where(AGENT_LOCATION.ID.in(l1, l2)).execute();
          // seed 가 만든 관리자(사용자·ACTIVE 멤버십·ADMIN 역할)도 지운다 — 남으면 다른 테스트의 멤버·관리자 수/알림 대상에 섞인다.
          // 멤버십·역할은 사용자 삭제 때 함께 지워진다(FK cascade) — 앱 역할은 membership 을 직접 지울 권한이 없다.
          dsl.deleteFrom(USER).where(USER.ID.eq(admin)).execute();
          assertThat(dsl.fetchCount(MEMBERSHIP, MEMBERSHIP.USER_ID.eq(admin))).isZero();
          assertThat(dsl.fetchCount(USER_ROLE, USER_ROLE.USER_ID.eq(admin))).isZero();
        });
  }

  /** ok + usage 결과는 모델을 READY 로 쓰고 5시간·주간 사용량을 그 계정에 저장한다(소수 둘째 자리). */
  @Test
  void result_okWithUsage_savesAccountUsage() throws Exception {
    putResultCommitted(
        "{\"ok\":true,"
            + MODELS
            + ",\"usage\":{\"fiveHour\":{\"usedPercent\":75,\"resetsAt\":\"2026-12-19T10:00:00Z\","
            + "\"secondaryUsedPercent\":10.456},\"weekly\":{\"usedPercent\":5}}}");

    assertThat(row().status()).isEqualTo("READY");
    var rows = usageRows();
    assertThat(rows).hasSize(2);
    var five = rows.get(0);
    assertThat(five.get(AGENT_ACCOUNT_USAGE.WINDOW_KEY)).isEqualTo("5h");
    assertThat(five.get(AGENT_ACCOUNT_USAGE.USED_PERCENT)).isEqualByComparingTo("75.00");
    assertThat(five.get(AGENT_ACCOUNT_USAGE.SECONDARY_USED_PERCENT))
        .isEqualByComparingTo(new BigDecimal("10.46"));
    assertThat(five.get(AGENT_ACCOUNT_USAGE.RESETS_AT)).isNotNull();
    var weekly = rows.get(1);
    assertThat(weekly.get(AGENT_ACCOUNT_USAGE.WINDOW_KEY)).isEqualTo("7d");
    assertThat(weekly.get(AGENT_ACCOUNT_USAGE.USED_PERCENT)).isEqualByComparingTo("5.00");
  }

  /** usage 가 없으면 모델만 쓰고 사용량 행은 없다. */
  @Test
  void result_withoutUsage_keepsModelsOnly() throws Exception {
    putResultCommitted("{\"ok\":true," + MODELS + "}");

    assertThat(row().status()).isEqualTo("READY");
    assertThat(usageRows()).isEmpty();
  }

  /** 범위 밖 사용률은 사용량만 버리고 모델 결과는 그대로 READY. */
  @Test
  void result_usageOutOfRange_ignoredButModelsReady() throws Exception {
    putResultCommitted(okWithUsage("{\"fiveHour\":{\"usedPercent\":150}}"));

    assertThat(row().status()).isEqualTo("READY");
    assertThat(usageRows()).isEmpty();
  }

  /** 사용률이 숫자가 아니면("n/a") 400 없이 204 로 모델은 READY, 사용량 행은 없다. */
  @Test
  void result_usedPercentNotNumber_modelsReadyNoUsage() throws Exception {
    putResultCommitted(okWithUsage("{\"fiveHour\":{\"usedPercent\":\"n/a\"}}"));

    assertThat(row().status()).isEqualTo("READY");
    assertThat(usageRows()).isEmpty();
  }

  /** usage 자체가 객체가 아니어도(문자열) 400 없이 모델은 READY. */
  @Test
  void result_usageNotObject_modelsReadyNoUsage() throws Exception {
    putResultCommitted(okWithUsage("\"x\""));

    assertThat(row().status()).isEqualTo("READY");
    assertThat(usageRows()).isEmpty();
  }

  /** 잘못된 시각은 그 값만 null — 요청 전체를 400 으로 막지 않고 사용량은 저장된다. */
  @Test
  void result_malformedResetsAt_savedWithNullResetsAt() throws Exception {
    putResultCommitted(
        "{\"ok\":true,"
            + MODELS
            + ",\"usage\":{\"fiveHour\":{\"usedPercent\":20,\"resetsAt\":\"2026-12-19\"}}}");

    assertThat(row().status()).isEqualTo("READY");
    var rows = usageRows();
    assertThat(rows).hasSize(1);
    assertThat(rows.get(0).get(AGENT_ACCOUNT_USAGE.USED_PERCENT)).isEqualByComparingTo("20.00");
    assertThat(rows.get(0).get(AGENT_ACCOUNT_USAGE.RESETS_AT)).isNull();
  }

  /** 보조 사용률만 범위 밖이면 주 사용률은 저장하고 보조만 비운다. */
  @Test
  void result_secondaryOutOfRange_primarySavedSecondaryNull() throws Exception {
    putResultCommitted(
        "{\"ok\":true,"
            + MODELS
            + ",\"usage\":{\"fiveHour\":{\"usedPercent\":40,\"secondaryUsedPercent\":-5,"
            + "\"secondaryResetsAt\":\"2026-12-19T10:00:00Z\"}}}");

    assertThat(row().status()).isEqualTo("READY");
    var rows = usageRows();
    assertThat(rows).hasSize(1);
    assertThat(rows.get(0).get(AGENT_ACCOUNT_USAGE.USED_PERCENT)).isEqualByComparingTo("40.00");
    assertThat(rows.get(0).get(AGENT_ACCOUNT_USAGE.SECONDARY_USED_PERCENT)).isNull();
    assertThat(rows.get(0).get(AGENT_ACCOUNT_USAGE.SECONDARY_RESETS_AT)).isNull();
  }

  /** 사용량 저장이 예외를 던져도 요청은 204 이고 모델 결과(READY·목록)는 그대로 남는다. */
  @Test
  void result_usageSaveThrows_modelsStillReady() throws Exception {
    doThrow(new IllegalStateException("boom"))
        .when(usageCollector)
        .saveReported(anyLong(), anyLong(), anyLong(), any(), anyBoolean());

    putResultCommitted(okWithUsage(FIVE_HOUR_30));

    ModelProbeRow r = row();
    assertThat(r.status()).isEqualTo("READY");
    assertThat(r.modelsJson()).contains("gemini-x");
    assertThat(usageRows()).isEmpty();
  }

  /**
   * 사용량은 받기 결과와 같은 트랜잭션에서 저장된다(WP-3043 리뷰 1) — 커밋 콜백·새 트랜잭션으로 두 번째 커넥션을 빌리지 않으므로 커밋 전 같은 트랜잭션에서 이미
   * 보인다.
   */
  @Test
  void result_usageSavedInSameTransaction_beforeCommit() throws Exception {
    putResult(okWithUsage(FIVE_HOUR_30));

    assertThat(row().status()).isEqualTo("READY");
    assertThat(usageRows()).hasSize(1);
  }

  /**
   * 사용량 저장이 DB 에 쓴 뒤 실패해도 savepoint 까지만 되돌린다 — 모델 결과(READY·목록)는 커밋되고 반쯤 쓴 사용량은 남지 않는다(WP-3043 리뷰
   * 1).
   */
  @Test
  void result_usageSaveFailsAfterWrite_rolledBackToSavepoint_modelsReady() throws Exception {
    doAnswer(
            inv -> {
              inv.callRealMethod();
              throw new IllegalStateException("boom after write");
            })
        .when(usageCollector)
        .saveReported(anyLong(), anyLong(), anyLong(), any(), anyBoolean());

    putResultCommitted(okWithUsage(FIVE_HOUR_30));

    ModelProbeRow r = row();
    assertThat(r.status()).isEqualTo("READY");
    assertThat(r.modelsJson()).contains("gemini-x");
    assertThat(usageRows()).isEmpty();
  }

  /** 한 창이 범위 밖으로 버려지면 저장된 다른 창(여기서는 주간)을 지우지 않고 남은 창만 덮어쓴다(WP-3043 리뷰 3) — 버린 창의 옛 값이 그대로 남는다. */
  @Test
  void result_oneWindowDropped_keepsStoredWindow() throws Exception {
    ModelProbeRow before = row();
    Instant now = Instant.now();
    callInTenant(
        1L,
        () ->
            usageCollector.saveReported(
                1L,
                account,
                before.secretVersion(),
                new UsageReading(
                    List.of(
                        UsageSnapshot.reported(
                            UsageWindow.FIVE_HOUR, new BigDecimal("10"), null, null, null, now),
                        UsageSnapshot.reported(
                            UsageWindow.WEEKLY, new BigDecimal("42"), null, null, null, now)),
                    false)));

    putResultCommitted(
        okWithUsage("{\"fiveHour\":{\"usedPercent\":30},\"weekly\":{\"usedPercent\":100.5}}"));

    assertThat(row().status()).isEqualTo("READY");
    var rows = usageRows();
    assertThat(rows).hasSize(2);
    assertThat(rows.get(0).get(AGENT_ACCOUNT_USAGE.WINDOW_KEY)).isEqualTo("5h");
    assertThat(rows.get(0).get(AGENT_ACCOUNT_USAGE.USED_PERCENT)).isEqualByComparingTo("30.00");
    assertThat(rows.get(1).get(AGENT_ACCOUNT_USAGE.WINDOW_KEY)).isEqualTo("7d");
    assertThat(rows.get(1).get(AGENT_ACCOUNT_USAGE.USED_PERCENT)).isEqualByComparingTo("42.00");
  }

  /** 초기화 시각이 이미 지난 버린 창의 옛 값은 지운다(WP-3043 리뷰 후속) — 지난 주기의 100% 가 계정을 「한도 도달」에 묶지 않게. */
  @Test
  void result_oneWindowDropped_resetPassedStoredWindowDeleted() throws Exception {
    // 초기화 시각이 지난 주간 창 — 100% 로 심으면 한도 알림이 나가 정리가 깨지므로 90%
    seedWeekly(new BigDecimal("90"), Instant.now().minusSeconds(60), Instant.now());
    putResultCommitted(
        okWithUsage("{\"fiveHour\":{\"usedPercent\":30},\"weekly\":{\"usedPercent\":100.5}}"));
    var rows = usageRows();
    assertThat(rows).hasSize(1);
    assertThat(rows.get(0).get(AGENT_ACCOUNT_USAGE.WINDOW_KEY)).isEqualTo("5h");
  }

  /** 초기화 시각 없이 한 주기(주간 7일)보다 오래 관측된 버린 창의 옛 값은 지운다(WP-3043 리뷰 후속). */
  @Test
  void result_oneWindowDropped_oldStoredWindowWithoutResetDeleted() throws Exception {
    seedWeekly(new BigDecimal("90"), null, Instant.now().minus(Duration.ofDays(8)));
    putResultCommitted(okWithUsage("{\"fiveHour\":{\"usedPercent\":35},\"weekly\":{}}"));
    var rows = usageRows();
    assertThat(rows).hasSize(1);
    assertThat(rows.get(0).get(AGENT_ACCOUNT_USAGE.USED_PERCENT)).isEqualByComparingTo("35.00");
  }

  /** 버린 창의 옛 값이 아직 같은 주기의 것이면(초기화 시각이 미래) 오래 관측됐어도 남긴다(WP-3043 리뷰 후속). */
  @Test
  void result_oneWindowDropped_currentStoredWindowKept() throws Exception {
    seedWeekly(
        new BigDecimal("42"),
        Instant.now().plus(Duration.ofDays(1)),
        Instant.now().minus(Duration.ofDays(8)));
    putResultCommitted(okWithUsage("{\"fiveHour\":{\"usedPercent\":30},\"weekly\":{}}"));
    var rows = usageRows();
    assertThat(rows).hasSize(2);
    assertThat(rows.get(1).get(AGENT_ACCOUNT_USAGE.USED_PERCENT)).isEqualByComparingTo("42.00");
  }

  /**
   * 보고된 창이 모두 버려져 저장할 창이 없어도 지난 주기의 옛 창은 지운다(WP-3099) — 초기화 시각 없이 한 주기보다 오래 관측된 옛 100% 창이 영영 남아 계정을
   * 「한도 도달」에 묶지 않게.
   */
  @Test
  void result_allWindowsDropped_oldStoredWindowDeleted() throws Exception {
    // 100 으로 심으면 한도 알림이 생겨 정리 단계가 사용자 행 삭제에 걸리므로 90 으로 심는다(알림은 이 테스트의 관심사가 아니다).
    seedWeekly(new BigDecimal("90"), null, Instant.now().minus(Duration.ofDays(8)));
    putResultCommitted(okWithUsage("{\"fiveHour\":{},\"weekly\":{\"usedPercent\":100.5}}"));
    assertThat(usageRows()).isEmpty();
  }

  /** 모두 버려진 보고여도 아직 같은 주기의 옛 창(초기화 시각이 미래)은 남긴다(WP-3099). */
  @Test
  void result_allWindowsDropped_sameCycleStoredWindowKept() throws Exception {
    seedWeekly(
        new BigDecimal("42"),
        Instant.now().plus(Duration.ofDays(1)),
        Instant.now().minus(Duration.ofDays(8)));
    putResultCommitted(okWithUsage("{\"fiveHour\":{},\"weekly\":{\"usedPercent\":100.5}}"));
    var rows = usageRows();
    assertThat(rows).hasSize(1);
    assertThat(rows.get(0).get(AGENT_ACCOUNT_USAGE.USED_PERCENT)).isEqualByComparingTo("42.00");
  }

  /** 보고에 창이 하나도 없으면(버린 창도 없음) 저장된 창은 8일 전 것이어도 그대로다 — 정리는 버린 창이 있을 때만(WP-3099). */
  @Test
  void result_noWindowsAtAll_storedWindowUntouched() throws Exception {
    seedWeekly(new BigDecimal("90"), null, Instant.now().minus(Duration.ofDays(8)));
    putResultCommitted(okWithUsage("{}"));
    var rows = usageRows();
    assertThat(rows).hasSize(1);
    assertThat(rows.get(0).get(AGENT_ACCOUNT_USAGE.USED_PERCENT)).isEqualByComparingTo("90.00");
  }

  /** 저장된 주간 창 하나를 심는다 — 버린 창 판정 테스트의 옛 값. */
  private void seedWeekly(BigDecimal used, Instant resetsAt, Instant observedAt) throws Exception {
    ModelProbeRow before = row();
    callInTenant(
        1L,
        () ->
            usageCollector.saveReported(
                1L,
                account,
                before.secretVersion(),
                new UsageReading(
                    List.of(
                        UsageSnapshot.reported(
                            UsageWindow.WEEKLY, used, resetsAt, null, null, observedAt)),
                    false)));
  }

  /** runner 가 버린 창을 빈 객체로 보내면 버린 창으로 본다 — 저장된 그 창을 지우지 않는다(WP-3043 리뷰). */
  @Test
  void result_emptyObjectWindow_treatedAsDropped_keepsStoredWindow() throws Exception {
    ModelProbeRow before = row();
    Instant now = Instant.now();
    callInTenant(
        1L,
        () ->
            usageCollector.saveReported(
                1L,
                account,
                before.secretVersion(),
                new UsageReading(
                    List.of(
                        UsageSnapshot.reported(
                            UsageWindow.WEEKLY, new BigDecimal("42"), null, null, null, now)),
                    false)));

    putResultCommitted(okWithUsage("{\"fiveHour\":{\"usedPercent\":30},\"weekly\":{}}"));

    var rows = usageRows();
    assertThat(rows).hasSize(2);
    assertThat(rows.get(1).get(AGENT_ACCOUNT_USAGE.USED_PERCENT)).isEqualByComparingTo("42.00");
  }

  /** JSON null 창은 보고되지 않은 창이다 — 버린 창이 없으므로 Pod 보고처럼 저장된 그 창을 지운다. */
  @Test
  void result_nullWindow_treatedAsMissing_replacesStoredWindows() throws Exception {
    ModelProbeRow before = row();
    Instant now = Instant.now();
    callInTenant(
        1L,
        () ->
            usageCollector.saveReported(
                1L,
                account,
                before.secretVersion(),
                new UsageReading(
                    List.of(
                        UsageSnapshot.reported(
                            UsageWindow.WEEKLY, new BigDecimal("42"), null, null, null, now)),
                    false)));

    putResultCommitted(okWithUsage("{\"fiveHour\":{\"usedPercent\":30},\"weekly\":null}"));

    var rows = usageRows();
    assertThat(rows).hasSize(1);
    assertThat(rows.get(0).get(AGENT_ACCOUNT_USAGE.WINDOW_KEY)).isEqualTo("5h");
  }

  /** 두 창이 모두 받아지면 보고에 없던 창은 Pod 보고처럼 지운다 — 여기서는 5시간만 보고돼 저장된 주간이 사라진다. */
  @Test
  void result_noWindowDropped_replacesStoredWindows() throws Exception {
    ModelProbeRow before = row();
    Instant now = Instant.now();
    callInTenant(
        1L,
        () ->
            usageCollector.saveReported(
                1L,
                account,
                before.secretVersion(),
                new UsageReading(
                    List.of(
                        UsageSnapshot.reported(
                            UsageWindow.WEEKLY, new BigDecimal("42"), null, null, null, now)),
                    false)));

    putResultCommitted(okWithUsage(FIVE_HOUR_30));

    var rows = usageRows();
    assertThat(rows).hasSize(1);
    assertThat(rows.get(0).get(AGENT_ACCOUNT_USAGE.WINDOW_KEY)).isEqualTo("5h");
  }

  /** ok=true 인데 정리한 목록이 비어 FAILED(parse)가 되면 그 결과의 usage 는 저장하지 않는다. */
  @Test
  void result_okWithEmptyModels_failedParse_noUsage() throws Exception {
    putResultCommitted("{\"ok\":true,\"models\":[],\"usage\":" + FIVE_HOUR_30 + "}");

    ModelProbeRow r = row();
    assertThat(r.status()).isEqualTo("FAILED");
    assertThat(r.failReason()).isEqualTo("parse");
    assertThat(usageRows()).isEmpty();
  }

  /** 이미 만료된 받기에 늦게 온 usage 는 저장하지 않는다. */
  @Test
  void result_afterTimeout_usageIgnored() throws Exception {
    makeStale();
    putResultCommitted(okWithUsage(FIVE_HOUR_30));

    assertThat(usageRows()).isEmpty();
  }

  /** 받기 뒤 계정 원문이 바뀌었으면(옛 secret_version 받기) usage 를 저장하지 않는다. */
  @Test
  void result_afterSecretRotated_usageIgnored() throws Exception {
    dsl.update(AGENT_ACCOUNT)
        .set(AGENT_ACCOUNT.SECRET_VERSION, AGENT_ACCOUNT.SECRET_VERSION.plus(1))
        .where(AGENT_ACCOUNT.ID.eq(account))
        .execute();
    putResultCommitted(okWithUsage(FIVE_HOUR_30));

    assertThat(usageRows()).isEmpty();
  }

  /** ok=false 와 함께 온 usage 는 저장하지 않는다. */
  @Test
  void result_failWithUsage_usageIgnored() throws Exception {
    putResultCommitted("{\"ok\":false,\"reason\":\"parse\",\"usage\":" + FIVE_HOUR_30 + "}");

    assertThat(row().status()).isEqualTo("FAILED");
    assertThat(usageRows()).isEmpty();
  }

  /** 원문 받기 요청이 지나가도 로그에 원문(갱신 토큰)이 남지 않는다. */
  @Test
  void secret_payload_notLogged(CapturedOutput output) throws Exception {
    runner(get(BASE + "/model-probes/" + probeId + "/secret")).andExpect(status().isOk());

    assertThat(output.getAll()).doesNotContain("secret-refresh-xyz");
  }
}
