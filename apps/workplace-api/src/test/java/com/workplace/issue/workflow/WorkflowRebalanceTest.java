package com.workplace.issue.workflow;

import static com.workplace.jooq.Tables.AGENT_RUNTIME_SETTING;
import static com.workplace.jooq.Tables.AGENT_WORK;
import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.ISSUE_ASSIGNEE;
import static com.workplace.jooq.Tables.ISSUE_COMMENT;
import static com.workplace.jooq.Tables.NODE_RUN;
import static com.workplace.jooq.Tables.USER;
import static com.workplace.jooq.Tables.WORKFLOW_RUN;
import static com.workplace.jooq.Tables.WORKFLOW_RUN_EVENT;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.Mockito.doAnswer;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.outbound.WorkflowRunEvents.WorkflowNodeEntered;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.issue.workflow.service.WorkflowRebalanceService;
import com.workplace.jooq.tables.records.NodeRunRecord;
import java.time.Duration;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.context.event.ApplicationEvents;
import org.springframework.test.context.event.RecordApplicationEvents;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;

/**
 * WP-2778 다시 나누기(WorkflowRebalanceService) — 자리가 찬 AI 가 아직 시작하지 않은 agent_task 방문을 기준
 * 시간(rebalance.after) 넘게 기다리게 하면, 같은 노드 후보 중 여유 있는 AI 로 방문 담당·이슈 담당을 옮기고 원래 AI 작업을 CANCELED 로 닫은 뒤
 * 새 AI 를 깨운다.
 *
 * <p>시험 모양은 {@code WorkflowUnresponsiveTest} 와 같다 — 시험 트랜잭션 안에서 서비스를 직접 부르고(스케줄러는 테스트 프로필에서 꺼져 있다)
 * 방문 트랜잭션(NESTED)은 세이브포인트로 돈다. 시각은 방문 entered_at 기준으로 runDue 에 넘긴다. 반환값은 테넌트 전체 수라 이 시험이 만든 이슈의 상태로
 * 판정한다.
 *
 * <p>AI 는 모두 Works 가 띄우는(managed) 외부 AI 로 만든다 — 자리 상한(slot_limit)·켜짐·새 일 받기를 시험마다 정할 수 있고, 1분 전 접속을
 * 넣어 OFFLINE 이 아니게 한다. 자리(slots.used)는 다른 이슈의 WORKING 작업 행으로 채운다.
 */
@Transactional
@RecordApplicationEvents
class WorkflowRebalanceTest extends WorkflowRebalanceTestBase {

  @Autowired WorkflowRebalanceService rebalanceService;
  @Autowired ApplicationEvents applicationEvents;

  /** 잠근 뒤 재확인 경합 시험용 스파이 — 평소엔 실제 구현을 부른다. */
  @MockitoSpyBean IssueRepository issueRepository;

  @AfterEach
  void clearTenant() {
    ReflectionTestUtils.setField(rebalanceService, "enabled", true);
    TenantContext.clear();
  }

