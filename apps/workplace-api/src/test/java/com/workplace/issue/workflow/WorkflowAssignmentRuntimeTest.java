package com.workplace.issue.workflow;

import static com.workplace.jooq.Tables.ISSUE_ASSIGNEE;
import static com.workplace.jooq.Tables.NODE_RUN;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.WORKFLOW_RUN;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.workflow.repository.WorkflowAssignmentRepository;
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
 * WP-2230 실행이 담당 지정표(workflow_assignment)로 후보를 푸는지 실제 REST 실행으로 확인한다. YAML 에는 username 이 없고, 지정은
 * 저장소로 직접 넣는다(지정 API 는 별도 작업). 지정을 바꾸면 게시 없이 진행 중 실행의 다음 이동부터 바뀐 사람이 후보이고, 나간 사람은 후보에서 빠지며, 지정된 사람이
 * 모두 나가면 역할은 빈 채로 막힌다(아무나가 되지 않는다). 요청은 시험 트랜잭션에 합류하고 끝나면 롤백된다.
 */
@Transactional
class WorkflowAssignmentRuntimeTest extends IntegrationTestBase {

  private static final String API = "/api/v1";

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwt;
  @Autowired ProjectService projectService;
  @Autowired WorkflowAssignmentRepository assignments;

  private long pm;
  private long lead;
  private long dev1;
  private long dev2;
  private long dev3;
  private long ai;
  private long outsider;
  private String key;
  private long projectId;

