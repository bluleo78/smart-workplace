package com.workplace.issue.workflow;

import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.NODE_RUN;
import static com.workplace.jooq.Tables.NOTIFICATION;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.WORKFLOW_RUN;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.doReturn;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;

import com.workplace.auth.dto.IssueAgentKeyRequest;
import com.workplace.auth.service.AgentApiKeyService;
import com.workplace.global.security.AgentToolContext;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.dto.UpdateStatusRequest;
import com.workplace.issue.outbound.WorkflowRunEvents.WorkflowNodeResumed;
import com.workplace.issue.outbound.WorkflowRunEvents.WorkflowRunEnded;
import com.workplace.issue.service.IssueClock;
import com.workplace.issue.workflow.service.WorkflowUnresponsiveService;
import com.workplace.jooq.tables.records.NodeRunRecord;
import com.workplace.notify.outbound.NotificationDispatcher;
import com.workplace.notify.outbound.UnresponsiveNoticesResolve;
import com.workplace.notify.service.NotificationService;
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
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * WP-2405 반응 없음 알림 정리 — 멈춘 실행을 사람이 조치(다시 시도·onError·옮기기)하면 멈춤 까닭과 상관없이 WorkflowNodeResumed 가, 조치
 * 취소·이슈 닫힘으로 실행이 끝나면 WorkflowRunEnded(CANCELED) 가 발행된다. 차단 멈춤 조치도 재개 이벤트를 낸다 — 정리는 반응 없음 알림만 하고
 * 멱등이라 다른 종류 알림은 그대로다. 알림 모듈의 동기 리스너가 그 트랜잭션 안에서 정리할 안 읽은 WORKFLOW_UNRESPONSIVE 알림 id 를 잡아
 * UnresponsiveNoticesResolve 로 발행하고(WP-2351 방식), 커밋 뒤 리스너가 그 알림만 읽음으로 바꾼다. 시험 트랜잭션은 커밋되지 않아 커밋 뒤
 * 리스너가 돌지 않으므로 발행된 정리 요청으로 그 리스너 본문을 직접 부른다.
 */
@Transactional
@RecordApplicationEvents
class WorkflowUnresponsiveRecoverResolveTest extends IntegrationTestBase {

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
  @Autowired ApplicationEvents events;
  @Autowired NotificationDispatcher dispatcher;
  @Autowired NotificationService notificationService;