  @Test
  @DisplayName("① 자리 찬 AI 가 31분 시작 안 한 노드 → 받을 AI 로 방문·이슈 담당이 바뀌고 작업 취소·깨움·댓글·이벤트 한 건")
  void moves_slotFullAgentsUnstartedVisit_toFreeAgent() {
    long a = managed("RUN", true, 1, "MID");
    long b = managed("RUN", true, 2, "MID");
    fillSlots(a, 1);
    long issue = started(yaml(List.of(a, b), "    rebalance: { after: PT30M }\n"), a);
    NodeRunRecord visit = visit(issue);
    assertThat(visit.getAssigneeIds()).containsExactly(a);
    assertThat(issueAssignees(issue)).contains(a);
    assertThat(workState(issue, a)).isEqualTo("SUBMITTED");
    // 원래 AI 는 사람이 넣은 이슈 담당이라 워크플로우 담당(workflow_assigned_ids)이 아니다.
    assertThat(visit.getWorkflowAssignedIds()).doesNotContain(a, b);
    applicationEvents.clear();

    assertThat(runDue(visit, 31)).isGreaterThanOrEqualTo(1);

    NodeRunRecord after = visit(issue);
    assertThat(after.getId()).isEqualTo(visit.getId());
    assertThat(after.getAssigneeIds()).containsExactly(b);
    assertThat(issueAssignees(issue)).contains(b).doesNotContain(a);
    // 원래 AI 가 사람이 넣은 담당이었으니 받을 AI 도 사람이 넣은 자리처럼 이슈 담당에만 둔다 — 노드를 떠나도 이슈에서 빠지지 않게.
    assertThat(after.getWorkflowAssignedIds()).doesNotContain(a, b);
    assertThat(lastWorkState(issue, a)).isEqualTo("CANCELED");
    // 깨우기 — 노드 진입 이벤트(새 AI)와 그 다리가 연 새 AI 의 시작 전 작업 행.
    List<WorkflowNodeEntered> entered =
        applicationEvents.stream(WorkflowNodeEntered.class)
            .filter(e -> e.issueId() == issue)
            .toList();
    assertThat(entered).hasSize(1);
    assertThat(entered.getFirst().assigneeIds()).containsExactly(b);
    assertThat(entered.getFirst().nodeKey()).isEqualTo("work");
    assertThat(workState(issue, b)).isEqualTo("SUBMITTED");
    assertThat(comments(issue))
        .containsExactly("[재할당] " + name(a) + " 가 다른 일을 하는 중이라 " + name(b) + " 로 옮김 (기다린 시간 31분)");
    // 시스템 작성자가 없어(author_id NOT NULL) 실행을 시작한 사람(pm)을 작성자로 쓴다 — 받을 AI 가 쓴 것처럼 보이지 않게.
    assertThat(commentAuthors(issue)).containsExactly(pm);
    List<JsonNode> changed = assigneeEvents(issue);
    assertThat(changed).hasSize(1);
    JsonNode p = changed.getFirst();
    assertThat(p.get("commentId").asLong()).isPositive();
    assertThat(p.get("reason").asString()).isEqualTo("rebalance");
    assertThat(p.get("nodeRunId").asLong()).isEqualTo(visit.getId());
    assertThat(p.get("previous").get(0).asLong()).isEqualTo(a);
    assertThat(p.get("assignees").get(0).asLong()).isEqualTo(b);
    assertThat(p.get("actor").isNull()).isTrue();
    assertThat(runRevision(issue)).isEqualTo(1);
  }

  @Test
  @DisplayName("① 원래 AI 가 워크플로우가 넣은 담당이면 받을 AI 가 그 자리(workflow_assigned_ids)를 이어받는다")
  void moves_receiverTakesWorkflowSlot_whenOriginalWasWorkflowAssigned() {
    long a = managed("RUN", true, 1, "MID");
    long b = managed("RUN", true, 2, "MID");
    fillSlots(a, 1);
    long issue = started(yaml(List.of(a, b), "    rebalance: { after: PT30M }\n"), a);
    NodeRunRecord visit = visit(issue);
    // 워크플로우가 a 를 이슈 담당에 넣은 경우로 맞춘다.
    dsl.update(NODE_RUN)
        .set(NODE_RUN.WORKFLOW_ASSIGNED_IDS, new Long[] {a})
        .where(NODE_RUN.ID.eq(visit.getId()))
        .execute();

    assertThat(runDue(visit(issue), 31)).isGreaterThanOrEqualTo(1);

    NodeRunRecord after = visit(issue);
    assertThat(after.getAssigneeIds()).containsExactly(b);
    assertThat(issueAssignees(issue)).contains(b).doesNotContain(a);
    assertThat(after.getWorkflowAssignedIds()).contains(b).doesNotContain(a);
  }

  @Test
  @DisplayName("받을 AI 고르기 — 둘 다 받을 수 있으면 난이도가 낮은 AI(원래 AI 이상)를 고른다")
  void moves_toLowestEligibleGrade() {
    long a = managed("RUN", true, 1, "MID");
    long high = managed("RUN", true, 2, "HIGH");
    long mid = managed("RUN", true, 2, "MID");
    fillSlots(a, 1);
    long issue = started(yaml(List.of(a, high, mid), "    rebalance: {}\n"), a);
    runDue(visit(issue), 31);
    assertThat(visit(issue).getAssigneeIds()).containsExactly(mid);
  }