  /** lead·dev1~3 과 AI 가 든 TEAM 프로젝트. outsider 는 프로젝트 밖(같은 워크스페이스 구성원). */
  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    pm = human();
    lead = human();
    dev1 = human();
    dev2 = human();
    dev3 = human();
    outsider = human();
    ai = withMembership(TestFixtures.createAgentNoToken(dsl));
    key = uniqueProjectKey("AS");
    projectId = projectService.create(pm, new CreateProjectRequest(key, "지정 실행", "x", "TEAM")).id();
    TenantContext.set(1L);
    for (long id : List.of(lead, dev1, dev2, dev3, ai)) {
      projectService.addMember(pm, key, new AddMemberRequest(id, "MEMBER"));
    }
  }

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  @Test
  @DisplayName("역할 노드로 이동하면 지정 ∩ 활성 구성원만 후보이고 지정 밖 사람은 거절된다")
  void roleNode_onlyAssignedActiveAreCandidates() {
    Started s = started();

    JsonNode view = ok(get(viewPath(s.issue)), lead);
    assertThat(ids(outcome(view, "go").get("candidateAssignees")))
        .containsExactlyInAnyOrder(dev1, dev2);

    // 프로젝트 구성원이지만 dev 로 지정되지 않은 dev3 은 후보가 아니다.
    JsonNode err = expect(move(s.issue, "triage", "go", List.of(dev3), 0, "k1"), lead, 422);
    assertThat(err.get("errors").get("code").asString()).isNotBlank();

    JsonNode v = ok(move(s.issue, "triage", "go", List.of(dev2), 0, "k2"), lead);
    assertThat(v.get("currentNode").get("key").asString()).isEqualTo("work");
    assertThat(ids(v.get("currentNode").get("assignees"))).containsExactly(dev2);
  }

  @Test
  @DisplayName("직접 지정 노드에 한 명만 지정돼 있으면 그 사람이 자동으로 담당이 된다")
  void directNode_singleAssigned_autoAssigns() {
    Started s = started();
    assignments.replace(s.wf, "NODE", "solo", List.of(dev3));
    ok(move(s.issue, "triage", "go", List.of(dev1), 0, "k1"), lead);

    JsonNode v = ok(move(s.issue, "work", "solo", null, 1, "k2"), dev1);

    assertThat(v.get("currentNode").get("key").asString()).isEqualTo("solo");
    assertThat(ids(v.get("currentNode").get("assignees"))).containsExactly(dev3);
    assertThat(issueAssignees(s.issue)).contains(dev3);
  }

  @Test
  @DisplayName("직접 지정 노드의 지정이 AI 한 명이면 AI 가 자동으로 담당이 된다")
  void directNode_aiAssigned_autoAssigns() {
    Started s = started();
    assignments.replace(s.wf, "NODE", "solo", List.of(ai));
    ok(move(s.issue, "triage", "go", List.of(dev1), 0, "k1"), lead);

    JsonNode v = ok(move(s.issue, "work", "solo", null, 1, "k2"), dev1);

    assertThat(ids(v.get("currentNode").get("assignees"))).containsExactly(ai);
  }

  @Test
  @DisplayName("역할도 지정도 없는 노드는 AI 를 포함한 활성 프로젝트 구성원이면 받고 구성원이 아니면 거절한다")
  void openNode_anyActiveMember_rejectsNonMember() {
    Started s = started();
    ok(move(s.issue, "triage", "go", List.of(dev1), 0, "k1"), lead);

    // 지금 담당을 이슈에서 빼 `이어받을 기준 담당`을 없앤다 — 그러면 지정 없음 노드의 후보는 활성 구성원 전체다(WP-2183 ③).
    dsl.deleteFrom(ISSUE_ASSIGNEE)
        .where(ISSUE_ASSIGNEE.ISSUE_ID.eq(s.issue))
        .and(ISSUE_ASSIGNEE.USER_ID.eq(dev1))
        .execute();
    // 노드 담당은 이슈 담당과 따로라(WP-2242) 이슈에서 빼는 것만으로는 기준이 없어지지 않는다 — 열린 방문의 담당도 비운다.
    dsl.update(NODE_RUN)
        .set(NODE_RUN.ASSIGNEE_IDS, new Long[0])
        .where(NODE_RUN.LEFT_AT.isNull())
        .and(
            NODE_RUN.RUN_ID.in(
                dsl.select(WORKFLOW_RUN.ID)
                    .from(WORKFLOW_RUN)
                    .where(WORKFLOW_RUN.ISSUE_ID.eq(s.issue))))
        .execute();

    JsonNode view = ok(get(viewPath(s.issue)), pm);
    List<Long> candidates = ids(outcome(view, "free").get("candidateAssignees"));
    assertThat(candidates).contains(ai, lead, dev1, dev2, dev3, pm).doesNotContain(outsider);

    expect(move(s.issue, "work", "free", List.of(outsider), 1, "k2"), pm, 422);

    JsonNode v = ok(move(s.issue, "work", "free", List.of(ai), 1, "k3"), pm);
    assertThat(v.get("currentNode").get("key").asString()).isEqualTo("open");
    assertThat(ids(v.get("currentNode").get("assignees"))).containsExactly(ai);
  }

  @Test
  @DisplayName("게시 없이 지정을 바꾸면 진행 중 실행의 다음 이동부터 바뀐 사람이 후보다")
  void changedAssignment_appliesToNextMoveWithoutRepublish() {
    Started s = started();
    assertThat(ids(outcome(ok(get(viewPath(s.issue)), lead), "go").get("candidateAssignees")))
        .containsExactlyInAnyOrder(dev1, dev2);

    assignments.replace(s.wf, "ROLE", "dev", List.of(dev3));

    JsonNode view = ok(get(viewPath(s.issue)), lead);
    assertThat(ids(outcome(view, "go").get("candidateAssignees"))).containsExactly(dev3);
    // 이전 지정(dev1)은 이제 후보가 아니다.
    expect(move(s.issue, "triage", "go", List.of(dev1), 0, "k1"), lead, 422);
    JsonNode v = ok(move(s.issue, "triage", "go", null, 0, "k2"), lead);
    assertThat(ids(v.get("currentNode").get("assignees"))).containsExactly(dev3);
  }

  @Test
  @DisplayName("지정된 사람이 프로젝트에서 나가면 후보에서 빠지고 남은 지정자는 그대로 쓸 수 있다")
  void assignedPersonRemoved_dropsOut_otherStillWorks() {
    Started s = started();
    projectService.removeMember(pm, key, dev1);
    TenantContext.set(1L);

    JsonNode view = ok(get(viewPath(s.issue)), lead);
    assertThat(ids(outcome(view, "go").get("candidateAssignees"))).containsExactly(dev2);
    expect(move(s.issue, "triage", "go", List.of(dev1), 0, "k1"), lead, 422);

    JsonNode v = ok(move(s.issue, "triage", "go", null, 0, "k2"), lead);
    assertThat(ids(v.get("currentNode").get("assignees"))).containsExactly(dev2);
  }

  @Test
  @DisplayName("지정된 사람이 모두 나가면 역할은 비어 이동이 막히고 아무나가 되지 않는다")
  void allAssignedRemoved_roleEmpty_blocked_notEveryone() {
    Started s = started();
    projectService.removeMember(pm, key, dev1);
    projectService.removeMember(pm, key, dev2);
    TenantContext.set(1L);

    JsonNode view = ok(get(viewPath(s.issue)), lead);
    assertThat(ids(outcome(view, "go").get("candidateAssignees"))).isEmpty();

    // 프로젝트 구성원인 dev3 도, 명시하지 않은 이동도 모두 막힌다.
    expect(move(s.issue, "triage", "go", List.of(dev3), 0, "k1"), lead, 422);
    expect(move(s.issue, "triage", "go", null, 0, "k2"), lead, 422);
    JsonNode after = ok(get(viewPath(s.issue)), lead);
    assertThat(after.get("currentNode").get("key").asString()).isEqualTo("triage");
  }

  // ───────────────────────── 보조 ─────────────────────────

  /** 시작한 이슈와 정의. */
  private record Started(long wf, long issue) {}

  /** lead·dev(dev1, dev2) 를 지정해 게시하고 lead 담당 이슈로 시작해 triage 에 선 상태. 노드 지정은 시험이 넣는다. */
  private Started started() {
    long wf = createDefinition(yaml());
    assignments.replace(wf, "ROLE", "lead", List.of(lead));
    assignments.replace(wf, "ROLE", "dev", List.of(dev1, dev2));
    // solo 는 시험마다 지정하므로 게시를 위해 임시 지정을 둔다(게시는 직접 지정 노드의 지정 없음을 막는다).
    assignments.replace(wf, "NODE", "solo", List.of(dev1));
    expect(post(API + "/workflows/" + wf + "/publish"), pm, 200);
    ok(patch(API + "/workflows/" + wf).content(write(Map.of("enabled", true))), pm);
    assignments.replace(wf, "NODE", "solo", List.of());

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
    return new Started(wf, issue);
  }

  /** username 이 하나도 없는 YAML — 역할 노드(triage·work), 직접 지정 노드(solo), 지정 없음 노드(open). */
  private String yaml() {
    return """
    schema: genia/workflow@1
    name: 지정 실행
    roles:
      lead: { name: 리드 }
      dev: { name: 개발 }
    nodes:
      start: { type: start }
      triage:
        type: agent_task
        role: lead
        instructions: 분류
        outcomes:
          go: { to: work }
      work:
        type: agent_task
        role: dev
        instructions: 작업
        outcomes:
          solo: { to: solo }
          free: { to: open }
      solo:
        type: agent_task
        assign: direct
        instructions: 직접 지정
        outcomes:
          next: { to: open }
      open:
        type: agent_task
        instructions: 아무나
        outcomes:
          finish: { to: done }
      done: { type: end }
    start:
      - { when: { assigneeRole: lead }, to: triage }
    """;
  }

  /** 정의를 초안으로 만든다(게시 전에 지정을 넣을 수 있게 게시는 따로 한다). */
  private long createDefinition(String yaml) {
    JsonNode created =
        expect(
            post(API + "/projects/" + projectId + "/workflows")
                .content(write(Map.of("name", "흐름 " + UUID.randomUUID(), "yaml", yaml))),
            pm,
            201);
    return created.get("id").asLong();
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
