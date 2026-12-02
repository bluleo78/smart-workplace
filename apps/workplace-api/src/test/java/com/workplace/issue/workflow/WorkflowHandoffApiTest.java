package com.workplace.issue.workflow;

import static com.workplace.jooq.Tables.ISSUE_COMMENT;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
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
 * WP-2266 지금 노드의 handoff(넘겨받은 의견). 지금 노드에 들어오게 한 마지막 일반 이동의 의견 댓글을 {@code currentNode.handoff} 로
 * 싣는다 — 의견이 없거나 댓글이 지워졌으면 null 이고, 질문(ask) 왕복의 방문은 건너뛰어 돌아온 노드도 질문 앞의 일반 이동 의견을 본다.
 */
@Transactional
class WorkflowHandoffApiTest extends IntegrationTestBase {

  private static final String API = "/api/v1";
  private static final String COMMENT = "머지했습니다\n- 항목";

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwt;
  @Autowired ProjectService projectService;
  @Autowired ProjectMemberRepository projectMemberRepository;
  @Autowired AgentApiKeyService agentKeyService;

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
    projectId = projectService.create(pm, new CreateProjectRequest(key, "넘김", "x", "TEAM")).id();
    TenantContext.set(1L);
    projectService.addMember(pm, key, new AddMemberRequest(lead, "MEMBER"));
    bot = agent();
  }

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  @Test
  @DisplayName("AI 노드가 의견을 남기고 이동하면 다음 노드의 handoff 에 그 의견·보낸 노드·보낸 이가 실린다")
  void handoff_commentOnMove_isReturned() {
    long issue = startedAtWork("지시");
    JsonNode moved = asAgent(move(issue, "work", "done", COMMENT, 1, "k2"));

    JsonNode view = ok(get(API + "/issues/" + issue + "/workflow"), lead);
    JsonNode h = view.get("currentNode").get("handoff");
    assertThat(view.get("currentNode").get("key").asString()).isEqualTo("check");
    assertThat(h.get("comment").asString()).isEqualTo(COMMENT);
    assertThat(h.get("fromNodeKey").asString()).isEqualTo("work");
    assertThat(h.get("fromNodeName").asString()).isEqualTo("작업");
    assertThat(h.get("by").get("id").asLong()).isEqualTo(bot);
    assertThat(h.get("commentId").asLong()).isPositive();
    assertThat(h.get("at").isNull()).isFalse();
    // 이동 응답에도 같은 handoff 가 실린다.
    assertThat(moved.get("currentNode").get("handoff").get("comment").asString())
        .isEqualTo(COMMENT);
  }

  @Test
  @DisplayName("의견 없는 이동·시작 직후의 노드는 handoff 가 null 이다")
  void handoff_noComment_isNull() {
    long issue = startedAt();
    JsonNode first = ok(get(API + "/issues/" + issue + "/workflow"), lead);
    assertThat(first.get("currentNode").get("key").asString()).isEqualTo("plan");
    assertThat(first.get("currentNode").get("handoff").isNull()).isTrue();

    ok(move(issue, "plan", "go", null, 0, "k1"), lead);
    JsonNode view = ok(get(API + "/issues/" + issue + "/workflow"), lead);
    assertThat(view.get("currentNode").get("key").asString()).isEqualTo("work");
    assertThat(view.get("currentNode").get("handoff").isNull()).isTrue();
  }

  @Test
  @DisplayName("이동에 남긴 댓글이 지워지면 handoff 는 null 이다")
  void handoff_commentDeleted_isNull() {
    long issue = startedAtWork("지시");
    JsonNode before = ok(get(API + "/issues/" + issue + "/workflow"), lead);
    long commentId = before.get("currentNode").get("handoff").get("commentId").asLong();
    dsl.update(ISSUE_COMMENT)
        .set(ISSUE_COMMENT.DELETED_AT, OffsetDateTime.now())
        .where(ISSUE_COMMENT.ID.eq(commentId))
        .execute();

    JsonNode after = ok(get(API + "/issues/" + issue + "/workflow"), lead);
    assertThat(after.get("currentNode").get("handoff").isNull()).isTrue();
  }

  @Test
  @DisplayName("질문 왕복 뒤 돌아온 노드의 handoff 는 질문 방문이 아니라 마지막 일반 이동의 의견이다")
  void handoff_afterAskRoundTrip_usesLastMove() {
    long issue = startedAtWork("지시 사항");
    asAgent(move(issue, "work", "ask", "무엇으로 할까요?", 1, "k-ask"));
    ok(move(issue, "work_ask", "answered", "A 로 하세요", 2, "k-ans"), lead);

    JsonNode view = ok(get(API + "/issues/" + issue + "/workflow"), lead);
    assertThat(view.get("currentNode").get("key").asString()).isEqualTo("work");
    JsonNode h = view.get("currentNode").get("handoff");
    assertThat(h.get("comment").asString()).isEqualTo("지시 사항");
    assertThat(h.get("fromNodeKey").asString()).isEqualTo("plan");
    assertThat(h.get("by").get("id").asLong()).isEqualTo(lead);
  }

  @Test
  @DisplayName("질문 노드가 answered 아닌 결과로 넘기면 다음 노드의 sender 는 질문 노드 방문 자체다")
  void handoff_questionNodeMovedByNonAnswered_usesQuestionVisitComment() {
    long issue = startedAtWork("지시 사항");
    asAgent(move(issue, "work", "ask", "무엇으로 할까요?", 1, "k-ask"));
    ok(move(issue, "work_ask", "cancel", "질문 취소", 2, "k-cancel"), lead);

    JsonNode view = ok(get(API + "/issues/" + issue + "/workflow"), lead);
    assertThat(view.get("currentNode").get("key").asString()).isEqualTo("check");
    // sender 는 질문 노드 방문 자체다(질문 앞의 work 방문이 아니다). 질문 노드가 넘기며 단 댓글("질문 취소")이 실린다.
    JsonNode h = view.get("currentNode").get("handoff");
    assertThat(h.get("fromNodeKey").asString()).isEqualTo("work_ask");
    assertThat(h.get("comment").asString()).isEqualTo("질문 취소");
  }

  @Test
  @DisplayName("질문 노드가 reject 로 원래 노드(returnTo)에 되돌리면 그 노드의 handoff 는 질문 노드가 단 의견이다")
  void handoff_questionNodeRejectsBackToReturnTo_usesQuestionVisitComment() {
    long issue = startedAtWork("지시 사항");
    asAgent(move(issue, "work", "ask", "무엇으로 할까요?", 1, "k-ask"));
    ok(move(issue, "work_ask", "reject", "범위를 줄여서 다시", 2, "k-rej"), lead);

    JsonNode view = ok(get(API + "/issues/" + issue + "/workflow"), lead);
    assertThat(view.get("currentNode").get("key").asString()).isEqualTo("work");
    // answered 가 아닌 결과로 돌아왔으므로 왕복이 아니다 — 되돌린 의견이 sender 다.
    JsonNode h = view.get("currentNode").get("handoff");
    assertThat(h.get("fromNodeKey").asString()).isEqualTo("work_ask");
    assertThat(h.get("comment").asString()).isEqualTo("범위를 줄여서 다시");
  }

  @Test
  @DisplayName("handoff 는 의견 댓글의 mentions 를 싣고, 없으면 빈 목록이다")
  void handoff_carriesMentions() {
    long issue = startedAtWork("지시 사항");
    JsonNode none = ok(get(API + "/issues/" + issue + "/workflow"), lead);
    assertThat(none.get("currentNode").get("handoff").get("mentions").isArray()).isTrue();
    assertThat(none.get("currentNode").get("handoff").get("mentions").size()).isEqualTo(0);

    // 같은 이슈의 다음 이동에 멘션 의견을 남긴다(work → check).
    asAgent(move(issue, "work", "done", "<@" + pm + "> 확인", 1, "k-m"));
    JsonNode view = ok(get(API + "/issues/" + issue + "/workflow"), lead);
    JsonNode m = view.get("currentNode").get("handoff").get("mentions");
    assertThat(m.size()).isEqualTo(1);
    assertThat(m.get(0).get("id").asLong()).isEqualTo(pm);
    assertThat(m.get(0).get("name").asString()).isNotBlank();
  }

  @Test
  @DisplayName("질문 노드의 currentNode.questionMentions 에 질문 속 멘션 이름이 실린다(handoff 는 null)")
  void questionNode_carriesQuestionMentions() {
    long issue = startedAtWork("지시 사항");
    asAgent(move(issue, "work", "ask", "<@" + pm + "> 무엇으로 할까요?", 1, "k-ask"));

    JsonNode view = ok(get(API + "/issues/" + issue + "/workflow"), lead);
    JsonNode cur = view.get("currentNode");
    assertThat(cur.get("key").asString()).isEqualTo("work_ask");
    assertThat(cur.get("handoff").isNull()).isTrue();
    JsonNode m = cur.get("questionMentions");
    assertThat(m.size()).isEqualTo(1);
    assertThat(m.get(0).get("id").asLong()).isEqualTo(pm);
    assertThat(m.get(0).get("name").asString()).isNotBlank();
  }

  @Test
  @DisplayName("A→B→A 로 되돌아온 노드의 handoff 는 바로 앞 방문(B)의 의견이다")
  void handoff_selfLoop_usesImmediatePreviousVisit() {
    long issue = startedAtWork("지시 사항");
    asAgent(move(issue, "work", "back", "다시 보세요", 1, "k-back"));

    JsonNode view = ok(get(API + "/issues/" + issue + "/workflow"), lead);
    assertThat(view.get("currentNode").get("key").asString()).isEqualTo("plan");
    JsonNode h = view.get("currentNode").get("handoff");
    assertThat(h.get("comment").asString()).isEqualTo("다시 보세요");
    assertThat(h.get("fromNodeKey").asString()).isEqualTo("work");
  }

  @Test
  @DisplayName("지금 노드가 질문 노드이면 handoff 는 null 이다(질문은 질문 줄에만 보인다)")
  void handoff_onQuestionNode_isNull() {
    long issue = startedAtWork("지시 사항");
    asAgent(move(issue, "work", "ask", "무엇으로 할까요?", 1, "k-ask"));

    JsonNode view = ok(get(API + "/issues/" + issue + "/workflow"), lead);
    assertThat(view.get("currentNode").get("key").asString()).isEqualTo("work_ask");
    assertThat(view.get("currentNode").get("handoff").isNull()).isTrue();
  }

  @Test
  @DisplayName("결정 노드를 거쳐 들어온 노드의 handoff 는 결정 노드 방문이 아니라 그 앞 일 노드의 의견이다")
  void handoff_throughDecisionNode_usesLastTaskVisit() {
    long issue = startedAt(yaml(true));
    ok(move(issue, "plan", "go", "지시 사항", 0, "k1"), lead);
    asAgent(move(issue, "work", "done", "구현 끝, 확정 부탁", 1, "k-done"));

    JsonNode view = ok(get(API + "/issues/" + issue + "/workflow"), lead);
    assertThat(view.get("currentNode").get("key").asString()).isEqualTo("check");
    JsonNode h = view.get("currentNode").get("handoff");
    assertThat(h.isNull()).isFalse();
    assertThat(h.get("fromNodeKey").asString()).isEqualTo("work");
    assertThat(h.get("comment").asString()).isEqualTo("구현 끝, 확정 부탁");
  }

  @Test
  @DisplayName("관리자 다시 시도로 FAILED 로 닫힌 같은 노드의 앞 방문은 건너뛰어 handoff 가 원래 넘긴 의견이다")
  void handoff_afterRetry_skipsFailedSameNodeVisit() {
    long issue = startedAtWork("지시 사항");
    reportBlocked(issue, "저장소 권한이 없습니다");
    ok(
        post(API + "/issues/" + issue + "/workflow/recover")
            .content(json("action", "RETRY", "expectedRevision", 2)),
        lead);

    JsonNode view = ok(get(API + "/issues/" + issue + "/workflow"), lead);
    assertThat(view.get("currentNode").get("key").asString()).isEqualTo("work");
    JsonNode h = view.get("currentNode").get("handoff");
    assertThat(h.isNull()).isFalse();
    assertThat(h.get("fromNodeKey").asString()).isEqualTo("plan");
    assertThat(h.get("comment").asString()).isEqualTo("지시 사항");
  }

  @Test
  @DisplayName(
      "관리자 조치로 같은 노드에 옮겨져 FAILED 가 아닌 상태로 닫힌(메모 없음) 앞 방문도 건너뛰어 handoff 가 원래 넘긴 의견이다(WP-2266 리뷰 후속)")
  void handoff_afterMoveToSameNode_skipsClosedSameNodeVisit() {
    long issue = startedAtWork("지시 사항");
    reportBlocked(issue, "저장소 권한이 없습니다");
    ok(
        post(API + "/issues/" + issue + "/workflow/recover")
            .content(json("action", "MOVE_TO", "toNode", "work", "expectedRevision", 2)),
        pm);

    JsonNode view = ok(get(API + "/issues/" + issue + "/workflow"), lead);
    assertThat(view.get("currentNode").get("key").asString()).isEqualTo("work");
    JsonNode h = view.get("currentNode").get("handoff");
    assertThat(h.isNull()).isFalse();
    assertThat(h.get("fromNodeKey").asString()).isEqualTo("plan");
    assertThat(h.get("comment").asString()).isEqualTo("지시 사항");
  }

  @Test
  @DisplayName("다시 시도 메모(코멘트)를 남겼으면 FAILED 방문이 sender 라 그 메모가 handoff 에 실린다")
  void handoff_afterRetryWithMemo_usesFailedVisitComment() {
    long issue = startedAtWork("지시 사항");
    reportBlocked(issue, "저장소 권한이 없습니다");
    ok(
        post(API + "/issues/" + issue + "/workflow/recover")
            .content(json("action", "RETRY", "expectedRevision", 2, "comment", "권한 열었습니다")),
        lead);

    JsonNode h =
        ok(get(API + "/issues/" + issue + "/workflow"), lead).get("currentNode").get("handoff");
    assertThat(h.isNull()).isFalse();
    assertThat(h.get("fromNodeKey").asString()).isEqualTo("work");
    assertThat(h.get("comment").asString()).isEqualTo("권한 열었습니다");
  }

  @Test
  @DisplayName("질문 속 멘션 중 이 워크스페이스 구성원이 아닌 사용자는 questionMentions 에 실리지 않는다")
  void questionNode_excludesForeignTenantMentions() {
    long foreign = TestFixtures.createHuman(dsl); // 이 워크스페이스 멤버십 없음
    long issue = startedAtWork("지시 사항");
    asAgent(move(issue, "work", "ask", "<@" + pm + "> <@" + foreign + "> 무엇으로 할까요?", 1, "k-ask"));

    JsonNode m =
        ok(get(API + "/issues/" + issue + "/workflow"), lead)
            .get("currentNode")
            .get("questionMentions");
    assertThat(m.size()).isEqualTo(1);
    assertThat(m.get(0).get("id").asLong()).isEqualTo(pm);
  }

  /** work 노드 담당 AI 가 실제 보고 REST(PUT agent-work)로 BLOCKED 를 보고한다. */
  private void reportBlocked(long issue, String note) {
    int number =
        dsl.select(com.workplace.jooq.Tables.ISSUE.NUMBER)
            .from(com.workplace.jooq.Tables.ISSUE)
            .where(com.workplace.jooq.Tables.ISSUE.ID.eq(issue))
            .fetchSingle(com.workplace.jooq.Tables.ISSUE.NUMBER);
    MockHttpServletRequestBuilder req =
        org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put(
                API + "/projects/" + key + "/issues/" + number + "/agent-work")
            .content(json("state", "BLOCKED", "note", note));
    String token = agentKeyService.issue(pm, bot, new IssueAgentKeyRequest("wf")).plaintextKey();
    req.contentType(MediaType.APPLICATION_JSON)
        .header("Authorization", "Bearer " + token)
        .header(AgentToolContext.HEADER, "claude-code");
    send(req, 200);
  }

  /** plan(lead) → work(bot) 로 의견 {@code comment} 와 함께 이동해 work 에 머문 이슈 id. */
  private long startedAtWork(String comment) {
    long issue = startedAt();
    ok(move(issue, "plan", "go", comment, 0, "k1"), lead);
    return issue;
  }

  /** lead 가 담당이라 plan 에서 시작한 이슈 id. */
  private long startedAt() {
    return startedAt(yaml());
  }

  private long startedAt(String yaml) {
    long wf = publish(yaml);
    JsonNode created =
        expect(
            post(API + "/projects/" + key + "/issues")
                .content(json("title", "이슈", "assigneeIds", java.util.List.of())),
            pm,
            200);
    long issue = created.get("id").asLong();
    TestFixtures.seedAssignees(dsl, pm, issue, lead);
    ok(
        post(API + "/issues/" + issue + "/workflow/start")
            .content(json("workflowId", wf, "dryRun", false)),
        pm);
    return issue;
  }

  /** plan → work(ask/done) → check, 질문 경로 work_ask 를 가진 정의. */
  private String yaml() {
    return yaml(false);
  }

  /** {@code withGate} 면 work 의 done 이 결정 노드(gate)를 거쳐 check 로 간다 — 기획 검토 → plan_gate → 사람 확정 경로. */
  private String yaml(boolean withGate) {
    String text =
        """
    schema: genia/workflow@1
    name: 넘김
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
          done: { to: check, assignTo: lead }
          ask: { to: work_ask, assignTo: lead, requireComment: true }
          back: { to: plan, assignTo: lead, requireComment: true }
      work_ask:
        type: human_task
        role: lead
        returnTo: work
        outcomes:
          answered: { to: work, assignTo: keep, requireComment: true }
          cancel: { to: check, assignTo: lead }
          reject: { to: work, assignTo: bot, requireComment: true }
      check: { type: human_task, role: lead, outcomes: { ok: { to: end } } }
      end: { type: end }
    start:
      - { when: { assigneeRole: lead }, to: plan }
    """
            .formatted(username(lead), username(bot));
    if (!withGate) {
      return text;
    }
    return text.replace("done: { to: check, assignTo: lead }", "done: { to: gate, assignTo: lead }")
        .replace(
            "\n  check: {",
            "\n  gate:\n"
                + "    type: decision\n"
                + "    conditions:\n"
                + "      - { when: { assigneeRole: bot }, to: end }\n"
                + "    default: check\n"
                + "  check: {");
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
