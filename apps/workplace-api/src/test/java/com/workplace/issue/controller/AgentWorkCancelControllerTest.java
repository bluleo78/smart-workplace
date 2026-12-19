package com.workplace.issue.controller;

import static com.workplace.jooq.Tables.AGENT_WORK;
import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_HISTORY;
import static com.workplace.jooq.Tables.WORKFLOW_RUN;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.issue.AgentWorkTestSupport;
import com.workplace.support.TestFixtures;
import java.time.Duration;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpMethod;
import org.springframework.http.ResponseEntity;

/**
 * 끊긴 AI 작업 기록 정리(WP-2690) — 무소식(WORKING)·지난 예정(SCHEDULED) 진행 행을 사람이 취소로 닫는 API. 실제 HTTP 요청으로
 * 권한·409/404 판정, 행·이벤트·이력, 동시성, 상세 응답 플래그를 확인한다.
 */
class AgentWorkCancelControllerTest extends AgentWorkTestSupport {

  private static final String CANCEL_HISTORY = "AGENT_WORK_CANCELED";

  private ResponseEntity<String> cancel(String token, long workerId) {
    return call(
        HttpMethod.POST, issuePath() + "/agent-work/" + workerId + "/cancel", token, null, null);
  }

  /** 무소식(3시간 전 마지막 보고) WORKING 행을 시드한다. */
  private void seedStaleWorking(long workerId) {
    seedActive(issueId, workerId, "WORKING");
    backdate(issueId, workerId, Duration.ofHours(3));
  }

  /** 예정 시각이 3시간 전에 지난 SCHEDULED 행을 시드한다. */
  private void seedOverdueScheduled(long workerId) {
    seedActive(issueId, workerId, "SCHEDULED");
    inTenantRun(
        () ->
            dsl.update(AGENT_WORK)
                .set(AGENT_WORK.NEXT_RUN_AT, OffsetDateTime.now().minusHours(3))
                .where(AGENT_WORK.ISSUE_ID.eq(issueId))
                .and(AGENT_WORK.WORKER_ID.eq(workerId))
                .and(AGENT_WORK.ENDED_AT.isNull())
                .execute());
  }

  /** (이슈, 작업자)의 가장 최근 행 상태 — 정리 뒤 종료 상태를 본다. */
  private String lastState(long workerId) {
    return inTenant(
        () ->
            dsl.select(AGENT_WORK.STATE)
                .from(AGENT_WORK)
                .where(AGENT_WORK.ISSUE_ID.eq(issueId))
                .and(AGENT_WORK.WORKER_ID.eq(workerId))
                .orderBy(AGENT_WORK.ID.desc())
                .limit(1)
                .fetchOne(AGENT_WORK.STATE));
  }

  /** 이 이슈에 남은 「AI 작업 정리」 이력 수. */
  private int cancelHistoryCount() {
    return inTenant(
        () ->
            dsl.fetchCount(
                ISSUE_HISTORY,
                ISSUE_HISTORY
                    .ISSUE_ID
                    .eq(issueId)
                    .and(ISSUE_HISTORY.EVENT_TYPE.eq(CANCEL_HISTORY))));
  }

  /** 프로젝트 멤버(role)인 사람을 더하고 그 사람의 JWT(Bearer) 를 돌려준다. 이슈의 담당·보고자는 아니다. */
  private long addMember(String prefix, String role) {
    long id = addHuman(prefix);
    inTenantRun(() -> projectMemberRepository.insert(projectId, id, role));
    return id;
  }

  private String jwtOf(long userId) {
    return "Bearer " + jwtTokenProvider.generateAccessToken(userId, "u-" + userId, TENANT_ID);
  }

  @Test
  void 무소식_WORKING_행을_담당자가_정리하면_CANCELED() {
    seedStaleWorking(agentId);

    var res = cancel(patToken, agentId);

    assertThat(res.getStatusCode().value()).as(res.getBody()).isEqualTo(200);
    assertThat(json(res).get("canceled").asBoolean()).isTrue();
    assertThat(activeWork(issueId, agentId)).isEmpty();
    assertThat(lastState(agentId)).isEqualTo("CANCELED");
    var endedAt =
        inTenant(
            () ->
                dsl.select(AGENT_WORK.ENDED_AT)
                    .from(AGENT_WORK)
                    .where(AGENT_WORK.ISSUE_ID.eq(issueId))
                    .and(AGENT_WORK.WORKER_ID.eq(agentId))
                    .fetchOne(AGENT_WORK.ENDED_AT));
    assertThat(endedAt).isNotNull();
    // 상태 이력(agent_work_event)에 종료 스냅샷이 한 건 남는다.
    assertThat(eventStates(issueId, agentId)).containsExactly("CANCELED");
  }

