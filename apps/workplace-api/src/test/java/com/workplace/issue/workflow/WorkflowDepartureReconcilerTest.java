package com.workplace.issue.workflow;

import static com.workplace.jooq.Tables.AGENT_WORK;
import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_ASSIGNEE;
import static com.workplace.jooq.Tables.NODE_RUN;
import static com.workplace.jooq.Tables.NOTIFICATION;
import static com.workplace.jooq.Tables.PROJECT;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.USER_GROUP;
import static com.workplace.jooq.Tables.USER_GROUP_MEMBER;
import static com.workplace.jooq.Tables.WORKFLOW_RUN;
import static com.workplace.jooq.Tables.WORKFLOW_RUN_EVENT;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.workflow.repository.WorkflowRunRepository;
import com.workplace.issue.workflow.repository.WorkflowRunRepository.DepartureCandidate;
import com.workplace.issue.workflow.service.WorkflowAgentWorkBridge;
import com.workplace.issue.workflow.service.WorkflowDepartureReconciler;
import com.workplace.issue.workflow.service.WorkflowTriggerExecutorConfig;
import com.workplace.project.dto.AddMemberRequest;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.repository.ProjectMemberGroupRepository;
import com.workplace.project.repository.ProjectMemberRepository;
import com.workplace.project.service.ProjectService;
import com.workplace.support.AsyncPools;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.TestFixtures;
import java.nio.charset.StandardCharsets;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.Executor;
import org.jooq.DSLContext;
import org.jooq.Record;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.http.MediaType;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * WP-2719 탈퇴 AI 노드 담당 주기 맞추기 — 맞추기 대상 조회({@link WorkflowRunRepository#findDepartureCandidates})를
 * 본다. 탈퇴 정리가 이벤트를 놓친 상황은 이슈 담당·구성원 행을 DB 에서 직접 지워 만든다(이벤트 없음). 준비 코드는 {@link
 * WorkflowProjectDepartureTest} 와 같다.
 *
 * <p>같은 DB 의 다른 시험 데이터가 섞일 수 있어 결과는 이 시험이 만든 이슈로 걸러 단언한다.
 */
@TestPropertySource(properties = "workplace.workflow.departure-reconcile.batch-size=2")
class WorkflowDepartureReconcilerTest extends IntegrationTestBase {

  private static final String API = "/api/v1";

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwt;
  @Autowired ProjectService projectService;
  @Autowired ProjectMemberRepository projectMemberRepository;
  @Autowired WorkflowRunRepository runRepository;
  @Autowired ProjectMemberGroupRepository projectMemberGroupRepository;
  @Autowired WorkflowDepartureReconciler reconciler;

  /**
   * 실제 호출이 기본 — 실패 흉내가 필요한 시험만 doThrow 로 바꾼다. 흉내 예외는 다시 시도하지 않는 일반 RuntimeException 이다(일시
   * 오류·revision 충돌로 보이는 예외면 정리가 같은 회차 안에서 다시 시도해 「이 회차는 실패」를 흉내 낼 수 없다).
   */
  @MockitoSpyBean WorkflowAgentWorkBridge bridge;

  @Autowired
  @Qualifier(WorkflowTriggerExecutorConfig.EXECUTOR)
  Executor workflowExecutor;

  /** 이 시험이 만든 사용자 — 정리용. */
  private final List<Long> users = new ArrayList<>();

  /** 이 시험이 만든 부서(user_group). */
  private final List<Long> groups = new ArrayList<>();

  private long pm;
  private long lead;
  private long bot;
  private long bot2;
  private String key;
  private long projectId;
  private Long wfId;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    reconciler.resetCursors();
    pm = human();
    lead = human();
    key = uniqueProjectKey("WR");
    projectId = projectService.create(pm, new CreateProjectRequest(key, "맞추기", "x", "TEAM")).id();
    TenantContext.set(1L);
    projectService.addMember(pm, key, new AddMemberRequest(lead, "MEMBER"));
    bot = agent();
    bot2 = agent();
  }

  /** 이 시험이 만든 행만 지운다 — 실행은 이슈와 함께(CASCADE), 정의·멤버는 프로젝트와 함께 지워진다. */
  @AfterEach
  void cleanup() {
    AsyncPools.awaitIdle(workflowExecutor);
    cleanupInTenant(
        1L,
        () -> {
          dsl.deleteFrom(AGENT_WORK).where(AGENT_WORK.WORKER_ID.in(users)).execute();
          dsl.deleteFrom(ISSUE).where(ISSUE.PROJECT_ID.eq(projectId)).execute();
          dsl.deleteFrom(PROJECT).where(PROJECT.ID.eq(projectId)).execute();
          dsl.deleteFrom(USER_GROUP).where(USER_GROUP.ID.in(groups)).execute();
          dsl.deleteFrom(NOTIFICATION).where(NOTIFICATION.RECIPIENT_ID.in(users)).execute();
          dsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.in(users)).execute();
          dsl.deleteFrom(USER).where(USER.ID.in(users)).execute();
        });
    TenantContext.clear();
  }

  @Test
  @DisplayName("이슈 담당·구성원에서 사라진 노드 담당 AI 는 맞추기 대상에 오른다")
  void candidate_lists_departed_agent() {
    long issue = startedIssue();
    depart(issue);

    List<DepartureCandidate> found = candidates(0, 10, issue);

    assertThat(found).containsExactly(new DepartureCandidate(issue, projectId, List.of(bot)));
  }

  @Test
  @DisplayName("이슈 담당에 남은 AI 는 구성원이 아니어도 대상이 아니다 — 고칠 수 없는 대상이 자리를 차지하지 않는다")
  void issue_assignee_agent_not_candidate() {
    long issue = startedIssue();
    projectMemberRepository.delete(projectId, bot);

    assertThat(candidates(0, 10, issue)).isEmpty();
  }

  @Test
  @DisplayName("노드 방문 담당에 구성원 AI(이슈 담당 아님)만 있으면 대상이 아니다 — 후보 자리를 차지하지 않는다")
  void member_agent_on_role_node_not_candidate() {
    long issue = startedIssue();
    dsl.deleteFrom(ISSUE_ASSIGNEE).where(ISSUE_ASSIGNEE.ISSUE_ID.eq(issue)).execute();

    // bot 은 시험 준비에서 이미 직접 구성원이다 — 이슈 담당만 비운다.
    assertThat(candidates(0, 10, issue)).isEmpty();
  }

  @Test
  @DisplayName("방문 담당이 사람뿐이면(구성원이 아니어도) 대상이 아니다")
  void human_non_member_not_candidate() {
    long issue = startedIssue();
    long stranger = human();
    setVisitAssignees(issue, stranger);
    depart(issue);

    assertThat(candidates(0, 10, issue)).isEmpty();
  }

  @Test
  @DisplayName("끝난 실행·이미 떠난 방문은 대상이 아니다")
  void ended_or_left_visit_not_candidate() {
    // 구성원이 빠지면 시작이 막히므로 이슈를 먼저 둘 다 시작한 뒤 탈퇴 상태를 만든다.
    long completed = startedIssue();
    long left = startedIssue();
    depart(completed);
    depart(left);
    dsl.update(WORKFLOW_RUN)
        .set(WORKFLOW_RUN.STATUS, "COMPLETED")
        .where(WORKFLOW_RUN.ISSUE_ID.eq(completed))
        .execute();
    dsl.update(NODE_RUN)
        .set(NODE_RUN.LEFT_AT, OffsetDateTime.now(ZoneOffset.UTC))
        .where(NODE_RUN.ID.eq(lastVisit(left).get(NODE_RUN.ID)))
        .execute();

    assertThat(candidates(0, 10, completed, left)).isEmpty();
  }

  @Test
  @DisplayName("지금 노드가 아닌 방문의 담당은 보지 않는다")
  void only_current_visit_considered() {
    long issue = startedIssue();
    depart(issue);
    dsl.update(WORKFLOW_RUN)
        .set(WORKFLOW_RUN.CURRENT_NODE, "check")
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .execute();

    assertThat(candidates(0, 10, issue)).isEmpty();
  }

  @Test
  @DisplayName("삭제된 이슈는 대상이 아니다")
  void deleted_issue_not_candidate() {
    long issue = startedIssue();
    depart(issue);
    dsl.update(ISSUE)
        .set(ISSUE.DELETED_AT, OffsetDateTime.now(ZoneOffset.UTC))
        .where(ISSUE.ID.eq(issue))
        .execute();

    assertThat(candidates(0, 10, issue)).isEmpty();
  }

  @Test
  @DisplayName("상한은 이슈 수로 세고 커서 뒤 이슈만 돌려준다")
  void limit_counts_issues_and_cursor_skips() {
    long a = startedIssue();
    long b = startedIssue();
    long c = startedIssue();
    for (long issue : List.of(a, b, c)) {
      setVisitAssignees(issue, bot, bot2);
      depart(issue);
    }

    List<DepartureCandidate> page = candidates(a - 1, 2, a, b, c);
    assertThat(page).extracting(DepartureCandidate::issueId).containsExactly(a, b);
    assertThat(page).allSatisfy(d -> assertThat(d.agentIds()).containsExactly(bot, bot2));

    assertThat(candidates(b, 10, a, b, c))
        .extracting(DepartureCandidate::issueId)
        .containsExactly(c);
  }

  @Test
  @DisplayName("방문 담당에서 탈퇴 AI 가 빠지고 시스템(행위자 없음) 이벤트가 한 건 남는다")
  void drops_departed_agent_and_records_event() {
    long issue = startedIssue();
    depart(issue);
    startFrom(issue);

    assertThat(round()).isEqualTo(1);

    assertThat(visitAssignees(issue)).isEmpty();
    List<Record> evs = assigneeEvents(issue);
    assertThat(evs).hasSize(1);
    assertThat(evs.getFirst().get(WORKFLOW_RUN_EVENT.ACTOR_ID)).isNull();
  }

  @Test
  @DisplayName("다른 담당의 순서는 그대로 두고 탈퇴 AI 만 뺀다")
  void keeps_other_assignees_in_order() {
    long issue = startedIssue();
    setVisitAssignees(issue, lead, bot, bot2);
    depart(issue);
    // bot2 는 아직 구성원이다 — 직접 행을 되살린다.
    projectMemberRepository.insert(projectId, bot2, "MEMBER");
    startFrom(issue);

    round();

    assertThat(visitAssignees(issue)).containsExactly(lead, bot2);
  }

  @Test
  @DisplayName("탈퇴한 AI 가 여럿이면 한 번에 빠지고 이벤트도 한 건이다")
  void removes_all_departed_agents_in_one_event() {
    long issue = startedIssue();
    setVisitAssignees(issue, bot, bot2);
    depart(issue);
    startFrom(issue);

    round();

    assertThat(visitAssignees(issue)).isEmpty();
    assertThat(assigneeEvents(issue)).hasSize(1);
  }

  @Test
  @DisplayName("부서에 들어 있어도 AI 는 실효 구성원이 아니다 — 부서 구성원은 사람만 센다(Departments.humanMember)")
  void agent_in_department_is_not_effective_member() {
    long issue = startedIssue();
    depart(issue);
    long dept =
        dsl.insertInto(USER_GROUP)
            .set(USER_GROUP.NAME, "맞추기부서-" + UUID.randomUUID())
            .set(USER_GROUP.VISIBILITY, "SHARED")
            .returning(USER_GROUP.ID)
            .fetchOne()
            .getId();
    groups.add(dept);
    dsl.insertInto(USER_GROUP_MEMBER)
        .set(USER_GROUP_MEMBER.GROUP_ID, dept)
        .set(USER_GROUP_MEMBER.TARGET_TYPE, "MEMBER")
        .set(USER_GROUP_MEMBER.TARGET_ID, bot)
        .execute();
    projectMemberGroupRepository.insert(projectId, dept, pm, "MEMBER");
    startFrom(issue);

    assertThat(round()).isEqualTo(1);

    assertThat(visitAssignees(issue)).isEmpty();
  }

  @Test
  @DisplayName("다시 직접 구성원이 된 AI 는 이슈 담당이 아니어도 그대로 둔다")
  void rejoined_member_agent_kept() {
    long issue = startedIssue();
    depart(issue);
    projectMemberRepository.insert(projectId, bot, "MEMBER");
    int revision = runRevision(issue);
    startFrom(issue);

    assertThat(round()).isZero();

    assertThat(visitAssignees(issue)).containsExactly(bot);
    assertThat(runRevision(issue)).isEqualTo(revision);
    assertThat(assigneeEvents(issue)).isEmpty();
  }

  @Test
  @DisplayName("한 번 맞춘 뒤 다시 돌려도 아무것도 바뀌지 않고 0 을 돌려준다")
  void idempotent_second_run() {
    long issue = startedIssue();
    depart(issue);
    startFrom(issue);
    round();
    int revision = runRevision(issue);

    startFrom(issue);
    assertThat(round()).isZero();

    assertThat(runRevision(issue)).isEqualTo(revision);
    assertThat(assigneeEvents(issue)).hasSize(1);
  }

  @Test
  @DisplayName("한 이슈의 정리가 실패해도 다른 이슈는 정리된다")
  void failure_in_one_issue_does_not_block_other() {
    long first = startedIssue();
    long second = startedIssue();
    depart(first);
    depart(second);
    doThrow(new RuntimeException("실패 흉내"))
        .when(bridge)
        .onIssueAssigneesRemoved(eq(first), any(), any());
    startFrom(first);

    assertThat(round()).isEqualTo(1);

    assertThat(visitAssignees(first)).containsExactly(bot);
    assertThat(visitAssignees(second)).isEmpty();
  }

  @Test
  @DisplayName("다른 테넌트 회차는 이 테넌트 행을 바꾸지 않는다")
  void tenant_isolation() {
    long issue = startedIssue();
    depart(issue);
    startFrom(issue);

    // 테넌트 2 의 회차 — RLS 로 테넌트 1 행이 보이지 않아 그대로여야 한다.
    TenantContext.set(2L);
    try {
      reconciler.reconcileTenant();
    } finally {
      TenantContext.set(1L);
    }
    assertThat(visitAssignees(issue)).containsExactly(bot);
    assertThat(assigneeEvents(issue)).isEmpty();

    startFrom(issue);
    assertThat(round()).isEqualTo(1);
    assertThat(visitAssignees(issue)).isEmpty();
  }

  @Test
  @DisplayName("한 회차는 상한(2) 이슈까지만 맞추고 나머지는 다음 회차가 맞춘다")
  void batch_limit_then_rest_next_round() {
    long a = startedIssue();
    long b = startedIssue();
    long c = startedIssue();
    for (long issue : List.of(a, b, c)) depart(issue);
    startFrom(a);

    assertThat(round()).isEqualTo(2);
    assertThat(visitAssignees(a)).isEmpty();
    assertThat(visitAssignees(b)).isEmpty();
    assertThat(visitAssignees(c)).containsExactly(bot);

    round();
    assertThat(visitAssignees(c)).isEmpty();
  }

  @Test
  @DisplayName("앞쪽 이슈가 계속 실패해도 다음 회차는 뒤쪽 이슈로 넘어가 굶기지 않는다")
  void unfixable_front_does_not_starve() {
    long a = startedIssue();
    long b = startedIssue();
    long c = startedIssue();
    for (long issue : List.of(a, b, c)) depart(issue);
    doThrow(new RuntimeException("실패 흉내"))
        .when(bridge)
        .onIssueAssigneesRemoved(eq(a), any(), any());
    doThrow(new RuntimeException("실패 흉내"))
        .when(bridge)
        .onIssueAssigneesRemoved(eq(b), any(), any());
    startFrom(a);

    assertThat(round()).isZero();
    assertThat(round()).isEqualTo(1);

    assertThat(visitAssignees(c)).isEmpty();
    assertThat(visitAssignees(a)).containsExactly(bot);
  }

  @Test
  @DisplayName("끝까지 닿으면 다음 회차는 처음부터 다시 훑어 앞서 실패한 이슈를 맞춘다")
  void wraps_to_start_after_reaching_end() {
    long a = startedIssue();
    long b = startedIssue();
    long c = startedIssue();
    for (long issue : List.of(a, b, c)) depart(issue);
    doThrow(new RuntimeException("한 번만 실패"))
        .doCallRealMethod()
        .when(bridge)
        .onIssueAssigneesRemoved(eq(a), any(), any());
    startFrom(a);

    round(); // a 실패, b 정리 — 상한만큼 읽어 커서는 b 뒤
    round(); // c 정리 — 상한보다 적게 읽어 커서가 처음으로
    assertThat(visitAssignees(a)).containsExactly(bot);
    // 되돌아감 증명 — 커서가 0 이어야 다음 회차가 처음부터 읽는다.
    assertThat(reconciler.cursor(1L)).isZero();
    // 다른 시험의 잔여 데이터가 3회차 앞자리를 차지하지 않게 이 시험 이슈부터 읽는다.
    startFrom(a);

    round(); // 처음부터 — a 가 이번엔 정리된다
    assertThat(visitAssignees(a)).isEmpty();
  }

  /** 맞추기 한 회차를 테넌트 1 로 돌린다. */
  private int round() {
    TenantContext.set(1L);
    return reconciler.reconcileTenant();
  }

  /** 이 시험이 만든 이슈부터 훑게 커서를 둔다 — 다른 시험의 잔여 데이터가 상한·순서 단언을 흔들지 않게 한다. */
  private void startFrom(long firstIssue) {
    reconciler.setCursor(1L, firstIssue - 1);
  }

  private List<Long> visitAssignees(long issue) {
    return Arrays.asList(lastVisit(issue).get(NODE_RUN.ASSIGNEE_IDS));
  }

  private int runRevision(long issue) {
    return dsl.select(WORKFLOW_RUN.REVISION)
        .from(WORKFLOW_RUN)
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .fetchSingle(WORKFLOW_RUN.REVISION);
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

  /** 탈퇴 정리가 놓친 상태 — 이슈 담당 행과 구성원 행을 이벤트 없이 직접 지운다. */
  private void depart(long issue) {
    dsl.deleteFrom(ISSUE_ASSIGNEE).where(ISSUE_ASSIGNEE.ISSUE_ID.eq(issue)).execute();
    projectMemberRepository.delete(projectId, bot);
    projectMemberRepository.delete(projectId, bot2);
  }

  /** 이슈 지금 방문의 노드 담당을 직접 바꾼다. */
  private void setVisitAssignees(long issue, long... ids) {
    dsl.update(NODE_RUN)
        .set(NODE_RUN.ASSIGNEE_IDS, Arrays.stream(ids).boxed().toArray(Long[]::new))
        .where(NODE_RUN.ID.eq(lastVisit(issue).get(NODE_RUN.ID)))
        .execute();
  }

  /** 트랜잭션·테넌트 안에서 대상을 조회하고 이 시험이 만든 이슈로 거른다. */
  private List<DepartureCandidate> candidates(long after, int limit, long... mine) {
    List<DepartureCandidate> all =
        callInTenant(1L, () -> runRepository.findDepartureCandidates(after, limit));
    return all.stream().filter(d -> Arrays.stream(mine).anyMatch(m -> m == d.issueId())).toList();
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
    // 한 시험에서 이슈를 여럿 시작해도 워크플로우는 한 번만 게시한다.
    if (wfId == null) {
      wfId = publish(yaml());
    }
    long wf = wfId;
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
    users.add(id);
    return id;
  }

  private long human() {
    long id = withMembership(TestFixtures.createHuman(dsl));
    TestFixtures.grantRole(dsl, id, "USER");
    users.add(id);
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
