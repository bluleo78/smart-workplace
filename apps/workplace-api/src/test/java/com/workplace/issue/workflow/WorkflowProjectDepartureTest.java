package com.workplace.issue.workflow;

import static com.workplace.jooq.Tables.AGENT_WORK;
import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_ASSIGNEE;
import static com.workplace.jooq.Tables.NODE_RUN;
import static com.workplace.jooq.Tables.NOTIFICATION;
import static com.workplace.jooq.Tables.PROJECT;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.WORKFLOW_RUN;
import static com.workplace.jooq.Tables.WORKFLOW_RUN_EVENT;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.exception.InvalidAssigneeForProjectException;
import com.workplace.issue.outbound.ProjectAssigneesDepartedEvent;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.service.IssueAssigneeService;
import com.workplace.issue.workflow.service.WorkflowDepartureCleanup;
import com.workplace.issue.workflow.service.WorkflowTriggerExecutorConfig;
import com.workplace.project.dto.AddMemberRequest;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.dto.ProjectRow;
import com.workplace.project.repository.ProjectMemberRepository;
import com.workplace.project.repository.ProjectRepository;
import com.workplace.project.service.ProjectMemberDeparture;
import com.workplace.project.service.ProjectService;
import com.workplace.support.AsyncPools;
import com.workplace.support.IntegrationTestBase;
import com.workplace.support.RowLockWaits;
import com.workplace.support.TestFixtures;
import java.nio.charset.StandardCharsets;
import java.sql.SQLException;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executor;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import org.jooq.DSLContext;
import org.jooq.Record;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.dao.PessimisticLockingFailureException;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/**
 * WP-2413 프로젝트에서 나간 AI 를 워크플로우 노드 담당에서도 뺀다 — 멤버 제거(실제 서비스 경로)와 여러 사람이 한꺼번에 빠지는 {@link
 * ProjectMemberDeparture#cleanupIfGone}(부서 제거·정지가 부르는 같은 메서드)를 본다. 시드는 {@link
 * WorkflowIssueAssigneeRemovalTest} 와 같다.
 *
 * <p>노드 담당 정리는 탈퇴 트랜잭션이 <b>커밋된 뒤</b> 워크플로우 실행기의 새 트랜잭션에서 돈다(탈퇴 트랜잭션 안에서 이슈·실행 행을 잠그면 담당 교체·이동과 잠금
 * 순서가 뒤집혀 교착한다). 그래서 이 클래스는 시험 트랜잭션 없이 실제로 커밋하고, 탈퇴 뒤 실행기가 빌 때까지 기다린 다음 단언하며, 만든 행은
 * {@code @AfterEach} 에서 지운다. 담당 교체와 멤버 제거가 동시에 도는 두 스레드 경합(교착 없음)도 여기서 본다.
 */
class WorkflowProjectDepartureTest extends IntegrationTestBase {

  private static final String API = "/api/v1";

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwt;
  @Autowired ProjectService projectService;
  @Autowired ProjectRepository projectRepository;
  @Autowired ProjectMemberRepository projectMemberRepository;
  @Autowired ProjectMemberDeparture departure;
  @Autowired IssueAssigneeService assigneeService;
  @Autowired IssueRepository issueRepository;
  @Autowired WorkflowDepartureCleanup departureCleanup;

  /** 탈퇴 뒤 노드 담당 정리가 도는 실행기 — 단언 전에 빌 때까지 기다린다. */
  @Autowired
  @Qualifier(WorkflowTriggerExecutorConfig.EXECUTOR)
  Executor workflowExecutor;

  /** 이 시험이 만든 사용자 — 정리용. */
  private final List<Long> users = new ArrayList<>();