  @Test
  void 지난_예정_SCHEDULED_행도_정리된다() {
    seedOverdueScheduled(agentId);

    var res = cancel(patToken, agentId);

    assertThat(res.getStatusCode().value()).as(res.getBody()).isEqualTo(200);
    assertThat(activeWork(issueId, agentId)).isEmpty();
    assertThat(lastState(agentId)).isEqualTo("CANCELED");
    assertThat(cancelHistoryCount()).isEqualTo(1);
  }

  @Test
  void 정상_진행_중_행은_409이고_행은_그대로() {
    seedActive(issueId, agentId, "WORKING");

    var res = cancel(patToken, agentId);

    assertThat(res.getStatusCode().value()).as(res.getBody()).isEqualTo(409);
    assertThat(activeWork(issueId, agentId)).isPresent();
    assertThat(activeWork(issueId, agentId).orElseThrow().state()).isEqualTo("WORKING");
    assertThat(cancelHistoryCount()).isZero();
    assertThat(eventStates(issueId, agentId)).isEmpty();
  }

  @Test
  void 예정_시각이_아직_안_지난_SCHEDULED_는_409() {
    seedActive(issueId, agentId, "SCHEDULED");
    inTenantRun(
        () ->
            dsl.update(AGENT_WORK)
                .set(AGENT_WORK.NEXT_RUN_AT, OffsetDateTime.now().plusHours(1))
                .where(AGENT_WORK.ISSUE_ID.eq(issueId))
                .and(AGENT_WORK.WORKER_ID.eq(agentId))
                .and(AGENT_WORK.ENDED_AT.isNull())
                .execute());

    assertThat(cancel(patToken, agentId).getStatusCode().value()).isEqualTo(409);
    assertThat(activeWork(issueId, agentId)).isPresent();
  }

  @Test
  void 새_보고가_왔으면_409() {
    seedStaleWorking(agentId);
    // 무소식 판정 뒤 AI 가 다시 보고하면(updated_at 갱신) 정리하지 않는다.
    var report = putReport(akToken, TOOL, Map.of("state", "WORKING", "note", "다시 시작"));
    assertOk(report);

    var res = cancel(patToken, agentId);

    assertThat(res.getStatusCode().value()).as(res.getBody()).isEqualTo(409);
    assertThat(activeWork(issueId, agentId)).isPresent();
    assertThat(cancelHistoryCount()).isZero();
  }

  @Test
  void 진행_중_행이_없으면_404() {
    var res = cancel(patToken, agentId);

    assertThat(res.getStatusCode().value()).as(res.getBody()).isEqualTo(404);
    assertThat(cancelHistoryCount()).isZero();
  }

  @Test
  void 닫힌_이슈는_404() {
    seedStaleWorking(agentId);
    inTenantRun(() -> issueService.updateStatus(humanId, projectKey, issueNumber, "DONE"));

    var res = cancel(patToken, agentId);

    assertThat(res.getStatusCode().value()).as(res.getBody()).isEqualTo(404);
    assertThat(cancelHistoryCount()).isZero();
  }

  @Test
  void 권한_작업자_본인은_담당자가_아니어도_정리한다() {
    seedStaleWorking(otherId);

    var res = cancel(otherPatToken, otherId);

    assertThat(res.getStatusCode().value()).as(res.getBody()).isEqualTo(200);
    assertThat(lastState(otherId)).isEqualTo("CANCELED");
  }

  @Test
  void 권한_이슈_보고자는_담당자가_아니어도_정리한다() {
    long reporter = addMember("aw-rep", "MEMBER");
    inTenantRun(
        () ->
            dsl.update(ISSUE)
                .set(ISSUE.REPORTER_ID, reporter)
                .where(ISSUE.ID.eq(issueId))
                .execute());
    seedStaleWorking(agentId);

    var res = cancel(jwtOf(reporter), agentId);

    assertThat(res.getStatusCode().value()).as(res.getBody()).isEqualTo(200);
    assertThat(lastState(agentId)).isEqualTo("CANCELED");
  }

  @Test
  void 권한_프로젝트_OWNER_는_담당자_보고자가_아니어도_정리한다() {
    long owner = addMember("aw-owner", "OWNER");
    seedStaleWorking(agentId);

    var res = cancel(jwtOf(owner), agentId);

    assertThat(res.getStatusCode().value()).as(res.getBody()).isEqualTo(200);
    assertThat(lastState(agentId)).isEqualTo("CANCELED");
  }

