package com.workplace.issue.workflow;

import static com.workplace.jooq.Tables.AGENT_WORK;
import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.NODE_RUN;
import static com.workplace.jooq.Tables.NOTIFICATION;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.WORKFLOW_RUN;
import static com.workplace.jooq.Tables.WORKFLOW_RUN_EVENT;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;

import com.workplace.auth.dto.IssueAgentKeyRequest;
import com.workplace.auth.service.AgentApiKeyService;
import com.workplace.global.security.AgentToolContext;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.global.util.KoreanParticles;
import com.workplace.issue.outbound.WorkflowRunEvents.WorkflowNodeResumed;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.service.IssueAssigneeService;
import com.workplace.issue.workflow.service.WorkflowAgentWorkBridge;
import com.workplace.issue.workflow.service.WorkflowUnresponsiveService;
import com.workplace.notify.outbound.NotificationDispatcher;
import com.workplace.notify.outbound.UnresponsiveNoticesResolve;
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
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.jooq.DSLContext;
import org.jooq.Record;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.context.event.ApplicationEvents;
import org.springframework.test.context.event.RecordApplicationEvents;
import org.springframework.test.util.AopTestUtils;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * WP-3243 AI 작업 단계 방문 담당이 이슈 담당 빼기로 0명이 되면 실행을 「담당 없음」(NODE_UNRESPONSIVE, rule UNASSIGNED)으로 멈추고
 * 알린다. 한 명만 빠짐·이미 멈춘 실행·사람 작업 단계는 멈춤·알림이 없어야 한다.
 */
@RecordApplicationEvents
@Transactional
class WorkflowUnassignedSuspendTest extends IntegrationTestBase {

  private static final String API = "/api/v1";

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwt;
  @Autowired ProjectService projectService;
  @Autowired ProjectMemberRepository projectMemberRepository;
  @Autowired WorkflowAgentWorkBridge bridge;
  @Autowired WorkflowUnresponsiveService unresponsiveService;
  @Autowired AgentApiKeyService agentKeyService;
  @Autowired IssueRepository issueRepository;
  @Autowired ApplicationEvents events;
  @Autowired NotificationDispatcher dispatcher;
  @Autowired IssueAssigneeService issueAssigneeService;

  /** 프로젝트 OWNER(관리자). */
  private long pm;

  /** 일반 구성원(사람) — 노드 담당이 아니다. */
  private long lead;

  /** work 노드를 맡는 외부 AI 둘과 역할 밖 외부 AI. */
  private long bot;

  private long bot2;
  private long outsider;

