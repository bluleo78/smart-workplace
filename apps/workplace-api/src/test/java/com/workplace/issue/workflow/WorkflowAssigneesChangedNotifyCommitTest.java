package com.workplace.issue.workflow;

import static com.workplace.jooq.Tables.NOTIFICATION;
import static org.assertj.core.api.Assertions.assertThat;
import static org.awaitility.Awaitility.await;

import com.workplace.issue.AgentWorkTestSupport;
import com.workplace.issue.outbound.WorkflowRunEvents.WorkflowAssigneesChanged;
import com.workplace.support.AsyncPools;
import java.time.Duration;
import java.util.List;
import java.util.concurrent.Executor;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * WP-2242 노드 담당 바꾸기 → 사람 담당 ASSIGNED 알림을 끝까지(이벤트 → NotificationDispatcher(AFTER_COMMIT) → 알림 행) 본다.
 *
 * <p>{@link WorkflowReassignApiTest} 는 시험 트랜잭션이 롤백돼 커밋 뒤 구독자가 돌지 않으므로 이벤트 발행까지만 단언한다. 이 클래스는 트랜잭션
 * 없이 돌며 실제 커밋을 일으켜 구독자가 알림 행을 만드는지 확인하고, 롤백되면 알림이 없는 것도 본다. 시드(보고자 human, 담당 human·agent, 비담당 멤버
 * other)는 {@link AgentWorkTestSupport} 가 만들고 지운다.
 */
class WorkflowAssigneesChangedNotifyCommitTest extends AgentWorkTestSupport {

  @Autowired ApplicationEventPublisher publisher;
  @Autowired PlatformTransactionManager txManager;

  @Autowired
  @Qualifier("notifyEventExecutor")
  Executor notifyEventExecutor;

  /** 커밋되면 새 담당(이슈 담당이 아닌 other)에게 ASSIGNED 행 1건이 생기고, 바꾼 사람(human)에게는 없다. */
  @Test
  void commit_createsAssignedRowForNewAssignee() {
    publishInTransaction(false);

    await()
        .atMost(Duration.ofSeconds(10))
        .untilAsserted(() -> assertThat(assignedCount(otherId)).isEqualTo(1));
    AsyncPools.awaitIdle(notifyEventExecutor);
    assertThat(assignedCount(otherId)).isEqualTo(1);
    assertThat(assignedCount(humanId)).isZero();
  }

  /** 롤백되면 이벤트가 구독자에 닿지 않아 알림 행이 없다(담당 바꾸기와 알림이 같은 운명). */
  @Test
  void rollback_createsNothing() {
    publishInTransaction(true);

    AsyncPools.awaitIdle(notifyEventExecutor);
    assertThat(assignedCount(otherId)).isZero();
  }

  /** 트랜잭션 안에서 이벤트를 발행한다 — {@code rollback} 이면 커밋하지 않는다. */
  private void publishInTransaction(boolean rollback) {
    new TransactionTemplate(txManager)
        .executeWithoutResult(
            status -> {
              publisher.publishEvent(
                  new WorkflowAssigneesChanged(TENANT_ID, issueId, List.of(otherId), humanId));
              if (rollback) {
                status.setRollbackOnly();
              }
            });
  }

  /** 그 사람이 받은 이 이슈의 ASSIGNED 알림 수. */
  private int assignedCount(long recipientId) {
    return inTenant(
        () ->
            dsl.fetchCount(
                NOTIFICATION,
                NOTIFICATION
                    .RECIPIENT_ID
                    .eq(recipientId)
                    .and(NOTIFICATION.ISSUE_ID.eq(issueId))
                    .and(NOTIFICATION.TYPE.eq("ASSIGNED"))));
  }
}