  @Test
  void 권한_회사_ADMIN_은_멤버가_아니어도_정리한다() {
    long admin = addHuman("aw-admin");
    inTenantRun(() -> TestFixtures.grantRole(dsl, admin, "ADMIN"));
    seedStaleWorking(agentId);

    var res = cancel(jwtOf(admin), agentId);

    assertThat(res.getStatusCode().value()).as(res.getBody()).isEqualTo(200);
    assertThat(lastState(agentId)).isEqualTo("CANCELED");
  }

  @Test
  void 권한_그_밖의_멤버는_403이고_행은_그대로() {
    seedStaleWorking(agentId);

    var res = cancel(otherPatToken, agentId);

    assertThat(res.getStatusCode().value()).as(res.getBody()).isEqualTo(403);
    assertThat(activeWork(issueId, agentId)).isPresent();
    assertThat(cancelHistoryCount()).isZero();
  }

  @Test
  void 권한_보기_전용_담당자는_403이고_행은_그대로_플래그도_false() {
    // VIEWER 는 담당자여도 데이터를 바꾸지 못한다(WP-3065 리뷰) — 담당자 판정보다 VIEWER 막힘을 먼저 본다.
    long viewer = addMember("aw-vw", "VIEWER");
    inTenantRun(() -> issueAssigneeRepository.add(issueId, viewer, humanId));
    seedStaleWorking(agentId);

    assertThat(flag(jwtOf(viewer))).isFalse();
    var res = cancel(jwtOf(viewer), agentId);

    assertThat(res.getStatusCode().value()).as(res.getBody()).isEqualTo(403);
    assertThat(activeWork(issueId, agentId)).isPresent();
    assertThat(cancelHistoryCount()).isZero();
  }

  @Test
  void 권한_보기_전용_보고자는_403() {
    long viewer = addMember("aw-vw-rep", "VIEWER");
    inTenantRun(
        () ->
            dsl.update(ISSUE).set(ISSUE.REPORTER_ID, viewer).where(ISSUE.ID.eq(issueId)).execute());
    seedStaleWorking(agentId);

    var res = cancel(jwtOf(viewer), agentId);

    assertThat(res.getStatusCode().value()).as(res.getBody()).isEqualTo(403);
    assertThat(activeWork(issueId, agentId)).isPresent();
  }

  @Test
  void 권한_AI_담당자는_남의_기록을_정리하지_못하고_자기_기록은_정리한다() {
    // AI 는 담당자여도 사람(또는 다른 AI)의 끊긴 기록을 정리할 수 없다 — 사람 판단으로 둔다.
    seedStaleWorking(humanId);

    var denied = cancel(akToken, humanId);

    assertThat(denied.getStatusCode().value()).as(denied.getBody()).isEqualTo(403);
    assertThat(activeWork(issueId, humanId)).isPresent();
    assertThat(cancelHistoryCount()).isZero();

    seedStaleWorking(agentId);
    var own = cancel(akToken, agentId);
    assertThat(own.getStatusCode().value()).as(own.getBody()).isEqualTo(200);
    assertThat(lastState(agentId)).isEqualTo("CANCELED");
  }

  @Test
  void 읽을_수_없는_프로젝트는_404() {
    long outsider = addHuman("aw-outsider");
    seedStaleWorking(agentId);

    var res = cancel(jwtOf(outsider), agentId);

    assertThat(res.getStatusCode().value()).as(res.getBody()).isEqualTo(404);
    assertThat(activeWork(issueId, agentId)).isPresent();
  }

  @Test
  void 다른_작업자_행과_이슈_상태는_그대로() {
    seedStaleWorking(agentId);
    // 같은 이슈의 다른 작업자 행 — 예정 시각이 지난 행이어도 요청한 작업자 것만 닫힌다.
    seedOverdueScheduled(otherId);
    String statusBefore = issueStatus();

    var res = cancel(patToken, agentId);

    assertThat(res.getStatusCode().value()).as(res.getBody()).isEqualTo(200);
    assertThat(activeWork(issueId, otherId)).isPresent();
    assertThat(activeWork(issueId, otherId).orElseThrow().state()).isEqualTo("SCHEDULED");
    assertThat(issueStatus()).isEqualTo(statusBefore);
  }

