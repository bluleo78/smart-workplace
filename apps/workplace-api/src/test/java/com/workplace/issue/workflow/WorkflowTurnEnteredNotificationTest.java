package com.workplace.issue.workflow;

import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.NOTIFICATION;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.WORKFLOW_RUN;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;

import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.outbound.WorkflowRunEvents.WorkflowNodeEntered;
import com.workplace.notify.outbound.NotificationDispatcher;
import com.workplace.notify.service.NotificationService;
import com.workplace.project.dto.AddMemberRequest;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.repository.ProjectMemberRepository;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.jooq.DSLContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.context.event.ApplicationEvents;
import org.springframework.test.context.event.RecordApplicationEvents;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * WP-2267 사람 노드 진입 알림 — 워크플로우가 사람 노드(human_task)에 들어오면 그 노드 담당 사람에게 WORKFLOW_TURN 을 한 번 보낸다. 이번 담당
 * 변경으로 이미 ASSIGNED 를 받은 사람·AI·agent_task 는 받지 않고, 질문 글(의견)을 올린 ask 이동으로 들어온 진입만 건너뛴다(AI_QUESTION 이
 * 알린다). 행위자는 그 노드로 곧장 옮긴 때만 빠지고, 자동 노드(decision)를 지나 들어온 노드는 담당이 행위자여도 받는다.
 *
 * <p>요청은 시험 트랜잭션에 합류하고 롤백돼 커밋 뒤 비동기 리스너는 돌지 않는다. 그래서 기록된 {@link WorkflowNodeEntered} 를 이 스레드에서 새로
 * 만든 dispatcher 에 직접 넘겨 소비자 경로(리스너 판정 → 서비스 → 알림 행)를 그대로 태운다(WorkflowAgentWorkTest 와 같은 방식).
 */
@RecordApplicationEvents
@Transactional
class WorkflowTurnEnteredNotificationTest extends IntegrationTestBase {

  private static final String API = "/api/v1";

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwt;
  @Autowired ProjectService projectService;
  @Autowired ProjectMemberRepository projectMemberRepository;
  @Autowired ApplicationEvents events;
  @Autowired NotificationService notificationService;

