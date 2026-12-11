package com.workplace.issue.workflow;

import static com.workplace.jooq.Tables.AGENT_CONNECTION;
import static com.workplace.jooq.Tables.AGENT_RUNTIME_SETTING;
import static com.workplace.jooq.Tables.AGENT_WORK;
import static com.workplace.jooq.Tables.PROJECT_MEMBER;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.WORKFLOW_RUN;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import com.workplace.auth.dto.IssueAgentKeyRequest;
import com.workplace.auth.service.AgentApiKeyService;
import com.workplace.global.security.AgentToolContext;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.project.dto.AddMemberRequest;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.repository.ProjectMemberRepository;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.nio.charset.StandardCharsets;
import java.time.OffsetDateTime;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.stream.Collectors;
import java.util.stream.LongStream;
import org.jooq.DSLContext;
import org.jooq.JSONB;
import org.jooq.impl.DSL;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * WP-2482 AI 가 워크플로우를 넘길 때 시작할 수 없는 AI(꺼짐·새 작업 받기 꺼짐)를 담당으로 지정하면 422 로 거절한다는 계약.
 *
 * <p>거절 때는 아무것도 쓰이지 않아야 하므로(revision·현재 노드 불변) 함께 본다. 요청은 시험 트랜잭션에 합류하고 롤백된다.
 */
@Transactional
class WorkflowAssigneeAvailabilityApiTest extends IntegrationTestBase {

  private static final String API = "/api/v1";

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwt;
  @Autowired ProjectService projectService;
  @Autowired ProjectMemberRepository projectMemberRepository;
  @Autowired AgentApiKeyService agentKeyService;

  /** 프로젝트 OWNER(관리자). */
  private long pm;

  /** 사람 구성원 — human_task 의 담당. */
  private long lead;

  /** a 노드를 맡아 이동하는 살아 있는 AI(연결 1분 전). */
  private long actor;

