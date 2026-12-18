package com.workplace.issue.workflow;

import static com.workplace.jooq.Tables.AGENT_RUNTIME_SETTING;
import static com.workplace.jooq.Tables.NODE_RUN;
import static com.workplace.jooq.Tables.WORKFLOW_RUN;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.workflow.service.WorkflowRebalanceService;
import com.workplace.jooq.tables.records.NodeRunRecord;
import java.time.Duration;
import java.util.List;
import org.jooq.JSONB;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.transaction.annotation.Transactional;

/**
 * WP-3028 돌아온 방문 다시 나누기 — 반려·질문으로 다시 들어온 노드와 머지 뒤 검토 대기 보고 노드를, 노드에 적은 {@code
 * rebalance.returnAfter} 동안 원래 AI 가 WORKING 보고 없이 자리 찬 채면(오프라인이면 바로) 다른 AI 로 옮긴다. 시험 모양은 {@link
 * WorkflowRebalanceTest} 와 같다.
 */
@Transactional
class WorkflowRebalanceReturnTest extends WorkflowRebalanceTestBase {

  private static final String RETURN_AFTER = "    rebalance: { returnAfter: PT2H }\n";
  private static final String PR_URL = "https://github.com/o/r/pull/77";

  @Autowired WorkflowRebalanceService rebalanceService;

  @AfterEach
  void clearTenant() {
    ReflectionTestUtils.setField(rebalanceService, "enabled", true);
    TenantContext.clear();
  }

  /** 질문→답으로 work 의 돌아온 방문(2회차)을 만든다. */
  private NodeRunRecord returnedVisit(long issue) {
    ok(move(issue, "work", "ask", "질문입니다", 0, "k1"), pm);
    ok(move(issue, "work_ask", "answered", "답입니다", 1, "k2"), pm);
    NodeRunRecord v = visit(issue);
    assertThat(v.getVisitNo()).isEqualTo(2);
    return v;
  }

  private int runDue(NodeRunRecord visit, int minutes) {
    return rebalanceService.runDue(
        visit.getEnteredAt().toInstant().plus(Duration.ofMinutes(minutes)));
  }

  private void assertKept(long issue, long a) {
    assertThat(visit(issue).getAssigneeIds()).containsExactly(a);
    assertThat(assigneeEvents(issue)).isEmpty();
    assertThat(comments(issue)).noneMatch(c -> c.startsWith("[재할당]"));
  }

  /** work 다음에 report(agent_task, 같은 dev 역할) 노드가 있는 정의 — reportExtra 는 report 노드의 rebalance 줄. */
  private String twoNodeYaml(List<Long> agents, String reportExtra) {
    return yaml(agents, "")
        .replace("done: { to: end }", "done: { to: report }")
        .replace(
            "  end: { type: end }",
            "  report:\n"
                + "    type: agent_task\n"
                + "    role: dev\n"
                + "    instructions: 검토 대기 보고\n"
                + reportExtra
                + "    outcomes:\n"
                + "      done: { to: end }\n"
                + "  end: { type: end }");
  }

