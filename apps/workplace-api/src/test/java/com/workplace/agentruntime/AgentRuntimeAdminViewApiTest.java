package com.workplace.agentruntime;

import static com.workplace.jooq.Tables.AGENT_RUNTIME_SETTING;
import static com.workplace.jooq.Tables.AGENT_WORK;
import static com.workplace.jooq.Tables.PROJECT;
import static com.workplace.jooq.Tables.PROJECT_MEMBER;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.authentication;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.workplace.agentruntime.dto.CreateAgentLocationRequest;
import com.workplace.agentruntime.dto.PutAgentRuntimeSettingRequest;
import com.workplace.agentruntime.dto.UpdateAgentLocationRequest;
import com.workplace.agentruntime.outbound.AgentRuntimeChangeNotifier;
import com.workplace.agentruntime.service.AgentLocationService;
import com.workplace.agentruntime.service.AgentRuntimeSettingService;
import com.workplace.auth.service.AgentApiKeyService;
import com.workplace.global.realtime.ResourceChangedEvent;
import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.support.IssueSeeds;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import com.workplace.support.WebSessionAuth;
import com.workplace.user.outbound.TenantAdminAudienceResolver;
import java.time.OffsetDateTime;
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
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * WP-1254·1255 관리자 화면용 AI 실행 API 통합 테스트 — 실행 상태 요약(기본 위치는 이름 비움·템플릿 제목·관찰 메시지), AI 가 맡을 프로젝트(실제 멤버
 * + 연결된 저장소만), 관리자만 부를 수 있음, 그리고 실시간 변경 알림({@code resource.changed} — resource "agent-runtime")이
 * 화면에 보이는 것이 바뀔 때만 나가는지.
 *
 * <p>테스트는 트랜잭션을 되돌리므로 커밋 직전 디스패처는 돌지 않는다 — 발행된 {@link ResourceChangedEvent} 를 기록해 확인하고, 수신자는 리졸버를
 * 직접 불러 확인한다.
 */
@Transactional
@RecordApplicationEvents
class AgentRuntimeAdminViewApiTest extends IntegrationTestBase {

  private static final String RUNNER = "/api/v1/agent-runtime/runner";

  @Autowired MockMvc mvc;
  @Autowired DSLContext dsl;
  @Autowired ObjectMapper om;
  @Autowired AgentLocationService locationService;
  @Autowired AgentRuntimeSettingService settingService;
  @Autowired AgentApiKeyService keyService;
  @Autowired TenantAdminAudienceResolver adminAudience;
  @Autowired ApplicationEvents appEvents;
  @Autowired ProjectService projectService;
  @Autowired IssueRepository issueRepository;

