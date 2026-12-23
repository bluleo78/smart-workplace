package com.workplace.issue.workflow;

import static com.workplace.jooq.Tables.AGENT_WORK;
import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_ASSIGNEE;
import static com.workplace.jooq.Tables.ISSUE_COMMENT;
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
import com.workplace.issue.outbound.WorkflowRunEvents.WorkflowAssigneesChanged;
import com.workplace.issue.outbound.WorkflowRunEvents.WorkflowNodeEntered;
import com.workplace.issue.outbound.WorkflowRunEvents.WorkflowNodeResumed;
import com.workplace.issue.outbound.WorkflowRunEvents.WorkflowNodeWakeEvent;
import com.workplace.notify.outbound.NotificationDispatcher;
import com.workplace.notify.outbound.UnresponsiveNoticesResolve;
import com.workplace.project.dto.AddMemberRequest;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.repository.ProjectMemberRepository;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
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
 * WP-2242 진행 중 노드의 담당 바꾸기 REST({@code POST /issues/{id}/workflow/reassign}).
 *
 * <p>관리자가 지금 노드(같은 node_run 방문)의 담당만 바꾸고 이슈 담당은 건드리지 않는다는 계약을 본다. 요청은 시험 트랜잭션에 합류하고 롤백되므로 커밋 뒤 소비자는
 * 돌지 않는다(깨우기는 기록된 {@link WorkflowNodeWakeEvent} 로 본다). 멈춤은 실제 작업 보고 REST 로 만든다.
 */
@RecordApplicationEvents
@Transactional
class WorkflowReassignApiTest extends IntegrationTestBase {

  private static final String API = "/api/v1";

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwt;
  @Autowired ProjectService projectService;
  @Autowired ProjectMemberRepository projectMemberRepository;
  @Autowired ApplicationEvents events;
  @Autowired AgentApiKeyService agentKeyService;
  @Autowired NotificationDispatcher dispatcher;

  /** 프로젝트 OWNER(관리자). */
  private long pm;

  /** 일반 구성원 — lead 역할·시작 담당. */
  private long lead;

  /** work 노드를 맡는 외부 AI 와 같은 역할의 다른 외부 AI, 역할 밖 외부 AI. */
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
    key = uniqueProjectKey("WS");
    projectId = projectService.create(pm, new CreateProjectRequest(key, "담당", "x", "TEAM")).id();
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
  @DisplayName(
      "RUNNING 노드 담당 바꾸기 — 같은 방문의 담당만 바뀌고 revision +1, 방문 수·이슈 담당 불변, 이벤트·댓글, 앞 AI CANCELED·새 AI SUBMITTED")
  void reassign_running_success() {
    long issue = startedIssue();
    int rev = runRevision(issue);
    int visitsBefore = nodeRunCount(issue);
    assertThat(activeStates(issue, bot)).containsExactly("SUBMITTED");
    events.clear();

    JsonNode v = ok(reassign(issue, "work", rev, List.of(bot2), "교대합니다"), pm);

    assertThat(runRevision(issue)).isEqualTo(rev + 1);
    assertThat(runStatus(issue)).isEqualTo("RUNNING");
    assertThat(nodeRunCount(issue)).isEqualTo(visitsBefore);
    Record visit = lastVisit(issue, "work");
    assertThat(visit.get(NODE_RUN.ASSIGNEE_IDS)).containsExactly(bot2);
    assertThat(visit.get(NODE_RUN.VISIT_NO)).isEqualTo(1);
    assertThat(visit.get(NODE_RUN.LEFT_AT)).isNull();
    assertThat(issueAssignees(issue)).containsExactly(bot);
    assertThat(v.get("revision").asInt()).isEqualTo(rev + 1);
    // 앞 AI 의 작업은 CANCELED, 새 AI 에는 SUBMITTED 를 열고 깨운다.
    assertThat(activeStates(issue, bot)).isEmpty();
    assertThat(allStates(issue, bot)).containsExactly("CANCELED");
    assertThat(activeStates(issue, bot2)).containsExactly("SUBMITTED");
    assertThat(wakes()).hasSize(1);
    assertThat(wakes().getFirst().agentIds()).containsExactly(bot2);
    assertThat(wakes().getFirst().actorId()).isEqualTo(pm);
    Record ev = lastEventOfType(issue, "NODE_ASSIGNEES_CHANGED");
    assertThat(ev.get(WORKFLOW_RUN_EVENT.ACTOR_ID)).isEqualTo(pm);
    assertThat(ev.get(WORKFLOW_RUN_EVENT.PAYLOAD).data()).contains("nodeRunId", "commentId");
    List<String> comments = commentBodies(issue);
    assertThat(comments).anyMatch(b -> b.contains("[담당 변경]") && b.contains("교대합니다"));
  }