  private long pm;
  private long lead;
  private long rev;
  private String key;
  private long projectId;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    pm = human();
    lead = human();
    rev = human();
    key = uniqueProjectKey("WT");
    projectId = projectService.create(pm, new CreateProjectRequest(key, "차례", "x", "TEAM")).id();
    TenantContext.set(1L);
    projectService.addMember(pm, key, new AddMemberRequest(lead, "MEMBER"));
    projectService.addMember(pm, key, new AddMemberRequest(rev, "MEMBER"));
  }

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  @Test
  @DisplayName("사람 노드로 들어가면(행위자는 다른 사람) 그 노드 담당 사람이 WORKFLOW_TURN 한 건을 받는다")
  void enterHumanNode_notifiesHumanAssignees() {
    long bot = agent();
    long issue = startedIssue(bot);
    events.clear();

    // work → check — lead 는 이미 이슈 담당이라 lead 는 이번 이동으로 새로 담당이 된 사람이 아니다.
    ok(move(issue, "work", "done", 0, "k1"), pm);

    assertThat(entered().getFirst().nodeKey()).isEqualTo("check");
    dispatchEntered();

    assertThat(turnRecipients(issue)).containsExactly(lead);
  }

  @Test
  @DisplayName("이번 이동으로 새로 담당이 된 사람(ASSIGNED 를 받음)은 WORKFLOW_TURN 을 또 받지 않는다")
  void alreadyAssignedNotified_notDoubled() {
    long bot = agent();
    long issue = startedIssue(bot);
    events.clear();

    ok(move(issue, "work", "handoff", 0, "k1"), pm);

    WorkflowNodeEntered entered = entered().getFirst();
    assertThat(entered.nodeKey()).isEqualTo("review");
    assertThat(entered.alreadyNotifiedIds()).contains(rev);
    dispatchEntered();
    assertThat(turnRecipients(issue)).isEmpty();
  }

  @Test
  @DisplayName("담당 본인이 옮겨 들어가면 알리지 않는다(행위자 제외)")
  void actorIsAssignee_notNotified() {
    long bot = agent();
    long issue = startedIssue(bot);
    ok(move(issue, "work", "done", 0, "k1"), pm);
    events.clear();

    ok(move(issue, "check", "next", currentRevision(issue), "k2"), lead);

    assertThat(entered().getFirst().actorId()).isEqualTo(lead);
    assertThat(entered().getFirst().actorMoved()).isTrue();
    dispatchEntered();
    assertThat(turnRecipients(issue)).isEmpty();
  }

  @Test
  @DisplayName("담당 본인이 옮겼어도 자동 노드(decision)를 지나 들어간 사람 노드면 그 담당에게 차례를 알린다(WP-2267 리뷰 후속)")
  void actorIsAssignee_enteredViaAutoNode_notified() {
    long bot = agent();
    long issue = startedIssue(bot);
    ok(move(issue, "work", "done", 0, "k1"), pm);
    events.clear();

    // check → gate(decision, 자동 통과) → check2 — lead 가 옮겼지만 check2 는 lead 가 고른 노드가 아니다.
    ok(move(issue, "check", "viaGate", currentRevision(issue), "k2"), lead);

    WorkflowNodeEntered entered = entered().getFirst();
    assertThat(entered.nodeKey()).isEqualTo("check2");
    assertThat(entered.actorId()).isEqualTo(lead);
    assertThat(entered.actorMoved()).isFalse();
    dispatchEntered();
    assertThat(turnRecipients(issue)).containsExactly(lead);
  }

  @Test
  @DisplayName("의견을 달아 ask 로 질문 대기 노드에 들어가면 AI_QUESTION 이 가므로 WORKFLOW_TURN 을 보내지 않는다")
  void questionWaitNode_askWithComment_notNotified() {
    long bot = agent();
    long issue = startedIssue(bot);
    events.clear();

    ok(moveWithComment(issue, "work", "ask", 0, "k1", "이건 어떻게 하나요?"), pm);

    WorkflowNodeEntered entered = entered().getFirst();
    assertThat(entered.nodeKey()).isEqualTo("work_ask");
    assertThat(entered.turnNotice()).isFalse();
    dispatchEntered();
    assertThat(turnRecipients(issue)).isEmpty();
  }

  @Test
  @DisplayName("의견 없이 ask 로 이동하면 422 WORKFLOW_COMMENT_REQUIRED — 실행은 그대로이고 진입 이벤트·알림도 없다(WP-3073)")
  void questionWaitNode_askWithoutComment_rejected() {
    long bot = agent();
    long issue = startedIssue(bot);
    events.clear();

    JsonNode err = expect(move(issue, "work", "ask", 0, "k1"), pm, 422);

    assertThat(err.toString()).contains("WORKFLOW_COMMENT_REQUIRED");
    assertThat(currentRevision(issue)).isZero();
    assertThat(entered()).isEmpty();
    dispatchEntered();
    assertThat(turnRecipients(issue)).isEmpty();
  }

  @Test
  @DisplayName("질문 이동이 아닌 경로(사람 노드의 결과)로 질문 대기 노드에 들어가면 AI_QUESTION 이 없으므로 WORKFLOW_TURN 을 보낸다")
  void questionWaitNode_enteredByNonAskMove_notified() {
    long bot = agent();
    long issue = startedIssue(bot);
    ok(move(issue, "work", "done", 0, "k1"), pm);
    events.clear();

    ok(move(issue, "check", "toAsk", currentRevision(issue), "k2"), pm);

    WorkflowNodeEntered entered = entered().getFirst();
    assertThat(entered.nodeKey()).isEqualTo("work_ask");
    assertThat(entered.turnNotice()).isTrue();
    dispatchEntered();
    assertThat(turnRecipients(issue)).containsExactly(lead);
  }

  @Test
  @DisplayName("agent_task 에 들어가면 WORKFLOW_TURN 을 보내지 않는다")
  void agentNode_notNotified() {
    long bot = agent();
    long issue = issue(lead);
    events.clear();

    ok(post(API + "/issues/" + issue + "/workflow/start").content(startBody(publish(bot))), pm);

    assertThat(entered()).extracting(WorkflowNodeEntered::nodeType).containsExactly("agent_task");
    dispatchEntered();
    assertThat(turnRecipients(issue)).isEmpty();
  }

  @Test
  @DisplayName("같은 사람 노드에 되돌려 두 번째로 들어가면 다시 알린다(누적 2건)")
  void reenterHumanNode_notifiesAgain() {
    long bot = agent();
    long issue = startedIssue(bot);
    events.clear();
    ok(move(issue, "work", "done", 0, "k1"), pm);
    dispatchEntered();
    assertThat(turnRecipients(issue)).containsExactly(lead);

    // check → work → check 로 되돌려 두 번째 진입.
    ok(move(issue, "check", "back", currentRevision(issue), "k2"), pm);
    events.clear();
    ok(move(issue, "work", "done", currentRevision(issue), "k3"), pm);
    dispatchEntered();

    assertThat(turnRecipients(issue)).containsExactly(lead, lead);
  }

  @Test
  @DisplayName("담당이 빈 사람 노드 이벤트를 소비해도 알림이 없고 예외도 없다")
  void emptyHumanNode_noNotification() {
    long bot = agent();
    long issue = startedIssue(bot);

    new NotificationDispatcher(notificationService)
        .onWorkflowNodeEntered(
            new WorkflowNodeEntered(
                1L, 1L, issue, "check", "human_task", List.of(), pm, Set.of(), true, true, null));

    assertThat(turnRecipients(issue)).isEmpty();
  }

  @Test
  @DisplayName("시작 규칙이 곧장 사람 노드에 닿으면 새로 담당이 된 사람은 ASSIGNED 만, 이미 담당이던 사람은 WORKFLOW_TURN 을 받는다")
  void startLandsOnHumanNode_onlyAlreadyAssignedGetsTurn() {
    long bot = agent();
    publish(bot, startOnHumanYaml());
    // rev 는 시험 데이터로 먼저 담당에 넣어(시작 판정을 거치지 않음) 두고, 담당 교체로 lead 가 새로 붙어 시작이 일어난다. 두 사람 다 lead 역할
    // 구성원이다.
    long issue = issue(rev);
    events.clear();

    ok(
        put(API + "/projects/" + key + "/issues/" + issueNumber(issue) + "/assignees")
            .content(json("userIds", List.of(rev, lead))),
        pm);

    WorkflowNodeEntered entered = entered().getFirst();
    assertThat(entered.nodeKey()).isEqualTo("check");
    assertThat(entered.alreadyNotifiedIds()).contains(lead).doesNotContain(rev);
    dispatchEntered();

    // lead: 새 담당이라 ASSIGNED 만(ASSIGNED 는 별도 리스너라 여기선 제외 목록으로 확인). rev: 이미 담당이라 WORKFLOW_TURN.
    assertThat(turnRecipients(issue)).containsExactly(rev);
  }

  // ───────────────────────── 도우미 ─────────────────────────

  /**
   * lead 가 담당이면 decision 을 지나 bot 이 맡는 work 에 머무는 정의. work 의 결과: done(check 로, lead 지정), keep(check
   * 로, 담당 유지), ask(질문 대기 work_ask). check(사람)의 결과: next(check2, 담당 유지), back(work, 담당 유지),
   * viaGate(자동 노드 gate 를 지나 check2).
   */
  private String yaml(long bot) {
    return """
    schema: genia/workflow@1
    name: 차례
    roles:
      lead: { members: ["%s"] }
      bot: { members: ["%s"] }
      rev: { members: ["%s"] }
    nodes:
      start: { type: start }
      route: { type: decision, default: work }
      work:
        type: agent_task
        role: bot
        instructions: 작업
        outcomes:
          done: { to: check, assignTo: lead }
          handoff: { to: review, assignTo: rev }
          ask: { to: work_ask, assignTo: lead, requireComment: false }
      work_ask:
        type: human_task
        role: lead
        returnTo: work
        outcomes:
          answered: { to: work, assignTo: keep }
      check:
        type: human_task
        role: lead
        outcomes:
          next: { to: check2, assignTo: lead }
          back: { to: work, assignTo: bot }
          toAsk: { to: work_ask, assignTo: lead }
          viaGate: { to: gate, assignTo: lead }
      gate: { type: decision, default: check2 }
      review: { type: human_task, role: rev, outcomes: { ok: { to: end } } }
      check2: { type: human_task, role: lead, outcomes: { ok: { to: end } } }
      end: { type: end }
    start:
      - { when: { assigneeRole: lead }, to: route }
    """
        .formatted(username(lead), username(bot), username(rev));
  }

  /** 시작 규칙이 곧장 사람 노드(check)에 닿는 최소 정의 — 도달 못 하는 노드가 없어야 게시된다. */
  private String startOnHumanYaml() {
    return """
    schema: genia/workflow@1
    name: 시작차례
    roles:
      lead: { members: ["%s", "%s"] }
    nodes:
      start: { type: start }
      check: { type: human_task, role: lead, outcomes: { ok: { to: end } } }
      end: { type: end }
    start:
      - { when: { assigneeRole: lead }, to: check }
    """
        .formatted(username(lead), username(rev));
  }

  /** work(bot) 에 머무는 실행을 시작한 이슈 id. */
  private long startedIssue(long bot) {
    long issue = issue(lead);
    ok(post(API + "/issues/" + issue + "/workflow/start").content(startBody(publish(bot))), pm);
    return issue;
  }

  private String startBody(long wf) {
    return json("workflowId", wf, "dryRun", false);
  }

  /** 이 프로젝트에 정의를 게시하고 켠 뒤 id 를 준다. */
  private long publish(long bot) {
    return publish(bot, yaml(bot));
  }

  /** 주어진 YAML 정의를 게시하고 켠 뒤 id 를 준다(시작 규칙을 바꾼 변형용). */
  private long publish(long bot, String yaml) {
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

  /** 담당을 행으로 바로 넣은 이슈 id — 시작 판정을 거치지 않아 실행은 따로 시작하거나(startedIssue) 담당 교체로 일으킨다. */
  private long issue(long... assignees) {
    JsonNode body =
        expect(
            post(API + "/projects/" + key + "/issues")
                .content(json("title", "이슈", "assigneeIds", List.of())),
            pm,
            200);
    long id = body.get("id").asLong();
    TestFixtures.seedAssignees(dsl, pm, id, assignees);
    return id;
  }

  private MockHttpServletRequestBuilder move(
      long issue, String from, String outcome, int revision, String idemKey) {
    return moveWithComment(issue, from, outcome, revision, idemKey, null);
  }

  /** 의견(comment)을 함께 보내는 이동 — 질문 글이 올라가는 ask 이동용. */
  private MockHttpServletRequestBuilder moveWithComment(
      long issue, String from, String outcome, int revision, String idemKey, String comment) {
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("fromNode", from);
    body.put("outcome", outcome);
    body.put("expectedRevision", revision);
    body.put("idempotencyKey", idemKey);
    if (comment != null) {
      body.put("comment", comment);
    }
    return post(API + "/issues/" + issue + "/workflow/move").content(om.writeValueAsString(body));
  }

  /** 이슈 번호(프로젝트 안 순번) — 담당 교체 REST 경로용. */
  private int issueNumber(long issue) {
    return dsl.select(ISSUE.NUMBER).from(ISSUE).where(ISSUE.ID.eq(issue)).fetchSingle(ISSUE.NUMBER);
  }

  private int currentRevision(long issue) {
    return dsl.select(WORKFLOW_RUN.REVISION)
        .from(WORKFLOW_RUN)
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .fetchSingle(WORKFLOW_RUN.REVISION);
  }

  private List<WorkflowNodeEntered> entered() {
    return events.stream(WorkflowNodeEntered.class).toList();
  }

  /** 기록된 진입 이벤트를 새 dispatcher 로 소비한다 — 커밋 뒤 리스너가 도는 것과 같은 경로. */
  private void dispatchEntered() {
    NotificationDispatcher dispatcher = new NotificationDispatcher(notificationService);
    entered().forEach(dispatcher::onWorkflowNodeEntered);
  }

  /** 그 이슈의 WORKFLOW_TURN 알림 수신자(생성 순서). */
  private List<Long> turnRecipients(long issue) {
    return dsl.select(NOTIFICATION.RECIPIENT_ID)
        .from(NOTIFICATION)
        .where(NOTIFICATION.ISSUE_ID.eq(issue))
        .and(NOTIFICATION.TYPE.eq("WORKFLOW_TURN"))
        .orderBy(NOTIFICATION.ID)
        .fetch(NOTIFICATION.RECIPIENT_ID);
  }

  private long human() {
    long id = withMembership(TestFixtures.createHuman(dsl));
    TestFixtures.grantRole(dsl, id, "USER");
    return id;
  }

  private long agent() {
    long id = withMembership(TestFixtures.createAgentNoToken(dsl));
    dsl.update(USER).set(USER.AGENT_RUNTIME, "EXTERNAL").where(USER.ID.eq(id)).execute();
    projectMemberRepository.insert(projectId, id, "MEMBER");
    return id;
  }

  private String username(long userId) {
    return dsl.select(USER.USERNAME).from(USER).where(USER.ID.eq(userId)).fetchSingle().value1();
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
