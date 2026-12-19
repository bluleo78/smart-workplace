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
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.doReturn;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;

import com.workplace.auth.dto.IssueAgentKeyRequest;
import com.workplace.auth.service.AgentApiKeyService;
import com.workplace.global.security.AgentToolContext;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.outbound.WorkflowRunEvents.WorkflowNodeResumed;
import com.workplace.issue.service.IssueClock;
import com.workplace.issue.workflow.dto.MoveRequest;
import com.workplace.issue.workflow.exception.WorkflowException;
import com.workplace.issue.workflow.service.WorkflowAgentWorkBridge;
import com.workplace.issue.workflow.service.WorkflowRunService;
import com.workplace.issue.workflow.service.WorkflowUnresponsiveService;
import com.workplace.jooq.tables.records.NodeRunRecord;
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
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.context.event.ApplicationEvents;
import org.springframework.test.context.event.RecordApplicationEvents;
import org.springframework.test.util.AopTestUtils;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * WP-2347 반응 없음 멈춤 자동 재개 — UNRESPONSIVE 로 멈춘 방문의 담당 AI 가 보고·이동하면 서버가 같은 방문을 다시 열고(방문 ACTIVE·실행
 * RUNNING· NODE_RESUMED) 요청을 이어 처리한다. 차단·실패 멈춤과 담당 아닌 AI 는 풀지 않는다. 멈춤은 {@link
 * WorkflowUnresponsiveService#runDue} 로 만든다.
 */
@Transactional
@RecordApplicationEvents
class WorkflowUnresponsiveResumeTest extends IntegrationTestBase {

  private static final String API = "/api/v1";

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwt;
  @Autowired ProjectService projectService;
  @Autowired ProjectMemberRepository projectMemberRepository;
  @Autowired IssueClock issueClock;
  @Autowired WorkflowUnresponsiveService unresponsiveService;
  @Autowired AgentApiKeyService agentKeyService;
  @Autowired WorkflowRunService runService;
  @Autowired WorkflowAgentWorkBridge bridge;
  @Autowired PlatformTransactionManager txManager;
  @Autowired ApplicationEvents events;
  @Autowired NotificationDispatcher dispatcher;

  private long pm;
  private long lead;
  private String key;
  private long projectId;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    pm = human();
    lead = human();
    key = uniqueProjectKey("WR");
    projectId = projectService.create(pm, new CreateProjectRequest(key, "재개", "x", "TEAM")).id();
    TenantContext.set(1L);
    projectService.addMember(pm, key, new AddMemberRequest(lead, "MEMBER"));
  }

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  @Test
  @DisplayName("멈춘 뒤 담당 AI 가 이동하면 풀고 한 번에 이동한다 — NODE_RESUMED 1건(via MOVE)")
  void move_byAssignedAgent_resumesAndMoves() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot));
    NodeRunRecord visit = visit(issue, "work");
    suspendUnresponsive(issue);
    int revision = runRevision(issue);

    agentMove(issue, bot, "ask", "질문입니다", revision, "k1");

    assertThat(currentNode(issue)).isEqualTo("work_ask");
    List<JsonNode> resumed = resumed(issue);
    assertThat(resumed).hasSize(1);
    assertThat(resumed.getFirst().get("reason").asString()).isEqualTo("담당 AI 이동으로 자동 재개");
    assertThat(resumed.getFirst().get("via").asString()).isEqualTo("MOVE");
    assertThat(resumed.getFirst().get("nodeRunId").asLong()).isEqualTo(visit.getId());
  }

  @Test
  @DisplayName("멈추기 전 revision 으로 보낸 이동도 받는다")
  void move_withPreSuspendRevision_accepted() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot));
    int before = runRevision(issue);
    suspendUnresponsive(issue);

    agentMove(issue, bot, "ask", "질문입니다", before, "k1");

    assertThat(currentNode(issue)).isEqualTo("work_ask");
    assertThat(resumed(issue)).hasSize(1);
  }

  @Test
  @DisplayName("보고로 풀린 직후 멈추기 전·멈춘 revision 으로 보낸 담당 AI 이동은 받고, 담당이 아닌 AI 는 STALE")
  void move_afterReportResume_withOldRevision() {
    long bot = agent("EXTERNAL");
    long other = agent("EXTERNAL");
    long issue = started(agentYaml(bot));
    TestFixtures.seedAssignees(dsl, pm, issue, other);
    int before = runRevision(issue);
    suspendUnresponsive(issue);
    report(issue, bot, "WORKING", "하는 중", 200);
    assertThat(runStatus(issue)).isEqualTo("RUNNING");

    // 담당이 아닌 AI 는 낡은 revision 이면 그대로 STALE.
    assertThatThrownBy(() -> agentMove(issue, other, "ask", "질문", before, "k0"))
        .isInstanceOf(WorkflowException.class);
    assertThat(currentNode(issue)).isEqualTo("work");

    // 담당 AI 는 멈추기 전 revision 으로도 이동한다.
    agentMove(issue, bot, "ask", "질문입니다", before, "k1");
    assertThat(currentNode(issue)).isEqualTo("work_ask");
  }

  @Test
  @DisplayName("보고로 풀린 직후 함께 노드 담당인 다른 AI 의 옛 revision 이동은 STALE — 풀어 준 AI 만 받는다")
  void move_afterReportResume_coAssignedAgentWithOldRevision_stale() {
    long bot = agent("EXTERNAL");
    long bot2 = agent("EXTERNAL");
    // 역할 구성원이 둘이면 시작 전에 이슈 담당으로 넣어야 둘 다 노드 담당이 된다.
    long issue = started(agentYaml(List.of(bot, bot2)), bot, bot2);
    assertThat(visit(issue, "work").getAssigneeIds()).contains(bot, bot2);
    int before = runRevision(issue);
    suspendUnresponsive(issue);
    report(issue, bot, "WORKING", "하는 중", 200);
    assertThat(runStatus(issue)).isEqualTo("RUNNING");

    // bot2 도 노드 담당이지만 실행을 푼 것은 bot 이다 — 옛 revision(멈추기 전·멈춘 뒤) 모두 STALE.
    assertThatThrownBy(() -> agentMove(issue, bot2, "ask", "질문", before, "k0"))
        .isInstanceOf(WorkflowException.class)
        .satisfies(e -> assertThat(((WorkflowException) e).code()).isEqualTo("WORKFLOW_STALE"));
    assertThatThrownBy(() -> agentMove(issue, bot2, "ask", "질문", before + 1, "k0b"))
        .isInstanceOf(WorkflowException.class)
        .satisfies(e -> assertThat(((WorkflowException) e).code()).isEqualTo("WORKFLOW_STALE"));
    assertThat(currentNode(issue)).isEqualTo("work");

    // 풀어 준 bot 은 멈추기 전 revision 으로도 이동한다.
    agentMove(issue, bot, "ask", "질문입니다", before, "k1");
    assertThat(currentNode(issue)).isEqualTo("work_ask");
  }

  @Test
  @DisplayName("보고로 풀린 뒤 공동 담당이 이슈 담당에서 빠져 revision 이 올라도 풀어 준 AI 의 낡은 revision 이동을 받는다(WP-2407)")
  void move_afterReportResume_thenCoAssigneeRemoved_oldRevisionAccepted() {
    long bot = agent("EXTERNAL");
    long bot2 = agent("EXTERNAL");
    long issue = started(agentYaml(List.of(bot, bot2)), bot, bot2);
    int before = runRevision(issue);
    suspendUnresponsive(issue);
    report(issue, bot, "WORKING", "하는 중", 200);
    // 공동 담당 bot2 가 이슈 담당에서 빠진다 — 방문 담당만 바꾸고 revision 을 올리며 NODE_ASSIGNEES_CHANGED 를 쌓는다.
    bridge.onIssueAssigneesRemoved(issue, List.of(bot2), pm);
    assertThat(visit(issue, "work").getAssigneeIds()).containsExactly(bot);
    assertThat(runRevision(issue)).isEqualTo(before + 3);

    // 멈추기 전 값(before)·멈춘 뒤 값(before+1) 모두 제거 이벤트만큼 낡았을 뿐이라 받는다.
    agentMove(issue, bot, "ask", "질문입니다", before, "k1");
    assertThat(currentNode(issue)).isEqualTo("work_ask");
  }

  @Test
  @DisplayName("보고로 풀린 뒤 공동 담당이 빠진 다음에도 멈춘 뒤 revision 으로 보낸 이동을 받는다(WP-2407)")
  void move_afterReportResume_thenCoAssigneeRemoved_suspendedRevisionAccepted() {
    long bot = agent("EXTERNAL");
    long bot2 = agent("EXTERNAL");
    long issue = started(agentYaml(List.of(bot, bot2)), bot, bot2);
    int suspendedRevision = runRevision(issue) + 1;
    suspendUnresponsive(issue);
    report(issue, bot, "WORKING", "하는 중", 200);
    bridge.onIssueAssigneesRemoved(issue, List.of(bot2), pm);

    agentMove(issue, bot, "ask", "질문입니다", suspendedRevision, "k1");

    assertThat(currentNode(issue)).isEqualTo("work_ask");
  }

  @Test
  @DisplayName("반응 없음으로 멈춘 채 공동 담당이 빠져도 멈추기 전·멈춘 뒤 revision 이동은 풀고 받는다(WP-2407)")
  void move_whileSuspended_thenCoAssigneeRemoved_oldRevisionsAccepted() {
    long bot = agent("EXTERNAL");
    long bot2 = agent("EXTERNAL");
    long issue = started(agentYaml(List.of(bot, bot2)), bot, bot2);
    int before = runRevision(issue);
    suspendUnresponsive(issue);
    bridge.onIssueAssigneesRemoved(issue, List.of(bot2), pm);
    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");

    // 멈춘 뒤 값(before+1)은 제거 한 건만큼 낡았지만 받는다.
    agentMove(issue, bot, "ask", "질문입니다", before + 1, "k1");
    assertThat(currentNode(issue)).isEqualTo("work_ask");
    assertThat(resumed(issue)).hasSize(1);
  }

  @Test
  @DisplayName("반응 없음으로 멈춘 채 공동 담당이 빠진 뒤 멈추기 전 revision 이동도 받는다(WP-2407)")
  void move_whileSuspended_thenCoAssigneeRemoved_preSuspendRevisionAccepted() {
    long bot = agent("EXTERNAL");
    long bot2 = agent("EXTERNAL");
    long issue = started(agentYaml(List.of(bot, bot2)), bot, bot2);
    int before = runRevision(issue);
    suspendUnresponsive(issue);
    bridge.onIssueAssigneesRemoved(issue, List.of(bot2), pm);

    agentMove(issue, bot, "ask", "질문입니다", before, "k1");

    assertThat(currentNode(issue)).isEqualTo("work_ask");
    assertThat(resumed(issue)).hasSize(1);
  }

  @Test
  @DisplayName("상태 없는 보고로 풀면 행이 작업 중이 되고 곧바로 다시 멈추지 않는다")
  void report_withoutState_resumes_andDoesNotResuspendImmediately() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot));
    suspendUnresponsive(issue);

    Instant reportAt = Instant.now();
    report(issue, bot, null, "진행 메모", 200);

    assertThat(runStatus(issue)).isEqualTo("RUNNING");
    assertThat(resumed(issue)).hasSize(1);
    assertThat(agentWorkState(issue, bot)).isEqualTo("WORKING");
    // 감시를 바로(1분 뒤)와 50분 뒤에 다시 돌려도 「시작 안 함」으로 다시 멈추지 않는다 — 보고 시각부터 소식 없음 기준으로 센다.
    runDue(reportAt.plus(Duration.ofMinutes(1)));
    assertThat(runStatus(issue)).isEqualTo("RUNNING");
    runDue(reportAt.plus(Duration.ofMinutes(50)));
    assertThat(runStatus(issue)).isEqualTo("RUNNING");
    assertThat(eventCount(issue, "NODE_UNRESPONSIVE")).isEqualTo(1);
  }

  @Test
  @DisplayName("WORKING 보고가 실행을 풀고 시계를 보고 시각부터 다시 센다")
  void report_working_resumesRun_andClockRestarts() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot));
    NodeRunRecord visit = visit(issue, "work");
    suspendUnresponsive(issue);

    report(issue, bot, "WORKING", "하는 중", 200);

    assertThat(runStatus(issue)).isEqualTo("RUNNING");
    NodeRunRecord after = visit(issue, "work");
    assertThat(after.getId()).isEqualTo(visit.getId());
    assertThat(after.getStatus()).isEqualTo("ACTIVE");
    assertThat(after.getError()).isNull();
    List<JsonNode> resumed = resumed(issue);
    assertThat(resumed).hasSize(1);
    assertThat(resumed.getFirst().get("via").asString()).isEqualTo("REPORT");
    assertThat(resumed.getFirst().get("reason").asString()).isEqualTo("담당 AI 보고로 자동 재개");

    // 보고 시각(지금)부터 59분 뒤에는 AI 가 꺼져 있어도 멈추지 않는다.
    runDue(Instant.now().plus(Duration.ofMinutes(59)));
    assertThat(runStatus(issue)).isEqualTo("RUNNING");
  }

  @Test
  @DisplayName("차단 보고로 멈춘 실행은 담당 AI 가 이동해도 409 — 풀지 않는다")
  void blockedSuspension_moveStill409() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot));
    report(issue, bot, "BLOCKED", "막힘", 200);
    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");

    int revision = runRevision(issue);
    assertThatThrownBy(() -> agentMove(issue, bot, "ask", "질문", revision, "k1"))
        .isInstanceOf(WorkflowException.class)
        .satisfies(
            e -> assertThat(((WorkflowException) e).code()).isEqualTo("WORKFLOW_NODE_SUSPENDED"));

    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    assertThat(resumed(issue)).isEmpty();
  }

  @Test
  @DisplayName("노드 담당이 아닌 AI 의 이동·보고는 풀지 않는다")
  void nonAssignedAgent_doesNotResume() {
    long bot = agent("EXTERNAL");
    long other = agent("EXTERNAL");
    long issue = started(agentYaml(bot));
    // other 는 손으로 넣은 이슈 담당 — 보고는 받지만 노드 담당이 아니다.
    TestFixtures.seedAssignees(dsl, pm, issue, other);
    suspendUnresponsive(issue);

    report(issue, other, "WORKING", "하는 중", 200);
    int revision = runRevision(issue);
    assertThatThrownBy(() -> agentMove(issue, other, "ask", "질문", revision, "k1"))
        .isInstanceOf(WorkflowException.class);

    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    assertThat(resumed(issue)).isEmpty();
  }

  @Test
  @DisplayName("풀었어도 이동이 잘못이면(없는 outcome) 풀림까지 되돌린다")
  void resumedThenInvalidMove_rollsBack() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot));
    suspendUnresponsive(issue);

    int revision = runRevision(issue);
    assertThatThrownBy(() -> agentMove(issue, bot, "nope", "x", revision, "k1"))
        .isInstanceOf(WorkflowException.class);

    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    assertThat(visit(issue, "work").getStatus()).isEqualTo("FAILED");
    assertThat(resumed(issue)).isEmpty();
  }

  @Test
  @DisplayName("서버 실행 경로(실행 끝 담당 판정·실패 BLOCKED 보고)는 반응 없음 멈춤을 풀지 않는다")
  void serverRunPaths_doNotResume() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot));
    suspendUnresponsive(issue);

    // ServerAgentRunService 가 쓰는 두 호출 — 담당 판정(onServerRunSuccess)·실패 보고(BLOCKED, 재개 다리를 거치지 않음)
    bridge.onServerRunSuccess(issue, bot);
    bridge.onAgentReport(issue, bot, "BLOCKED", "서버 실행 실패");

    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    assertThat(visit(issue, "work").getStatus()).isEqualTo("FAILED");
    assertThat(resumed(issue)).isEmpty();
  }

  @Test
  @DisplayName("풀린 뒤 담당 AI 가 BLOCKED 를 보고하면 다시 멈춘다 — RESUMED 1건·BLOCKED 1건")
  void report_blockedAfterResume_suspendsAgain() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot));
    suspendUnresponsive(issue);

    report(issue, bot, "BLOCKED", "막혔습니다", 200);

    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    assertThat(resumed(issue)).hasSize(1);
    assertThat(eventCount(issue, "NODE_BLOCKED")).isEqualTo(1);
  }

  @ParameterizedTest
  @ValueSource(strings = {"REVIEW", "COMPLETED", "CANCELED", "REJECTED"})
  @DisplayName("이동 전용 상태(검토·완료·취소·반려) 보고는 반응 없음 멈춤을 풀지 않고 WORKFLOW_USE_MOVE 로 안내하고, 안내대로 이동하면 풀린다")
  void report_endingState_doesNotResume(String state) {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot));
    suspendUnresponsive(issue);

    // 반응 없음 멈춤은 담당 AI 의 이동이 풀어 주므로 「조치를 먼저」(NODE_SUSPENDED)가 아니라 「이동을 쓰라」로 안내한다(PR #2116 리뷰).
    assertThatThrownBy(() -> reportViaBridge(issue, bot, state))
        .isInstanceOf(WorkflowException.class)
        .satisfies(e -> assertThat(((WorkflowException) e).code()).isEqualTo("WORKFLOW_USE_MOVE"));

    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    assertThat(visit(issue, "work").getStatus()).isEqualTo("FAILED");
    assertThat(resumed(issue)).isEmpty();

    // 안내가 따를 수 있는 것인지 — 같은 AI 가 이동하면 멈춤이 풀리고 넘어간다(보고 판정과 이동이 같은 조건을 쓴다).
    agentMove(issue, bot, "ask", "질문", runRevision(issue), "k-" + state);
    assertThat(currentNode(issue)).isEqualTo("work_ask");
    assertThat(resumed(issue)).hasSize(1);
  }

  @Test
  @DisplayName("차단 보고로 멈춘 실행에 일을 끝내는 보고를 하면 WORKFLOW_NODE_SUSPENDED — 이동으로 풀리지 않는 멈춤이라 조치를 먼저 안내한다")
  void report_endingState_onBlockedSuspension_nodeSuspended() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot));
    report(issue, bot, "BLOCKED", "막힘", 200);
    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");

    assertThatThrownBy(() -> reportViaBridge(issue, bot, "COMPLETED"))
        .isInstanceOf(WorkflowException.class)
        .satisfies(
            e -> assertThat(((WorkflowException) e).code()).isEqualTo("WORKFLOW_NODE_SUSPENDED"));

    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    assertThat(resumed(issue)).isEmpty();
  }

  @Test
  @DisplayName("FAILED 보고는 원래대로 풀린 뒤 실패로 다시 멈춘다 — RESUMED 1건·FAILED 1건")
  void report_failedAfterUnresponsive_resumesThenFails() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot));
    suspendUnresponsive(issue);

    report(issue, bot, "FAILED", "실패했습니다", 200);

    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    assertThat(resumed(issue)).hasSize(1);
    assertThat(eventCount(issue, "NODE_FAILED")).isEqualTo(1);
  }

  @Test
  @DisplayName("보고로 재개하면 WorkflowNodeResumed 1건을 발행하고, 리스너가 멈출 때 보낸 반응 없음 알림을 읽음으로 정리한다(WP-2351)")
  void report_resume_publishesResumedAndResolvesNotice() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot));
    suspendUnresponsive(issue);
    assertThat(unreadUnresponsive(issue)).isPositive();

    report(issue, bot, "WORKING", "하는 중", 200);

    WorkflowNodeResumed resumed = oneResumed(issue);
    assertThat(resumed.nodeKey()).isEqualTo("work");
    runResolveListener(issue);
    assertThat(unreadUnresponsive(issue)).isZero();
    assertThat(
            dsl.fetchCount(
                NOTIFICATION,
                NOTIFICATION.ISSUE_ID.eq(issue).and(NOTIFICATION.TYPE.eq("WORKFLOW_UNRESPONSIVE"))))
        .isPositive();
  }

  @Test
  @DisplayName("이동으로 재개해도 WorkflowNodeResumed 1건을 발행한다")
  void move_resume_publishesResumed() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot));
    suspendUnresponsive(issue);

    agentMove(issue, bot, "ask", "질문입니다", runRevision(issue), "k1");

    oneResumed(issue);
    runResolveListener(issue);
    assertThat(unreadUnresponsive(issue)).isZero();
  }

  @Test
  @DisplayName("재개 뒤 정리가 돌기 전에 다시 멈춰 간 새 반응 없음 알림은 남긴다 — 재개 때 잡아 둔 알림만 정리한다(WP-2351 리뷰 후속)")
  void resumeThenSuspendAgain_beforeResolve_keepsNewNotice() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot));
    suspendUnresponsive(issue);
    int first = unreadUnresponsive(issue);
    assertThat(first).isPositive();

    Instant reportAt = Instant.now();
    report(issue, bot, "WORKING", "하는 중", 200);
    assertThat(runStatus(issue)).isEqualTo("RUNNING");
    // 비동기 정리가 돌기 전에 감시가 다시 멈춘다 — 새 「조치 필요」가 간다.
    runDue(reportAt.plus(Duration.ofMinutes(90)));
    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    int all = unreadUnresponsive(issue);
    assertThat(all).isGreaterThan(first);

    runResolveListener(issue);

    // 앞 멈춤의 알림만 읽음이 되고, 새 멈춤의 알림은 그대로 안 읽음이다.
    assertThat(unreadUnresponsive(issue)).isEqualTo(all - first);
  }

  @Test
  @DisplayName("차단 보고로 멈춘 실행은 이동이 409 라 재개 이벤트를 발행하지 않는다")
  void blockedSuspend_noResumedEvent() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot));
    report(issue, bot, "BLOCKED", "막힘", 200);
    int revision = runRevision(issue);

    assertThatThrownBy(() -> agentMove(issue, bot, "ask", "질문", revision, "k1"))
        .isInstanceOf(WorkflowException.class);

    assertThat(resumedEvents(issue)).isEmpty();
  }

  // ───────────────────────── 시험 도우미 ─────────────────────────

  /** 그 이슈로 발행된 WorkflowNodeResumed 이벤트. */
  private List<WorkflowNodeResumed> resumedEvents(long issue) {
    return events.stream(WorkflowNodeResumed.class).filter(e -> e.issueId() == issue).toList();
  }

  /** 그 이슈로 발행된 WorkflowNodeResumed 가 정확히 1건임을 확인하고 돌려준다. */
  private WorkflowNodeResumed oneResumed(long issue) {
    List<WorkflowNodeResumed> published = resumedEvents(issue);
    assertThat(published).hasSize(1);
    return published.getFirst();
  }

  /**
   * 재개 때 동기 리스너가 잡아 발행한 정리 요청(그 이슈 것 1건)을 정리 리스너 본문으로 직접 돌린다 — 시험 트랜잭션은 커밋되지 않아 AFTER_COMMIT 리스너가
   * 돌지 않고, 프록시로 부르면 @Async 라 다른 스레드에서 돌아 커밋 안 된 행이 안 보이므로 실제 객체를 부른다.
   */
  private void runResolveListener(long issue) {
    List<UnresponsiveNoticesResolve> requests =
        events.stream(UnresponsiveNoticesResolve.class).filter(e -> e.issueId() == issue).toList();
    assertThat(requests).hasSize(1);
    AopTestUtils.<NotificationDispatcher>getTargetObject(dispatcher)
        .onUnresponsiveNoticesResolve(requests.getFirst());
  }

  /** 그 이슈의 안 읽은 WORKFLOW_UNRESPONSIVE 알림 수. */
  private int unreadUnresponsive(long issue) {
    return dsl.fetchCount(
        NOTIFICATION,
        NOTIFICATION
            .ISSUE_ID
            .eq(issue)
            .and(NOTIFICATION.TYPE.eq("WORKFLOW_UNRESPONSIVE"))
            .and(NOTIFICATION.READ_AT.isNull()));
  }

  /**
   * 보고 서비스와 같은 순서(재개 다리 → 실행 규칙)로 다리를 직접 부른다 — 이동 전용 상태 보고가 거절될 때 그 전에 쓴 것이 되돌려지게 세이브포인트(NESTED)로
   * 감싼다(시험 트랜잭션 안이라).
   */
  private void reportViaBridge(long issue, long worker, String state) {
    TransactionTemplate tx = new TransactionTemplate(txManager);
    tx.setPropagationBehavior(TransactionDefinition.PROPAGATION_NESTED);
    tx.executeWithoutResult(
        st -> {
          bridge.resumeOnAgentReport(issue, worker, state);
          bridge.onAgentReport(issue, worker, state, "보고");
        });
  }

  private int eventCount(long issue, String type) {
    return dsl.fetchCount(
        dsl.selectFrom(WORKFLOW_RUN_EVENT)
            .where(
                WORKFLOW_RUN_EVENT.RUN_ID.in(
                    dsl.select(WORKFLOW_RUN.ID)
                        .from(WORKFLOW_RUN)
                        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))))
            .and(WORKFLOW_RUN_EVENT.TYPE.eq(type)));
  }

  /**
   * 감시가 반응 없음으로 멈추게 한다. WP-3035: 접속하지 않은 외부 AI 는 첫 방문에서 31분 PICKUP 이 아니라 오프라인 기준(2시간)에 멈추므로 2시간 뒤에
   * 돌린다(멈춘 까닭 OFFLINE).
   */
  private void suspendUnresponsive(long issue) {
    runDue(enteredAt(issue, "work").plus(Duration.ofHours(2)));
    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
  }

  private String currentNode(long issue) {
    return dsl.select(WORKFLOW_RUN.CURRENT_NODE)
        .from(WORKFLOW_RUN)
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .fetchSingle()
        .value1();
  }

  /** NODE_RESUMED 이벤트 payload. */
  private List<JsonNode> resumed(long issue) {
    return dsl.select(WORKFLOW_RUN_EVENT.PAYLOAD)
        .from(WORKFLOW_RUN_EVENT)
        .join(WORKFLOW_RUN)
        .on(WORKFLOW_RUN.ID.eq(WORKFLOW_RUN_EVENT.RUN_ID))
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .and(WORKFLOW_RUN_EVENT.TYPE.eq("NODE_RESUMED"))
        .orderBy(WORKFLOW_RUN_EVENT.ID)
        .fetch(r -> om.readTree(r.value1().data()));
  }

  private String agentKey(long worker) {
    return agentKeyService.issue(pm, worker, new IssueAgentKeyRequest("wf")).plaintextKey();
  }

  private int issueNumber(long issue) {
    return dsl.select(ISSUE.NUMBER).from(ISSUE).where(ISSUE.ID.eq(issue)).fetchSingle(ISSUE.NUMBER);
  }

  /** AI 키로 요청을 보내 응답 본문을 돌려준다(상태 단언은 status 가 null 이 아닐 때). */
  private JsonNode agentCall(MockHttpServletRequestBuilder req, long worker, Integer status) {
    req.contentType(MediaType.APPLICATION_JSON)
        .header("Authorization", "Bearer " + agentKey(worker))
        .header(AgentToolContext.HEADER, "claude-code");
    try {
      var response = mvc.perform(req).andReturn().getResponse();
      String text = response.getContentAsString(StandardCharsets.UTF_8);
      if (status != null) {
        assertThat(response.getStatus()).as("%s", text).isEqualTo(status);
      } else {
        assertThat(response.getStatus()).as("%s", text).isBetween(400, 499);
      }
      return text.isBlank() ? om.createObjectNode() : om.readTree(text);
    } catch (Exception e) {
      throw new IllegalStateException("AI 요청 실패", e);
    } finally {
      TenantContext.set(1L);
    }
  }

  private JsonNode report(long issue, long worker, String state, String note, int status) {
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("state", state);
    body.put("note", note);
    return agentCall(
        put(API + "/projects/" + key + "/issues/" + issueNumber(issue) + "/agent-work")
            .content(om.writeValueAsString(body)),
        worker,
        status);
  }

  /**
   * AI 로 이동 서비스를 직접 부른다 — AI 키 REST 는 issue:write 역할이 없어 막힌다. 실패는 세이브포인트(NESTED)로 감싸 던지기 전 쓴 것(풀림
   * 포함)이 되돌려지게 한다(시험 트랜잭션 안이라 서비스 트랜잭션이 그대로 합류하므로).
   */
  private void agentMove(
      long issue, long worker, String outcome, String comment, int revision, String idemKey) {
    TransactionTemplate tx = new TransactionTemplate(txManager);
    tx.setPropagationBehavior(TransactionDefinition.PROPAGATION_NESTED);
    tx.executeWithoutResult(
        st ->
            runService.move(
                issue,
                new MoveRequest("work", outcome, null, null, comment, revision, idemKey),
                worker));
  }

  /** bot 이 맡는 work(agent_task)와 질문 노드가 있는 정의. */
  private String agentYaml(long bot) {
    return agentYaml(List.of(bot));
  }

  /** bots 가 함께 맡는 work(agent_task)와 질문 노드가 있는 정의. */
  private String agentYaml(List<Long> bots) {
    String members = String.join(", ", bots.stream().map(b -> "\"" + username(b) + "\"").toList());
    return """
    schema: genia/workflow@1
    name: 재개
    roles:
      lead: { members: ["%s"] }
      bot: { members: [%s] }
    nodes:
      start: { type: start }
      route: { type: decision, default: work }
      work:
        type: agent_task
        role: bot
        instructions: 작업
        outcomes:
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
        .formatted(username(lead), members);
  }

  /** 시각을 고정하고 감시를 한 번 돌린다. */
  private int runDue(Instant now) {
    doReturn(now).when(issueClock).now();
    return unresponsiveService.runDue(now);
  }

  /** lead 담당 이슈에서 정의를 시작한다 — 시작 뒤에도 lead 가 이슈 담당 사람으로 남게 둔다. extra 는 시작 전에 함께 넣을 이슈 담당. */
  private long started(String yaml, long... extra) {
    long wf = publish(yaml);
    long issue = createIssue();
    TestFixtures.seedAssignees(dsl, pm, issue, lead);
    for (long e : extra) TestFixtures.seedAssignees(dsl, pm, issue, e);
    ok(
        post(API + "/issues/" + issue + "/workflow/start")
            .content(json("workflowId", wf, "dryRun", false)),
        pm);
    TestFixtures.seedAssignees(dsl, pm, issue, lead);
    return issue;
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

  /** 이슈의 그 작업자 진행 중 agent_work 상태(없으면 null). */
  private String agentWorkState(long issue, long worker) {
    return dsl.select(AGENT_WORK.STATE)
        .from(AGENT_WORK)
        .where(AGENT_WORK.ISSUE_ID.eq(issue))
        .and(AGENT_WORK.WORKER_ID.eq(worker))
        .and(AGENT_WORK.ENDED_AT.isNull())
        .fetchOne(AGENT_WORK.STATE);
  }

  private int runRevision(long issue) {
    return dsl.select(WORKFLOW_RUN.REVISION)
        .from(WORKFLOW_RUN)
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .fetchSingle()
        .value1();
  }
}