  @Test
  @DisplayName("「담당 없음」으로 멈춘 실행은 담당 바꾸기가 곧바로 풀고 새 AI 를 깨운다 — RUNNING·NODE_RESUMED·멈춤 알림 읽음")
  void reassign_unassignedSuspended_resumesAndWakes() {
    long issue = startedIssue();
    seedAssignees(issue, lead);
    ok(
        put(API + "/projects/" + key + "/issues/" + issueNumber(issue) + "/assignees")
            .content(json("userIds", List.of(lead))),
        pm);
    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    assertThat(unreadUnresponsive(issue)).isPositive();
    int rev = runRevision(issue);
    events.clear();

    JsonNode v = ok(reassign(issue, "work", rev, List.of(bot2), null), pm);

    assertThat(v.get("status").asString()).isEqualTo("RUNNING");
    assertThat(runStatus(issue)).isEqualTo("RUNNING");
    assertThat(lastVisit(issue, "work").get(NODE_RUN.ASSIGNEE_IDS)).containsExactly(bot2);
    assertThat(lastVisit(issue, "work").get(NODE_RUN.STATUS)).isEqualTo("ACTIVE");
    assertThat(activeStates(issue, bot2)).containsExactly("SUBMITTED");
    assertThat(wakes()).hasSize(1);
    assertThat(lastEventOfType(issue, "NODE_RESUMED").get(WORKFLOW_RUN_EVENT.PAYLOAD).data())
        .contains("REASSIGN");
    // 시험 트랜잭션은 커밋되지 않아 정리 리스너가 안 도니, 재개 때 발행된 정리 요청을 직접 돌린다.
    assertThat(events.stream(WorkflowNodeResumed.class).toList()).hasSize(1);
    List<UnresponsiveNoticesResolve> requests =
        events.stream(UnresponsiveNoticesResolve.class).filter(e -> e.issueId() == issue).toList();
    assertThat(requests).hasSize(1);
    AopTestUtils.<NotificationDispatcher>getTargetObject(dispatcher)
        .onUnresponsiveNoticesResolve(requests.getFirst());
    assertThat(unreadUnresponsive(issue)).isZero();
  }

