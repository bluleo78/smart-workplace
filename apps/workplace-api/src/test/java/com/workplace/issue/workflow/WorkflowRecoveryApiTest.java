package com.workplace.issue.workflow;

import static com.workplace.jooq.Tables.AGENT_WORK;
import static com.workplace.jooq.Tables.CHAT_MESSAGE;
import static com.workplace.jooq.Tables.CHAT_THREAD;
import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_ASSIGNEE;
import static com.workplace.jooq.Tables.ISSUE_COMMENT;
import static com.workplace.jooq.Tables.NODE_RUN;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.WORKFLOW_RUN;
import static com.workplace.jooq.Tables.WORKFLOW_RUN_EVENT;
import static com.workplace.support.TestFixtures.uniqueProjectKey;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;

import com.workplace.auth.dto.IssueAgentKeyRequest;
import com.workplace.auth.service.AgentApiKeyService;
import com.workplace.chat.repository.ChatThreadRepository;
import com.workplace.global.security.AgentToolContext;
import com.workplace.global.security.JwtTokenProvider;
import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.outbound.WorkflowRunEvents.WorkflowNodeEntered;
import com.workplace.issue.outbound.WorkflowRunEvents.WorkflowNodeWakeEvent;
import com.workplace.issue.outbound.WorkflowRunEvents.WorkflowRunEnded;
import com.workplace.issue.outbound.WorkflowRunEvents.WorkflowVisitLimitReached;
import com.workplace.project.dto.AddMemberRequest;
import com.workplace.project.dto.CreateProjectRequest;
import com.workplace.project.repository.ProjectMemberRepository;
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
 * WP-1986 멈춘 실행의 조치 REST({@code POST /issues/{id}/workflow/recover}) — 다시 시도·onError·관리자 옮기기·취소.
 *
 * <p>멈춤은 실제 작업 보고 REST(노드 담당 AI 의 BLOCKED·FAILED)로 만든다 — 그 뒤 실행 revision 은 1 이다. 요청은 시험 트랜잭션에 합류하고
 * 롤백되므로 커밋 뒤 소비자는 돌지 않는다(깨우기는 기록된 {@link WorkflowNodeWakeEvent} 로 본다).
 */
@RecordApplicationEvents
@Transactional
class WorkflowRecoveryApiTest extends IntegrationTestBase {

  private static final String API = "/api/v1";

  @Autowired MockMvc mvc;
  @Autowired ObjectMapper om;
  @Autowired DSLContext dsl;
  @Autowired JwtTokenProvider jwt;
  @Autowired ProjectService projectService;
  @Autowired ProjectMemberRepository projectMemberRepository;
  @Autowired ApplicationEvents events;
  @Autowired AgentApiKeyService agentKeyService;
  @Autowired ChatThreadRepository chatThreadRepository;

  /** 프로젝트 OWNER(관리자). */
  private long pm;

  /** 일반 구성원(MEMBER) — 시작 조건의 역할이자 사람 노드 담당. */
  private long lead;

  private String key;
  private long projectId;

  @BeforeEach
  void seed() {
    TenantContext.set(1L);
    pm = human();
    lead = human();
    key = uniqueProjectKey("WR");
    projectId = projectService.create(pm, new CreateProjectRequest(key, "조치", "x", "TEAM")).id();
    TenantContext.set(1L);
    projectService.addMember(pm, key, new AddMemberRequest(lead, "MEMBER"));
  }

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  // ───────────────────────── 다시 시도 ─────────────────────────

  @Test
  @DisplayName(
      "BLOCKED 노드 RETRY — 옛 방문은 FAILED 로 닫히고(사유 유지) 같은 노드 새 방문 ACTIVE, 실행 RUNNING, AI 작업 SUBMITTED, 이벤트 RETRIED")
  void retry_createsNewNodeRun_sameNode() {
    long bot = agent("EXTERNAL");
    long issue = startedIssue(bot, true);
    reportOk(issue, bot, "BLOCKED", "저장소 권한이 없습니다");
    long rowId = activeRowId(issue, bot);
    events.clear();

    JsonNode v = ok(recover(issue, "RETRY", null, null, 1), lead);

    List<Record> visits = nodeRuns(issue, "work");
    assertThat(visits).hasSize(2);
    // 닫힌 방문은 끝난 상태(FAILED)여야 한다(열린 방문 색인) — 처음 막힘은 waiting_reason·error 로 남는다.
    assertThat(visits.get(0).get(NODE_RUN.STATUS)).isEqualTo("FAILED");
    assertThat(visits.get(0).get(NODE_RUN.WAITING_REASON)).isEqualTo("BLOCKED");
    assertThat(visits.get(0).get(NODE_RUN.ERROR)).isEqualTo("저장소 권한이 없습니다");
    assertThat(visits.get(0).get(NODE_RUN.LEFT_AT)).isNotNull();
    assertThat(visits.get(1).get(NODE_RUN.STATUS)).isEqualTo("ACTIVE");
    assertThat(visits.get(1).get(NODE_RUN.LEFT_AT)).isNull();
    assertThat(visits.get(1).get(NODE_RUN.VISIT_NO)).isEqualTo(2);
    assertThat(runStatus(issue)).isEqualTo("RUNNING");
    assertThat(runRevision(issue)).isEqualTo(2);
    assertThat(v.get("status").asString()).isEqualTo("RUNNING");
    assertThat(v.get("currentNode").get("key").asString()).isEqualTo("work");
    // 막혀 있던 행은 CANCELED 로 닫히고 새 SUBMITTED 행으로 다시 깨운다.
    assertThat(activeStates(issue, bot)).containsExactly("SUBMITTED");
    // 앞 막힌 행은 CANCELED 로 닫히고 새 행이 SUBMITTED 로 열린다(WP-2251).
    assertThat(activeRowId(issue, bot)).isNotEqualTo(rowId);
    assertThat(wakes()).hasSize(1);
    assertThat(wakes().getFirst().agentIds()).containsExactly(bot);
    assertThat(wakes().getFirst().actorId()).isEqualTo(lead);
    assertThat(lastEvent(issue).get(WORKFLOW_RUN_EVENT.TYPE)).isEqualTo("RETRIED");
    assertThat(lastEvent(issue).get(WORKFLOW_RUN_EVENT.ACTOR_ID)).isEqualTo(lead);
  }

  @Test
  @DisplayName("BLOCKED 노드 RETRY — 같은 행이 SUBMITTED 로 돌아가며 막힘 note 를 지운다(막힌 이유는 node_run 에 남는다)")
  void retryAfterBlocked_clearsNote() {
    long bot = agent("EXTERNAL");
    long issue = startedIssue(bot, true);
    reportOk(issue, bot, "BLOCKED", "막힘");
    assertThat(activeNote(issue, bot)).isEqualTo("막힘");

    ok(recover(issue, "RETRY", null, null, 1), lead);

    assertThat(activeStates(issue, bot)).containsExactly("SUBMITTED");
    // 막힘 note 는 지워지고, 앞 노드를 모르는 진입이라 WP-2711 의 「→ 지금 노드」 문구가 대신 남는다
    assertThat(activeNote(issue, bot)).isEqualTo("→ work");
    assertThat(nodeRuns(issue, "work").get(0).get(NODE_RUN.ERROR)).isEqualTo("막힘");
  }

  @Test
  @DisplayName(
      "ON_ERROR 로 보낸 사람 노드는 행위자가 그 담당이어도 actorMoved 가 거짓 — 차례 알림에서 행위자를 빼지 않는다(WP-2267 리뷰 후속)")
  void onError_toHumanNode_actorNotMoved() {
    long bot = agent("EXTERNAL");
    long issue = startedIssue(bot, true);
    reportOk(issue, bot, "BLOCKED", "막혔습니다");
    events.clear();

    // lead 가 조치했지만 들어갈 노드(triage, 담당 lead)는 정의의 onError 가 정했다.
    ok(recover(issue, "ON_ERROR", null, null, 1), lead);

    WorkflowNodeEntered entered = events.stream(WorkflowNodeEntered.class).toList().getFirst();
    assertThat(entered.nodeKey()).isEqualTo("triage");
    assertThat(entered.actorId()).isEqualTo(lead);
    assertThat(entered.turnNotice()).isTrue();
    assertThat(entered.actorMoved()).isFalse();
  }

  @Test
  @DisplayName("막힌 AI 가 ON_ERROR 로 같은 노드에 다시 들어오면 SUBMITTED·막힘 note 없음")
  void reentryAfterBlocked_clearsNote() {
    long bot = agent("EXTERNAL");
    long issue = startedIssue(yaml(bot, "\n    onError: { to: work, assignTo: bot }"));
    reportOk(issue, bot, "BLOCKED", "막힘");

    ok(recover(issue, "ON_ERROR", null, null, 1), lead);

    assertThat(activeStates(issue, bot)).containsExactly("SUBMITTED");
    // 막힘 note 는 지워지고 WP-2711 의 「→ 지금 노드」 문구가 대신 남는다
    assertThat(activeNote(issue, bot)).isEqualTo("→ work");
  }

  @Test
  @DisplayName("FAILED 노드 RETRY — 끝난 작업 대신 새 SUBMITTED 를 연다")
  void retry_afterFailed_opensNewSubmitted() {
    long bot = agent("EXTERNAL");
    long issue = startedIssue(bot, true);
    reportOk(issue, bot, "FAILED", "빌드가 깨졌습니다");
    events.clear();

    ok(recover(issue, "RETRY", null, null, 1), pm);

    List<Record> visits = nodeRuns(issue, "work");
    assertThat(visits).hasSize(2);
    assertThat(visits.get(0).get(NODE_RUN.STATUS)).isEqualTo("FAILED");
    assertThat(visits.get(0).get(NODE_RUN.LEFT_AT)).isNotNull();
    assertThat(visits.get(1).get(NODE_RUN.STATUS)).isEqualTo("ACTIVE");
    assertThat(runStatus(issue)).isEqualTo("RUNNING");
    assertThat(allStates(issue, bot)).containsExactly("FAILED", "SUBMITTED");
    assertThat(wakes()).hasSize(1);
    assertThat(runEvents(issue)).contains("RETRIED");
  }

  @Test
  @DisplayName("RETRY 는 방문 수에 세지 않는다 — maxVisits 에 이미 닿은 노드를 다시 시도해도 방문 한도 알림이 다시 나지 않는다")
  void retry_atVisitLimit_notCounted() {
    long bot = agent("EXTERNAL");
    long issue = startedIssue(yaml(bot, "\n    maxVisits: 1"));
    // 첫 진입이 이미 한도(1)에 닿았다.
    assertThat(runEvents(issue)).filteredOn("VISIT_LIMIT"::equals).hasSize(1);
    reportOk(issue, bot, "BLOCKED", "막혔습니다");
    events.clear();

    ok(recover(issue, "RETRY", null, null, 1), lead);

    assertThat(nodeRuns(issue, "work")).hasSize(2);
    assertThat(runEvents(issue)).filteredOn("VISIT_LIMIT"::equals).hasSize(1);
    assertThat(events.stream(WorkflowVisitLimitReached.class)).isEmpty();
    // 다시 시도 뒤 또 막혀 또 다시 시도해도 세지 않는다(앞 다시 시도 방문도 세지 않으므로).
    reportOk(issue, bot, "BLOCKED", "또 막혔습니다");
    ok(recover(issue, "RETRY", null, null, 3), lead);
    assertThat(nodeRuns(issue, "work")).hasSize(3);
    assertThat(runEvents(issue)).filteredOn("VISIT_LIMIT"::equals).hasSize(1);
  }