  @Test
  @DisplayName("받을 AI 고르기 — 등급이 같으면 진행 중 작업이 적은 AI 를 고른다")
  void moves_toLeastLoadedOfSameGrade() {
    long a = managed("RUN", true, 1, "MID");
    long busy = managed("RUN", true, 3, "MID");
    long idle = managed("RUN", true, 3, "MID");
    fillSlots(a, 1);
    fillSlots(busy, 1);
    long issue = started(yaml(List.of(a, busy, idle), "    rebalance: {}\n"), a);
    runDue(visit(issue), 31);
    assertThat(visit(issue).getAssigneeIds()).containsExactly(idle);
  }

  @Test
  @DisplayName("⑧ 잠그기 전엔 받을 수 있던 AI 가 잠근 뒤 꺼졌으면(STOPPED) 옮기지 않는다")
  void keeps_whenReceiverStopsBetweenPrecheckAndLock() {
    long a = managed("RUN", true, 1, "MID");
    long b = managed("RUN", true, 2, "MID");
    fillSlots(a, 1);
    long issue = started(yaml(List.of(a, b), "    rebalance: {}\n"), a);
    // 이슈 행을 잠그는 순간 받을 AI 가 꺼진 것으로 만든다 — 회차 캐시가 아니라 잠근 뒤 새로 읽은 가용성으로 판정해야 한다.
    doAnswer(
            inv -> {
              if ((long) inv.getArgument(0) == issue) {
                dsl.update(AGENT_RUNTIME_SETTING)
                    .set(AGENT_RUNTIME_SETTING.DESIRED, "STOP")
                    .where(AGENT_RUNTIME_SETTING.AGENT_USER_ID.eq(b))
                    .execute();
              }
              return inv.callRealMethod();
            })
        .when(issueRepository)
        .findActiveByIdForNoKeyUpdate(anyLong());

    runDue(visit(issue), 31);

    assertKept(issue, a);
  }

  @Test
  @DisplayName("④ 받을 AI 자리가 찼으면(AUTH_REQUIRED 행으로 used=limit, 진행 중 작업 0) 옮기지 않는다")
  void keeps_whenReceiverSlotsFullByAuthRequired() {
    long a = managed("RUN", true, 1, "MID");
    long b = managed("RUN", true, 1, "MID");
    // AUTH_REQUIRED 는 자리(slots.used)에는 세고 진행 중 작업 수에는 세지 않는다 — 진행 중 작업 수만 보면 빈 AI 로 보인다.
    fillSlots(b, 1, "AUTH_REQUIRED");
    assertReceiverRejected(a, b, List.of(a, b));
  }

  @Test
  @DisplayName("옮긴 노드는 옮긴 시각부터 다시 기다린다 — 들어온 뒤 32분엔 다시 옮기지 않고, 옮긴 뒤 31분이 지나면 옮긴다")
  void movedVisit_waitsAgainFromMoveTime() {
    long a = managed("RUN", true, 1, "MID");
    long b = managed("RUN", true, 2, "MID");
    long c = managed("RUN", true, 2, "HIGH");
    fillSlots(a, 1);
    long issue = started(yaml(List.of(a, b, c), "    rebalance: {}\n"), a);
    Instant entered = visit(issue).getEnteredAt().toInstant();
    Instant movedAt = entered.plus(Duration.ofMinutes(31));
    rebalanceService.runDue(movedAt);
    assertThat(visit(issue).getAssigneeIds()).containsExactly(b);
    // 받을 AI 도 이제 자리가 찼다 — 기준 시각이 들어간 시각이면 곧바로 c 로 또 옮겨질 상황.
    fillSlots(b, 2);

    rebalanceService.runDue(entered.plus(Duration.ofMinutes(32)));
    assertThat(visit(issue).getAssigneeIds()).containsExactly(b);
    assertThat(assigneeEvents(issue)).hasSize(1);

    rebalanceService.runDue(movedAt.plus(Duration.ofMinutes(31)));
    assertThat(visit(issue).getAssigneeIds()).containsExactly(c);
    assertThat(assigneeEvents(issue)).hasSize(2);
    // 기다린 시간은 옮길지 정한 기준 시각(앞 옮김)부터 잰다.
    assertThat(comments(issue))
        .last()
        .isEqualTo("[재할당] " + name(b) + " 가 다른 일을 하는 중이라 " + name(c) + " 로 옮김 (기다린 시간 31분)");
  }

