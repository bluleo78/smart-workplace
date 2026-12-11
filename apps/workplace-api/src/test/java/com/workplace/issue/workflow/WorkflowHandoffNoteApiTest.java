package com.workplace.issue.workflow;

import static com.workplace.jooq.Tables.AGENT_WORK;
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
import com.workplace.issue.repository.AgentWorkRepository;
import com.workplace.issue.service.AgentWorkService;
import com.workplace.issue.workflow.repository.NodeRunRow;
import com.workplace.issue.workflow.repository.RunRow;
import com.workplace.issue.workflow.repository.WorkflowRunRepository;
import com.workplace.issue.workflow.service.WorkflowAgentWorkBridge;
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
import java.util.UUID;
import org.jooq.DSLContext;
import org.jooq.Record;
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
 * WP-2711 넘어온 경로 note — 워크플로우가 노드를 옮겨 외부 AI 의 작업 행을 SUBMITTED 로 열거나 되돌릴 때 「앞 노드(결과) → 지금 노드」를
 * agent_work.note 에 남긴다. 시작이 곧장 닿은 노드는 「→ 지금 노드」, 한도 풀림 다시 깨우기는 note 를 바꾸지 않고, 워크플로우 밖(담당자 추가)에서 생긴
 * 행은 note 가 없다.
 */
@Transactional
class WorkflowHandoffNoteApiTest extends IntegrationTestBase {

  private static final String API = "/api/v1";

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwt;
  @Autowired ProjectService projectService;
  @Autowired ProjectMemberRepository projectMemberRepository;
  @Autowired AgentApiKeyService agentKeyService;
  @Autowired WorkflowAgentWorkBridge bridge;
  @Autowired WorkflowRunRepository runRepository;
  @Autowired AgentWorkService agentWorkService;
  @Autowired AgentWorkRepository agentWorkRepository;