  @Test
  @DisplayName(
      "같은 노드로 가는 ON_ERROR 는 다시 시도가 아니라 방문 수에 센다 — maxVisits 3 이면 두 번째 ON_ERROR(세 번째 방문)에 한도 알림")
  void onError_toSameNode_countsTowardVisitLimit() {
    long bot = agent("EXTERNAL");
    long issue =
        startedIssue(yaml(bot, "\n    maxVisits: 3\n    onError: { to: work, assignTo: bot }"));
    reportOk(issue, bot, "BLOCKED", "막혔습니다");
    ok(recover(issue, "ON_ERROR", null, null, 1), lead);
    // 두 번째 방문 — 아직 한도(3) 전이다.
    assertThat(runEvents(issue)).filteredOn("VISIT_LIMIT"::equals).isEmpty();
    reportOk(issue, bot, "BLOCKED", "또 막혔습니다");
    events.clear();

    ok(recover(issue, "ON_ERROR", null, null, 3), lead);

    // 앞 ON_ERROR 방문도 세므로 세 번째 방문에서 한도에 닿는다(방문 순서로 다시 시도라 짐작하면 둘 다 빠져 알림이 없었다).
    assertThat(nodeRuns(issue, "work")).hasSize(3);
    assertThat(runEvents(issue)).filteredOn("VISIT_LIMIT"::equals).hasSize(1);
    assertThat(events.stream(WorkflowVisitLimitReached.class)).hasSize(1);
  }

  @Test
  @DisplayName("자동 연쇄 한도로 멈춘 실행의 RETRY — 멈춘 decision 부터 새 연쇄 계수로 다시 지나 다음 노드에 머문다")
  void retry_afterAutoLimit_reroutesFromDecision() {
    long dev = agent("EXTERNAL");
    long issue = startedIssue(chainYaml(dev, 21));
    // triage → d1…d21 — 20 단계를 넘어 d21 에서 멈춘다.
    ok(
        post(API + "/issues/" + issue + "/workflow/move")
            .content(
                json(
                    "fromNode",
                    "triage",
                    "outcome",
                    "go",
                    "expectedRevision",
                    0,
                    "idempotencyKey",
                    "k1")),
        lead);
    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");

    JsonNode v = ok(recover(issue, "RETRY", null, null, 1), lead);

    assertThat(v.get("status").asString()).isEqualTo("RUNNING");
    assertThat(v.get("currentNode").get("key").asString()).isEqualTo("dev");
    List<Record> d21 = nodeRuns(issue, "d21");
    assertThat(d21).extracting(r -> r.get(NODE_RUN.STATUS)).containsExactly("FAILED", "COMPLETED");
    assertThat(activeStates(issue, dev)).containsExactly("SUBMITTED");
    assertThat(runEvents(issue)).contains("RETRIED");
  }

  @Test
  @DisplayName("멈춘 동안 사람이 이슈 담당에서 뺀 AI 는 RETRY 가 다시 넣거나 깨우지 않는다 — 남은 노드 담당만 다시 맡는다")
  void retry_afterAgentRemovedFromIssue_doesNotWakeRemoved() {
    long bot = agent("EXTERNAL");
    long bot2 = agent("EXTERNAL");
    long issue = startedIssue(pairYaml(bot, bot2));
    // 사람 노드(triage)에서 두 AI 에게 함께 넘긴다.
    ok(
        post(API + "/issues/" + issue + "/workflow/move")
            .content(
                om.writeValueAsString(
                    Map.of(
                        "fromNode", "triage",
                        "outcome", "go",
                        "assigneeIds", List.of(bot, bot2),
                        "expectedRevision", 0,
                        "idempotencyKey", "k1"))),
        lead);
    assertThat(activeStates(issue, bot2)).containsExactly("SUBMITTED");
    reportOk(issue, bot, "BLOCKED", "막혔습니다");
    // 멈춘 동안 사람이 bot2 를 이슈 담당에서 뺀다 — 그 작업은 담당 해제 규칙대로 CANCELED.
    ok(assign(issue, lead, bot), pm);
    assertThat(allStates(issue, bot2)).containsExactly("CANCELED");
    events.clear();

    // 담당 제거가 방문 담당에서 bot2 를 빼며 실행 revision 을 올린다(WP-2407) — 2(막힘 보고) → 3.
    ok(recover(issue, "RETRY", null, null, 3), lead);

    // 빠진 bot2 는 새 SUBMITTED 도 깨우기도 없고, 이슈 담당으로 돌아오지 않는다.
    assertThat(allStates(issue, bot2)).containsExactly("CANCELED");
    assertThat(issueAssignees(issue)).doesNotContain(bot2).contains(bot);
    assertThat(wakes()).hasSize(1);
    assertThat(wakes().getFirst().agentIds()).containsExactly(bot);
    assertThat(activeStates(issue, bot)).containsExactly("SUBMITTED");
    List<Record> visits = nodeRuns(issue, "work");
    assertThat(visits).hasSize(2);
    assertThat(visits.get(1).get(NODE_RUN.STATUS)).isEqualTo("ACTIVE");
  }

  @Test
  @DisplayName(
      "여럿 중 하나만 이슈 담당에서 빠졌다 다시 들어오면 RETRY 가 둘 다 다시 맡겨 깨운다 — 남은 담당이 있어도 빠진 AI 는 후보다(WP-2407)")
  void retry_oneOfSeveralRemovedThenReadded_resumesBoth() {
    long bot = agent("EXTERNAL");
    long bot2 = agent("EXTERNAL");
    long issue = startedIssue(pairYaml(bot, bot2));
    ok(
        post(API + "/issues/" + issue + "/workflow/move")
            .content(
                om.writeValueAsString(
                    Map.of(
                        "fromNode", "triage",
                        "outcome", "go",
                        "assigneeIds", List.of(bot, bot2),
                        "expectedRevision", 0,
                        "idempotencyKey", "k1"))),
        lead);
    reportOk(issue, bot, "BLOCKED", "막혔습니다");
    // 멈춘 동안 bot2 만 이슈 담당에서 빠져 방문 담당은 [bot] 만 남고(비지 않는다), 이어 bot2 를 다시 넣는다.
    ok(assign(issue, lead, bot), pm);
    ok(assign(issue, lead, bot, bot2), pm);
    events.clear();

    ok(recover(issue, "RETRY", null, null, runRevision(issue)), lead);

    // 방문 담당이 비지 않았어도 빠졌던 bot2 는 지금 이슈 담당이라 다시 맡는다 — 둘 다 새 SUBMITTED 와 깨우기.
    assertThat(runStatus(issue)).isEqualTo("RUNNING");
    assertThat(activeStates(issue, bot)).containsExactly("SUBMITTED");
    assertThat(activeStates(issue, bot2)).containsExactly("SUBMITTED");
    assertThat(wakes()).hasSize(1);
    assertThat(wakes().getFirst().agentIds()).containsExactlyInAnyOrder(bot, bot2);
  }

  @Test
  @DisplayName("멈춘 노드의 담당이 모두 이슈에서 빠졌으면 RETRY 는 422 WORKFLOW_ASSIGNEE_REQUIRED 이고 아무것도 바뀌지 않는다")
  void retry_allNodeAssigneesRemoved_422() {
    long bot = agent("EXTERNAL");
    long issue = startedIssue(bot, true);
    reportOk(issue, bot, "BLOCKED", "막혔습니다");
    ok(assign(issue, lead), pm);
    events.clear();

    // 이슈 담당 제거가 방문 담당을 비우고 실행 revision 을 올린다(WP-2407) — 1(막힘 보고) → 2. 방문 담당이 비어도 담당 제거 이벤트로 「모두
    // 빠짐」을 알아본다.
    JsonNode body = expect(recover(issue, "RETRY", null, null, 2), lead, 422);

    assertThat(code(body)).isEqualTo("WORKFLOW_ASSIGNEE_REQUIRED");
    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    assertThat(runRevision(issue)).isEqualTo(2);
    assertThat(nodeRuns(issue, "work")).hasSize(1);
    assertThat(allStates(issue, bot)).containsExactly("CANCELED");
    assertThat(issueAssignees(issue)).doesNotContain(bot);
    assertThat(wakes()).isEmpty();
  }

  @Test
  @DisplayName("멈춘 동안 이슈 담당에서 뺀 AI 를 다시 넣으면 RETRY 가 그 AI 를 다시 맡겨 깨운다(WP-2407)")
  void retry_agentRemovedThenReadded_resumes() {
    long bot = agent("EXTERNAL");
    long issue = startedIssue(bot, true);
    reportOk(issue, bot, "BLOCKED", "막혔습니다");
    ok(assign(issue, lead), pm); // 빼면 방문 담당이 빈다
    ok(assign(issue, lead, bot), pm); // 다시 넣는다 — 멈춘 실행이라 노드는 채우지 않는다
    events.clear();

    ok(recover(issue, "RETRY", null, null, runRevision(issue)), lead);

    assertThat(runStatus(issue)).isEqualTo("RUNNING");
    List<Record> visits = nodeRuns(issue, "work");
    assertThat(visits).hasSize(2);
    assertThat(visits.get(1).get(NODE_RUN.STATUS)).isEqualTo("ACTIVE");
    assertThat(wakes()).hasSize(1);
    assertThat(wakes().getFirst().agentIds()).containsExactly(bot);
    assertThat(activeStates(issue, bot)).containsExactly("SUBMITTED");
  }

  // ───────────────────────── 앞 담당 행 정리·새 담당 깨우기 (WP-2251) ─────────────────────────

  @Test
  @DisplayName("MOVE_TO 로 담당 AI B 의 노드로 옮기면 앞 담당 A 의 행은 CANCELED, B 에 SUBMITTED 행과 깨우기 1건")
  void recoverMoveTo_cancelsPreviousAgentWork_andWakesNewNode() {
    long a = agent("EXTERNAL");
    long b = agent("EXTERNAL");
    long issue = startedIssue(twoAgentYaml(a, b));
    reportOk(issue, a, "BLOCKED", "막혔습니다");
    events.clear();

    ok(recover(issue, "MOVE_TO", "second", null, 1), pm);

    assertThat(allStates(issue, a)).containsExactly("CANCELED");
    assertThat(activeStates(issue, a)).isEmpty();
    assertThat(activeStates(issue, b)).containsExactly("SUBMITTED");
    assertThat(wakes()).hasSize(1);
    assertThat(wakes().getFirst().agentIds()).containsExactly(b);
  }

  @Test
  @DisplayName(
      "FAILED 로 멈춘 뒤 ON_ERROR 로 다른 AI 노드로 옮기면 끝난 FAILED 행은 그대로이고, 새 담당 B 가 SUBMITTED 로 깨어난다")
  void recoverOnError_keepsFailedRow_wakesNewAgent() {
    long a = agent("EXTERNAL");
    long b = agent("EXTERNAL");
    long issue =
        startedIssue(
            twoAgentYaml(a, b)
                .replace(
                    "instructions: 첫째",
                    "instructions: 첫째\n    onError: { to: second, assignTo: bb }"));
    reportOk(issue, a, "FAILED", "깨졌습니다");
    events.clear();

    ok(recover(issue, "ON_ERROR", null, null, 1), pm);

    assertThat(allStates(issue, a)).containsExactly("FAILED");
    assertThat(activeStates(issue, b)).containsExactly("SUBMITTED");
    assertThat(wakes()).hasSize(1);
    assertThat(wakes().getFirst().agentIds()).containsExactly(b);
  }

  @Test
  @DisplayName("BLOCKED 뒤 RETRY — 같은 AI 의 옛 행은 CANCELED 로 닫히고 새 SUBMITTED 행이 따로 생겨 1건만 깨운다")
  void recoverRetry_sameAgent_newSubmittedRow() {
    long bot = agent("EXTERNAL");
    long issue = startedIssue(bot, true);
    reportOk(issue, bot, "BLOCKED", "막혔습니다");
    long oldRow = activeRowId(issue, bot);
    events.clear();

    ok(recover(issue, "RETRY", null, null, 1), lead);

    assertThat(allStates(issue, bot)).containsExactly("CANCELED", "SUBMITTED");
    assertThat(activeRowId(issue, bot)).isNotEqualTo(oldRow);
    assertThat(wakes()).hasSize(1);
  }

