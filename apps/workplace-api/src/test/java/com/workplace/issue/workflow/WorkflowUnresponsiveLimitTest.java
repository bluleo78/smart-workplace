package com.workplace.issue.workflow;

import static com.workplace.jooq.Tables.AGENT_ACCOUNT_USAGE_CHECK;
import static com.workplace.jooq.Tables.AGENT_CONNECTION;
import static com.workplace.jooq.Tables.AGENT_RUNTIME_SETTING;
import static com.workplace.jooq.Tables.AGENT_WORK;
import static com.workplace.jooq.Tables.NODE_RUN;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.WORKFLOW_RUN;
import static com.workplace.jooq.Tables.WORKFLOW_RUN_EVENT;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.Mockito.doReturn;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import com.workplace.agentaccount.repository.AgentAccountBindingRepository;
import com.workplace.agentaccount.repository.AgentAccountRepository;
import com.workplace.agentaccount.usage.AgentAccountUsageRepository;
import com.workplace.agentaccount.usage.UsageSnapshot;
import com.workplace.agentaccount.usage.UsageWindow;
import com.workplace.global.ai.AgentAccountLimits;
import com.workplace.global.realtime.AgentConnectionRepository;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.outbound.WorkflowRunEvents.WorkflowNodeUnresponsive;
import com.workplace.issue.outbound.WorkflowRunEvents.WorkflowNodeWakeEvent;
import com.workplace.issue.service.IssueClock;
import com.workplace.issue.workflow.repository.NodeRunRow;
import com.workplace.issue.workflow.repository.RunRow;
import com.workplace.issue.workflow.repository.WorkflowRunRepository;
import com.workplace.issue.workflow.service.WorkflowAgentWorkBridge;
import com.workplace.issue.workflow.service.WorkflowUnresponsiveService;
import com.workplace.jooq.tables.records.NodeRunRecord;
import com.workplace.project.dto.AddMemberRequest;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.repository.ProjectMemberRepository;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.jooq.DSLContext;
import org.jooq.JSONB;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.context.event.ApplicationEvents;
import org.springframework.test.context.event.RecordApplicationEvents;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * WP-2401 담당 AI 계정 사용 한도 대기 — 반응 없음 감시가 담당 AI 의 Claude 계정이 LIMIT_REACHED 면 실행을 멈추지 않고
 * NODE_LIMIT_WAIT 를 남기며, 풀리면 NODE_LIMIT_CLEARED 를 남기고 다시 깨운 뒤 풀린 시각부터 다시 센다. 조회가 오래된 계정은 멈추기 전에 한 번
 * 다시 조회한다.
 *
 * <p>고정 방식은 {@code WorkflowUnresponsiveTest} 와 같다(IssueClock 고정·시험 트랜잭션 안에서 감시 직접 호출). 계정 한도 포트는 실제
 * 빈을 쓰되 {@code requestCheck} 는 스파이로 막아 실제 Anthropic 호출이 없게 한다 — 기본은 false(조회 선점 실패)이고 재조회를 보는 시험만
 * 바꾼다. 계정 조회 시각(checked_at)은 DB now() 로 찍히므로 시험 시각과 맞춰야 할 때 SQL 로 직접 바꾼다.
 */
@Transactional
@RecordApplicationEvents
class WorkflowUnresponsiveLimitTest extends IntegrationTestBase {

  private static final String API = "/api/v1";

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwt;
  @Autowired ProjectService projectService;
  @Autowired ProjectMemberRepository projectMemberRepository;
  @Autowired IssueClock issueClock;
  @Autowired WorkflowUnresponsiveService unresponsiveService;
  @Autowired AgentAccountRepository accounts;
  @Autowired AgentAccountBindingRepository bindings;
  @Autowired AgentAccountUsageRepository usage;
  @Autowired ApplicationEvents appEvents;
  @Autowired WorkflowAgentWorkBridge bridge;
  @Autowired WorkflowRunRepository runRepository;
  @Autowired AgentConnectionRepository agentConnectionRepository;

  /** 계정 한도 포트 — 즉시 조회(requestCheck)만 막는다. */
  @MockitoSpyBean AgentAccountLimits limits;

