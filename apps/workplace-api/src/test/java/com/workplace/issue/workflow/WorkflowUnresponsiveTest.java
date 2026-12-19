package com.workplace.issue.workflow;

import static com.workplace.jooq.Tables.AGENT_CONNECTION;
import static com.workplace.jooq.Tables.AGENT_RUNTIME_SETTING;
import static com.workplace.jooq.Tables.AGENT_WORK;
import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.NODE_RUN;
import static com.workplace.jooq.Tables.NOTIFICATION;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.WORKFLOW_RUN;
import static com.workplace.jooq.Tables.WORKFLOW_RUN_EVENT;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doReturn;
import static org.mockito.Mockito.doThrow;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import com.workplace.agentruntime.repository.AgentRuntimeSettingRepository;
import com.workplace.agentruntime.repository.AgentRuntimeSettingRepository.Row;
import com.workplace.global.ai.AgentRuntimeSummaries;
import com.workplace.global.realtime.AgentConnectionRepository;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.service.IssueClock;
import com.workplace.issue.workflow.service.WorkflowAgentWorkBridge;
import com.workplace.issue.workflow.service.WorkflowTimerService;
import com.workplace.issue.workflow.service.WorkflowUnresponsiveService;
import com.workplace.jooq.tables.records.NodeRunRecord;
import com.workplace.project.dto.AddMemberRequest;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.repository.ProjectMemberRepository;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.jooq.DSLContext;
import org.jooq.impl.DSL;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * WP-2249 담당 AI 반응 없음 감시(WorkflowUnresponsiveService) — 기준이 지나면 실행을 SUSPENDED(조치 필요)로, 지금 방문을
 * FAILED(error = 까닭 문구)로 바꾸고 NODE_UNRESPONSIVE 이벤트 하나와 WORKFLOW_UNRESPONSIVE 알림(이슈 담당 사람 + 관리자)을
 * 남긴다.
 *
 * <p>시각은 {@link IssueClock#now()} 를 방문의 entered_at 기준으로 고정해 「오래 반응 없는」 상황을 만든다. 서비스는 시험 트랜잭션 안에서 직접
 * 부른다(스케줄러는 테스트 프로필에서 꺼져 있다) — 방문 트랜잭션(NESTED)은 시험 트랜잭션의 세이브포인트로 돈다. 반환값은 테넌트 전체 수라 정확한 수를 단언하지 않고
 * 이 시험이 만든 이슈의 실행·이벤트·알림으로 판정한다.
 */
@Transactional
class WorkflowUnresponsiveTest extends IntegrationTestBase {

  private static final String API = "/api/v1";

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired DSLContext dsl;
  @Autowired AgentRuntimeSettingRepository settings;
  @Autowired JwtTokenProvider jwt;
  @Autowired ProjectService projectService;
  @Autowired ProjectMemberRepository projectMemberRepository;
  @Autowired IssueClock issueClock;
  @Autowired AgentConnectionRepository agentConnectionRepository;
  @Autowired WorkflowUnresponsiveService unresponsiveService;
  @Autowired WorkflowTimerService timerService;

  /** 잠근 뒤 다시 읽기 전에 방문을 옮기는 시험용 스파이. */
  @MockitoSpyBean IssueRepository issueRepository;

  /** 멈춤 쓰기를 끝낸 직후(알림 이벤트 발행 직전)에 테넌트 문맥을 비우는 시험용 스파이(WP-2427). */
  @MockitoSpyBean WorkflowAgentWorkBridge bridge;

  /** 시각 기록 실패 시험용 스파이(WP-2753) — 평소엔 실제 구현을 부른다. */
  @MockitoSpyBean AgentRuntimeSummaries agentRuntimeSummaries;

  /** 프로젝트 OWNER(관리자). */
  private long pm;

  /** 이슈 담당 사람(시작 역할). */
  private long lead;

  private String key;
  private long projectId;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    pm = human();
    lead = human();
    key = uniqueProjectKey("WU");
    projectId = projectService.create(pm, new CreateProjectRequest(key, "감시", "x", "TEAM")).id();
    TenantContext.set(1L);
    projectService.addMember(pm, key, new AddMemberRequest(lead, "MEMBER"));
  }

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  @Test
  @DisplayName(
      "접속하지 않은 외부 AI 가 시작 전 2시간 넘게 오프라인이면 실행 SUSPENDED·방문 FAILED·이벤트 1건·담당 사람과 관리자에게 알림(WP-3035)")
  void pickup_suspendsRun_failsVisit_recordsEvent_andNotifies() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot, "", ""));
    NodeRunRecord visit = visit(issue, "work");
    Instant entered = visit.getEnteredAt().toInstant();

    // WP-3035: 접속하지 않은 외부 AI 는 첫 방문에서 PICKUP(30분)이 아니라 오프라인 기준(2시간)으로 멈춘다 — 옮길 후보가 없어 OFFLINE 으로
    // 멈춘다.
    runDue(entered.plus(Duration.ofMinutes(119)));
    assertThat(runStatus(issue)).isEqualTo("RUNNING");
    assertThat(events(issue)).isEmpty();

    assertThat(runDue(entered.plus(Duration.ofHours(2)))).isGreaterThanOrEqualTo(1);

    String message = "담당 AI " + name(bot) + " 2시간째 오프라인 · 마지막 접속 없음";
    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    assertThat(runRevision(issue)).isEqualTo(1);
    NodeRunRecord after = visit(issue, "work");
    assertThat(after.getStatus()).isEqualTo("FAILED");
    assertThat(after.getError()).isEqualTo(message);
    assertThat(events(issue)).hasSize(1);
    JsonNode p = events(issue).getFirst();
    assertThat(p.get("node").asString()).isEqualTo("work");
    assertThat(p.get("nodeRunId").asLong()).isEqualTo(visit.getId());
    assertThat(p.get("rule").asString()).isEqualTo("OFFLINE");
    assertThat(p.get("thresholdMinutes").asLong()).isEqualTo(120);
    assertThat(p.get("message").asString()).isEqualTo(message);
    JsonNode agent = p.get("agents").get(0);
    assertThat(agent.get("id").asLong()).isEqualTo(bot);
    assertThat(agent.get("name").asString()).isEqualTo(name(bot));
    assertThat(agent.get("lastSeenAt").isNull()).isTrue();
    assertThat(agent.get("busyKeys").isArray()).isTrue();
    assertThat(recipients(issue)).containsExactlyInAnyOrder(lead, pm);

    // 화면·MCP 가 읽는 멈춘 까닭(Task 4 suspendReason)이 UNRESPONSIVE 로 보인다.
    JsonNode reason =
        ok(get(API + "/issues/" + issue + "/workflow"), pm).get("currentNode").get("suspendReason");
    assertThat(reason.get("rule").asString()).isEqualTo("UNRESPONSIVE");
    assertThat(reason.get("message").asString()).isEqualTo(message);
  }

  @Test
  @DisplayName("사람 노드(human_task)는 오래 지나도 멈추지 않는다")
  void humanTask_neverSuspended() {
    long issue = started(humanYaml());
    runDue(enteredAt(issue, "work").plus(Duration.ofHours(10)));
    assertUntouched(issue);
  }

  @Test
  @DisplayName("사람을 기다리는(WAITING) 실행은 멈추지 않는다")
  void waitingRun_neverSuspended() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot, "", ""));
    setRunStatus(issue, "WAITING");
    runDue(enteredAt(issue, "work").plus(Duration.ofHours(10)));
    assertThat(runStatus(issue)).isEqualTo("WAITING");
    assertThat(events(issue)).isEmpty();
  }

  @Test
  @DisplayName("이미 멈춘 실행은 그대로 둔다")
  void alreadySuspended_noop() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot, "", ""));
    setRunStatus(issue, "SUSPENDED");
    int revision = runRevision(issue);
    runDue(enteredAt(issue, "work").plus(Duration.ofHours(10)));
    assertThat(runRevision(issue)).isEqualTo(revision);
    assertThat(events(issue)).isEmpty();
    assertThat(recipients(issue)).isEmpty();
  }

  @Test
  @DisplayName("질문 답을 3시간 기다린 뒤 돌아온 방문은 들어간 시각부터 다시 센다 — 10분 뒤 멈추지 않는다")
  void answeredAsk_clockRestarts() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot, "", ""));
    NodeRunRecord first = visit(issue, "work");
    ok(move(issue, "work", "ask", "질문입니다", 0, "k1"), pm);
    ok(move(issue, "work_ask", "answered", "답입니다", 1, "k2"), pm);
    // 첫 방문은 3시간 전에 들어간 것으로 — 질문 대기가 길었던 상황.
    dsl.update(NODE_RUN)
        .set(NODE_RUN.ENTERED_AT, first.getEnteredAt().minusHours(3))
        .where(NODE_RUN.ID.eq(first.getId()))
        .execute();
    NodeRunRecord second = visit(issue, "work");
    assertThat(second.getId()).isNotEqualTo(first.getId());

    runDue(second.getEnteredAt().toInstant().plus(Duration.ofMinutes(10)));

    assertThat(runStatus(issue)).isEqualTo("RUNNING");
    assertThat(events(issue)).isEmpty();
  }

  @Test
  @DisplayName("담당 AI 가 둘이고 하나가 살아 있으면 멈추지 않는다")
  void twoAgents_oneAlive_doesNotSuspend() {
    long bot = agent("EXTERNAL");
    long bot2 = agent("EXTERNAL");
    long issue = started(agentYaml2(bot, bot2), bot, bot2);
    assertThat(visit(issue, "work").getAssigneeIds()).contains(bot, bot2);
    // WP-3035: bot2 가 접속 중이어야 「다음 회차를 기다리는 반응 있음」이다 — 접속이 끊긴 채 2시간이 지나면 오프라인 규칙이 걸린다.
    agentConnectionRepository.touch(List.of(bot2));
    // bot2 는 다음 회차를 기다리는 중(SCHEDULED) — 반응 있음.
    dsl.update(AGENT_WORK)
        .set(AGENT_WORK.STATE, "SCHEDULED")
        .where(AGENT_WORK.ISSUE_ID.eq(issue).and(AGENT_WORK.WORKER_ID.eq(bot2)))
        .and(AGENT_WORK.ENDED_AT.isNull())
        .execute();

    runDue(enteredAt(issue, "work").plus(Duration.ofHours(5)));

    assertThat(runStatus(issue)).isEqualTo("RUNNING");
    assertThat(events(issue)).isEmpty();
  }

  @Test
  @DisplayName("담당 AI 가 둘이고 모두 반응 없으면 첫 AI 문구 + 「 외 1명」으로 멈춘다")
  void twoAgents_bothSilent_suspendsWithOthersCount() {
    long bot = agent("EXTERNAL");
    long bot2 = agent("EXTERNAL");
    long issue = started(agentYaml2(bot, bot2), bot, bot2);

    // WP-3035: 여럿이 맡은 노드는 오프라인 이동 대상이 아니라(옮길 수 없는 방문) 접속하지 않은 AI 여도 예전처럼 31분 PICKUP 으로 멈춘다.
    runDue(enteredAt(issue, "work").plus(Duration.ofMinutes(31)));

    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    assertThat(visit(issue, "work").getError())
        .isEqualTo("담당 AI " + name(bot) + " 깨운 뒤 31분 동안 시작 안 함 · 마지막 접속 없음 외 1명");
    assertThat(events(issue).getFirst().get("agents")).hasSize(2);
  }

  @Test
  @DisplayName("노드가 unresponsive: off 면 멈추지 않는다")
  void nodeOff_neverSuspended() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot, "", "    unresponsive: off\n"));
    runDue(enteredAt(issue, "work").plus(Duration.ofHours(10)));
    assertThat(runStatus(issue)).isEqualTo("RUNNING");
    assertThat(events(issue)).isEmpty();
  }

  @Test
  @DisplayName("정의 값을 쓴다 — defaults pickup 10분이면 9분엔 그대로, 11분에 멈춘다")
  void definitionValuesUsed() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot, "defaults:\n  unresponsive: { pickup: PT10M }\n", ""));
    Instant entered = enteredAt(issue, "work");
    // WP-3035: 접속 안 한 외부 AI 는 시작 전에 PICKUP 이 아니라 오프라인(2시간) 규칙을 받는다. 정의값(pickup) 시험은 접속 중이지만 runner
    // 가
    // 다시 띄우는 중(RESTARTING)으로 판정해 살아 있지 않은 managed AI 로 PICKUP 판정을 받게 한다.
    agentConnectionRepository.touch(List.of(bot));
    manageWith(bot, "RUN", "RUNNING");
    connectionVerdict(bot, "RESTARTING", entered.minus(Duration.ofMinutes(5)));

    runDue(entered.plus(Duration.ofMinutes(9)));
    assertThat(runStatus(issue)).isEqualTo("RUNNING");

    runDue(entered.plus(Duration.ofMinutes(11)));
    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    assertThat(events(issue).getFirst().get("thresholdMinutes").asLong()).isEqualTo(10);
  }

  @Test
  @DisplayName("두 번 돌려도 이벤트·revision·알림은 한 번")
  void secondRun_noDuplicate() {
    // WP-3035: 접속하지 않은 외부 AI 는 첫 방문에서 2시간 뒤에 OFFLINE 으로 멈춘다(예전엔 31분 PICKUP) — 3시간 뒤에 돌린다.
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot, "", ""));
    Instant now = enteredAt(issue, "work").plus(Duration.ofHours(3));

    runDue(now);
    runDue(now.plus(Duration.ofMinutes(1)));

    assertThat(events(issue)).hasSize(1);
    assertThat(runRevision(issue)).isEqualTo(1);
    assertThat(recipients(issue)).hasSize(2);
  }

  @Test
  @DisplayName("후보 조회 뒤 방문이 떠나면(잠근 뒤 다시 읽어 ACTIVE 아님) 아무것도 쓰지 않는다")
  void visitMovedAfterScan_noop() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot, "", ""));
    NodeRunRecord visit = visit(issue, "work");
    doAnswer(
            inv -> {
              if (Long.valueOf(issue).equals(inv.getArgument(0))) {
                dsl.update(NODE_RUN)
                    .set(NODE_RUN.STATUS, "COMPLETED")
                    .set(NODE_RUN.LEFT_AT, OffsetDateTime.now())
                    .where(NODE_RUN.ID.eq(visit.getId()))
                    .execute();
              }
              return inv.callRealMethod();
            })
        .when(issueRepository)
        .findActiveByIdForNoKeyUpdate(any());

    runDue(visit.getEnteredAt().toInstant().plus(Duration.ofHours(1)));

    assertThat(runStatus(issue)).isEqualTo("RUNNING");
    assertThat(runRevision(issue)).isZero();
    assertThat(events(issue)).isEmpty();
    assertThat(recipients(issue)).isEmpty();
  }

  @Test
  @DisplayName("agent_task 라도 담당에 AI 가 없으면(사람만) 보지 않는다")
  void noAgentAssignee_skipped() {
    long issue = started(agentYamlWithHuman());
    runDue(enteredAt(issue, "work").plus(Duration.ofHours(10)));
    assertUntouched(issue);
  }

  @Test
  @DisplayName("managed AI 가 접속 중이어도 다른 이슈 키만 들고 60분 넘게 소식 없으면 SILENCE 로 멈춘다")
  void managedOnline_otherIssueKeys_silence() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot, "", ""));
    Instant entered = enteredAt(issue, "work");
    agentConnectionRepository.touch(List.of(bot));
    dsl.insertInto(AGENT_RUNTIME_SETTING)
        .set(AGENT_RUNTIME_SETTING.AGENT_USER_ID, bot)
        .set(AGENT_RUNTIME_SETTING.TEMPLATE_NAME, "claude-code")
        .set(AGENT_RUNTIME_SETTING.TEMPLATE_VERSION, "1")
        .set(AGENT_RUNTIME_SETTING.AGENT_ISSUE_KEYS, new String[] {"OTHER-1"})
        .execute();
    dsl.update(AGENT_WORK)
        .set(AGENT_WORK.STATE, "WORKING")
        .set(AGENT_WORK.UPDATED_AT, entered.atOffset(ZoneOffset.UTC))
        .where(AGENT_WORK.ISSUE_ID.eq(issue).and(AGENT_WORK.WORKER_ID.eq(bot)))
        .and(AGENT_WORK.ENDED_AT.isNull())
        .execute();

    runDue(entered.plus(Duration.ofMinutes(59)));
    assertThat(runStatus(issue)).isEqualTo("RUNNING");

    runDue(entered.plus(Duration.ofMinutes(61)));
    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    JsonNode p = events(issue).getFirst();
    assertThat(p.get("rule").asString()).isEqualTo("SILENCE");
    assertThat(p.get("message").asString())
        .startsWith("담당 AI " + name(bot) + " 1시간 1분째 소식 없음 · 마지막 접속 ");
    assertThat(p.get("agents").get(0).get("lastSeenAt").isNull()).isFalse();
  }

  @Test
  @DisplayName("managed AI 가 이 이슈의 하위 이슈 키만 들고 있으면 들고 있는 것으로 봐 SILENCE 로 멈추지 않는다 (WP-2352)")
  void managedOnline_holdsSubtaskKey_notSilence() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot, "", ""));
    Instant entered = enteredAt(issue, "work");
    long child = createIssue();
    long grandChild = createIssue();
    dsl.update(ISSUE).set(ISSUE.PARENT_ISSUE_ID, issue).where(ISSUE.ID.eq(child)).execute();
    dsl.update(ISSUE).set(ISSUE.PARENT_ISSUE_ID, child).where(ISSUE.ID.eq(grandChild)).execute();
    agentConnectionRepository.touch(List.of(bot));
    holdKeys(bot, issue, entered, issueKeyOf(grandChild));
    assertThat(issueRepository.descendantKeys(issue))
        .contains(issueKeyOf(child), issueKeyOf(grandChild));

    runDue(entered.plus(Duration.ofMinutes(61)));

    assertThat(events(issue)).isEmpty();
    assertThat(runStatus(issue)).isEqualTo("RUNNING");
  }

  @Test
  @DisplayName("하위가 아닌 다른 이슈 키(같은 프로젝트라도)만 들고 있으면 여전히 SILENCE 로 멈춘다 (WP-2352)")
  void managedOnline_holdsUnrelatedSameProjectKey_silence() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot, "", ""));
    Instant entered = enteredAt(issue, "work");
    long unrelated = createIssue();
    agentConnectionRepository.touch(List.of(bot));
    holdKeys(bot, issue, entered, issueKeyOf(unrelated));

    runDue(entered.plus(Duration.ofMinutes(61)));

    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    assertThat(events(issue).getFirst().get("rule").asString()).isEqualTo("SILENCE");
  }

  @Test
  @DisplayName("행의 heartbeat_at 이 최근이면 마지막 소식으로 세어 SILENCE 로 멈추지 않는다 (WP-2352)")
  void heartbeat_countsAsNews() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot, "", ""));
    Instant entered = enteredAt(issue, "work");
    holdKeys(bot, issue, entered, "OTHER-1");
    dsl.update(AGENT_WORK)
        .set(AGENT_WORK.HEARTBEAT_AT, entered.plus(Duration.ofMinutes(50)).atOffset(ZoneOffset.UTC))
        .where(AGENT_WORK.ISSUE_ID.eq(issue).and(AGENT_WORK.WORKER_ID.eq(bot)))
        .and(AGENT_WORK.ENDED_AT.isNull())
        .execute();

    // 갱신 시각 기준이면 61분 무소식이지만 하트비트(50분) 기준으로는 11분이다.
    runDue(entered.plus(Duration.ofMinutes(61)));

    assertThat(runStatus(issue)).isEqualTo("RUNNING");
  }

  @Test
  @DisplayName("멈춘 이벤트 payload 의 agents 에 행의 마지막 하트비트가 heartbeatAt 으로 실린다 (WP-2352)")
  void payload_carriesHeartbeatAt() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot, "", ""));
    Instant entered = enteredAt(issue, "work");
    holdKeys(bot, issue, entered, "OTHER-1");
    Instant beat = entered.plus(Duration.ofMinutes(10));
    dsl.update(AGENT_WORK)
        .set(AGENT_WORK.HEARTBEAT_AT, beat.atOffset(ZoneOffset.UTC))
        .where(AGENT_WORK.ISSUE_ID.eq(issue).and(AGENT_WORK.WORKER_ID.eq(bot)))
        .and(AGENT_WORK.ENDED_AT.isNull())
        .execute();

    // 마지막 소식(하트비트 10분) 뒤 2시간이 넘게 조용하면 멈춘다.
    runDue(beat.plus(Duration.ofMinutes(130)));

    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    JsonNode agent = events(issue).getFirst().get("agents").get(0);
    assertThat(Instant.parse(agent.get("heartbeatAt").asString())).isEqualTo(beat);
  }

  /**
   * bot 을 managed 로 만든다(실행 설정 행, 첫 키 = AGENT_ISSUE_KEY, 전부 = AGENT_ISSUE_KEYS) — agent_work 행은 건드리지
   * 않는다.
   */
  private void manage(long bot, String... heldKeys) {
    dsl.insertInto(AGENT_RUNTIME_SETTING)
        .set(AGENT_RUNTIME_SETTING.AGENT_USER_ID, bot)
        .set(AGENT_RUNTIME_SETTING.TEMPLATE_NAME, "claude-code")
        .set(AGENT_RUNTIME_SETTING.TEMPLATE_VERSION, "1")
        // 단일 키 칸과 첫 키가 같아야 배열을 믿는다(visibleIssueKeys 규칙).
        .set(AGENT_RUNTIME_SETTING.AGENT_ISSUE_KEY, heldKeys[0])
        .set(AGENT_RUNTIME_SETTING.AGENT_ISSUE_KEYS, heldKeys)
        .execute();
  }

  /** bot 을 managed 로 만들되 원하는 상태·관찰 단계를 정한다 — RUN·RUNNING 이면 요약의 running(살아 있음)이 된다(WP-2596). */
  private void manageWith(long bot, String desired, String phase) {
    dsl.insertInto(AGENT_RUNTIME_SETTING)
        .set(AGENT_RUNTIME_SETTING.AGENT_USER_ID, bot)
        .set(AGENT_RUNTIME_SETTING.TEMPLATE_NAME, "claude-code")
        .set(AGENT_RUNTIME_SETTING.TEMPLATE_VERSION, "1")
        .set(AGENT_RUNTIME_SETTING.DESIRED, desired)
        .set(AGENT_RUNTIME_SETTING.PHASE, phase)
        .execute();
  }

  /** bot 을 managed(실행 설정 행 + 들고 있는 키)·이 이슈 WORKING(갱신 시각 = entered)으로 만든다. */
  private void holdKeys(long bot, long issue, Instant entered, String heldKey) {
    manage(bot, heldKey);
    dsl.update(AGENT_WORK)
        .set(AGENT_WORK.STATE, "WORKING")
        .set(AGENT_WORK.UPDATED_AT, entered.atOffset(ZoneOffset.UTC))
        .where(AGENT_WORK.ISSUE_ID.eq(issue).and(AGENT_WORK.WORKER_ID.eq(bot)))
        .and(AGENT_WORK.ENDED_AT.isNull())
        .execute();
  }

  private String issueKeyOf(long issue) {
    return key
        + "-"
        + dsl.select(ISSUE.NUMBER).from(ISSUE).where(ISSUE.ID.eq(issue)).fetchSingle().value1();
  }

  @Test
  @DisplayName("타이머가 escalate 로 알린 방문도 AI 가 끝내 시작하지 않으면 감시가 멈춘다")
  void timerEscalatedVisit_stillWatched() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot, "", "    timeout: { after: PT20M, then: escalate }\n"));
    Instant entered = enteredAt(issue, "work");

    // 21분 — 타이머가 관리자에게 알린다(TIMER_ESCALATE). 감시 기준(30분) 전이라 멈추지 않는다.
    doReturn(entered.plus(Duration.ofMinutes(21))).when(issueClock).now();
    timerService.runDue(entered.plus(Duration.ofMinutes(21)));
    runDue(entered.plus(Duration.ofMinutes(21)));
    assertThat(runStatus(issue)).isEqualTo("RUNNING");
    assertThat(
            dsl.fetchCount(
                WORKFLOW_RUN_EVENT,
                WORKFLOW_RUN_EVENT
                    .TYPE
                    .eq("TIMER_ESCALATE")
                    .and(
                        WORKFLOW_RUN_EVENT.RUN_ID.in(
                            dsl.select(WORKFLOW_RUN.ID)
                                .from(WORKFLOW_RUN)
                                .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))))))
        .isEqualTo(1);

    // WP-3035: 접속하지 않은 외부 AI 는 2시간 뒤 OFFLINE 으로 멈춘다(예전엔 31분 PICKUP).
    runDue(entered.plus(Duration.ofHours(2)));
    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    assertThat(events(issue)).hasSize(1);
    assertThat(events(issue).getFirst().get("rule").asString()).isEqualTo("OFFLINE");
  }

  @Test
  @DisplayName("내부 AI 는 진행 행이 시작되지 않은 채 10시간이 지나도 멈추지 않는다 — 늘 살아 있다 (WP-2596)")
  void internalAgent_notStarted_neverSuspended() {
    long bot = agent("INTERNAL");
    long issue = started(agentYaml(bot, "", ""));
    Instant entered = enteredAt(issue, "work");
    dsl.deleteFrom(AGENT_WORK)
        .where(AGENT_WORK.ISSUE_ID.eq(issue).and(AGENT_WORK.WORKER_ID.eq(bot)))
        .execute();

    runDue(entered.plus(Duration.ofHours(10)));

    assertUntouched(issue);
    assertThat(runStatus(issue)).isEqualTo("RUNNING");
  }

  @Test
  @DisplayName("접속 중인 외부 AI 는 다른 이슈 일을 하느라 아직 시작하지 않아도 10시간 뒤까지 멈추지 않고 이벤트·알림도 없다 (WP-2596)")
  void onlineExternal_notStarted_neverSuspended() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot, "", ""));
    long other = createIssue();
    agentConnectionRepository.touch(List.of(bot));
    // 다른 이슈에서 일하는 중 — 예전엔 바쁨(3시간)으로 멈췄다.
    dsl.insertInto(AGENT_WORK)
        .set(AGENT_WORK.ISSUE_ID, other)
        .set(AGENT_WORK.WORKER_ID, bot)
        .set(AGENT_WORK.STATE, "WORKING")
        .execute();

    runDue(enteredAt(issue, "work").plus(Duration.ofHours(10)));

    assertUntouched(issue);
    assertThat(runStatus(issue)).isEqualTo("RUNNING");
  }

  @Test
  @DisplayName(
      "실행 중이고 접속한(RUN·RUNNING) managed AI 는 아직 시작하지 않아도 활동 창(45분) 안이면 30분 기준을 넘겨도 멈추지 않는다 (WP-2596·WP-3034)")
  void runningManaged_notStarted_neverSuspended() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot, "", ""));
    agentConnectionRepository.touch(List.of(bot));
    manageWith(bot, "RUN", "RUNNING");

    runDue(enteredAt(issue, "work").plus(Duration.ofMinutes(40)));

    assertUntouched(issue);
    assertThat(runStatus(issue)).isEqualTo("RUNNING");
  }

  /**
   * runner 의 접속 감시 판정(WP-3034)을 지금 generation 의 보고로 적는다 — 관찰 generation 을 설정 generation 과 맞춰야 요약이
   * 판정을 읽는다 (옛 generation 의 판정은 걸러진다).
   */
  private void connectionVerdict(long bot, String connection, Instant since) {
    dsl.update(AGENT_RUNTIME_SETTING)
        .set(AGENT_RUNTIME_SETTING.OBSERVED_GENERATION, AGENT_RUNTIME_SETTING.GENERATION)
        .set(AGENT_RUNTIME_SETTING.OBSERVED_CONNECTION, connection)
        .set(AGENT_RUNTIME_SETTING.OBSERVED_CONNECTION_SINCE, since.atOffset(ZoneOffset.UTC))
        .where(AGENT_RUNTIME_SETTING.AGENT_USER_ID.eq(bot))
        .execute();
  }

  /** AI 세션의 하트비트를 남긴다(WP-3034) — 다른 열린 이슈의 작업 중 행에 heartbeat_at 을 적는다(하트비트 API 가 하는 일). */
  private void heartbeat(long bot, Instant at) {
    heartbeat(bot, at, "WORKING");
  }

  /** 지정한 상태의 행에 하트비트를 남긴다 — 쉬는 행(REVIEW 등)의 하트비트도 반응 없음 감시의 활동으로 치는지 보려고(PR #3043 리뷰 후속). */
  private void heartbeat(long bot, Instant at, String state) {
    dsl.insertInto(AGENT_WORK)
        .set(AGENT_WORK.ISSUE_ID, createIssue())
        .set(AGENT_WORK.WORKER_ID, bot)
        .set(AGENT_WORK.STATE, state)
        .set(AGENT_WORK.HEARTBEAT_AT, at.atOffset(ZoneOffset.UTC))
        .execute();
  }

  @Test
  @DisplayName(
      "이벤트 연결은 오래 끊겼어도 하트비트가 최근이면 runner 판정 없는 실행 중 managed AI 는 살아 있다 — MCP 로 일하는 중 (WP-3034)")
  void runningManaged_noVerdict_recentHeartbeat_alive() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot, "", ""));
    Instant entered = enteredAt(issue, "work");
    staleConnection(bot, 120);
    heartbeat(bot, entered);
    manageWith(bot, "RUN", "RUNNING");

    runDue(entered.plus(Duration.ofMinutes(40)));

    assertUntouched(issue);
    assertThat(runStatus(issue)).isEqualTo("RUNNING");
  }

  @Test
  @DisplayName(
      "runner 판정이 없어도 접속·활동 기록이 한 번도 없는 실행 중 managed AI 는 시작 전 2시간 뒤 OFFLINE 으로 멈춘다 (WP-3034·WP-3035)")
  void runningManaged_noVerdict_noRecord_pickup() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot, "", ""));
    Instant entered = enteredAt(issue, "work");
    manageWith(bot, "RUN", "RUNNING");

    // WP-3035: 접속 기록이 한 번도 없는 외부 AI 는 시작 전에 PICKUP(31분)이 아니라 오프라인 기준(2시간)을 받는다 — 활동 창(45분)은 접속이 15분
    // 창 안인
    // AI 에게만 뜻이 있다.
    runDue(entered.plus(Duration.ofMinutes(31)));
    assertThat(runStatus(issue)).isEqualTo("RUNNING");
    runDue(entered.plus(Duration.ofHours(2)));

    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    assertThat(events(issue).getFirst().get("rule").asString()).isEqualTo("OFFLINE");
  }

  @Test
  @DisplayName(
      "runner 판정이 없고 마지막 활동(하트비트)이 50분 전이며 접속이 없는 실행 중 managed AI 는 시작 전 2시간 뒤 OFFLINE 으로 멈춘다 (WP-3034·WP-3035)")
  void runningManaged_noVerdict_activity50MinOld_pickup() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot, "", ""));
    Instant entered = enteredAt(issue, "work");
    heartbeat(bot, entered.minus(Duration.ofMinutes(50)));
    manageWith(bot, "RUN", "RUNNING");

    // WP-3035: 하트비트만 있고 접속(이벤트 연결)이 없는 외부 AI 는 시작 전에 PICKUP 이 아니라 오프라인 기준(방문에 들어간 시각부터 2시간)을 받는다.
    runDue(entered.plus(Duration.ofMinutes(31)));
    assertThat(runStatus(issue)).isEqualTo("RUNNING");
    runDue(entered.plus(Duration.ofHours(2)));

    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    assertThat(events(issue).getFirst().get("rule").asString()).isEqualTo("OFFLINE");
  }

  @Test
  @DisplayName(
      "3시간 기다리는 동안 활동하던 managed AI 는 하트비트가 활동 창(45분) 안이면 살아 있고, 창을 넘기면 접속 기록이 없어 OFFLINE 으로 멈춘다 (WP-3034·WP-3035)")
  void runningManaged_noVerdict_activityGoesStale_countsFromActivity() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot, "", ""));
    Instant now = enteredAt(issue, "work");
    backdateEntered(issue, 3);
    heartbeat(bot, now.minus(Duration.ofMinutes(40)));
    manageWith(bot, "RUN", "RUNNING");

    // 활동 40분 전 — 창 안이라 살아 있다. WP-3035: 접속 기록이 없어도 살아 있는 managed AI 는 오프라인이 아니다.
    runDue(now);
    assertThat(runStatus(issue)).isEqualTo("RUNNING");
    assertThat(events(issue)).isEmpty();

    // 활동 50분 전 — 창 밖이라 살아 있지 않고 접속 기록도 없다. 방문에 3시간 있었으니 시작 전에도 PICKUP 이 아니라 OFFLINE 으로 멈춘다.
    runDue(now.plus(Duration.ofMinutes(10)));
    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    assertThat(events(issue).getFirst().get("rule").asString()).isEqualTo("OFFLINE");
  }

  @Test
  @DisplayName(
      "runner 가 접속 실패(CONNECT_FAILED)로 판정한 실행 중 managed AI 는 활동이 최근이어도 31분에 PICKUP 으로 멈춘다 (WP-3034)")
  void runningManaged_connectFailed_pickup() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot, "", ""));
    Instant entered = enteredAt(issue, "work");
    agentConnectionRepository.touch(List.of(bot));
    heartbeat(bot, entered.plus(Duration.ofMinutes(30)));
    manageWith(bot, "RUN", "RUNNING");
    connectionVerdict(bot, "CONNECT_FAILED", entered.minus(Duration.ofMinutes(5)));

    runDue(entered.plus(Duration.ofMinutes(31)));

    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    assertThat(events(issue).getFirst().get("rule").asString()).isEqualTo("PICKUP");
  }

  @Test
  @DisplayName("runner 가 다시 띄우는 중(RESTARTING)인 managed AI 도 살아 있지 않아 31분에 PICKUP 으로 멈춘다 (WP-3034)")
  void runningManaged_restarting_pickup() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot, "", ""));
    Instant entered = enteredAt(issue, "work");
    agentConnectionRepository.touch(List.of(bot));
    manageWith(bot, "RUN", "RUNNING");
    connectionVerdict(bot, "RESTARTING", entered.minus(Duration.ofMinutes(5)));

    runDue(entered.plus(Duration.ofMinutes(31)));

    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    assertThat(events(issue).getFirst().get("rule").asString()).isEqualTo("PICKUP");
  }

  @Test
  @DisplayName(
      "다시 띄우는 중인 managed AI 는 판정보다 꺼진 시각이 늦으면 꺼진 시각부터 센다 — 오래 기다린 방문이 곧바로 멈추지 않는다 (WP-3034·WP-2753)")
  void runningManagedBeforeConnect_countsFromNotRunningSince() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot, "", ""));
    // WP-3035: 접속 중(15분 창 안)이어야 오프라인(2시간) 규칙이 아닌 기존 PICKUP·살아 있음 판정을 받는다 — managed AI 의 판정 시각 시험.
    agentConnectionRepository.touch(List.of(bot));
    Instant entered = enteredAt(issue, "work");
    manageWith(bot, "RUN", "RUNNING");
    // 40분에 꺼진 것을 감시가 봤고, 45분에 새 Pod 가 떴다(10분 유예 안이라 칸이 남는다). runner 는 35분에 다시 띄우기 시작했다.
    dsl.update(AGENT_RUNTIME_SETTING)
        .set(
            AGENT_RUNTIME_SETTING.NOT_RUNNING_SINCE,
            entered.plus(Duration.ofMinutes(40)).atOffset(ZoneOffset.UTC))
        .set(
            AGENT_RUNTIME_SETTING.STARTED_AT,
            entered.plus(Duration.ofMinutes(45)).atOffset(ZoneOffset.UTC))
        .where(AGENT_RUNTIME_SETTING.AGENT_USER_ID.eq(bot))
        .execute();
    connectionVerdict(bot, "RESTARTING", entered.plus(Duration.ofMinutes(35)));

    runDue(entered.plus(Duration.ofMinutes(50)));
    // 40분 + 30분 전이라 멈추지 않는다.
    assertThat(runStatus(issue)).isEqualTo("RUNNING");

    runDue(entered.plus(Duration.ofMinutes(71)));
    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
  }

  /** 방문이 {@code hours} 시간 전에 들어간 것으로 돌린다 — 살아 있는 AI 를 오래 기다린 상황. */
  private void backdateEntered(long issue, int hours) {
    NodeRunRecord v = visit(issue, "work");
    dsl.update(NODE_RUN)
        .set(NODE_RUN.ENTERED_AT, v.getEnteredAt().minusHours(hours))
        .where(NODE_RUN.ID.eq(v.getId()))
        .execute();
  }

  @Test
  @DisplayName(
      "3시간 기다리는 동안 살아 있던 managed AI 를 runner 가 접속 실패로 판정하면 판정 시각부터 센다 — 곧바로 멈추지 않는다 (WP-3034)")
  void runningManagedConnectFailed_countsFromVerdict_notEnteredAt() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot, "", ""));
    // WP-3035: 접속 중(15분 창 안)이어야 오프라인(2시간) 규칙이 아닌 기존 PICKUP·살아 있음 판정을 받는다 — managed AI 의 판정 시각 시험.
    agentConnectionRepository.touch(List.of(bot));
    Instant now = enteredAt(issue, "work");
    backdateEntered(issue, 3);
    manageWith(bot, "RUN", "RUNNING");
    // 20분 전에 접속 실패로 판정됨 — 30분 기준에 아직 못 미친다.
    connectionVerdict(bot, "CONNECT_FAILED", now.minus(Duration.ofMinutes(20)));

    runDue(now);
    assertThat(runStatus(issue)).isEqualTo("RUNNING");
    assertThat(events(issue)).isEmpty();

    // 판정에서 30분이 넘으면(20분 + 15분) 멈춘다.
    runDue(now.plus(Duration.ofMinutes(15)));
    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    assertThat(events(issue).getFirst().get("rule").asString()).isEqualTo("PICKUP");
  }

  @Test
  @DisplayName(
      "다시 띄우는 중(RESTARTING)인 managed AI 는 마지막 활동이 31분 전이어도 판정 시각부터 센다 — 새 Pod 이 붙을 틈 없이 멈추지 않는다 (PR #3043 리뷰 후속)")
  void runningManagedRestarting_countsFromVerdict_notActivity() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot, "", ""));
    // WP-3035: 접속 중(15분 창 안)이어야 오프라인(2시간) 규칙이 아닌 기존 PICKUP·살아 있음 판정을 받는다 — managed AI 의 판정 시각 시험.
    agentConnectionRepository.touch(List.of(bot));
    Instant now = enteredAt(issue, "work");
    backdateEntered(issue, 3);
    manageWith(bot, "RUN", "RUNNING");
    heartbeat(bot, now.minus(Duration.ofMinutes(31)));
    connectionVerdict(bot, "RESTARTING", now);

    runDue(now.plus(Duration.ofMinutes(2)));

    assertThat(runStatus(issue)).isEqualTo("RUNNING");
    assertThat(events(issue)).isEmpty();
  }

  @Test
  @DisplayName(
      "쉬는 행(REVIEW)의 최근 하트비트도 반응 없음 감시에선 활동이다 — 이벤트 연결 없는 managed AI 가 작업을 검토로 넘기자마자 살아 있지 않게 되지 않는다 (PR #3043 리뷰 후속)")
  void runningManaged_noVerdict_recentReviewHeartbeat_alive() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot, "", ""));
    Instant entered = enteredAt(issue, "work");
    staleConnection(bot, 120);
    heartbeat(bot, entered, "REVIEW");
    manageWith(bot, "RUN", "RUNNING");

    runDue(entered.plus(Duration.ofMinutes(40)));

    assertUntouched(issue);
    assertThat(runStatus(issue)).isEqualTo("RUNNING");
  }

  @Test
  @DisplayName(
      "접속 실패 판정 시각이 마지막 활동보다 늦으면 먼저 안 시각(마지막 활동)부터 센다 — RESTARTING→CONNECT_FAILED 로 판정 시각이 밀려도 늦어지지 않는다 (PR #3043 리뷰 후속)")
  void runningManagedConnectFailed_countsFromEarlierActivity() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot, "", ""));
    Instant now = enteredAt(issue, "work");
    backdateEntered(issue, 3);
    manageWith(bot, "RUN", "RUNNING");
    // WP-3035: 접속이 15분 창을 넘은 외부 AI 는 시작 전에 PICKUP 을 받지 않아 마지막 활동(= 마지막 접속)을 14분 전(창 안)으로 둔다.
    // 판정(CONNECT_FAILED)은
    // 10분 전 — 판정 시각만 보면 +17분에 27분이라 기준(30분) 전이지만, 먼저 안 시각(활동)부터 세면 31분이라 멈춘다.
    staleConnection(bot, 14);
    connectionVerdict(bot, "CONNECT_FAILED", now.minus(Duration.ofMinutes(10)));

    runDue(now.plus(Duration.ofMinutes(10)));
    assertThat(runStatus(issue)).isEqualTo("RUNNING");
    runDue(now.plus(Duration.ofMinutes(17)));

    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    assertThat(events(issue).getFirst().get("rule").asString()).isEqualTo("PICKUP");
  }

  @Test
  @DisplayName("접속 실패 판정이 이미 기준 시간을 넘긴 managed AI 는 방문이 오래돼도 PICKUP 으로 멈춘다 (WP-3034)")
  void runningManagedConnectFailed_verdictOld_pickup() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot, "", ""));
    // WP-3035: 접속 중(15분 창 안)이어야 오프라인(2시간) 규칙이 아닌 기존 PICKUP·살아 있음 판정을 받는다 — managed AI 의 판정 시각 시험.
    agentConnectionRepository.touch(List.of(bot));
    Instant now = enteredAt(issue, "work");
    backdateEntered(issue, 3);
    manageWith(bot, "RUN", "RUNNING");
    connectionVerdict(bot, "CONNECT_FAILED", now.minus(Duration.ofMinutes(45)));

    runDue(now);

    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    assertThat(events(issue).getFirst().get("rule").asString()).isEqualTo("PICKUP");
  }

  @Test
  @DisplayName(
      "user.agent_runtime 이 EXTERNAL 이 아니어도 실행 중이고 접속한 managed AI 는 살아 있어 30분 기준을 넘겨도 멈추지 않는다 (WP-3034)")
  void runningManaged_nonExternalRuntime_connected_alive() {
    long bot = agent("INTERNAL");
    long issue = started(agentYaml(bot, "", ""));
    agentConnectionRepository.touch(List.of(bot));
    manageWith(bot, "RUN", "RUNNING");

    runDue(enteredAt(issue, "work").plus(Duration.ofMinutes(40)));

    assertUntouched(issue);
    assertThat(runStatus(issue)).isEqualTo("RUNNING");
  }

  @Test
  @DisplayName(
      "접속은 있어도 실행이 꺼진(STOP) managed AI 는 살아 있지 않아 31분에 PICKUP 으로 멈춘다 — busyKeys 는 빈 배열 (WP-2596)")
  void notRunningManaged_pickup() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot, "", ""));
    agentConnectionRepository.touch(List.of(bot));
    manageWith(bot, "STOP", "STOPPED");

    // WP-2753: 꺼진 시각을 감시가 처음 본 때부터 센다 — 첫 회차(들어간 시각)에 시각을 찍은 뒤 31분 뒤에 멈춘다.
    Instant entered = enteredAt(issue, "work");
    runDue(entered);
    assertThat(runStatus(issue)).isEqualTo("RUNNING");
    runDue(entered.plus(Duration.ofMinutes(31)));

    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    JsonNode p = events(issue).getFirst();
    assertThat(p.get("rule").asString()).isEqualTo("PICKUP");
    assertThat(p.get("thresholdMinutes").asLong()).isEqualTo(30);
    assertThat(p.get("agents").get(0).get("busyKeys").isArray()).isTrue();
    assertThat(p.get("agents").get(0).get("busyKeys")).isEmpty();
  }

  @Test
  @DisplayName(
      "꺼진 managed AI 는 대기 노드가 이미 오래됐어도 감시가 꺼진 것을 처음 본 시각부터 센다 — 첫 회차는 멈추지 않고 31분 뒤 멈춘다 (WP-2753)")
  void notRunningManaged_countsFromFirstObservation() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot, "", ""));
    agentConnectionRepository.touch(List.of(bot));
    manageWith(bot, "STOP", "STOPPED");
    // 대기 노드는 이미 시작 기준(30분)을 넘겼다 — Pod 재시작·축출 직후와 같은 상황.
    Instant t = enteredAt(issue, "work").plus(Duration.ofMinutes(31));

    // 첫 회차: 꺼진 것을 처음 봐 시각을 찍는다. 멈추지 않는다.
    runDue(t);
    assertThat(runStatus(issue)).isEqualTo("RUNNING");
    assertThat(notRunningSince(bot)).isEqualTo(t);
    assertUntouched(issue);

    // 처음 본 지 29분 — 아직 기준 전.
    runDue(t.plus(Duration.ofMinutes(29)));
    assertThat(runStatus(issue)).isEqualTo("RUNNING");
    assertThat(notRunningSince(bot)).isEqualTo(t);

    // 처음 본 지 31분 — 기준을 넘겨 PICKUP 으로 멈춘다. 문구의 경과도 처음 본 시각부터다.
    runDue(t.plus(Duration.ofMinutes(31)));
    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    JsonNode p = events(issue).getFirst();
    assertThat(p.get("rule").asString()).isEqualTo("PICKUP");
    assertThat(p.get("message").asString()).contains("깨운 뒤 31분");
  }

  @Test
  @DisplayName("다시 실행 중이 되면 시각 칸이 비고, 다시 꺼지면 그 새 시각부터 센다 (WP-2753)")
  void backToRunning_clearsSince_thenRestampsOnNextStop() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot, "", ""));
    agentConnectionRepository.touch(List.of(bot));
    manageWith(bot, "STOP", "STOPPED");
    Instant t = enteredAt(issue, "work").plus(Duration.ofMinutes(31));
    runDue(t);
    assertThat(notRunningSince(bot)).isEqualTo(t);

    // 실행 중으로 돌아옴 — Pod 가 이 회차 기준 10분 넘게(10분 + 1초) 계속 살아 있어 유예를 채웠으니 칸이 비고 멈추지 않는다 (WP-2756).
    setRuntime(bot, "RUN", "RUNNING");
    setPodStartedAt(
        bot, t.plus(Duration.ofMinutes(5)).minus(Duration.ofMinutes(10)).minusSeconds(1));
    runDue(t.plus(Duration.ofMinutes(5)));
    assertThat(notRunningSince(bot)).isNull();
    assertThat(runStatus(issue)).isEqualTo("RUNNING");

    // 다시 꺼짐 — 새로 본 시각이 기준이라 처음 꺼졌던 때부터 오래 지났어도 바로 멈추지 않는다.
    setRuntime(bot, "STOP", "STOPPED");
    Instant again = t.plus(Duration.ofMinutes(40));
    runDue(again);
    assertThat(notRunningSince(bot)).isEqualTo(again);
    assertThat(runStatus(issue)).isEqualTo("RUNNING");
    runDue(again.plus(Duration.ofMinutes(29)));
    assertThat(runStatus(issue)).isEqualTo("RUNNING");

    runDue(again.plus(Duration.ofMinutes(31)));
    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    assertThat(events(issue).getFirst().get("message").asString()).contains("깨운 뒤 31분");
  }

  @Test
  @DisplayName(
      "꺼진 뒤 10분 안에 짧게 복귀했다 다시 꺼지면 처음 꺼진 시각을 지켜 그 시각부터 31분에 멈춘다 — 복귀 흉내로 시계가 리셋되지 않는다 (WP-2756)")
  void shortRecovery_keepsSince_thenPickupFromFirstStop() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot, "", ""));
    agentConnectionRepository.touch(List.of(bot));
    manageWith(bot, "STOP", "STOPPED");
    Instant t = enteredAt(issue, "work").plus(Duration.ofMinutes(31));
    runDue(t);
    assertThat(notRunningSince(bot)).isEqualTo(t);

    // 5분 뒤 RUNNING 이지만 Pod 는 1분 전 시작(유예 10분 안) — 칸 T 를 지키고 멈추지도 않는다.
    Instant back = t.plus(Duration.ofMinutes(5));
    setRuntime(bot, "RUN", "RUNNING");
    setPodStartedAt(bot, back.minus(Duration.ofMinutes(1)));
    runDue(back);
    assertThat(notRunningSince(bot)).isEqualTo(t);
    assertThat(runStatus(issue)).isEqualTo("RUNNING");

    // 다시 꺼짐 — 처음 꺼진 T 에서 31분 뒤 회차에 PICKUP 으로 멈춘다. 사유 경과도 T 부터다.
    setRuntime(bot, "STOP", "STOPPED");
    runDue(t.plus(Duration.ofMinutes(31)));
    assertThat(notRunningSince(bot)).isEqualTo(t);
    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    JsonNode p = events(issue).getFirst();
    assertThat(p.get("rule").asString()).isEqualTo("PICKUP");
    assertThat(p.get("message").asString()).contains("깨운 뒤 31분");
  }

  @Test
  @DisplayName("시각 기록이 실패해도 감시는 멈추지 않고 계속 돈다 (WP-2753)")
  void recordLivenessFailure_doesNotStopMonitoring() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot, "", ""));
    Instant entered = enteredAt(issue, "work");
    // 설정 행이 없는 외부 AI(끊김) — 시각 기록과 무관하게 오프라인(2시간) 규칙으로 멈춘다(WP-3035).
    doThrow(new IllegalStateException("시험용 실패")).when(agentRuntimeSummaries).recordLiveness(any());

    runDue(entered.plus(Duration.ofHours(2)));

    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
  }

  @Test
  @DisplayName(
      "접속이 15분 창을 넘어 끊긴 외부 AI 는 다른 이슈 WORKING 행이 있어도 2시간 뒤 OFFLINE 으로 멈춘다 — 「다른 일」 문구 없음 (WP-2596·WP-3035)")
  void externalDisconnected_pickup() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot, "", ""));
    long other = createIssue();
    dsl.insertInto(AGENT_CONNECTION)
        .set(AGENT_CONNECTION.USER_ID, bot)
        .set(
            AGENT_CONNECTION.LAST_SEEN_AT,
            DSL.field("now() - make_interval(mins => {0})", OffsetDateTime.class, 20))
        .execute();
    dsl.insertInto(AGENT_WORK)
        .set(AGENT_WORK.ISSUE_ID, other)
        .set(AGENT_WORK.WORKER_ID, bot)
        .set(AGENT_WORK.STATE, "WORKING")
        .execute();

    // WP-3035: 접속이 끊긴 외부 AI 는 시작 전에 PICKUP 이 아니라 오프라인 시간(방문 기준 시각·마지막 접속 중 늦은 것부터 2시간)을 센다.
    runDue(enteredAt(issue, "work").plus(Duration.ofHours(2)));

    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    JsonNode p = events(issue).getFirst();
    assertThat(p.get("rule").asString()).isEqualTo("OFFLINE");
    assertThat(p.get("message").asString()).contains("오프라인").doesNotContain("다른 일");
    assertThat(p.get("agents").get(0).get("busyKeys")).isEmpty();
  }

  // ───────────────────────── 시험 도우미 ─────────────────────────

  /** bot 의 마지막 접속을 DB 시계 기준 {@code minutesAgo} 분 전으로 둔다 — 15분 창 밖이면 접속이 끊긴 것이다. */
  private void staleConnection(long bot, int minutesAgo) {
    dsl.insertInto(AGENT_CONNECTION)
        .set(AGENT_CONNECTION.USER_ID, bot)
        .set(
            AGENT_CONNECTION.LAST_SEEN_AT,
            DSL.field("now() - make_interval(mins => {0})", OffsetDateTime.class, minutesAgo))
        .execute();
  }

  /** managed AI 의 원하는 상태·관찰 단계를 바꾼다(행은 이미 있다). */
  private void setRuntime(long bot, String desired, String phase) {
    dsl.update(AGENT_RUNTIME_SETTING)
        .set(AGENT_RUNTIME_SETTING.DESIRED, desired)
        .set(AGENT_RUNTIME_SETTING.PHASE, phase)
        .where(AGENT_RUNTIME_SETTING.AGENT_USER_ID.eq(bot))
        .execute();
  }

  /** managed AI 의 Pod 시작 시각(started_at)을 직접 쓴다 — 회복 유예(10분) 판정 입력이다 (WP-2756). */
  private void setPodStartedAt(long bot, Instant at) {
    dsl.update(AGENT_RUNTIME_SETTING)
        .set(AGENT_RUNTIME_SETTING.STARTED_AT, at.atOffset(ZoneOffset.UTC))
        .where(AGENT_RUNTIME_SETTING.AGENT_USER_ID.eq(bot))
        .execute();
  }

  /** 실행 설정 행의 「살아 있지 않게 된 시각」 칸(없으면 null). */
  private Instant notRunningSince(long bot) {
    OffsetDateTime v = settings.find(bot).map(Row::notRunningSince).orElse(null);
    return v == null ? null : v.toInstant();
  }

  /** 시각을 고정하고 감시를 한 번 돌린다. */
  private int runDue(Instant now) {
    doReturn(now).when(issueClock).now();
    return unresponsiveService.runDue(now);
  }

  @Test
  @DisplayName("테넌트 없는 스레드에서도 반응 없음 멈춤은 남고 알림 이벤트만 건너뛴다(WP-2427)")
  void suspend_withoutTenantContext_keepsSuspensionAndSkipsNotification() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot, "", ""));
    Instant entered = enteredAt(issue, "work");
    // 멈춤 쓰기(실제 호출)가 끝난 뒤 테넌트 문맥만 비운다 — 트랜잭션은 이미 테넌트 GUC 를 넣어 열려 있다.
    doAnswer(
            inv -> {
              Object result = inv.callRealMethod();
              TenantContext.clear();
              return result;
            })
        .when(bridge)
        .suspendVisit(any(), any(), any(), any(), any(), any(), any());

    try {
      assertThat(runDue(entered.plus(Duration.ofHours(2)))).isGreaterThanOrEqualTo(1);
    } finally {
      TenantContext.set(1L);
    }

    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    assertThat(visit(issue, "work").getStatus()).isEqualTo("FAILED");
    assertThat(events(issue)).hasSize(1);
    assertThat(recipients(issue)).isEmpty();
  }

  /** 실행(상태는 사람 노드면 WAITING)·방문·이벤트·알림이 그대로인지. */
  private void assertUntouched(long issue) {
    assertThat(runStatus(issue)).isIn("RUNNING", "WAITING");
    assertThat(visit(issue, "work").getStatus()).isEqualTo("ACTIVE");
    assertThat(events(issue)).isEmpty();
    assertThat(recipients(issue)).isEmpty();
  }

  /**
   * lead 담당 이슈에서 정의를 시작한다 — 시작 뒤에도 lead 가 이슈 담당 사람으로 남게 둔다.
   *
   * @param agentAssignees 시작 전에 이슈 담당으로 넣을 AI(역할 구성원이 여럿일 때)
   */
  private long started(String yaml, long... agentAssignees) {
    long wf = publish(yaml);
    long issue = createIssue();
    TestFixtures.seedAssignees(dsl, pm, issue, lead);
    // 역할 구성원이 여럿이면 시작 전에 이슈 담당으로 넣어 둔 AI 를 노드 담당으로 고른다.
    TestFixtures.seedAssignees(dsl, pm, issue, agentAssignees);
    ok(
        post(API + "/issues/" + issue + "/workflow/start")
            .content(json("workflowId", wf, "dryRun", false)),
        pm);
    TestFixtures.seedAssignees(dsl, pm, issue, lead);
    return issue;
  }

  /** bot 이 맡는 work(agent_task)와 질문 노드가 있는 정의. topLines 는 최상위(defaults 등), workExtra 는 work 노드 줄. */
  private String agentYaml(long bot, String topLines, String workExtra) {
    return """
    schema: genia/workflow@1
    name: 감시
    roles:
      lead: { members: ["%s"] }
      bot: { members: ["%s"] }
    %snodes:
      start: { type: start }
      route: { type: decision, default: work }
      work:
        type: agent_task
        role: bot
        instructions: 작업
    %s    outcomes:
          ask: { to: work_ask, assignTo: lead, requireComment: true }
          done: { to: end }
      work_ask:
        type: human_task
        role: lead
        returnTo: work
        outcomes:
          answered: { to: work, assignTo: keep, requireComment: true }
      end: { type: end }
    start:
      - { when: { assigneeRole: lead }, to: route }
    """
        .formatted(username(lead), username(bot), topLines, workExtra);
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

  /** 사람만 맡는 agent_task. */
  private String agentYamlWithHuman() {
    return """
    schema: genia/workflow@1
    name: 사람만
    roles:
      lead: { members: ["%s"] }
    nodes:
      start: { type: start }
      work: { type: agent_task, role: lead, instructions: 작업, outcomes: { done: { to: end } } }
      end: { type: end }
    start:
      - { when: { assigneeRole: lead }, to: work }
    """
        .formatted(username(lead));
  }

  private String humanYaml() {
    return """
    schema: genia/workflow@1
    name: 사람
    roles:
      lead: { members: ["%s"] }
    nodes:
      start: { type: start }
      work: { type: human_task, role: lead, outcomes: { done: { to: end } } }
      end: { type: end }
    start:
      - { when: { assigneeRole: lead }, to: work }
    """
        .formatted(username(lead));
  }

  private MockHttpServletRequestBuilder move(
      long issue, String from, String outcome, String comment, int revision, String idemKey) {
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("fromNode", from);
    body.put("outcome", outcome);
    if (comment != null) body.put("comment", comment);
    body.put("expectedRevision", revision);
    body.put("idempotencyKey", idemKey);
    return post(API + "/issues/" + issue + "/workflow/move").content(om.writeValueAsString(body));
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
    // 한 프로젝트에서 여러 번 게시해 id 로 시작한다 — 시작 조건이 겹쳐 켜기가 막히지 않게 앞 정의는 꺼 둔다(WP-2119).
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

  /** 프로젝트 구성원 AI — runtime 은 INTERNAL|EXTERNAL. */
  private long agent(String runtime) {
    long id = withMembership(TestFixtures.createAgentNoToken(dsl));
    dsl.update(USER).set(USER.AGENT_RUNTIME, runtime).where(USER.ID.eq(id)).execute();
    projectMemberRepository.insert(projectId, id, "MEMBER");
    return id;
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

  /** 노드의 가장 최근 방문 행. */
  private NodeRunRecord visit(long issue, String node) {
    return dsl.selectFrom(NODE_RUN)
        .where(
            NODE_RUN
                .RUN_ID
                .in(
                    dsl.select(WORKFLOW_RUN.ID)
                        .from(WORKFLOW_RUN)
                        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue)))
                .and(NODE_RUN.NODE_KEY.eq(node)))
        .orderBy(NODE_RUN.ID.desc())
        .limit(1)
        .fetchSingle();
  }

  private Instant enteredAt(long issue, String node) {
    return visit(issue, node).getEnteredAt().toInstant();
  }

  private String runStatus(long issue) {
    return dsl.select(WORKFLOW_RUN.STATUS)
        .from(WORKFLOW_RUN)
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .fetchSingle()
        .value1();
  }

  private int runRevision(long issue) {
    return dsl.select(WORKFLOW_RUN.REVISION)
        .from(WORKFLOW_RUN)
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .fetchSingle()
        .value1();
  }

  private void setRunStatus(long issue, String status) {
    dsl.update(WORKFLOW_RUN)
        .set(WORKFLOW_RUN.STATUS, status)
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .execute();
  }

  /** 이슈 실행의 NODE_UNRESPONSIVE 이벤트 payload(일어난 순서). */
  private List<JsonNode> events(long issue) {
    return dsl.select(WORKFLOW_RUN_EVENT.PAYLOAD)
        .from(WORKFLOW_RUN_EVENT)
        .join(WORKFLOW_RUN)
        .on(WORKFLOW_RUN.ID.eq(WORKFLOW_RUN_EVENT.RUN_ID))
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .and(WORKFLOW_RUN_EVENT.TYPE.eq("NODE_UNRESPONSIVE"))
        .orderBy(WORKFLOW_RUN_EVENT.ID)
        .fetch(r -> om.readTree(r.value1().data()));
  }

  /** 그 이슈의 WORKFLOW_UNRESPONSIVE 알림을 받은 사람. */
  private List<Long> recipients(long issue) {
    return dsl.select(NOTIFICATION.RECIPIENT_ID)
        .from(NOTIFICATION)
        .where(NOTIFICATION.ISSUE_ID.eq(issue))
        .and(NOTIFICATION.TYPE.eq("WORKFLOW_UNRESPONSIVE"))
        .orderBy(NOTIFICATION.RECIPIENT_ID)
        .fetch(NOTIFICATION.RECIPIENT_ID);
  }
}