  private long pm;
  private long lead;
  private long bot;
  private long bot2;
  private long outsider;
  private String key;
  private long projectId;
  private Long wfId;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    pm = human();
    lead = human();
    key = uniqueProjectKey("WD");
    projectId = projectService.create(pm, new CreateProjectRequest(key, "탈퇴", "x", "TEAM")).id();
    TenantContext.set(1L);
    projectService.addMember(pm, key, new AddMemberRequest(lead, "MEMBER"));
    bot = agent();
    bot2 = agent();
    outsider = agent();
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
          dsl.deleteFrom(NOTIFICATION).where(NOTIFICATION.RECIPIENT_ID.in(users)).execute();
          dsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.in(users)).execute();
          dsl.deleteFrom(USER).where(USER.ID.in(users)).execute();
        });
    TenantContext.clear();
  }

  /** 멤버 제거(서비스 경로, 자기 트랜잭션) 뒤 커밋 뒤 정리가 끝날 때까지 기다린다. */
  private void removeMember(long userId) {
    TenantContext.set(1L);
    projectService.removeMember(pm, key, userId);
    AsyncPools.awaitIdle(workflowExecutor);
  }

  /** cleanupIfGone 을 커밋되는 트랜잭션에서 부르고 커밋 뒤 정리가 끝날 때까지 기다린다 — 그 전에 멤버 행을 지운다(부서 제거와 같은 순서). */
  private void departInTx(List<Long> gone, Long actorId) {
    callInTenant(
        1L,
        () -> {
          for (long id : gone) projectMemberRepository.delete(projectId, id);
          departure.cleanupIfGone(project(), gone, actorId);
          return null;
        });
    TenantContext.set(1L);
    AsyncPools.awaitIdle(workflowExecutor);
  }

  @Test
  @DisplayName("멤버 제거: 노드 담당 AI 가 방문 담당에서 빠지고 이벤트 1건, 이슈 담당에서도 빠진다")
  void member_removal_drops_node_agent_and_records_event() {
    long issue = startedIssue();
    int rev = runRevision(issue);

    removeMember(bot);

    assertThat(lastVisit(issue).get(NODE_RUN.ASSIGNEE_IDS)).isEmpty();
    // WP-3243: 담당 변경 +1, 담당 없음 멈춤 +1
    assertThat(runRevision(issue)).isEqualTo(rev + 2);
    List<Record> evs = assigneeEvents(issue);
    assertThat(evs).hasSize(1);
    assertThat(payload(evs.getFirst()).get("reason").asString())
        .isEqualTo("ISSUE_ASSIGNEE_REMOVED");
    // 행위자: 멤버를 뺀 사람(pm) — 이벤트 칸과 payload 둘 다
    assertThat(evs.getFirst().get(WORKFLOW_RUN_EVENT.ACTOR_ID)).isEqualTo(pm);
    assertThat(payload(evs.getFirst()).get("actor").asLong()).isEqualTo(pm);
    assertThat(issueAssignees(issue)).doesNotContain(bot);
  }

  @Test
  @DisplayName("여러 사람이 한꺼번에 빠져도(cleanupIfGone) 이슈 둘 모두에서 노드 담당 AI 가 빠진다")
  void departure_clears_every_active_issue() {
    long a = startedIssue();
    long b = startedIssue();
    // 이슈 b 의 노드 담당에 bot2 도 둔다 — 두 AI 가 한 번에 빠져 revision 은 한 번만 오른다.
    dsl.update(NODE_RUN)
        .set(NODE_RUN.ASSIGNEE_IDS, new Long[] {bot, bot2})
        .where(NODE_RUN.ID.eq(lastVisit(b).get(NODE_RUN.ID)))
        .execute();
    TestFixtures.seedAssignees(dsl, pm, b, bot2);
    int revB = runRevision(b);

    departInTx(List.of(bot, bot2), pm);

    assertThat(lastVisit(a).get(NODE_RUN.ASSIGNEE_IDS)).isEmpty();
    assertThat(lastVisit(b).get(NODE_RUN.ASSIGNEE_IDS)).isEmpty();
    assertThat(runRevision(b)).isEqualTo(revB + 2); // 담당 변경 +1, 담당 없음 멈춤 +1 (WP-3243)
    assertThat(assigneeEvents(a)).hasSize(1);
    assertThat(assigneeEvents(b)).hasSize(1);
    assertThat(issueAssignees(a)).isEmpty();
    assertThat(issueAssignees(b)).isEmpty();
  }

  @Test
  @DisplayName("탈퇴 커밋과 정리 사이 다시 구성원이 된 AI 는 노드 담당에 남고, 여전히 빠진 AI 만 빠진다")
  void rejoined_member_stays_on_node() {
    long issue = startedIssue();
    dsl.update(NODE_RUN)
        .set(NODE_RUN.ASSIGNEE_IDS, new Long[] {bot, bot2})
        .where(NODE_RUN.ID.eq(lastVisit(issue).get(NODE_RUN.ID)))
        .execute();
    // bot2 는 구성원에서 빠진 채, bot 은 (탈퇴 뒤 다시 추가돼) 구성원인 채로 정리가 돈다.
    projectMemberRepository.delete(projectId, bot2);
    var event =
        new ProjectAssigneesDepartedEvent(1L, projectId, pm, Map.of(issue, List.of(bot, bot2)));

    departureCleanup.run(event);

    assertThat(lastVisit(issue).get(NODE_RUN.ASSIGNEE_IDS)).containsExactly(bot);
  }

  @Test
  @DisplayName("실행 없는 이슈의 담당 AI 탈퇴: 이벤트 없음, 이슈 담당만 빠진다")
  void departure_without_run_unchanged() {
    long issue = issueRow(bot);

    removeMember(bot);

    assertThat(issueAssignees(issue)).isEmpty();
    assertThat(dsl.fetchCount(WORKFLOW_RUN, WORKFLOW_RUN.ISSUE_ID.eq(issue))).isZero();
    assertThat(assigneeEvents(issue)).isEmpty();
  }

  @Test
  @DisplayName("노드 담당이 아닌 AI 의 탈퇴: revision·이벤트 그대로, 노드 담당 유지")
  void departure_of_non_node_agent_unchanged() {
    long issue = startedIssue();
    dsl.update(NODE_RUN)
        .set(NODE_RUN.ASSIGNEE_IDS, new Long[] {bot2})
        .where(NODE_RUN.ID.eq(lastVisit(issue).get(NODE_RUN.ID)))
        .execute();
    TestFixtures.seedAssignees(dsl, pm, issue, outsider);
    int rev = runRevision(issue);

    removeMember(outsider);

    assertThat(runRevision(issue)).isEqualTo(rev);
    assertThat(assigneeEvents(issue)).isEmpty();
    assertThat(lastVisit(issue).get(NODE_RUN.ASSIGNEE_IDS)).containsExactly(bot2);
    assertThat(issueAssignees(issue)).doesNotContain(outsider);
  }

  @Test
  @DisplayName("노드 담당 사람은 탈퇴해도 노드 담당에 그대로 남는다")
  void human_node_assignee_stays_on_departure() {
    long issue = startedIssue();
    TestFixtures.seedAssignees(dsl, pm, issue, lead);
    dsl.update(NODE_RUN)
        .set(NODE_RUN.ASSIGNEE_IDS, new Long[] {bot, lead})
        .where(NODE_RUN.ID.eq(lastVisit(issue).get(NODE_RUN.ID)))
        .execute();
    int rev = runRevision(issue);

    removeMember(lead);

    assertThat(lastVisit(issue).get(NODE_RUN.ASSIGNEE_IDS)).containsExactly(bot, lead);
    assertThat(runRevision(issue)).isEqualTo(rev);
    assertThat(assigneeEvents(issue)).isEmpty();
    assertThat(issueAssignees(issue)).containsExactly(bot);
  }

  @Test
  @DisplayName("삭제 표시된 이슈의 담당 AI 가 탈퇴해도 예외 없이 담당 행이 지워진다")
  void deleted_issue_assignee_removed_without_error() {
    long issue = issueRow(bot);
    dsl.update(ISSUE)
        .set(ISSUE.DELETED_AT, OffsetDateTime.now(ZoneOffset.UTC))
        .where(ISSUE.ID.eq(issue))
        .execute();

    removeMember(bot);

    assertThat(issueAssignees(issue)).isEmpty();
  }

  @Test
  @DisplayName("요청 밖 정리(cleanupIfGone 행위자 null)면 노드 담당 이벤트의 행위자도 비어 「시스템」으로 남는다")
  void system_departure_records_null_actor() {
    long issue = startedIssue();

    departInTx(List.of(bot), null);

    assertThat(lastVisit(issue).get(NODE_RUN.ASSIGNEE_IDS)).isEmpty();
    List<Record> evs = assigneeEvents(issue);
    assertThat(evs).hasSize(1);
    assertThat(evs.getFirst().get(WORKFLOW_RUN_EVENT.ACTOR_ID)).isNull();
    assertThat(payload(evs.getFirst()).get("actor").isNull()).isTrue();
  }

  @Test
  @DisplayName("커밋 직전(BEFORE_COMMIT) 리스너 안의 탈퇴 정리(부서 제거·정지 경로)도 커밋 뒤 노드 담당 정리가 돈다")
  void departure_from_before_commit_listener_still_cleans_node() {
    long issue = startedIssue();

    // 부서 제거·정지는 BEFORE_COMMIT 리스너에서 cleanupIfGone 을 부른다 — 같은 단계(beforeCommit 동기화)에서 불러, 이미 커밋 단계에
    // 들어선
    // 트랜잭션이 낸 이벤트도 AFTER_COMMIT 리스너에 닿는지 본다.
    callInTenant(
        1L,
        () -> {
          TransactionSynchronizationManager.registerSynchronization(
              new TransactionSynchronization() {
                @Override
                public void beforeCommit(boolean readOnly) {
                  projectMemberRepository.delete(projectId, bot);
                  departure.cleanupIfGone(project(), List.of(bot), null);
                }
              });
          return null;
        });
    TenantContext.set(1L);
    AsyncPools.awaitIdle(workflowExecutor);

    assertThat(issueAssignees(issue)).doesNotContain(bot);
    assertThat(lastVisit(issue).get(NODE_RUN.ASSIGNEE_IDS)).isEmpty();
    assertThat(assigneeEvents(issue)).hasSize(1);
  }

  // ───────────── 담당 교체와 멤버 제거의 동시 실행(교착 없음) ─────────────

  @Test
  @DisplayName("담당 교체가 이슈 행을 잠근 채 멤버 제거가 와도 제거는 기다리지 않고 끝나고, 교체는 교착 없이 4xx — AI 는 어디에도 남지 않는다")
  void replace_holding_issue_vs_member_removal_no_deadlock() throws Exception {
    long issue = startedIssue();
    int number = issueNumber(issue);
    CountDownLatch issueLocked = new CountDownLatch(1);
    CountDownLatch go = new CountDownLatch(1);
    ExecutorService pool = Executors.newFixedThreadPool(2);
    try {
      // A: 담당 교체와 같은 첫 잠금(이슈 행)을 잡고 멈췄다가, 같은 트랜잭션에서 bot 을 남기는 교체를 한다.
      // 고치기 전에는 제거(B)가 project_member(bot) 를 지운 뒤 이 이슈 행을 기다리고, A 의 교체가 project_member(bot) 공유
      // 잠금에서 B 를 기다려 40P01 이 났다.
      Future<Object> a =
          pool.submit(
              () -> {
                TenantContext.set(1L);
                try {
                  return new TransactionTemplate(txManager)
                      .execute(
                          st -> {
                            issueRepository
                                .findByProjectAndNumberForUpdate(projectId, number)
                                .orElseThrow();
                            issueLocked.countDown();
                            // 상한은 main 이 B 를 기다리는 시간(15초)보다 넉넉히 — 먼저 풀려 B 의 대기 판정이 흐려지지 않게.
                            try {
                              if (!go.await(60, TimeUnit.SECONDS)) {
                                throw new IllegalStateException("go 신호가 오지 않았다");
                              }
                            } catch (InterruptedException e) {
                              Thread.currentThread().interrupt();
                              throw new IllegalStateException(e);
                            }
                            return assigneeService.replace(pm, key, number, List.of(bot, lead));
                          });
                } catch (RuntimeException e) {
                  return e;
                } finally {
                  TenantContext.clear();
                }
              });
      if (!issueLocked.await(30, TimeUnit.SECONDS)) {
        throw new AssertionError("A 가 이슈 행을 잠그지 못했다: " + (a.isDone() ? a.get() : "진행 중"));
      }
      // B: 같은 AI 를 프로젝트에서 뺀다 — 이슈 행을 잠그지 않으므로 A 를 기다리지 않고 끝나야 한다.
      Future<Object> b =
          pool.submit(
              () -> {
                TenantContext.set(1L);
                try {
                  projectService.removeMember(pm, key, bot);
                  return "removed";
                } catch (RuntimeException e) {
                  return e;
                } finally {
                  TenantContext.clear();
                }
              });
      Object removed;
      try {
        removed = b.get(15, TimeUnit.SECONDS);
      } catch (TimeoutException e) {
        // 제거가 A 의 이슈 잠금을 기다린다(고치기 전 동작) — A 를 풀어 결과를 보이고 실패시킨다.
        go.countDown();
        Object ra = a.get(30, TimeUnit.SECONDS);
        Object rb = b.get(30, TimeUnit.SECONDS);
        throw new AssertionError("멤버 제거가 이슈 행 잠금을 기다렸다 — A=" + ra + " B=" + rb);
      }
      go.countDown();
      Object replaced = a.get(30, TimeUnit.SECONDS);

      assertNoLockFailure(removed);
      assertNoLockFailure(replaced);
      assertThat(removed).isEqualTo("removed");
      // bot 은 이미 구성원이 아니라 교체는 정상 거절(400 계열)로 끝나고 아무것도 바꾸지 않는다.
      assertThat(replaced).isInstanceOf(InvalidAssigneeForProjectException.class);
    } finally {
      go.countDown();
      pool.shutdownNow();
      pool.awaitTermination(30, TimeUnit.SECONDS);
    }
    TenantContext.set(1L);
    AsyncPools.awaitIdle(workflowExecutor);
    assertBotGoneEverywhere(issue);
  }

  @Test
  @DisplayName("담당 교체(bot 유지)가 먼저 커밋 전이면 멤버 제거가 기다렸다가 끝나고, 커밋 뒤 정리로 AI 가 노드 담당에서도 빠진다")
  void replace_first_then_member_removal_consistent() throws Exception {
    long issue = startedIssue();
    int number = issueNumber(issue);

    Object removed =
        RowLockWaits.race(
            txManager,
            1L,
            () -> assigneeService.replace(pm, key, number, List.of(bot, lead)),
            () -> {
              projectService.removeMember(pm, key, bot);
              return "removed";
            });

    assertNoLockFailure(removed);
    assertThat(removed).isEqualTo("removed");
    TenantContext.set(1L);
    AsyncPools.awaitIdle(workflowExecutor);
    assertBotGoneEverywhere(issue);
    // 사람(lead)은 교체로 들어간 이슈 담당에 그대로 남는다.
    assertThat(issueAssignees(issue)).containsExactly(lead);
  }

  /** bot 이 프로젝트 구성원·이슈 담당·노드 담당 어디에도 없다. */
  private void assertBotGoneEverywhere(long issue) {
    assertThat(projectMemberRepository.find(projectId, bot)).isEmpty();
    assertThat(issueAssignees(issue)).doesNotContain(bot);
    assertThat(lastVisit(issue).get(NODE_RUN.ASSIGNEE_IDS)).doesNotContain(bot);
  }

  /** 결과가 교착·잠금 실패(40P01·55P03·40001)가 아님을 본다 — 원인 사슬까지 훑는다. */
  private static void assertNoLockFailure(Object result) {
    for (Throwable t = result instanceof Throwable th ? th : null; t != null; t = t.getCause()) {
      boolean lockFailure =
          t instanceof PessimisticLockingFailureException
              || (t instanceof SQLException sql
                  && List.of("40P01", "55P03", "40001").contains(sql.getSQLState()));
      assertThat(lockFailure).as("잠금 실패: %s", result).isFalse();
    }
  }

  private int issueNumber(long issue) {
    return dsl.select(ISSUE.NUMBER).from(ISSUE).where(ISSUE.ID.eq(issue)).fetchSingle(ISSUE.NUMBER);
  }

  private List<Long> issueAssignees(long issue) {
    return dsl.select(ISSUE_ASSIGNEE.USER_ID)
        .from(ISSUE_ASSIGNEE)
        .where(ISSUE_ASSIGNEE.ISSUE_ID.eq(issue))
        .fetch(ISSUE_ASSIGNEE.USER_ID);
  }

  private ProjectRow project() {
    return projectRepository.findByKey(key).orElseThrow();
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

  private JsonNode payload(Record event) {
    return om.readTree(event.get(WORKFLOW_RUN_EVENT.PAYLOAD).data());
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
