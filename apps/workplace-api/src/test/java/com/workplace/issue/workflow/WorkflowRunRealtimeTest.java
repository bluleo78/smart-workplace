package com.workplace.issue.workflow;

import static com.workplace.jooq.Tables.AUDIT_LOG;
import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.PROJECT;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.WORKFLOW_RUN;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;

import com.workplace.global.realtime.ResourceChangedEvent;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.outbound.WorkflowRunChangeNotifier;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.service.IssueTypeService;
import com.workplace.issue.service.OpenScenario;
import com.workplace.issue.workflow.dto.CreateWorkflowRequest;
import com.workplace.issue.workflow.dto.UpdateWorkflowRequest;
import com.workplace.issue.workflow.service.WorkflowDefinitionService;
import com.workplace.project.outbound.ProjectAudienceResolver;
import com.workplace.project.repository.ProjectIssueSequenceRepository;
import com.workplace.support.IntegrationTestBase;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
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
import tools.jackson.databind.ObjectMapper;

/**
 * WP-2289 워크플로우 실행 실시간 {@code resource.changed(workflow-run)} 발행 시험.
 *
 * <p>이벤트는 커밋 직전(beforeCommit)에 나가므로 시험 트랜잭션에 합류하면 확인할 수 없다 — 요청이 스스로 커밋·롤백하게 두는 비트랜잭션 시험이다({@link
 * WorkflowAssignStartRollbackTest} 와 같은 시드·정리). 시작은 created, 이동은 updated 로 실행당 1건, 낡은 revision
 * 이동(409 롤백)은 0건, 트랜잭션 밖 호출은 즉시 1건임을 본다.
 */
@RecordApplicationEvents
class WorkflowRunRealtimeTest extends IntegrationTestBase {

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired JwtTokenProvider jwt;
  @Autowired WorkflowDefinitionService definitionService;
  @Autowired IssueTypeService issueTypeService;
  @Autowired IssueRepository issueRepository;
  @Autowired ProjectIssueSequenceRepository sequenceRepository;
  @Autowired WorkflowRunChangeNotifier notifier;
  @Autowired ApplicationEvents events;

  private OpenScenario.Result s;
  private long workflowId;

  /** 커밋된 프로젝트(owner·member)·member 가 일하는 사람 노드 하나짜리 켠 정의·담당 없는 이슈. */
  @BeforeEach
  void seed() {
    s =
        callInTenant(
            1L,
            () ->
                OpenScenario.createTeam(
                    baseDsl, issueTypeService, issueRepository, sequenceRepository, 1L));
    callInTenant(
        1L,
        () -> {
          for (long id : List.of(s.ownerId(), s.memberId())) {
            withMembership(id);
            grantUserRole(id);
          }
          return null;
        });
    String yaml =
        """
        schema: genia/workflow@1
        name: 실시간
        roles:
          worker: { members: ["%s", "%s"] }
        nodes:
          start: { type: start }
          work: { type: human_task, role: worker, outcomes: { done: { to: end } } }
          end: { type: end }
        start:
          - { when: { assigneeRole: worker }, to: work }
        """
            .formatted(username(s.memberId()), username(s.ownerId()));
    workflowId =
        callInTenant(
            1L,
            () -> {
              long id =
                  definitionService
                      .create(s.project().id(), new CreateWorkflowRequest("실시간", yaml), s.ownerId())
                      .id();
              definitionService.publish(id, null, false, s.ownerId());
              definitionService.update(id, new UpdateWorkflowRequest(true, null), s.ownerId());
              return id;
            });
  }

  /** 이 시험이 만든 행만 치운다. */
  @AfterEach
  void cleanup() {
    if (s == null) {
      return;
    }
    cleanupInTenant(
        1L,
        () -> {
          baseDsl.deleteFrom(WORKFLOW_RUN).where(WORKFLOW_RUN.ISSUE_ID.eq(s.issueId())).execute();
          baseDsl.deleteFrom(ISSUE).where(ISSUE.PROJECT_ID.eq(s.project().id())).execute();
          baseDsl.deleteFrom(PROJECT).where(PROJECT.ID.eq(s.project().id())).execute();
          List<Long> users = List.of(s.ownerId(), s.memberId(), s.reporterId(), s.strangerId());
          baseDsl.deleteFrom(AUDIT_LOG).where(AUDIT_LOG.USER_ID.in(users)).execute();
          baseDsl.deleteFrom(USER).where(USER.ID.in(users)).execute();
        });
  }