  @Test
  @DisplayName("다른 까닭(차단)으로 멈춘 실행은 담당 바꾸기 뒤에도 SUSPENDED 로 남고 새 AI 작업 행이 없다")
  void reassign_otherSuspendCause_staysSuspended() {
    long issue = startedIssue();
    reportOk(issue, bot, "BLOCKED", "막힘");
    int rev = runRevision(issue);
    events.clear();

    ok(reassign(issue, "work", rev, List.of(bot2), null), pm);

    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    assertThat(activeStates(issue, bot2)).isEmpty();
    assertThat(runEvents(issue)).doesNotContain("NODE_RESUMED");
    assertThat(events.stream(WorkflowNodeResumed.class).toList()).isEmpty();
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

  @Test
  @DisplayName("SUSPENDED(BLOCKED) 노드도 담당을 바꿀 수 있다 — 실행 상태는 그대로")
  void reassign_suspended_success() {
    long issue = startedIssue();
    reportOk(issue, bot, "BLOCKED", "막힘");
    int rev = runRevision(issue);
    events.clear();

    ok(reassign(issue, "work", rev, List.of(bot2), null), pm);

    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    assertThat(runRevision(issue)).isEqualTo(rev + 1);
    assertThat(lastVisit(issue, "work").get(NODE_RUN.ASSIGNEE_IDS)).containsExactly(bot2);
    // 멈춘 실행은 이동이 막혀 깨워도 헛돈다 — 새 AI 를 깨우지 않는다(관리자 조치(다시 시도)가 깨운다). 앞 AI 의 작업은 닫힌다.
    assertThat(activeStates(issue, bot2)).isEmpty();
    assertThat(events.stream(WorkflowNodeEntered.class).toList()).isEmpty();
    assertThat(wakes()).isEmpty();
    assertThat(activeStates(issue, bot)).isEmpty();
  }

  @Test
  @DisplayName("사람 노드(human_task) 담당 바꾸기 — 이슈 담당이 아닌 새 담당 사람에게 ASSIGNED 알림 이벤트가 나간다(WP-2242 리뷰)")
  void reassign_humanNode_notifiesNewAssignee() {
    long lead2 = human();
    TenantContext.set(1L);
    projectService.addMember(pm, key, new AddMemberRequest(lead2, "MEMBER"));
    long wf =
        publish(
            """
            schema: genia/workflow@1
            name: 사람
            roles:
              leads: { members: ["%s", "%s"] }
              bots: { members: ["%s"] }
            nodes:
              start: { type: start }
              work:
                type: agent_task
                role: bots
                instructions: 작업
                outcomes:
                  done: { to: check, assignTo: leads }
              check: { type: human_task, role: leads, outcomes: { ok: { to: end } } }
              end: { type: end }
            start:
              - { when: { assigneeRole: bots }, to: work }
            """
                .formatted(username(lead), username(lead2), username(bot)));
    long issue = issue(bot);
    ok(
        post(API + "/issues/" + issue + "/workflow/start")
            .content(json("workflowId", wf, "dryRun", false)),
        pm);
    Map<String, Object> mv = new LinkedHashMap<>();
    mv.put("fromNode", "work");
    mv.put("outcome", "done");
    mv.put("expectedRevision", runRevision(issue));
    mv.put("idempotencyKey", "k-h");
    mv.put("assigneeIds", List.of(lead));
    asAgent(
        post(API + "/issues/" + issue + "/workflow/move").content(om.writeValueAsString(mv)),
        bot,
        200);
    assertThat(lastVisit(issue, "check").get(NODE_RUN.ASSIGNEE_IDS)).containsExactly(lead);
    events.clear();

    ok(reassign(issue, "check", runRevision(issue), List.of(lead2), null), pm);

    assertThat(lastVisit(issue, "check").get(NODE_RUN.ASSIGNEE_IDS)).containsExactly(lead2);
    // 알림은 커밋 뒤 구독자(NotificationDispatcher)가 만든다 — 이 시험은 롤백이라 구독자가 돌지 않으므로 발행된 이벤트로 본다.
    // 받는 사람은 새로 들어온 담당(lead2)뿐이고, 앞 담당(lead)·바꾼 사람(pm)은 받지 않는다.
    List<WorkflowAssigneesChanged> notices = events.stream(WorkflowAssigneesChanged.class).toList();
    assertThat(notices).hasSize(1);
    assertThat(notices.getFirst().recipientIds()).containsExactly(lead2).doesNotContain(pm, lead);
    assertThat(notices.getFirst().issueId()).isEqualTo(issue);
    assertThat(notices.getFirst().actorId()).isEqualTo(pm);
  }

  @Test
  @DisplayName(
      "SUSPENDED 담당 바꾸기로 기존 담당을 둔 채 새 담당을 더한 뒤 이슈에서 기존 담당을 빼고 다시 시도하면 뺀 담당은 되살리지 않는다(WP-2242 3차 리뷰)")
  void reassign_suspended_retry_doesNotRestoreRemovedExisting() {
    long issue = startedIssue();
    reportOk(issue, bot, "BLOCKED", "막힘");
    // bot 은 그대로 두고 bot2 만 더한다 — 이벤트의 담당 전체가 아니라 새로 들어온 bot2 만 지켜야 한다.
    ok(reassign(issue, "work", runRevision(issue), List.of(bot, bot2), null), pm);
    dsl.deleteFrom(ISSUE_ASSIGNEE)
        .where(ISSUE_ASSIGNEE.ISSUE_ID.eq(issue).and(ISSUE_ASSIGNEE.USER_ID.eq(bot)))
        .execute();
    events.clear();

    Map<String, Object> body = new LinkedHashMap<>();
    body.put("action", "RETRY");
    body.put("expectedRevision", runRevision(issue));
    ok(
        post(API + "/issues/" + issue + "/workflow/recover").content(om.writeValueAsString(body)),
        pm);

    assertThat(lastVisit(issue, "work").get(NODE_RUN.ASSIGNEE_IDS)).containsExactly(bot2);
    assertThat(wakes()).hasSize(1);
    assertThat(wakes().getFirst().agentIds()).containsExactly(bot2);
    // 뺀 bot 은 다시 깨우지 않는다 — 멈추기 전 BLOCKED 행만 남고 새 SUBMITTED 행은 열리지 않는다.
    assertThat(activeStates(issue, bot)).doesNotContain("SUBMITTED");
  }

  @Test
  @DisplayName("SUSPENDED 노드 담당을 이슈 담당이 아닌 AI 로 바꾼 뒤 다시 시도하면 새 AI 가 이어 받아 깨어난다(WP-2242 리뷰)")
  void reassign_suspended_thenRetry_wakesNewAgent() {
    long issue = startedIssue();
    reportOk(issue, bot, "BLOCKED", "막힘");
    ok(reassign(issue, "work", runRevision(issue), List.of(bot2), null), pm);
    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    events.clear();

    Map<String, Object> body = new LinkedHashMap<>();
    body.put("action", "RETRY");
    body.put("expectedRevision", runRevision(issue));
    ok(
        post(API + "/issues/" + issue + "/workflow/recover").content(om.writeValueAsString(body)),
        pm);

    // bot2 는 이슈 담당이 아니어도 담당 바꾸기로 맡은 사람이라 필터에 빠지지 않고(422 아님) 새 방문 담당이 되어 깨어난다.
    assertThat(runStatus(issue)).isEqualTo("RUNNING");
    assertThat(lastVisit(issue, "work").get(NODE_RUN.ASSIGNEE_IDS)).containsExactly(bot2);
    assertThat(wakes()).hasSize(1);
    assertThat(wakes().getFirst().agentIds()).containsExactly(bot2);
    assertThat(activeStates(issue, bot2)).containsExactly("SUBMITTED");
  }

  @Test
  @DisplayName("view 의 reassignCandidates 는 게시 뒤 LIVE 담당 지정을 따르고, 더해진 사람으로 바꾸기가 성공한다(WP-2691)")
  void view_reassignCandidates_followsLiveAssignment() {
    // 게시본 역할에는 bot 만 있다 — bot2 는 게시 뒤 담당 지정으로 더한다.
    long wf = publish(yaml().replace(", \"" + username(bot2) + "\"", ""));
    long issue = issue(bot);
    ok(
        post(API + "/issues/" + issue + "/workflow/start")
            .content(json("workflowId", wf, "dryRun", false)),
        pm);
    JsonNode before = ok(get(API + "/issues/" + issue + "/workflow"), pm);
    assertThat(candidateIds(before)).containsExactly(bot);

    ok(
        put(API + "/workflows/" + wf + "/assignments")
            .content(json("kind", "ROLE", "key", "bots", "userIds", List.of(bot, bot2))),
        pm);

    JsonNode v = ok(get(API + "/issues/" + issue + "/workflow"), pm);
    assertThat(candidateIds(v)).containsExactlyInAnyOrder(bot, bot2);
    assertThat(v.get("currentNode").get("reassignCandidates").get(0).has("username")).isTrue();
    ok(reassign(issue, "work", v.get("revision").asInt(), List.of(bot2), null), pm);
  }

  @Test
  @DisplayName("실행이 없는 이슈의 view 는 currentNode 가 없어 후보도 없다(WP-2691)")
  void view_reassignCandidates_noRun() {
    long issue = issue(lead);
    JsonNode v = ok(get(API + "/issues/" + issue + "/workflow"), pm);
    assertThat(v.get("currentNode") == null || v.get("currentNode").isNull()).isTrue();
  }

  @Test
  @DisplayName("직접 지정 노드의 view 후보는 그 노드의 LIVE 직접 지정 구성원이고, 더해진 사람으로 바꾸기가 성공한다(WP-2697)")
  void view_reassignCandidates_directNode_WP2697() {
    long wf = publishDirect();
    long issue = startDirect(wf, bot);
    ok(
        put(API + "/workflows/" + wf + "/assignments")
            .content(json("kind", "NODE", "key", "solo", "userIds", List.of(bot, bot2))),
        pm);

    JsonNode v = ok(get(API + "/issues/" + issue + "/workflow"), pm);

    assertThat(v.get("currentNode").get("key").asString()).isEqualTo("solo");
    assertThat(candidateIds(v)).containsExactlyInAnyOrder(bot, bot2);
    ok(reassign(issue, "solo", v.get("revision").asInt(), List.of(bot2), null), pm);
  }

  @Test
  @DisplayName("직접 지정이 0명인 노드의 후보는 빈 목록이다 — 활성 구성원 전체로 새지 않는다(WP-2697)")
  void view_reassignCandidates_directNodeEmpty_WP2697() {
    long wf = publishDirect();
    long issue = startDirect(wf, bot);
    ok(
        put(API + "/workflows/" + wf + "/assignments")
            .content(json("kind", "NODE", "key", "solo", "userIds", List.of())),
        pm);

    JsonNode v = ok(get(API + "/issues/" + issue + "/workflow"), pm);

    assertThat(v.get("currentNode").get("key").asString()).isEqualTo("solo");
    assertThat(candidateIds(v)).isEmpty();
  }

  @Test
  @DisplayName("역할도 직접 지정도 없는 작업 노드의 후보는 빈 목록이다(WP-2697)")
  void view_reassignCandidates_noRoleNode_WP2697() {
    long wf = publishDirect();
    long issue = startDirect(wf, lead);

    JsonNode v = ok(get(API + "/issues/" + issue + "/workflow"), pm);

    assertThat(v.get("currentNode").get("key").asString()).isEqualTo("open");
    assertThat(candidateIds(v)).isEmpty();
  }

  @Test
  @DisplayName(
      "view 의 reassignScope — 역할 노드 ROLE·직접 지정 노드 DIRECT·역할도 지정도 없는 노드 ANY(후보 목록 없음)(WP-2698)")
  void view_reassignScope_kinds_WP2698() {
    long wf = publishDirect();
    JsonNode direct = ok(get(API + "/issues/" + startDirect(wf, bot) + "/workflow"), pm);
    assertThat(direct.get("currentNode").get("reassignScope").asString()).isEqualTo("DIRECT");

    JsonNode any = ok(get(API + "/issues/" + startDirect(wf, lead) + "/workflow"), pm);
    assertThat(any.get("currentNode").get("reassignScope").asString()).isEqualTo("ANY");
    assertThat(candidateIds(any)).isEmpty();

    // 시작 조건이 겹치지 않게 직접 지정 흐름을 끈 뒤 역할 노드 흐름을 시작한다.
    ok(patch(API + "/workflows/" + wf).content(json("enabled", false)), pm);
    JsonNode role = ok(get(API + "/issues/" + startedIssue() + "/workflow"), pm);
    assertThat(role.get("currentNode").get("reassignScope").asString()).isEqualTo("ROLE");
  }

  @Test
  @DisplayName("역할도 직접 지정도 없는 노드는 역할 밖 활성 구성원으로도 담당을 바꿀 수 있다(WP-2698)")
  void reassign_anyNode_toOtherActiveMember_WP2698() {
    long wf = publishDirect();
    long issue = startDirect(wf, lead);
    int rev = runRevision(issue);

    ok(reassign(issue, "open", rev, List.of(outsider), null), pm);

    JsonNode v = ok(get(API + "/issues/" + issue + "/workflow"), pm);
    assertThat(v.get("currentNode").get("assignees").get(0).get("id").asLong()).isEqualTo(outsider);
  }

  @Test
  @DisplayName("끝난 실행의 view 는 currentNode 가 없거나 reassignScope 가 null 이다(WP-2698)")
  void view_reassignScope_endedRun_null_WP2698() {
    long issue = startedIssue();
    asAgent(move(issue, runRevision(issue), "k-work"), bot, 200);
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("fromNode", "check");
    body.put("outcome", "ok");
    body.put("expectedRevision", runRevision(issue));
    body.put("idempotencyKey", "k-check");
    ok(
        post(API + "/issues/" + issue + "/workflow/move").content(om.writeValueAsString(body)),
        lead);

    JsonNode v = ok(get(API + "/issues/" + issue + "/workflow"), pm);
    JsonNode cur = v.get("currentNode");
    assertThat(cur == null || cur.isNull() || cur.get("reassignScope").isNull()).isTrue();
    // 실행 상세도 끝난 실행이면 칸은 있고 null 이다(WP-2698).
    JsonNode run = ok(get(API + "/workflow-runs/" + v.get("runId").asLong()), pm).get("run");
    assertThat(run.has("reassignScope")).isTrue();
    assertThat(run.get("reassignScope").isNull()).isTrue();
  }

  @Test
  @DisplayName("실행 상세 응답도 지금 노드의 담당 바꾸기 범위를 싣는다 — 이슈 view 와 같은 값(WP-2698)")
  void runDetail_reassignScope_matchesView_WP2698() {
    long wf = publishDirect();
    long anyIssue = startDirect(wf, lead);
    long directIssue = startDirect(wf, bot);

    JsonNode anyView = ok(get(API + "/issues/" + anyIssue + "/workflow"), pm);
    JsonNode anyRun =
        ok(get(API + "/workflow-runs/" + anyView.get("runId").asLong()), pm).get("run");
    assertThat(anyRun.get("reassignScope").asString()).isEqualTo("ANY");

    JsonNode directView = ok(get(API + "/issues/" + directIssue + "/workflow"), pm);
    JsonNode directRun =
        ok(get(API + "/workflow-runs/" + directView.get("runId").asLong()), pm).get("run");
    assertThat(directRun.get("reassignScope").asString()).isEqualTo("DIRECT");
  }

  /** 직접 지정 노드 solo(bots 담당이면 진입)와 역할·지정 없는 노드 open(lead 담당이면 진입)을 가진 yaml(WP-2697). */
  private String directYaml() {
    return """
    schema: genia/workflow@1
    name: 직접
    roles:
      lead: { members: ["%s"] }
      bots: { members: ["%s", "%s"] }
    nodes:
      start: { type: start }
      solo:
        type: agent_task
        assign: direct
        instructions: 직접 지정
        outcomes:
          next: { to: end }
      open:
        type: agent_task
        instructions: 아무나
        outcomes:
          next: { to: end }
      end: { type: end }
    start:
      - { when: { assigneeRole: bots }, to: solo }
      - { when: { assigneeRole: lead }, to: open }
    """
        .formatted(username(lead), username(bot), username(bot2));
  }

  /** directYaml 을 게시한다 — 게시는 직접 지정 노드의 지정 없음을 막으므로 임시로 bot 을 지정해 두고 켠다(WP-2697). */
  private long publishDirect() {
    JsonNode created =
        expect(
            post(API + "/projects/" + projectId + "/workflows")
                .content(json("name", "흐름 " + UUID.randomUUID(), "yaml", directYaml())),
            pm,
            201);
    long id = created.get("id").asLong();
    ok(
        put(API + "/workflows/" + id + "/assignments")
            .content(json("kind", "NODE", "key", "solo", "userIds", List.of(bot))),
        pm);
    expect(post(API + "/workflows/" + id + "/publish"), pm, 200);
    ok(patch(API + "/workflows/" + id).content(json("enabled", true)), pm);
    return id;
  }

  /** assignee 담당 이슈로 실행을 시작한다. */
  private long startDirect(long wf, long assignee) {
    long issue = issue(assignee);
    ok(
        post(API + "/issues/" + issue + "/workflow/start")
            .content(json("workflowId", wf, "dryRun", false)),
        pm);
    return issue;
  }

  private static List<Long> candidateIds(JsonNode view) {
    List<Long> out = new ArrayList<>();
    view.get("currentNode").get("reassignCandidates").forEach(u -> out.add(u.get("id").asLong()));
    return out;
  }

  @Test
  @DisplayName("같은 담당으로 바꾸기는 422 WORKFLOW_ASSIGNEE_UNCHANGED, 빈 목록은 422")
  void reassign_unchangedOrEmpty_422() {
    long issue = startedIssue();
    int rev = runRevision(issue);

    JsonNode same = expect(reassign(issue, "work", rev, List.of(bot), null), pm, 422);
    assertThat(code(same)).isEqualTo("WORKFLOW_ASSIGNEE_UNCHANGED");
    JsonNode empty = expect(reassign(issue, "work", rev, List.of(), null), pm, 422);
    assertThat(code(empty)).isEqualTo("WORKFLOW_ASSIGNEE_REQUIRED");
    assertThat(runRevision(issue)).isEqualTo(rev);
  }

  @Test
  @DisplayName("역할 밖 사용자는 422 WORKFLOW_ASSIGNEE_NOT_IN_ROLE")
  void reassign_outsider_422() {
    long issue = startedIssue();
    JsonNode b =
        expect(reassign(issue, "work", runRevision(issue), List.of(outsider), null), pm, 422);
    assertThat(code(b)).isEqualTo("WORKFLOW_ASSIGNEE_NOT_IN_ROLE");
    assertThat(lastVisit(issue, "work").get(NODE_RUN.ASSIGNEE_IDS)).containsExactly(bot);
  }

  @Test
  @DisplayName("낡은 revision·지금 노드가 아닌 nodeKey 는 409 STALE")
  void reassign_stale_409() {
    long issue = startedIssue();
    int rev = runRevision(issue);

    assertThat(code(expect(reassign(issue, "work", rev + 5, List.of(bot2), null), pm, 409)))
        .isEqualTo("WORKFLOW_STALE");
    assertThat(code(expect(reassign(issue, "check", rev, List.of(bot2), null), pm, 409)))
        .isEqualTo("WORKFLOW_STALE");
  }

  @Test
  @DisplayName("관리자가 아니면 403 WORKFLOW_NOT_MANAGER")
  void reassign_notManager_403() {
    long issue = startedIssue();
    JsonNode b =
        expect(reassign(issue, "work", runRevision(issue), List.of(bot2), null), lead, 403);
    assertThat(code(b)).isEqualTo("WORKFLOW_NOT_MANAGER");
  }

  @Test
  @DisplayName("활성 실행이 없으면 409 WORKFLOW_NOT_ACTIVE")
  void reassign_noRun_409() {
    long issue = issue(lead);
    JsonNode b = expect(reassign(issue, "work", 0, List.of(bot2), null), pm, 409);
    assertThat(code(b)).isEqualTo("WORKFLOW_NOT_ACTIVE");
  }

  @Test
  @DisplayName("이슈 담당이 아닌 새 담당이 결과 이동을 할 수 있고, 앞 담당은 할 수 없다")
  void newAssignee_canMove_oldCannot() {
    long issue = startedIssue();
    ok(reassign(issue, "work", runRevision(issue), List.of(bot2), null), pm);
    int rev = runRevision(issue);

    JsonNode denied = asAgent(move(issue, rev, "k-old"), bot, 403);
    assertThat(code(denied)).isEqualTo("WORKFLOW_NOT_ASSIGNEE");
    asAgent(move(issue, rev, "k-new"), bot2, 200);

    assertThat(lastVisit(issue, "work").get(NODE_RUN.STATUS)).isEqualTo("COMPLETED");
    assertThat(issueAssignees(issue)).doesNotContain(bot2);
  }

  // ───────────────────────── 준비·도구 ─────────────────────────

  private String yaml() {
    return """
    schema: genia/workflow@1
    name: 담당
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
    long issue = issue(bot);
    ok(
        post(API + "/issues/" + issue + "/workflow/start")
            .content(json("workflowId", wf, "dryRun", false)),
        pm);
    return issue;
  }

  private MockHttpServletRequestBuilder reassign(
      long issue, String nodeKey, int revision, List<Long> ids, String comment) {
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("nodeKey", nodeKey);
    body.put("expectedRevision", revision);
    body.put("assigneeIds", ids);
    if (comment != null) body.put("comment", comment);
    return post(API + "/issues/" + issue + "/workflow/reassign")
        .content(om.writeValueAsString(body));
  }

  /** work 의 done 결과로 넘기는 이동 요청. */
  private MockHttpServletRequestBuilder move(long issue, int revision, String idemKey) {
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("fromNode", "work");
    body.put("outcome", "done");
    body.put("expectedRevision", revision);
    body.put("idempotencyKey", idemKey);
    return post(API + "/issues/" + issue + "/workflow/move").content(om.writeValueAsString(body));
  }

  /** AI 의 ak_ 키와 수행 도구 헤더로 요청을 보내 status 를 기대한다 — JWT 를 붙이는 {@link #expect} 와 달리 AI 본인의 키로 보낸다. */
  private JsonNode asAgent(MockHttpServletRequestBuilder req, long worker, int status) {
    req.contentType(MediaType.APPLICATION_JSON)
        .header(
            "Authorization",
            "Bearer "
                + agentKeyService.issue(pm, worker, new IssueAgentKeyRequest("wf")).plaintextKey())
        .header(AgentToolContext.HEADER, "claude-code");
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

  private int nodeRunCount(long issue) {
    return dsl.fetchCount(
        dsl.selectFrom(NODE_RUN)
            .where(
                NODE_RUN.RUN_ID.in(
                    dsl.select(WORKFLOW_RUN.ID)
                        .from(WORKFLOW_RUN)
                        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue)))));
  }

  /** 그 노드의 가장 최근 방문 행. */
  private Record lastVisit(long issue, String nodeKey) {
    List<Record> all = nodeRuns(issue, nodeKey);
    return all.get(all.size() - 1);
  }

  /** 프로젝트 구성원 AI(외부 실행). */
  private long agent() {
    long id = withMembership(TestFixtures.createAgentNoToken(dsl));
    TestFixtures.grantRole(dsl, id, "AGENT");
    dsl.update(USER).set(USER.AGENT_RUNTIME, "EXTERNAL").where(USER.ID.eq(id)).execute();
    projectMemberRepository.insert(projectId, id, "MEMBER");
    return id;
  }

  /** 지금 이슈 담당 id. */
  private List<Long> issueAssignees(long issue) {
    return dsl.select(ISSUE_ASSIGNEE.USER_ID)
        .from(ISSUE_ASSIGNEE)
        .where(ISSUE_ASSIGNEE.ISSUE_ID.eq(issue))
        .fetch(ISSUE_ASSIGNEE.USER_ID);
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

  /** 이 프로젝트에 게시하고 켠 정의 id. */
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

  /** 관리자가 담당을 넣어 만든 이슈 id. */
  private long issue(long... assignees) {
    List<Long> ids = new ArrayList<>();
    for (long a : assignees) {
      ids.add(a);
    }
    JsonNode body =
        expect(
            post(API + "/projects/" + key + "/issues")
                .content(json("title", "이슈", "assigneeIds", List.of())),
            pm,
            200);
    long id = body.get("id").asLong();
    seedAssignees(id, assignees);
    return id;
  }

  /**
   * 시험 준비 — 담당을 이슈 생성·담당 교체 API 가 아니라 행으로 바로 넣는다. WP-2120 이후 API 로 시작 조건에 맞는 담당을 넣으면 실행이 자동으로 시작돼,
   * 「담당만 있고 아직 시작 전」 이슈를 시험이 직접 시작(start)하는 이 시험의 흐름과 부딪히기 때문이다.
   */
  private void seedAssignees(long issue, long... users) {
    com.workplace.support.TestFixtures.seedAssignees(dsl, pm, issue, users);
  }

  /** 실제 보고 REST(PUT agent-work) — 그 AI 의 ak_ 키와 수행 도구 헤더로 보낸다. 200 을 기대한다. */
  private void reportOk(long issue, long worker, String state, String note) {
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("state", state);
    body.put("note", note);
    var req =
        put(API + "/projects/" + key + "/issues/" + issueNumber(issue) + "/agent-work")
            .contentType(MediaType.APPLICATION_JSON)
            .content(om.writeValueAsString(body))
            .header(
                "Authorization",
                "Bearer "
                    + agentKeyService
                        .issue(pm, worker, new IssueAgentKeyRequest("wf"))
                        .plaintextKey())
            .header(AgentToolContext.HEADER, "claude-code");
    try {
      var response = mvc.perform(req).andReturn().getResponse();
      String text = response.getContentAsString(StandardCharsets.UTF_8);
      assertThat(response.getStatus()).as("%s", text).isEqualTo(200);
    } catch (Exception e) {
      throw new IllegalStateException("보고 실패", e);
    } finally {
      TenantContext.set(1L);
    }
  }

  private int issueNumber(long issue) {
    return dsl.select(ISSUE.NUMBER).from(ISSUE).where(ISSUE.ID.eq(issue)).fetchSingle(ISSUE.NUMBER);
  }

  /** 워크플로우 노드 깨우기 이벤트. */
  private List<WorkflowNodeWakeEvent> wakes() {
    return events.stream(WorkflowNodeWakeEvent.class).toList();
  }

  /** 그 작업자의 진행 중 agent_work 상태. */
  private List<String> activeStates(long issue, long worker) {
    return dsl.select(AGENT_WORK.STATE)
        .from(AGENT_WORK)
        .where(AGENT_WORK.ISSUE_ID.eq(issue))
        .and(AGENT_WORK.WORKER_ID.eq(worker))
        .and(AGENT_WORK.ENDED_AT.isNull())
        .fetch(AGENT_WORK.STATE);
  }

  /** 그 작업자의 모든 agent_work 상태(id 순). */
  private List<String> allStates(long issue, long worker) {
    return dsl.select(AGENT_WORK.STATE)
        .from(AGENT_WORK)
        .where(AGENT_WORK.ISSUE_ID.eq(issue))
        .and(AGENT_WORK.WORKER_ID.eq(worker))
        .orderBy(AGENT_WORK.ID)
        .fetch(AGENT_WORK.STATE);
  }

  /** 그 작업자의 진행 중 agent_work note(없으면 null). */
  private String activeNote(long issue, long worker) {
    return dsl.select(AGENT_WORK.NOTE)
        .from(AGENT_WORK)
        .where(AGENT_WORK.ISSUE_ID.eq(issue))
        .and(AGENT_WORK.WORKER_ID.eq(worker))
        .and(AGENT_WORK.ENDED_AT.isNull())
        .fetchSingle(AGENT_WORK.NOTE);
  }

  private long activeRowId(long issue, long worker) {
    return dsl.select(AGENT_WORK.ID)
        .from(AGENT_WORK)
        .where(AGENT_WORK.ISSUE_ID.eq(issue))
        .and(AGENT_WORK.WORKER_ID.eq(worker))
        .and(AGENT_WORK.ENDED_AT.isNull())
        .fetchSingle(AGENT_WORK.ID);
  }

  /** 그 노드의 방문 행(들어간 순서). */
  private List<Record> nodeRuns(long issue, String nodeKey) {
    return dsl
        .select(
            NODE_RUN.STATUS,
            NODE_RUN.ERROR,
            NODE_RUN.LEFT_AT,
            NODE_RUN.VISIT_NO,
            NODE_RUN.WAITING_REASON,
            NODE_RUN.ASSIGNEE_IDS)
        .from(NODE_RUN)
        .join(WORKFLOW_RUN)
        .on(WORKFLOW_RUN.ID.eq(NODE_RUN.RUN_ID))
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .and(NODE_RUN.NODE_KEY.eq(nodeKey))
        .orderBy(NODE_RUN.ID)
        .fetch()
        .stream()
        .map(r -> (Record) r)
        .toList();
  }

  private String runStatus(long issue) {
    return dsl.select(WORKFLOW_RUN.STATUS)
        .from(WORKFLOW_RUN)
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .fetchSingle(WORKFLOW_RUN.STATUS);
  }

  private int runRevision(long issue) {
    return dsl.select(WORKFLOW_RUN.REVISION)
        .from(WORKFLOW_RUN)
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .fetchSingle(WORKFLOW_RUN.REVISION);
  }

  /** 실행 이벤트 type(일어난 순서). */
  private List<String> runEvents(long issue) {
    return dsl.select(WORKFLOW_RUN_EVENT.TYPE)
        .from(WORKFLOW_RUN_EVENT)
        .join(WORKFLOW_RUN)
        .on(WORKFLOW_RUN.ID.eq(WORKFLOW_RUN_EVENT.RUN_ID))
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .orderBy(WORKFLOW_RUN_EVENT.ID)
        .fetch(WORKFLOW_RUN_EVENT.TYPE);
  }

  /** 가장 최근 실행 이벤트. */
  private Record lastEvent(long issue) {
    return dsl.select(
            WORKFLOW_RUN_EVENT.TYPE, WORKFLOW_RUN_EVENT.ACTOR_ID, WORKFLOW_RUN_EVENT.PAYLOAD)
        .from(WORKFLOW_RUN_EVENT)
        .join(WORKFLOW_RUN)
        .on(WORKFLOW_RUN.ID.eq(WORKFLOW_RUN_EVENT.RUN_ID))
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .orderBy(WORKFLOW_RUN_EVENT.ID.desc())
        .limit(1)
        .fetchSingle();
  }

  /** 그 type 의 가장 최근 실행 이벤트. */
  private Record lastEventOfType(long issue, String type) {
    return dsl.select(
            WORKFLOW_RUN_EVENT.TYPE, WORKFLOW_RUN_EVENT.ACTOR_ID, WORKFLOW_RUN_EVENT.PAYLOAD)
        .from(WORKFLOW_RUN_EVENT)
        .join(WORKFLOW_RUN)
        .on(WORKFLOW_RUN.ID.eq(WORKFLOW_RUN_EVENT.RUN_ID))
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .and(WORKFLOW_RUN_EVENT.TYPE.eq(type))
        .orderBy(WORKFLOW_RUN_EVENT.ID.desc())
        .limit(1)
        .fetchSingle();
  }

  /** 이슈 댓글 본문. */
  private List<String> commentBodies(long issue) {
    return dsl.select(ISSUE_COMMENT.BODY)
        .from(ISSUE_COMMENT)
        .where(ISSUE_COMMENT.ISSUE_ID.eq(issue))
        .fetch(ISSUE_COMMENT.BODY);
  }

  private static String code(JsonNode body) {
    return body.get("errors").get("code").asString();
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