  @Test
  @DisplayName(
      "MOVE_TO 뒤 앞 담당 AI A 의 이동은 403 WORKFLOW_NOT_ASSIGNEE 로 거절되고 실행은 그대로이며, 현재 담당 B 의 같은 이동은 성공한다")
  void previousAssignee_moveAfterRecover_rejected() {
    long a = agent("EXTERNAL");
    long b = agent("EXTERNAL");
    // 실제 AI 는 issue:write 를 가진 역할로 등록된다 — 직접 이동하려면 USER 역할이 필요하다(없으면 담당 판정 앞에서 403 이 난다).
    TestFixtures.grantRole(dsl, a, "USER");
    TestFixtures.grantRole(dsl, b, "USER");
    long issue = startedIssue(twoAgentYaml(a, b));
    reportOk(issue, a, "BLOCKED", "막혔습니다");
    ok(recover(issue, "MOVE_TO", "second", null, 1), pm);
    // 조치 뒤 실제 revision 으로 이동을 보낸다 — 거절 원인이 담당 판정임을 가르려 노드·revision 은 맞춘다.
    int revision = runRevision(issue);

    JsonNode body = expectAsAgent(moveFromSecond(issue, revision, "k-prev"), a, 403);

    assertThat(code(body)).isEqualTo("WORKFLOW_NOT_ASSIGNEE");
    assertThat(runRevision(issue)).isEqualTo(revision);
    assertThat(runStatus(issue)).isEqualTo("RUNNING");
    // 대조군 — 현재 담당 B 가 같은 이동을 하면 성공해 실행이 끝난다.
    expectAsAgent(moveFromSecond(issue, revision, "k-cur"), b, 200);
    assertThat(runStatus(issue)).isEqualTo("COMPLETED");
  }

  /** second 노드의 done 결과로 옮기는 이동 요청. */
  private MockHttpServletRequestBuilder moveFromSecond(long issue, int revision, String key) {
    return post(API + "/issues/" + issue + "/workflow/move")
        .content(
            json(
                "fromNode",
                "second",
                "outcome",
                "done",
                "expectedRevision",
                revision,
                "idempotencyKey",
                key));
  }

  @Test
  @DisplayName("FAILED 보고 뒤 RETRY — 옛 FAILED 행은 그대로 두고 새 SUBMITTED 행이 따로 생겨 1건만 깨운다")
  void recoverRetry_afterFailed_keepsFailedRow_newSubmittedRow() {
    long bot = agent("EXTERNAL");
    long issue = startedIssue(bot, true);
    reportOk(issue, bot, "FAILED", "깨졌습니다");
    events.clear();

    ok(recover(issue, "RETRY", null, null, 1), lead);

    assertThat(allStates(issue, bot)).containsExactly("FAILED", "SUBMITTED");
    assertThat(wakes()).hasSize(1);
    assertThat(wakes().getFirst().agentIds()).containsExactly(bot);
  }

  /** AI 둘이 차례로 맡는 정의 — first(a)·second(b, 역할 bb). 관리자 옮기기의 대상은 second 다. */
  private String twoAgentYaml(long a, long b) {
    return """
    schema: genia/workflow@1
    name: 둘이 차례로
    roles:
      lead: { members: ["%s"] }
      aa: { members: ["%s"] }
      bb: { members: ["%s"] }
    nodes:
      start: { type: start }
      route: { type: decision, default: first }
      first:
        type: agent_task
        role: aa
        instructions: 첫째
        outcomes:
          done: { to: second, assignTo: bb }
      second: { type: agent_task, role: bb, instructions: 둘째, outcomes: { done: { to: end } } }
      end: { type: end }
    start:
      - { when: { assigneeRole: lead }, to: route }
    """
        .formatted(username(lead), username(a), username(b));
  }

  // ───────────────────────── 되돌릴 수 없는 노드 확인 (WP-2246) ─────────────────────────

  /**
   * develop(사람) → review(irreversible, reviewType) → report(AI) → publish(사람) 정의. reviewType 이
   * agent_task 면 review 의 담당은 bot 이다.
   */
  private String irreversibleYaml(long bot, String reviewType) {
    return """
    schema: genia/workflow@1
    name: 되돌릴 수 없음
    roles:
      lead: { members: ["%s"] }
      bot: { members: ["%s"] }
    nodes:
      start: { type: start }
      develop: { type: human_task, name: 개발, role: lead, outcomes: { done: { to: review, assignTo: %s } } }
      review:
        type: %s
        name: 배포
        role: %s
        irreversible: true
        instructions: 배포
        outcomes: { ok: { to: report, assignTo: bot } }
      report: { type: agent_task, name: 보고, role: bot, instructions: 보고, outcomes: { done: { to: publish, assignTo: lead } } }
      publish: { type: human_task, name: 게시, role: lead, outcomes: { ok: { to: end } } }
      end: { type: end }
    start:
      - { when: { assigneeRole: lead }, to: develop }
    """
        .formatted(
            username(lead),
            username(bot),
            "human_task".equals(reviewType) ? "lead" : "bot",
            reviewType,
            "human_task".equals(reviewType) ? "lead" : "bot");
  }

  /** 사람(lead)이 노드의 결과로 한 걸음 옮긴다. */
  private void humanMove(long issue, String from, String outcome) {
    ok(
        post(API + "/issues/" + issue + "/workflow/move")
            .content(
                json(
                    "fromNode",
                    from,
                    "outcome",
                    outcome,
                    "expectedRevision",
                    runRevision(issue),
                    "idempotencyKey",
                    "k-" + from)),
        lead);
  }

  /** develop → review → report 로 가 report 에서 AI 가 막혀 멈춘 이슈. */
  private long suspendedAfterReview(long bot) {
    long issue = startedIssue(irreversibleYaml(bot, "human_task"));
    humanMove(issue, "develop", "done");
    humanMove(issue, "review", "ok");
    reportOk(issue, bot, "BLOCKED", "막혔습니다");
    return issue;
  }

  @Test
  @DisplayName("되돌릴 수 없는 노드를 지난 실행을 그 앞(develop)으로 MOVE_TO — 확인이 없으면 409 이고 실행은 그대로")
  void moveTo_beforePassedIrreversible_409() {
    long bot = agent("EXTERNAL");
    long issue = suspendedAfterReview(bot);
    int revision = runRevision(issue);

    JsonNode body = expect(recover(issue, "MOVE_TO", "develop", null, revision), pm, 409);

    assertThat(code(body)).isEqualTo("WORKFLOW_IRREVERSIBLE_PASSED");
    assertThat(body.get("message").asString()).contains("배포").contains("confirmIrreversible");
    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    assertThat(runRevision(issue)).isEqualTo(revision);
    assertThat(runEvents(issue)).doesNotContain("OVERRIDE_MOVED");
  }

  @Test
  @DisplayName("confirmIrreversible 를 켜면 이동하고 OVERRIDE_MOVED 이벤트에 irreversiblePassed 를 남긴다")
  void moveTo_withConfirm_moves_andRecordsEvent() {
    long bot = agent("EXTERNAL");
    long issue = suspendedAfterReview(bot);
    Map<String, Object> req = new LinkedHashMap<>();
    req.put("action", "MOVE_TO");
    req.put("toNode", "develop");
    req.put("expectedRevision", runRevision(issue));
    req.put("confirmIrreversible", true);

    JsonNode v =
        ok(
            post(API + "/issues/" + issue + "/workflow/recover")
                .content(om.writeValueAsString(req)),
            pm);

    assertThat(v.get("currentNode").get("key").asString()).isEqualTo("develop");
    JsonNode payload =
        om.readTree(
            lastEventOfType(issue, "OVERRIDE_MOVED").get(WORKFLOW_RUN_EVENT.PAYLOAD).data());
    assertThat(payload.get("irreversiblePassed")).hasSize(1);
    assertThat(payload.get("irreversiblePassed").get(0).asString()).isEqualTo("review");
  }

  @Test
  @DisplayName(
      "되돌릴 수 없는 노드 뒤에 처음 가는 노드(publish)로 MOVE_TO 는 확인 없이 이동하고 이벤트에 irreversiblePassed 가 없다")
  void moveTo_afterIrreversible_noConfirmNeeded() {
    long bot = agent("EXTERNAL");
    long issue = suspendedAfterReview(bot);

    JsonNode v = ok(recover(issue, "MOVE_TO", "publish", null, runRevision(issue)), pm);

    assertThat(v.get("currentNode").get("key").asString()).isEqualTo("publish");
    JsonNode payload =
        om.readTree(
            lastEventOfType(issue, "OVERRIDE_MOVED").get(WORKFLOW_RUN_EVENT.PAYLOAD).data());
    assertThat(payload.has("irreversiblePassed")).isFalse();
  }

  @Test
  @DisplayName(
      "irreversible 노드에서 막혀 멈춘 실행(지금 방문이 COMPLETED 가 아님)도 앞으로 옮기려면 확인이 필요하다 — 이미 머지했을 수 있다")
  void moveTo_suspendedAtIrreversible_needsConfirm() {
    long bot = agent("EXTERNAL");
    long issue = startedIssue(irreversibleYaml(bot, "agent_task"));
    humanMove(issue, "develop", "done");
    reportOk(issue, bot, "BLOCKED", "막혔습니다");
    int revision = runRevision(issue);

    JsonNode body = expect(recover(issue, "MOVE_TO", "develop", null, revision), pm, 409);
    assertThat(code(body)).isEqualTo("WORKFLOW_IRREVERSIBLE_PASSED");
    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");

    Map<String, Object> req = new LinkedHashMap<>();
    req.put("action", "MOVE_TO");
    req.put("toNode", "develop");
    req.put("expectedRevision", revision);
    req.put("confirmIrreversible", true);
    JsonNode v =
        ok(
            post(API + "/issues/" + issue + "/workflow/recover")
                .content(om.writeValueAsString(req)),
            pm);
    assertThat(v.get("currentNode").get("key").asString()).isEqualTo("develop");
  }

  @Test
  @DisplayName(
      "view 의 irreversibleGuardNodes — 지난 irreversible 노드까지 들어간 노드(start 제외, 들어간 순서)이고 그 뒤 노드는 없다")
  void view_irreversibleGuardNodes() {
    long bot = agent("EXTERNAL");
    long issue = suspendedAfterReview(bot);

    JsonNode v = ok(recover(issue, "RETRY", null, null, runRevision(issue)), pm);

    List<String> guard = new ArrayList<>();
    v.get("irreversibleGuardNodes").forEach(n -> guard.add(n.asString()));
    assertThat(guard).containsExactly("develop", "review");
  }

  // ───────────────────────── onError ─────────────────────────

  @Test
  @DisplayName(
      "ON_ERROR — onError.to 로 이동(assignTo 적용), 막힌 방문은 FAILED 로 닫히고 AI 작업은 CANCELED, 이벤트 ON_ERROR_MOVED")
  void onError_movesToDefinedTarget() {
    long bot = agent("EXTERNAL");
    long issue = startedIssue(bot, true);
    reportOk(issue, bot, "BLOCKED", "막혔습니다");

    JsonNode v = ok(recover(issue, "ON_ERROR", null, "사람이 정리합니다", 1), lead);

    assertThat(v.get("currentNode").get("key").asString()).isEqualTo("triage");
    assertThat(runStatus(issue)).isEqualTo("WAITING");
    Record left = nodeRuns(issue, "work").getFirst();
    assertThat(left.get(NODE_RUN.STATUS)).isEqualTo("FAILED");
    assertThat(left.get(NODE_RUN.WAITING_REASON)).isEqualTo("BLOCKED");
    assertThat(left.get(NODE_RUN.LEFT_AT)).isNotNull();
    assertThat(nodeRuns(issue, "triage").getFirst().get(NODE_RUN.STATUS)).isEqualTo("ACTIVE");
    assertThat(activeStates(issue, bot)).isEmpty();
    assertThat(allStates(issue, bot)).containsExactly("CANCELED");
    Record ev = lastEventOfType(issue, "ON_ERROR_MOVED");
    JsonNode payload = om.readTree(ev.get(WORKFLOW_RUN_EVENT.PAYLOAD).data());
    assertThat(payload.get("from").asString()).isEqualTo("work");
    assertThat(payload.get("to").asString()).isEqualTo("triage");
    // 의견은 이동 의견과 같은 경로로 이슈 댓글이 된다.
    assertThat(commentBodies(issue)).contains("사람이 정리합니다");
  }