  @Test
  @DisplayName(
      "시작은 created 1건, 사람 이동은 updated 1건 — ids=[runId]·attrs 가 계약대로, 낡은 revision 이동(409)은 0건")
  void startMoveAndStale() throws Exception {
    events.clear();
    // 담당 지정 + 바로 시작 — 시작 시 RUN_STARTED 등 여러 줄이 쌓여도 실행당 1건.
    Map<String, Object> assign = new LinkedHashMap<>();
    assign.put("userIds", List.of(s.memberId()));
    assign.put("startWorkflowId", workflowId);
    send(
        put("/api/v1/projects/" + s.projectKey() + "/issues/" + s.issueNumber() + "/assignees"),
        assign,
        s.ownerId(),
        200);
    TenantContext.clear();

    long runId =
        callInTenant(
            1L,
            () ->
                baseDsl
                    .select(WORKFLOW_RUN.ID)
                    .from(WORKFLOW_RUN)
                    .where(WORKFLOW_RUN.ISSUE_ID.eq(s.issueId()))
                    .fetchOne(WORKFLOW_RUN.ID));
    int rev = revision();
    List<ResourceChangedEvent> started = runEvents();
    assertThat(started).hasSize(1);
    assertShape(started.getFirst(), ResourceChangedEvent.OP_CREATED, runId, rev);

    // 낡은 revision 으로 이동 → 409 롤백 → 이벤트 없음.
    events.clear();
    send(
        post("/api/v1/issues/" + s.issueId() + "/workflow/move"),
        move(rev + 7, "k1"),
        s.memberId(),
        409);
    TenantContext.clear();
    assertThat(runEvents()).isEmpty();

    // 정상 이동(work → end, 실행 완료) → updated 1건(MOVED+RUN_COMPLETED 여러 줄이어도).
    events.clear();
    send(
        post("/api/v1/issues/" + s.issueId() + "/workflow/move"),
        move(rev, "k2"),
        s.memberId(),
        200);
    TenantContext.clear();
    List<ResourceChangedEvent> moved = runEvents();
    assertThat(moved).hasSize(1);
    assertShape(moved.getFirst(), ResourceChangedEvent.OP_UPDATED, runId, revision());
  }

  @Test
  @DisplayName("트랜잭션 밖에서 changed 를 불러도 예외 없이 즉시 1건 발행한다")
  void outsideTransaction_publishesImmediately() throws Exception {
    Map<String, Object> assign = new LinkedHashMap<>();
    assign.put("userIds", List.of(s.memberId()));
    assign.put("startWorkflowId", workflowId);
    send(
        put("/api/v1/projects/" + s.projectKey() + "/issues/" + s.issueNumber() + "/assignees"),
        assign,
        s.ownerId(),
        200);
    TenantContext.clear();
    long runId =
        callInTenant(
            1L,
            () ->
                baseDsl
                    .select(WORKFLOW_RUN.ID)
                    .from(WORKFLOW_RUN)
                    .where(WORKFLOW_RUN.ISSUE_ID.eq(s.issueId()))
                    .fetchOne(WORKFLOW_RUN.ID));
    events.clear();

    callInTenant(
        1L,
        () -> {
          notifier.changed(runId);
          return null;
        });

    assertThat(runEvents()).hasSize(1);
  }

  @Autowired com.workplace.issue.workflow.repository.WorkflowRunRepository runRepository;
  @Autowired com.workplace.issue.workflow.service.WorkflowAgentWorkBridge bridge;

  @Test
  @DisplayName("멈춤(AI 차단 보고·반응 없음 감시와 같은 suspendVisit 경로) — updated 1건")
  void suspend_emitsOnce() {
    long runId = startRun();
    events.clear();

    suspendRun(runId);

    assertOneUpdated(runId);
  }

  @Test
  @DisplayName("멈춘 실행 다시 시도(RETRY) — updated 1건")
  void retry_emitsOnce() throws Exception {
    long runId = startRun();
    suspendRun(runId);
    events.clear();

    recover("RETRY", null, runId);

    assertOneUpdated(runId);
  }