  private long admin;
  private AgentRuntimeTestFixtures fx;
  private long l1;
  private String t1;
  private long l2;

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
    appEvents.clear();
  }

  /** 관리자(또는 지정한 사람) 웹 세션으로 부른다 — 필터가 TenantContext 를 비우므로 앞뒤로 다시 맞춘다. */
  private ResultActions call(long userId, MockHttpServletRequestBuilder b) throws Exception {
    TenantContext.set(1L);
    ResultActions r =
        mvc.perform(
            b.with(
                authentication(
                    WebSessionAuth.of(userId, List.of(new SimpleGrantedAuthority("user:write"))))));
    TenantContext.set(1L);
    return r;
  }

  /** runner 토큰으로 부른다. */
  private ResultActions runner(MockHttpServletRequestBuilder b) throws Exception {
    useTenant(1L);
    ResultActions r = mvc.perform(b.header("Authorization", "Bearer " + t1));
    useTenant(1L);
    return r;
  }

  /** runner 관찰 보고 한 건. */
  private void observed(long agent, long generation, String phase, int cpu) throws Exception {
    runner(
            post(RUNNER + "/observed")
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    "{\"agents\":[{\"agentUserId\":"
                        + agent
                        + ",\"observedGeneration\":"
                        + generation
                        + ",\"phase\":\""
                        + phase
                        + "\",\"cpuMillicores\":"
                        + cpu
                        + "}]}"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.updated").value(1));
  }

  /**
   * runner 관찰 보고 한 건에 접속 감시 결과(connection·connectionSince)와 메시지를 싣는다(WP-3034) — connection 이 null
   * 이면 키를 싣지 않는다(옛 runner·회복과 같다).
   */
  private void observedWithConnection(
      long agent, long generation, String phase, String connection, String message)
      throws Exception {
    String conn =
        connection == null
            ? ""
            : ",\"connection\":\""
                + connection
                + "\",\"connectionSince\":\""
                + OffsetDateTime.now()
                + "\"";
    runner(
            post(RUNNER + "/observed")
                .contentType(MediaType.APPLICATION_JSON)
                .content(
                    "{\"agents\":[{\"agentUserId\":"
                        + agent
                        + ",\"observedGeneration\":"
                        + generation
                        + ",\"phase\":\""
                        + phase
                        + "\",\"message\":\""
                        + message
                        + "\""
                        + conn
                        + "}]}"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.updated").value(1));
  }

  /** 관리자 요약 목록. */
  private JsonNode summaries() throws Exception {
    return fx.json(
        call(admin, get("/api/v1/admin/agent-runtime-summaries")).andExpect(status().isOk()));
  }

  /** AI 키로 상태 보고. */
  private void report(String key, String body) throws Exception {
    useTenant(1L);
    mvc.perform(
            put("/api/v1/agent-runtime/me/status")
                .header("Authorization", "Bearer " + key)
                .contentType(MediaType.APPLICATION_JSON)
                .content(body))
        .andExpect(status().isOk());
    useTenant(1L);
  }

  /** 기록된 agent-runtime 변경 알림들. */
  private List<ResourceChangedEvent> runtimeEvents() {
    return appEvents.stream(ResourceChangedEvent.class)
        .filter(e -> AgentRuntimeChangeNotifier.RESOURCE_AGENT_RUNTIME.equals(e.resource()))
        .toList();
  }

  private long newAgent() {
    return TestFixtures.activeMemberOfCurrentTenant(dsl, TestFixtures.createAgentNoToken(dsl));
  }

  /** 테넌트 1 에 프로젝트를 만든다(저장소 주소는 null 가능). */
  private long project(String key, String repositoryUrl, String branch) {
    TenantContext.set(1L);
    return dsl.insertInto(PROJECT)
        .set(PROJECT.KEY, key)
        .set(PROJECT.NAME, "프로젝트 " + key)
        .set(PROJECT.OWNER_ID, admin)
        .set(PROJECT.TYPE, "TEAM")
        .set(PROJECT.REPOSITORY_URL, repositoryUrl)
        .set(PROJECT.REPOSITORY_BRANCH, branch)
        .returning(PROJECT.ID)
        .fetchOne()
        .getId();
  }

  private void addProjectMember(long projectId, long userId) {
    dsl.insertInto(PROJECT_MEMBER)
        .set(PROJECT_MEMBER.PROJECT_ID, projectId)
        .set(PROJECT_MEMBER.USER_ID, userId)
        .set(PROJECT_MEMBER.ROLE, "MEMBER")
        .execute();
  }

  /** 요약 응답에서 그 AI 의 줄. */
  private JsonNode summaryOf(JsonNode list, long agent) {
    for (JsonNode n : list) if (n.get("agentUserId").asLong() == agent) return n;
    return null;
  }

  // ---------------------------------------------------------------- 실행 상태 요약

  /**
   * 요약은 실행 설정이 있는 AI 만, 템플릿 제목·상태와 함께 싣는다. 실행 위치 이름은 실제로 도는 곳의 이름이다(WP-1513) — 미지정이면 기본 위치(L1) 이름,
   * 기본 위치를 직접 지정해도 그 이름, 기본이 아닌 위치면 그 이름. 관찰 메시지(실패 이유)도 실린다.
   */
  @Test
  void summaries_listAgentsWithSettingAndEffectiveLocationName() throws Exception {
    long unassigned = fx.runningAgent(null);
    long explicitDefault = fx.newAgent(l1);
    long elsewhere = fx.runningAgent(l2);
    long withoutSetting = newAgent();
    observed(unassigned, fx.generationOf(unassigned), "FAILED", 10);
    TenantContext.set(1L);
    dsl.update(AGENT_RUNTIME_SETTING)
        .set(AGENT_RUNTIME_SETTING.OBSERVED_MESSAGE, "이미지를 받지 못했습니다")
        .where(AGENT_RUNTIME_SETTING.AGENT_USER_ID.eq(unassigned))
        .execute();

    JsonNode list =
        fx.json(
            call(admin, get("/api/v1/admin/agent-runtime-summaries")).andExpect(status().isOk()));

    assertThat(summaryOf(list, withoutSetting)).isNull();
    JsonNode a = summaryOf(list, unassigned);
    assertThat(a.get("templateName").asString()).isEqualTo("claude-code");
    assertThat(a.get("templateTitle").asString()).isNotBlank();
    assertThat(a.get("status").asString()).isEqualTo("FAILED");
    assertThat(a.get("locationName").asString()).isEqualTo("L1");
    assertThat(a.get("message").asString()).isEqualTo("이미지를 받지 못했습니다");
    assertThat(a.has("agentState")).isTrue();
    assertThat(a.has("agentIssueKey")).isTrue();
    assertThat(a.has("agentNextCheckAt")).isTrue();

    JsonNode b = summaryOf(list, explicitDefault);
    assertThat(b.get("status").asString()).isEqualTo("OFF");
    assertThat(b.get("locationName").asString()).isEqualTo("L1");

    JsonNode c = summaryOf(list, elsewhere);
    assertThat(c.get("status").asString()).isEqualTo("STARTING");
    assertThat(c.get("locationName").asString()).isEqualTo("L2");
  }

  /**
   * 요약 응답은 AI 의 마지막 진행 보고 시각(agentLastReportAt, WP-3006)을 싣는다 — 열린 이슈의 끝나지 않은 행 중 AI 가 일하는
   * 상태(WORKING·BLOCKED· WAITING·SCHEDULED)인 행의 updated_at 이고, 그런 행이 없으면 null 이다.
   */
  @Test
  void summaries_carryAgentLastReportAt() throws Exception {
    long reporting = fx.runningAgent(null);
    long silent = fx.runningAgent(null);
    TenantContext.set(1L);
    String key = uniqueProjectKey("R");
    var project = projectService.create(admin, new CreateProjectRequest(key, "PR-" + key, "x"));
    long issueId =
        IssueSeeds.insert(issueRepository, dsl, project.id(), 1, "t", null, "MID", null, admin)
            .id();
    OffsetDateTime at = OffsetDateTime.now().minusHours(11).truncatedTo(ChronoUnit.MICROS);
    dsl.insertInto(AGENT_WORK)
        .set(AGENT_WORK.ISSUE_ID, issueId)
        .set(AGENT_WORK.WORKER_ID, reporting)
        .set(AGENT_WORK.TOOL, "claude-code")
        .set(AGENT_WORK.STATE, "WORKING")
        .set(AGENT_WORK.UPDATED_AT, at)
        .set(AGENT_WORK.STATE_CHANGED_AT, at)
        .execute();

    JsonNode list =
        fx.json(
            call(admin, get("/api/v1/admin/agent-runtime-summaries")).andExpect(status().isOk()));

    assertThat(
            OffsetDateTime.parse(summaryOf(list, reporting).get("agentLastReportAt").asString())
                .toInstant())
        .isEqualTo(at.toInstant());
    assertThat(summaryOf(list, silent).has("agentLastReportAt")).isTrue();
    assertThat(summaryOf(list, silent).get("agentLastReportAt").isNull()).isTrue();
  }

  /**
   * 진입점 차단 메시지가 있는 행은 목록에서 status FAILED·message 로, 상세에서 observed.message 로 차단 사유를 보여 준다(WP-1913 읽기
   * 합치기) — runner 관찰 칸(observedMessage·phase)은 그대로 두고 읽을 때만 합친다.
   */
  @Test
  void paneBlocked_listAndDetail_showFailedWithReason() throws Exception {
    long agent = fx.runningAgent(null);
    observed(agent, fx.generationOf(agent), "RUNNING", 10);
    TenantContext.set(1L);
    dsl.update(AGENT_RUNTIME_SETTING)
        .set(AGENT_RUNTIME_SETTING.OBSERVED_MESSAGE, "러너가 남긴 관찰 메시지")
        .set(AGENT_RUNTIME_SETTING.PANE_BLOCKED_MESSAGE, "설정 오류로 칸을 못 띄웠어요")
        .set(AGENT_RUNTIME_SETTING.PANE_BLOCKED_AT, OffsetDateTime.now())
        .where(AGENT_RUNTIME_SETTING.AGENT_USER_ID.eq(agent))
        .execute();

    JsonNode list =
        fx.json(
            call(admin, get("/api/v1/admin/agent-runtime-summaries")).andExpect(status().isOk()));
    JsonNode a = summaryOf(list, agent);
    assertThat(a.get("status").asString()).isEqualTo("FAILED");
    assertThat(a.get("message").asString()).isEqualTo("설정 오류로 칸을 못 띄웠어요");

    call(admin, get("/api/v1/admin/agents/" + agent + "/runtime-setting"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.status").value("FAILED"))
        .andExpect(jsonPath("$.observed.message").value("설정 오류로 칸을 못 띄웠어요"));

    // 읽기에서만 합친다 — runner 관찰 칸은 쓰지 않았으므로 원래 값 그대로 남아 있다.
    TenantContext.set(1L);
    assertThat(
            dsl.selectFrom(AGENT_RUNTIME_SETTING)
                .where(AGENT_RUNTIME_SETTING.AGENT_USER_ID.eq(agent))
                .fetchOne()
                .get(AGENT_RUNTIME_SETTING.OBSERVED_MESSAGE))
        .isEqualTo("러너가 남긴 관찰 메시지");
  }

  /**
   * 지금 generation 에 속하지 않는 차단 메시지는 읽지 않는다(WP-1913 리뷰 반려 ①) — 설정을 고쳐 새 generation 이 뜨면 옛 사유가 「오류」로
   * 남지 않고 runner 관찰 값을 그대로 보여 준다. 목록과 상세가 같은 판정을 써야 화면이 어긋나지 않는다.
   */
  @Test
  void paneBlocked_staleGeneration_isNotMerged() throws Exception {
    long agent = fx.runningAgent(null);
    long gen = fx.generationOf(agent);
    observed(agent, gen, "RUNNING", 10);
    TenantContext.set(1L);
    dsl.update(AGENT_RUNTIME_SETTING)
        .set(AGENT_RUNTIME_SETTING.OBSERVED_MESSAGE, "러너가 남긴 관찰 메시지")
        .set(AGENT_RUNTIME_SETTING.PANE_BLOCKED_MESSAGE, "옛 generation 의 차단")
        .set(AGENT_RUNTIME_SETTING.PANE_BLOCKED_AT, OffsetDateTime.now())
        .set(AGENT_RUNTIME_SETTING.PANE_BLOCKED_GENERATION, gen - 1)
        .where(AGENT_RUNTIME_SETTING.AGENT_USER_ID.eq(agent))
        .execute();

    JsonNode list =
        fx.json(
            call(admin, get("/api/v1/admin/agent-runtime-summaries")).andExpect(status().isOk()));
    JsonNode a = summaryOf(list, agent);
    assertThat(a.get("status").asString()).isNotEqualTo("FAILED");
    assertThat(a.get("message").asString()).isEqualTo("러너가 남긴 관찰 메시지");

    call(admin, get("/api/v1/admin/agents/" + agent + "/runtime-setting"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.observed.message").value("러너가 남긴 관찰 메시지"));
  }

  /**
   * 관찰 generation 이 하나 뒤처진 사이 도는 Pod 의 진입점 차단은, 「즉시 적용」(apply_mode=NOW)에서는 설정 generation 으로 견주어
   * 감추고(다음 관찰까지 옛 Pod 차단이 「오류」로 남지 않는다 — WP-1913 회귀 복구, WP-1968 6차 반려 ②), 「쉴 때
   * 적용」(apply_mode=IDLE)에서는 그 차단이 지금 도는 Pod(관찰 generation)의 것이라 그대로 「오류」로 보인다(5차 반려 ③). 목록과 상세가 같은
   * 판정을 써야 화면이 어긋나지 않는다.
   *
   * <p>가르는 기준은 {@code apply_mode} 열이다 — {@code RolloutPolicy} 의 유효 판정(일이 없으면 NOW 로 넓어지는 값)이 아니다. 그
   * 쪽으로 가르면 {@code get_whenBlockedRunningPodAndNoWork_pendingNowAndFailed} 가 깨지고, 반대로 늘 NOW 면 관찰이
   * 뒤처진 한 주기 동안 옛 사유가 「오류」로 남는다.
   */
  @Test
  void paneBlocked_observedBehind_showsErrorOnlyWhileIdleApply() throws Exception {
    long agent = fx.runningAgent(null);
    long gen = fx.generationOf(agent);
    observed(agent, gen, "RUNNING", 10);
    TenantContext.set(1L);
    dsl.update(AGENT_RUNTIME_SETTING)
        .set(AGENT_RUNTIME_SETTING.OBSERVED_GENERATION, gen - 1)
        .set(AGENT_RUNTIME_SETTING.OBSERVED_MESSAGE, "러너가 남긴 관찰 메시지")
        .set(AGENT_RUNTIME_SETTING.PANE_BLOCKED_MESSAGE, "시작 실패")
        .set(AGENT_RUNTIME_SETTING.PANE_BLOCKED_AT, OffsetDateTime.now())
        .set(AGENT_RUNTIME_SETTING.PANE_BLOCKED_GENERATION, gen - 1)
        .set(AGENT_RUNTIME_SETTING.APPLY_MODE, "NOW")
        .where(AGENT_RUNTIME_SETTING.AGENT_USER_ID.eq(agent))
        .execute();

    // 즉시 적용 — 설정 generation 으로 견주어 옛 사유를 감춘다(관찰이 뒤처진 동안 「오류」가 남지 않는다).
    JsonNode nowList =
        fx.json(
            call(admin, get("/api/v1/admin/agent-runtime-summaries")).andExpect(status().isOk()));
    assertThat(summaryOf(nowList, agent).get("status").asString()).isNotEqualTo("FAILED");
    assertThat(summaryOf(nowList, agent).get("message").asString()).isEqualTo("러너가 남긴 관찰 메시지");
    call(admin, get("/api/v1/admin/agents/" + agent + "/runtime-setting"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.status").value("APPLY_PENDING"))
        .andExpect(jsonPath("$.observed.message").value("러너가 남긴 관찰 메시지"));

    // 쉴 때 적용 — 저장한 차단이 지금 도는 Pod 의 것이라 그대로 「오류」로 보인다.
    TenantContext.set(1L);
    dsl.update(AGENT_RUNTIME_SETTING)
        .set(AGENT_RUNTIME_SETTING.APPLY_MODE, "IDLE")
        .where(AGENT_RUNTIME_SETTING.AGENT_USER_ID.eq(agent))
        .execute();

    JsonNode idleList =
        fx.json(
            call(admin, get("/api/v1/admin/agent-runtime-summaries")).andExpect(status().isOk()));
    assertThat(summaryOf(idleList, agent).get("status").asString()).isEqualTo("FAILED");
    assertThat(summaryOf(idleList, agent).get("message").asString()).isEqualTo("시작 실패");
    call(admin, get("/api/v1/admin/agents/" + agent + "/runtime-setting"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.status").value("FAILED"))
        .andExpect(jsonPath("$.observed.message").value("시작 실패"));
  }

  /**
   * 공백만 남은 차단 메시지는 없다고 본다(WP-1913) — 상태는 차단이 아닌 걸로 계산하고(리졸버와 같은 판정), 사유 자리도 빈 칸 대신 runner 관찰 메시지를
   * 보여 준다. 합치기 네 곳이 같은 공백 판정을 쓰지 않으면 화면은 FAILED 는 아닌데 사유만 비게 된다.
   */
  @Test
  void paneBlocked_blankMessage_keepsStatusAndObservedReason() throws Exception {
    long agent = fx.runningAgent(null);
    observed(agent, fx.generationOf(agent), "RUNNING", 10);
    TenantContext.set(1L);
    dsl.update(AGENT_RUNTIME_SETTING)
        .set(AGENT_RUNTIME_SETTING.OBSERVED_MESSAGE, "러너가 남긴 관찰 메시지")
        .set(AGENT_RUNTIME_SETTING.PANE_BLOCKED_MESSAGE, "   ")
        .set(AGENT_RUNTIME_SETTING.PANE_BLOCKED_AT, OffsetDateTime.now())
        .where(AGENT_RUNTIME_SETTING.AGENT_USER_ID.eq(agent))
        .execute();

    JsonNode list =
        fx.json(
            call(admin, get("/api/v1/admin/agent-runtime-summaries")).andExpect(status().isOk()));
    JsonNode a = summaryOf(list, agent);
    assertThat(a.get("status").asString()).isNotEqualTo("FAILED");
    assertThat(a.get("message").asString()).isEqualTo("러너가 남긴 관찰 메시지");

    call(admin, get("/api/v1/admin/agents/" + agent + "/runtime-setting"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.observed.message").value("러너가 남긴 관찰 메시지"));
  }

  /** 여러 칸이 일하면(WP-1409) 상세의 관찰 상태와 요약 줄이 현재 이슈를 칸 키 순으로 모두 싣는다. 보고가 없는 AI 는 빈 목록이다. */
  @Test
  void issueKeys_fromAllWorkingSlots_inDetailAndSummary() throws Exception {
    long agent = fx.runningAgent(null);
    long silent = fx.runningAgent(null);
    String key = keyService.issueManaged(agent, 1L, null, null, "L1").plaintext();
    report(key, "{\"state\":\"WORKING\",\"issueKey\":\"WP-1\",\"slot\":\"WP\"}");
    report(key, "{\"state\":\"WORKING\",\"issueKey\":\"HR-2\",\"slot\":\"HR\"}");

    call(admin, get("/api/v1/admin/agents/" + agent + "/runtime-setting"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.observed.agentState").value("WORKING"))
        .andExpect(jsonPath("$.observed.agentIssueKey").value("HR-2"))
        .andExpect(jsonPath("$.observed.agentIssueKeys[0]").value("HR-2"))
        .andExpect(jsonPath("$.observed.agentIssueKeys[1]").value("WP-1"))
        .andExpect(jsonPath("$.observed.agentIssueKeys.length()").value(2));
    call(admin, get("/api/v1/admin/agents/" + silent + "/runtime-setting"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.observed.agentIssueKeys").isArray())
        .andExpect(jsonPath("$.observed.agentIssueKeys.length()").value(0));

    JsonNode list =
        fx.json(
            call(admin, get("/api/v1/admin/agent-runtime-summaries")).andExpect(status().isOk()));
    JsonNode a = summaryOf(list, agent);
    assertThat(a.get("agentIssueKeys").isArray()).isTrue();
    assertThat(a.get("agentIssueKeys").get(0).asString()).isEqualTo("HR-2");
    assertThat(a.get("agentIssueKeys").get(1).asString()).isEqualTo("WP-1");
    assertThat(a.get("agentIssueKeys").size()).isEqualTo(2);
    JsonNode b = summaryOf(list, silent);
    assertThat(b.get("agentIssueKeys").isArray()).isTrue();
    assertThat(b.get("agentIssueKeys").size()).isZero();
  }

  /**
   * 롤링 배포 중 옛 API 인스턴스는 agent_issue_key 만 쓰고 agent_issue_keys 배열을 남겨 둔다(WP-1409) — 배열의 첫 키가
   * agent_issue_key 와 같을 때만 배열을 믿고, 아니면 [agent_issue_key], 그것도 없으면 [] 다.
   */
  @Test
  void issueKeys_fromOldInstanceWrite_fallBackToSingleKey() throws Exception {
    long agent = fx.runningAgent(null);
    String url = "/api/v1/admin/agents/" + agent + "/runtime-setting";

    // 새 인스턴스가 함께 쓴 값 — 배열 그대로.
    setIssueColumns(agent, "HR-2", new String[] {"HR-2", "WP-1"});
    call(admin, get(url))
        .andExpect(jsonPath("$.observed.agentIssueKeys.length()").value(2))
        .andExpect(jsonPath("$.observed.agentIssueKeys[1]").value("WP-1"));

    // 옛 인스턴스가 agent_issue_key 만 바꿈 — 낡은 배열 대신 그 키 하나.
    setIssueColumns(agent, "WP-5", new String[] {"HR-2", "WP-1"});
    call(admin, get(url))
        .andExpect(jsonPath("$.observed.agentIssueKeys.length()").value(1))
        .andExpect(jsonPath("$.observed.agentIssueKeys[0]").value("WP-5"));
    JsonNode list =
        fx.json(
            call(admin, get("/api/v1/admin/agent-runtime-summaries")).andExpect(status().isOk()));
    assertThat(summaryOf(list, agent).get("agentIssueKeys").size()).isEqualTo(1);
    assertThat(summaryOf(list, agent).get("agentIssueKeys").get(0).asString()).isEqualTo("WP-5");

    // 배열이 없음(마이그레이션 전 행) — 그 키 하나.
    setIssueColumns(agent, "WP-5", null);
    call(admin, get(url)).andExpect(jsonPath("$.observed.agentIssueKeys[0]").value("WP-5"));

    // 옛 인스턴스가 쉬는 중 보고로 키를 지움 — 낡은 배열이 남아 있어도 빈 목록.
    setIssueColumns(agent, null, new String[] {"HR-2"});
    call(admin, get(url)).andExpect(jsonPath("$.observed.agentIssueKeys.length()").value(0));
  }

  /** 현재 이슈 칸 두 개를 직접 맞춘다(옛 인스턴스의 쓰기 흉내). */
  private void setIssueColumns(long agent, String issueKey, String[] issueKeys) {
    TenantContext.set(1L);
    dsl.update(AGENT_RUNTIME_SETTING)
        .set(AGENT_RUNTIME_SETTING.AGENT_ISSUE_KEY, issueKey)
        .set(AGENT_RUNTIME_SETTING.AGENT_ISSUE_KEYS, issueKeys)
        .where(AGENT_RUNTIME_SETTING.AGENT_USER_ID.eq(agent))
        .execute();
  }

  /** 기본 위치를 L2 로 옮기면 미지정 AI 는 새 기본(L2) 이름을 따르고, 직접 지정한 AI 는 지정한 위치 이름 그대로다. */
  @Test
  void summaries_afterDefaultMoves_followNewDefault() throws Exception {
    long onL1 = fx.newAgent(l1);
    long onL2 = fx.newAgent(l2);
    long unassigned = fx.newAgent(null);
    TenantContext.set(1L);
    locationService.setDefault(l2);

    JsonNode list =
        fx.json(
            call(admin, get("/api/v1/admin/agent-runtime-summaries")).andExpect(status().isOk()));

    assertThat(summaryOf(list, onL1).get("locationName").asString()).isEqualTo("L1");
    assertThat(summaryOf(list, onL2).get("locationName").asString()).isEqualTo("L2");
    assertThat(summaryOf(list, unassigned).get("locationName").asString()).isEqualTo("L2");
  }

  /**
   * 시작 실패 뒤 새 설정이 미뤄졌을 때(WP-2000) — 하던 일이 있으면 쉴 때까지 미루므로 목록은 FAILED, 같은 행에서 일이 없으면 바로 다시 뜨므로
   * STARTING.
   */
  @Test
  void summaries_whenFailureHeldUntilIdle_failed() throws Exception {
    long working = fx.runningAgent(null);
    long noWork = fx.runningAgent(null);
    TenantContext.set(1L);
    for (long a : List.of(working, noWork)) {
      dsl.update(AGENT_RUNTIME_SETTING)
          .set(AGENT_RUNTIME_SETTING.OBSERVED_GENERATION, fx.generationOf(a) - 1)
          .set(AGENT_RUNTIME_SETTING.PHASE, "FAILED")
          .set(AGENT_RUNTIME_SETTING.APPLY_MODE, "IDLE")
          // 도는 Pod 가 있는 실패다 — Pod 가 없으면 하던 일이 있어도 바로 다시 뜬다(아래 별도 테스트).
          .set(AGENT_RUNTIME_SETTING.STARTED_AT, OffsetDateTime.now().minusHours(1))
          .where(AGENT_RUNTIME_SETTING.AGENT_USER_ID.eq(a))
          .execute();
    }
    dsl.update(AGENT_RUNTIME_SETTING)
        .set(AGENT_RUNTIME_SETTING.AGENT_STATE, "WORKING")
        .where(AGENT_RUNTIME_SETTING.AGENT_USER_ID.eq(working))
        .execute();

    JsonNode list =
        fx.json(
            call(admin, get("/api/v1/admin/agent-runtime-summaries")).andExpect(status().isOk()));

    assertThat(summaryOf(list, working).get("status").asString()).isEqualTo("FAILED");
    assertThat(summaryOf(list, noWork).get("status").asString()).isEqualTo("STARTING");
  }

  /**
   * Pod 를 만들지 못한 실패(FAILED·시작 시각 없음)는 하던 일이 있어 보여도 목록이 STARTING 이다 — runner 가 바로 만든다(WP-2000 코드
   * 리뷰).
   */
  @Test
  void summaries_whenFailedWithoutPodAndWorking_starting() throws Exception {
    long working = fx.runningAgent(null);
    TenantContext.set(1L);
    dsl.update(AGENT_RUNTIME_SETTING)
        .set(AGENT_RUNTIME_SETTING.OBSERVED_GENERATION, fx.generationOf(working) - 1)
        .set(AGENT_RUNTIME_SETTING.PHASE, "FAILED")
        .set(AGENT_RUNTIME_SETTING.APPLY_MODE, "IDLE")
        .set(AGENT_RUNTIME_SETTING.AGENT_STATE, "WORKING")
        .where(AGENT_RUNTIME_SETTING.AGENT_USER_ID.eq(working))
        .execute();

    JsonNode list =
        fx.json(
            call(admin, get("/api/v1/admin/agent-runtime-summaries")).andExpect(status().isOk()));

    assertThat(summaryOf(list, working).get("status").asString()).isEqualTo("STARTING");
  }

  /** ADMIN 이 아니면 user:write 가 있어도 요약·프로젝트 API 를 부를 수 없다 — 403. */
  @Test
  void summariesAndProjects_whenNotAdmin_return403() throws Exception {
    long member = TestFixtures.activeMemberOfCurrentTenant(dsl, TestFixtures.createHuman(dsl));
    long agent = newAgent();

    call(member, get("/api/v1/admin/agent-runtime-summaries")).andExpect(status().isForbidden());
    call(member, get("/api/v1/admin/agents/" + agent + "/runtime-setting/projects"))
        .andExpect(status().isForbidden());
  }

  // ---------------------------------------------------------------- 맡을 프로젝트

  /** 실제 멤버이고 저장소가 연결된 프로젝트만 키 순으로 나온다 — 멤버가 아닌 프로젝트·저장소 없는 프로젝트는 빠진다. 실행 설정이 없어도 된다. */
  @Test
  void projects_returnsMemberProjectsWithRepositoryOnlySortedByKey() throws Exception {
    long agent = newAgent();
    String keyA = uniqueProjectKey("ZA");
    String keyB = uniqueProjectKey("ZB");
    long b = project(keyB, "https://github.com/acme/b.git", null);
    long a = project(keyA, "https://github.com/acme/a.git", "develop");
    long noRepo = project(uniqueProjectKey("ZC"), null, null);
    project(uniqueProjectKey("ZD"), "https://github.com/acme/d.git", null); // 멤버 아님
    addProjectMember(b, agent);
    addProjectMember(a, agent);
    addProjectMember(noRepo, agent);

    call(admin, get("/api/v1/admin/agents/" + agent + "/runtime-setting/projects"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.length()").value(2))
        .andExpect(jsonPath("$[0].projectKey").value(keyA))
        .andExpect(jsonPath("$[0].name").value("프로젝트 " + keyA))
        .andExpect(jsonPath("$[0].repositoryUrl").value("https://github.com/acme/a.git"))
        .andExpect(jsonPath("$[0].repositoryBranch").value("develop"))
        .andExpect(jsonPath("$[1].projectKey").value(keyB))
        .andExpect(jsonPath("$[1].repositoryBranch").isEmpty());
  }

  /** 지워진(soft-delete) 프로젝트는 멤버여도 빠진다. */
  @Test
  void projects_excludesDeletedProject() throws Exception {
    long agent = newAgent();
    long p = project(uniqueProjectKey("ZE"), "https://github.com/acme/e.git", null);
    addProjectMember(p, agent);
    dsl.update(PROJECT)
        .set(PROJECT.DELETED_AT, OffsetDateTime.now())
        .where(PROJECT.ID.eq(p))
        .execute();

    call(admin, get("/api/v1/admin/agents/" + agent + "/runtime-setting/projects"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.length()").value(0));
  }

  /** 사람·없는 사용자·다른 워크스페이스 사용자는 404 — 실행 설정 API 와 같은 규칙. */
  @Test
  void projects_forHumanOrUnknownOrNonMember_returns404() throws Exception {
    long human = TestFixtures.activeMemberOfCurrentTenant(dsl, TestFixtures.createHuman(dsl));
    long outsider = TestFixtures.createAgentNoToken(dsl);

    call(admin, get("/api/v1/admin/agents/" + human + "/runtime-setting/projects"))
        .andExpect(status().isNotFound());
    call(admin, get("/api/v1/admin/agents/999999999/runtime-setting/projects"))
        .andExpect(status().isNotFound());
    call(admin, get("/api/v1/admin/agents/" + outsider + "/runtime-setting/projects"))
        .andExpect(status().isNotFound());
  }

  // ---------------------------------------------------------------- 실시간 변경 알림

  /** 알림 수신자는 이 워크스페이스의 활성 ADMIN 만 — 일반 구성원·정지된 관리자는 빠진다. */
  @Test
  void adminAudience_resolvesOnlyActiveAdminsOfWorkspace() {
    long member = TestFixtures.activeMemberOfCurrentTenant(dsl, TestFixtures.createHuman(dsl));
    long suspendedAdmin =
        TestFixtures.activeMemberOfCurrentTenant(dsl, TestFixtures.createHuman(dsl));
    TestFixtures.grantRole(dsl, suspendedAdmin, "ADMIN");
    TestFixtures.suspendMember(dsl, suspendedAdmin, 1L);

    assertThat(adminAudience.resolve(1L)).contains(admin).doesNotContain(member, suspendedAdmin);
  }

  /**
   * 실행 설정 저장(새로 만듦 created)·켜기·끄기·다시 시작·바뀐 저장(updated)·삭제(deleted)마다 그 AI id 로 한 번씩 알린다. 바뀐 것이 없는
   * 저장·이미 꺼진 AI 끄기는 알리지 않는다. 수신자 scope 는 TENANT_ADMIN(테넌트 1)이다.
   */
  @Test
  void settingTransitions_publishAgentRuntimeEventOnlyWhenChanged() {
    long agent = newAgent();
    TenantContext.set(1L);
    settingService.put(
        admin, agent, new PutAgentRuntimeSettingRequest("claude-code", null, Map.of(), null));
    settingService.put(
        admin, agent, new PutAgentRuntimeSettingRequest("claude-code", null, Map.of(), null));
    settingService.start(admin, agent);
    settingService.restart(admin, agent);
    settingService.put(
        admin, agent, new PutAgentRuntimeSettingRequest("claude-code", l2, Map.of(), null));
    settingService.stop(admin, agent);
    settingService.stop(admin, agent);
    settingService.delete(admin, agent);

    List<ResourceChangedEvent> events = runtimeEvents();
    assertThat(events)
        .extracting(ResourceChangedEvent::op)
        .containsExactly("created", "updated", "updated", "updated", "updated", "deleted");
    assertThat(events)
        .allSatisfy(
            e -> {
              assertThat(e.ids()).containsExactly(agent);
              assertThat(e.scopeType()).isEqualTo(TenantAdminAudienceResolver.SCOPE);
              assertThat(e.scopeId()).isEqualTo(1L);
            });
  }

  /** AI 가 지워지면(꺼져 있어도) 실행 설정 행이 곧 사라지므로 「지워짐」으로 알린다. 꺼진 AI 의 사용 중지는 화면에 보이는 것이 바뀌지 않아 알리지 않는다. */
  @Test
  void removal_publishesDeletedForDeletionAndNothingForStoppedSuspension() {
    long deleted = fx.newAgent(null);
    long suspended = fx.newAgent(null);
    appEvents.clear();

    TenantContext.set(1L);
    settingService.stopForRemoval(deleted, admin, true);
    settingService.stopForRemoval(suspended, null, false);

    assertThat(runtimeEvents()).hasSize(1);
    assertThat(runtimeEvents().get(0).op()).isEqualTo("deleted");
    assertThat(runtimeEvents().get(0).ids()).containsExactly(deleted);
  }

  /**
   * runner 관찰 보고로 상태가 바뀌면(켜는 중 → 실행 중) 그 AI 를 알리고, 같은 상태의 거듭된 보고(CPU 만 다름)는 알리지 않는다. 상태가 다시 바뀌면(실패)
   * 다시 알린다.
   */
  @Test
  void observed_publishesOnVisibleChangeOnly() throws Exception {
    long agent = fx.runningAgent(null);
    long g = fx.generationOf(agent);
    appEvents.clear();

    observed(agent, g, "RUNNING", 100);
    assertThat(runtimeEvents()).hasSize(1);
    assertThat(runtimeEvents().get(0).ids()).containsExactly(agent);

    observed(agent, g, "RUNNING", 250);
    assertThat(runtimeEvents()).hasSize(1);

    observed(agent, g, "FAILED", 250);
    assertThat(runtimeEvents()).hasSize(2);
  }

  /** WP-3034 — runner 가 CONNECT_FAILED 를 보고하면 요약이 「접속 실패」 상태와 그 이유를 보인다. */
  @Test
  void summary_connectFailedShowsReason() throws Exception {
    long agent = fx.runningAgent(null);
    long gen = fx.generationOf(agent);
    observedWithConnection(
        agent, gen, "RUNNING", "CONNECT_FAILED", "다시 띄운 뒤 15분 동안 Works 에 접속하지 않았습니다");

    JsonNode s = summaryOf(summaries(), agent);
    assertThat(s.get("status").asString()).isEqualTo("CONNECT_FAILED");
    assertThat(s.get("message").asString()).isEqualTo("다시 띄운 뒤 15분 동안 Works 에 접속하지 않았습니다");
    // 상세도 같은 상태다.
    call(admin, get("/api/v1/admin/agents/" + agent + "/runtime-setting"))
        .andExpect(status().isOk())
        .andExpect(jsonPath("$.status").value("CONNECT_FAILED"));
  }

  /** WP-3034 — 이유가 비어 있는 접속 실패는 서버 대체 문구를 보인다. */
  @Test
  void summary_connectFailedWithoutMessage_showsFallback() throws Exception {
    long agent = fx.runningAgent(null);
    observedWithConnection(agent, fx.generationOf(agent), "RUNNING", "CONNECT_FAILED", "");

    JsonNode s = summaryOf(summaries(), agent);
    assertThat(s.get("status").asString()).isEqualTo("CONNECT_FAILED");
    assertThat(s.get("message").asString()).isEqualTo("다시 띄운 뒤에도 Works 에 접속하지 않았습니다");
  }

  /** WP-3034 — 다시 띄우는 중(RESTARTING)이면 Pod 가 STARTING 이어도 「다시 띄우는 중」. */
  @Test
  void summary_restartingShowsReconnecting() throws Exception {
    long agent = fx.runningAgent(null);
    observedWithConnection(agent, fx.generationOf(agent), "STARTING", "RESTARTING", "");

    assertThat(summaryOf(summaries(), agent).get("status").asString()).isEqualTo("RECONNECTING");
  }

  /** WP-3034 — 사람이 재시작(generation+1)하면 옛 접속 실패는 보이지 않는다(관찰이 뒤처진 보고는 읽지 않는다). */
  @Test
  void summary_connectFailedClearedByRestart() throws Exception {
    long agent = fx.runningAgent(null);
    observedWithConnection(agent, fx.generationOf(agent), "RUNNING", "CONNECT_FAILED", "접속 실패");
    assertThat(summaryOf(summaries(), agent).get("status").asString()).isEqualTo("CONNECT_FAILED");

    call(admin, post("/api/v1/admin/agents/" + agent + "/runtime-setting/restart"))
        .andExpect(status().isOk());

    String after = summaryOf(summaries(), agent).get("status").asString();
    assertThat(after).isNotEqualTo("CONNECT_FAILED").isIn("STARTING", "APPLY_PENDING");
  }

  /** WP-3034 — 「켜기」가 접속 실패 AI 를 다시 시작한다(generation +1, 실패한 AI 의 켜기와 같다). */
  @Test
  void start_whenConnectFailed_restarts() throws Exception {
    long agent = fx.runningAgent(null);
    long gen = fx.generationOf(agent);
    observedWithConnection(agent, gen, "RUNNING", "CONNECT_FAILED", "접속 실패");

    TenantContext.set(1L);
    settingService.start(admin, agent);

    assertThat(fx.generationOf(agent)).isEqualTo(gen + 1);
  }

  /** WP-3034 — 다시 띄우는 중인 AI 의 「켜기」는 아무것도 하지 않는다(접속 실패만 다시 시작이다). */
  @Test
  void start_whenReconnecting_doesNothing() throws Exception {
    long agent = fx.runningAgent(null);
    long gen = fx.generationOf(agent);
    observedWithConnection(agent, gen, "RUNNING", "RESTARTING", "");

    TenantContext.set(1L);
    settingService.start(admin, agent);

    assertThat(fx.generationOf(agent)).isEqualTo(gen);
  }

  /** WP-3034 — phase·generation·message 가 같아도 connection 만 바뀌면 목록 실시간 갱신이 한 번 나간다. */
  @Test
  void observed_connectionOnlyChange_publishesRuntimeEvent() throws Exception {
    long agent = fx.runningAgent(null);
    long gen = fx.generationOf(agent);
    observedWithConnection(agent, gen, "RUNNING", null, "m");
    appEvents.clear();

    observedWithConnection(agent, gen, "RUNNING", "RESTARTING", "m");

    assertThat(runtimeEvents()).hasSize(1);
    assertThat(runtimeEvents().get(0).ids()).containsExactly(agent);
  }

  /**
   * 반영 못 한 설정(관찰 = generation-1)이 미뤄진 AI 를 만든다(WP-2000) — 지금 Pod 의 차단이 남아 있고 AI 상태는 비었지만 마지막 AI 보고
   * 시각이 남아 하던 일을 가를 수 없다(쉴 때 적용). 새 Pod 로 보이는 관찰(phase STARTING)이 오면 그 보고 시각이 지워져 하던 일이 없는 것으로 바뀌어
   * 판정만 NOW 로 바뀐다.
   */
  private long deferredWithStaleReport(String phase) {
    long agent = fx.runningAgent(null);
    dsl.update(AGENT_RUNTIME_SETTING)
        .set(AGENT_RUNTIME_SETTING.OBSERVED_GENERATION, fx.generationOf(agent) - 1)
        .set(AGENT_RUNTIME_SETTING.PHASE, phase)
        .set(AGENT_RUNTIME_SETTING.APPLY_MODE, "IDLE")
        .set(AGENT_RUNTIME_SETTING.AGENT_REPORTED_AT, OffsetDateTime.now())
        .set(AGENT_RUNTIME_SETTING.PANE_BLOCKED_MESSAGE, "시작 실패")
        .set(AGENT_RUNTIME_SETTING.PANE_BLOCKED_AT, OffsetDateTime.now())
        .set(AGENT_RUNTIME_SETTING.PANE_BLOCKED_GENERATION, fx.generationOf(agent) - 1)
        .where(AGENT_RUNTIME_SETTING.AGENT_USER_ID.eq(agent))
        .execute();
    return agent;
  }

  /** 화면에 보이는 값은 그대로이고 적용 판정만 바뀌는 관찰도 화면에 한 번 알린다(WP-2000 — 판정이 상세 응답에 실린다). */
  @Test
  void observed_whenOnlyDecisionChanges_publishesOnce() throws Exception {
    long agent = deferredWithStaleReport("STARTING");
    appEvents.clear();

    observed(agent, fx.generationOf(agent) - 1, "STARTING", 100);

    assertThat(runtimeEvents()).hasSize(1);
    assertThat(runtimeEvents().get(0).ids()).containsExactly(agent);
  }

  /** 보이는 값과 판정이 함께 바뀌어도 알림은 AI 당 한 번이다. */
  @Test
  void observed_whenVisibleAndDecisionBothChange_publishesOnce() throws Exception {
    long agent = deferredWithStaleReport("RUNNING");
    appEvents.clear();

    observed(agent, fx.generationOf(agent) - 1, "STARTING", 100);

    assertThat(runtimeEvents()).hasSize(1);
  }

  /** AI 상태 보고가 상태·이슈 키를 바꾸면 알리고, 같은 내용을 다시 보고하면 알리지 않는다. */
  @Test
  void statusReport_publishesOnChangeAndNotOnIdenticalReReport() throws Exception {
    long agent = fx.runningAgent(null);
    String key = keyService.issueManaged(agent, 1L, null, null, "L1").plaintext();
    long g = fx.generationOf(agent);
    String working =
        "{\"state\":\"WORKING\",\"issueKey\":\"WD-1\",\"nextCheckAt\":\"2026-11-01T12:00:00+09:00\",\"generation\":"
            + g
            + "}";
    appEvents.clear();

    report(key, working);
    assertThat(runtimeEvents()).hasSize(1);
    assertThat(runtimeEvents().get(0).ids()).containsExactly(agent);

    // 같은 순간을 다른 오프셋으로 보내도 같은 보고다.
    report(key, working.replace("2026-11-01T12:00:00+09:00", "2026-11-01T03:00:00Z"));
    assertThat(runtimeEvents()).hasSize(1);

    report(key, "{\"state\":\"IDLE\",\"generation\":" + g + "}");
    assertThat(runtimeEvents()).hasSize(2);
  }

  /** 실행 위치 등록·수정·기본 이동·토큰 재발급·삭제도 알린다 — ids 는 비우고 locationId 를 싣는다. */
  @Test
  void locationChanges_publishAgentRuntimeEvent() {
    TenantContext.set(1L);
    long l3 =
        locationService
            .create(admin, new CreateAgentLocationRequest("L3", null, 2))
            .location()
            .id();
    locationService.update(l3, new UpdateAgentLocationRequest("L3b", null, 3));
    locationService.setDefault(l3);
    locationService.setDefault(l3); // 이미 기본 — 알리지 않는다
    locationService.rotateToken(admin, l3);
    locationService.setDefault(l1);
    locationService.delete(admin, l3);

    List<ResourceChangedEvent> events = runtimeEvents();
    assertThat(events)
        .extracting(ResourceChangedEvent::op)
        .containsExactly("created", "updated", "updated", "updated", "updated", "deleted");
    assertThat(events).allSatisfy(e -> assertThat(e.ids()).isEmpty());
    assertThat(events.get(0).attrs()).containsEntry("locationId", l3);
  }
}