  @Test
  @DisplayName(
      "ON_ERROR — onError 의 assignTo 를 생략하면 생략 규칙을 따른다: 지금 담당(bot)이 대상 역할 밖이고 구성원이 한 명이면 그 한 명이 맡는다(이전엔 422)")
  void onError_omittedAssignTo_singleMemberAutoAssigns() {
    long bot = agent("EXTERNAL");
    long issue = startedIssue(yaml(bot, "\n    onError: { to: triage }"));
    reportOk(issue, bot, "BLOCKED", "막혔습니다");

    JsonNode v = ok(recover(issue, "ON_ERROR", null, null, 1), lead);

    assertThat(v.get("currentNode").get("key").asString()).isEqualTo("triage");
    List<Record> triage = nodeRuns(issue, "triage");
    assertThat(triage.get(triage.size() - 1).get(NODE_RUN.ASSIGNEE_IDS)).containsExactly(lead);
  }

  @Test
  @DisplayName("ON_ERROR — 노드에 onError 가 없으면 422 WORKFLOW_NO_ON_ERROR, 아무것도 바뀌지 않는다")
  void onError_absent_422() {
    long bot = agent("EXTERNAL");
    long issue = startedIssue(bot, false);
    reportOk(issue, bot, "BLOCKED", "막혔습니다");

    JsonNode body = expect(recover(issue, "ON_ERROR", null, null, 1), lead, 422);

    assertThat(code(body)).isEqualTo("WORKFLOW_NO_ON_ERROR");
    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    assertThat(runRevision(issue)).isEqualTo(1);
  }

  // ───────────────────────── 관리자 옮기기 ─────────────────────────

  @Test
  @DisplayName(
      "MOVE_TO — 일반 구성원은 403 WORKFLOW_NOT_MANAGER, OWNER 는 200·이벤트 OVERRIDE_MOVED(from·to·행위자)")
  void moveTo_requiresManager_recordedAsOverride() {
    long bot = agent("EXTERNAL");
    long issue = startedIssue(bot, true);
    reportOk(issue, bot, "BLOCKED", "막혔습니다");

    JsonNode denied = expect(recover(issue, "MOVE_TO", "check", null, 1), lead, 403);
    assertThat(code(denied)).isEqualTo("WORKFLOW_NOT_MANAGER");
    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");

    JsonNode v = ok(recover(issue, "MOVE_TO", "check", "관리자가 넘깁니다", 1), pm);

    assertThat(v.get("currentNode").get("key").asString()).isEqualTo("check");
    assertThat(runStatus(issue)).isEqualTo("WAITING");
    assertThat(nodeRuns(issue, "work").getFirst().get(NODE_RUN.STATUS)).isEqualTo("FAILED");
    assertThat(allStates(issue, bot)).containsExactly("CANCELED");
    Record ev = lastEventOfType(issue, "OVERRIDE_MOVED");
    assertThat(ev.get(WORKFLOW_RUN_EVENT.ACTOR_ID)).isEqualTo(pm);
    JsonNode payload = om.readTree(ev.get(WORKFLOW_RUN_EVENT.PAYLOAD).data());
    assertThat(payload.get("from").asString()).isEqualTo("work");
    assertThat(payload.get("to").asString()).isEqualTo("check");
    assertThat(payload.get("actor").asLong()).isEqualTo(pm);
    assertThat(payload.get("commentId").isNull()).isFalse();
  }

  @Test
  @DisplayName("MOVE_TO — 대상 노드가 없거나 빠졌거나 start 면 모두 422 WORKFLOW_RECOVER_TARGET_INVALID")
  void moveTo_unknownNode_422() {
    long bot = agent("EXTERNAL");
    long issue = startedIssue(bot, true);
    reportOk(issue, bot, "BLOCKED", "막혔습니다");

    assertThat(code(expect(recover(issue, "MOVE_TO", "nowhere", null, 1), pm, 422)))
        .isEqualTo("WORKFLOW_RECOVER_TARGET_INVALID");
    assertThat(code(expect(recover(issue, "MOVE_TO", "start", null, 1), pm, 422)))
        .isEqualTo("WORKFLOW_RECOVER_TARGET_INVALID");
    assertThat(code(expect(recover(issue, "MOVE_TO", null, null, 1), pm, 422)))
        .isEqualTo("WORKFLOW_RECOVER_TARGET_INVALID");
    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
  }

  @Test
  @DisplayName("MOVE_TO end — 실행은 보통처럼 COMPLETED 로 끝난다")
  void moveTo_end_completesRun() {
    long bot = agent("EXTERNAL");
    long issue = startedIssue(bot, true);
    reportOk(issue, bot, "BLOCKED", "막혔습니다");
    events.clear();

    ok(recover(issue, "MOVE_TO", "end", null, 1), pm);

    assertThat(runStatus(issue)).isEqualTo("COMPLETED");
    assertThat(events.stream(WorkflowRunEnded.class).map(WorkflowRunEnded::status))
        .containsExactly("COMPLETED");
    assertThat(allStates(issue, bot)).containsExactly("CANCELED");
  }

  @Test
  @DisplayName("MOVE_TO — 역할 없는 노드(활성 구성원 전체)로 옮기면 그 노드 후보에서 담당을 정해 머문다(WP-2230)")
  void moveTo_roleLessNode_usesNodeCandidates() {
    long bot = agent("EXTERNAL");
    // check 에 role 이 없다 — 지정 없음 노드는 활성 구성원 전체가 후보다. 옛 대체(역할로 바꾸기)는 역할 없는 노드를 후보 없음으로 보고 422 를 냈다.
    String yaml =
        yaml(bot, "")
            .replace(
                "check: { type: human_task, role: lead, outcomes",
                "check: { type: human_task, outcomes");
    long issue = startedIssue(yaml);
    reportOk(issue, bot, "BLOCKED", "막혔습니다");

    JsonNode v = ok(recover(issue, "MOVE_TO", "check", null, 1), pm);

    assertThat(v.get("currentNode").get("key").asString()).isEqualTo("check");
    assertThat(runStatus(issue)).isEqualTo("WAITING");
  }

  // ───────────────────────── 질문 경로 노드로 옮기기 (WP-3084) ─────────────────────────

  @Test
  @DisplayName("MOVE_TO 질문 경로 노드 — 의견이 없거나 공백·제로폭뿐이면 422 WORKFLOW_COMMENT_REQUIRED, 아무것도 쓰지 않는다")
  void moveTo_questionNode_withoutComment_422() {
    long bot = agent("EXTERNAL");
    long issue = startedIssue(askYaml(bot));
    reportOk(issue, bot, "BLOCKED", "막혔습니다");

    for (String blank : new String[] {null, "", "   ", "\u200b\u200b"}) {
      JsonNode body = expect(recover(issue, "MOVE_TO", "work_ask", blank, 1), pm, 422);
      assertThat(code(body)).isEqualTo("WORKFLOW_COMMENT_REQUIRED");
    }

    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    assertThat(runRevision(issue)).isEqualTo(1);
    assertThat(chatBodies(issue)).isEmpty();
    assertThat(commentCount(issue)).isZero();
  }

  @Test
  @DisplayName("MOVE_TO 질문 경로 노드 — 의견은 이슈 챗 질문 글이 되고 이슈 댓글은 늘지 않으며 _qa 에 질문 항목이 남는다")
  void moveTo_questionNode_postsChatQuestion() {
    long bot = agent("EXTERNAL");
    long issue = startedIssue(askYaml(bot));
    reportOk(issue, bot, "BLOCKED", "막혔습니다");
    int commentsBefore = commentCount(issue);

    JsonNode v = ok(recover(issue, "MOVE_TO", "work_ask", "어느 쪽으로 할까요?", 1), pm);

    assertThat(v.get("currentNode").get("key").asString()).isEqualTo("work_ask");
    assertThat(runStatus(issue)).isEqualTo("WAITING");
    var rows =
        dsl.select(
                CHAT_MESSAGE.ID,
                CHAT_MESSAGE.AUTHOR_ID,
                CHAT_MESSAGE.IS_QUESTION,
                CHAT_MESSAGE.BODY)
            .from(CHAT_MESSAGE)
            .join(CHAT_THREAD)
            .on(CHAT_THREAD.ID.eq(CHAT_MESSAGE.THREAD_ID))
            .where(CHAT_THREAD.ISSUE_ID.eq(issue))
            .fetch();
    assertThat(rows).hasSize(1);
    assertThat(rows.getFirst().get(CHAT_MESSAGE.BODY)).isEqualTo("어느 쪽으로 할까요?");
    assertThat(rows.getFirst().get(CHAT_MESSAGE.IS_QUESTION)).isTrue();
    assertThat(rows.getFirst().get(CHAT_MESSAGE.AUTHOR_ID)).isEqualTo(pm);
    assertThat(commentCount(issue)).isEqualTo(commentsBefore);
    JsonNode qa = v.get("context").get("_qa").get(0);
    assertThat(qa.get("askNode").asString()).isEqualTo("work");
    assertThat(qa.get("answerNode").asString()).isEqualTo("work_ask");
    assertThat(qa.get("question").asString()).isEqualTo("어느 쪽으로 할까요?");
    assertThat(qa.get("questionMessageId").asLong())
        .isEqualTo(rows.getFirst().get(CHAT_MESSAGE.ID));
    assertThat(qa.get("askedBy").asLong()).isEqualTo(pm);
    // 복구 옮기기로 들어온 질문 항목 표시(이동 기록 짝짓기용)
    assertThat(qa.get("via").asString()).isEqualTo("recover");
    JsonNode payload =
        om.readTree(
            lastEventOfType(issue, "OVERRIDE_MOVED").get(WORKFLOW_RUN_EVENT.PAYLOAD).data());
    assertThat(payload.get("questionMessageId").asLong())
        .isEqualTo(rows.getFirst().get(CHAT_MESSAGE.ID));
    assertThat(payload.has("commentId")).isFalse();
    // 리뷰 후속: 진입이 연 질문 단계 방문 id 를 싣는다 — 실행 상세가 시각이 아니라 이 id 로 질문과 방문을 짝짓는다
    long askVisit =
        dsl.select(NODE_RUN.ID)
            .from(NODE_RUN)
            .join(WORKFLOW_RUN)
            .on(WORKFLOW_RUN.ID.eq(NODE_RUN.RUN_ID))
            .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
            .and(NODE_RUN.NODE_KEY.eq("work_ask"))
            .fetchSingle(NODE_RUN.ID);
    assertThat(payload.get("questionNodeRunId").asLong()).isEqualTo(askVisit);
  }

  @Test
  @DisplayName("MOVE_TO 질문 경로 노드 — 멈춘 노드가 아니라 질문 단계의 returnTo 를 _qa askNode 로 적는다(다른 노드에서 옮겨 와도)")
  void moveTo_questionNode_askNodeIsReturnTo() {
    long bot = agent("EXTERNAL");
    long issue = startedIssue(checkAskYaml(bot));
    reportOk(issue, bot, "BLOCKED", "막혔습니다");

    // work 에서 멈춘 실행을 check 의 질문 단계(check_ask, returnTo check)로 옮긴다
    JsonNode v = ok(recover(issue, "MOVE_TO", "check_ask", "확인할 것이 있습니다", 1), pm);

    assertThat(v.get("currentNode").get("key").asString()).isEqualTo("check_ask");
    JsonNode qa = v.get("context").get("_qa").get(0);
    assertThat(qa.get("askNode").asString()).isEqualTo("check");
    assertThat(qa.get("answerNode").asString()).isEqualTo("check_ask");
  }

  @Test
  @DisplayName("MOVE_TO 질문 경로 노드 — 챗 질문 글 뒤 구성원의 챗 글이 답이 되어 returnTo 노드로 돌아간다")
  void moveTo_questionNode_chatAnswerReturns() {
    long bot = agent("EXTERNAL");
    long issue = startedIssue(askYaml(bot));
    reportOk(issue, bot, "BLOCKED", "막혔습니다");
    ok(recover(issue, "MOVE_TO", "work_ask", "어느 쪽으로 할까요?", 1), pm);

    long thread = chatThreadRepository.insertIfAbsent(issue);
    TenantContext.set(1L);
    expect(
        post(API + "/chat/threads/" + thread + "/messages").content(json("body", "A 로 해 주세요")),
        lead,
        201);

    var runRow = dsl.selectFrom(WORKFLOW_RUN).where(WORKFLOW_RUN.ISSUE_ID.eq(issue)).fetchSingle();
    JsonNode run = om.readTree(runRow.get(WORKFLOW_RUN.CONTEXT).data());
    assertThat(runRow.get(WORKFLOW_RUN.CURRENT_NODE)).isEqualTo("work");
    assertThat(run.get("_qa").get(0).get("answer").asString()).isEqualTo("A 로 해 주세요");
  }

