package com.workplace.issue.workflow;

import static com.workplace.jooq.Tables.AGENT_CONNECTION;
import static com.workplace.jooq.Tables.AGENT_RUNTIME_SETTING;
import static com.workplace.jooq.Tables.ISSUE;
import static com.workplace.jooq.Tables.PROJECT;
import static com.workplace.jooq.Tables.WORKFLOW_RUN;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.doReturn;

import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.service.IssueClock;
import com.workplace.issue.workflow.service.WorkflowRebalanceScheduler;
import com.workplace.jooq.tables.records.NodeRunRecord;
import java.time.Duration;
import java.util.List;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;

/**
 * WP-2778 다시 나누기 스케줄러({@link WorkflowRebalanceScheduler#poll()})의 테넌트 경로 검증. poll() 은 테넌트 컨텍스트만
 * 세우고({@code forEachActiveTenantWithoutTx}) 서비스가 후보 조회·방문마다 따로 짧은 트랜잭션을 열어 커밋하는 경로라, 시험 트랜잭션의 커밋 안
 * 된 데이터는 보이지 않는다 — 그래서 {@code @Transactional} 없이 시드를 커밋하고, 끝나면 만든 프로젝트·AI 설정을 회수한다({@code
 * WorkflowTimerSchedulerTest} 와 같은 모양). 판정 규칙 자체는 {@link WorkflowRebalanceTest} 가 본다.
 */
class WorkflowRebalanceSchedulerTest extends WorkflowRebalanceTestBase {

  @Autowired IssueClock issueClock;
  @Autowired WorkflowRebalanceScheduler scheduler;

  /** 커밋된 시드를 회수한다 — 실행(버전 FK 가 CASCADE 가 아님)을 먼저 지우고 프로젝트(이슈·작업 행은 CASCADE)와 AI 설정을 지운다. */
  @AfterEach
  void cleanup() {
    if (key != null) {
      dsl.execute("SELECT set_config('app.tenant_id', '1', false)");
      dsl.deleteFrom(WORKFLOW_RUN)
          .where(
              WORKFLOW_RUN.ISSUE_ID.in(
                  dsl.select(ISSUE.ID).from(ISSUE).where(ISSUE.PROJECT_ID.eq(projectId))))
          .execute();
      dsl.deleteFrom(ISSUE).where(ISSUE.PROJECT_ID.eq(projectId)).execute();
      dsl.deleteFrom(PROJECT).where(PROJECT.ID.eq(projectId)).execute();
      dsl.deleteFrom(AGENT_RUNTIME_SETTING)
          .where(AGENT_RUNTIME_SETTING.AGENT_USER_ID.in(createdAgents))
          .execute();
      dsl.deleteFrom(AGENT_CONNECTION).where(AGENT_CONNECTION.USER_ID.in(createdAgents)).execute();
    }
    TenantContext.clear();
  }

  @Test
  @DisplayName("poll() 이 테넌트 컨텍스트에서 방문별 트랜잭션으로 줄 선 개발 노드를 여유 있는 AI 로 옮긴다")
  void poll_movesQueuedNode() {
    long a = managed("RUN", true, 1, "MID");
    long b = managed("RUN", true, 2, "MID");
    fillSlots(a, 1);
    long issue = started(yaml(List.of(a, b), "    rebalance: { after: PT30M }\n"), a);

    dsl.execute("SELECT set_config('app.tenant_id', '1', false)");
    NodeRunRecord queued = visit(issue);
    assertThat(queued.getAssigneeIds()).containsExactly(a);
    // 들어온 지 31분 뒤로 시계를 옮긴다 — 기준 30분을 넘긴 시점.
    doReturn(queued.getEnteredAt().toInstant().plus(Duration.ofMinutes(31))).when(issueClock).now();

    scheduler.poll();

    dsl.execute("SELECT set_config('app.tenant_id', '1', false)");
    NodeRunRecord moved = visit(issue);
    assertThat(moved.getId()).isEqualTo(queued.getId());
    assertThat(moved.getAssigneeIds()).containsExactly(b);
  }
}
