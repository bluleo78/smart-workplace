package com.workplace.agentruntime;

import static com.workplace.jooq.Tables.AGENT_CONNECTION;
import static com.workplace.jooq.Tables.AGENT_RUNTIME_SETTING;
import static com.workplace.jooq.Tables.AGENT_WORK;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.authentication;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.request;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.agentruntime.dto.AgentState;
import com.workplace.agentruntime.dto.ApplyMode;
import com.workplace.agentruntime.dto.CreateAgentLocationRequest;
import com.workplace.agentruntime.dto.PutAgentRuntimeSettingRequest;
import com.workplace.agentruntime.outbound.AgentRuntimeChangeNotifier;
import com.workplace.agentruntime.outbound.AgentRuntimeDesiredChanged;
import com.workplace.agentruntime.realtime.RunnerSseRegistry;
import com.workplace.agentruntime.repository.AgentRuntimeSlotRepository;
import com.workplace.agentruntime.service.AgentLocationService;
import com.workplace.agentruntime.service.AgentRuntimeSettingService;
import com.workplace.auth.service.AgentApiKeyService;
import com.workplace.global.realtime.AgentConnectionRepository;
import com.workplace.global.realtime.ResourceChangedEvent;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.support.IssueSeeds;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import com.workplace.support.WebSessionAuth;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Map;
import org.jooq.DSLContext;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.test.context.event.ApplicationEvents;
import org.springframework.test.context.event.RecordApplicationEvents;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * WP-1249 runner API 통합 테스트 — runner 토큰 인증(다른 경로·다른 인증 차단), 원하는 상태 목록(위치·테넌트 격리, applyNow 계산), 관찰
 * 보고(다른 위치 무시), 변경 스트림(자기 위치만).
 *
 * <p>위치 2개(L1 기본·L2)와 AI 3명(A1 L1 켜짐, A2 L2 켜짐, A3 L1 꺼짐). 테스트 트랜잭션 안이라 RLS GUC 는 테스트가 정한 값이 그대로
 * 쓰인다 — 그래서 runner 호출 전마다 토큰의 테넌트로 {@code useTenant} 를 맞춘다(실제 요청에서는 필터가 토큰의 테넌트로 세운다).
 */
@Transactional
@RecordApplicationEvents
class RunnerApiTest extends IntegrationTestBase {

  private static final String BASE = "/api/v1/agent-runtime/runner";

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired DSLContext dsl;
  @Autowired AgentLocationService locationService;
  @Autowired AgentRuntimeSettingService settingService;
  @Autowired RunnerSseRegistry sseRegistry;
  @Autowired JwtTokenProvider jwtTokenProvider;
  @Autowired AgentApiKeyService keyService;
  @Autowired AgentRuntimeSlotRepository slots;
  @Autowired ApplicationEvents appEvents;
  @Autowired AgentConnectionRepository agentConnections;
  @Autowired ProjectService projectService;
  @Autowired IssueRepository issueRepository;