  @Test
  @DisplayName("MOVE_TO 질문 경로가 아닌 노드 — 의견은 지금처럼 이슈 댓글이고 챗 글은 없다")
  void moveTo_normalNode_commentStillIssueComment() {
    long bot = agent("EXTERNAL");
    long issue = startedIssue(askYaml(bot));
    reportOk(issue, bot, "BLOCKED", "막혔습니다");

    ok(recover(issue, "MOVE_TO", "check", "관리자가 넘깁니다", 1), pm);

    assertThat(commentCount(issue)).isEqualTo(1);
    assertThat(chatBodies(issue)).isEmpty();
  }

  /** {@link #yaml(long, boolean)} 에 질문 경로 노드 work_ask(returnTo work, answered 만)를 더한 정의. */
  private String askYaml(long bot) {
    String yaml =
        yaml(bot, false)
            .replace(
                "      escalate: { to: triage, assignTo: lead }\n",
                "      escalate: { to: triage, assignTo: lead }\n"
                    + "      ask: { to: work_ask, assignTo: lead, requireComment: true }\n")
            .replace(
                "  end: { type: end }\n",
                "  work_ask:\n    type: human_task\n    role: lead\n    returnTo: work\n"
                    + "    outcomes:\n      answered: { to: work, assignTo: keep, requireComment: true }\n"
                    + "  end: { type: end }\n");
    assertThat(yaml).contains("work_ask:").contains("ask: { to: work_ask");
    return yaml;
  }

