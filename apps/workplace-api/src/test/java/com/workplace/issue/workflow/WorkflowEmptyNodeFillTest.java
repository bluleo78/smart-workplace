package com.workplace.issue.workflow;

import static com.workplace.jooq.Tables.AGENT_WORK;
import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_TYPE_DEF;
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
import com.workplace.issue.workflow.service.WorkflowUnresponsiveService;
import com.workplace.project.dto.AddMemberRequest;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.repository.ProjectMemberRepository;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.jooq.DSLContext;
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
 * WP-2186 빈 노드 채우기 — 유형 줄로 시작해 노드 담당이 빈 채로 머무는 실행에서, 그 노드 역할 구성원이 담당 교체로 이슈 담당이 되면 노드 담당으로
 * 채우고(revision 1, 실행 이벤트 NODE_ASSIGNEES_FILLED) 노드 진입처럼 깨우는지(외부 AI SUBMITTED) 본다. 역할 밖 사람·이미 채운
 * 노드·멈춘 실행은 그대로다.
 *
 * <p>요청은 시험 트랜잭션에 합류하고 롤백된다. agent_work 는 같은 트랜잭션의 동기 리스너가 바꾸므로 행으로 단언한다.
 */
@Transactional
class WorkflowEmptyNodeFillTest extends IntegrationTestBase {

  private static final String API = "/api/v1";

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwt;
  @Autowired ProjectService projectService;
  @Autowired ProjectMemberRepository projectMemberRepository;
  @Autowired AgentApiKeyService agentKeyService;
  @Autowired WorkflowUnresponsiveService unresponsiveService;

  /** 프로젝트 OWNER — 시작·담당 교체를 한다. */
  private long pm;

  /** 역할 밖 사람 구성원. */
  private long lead;

  /** bot 역할의 외부 AI 둘. */
  private long bot1;

  private long bot2;

  private String key;
  private long projectId;