  private long pm;
  private long lead;
  private String key;
  private long projectId;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    pm = human();
    lead = human();
    key = uniqueProjectKey("WC");
    projectId = projectService.create(pm, new CreateProjectRequest(key, "정리", "x", "TEAM")).id();
    TenantContext.set(1L);
    projectService.addMember(pm, key, new AddMemberRequest(lead, "MEMBER"));
  }

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  @Test
  @DisplayName("반응 없음 멈춤을 RETRY 하면 재개 이벤트 1건 → 리스너가 알림을 읽음 처리한다")
  void retry_afterUnresponsive_resolvesNotice() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot));
    suspendUnresponsive(issue);
    assertThat(unreadUnresponsive(issue)).isPositive();

    ok(recover(issue, "RETRY", null, null, runRevision(issue)), lead);

    oneResumed(issue);
    runResolveListener(issue);
    assertThat(unreadUnresponsive(issue)).isZero();
  }

  @Test
  @DisplayName("반응 없음 멈춤을 ON_ERROR 로 보내도 알림을 읽음 처리한다")
  void onError_afterUnresponsive_resolvesNotice() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYamlWithOnError(bot));
    suspendUnresponsive(issue);
    assertThat(unreadUnresponsive(issue)).isPositive();

    // onError 대상이 질문 경로 노드(work_ask)라 질문이 필요하다(WP-3098).
    ok(recover(issue, "ON_ERROR", null, "어느 쪽으로 할까요?", runRevision(issue)), lead);

    assertThat(oneResumed(issue).nodeKey()).isEqualTo("work_ask");
    runResolveListener(issue);
    assertThat(unreadUnresponsive(issue)).isZero();
  }

  @Test
  @DisplayName("관리자가 MOVE_TO 로 옮겨도 알림을 읽음 처리한다")
  void moveTo_afterUnresponsive_resolvesNotice() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot));
    suspendUnresponsive(issue);
    assertThat(unreadUnresponsive(issue)).isPositive();

    // 질문 경로 노드(work_ask)로 옮기려면 질문이 필요하다(WP-3084).
    ok(recover(issue, "MOVE_TO", "work_ask", "어느 쪽으로 할까요?", runRevision(issue)), pm);

    // 재개 이벤트의 노드는 떠난 노드(work)가 아니라 옮겨 간 노드다(WP-2405 리뷰 후속).
    assertThat(oneResumed(issue).nodeKey()).isEqualTo("work_ask");
    runResolveListener(issue);
    assertThat(unreadUnresponsive(issue)).isZero();
  }

  @Test
  @DisplayName("반응 없음 멈춤을 CANCEL 하면 실행 종료 이벤트 → 리스너가 알림을 읽음 처리한다")
  void cancel_afterUnresponsive_resolvesNotice() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot));
    suspendUnresponsive(issue);
    assertThat(unreadUnresponsive(issue)).isPositive();

    ok(recover(issue, "CANCEL", null, null, runRevision(issue)), lead);

    // 취소는 재개가 아니라 종료 이벤트가 정리한다.
    assertThat(resumedEvents(issue)).isEmpty();
    assertThat(oneEnded(issue).status()).isEqualTo("CANCELED");
    runResolveListener(issue);
    assertThat(unreadUnresponsive(issue)).isZero();
  }

  @Test
  @DisplayName("멈춘 채 이슈를 닫으면 실행 종료 이벤트 → 리스너가 알림을 읽음 처리한다")
  void issueClose_afterUnresponsive_resolvesNotice() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot));
    suspendUnresponsive(issue);
    assertThat(unreadUnresponsive(issue)).isPositive();

    ok(
        patch(API + "/projects/" + key + "/issues/" + issueNumber(issue) + "/status")
            .content(om.writeValueAsString(new UpdateStatusRequest("DONE", null, null))),
        pm);

    oneEnded(issue);
    runResolveListener(issue);
    assertThat(unreadUnresponsive(issue)).isZero();
  }

  @ParameterizedTest
  @ValueSource(strings = {"BLOCKED", "FAILED"})
  @DisplayName("차단·실패 보고로 멈춘 실행을 RETRY 하면 반응 없음 알림만 읽음 처리하고 다른 종류 알림은 안 읽음 그대로다")
  void blockedOrFailedSuspend_recover_keepsOtherNotifications(String state) {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot));
    report(issue, bot, state, "멈춤", 200);
    // 정리가 실제로 돌게 반응 없음 알림도 심는다 — 없으면 정리 요청이 나지 않아 다른 종류를 건드려도 이 테스트가 실패하지 못한다(WP-2405 리뷰 후속).
    notificationService.createWorkflowUnresponsiveAndFanOut(issue, null);
    notificationService.createWorkflowVisitLimitAndFanOut(issue, lead);
    assertThat(unreadUnresponsive(issue)).isPositive();
    int otherBefore = unreadOfType(issue, "WORKFLOW_VISIT_LIMIT");
    assertThat(otherBefore).isPositive();
    events.clear();

    ok(recover(issue, "RETRY", null, null, runRevision(issue)), lead);

    oneResumed(issue);
    runResolveListener(issue);
    assertThat(unreadUnresponsive(issue)).isZero();
    assertThat(unreadOfType(issue, "WORKFLOW_VISIT_LIMIT")).isEqualTo(otherBefore);
  }

  @Test
  @DisplayName("반응 없음 멈춤 뒤 같은 방문이 차단으로 다시 멈춰도 RETRY 가 남은 반응 없음 알림을 정리한다")
  void unresponsiveThenBlocked_retry_resolvesNotice() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot));
    suspendUnresponsive(issue);
    assertThat(unreadUnresponsive(issue)).isPositive();
    // 알림을 그대로 둔 채(리스너를 돌리지 않는다) 담당 AI 가 차단 보고로 같은 방문을 다시 멈춘다.
    report(issue, bot, "BLOCKED", "막힘", 200);
    assertThat(unreadUnresponsive(issue)).isPositive();
    events.clear();

    ok(recover(issue, "RETRY", null, null, runRevision(issue)), lead);

    runResolveListener(issue);
    assertThat(unreadUnresponsive(issue)).isZero();
  }

  @Test
  @DisplayName("실행 종료 정리는 반응 없음 알림만 읽음 처리하고 다른 종류 알림은 그대로 둔다")
  void runEnded_keepsOtherNotificationTypes() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot));
    suspendUnresponsive(issue);
    notificationService.createWorkflowVisitLimitAndFanOut(issue, lead);
    assertThat(unreadUnresponsive(issue)).isPositive();
    int visitLimitBefore = unreadOfType(issue, "WORKFLOW_VISIT_LIMIT");
    assertThat(visitLimitBefore).isPositive();

    events.clear();
    dispatcher.onWorkflowRunEnded(new WorkflowRunEnded(1L, 0L, issue, "CANCELED"));
    runResolveListener(issue);

    assertThat(unreadUnresponsive(issue)).isZero();
    assertThat(unreadOfType(issue, "WORKFLOW_VISIT_LIMIT")).isEqualTo(visitLimitBefore);
  }

  @Test
  @DisplayName("COMPLETED 로 끝난 실행은 정리를 건너뛴다 — 반응 없음 알림이 그대로다")
  void runEnded_completed_skipsCleanup() {
    long bot = agent("EXTERNAL");
    long issue = started(agentYaml(bot));
    suspendUnresponsive(issue);
    int before = unreadUnresponsive(issue);
    assertThat(before).isPositive();

    events.clear();
    dispatcher.onWorkflowRunEnded(new WorkflowRunEnded(1L, 0L, issue, "COMPLETED"));
    assertThat(resolveRequests(issue)).isEmpty();

    assertThat(unreadUnresponsive(issue)).isEqualTo(before);
  }

  // ───────────────────────── 시험 도우미 ─────────────────────────

  private MockHttpServletRequestBuilder recover(
      long issue, String action, String toNode, String comment, int revision) {
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("action", action);
    if (toNode != null) body.put("toNode", toNode);
    if (comment != null) body.put("comment", comment);
    body.put("expectedRevision", revision);
    return post(API + "/issues/" + issue + "/workflow/recover")
        .content(om.writeValueAsString(body));
  }

  /** 그 이슈로 발행된 WorkflowRunEnded 가 정확히 1건임을 확인하고 돌려준다. */
  private WorkflowRunEnded oneEnded(long issue) {
    List<WorkflowRunEnded> published =
        events.stream(WorkflowRunEnded.class).filter(e -> e.issueId() == issue).toList();
    assertThat(published).hasSize(1);
    return published.getFirst();
  }

  /** 그 이슈로 발행된 정리 요청(재개·취소 트랜잭션 안에서 동기 리스너가 잡은 알림 id). */
  private List<UnresponsiveNoticesResolve> resolveRequests(long issue) {
    return events.stream(UnresponsiveNoticesResolve.class)
        .filter(e -> e.issueId() == issue)
        .toList();
  }

  /** 그 이슈의 정리 요청이 정확히 1건임을 확인하고 커밋 뒤 정리 리스너 본문을 부른다. */
  private void runResolveListener(long issue) {
    List<UnresponsiveNoticesResolve> requests = resolveRequests(issue);
    assertThat(requests).hasSize(1);
    runResolve(requests.getFirst());
  }

  /**
   * 커밋 뒤 정리 리스너 본문을 직접 부른다 — 시험 트랜잭션은 커밋되지 않아 AFTER_COMMIT 리스너가 돌지 않고, 프록시로 부르면 @Async 라 다른 스레드에서
   * 돌아 커밋 안 된 행이 안 보이므로 실제 객체를 부른다.
   */
  private void runResolve(UnresponsiveNoticesResolve e) {
    AopTestUtils.<NotificationDispatcher>getTargetObject(dispatcher)
        .onUnresponsiveNoticesResolve(e);
  }

  /** 그 이슈의 안 읽은 반응 없음 알림 수. */
  private int unreadUnresponsive(long issue) {
    return unreadOfType(issue, "WORKFLOW_UNRESPONSIVE");
  }

  /** 그 이슈의 안 읽은 해당 종류 알림 수. */
  private int unreadOfType(long issue, String type) {
    return dsl.fetchCount(
        NOTIFICATION,
        NOTIFICATION
            .ISSUE_ID
            .eq(issue)
            .and(NOTIFICATION.TYPE.eq(type))
            .and(NOTIFICATION.READ_AT.isNull()));
  }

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
   * 감시가 반응 없음으로 멈추게 한다. WP-3035: 접속하지 않은 외부 AI 는 첫 방문에서 31분 PICKUP 이 아니라 오프라인 기준(2시간)에 멈추므로 2시간 뒤에
   * 돌린다(멈춘 까닭 OFFLINE).
   */
  private void suspendUnresponsive(long issue) {
    runDue(enteredAt(issue, "work").plus(Duration.ofHours(2)));
    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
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

  /** bot 이 맡는 work(agent_task)와 질문 노드가 있는 정의. */
  private String agentYaml(long bot) {
    return agentYaml(List.of(bot), "");
  }

  /** work 노드에 onError 를 더한 정의(앞에 줄바꿈·들여쓰기 4칸). */
  private String agentYamlWithOnError(long bot) {
    return agentYaml(List.of(bot), "\n    onError: { to: work_ask, assignTo: lead }");
  }

  /** bots 가 함께 맡는 work(+ workExtra)(agent_task)와 질문 노드가 있는 정의. */
  private String agentYaml(List<Long> bots, String workExtra) {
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
        instructions: 작업%s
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
        .formatted(username(lead), members, workExtra);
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

  private int runRevision(long issue) {
    return dsl.select(WORKFLOW_RUN.REVISION)
        .from(WORKFLOW_RUN)
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .fetchSingle()
        .value1();
  }
}