  private long admin;
  private AgentRuntimeTestFixtures fx;
  private long l1;
  private long l2;
  private String t1;
  private String t2;
  private long a1;
  private long a2;
  private long a3;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    admin = TestFixtures.activeMemberOfCurrentTenant(dsl, TestFixtures.createHuman(dsl));
    TestFixtures.grantRole(dsl, admin, "ADMIN");
    fx = new AgentRuntimeTestFixtures(dsl, om, settingService, admin);
    var first = locationService.create(admin, new CreateAgentLocationRequest("L1", null, 5));
    l1 = first.location().id();
    t1 = first.plaintextToken();
    l2 =
        locationService
            .create(admin, new CreateAgentLocationRequest("L2", null, 5))
            .location()
            .id();
    // 토큰은 재발급으로 받는다 — 계획대로 rotateToken 경로도 함께 지난다.
    t2 = locationService.rotateToken(admin, l2).plaintextToken();
    a1 = fx.runningAgent(null);
    a2 = fx.runningAgent(l2);
    a3 = fx.newAgent(l1);
  }

  /** runner 토큰으로 부른다 — 호출 전에 GUC 를 토큰의 테넌트로, 호출 뒤 테스트 기본 테넌트로 되돌린다. */
  private ResultActions runner(MockHttpServletRequestBuilder b, String token, long tenantId)
      throws Exception {
    useTenant(tenantId);
    ResultActions r = mvc.perform(b.header("Authorization", "Bearer " + token));
    useTenant(1L);
    return r;
  }

  private ResultActions desired(String token) throws Exception {
    return runner(get(BASE + "/desired"), token, 1L);
  }

  private ResultActions observed(String token, String body) throws Exception {
    return runner(
        post(BASE + "/observed").contentType(MediaType.APPLICATION_JSON).content(body), token, 1L);
  }

  /** 관찰·AI 상태 칸을 직접 맞춘다(관찰 generation·AI 상태·적용 시점). */
  private void setObserved(long agent, Long observedGeneration, String agentState, String mode) {
    dsl.update(AGENT_RUNTIME_SETTING)
        .set(AGENT_RUNTIME_SETTING.OBSERVED_GENERATION, observedGeneration)
        .set(AGENT_RUNTIME_SETTING.PHASE, observedGeneration == null ? null : "RUNNING")
        .set(AGENT_RUNTIME_SETTING.AGENT_STATE, agentState)
        .set(AGENT_RUNTIME_SETTING.APPLY_MODE, mode)
        .where(AGENT_RUNTIME_SETTING.AGENT_USER_ID.eq(agent))
        .execute();
  }

  /** desired 응답 agents 배열에서 AI 한 명의 항목. */
  private static JsonNode agentNode(JsonNode agents, long agentUserId) {
    for (JsonNode n : agents) {
      if (n.get("agentUserId").asLong() == agentUserId) {
        return n;
      }
    }
    throw new AssertionError("desired 에 AI 가 없다: " + agentUserId);
  }

  /** WP-3034 — 접속 기록이 있으면 그 시각, 없으면 null 을 싣는다(runner 가 null 과 「옛 서버」를 가른다). */
  @Test
  void desired_carriesLastSeenAt_nullWithoutConnection() throws Exception {
    agentConnections.touch(List.of(a1));
    // a1 은 L1 기본 위치 — 접속 기록 없는 AI 를 L1 에 하나 더 켜서 null 을 확인한다.
    long silent = fx.runningAgent(null);
    JsonNode agents = fx.json(desired(t1).andExpect(status().isOk())).get("agents");
    JsonNode one = agentNode(agents, a1);
    assertThat(one.get("lastSeenAt").isTextual()).isTrue();
    JsonNode none = agentNode(agents, silent);
    // 키는 있고 값만 null — 키가 없으면 runner 가 「옛 서버」로 보고 감시를 건너뛴다.
    assertThat(none.has("lastSeenAt")).isTrue();
    assertThat(none.get("lastSeenAt").isNull()).isTrue();
  }

  /** 접속 기록 시각을 직접 맞춘다(WP-3034) — 행이 없으면 만든 뒤 덮는다. */
  private void setLastSeen(long agent, Instant at) {
    agentConnections.touch(List.of(agent));
    dsl.update(AGENT_CONNECTION)
        .set(AGENT_CONNECTION.LAST_SEEN_AT, at.atOffset(ZoneOffset.UTC))
        .where(AGENT_CONNECTION.USER_ID.eq(agent))
        .execute();
  }

  /** 새 프로젝트의 열린 이슈 하나에 AI 의 진행 중 작업 행을 넣는다(WP-3034) — heartbeat 가 null 이면 비운다. */
  private void seedWork(long agent, String state, Instant updatedAt, Instant heartbeat) {
    String key = TestFixtures.uniqueProjectKey("R");
    var project = projectService.create(admin, new CreateProjectRequest(key, "PR-" + key, "x"));
    long issue =
        IssueSeeds.insert(issueRepository, baseDsl, project.id(), 1, "w", null, "MID", null, admin)
            .id();
    dsl.insertInto(AGENT_WORK)
        .set(AGENT_WORK.ISSUE_ID, issue)
        .set(AGENT_WORK.WORKER_ID, agent)
        .set(AGENT_WORK.TOOL, "claude-code")
        .set(AGENT_WORK.STATE, state)
        .set(AGENT_WORK.UPDATED_AT, updatedAt.atOffset(ZoneOffset.UTC))
        .set(AGENT_WORK.STATE_CHANGED_AT, updatedAt.atOffset(ZoneOffset.UTC))
        .set(AGENT_WORK.HEARTBEAT_AT, heartbeat == null ? null : heartbeat.atOffset(ZoneOffset.UTC))
        .execute();
  }

  /** desired 응답에서 AI 한 명의 lastSeenAt(시각). */
  private Instant lastSeenOf(long agent) throws Exception {
    JsonNode agents = fx.json(desired(t1).andExpect(status().isOk())).get("agents");
    return Instant.parse(agentNode(agents, agent).get("lastSeenAt").asText());
  }

  /** WP-3034 리뷰 — 이벤트 연결(SSE)은 오래 끊겼어도 AI 세션이 하트비트를 보내면(MCP 로 일하는 중) 그 시각을 싣는다. */
  @Test
  void desired_lastSeenAt_usesRecentHeartbeatOverOldConnection() throws Exception {
    Instant now = Instant.now().truncatedTo(ChronoUnit.MICROS);
    setLastSeen(a1, now.minus(3, ChronoUnit.HOURS));
    Instant beat = now.minus(2, ChronoUnit.MINUTES);
    seedWork(a1, "WORKING", now.minus(5, ChronoUnit.HOURS), beat);

    assertThat(lastSeenOf(a1)).isEqualTo(beat);
  }

  /**
   * PR #3043 리뷰 후속 — 쉬는 행(REVIEW·WAITING)의 하트비트는 활동으로 치지 않는다. 이벤트 연결이 없는 옛 이미지가 쉬는 동안 멈춘 하트비트로 30분
   * 뒤 다시 띄워지고 「접속 실패」로 보이지 않게, 작업 중(WORKING) 행의 하트비트만 센다.
   */
  @Test
  void desired_lastSeenAt_ignoresHeartbeatOfIdleRows() throws Exception {
    Instant now = Instant.now().truncatedTo(ChronoUnit.MICROS);
    Instant old = now.minus(3, ChronoUnit.HOURS);
    setLastSeen(a1, old);
    seedWork(a1, "REVIEW", now.minus(5, ChronoUnit.HOURS), now.minus(1, ChronoUnit.MINUTES));
    seedWork(a1, "WAITING", now.minus(5, ChronoUnit.HOURS), now.minus(2, ChronoUnit.MINUTES));

    assertThat(lastSeenOf(a1)).isEqualTo(old);
  }

  /**
   * WP-3034 리뷰 — 작업 중 행의 updated_at 은 활동으로 치지 않는다. 사람이 답하면 서버가 WORKING·updated_at=now() 로 되돌리는 등 서버
   * 경로도 갱신해, 죽은 AI 가 살아 보여 재시작을 미루거나 회복으로 오인하게 된다. 하트비트가 없으면 오래된 접속 시각 그대로다.
   */
  @Test
  void desired_lastSeenAt_ignoresServerSideWorkingUpdate() throws Exception {
    Instant now = Instant.now().truncatedTo(ChronoUnit.MICROS);
    Instant old = now.minus(3, ChronoUnit.HOURS);
    setLastSeen(a1, old);
    seedWork(a1, "WORKING", now.minus(1, ChronoUnit.MINUTES), null);

    assertThat(lastSeenOf(a1)).isEqualTo(old);
  }

  /**
   * WP-3034 리뷰 — Pod 가 뜰 때 진입점이 남기는 agent_reported_at 은 활동으로 치지 않는다(세션이 죽은 Pod 가 회복한 것처럼 보여 재시작이
   * 되풀이되지 않게). 작업 행이 없으면 오래된 접속 시각 그대로다.
   */
  @Test
  void desired_lastSeenAt_ignoresAgentReportedAt() throws Exception {
    Instant now = Instant.now().truncatedTo(ChronoUnit.MICROS);
    Instant old = now.minus(3, ChronoUnit.HOURS);
    setLastSeen(a1, old);
    dsl.update(AGENT_RUNTIME_SETTING)
        .set(AGENT_RUNTIME_SETTING.AGENT_REPORTED_AT, now.atOffset(ZoneOffset.UTC))
        .where(AGENT_RUNTIME_SETTING.AGENT_USER_ID.eq(a1))
        .execute();

    assertThat(lastSeenOf(a1)).isEqualTo(old);
  }

  /** desired 응답에서 A1 의 applyNow. */
  private boolean applyNowOfA1() throws Exception {
    JsonNode agents = fx.json(desired(t1).andExpect(status().isOk())).get("agents");
    assertThat(agents).hasSize(1);
    return agents.get(0).get("applyNow").asBoolean();
  }

  /**
   * 진입점 차단 칸을 직접 맞춘다(WP-1969) — 사유·시각과 그 사유를 보고한 Pod 의 generation·시작 시각, 칸 보고가 올린 Pod 시작 시각. 시각 인자가
   * null 이면 해당 칸은 모르는 값으로 둔다.
   */
  private void setBlock(
      long agent, Long blockGeneration, OffsetDateTime blockPod, OffsetDateTime reportedPod) {
    dsl.update(AGENT_RUNTIME_SETTING)
        .set(AGENT_RUNTIME_SETTING.PANE_BLOCKED_MESSAGE, "시작 실패")
        .set(AGENT_RUNTIME_SETTING.PANE_BLOCKED_AT, OffsetDateTime.now())
        .set(AGENT_RUNTIME_SETTING.PANE_BLOCKED_GENERATION, blockGeneration)
        .set(AGENT_RUNTIME_SETTING.PANE_BLOCKED_POD_STARTED_AT, blockPod)
        .set(AGENT_RUNTIME_SETTING.REPORTED_POD_STARTED_AT, reportedPod)
        .where(AGENT_RUNTIME_SETTING.AGENT_USER_ID.eq(agent))
        .execute();
  }

  /** 쉴 때 적용 설정이 저장됐는데 도는 Pod 의 컨테이너가 시작에 실패했고 진행 중인 일이 없으면(AI 상태 없음) 기다리지 않고 바로 적용한다(WP-1969). */
  @Test
  void desired_whenBlockedRunningPodAndNoAgentState_applyNowTrue() throws Exception {
    long behind = fx.generationOf(a1) - 1;
    setObserved(a1, behind, null, "IDLE");
    setBlock(a1, behind, null, null);
    assertThat(applyNowOfA1()).isTrue();
  }

  /** 같은 상황이라도 AI 가 작업 중(WORKING)이면 끊지 않는다(WP-1969). */
  @Test
  void desired_whenBlockedRunningPodAndAgentWorking_applyNowFalse() throws Exception {
    long behind = fx.generationOf(a1) - 1;
    setObserved(a1, behind, "WORKING", "IDLE");
    setBlock(a1, behind, null, null);
    assertThat(applyNowOfA1()).isFalse();
  }

  /** 이슈에서 막힌(BLOCKED) AI 상태는 쉬는 중이 아니라 진행 중인 일로 본다 — 끊지 않는다(WP-1969). */
  @Test
  void desired_whenBlockedRunningPodAndAgentBlockedOnIssue_applyNowFalse() throws Exception {
    long behind = fx.generationOf(a1) - 1;
    setObserved(a1, behind, "BLOCKED", "IDLE");
    setBlock(a1, behind, null, null);
    assertThat(applyNowOfA1()).isFalse();
  }

  /** generation 을 모르는 차단은 도는 Pod 의 것인지 알 수 없어, AI 상태가 없어도 기다린다(WP-1969). */
  @Test
  void desired_whenBlockWithoutGenerationAndNoAgentState_applyNowFalse() throws Exception {
    setObserved(a1, fx.generationOf(a1) - 1, null, "IDLE");
    setBlock(a1, null, null, null);
    assertThat(applyNowOfA1()).isFalse();
  }

  /** 일하다 끊긴 칸이 있는데 차단한 Pod 의 시작 시각을 모르면 그 Pod 의 일인지 알 수 없어 기다린다(WP-1969). */
  @Test
  void desired_whenBlockWithoutPodStartAndSilentWork_applyNowFalse() throws Exception {
    long behind = fx.generationOf(a1) - 1;
    setObserved(a1, behind, null, "IDLE");
    setBlock(a1, behind, null, null);
    setReportedAt(a1, OffsetDateTime.now().minusHours(7));
    assertThat(applyNowOfA1()).isFalse();
  }

  /** 상태가 비어도 차단한 Pod 가 뜬 뒤 칸 보고가 있었으면(모두 오래된 칸) 기다리고, 그 전 보고면 바로 적용한다(WP-1969). */
  @Test
  void desired_whenNoAgentState_dependsOnSlotReportSinceBlockedPodStart() throws Exception {
    long behind = fx.generationOf(a1) - 1;
    OffsetDateTime pod = OffsetDateTime.now().minusHours(8);
    setObserved(a1, behind, null, "IDLE");
    setBlock(a1, behind, pod, null);
    setReportedAt(a1, pod.plusSeconds(5));
    assertThat(applyNowOfA1()).isFalse();

    setReportedAt(a1, pod.minusMinutes(1));
    assertThat(applyNowOfA1()).isTrue();
  }

  /** AI 상태 보고 시각 칸을 직접 맞춘다(WP-1969). */
  private void setReportedAt(long agent, OffsetDateTime at) {
    dsl.update(AGENT_RUNTIME_SETTING)
        .set(AGENT_RUNTIME_SETTING.AGENT_REPORTED_AT, at)
        .where(AGENT_RUNTIME_SETTING.AGENT_USER_ID.eq(agent))
        .execute();
  }

  /** runner 가 관찰한 phase 와 지금 Pod 시작 시각을 직접 맞춘다(WP-2000) — 시작 실패(FAILED) 판정용. */
  private void setPhase(long agent, String phase, OffsetDateTime startedAt) {
    dsl.update(AGENT_RUNTIME_SETTING)
        .set(AGENT_RUNTIME_SETTING.PHASE, phase)
        .set(AGENT_RUNTIME_SETTING.STARTED_AT, startedAt)
        .where(AGENT_RUNTIME_SETTING.AGENT_USER_ID.eq(agent))
        .execute();
  }

  /** 새 설정이 미뤄졌는데 도는 Pod 의 시작 실패를 runner 가 관찰했고 하던 일이 없으면(상태·보고 시각 없음) 기다리지 않고 바로 적용한다(WP-2000). */
  @Test
  void desired_whenObservedFailedAndNoWork_applyNowTrue() throws Exception {
    setObserved(a1, fx.generationOf(a1) - 1, null, "IDLE");
    setPhase(a1, "FAILED", null);
    assertThat(applyNowOfA1()).isTrue();
  }

  /** 상태가 비고 남은 보고가 지금 Pod 시작보다 30초 넘게 앞서면 옛 Pod 의 일이라 하던 일이 없는 것으로 본다(WP-2000). */
  @Test
  void desired_whenObservedFailedAndWorkReportOfOlderPod_applyNowTrue() throws Exception {
    OffsetDateTime started = OffsetDateTime.now().minusMinutes(5);
    setObserved(a1, fx.generationOf(a1) - 1, null, "IDLE");
    setPhase(a1, "FAILED", started);
    setReportedAt(a1, started.minusSeconds(31));
    assertThat(applyNowOfA1()).isTrue();
  }

  /** 시작 실패라도 AI 가 일하는 중(WORKING)이면 끊지 않는다(WP-2000). */
  @Test
  void desired_whenObservedFailedAndAgentWorking_applyNowFalse() throws Exception {
    setObserved(a1, fx.generationOf(a1) - 1, "WORKING", "IDLE");
    setPhase(a1, "FAILED", null);
    assertThat(applyNowOfA1()).isFalse();
  }

  /**
   * 일하던 Pod 가 같은 Pod 로 실패(CrashLoop)하면 칸을 다시 합치지 않아 저장 상태가 WORKING 으로 남는다 — 일하는 컨테이너는 턴마다 보고하므로 보고가
   * slot-stale-after(6시간)보다 오래됐으면 일이 없는 것으로 보고 바로 적용한다(WP-2000).
   */
  @Test
  void desired_whenObservedFailedAndWorkReportOlderThanStaleAfter_applyNowTrue() throws Exception {
    setObserved(a1, fx.generationOf(a1) - 1, "WORKING", "IDLE");
    setPhase(a1, "FAILED", null);
    setReportedAt(a1, OffsetDateTime.now().minusHours(7));
    assertThat(applyNowOfA1()).isTrue();
  }

  /** 같은 상황이라도 WORKING 보고가 방금이면 일하는 중으로 보아 끊지 않는다(WP-2000). */
  @Test
  void desired_whenObservedFailedAndRecentWorkReport_applyNowFalse() throws Exception {
    setObserved(a1, fx.generationOf(a1) - 1, "WORKING", "IDLE");
    setPhase(a1, "FAILED", null);
    setReportedAt(a1, OffsetDateTime.now());
    assertThat(applyNowOfA1()).isFalse();
  }

  /** 이슈에서 막힌(BLOCKED) 상태도 진행 중인 일이라 끊지 않는다(WP-2000). */
  @Test
  void desired_whenObservedFailedAndAgentBlockedOnIssue_applyNowFalse() throws Exception {
    setObserved(a1, fx.generationOf(a1) - 1, "BLOCKED", "IDLE");
    setPhase(a1, "FAILED", null);
    assertThat(applyNowOfA1()).isFalse();
  }

  /**
   * 상태가 비고 남은 보고만 있는데(최근 것) Pod 시작 시각을 모르면 그 보고가 옛 Pod 것인지 알 수 없어 기다린다(WP-2000). 오래된 보고는 상한 규칙이 따로
   * 다룬다.
   */
  @Test
  void desired_whenObservedFailedAndLeftoverReportWithoutPodStart_applyNowFalse() throws Exception {
    setObserved(a1, fx.generationOf(a1) - 1, null, "IDLE");
    setPhase(a1, "FAILED", null);
    setReportedAt(a1, OffsetDateTime.now().minusMinutes(5));
    assertThat(applyNowOfA1()).isFalse();
  }

  /**
   * 남은 보고가 slot-stale-after(6시간)보다 오래되면 Pod 시작 시각을 몰라도 하던 일이 없다고 본다 — 보고가 그만큼 끊긴 AI 를 계속 기다리지 않도록
   * 하는 WP-2000 상한.
   */
  @Test
  void desired_whenObservedFailedAndExpiredLeftoverReportWithoutPodStart_applyNowTrue()
      throws Exception {
    setObserved(a1, fx.generationOf(a1) - 1, null, "IDLE");
    setPhase(a1, "FAILED", null);
    setReportedAt(a1, OffsetDateTime.now().minusHours(7));
    assertThat(applyNowOfA1()).isTrue();
  }

  /** 지금 generation 을 반영한 뒤의 실패는 미룬 설정이 없다 — 바로 적용할 것도 없다(WP-2000). */
  @Test
  void desired_whenObservedFailedAtCurrentGeneration_applyNowFalse() throws Exception {
    setObserved(a1, fx.generationOf(a1), null, "IDLE");
    setPhase(a1, "FAILED", null);
    assertThat(applyNowOfA1()).isFalse();
  }

  /** 차단 기록이 없으면 AI 상태가 없어도 기다린다 — 평소 동작 그대로(WP-1969). */
  @Test
  void desired_whenNoBlockAndNoAgentState_applyNowFalse() throws Exception {
    setObserved(a1, fx.generationOf(a1) - 1, null, "IDLE");
    assertThat(applyNowOfA1()).isFalse();
  }

  /** 지금 Pod 보다 30초 넘게 앞선 Pod 의 차단은 옛 것이라 믿지 않는다(WP-1969). */
  @Test
  void desired_whenBlockFromOlderPod_applyNowFalse() throws Exception {
    long behind = fx.generationOf(a1) - 1;
    OffsetDateTime reported = OffsetDateTime.now().minusMinutes(1);
    setObserved(a1, behind, null, "IDLE");
    setBlock(a1, behind, reported.minusSeconds(31), reported);
    assertThat(applyNowOfA1()).isFalse();
  }

  /**
   * 끝에서 끝까지(WP-1969) — 컨테이너 재시작 전에 일하던 칸(T1)이 남은 채 새 컨테이너(T2)가 시작에 실패해 진짜 차단 보고가 오고, 그 뒤 관리자가 쉴 때
   * 적용으로 설정을 저장하면 runner 에 지금 적용으로 내려간다.
   */
  @Test
  void desired_afterContainerRestartBlockedThenSettingSaved_applyNowTrue() throws Exception {
    long running = fx.generationOf(a1);
    OffsetDateTime t1 = OffsetDateTime.now().minusMinutes(10);
    OffsetDateTime t2 = t1.plusMinutes(5);
    setObserved(a1, running, "WORKING", "IDLE");
    dsl.update(AGENT_RUNTIME_SETTING)
        .set(AGENT_RUNTIME_SETTING.REPORTED_POD_STARTED_AT, t1)
        .set(AGENT_RUNTIME_SETTING.AGENT_ISSUE_KEY, "WP-1")
        .where(AGENT_RUNTIME_SETTING.AGENT_USER_ID.eq(a1))
        .execute();
    slots.upsert(a1, "WP", AgentState.WORKING, "WP-1", null, t1.plusSeconds(5), t1, null);
    String aiKey = keyService.issueManaged(a1, 1L, null, null, "L1").plaintext();

    reportPane(aiKey, "\"state\":\"BLOCKED\",\"message\":\"시작 실패\"", running, t2);
    settingService.put(
        admin,
        a1,
        new PutAgentRuntimeSettingRequest(
            "claude-code", null, Map.of("model", "auto"), ApplyMode.IDLE));

    assertThat(fx.generationOf(a1)).isEqualTo(running + 1);
    assertThat(applyNowOfA1()).isTrue();

    // 같은 컨테이너가 회복해 OK 를 보내면 첫 상태 보고 전이라도 다시 띄우지 않는다.
    reportPane(aiKey, "\"state\":\"OK\"", running, t2);
    assertThat(applyNowOfA1()).isFalse();
  }

  /** 진입점처럼 칸 차단 보고를 보낸다(WP-1969) — AI 키 요청이 바꾼 테넌트는 되돌린다. */
  private void reportPane(String aiKey, String stateJson, long generation, OffsetDateTime pod)
      throws Exception {
    useTenant(1L);
    mvc.perform(
            put("/api/v1/agent-runtime/me/pane")
                .header("Authorization", "Bearer " + aiKey)
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    "{"
                        + stateJson
                        + ",\"generation\":"
                        + generation
                        + ",\"podStartedAt\":\""
                        + pod
                        + "\"}"))
        .andExpect(status().isNoContent());
    useTenant(1L);
  }

  /** L1 토큰 → 켜져 있고 실제 위치가 L1(기본 따라가기)인 A1 만. 템플릿 값·설정·비밀값 참조·조회 주기·MCP 주소가 실린다. */
  @Test
  void desired_listsOnlyRunningAgentsOfThisLocation() throws Exception {
    desired(t1)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.locationId").value(l1))
        .andExpect(jsonPath("$.locationName").value("L1"))
        .andExpect(jsonPath("$.pollIntervalSeconds").value(300))
        .andExpect(jsonPath("$.mcpUrl").value("http://localhost:6090/mcp"))
        .andExpect(jsonPath("$.apiUrl").value("http://localhost:6060/api/v1"))
        .andExpect(jsonPath("$.agents.length()").value(1))
        .andExpect(jsonPath("$.agents[0].agentUserId").value(a1))
        .andExpect(jsonPath("$.agents[0].tenantId").value(1))
        .andExpect(jsonPath("$.agents[0].username").isNotEmpty())
        .andExpect(jsonPath("$.agents[0].generation").value(fx.generationOf(a1)))
        .andExpect(
            jsonPath("$.agents[0].image")
                .value("docker.io/iacloudops/genia-works-agent-claude-code:latest"))
        .andExpect(jsonPath("$.agents[0].resources.cpuRequest").value("2"))
        .andExpect(jsonPath("$.agents[0].sidecars[0].name").value("dind"))
        .andExpect(jsonPath("$.agents[0].plugins[0].name").value("genia-works"))
        .andExpect(jsonPath("$.agents[0].config.model").value("opus"))
        .andExpect(jsonPath("$.agents[0].secrets[?(@.name=='repos')].source").value("WORKS"))
        .andExpect(jsonPath("$.agents[0].secrets[?(@.name=='github')]").isEmpty());

    desired(t2)
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.agents.length()").value(1))
        .andExpect(jsonPath("$.agents[0].agentUserId").value(a2));
  }

  /** 쉴 때 적용인데 AI 가 일하는 중이면 지금 바꾸지 않는다. */
  @Test
  void desired_whenGenerationAheadAndApplyModeIdleAndAgentWorking_applyNowFalse() throws Exception {
    setObserved(a1, fx.generationOf(a1) - 1, "WORKING", "IDLE");
    assertThat(applyNowOfA1()).isFalse();
  }

  /** 쉴 때 적용이고 AI 가 쉬는 중이면 지금 바꾼다. */
  @Test
  void desired_whenGenerationAheadAndApplyModeIdleAndAgentIdle_applyNowTrue() throws Exception {
    setObserved(a1, fx.generationOf(a1) - 1, "IDLE", "IDLE");
    assertThat(applyNowOfA1()).isTrue();
  }

  /** 바로 적용이면 AI 가 일하는 중이어도 지금 바꾼다. */
  @Test
  void desired_whenGenerationAheadAndApplyModeNow_applyNowTrue() throws Exception {
    setObserved(a1, fx.generationOf(a1) - 1, "WORKING", "NOW");
    assertThat(applyNowOfA1()).isTrue();
  }

  /** 한 번도 뜬 적이 없으면(관찰 generation 없음) 지금 띄운다. */
  @Test
  void desired_whenGenerationAheadAndNeverObserved_applyNowTrue() throws Exception {
    setObserved(a1, null, null, "IDLE");
    assertThat(applyNowOfA1()).isTrue();
  }

  /** 이미 반영된 generation 이면 바꿀 것이 없다(바로 적용이어도). */
  @Test
  void desired_whenUpToDate_applyNowFalse() throws Exception {
    setObserved(a1, fx.generationOf(a1), "IDLE", "NOW");
    assertThat(applyNowOfA1()).isFalse();
  }

  /** 재발급으로 회수된 옛 토큰은 401. */
  @Test
  void desired_withRevokedToken_returns401() throws Exception {
    TenantContext.set(1L);
    String fresh = locationService.rotateToken(admin, l1).plaintextToken();

    desired(t1).andExpect(status().isUnauthorized());
    desired(fresh).andExpect(status().isOk());
  }

  /**
   * WP-1431: Bearer scheme 은 대소문자 무관(RFC 7235) — {@code bearer rt_…}·{@code BEARER rt_…} 도 인증된다. 다른
   * scheme({@code Basic rt_…})은 여전히 401.
   */
  @Test
  void desired_withCaseInsensitiveBearerScheme_authenticates() throws Exception {
    for (String scheme : List.of("bearer ", "BEARER ")) {
      useTenant(1L);
      mvc.perform(get(BASE + "/desired").header("Authorization", scheme + t1))
          .andExpect(status().isOk())
          .andExpect(jsonPath("$.locationId").value(l1));
    }
    mvc.perform(get(BASE + "/desired").header("Authorization", "Basic " + t1))
        .andExpect(status().isUnauthorized());
  }

  /** 모르는 토큰·토큰 없음은 401. */
  @Test
  void desired_withUnknownOrMissingToken_returns401() throws Exception {
    desired("rt_nope").andExpect(status().isUnauthorized());
    mvc.perform(get(BASE + "/desired")).andExpect(status().isUnauthorized());
  }

  /** 다른 워크스페이스 위치의 토큰은 그 워크스페이스의 AI 만 본다 — 테넌트 1 의 AI 는 나오지 않는다. */
  @Test
  void desired_withOtherTenantToken_doesNotLeak() throws Exception {
    long tenant2 = TestFixtures.createTenant(dsl, "ACTIVE");
    useTenant(tenant2);
    long admin2 = TestFixtures.activeMemberOfCurrentTenant(dsl, TestFixtures.createHuman(dsl));
    var loc = locationService.create(admin2, new CreateAgentLocationRequest("남의 위치", null, 3));
    long other =
        TestFixtures.activeMemberOfCurrentTenant(dsl, TestFixtures.createAgentNoToken(dsl));
    settingService.put(
        admin2, other, new PutAgentRuntimeSettingRequest("claude-code", null, Map.of(), null));
    settingService.start(admin2, other);

    JsonNode body =
        fx.json(
            runner(get(BASE + "/desired"), loc.plaintextToken(), tenant2)
                .andExpect(status().isOk()));

    assertThat(body.get("locationId").asLong()).isEqualTo(loc.location().id());
    assertThat(body.get("agents")).hasSize(1);
    assertThat(body.at("/agents/0/agentUserId").asLong()).isEqualTo(other);
    assertThat(body.at("/agents/0/tenantId").asLong()).isEqualTo(tenant2);
  }

  /** runner 토큰은 runner 경로 밖에서 인증되지 않는다 — 401. */
  @Test
  void userApi_withRunnerToken_returns401() throws Exception {
    runner(get("/api/v1/users/me"), t1, 1L).andExpect(status().isUnauthorized());
  }

  /** 사람 JWT 로는 runner 경로에 닿지 않는다 — 403. */
  @Test
  void runnerApi_withUserJwt_returns403() throws Exception {
    String jwt = jwtTokenProvider.generateAccessToken(admin, "admin", 1L);
    TenantContext.set(1L);
    mvc.perform(get(BASE + "/desired").header("Authorization", "Bearer " + jwt))
        .andExpect(status().isForbidden());
    TenantContext.set(1L);
    mvc.perform(
            get(BASE + "/desired")
                .with(
                    authentication(
                        WebSessionAuth.of(
                            admin, List.of(new SimpleGrantedAuthority("user:write"))))))
        .andExpect(status().isForbidden());
  }

  /** 관찰 보고가 관찰 칸을 채워 관리자 화면의 상태·관찰 값에 보인다. generation 은 그대로. */
  @Test
  void observed_updatesObservedColumns() throws Exception {
    long g = fx.generationOf(a1);

    observed(
            t1,
            "{\"agents\":[{\"agentUserId\":"
                + a1
                + ",\"observedGeneration\":"
                + g
                + ",\"phase\":\"RUNNING\",\"cpuMillicores\":1200,\"memoryBytes\":1048576}]}")
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.updated").value(1))
        .andExpect(jsonPath("$.ignored.length()").value(0));

    TenantContext.set(1L);
    mvc.perform(
            get("/api/v1/admin/agents/" + a1 + "/runtime-setting")
                .with(
                    authentication(
                        WebSessionAuth.of(
                            admin, List.of(new SimpleGrantedAuthority("user:write"))))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.status").value("RUNNING"))
        .andExpect(jsonPath("$.generation").value(g))
        .andExpect(jsonPath("$.observed.cpuMillicores").value(1200))
        .andExpect(jsonPath("$.observed.memoryBytes").value(1048576))
        .andExpect(jsonPath("$.observed.observedAt").isNotEmpty());
  }

  /**
   * 새 설정(generation)을 반영하다 실패한 보고(옛 Pod observedGeneration 은 한 단계 뒤, failedGeneration = 지금)는 FAILED
   * 와 사유로 보이고(WP-2019), 이어 failedGeneration 없는 정상 보고가 오면 저장 칸이 지워진다. failedGeneration 없는 같은 보고(옛
   * runner)는 FAILED 가 아니다.
   */
  @Test
  void observed_failedGenerationShowsFailedAndClearsOnNextReport() throws Exception {
    long g = fx.generationOf(a1);
    String base = "{\"agents\":[{\"agentUserId\":" + a1 + ",\"observedGeneration\":" + (g - 1);
    OffsetDateTime podStart = OffsetDateTime.now().minusMinutes(5);
    String started = ",\"startedAt\":\"" + podStart + "\"";

    // 옛 runner — failedGeneration 없음: 옛 요청 실패로 가려 FAILED 가 아니다.
    observed(t1, base + ",\"phase\":\"FAILED\",\"message\":\"허용 밖 이미지\"" + started + "}]}")
        .andExpect(status().isOk());
    assertThat(adminStatusOf(a1)).isNotEqualTo("FAILED");

    // 새 runner — failedGeneration = 지금 generation: FAILED 와 사유.
    observed(
            t1,
            base
                + ",\"phase\":\"FAILED\",\"message\":\"허용 밖 이미지\",\"failedGeneration\":"
                + g
                + started
                + "}]}")
        .andExpect(status().isOk());
    assertThat(adminStatusOf(a1)).isEqualTo("FAILED");
    // 관리자 상세의 observed.message 가 보고한 사유 문구다(관리 조회는 테넌트 컨텍스트가 필요하다).
    TenantContext.set(1L);
    mvc.perform(
            get("/api/v1/admin/agents/" + a1 + "/runtime-setting")
                .with(
                    authentication(
                        WebSessionAuth.of(
                            admin, List.of(new SimpleGrantedAuthority("user:write"))))))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.observed.message").value("허용 밖 이미지"))
        // 관찰 generation 이 뒤처졌어도 runner 가 이 generation 을 시도해 실패했으니 적용 안내(pendingApply)는 없다(WP-2019).
        .andExpect(jsonPath("$.pendingApply").doesNotExist());
    assertThat(
            dsl.select(AGENT_RUNTIME_SETTING.FAILED_GENERATION)
                .from(AGENT_RUNTIME_SETTING)
                .where(AGENT_RUNTIME_SETTING.AGENT_USER_ID.eq(a1))
                .fetchOne(0, Long.class))
        .isEqualTo(g);

    // 이어 RUNNING·failedGeneration 없음 — 저장 칸이 null 로 지워진다.
    observed(t1, base + ",\"phase\":\"RUNNING\"" + started + "}]}").andExpect(status().isOk());
    assertThat(adminStatusOf(a1)).isNotEqualTo("FAILED");
    assertThat(
            dsl.select(AGENT_RUNTIME_SETTING.FAILED_GENERATION)
                .from(AGENT_RUNTIME_SETTING)
                .where(AGENT_RUNTIME_SETTING.AGENT_USER_ID.eq(a1))
                .fetchOne(0, Long.class))
        .isNull();
  }

  /** 설정 행에 저장된 관찰 접속 칸(WP-3034). */
  private org.jooq.Record2<String, OffsetDateTime> observedConnectionOf(long agent) {
    return dsl.select(
            AGENT_RUNTIME_SETTING.OBSERVED_CONNECTION,
            AGENT_RUNTIME_SETTING.OBSERVED_CONNECTION_SINCE)
        .from(AGENT_RUNTIME_SETTING)
        .where(AGENT_RUNTIME_SETTING.AGENT_USER_ID.eq(agent))
        .fetchOne();
  }

  /**
   * WP-3034: 보고의 connection·connectionSince 를 저장하고, connection 을 빼고 보고하면 저장 칸이
   * 지워진다(failedGeneration 과 같이 보고 값 그대로 덮어쓴다 — 회복·옛 runner).
   */
  @Test
  void observed_withoutConnection_clearsStoredConnection() throws Exception {
    long g = fx.generationOf(a1);
    String base =
        "{\"agents\":[{\"agentUserId\":"
            + a1
            + ",\"observedGeneration\":"
            + g
            + ",\"phase\":\"RUNNING\"";
    OffsetDateTime since = OffsetDateTime.now().minusMinutes(3);

    observed(
            t1,
            base + ",\"connection\":\"CONNECT_FAILED\",\"connectionSince\":\"" + since + "\"}]}")
        .andExpect(status().isOk());
    assertThat(observedConnectionOf(a1).value1()).isEqualTo("CONNECT_FAILED");
    assertThat(observedConnectionOf(a1).value2()).isNotNull();

    observed(t1, base + "}]}").andExpect(status().isOk());
    assertThat(observedConnectionOf(a1).value1()).isNull();
    assertThat(observedConnectionOf(a1).value2()).isNull();
  }

  /** WP-3034: 모르는 connection 값은 DB 제약 위반(500)이 아니라 400 이다. */
  @Test
  void observed_unknownConnection_returns400() throws Exception {
    observed(
            t1,
            "{\"agents\":[{\"agentUserId\":"
                + a1
                + ",\"phase\":\"RUNNING\",\"connection\":\"WHATEVER\"}]}")
        .andExpect(status().isBadRequest());
  }

  /** 설정 행에 저장된 관찰 Pod 정체(WP-1968). */
  private String observedPodUidOf(long agent) {
    return dsl.selectFrom(AGENT_RUNTIME_SETTING)
        .where(AGENT_RUNTIME_SETTING.AGENT_USER_ID.eq(agent))
        .fetchOne(AGENT_RUNTIME_SETTING.OBSERVED_POD_UID);
  }

  /**
   * WP-1968: 관찰 보고의 Pod 정체(podUid)를 설정 행에 저장한다 — 다음 작업이 이 값으로 보고의 주인을 가려, 노드 시계가 어긋나도 새 Pod 보고가
   * 버려지지 않게 한다.
   */
  @Test
  void observed_savesPodUidOnSettingRow() throws Exception {
    observed(
            t1,
            "{\"agents\":[{\"agentUserId\":"
                + a1
                + ",\"phase\":\"RUNNING\",\"podUid\":\"pod-alpha\"}]}")
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.updated").value(1));

    assertThat(observedPodUidOf(a1)).isEqualTo("pod-alpha");
  }

  /** WP-1968: podUid 없는 보고(옛 runner·일시 오류)는 지난 정체를 지우지 않는다 — coalesce 로 지난 값을 지킨다. */
  @Test
  void observed_withoutPodUid_keepsPreviousPodUid() throws Exception {
    observed(
            t1,
            "{\"agents\":[{\"agentUserId\":"
                + a1
                + ",\"phase\":\"RUNNING\",\"podUid\":\"pod-alpha\"}]}")
        .andExpect(status().isOk());

    observed(t1, "{\"agents\":[{\"agentUserId\":" + a1 + ",\"phase\":\"RUNNING\"}]}")
        .andExpect(status().isOk());

    assertThat(observedPodUidOf(a1)).isEqualTo("pod-alpha");
  }

  /** 설정 행의 AI 상태(agent_state)를 직접 읽는다 — 관찰 정체 판정이 옛 Pod 보고 상태를 지우는지 단언하기 위해(WP-1968). */
  private String agentStateOf(long agent) {
    return dsl.selectFrom(AGENT_RUNTIME_SETTING)
        .where(AGENT_RUNTIME_SETTING.AGENT_USER_ID.eq(agent))
        .fetchOne(AGENT_RUNTIME_SETTING.AGENT_STATE);
  }

  /**
   * WP-1968: 관찰 정체(podUid)가 지난 정체와 바뀌면(새 Pod) 옛 Pod 가 보고한 agent_state 를 지운다 — 옛 Pod 의 「쉬는 중」이 새 Pod
   * 를 바로 갈아치우지 않게. 정체를 A 로 먼저 잡은 뒤 상태를 심어, 최초 관찰(정체 없음→A)이 아니라 「바뀜(A→B)」만으로 지워짐을 단언한다. 보고는
   * phase·podUid 만 싣는다 — startedAt·observedGeneration 없이는 reportedByNewPod 가드(AI 보고가 그 Pod 시작 뒤면
   * 남긴다)와 다른 새 Pod 조건이 개입할 여지가 없어 정체 변경이 유일한 근거가 된다.
   */
  @Test
  void observed_podUidChange_clearsAgentStateReportedByOldPod() throws Exception {
    // 정체를 A 로 잡는다 — 관찰 정체가 없는 행에 심은 상태는 최초 관찰(null→A)만으로도 지워져 바뀜을 따로 단언할 수 없게 된다.
    observed(
            t1,
            "{\"agents\":[{\"agentUserId\":"
                + a1
                + ",\"phase\":\"RUNNING\",\"podUid\":\"pod-a\"}]}")
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.updated").value(1));
    // 옛 Pod A 가 보고한 것처럼 상태를 심는다(관찰 정체는 그대로 A).
    setObserved(a1, fx.generationOf(a1), "WORKING", "NOW");
    assertThat(agentStateOf(a1)).isEqualTo("WORKING");

    // 정체가 B 로 바뀌면 새 Pod — 심어 둔 상태가 지워진다(정체 조건이 없으면 유지돼 빨간 불이 된다).
    observed(
            t1,
            "{\"agents\":[{\"agentUserId\":"
                + a1
                + ",\"phase\":\"RUNNING\",\"podUid\":\"pod-b\"}]}")
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.updated").value(1));
    assertThat(agentStateOf(a1)).isNull();
  }

  /**
   * WP-1968: 같은 정체(podUid)를 반복 관찰하면 새 Pod 가 아니라서 심어 둔 agent_state 가 유지된다 — 정체 비교가 값이 다를 때만 새 Pod 로
   * 보는지(같은 정체를 과잉 정리하지 않는지) 단언한다. 최초 관찰이 상태를 지우지 않도록 정체를 먼저 잡은 뒤 상태를 심는다.
   */
  @Test
  void observed_samePodUid_keepsAgentState() throws Exception {
    observed(
            t1,
            "{\"agents\":[{\"agentUserId\":"
                + a1
                + ",\"phase\":\"RUNNING\",\"podUid\":\"pod-a\"}]}")
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.updated").value(1));
    setObserved(a1, fx.generationOf(a1), "WORKING", "NOW");
    assertThat(agentStateOf(a1)).isEqualTo("WORKING");

    // 같은 정체를 다시 관찰해도 상태는 그대로다.
    observed(
            t1,
            "{\"agents\":[{\"agentUserId\":"
                + a1
                + ",\"phase\":\"RUNNING\",\"podUid\":\"pod-a\"}]}")
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.updated").value(1));
    assertThat(agentStateOf(a1)).isEqualTo("WORKING");
  }

  /** 꺼진 AI(desired STOP)라도 이 위치의 AI 면 정지 보고를 받는다 — 상태가 「끄는 중」에 머물지 않게. */
  @Test
  void observed_acceptsStoppedReportForStoppedAgentOfThisLocation() throws Exception {
    observed(t1, "{\"agents\":[{\"agentUserId\":" + a3 + ",\"phase\":\"STOPPED\"}]}")
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.updated").value(1));
  }

  /** 다른 위치의 AI·없는 AI 는 ignored 로 돌려주고 행을 고치지 않는다. */
  @Test
  void observed_ignoresAgentsOfOtherLocation() throws Exception {
    observed(
            t1,
            "{\"agents\":[{\"agentUserId\":"
                + a2
                + ",\"observedGeneration\":99,\"phase\":\"FAILED\"},{\"agentUserId\":999999999,\"phase\":\"RUNNING\"}]}")
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.updated").value(0))
        .andExpect(jsonPath("$.ignored[0]").value(a2))
        .andExpect(jsonPath("$.ignored[1]").value(999999999));

    var row =
        dsl.selectFrom(AGENT_RUNTIME_SETTING)
            .where(AGENT_RUNTIME_SETTING.AGENT_USER_ID.eq(a2))
            .fetchOne();
    assertThat(row.getObservedGeneration()).isNull();
    assertThat(row.getPhase()).isNull();
  }

  /** 관리 조회로 본 AI 의 상태(OFF·STOPPING·RUNNING 등). */
  private String adminStatusOf(long agent) throws Exception {
    TenantContext.set(1L);
    MvcResult r =
        mvc.perform(
                get("/api/v1/admin/agents/" + agent + "/runtime-setting")
                    .with(
                        authentication(
                            WebSessionAuth.of(
                                admin, List.of(new SimpleGrantedAuthority("user:write"))))))
            .andExpect(status().isOk())
            .andReturn();
    return om.readTree(r.getResponse().getContentAsString()).get("status").asText();
  }

  /** a2 를 끈 뒤 위치가 newLocationId 로 바뀌었으나 옛 위치 Pod 는 아직 도는 모양으로 행을 맞춘다(WP-1751). */
  private void stoppedAgentMovedTo(Long newLocationId) {
    dsl.update(AGENT_RUNTIME_SETTING)
        .set(AGENT_RUNTIME_SETTING.DESIRED, "STOP")
        .set(AGENT_RUNTIME_SETTING.PHASE, "RUNNING")
        .set(AGENT_RUNTIME_SETTING.LOCATION_ID, newLocationId)
        .where(AGENT_RUNTIME_SETTING.AGENT_USER_ID.eq(a2))
        .execute();
  }

  /** WP-1751: 꺼진 AI 의 위치가 바뀌어도 옛 위치 runner 의 정지 보고를 받는다. 켜진 AI 는 여전히 현재 위치 보고만 받는다. */
  @Test
  void observed_acceptsReportFromOldLocationForStoppedAgent() throws Exception {
    stoppedAgentMovedTo(l1);

    observed(
            t2,
            "{\"agents\":[{\"agentUserId\":"
                + a2
                + ",\"phase\":\"STOPPED\"},{\"agentUserId\":"
                + a1
                + ",\"phase\":\"RUNNING\"}]}")
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.updated").value(1))
        .andExpect(jsonPath("$.ignored.length()").value(1))
        .andExpect(jsonPath("$.ignored[0]").value(a1));

    var row =
        dsl.selectFrom(AGENT_RUNTIME_SETTING)
            .where(AGENT_RUNTIME_SETTING.AGENT_USER_ID.eq(a2))
            .fetchOne();
    assertThat(row.getPhase()).isEqualTo("STOPPED");
    assertThat(adminStatusOf(a2)).isEqualTo("OFF");
  }

  /**
   * WP-1751: 옛 위치 Pod 가 아직 도는 동안은 「끄는 중」, 정지 보고가 오면 꺼짐. 다른 위치의 정지 보고가 아닌 phase(RUNNING)는 받지 않는다 —
   * 옮기기 전 행의 RUNNING 이 남아 「끄는 중」으로 보인다.
   */
  @Test
  void observed_keepsStoppingWhileOldLocationPodStillRunning() throws Exception {
    stoppedAgentMovedTo(l1);

    observed(t2, "{\"agents\":[{\"agentUserId\":" + a2 + ",\"phase\":\"RUNNING\"}]}")
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.updated").value(0))
        .andExpect(jsonPath("$.ignored[0]").value(a2));
    assertThat(adminStatusOf(a2)).isEqualTo("STOPPING");

    observed(t2, "{\"agents\":[{\"agentUserId\":" + a2 + ",\"phase\":\"STOPPING\"}]}")
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.updated").value(1));
    assertThat(adminStatusOf(a2)).isEqualTo("STOPPING");

    observed(t2, "{\"agents\":[{\"agentUserId\":" + a2 + ",\"phase\":\"STOPPED\"}]}")
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.updated").value(1));
    assertThat(adminStatusOf(a2)).isEqualTo("OFF");
  }

  /**
   * WP-1751: 옛 위치가 기본 위치(location_id NULL, t1)였던 꺼진 AI 가 명시 위치 l2 로 옮겨져도 t1 의 정지 보고를 받는다(isDefault
   * 분기).
   */
  @Test
  void observed_acceptsReportFromDefaultLocationForStoppedAgentMovedToExplicit() throws Exception {
    stoppedAgentMovedTo(l2);

    observed(t1, "{\"agents\":[{\"agentUserId\":" + a2 + ",\"phase\":\"STOPPED\"}]}")
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.updated").value(1))
        .andExpect(jsonPath("$.ignored.length()").value(0));
    assertThat(adminStatusOf(a2)).isEqualTo("OFF");
  }

  /** WP-1751: 켜진 채 다른 위치로 옮겨진 AI 에 대한 옛 위치의 보고는 여전히 무시한다. */
  @Test
  void observed_ignoresOldLocationReportForRunningAgentMovedElsewhere() throws Exception {
    dsl.update(AGENT_RUNTIME_SETTING)
        .set(AGENT_RUNTIME_SETTING.LOCATION_ID, l1)
        .set(AGENT_RUNTIME_SETTING.PHASE, "RUNNING")
        .set(
            AGENT_RUNTIME_SETTING.OBSERVED_GENERATION,
            dsl.select(AGENT_RUNTIME_SETTING.GENERATION)
                .from(AGENT_RUNTIME_SETTING)
                .where(AGENT_RUNTIME_SETTING.AGENT_USER_ID.eq(a2))
                .asField())
        .where(AGENT_RUNTIME_SETTING.AGENT_USER_ID.eq(a2))
        .execute();

    observed(t2, "{\"agents\":[{\"agentUserId\":" + a2 + ",\"phase\":\"STOPPED\"}]}")
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.updated").value(0))
        .andExpect(jsonPath("$.ignored[0]").value(a2));

    var row =
        dsl.selectFrom(AGENT_RUNTIME_SETTING)
            .where(AGENT_RUNTIME_SETTING.AGENT_USER_ID.eq(a2))
            .fetchOne();
    assertThat(row.getPhase()).isEqualTo("RUNNING");
  }

  /** phase 는 다섯 값만 — 틀린 값은 400(DB 제약 500 이 아니라). */
  @Test
  void observed_withUnknownPhase_returns400() throws Exception {
    observed(t1, "{\"agents\":[{\"agentUserId\":" + a1 + ",\"phase\":\"EXPLODED\"}]}")
        .andExpect(status().isBadRequest());
  }

  /**
   * 변경 스트림 — 연결하면 connected 코멘트를 받고, A1 설정이 바뀌면 커밋 뒤에 L1 스트림에만 agent-runtime.changed 가 간다. 테스트
   * 트랜잭션은 커밋되지 않으므로 등록된 커밋 뒤 작업을 직접 돌린다.
   */
  @Test
  void events_receivesChangedForOwnLocationOnly() throws Exception {
    MvcResult s1 =
        runner(get(BASE + "/events"), t1, 1L).andExpect(request().asyncStarted()).andReturn();
    MvcResult s2 =
        runner(get(BASE + "/events"), t2, 1L).andExpect(request().asyncStarted()).andReturn();
    assertThat(s1.getResponse().getContentAsString()).contains(":connected");
    assertThat(sseRegistry.connectionCount(1L, l1)).isEqualTo(1);
    assertThat(sseRegistry.connectionCount(1L, l2)).isEqualTo(1);

    TenantContext.set(1L);
    settingService.stop(admin, a1);
    // 커밋 전에는 보내지 않는다.
    assertThat(s1.getResponse().getContentAsString()).doesNotContain("agent-runtime.changed");
    TransactionSynchronizationManager.getSynchronizations()
        .forEach(TransactionSynchronization::afterCommit);

    assertThat(s1.getResponse().getContentAsString())
        .contains("event:agent-runtime.changed")
        .contains("{\"locationId\":" + l1 + "}");
    assertThat(s2.getResponse().getContentAsString()).doesNotContain("agent-runtime.changed");
    sseRegistry.closeAll(1L, l1);
    sseRegistry.closeAll(1L, l2);
  }

  /**
   * WP-1280 — 관찰 보고의 metricsAvailable 을 위치에 적는다. 값이 없는 보고(일시 오류·옛 runner)는 마지막 값을 두고, 다른 위치에는 번지지
   * 않는다.
   */
  @Test
  void observed_recordsMetricsAvailableOnLocation() throws Exception {
    // 아직 보고 전 — 모름
    assertThat(locationService.get(l1).metricsAvailable()).isNull();

    observed(t1, "{\"agents\":[],\"metricsAvailable\":false}").andExpect(status().isOk());
    assertThat(locationService.get(l1).metricsAvailable()).isFalse();
    assertThat(locationService.get(l2).metricsAvailable()).isNull();

    // 값이 없는 보고는 마지막 값을 그대로 둔다
    observed(t1, "{\"agents\":[]}").andExpect(status().isOk());
    assertThat(locationService.get(l1).metricsAvailable()).isFalse();

    observed(t1, "{\"agents\":[],\"metricsAvailable\":true}").andExpect(status().isOk());
    assertThat(locationService.get(l1).metricsAvailable()).isTrue();
  }

  /**
   * WP-1819 — 관찰 보고의 quota.capacity 를 위치에 적는다. quota 가 없는 보고(일시 오류·옛 runner)는 저장값을 두고, capacity
   * null 은 「쿼터 없음」으로 지운다.
   */
  @Test
  void observed_recordsQuotaCapacityOnLocation() throws Exception {
    assertThat(locationService.get(l1).quotaCapacity()).isNull();

    observed(t1, "{\"agents\":[],\"quota\":{\"capacity\":2}}").andExpect(status().isOk());
    assertThat(locationService.get(l1).quotaCapacity()).isEqualTo(2);
    assertThat(locationService.get(l2).quotaCapacity()).isNull();

    // quota 가 없는 보고는 저장값을 그대로 둔다
    observed(t1, "{\"agents\":[]}").andExpect(status().isOk());
    assertThat(locationService.get(l1).quotaCapacity()).isEqualTo(2);

    // capacity null = 쿼터 없음
    observed(t1, "{\"agents\":[],\"quota\":{\"capacity\":null}}").andExpect(status().isOk());
    assertThat(locationService.get(l1).quotaCapacity()).isNull();
  }

  /** WP-1819 — 음수 capacity 는 중첩 quota 검증에 걸려 400 이다. */
  @Test
  void observed_rejectsNegativeQuotaCapacity() throws Exception {
    observed(t1, "{\"agents\":[],\"quota\":{\"capacity\":-1}}").andExpect(status().isBadRequest());
  }

  // ---- WP-2000: 관찰만으로 적용 판정이 NOW 로 바뀌면 runner 를 깨운다 ----

  /** runner 를 깨운 횟수(AgentRuntimeDesiredChanged) — SSE 로 「오지 않음」을 기다려 세지 않는다. */
  private long wakeups() {
    return appEvents.stream(AgentRuntimeDesiredChanged.class).count();
  }

  /** 반영하지 않은 설정이 쉴 때 적용으로 미뤄져 있고(관찰 generation = generation-1, RUNNING) 하던 일이 없는 상태로 맞춘다. */
  private void deferredIdle(long agent) {
    setObserved(agent, fx.generationOf(agent) - 1, null, "IDLE");
  }

  private String failedReport(long agent, long generation, String message) {
    return "{\"agents\":[{\"agentUserId\":"
        + agent
        + ",\"observedGeneration\":"
        + generation
        + ",\"phase\":\"FAILED\",\"message\":\""
        + message
        + "\"}]}";
  }

  /** 미뤄 둔 설정이 있고 일이 없는 AI 의 컨테이너가 시작에 실패했다고 관찰되면 runner 를 한 번 깨운다. */
  @Test
  void observed_whenFailureMakesApplyNow_wakesRunnerOnce() throws Exception {
    deferredIdle(a1);
    appEvents.clear();

    observed(t1, failedReport(a1, fx.generationOf(a1) - 1, "ErrImagePull"))
        .andExpect(status().isOk());

    assertThat(wakeups()).isEqualTo(1);
  }

  /**
   * FAILED·WORKING 인 채 보고만 오래돼 가다가 마지막 관찰 뒤 slot-stale-after 상한을 넘으면, 내용이 같은 다음 관찰 보고(60초 틱)도 판정이
   * 시간만으로 바뀐 것을 잡아 runner 를 한 번 깨운다(WP-2000). 「전」은 직전 관찰 시각(observed_at)으로 판정한다.
   */
  @Test
  void observed_whenWorkReportExpiresWithoutOtherChange_wakesRunnerOnce() throws Exception {
    setObserved(a1, fx.generationOf(a1) - 1, "WORKING", "IDLE");
    setPhase(a1, "FAILED", null);
    OffsetDateTime now = OffsetDateTime.now();
    // 보고는 6시간 30초 전 — 직전 관찰(60초 전) 시각엔 아직 상한 안, 지금은 상한 밖이다. 관찰 시각은 마지막에 맞춘다.
    setReportedAt(a1, now.minusHours(6).minusSeconds(30));
    dsl.update(AGENT_RUNTIME_SETTING)
        .set(AGENT_RUNTIME_SETTING.OBSERVED_AT, now.minusSeconds(60))
        .where(AGENT_RUNTIME_SETTING.AGENT_USER_ID.eq(a1))
        .execute();
    appEvents.clear();

    observed(t1, failedReport(a1, fx.generationOf(a1) - 1, "CrashLoopBackOff"))
        .andExpect(status().isOk());

    assertThat(wakeups()).isEqualTo(1);
    assertThat(applyNowOfA1()).isTrue();
  }

  /** 한 보고에서 AI 둘이 NOW 가 돼도 깨우기는 보고당 한 번이다. */
  @Test
  void observed_whenSeveralAgentsBecomeNow_wakesRunnerOncePerReport() throws Exception {
    long a4 = fx.runningAgent(null);
    deferredIdle(a1);
    deferredIdle(a4);
    appEvents.clear();

    String body =
        "{\"agents\":[{\"agentUserId\":"
            + a1
            + ",\"observedGeneration\":"
            + (fx.generationOf(a1) - 1)
            + ",\"phase\":\"FAILED\"},{\"agentUserId\":"
            + a4
            + ",\"observedGeneration\":"
            + (fx.generationOf(a4) - 1)
            + ",\"phase\":\"FAILED\"}]}";
    observed(t1, body).andExpect(status().isOk());

    assertThat(wakeups()).isEqualTo(1);
  }

  /** 이미 FAILED 로 NOW 였던 AI 는 실패 메시지만 바뀌어도 다시 깨우지 않는다. */
  @Test
  void observed_whenFailedMessageChangesOnly_doesNotWakeAgain() throws Exception {
    deferredIdle(a1);
    long g = fx.generationOf(a1) - 1;
    observed(t1, failedReport(a1, g, "ErrImagePull")).andExpect(status().isOk());
    appEvents.clear();

    observed(t1, failedReport(a1, g, "ImagePullBackOff")).andExpect(status().isOk());

    assertThat(wakeups()).isZero();
  }

  /** 하던 일이 있으면(WORKING) 실패로 관찰돼도 끊지 않아 깨우지 않는다. */
  @Test
  void observed_whenFailedButWorking_doesNotWake() throws Exception {
    setObserved(a1, fx.generationOf(a1) - 1, "WORKING", "IDLE");
    appEvents.clear();

    observed(t1, failedReport(a1, fx.generationOf(a1) - 1, "CrashLoopBackOff"))
        .andExpect(status().isOk());

    assertThat(wakeups()).isZero();
  }

  /**
   * 하던 일이 있는 AI 의 Pod 를 만들지 못한 실패(FAILED·시작 시각 없음)는 화면 판정(pending)이 쉴 때 → 지금으로 바뀌므로 화면 알림은 한 번
   * 나가지만, runner 판정(decide)은 일하는 AI 를 끊지 않아 그대로라 깨우지 않는다(WP-2000 코드 리뷰). 깨우기와 화면 알림이 서로 다른 판정을 읽는다.
   */
  @Test
  void observed_whenFailedWithoutPodButWorking_noticesScreenButDoesNotWake() throws Exception {
    setObserved(a1, fx.generationOf(a1) - 1, "WORKING", "IDLE");
    appEvents.clear();

    observed(t1, failedReport(a1, fx.generationOf(a1) - 1, "ErrImagePull"))
        .andExpect(status().isOk());

    assertThat(wakeups()).isZero();
    assertThat(
            appEvents.stream(ResourceChangedEvent.class)
                .filter(e -> AgentRuntimeChangeNotifier.RESOURCE_AGENT_RUNTIME.equals(e.resource()))
                .count())
        .isEqualTo(1);
  }

  /** 반영하지 않은 generation 이 없으면(관찰 = generation) 실패해도 할 일이 없어 깨우지 않는다. */
  @Test
  void observed_whenFailedAtUnappliedNone_doesNotWake() throws Exception {
    setObserved(a1, fx.generationOf(a1), null, "IDLE");
    appEvents.clear();

    observed(t1, failedReport(a1, fx.generationOf(a1), "ErrImagePull")).andExpect(status().isOk());

    assertThat(wakeups()).isZero();
  }

  /**
   * 이 보고가 현재 키의 교체 generation 을 확인하면 옛 키가 정리 유예로 줄지만, 「전」 판정은 줄이기 전 키 사슬로 해야 한다 — 줄인 뒤 사슬로 보면 옛 키가
   * 곧 만료라 이미 NOW 였던 것처럼 보여 깨우기를 놓친다.
   */
  @Test
  void observed_whenFailureConfirmsRotatedKey_wakesRunner() throws Exception {
    long g = fx.generationOf(a1);
    dsl.update(AGENT_RUNTIME_SETTING)
        .set(AGENT_RUNTIME_SETTING.GENERATION, g + 3)
        .where(AGENT_RUNTIME_SETTING.AGENT_USER_ID.eq(a1))
        .execute();
    long gen4 = g + 3;
    long gen3 = g + 2;
    long gen2 = g + 1;
    setObserved(a1, gen2, null, "IDLE");
    keyService.issueManaged(a1, 1L, null, null, "L1");
    keyService.issueManaged(a1, 1L, gen3, null, "L1");
    appEvents.clear();

    observed(t1, failedReport(a1, gen3, "ErrImagePull")).andExpect(status().isOk());

    assertThat(gen4).isGreaterThan(gen3);
    assertThat(wakeups()).isEqualTo(1);
  }
}