  private long pm;
  private long lead;
  private long bot;
  private String key;
  private long projectId;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    pm = human();
    lead = human();
    key = uniqueProjectKey("WH");
    projectId = projectService.create(pm, new CreateProjectRequest(key, "경로", "x", "TEAM")).id();
    TenantContext.set(1L);
    projectService.addMember(pm, key, new AddMemberRequest(lead, "MEMBER"));
    bot = agent();
  }

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  @Test
  @DisplayName("review 로 REVIEW 에 남은 행을 다시 맡으면 SUBMITTED 이고 note 는 「앞(결과) → 지금」이다")
  void reenterFromReview_writesHandoffNote() {
    long issue = startedAtWork();
    asAgent(move(issue, "work", "next", null, 1, "k1"));

    var row = activeRow(issue);
    assertThat(row.get(AGENT_WORK.STATE)).isEqualTo("SUBMITTED");
    assertThat(row.get(AGENT_WORK.NOTE)).isEqualTo("작업(이어서) → 후속");
  }

  @Test
  @DisplayName("COMPLETED 로 닫힌 뒤 새 SUBMITTED 를 여는 경로도 같은 note 를 쓴다")
  void newRowAfterCompleted_writesHandoffNote() {
    long issue = startedAtWork();
    asAgent(move(issue, "work", "plain", null, 1, "k1"));

    var row = activeRow(issue);
    assertThat(row.get(AGENT_WORK.STATE)).isEqualTo("SUBMITTED");
    assertThat(row.get(AGENT_WORK.NOTE)).isEqualTo("작업(그냥) → 후속");
  }

  @Test
  @DisplayName("시작이 곧장 에이전트 노드에 닿으면 앞 노드가 없어 note 는 「→ 지금」이다")
  void startStraightToAgent_writesArrowOnly() {
    long wf = publish(yaml());
    long issue = createIssue();
    TestFixtures.seedAssignees(dsl, pm, issue, bot);
    ok(
        post(API + "/issues/" + issue + "/workflow/start")
            .content(json("workflowId", wf, "dryRun", false)),
        pm);

    var row = activeRow(issue);
    assertThat(row).isNotNull();
    assertThat(row.get(AGENT_WORK.STATE)).isEqualTo("SUBMITTED");
    assertThat(row.get(AGENT_WORK.NOTE)).isEqualTo("→ 작업");
  }

  @Test
  @DisplayName("되돌려 다시 진입해도 그때의 경로로 note 를 쓴다")
  void moveBack_writesNewHandoffNote() {
    long issue = startedAtWork();
    asAgent(move(issue, "work", "next", null, 1, "k1"));
    asAgent(move(issue, "work2", "back", null, 2, "k2"));

    var row = activeRow(issue);
    assertThat(row.get(AGENT_WORK.STATE)).isEqualTo("SUBMITTED");
    assertThat(row.get(AGENT_WORK.NOTE)).isEqualTo("후속(되돌림) → 작업");
  }

  @Test
  @DisplayName("이미 SUBMITTED 인 행에 note 가 다른 진입이 오면 상태는 그대로 두고 note 만 갱신한다")
  void markStateOnSubmittedRow_updatesOnlyNote() {
    long issue = startedAtWork();
    asAgent(move(issue, "work", "next", null, 1, "k1"));
    var active = agentWorkRepository.findActive(issue, bot).orElseThrow();
    assertThat(active.state()).isEqualTo("SUBMITTED");

    boolean changed = agentWorkService.markState(issue, active, "SUBMITTED", "다른 문구");

    assertThat(changed).isTrue();
    var row = activeRow(issue);
    assertThat(row.get(AGENT_WORK.STATE)).isEqualTo("SUBMITTED");
    assertThat(row.get(AGENT_WORK.NOTE)).isEqualTo("다른 문구");
    // 같은 note 면 아무것도 바꾸지 않는다
    var again = agentWorkRepository.findActive(issue, bot).orElseThrow();
    assertThat(agentWorkService.markState(issue, again, "SUBMITTED", "다른 문구")).isFalse();
  }

  @Test
  @DisplayName("한도 풀림 다시 깨우기(rewake)는 note 를 바꾸지 않고 WORKING 행도 건드리지 않는다")
  void rewake_keepsNote() {
    long issue = startedAtWork();
    asAgent(move(issue, "work", "next", null, 1, "k1"));
    long runId =
        dsl.select(WORKFLOW_RUN.ID)
            .from(WORKFLOW_RUN)
            .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
            .fetchSingle(WORKFLOW_RUN.ID);
    RunRow run = runRepository.findRun(runId).orElseThrow();
    NodeRunRow visit =
        runRepository.findNodeRuns(runId).stream()
            .filter(v -> "work2".equals(v.nodeKey()))
            .findFirst()
            .orElseThrow();

    bridge.rewake(run, visit, List.of(bot));
    assertThat(activeRow(issue).get(AGENT_WORK.NOTE)).isEqualTo("작업(이어서) → 후속");

    dsl.update(AGENT_WORK)
        .set(AGENT_WORK.STATE, "WORKING")
        .where(AGENT_WORK.ISSUE_ID.eq(issue))
        .and(AGENT_WORK.WORKER_ID.eq(bot))
        .and(AGENT_WORK.ENDED_AT.isNull())
        .execute();
    bridge.rewake(run, visit, List.of(bot));
    var row = activeRow(issue);
    assertThat(row.get(AGENT_WORK.STATE)).isEqualTo("WORKING");
    assertThat(row.get(AGENT_WORK.NOTE)).isEqualTo("작업(이어서) → 후속");
  }

  @Test
  @DisplayName("워크플로우 밖에서 담당자를 추가해 생긴 SUBMITTED 행은 note 가 없다")
  void assigneeAddedOutsideWorkflow_hasNoNote() {
    JsonNode created =
        expect(
            post(API + "/projects/" + key + "/issues")
                .content(json("title", "이슈", "assigneeIds", List.of(bot))),
            pm,
            200);
    long issue = created.get("id").asLong();

    var row = activeRow(issue);
    assertThat(row).isNotNull();
    assertThat(row.get(AGENT_WORK.STATE)).isEqualTo("SUBMITTED");
    assertThat(row.get(AGENT_WORK.NOTE)).isNull();
  }

  /** 그 이슈에서 봇의 진행 중 agent_work 행. 없으면 null. */
  private Record activeRow(long issue) {
    return dsl.select(AGENT_WORK.STATE, AGENT_WORK.NOTE)
        .from(AGENT_WORK)
        .where(AGENT_WORK.ISSUE_ID.eq(issue))
        .and(AGENT_WORK.WORKER_ID.eq(bot))
        .and(AGENT_WORK.ENDED_AT.isNull())
        .fetchOne();
  }

  private long createIssue() {
    JsonNode created =
        expect(
            post(API + "/projects/" + key + "/issues")
                .content(json("title", "이슈", "assigneeIds", List.of())),
            pm,
            200);
    return created.get("id").asLong();
  }

  /** plan(lead) → work(bot) 로 이동해 work 에 머문 이슈 id. */
  private long startedAtWork() {
    long wf = publish(yaml());
    long issue = createIssue();
    TestFixtures.seedAssignees(dsl, pm, issue, lead);
    ok(
        post(API + "/issues/" + issue + "/workflow/start")
            .content(json("workflowId", wf, "dryRun", false)),
        pm);
    ok(move(issue, "plan", "go", "지시", 0, "k0"), lead);
    return issue;
  }

  private String yaml() {
    return """
    schema: genia/workflow@1
    name: 경로
    roles:
      lead: { members: ["%s"] }
      bot: { members: ["%s"] }
    nodes:
      start: { type: start }
      plan:
        type: human_task
        role: lead
        outcomes:
          go: { to: work, assignTo: bot }
      work:
        type: agent_task
        name: 작업
        role: bot
        instructions: 작업
        outcomes:
          next: { to: work2, assignTo: bot, name: 이어서, review: 머지됨 }
          plain: { to: work2, assignTo: bot, name: 그냥 }
      work2:
        type: agent_task
        name: 후속
        role: bot
        instructions: 후속
        outcomes:
          back: { to: work, assignTo: bot, name: 되돌림 }
          done: { to: end }
      end: { type: end }
    start:
      - { when: { assigneeRole: bot }, to: work }
      - { when: { assigneeRole: lead }, to: plan }
    """
        .formatted(username(lead), username(bot));
  }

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

  /** 프로젝트 구성원 외부 AI — ak_ 키로 직접 이동한다. */
  private long agent() {
    long id = withMembership(TestFixtures.createAgentNoToken(dsl));
    dsl.update(USER).set(USER.AGENT_RUNTIME, "EXTERNAL").where(USER.ID.eq(id)).execute();
    projectMemberRepository.insert(projectId, id, "MEMBER");
    TestFixtures.grantRole(dsl, id, "USER");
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

  private JsonNode asAgent(MockHttpServletRequestBuilder req) {
    String token = agentKeyService.issue(pm, bot, new IssueAgentKeyRequest("wf")).plaintextKey();
    req.contentType(MediaType.APPLICATION_JSON)
        .header("Authorization", "Bearer " + token)
        .header(AgentToolContext.HEADER, "claude-code");
    return send(req, 200);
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
    return send(req, status);
  }

  private JsonNode send(MockHttpServletRequestBuilder req, int status) {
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