  @Test
  void 이력_한_줄과_행위자() {
    seedStaleWorking(agentId);

    assertOk(cancel(patToken, agentId));

    var rows =
        inTenant(
            () ->
                dsl.select(ISSUE_HISTORY.ACTOR_ID, ISSUE_HISTORY.TO_VALUE)
                    .from(ISSUE_HISTORY)
                    .where(ISSUE_HISTORY.ISSUE_ID.eq(issueId))
                    .and(ISSUE_HISTORY.EVENT_TYPE.eq(CANCEL_HISTORY))
                    .fetch());
    assertThat(rows).hasSize(1);
    assertThat(rows.get(0).value1()).isEqualTo(humanId);
    var payload = json(ResponseEntity.ok(rows.get(0).value2()));
    var worker =
        inTenant(
            () ->
                dsl.select(
                        com.workplace.jooq.Tables.USER.USERNAME,
                        com.workplace.jooq.Tables.USER.NAME)
                    .from(com.workplace.jooq.Tables.USER)
                    .where(com.workplace.jooq.Tables.USER.ID.eq(agentId))
                    .fetchOne());
    assertThat(payload.get("workerUsername").asString()).isEqualTo(worker.value1());
    assertThat(payload.get("workerName").asString()).isEqualTo(worker.value2());
    assertThat(payload.get("fromState").asString()).isEqualTo("WORKING");
  }

  @Test
  void 이력의_fromState_는_SCHEDULED_도_담는다() {
    seedOverdueScheduled(agentId);

    assertOk(cancel(patToken, agentId));

    var to =
        inTenant(
            () ->
                dsl.select(ISSUE_HISTORY.TO_VALUE)
                    .from(ISSUE_HISTORY)
                    .where(ISSUE_HISTORY.ISSUE_ID.eq(issueId))
                    .and(ISSUE_HISTORY.EVENT_TYPE.eq(CANCEL_HISTORY))
                    .fetchOne(ISSUE_HISTORY.TO_VALUE));
    assertThat(json(ResponseEntity.ok(to)).get("fromState").asString()).isEqualTo("SCHEDULED");
  }

  @Test
  void 정리_뒤_다시_보고하면_새_행() {
    seedStaleWorking(agentId);
    long firstId = activeWork(issueId, agentId).orElseThrow().id();
    assertOk(cancel(patToken, agentId));

    var report = putReport(akToken, TOOL, Map.of("state", "WORKING", "note", "재시작"));

    assertOk(report);
    var again = activeWork(issueId, agentId).orElseThrow();
    assertThat(again.id()).isNotEqualTo(firstId);
    assertThat(allStates(issueId, agentId)).containsExactly("CANCELED", "WORKING");
  }

  @Test
  void 동시에_두_번_정리해도_이력은_한_줄() throws Exception {
    seedStaleWorking(agentId);
    ExecutorService pool = Executors.newFixedThreadPool(2);
    try {
      CountDownLatch go = new CountDownLatch(1);
      List<Future<ResponseEntity<String>>> futures = new ArrayList<>();
      for (int i = 0; i < 2; i++) {
        Callable<ResponseEntity<String>> task =
            () -> {
              go.await(10, TimeUnit.SECONDS);
              return cancel(patToken, agentId);
            };
        futures.add(pool.submit(task));
      }
      go.countDown();
      List<Integer> statuses = new ArrayList<>();
      for (var f : futures) statuses.add(f.get(30, TimeUnit.SECONDS).getStatusCode().value());
      assertThat(statuses).contains(200);
      assertThat(statuses.stream().filter(s -> s != 200)).allMatch(s -> s == 404 || s == 409);
      assertThat(statuses.stream().filter(s -> s == 200)).hasSize(1);
    } finally {
      pool.shutdownNow();
    }
    assertThat(cancelHistoryCount()).isEqualTo(1);
    assertThat(eventStates(issueId, agentId)).containsExactly("CANCELED");
  }