  private String key;
  private long projectId;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    pm = human();
    lead = human();
    key = uniqueProjectKey("WR");
    projectId = projectService.create(pm, new CreateProjectRequest(key, "빼기", "x", "TEAM")).id();
    TenantContext.set(1L);
    projectService.addMember(pm, key, new AddMemberRequest(lead, "MEMBER"));
    bot = agent();
    bot2 = agent();
    outsider = agent();
  }

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  @Test
  @DisplayName("「담당 없음」으로 멈춘 뒤 AI 를 이슈 담당에 다시 넣으면 멈춤이 풀리고 방문 담당이 채워진다")
  void readdAgentToIssue_unassignedSuspended_resumesAndFills() {
    long issue = startedIssue();
    TestFixtures.seedAssignees(dsl, pm, issue, lead);
    replaceAssignees(issue, pm, List.of(lead));
    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    assertThat(unreadNotices(issue)).isPositive();
    events.clear();

    replaceAssignees(issue, pm, List.of(lead, bot));

    assertThat(runStatus(issue)).isEqualTo("RUNNING");
    assertThat(lastVisit(issue).get(NODE_RUN.ASSIGNEE_IDS)).containsExactly(bot);
    assertThat(eventTypes(issue)).contains("NODE_RESUMED", "NODE_ASSIGNEES_FILLED");
    // 기록에는 실제로 한 조작(이슈 담당 넣기)이 남는다 — 「담당 바꾸기」로 적지 않는다.
    assertThat(resumedVia(issue)).isEqualTo("ISSUE_ASSIGN");
    // 다시 들어온 AI 의 AI 작업이 깨워진 상태(SUBMITTED)다.
    assertThat(activeStates(issue, bot)).containsExactly("SUBMITTED");
    // 시험 트랜잭션은 커밋되지 않아 정리 리스너가 안 도니, 재개 때 발행된 정리 요청을 직접 돌려 알림이 읽힘으로 바뀌는지 본다.
    assertThat(events.stream(WorkflowNodeResumed.class).toList()).hasSize(1);
    List<UnresponsiveNoticesResolve> requests =
        events.stream(UnresponsiveNoticesResolve.class).filter(e -> e.issueId() == issue).toList();
    assertThat(requests).hasSize(1);
    AopTestUtils.<NotificationDispatcher>getTargetObject(dispatcher)
        .onUnresponsiveNoticesResolve(requests.getFirst());
    assertThat(unreadNotices(issue)).isZero();
  }

  @Test
  @DisplayName("담당이 빠진 지 한참 뒤 AI 를 다시 넣어도 넣은 시각부터 기다린다 — 다음 감시가 바로 멈추거나 옮기지 않는다")
  void readdAgentLate_waitsFromFillTime() {
    long issue = startedIssue();
    TestFixtures.seedAssignees(dsl, pm, issue, lead);
    replaceAssignees(issue, pm, List.of(lead));
    // 단계에 들어온 때와 담당이 빠진 때를 5시간 전으로 — 그 뒤 AI 를 다시 넣는다. 이 AI 는 접속한 적이 없다.
    dsl.update(NODE_RUN)
        .set(NODE_RUN.ENTERED_AT, OffsetDateTime.now().minusHours(5))
        .where(NODE_RUN.ID.eq(lastVisit(issue).get(NODE_RUN.ID)))
        .execute();
    dsl.update(WORKFLOW_RUN_EVENT)
        .set(WORKFLOW_RUN_EVENT.AT, OffsetDateTime.now().minusHours(5))
        .where(
            WORKFLOW_RUN_EVENT.RUN_ID.in(
                dsl.select(WORKFLOW_RUN.ID)
                    .from(WORKFLOW_RUN)
                    .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))))
        .execute();
    replaceAssignees(issue, pm, List.of(lead, bot));

    unresponsiveService.runDue(Instant.now().plus(Duration.ofMinutes(1)));

    assertThat(runStatus(issue)).isEqualTo("RUNNING");
    assertThat(lastVisit(issue).get(NODE_RUN.ASSIGNEE_IDS)).containsExactly(bot);
    assertThat(unresponsiveEvents(issue)).hasSize(1); // 처음 「담당 없음」 멈춤 하나뿐

    // 넣은 시각부터 오프라인 기준(2시간)이 지나면 감시는 그대로 돈다 — 멈추거나 접속 중인 다른 AI 로 옮긴다.
    unresponsiveService.runDue(Instant.now().plus(Duration.ofMinutes(125)));

    assertThat(
            "SUSPENDED".equals(runStatus(issue))
                || !List.of(lastVisit(issue).get(NODE_RUN.ASSIGNEE_IDS)).contains(bot))
        .isTrue();
  }

  @Test
  @DisplayName("방문의 유일한 AI 를 이슈 담당에서 빼면 SUSPENDED·UNASSIGNED 로 멈추고 사람 담당·관리자에게 알린다")
  void removingOnlyAgent_suspendsWithUnassignedCause() {
    long issue = startedIssue();
    TestFixtures.seedAssignees(dsl, pm, issue, lead);

    replaceAssignees(issue, pm, List.of(lead));

    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    JsonNode ev = payload(unresponsiveEvents(issue).getLast());
    assertThat(ev.get("rule").asString()).isEqualTo("UNASSIGNED");
    JsonNode reason =
        ok(get(API + "/issues/" + issue + "/workflow"), pm).get("currentNode").get("suspendReason");
    assertThat(reason.get("rule").asString()).isEqualTo("UNRESPONSIVE");
    assertThat(reason.get("cause").asString()).isEqualTo("UNASSIGNED");
    assertThat(reason.get("message").asString())
        .startsWith(
            name(bot) + KoreanParticles.subject(name(bot)) + " 이슈 담당에서 빠져 이 단계를 맡은 담당이 없습니다(");
    assertThat(noticeRecipients(issue)).containsExactlyInAnyOrder(lead, pm);
    assertThat(noticeStates(issue)).containsOnly("UNASSIGNED");
  }

  @Test
  @DisplayName("AI 둘 중 하나만 빼면 멈추지도 알리지도 않는다")
  void removingOneOfTwoAgents_doesNothing() {
    long issue = startedIssue();
    TestFixtures.seedAssignees(dsl, pm, issue, bot2, lead);
    dsl.update(NODE_RUN)
        .set(NODE_RUN.ASSIGNEE_IDS, new Long[] {bot, bot2})
        .where(NODE_RUN.ID.eq(lastVisit(issue).get(NODE_RUN.ID)))
        .execute();

    replaceAssignees(issue, pm, List.of(bot2, lead));

    assertThat(runStatus(issue)).isEqualTo("RUNNING");
    assertThat(unresponsiveEvents(issue)).isEmpty();
    assertThat(noticeRecipients(issue)).isEmpty();
  }

  @Test
  @DisplayName("이미 멈춘 실행에서 마지막 AI 를 빼도 두 번째 멈춤 이벤트·알림이 없다")
  void alreadySuspended_noSecondSuspendOrNotice() {
    long issue = startedIssue();
    TestFixtures.seedAssignees(dsl, pm, issue, lead);
    dsl.update(WORKFLOW_RUN)
        .set(WORKFLOW_RUN.STATUS, "SUSPENDED")
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .execute();

    replaceAssignees(issue, pm, List.of(lead));

    assertThat(unresponsiveEvents(issue)).isEmpty();
    assertThat(noticeRecipients(issue)).isEmpty();
  }

  @Test
  @DisplayName("담당 AI 의 BLOCKED 보고로 멈춘 실행에서 그 AI 를 빼도 두 번째 멈춤 이벤트·알림이 없다")
  void blockedByReport_thenRemoval_noSecondSuspendOrNotice() {
    long issue = startedIssue();
    TestFixtures.seedAssignees(dsl, pm, issue, lead);
    reportBlocked(issue, bot);
    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");

    replaceAssignees(issue, pm, List.of(lead));

    assertThat(unresponsiveEvents(issue)).isEmpty();
    assertThat(noticeRecipients(issue)).isEmpty();
  }

  @Test
  @DisplayName("한 번의 저장으로 AI-A 를 빼고 AI-B 를 넣으면 B 가 노드를 채워 멈추지 않는다")
  void swapAgents_inOneSave_fillsAndDoesNotSuspend() {
    long issue = startedIssue();

    replaceAssignees(issue, pm, List.of(bot2));

    assertThat(runStatus(issue)).isEqualTo("RUNNING");
    assertThat(lastVisit(issue).get(NODE_RUN.ASSIGNEE_IDS)).containsExactly(bot2);
    assertThat(unresponsiveEvents(issue)).isEmpty();
    assertThat(noticeRecipients(issue)).isEmpty();
  }

  @Test
  @DisplayName(
      "깨우지 않는 교체(wakeAgent=false)로 AI-A 를 빼고 AI-B 를 넣어도 멈추지 않는다 — 채우기 이벤트가 나가지 않아도 순수 빼기가 아니다")
  void nonWakingSwap_doesNotSuspend() {
    long issue = startedIssue();
    int number =
        dsl.select(ISSUE.NUMBER).from(ISSUE).where(ISSUE.ID.eq(issue)).fetchSingle(ISSUE.NUMBER);

    issueAssigneeService.replace(pm, key, number, List.of(bot2), false);

    assertThat(runStatus(issue)).isEqualTo("RUNNING");
    assertThat(unresponsiveEvents(issue)).isEmpty();
    assertThat(noticeRecipients(issue)).isEmpty();
  }

  @Test
  @DisplayName("닫힌 이슈에서 마지막 AI 를 빼도 멈추지도 알리지도 않는다")
  void closedIssue_removal_doesNotSuspend() {
    long issue = startedIssue();
    TestFixtures.seedAssignees(dsl, pm, issue, lead);
    closeIssue(issue);

    replaceAssignees(issue, pm, List.of(lead));

    assertThat(runStatus(issue)).isEqualTo("RUNNING");
    assertThat(unresponsiveEvents(issue)).isEmpty();
    assertThat(noticeRecipients(issue)).isEmpty();
  }

  @Test
  @DisplayName("감시: 닫힌 이슈의 빈 AI 작업 방문은 멈추지도 알리지도 않는다")
  void monitor_ignoresClosedIssue() {
    long issue = startedIssue();
    TestFixtures.seedAssignees(dsl, pm, issue, lead);
    emptyVisitAssignees(issue);
    closeIssue(issue);

    unresponsiveService.runDue(Instant.now());

    assertThat(runStatus(issue)).isEqualTo("RUNNING");
    assertThat(unresponsiveEvents(issue)).isEmpty();
    assertThat(noticeRecipients(issue)).isEmpty();
  }

  /** 이슈 닫기는 실행을 끝내므로, 저장소로 status 만 닫힌 상태로 바꿔 「닫힌 이슈 + 활성 실행」을 만든다. */
  private void closeIssue(long issue) {
    dsl.update(ISSUE)
        .set(ISSUE.STATUS, "DONE")
        .set(ISSUE.STATUS_ID, TestFixtures.defaultStatusId(projectId, "DONE"))
        .where(ISSUE.ID.eq(issue))
        .execute();
  }

  /** 담당 AI 가 실제 보고 REST(PUT agent-work)로 BLOCKED 를 보고한다 — 실행 SUSPENDED·방문 BLOCKED 가 된다. */
  private void reportBlocked(long issue, long worker) {
    int number =
        dsl.select(ISSUE.NUMBER).from(ISSUE).where(ISSUE.ID.eq(issue)).fetchSingle(ISSUE.NUMBER);
    String keyPlain =
        agentKeyService.issue(pm, worker, new IssueAgentKeyRequest("wf")).plaintextKey();
    var req =
        put(API + "/projects/" + key + "/issues/" + number + "/agent-work")
            .contentType(MediaType.APPLICATION_JSON)
            .content(json("state", "BLOCKED", "note", "막힘"))
            .header("Authorization", "Bearer " + keyPlain)
            .header(AgentToolContext.HEADER, "claude-code");
    try {
      var response = mvc.perform(req).andReturn().getResponse();
      assertThat(response.getStatus())
          .as("%s", response.getContentAsString(StandardCharsets.UTF_8))
          .isEqualTo(200);
    } catch (Exception e) {
      throw new IllegalStateException("보고 실패", e);
    } finally {
      TenantContext.set(1L);
    }
  }

  @Test
  @DisplayName("사람 작업 단계에서는 AI 담당이 0명이 돼도 멈추지 않는다")
  void humanTaskNode_notSuspended() {
    long issue = startedIssue();
    long visit = lastVisit(issue).get(NODE_RUN.ID);
    dsl.update(NODE_RUN).set(NODE_RUN.NODE_KEY, "check").where(NODE_RUN.ID.eq(visit)).execute();
    dsl.update(WORKFLOW_RUN)
        .set(WORKFLOW_RUN.CURRENT_NODE, "check")
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .execute();

    bridge.removeAgentsAndSuspendIfUnassigned(issue, List.of(bot), pm);

    // 담당이 정말 비었는데도 멈추지 않아야 한다 — 비지 않았으면 이 시험은 아무것도 보지 못한다.
    assertThat(lastVisit(issue).get(NODE_RUN.ASSIGNEE_IDS)).isEmpty();
    assertThat(runStatus(issue)).isEqualTo("RUNNING");
    assertThat(unresponsiveEvents(issue)).isEmpty();
    assertThat(noticeRecipients(issue)).isEmpty();
  }

  @Test
  @DisplayName("감시: 이미 담당이 빈 AI 작업 방문을 한 번만 멈추고 알린다")
  void monitor_suspendsEmptyAgentVisit_once() {
    long issue = startedIssue();
    TestFixtures.seedAssignees(dsl, pm, issue, lead);
    emptyVisitAssignees(issue);

    assertThat(unresponsiveService.runDue(Instant.now())).isEqualTo(1);

    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    JsonNode ev = payload(unresponsiveEvents(issue).getLast());
    assertThat(ev.get("rule").asString()).isEqualTo("UNASSIGNED");
    assertThat(ev.get("message").asString()).isEqualTo("이 단계를 맡은 담당이 없습니다");
    assertThat(noticeStates(issue)).containsOnly("UNASSIGNED");
    int notices = noticeRecipients(issue).size();
    assertThat(notices).isPositive();

    assertThat(unresponsiveService.runDue(Instant.now())).isZero();
    assertThat(noticeRecipients(issue)).hasSize(notices);
    assertThat(unresponsiveEvents(issue)).hasSize(1);
  }

  @Test
  @DisplayName("감시: 사람 작업 방문의 빈 담당은 멈추지 않는다")
  void monitor_ignoresEmptyHumanTaskVisit() {
    long issue = startedIssue();
    long visit = lastVisit(issue).get(NODE_RUN.ID);
    dsl.update(NODE_RUN).set(NODE_RUN.NODE_KEY, "check").where(NODE_RUN.ID.eq(visit)).execute();
    dsl.update(WORKFLOW_RUN)
        .set(WORKFLOW_RUN.CURRENT_NODE, "check")
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .execute();
    emptyVisitAssignees(issue);

    unresponsiveService.runDue(Instant.now());

    assertThat(runStatus(issue)).isEqualTo("RUNNING");
    assertThat(unresponsiveEvents(issue)).isEmpty();
  }

  @Test
  @DisplayName("감시: 노드의 반응 없음 감시가 꺼져 있어도 빈 AI 작업 방문은 멈춘다")
  void monitor_suspendsEvenWhenUnresponsiveOff() {
    long wf =
        publish(yaml().replace("instructions: 작업", "instructions: 작업\n    unresponsive: off"));
    long issue = issueRow(bot);
    ok(
        post(API + "/issues/" + issue + "/workflow/start")
            .content(json("workflowId", wf, "dryRun", false)),
        pm);
    emptyVisitAssignees(issue);

    assertThat(unresponsiveService.runDue(Instant.now())).isEqualTo(1);

    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    assertThat(payload(unresponsiveEvents(issue).getLast()).get("rule").asString())
        .isEqualTo("UNASSIGNED");
  }

  /**
   * 지금 방문의 담당을 DB 에서 비우고, 이슈 담당 빼기로 빠졌다는 이벤트(NODE_ASSIGNEES_CHANGED, reason
   * ISSUE_ASSIGNEE_REMOVED)를 남긴다 — 배포 전에 빼기로 비어 있던 방문을 재현한다(감시는 빼기 이력이 있는 빈 방문만 멈춘다).
   */
  private void emptyVisitAssignees(long issue) {
    long visit = lastVisit(issue).get(NODE_RUN.ID);
    dsl.update(NODE_RUN)
        .set(NODE_RUN.ASSIGNEE_IDS, new Long[0])
        .where(NODE_RUN.ID.eq(visit))
        .execute();
    long run =
        dsl.select(WORKFLOW_RUN.ID)
            .from(WORKFLOW_RUN)
            .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
            .fetchSingle(WORKFLOW_RUN.ID);
    dsl.insertInto(WORKFLOW_RUN_EVENT)
        .set(WORKFLOW_RUN_EVENT.RUN_ID, run)
        .set(WORKFLOW_RUN_EVENT.TYPE, "NODE_ASSIGNEES_CHANGED")
        .set(
            WORKFLOW_RUN_EVENT.PAYLOAD,
            org.jooq.JSONB.valueOf(
                "{\"node\":\"work\",\"nodeRunId\":"
                    + visit
                    + ",\"previous\":["
                    + bot
                    + "],\"assignees\":[],\"reason\":\"ISSUE_ASSIGNEE_REMOVED\"}"))
        .execute();
  }

  /** 그 이슈 실행의 NODE_RESUMED 이벤트가 남긴 via(1건이어야 한다). */
  private String resumedVia(long issue) {
    return payload(
            dsl.select(WORKFLOW_RUN_EVENT.PAYLOAD)
                .from(WORKFLOW_RUN_EVENT)
                .join(WORKFLOW_RUN)
                .on(WORKFLOW_RUN.ID.eq(WORKFLOW_RUN_EVENT.RUN_ID))
                .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
                .and(WORKFLOW_RUN_EVENT.TYPE.eq("NODE_RESUMED"))
                .fetchSingle())
        .get("via")
        .asString();
  }

  /** 그 이슈의 안 읽은 WORKFLOW_UNRESPONSIVE 알림 수. */
  private int unreadNotices(long issue) {
    return dsl.fetchCount(
        NOTIFICATION,
        NOTIFICATION
            .ISSUE_ID
            .eq(issue)
            .and(NOTIFICATION.TYPE.eq("WORKFLOW_UNRESPONSIVE"))
            .and(NOTIFICATION.READ_AT.isNull()));
  }

  /** 그 작업자의 끝나지 않은 agent_work 상태. */
  private List<String> activeStates(long issue, long worker) {
    return dsl.select(AGENT_WORK.STATE)
        .from(AGENT_WORK)
        .where(AGENT_WORK.ISSUE_ID.eq(issue))
        .and(AGENT_WORK.WORKER_ID.eq(worker))
        .and(AGENT_WORK.ENDED_AT.isNull())
        .fetch(AGENT_WORK.STATE);
  }

  /** 그 이슈 실행의 NODE_UNRESPONSIVE 이벤트(일어난 순서). */
  private List<Record> unresponsiveEvents(long issue) {
    return dsl
        .select(WORKFLOW_RUN_EVENT.ACTOR_ID, WORKFLOW_RUN_EVENT.PAYLOAD)
        .from(WORKFLOW_RUN_EVENT)
        .join(WORKFLOW_RUN)
        .on(WORKFLOW_RUN.ID.eq(WORKFLOW_RUN_EVENT.RUN_ID))
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .and(WORKFLOW_RUN_EVENT.TYPE.eq("NODE_UNRESPONSIVE"))
        .orderBy(WORKFLOW_RUN_EVENT.ID)
        .fetch()
        .stream()
        .map(r -> (Record) r)
        .toList();
  }

  /** 그 이슈의 WORKFLOW_UNRESPONSIVE 알림을 받은 사람. */
  private List<Long> noticeRecipients(long issue) {
    return dsl.select(NOTIFICATION.RECIPIENT_ID)
        .from(NOTIFICATION)
        .where(NOTIFICATION.ISSUE_ID.eq(issue))
        .and(NOTIFICATION.TYPE.eq("WORKFLOW_UNRESPONSIVE"))
        .fetch(NOTIFICATION.RECIPIENT_ID);
  }

  /** 그 알림 행들의 까닭 칸(agent_work_state). */
  private List<String> noticeStates(long issue) {
    return dsl.select(NOTIFICATION.AGENT_WORK_STATE)
        .from(NOTIFICATION)
        .where(NOTIFICATION.ISSUE_ID.eq(issue))
        .and(NOTIFICATION.TYPE.eq("WORKFLOW_UNRESPONSIVE"))
        .fetch(NOTIFICATION.AGENT_WORK_STATE);
  }

  /** 그 이슈 실행의 이벤트 종류(일어난 순서). */
  private List<String> eventTypes(long issue) {
    return dsl.select(WORKFLOW_RUN_EVENT.TYPE)
        .from(WORKFLOW_RUN_EVENT)
        .join(WORKFLOW_RUN)
        .on(WORKFLOW_RUN.ID.eq(WORKFLOW_RUN_EVENT.RUN_ID))
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .orderBy(WORKFLOW_RUN_EVENT.ID)
        .fetch(WORKFLOW_RUN_EVENT.TYPE);
  }

  private String name(long userId) {
    return dsl.select(USER.NAME).from(USER).where(USER.ID.eq(userId)).fetchSingle().value1();
  }

  // ───────────────────────── 준비·도구 ─────────────────────────

  /** PUT /projects/{key}/issues/{number}/assignees — 이슈 담당을 통째로 교체하고 200 응답 본문을 돌려준다. */
  private JsonNode replaceAssignees(long issue, long caller, List<Long> userIds) {
    int number =
        dsl.select(ISSUE.NUMBER).from(ISSUE).where(ISSUE.ID.eq(issue)).fetchSingle(ISSUE.NUMBER);
    return ok(
        put(API + "/projects/" + key + "/issues/" + number + "/assignees")
            .content(json("userIds", userIds)),
        caller);
  }

  private String yaml() {
    return """
    schema: genia/workflow@1
    name: 빼기
    roles:
      lead: { members: ["%s"] }
      bots: { members: ["%s", "%s"] }
    nodes:
      start: { type: start }
      work:
        type: agent_task
        role: bots
        instructions: 작업
        outcomes:
          done: { to: check, assignTo: lead }
      check: { type: human_task, role: lead, outcomes: { ok: { to: end } } }
      end: { type: end }
    start:
      - { when: { assigneeRole: bots }, to: work }
    """
        .formatted(username(lead), username(bot), username(bot2));
  }

  /** bot 이 work 에 머문 실행의 이슈 id — 시작 담당(이슈 담당)은 bot 뿐이다. */
  private long startedIssue() {
    long wf = publish(yaml());
    long issue = issueRow(bot);
    ok(
        post(API + "/issues/" + issue + "/workflow/start")
            .content(json("workflowId", wf, "dryRun", false)),
        pm);
    assertThat(lastVisit(issue).get(NODE_RUN.ASSIGNEE_IDS)).containsExactly(bot);
    return issue;
  }

  /** 담당을 행으로 바로 넣은 이슈 id — API 로 넣으면 자동 시작돼 시험이 직접 시작하는 흐름과 부딪힌다(WP-2120). */
  private long issueRow(long... assignees) {
    JsonNode body =
        ok(
            post(API + "/projects/" + key + "/issues")
                .content(json("title", "이슈", "assigneeIds", List.of())),
            pm);
    long id = body.get("id").asLong();
    TestFixtures.seedAssignees(dsl, pm, id, assignees);
    return id;
  }

  private long publish(String yaml) {
    JsonNode created =
        expect(
            post(API + "/projects/" + projectId + "/workflows")
                .content(json("name", "흐름 " + UUID.randomUUID(), "yaml", yaml)),
            pm,
            201);
    long id = created.get("id").asLong();
    expect(post(API + "/workflows/" + id + "/publish"), pm, 200);
    ok(patch(API + "/workflows/" + id).content(json("enabled", true)), pm);
    return id;
  }

  /** 프로젝트 구성원 AI(외부 실행). */
  private long agent() {
    long id = withMembership(TestFixtures.createAgentNoToken(dsl));
    TestFixtures.grantRole(dsl, id, "AGENT");
    dsl.update(USER).set(USER.AGENT_RUNTIME, "EXTERNAL").where(USER.ID.eq(id)).execute();
    projectMemberRepository.insert(projectId, id, "MEMBER");
    return id;
  }

  private long human() {
    long id = withMembership(TestFixtures.createHuman(dsl));
    TestFixtures.grantRole(dsl, id, "USER");
    return id;
  }

  private String username(long userId) {
    return dsl.select(USER.USERNAME).from(USER).where(USER.ID.eq(userId)).fetchSingle().value1();
  }

  /** 그 이슈 실행의 가장 최근 방문. */
  private Record lastVisit(long issue) {
    List<Record> all =
        dsl
            .select(NODE_RUN.ID, NODE_RUN.ASSIGNEE_IDS, NODE_RUN.LEFT_AT)
            .from(NODE_RUN)
            .join(WORKFLOW_RUN)
            .on(WORKFLOW_RUN.ID.eq(NODE_RUN.RUN_ID))
            .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
            .orderBy(NODE_RUN.ID)
            .fetch()
            .stream()
            .map(r -> (Record) r)
            .toList();
    return all.get(all.size() - 1);
  }

  private int runRevision(long issue) {
    return dsl.select(WORKFLOW_RUN.REVISION)
        .from(WORKFLOW_RUN)
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .fetchSingle(WORKFLOW_RUN.REVISION);
  }

  private String runStatus(long issue) {
    return dsl.select(WORKFLOW_RUN.STATUS)
        .from(WORKFLOW_RUN)
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .fetchSingle(WORKFLOW_RUN.STATUS);
  }

  private String runNode(long issue) {
    return dsl.select(WORKFLOW_RUN.CURRENT_NODE)
        .from(WORKFLOW_RUN)
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .fetchSingle(WORKFLOW_RUN.CURRENT_NODE);
  }

  private int eventCount(long issue) {
    return dsl.fetchCount(
        dsl.selectFrom(WORKFLOW_RUN_EVENT)
            .where(
                WORKFLOW_RUN_EVENT.RUN_ID.in(
                    dsl.select(WORKFLOW_RUN.ID)
                        .from(WORKFLOW_RUN)
                        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue)))));
  }

  /** 그 이슈 실행의 NODE_ASSIGNEES_CHANGED 이벤트(일어난 순서). */
  private List<Record> assigneeEvents(long issue) {
    return dsl
        .select(WORKFLOW_RUN_EVENT.ACTOR_ID, WORKFLOW_RUN_EVENT.PAYLOAD)
        .from(WORKFLOW_RUN_EVENT)
        .join(WORKFLOW_RUN)
        .on(WORKFLOW_RUN.ID.eq(WORKFLOW_RUN_EVENT.RUN_ID))
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .and(WORKFLOW_RUN_EVENT.TYPE.eq("NODE_ASSIGNEES_CHANGED"))
        .orderBy(WORKFLOW_RUN_EVENT.ID)
        .fetch()
        .stream()
        .map(r -> (Record) r)
        .toList();
  }

  private JsonNode payload(Record event) {
    return om.readTree(event.get(WORKFLOW_RUN_EVENT.PAYLOAD).data());
  }

  private static List<Long> ids(JsonNode array) {
    return java.util.stream.StreamSupport.stream(array.spliterator(), false)
        .map(JsonNode::asLong)
        .toList();
  }

  private String json(Object... pairs) {
    Map<String, Object> map = new LinkedHashMap<>();
    for (int i = 0; i < pairs.length; i += 2) {
      map.put((String) pairs[i], pairs[i + 1]);
    }
    return om.writeValueAsString(map);
  }

  private JsonNode ok(MockHttpServletRequestBuilder req, long caller) {
    return expect(req, caller, 200);
  }

  private JsonNode expect(MockHttpServletRequestBuilder req, long caller, int status) {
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
}