  @Test
  @DisplayName("관리자 옮기기(MOVE_TO, OVERRIDE_MOVED) — updated 1건")
  void adminOverrideMove_emitsOnce() throws Exception {
    long runId = startRun();
    suspendRun(runId);
    events.clear();

    recover("MOVE_TO", "end", runId);

    assertOneUpdated(runId);
  }

  @Test
  @DisplayName("조치 CANCEL 로 취소 — updated 1건")
  void recoveryCancel_emitsOnce() throws Exception {
    long runId = startRun();
    suspendRun(runId);
    events.clear();

    recover("CANCEL", null, runId);

    assertOneUpdated(runId);
  }

  @Test
  @DisplayName("이슈 닫힘 취소(onIssuesClosed) — updated 1건")
  void issueClosedCancel_emitsOnce() {
    long runId = startRun();
    events.clear();

    callInTenant(
        1L,
        () -> {
          bridge.onIssuesClosed(List.of(s.issueId()));
          return null;
        });

    // 일괄 경로 — 프로젝트당 이벤트 1건(ids=[runId]), 실행이 섞일 수 있어 workflowId·issueId 는 싣지 않는다.
    List<ResourceChangedEvent> got = runEvents();
    assertThat(got).hasSize(1);
    assertThat(got.getFirst().op()).isEqualTo(ResourceChangedEvent.OP_UPDATED);
    assertThat(got.getFirst().scopeId()).isEqualTo(s.project().id());
    assertThat(got.getFirst().ids()).containsExactly(runId);
    assertThat(got.getFirst().attrs())
        .containsEntry("projectKey", s.projectKey())
        .doesNotContainKeys("workflowId", "issueId");
  }

  @Autowired org.springframework.transaction.PlatformTransactionManager txManager;

  @Test
  @DisplayName("안쪽 REQUIRES_NEW 트랜잭션은 바깥 트랜잭션과 알린 실행 집합을 공유하지 않는다 — 각 트랜잭션이 1건씩")
  void requiresNew_doesNotShareSet() {
    long runId = startRun();
    events.clear();

    callInTenant(
        1L,
        () -> {
          var outer = new org.springframework.transaction.support.TransactionTemplate(txManager);
          var inner = new org.springframework.transaction.support.TransactionTemplate(txManager);
          inner.setPropagationBehavior(
              org.springframework.transaction.TransactionDefinition.PROPAGATION_REQUIRES_NEW);
          outer.executeWithoutResult(
              st -> {
                notifier.changed(runId);
                notifier.changed(runId); // 같은 트랜잭션 — 합쳐진다
                inner.executeWithoutResult(in -> notifier.changed(runId)); // 안쪽 — 따로 1건
                notifier.changed(runId); // 바깥 — 이미 알렸으니 합쳐진다
              });
          return null;
        });

    assertThat(runEvents()).hasSize(2);
  }

  @Test
  @DisplayName("노드 담당 바꾸기(reassign) — updated 1건")
  void nodeReassign_emitsOnce() throws Exception {
    long runId = startRun();
    int rev = revision();
    events.clear();
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("nodeKey", "work");
    body.put("expectedRevision", rev);
    body.put("assigneeIds", List.of(s.ownerId()));
    send(post("/api/v1/issues/" + s.issueId() + "/workflow/reassign"), body, s.ownerId(), 200);
    TenantContext.clear();

    assertOneUpdated(runId);
  }

  /** 담당 지정 + 바로 시작으로 실행을 만들고 runId 를 돌려준다(시작 이벤트는 비운다). */
  private long startRun() {
    Map<String, Object> assign = new LinkedHashMap<>();
    assign.put("userIds", List.of(s.memberId()));
    assign.put("startWorkflowId", workflowId);
    try {
      send(
          put("/api/v1/projects/" + s.projectKey() + "/issues/" + s.issueNumber() + "/assignees"),
          assign,
          s.ownerId(),
          200);
    } catch (Exception e) {
      throw new IllegalStateException(e);
    }
    TenantContext.clear();
    return callInTenant(
        1L,
        () ->
            baseDsl
                .select(WORKFLOW_RUN.ID)
                .from(WORKFLOW_RUN)
                .where(WORKFLOW_RUN.ISSUE_ID.eq(s.issueId()))
                .fetchOne(WORKFLOW_RUN.ID));
  }

