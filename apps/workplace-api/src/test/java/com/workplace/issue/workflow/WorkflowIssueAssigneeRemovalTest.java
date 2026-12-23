package com.workplace.issue.workflow;

import static com.workplace.jooq.Tables.AGENT_WORK;
import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_ASSIGNEE;
import static com.workplace.jooq.Tables.ISSUE_HISTORY;
import static com.workplace.jooq.Tables.NODE_RUN;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.WORKFLOW_RUN;
import static com.workplace.jooq.Tables.WORKFLOW_RUN_EVENT;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;

import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.workflow.service.WorkflowAgentWorkBridge;
import com.workplace.project.dto.AddMemberRequest;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.repository.ProjectMemberRepository;
import com.workplace.project.service.ProjectService;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.nio.charset.StandardCharsets;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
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
 * WP-2407 이슈 담당에서 AI 를 뺄 때 워크플로우 지금 방문(node_run) 담당에서도 뺀다 — 다리 메서드({@link
 * WorkflowAgentWorkBridge#onIssueAssigneesRemoved})를 직접 불러 계약을 보고, 이슈 담당 교체 REST 와의 연결도 이 파일에서 함께
 * 본다.
 *
 * <p>실행은 REST 로 시작해 만들고(시험 트랜잭션에 합류, 롤백), 호출자가 이슈 행을 잠근 것과 같은 조건은 한 트랜잭션 안의 직접 호출로 대신한다.
 */
@Transactional
class WorkflowIssueAssigneeRemovalTest extends IntegrationTestBase {

  private static final String API = "/api/v1";

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwt;
  @Autowired ProjectService projectService;
  @Autowired ProjectMemberRepository projectMemberRepository;
  @Autowired WorkflowAgentWorkBridge bridge;
  @Autowired IssueRepository issueRepository;

  /** 프로젝트 OWNER(관리자). */
  private long pm;

  /** 일반 구성원(사람) — 노드 담당이 아니다. */
  private long lead;

  /** work 노드를 맡는 외부 AI 둘과 역할 밖 외부 AI. */
  private long bot;

  private long bot2;
  private long outsider;

  private String key;
  private long projectId;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    pm = human();
    lead = human();
    key = uniqueProjectKey("WR");
    projectId = projectService.create(pm, new CreateProjectRequest(key, "빼기", "x", "TEAM")).id();
    TenantContext.set(1L);
    projectService.addMember(pm, key, new AddMemberRequest(lead, "MEMBER"));
    bot = agent();
    bot2 = agent();
    outsider = agent();
  }

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  @Test
  @DisplayName("노드 담당 AI 를 빼면 방문 담당에서 빠지고 revision +1·상태·노드 불변·NODE_ASSIGNEES_CHANGED 1건")
  void removed_node_agent_leaves_visit_assignees() {
    long issue = startedIssue();
    int rev = runRevision(issue);
    String status = runStatus(issue);
    String node = runNode(issue);
    long visitId = lastVisit(issue).get(NODE_RUN.ID);

    bridge.onIssueAssigneesRemoved(issue, List.of(bot), pm);

    Record visit = lastVisit(issue);
    assertThat(visit.get(NODE_RUN.ASSIGNEE_IDS)).isEmpty();
    // 다리 메서드는 빼기만 한다 — 0명 멈춤(WP-3243)은 따로 부르는 suspendIfUnassigned 몫이라 상태는 그대로다.
    assertThat(runRevision(issue)).isEqualTo(rev + 1);
    assertThat(runStatus(issue)).isEqualTo(status);
    assertThat(runNode(issue)).isEqualTo(node);
    List<Record> evs = assigneeEvents(issue);
    assertThat(evs).hasSize(1);
    assertThat(evs.getFirst().get(WORKFLOW_RUN_EVENT.ACTOR_ID)).isEqualTo(pm);
    JsonNode payload = payload(evs.getFirst());
    assertThat(payload.get("reason").asString()).isEqualTo("ISSUE_ASSIGNEE_REMOVED");
    assertThat(payload.get("nodeRunId").asLong()).isEqualTo(visitId);
    assertThat(payload.get("node").asString()).isEqualTo("work");
    assertThat(ids(payload.get("previous"))).containsExactly(bot);
    assertThat(ids(payload.get("assignees"))).isEmpty();
  }

  @Test
  @DisplayName("노드 담당이 AI 둘이면 뺀 하나만 빠지고 나머지는 남는다")
  void other_assignees_stay() {
    long issue = startedIssue();
    dsl.update(NODE_RUN)
        .set(NODE_RUN.ASSIGNEE_IDS, new Long[] {bot, bot2})
        .where(NODE_RUN.ID.eq(lastVisit(issue).get(NODE_RUN.ID)))
        .execute();
    int rev = runRevision(issue);

    bridge.onIssueAssigneesRemoved(issue, List.of(bot), pm);

    assertThat(lastVisit(issue).get(NODE_RUN.ASSIGNEE_IDS)).containsExactly(bot2);
    assertThat(runRevision(issue)).isEqualTo(rev + 1);
    JsonNode payload = payload(assigneeEvents(issue).getFirst());
    assertThat(ids(payload.get("previous"))).containsExactly(bot, bot2);
    assertThat(ids(payload.get("assignees"))).containsExactly(bot2);
  }

  @Test
  @DisplayName("노드 담당이 아닌 AI·사람을 넘기면 방문·revision·이벤트 수가 그대로다")
  void non_node_agent_removal_is_noop() {
    long issue = startedIssue();
    int rev = runRevision(issue);
    Long[] before = lastVisit(issue).get(NODE_RUN.ASSIGNEE_IDS);
    int eventsBefore = eventCount(issue);

    bridge.onIssueAssigneesRemoved(issue, List.of(outsider, lead, bot2), pm);

    assertThat(lastVisit(issue).get(NODE_RUN.ASSIGNEE_IDS)).containsExactly(before);
    assertThat(runRevision(issue)).isEqualTo(rev);
    assertThat(eventCount(issue)).isEqualTo(eventsBefore);
    assertThat(assigneeEvents(issue)).isEmpty();
  }

  @Test
  @DisplayName("활성 실행이 없는 이슈에 불러도 예외 없이 이슈 담당·워크플로우 이벤트가 그대로다")
  void no_active_run_is_noop() {
    long issue = issueRow(bot);

    bridge.onIssueAssigneesRemoved(issue, List.of(bot), pm);

    // 다리 메서드는 이슈 담당을 바꾸지 않는다(담당 교체는 호출자 몫) — 실행·이벤트도 생기지 않는다.
    assertThat(dsl.fetchCount(WORKFLOW_RUN, WORKFLOW_RUN.ISSUE_ID.eq(issue))).isZero();
    assertThat(issueAssignees(issue)).containsExactly(bot);
    assertThat(assigneeEvents(issue)).isEmpty();
  }

  // ───────────── 한 이슈에서 AI 둘이 빠질 때(WP-2413) ─────────────

  @Test
  @DisplayName("한 이슈에서 AI 둘이 한 번에 빠져도 revision +1·이벤트 1건, 사람은 남는다")
  void two_agents_same_issue_one_event() {
    long a = startedIssue();
    dsl.update(NODE_RUN)
        .set(NODE_RUN.ASSIGNEE_IDS, new Long[] {bot, bot2, lead})
        .where(NODE_RUN.ID.eq(lastVisit(a).get(NODE_RUN.ID)))
        .execute();
    int rev = runRevision(a);

    bridge.onIssueAssigneesRemoved(a, List.of(bot, bot2), pm);

    assertThat(lastVisit(a).get(NODE_RUN.ASSIGNEE_IDS)).containsExactly(lead);
    assertThat(runRevision(a)).isEqualTo(rev + 1);
    assertThat(assigneeEvents(a)).hasSize(1);
  }

  @Test
  @DisplayName("lockActiveById: 삭제되지 않은 이슈만 잠그고 true, 지운 이슈는 false")
  void lock_active_by_id_skips_deleted() {
    long i1 = issueRow(bot);
    long deleted = issueRow(bot);
    dsl.update(ISSUE)
        .set(ISSUE.DELETED_AT, OffsetDateTime.now(ZoneOffset.UTC))
        .where(ISSUE.ID.eq(deleted))
        .execute();

    assertThat(issueRepository.lockActiveById(i1)).isTrue();
    assertThat(issueRepository.lockActiveById(deleted)).isFalse();
  }

  // ───────────────── 이슈 담당 교체 API(REST)와의 연결 ─────────────────

  @Test
  @DisplayName("REST 로 이슈 담당에서 노드 담당 AI 를 빼면 200 · 방문 담당이 비고 그 AI 의 AGENT_WORK 는 CANCELED")
  void removing_node_agent_from_issue_clears_node_assignee_and_closes_work() {
    long issue = startedIssue();
    // 방문에 들어올 때 이 AI 의 작업이 이미 열린다 — 닫히기 전 상태를 먼저 확인한다.
    assertThat(workStates(issue, bot)).isNotEmpty().doesNotContain("CANCELED");
    int rev = runRevision(issue);

    JsonNode body = replaceAssignees(issue, pm, List.of());

    assertThat(body.isArray()).isTrue();
    assertThat(body).isEmpty();
    assertThat(lastVisit(issue).get(NODE_RUN.ASSIGNEE_IDS)).isEmpty();
    // WP-3243: 담당 변경 +1, 담당 없음 멈춤 +1.
    assertThat(runRevision(issue)).isEqualTo(rev + 2);
    assertThat(workStates(issue, bot)).containsExactly("CANCELED");
    JsonNode payload = payload(assigneeEvents(issue).getFirst());
    assertThat(payload.get("reason").asString()).isEqualTo("ISSUE_ASSIGNEE_REMOVED");
    assertThat(ids(payload.get("previous"))).containsExactly(bot);
  }

  @Test
  @DisplayName("노드 담당이 아닌 AI 를 이슈 담당에서 빼면 방문 담당·revision·워크플로우 이벤트는 그대로")
  void removing_other_agent_keeps_run_untouched() {
    long issue = startedIssue();
    TestFixtures.seedAssignees(dsl, pm, issue, outsider);
    int rev = runRevision(issue);
    int eventsBefore = eventCount(issue);

    replaceAssignees(issue, pm, List.of(bot));

    assertThat(lastVisit(issue).get(NODE_RUN.ASSIGNEE_IDS)).containsExactly(bot);
    assertThat(runRevision(issue)).isEqualTo(rev);
    assertThat(eventCount(issue)).isEqualTo(eventsBefore);
    assertThat(issueAssignees(issue)).containsExactly(bot);
  }

  @Test
  @DisplayName("실행 없는 이슈의 담당 제거는 이전과 같다 — 이력 1건·AGENT_WORK 취소·워크플로우 기록 없음")
  void issue_without_run_behaves_as_before() {
    long issue = issueRow(bot);
    seedWork(issue, bot);

    replaceAssignees(issue, pm, List.of());

    assertThat(workStates(issue, bot)).containsExactly("CANCELED");
    assertThat(
            dsl.fetchCount(
                ISSUE_HISTORY,
                ISSUE_HISTORY
                    .ISSUE_ID
                    .eq(issue)
                    .and(ISSUE_HISTORY.EVENT_TYPE.eq("ASSIGNEES_CHANGED"))))
        .isEqualTo(1);
    assertThat(dsl.fetchCount(WORKFLOW_RUN, WORKFLOW_RUN.ISSUE_ID.eq(issue))).isZero();
  }

  @Test
  @DisplayName("멈춘(SUSPENDED) 실행에서도 이슈 담당에서 뺀 AI 는 방문 담당에서 빠진다")
  void suspended_run_also_drops_agent() {
    long issue = startedIssue();
    dsl.update(WORKFLOW_RUN)
        .set(WORKFLOW_RUN.STATUS, "SUSPENDED")
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .execute();
    int rev = runRevision(issue);

    replaceAssignees(issue, pm, List.of());

    assertThat(lastVisit(issue).get(NODE_RUN.ASSIGNEE_IDS)).isEmpty();
    assertThat(runRevision(issue)).isEqualTo(rev + 1);
    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
  }

  @Test
  @DisplayName("한 요청으로 AI-A 를 빼고 AI-B 를 넣으면 노드 담당에서 A 만 빠진다 — B 는 빈 노드 채우기(기존 규칙)로만 들어온다")
  void swap_agents_drops_only_removed() {
    long issue = startedIssue();

    replaceAssignees(issue, pm, List.of(bot2));

    // 제거 반영이 먼저 A 만 뺀다(이벤트 previous=[A], assignees=[]) — 다리가 B 를 넣지는 않는다.
    List<Record> removals = assigneeEvents(issue);
    assertThat(removals).hasSize(1);
    JsonNode payload = payload(removals.getFirst());
    assertThat(payload.get("reason").asString()).isEqualTo("ISSUE_ASSIGNEE_REMOVED");
    assertThat(ids(payload.get("previous"))).containsExactly(bot);
    assertThat(ids(payload.get("assignees"))).isEmpty();
    // 비게 된 노드에 새로 담당이 된 역할 구성원 B 를 채우는 것은 이미 있던 규칙(NODE_ASSIGNEES_FILLED)이다.
    // 0명 판정은 채운 뒤에 하므로 교체는 멈추지 않는다(WP-3243).
    assertThat(runStatus(issue)).isEqualTo("RUNNING");
    assertThat(lastVisit(issue).get(NODE_RUN.ASSIGNEE_IDS)).containsExactly(bot2);
    assertThat(issueAssignees(issue)).containsExactly(bot2);
  }

  @Test
  @DisplayName("방문 담당에 든 사람은 이슈 담당에서 빠져도 방문 담당에 남는다(사람 노드 담당은 따로 움직인다)")
  void removed_human_stays_node_assignee() {
    long issue = startedIssue();
    TestFixtures.seedAssignees(dsl, pm, issue, lead);
    dsl.update(NODE_RUN)
        .set(NODE_RUN.ASSIGNEE_IDS, new Long[] {bot, lead})
        .where(NODE_RUN.ID.eq(lastVisit(issue).get(NODE_RUN.ID)))
        .execute();
    int rev = runRevision(issue);

    replaceAssignees(issue, pm, List.of(bot));

    assertThat(issueAssignees(issue)).containsExactly(bot);
    assertThat(lastVisit(issue).get(NODE_RUN.ASSIGNEE_IDS)).containsExactly(bot, lead);
    assertThat(runRevision(issue)).isEqualTo(rev);
    assertThat(assigneeEvents(issue)).isEmpty();
  }

  // ───────────── 증분 PATCH(WP-2642)도 PUT 과 같은 정리를 한다 ─────────────

  @Test
  @DisplayName("PATCH remove 로 노드 담당 AI 를 빼면 방문 담당에서도 빠지고 AGENT_WORK 는 CANCELED — PUT 과 같다")
  void patch_remove_clears_node_assignee() {
    long issue = startedIssue();
    int rev = runRevision(issue);

    JsonNode body = patchAssignees(issue, pm, List.of(), List.of(bot));

    assertThat(body).isEmpty();
    assertThat(lastVisit(issue).get(NODE_RUN.ASSIGNEE_IDS)).isEmpty();
    assertThat(runRevision(issue)).isEqualTo(rev + 2); // WP-3243: 담당 변경 +1, 담당 없음 멈춤 +1
    assertThat(workStates(issue, bot)).containsExactly("CANCELED");
    JsonNode payload = payload(assigneeEvents(issue).getFirst());
    assertThat(payload.get("reason").asString()).isEqualTo("ISSUE_ASSIGNEE_REMOVED");
  }

  @Test
  @DisplayName("PATCH 로 그사이 들어온 담당은 add 해도 남고, 담당 아닌 사람 remove·이미 담당인 사람 add 는 이력이 없다")
  void patch_keeps_assignees_added_meanwhile_and_noop_has_no_history() {
    long issue = issueRow(bot);

    JsonNode body = patchAssignees(issue, pm, List.of(lead), List.of());
    assertThat(issueAssignees(issue)).containsExactlyInAnyOrder(bot, lead);
    assertThat(body).hasSize(2);
    int history = assigneeHistory(issue);

    patchAssignees(issue, pm, List.of(lead), List.of(outsider));

    assertThat(issueAssignees(issue)).containsExactlyInAnyOrder(bot, lead);
    assertThat(assigneeHistory(issue)).isEqualTo(history);
  }

  @Test
  @DisplayName("PATCH add·remove 에 같은 사람이 있으면 400, 프로젝트 구성원이 아닌 사람 add 는 400")
  void patch_validation_errors() {
    long issue = issueRow(bot);
    long stranger = human();
    projectMemberRepository.delete(projectId, stranger);

    expect(patchReq(issue, List.of(lead), List.of(lead)), pm, 400);
    expect(patchReq(issue, List.of(stranger), List.of()), pm, 400);
    assertThat(issueAssignees(issue)).containsExactly(bot);
  }

  @Test
  @DisplayName("PATCH 둘 다 비면 아무것도 하지 않고 지금 담당을 돌려준다")
  void patch_empty_returns_current() {
    long issue = issueRow(bot);
    int history = assigneeHistory(issue);

    JsonNode body = patchAssignees(issue, pm, List.of(), List.of());

    assertThat(body).hasSize(1);
    assertThat(assigneeHistory(issue)).isEqualTo(history);
  }

  @Test
  @DisplayName("issue:write 없는 구성원은 403, 비구성원은 PUT 과 같이 404(보이지 않는 프로젝트)")
  void patch_forbidden() {
    long issue = issueRow(bot);
    long reader = TestFixtures.createHuman(dsl); // 역할 없음
    withMembership(reader);
    projectMemberRepository.insert(projectId, reader, "MEMBER");
    long nonMember = human();
    projectMemberRepository.delete(projectId, nonMember);

    expect(patchReq(issue, List.of(lead), List.of()), reader, 403);
    expect(patchReq(issue, List.of(lead), List.of()), nonMember, 404);
  }

  private MockHttpServletRequestBuilder patchReq(long issue, List<Long> add, List<Long> remove) {
    int number =
        dsl.select(ISSUE.NUMBER).from(ISSUE).where(ISSUE.ID.eq(issue)).fetchSingle(ISSUE.NUMBER);
    return patch(API + "/projects/" + key + "/issues/" + number + "/assignees")
        .content(json("add", add, "remove", remove));
  }

  private JsonNode patchAssignees(long issue, long caller, List<Long> add, List<Long> remove) {
    return ok(patchReq(issue, add, remove), caller);
  }

  private int assigneeHistory(long issue) {
    return dsl.fetchCount(
        ISSUE_HISTORY,
        ISSUE_HISTORY.ISSUE_ID.eq(issue).and(ISSUE_HISTORY.EVENT_TYPE.eq("ASSIGNEES_CHANGED")));
  }

  // ───────────────────────── 준비·도구 ─────────────────────────

  /** PUT /projects/{key}/issues/{number}/assignees — 이슈 담당을 통째로 교체하고 200 응답 본문을 돌려준다. */
  private JsonNode replaceAssignees(long issue, long caller, List<Long> userIds) {
    int number =
        dsl.select(ISSUE.NUMBER).from(ISSUE).where(ISSUE.ID.eq(issue)).fetchSingle(ISSUE.NUMBER);
    return ok(
        put(API + "/projects/" + key + "/issues/" + number + "/assignees")
            .content(json("userIds", userIds)),
        caller);
  }

  /** 외부 AI 의 진행 중(WORKING) AI 작업 한 건을 넣는다 — 담당에서 빠지면 CANCELED 로 닫혀야 한다. */
  private void seedWork(long issue, long worker) {
    OffsetDateTime now = OffsetDateTime.now(ZoneOffset.UTC);
    dsl.insertInto(AGENT_WORK)
        .set(AGENT_WORK.ISSUE_ID, issue)
        .set(AGENT_WORK.WORKER_ID, worker)
        .set(AGENT_WORK.TOOL, "claude-code")
        .set(AGENT_WORK.STATE, "WORKING")
        .set(AGENT_WORK.UPDATED_AT, now)
        .set(AGENT_WORK.STATE_CHANGED_AT, now)
        .execute();
  }

  /** 그 이슈에서 그 AI 의 AI 작업 상태들. */
  private List<String> workStates(long issue, long worker) {
    return dsl.select(AGENT_WORK.STATE)
        .from(AGENT_WORK)
        .where(AGENT_WORK.ISSUE_ID.eq(issue).and(AGENT_WORK.WORKER_ID.eq(worker)))
        .fetch(AGENT_WORK.STATE);
  }

  private List<Long> issueAssignees(long issue) {
    return dsl.select(ISSUE_ASSIGNEE.USER_ID)
        .from(ISSUE_ASSIGNEE)
        .where(ISSUE_ASSIGNEE.ISSUE_ID.eq(issue))
        .fetch(ISSUE_ASSIGNEE.USER_ID);
  }

  private String yaml() {
    return """
    schema: genia/workflow@1
    name: 빼기
    roles:
      lead: { members: ["%s"] }
      bots: { members: ["%s", "%s"] }
    nodes:
      start: { type: start }
      work:
        type: agent_task
        role: bots
        instructions: 작업
        outcomes:
          done: { to: check, assignTo: lead }
      check: { type: human_task, role: lead, outcomes: { ok: { to: end } } }
      end: { type: end }
    start:
      - { when: { assigneeRole: bots }, to: work }
    """
        .formatted(username(lead), username(bot), username(bot2));
  }

  /** bot 이 work 에 머문 실행의 이슈 id — 시작 담당(이슈 담당)은 bot 뿐이다. */
  private long startedIssue() {
    long wf = publish(yaml());
    long issue = issueRow(bot);
    ok(
        post(API + "/issues/" + issue + "/workflow/start")
            .content(json("workflowId", wf, "dryRun", false)),
        pm);
    assertThat(lastVisit(issue).get(NODE_RUN.ASSIGNEE_IDS)).containsExactly(bot);
    return issue;
  }

  /** 담당을 행으로 바로 넣은 이슈 id — API 로 넣으면 자동 시작돼 시험이 직접 시작하는 흐름과 부딪힌다(WP-2120). */
  private long issueRow(long... assignees) {
    JsonNode body =
        ok(
            post(API + "/projects/" + key + "/issues")
                .content(json("title", "이슈", "assigneeIds", List.of())),
            pm);
    long id = body.get("id").asLong();
    TestFixtures.seedAssignees(dsl, pm, id, assignees);
    return id;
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
    ok(patch(API + "/workflows/" + id).content(json("enabled", true)), pm);
    return id;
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

  private String username(long userId) {
    return dsl.select(USER.USERNAME).from(USER).where(USER.ID.eq(userId)).fetchSingle().value1();
  }

  /** 그 이슈 실행의 가장 최근 방문. */
  private Record lastVisit(long issue) {
    List<Record> all =
        dsl
            .select(NODE_RUN.ID, NODE_RUN.ASSIGNEE_IDS, NODE_RUN.LEFT_AT)
            .from(NODE_RUN)
            .join(WORKFLOW_RUN)
            .on(WORKFLOW_RUN.ID.eq(NODE_RUN.RUN_ID))
            .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
            .orderBy(NODE_RUN.ID)
            .fetch()
            .stream()
            .map(r -> (Record) r)
            .toList();
    return all.get(all.size() - 1);
  }

  private int runRevision(long issue) {
    return dsl.select(WORKFLOW_RUN.REVISION)
        .from(WORKFLOW_RUN)
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .fetchSingle(WORKFLOW_RUN.REVISION);
  }

  private String runStatus(long issue) {
    return dsl.select(WORKFLOW_RUN.STATUS)
        .from(WORKFLOW_RUN)
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .fetchSingle(WORKFLOW_RUN.STATUS);
  }

  private String runNode(long issue) {
    return dsl.select(WORKFLOW_RUN.CURRENT_NODE)
        .from(WORKFLOW_RUN)
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .fetchSingle(WORKFLOW_RUN.CURRENT_NODE);
  }

  private int eventCount(long issue) {
    return dsl.fetchCount(
        dsl.selectFrom(WORKFLOW_RUN_EVENT)
            .where(
                WORKFLOW_RUN_EVENT.RUN_ID.in(
                    dsl.select(WORKFLOW_RUN.ID)
                        .from(WORKFLOW_RUN)
                        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue)))));
  }

  /** 그 이슈 실행의 NODE_ASSIGNEES_CHANGED 이벤트(일어난 순서). */
  private List<Record> assigneeEvents(long issue) {
    return dsl
        .select(WORKFLOW_RUN_EVENT.ACTOR_ID, WORKFLOW_RUN_EVENT.PAYLOAD)
        .from(WORKFLOW_RUN_EVENT)
        .join(WORKFLOW_RUN)
        .on(WORKFLOW_RUN.ID.eq(WORKFLOW_RUN_EVENT.RUN_ID))
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .and(WORKFLOW_RUN_EVENT.TYPE.eq("NODE_ASSIGNEES_CHANGED"))
        .orderBy(WORKFLOW_RUN_EVENT.ID)
        .fetch()
        .stream()
        .map(r -> (Record) r)
        .toList();
  }

  private JsonNode payload(Record event) {
    return om.readTree(event.get(WORKFLOW_RUN_EVENT.PAYLOAD).data());
  }

  private static List<Long> ids(JsonNode array) {
    return java.util.stream.StreamSupport.stream(array.spliterator(), false)
        .map(JsonNode::asLong)
        .toList();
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