  @Test
  void 워크플로우_노드_AI_행을_정리해도_실행은_그대로() {
    // 외부 AI 를 노드 담당으로 둔 워크플로우를 시작해 AI 행(SUBMITTED)이 열리게 한다.
    makeExternal(agentId);
    String yaml =
        """
        schema: genia/workflow@1
        name: 정리 시험
        roles:
          lead: { members: ["%s"] }
          bot: { members: ["%s"] }
        nodes:
          start: { type: start }
          route: { type: decision, default: work }
          work: { type: agent_task, role: bot, instructions: 작업, outcomes: { done: { to: end } } }
          end: { type: end }
        start:
          - { when: { assigneeRole: lead }, to: route }
        """
            .formatted(username(humanId), username(agentId));
    var created =
        call(
            HttpMethod.POST,
            "/api/v1/projects/" + projectId + "/workflows",
            jwtToken,
            Map.of("name", "정리 시험", "yaml", yaml),
            null);
    assertThat(created.getStatusCode().value()).as(created.getBody()).isEqualTo(201);
    long wf = json(created).get("id").asLong();
    assertOk(call(HttpMethod.POST, "/api/v1/workflows/" + wf + "/publish", jwtToken, null, null));
    assertOk(
        call(HttpMethod.PATCH, "/api/v1/workflows/" + wf, jwtToken, Map.of("enabled", true), null));
    assertOk(
        call(
            HttpMethod.POST,
            "/api/v1/issues/" + issueId + "/workflow/start",
            jwtToken,
            Map.of("workflowId", wf, "dryRun", false),
            null));
    var before = runState();
    assertThat(before.status()).isEqualTo("RUNNING");
    assertThat(before.currentNode()).isEqualTo("work");
    // 노드 담당 AI 의 행이 무소식이 되게 한 뒤 사람이 정리한다.
    inTenantRun(
        () ->
            dsl.update(AGENT_WORK)
                .set(AGENT_WORK.STATE, "WORKING")
                .where(AGENT_WORK.ISSUE_ID.eq(issueId))
                .and(AGENT_WORK.WORKER_ID.eq(agentId))
                .and(AGENT_WORK.ENDED_AT.isNull())
                .execute());
    backdate(issueId, agentId, Duration.ofHours(3));

    var res = cancel(patToken, agentId);

    assertThat(res.getStatusCode().value()).as(res.getBody()).isEqualTo(200);
    assertThat(lastState(agentId)).isEqualTo("CANCELED");
    // 정리는 행만 닫는다 — 워크플로우 실행은 그대로다.
    assertThat(runState()).isEqualTo(before);
  }

  private record RunState(String status, String currentNode, int revision) {}

  private RunState runState() {
    return inTenant(
        () ->
            dsl.select(WORKFLOW_RUN.STATUS, WORKFLOW_RUN.CURRENT_NODE, WORKFLOW_RUN.REVISION)
                .from(WORKFLOW_RUN)
                .where(WORKFLOW_RUN.ISSUE_ID.eq(issueId))
                .orderBy(WORKFLOW_RUN.ID.desc())
                .limit(1)
                .fetchOne(r -> new RunState(r.value1(), r.value2(), r.value3())));
  }

  private String username(long userId) {
    return inTenant(
        () ->
            dsl.select(com.workplace.jooq.Tables.USER.USERNAME)
                .from(com.workplace.jooq.Tables.USER)
                .where(com.workplace.jooq.Tables.USER.ID.eq(userId))
                .fetchOne(com.workplace.jooq.Tables.USER.USERNAME));
  }

  @Test
  void 상세_응답_viewerCanCancelAgentWork() {
    long reporter = addMember("aw-rep2", "MEMBER");
    inTenantRun(
        () ->
            dsl.update(ISSUE)
                .set(ISSUE.REPORTER_ID, reporter)
                .where(ISSUE.ID.eq(issueId))
                .execute());
    long owner = addMember("aw-owner2", "OWNER");
    // 정리할 행(무소식)이 있을 때만 플래그를 판정한다.
    seedStaleWorking(agentId);

    // 담당자(human)·보고자·OWNER 는 true, 담당도 보고자도 아닌 멤버(other)는 false.
    assertThat(flag(patToken)).isTrue();
    assertThat(flag(jwtOf(reporter))).isTrue();
    assertThat(flag(jwtOf(owner))).isTrue();
    assertThat(flag(otherPatToken)).isFalse();
  }

  @Test
  void 닫힌_이슈의_상세_플래그는_false() {
    // 닫힌 이슈는 정리 API 가 404 — 상세 플래그도 같은 규칙으로 담당자에게 false(WP-2834 리뷰 후속). 작업 행은 그대로 두고 상태만 닫는다.
    seedStaleWorking(agentId);
    inTenantRun(
        () ->
            dsl.update(ISSUE)
                .set(ISSUE.STATUS, "DONE")
                .set(ISSUE.STATUS_ID, TestFixtures.defaultStatusId(ISSUE.PROJECT_ID, "DONE"))
                .where(ISSUE.ID.eq(issueId))
                .execute());
    assertThat(flag(patToken)).isFalse();
  }

  @Test
  void 정리할_행이_없으면_상세_플래그는_false() {
    // 정상 진행 중인 행만 있으면 권한자에게도 플래그는 false — 단추가 없는 조회에 권한 계산을 더하지 않는다.
    seedActive(issueId, agentId, "WORKING");
    assertThat(flag(patToken)).isFalse();
  }

  private boolean flag(String token) {
    var res = get(token, null);
    assertOk(res);
    return json(res).get("viewerCanCancelAgentWork").asBoolean();
  }
}