  @Test
  @DisplayName("댓글 작성자 — 실행을 시작한 사람이 없으면(일정 시작) 이슈 보고자가 쓴다")
  void commentAuthor_fallsBackToReporter() {
    long a = managed("RUN", true, 1, "MID");
    long b = managed("RUN", true, 2, "MID");
    fillSlots(a, 1);
    long issue = started(yaml(List.of(a, b), "    rebalance: {}\n"), a);
    dsl.update(WORKFLOW_RUN)
        .set(WORKFLOW_RUN.STARTED_BY, (Long) null)
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .execute();
    dsl.update(ISSUE).set(ISSUE.REPORTER_ID, lead).where(ISSUE.ID.eq(issue)).execute();

    runDue(visit(issue), 31);

    assertThat(visit(issue).getAssigneeIds()).containsExactly(b);
    assertThat(commentAuthors(issue)).containsExactly(lead);
  }

  @Test
  @DisplayName("댓글 작성자 — 시작한 사람·보고자 모두 댓글을 쓸 수 없으면 받을 AI 가 쓴다")
  void commentAuthor_fallsBackToReceiver() {
    long a = managed("RUN", true, 1, "MID");
    long b = managed("RUN", true, 2, "MID");
    fillSlots(a, 1);
    long issue = started(yaml(List.of(a, b), "    rebalance: {}\n"), a);
    // 프로젝트 구성원이 아닌 사람(팀 프로젝트라 댓글을 쓸 수 없다)을 시작자·보고자로 둔다.
    long outsider = human();
    long outsider2 = human();
    dsl.update(WORKFLOW_RUN)
        .set(WORKFLOW_RUN.STARTED_BY, outsider)
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .execute();
    dsl.update(ISSUE).set(ISSUE.REPORTER_ID, outsider2).where(ISSUE.ID.eq(issue)).execute();

    runDue(visit(issue), 31);

    assertThat(visit(issue).getAssigneeIds()).containsExactly(b);
    assertThat(commentAuthors(issue)).containsExactly(b);
  }

  @Test
  @DisplayName("② 원래 AI 자리가 남아 있으면(used < limit) 옮기지 않는다")
  void keeps_whenOriginalHasFreeSlot() {
    long a = managed("RUN", true, 2, "MID");
    long b = managed("RUN", true, 2, "MID");
    fillSlots(a, 1);
    long issue = started(yaml(List.of(a, b), "    rebalance: {}\n"), a);
    runDue(visit(issue), 31);
    assertKept(issue, a);
  }

  @Test
  @DisplayName("③ 같은 노드 키의 앞 방문이 있으면(질문 뒤 돌아옴) 옮기지 않는다")
  void keeps_whenEarlierVisitOfSameNodeExists() {
    long a = managed("RUN", true, 1, "MID");
    long b = managed("RUN", true, 2, "MID");
    fillSlots(a, 1);
    long issue = started(yaml(List.of(a, b), "    rebalance: {}\n"), a);
    ok(move(issue, "work", "ask", "질문입니다", 0, "k1"), pm);
    ok(move(issue, "work_ask", "answered", "답입니다", 1, "k2"), pm);
    NodeRunRecord second = visit(issue);
    assertThat(second.getVisitNo()).isEqualTo(2);
    assertThat(second.getAssigneeIds()).containsExactly(a);

    runDue(second, 31);

    assertKept(issue, a);
  }