  @Test
  @DisplayName("MOVE_TO 답을 기다리던 질문 단계에서 멈춘 실행을 그 단계로 — 의견 없이 되고 새 질문 글·미답 항목을 더 쌓지 않는다")
  void moveTo_sameQuestionNode_withPendingQuestion_keepsQuestion() {
    long bot = agent("EXTERNAL");
    long issue = startedIssue(askYaml(bot));
    reportOk(issue, bot, "BLOCKED", "막혔습니다");
    ok(recover(issue, "MOVE_TO", "work_ask", "어느 쪽으로 할까요?", 1), pm);
    // 질문 단계의 열린 방문이 막힌 것처럼 만든다(질문 단계를 AI 가 맡아 반응 없음으로 멈춘 경우와 같은 저장 상태)
    dsl.update(NODE_RUN)
        .set(NODE_RUN.STATUS, "BLOCKED")
        .where(NODE_RUN.NODE_KEY.eq("work_ask"))
        .and(NODE_RUN.LEFT_AT.isNull())
        .and(
            NODE_RUN.RUN_ID.eq(
                dsl.select(WORKFLOW_RUN.ID)
                    .from(WORKFLOW_RUN)
                    .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))))
        .execute();
    dsl.update(WORKFLOW_RUN)
        .set(WORKFLOW_RUN.STATUS, "SUSPENDED")
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .execute();

    JsonNode v = ok(recover(issue, "MOVE_TO", "work_ask", null, runRevision(issue)), pm);

    assertThat(v.get("currentNode").get("key").asString()).isEqualTo("work_ask");
    assertThat(chatBodies(issue)).containsExactly("어느 쪽으로 할까요?");
    assertThat(v.get("context").get("_qa")).hasSize(1);
  }

  @Test
  @DisplayName(
      "MOVE_TO 미답 질문을 두고 다른 노드로 옮겼다가 그 질문 단계로 다시 — 앞 질문은 밀려남으로 표시되고 챗 답은 새 질문에만 붙는다(리뷰 후속 C)")
  void moveTo_questionNode_again_supersedesPendingQuestion() {
    long bot = agent("EXTERNAL");
    long issue = startedIssue(askYaml(bot));
    reportOk(issue, bot, "BLOCKED", "막혔습니다");
    ok(recover(issue, "MOVE_TO", "work_ask", "앞 질문입니다", 1), pm);
    suspendOpenVisit(issue, "work_ask");
    ok(recover(issue, "MOVE_TO", "check", null, runRevision(issue)), pm);
    suspendOpenVisit(issue, "check");

    JsonNode v = ok(recover(issue, "MOVE_TO", "work_ask", "새 질문입니다", runRevision(issue)), pm);

    JsonNode qa = v.get("context").get("_qa");
    assertThat(qa).hasSize(2);
    assertThat(qa.get(0).get("question").asString()).isEqualTo("앞 질문입니다");
    assertThat(qa.get(0).get("superseded").asBoolean()).isTrue();
    assertThat(qa.get(1).get("question").asString()).isEqualTo("새 질문입니다");
    assertThat(qa.get(1).has("superseded")).isFalse();

    long thread = chatThreadRepository.insertIfAbsent(issue);
    TenantContext.set(1L);
    expect(
        post(API + "/chat/threads/" + thread + "/messages").content(json("body", "B 로 해 주세요")),
        lead,
        201);

    var runRow = dsl.selectFrom(WORKFLOW_RUN).where(WORKFLOW_RUN.ISSUE_ID.eq(issue)).fetchSingle();
    JsonNode after = om.readTree(runRow.get(WORKFLOW_RUN.CONTEXT).data()).get("_qa");
    assertThat(runRow.get(WORKFLOW_RUN.CURRENT_NODE)).isEqualTo("work");
    assertThat(after.get(1).get("answer").asString()).isEqualTo("B 로 해 주세요");
    assertThat(after.get(0).has("answer")).isFalse();
  }

  /** 지금 노드의 열린 방문을 막힘·실행을 SUSPENDED 로 — 사람 노드에서 멈춘 실행을 흉내 낸다(복구 조치를 다시 걸 수 있게). */
  private void suspendOpenVisit(long issue, String nodeKey) {
    dsl.update(NODE_RUN)
        .set(NODE_RUN.STATUS, "BLOCKED")
        .where(NODE_RUN.NODE_KEY.eq(nodeKey))
        .and(NODE_RUN.LEFT_AT.isNull())
        .and(
            NODE_RUN.RUN_ID.eq(
                dsl.select(WORKFLOW_RUN.ID)
                    .from(WORKFLOW_RUN)
                    .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))))
        .execute();
    dsl.update(WORKFLOW_RUN)
        .set(WORKFLOW_RUN.STATUS, "SUSPENDED")
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .execute();
  }

  /**
   * {@link #yaml(long, boolean)} 의 check 에 질문 경로 노드 check_ask(returnTo check, answered 만)를 더한 정의.
   */
  private String checkAskYaml(long bot) {
    String yaml =
        yaml(bot, false)
            .replace(
                "  check: { type: human_task, role: lead, outcomes: { ok: { to: end } } }\n",
                "  check:\n    type: human_task\n    role: lead\n    outcomes:\n"
                    + "      ok: { to: end }\n"
                    + "      ask: { to: check_ask, assignTo: lead, requireComment: true }\n"
                    + "  check_ask:\n    type: human_task\n    role: lead\n    returnTo: check\n"
                    + "    outcomes:\n      answered: { to: check, assignTo: keep, requireComment: true }\n");
    assertThat(yaml).contains("check_ask:").contains("returnTo: check");
    return yaml;
  }

  /** 이슈 챗 글 본문(작성 순). */
  private List<String> chatBodies(long issue) {
    return dsl.select(CHAT_MESSAGE.BODY)
        .from(CHAT_MESSAGE)
        .join(CHAT_THREAD)
        .on(CHAT_THREAD.ID.eq(CHAT_MESSAGE.THREAD_ID))
        .where(CHAT_THREAD.ISSUE_ID.eq(issue))
        .orderBy(CHAT_MESSAGE.ID)
        .fetch(CHAT_MESSAGE.BODY);
  }

  /** 이슈 댓글 수 — 질문 글로 남긴 조치가 댓글을 늘리지 않는지 보는 단언에 쓴다. */
  private int commentCount(long issue) {
    return dsl.fetchCount(ISSUE_COMMENT, ISSUE_COMMENT.ISSUE_ID.eq(issue));
  }

  // ───────────────────────── 질문 경로 노드로 오류 경로·다시 시도 (WP-3098) ─────────────────────────

  @Test
  @DisplayName("ON_ERROR 질문 경로 노드 — 의견이 없거나 공백·제로폭뿐이면 422 WORKFLOW_COMMENT_REQUIRED, 아무것도 쓰지 않는다")
  void onError_questionNode_withoutComment_422() {
    long bot = agent("EXTERNAL");
    long issue = startedIssue(askOnErrorYaml(bot, "work_ask"));
    reportOk(issue, bot, "BLOCKED", "막혔습니다");
    int commentsBefore = commentCount(issue);

    for (String blank : new String[] {null, "", "   ", "\u200b"}) {
      JsonNode body = expect(recover(issue, "ON_ERROR", null, blank, 1), lead, 422);
      assertThat(code(body)).isEqualTo("WORKFLOW_COMMENT_REQUIRED");
    }

    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    assertThat(runRevision(issue)).isEqualTo(1);
    assertThat(chatBodies(issue)).isEmpty();
    assertThat(commentCount(issue)).isEqualTo(commentsBefore);
  }

  @Test
  @DisplayName("ON_ERROR 질문 경로 노드 — 의견은 이슈 챗 질문 글이 되고 댓글은 늘지 않으며 _qa 에 질문 항목·이벤트에 질문 글 id 가 남는다")
  void onError_questionNode_postsChatQuestion() {
    long bot = agent("EXTERNAL");
    long issue = startedIssue(askOnErrorYaml(bot, "work_ask"));
    reportOk(issue, bot, "BLOCKED", "막혔습니다");
    int commentsBefore = commentCount(issue);

    JsonNode v = ok(recover(issue, "ON_ERROR", null, "어느 쪽으로 할까요?", 1), lead);

    assertThat(v.get("currentNode").get("key").asString()).isEqualTo("work_ask");
    assertThat(runStatus(issue)).isEqualTo("WAITING");
    var rows =
        dsl.select(
                CHAT_MESSAGE.ID,
                CHAT_MESSAGE.AUTHOR_ID,
                CHAT_MESSAGE.IS_QUESTION,
                CHAT_MESSAGE.BODY)
            .from(CHAT_MESSAGE)
            .join(CHAT_THREAD)
            .on(CHAT_THREAD.ID.eq(CHAT_MESSAGE.THREAD_ID))
            .where(CHAT_THREAD.ISSUE_ID.eq(issue))
            .fetch();
    assertThat(rows).hasSize(1);
    assertThat(rows.getFirst().get(CHAT_MESSAGE.BODY)).isEqualTo("어느 쪽으로 할까요?");
    assertThat(rows.getFirst().get(CHAT_MESSAGE.IS_QUESTION)).isTrue();
    assertThat(rows.getFirst().get(CHAT_MESSAGE.AUTHOR_ID)).isEqualTo(lead);
    assertThat(commentCount(issue)).isEqualTo(commentsBefore);
    JsonNode qa = v.get("context").get("_qa").get(0);
    assertThat(qa.get("askNode").asString()).isEqualTo("work");
    assertThat(qa.get("answerNode").asString()).isEqualTo("work_ask");
    assertThat(qa.get("via").asString()).isEqualTo("recover");
    assertThat(qa.get("questionMessageId").asLong())
        .isEqualTo(rows.getFirst().get(CHAT_MESSAGE.ID));
    JsonNode payload =
        om.readTree(
            lastEventOfType(issue, "ON_ERROR_MOVED").get(WORKFLOW_RUN_EVENT.PAYLOAD).data());
    assertThat(payload.get("questionMessageId").asLong())
        .isEqualTo(rows.getFirst().get(CHAT_MESSAGE.ID));
    assertThat(payload.has("commentId")).isFalse();
  }

  @Test
  @DisplayName("ON_ERROR — onError 대상이 decision 이고 그 기본 간선이 질문 경로 노드면 의견 없이 422, 의견이 있으면 질문 글이 된다")
  void onError_viaDecision_toQuestionNode_requiresComment() {
    long bot = agent("EXTERNAL");
    long issue = startedIssue(askOnErrorYaml(bot, "qroute"));
    reportOk(issue, bot, "BLOCKED", "막혔습니다");

    JsonNode body = expect(recover(issue, "ON_ERROR", null, null, 1), lead, 422);

    assertThat(code(body)).isEqualTo("WORKFLOW_COMMENT_REQUIRED");
    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    assertThat(chatBodies(issue)).isEmpty();

    JsonNode v = ok(recover(issue, "ON_ERROR", null, "어느 쪽으로 할까요?", 1), lead);

    assertThat(v.get("currentNode").get("key").asString()).isEqualTo("work_ask");
    assertThat(chatBodies(issue)).containsExactly("어느 쪽으로 할까요?");
    assertThat(v.get("context").get("_qa").get(0).get("answerNode").asString())
        .isEqualTo("work_ask");
  }

  @Test
  @DisplayName("ON_ERROR 질문 경로가 아닌 노드 — 의견 없이도 되고 이슈 댓글·챗 글은 없다")
  void onError_nonQuestionNode_commentStaysOptional() {
    long bot = agent("EXTERNAL");
    long issue = startedIssue(askOnErrorYaml(bot, "triage"));
    reportOk(issue, bot, "BLOCKED", "막혔습니다");

    ok(recover(issue, "ON_ERROR", null, null, 1), lead);

    assertThat(runStatus(issue)).isEqualTo("WAITING");
    assertThat(commentCount(issue)).isZero();
    assertThat(chatBodies(issue)).isEmpty();
  }

  @Test
  @DisplayName("ON_ERROR 질문 경로가 아닌 노드 — 의견을 주면 이슈 댓글이 되고 챗 글은 없다")
  void onError_nonQuestionNode_commentIsIssueComment() {
    long bot = agent("EXTERNAL");
    long issue = startedIssue(askOnErrorYaml(bot, "triage"));
    reportOk(issue, bot, "BLOCKED", "막혔습니다");

    ok(recover(issue, "ON_ERROR", null, "사람이 정리합니다", 1), lead);

    assertThat(commentBodies(issue)).contains("사람이 정리합니다");
    assertThat(chatBodies(issue)).isEmpty();
  }

  @Test
  @DisplayName("RETRY 답을 기다리던 질문 단계 — 의견 없이 되고 새 질문 글·미답 항목을 더 쌓지 않는다")
  void retry_questionNode_withPendingQuestion_noNewQuestion() {
    long bot = agent("EXTERNAL");
    long issue = startedIssue(askYaml(bot));
    reportOk(issue, bot, "BLOCKED", "막혔습니다");
    ok(recover(issue, "MOVE_TO", "work_ask", "어느 쪽으로 할까요?", 1), pm);
    suspendQuestionVisit(issue);

    JsonNode v = ok(recover(issue, "RETRY", null, null, runRevision(issue)), lead);

    assertThat(v.get("currentNode").get("key").asString()).isEqualTo("work_ask");
    assertThat(chatBodies(issue)).containsExactly("어느 쪽으로 할까요?");
    assertThat(v.get("context").get("_qa")).hasSize(1);
    assertThat(v.get("context").get("_qa").get(0).has("answer")).isFalse();
  }

  @Test
  @DisplayName("RETRY 미답 질문이 없는 질문 단계 — 의견 없이 422, 의견이 있으면 질문 글 1건 더·_qa 항목·이벤트에 질문 글 id")
  void retry_questionNode_withoutPending_requiresComment() {
    long bot = agent("EXTERNAL");
    long issue = startedIssue(askYaml(bot));
    reportOk(issue, bot, "BLOCKED", "막혔습니다");
    ok(recover(issue, "MOVE_TO", "work_ask", "어느 쪽으로 할까요?", 1), pm);
    suspendQuestionVisit(issue);
    // 저장 상태에서 앞 질문 항목을 비운다 — 질문 단계에 멈췄지만 답을 기다리는 질문이 없는 실행
    dsl.execute("update workflow_run set context = context - '_qa' where issue_id = ?", issue);
    int revision = runRevision(issue);
    int commentsBefore = commentCount(issue);

    for (String blank : new String[] {null, "", "   "}) {
      JsonNode body = expect(recover(issue, "RETRY", null, blank, revision), lead, 422);
      assertThat(code(body)).isEqualTo("WORKFLOW_COMMENT_REQUIRED");
      assertThat(commentCount(issue)).isEqualTo(commentsBefore);
    }
    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    assertThat(runRevision(issue)).isEqualTo(revision);
    assertThat(chatBodies(issue)).containsExactly("어느 쪽으로 할까요?");

    JsonNode v = ok(recover(issue, "RETRY", null, "다시 여쭙니다", revision), lead);

    assertThat(chatBodies(issue)).containsExactly("어느 쪽으로 할까요?", "다시 여쭙니다");
    assertThat(commentCount(issue)).isEqualTo(commentsBefore);
    assertThat(v.get("context").get("_qa")).hasSize(1);
    JsonNode qa = v.get("context").get("_qa").get(0);
    assertThat(qa.get("askNode").asString()).isEqualTo("work");
    assertThat(qa.get("answerNode").asString()).isEqualTo("work_ask");
    assertThat(qa.get("question").asString()).isEqualTo("다시 여쭙니다");
    assertThat(qa.get("via").asString()).isEqualTo("recover");
    JsonNode payload =
        om.readTree(lastEventOfType(issue, "RETRIED").get(WORKFLOW_RUN_EVENT.PAYLOAD).data());
    assertThat(payload.get("questionMessageId").asLong())
        .isEqualTo(qa.get("questionMessageId").asLong());
    assertThat(payload.has("commentId")).isFalse();
    assertThat(payload.has("questionNodeRunId")).isTrue();
  }

  @Test
  @DisplayName("MOVE_TO — 대상이 decision 이고 그 기본 간선이 질문 경로 노드면 의견 없이 422(상태 그대로), 의견이 있으면 질문 글이 된다")
  void moveTo_viaDecision_toQuestionNode_requiresComment() {
    long bot = agent("EXTERNAL");
    long issue = startedIssue(askOnErrorYaml(bot, "triage"));
    reportOk(issue, bot, "BLOCKED", "막혔습니다");
    int commentsBefore = commentCount(issue);

    JsonNode body = expect(recover(issue, "MOVE_TO", "qroute", null, 1), pm, 422);

    assertThat(code(body)).isEqualTo("WORKFLOW_COMMENT_REQUIRED");
    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    assertThat(runRevision(issue)).isEqualTo(1);
    assertThat(chatBodies(issue)).isEmpty();
    assertThat(commentCount(issue)).isEqualTo(commentsBefore);

    JsonNode v = ok(recover(issue, "MOVE_TO", "qroute", "어느 쪽으로 할까요?", 1), pm);

    assertThat(v.get("currentNode").get("key").asString()).isEqualTo("work_ask");
    assertThat(chatBodies(issue)).containsExactly("어느 쪽으로 할까요?");
    assertThat(v.get("context").get("_qa").get(0).get("answerNode").asString())
        .isEqualTo("work_ask");
    assertThat(commentCount(issue)).isEqualTo(commentsBefore);
  }

  @Test
  @DisplayName(
      "RETRY 연쇄 한도로 멈춘 decision 이 질문 경로 노드로 이어지면 의견 없이 422, 의견이 있으면 질문 글·_qa(via=recover)·RETRIED 이벤트에 질문 글 id")
  void retry_afterAutoLimit_intoQuestionNode_requiresComment() {
    long issue = startedIssue(chainQuestionYaml(21));
    // triage → d1…d21 — 20 단계를 넘어 d21 에서 멈춘다(d21 의 기본 간선은 질문 경로 노드 work_ask).
    ok(
        post(API + "/issues/" + issue + "/workflow/move")
            .content(
                json(
                    "fromNode",
                    "triage",
                    "outcome",
                    "go",
                    "expectedRevision",
                    0,
                    "idempotencyKey",
                    "k1")),
        lead);
    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    int revision = runRevision(issue);
    int commentsBefore = commentCount(issue);

    JsonNode body = expect(recover(issue, "RETRY", null, null, revision), lead, 422);

    assertThat(code(body)).isEqualTo("WORKFLOW_COMMENT_REQUIRED");
    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
    assertThat(runRevision(issue)).isEqualTo(revision);
    assertThat(chatBodies(issue)).isEmpty();

    JsonNode v = ok(recover(issue, "RETRY", null, "어느 쪽으로 할까요?", revision), lead);

    assertThat(v.get("currentNode").get("key").asString()).isEqualTo("work_ask");
    assertThat(chatBodies(issue)).containsExactly("어느 쪽으로 할까요?");
    assertThat(commentCount(issue)).isEqualTo(commentsBefore);
    JsonNode qa = v.get("context").get("_qa").get(0);
    assertThat(qa.get("answerNode").asString()).isEqualTo("work_ask");
    assertThat(qa.get("via").asString()).isEqualTo("recover");
    JsonNode payload =
        om.readTree(lastEventOfType(issue, "RETRIED").get(WORKFLOW_RUN_EVENT.PAYLOAD).data());
    assertThat(payload.get("questionMessageId").asLong())
        .isEqualTo(qa.get("questionMessageId").asLong());
  }

  @Test
  @DisplayName("RETRY 질문 경로가 아닌 task 노드 — 의견은 지금처럼 선택이고 있으면 이슈 댓글이다")
  void retry_normalTask_commentStaysOptional() {
    long bot = agent("EXTERNAL");
    long issue = startedIssue(askYaml(bot));
    reportOk(issue, bot, "BLOCKED", "막혔습니다");

    ok(recover(issue, "RETRY", null, null, 1), lead);
    assertThat(chatBodies(issue)).isEmpty();
    assertThat(commentCount(issue)).isZero();
  }

  /** work_ask 의 열린 질문 단계 방문을 막힌 것처럼 만들고 실행을 멈춘 상태로 둔다(질문 단계를 AI 가 맡아 반응 없음으로 멈춘 경우와 같은 저장 상태). */
  private void suspendQuestionVisit(long issue) {
    dsl.update(NODE_RUN)
        .set(NODE_RUN.STATUS, "BLOCKED")
        .where(NODE_RUN.NODE_KEY.eq("work_ask"))
        .and(NODE_RUN.LEFT_AT.isNull())
        .and(
            NODE_RUN.RUN_ID.eq(
                dsl.select(WORKFLOW_RUN.ID)
                    .from(WORKFLOW_RUN)
                    .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))))
        .execute();
    dsl.update(WORKFLOW_RUN)
        .set(WORKFLOW_RUN.STATUS, "SUSPENDED")
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .execute();
  }

  /**
   * {@link #askYaml(long)} 의 work 에 onError(→ target, lead)를 더한 정의. target 이 qroute 면 기본 간선이
   * work_ask 인 decision 을 더한다(work 의 결과 route 로 닿게 해 게시 검증의 도달 가능성을 맞춘다).
   */
  private String askOnErrorYaml(long bot, String target) {
    String yaml =
        askYaml(bot)
            .replace(
                "instructions: 작업",
                "instructions: 작업\n    onError: { to: " + target + ", assignTo: lead }")
            .replace(
                "      escalate: { to: triage, assignTo: lead }\n",
                "      escalate: { to: triage, assignTo: lead }\n"
                    + "      route: { to: qroute, assignTo: lead }\n")
            .replace(
                "  end: { type: end }\n",
                "  qroute: { type: decision, default: work_ask }\n  end: { type: end }\n");
    assertThat(yaml).contains("onError: { to: " + target).contains("qroute: { type: decision");
    return yaml;
  }

  // ───────────────────────── 취소 ─────────────────────────

  @Test
  @DisplayName("CANCEL — 실행 CANCELED·열린 방문 CANCELED·AI 작업 CANCELED·RunEnded(CANCELED)")
  void cancel_endsRunAndAgentWork() {
    long bot = agent("EXTERNAL");
    long issue = startedIssue(bot, true);
    reportOk(issue, bot, "BLOCKED", "막혔습니다");
    events.clear();

    JsonNode v = ok(recover(issue, "CANCEL", null, null, 1), lead);

    assertThat(v.get("status").asString()).isEqualTo("CANCELED");
    assertThat(runStatus(issue)).isEqualTo("CANCELED");
    Record visit = nodeRuns(issue, "work").getFirst();
    assertThat(visit.get(NODE_RUN.STATUS)).isEqualTo("CANCELED");
    assertThat(visit.get(NODE_RUN.LEFT_AT)).isNotNull();
    assertThat(activeStates(issue, bot)).isEmpty();
    assertThat(allStates(issue, bot)).containsExactly("CANCELED");
    assertThat(events.stream(WorkflowRunEnded.class).map(WorkflowRunEnded::status))
        .containsExactly("CANCELED");
    assertThat(wakes()).isEmpty();
    Record ev = lastEventOfType(issue, "RUN_CANCELED");
    assertThat(ev.get(WORKFLOW_RUN_EVENT.ACTOR_ID)).isEqualTo(lead);
  }

  @Test
  @DisplayName("WP-2408 CANCEL — 진행 중(RUNNING) 실행을 관리자가 취소: 실행·방문·AI 작업 종료, 이슈 상태 그대로")
  void cancel_running_byManager_endsRunKeepsIssueStatus() {
    long bot = agent("EXTERNAL");
    long issue = startedIssue(bot, true);
    events.clear();
    String statusBefore = issueStatus(issue);

    JsonNode v = ok(recover(issue, "CANCEL", null, "방향 바뀜", 0), pm);

    assertThat(v.get("status").asString()).isEqualTo("CANCELED");
    assertThat(runStatus(issue)).isEqualTo("CANCELED");
    Record visit = nodeRuns(issue, "work").getFirst();
    assertThat(visit.get(NODE_RUN.STATUS)).isEqualTo("CANCELED");
    assertThat(visit.get(NODE_RUN.LEFT_AT)).isNotNull();
    assertThat(activeStates(issue, bot)).isEmpty();
    assertThat(allStates(issue, bot)).contains("CANCELED");
    assertThat(wakes()).isEmpty();
    assertThat(lastEventOfType(issue, "RUN_CANCELED").get(WORKFLOW_RUN_EVENT.ACTOR_ID))
        .isEqualTo(pm);
    assertThat(issueStatus(issue)).isEqualTo(statusBefore);
  }

  @Test
  @DisplayName("WP-2408 CANCEL — 지금 노드·방문을 찾을 수 없는 진행 중 실행도 관리자가 취소할 수 있다(다른 조치는 409 NOT_ACTIVE)")
  void cancel_running_withoutCurrentVisit_endsRun() {
    long bot = agent("EXTERNAL");
    long issue = startedIssue(bot, true);
    // 저장 상태가 깨져 지금 노드 키가 정의에도 방문에도 없는 실행을 만든다.
    dsl.update(WORKFLOW_RUN)
        .set(WORKFLOW_RUN.CURRENT_NODE, "gone")
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .execute();

    JsonNode v = ok(recover(issue, "CANCEL", null, null, 0), pm);

    assertThat(v.get("status").asString()).isEqualTo("CANCELED");
    assertThat(runStatus(issue)).isEqualTo("CANCELED");
    assertThat(nodeRuns(issue, "work").getFirst().get(NODE_RUN.STATUS)).isEqualTo("CANCELED");
    // 지금 방문을 못 찾아도 마지막 방문 담당 AI 의 작업은 닫는다.
    assertThat(activeStates(issue, bot)).isEmpty();
  }

  @Test
  @DisplayName("WP-2408 CANCEL — 진행 중 실행을 일반 구성원이 하면 403 이고 아무것도 바뀌지 않는다")
  void cancel_running_byNonManager_403() {
    long bot = agent("EXTERNAL");
    long issue = startedIssue(bot, true);

    JsonNode body = expect(recover(issue, "CANCEL", null, null, 0), lead, 403);

    assertThat(code(body)).isEqualTo("WORKFLOW_NOT_MANAGER");
    assertThat(body.get("message").asString()).isEqualTo("진행 중인 실행 취소는 프로젝트 관리자만 할 수 있습니다.");
    assertThat(runStatus(issue)).isEqualTo("RUNNING");
    assertThat(nodeRuns(issue, "work")).hasSize(1);
    assertThat(nodeRuns(issue, "work").getFirst().get(NODE_RUN.LEFT_AT)).isNull();
  }

  @Test
  @DisplayName("WP-2408 CANCEL — 진행 중 실행의 revision 이 다르면 409 WORKFLOW_STALE")
  void cancel_running_staleRevision_409() {
    long bot = agent("EXTERNAL");
    long issue = startedIssue(bot, true);

    JsonNode body = expect(recover(issue, "CANCEL", null, null, 5), pm, 409);

    assertThat(code(body)).isEqualTo("WORKFLOW_STALE");
    assertThat(runStatus(issue)).isEqualTo("RUNNING");
  }

  @Test
  @DisplayName("WP-2408 RETRY — 진행 중 실행은 관리자라도 409 WORKFLOW_NOT_SUSPENDED")
  void retry_running_byManager_stillNotSuspended_409() {
    long bot = agent("EXTERNAL");
    long issue = startedIssue(bot, true);

    JsonNode body = expect(recover(issue, "RETRY", null, null, 0), pm, 409);

    assertThat(code(body)).isEqualTo("WORKFLOW_NOT_SUSPENDED");
    assertThat(runStatus(issue)).isEqualTo("RUNNING");
  }

  @Test
  @DisplayName("WP-2408 CANCEL — 취소한 이슈에 워크플로우를 다시 시작하면 새 실행이 RUNNING")
  void cancel_running_thenRestart_opensNewRun() {
    long bot = agent("EXTERNAL");
    long wf = publish(yaml(bot, true));
    long issue = issue(lead);
    ok(
        post(API + "/issues/" + issue + "/workflow/start")
            .content(json("workflowId", wf, "dryRun", false)),
        pm);
    ok(recover(issue, "CANCEL", null, null, 0), pm);

    ok(
        post(API + "/issues/" + issue + "/workflow/start")
            .content(json("workflowId", wf, "dryRun", false)),
        pm);

    // 실행이 둘(옛 CANCELED·새 RUNNING)이라 runStatus 대신 상태 목록으로 확인한다.
    assertThat(
            dsl.select(WORKFLOW_RUN.STATUS)
                .from(WORKFLOW_RUN)
                .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
                .fetch(WORKFLOW_RUN.STATUS))
        .containsExactlyInAnyOrder("CANCELED", "RUNNING");
  }

  /** 이슈 행의 status 를 다시 읽는다(WP-2408 — 취소가 이슈 상태를 바꾸지 않는지 비교). */
  private String issueStatus(long issue) {
    return dsl.select(ISSUE.STATUS).from(ISSUE).where(ISSUE.ID.eq(issue)).fetchSingle(ISSUE.STATUS);
  }

  // ───────────────────────── 공통 거절 ─────────────────────────

  @Test
  @DisplayName("멈추지 않은(ACTIVE 노드) 실행의 조치는 409 WORKFLOW_NOT_SUSPENDED")
  void recover_onActiveNode_409() {
    long bot = agent("EXTERNAL");
    long issue = startedIssue(bot, true);

    JsonNode body = expect(recover(issue, "RETRY", null, null, 0), lead, 409);

    assertThat(code(body)).isEqualTo("WORKFLOW_NOT_SUSPENDED");
    assertThat(runStatus(issue)).isEqualTo("RUNNING");
    assertThat(nodeRuns(issue, "work")).hasSize(1);
  }

  @Test
  @DisplayName("본 뒤 revision 이 바뀌었으면 409 WORKFLOW_STALE(지금 revision 을 싣는다)")
  void recover_staleRevision_409() {
    long bot = agent("EXTERNAL");
    long issue = startedIssue(bot, true);
    reportOk(issue, bot, "BLOCKED", "막혔습니다");

    JsonNode body = expect(recover(issue, "CANCEL", null, null, 0), lead, 409);

    assertThat(code(body)).isEqualTo("WORKFLOW_STALE");
    assertThat(body.get("errors").get("revision").asString()).isEqualTo("1");
    assertThat(runStatus(issue)).isEqualTo("SUSPENDED");
  }

  @Test
  @DisplayName("활성 실행이 없으면 409 WORKFLOW_NOT_ACTIVE")
  void recover_noActiveRun_409() {
    long issue = issue(lead);

    JsonNode body = expect(recover(issue, "RETRY", null, null, 0), lead, 409);

    assertThat(code(body)).isEqualTo("WORKFLOW_NOT_ACTIVE");
  }

  // ───────────────────────── 도우미 ─────────────────────────

  /**
   * lead 가 담당이면 decision 을 지나 bot 이 맡는 work(agent_task)에 머무는 정의. withOnError 면 work 에 onError(→
   * triage, lead) 가 있다. check 는 관리자 옮기기의 대상(사람 노드)이다. triage 는 onError 가 없어도 닿는 노드여야
   * 게시되므로(NODE_UNREACHABLE) escalate 결과로도 잇는다.
   */
  private String yaml(long bot, boolean withOnError) {
    return yaml(bot, withOnError ? "\n    onError: { to: triage, assignTo: lead }" : "");
  }

  /** {@link #yaml(long, boolean)} 의 work 노드에 줄(앞에 줄바꿈·들여쓰기 4칸)을 더한 정의. */
  private String yaml(long bot, String workExtra) {
    return """
    schema: genia/workflow@1
    name: 조치
    roles:
      lead: { members: ["%s"] }
      bot: { members: ["%s"] }
    nodes:
      start: { type: start }
      route: { type: decision, default: work }
      work:
        type: agent_task
        role: bot
        instructions: 작업%s
        outcomes:
          done: { to: check, assignTo: lead }
          escalate: { to: triage, assignTo: lead }
      triage: { type: human_task, role: lead, outcomes: { ok: { to: end } } }
      check: { type: human_task, role: lead, outcomes: { ok: { to: end } } }
      end: { type: end }
    start:
      - { when: { assigneeRole: lead }, to: route }
    """
        .formatted(username(lead), username(bot), workExtra);
  }

  /**
   * n 개의 decision 이 줄지은 정의 — triage(lead) 의 go 가 d1 로 가고 dn 이 dev(개발 AI) 로 간다. 21 이면 연쇄 한도(20)를
   * 넘는다.
   */
  private String chainYaml(long dev, int n) {
    StringBuilder nodes = new StringBuilder();
    for (int i = 1; i <= n; i++) {
      nodes.append("  d").append(i).append(": { type: decision, default: ");
      nodes.append(i == n ? "dev" : "d" + (i + 1)).append(" }\n");
    }
    return """
    schema: genia/workflow@1
    name: 긴 연쇄
    roles:
      lead: { members: ["%s"] }
      developer: { members: ["%s"] }
    nodes:
      start: { type: start }
      triage: { type: agent_task, role: lead, instructions: 분류, outcomes: { go: { to: d1, assignTo: developer } } }
    %s  dev: { type: agent_task, role: developer, instructions: 개발, outcomes: { done: { to: end } } }
      end: { type: end }
    start:
      - { when: { assigneeRole: lead }, to: triage }
    """
        .formatted(username(lead), username(dev), nodes);
  }

  /**
   * n 개의 decision 이 줄지고 마지막 dn 의 기본 간선이 질문 경로 노드(work_ask)로 가는 정의 — 21 이면 연쇄 한도(20)를 넘어 d21 에서 멈추고,
   * 다시 시도(RETRY)가 d21 을 새 연쇄 계수로 지나 질문 단계에 닿는다.
   */
  private String chainQuestionYaml(int n) {
    StringBuilder nodes = new StringBuilder();
    for (int i = 1; i <= n; i++) {
      nodes.append("  d").append(i).append(": { type: decision, default: ");
      nodes.append(i == n ? "work_ask" : "d" + (i + 1)).append(" }\n");
    }
    return """
    schema: genia/workflow@1
    name: 질문으로 이어지는 연쇄
    roles:
      lead: { members: ["%s"] }
    nodes:
      start: { type: start }
      triage:
        type: human_task
        role: lead
        outcomes:
          go: { to: d1, assignTo: lead }
          ask: { to: work_ask, assignTo: lead, requireComment: true }
          done: { to: end }
    %s  work_ask:
        type: human_task
        role: lead
        returnTo: triage
        outcomes:
          answered: { to: triage, assignTo: keep, requireComment: true }
      end: { type: end }
    start:
      - { when: { assigneeRole: lead }, to: triage }
    """
        .formatted(username(lead), nodes);
  }

  /**
   * lead 가 담당이면 사람 노드 triage 에 머물고, triage 의 go 가 두 AI(bots 역할) 가 함께 맡는 work 로 가는 정의 — 한 노드에 AI 둘을
   * 둬 조치 다시 시도가 빠진 담당만 거르는지 본다.
   */
  private String pairYaml(long bot, long bot2) {
    return """
    schema: genia/workflow@1
    name: 둘이 함께
    roles:
      lead: { members: ["%s"] }
      bots: { members: ["%s", "%s"] }
    nodes:
      start: { type: start }
      triage: { type: human_task, role: lead, outcomes: { go: { to: work, assignTo: bots } } }
      work: { type: agent_task, role: bots, instructions: 작업, outcomes: { done: { to: end } } }
      end: { type: end }
    start:
      - { when: { assigneeRole: lead }, to: triage }
    """
        .formatted(username(lead), username(bot), username(bot2));
  }

  /** 담당 교체 REST(PUT assignees) — 관리자가 보낸다. */
  private MockHttpServletRequestBuilder assign(long issue, long... userIds) {
    List<Long> ids = new ArrayList<>();
    for (long u : userIds) {
      ids.add(u);
    }
    return put(API + "/projects/" + key + "/issues/" + issueNumber(issue) + "/assignees")
        .content(om.writeValueAsString(Map.of("userIds", ids)));
  }

  /** 지금 이슈 담당 id. */
  private List<Long> issueAssignees(long issue) {
    return dsl.select(ISSUE_ASSIGNEE.USER_ID)
        .from(ISSUE_ASSIGNEE)
        .where(ISSUE_ASSIGNEE.ISSUE_ID.eq(issue))
        .fetch(ISSUE_ASSIGNEE.USER_ID);
  }

  private MockHttpServletRequestBuilder recover(
      long issue, String action, String toNode, String comment, int revision) {
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("action", action);
    if (toNode != null) body.put("toNode", toNode);
    if (comment != null) body.put("comment", comment);
    body.put("expectedRevision", revision);
    return post(API + "/issues/" + issue + "/workflow/recover")
        .content(om.writeValueAsString(body));
  }

  /** lead 가 담당인 이슈에 정의를 시작해 bot 이 맡는 work 에 머물게 한 이슈 id. */
  private long startedIssue(long bot, boolean withOnError) {
    return startedIssue(yaml(bot, withOnError));
  }

  /** lead 가 담당인 이슈에 주어진 정의를 시작한 이슈 id. */
  private long startedIssue(String yaml) {
    long wf = publish(yaml);
    long issue = issue(lead);
    ok(
        post(API + "/issues/" + issue + "/workflow/start")
            .content(json("workflowId", wf, "dryRun", false)),
        pm);
    return issue;
  }

  private long human() {
    long id = withMembership(TestFixtures.createHuman(dsl));
    TestFixtures.grantRole(dsl, id, "USER");
    return id;
  }

  /** 프로젝트 구성원 AI — runtime 은 INTERNAL|EXTERNAL. */
  private long agent(String runtime) {
    long id = withMembership(TestFixtures.createAgentNoToken(dsl));
    dsl.update(USER).set(USER.AGENT_RUNTIME, runtime).where(USER.ID.eq(id)).execute();
    projectMemberRepository.insert(projectId, id, "MEMBER");
    return id;
  }

  private String username(long userId) {
    return dsl.select(USER.USERNAME).from(USER).where(USER.ID.eq(userId)).fetchSingle().value1();
  }

  /** 이 프로젝트에 게시하고 켠 정의 id. */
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

  /** 관리자가 담당을 넣어 만든 이슈 id. */
  private long issue(long... assignees) {
    List<Long> ids = new ArrayList<>();
    for (long a : assignees) {
      ids.add(a);
    }
    JsonNode body =
        expect(
            post(API + "/projects/" + key + "/issues")
                .content(json("title", "이슈", "assigneeIds", List.of())),
            pm,
            200);
    long id = body.get("id").asLong();
    seedAssignees(id, assignees);
    return id;
  }

  /**
   * 시험 준비 — 담당을 이슈 생성·담당 교체 API 가 아니라 행으로 바로 넣는다. WP-2120 이후 API 로 시작 조건에 맞는 담당을 넣으면 실행이 자동으로 시작돼,
   * 「담당만 있고 아직 시작 전」 이슈를 시험이 직접 시작(start)하는 이 시험의 흐름과 부딪히기 때문이다.
   */
  private void seedAssignees(long issue, long... users) {
    com.workplace.support.TestFixtures.seedAssignees(dsl, pm, issue, users);
  }

  /** 실제 보고 REST(PUT agent-work) — 그 AI 의 ak_ 키와 수행 도구 헤더로 보낸다. 200 을 기대한다. */
  private void reportOk(long issue, long worker, String state, String note) {
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("state", state);
    body.put("note", note);
    var req =
        put(API + "/projects/" + key + "/issues/" + issueNumber(issue) + "/agent-work")
            .contentType(MediaType.APPLICATION_JSON)
            .content(om.writeValueAsString(body))
            .header(
                "Authorization",
                "Bearer "
                    + agentKeyService
                        .issue(pm, worker, new IssueAgentKeyRequest("wf"))
                        .plaintextKey())
            .header(AgentToolContext.HEADER, "claude-code");
    try {
      var response = mvc.perform(req).andReturn().getResponse();
      String text = response.getContentAsString(StandardCharsets.UTF_8);
      assertThat(response.getStatus()).as("%s", text).isEqualTo(200);
    } catch (Exception e) {
      throw new IllegalStateException("보고 실패", e);
    } finally {
      TenantContext.set(1L);
    }
  }

  private int issueNumber(long issue) {
    return dsl.select(ISSUE.NUMBER).from(ISSUE).where(ISSUE.ID.eq(issue)).fetchSingle(ISSUE.NUMBER);
  }

  /** 워크플로우 노드 깨우기 이벤트. */
  private List<WorkflowNodeWakeEvent> wakes() {
    return events.stream(WorkflowNodeWakeEvent.class).toList();
  }

  /** 그 작업자의 진행 중 agent_work 상태. */
  private List<String> activeStates(long issue, long worker) {
    return dsl.select(AGENT_WORK.STATE)
        .from(AGENT_WORK)
        .where(AGENT_WORK.ISSUE_ID.eq(issue))
        .and(AGENT_WORK.WORKER_ID.eq(worker))
        .and(AGENT_WORK.ENDED_AT.isNull())
        .fetch(AGENT_WORK.STATE);
  }

  /** 그 작업자의 모든 agent_work 상태(id 순). */
  private List<String> allStates(long issue, long worker) {
    return dsl.select(AGENT_WORK.STATE)
        .from(AGENT_WORK)
        .where(AGENT_WORK.ISSUE_ID.eq(issue))
        .and(AGENT_WORK.WORKER_ID.eq(worker))
        .orderBy(AGENT_WORK.ID)
        .fetch(AGENT_WORK.STATE);
  }

  /** 그 작업자의 진행 중 agent_work note(없으면 null). */
  private String activeNote(long issue, long worker) {
    return dsl.select(AGENT_WORK.NOTE)
        .from(AGENT_WORK)
        .where(AGENT_WORK.ISSUE_ID.eq(issue))
        .and(AGENT_WORK.WORKER_ID.eq(worker))
        .and(AGENT_WORK.ENDED_AT.isNull())
        .fetchSingle(AGENT_WORK.NOTE);
  }

  private long activeRowId(long issue, long worker) {
    return dsl.select(AGENT_WORK.ID)
        .from(AGENT_WORK)
        .where(AGENT_WORK.ISSUE_ID.eq(issue))
        .and(AGENT_WORK.WORKER_ID.eq(worker))
        .and(AGENT_WORK.ENDED_AT.isNull())
        .fetchSingle(AGENT_WORK.ID);
  }

  /** 그 노드의 방문 행(들어간 순서). */
  private List<Record> nodeRuns(long issue, String nodeKey) {
    return dsl
        .select(
            NODE_RUN.STATUS,
            NODE_RUN.ERROR,
            NODE_RUN.LEFT_AT,
            NODE_RUN.VISIT_NO,
            NODE_RUN.WAITING_REASON,
            NODE_RUN.ASSIGNEE_IDS)
        .from(NODE_RUN)
        .join(WORKFLOW_RUN)
        .on(WORKFLOW_RUN.ID.eq(NODE_RUN.RUN_ID))
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .and(NODE_RUN.NODE_KEY.eq(nodeKey))
        .orderBy(NODE_RUN.ID)
        .fetch()
        .stream()
        .map(r -> (Record) r)
        .toList();
  }

  private String runStatus(long issue) {
    return dsl.select(WORKFLOW_RUN.STATUS)
        .from(WORKFLOW_RUN)
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .fetchSingle(WORKFLOW_RUN.STATUS);
  }

  private int runRevision(long issue) {
    return dsl.select(WORKFLOW_RUN.REVISION)
        .from(WORKFLOW_RUN)
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .fetchSingle(WORKFLOW_RUN.REVISION);
  }

  /** 실행 이벤트 type(일어난 순서). */
  private List<String> runEvents(long issue) {
    return dsl.select(WORKFLOW_RUN_EVENT.TYPE)
        .from(WORKFLOW_RUN_EVENT)
        .join(WORKFLOW_RUN)
        .on(WORKFLOW_RUN.ID.eq(WORKFLOW_RUN_EVENT.RUN_ID))
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .orderBy(WORKFLOW_RUN_EVENT.ID)
        .fetch(WORKFLOW_RUN_EVENT.TYPE);
  }

  /** 가장 최근 실행 이벤트. */
  private Record lastEvent(long issue) {
    return dsl.select(
            WORKFLOW_RUN_EVENT.TYPE, WORKFLOW_RUN_EVENT.ACTOR_ID, WORKFLOW_RUN_EVENT.PAYLOAD)
        .from(WORKFLOW_RUN_EVENT)
        .join(WORKFLOW_RUN)
        .on(WORKFLOW_RUN.ID.eq(WORKFLOW_RUN_EVENT.RUN_ID))
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .orderBy(WORKFLOW_RUN_EVENT.ID.desc())
        .limit(1)
        .fetchSingle();
  }

  /** 그 type 의 가장 최근 실행 이벤트. */
  private Record lastEventOfType(long issue, String type) {
    return dsl.select(
            WORKFLOW_RUN_EVENT.TYPE, WORKFLOW_RUN_EVENT.ACTOR_ID, WORKFLOW_RUN_EVENT.PAYLOAD)
        .from(WORKFLOW_RUN_EVENT)
        .join(WORKFLOW_RUN)
        .on(WORKFLOW_RUN.ID.eq(WORKFLOW_RUN_EVENT.RUN_ID))
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .and(WORKFLOW_RUN_EVENT.TYPE.eq(type))
        .orderBy(WORKFLOW_RUN_EVENT.ID.desc())
        .limit(1)
        .fetchSingle();
  }

  /** 이슈 댓글 본문. */
  private List<String> commentBodies(long issue) {
    return dsl.select(ISSUE_COMMENT.BODY)
        .from(ISSUE_COMMENT)
        .where(ISSUE_COMMENT.ISSUE_ID.eq(issue))
        .fetch(ISSUE_COMMENT.BODY);
  }

  private static String code(JsonNode body) {
    return body.get("errors").get("code").asString();
  }

  private String json(Object... pairs) {
    Map<String, Object> map = new LinkedHashMap<>();
    for (int i = 0; i < pairs.length; i += 2) {
      map.put((String) pairs[i], pairs[i + 1]);
    }
    return om.writeValueAsString(map);
  }

  /**
   * AI 의 ak_ 키·수행 도구 헤더로 보낸다(reportOk 와 같은 인증). AI 는 사람 JWT 로는 issue:write 가 없어 거절되므로, 담당 판정까지 닿으려면
   * 키로 보내야 한다.
   */
  private JsonNode expectAsAgent(MockHttpServletRequestBuilder req, long worker, int status) {
    req.contentType(MediaType.APPLICATION_JSON);
    req.header(
        "Authorization",
        "Bearer "
            + agentKeyService.issue(pm, worker, new IssueAgentKeyRequest("wf")).plaintextKey());
    req.header(AgentToolContext.HEADER, "claude-code");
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