  /** 유형 TASK 줄로 시작해 bot 역할(bot1·bot2) work(agent_task)에 머무는 정의를 켠 프로젝트. */
  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    pm = human();
    lead = human();
    key = uniqueProjectKey("EF");
    projectId = projectService.create(pm, new CreateProjectRequest(key, "빈 노드", "x", "TEAM")).id();
    TenantContext.set(1L);
    projectService.addMember(pm, key, new AddMemberRequest(lead, "MEMBER"));
    bot1 = agent();
    bot2 = agent();
  }

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  @Test
  @DisplayName("빈 담당 노드 — 역할 구성원 AI 를 담당으로 넣으면 노드 담당으로 채우고 revision 1·이벤트 하나·SUBMITTED 로 깨운다")
  void emptyNode_roleMemberAssigned_fillsNodeAndWakes() {
    long issue = startedEmpty();

    ok(assignReq(issue, List.of(bot1)), pm);

    JsonNode v = ok(get(viewPath(issue)), pm);
    assertThat(nodeAssignees(v)).containsExactly(bot1);
    assertThat(v.path("revision").asInt()).isEqualTo(1);
    assertThat(runEvents(issue, "NODE_ASSIGNEES_FILLED")).isEqualTo(1);
    assertThat(activeStates(issue, bot1)).containsExactly("SUBMITTED");
    assertThat(runCount(issue)).isEqualTo(1);
  }

  @Test
  @DisplayName("대기열(빈 담당으로 시작한 agent_task) 실행은 반응 없음 감시가 「담당 없음」으로 멈추지 않는다")
  void monitor_doesNotSuspendQueuedEmptyVisit() {
    long issue = startedEmpty();

    unresponsiveService.runDue(Instant.now());

    assertThat(
            dsl.select(WORKFLOW_RUN.STATUS)
                .from(WORKFLOW_RUN)
                .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
                .fetchSingle(WORKFLOW_RUN.STATUS))
        .isEqualTo("RUNNING");
    assertThat(runEvents(issue, "NODE_UNRESPONSIVE")).isZero();
    assertThat(
            dsl.fetchCount(
                NOTIFICATION,
                NOTIFICATION.ISSUE_ID.eq(issue).and(NOTIFICATION.TYPE.eq("WORKFLOW_UNRESPONSIVE"))))
        .isZero();
  }

  @Test
  @DisplayName("빈 담당 노드 — 역할 구성원 둘을 한 번에 넣으면 둘 다 노드 담당이 되고 둘 다 SUBMITTED")
  void emptyNode_twoRoleMembersAtOnce_bothFilled() {
    long issue = startedEmpty();

    ok(assignReq(issue, List.of(bot2, bot1)), pm);

    JsonNode v = ok(get(viewPath(issue)), pm);
    // 이슈 담당 순서와 무관하게 역할 구성원 표 순서(bot1, bot2)다.
    assertThat(nodeAssignees(v)).containsExactly(bot1, bot2);
    assertThat(activeStates(issue, bot1)).containsExactly("SUBMITTED");
    assertThat(activeStates(issue, bot2)).containsExactly("SUBMITTED");
  }

  @Test
  @DisplayName("빈 담당 노드 — 역할 밖 사람을 넣으면 노드 담당은 빈 채이고 revision·이벤트도 그대로다")
  void emptyNode_nonRoleMemberAssigned_unchanged() {
    long issue = startedEmpty();

    ok(assignReq(issue, List.of(lead)), pm);

    JsonNode v = ok(get(viewPath(issue)), pm);
    assertThat(nodeAssignees(v)).isEmpty();
    assertThat(v.path("revision").asInt()).isZero();
    assertThat(runEvents(issue, "NODE_ASSIGNEES_FILLED")).isZero();
  }

  @Test
  @DisplayName("이미 채운 노드 — 다른 역할 구성원을 더 넣어도 노드 담당·revision 은 그대로다")
  void filledNode_anotherRoleMember_unchanged() {
    long issue = startedEmpty();
    ok(assignReq(issue, List.of(bot1)), pm);

    ok(assignReq(issue, List.of(bot1, bot2)), pm);

    JsonNode v = ok(get(viewPath(issue)), pm);
    assertThat(nodeAssignees(v)).containsExactly(bot1);
    assertThat(v.path("revision").asInt()).isEqualTo(1);
    assertThat(runEvents(issue, "NODE_ASSIGNEES_FILLED")).isEqualTo(1);
    assertThat(activeStates(issue, bot2)).isEmpty();
  }

  @Test
  @DisplayName("멈춘(SUSPENDED) 실행 — 빈 담당 노드에 역할 구성원을 넣어도 채우지 않는다")
  void suspendedRun_emptyNode_notFilled() {
    long issue = startedEmpty();
    // 빈 담당 노드는 BLOCKED 를 보고할 AI 가 없어 실행 행을 직접 멈춘다.
    dsl.update(WORKFLOW_RUN)
        .set(WORKFLOW_RUN.STATUS, "SUSPENDED")
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .execute();

    ok(assignReq(issue, List.of(bot1)), pm);

    JsonNode v = ok(get(viewPath(issue)), pm);
    assertThat(nodeAssignees(v)).isEmpty();
    assertThat(v.path("revision").asInt()).isZero();
    assertThat(runEvents(issue, "NODE_ASSIGNEES_FILLED")).isZero();
    assertThat(activeStates(issue, bot1)).doesNotContain("SUBMITTED");
  }

  @Test
  @DisplayName("닫힌 이슈 — 활성 실행이 남아 있어도 빈 담당 노드는 채우지 않고 깨우지도 않는다")
  void closedIssue_emptyNode_notFilled() {
    long issue = startedEmpty();
    // 이슈 닫기는 실행을 끝내므로, 저장소로 status 만 닫힌 상태로 바꿔 「닫힌 이슈 + 활성 실행」을 만든다.
    dsl.update(ISSUE)
        .set(ISSUE.STATUS, "DONE")
        .set(ISSUE.STATUS_ID, TestFixtures.defaultStatusId(projectId, "DONE"))
        .where(ISSUE.ID.eq(issue))
        .execute();

    ok(assignReq(issue, List.of(bot1)), pm);

    JsonNode v = ok(get(viewPath(issue)), pm);
    assertThat(nodeAssignees(v)).isEmpty();
    assertThat(v.path("revision").asInt()).isZero();
    assertThat(runEvents(issue, "NODE_ASSIGNEES_FILLED")).isZero();
    assertThat(activeStates(issue, bot1)).isEmpty();
  }

  @Test
  @DisplayName("채운 노드 — 채우기 전 revision 0 으로 옮기면 409 WORKFLOW_STALE, 1 로는 200")
  void filledNode_staleRevisionMove_conflicts() {
    // 실제 AI 는 issue:write 를 가진 역할로 등록된다 — 직접 이동하려면 USER 역할이 필요하다.
    TestFixtures.grantRole(dsl, bot1, "USER");
    long issue = startedEmpty();
    ok(assignReq(issue, List.of(bot1)), pm);

    JsonNode stale = asAgent(move(issue, "work", "done", 0, "k-stale"), bot1, 409);
    assertThat(stale.path("errors").path("code").asString())
        .as("%s", stale)
        .isEqualTo("WORKFLOW_STALE");

    asAgent(move(issue, "work", "done", 1, "k-fresh"), bot1, 200);
  }

  // ───────────────────────── 도우미 ─────────────────────────

  /** 담당 없는 TASK 이슈를 시작해 work 노드 담당이 빈 채로 머문 이슈 id. */
  private long startedEmpty() {
    long wf = publish(yaml());
    long issue =
        expect(
                post(API + "/projects/" + key + "/issues")
                    .content(json("title", "이슈", "assigneeIds", List.of())),
                pm,
                200)
            .get("id")
            .asLong();
    setType(issue, "TASK");
    JsonNode v =
        ok(post(viewPath(issue) + "/start").content(json("workflowId", wf, "dryRun", false)), pm);
    assertThat(v.path("currentNode").path("key").asString()).isEqualTo("work");
    assertThat(nodeAssignees(v)).isEmpty();
    return issue;
  }

  private String yaml() {
    return """
        schema: genia/workflow@1
        name: 빈 노드
        roles:
          bot: { members: ["%s", "%s"] }
        nodes:
          start: { type: start }
          work:
            type: agent_task
            role: bot
            instructions: 작업
            outcomes:
              done: { to: end }
          end: { type: end }
        start:
          - { when: { issueType: TASK }, to: work }
        """
        .formatted(username(bot1), username(bot2));
  }

  /** 이 프로젝트에 게시하고 켠 정의 id. */
  private long publish(String yaml) {
    long id =
        expect(
                post(API + "/projects/" + projectId + "/workflows")
                    .content(json("name", "흐름 " + UUID.randomUUID(), "yaml", yaml)),
                pm,
                201)
            .get("id")
            .asLong();
    expect(post(API + "/workflows/" + id + "/publish"), pm, 200);
    ok(patch(API + "/workflows/" + id).content(json("enabled", true)), pm);
    return id;
  }

  /** 이슈 유형을 프로젝트의 그 저장 이름 유형으로 바꾼다. */
  private void setType(long issue, String storedName) {
    long typeId =
        dsl.select(ISSUE_TYPE_DEF.ID)
            .from(ISSUE_TYPE_DEF)
            .where(ISSUE_TYPE_DEF.PROJECT_ID.eq(projectId))
            .and(ISSUE_TYPE_DEF.NAME.eq(storedName))
            .fetchSingle()
            .value1();
    dsl.update(ISSUE).set(ISSUE.TYPE_ID, typeId).where(ISSUE.ID.eq(issue)).execute();
  }

  private MockHttpServletRequestBuilder assignReq(long issue, List<Long> userIds) {
    return put(API + "/projects/" + key + "/issues/" + number(issue) + "/assignees")
        .content(json("userIds", userIds));
  }

  private MockHttpServletRequestBuilder move(
      long issue, String from, String outcome, int revision, String idemKey) {
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("fromNode", from);
    body.put("outcome", outcome);
    body.put("expectedRevision", revision);
    body.put("idempotencyKey", idemKey);
    return post(viewPath(issue) + "/move").content(om.writeValueAsString(body));
  }

  private static String viewPath(long issue) {
    return API + "/issues/" + issue + "/workflow";
  }

  /** view 의 지금 노드 담당 id(순서 그대로). */
  private static List<Long> nodeAssignees(JsonNode view) {
    List<Long> ids = new ArrayList<>();
    for (JsonNode a : view.path("currentNode").path("assignees")) {
      ids.add(a.path("id").asLong());
    }
    return ids;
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

  /** 그 이슈 실행 이벤트 중 그 type 의 수. */
  private int runEvents(long issue, String type) {
    return dsl.fetchCount(
        dsl.select(WORKFLOW_RUN_EVENT.ID)
            .from(WORKFLOW_RUN_EVENT)
            .join(WORKFLOW_RUN)
            .on(WORKFLOW_RUN.ID.eq(WORKFLOW_RUN_EVENT.RUN_ID))
            .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
            .and(WORKFLOW_RUN_EVENT.TYPE.eq(type)));
  }

  private int runCount(long issue) {
    return dsl.fetchCount(WORKFLOW_RUN, WORKFLOW_RUN.ISSUE_ID.eq(issue));
  }

  private long human() {
    long id = withMembership(TestFixtures.createHuman(dsl));
    TestFixtures.grantRole(dsl, id, "USER");
    return id;
  }

  /** 프로젝트 구성원인 외부 AI. */
  private long agent() {
    long id = withMembership(TestFixtures.createAgentNoToken(dsl));
    dsl.update(USER).set(USER.AGENT_RUNTIME, "EXTERNAL").where(USER.ID.eq(id)).execute();
    projectMemberRepository.insert(projectId, id, "MEMBER");
    return id;
  }

  private String username(long userId) {
    return dsl.select(USER.USERNAME).from(USER).where(USER.ID.eq(userId)).fetchSingle().value1();
  }

  private int number(long issue) {
    return dsl.select(ISSUE.NUMBER).from(ISSUE).where(ISSUE.ID.eq(issue)).fetchSingle().value1();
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
    return perform(req, status);
  }

  /** AI 키(ak_)와 수행 도구 헤더로 보내는 요청 — 외부 AI 가 직접 옮기는 경로. */
  private JsonNode asAgent(MockHttpServletRequestBuilder req, long worker, int status) {
    String plaintext =
        agentKeyService.issue(pm, worker, new IssueAgentKeyRequest("wf")).plaintextKey();
    req.contentType(MediaType.APPLICATION_JSON)
        .header("Authorization", "Bearer " + plaintext)
        .header(AgentToolContext.HEADER, "claude-code");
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
