package com.workplace.issue.workflow;

import static com.workplace.jooq.Tables.ISSUE_ASSIGNEE;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.project.dto.AddMemberRequest;
import com.workplace.project.dto.CreateProjectRequest;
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
 * WP-2183 결과의 assignTo 를 생략했을 때 다음 담당을 정하는 규칙(지금 담당 → 이전 담당 → 역할 구성원)을 실제 REST 실행으로 확인한다. 규칙 자체의
 * 경우별 단위 시험은 {@code AssigneeResolution} 쪽에 있고, 여기서는 시작·이동·view 와 이슈 담당 반영까지 이어서 본다. 요청은 시험 트랜잭션에
 * 합류하고 끝나면 롤백된다.
 */
@Transactional
class WorkflowNextAssigneeApiTest extends IntegrationTestBase {

  private static final String API = "/api/v1";

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwt;
  @Autowired ProjectService projectService;

  private long pm;
  private long lead;
  private long planner;
  private long dev1;
  private long dev2;
  private long owner;
  private String key;
  private long projectId;

  /** 역할 lead·planner·developer(둘)·owner 구성원이 모두 든 TEAM 프로젝트와 게시된 정의. */
  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    pm = human();
    lead = human();
    planner = human();
    dev1 = human();
    dev2 = human();
    owner = human();
    key = uniqueProjectKey("NA");
    projectId = projectService.create(pm, new CreateProjectRequest(key, "다음 담당", "x", "TEAM")).id();
    TenantContext.set(1L);
    for (long id : List.of(lead, planner, dev1, dev2, owner)) {
      projectService.addMember(pm, key, new AddMemberRequest(id, "MEMBER"));
    }
  }

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  @Test
  @DisplayName("생략 + 역할이 바뀌고 구성원이 한 명이면 그 사람이 자동으로 담당이 된다")
  void omitted_roleChange_singleMember_autoAssigns() {
    long issue = startedIssue();

    JsonNode v = ok(move(issue, "triage", "need_plan", null, 0, "k1"), lead);

    assertThat(v.get("currentNode").get("key").asString()).isEqualTo("plan");
    assertThat(ids(v.get("currentNode").get("assignees"))).containsExactly(planner);
    // 이슈 담당에 반영된다. 처음 담당 L 은 사람이 넣은 것이라(워크플로우가 넣은 사람만 떠날 때 빠진다) 남는다.
    assertThat(issueAssignees(issue)).contains(planner);
  }

  @Test
  @DisplayName("생략 + 이전 노드로 되돌아가면 그 노드의 이전 담당이 다시 맡는다")
  void omitted_returnToPrevious_assignsPreviousAssignee() {
    long issue = startedIssue();
    ok(move(issue, "triage", "need_plan", null, 0, "k1"), lead);
    ok(move(issue, "plan", "done", null, 1, "k2"), planner);

    JsonNode v = ok(move(issue, "review", "revise", null, 2, "k3"), lead);

    assertThat(v.get("currentNode").get("key").asString()).isEqualTo("plan");
    assertThat(ids(v.get("currentNode").get("assignees"))).containsExactly(planner);
  }

  @Test
  @DisplayName("생략 + 구성원이 여럿이면 view 가 고르기를 요구하고, 담당 없이 이동하면 422 이며 고르면 그 사람이 맡는다")
  void omitted_manyMembers_viewRequiresPick_andMoveNeedsAssignee() {
    long issue = toReview();

    JsonNode view = ok(get(viewPath(issue)), lead);
    JsonNode okOutcome = outcome(view, "ok");
    assertThat(okOutcome.get("assigneeRequired").asBoolean()).isTrue();
    // 결과가 향하는 노드(dev)의 YAML name 이 toNodeName 으로 실린다(WP-2344)
    assertThat(okOutcome.get("toNodeName").asString()).isEqualTo("개발 단계");
    assertThat(ids(okOutcome.get("candidateAssignees"))).containsExactlyInAnyOrder(dev1, dev2);

    JsonNode body = expect(move(issue, "review", "ok", null, 2, "k3"), lead, 422);
    assertThat(body.get("errors").get("code").asString()).isEqualTo("WORKFLOW_ASSIGNEE_REQUIRED");

    JsonNode v = ok(move(issue, "review", "ok", List.of(dev2), 2, "k3"), lead);
    assertThat(v.get("currentNode").get("key").asString()).isEqualTo("dev");
    assertThat(ids(v.get("currentNode").get("assignees"))).containsExactly(dev2);
  }

  @Test
  @DisplayName("코드 리뷰의 changes 는 담당을 생략해도 개발을 맡았던 D2 에게 돌아가고 D1 은 아니다")
  void omitted_codeReviewChanges_returnsToPreviousDeveloper() {
    long issue = toCodeReview();

    JsonNode v = ok(move(issue, "code_review", "changes", null, 4, "k5"), lead);

    assertThat(v.get("currentNode").get("key").asString()).isEqualTo("dev");
    assertThat(ids(v.get("currentNode").get("assignees"))).containsExactly(dev2);
    assertThat(issueAssignees(issue)).contains(dev2).doesNotContain(dev1);
  }

  /**
   * 역할 구성원은 실행 시점의 프로젝트 활성 구성원과 정의의 username 을 맞춰 정해지므로(WorkflowMemberLookup), 이전 담당 D2 를 프로젝트에서 빼면
   * 같은 실행에서 이전 담당 후보가 역할 밖이 된다. 그러면 ② 를 건너뛰고 ③ 역할 구성원(D1 한 명)으로 내려간다.
   */
  @Test
  @DisplayName("생략 + 이전 담당이 역할에서 빠졌으면 남은 역할 구성원으로 정해진다")
  void omitted_previousDeveloperLeftRole_fallsBackToRole() {
    long issue = toCodeReview();
    projectService.removeMember(pm, key, dev2);
    TenantContext.set(1L);

    JsonNode v = ok(move(issue, "code_review", "changes", null, 4, "k5"), lead);

    assertThat(v.get("currentNode").get("key").asString()).isEqualTo("dev");
    assertThat(ids(v.get("currentNode").get("assignees"))).containsExactly(dev1);
  }

  @Test
  @DisplayName("assignTo 를 명시하면 규칙과 무관하게 그 역할의 구성원이 맡는다")
  void explicitAssignTo_unchanged() {
    long issue = toCodeReview();

    JsonNode v = ok(move(issue, "code_review", "merged", null, 4, "k5"), lead);

    assertThat(v.get("currentNode").get("key").asString()).isEqualTo("confirm");
    assertThat(ids(v.get("currentNode").get("assignees"))).containsExactly(owner);
  }

  // ───────────────────────── 보조 ─────────────────────────

  /** triage → plan(P) → review(L) 까지 온 이슈. revision 은 2. */
  private long toReview() {
    long issue = startedIssue();
    ok(move(issue, "triage", "need_plan", null, 0, "k1"), lead);
    ok(move(issue, "plan", "done", null, 1, "k2"), planner);
    return issue;
  }

  /** … review → dev(D2) → code_review(L) 까지 온 이슈. revision 은 4. */
  private long toCodeReview() {
    long issue = toReview();
    ok(move(issue, "review", "ok", List.of(dev2), 2, "k3"), lead);
    ok(move(issue, "dev", "done", null, 3, "k4"), dev2);
    return issue;
  }

  /** lead 가 담당인 이슈로 정의를 시작해 triage 에 선 이슈. */
  private long startedIssue() {
    long wf = publish(yaml());
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("title", "이슈");
    body.put("assigneeIds", List.of());
    JsonNode created =
        expect(post(API + "/projects/" + key + "/issues").content(write(body)), pm, 200);
    long issue = created.get("id").asLong();
    TestFixtures.seedAssignees(dsl, pm, issue, lead);
    JsonNode started =
        ok(
            post(viewPath(issue) + "/start")
                .content(write(Map.of("workflowId", wf, "dryRun", false))),
            lead);
    assertThat(started.get("currentNode").get("key").asString()).isEqualTo("triage");
    return issue;
  }

  private String yaml() {
    return """
    schema: genia/workflow@1
    name: 다음 담당
    roles:
      lead: { members: ["%s"] }
      planner: { members: ["%s"] }
      developer: { members: ["%s", "%s"] }
      owner: { members: ["%s"] }
    nodes:
      start: { type: start }
      triage:
        type: agent_task
        role: lead
        instructions: 분류
        outcomes:
          need_plan: { to: plan }
      plan:
        type: agent_task
        role: planner
        instructions: 기획
        outcomes:
          done: { to: review }
      review:
        type: agent_task
        role: lead
        instructions: 검토
        outcomes:
          revise: { to: plan }
          ok: { to: dev }
      dev:
        type: agent_task
        name: 개발 단계
        role: developer
        instructions: 개발
        outcomes:
          done: { to: code_review }
      code_review:
        type: agent_task
        role: lead
        instructions: 코드 리뷰
        outcomes:
          changes: { to: dev }
          merged: { to: confirm, assignTo: owner }
      confirm:
        type: agent_task
        role: owner
        instructions: 확인
        outcomes:
          accept: { to: done }
      done: { type: end }
    start:
      - { when: { assigneeRole: lead }, to: triage }
    """
        .formatted(
            username(lead), username(planner), username(dev1), username(dev2), username(owner));
  }

  private long publish(String yaml) {
    JsonNode created =
        expect(
            post(API + "/projects/" + projectId + "/workflows")
                .content(write(Map.of("name", "흐름 " + UUID.randomUUID(), "yaml", yaml))),
            pm,
            201);
    long id = created.get("id").asLong();
    expect(post(API + "/workflows/" + id + "/publish"), pm, 200);
    ok(patch(API + "/workflows/" + id).content(write(Map.of("enabled", true))), pm);
    return id;
  }

  private MockHttpServletRequestBuilder move(
      long issue,
      String from,
      String outcome,
      List<Long> assigneeIds,
      int revision,
      String idempotencyKey) {
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("fromNode", from);
    body.put("outcome", outcome);
    if (assigneeIds != null) body.put("assigneeIds", assigneeIds);
    body.put("expectedRevision", revision);
    body.put("idempotencyKey", idempotencyKey);
    return post(viewPath(issue) + "/move").content(write(body));
  }

  private static String viewPath(long issue) {
    return API + "/issues/" + issue + "/workflow";
  }

  private String write(Object o) {
    return om.writeValueAsString(o);
  }

  private static JsonNode outcome(JsonNode view, String key) {
    for (JsonNode o : view.get("outcomes")) {
      if (key.equals(o.get("key").asString())) return o;
    }
    throw new AssertionError("결과 없음: " + key);
  }

  private static List<Long> ids(JsonNode users) {
    List<Long> out = new ArrayList<>();
    users.forEach(u -> out.add(u.get("id").asLong()));
    return out;
  }

  private List<Long> issueAssignees(long issue) {
    return dsl.select(ISSUE_ASSIGNEE.USER_ID)
        .from(ISSUE_ASSIGNEE)
        .where(ISSUE_ASSIGNEE.ISSUE_ID.eq(issue))
        .fetch(ISSUE_ASSIGNEE.USER_ID);
  }

  private String username(long userId) {
    return dsl.select(USER.USERNAME).from(USER).where(USER.ID.eq(userId)).fetchSingle().value1();
  }

  private long human() {
    long id = withMembership(TestFixtures.createHuman(dsl));
    TestFixtures.grantRole(dsl, id, "USER");
    return id;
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
