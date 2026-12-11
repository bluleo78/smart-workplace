package com.workplace.issue.workflow;

import static com.workplace.jooq.Tables.PROJECT;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.WORKFLOW_RUN;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;

import com.workplace.auth.repository.WorkspaceAssistantRepository;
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
 * WP-2714 개인 프로젝트의 옛 워크플로우 실행에서 역할·직접 지정 없는 노드의 후보(= 활성 구성원 전체)에 개인 작업에 둘 수 없는 AI 가 끼지 않는다. 개인
 * 프로젝트에서는 새 실행을 시작할 수 없으므로(WP-2638) 팀 프로젝트로 실행을 시작한 뒤 프로젝트 종류를 PERSONAL 로 바꿔 옛 실행을 만든다.
 */
@Transactional
class WorkflowPersonalAssigneeTest extends IntegrationTestBase {

  private static final String API = "/api/v1";

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwt;
  @Autowired ProjectService projectService;
  @Autowired WorkspaceAssistantRepository workspaceAssistantRepository;

  private long pm; // 프로젝트 주인이자 흐름의 담당자
  private long peer; // 일반 사람 구성원
  private long lead; // 처음 노드를 맡다가 프로젝트를 나가는 사람(현재 담당이 후보에서 빠져 담당 고르기가 열리게 한다)
  private long ownersAssistant;
  private long othersAssistant;
  private long sharedAssistant;
  private long generalAgent;
  private String key;
  private long projectId;
  private long workflowId;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    pm = human();
    peer = human();
    lead = human();
    long other = human();
    ownersAssistant = withMembership(TestFixtures.createPersonalAssistant(dsl, pm));
    othersAssistant = withMembership(TestFixtures.createPersonalAssistant(dsl, other));
    sharedAssistant = createAgentUserWithMembership("shared-assistant");
    generalAgent = createAgentUserWithMembership("ai-dev");
    workspaceAssistantRepository.upsert(sharedAssistant, pm);
  }

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  @Test
  @DisplayName("개인 프로젝트 옛 실행 — 일반 AI·남의 개인 비서는 후보에 없고 주인의 개인 비서·공용 비서·사람은 있다")
  void personalProject_anyNode_candidatesExcludeDisallowedAgent() {
    long issue = startedIssue("PERSONAL");

    JsonNode view = ok(get(viewPath(issue)), pm);

    List<Long> candidates = ids(outcome(view, "go").get("candidateAssignees"));
    assertThat(candidates)
        .contains(pm, peer, ownersAssistant, sharedAssistant)
        .doesNotContain(generalAgent, othersAssistant);
  }

  @Test
  @DisplayName("개인 프로젝트 옛 실행 — 일반 AI 를 담당으로 이동하면 422 ASSIGNEE_NOT_IN_ROLE")
  void personalProject_move_toDisallowedAgent_422() {
    long issue = startedIssue("PERSONAL");

    JsonNode body = expect(move(issue, List.of(generalAgent)), pm, 422);

    assertNotInRole(body);
  }

  @Test
  @DisplayName("팀 프로젝트에서는 일반 AI 가 후보다")
  void teamProject_anyNode_generalAgentStillCandidate() {
    long issue = startedIssue("TEAM");

    JsonNode view = ok(get(viewPath(issue)), pm);

    assertThat(ids(outcome(view, "go").get("candidateAssignees")))
        .contains(generalAgent, othersAssistant);
  }

  @Test
  @DisplayName("개인 프로젝트 옛 실행 — 지금 담당이 일반 AI 여도 그대로 두고 사람을 더해 바꿀 수 있다")
  void personalProject_reassign_keepCurrentDisallowedAgent_addHuman_ok() {
    long issue = startedIssue("TEAM");
    // 팀 프로젝트일 때 open 노드를 일반 AI 가 맡게 한 뒤 개인 프로젝트로 바꿔 옛 실행을 만든다.
    ok(move(issue, List.of(generalAgent)), pm);
    toPersonal();

    ok(reassign(issue, List.of(generalAgent, peer)), pm);

    assertThat(nodeAssignees(issue)).containsExactlyInAnyOrder(generalAgent, peer);
  }

  @Test
  @DisplayName("개인 프로젝트 옛 실행에서 지금 담당인 지정 불가 AI 가 프로젝트를 나갔다면 남기는 바꾸기는 422 — 예외는 활성 구성원일 때만(WP-2714)")
  void personalProject_reassign_keepDepartedDisallowedAgent_422() {
    long issue = startedIssue("TEAM");
    ok(move(issue, List.of(generalAgent)), pm);
    toPersonal();
    // 지금 담당 generalAgent 가 프로젝트를 나간다 — 방문 담당에는 그대로 남아 있어야 「남김」 요청이 성립한다.
    projectService.removeMember(pm, key, generalAgent);
    TenantContext.set(1L);
    assertThat(nodeAssignees(issue)).contains(generalAgent);

    JsonNode body = expect(reassign(issue, List.of(generalAgent, peer)), pm, 422);

    assertNotInRole(body);
  }

  @Test
  @DisplayName("개인 프로젝트 옛 실행 — 지금 담당이 사람일 때 일반 AI 로 바꾸면 422 ASSIGNEE_NOT_IN_ROLE")
  void personalProject_reassign_toDisallowedAgent_422() {
    long issue = startedIssue("TEAM");
    ok(move(issue, List.of(peer)), pm);
    toPersonal();

    JsonNode body = expect(reassign(issue, List.of(generalAgent)), pm, 422);

    assertNotInRole(body);
  }

  @Test
  @DisplayName("팀 프로젝트 — 후보에서 빠진 지금 담당을 유지한 채 바꾸면 422(예외는 개인 프로젝트만)")
  void teamProject_reassign_keepNonCandidateCurrent_422() {
    long issue = startedIssue("TEAM");
    ok(move(issue, List.of(peer)), pm);
    // 지금 담당 peer 가 프로젝트를 나가 후보에서 빠진다.
    projectService.removeMember(pm, key, peer);
    TenantContext.set(1L);
    assertThat(nodeAssignees(issue)).contains(peer);

    JsonNode body = expect(reassign(issue, List.of(peer, ownersAssistant)), pm, 422);

    assertNotInRole(body);
  }

  @Test
  @DisplayName("개인 프로젝트 옛 실행에서 지금 담당 사람이 나가 후보가 아니면 그를 남기는 바꾸기는 422 — 예외는 지정 불가 AI 뿐")
  void personalProject_reassign_keepDepartedHuman_422() {
    long issue = startedIssue("TEAM");
    ok(move(issue, List.of(peer)), pm);
    // 지금 담당 peer(사람)가 프로젝트를 나간 뒤 개인 프로젝트로 바꾼다.
    projectService.removeMember(pm, key, peer);
    TenantContext.set(1L);
    toPersonal();
    assertThat(nodeAssignees(issue)).contains(peer);

    JsonNode body = expect(reassign(issue, List.of(peer, ownersAssistant)), pm, 422);

    assertNotInRole(body);
  }

  @Test
  @DisplayName("개인 프로젝트 옛 실행 — 역할의 유일 구성원인 일반 AI 는 역할 노드 후보로 남고 이동도 할 수 있다(WP-2714)")
  void personalProject_roleNode_soleGeneralAgent_staysCandidateAndCanMove() {
    long issue = startedIssue("TEAM", roleYaml());
    // 역할 tech 의 유일한 구성원을 일반 AI 로 지정하고, 팀 프로젝트일 때 그 역할 노드로 이동해 일반 AI 가 담당이 되게 한다.
    ok(
        put(API + "/workflows/" + workflowId + "/assignments")
            .content(
                write(Map.of("kind", "ROLE", "key", "tech", "userIds", List.of(generalAgent)))),
        pm);
    ok(move(issue, List.of(generalAgent)), pm);
    toPersonal();

    // (a) 역할 노드 tech 의 결과 done 이 향하는 tech2(같은 역할) 후보에 일반 AI 가 남는다.
    JsonNode view = ok(get(viewPath(issue)), pm);
    assertThat(ids(outcome(view, "done").get("candidateAssignees"))).contains(generalAgent);

    // (b) 일반 AI 토큰으로 역할 노드에서 다음 노드로 이동하면 성공한다.
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("fromNode", "tech");
    body.put("outcome", "skip");
    body.put("assigneeIds", List.of(pm));
    body.put("expectedRevision", runRevision(issue));
    body.put("idempotencyKey", "k-" + UUID.randomUUID());
    ok(post(viewPath(issue) + "/move").content(write(body)), generalAgent);
  }

  @Test
  @DisplayName("개인 프로젝트 — 담당 지정 보기에서 일반 AI 는 활성으로 나온다(WP-2714)")
  void personalProject_assignmentsView_generalAgentActive() {
    startedIssue("TEAM");
    ok(
        put(API + "/workflows/" + workflowId + "/assignments")
            .content(
                write(Map.of("kind", "ROLE", "key", "lead", "userIds", List.of(generalAgent)))),
        pm);
    toPersonal();

    JsonNode view = ok(get(API + "/workflows/" + workflowId + "/assignments"), pm);

    JsonNode users = view.get("roles").get(0).get("users");
    boolean active = false;
    for (JsonNode u : users) {
      if (u.get("id").asLong() == generalAgent) active = u.get("active").asBoolean();
    }
    assertThat(active).isTrue();
  }

  @Test
  @DisplayName("개인 프로젝트 옛 실행 — 역할에서 빠진 지정 불가 AI 는 역할 노드에서 남길 수 없다(열린 노드에서만 예외, WP-2714)")
  void personalProject_reassign_roleNode_keepDisallowedAgentRemovedFromRole_422() {
    long issue = startedIssue("TEAM", roleYaml());
    // 역할 tech 에 일반 AI 와 peer 를 두고 일반 AI 가 그 노드를 맡게 한 뒤, 역할에서 일반 AI 를 뺀다(후보는 peer 만 남는다).
    ok(
        put(API + "/workflows/" + workflowId + "/assignments")
            .content(
                write(
                    Map.of("kind", "ROLE", "key", "tech", "userIds", List.of(generalAgent, peer)))),
        pm);
    ok(move(issue, List.of(generalAgent)), pm);
    ok(
        put(API + "/workflows/" + workflowId + "/assignments")
            .content(write(Map.of("kind", "ROLE", "key", "tech", "userIds", List.of(peer)))),
        pm);
    toPersonal();

    // 역할 노드는 열린 노드가 아니라 예외가 없다 — 사람·일반 AI 와 똑같이 후보가 아니면 거절된다.
    assertNotInRole(expect(reassign(issue, "tech", List.of(generalAgent, peer)), pm, 422));
  }

  @Test
  @DisplayName("개인 프로젝트 옛 실행 — 열린 노드에서 열린 노드로 이동하면 지금 담당인 지정 불가 AI 는 유지되지 않는다(WP-2714)")
  void personalProject_move_openToOpen_disallowedCurrentNotKept() {
    long issue = startedIssue("TEAM", openOpenYaml());
    ok(move(issue, List.of(generalAgent)), pm);
    toPersonal();

    Map<String, Object> body = new LinkedHashMap<>();
    body.put("fromNode", "open");
    body.put("outcome", "done");
    body.put("expectedRevision", runRevision(issue));
    body.put("idempotencyKey", "k-" + UUID.randomUUID());
    JsonNode result = expect(post(viewPath(issue) + "/move").content(write(body)), pm, 422);
    // assigneeIds 를 생략하면 지금 담당 유지 규칙이 도착 노드 후보와 교집합을 내므로 일반 AI 는 남지 않고, 후보가 여럿이라 담당 고르기(422)가 열린다.
    assertThat(result.get("errors").get("code").asString()).isEqualTo("WORKFLOW_ASSIGNEE_REQUIRED");
    assertThat(result.get("errors").get("candidates").asString())
        .doesNotContain(username(generalAgent));
  }

  // ───────────────────────── 보조 ─────────────────────────

  /** triage 에서 열린 open 을 거쳐 또 다른 열린 open2 로 가는 정의. */
  private String openOpenYaml() {
    return """
    schema: genia/workflow@1
    name: 후보
    roles:
      lead: { members: ["%s"] }
    nodes:
      start: { type: start }
      triage:
        type: agent_task
        role: lead
        instructions: 분류
        outcomes:
          go: { to: open }
      open:
        type: agent_task
        instructions: 아무나
        outcomes:
          done: { to: open2 }
      open2:
        type: agent_task
        instructions: 아무나2
        outcomes:
          done: { to: end }
      end: { type: end }
    start:
      - { when: { assigneeRole: lead }, to: triage }
    """
        .formatted(username(lead));
  }

  /** 역할 tech 노드(유일 구성원 일반 AI)를 지나 같은 역할 tech2 나 열린 open 으로 가는 정의. */
  private String roleYaml() {
    return """
    schema: genia/workflow@1
    name: 후보
    roles:
      lead: { members: ["%s"] }
      tech: { members: ["%s"] }
    nodes:
      start: { type: start }
      triage:
        type: agent_task
        role: lead
        instructions: 분류
        outcomes:
          go: { to: tech }
      tech:
        type: agent_task
        role: tech
        instructions: 기술
        outcomes:
          done: { to: tech2 }
          skip: { to: open }
      tech2:
        type: agent_task
        role: tech
        instructions: 기술2
        outcomes:
          done: { to: end }
      open:
        type: agent_task
        instructions: 아무나
        outcomes:
          done: { to: end }
      end: { type: end }
    start:
      - { when: { assigneeRole: lead }, to: triage }
    """
        .formatted(username(lead), username(generalAgent));
  }

  /** 거절 본문이 「노드 후보가 아님」(422 ASSIGNEE_NOT_IN_ROLE)인지. */
  private static void assertNotInRole(JsonNode body) {
    assertThat(body.get("errors").get("code").asString())
        .isEqualTo("WORKFLOW_ASSIGNEE_NOT_IN_ROLE");
  }

  /** 팀 프로젝트로 실행을 시작한 뒤 type 이 PERSONAL 이면 종류를 바꿔 옛 실행으로 만든다. 이슈 id. */
  private long startedIssue(String type) {
    return startedIssue(type, null);
  }

  /** 정의 YAML 을 지정하는 시작(null 이면 기본 정의). */
  private long startedIssue(String type, String yaml) {
    key = uniqueProjectKey("PA");
    projectId = projectService.create(pm, new CreateProjectRequest(key, "후보", "x", "TEAM")).id();
    TenantContext.set(1L);
    for (long id :
        List.of(peer, lead, ownersAssistant, othersAssistant, sharedAssistant, generalAgent)) {
      projectService.addMember(pm, key, new AddMemberRequest(id, "MEMBER"));
    }
    long wf = publish(yaml == null ? yaml() : yaml);
    workflowId = wf;
    JsonNode created =
        expect(
            post(API + "/projects/" + key + "/issues")
                .content(write(Map.of("title", "이슈", "assigneeIds", List.of()))),
            pm,
            200);
    long issue = created.get("id").asLong();
    TestFixtures.seedAssignees(dsl, pm, issue, lead);
    ok(
        post(viewPath(issue) + "/start").content(write(Map.of("workflowId", wf, "dryRun", false))),
        pm);
    // 담당 lead 가 나가면 「지금 담당 유지」 기준이 사라져 다음 담당을 활성 구성원 전체에서 고르게 된다.
    projectService.removeMember(pm, key, lead);
    TenantContext.set(1L);
    if ("PERSONAL".equals(type)) {
      toPersonal();
    }
    return issue;
  }

  /** 프로젝트 종류를 PERSONAL 로 바꿔 옛 실행으로 만든다. */
  private void toPersonal() {
    dsl.update(PROJECT).set(PROJECT.TYPE, "PERSONAL").where(PROJECT.ID.eq(projectId)).execute();
  }

  /** open 노드의 지금 담당 담당 바꾸기 요청. */
  private MockHttpServletRequestBuilder reassign(long issue, List<Long> assigneeIds) {
    return reassign(issue, "open", assigneeIds);
  }

  /** 지정한 노드의 지금 담당 담당 바꾸기 요청. */
  private MockHttpServletRequestBuilder reassign(
      long issue, String nodeKey, List<Long> assigneeIds) {
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("nodeKey", nodeKey);
    body.put("expectedRevision", runRevision(issue));
    body.put("assigneeIds", assigneeIds);
    return post(viewPath(issue) + "/reassign").content(write(body));
  }

  private int runRevision(long issue) {
    return dsl.select(WORKFLOW_RUN.REVISION)
        .from(WORKFLOW_RUN)
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .fetchSingle(WORKFLOW_RUN.REVISION);
  }

  /** open 노드 방문의 담당 id 들. */
  private List<Long> nodeAssignees(long issue) {
    JsonNode view = ok(get(viewPath(issue)), pm);
    JsonNode current = view.get("currentNode");
    return ids(current.get("assignees"));
  }

  /** lead 가 맡는 triage 에서 역할·지정 없는 open 으로 가는 정의. */
  private String yaml() {
    return """
    schema: genia/workflow@1
    name: 후보
    roles:
      lead: { members: ["%s"] }
    nodes:
      start: { type: start }
      triage:
        type: agent_task
        role: lead
        instructions: 분류
        outcomes:
          go: { to: open }
      open:
        type: agent_task
        instructions: 아무나
        outcomes:
          done: { to: end }
      end: { type: end }
    start:
      - { when: { assigneeRole: lead }, to: triage }
    """
        .formatted(username(lead));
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

  private MockHttpServletRequestBuilder move(long issue, List<Long> assigneeIds) {
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("fromNode", "triage");
    body.put("outcome", "go");
    body.put("assigneeIds", assigneeIds);
    body.put("expectedRevision", 0);
    body.put("idempotencyKey", "k-" + UUID.randomUUID());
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
