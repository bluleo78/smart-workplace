package com.workplace.issue.workflow;

import static com.workplace.jooq.Tables.AGENT_WORK;
import static com.workplace.jooq.Tables.ISSUE;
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
import com.workplace.issue.outbound.AgentWorkNoticeEvent;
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
import org.springframework.test.context.event.ApplicationEvents;
import org.springframework.test.context.event.RecordApplicationEvents;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * WP-2364 결과의 review 칸 — 에이전트 노드가 review 칸이 있는 결과로 이동하면 그 AI 의 작업 행이 COMPLETED 로 닫히지 않고
 * REVIEW(note=칸 값)로 남는다(사람 목록의 검토 대기). 칸이 없으면 기존대로 COMPLETED, 질문(ask) 이동은 칸이 있어도 INPUT_REQUIRED 다.
 * REVIEW 로 남기는 쓰기는 보고 경로의 검토 요청 알림(AI_REVIEW_REQUESTED)을 만들지 않는다.
 */
@Transactional
@RecordApplicationEvents
class WorkflowReviewOutcomeTest extends IntegrationTestBase {

  private static final String API = "/api/v1";

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwt;
  @Autowired ProjectService projectService;
  @Autowired ProjectMemberRepository projectMemberRepository;
  @Autowired AgentApiKeyService agentKeyService;
  @Autowired WorkflowAgentWorkBridge bridge;
  @Autowired ApplicationEvents events;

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
    key = uniqueProjectKey("WR");
    projectId = projectService.create(pm, new CreateProjectRequest(key, "검토", "x", "TEAM")).id();
    TenantContext.set(1L);
    projectService.addMember(pm, key, new AddMemberRequest(lead, "MEMBER"));
    bot = agent();
  }

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  @Test
  @DisplayName("review 칸이 있는 결과로 end 까지 이동하면 AI 작업은 REVIEW(note=칸 값)이고 실행은 COMPLETED, 검토 요청 알림은 없다")
  void review_toEnd_keepsReviewRow_noNotification() {
    long issue = startedAtWork();
    asAgent(move(issue, "work", "merged", null, 1, "k1"));

    var row = activeRow(issue);
    assertThat(row).isNotNull();
    assertThat(row.get(AGENT_WORK.STATE)).isEqualTo("REVIEW");
    assertThat(row.get(AGENT_WORK.NOTE)).isEqualTo("머지됨");
    assertThat(runStatus(issue)).isEqualTo("COMPLETED");
    // 검토 요청 알림 발행기(AgentWorkNoticeEvent)는 AFTER_COMMIT·@Async 라 이 롤백 테스트에선 DB 알림이 안 생긴다 — 이벤트 발행
    // 자체로 검증.
    assertThat(events.stream(AgentWorkNoticeEvent.class)).isEmpty();
  }

  @Test
  @DisplayName("review 칸 이동 뒤 서버 실행 끝(onServerRunSuccess)이 와도 REVIEW 와 note 를 유지한다(OWNED)")
  void review_thenServerRunSuccess_keepsNote() {
    long issue = startedAtWork();
    asAgent(move(issue, "work", "merged", null, 1, "k1"));

    var result = bridge.onServerRunSuccess(issue, bot);

    assertThat(result).isEqualTo(WorkflowAgentWorkBridge.ServerRunSuccess.OWNED);
    var row = activeRow(issue);
    assertThat(row.get(AGENT_WORK.STATE)).isEqualTo("REVIEW");
    assertThat(row.get(AGENT_WORK.NOTE)).isEqualTo("머지됨");
  }

  @Test
  @DisplayName("review 칸이 없는 결과는 기존대로 AI 작업을 COMPLETED 로 닫는다")
  void noReview_completes() {
    long issue = startedAtWork();
    asAgent(move(issue, "work", "plain", null, 1, "k1"));

    assertThat(activeRow(issue)).isNull();
    assertThat(endedState(issue)).isEqualTo("COMPLETED");
  }

  @Test
  @DisplayName("ask 결과는 review 칸이 있어도 INPUT_REQUIRED 로 둔다")
  void ask_withReview_staysInputRequired() {
    long issue = startedAtWork();
    asAgent(move(issue, "work", "ask", "무엇으로 할까요?", 1, "k1"));

    var row = activeRow(issue);
    assertThat(row).isNotNull();
    assertThat(row.get(AGENT_WORK.STATE)).isEqualTo("INPUT_REQUIRED");
    // 질문 경로(markState)는 note 를 쓰지 않는다 — review 라벨이 새지 않고, 시작 없이 작업 예정을 떠났으니 넘어온 경로도 지운다(WP-2711).
    assertThat(row.get(AGENT_WORK.NOTE)).isNull();
  }

  @Test
  @DisplayName("이슈를 DONE 으로 닫으면 REVIEW 로 남은 행이 COMPLETED 로 닫힌다")
  void issueDone_closesReviewRow() {
    long issue = startedAtWork();
    asAgent(move(issue, "work", "merged", null, 1, "k1"));
    assertThat(activeRow(issue).get(AGENT_WORK.STATE)).isEqualTo("REVIEW");

    int number =
        dsl.select(ISSUE.NUMBER).from(ISSUE).where(ISSUE.ID.eq(issue)).fetchSingle(ISSUE.NUMBER);
    ok(patch(API + "/projects/" + key + "/issues/" + number).content(json("status", "DONE")), pm);

    assertThat(activeRow(issue)).isNull();
    assertThat(endedState(issue)).isEqualTo("COMPLETED");
  }

  @Test
  @DisplayName(
      "review 칸으로 떠난 AI 가 같은 담당(keep)으로 다음 에이전트 노드에 다시 들어가면 SUBMITTED 이고 옛 review note 는 지워진다")
  void review_thenReenterSameAgent_clearsNote() {
    long issue = startedAtWork();
    asAgent(move(issue, "work", "next", null, 1, "k1"));

    var row = activeRow(issue);
    assertThat(row).isNotNull();
    assertThat(row.get(AGENT_WORK.STATE)).isEqualTo("SUBMITTED");
    // 옛 review 라벨(머지됨)은 지워지고 WP-2711 의 「앞(결과) → 지금」 경로가 대신 남는다 — next 결과는 정의에 이름이 없어
    // 영문 키를 괄호에 드러내지 않고 「앞 → 지금」으로 쓴다(WP-2711 리뷰 후속)
    assertThat(row.get(AGENT_WORK.NOTE)).isEqualTo("작업 → 후속");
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

  /** 봇의 가장 최근 종료된 행 상태. */
  private String endedState(long issue) {
    return dsl.select(AGENT_WORK.STATE)
        .from(AGENT_WORK)
        .where(AGENT_WORK.ISSUE_ID.eq(issue))
        .and(AGENT_WORK.WORKER_ID.eq(bot))
        .and(AGENT_WORK.ENDED_AT.isNotNull())
        .orderBy(AGENT_WORK.ID.desc())
        .limit(1)
        .fetchOne(AGENT_WORK.STATE);
  }

  private String runStatus(long issue) {
    return dsl.select(WORKFLOW_RUN.STATUS)
        .from(WORKFLOW_RUN)
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .fetchSingle(WORKFLOW_RUN.STATUS);
  }

  /** plan(lead) → work(bot) 로 이동해 work 에 머문 이슈 id. */
  private long startedAtWork() {
    long wf = publish(yaml());
    JsonNode created =
        expect(
            post(API + "/projects/" + key + "/issues")
                .content(json("title", "이슈", "assigneeIds", List.of())),
            pm,
            200);
    long issue = created.get("id").asLong();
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
    name: 검토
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
          merged: { to: end, review: 머지됨 }
          plain: { to: end }
          next: { to: work2, assignTo: bot, review: 머지됨 }
          ask: { to: work_ask, assignTo: lead, requireComment: true, review: 머지됨 }
      work2:
        type: agent_task
        name: 후속
        role: bot
        instructions: 후속
        outcomes:
          done: { to: end }
      work_ask:
        type: human_task
        role: lead
        returnTo: work
        outcomes:
          answered: { to: work, assignTo: keep, requireComment: true }
      end: { type: end }
    start:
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