  private String key;
  private long projectId;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    pm = human();
    lead = human();
    key = uniqueProjectKey("AV");
    projectId = projectService.create(pm, new CreateProjectRequest(key, "가용", "x", "TEAM")).id();
    TenantContext.set(1L);
    projectService.addMember(pm, key, new AddMemberRequest(lead, "MEMBER"));
    actor = agent();
    seedLastSeenMinutesAgo(actor, 1);
  }

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  @Test
  @DisplayName("AI 가 꺼진(STOPPED) AI 를 담당으로 넘기면 422 STOPPED 이고 아무것도 바뀌지 않는다")
  void aiMove_toStoppedAgent_422() {
    long stopped = managed("STOP", null, true, null);
    long issue = startedIssue(stopped);
    int rev = runRevision(issue);

    JsonNode b = asAgent(move(issue, rev, "k1", List.of(stopped)), actor, 422);

    assertRejected(b, List.of(stopped), List.of("STOPPED"));
    assertThat(runRevision(issue)).isEqualTo(rev);
    assertThat(currentNode(issue)).isEqualTo("a");
  }

  @Test
  @DisplayName("새 작업을 안 받는(NOT_ACCEPTING) AI 를 담당으로 넘기면 422")
  void aiMove_toNotAcceptingAgent_422() {
    long na = managed("RUN", "RUNNING", false, null);
    long issue = startedIssue(na);

    JsonNode b = asAgent(move(issue, runRevision(issue), "k1", List.of(na)), actor, 422);

    assertRejected(b, List.of(na), List.of("NOT_ACCEPTING"));
  }

  @Test
  @DisplayName("OFFLINE 이면서 새 작업을 안 받는 AI 는 NOT_ACCEPTING 으로 거절한다")
  void offlineAndNotAccepting_rejected() {
    long off = managed("RUN", "RUNNING", false, null);
    seedLastSeenMinutesAgo(off, 20);
    long issue = startedIssue(off);

    JsonNode b = asAgent(move(issue, runRevision(issue), "k1", List.of(off)), actor, 422);

    assertRejected(b, List.of(off), List.of("NOT_ACCEPTING"));
  }

  @Test
  @DisplayName("이미 이슈 담당인 AI 는 새 작업 받기가 꺼져도 넘겨받을 수 있다 — 맡던 일을 잇는 것이라 새 작업이 아니다")
  void aiMove_toAlreadyAssignedNotAcceptingAgent_passes() {
    long na = managed("RUN", "RUNNING", false, null);
    long issue = startedIssue(na);
    TestFixtures.seedAssignees(dsl, pm, issue, na);
    int rev = runRevision(issue);

    asAgent(move(issue, rev, "k1", List.of(na)), actor, 200);

    assertThat(currentNode(issue)).isEqualTo("b");
  }

  @Test
  @DisplayName("꺼진(STOPPED) AI 는 이미 이슈 담당이어도 거절한다 — 꺼진 AI 는 맡던 일도 잇지 못한다(리뷰 후속)")
  void aiMove_toAlreadyAssignedStoppedAgent_422() {
    long stopped = managed("STOP", null, true, null);
    long issue = startedIssue(stopped);
    TestFixtures.seedAssignees(dsl, pm, issue, stopped);
    int rev = runRevision(issue);

    JsonNode b = asAgent(move(issue, rev, "k1", List.of(stopped)), actor, 422);

    assertRejected(b, List.of(stopped), List.of("STOPPED"));
    assertThat(currentNode(issue)).isEqualTo("a");
  }

  @Test
  @DisplayName("422 문장은 거절마다 「이름(한국어 까닭)」으로 잇는다 — 코드가 그대로 찍히지 않는다(리뷰 후속)")
  void rejectionMessage_pairsNameWithKoreanReason() {
    long stopped = managed("STOP", null, true, null);
    long na = managed("RUN", "RUNNING", false, null);
    // b 역할(bots)에 두 AI 를 모두 둬 후보 검사를 통과하게 한다.
    long issue = startedIssueWithExtraMembers("bots", stopped, stopped, na);
    int rev = runRevision(issue);

    JsonNode b = asAgent(move(issue, rev, "k1", List.of(stopped, na)), actor, 422);

    assertThat(b.get("message").asString())
        .isEqualTo(
            name(stopped)
                + "(꺼짐), "
                + name(na)
                + "(새 작업 받기 꺼짐) 은(는) 지금 일을 시작할 수 없습니다. 다른 담당을 골라 주세요.");
  }

  @Test
  @DisplayName("자리가 가득 찬(SLOTS_FULL) AI 는 통과한다")
  void aiMove_toSlotsFullAgent_passes() {
    long full = slotsFullAgent();
    long issue = startedIssue(full);

    asAgent(move(issue, runRevision(issue), "k1", List.of(full)), actor, 200);

    assertThat(currentNode(issue)).isEqualTo("b");
  }

  @Test
  @DisplayName("OFFLINE(새 작업은 받음) AI 는 통과한다")
  void aiMove_toOfflineAgent_passes() {
    long off = managed("RUN", "RUNNING", true, null);
    seedLastSeenMinutesAgo(off, 20);
    long issue = startedIssue(off);

    asAgent(move(issue, runRevision(issue), "k1", List.of(off)), actor, 200);

    assertThat(currentNode(issue)).isEqualTo("b");
  }

  @Test
  @DisplayName("사람(관리자)이 같은 요청을 보내면 검사하지 않고 통과한다")
  void humanMove_toStoppedAgent_passes() {
    long stopped = managed("STOP", null, true, null);
    long issue = startedIssue(stopped);

    expect(move(issue, runRevision(issue), "k1", List.of(stopped)), pm, 200);

    assertThat(currentNode(issue)).isEqualTo("b");
  }

  @Test
  @DisplayName("도착이 human_task 면 검사하지 않는다")
  void aiMove_toHumanTask_notChecked() {
    long ok = managed("RUN", "RUNNING", true, null);
    long issue = startedIssue(ok);
    asAgent(move(issue, runRevision(issue), "k1", List.of(ok)), actor, 200);

    // b 에서 check 로 human_task h 에 사람 담당을 명시해 넘긴다(AI 이동자는 b 의 담당 ok).
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("fromNode", "b");
    body.put("outcome", "check");
    body.put("expectedRevision", runRevision(issue));
    body.put("idempotencyKey", "k2");
    body.put("assigneeIds", List.of(lead));
    asAgent(
        post(API + "/issues/" + issue + "/workflow/move").content(om.writeValueAsString(body)),
        ok,
        200);

    assertThat(currentNode(issue)).isEqualTo("h");
  }

  @Test
  @DisplayName("담당을 명시하지 않은 자동 배정은 꺼진 AI 여도 검사하지 않는다")
  void autoAssignedStoppedAgent_passes() {
    long stopped = managed("STOP", null, true, null);
    long issue = startedIssue(stopped);

    asAgent(move(issue, runRevision(issue), "k1", null), actor, 200);

    assertThat(currentNode(issue)).isEqualTo("b");
  }

  // ───────────────────────── 담당 바꾸기(reassign) ─────────────────────────

  @Test
  @DisplayName("AI 관리자가 담당을 꺼진(STOPPED) AI 로 바꾸면 422 이고 아무것도 바뀌지 않는다")
  void aiReassign_toStoppedAgent_422() {
    long stopped = managed("STOP", null, true, null);
    makeManager(actor);
    long issue = startedIssueForReassign(stopped);
    int rev = runRevision(issue);

    JsonNode b = asAgent(reassign(issue, rev, List.of(stopped)), actor, 422);

    assertRejected(b, List.of(stopped), List.of("STOPPED"));
    assertThat(runRevision(issue)).isEqualTo(rev);
  }

  @Test
  @DisplayName("AI 관리자가 담당을 새 작업을 안 받는 AI 로 바꾸면 422")
  void aiReassign_toNotAcceptingAgent_422() {
    long na = managed("RUN", "RUNNING", false, null);
    makeManager(actor);
    long issue = startedIssueForReassign(na);

    JsonNode b = asAgent(reassign(issue, runRevision(issue), List.of(na)), actor, 422);

    assertRejected(b, List.of(na), List.of("NOT_ACCEPTING"));
  }

  @Test
  @DisplayName("AI 관리자가 담당을 자리가 가득 찬(SLOTS_FULL) AI 로 바꾸는 것은 통과한다")
  void aiReassign_toSlotsFullAgent_passes() {
    long full = slotsFullAgent();
    makeManager(actor);
    long issue = startedIssueForReassign(full);
    int rev = runRevision(issue);

    asAgent(reassign(issue, rev, List.of(full)), actor, 200);

    assertThat(runRevision(issue)).isGreaterThan(rev);
  }

  @Test
  @DisplayName("담당 바꾸기는 새로 더하는 담당만 본다 — 새 작업 받기를 끈 지금 담당을 남기고 살아 있는 AI 를 더하면 통과한다")
  void aiReassign_keepNotAcceptingAndAddRunning_passes() {
    long running = managed("RUN", "RUNNING", true, null);
    makeManager(actor);
    long issue = startedIssueForReassign(running);
    // 지금 담당(actor)이 새 작업 받기를 끈 상태 — 남겨 두는 담당이라 판정하지 않는다.
    insertRuntime(actor, "RUN", "RUNNING", false, null);
    int rev = runRevision(issue);

    asAgent(reassign(issue, rev, List.of(actor, running)), actor, 200);

    assertThat(runRevision(issue)).isGreaterThan(rev);
  }

  @Test
  @DisplayName("담당 바꾸기도 이동과 같은 기준(이슈 담당) — 이슈 담당인 AI 는 노드 담당이 아니어도 새 작업 받기가 꺼져 있어도 통과한다(리뷰 후속)")
  void aiReassign_toIssueAssigneeNotAccepting_passes() {
    long na = managed("RUN", "RUNNING", false, null);
    makeManager(actor);
    long issue = startedIssueForReassign(na);
    TestFixtures.seedAssignees(dsl, pm, issue, na);
    int rev = runRevision(issue);

    asAgent(reassign(issue, rev, List.of(na)), actor, 200);

    assertThat(runRevision(issue)).isGreaterThan(rev);
  }

  @Test
  @DisplayName("담당 바꾸기에서 남겨 두는 지금 담당이 꺼졌으면 거절한다 — 꺼짐은 이미 맡았어도 판정한다(리뷰 후속)")
  void aiReassign_keepStoppedCurrent_422() {
    long running = managed("RUN", "RUNNING", true, null);
    long stoppedHolder = managed("STOP", null, true, null);
    makeManager(actor);
    long issue = startedIssueForReassign(running, stoppedHolder);
    // 지금 a 노드 담당을 꺼진 AI 로 둔다 — 사람 관리자의 바꾸기는 판정하지 않는다.
    expect(reassign(issue, runRevision(issue), List.of(stoppedHolder)), pm, 200);
    int rev = runRevision(issue);

    JsonNode b = asAgent(reassign(issue, rev, List.of(stoppedHolder, running)), actor, 422);

    assertRejected(b, List.of(stoppedHolder), List.of("STOPPED"));
    assertThat(runRevision(issue)).isEqualTo(rev);
  }

  @Test
  @DisplayName("사람(관리자)이 담당을 꺼진 AI 로 바꾸는 것은 검사하지 않고 통과한다")
  void humanReassign_toStoppedAgent_passes() {
    long stopped = managed("STOP", null, true, null);
    long issue = startedIssueForReassign(stopped);
    int rev = runRevision(issue);

    expect(reassign(issue, rev, List.of(stopped)), pm, 200);

    assertThat(runRevision(issue)).isGreaterThan(rev);
  }

  // ───────────────────────── 준비·도구 ─────────────────────────

  /** 관리자 판정(프로젝트 OWNER + 회사 역할 project:manage)을 갖추게 한다 — USER 역할이 project:manage 를 가진다. */
  private void makeManager(long user) {
    TestFixtures.grantRole(dsl, user, "USER");
    dsl.update(PROJECT_MEMBER)
        .set(PROJECT_MEMBER.ROLE, "OWNER")
        .where(PROJECT_MEMBER.PROJECT_ID.eq(projectId).and(PROJECT_MEMBER.USER_ID.eq(user)))
        .execute();
  }

  /** a 노드 담당 바꾸기 요청. */
  private MockHttpServletRequestBuilder reassign(long issue, int revision, List<Long> ids) {
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("nodeKey", "a");
    body.put("expectedRevision", revision);
    body.put("assigneeIds", ids);
    return post(API + "/issues/" + issue + "/workflow/reassign")
        .content(om.writeValueAsString(body));
  }

  /** a 의 후보(역할 src)에 새 담당(candidates)도 든 실행 — 담당 바꾸기가 후보 검사를 통과하게 한다. */
  private long startedIssueForReassign(long... candidates) {
    return startedIssueWithExtraMembers("src", actor, candidates);
  }

  /**
   * actor 가 a 에 머문 실행 — 역할 role 의 원래 구성원(original) 옆에 extra 를 더한다. bots 역할의 원래 구성원은 extra 의 첫 AI 다.
   */
  private long startedIssueWithExtraMembers(String role, long original, long... extra) {
    String members =
        LongStream.concat(LongStream.of(original), LongStream.of(extra))
            .distinct()
            .mapToObj(id -> "\"" + username(id) + "\"")
            .collect(Collectors.joining(", "));
    long wf =
        publish(
            yaml(extra[0])
                .replace(
                    role + ": { members: [\"" + username(original) + "\"] }",
                    role + ": { members: [" + members + "] }"));
    long issue = issueOnly();
    TestFixtures.seedAssignees(dsl, pm, issue, actor);
    expect(
        post(API + "/issues/" + issue + "/workflow/start")
            .content(json("workflowId", wf, "dryRun", false)),
        pm,
        200);
    return issue;
  }

  /** 결과 계약 — 코드·담당 username·까닭이 JSON 배열로 온다. */
  private void assertRejected(JsonNode body, List<Long> ids, List<String> reasons) {
    JsonNode errors = body.get("errors");
    assertThat(errors.get("code").asString()).isEqualTo("WORKFLOW_ASSIGNEE_UNAVAILABLE");
    assertThat(errors.get("assignees").isArray()).isTrue();
    assertThat(errors.get("assignees").valueStream().map(JsonNode::asString).toList())
        .isEqualTo(ids.stream().map(this::username).collect(Collectors.toList()));
    assertThat(errors.get("reasons").valueStream().map(JsonNode::asString).toList())
        .isEqualTo(reasons);
  }

  /** a(agent_task, 역할 src=actor) → go → b(agent_task, 역할 bots) → check → h(human_task). */
  private String yaml(long botMember) {
    return """
    schema: genia/workflow@1
    name: 가용
    roles:
      lead: { members: ["%s"] }
      src: { members: ["%s"] }
      bots: { members: ["%s"] }
    nodes:
      start: { type: start }
      a:
        type: agent_task
        role: src
        instructions: 작업
        outcomes:
          go: { to: b, assignTo: bots }
      b:
        type: agent_task
        role: bots
        instructions: 작업
        outcomes:
          check: { to: h, assignTo: lead }
      h: { type: human_task, role: lead, outcomes: { ok: { to: end } } }
      end: { type: end }
    start:
      - { when: { assigneeRole: src }, to: a }
    """
        .formatted(username(lead), username(actor), username(botMember));
  }

  /** actor 가 a 에 머문 실행의 이슈 id. */
  private long startedIssue(long botMember) {
    long wf = publish(yaml(botMember));
    long issue = issueOnly();
    TestFixtures.seedAssignees(dsl, pm, issue, actor);
    expect(
        post(API + "/issues/" + issue + "/workflow/start")
            .content(json("workflowId", wf, "dryRun", false)),
        pm,
        200);
    return issue;
  }

  private long issueOnly() {
    JsonNode body =
        expect(
            post(API + "/projects/" + key + "/issues")
                .content(json("title", "이슈", "assigneeIds", List.of())),
            pm,
            200);
    return body.get("id").asLong();
  }

  private MockHttpServletRequestBuilder move(
      long issue, int revision, String idemKey, List<Long> assigneeIds) {
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("fromNode", "a");
    body.put("outcome", "go");
    body.put("expectedRevision", revision);
    body.put("idempotencyKey", idemKey);
    if (assigneeIds != null) body.put("assigneeIds", assigneeIds);
    return post(API + "/issues/" + issue + "/workflow/move").content(om.writeValueAsString(body));
  }

  /** 실행 설정이 있는 외부 AI — 연결은 1분 전(필요하면 덮어쓴다). */
  private long managed(String desired, String phase, boolean accept, Integer slotLimit) {
    long id = agent();
    insertRuntime(id, desired, phase, accept, slotLimit);
    seedLastSeenMinutesAgo(id, 1);
    return id;
  }

  /** AI 의 실행 설정 행을 넣는다. */
  private void insertRuntime(
      long id, String desired, String phase, boolean accept, Integer slotLimit) {
    dsl.insertInto(AGENT_RUNTIME_SETTING)
        .set(AGENT_RUNTIME_SETTING.AGENT_USER_ID, id)
        .set(AGENT_RUNTIME_SETTING.TEMPLATE_NAME, "claude-code")
        .set(AGENT_RUNTIME_SETTING.TEMPLATE_VERSION, "1")
        .set(AGENT_RUNTIME_SETTING.DESIRED, desired)
        .set(AGENT_RUNTIME_SETTING.PHASE, phase)
        .set(AGENT_RUNTIME_SETTING.ACCEPT_NEW_WORK, accept)
        .set(AGENT_RUNTIME_SETTING.SLOT_LIMIT, slotLimit == null ? null : slotLimit.shortValue())
        .set(AGENT_RUNTIME_SETTING.CONFIG, JSONB.valueOf("{\"model\":\"opus\"}"))
        .execute();
  }

  /** 자리 1 개를 다른 이슈의 진행 작업이 차지한(SLOTS_FULL) 살아 있는 AI. */
  private long slotsFullAgent() {
    long full = managed("RUN", "RUNNING", true, 1);
    dsl.insertInto(AGENT_WORK)
        .set(AGENT_WORK.ISSUE_ID, issueOnly())
        .set(AGENT_WORK.WORKER_ID, full)
        .set(AGENT_WORK.TOOL, "claude-code")
        .set(AGENT_WORK.STATE, "WORKING")
        .execute();
    return full;
  }

  private void seedLastSeenMinutesAgo(long agent, int minutes) {
    var at = DSL.field("now() - make_interval(mins => {0})", OffsetDateTime.class, minutes);
    dsl.insertInto(AGENT_CONNECTION)
        .set(AGENT_CONNECTION.USER_ID, agent)
        .set(AGENT_CONNECTION.LAST_SEEN_AT, at)
        .onConflict(AGENT_CONNECTION.USER_ID)
        .doUpdate()
        .set(AGENT_CONNECTION.LAST_SEEN_AT, at)
        .execute();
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

  private String name(long userId) {
    return dsl.select(USER.NAME).from(USER).where(USER.ID.eq(userId)).fetchSingle().value1();
  }

  private String username(long userId) {
    return dsl.select(USER.USERNAME).from(USER).where(USER.ID.eq(userId)).fetchSingle().value1();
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
    expect(patch(API + "/workflows/" + id).content(json("enabled", true)), pm, 200);
    return id;
  }

  private int runRevision(long issue) {
    return dsl.select(WORKFLOW_RUN.REVISION)
        .from(WORKFLOW_RUN)
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .fetchSingle(WORKFLOW_RUN.REVISION);
  }

  private String currentNode(long issue) {
    return dsl.select(WORKFLOW_RUN.CURRENT_NODE)
        .from(WORKFLOW_RUN)
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .fetchSingle(WORKFLOW_RUN.CURRENT_NODE);
  }

  private String json(Object... pairs) {
    Map<String, Object> map = new LinkedHashMap<>();
    for (int i = 0; i < pairs.length; i += 2) {
      map.put((String) pairs[i], pairs[i + 1]);
    }
    return om.writeValueAsString(map);
  }

  /** AI 본인의 ak_ 키와 수행 도구 헤더로 요청을 보내 status 를 기대한다. */
  private JsonNode asAgent(MockHttpServletRequestBuilder req, long worker, int status) {
    req.contentType(MediaType.APPLICATION_JSON)
        .header(
            "Authorization",
            "Bearer "
                + agentKeyService.issue(pm, worker, new IssueAgentKeyRequest("wf")).plaintextKey())
        .header(AgentToolContext.HEADER, "claude-code");
    return perform(req, status);
  }

  private JsonNode expect(MockHttpServletRequestBuilder req, long caller, int status) {
    req.contentType(MediaType.APPLICATION_JSON);
    req.header("Authorization", "Bearer " + jwt.generateAccessToken(caller, "u-" + caller, 1L));
    return perform(req, status);
  }

  private JsonNode perform(MockHttpServletRequestBuilder req, int status) {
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