  @Test
  @DisplayName("④ 받을 AI 등급이 낮으면 옮기지 않는다")
  void keeps_whenReceiverGradeLower() {
    long a = managed("RUN", true, 1, "HIGH");
    long b = managed("RUN", true, 2, "MID");
    assertReceiverRejected(a, b, List.of(a, b));
  }

  @Test
  @DisplayName("④ 받을 AI 가 노드 후보가 아니면(프로젝트 구성원이지만 역할 밖) 옮기지 않는다")
  void keeps_whenReceiverNotNodeCandidate() {
    long a = managed("RUN", true, 1, "MID");
    long b = managed("RUN", true, 2, "MID");
    long other = managed("RUN", true, 2, "MID");
    // 역할에는 a 와 other 만 — other 는 꺼 둬서(STOPPED) 받을 수 없고, b 는 프로젝트 구성원이지만 후보가 아니다.
    dsl.update(AGENT_RUNTIME_SETTING)
        .set(AGENT_RUNTIME_SETTING.DESIRED, "STOP")
        .where(AGENT_RUNTIME_SETTING.AGENT_USER_ID.eq(other))
        .execute();
    assertReceiverRejected(a, b, List.of(a, other));
  }

  @Test
  @DisplayName("④ 받을 AI 가 꺼져 있으면(STOPPED) 옮기지 않는다")
  void keeps_whenReceiverStopped() {
    long a = managed("RUN", true, 1, "MID");
    long b = managed("STOP", true, 2, "MID");
    assertReceiverRejected(a, b, List.of(a, b));
  }

  @Test
  @DisplayName("④ 받을 AI 가 접속하지 않으면(OFFLINE) 옮기지 않는다")
  void keeps_whenReceiverOffline() {
    long a = managed("RUN", true, 1, "MID");
    long b = managed("RUN", true, 2, "MID");
    lastSeenMinutesAgo(b, 60);
    assertReceiverRejected(a, b, List.of(a, b));
  }

  @Test
  @DisplayName("④ 받을 AI 가 새 일을 받지 않으면(NOT_ACCEPTING) 옮기지 않는다")
  void keeps_whenReceiverNotAccepting() {
    long a = managed("RUN", true, 1, "MID");
    long b = managed("RUN", false, 2, "MID");
    assertReceiverRejected(a, b, List.of(a, b));
  }

  @Test
  @DisplayName("④ 받을 AI 가 서버 안(INTERNAL) AI 면 옮기지 않는다")
  void keeps_whenReceiverInternal() {
    long a = managed("RUN", true, 1, "MID");
    long b = agent("INTERNAL");
    dsl.update(USER).set(USER.AGENT_MAX_DIFFICULTY, "HIGH").where(USER.ID.eq(b)).execute();
    assertReceiverRejected(a, b, List.of(a, b));
  }

  @Test
  @DisplayName("⑤ 들어온 지 29분이면 옮기지 않는다")
  void keeps_before30Minutes() {
    long a = managed("RUN", true, 1, "MID");
    long b = managed("RUN", true, 2, "MID");
    fillSlots(a, 1);
    long issue = started(yaml(List.of(a, b), "    rebalance: {}\n"), a);
    runDue(visit(issue), 29);
    assertKept(issue, a);
  }

  @Test
  @DisplayName("⑥ 자리 하나 남은 받을 AI 와 옮길 노드 둘 — 먼저 들어온 하나만 옮긴다")
  void moves_onlyLongestWaiting_whenReceiverHasOneFreeSlot() {
    long a = managed("RUN", true, 1, "MID");
    long b = managed("RUN", true, 2, "MID");
    fillSlots(a, 1);
    fillSlots(b, 1);
    String yaml = yaml(List.of(a, b), "    rebalance: {}\n");
    long first = started(yaml, a);
    long second = started(yaml, a);
    // first 가 5분 먼저 들어온 것으로 — 같은 시각이면 정렬이 id 순이 되어 시험이 뜻을 잃는다.
    NodeRunRecord v1 = visit(first);
    dsl.update(NODE_RUN)
        .set(NODE_RUN.ENTERED_AT, v1.getEnteredAt().minusMinutes(5))
        .where(NODE_RUN.ID.eq(v1.getId()))
        .execute();
    NodeRunRecord v2 = visit(second);

    rebalanceService.runDue(v2.getEnteredAt().toInstant().plus(Duration.ofMinutes(31)));

    assertThat(visit(first).getAssigneeIds()).containsExactly(b);
    assertKept(second, a);
  }

