package com.workplace.issue.workflow;

import static com.workplace.jooq.Tables.NODE_RUN;
import static org.assertj.core.api.Assertions.assertThat;

import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.workflow.service.WorkflowRebalanceService;
import com.workplace.jooq.tables.records.NodeRunRecord;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.List;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;

/**
 * WP-3035 오프라인 이동({@code WorkflowRebalanceService#moveOffline}) — 외부 AI 가 오프라인 기준 시간(2시간) 넘게 접속하지
 * 않으면, 노드의 {@code rebalance} 설정·원래 AI 의 자리 여부와 상관없이 시작 전 방문을 같은 노드의 온라인 후보로 옮긴다. 시험 모양은 {@link
 * WorkflowRebalanceTest} 와 같다(시험 트랜잭션 안에서 서비스를 직접 부른다).
 */
@Transactional
class WorkflowRebalanceOfflineTest extends WorkflowRebalanceTestBase {

  @Autowired WorkflowRebalanceService rebalanceService;

  @AfterEach
  void clearTenant() {
    TenantContext.clear();
  }

  @Test
  @DisplayName("rebalance 설정이 없는 노드도 2시간 오프라인이면 온라인 후보로 옮기고 「[재할당]」 댓글 한 건")
  void movesWhenRebalanceOff() {
    long issue = offlineScenario("", 120, 180, false);
    NodeRunRecord visit = visit(issue);
    long b = agentB;
    assertThat(visit.getAssigneeIds()).containsExactly(agentA);

    assertThat(rebalanceService.moveOffline(visit.getRunId(), "work", Instant.now())).isTrue();

    NodeRunRecord after = visit(issue);
    assertThat(after.getId()).isEqualTo(visit.getId());
    assertThat(after.getAssigneeIds()).containsExactly(b);
    List<String> comments = comments(issue);
    assertThat(comments).hasSize(1);
    assertThat(comments.getFirst())
        .startsWith("[재할당] ")
        .contains(name(agentA), name(b), "2시간 0분 동안 접속하지 않아")
        .contains("마지막 접속 ");
    List<JsonNode> changed = assigneeEvents(issue);
    assertThat(changed).hasSize(1);
    assertThat(changed.getFirst().get("reason").asString()).isEqualTo("rebalance_offline");
  }

  @Test
  @DisplayName("rebalance 를 켠 노드(after 길게)에서 원래 AI 자리가 비어 있어도 오프라인이면 옮긴다")
  void movesWhenRebalanceOnAndSlotsFree() {
    long issue = offlineScenario("    rebalance: { after: PT10H }\n", 120, 180, false);
    NodeRunRecord visit = visit(issue);

    assertThat(rebalanceService.moveOffline(visit.getRunId(), "work", Instant.now())).isTrue();

    assertThat(visit(issue).getAssigneeIds()).containsExactly(agentB);
    assertThat(comments(issue)).hasSize(1);
  }

  @Test
  @DisplayName("후보도 모두 오프라인이면 옮기지 않는다 — 담당 그대로·댓글 없음")
  void noOnlineCandidateReturnsFalse() {
    long issue = offlineScenario("", 120, 180, true);
    NodeRunRecord visit = visit(issue);

    assertThat(rebalanceService.moveOffline(visit.getRunId(), "work", Instant.now())).isFalse();

    assertThat(visit(issue).getAssigneeIds()).containsExactly(agentA);
    assertThat(comments(issue)).isEmpty();
  }

  @Test
  @DisplayName("1시간 59분 접속하지 않았으면 옮기지 않는다")
  void underTwoHoursDoesNotMove() {
    long issue = offlineScenario("", 119, 180, false);
    NodeRunRecord visit = visit(issue);

    assertThat(rebalanceService.moveOffline(visit.getRunId(), "work", Instant.now())).isFalse();

    assertThat(visit(issue).getAssigneeIds()).containsExactly(agentA);
    assertThat(comments(issue)).isEmpty();
  }

  @Test
  @DisplayName("원래 AI 가 이미 시작한 노드(WORKING)는 옮기지 않는다")
  void startedRowDoesNotMove() {
    long issue = offlineScenario("", 120, 180, false);
    setWorkState(issue, agentA, "WORKING");
    NodeRunRecord visit = visit(issue);

    assertThat(rebalanceService.moveOffline(visit.getRunId(), "work", Instant.now())).isFalse();

    assertThat(visit(issue).getAssigneeIds()).containsExactly(agentA);
    assertThat(comments(issue)).isEmpty();
  }

  @Test
  @DisplayName("접속한 적 없는 AI 는 방문 기준 시각부터 2시간 뒤에 옮긴다 — 방문 3시간 전이면 옮김, 1시간 전이면 아님")
  void neverConnectedCountsFromVisit() {
    long issue = offlineScenario("", -1, 180, false);
    NodeRunRecord visit = visit(issue);
    assertThat(rebalanceService.moveOffline(visit.getRunId(), "work", Instant.now())).isTrue();
    assertThat(comments(issue).getFirst()).contains("3시간 0분 동안 접속하지 않아").contains("접속 기록 없음");

    long young = offlineScenario("", -1, 60, false);
    NodeRunRecord youngVisit = visit(young);
    assertThat(rebalanceService.moveOffline(youngVisit.getRunId(), "work", Instant.now()))
        .isFalse();
  }

  long agentA;
  long agentB;

  /**
   * 시나리오 시드 — A(담당)·B(후보) 둘 다 Works 가 띄우는 외부 AI. A 는 lastSeenMinutes 분 전에 마지막 접속(음수면 접속 기록 없음), 방문은
   * visitMinutes 분 전에 들어갔다. bOffline 이면 B 도 오프라인(2시간 전 접속).
   */
  private long offlineScenario(
      String workExtra, int lastSeenMinutes, int visitMinutes, boolean bOffline) {
    agentA = managed("RUN", true, 1, "MID");
    agentB = managed("RUN", true, 2, "MID");
    if (lastSeenMinutes >= 0) lastSeenMinutesAgo(agentA, lastSeenMinutes);
    else deleteConnection(agentA);
    if (bOffline) lastSeenMinutesAgo(agentB, 120);
    long issue = started(yaml(List.of(agentA, agentB), workExtra), agentA);
    NodeRunRecord visit = visit(issue);
    dsl.update(NODE_RUN)
        .set(NODE_RUN.ENTERED_AT, OffsetDateTime.now().minusMinutes(visitMinutes))
        .where(NODE_RUN.ID.eq(visit.getId()))
        .execute();
    return issue;
  }

  /** 접속 기록을 지운다 — 접속한 적 없는 AI. */
  private void deleteConnection(long agent) {
    dsl.deleteFrom(com.workplace.jooq.Tables.AGENT_CONNECTION)
        .where(com.workplace.jooq.Tables.AGENT_CONNECTION.USER_ID.eq(agent))
        .execute();
  }
}