  /** report 노드 방문 행. */
  private NodeRunRecord reportVisit(long issue) {
    return dsl.selectFrom(NODE_RUN)
        .where(
            NODE_RUN
                .RUN_ID
                .in(
                    dsl.select(WORKFLOW_RUN.ID)
                        .from(WORKFLOW_RUN)
                        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue)))
                .and(NODE_RUN.NODE_KEY.eq("report")))
        .fetchSingle();
  }

  @Test
  @DisplayName("returnAfter 없이 after 만 쓴 두 번째 노드의 첫 방문은 같은 AI 가 앞 노드를 맡았어도 첫 방문 규칙으로 옮긴다(회귀)")
  void moves_afterOnlySecondNode_byFirstVisitRule() {
    long a = managed("RUN", true, 1, "MID");
    long b = managed("RUN", true, 2, "MID");
    fillSlots(a, 1);
    long issue = started(twoNodeYaml(List.of(a, b), "    rebalance: { after: PT30M }\n"), a);
    ok(move(issue, "work", "done", null, 0, "k1"), pm);
    NodeRunRecord report = reportVisit(issue);
    assertThat(report.getAssigneeIds()).containsExactly(a);
    assertThat(workState(issue, a)).isEqualTo("SUBMITTED");

    rebalanceService.runDue(report.getEnteredAt().toInstant().plus(Duration.ofMinutes(31)));

    assertThat(reportVisit(issue).getAssigneeIds()).containsExactly(b);
    assertThat(comments(issue))
        .contains("[재할당] " + name(a) + " 가 다른 일을 하는 중이라 " + name(b) + " 로 옮김 (기다린 시간 31분)");
  }

  @Test
  @DisplayName("자리 찬 원래 AI 가 시작 안 한 채 2시간 지나면 옮기고, 앞 PR 이 없으면 PR 문구 없이 댓글만 남긴다")
  void moves_returned_after2Hours_whenSlotsFullAndNotStarted() {
    long a = managed("RUN", true, 1, "MID");
    long b = managed("RUN", true, 2, "MID");
    fillSlots(a, 1);
    long issue = started(yaml(List.of(a, b), RETURN_AFTER), a);
    NodeRunRecord v = returnedVisit(issue);

    assertThat(runDue(v, 121)).isGreaterThanOrEqualTo(1);

    assertThat(visit(issue).getAssigneeIds()).containsExactly(b);
    assertThat(comments(issue))
        .contains("[재할당] " + name(a) + " 가 다른 일을 하는 중이라 " + name(b) + " 로 옮김 (기다린 시간 121분)");
    assertThat(comments(issue)).noneMatch(c -> c.contains("앞 PR"));
  }

  @Test
  @DisplayName("2시간 전에는 옮기지 않는다")
  void keeps_returned_before2Hours() {
    long a = managed("RUN", true, 1, "MID");
    long b = managed("RUN", true, 2, "MID");
    fillSlots(a, 1);
    long issue = started(yaml(List.of(a, b), RETURN_AFTER), a);
    runDue(returnedVisit(issue), 119);
    assertKept(issue, a);
  }

  @Test
  @DisplayName("원래 AI 가 오프라인이면 자리가 비어 있어도 바로 옮긴다")
  void moves_returned_immediately_whenOriginalOffline() {
    long a = managed("RUN", true, 2, "MID");
    long b = managed("RUN", true, 2, "MID");
    long issue = started(yaml(List.of(a, b), RETURN_AFTER), a);
    NodeRunRecord v = returnedVisit(issue);
    lastSeenMinutesAgo(a, 30);

    runDue(v, 1);

    assertThat(visit(issue).getAssigneeIds()).containsExactly(b);
    assertThat(comments(issue))
        .contains("[재할당] " + name(a) + " 가 접속이 끊겨 " + name(b) + " 로 옮김 (기다린 시간 1분)");
  }

  @Test
  @DisplayName("오프라인이어도 기준 시각 뒤 WORKING 보고가 있으면 옮기지 않는다")
  void keeps_returned_offlineButWorkingSinceBase() {
    long a = managed("RUN", true, 2, "MID");
    long b = managed("RUN", true, 2, "MID");
    long issue = started(yaml(List.of(a, b), RETURN_AFTER), a);
    NodeRunRecord v = returnedVisit(issue);
    reportWorking(issue, a, v.getEnteredAt().toInstant().plusSeconds(30));
    lastSeenMinutesAgo(a, 30);

    runDue(v, 1);

    assertKept(issue, a);
  }

  @Test
  @DisplayName("자리가 차도 기준 시각 뒤 WORKING 보고가 있으면 2시간 뒤에도 옮기지 않는다")
  void keeps_returned_whenWorkingSinceBase() {
    long a = managed("RUN", true, 1, "MID");
    long b = managed("RUN", true, 2, "MID");
    fillSlots(a, 1);
    long issue = started(yaml(List.of(a, b), RETURN_AFTER), a);
    NodeRunRecord v = returnedVisit(issue);
    reportWorking(issue, a, v.getEnteredAt().toInstant().plusSeconds(30));

    runDue(v, 121);

    assertKept(issue, a);
  }

  @Test
  @DisplayName("WORKING 보고가 기준 시각 전뿐이면(앞 방문 때 일함) 시작한 것으로 치지 않고 옮긴다")
  void moves_returned_whenWorkingOnlyBeforeBase() {
    long a = managed("RUN", true, 1, "MID");
    long b = managed("RUN", true, 2, "MID");
    fillSlots(a, 1);
    long issue = started(yaml(List.of(a, b), RETURN_AFTER), a);
    NodeRunRecord v = returnedVisit(issue);
    reportWorking(issue, a, v.getEnteredAt().toInstant().minusSeconds(60));

    runDue(v, 121);

    assertThat(visit(issue).getAssigneeIds()).containsExactly(b);
  }

  @Test
  @DisplayName("받을 AI 가 없으면(자리 참) 옮기지 않는다")
  void keeps_returned_whenNoReceiver() {
    long a = managed("RUN", true, 1, "MID");
    long b = managed("RUN", true, 1, "MID");
    fillSlots(a, 1);
    fillSlots(b, 1);
    long issue = started(yaml(List.of(a, b), RETURN_AFTER), a);
    runDue(returnedVisit(issue), 121);
    assertKept(issue, a);
  }

  @Test
  @DisplayName("옮긴 뒤 받은 AI 도 자리 차면 옮긴 시각부터 다시 returnAfter 를 기다린다")
  void returned_movedVisit_waitsAgainFromMoveTime() {
    long a = managed("RUN", true, 1, "MID");
    long b = managed("RUN", true, 2, "MID");
    long c = managed("RUN", true, 2, "MID");
    fillSlots(a, 1);
    long issue = started(yaml(List.of(a, b, c), RETURN_AFTER), a);
    NodeRunRecord v = returnedVisit(issue);
    runDue(v, 121);
    assertThat(visit(issue).getAssigneeIds()).containsExactly(b);
    fillSlots(b, 2);

    runDue(v, 122);
    assertThat(visit(issue).getAssigneeIds()).containsExactly(b);

    runDue(v, 121 + 121);
    assertThat(visit(issue).getAssigneeIds()).containsExactly(c);
    assertThat(assigneeEvents(issue)).hasSize(2);
  }

  @Test
  @DisplayName("앞 PR 이 실행 맥락에 있으면 댓글 끝에 PR 번호·주소·브랜치를 남긴다")
  void moves_returned_withPr_commentHasPrAndBranch() {
    long a = managed("RUN", true, 1, "MID");
    long b = managed("RUN", true, 2, "MID");
    fillSlots(a, 1);
    long issue = started(yaml(List.of(a, b), RETURN_AFTER), a);
    NodeRunRecord v = returnedVisit(issue);
    dsl.update(WORKFLOW_RUN)
        .set(
            WORKFLOW_RUN.CONTEXT,
            JSONB.valueOf("{\"work\":{\"prUrl\":\"" + PR_URL + "\",\"branch\":\"fix/x-1\"}}"))
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .execute();

    runDue(v, 121);

    assertThat(comments(issue))
        .contains(
            "[재할당] "
                + name(a)
                + " 가 다른 일을 하는 중이라 "
                + name(b)
                + " 로 옮김 (기다린 시간 121분)"
                + " — 앞 PR #77 "
                + PR_URL
                + " (브랜치 fix/x-1) 에서 이어 하세요");
  }

  @Test
  @DisplayName("머지 뒤 검토 대기 보고 노드(같은 AI 의 앞 노드 다음 첫 방문)도 돌아온 방문으로 옮긴다")
  void moves_firstVisitOfNodeAfterSameAgentsEarlierNode() {
    long a = managed("RUN", true, 1, "MID");
    long b = managed("RUN", true, 2, "MID");
    fillSlots(a, 1);
    String yaml = twoNodeYaml(List.of(a, b), RETURN_AFTER);
    long issue = started(yaml, a);
    ok(move(issue, "work", "done", null, 0, "k1"), pm);
    NodeRunRecord report = reportVisit(issue);
    assertThat(report.getAssigneeIds()).containsExactly(a);
    setWorkState(issue, a, "REVIEW");

    rebalanceService.runDue(report.getEnteredAt().toInstant().plus(Duration.ofMinutes(121)));

    assertThat(reportVisit(issue).getAssigneeIds()).containsExactly(b);
    assertThat(assigneeEvents(issue)).hasSize(1);
    assertThat(comments(issue))
        .contains("[재할당] " + name(a) + " 가 다른 일을 하는 중이라 " + name(b) + " 로 옮김 (기다린 시간 121분)");
  }

  @Test
  @DisplayName("앞 노드 담당으로 돌아온 방문을 옮긴 뒤 받은 AI 가 앞 노드를 안 맡았어도 옮긴 시각부터 returnAfter 를 다시 기다린다")
  void returned_byEarlierNode_movedVisit_waitsAgainFromMoveTime() {
    long a = managed("RUN", true, 1, "MID");
    long b = managed("RUN", true, 2, "MID");
    long c = managed("RUN", true, 2, "MID");
    fillSlots(a, 1);
    long issue = started(twoNodeYaml(List.of(a, b, c), RETURN_AFTER), a);
    ok(move(issue, "work", "done", null, 0, "k1"), pm);
    NodeRunRecord report = reportVisit(issue);
    setWorkState(issue, a, "REVIEW");
    java.time.Instant entered = report.getEnteredAt().toInstant();
    rebalanceService.runDue(entered.plus(Duration.ofMinutes(121)));
    assertThat(reportVisit(issue).getAssigneeIds()).containsExactly(b);
    fillSlots(b, 2);

    rebalanceService.runDue(entered.plus(Duration.ofMinutes(121 + 31)));
    assertThat(reportVisit(issue).getAssigneeIds()).containsExactly(b);

    rebalanceService.runDue(entered.plus(Duration.ofMinutes(121 + 121)));
    assertThat(reportVisit(issue).getAssigneeIds()).containsExactly(c);
  }

  @Test
  @DisplayName("기준 시각 뒤 WAITING(다른 AI·CI 기다림) 보고도 집은 것으로 보아 2시간 뒤에도 옮기지 않는다")
  void keeps_returned_whenWaitingSinceBase() {
    long a = managed("RUN", true, 1, "MID");
    long b = managed("RUN", true, 2, "MID");
    fillSlots(a, 1);
    long issue = started(yaml(List.of(a, b), RETURN_AFTER), a);
    NodeRunRecord v = returnedVisit(issue);
    reportState(issue, a, "WAITING", v.getEnteredAt().toInstant().plusSeconds(30));

    runDue(v, 121);

    assertKept(issue, a);
  }

  @Test
  @DisplayName("원래 AI 의 실행이 꺼졌으면(STOPPED) 자리가 남아도 기다리지 않고 옮긴다")
  void moves_returned_immediately_whenOriginalStopped() {
    long a = managed("RUN", true, 2, "MID");
    long b = managed("RUN", true, 2, "MID");
    long issue = started(yaml(List.of(a, b), RETURN_AFTER), a);
    NodeRunRecord v = returnedVisit(issue);
    dsl.update(AGENT_RUNTIME_SETTING)
        .set(AGENT_RUNTIME_SETTING.DESIRED, "STOP")
        .set(AGENT_RUNTIME_SETTING.PHASE, (String) null)
        .where(AGENT_RUNTIME_SETTING.AGENT_USER_ID.eq(a))
        .execute();

    runDue(v, 1);

    assertThat(visit(issue).getAssigneeIds()).containsExactly(b);
    assertThat(comments(issue))
        .contains("[재할당] " + name(a) + " 가 실행이 꺼져 " + name(b) + " 로 옮김 (기다린 시간 1분)");
  }

  @Test
  @DisplayName("이 노드 자신의 출력에 PR 이 있으면 더 최근에 방문한 다른 노드의 PR 보다 그것을 안내한다")
  void moves_returned_prefersOwnNodePr() {
    long a = managed("RUN", true, 1, "MID");
    long b = managed("RUN", true, 2, "MID");
    fillSlots(a, 1);
    long issue = started(yaml(List.of(a, b), RETURN_AFTER), a);
    NodeRunRecord v = returnedVisit(issue);
    // work_ask 는 work 보다 나중에 방문했지만, work 노드 자신의 PR 을 앞세운다.
    dsl.update(WORKFLOW_RUN)
        .set(
            WORKFLOW_RUN.CONTEXT,
            JSONB.valueOf(
                "{\"work\":{\"prUrl\":\""
                    + PR_URL
                    + "\"},\"work_ask\":{\"prUrl\":\"https://github.com/o/r/pull/99\"}}"))
        .where(WORKFLOW_RUN.ISSUE_ID.eq(issue))
        .execute();

    runDue(v, 121);

    assertThat(comments(issue)).anyMatch(c -> c.endsWith(" — 앞 PR #77 " + PR_URL + " 에서 이어 하세요"));
  }
}