  @Test
  @DisplayName("⑦ rebalance 미기재·off 면 옮기지 않는다")
  void keeps_whenRebalanceUnsetOrOff() {
    long a = managed("RUN", true, 1, "MID");
    long b = managed("RUN", true, 2, "MID");
    fillSlots(a, 1);
    long unset = started(yaml(List.of(a, b), ""), a);
    long off = started(yaml(List.of(a, b), "    rebalance: off\n"), a);
    rebalanceService.runDue(visit(off).getEnteredAt().toInstant().plus(Duration.ofHours(5)));
    assertKept(unset, a);
    assertKept(off, a);
  }

  @Test
  @DisplayName("⑦ 서버 스위치(workplace.workflow.rebalance.enabled)가 꺼져 있으면 아무것도 바꾸지 않고 0")
  void keeps_whenServerSwitchDisabled() {
    long a = managed("RUN", true, 1, "MID");
    long b = managed("RUN", true, 2, "MID");
    fillSlots(a, 1);
    long issue = started(yaml(List.of(a, b), "    rebalance: {}\n"), a);
    ReflectionTestUtils.setField(rebalanceService, "enabled", false);

    assertThat(runDue(visit(issue), 31)).isZero();

    assertKept(issue, a);
  }

  @Test
  @DisplayName("⑧ 원래 AI 가 이미 일을 시작했으면(WORKING) 옮기지 않는다")
  void keeps_whenOriginalAlreadyWorking() {
    long a = managed("RUN", true, 1, "MID");
    long b = managed("RUN", true, 2, "MID");
    long issue = started(yaml(List.of(a, b), "    rebalance: {}\n"), a);
    // 이 이슈 행이 WORKING 이라 그 자체로 자리가 찼다(상한 1).
    setWorkState(issue, a, "WORKING");
    runDue(visit(issue), 31);
    assertKept(issue, a);
    assertThat(workState(issue, a)).isEqualTo("WORKING");
  }

  @Test
  @DisplayName("⑧ 잠그기 전 판정은 통과했지만 잠근 뒤 원래 AI 가 일을 집었으면(WORKING) 옮기지 않는다")
  void keeps_whenOriginalPicksUpBetweenPrecheckAndLock() {
    long a = managed("RUN", true, 1, "MID");
    long b = managed("RUN", true, 2, "MID");
    fillSlots(a, 1);
    long issue = started(yaml(List.of(a, b), "    rebalance: {}\n"), a);
    // 이슈 행을 잠그는 순간 원래 AI 가 일을 집은 것으로 만든다 — 잠근 뒤 재확인이 이를 봐야 한다.
    doAnswer(
            inv -> {
              if ((long) inv.getArgument(0) == issue) setWorkState(issue, a, "WORKING");
              return inv.callRealMethod();
            })
        .when(issueRepository)
        .findActiveByIdForNoKeyUpdate(anyLong());

    runDue(visit(issue), 31);

    assertKept(issue, a);
    assertThat(workState(issue, a)).isEqualTo("WORKING");
  }

  // ----- 도우미 -----

  /** 원래 AI(자리 참) 의 노드를 받을 AI 가 받을 수 없을 때 아무것도 바뀌지 않는지. */
  private void assertReceiverRejected(long a, long b, List<Long> roleMembers) {
    fillSlots(a, 1);
    long issue = started(yaml(roleMembers, "    rebalance: {}\n"), a);
    runDue(visit(issue), 31);
    assertKept(issue, a);
    assertThat(visit(issue).getAssigneeIds()).doesNotContain(b);
  }