  private long pm;
  private long lead;
  private String key;
  private long projectId;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    pm = human();
    lead = human();
    key = uniqueProjectKey("WL");
    projectId = projectService.create(pm, new CreateProjectRequest(key, "한도", "x", "TEAM")).id();
    TenantContext.set(1L);
    projectService.addMember(pm, key, new AddMemberRequest(lead, "MEMBER"));
    // 기본: 즉시 조회는 선점 실패 — 실제 네트워크 호출을 막고 재조회로 미루지 않는다.
    doReturn(false).when(limits).requestCheck(anyLong());
  }

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  @Test
  @DisplayName("테넌트 없는 스레드의 다시 깨우기는 예외 없이 아무것도 하지 않는다 — 깨우기 이벤트가 나가지 않는다(WP-2427)")
  void rewakeWithoutTenantContextDoesNothing() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot));
    Instant entered = enteredAt(issue);
    setRow(issue, bot, "WORKING", entered);
    long runId = runIdOf(issue).fetchSingle().value1();
    RunRow run = runRepository.findRun(runId).orElseThrow();
    NodeRunRow visit =
        runRepository.findNodeRuns(runId).stream()
            .filter(v -> "work".equals(v.nodeKey()))
            .findFirst()
            .orElseThrow();
    appEvents.clear();

    TenantContext.clear();
    try {
      assertThatCode(() -> bridge.rewake(run, visit, List.of(bot))).doesNotThrowAnyException();
    } finally {
      TenantContext.set(1L);
    }

    assertThat(wakes(issue)).isEmpty();
  }

  @Test
  @DisplayName("한도에 걸린 AI 는 멈추지 않고 한도 대기를 한 번만 남긴다(알림 없음)")
  void limitReachedAgentIsNotSuspendedAndWaitRecordedOnce() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot));
    Instant entered = enteredAt(issue);
    Instant resetsAt = entered.plus(Duration.ofHours(2));
    bindLimited(bot, "한도계정A", resetsAt);

    runDue(entered.plus(Duration.ofMinutes(31)));
    runDue(entered.plus(Duration.ofMinutes(32)));

    assertThat(runStatus(issue)).isEqualTo("RUNNING");
    assertThat(visit(issue).getStatus()).isEqualTo("ACTIVE");
    List<JsonNode> waits = events(issue, "NODE_LIMIT_WAIT");
    assertThat(waits).hasSize(1);
    JsonNode p = waits.getFirst();
    assertThat(p.get("node").asString()).isEqualTo("work");
    assertThat(p.get("nodeRunId").asLong()).isEqualTo(visit(issue).getId());
    assertThat(p.get("resetsAt").asString()).isEqualTo(resetsAt.toString());
    JsonNode a = p.get("agents").get(0);
    assertThat(a.get("id").asLong()).isEqualTo(bot);
    assertThat(a.get("name").asString()).isEqualTo(name(bot));
    assertThat(a.get("accountLabel").asString()).isEqualTo("한도계정A");
    assertThat(a.get("resetsAt").asString()).isEqualTo(resetsAt.toString());
    assertThat(events(issue, "NODE_UNRESPONSIVE")).isEmpty();
    assertThat(appEvents.stream(WorkflowNodeUnresponsive.class).count()).isZero();
  }

  @Test
  @DisplayName("한도가 풀리면 풀림을 남기고 다시 깨우며, 시작 안 함은 풀린 시각부터 다시 센다")
  void limitClearedAfterResetWakesAgentAndRestartsPickup() {
    long bot = agent("EXTERNAL");
    notAlive(bot); // WP-3035: 접속 중이어도 살아 있지 않은 AI 라야 시작 안 함(PICKUP)으로 멈춘다.
    long issue = started(agentYaml(bot));
    Instant entered = enteredAt(issue);
    Instant resetsAt = entered.plus(Duration.ofHours(2));
    bindLimited(bot, "한도계정B", resetsAt);
    runDue(entered.plus(Duration.ofMinutes(31)));
    assertThat(events(issue, "NODE_LIMIT_WAIT")).hasSize(1);
    int visits = visitCount(issue);
    appEvents.clear();

    Instant cleared = resetsAt.plus(Duration.ofMinutes(1));
    runDue(cleared);

    List<JsonNode> clears = events(issue, "NODE_LIMIT_CLEARED");
    assertThat(clears).hasSize(1);
    assertThat(clears.getFirst().get("via").asString()).isEqualTo("reset");
    assertThat(clears.getFirst().get("agents").get(0).get("id").asLong()).isEqualTo(bot);
    assertThat(wakes(issue)).hasSize(1);
    assertThat(wakes(issue).getFirst().agentIds()).containsExactly(bot);
    assertThat(visitCount(issue)).isEqualTo(visits);
    assertThat(runStatus(issue)).isEqualTo("RUNNING");

    runDue(cleared.plus(Duration.ofMinutes(29)));
    assertThat(runStatus(issue)).isEqualTo("RUNNING");

    runDue(cleared.plus(Duration.ofMinutes(31)));
    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    assertThat(visit(issue).getError())
        .startsWith("담당 AI " + name(bot) + " 깨운 뒤 31분 동안 시작 안 함 · 마지막 접속 ");
    assertThat(events(issue, "NODE_UNRESPONSIVE")).hasSize(1);
  }

  @Test
  @DisplayName("대기 중 계정 조회가 실패(CHECK_FAILED)로 바뀌면 풀림으로 보고 깨운다")
  void limitWaitClearsWhenStatusBecomesCheckFailed() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot));
    Instant entered = enteredAt(issue);
    long account = bindLimited(bot, "한도계정C", entered.plus(Duration.ofHours(2)));
    runDue(entered.plus(Duration.ofMinutes(31)));
    assertThat(events(issue, "NODE_LIMIT_WAIT")).hasSize(1);
    appEvents.clear();

    usage.saveFailure(account, "HTTP_500", "조회 실패");
    runDue(entered.plus(Duration.ofMinutes(33)));

    List<JsonNode> clears = events(issue, "NODE_LIMIT_CLEARED");
    assertThat(clears).hasSize(1);
    assertThat(clears.getFirst().get("via").asString()).isEqualTo("reset");
    assertThat(wakes(issue)).hasSize(1);
    assertThat(runStatus(issue)).isEqualTo("RUNNING");
  }

  @Test
  @DisplayName("대기 중 계정 묶임이 풀리면 풀림으로 보고 깨운다")
  void limitWaitClearsWhenBindingRemoved() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot));
    Instant entered = enteredAt(issue);
    bindLimited(bot, "한도계정D", entered.plus(Duration.ofHours(2)));
    runDue(entered.plus(Duration.ofMinutes(31)));
    assertThat(events(issue, "NODE_LIMIT_WAIT")).hasSize(1);
    appEvents.clear();

    bindings.delete(bot);
    runDue(entered.plus(Duration.ofMinutes(33)));

    assertThat(events(issue, "NODE_LIMIT_CLEARED")).hasSize(1);
    assertThat(events(issue, "NODE_LIMIT_CLEARED").getFirst().get("via").asString())
        .isEqualTo("reset");
    assertThat(wakes(issue)).hasSize(1);
  }

  @Test
  @DisplayName("한도 대기 기록이 깨져 읽을 수 없으면 지금 담당 AI 를 대기 AI 로 보고, 한도인 동안 기다렸다 풀리면 깨운다(WP-2401 리뷰 후속)")
  void brokenWaitPayloadTreatsAssigneesAsWaiting() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot));
    Instant entered = enteredAt(issue);
    Instant resetsAt = entered.plus(Duration.ofHours(2));
    bindLimited(bot, "한도계정K", resetsAt);
    runDue(entered.plus(Duration.ofMinutes(31)));
    assertThat(events(issue, "NODE_LIMIT_WAIT")).hasSize(1);
    appEvents.clear();

    // 원래 기록(nodeRunId 등)은 두고 읽기 한도(중첩 깊이)를 넘게 겹친 배열을 덧붙인다 — DB(JSONB)에는 들어가지만
    // 읽는 쪽(limitWaitOf)이 파싱하다 예외를 낸다.
    var waitEvent =
        WORKFLOW_RUN_EVENT
            .TYPE
            .eq("NODE_LIMIT_WAIT")
            .and(WORKFLOW_RUN_EVENT.RUN_ID.eq(runIdOf(issue)));
    String original =
        dsl.select(WORKFLOW_RUN_EVENT.PAYLOAD)
            .from(WORKFLOW_RUN_EVENT)
            .where(waitEvent)
            .fetchSingle()
            .value1()
            .data();
    String deep = "[".repeat(3000) + "]".repeat(3000);
    String broken = original.substring(0, original.lastIndexOf('}')) + ",\"pad\":" + deep + "}";
    dsl.update(WORKFLOW_RUN_EVENT)
        .set(WORKFLOW_RUN_EVENT.PAYLOAD, JSONB.valueOf(broken))
        .where(waitEvent)
        .execute();

    // 아직 한도 — 회차가 실패로 남지 않고(예외 없이) 대기를 이어 간다.
    runDue(entered.plus(Duration.ofMinutes(33)));
    assertThat(events(issue, "NODE_LIMIT_CLEARED")).isEmpty();
    assertThat(wakes(issue)).isEmpty();
    assertThat(runStatus(issue)).isEqualTo("RUNNING");

    // 한도가 풀리면 담당 AI 를 깨운다.
    runDue(resetsAt.plus(Duration.ofMinutes(1)));
    List<JsonNode> clears = events(issue, "NODE_LIMIT_CLEARED");
    assertThat(clears).hasSize(1);
    assertThat(clears.getFirst().get("via").asString()).isEqualTo("reset");
    assertThat(clears.getFirst().get("agents").get(0).get("id").asLong()).isEqualTo(bot);
    assertThat(wakes(issue)).hasSize(1);
    assertThat(wakes(issue).getFirst().agentIds()).containsExactly(bot);
  }

  @Test
  @DisplayName("한도 대기 중인 시작한 AI 가 오프라인 2시간을 넘기면 한도가 남아도 OFFLINE 으로 멈추고 깨우지 않는다(WP-3035 리뷰 후속)")
  void limitWaitingStartedAgentOfflineSuspends() {
    // 접속은 들어갈 때 한 번뿐인 외부 AI — 일을 시작한 뒤 한도에 닿고 접속이 끊긴다.
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot));
    Instant entered = enteredAt(issue);
    setRow(issue, bot, "WORKING", entered);
    bindLimited(bot, "한도계정O", entered.plus(Duration.ofHours(5)));
    // 접속 판정은 DB 시각(now())으로 하므로 마지막 접속을 3시간 전으로 돌려 접속 끊김(살아 있지 않음)으로 만든다. 오프라인 경과는 마지막 소식(들어간
    // 시각)부터 감시 시각으로 센다.
    dsl.update(AGENT_CONNECTION)
        .set(
            AGENT_CONNECTION.LAST_SEEN_AT,
            entered.minus(Duration.ofHours(3)).atOffset(ZoneOffset.UTC))
        .where(AGENT_CONNECTION.USER_ID.eq(bot))
        .execute();
    // 소식 없음(SILENCE) 기준이 오프라인 2시간보다 먼저 와 한도 대기에 들어간다.
    runDue(entered.plus(Duration.ofMinutes(61)));
    assertThat(events(issue, "NODE_LIMIT_WAIT")).hasSize(1);
    assertThat(runStatus(issue)).isEqualTo("RUNNING");
    appEvents.clear();

    // 한도는 아직이지만 오프라인 2시간을 넘겼다 — 대기에 묶여 아무도 모르는 채 남지 않고 멈춘다.
    runDue(entered.plus(Duration.ofHours(2)).plus(Duration.ofMinutes(1)));

    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    List<JsonNode> stops = events(issue, "NODE_UNRESPONSIVE");
    assertThat(stops).hasSize(1);
    assertThat(stops.getFirst().get("rule").asString()).isEqualTo("OFFLINE");
    assertThat(wakes(issue)).isEmpty();
    assertThat(events(issue, "NODE_LIMIT_CLEARED")).isEmpty();
  }

  @Test
  @DisplayName("대기 중 담당 AI 가 일을 시작하면 풀림(alive)만 남기고 깨우지 않는다")
  void limitWaitEndsWithoutWakeWhenAgentStartsWorking() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot));
    Instant entered = enteredAt(issue);
    bindLimited(bot, "한도계정E", entered.plus(Duration.ofHours(2)));
    runDue(entered.plus(Duration.ofMinutes(31)));
    assertThat(events(issue, "NODE_LIMIT_WAIT")).hasSize(1);
    appEvents.clear();

    Instant now = entered.plus(Duration.ofMinutes(40));
    setRow(issue, bot, "WORKING", now);
    runDue(now);

    List<JsonNode> clears = events(issue, "NODE_LIMIT_CLEARED");
    assertThat(clears).hasSize(1);
    assertThat(clears.getFirst().get("via").asString()).isEqualTo("alive");
    assertThat(wakes(issue)).isEmpty();
    assertThat(rowState(issue, bot)).isEqualTo("WORKING");
    assertThat(runStatus(issue)).isEqualTo("RUNNING");
  }

  @Test
  @DisplayName("접속 중(살아 있음)이지만 시작 전인 AI 도 한도에 닿으면 한도 대기를 남기고, 한도가 남은 동안 풀리지 않으며, 풀리면 깨운다(WP-2596)")
  void aliveNotStartedAgentEntersLimitWaitAndIsNotClearedWhileLimited() {
    long bot = agent("EXTERNAL");
    agentConnectionRepository.touch(List.of(bot));
    long issue = started(agentYaml(bot));
    Instant entered = enteredAt(issue);
    Instant resetsAt = entered.plus(Duration.ofHours(2));
    bindLimited(bot, "한도계정L", resetsAt);

    // pickup 전에는 아무것도 없고, 지나면 멈추지 않고 한도 대기가 한 번 남는다.
    runDue(entered.plus(Duration.ofMinutes(29)));
    assertThat(events(issue, "NODE_LIMIT_WAIT")).isEmpty();
    runDue(entered.plus(Duration.ofMinutes(31)));
    assertThat(events(issue, "NODE_LIMIT_WAIT")).hasSize(1);
    assertThat(events(issue, "NODE_UNRESPONSIVE")).isEmpty();
    assertThat(runStatus(issue)).isEqualTo("RUNNING");

    // 아직 한도이고 시작도 안 했으면 풀림(alive)이 남지 않는다.
    appEvents.clear();
    runDue(entered.plus(Duration.ofMinutes(40)));
    assertThat(events(issue, "NODE_LIMIT_CLEARED")).isEmpty();
    assertThat(wakes(issue)).isEmpty();

    // 한도가 풀리면 reset 으로 풀리고 다시 깨운다.
    runDue(resetsAt.plus(Duration.ofMinutes(1)));
    List<JsonNode> clears = events(issue, "NODE_LIMIT_CLEARED");
    assertThat(clears).hasSize(1);
    assertThat(clears.getFirst().get("via").asString()).isEqualTo("reset");
    assertThat(wakes(issue)).hasSize(1);
    assertThat(runStatus(issue)).isEqualTo("RUNNING");
  }

  @Test
  @DisplayName("다시 깨울 때 작업 행이 WORKING 인 담당은 행 상태는 그대로 두되 깨우기 대상에는 싣는다")
  void rewakeKeepsWorkingRowStateButWakesIt() {
    long botA = agent("EXTERNAL");
    long botB = agent("EXTERNAL");
    // WP-3035: B 는 managed 로 이 이슈 키를 들고 있지 않아(소식 없음 + 한도) 반응 없음으로 본다 — 접속 중인 일반 외부 AI 는 소식이 끊겨도 꺼진
    // 것이 아니다.
    notAlive(botB);
    long issue = started(agentYaml2(botA, botB), botA, botB);
    Instant entered = enteredAt(issue);
    Instant resetsAt = entered.plus(Duration.ofHours(3));
    bindLimited(botA, "한도계정FA", resetsAt);
    bindLimited(botB, "한도계정FB", resetsAt);
    // B 는 일하다 소식이 끊김(진입 시각에 마지막 보고, 이 이슈 키를 들고 있지 않음) — 소식 없음 + 한도.
    setRow(issue, botB, "WORKING", entered);

    runDue(entered.plus(Duration.ofMinutes(61)));
    List<JsonNode> waits = events(issue, "NODE_LIMIT_WAIT");
    assertThat(waits).hasSize(1);
    assertThat(waits.getFirst().get("agents")).hasSize(2);
    appEvents.clear();

    runDue(resetsAt.plus(Duration.ofMinutes(1)));

    assertThat(events(issue, "NODE_LIMIT_CLEARED")).hasSize(1);
    assertThat(wakes(issue)).hasSize(1);
    assertThat(wakes(issue).getFirst().agentIds()).containsExactlyInAnyOrder(botA, botB);
    assertThat(rowState(issue, botB)).isEqualTo("WORKING");
    assertThat(rowState(issue, botA)).isEqualTo("SUBMITTED");
  }

  @Test
  @DisplayName("담당 둘 중 하나는 반응 없음, 하나는 한도면 멈추지 않고 한도 AI 만 대기로 남긴다")
  void oneUnresponsiveOneLimitedWaitsInsteadOfSuspending() {
    long botA = agent("EXTERNAL");
    notAlive(botA); // WP-3035: A 는 접속 중이어도 살아 있지 않아 시작 안 함(반응 없음)으로 본다.
    long botB = agent("EXTERNAL");
    long issue = started(agentYaml2(botA, botB), botA, botB);
    Instant entered = enteredAt(issue);
    bindLimited(botB, "한도계정G", entered.plus(Duration.ofHours(2)));

    runDue(entered.plus(Duration.ofMinutes(31)));

    assertThat(runStatus(issue)).isEqualTo("RUNNING");
    List<JsonNode> waits = events(issue, "NODE_LIMIT_WAIT");
    assertThat(waits).hasSize(1);
    JsonNode agents = waits.getFirst().get("agents");
    assertThat(agents).hasSize(1);
    assertThat(agents.get(0).get("id").asLong()).isEqualTo(botB);
    assertThat(events(issue, "NODE_UNRESPONSIVE")).isEmpty();
  }

  @Test
  @DisplayName("계정 조회가 5분 넘게 오래됐으면 멈추기 전에 한 번 다시 조회하고 그 회차는 미룬다")
  void staleCheckDefersSuspensionOnce() {
    long bot = agent("EXTERNAL");
    notAlive(bot); // WP-3035: 접속 중이어도 살아 있지 않은 AI 라야 시작 안 함(PICKUP)으로 멈춘다.
    long issue = started(agentYaml(bot));
    Instant entered = enteredAt(issue);
    long account = bindOk(bot, "보통계정H", entered.plus(Duration.ofHours(2)));
    Instant now = entered.plus(Duration.ofMinutes(31));
    setCheckedAt(account, now.minus(Duration.ofMinutes(6)));
    doReturn(true).when(limits).requestCheck(bot);

    runDue(now);

    assertThat(runStatus(issue)).isEqualTo("RUNNING");
    verify(limits, times(1)).requestCheck(bot);

    Instant next = entered.plus(Duration.ofMinutes(32));
    setCheckedAt(account, next);
    runDue(next);

    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    verify(limits, times(1)).requestCheck(bot);
  }

  @Test
  @DisplayName("오래된 조회를 다시 요청했지만 선점하지 못했으면 그 회차에 멈춘다")
  void staleCheckNotClaimedSuspendsNow() {
    long bot = agent("EXTERNAL");
    notAlive(bot); // WP-3035: 접속 중이어도 살아 있지 않은 AI 라야 시작 안 함(PICKUP)으로 멈춘다.
    long issue = started(agentYaml(bot));
    Instant entered = enteredAt(issue);
    long account = bindOk(bot, "보통계정I", entered.plus(Duration.ofHours(2)));
    Instant now = entered.plus(Duration.ofMinutes(31));
    setCheckedAt(account, now.minus(Duration.ofMinutes(6)));

    runDue(now);

    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    verify(limits, times(1)).requestCheck(bot);
  }

  @Test
  @DisplayName("낡은 한도 정보로 한도 대기에 들어가기 전에 다시 조회하고, 조회가 돌았으면 그 회차는 대기를 남기지 않는다")
  void staleLimitInfoDefersWaitEntryWhenCheckClaimed() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot));
    Instant entered = enteredAt(issue);
    long account = bindLimited(bot, "한도계정W1", entered.plus(Duration.ofHours(2)));
    Instant now = entered.plus(Duration.ofMinutes(31));
    setCheckedAt(account, now.minus(Duration.ofMinutes(6)));
    doReturn(true).when(limits).requestCheck(bot);

    runDue(now);

    assertThat(events(issue, "NODE_LIMIT_WAIT")).isEmpty();
    assertThat(runStatus(issue)).isEqualTo("RUNNING");
    verify(limits, times(1)).requestCheck(bot);

    // 다음 회차 — 새 조회 결과(신선)로 판정해 대기에 들어간다.
    Instant next = entered.plus(Duration.ofMinutes(32));
    setCheckedAt(account, next);
    runDue(next);
    assertThat(events(issue, "NODE_LIMIT_WAIT")).hasSize(1);
  }

  @Test
  @DisplayName("낡은 한도 정보라도 다시 조회를 선점하지 못했으면 그 회차에 한도 대기를 남긴다")
  void staleLimitInfoNotClaimedStillWaits() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot));
    Instant entered = enteredAt(issue);
    long account = bindLimited(bot, "한도계정W2", entered.plus(Duration.ofHours(2)));
    Instant now = entered.plus(Duration.ofMinutes(31));
    setCheckedAt(account, now.minus(Duration.ofMinutes(6)));

    runDue(now);

    assertThat(events(issue, "NODE_LIMIT_WAIT")).hasSize(1);
    verify(limits, times(1)).requestCheck(bot);
  }

  @Test
  @DisplayName("풀린 뒤 같은 방문에서 다시 한도에 걸리면 풀린 시각부터 센 뒤 새 대기를 남긴다")
  void waitingAgainAfterClearCountsFromNewBase() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot));
    Instant entered = enteredAt(issue);
    bindLimited(bot, "한도계정J1", entered.plus(Duration.ofHours(2)));
    runDue(entered.plus(Duration.ofMinutes(31)));
    bindings.delete(bot);
    Instant cleared = entered.plus(Duration.ofMinutes(33));
    runDue(cleared);
    assertThat(events(issue, "NODE_LIMIT_CLEARED")).hasSize(1);

    // 다시 한도 계정에 묶인다 — 풀린 시각 기준 29분이면 아직, 31분이면 두 번째 대기.
    bindLimited(bot, "한도계정J2", cleared.plus(Duration.ofHours(2)));
    runDue(cleared.plus(Duration.ofMinutes(29)));
    assertThat(events(issue, "NODE_LIMIT_WAIT")).hasSize(1);
    runDue(cleared.plus(Duration.ofMinutes(31)));
    assertThat(events(issue, "NODE_LIMIT_WAIT")).hasSize(2);
    assertThat(runStatus(issue)).isEqualTo("RUNNING");
  }

  @Test
  @DisplayName("대기 AI 가 둘이고 초기화 시각이 다르면 payload 최상위 resetsAt 은 가장 이른 것이다")
  void waitPayloadResetsAtIsEarliest() {
    long botA = agent("EXTERNAL");
    long botB = agent("EXTERNAL");
    long issue = started(agentYaml2(botA, botB), botA, botB);
    Instant entered = enteredAt(issue);
    Instant early = entered.plus(Duration.ofHours(2));
    bindLimited(botA, "한도계정K1", entered.plus(Duration.ofHours(3)));
    bindLimited(botB, "한도계정K2", early);

    runDue(entered.plus(Duration.ofMinutes(31)));

    List<JsonNode> waits = events(issue, "NODE_LIMIT_WAIT");
    assertThat(waits).hasSize(1);
    assertThat(waits.getFirst().get("agents")).hasSize(2);
    assertThat(waits.getFirst().get("resetsAt").asString()).isEqualTo(early.toString());
  }

  @Test
  @DisplayName("초기화 시각을 아무도 모르면 WAIT payload 의 resetsAt 은 null 이다")
  void waitPayloadResetsAtNullWhenUnknown() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot));
    Instant entered = enteredAt(issue);
    bindLimited(bot, "한도계정L", null);

    runDue(entered.plus(Duration.ofMinutes(31)));

    List<JsonNode> waits = events(issue, "NODE_LIMIT_WAIT");
    assertThat(waits).hasSize(1);
    JsonNode r = waits.getFirst().get("resetsAt");
    assertThat(r == null || r.isNull()).isTrue();
  }

  @Test
  @DisplayName("계정의 마지막 조회 시각이 없으면 오래된 것으로 보고 다시 조회를 요청한다")
  void nullCheckedAtCountsAsStale() {
    long bot = agent("EXTERNAL");
    notAlive(bot); // WP-3035: 접속 중이어도 살아 있지 않은 AI 라야 멈추기 직전 재조회에 닿는다.
    long issue = started(agentYaml(bot));
    Instant entered = enteredAt(issue);
    long account =
        accounts.insert(
            "anthropic", "조회없음M", "iv:cipher", null, null, "ACTIVE", null, null, true, null);
    bindings.upsert(bot, account, null, null, null);
    doReturn(true).when(limits).requestCheck(bot);

    runDue(entered.plus(Duration.ofMinutes(31)));

    verify(limits, times(1)).requestCheck(bot);
    assertThat(runStatus(issue)).isEqualTo("RUNNING");
  }

  @Test
  @DisplayName("계정에 묶이지 않은 AI 는 지금처럼 멈추고 재조회하지 않는다")
  void unboundAgentKeepsCurrentBehavior() {
    long bot = agent("EXTERNAL");
    notAlive(bot); // WP-3035: 접속 중이어도 살아 있지 않은 AI 라야 시작 안 함(PICKUP)으로 멈춘다.
    long issue = started(agentYaml(bot));
    Instant entered = enteredAt(issue);

    runDue(entered.plus(Duration.ofMinutes(31)));

    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    assertThat(events(issue, "NODE_LIMIT_WAIT")).isEmpty();
    verify(limits, never()).requestCheck(anyLong());
  }

  @Test
  @DisplayName("한도 대기 중에는 view 의 currentNode.limitWait 에 AI 이름·초기화 시각이 있고 풀리면 없다")
  void workflowViewShowsLimitWaitWhileWaitingAndNullAfterClear() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot));
    Instant entered = enteredAt(issue);
    Instant resetsAt = entered.plus(Duration.ofHours(2));
    bindLimited(bot, "한도계정V", resetsAt);
    runDue(entered.plus(Duration.ofMinutes(31)));

    JsonNode waiting =
        ok(get(API + "/issues/" + issue + "/workflow"), pm).get("currentNode").get("limitWait");
    assertThat(waiting).isNotNull();
    assertThat(waiting.get("agentNames").get(0).asString()).isEqualTo(name(bot));
    assertThat(Instant.parse(waiting.get("resetsAt").asString())).isEqualTo(resetsAt);

    runDue(resetsAt.plus(Duration.ofMinutes(1)));
    JsonNode after =
        ok(get(API + "/issues/" + issue + "/workflow"), pm).get("currentNode").get("limitWait");
    assertThat(after == null || after.isNull()).isTrue();
  }

  // ───────────────────────── 시험 도우미 ─────────────────────────

  /** 시각을 고정하고 감시를 한 번 돌린다. */
  private int runDue(Instant now) {
    doReturn(now).when(issueClock).now();
    return unresponsiveService.runDue(now);
  }

  /** AI 를 100% 로 거절된 5시간 창(resetsAt 에 풀림)을 가진 새 계정에 묶는다. */
  private long bindLimited(long agent, String label, Instant resetsAt) {
    long account =
        accounts.insert(
            "anthropic", label, "iv:cipher", null, null, "ACTIVE", null, null, true, null);
    bindings.upsert(agent, account, null, null, null);
    usage.saveSuccess(
        account,
        List.of(
            new UsageSnapshot(
                UsageWindow.FIVE_HOUR,
                new BigDecimal("100"),
                resetsAt,
                "rejected",
                resetsAt == null ? Instant.now() : resetsAt.minus(Duration.ofHours(5)))),
        true);
    return account;
  }

  /** AI 를 사용률 10%(한도 아님) 계정에 묶는다. */
  private long bindOk(long agent, String label, Instant resetsAt) {
    long account =
        accounts.insert(
            "anthropic", label, "iv:cipher", null, null, "ACTIVE", null, null, true, null);
    bindings.upsert(agent, account, null, null, null);
    usage.saveSuccess(
        account,
        List.of(
            new UsageSnapshot(
                UsageWindow.FIVE_HOUR,
                new BigDecimal("10"),
                resetsAt,
                "allowed",
                resetsAt.minus(Duration.ofHours(5)))),
        false);
    return account;
  }

  /** 계정 조회 시각을 시험 시각에 맞춘다(DB now() 로 찍힌 값을 덮는다). */
  private void setCheckedAt(long account, Instant at) {
    dsl.update(AGENT_ACCOUNT_USAGE_CHECK)
        .set(AGENT_ACCOUNT_USAGE_CHECK.CHECKED_AT, at.atOffset(ZoneOffset.UTC))
        .where(AGENT_ACCOUNT_USAGE_CHECK.ACCOUNT_ID.eq(account))
        .execute();
  }

  /** 이슈의 그 AI 진행 중 작업 행 상태·갱신 시각을 바꾼다. */
  private void setRow(long issue, long bot, String state, Instant updatedAt) {
    dsl.update(AGENT_WORK)
        .set(AGENT_WORK.STATE, state)
        .set(AGENT_WORK.UPDATED_AT, updatedAt.atOffset(ZoneOffset.UTC))
        .where(AGENT_WORK.ISSUE_ID.eq(issue).and(AGENT_WORK.WORKER_ID.eq(bot)))
        .and(AGENT_WORK.ENDED_AT.isNull())
        .execute();
  }

  private String rowState(long issue, long bot) {
    return dsl.select(AGENT_WORK.STATE)
        .from(AGENT_WORK)
        .where(AGENT_WORK.ISSUE_ID.eq(issue).and(AGENT_WORK.WORKER_ID.eq(bot)))
        .and(AGENT_WORK.ENDED_AT.isNull())
        .fetchSingle()
        .value1();
  }

  /** 이 이슈에 대해 기록된 깨우기 이벤트. */
  private List<WorkflowNodeWakeEvent> wakes(long issue) {
    return appEvents.stream(WorkflowNodeWakeEvent.class).filter(e -> e.issueId() == issue).toList();
  }

  private long started(String yaml, long... agentAssignees) {
    long wf = publish(yaml);
    long issue = createIssue();
    TestFixtures.seedAssignees(dsl, pm, issue, lead);
    TestFixtures.seedAssignees(dsl, pm, issue, agentAssignees);
    ok(
        post(API + "/issues/" + issue + "/workflow/start")
            .content(json("workflowId", wf, "dryRun", false)),
        pm);
    TestFixtures.seedAssignees(dsl, pm, issue, lead);
    return issue;
  }

  /** bot 이 맡는 work(agent_task) 하나. */
  private String agentYaml(long bot) {
    return """
    schema: genia/workflow@1
    name: 한도
    roles:
      lead: { members: ["%s"] }
      bot: { members: ["%s"] }
    nodes:
      start: { type: start }
      route: { type: decision, default: work }
      work: { type: agent_task, role: bot, instructions: 작업, outcomes: { done: { to: end } } }
      end: { type: end }
    start:
      - { when: { assigneeRole: lead }, to: route }
    """
        .formatted(username(lead), username(bot));
  }

  /** 두 AI 가 함께 맡는 work. */
  private String agentYaml2(long bot, long bot2) {
    return """
    schema: genia/workflow@1
    name: 둘
    roles:
      lead: { members: ["%s"] }
      bot: { members: ["%s", "%s"] }
    nodes:
      start: { type: start }
      route: { type: decision, default: work }
      work: { type: agent_task, role: bot, instructions: 작업, outcomes: { done: { to: end } } }
      end: { type: end }
    start:
      - { when: { assigneeRole: lead }, to: route }
    """
        .formatted(username(lead), username(bot), username(bot2));
  }

  private long publish(String yaml) {
    JsonNode created =
        ok(
            post(API + "/projects/" + projectId + "/workflows")
                .content(json("name", "흐름 " + UUID.randomUUID(), "yaml", yaml)),
            pm,
            201);
    long id = created.get("id").asLong();
    ok(post(API + "/workflows/" + id + "/publish"), pm, 200);
    dsl.update(com.workplace.jooq.Tables.WORKFLOW)
        .set(com.workplace.jooq.Tables.WORKFLOW.ENABLED, false)
        .where(com.workplace.jooq.Tables.WORKFLOW.PROJECT_ID.eq(projectId))
        .execute();
    ok(patch(API + "/workflows/" + id).content(json("enabled", true)), pm, 200);
    return id;
  }

  private long createIssue() {
    return ok(
            post(API + "/projects/" + key + "/issues")
                .content(json("title", "이슈", "assigneeIds", List.of())),
            pm)
        .get("id")
        .asLong();
  }

  private long human() {
    long id = withMembership(TestFixtures.createHuman(dsl));
    TestFixtures.grantRole(dsl, id, "USER");
    return id;
  }

  /**
   * 프로젝트 구성원 AI — runtime 은 INTERNAL|EXTERNAL. WP-3035: 외부 AI 는 접속 중(15분 창 안)으로 둔다 — 접속하지 않은 외부 AI
   * 는 시작 전에 PICKUP 이 아니라 오프라인(2시간) 규칙을 받고, 오프라인은 한도 대기로 바뀌지 않아 이 시험의 한도 대기 흐름을 탈 수 없다. 접속 중인 AI 는
   * 예전처럼 PICKUP 기준을 넘기고 한도에 닿으면 한도 대기가 된다.
   */
  private long agent(String runtime) {
    long id = withMembership(TestFixtures.createAgentNoToken(dsl));
    dsl.update(USER).set(USER.AGENT_RUNTIME, runtime).where(USER.ID.eq(id)).execute();
    projectMemberRepository.insert(projectId, id, "MEMBER");
    if ("EXTERNAL".equals(runtime)) agentConnectionRepository.touch(List.of(id));
    return id;
  }

  /**
   * 접속 중이지만 살아 있지 않은 AI 로 만든다(WP-3035) — 실행 중(RUN·RUNNING)인 managed AI 를 runner 가 접속
   * 문제(RESTARTING)로 판정한 상태라 한도가 아니면 PICKUP 으로 멈춘다. 한도 아닌 AI 가 시작 안 함으로 멈추는 흐름을 시험할 때 쓴다(접속 중인 일반 외부
   * AI 는 살아 있어 멈추지 않고, 접속이 끊긴 외부 AI 는 오프라인(2시간) 규칙을 받는다). 판정 시각은 방문에 들어가기 전이라 시작 안 함 기준은 방문에 들어간
   * 시각부터 센다.
   */
  private void notAlive(long bot) {
    dsl.insertInto(AGENT_RUNTIME_SETTING)
        .set(AGENT_RUNTIME_SETTING.AGENT_USER_ID, bot)
        .set(AGENT_RUNTIME_SETTING.TEMPLATE_NAME, "claude-code")
        .set(AGENT_RUNTIME_SETTING.TEMPLATE_VERSION, "1")
        .set(AGENT_RUNTIME_SETTING.DESIRED, "RUN")
        .set(AGENT_RUNTIME_SETTING.PHASE, "RUNNING")
        .execute();
    dsl.update(AGENT_RUNTIME_SETTING)
        .set(AGENT_RUNTIME_SETTING.OBSERVED_GENERATION, AGENT_RUNTIME_SETTING.GENERATION)
        .set(AGENT_RUNTIME_SETTING.OBSERVED_CONNECTION, "RESTARTING")
        .set(
            AGENT_RUNTIME_SETTING.OBSERVED_CONNECTION_SINCE,
            Instant.now().minus(Duration.ofMinutes(5)).atOffset(ZoneOffset.UTC))
        .where(AGENT_RUNTIME_SETTING.AGENT_USER_ID.eq(bot))
        .execute();
  }

  private String username(long userId) {
    return dsl.select(USER.USERNAME).from(USER).where(USER.ID.eq(userId)).fetchSingle().value1();
  }

  private String name(long userId) {
    return dsl.select(USER.NAME).from(USER).where(USER.ID.eq(userId)).fetchSingle().value1();
  }

  private String json(Object... pairs) {
    Map<String, Object> map = new LinkedHashMap<>();
    for (int i = 0; i < pairs.length; i += 2) map.put((String) pairs[i], pairs[i + 1]);
    return om.writeValueAsString(map);
  }

  private JsonNode ok(MockHttpServletRequestBuilder req, long caller) {
    return ok(req, caller, 200);
  }

  private JsonNode ok(MockHttpServletRequestBuilder req, long caller, int status) {
    req.contentType(MediaType.APPLICATION_JSON);
    req.header("Authorization", "Bearer " + jwt.generateAccessToken(caller, "u-" + caller, 1L));
    try {
      var response = mvc.perform(req).andReturn().getResponse();
      String text = response.getContentAsString(StandardCharsets.UTF_8);
      assertThat(response.getStatus()).as("%s", text).isEqualTo(status);
      return text.isBlank() ? null : om.readTree(text);
    } catch (Exception e) {
      throw new IllegalStateException("요청 실패", e);
    } finally {
      TenantContext.set(1L);
    }
  }

  /** work 노드의 가장 최근 방문 행. */
  private NodeRunRecord visit(long issue) {
    return dsl.selectFrom(NODE_RUN)
        .where(NODE_RUN.RUN_ID.in(runIdOf(issue)).and(NODE_RUN.NODE_KEY.eq("work")))
        .orderBy(NODE_RUN.ID.desc())
        .limit(1)
        .fetchSingle();
  }

  /** 실행의 방문 수(모든 노드). */
  private int visitCount(long issue) {
    return dsl.fetchCount(NODE_RUN, NODE_RUN.RUN_ID.in(runIdOf(issue)));
  }

  private org.jooq.Select<org.jooq.Record1<Long>> runIdOf(long issue) {
    return dsl.select(WORKFLOW_RUN.ID).from(WORKFLOW_RUN).where(WORKFLOW_RUN.ISSUE_ID.eq(issue));
  }

  private Instant enteredAt(long issue) {
    return visit(issue).getEnteredAt().toInstant();
  }

  private String runStatus(long issue) {
    return dsl.select(WORKFLOW_RUN.STATUS)
        .from(WORKFLOW_RUN)
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .fetchSingle()
        .value1();
  }

  /** 이슈 실행의 그 종류 이벤트 payload(일어난 순서). */
  private List<JsonNode> events(long issue, String type) {
    return dsl.select(WORKFLOW_RUN_EVENT.PAYLOAD)
        .from(WORKFLOW_RUN_EVENT)
        .join(WORKFLOW_RUN)
        .on(WORKFLOW_RUN.ID.eq(WORKFLOW_RUN_EVENT.RUN_ID))
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .and(WORKFLOW_RUN_EVENT.TYPE.eq(type))
        .orderBy(WORKFLOW_RUN_EVENT.ID)
        .fetch(r -> om.readTree(r.value1().data()));
  }
}