  /** 지금 방문을 suspendVisit 으로 멈춘다(커밋 포함) — 반응 없음 감시·차단 보고가 쓰는 쓰기 본체. */
  private void suspendRun(long runId) {
    callInTenant(
        1L,
        () -> {
          var run = runRepository.findRun(runId).orElseThrow();
          var visit =
              com.workplace.issue.workflow.repository.NodeRunRow.latestVisit(
                  runRepository.findNodeRuns(runId), run.currentNode());
          boolean ok =
              bridge.suspendVisit(
                  run,
                  visit,
                  "NODE_UNRESPONSIVE",
                  Map.of("nodeRunId", visit.id(), "node", visit.nodeKey()),
                  "반응 없음",
                  null,
                  java.time.Instant.now());
          assertThat(ok).isTrue();
          return null;
        });
  }

  /** 관리자(owner)가 조치 REST 를 부른다 — 지금 revision 을 기대값으로 보낸다. */
  private void recover(String action, String toNode, long runId) throws Exception {
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("action", action);
    if (toNode != null) body.put("toNode", toNode);
    body.put("expectedRevision", revision());
    send(post("/api/v1/issues/" + s.issueId() + "/workflow/recover"), body, s.ownerId(), 200);
    TenantContext.clear();
  }

  /** workflow-run 이벤트가 정확히 1건, updated·ids=[runId]·attrs 가 지금 revision 으로 계약대로임을 본다. */
  private void assertOneUpdated(long runId) {
    List<ResourceChangedEvent> got = runEvents();
    assertThat(got).hasSize(1);
    assertShape(got.getFirst(), ResourceChangedEvent.OP_UPDATED, runId, revision());
  }

  /** 기록된 이벤트 중 workflow-run 만. */
  private List<ResourceChangedEvent> runEvents() {
    return events.stream(ResourceChangedEvent.class)
        .filter(e -> WorkflowRunChangeNotifier.RESOURCE_WORKFLOW_RUN.equals(e.resource()))
        .toList();
  }

  /** 이벤트 모양 — 프로젝트 범위·ids·attrs. */
  private void assertShape(ResourceChangedEvent e, String op, long runId, int rev) {
    assertThat(e.op()).isEqualTo(op);
    assertThat(e.scopeType()).isEqualTo(ProjectAudienceResolver.SCOPE);
    assertThat(e.scopeId()).isEqualTo(s.project().id());
    assertThat(e.ids()).containsExactly(runId);
    assertThat(e.attrs())
        .containsEntry("projectKey", s.projectKey())
        .containsEntry("issueId", s.issueId())
        .containsEntry("issueNumber", s.issueNumber())
        .containsEntry("workflowId", workflowId)
        .doesNotContainKey("revision");
  }

  /** 이동 요청 본문. */
  private Map<String, Object> move(int expectedRevision, String key) {
    Map<String, Object> mv = new LinkedHashMap<>();
    mv.put("fromNode", "work");
    mv.put("outcome", "done");
    mv.put("expectedRevision", expectedRevision);
    mv.put("idempotencyKey", key);
    return mv;
  }

  /** 커밋된 실행의 지금 revision. */
  private int revision() {
    return callInTenant(
        1L,
        () ->
            baseDsl
                .select(WORKFLOW_RUN.REVISION)
                .from(WORKFLOW_RUN)
                .where(WORKFLOW_RUN.ISSUE_ID.eq(s.issueId()))
                .fetchOne(WORKFLOW_RUN.REVISION));
  }

  /** 사용자 이름(워크플로우 역할 구성원 표기용). */
  private String username(long id) {
    return callInTenant(
        1L,
        () ->
            baseDsl.select(USER.USERNAME).from(USER).where(USER.ID.eq(id)).fetchSingle().value1());
  }

  /** 요청을 보내고 상태를 확인한다. */
  private void send(MockHttpServletRequestBuilder req, Object body, long caller, int status)
      throws Exception {
    req.contentType(MediaType.APPLICATION_JSON)
        .content(om.writeValueAsString(body))
        .header("Authorization", "Bearer " + jwt.generateAccessToken(caller, "u-" + caller, 1L));
    var response = mvc.perform(req).andReturn().getResponse();
    assertThat(response.getStatus())
        .as("%s", response.getContentAsString(StandardCharsets.UTF_8))
        .isEqualTo(status);
  }
}