  /** 방문 담당·이슈 담당·원래 AI 작업·담당 변경 이벤트·댓글이 그대로인지. */
  private void assertKept(long issue, long a) {
    NodeRunRecord v = visit(issue);
    assertThat(v.getStatus()).isEqualTo("ACTIVE");
    assertThat(v.getAssigneeIds()).containsExactly(a);
    assertThat(issueAssignees(issue)).contains(a);
    assertThat(workState(issue, a)).isIn("SUBMITTED", "WORKING");
    assertThat(assigneeEvents(issue)).isEmpty();
    assertThat(comments(issue)).noneMatch(c -> c.startsWith("[재할당]"));
  }

  /** 방문 entered_at + minutes 시각으로 한 회차를 돈다. */
  private int runDue(NodeRunRecord visit, int minutes) {
    return rebalanceService.runDue(
        visit.getEnteredAt().toInstant().plus(Duration.ofMinutes(minutes)));
  }

  /** 이 이슈의 그 AI 가장 최근 작업 행 상태(끝난 행 포함). */
  private String lastWorkState(long issue, long agent) {
    return dsl.select(AGENT_WORK.STATE)
        .from(AGENT_WORK)
        .where(AGENT_WORK.ISSUE_ID.eq(issue))
        .and(AGENT_WORK.WORKER_ID.eq(agent))
        .orderBy(AGENT_WORK.ID.desc())
        .limit(1)
        .fetchOne(AGENT_WORK.STATE);
  }

  private void setWorkState(long issue, long agent, String state) {
    dsl.update(AGENT_WORK)
        .set(AGENT_WORK.STATE, state)
        .where(AGENT_WORK.ISSUE_ID.eq(issue))
        .and(AGENT_WORK.WORKER_ID.eq(agent))
        .and(AGENT_WORK.ENDED_AT.isNull())
        .execute();
  }

  private List<Long> issueAssignees(long issue) {
    return dsl.select(ISSUE_ASSIGNEE.USER_ID)
        .from(ISSUE_ASSIGNEE)
        .where(ISSUE_ASSIGNEE.ISSUE_ID.eq(issue))
        .fetch(ISSUE_ASSIGNEE.USER_ID);
  }

  private List<String> comments(long issue) {
    return dsl.select(ISSUE_COMMENT.BODY)
        .from(ISSUE_COMMENT)
        .where(ISSUE_COMMENT.ISSUE_ID.eq(issue))
        .and(ISSUE_COMMENT.DELETED_AT.isNull())
        .orderBy(ISSUE_COMMENT.ID)
        .fetch(ISSUE_COMMENT.BODY);
  }

  private List<Long> commentAuthors(long issue) {
    return dsl.select(ISSUE_COMMENT.AUTHOR_ID)
        .from(ISSUE_COMMENT)
        .where(ISSUE_COMMENT.ISSUE_ID.eq(issue))
        .and(ISSUE_COMMENT.DELETED_AT.isNull())
        .orderBy(ISSUE_COMMENT.ID)
        .fetch(ISSUE_COMMENT.AUTHOR_ID);
  }

  /** 이슈 실행의 NODE_ASSIGNEES_CHANGED 이벤트 payload(일어난 순서). */
  private List<JsonNode> assigneeEvents(long issue) {
    return dsl.select(WORKFLOW_RUN_EVENT.PAYLOAD)
        .from(WORKFLOW_RUN_EVENT)
        .join(WORKFLOW_RUN)
        .on(WORKFLOW_RUN.ID.eq(WORKFLOW_RUN_EVENT.RUN_ID))
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .and(WORKFLOW_RUN_EVENT.TYPE.eq("NODE_ASSIGNEES_CHANGED"))
        .orderBy(WORKFLOW_RUN_EVENT.ID)
        .fetch(r -> om.readTree(r.value1().data()));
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

  private String name(long userId) {
    return dsl.select(USER.NAME).from(USER).where(USER.ID.eq(userId)).fetchSingle().value1();
  }

  private int runRevision(long issue) {
    return dsl.select(WORKFLOW_RUN.REVISION)
        .from(WORKFLOW_RUN)
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .fetchSingle()
        .value1();
  }
}
