package com.workplace.issue.workflow.service;

import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.outbound.ProjectAssigneesDepartedEvent;
import com.workplace.issue.repository.IssueAssigneeRepository;
import com.workplace.issue.repository.IssueRepository;
import com.workplace.project.repository.ProjectMemberRepository;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.Executor;
import java.util.concurrent.RejectedExecutionException;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.dao.TransientDataAccessException;
import org.springframework.stereotype.Component;
import org.springframework.transaction.CannotCreateTransactionException;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.event.TransactionPhase;
import org.springframework.transaction.event.TransactionalEventListener;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 프로젝트에서 빠진 AI 를 활성 워크플로우 실행의 지금 방문(node_run) 담당에서도 뺀다(WP-2413) — 탈퇴 정리({@code
 * ProjectMemberDeparture})가 이슈 담당을 지우고 낸 {@link ProjectAssigneesDepartedEvent} 를 <b>커밋 뒤</b> 받아, 워커
 * 스레드의 새 트랜잭션에서 WP-2407 단건 규칙({@link WorkflowAgentWorkBridge#onIssueAssigneesRemoved})을 이슈마다 적용한다.
 *
 * <p>왜 커밋 뒤·새 트랜잭션인가(잠금 순서): 탈퇴 정리는 어느 경로든(멤버 제거·부서 행 제거·조직도 변경·정지) project_member·부서 행을 먼저 지운 트랜잭션
 * 안에서 돈다. 담당 교체·이동·복구·담당 바꾸기는 「이슈 → 구성원(FOR SHARE) → 이슈 담당 → 실행」 순서로 잠그고, 특히 멈춘 실행을 AI 가 스스로 이동하는
 * 경로(prepareMove 의 반응 없음 풀기)는 실행 행을 구성원·이슈 담당보다 먼저 잠근다. 그래서 탈퇴 트랜잭션 안에서 이슈 행이든 실행 행이든 잠그면 어느 자리에
 * 두어도 순서가 뒤집혀 교착(40P01)한다. 커밋 뒤의 이 트랜잭션은 구성원 잠금을 하나도 쥐지 않고 「이슈(id 오름차순) → 실행 → 방문」 순서만 쓰므로 그 경로들과
 * 같은 순서다.
 *
 * <p>왜 실행기인가: 커밋 콜백을 요청 스레드에서 새 트랜잭션으로 돌리면 끝난 트랜잭션의 커넥션을 쥔 채 두 번째 커넥션을 빌려 풀이 교착할 수 있다(WP-751). 그래서
 * 워크플로우 트리거와 같은 전용 실행기({@link WorkflowTriggerExecutorConfig#EXECUTOR})에 넘긴다.
 *
 * <p>받아들인 차이(원자성 없음): 탈퇴 커밋과 이 정리 사이 잠깐 동안 빠진 AI 가 노드 담당에 남는다. 그 AI 는 이미 구성원이 아니라 이동·보고가 막히므로 화면
 * 표시의 차이다. 정리가 실패하거나 큐가 넘치면 경고 로그(프로젝트·이슈 id)만 남기고 다시 시도하지 않는다 — 탈퇴는 이미 커밋돼 영향을 받지 않는다.
 *
 * <p>이슈마다 짧은 트랜잭션 하나(WP-2413 코드 리뷰): 이슈 id 오름차순으로 「이슈 행 잠금 → 지금 이슈 담당 읽기 → 단건 규칙」을 한 트랜잭션에서 한다. 활성
 * 실행은 단건 규칙이 잠금 아래에서 직접 읽으므로 탈퇴 커밋 뒤에 활성이 된 실행도 놓치지 않는다(잠금 없는 사전 거름 없음). 한 이슈가 실패해도 다음 이슈는 계속하고,
 * 일시적 DB 오류(교착 패자·잠금 획득 실패·트랜잭션 시작 실패)만 최대 {@value #MAX_ATTEMPTS}번 시도한다. 그 사이 다시 구성원이 된 사람은 노드 담당에
 * 남기려고 모든 이슈의 빠진 사람에서 뺀다(구성원 읽기는 잠금 없는 일반 조회).
 *
 * <p>주기적 맞추기(WP-2719)도 이 이슈 단위 처리({@link #cleanIssue})를 다시 쓴다.
 */
@Slf4j
@Component
public class WorkflowDepartureCleanup {

  /** 이슈 하나를 정리하는 최대 시도 횟수(첫 시도 포함) — 일시적 DB 오류에만 다시 시도한다. */
  static final int MAX_ATTEMPTS = 3;

  private final ProjectMemberRepository memberRepository;
  private final IssueRepository issueRepository;
  private final IssueAssigneeRepository assigneeRepository;
  private final WorkflowAgentWorkBridge bridge;
  private final Executor executor;
  private final Executor fallbackExecutor;
  private final TransactionTemplate tx;

  public WorkflowDepartureCleanup(
      ProjectMemberRepository memberRepository,
      IssueRepository issueRepository,
      IssueAssigneeRepository assigneeRepository,
      WorkflowAgentWorkBridge bridge,
      @Qualifier(WorkflowTriggerExecutorConfig.EXECUTOR) Executor executor,
      @Qualifier(WorkflowTriggerExecutorConfig.FALLBACK_EXECUTOR) Executor fallbackExecutor,
      PlatformTransactionManager txManager) {
    this.memberRepository = memberRepository;
    this.issueRepository = issueRepository;
    this.assigneeRepository = assigneeRepository;
    this.bridge = bridge;
    this.executor = executor;
    this.fallbackExecutor = fallbackExecutor;
    // 워커 스레드에는 묶인 트랜잭션이 없어 기본 전파(REQUIRED)가 곧 새 트랜잭션이다.
    this.tx = new TransactionTemplate(txManager);
  }

  /**
   * 탈퇴 정리가 커밋된 뒤에만 실행기에 넘긴다 — 롤백되면 오지 않는다. 커밋 콜백 안이라 여기서 DB 를 쓰지 않는다(WP-751). 실행기가 거절하면 워크플로우 트리거와
   * 같이 작은 대체 실행기로 한 번 더 넘기고, 그것도 거절하면 경고만 남긴다.
   */
  @TransactionalEventListener(phase = TransactionPhase.AFTER_COMMIT)
  public void onDeparted(ProjectAssigneesDepartedEvent e) {
    try {
      executor.execute(() -> run(e));
    } catch (RejectedExecutionException ex) {
      try {
        fallbackExecutor.execute(() -> run(e));
      } catch (RejectedExecutionException again) {
        log.warn(
            "[workflow] 탈퇴 AI 노드 담당 정리 큐 초과·종료 중 — 버림 projectId={} issueIds={}",
            e.projectId(),
            e.removedByIssue().keySet());
      }
    }
  }

  /**
   * 이벤트의 테넌트로 RLS 를 세우고 정리한다. ① 그 사이 다시 구성원이 된 사람을 모든 이슈의 빠진 사람에서 뺀다(잠금 없는 읽기 — 구성원 잠금을 쥐지 않는다) ②
   * 이슈를 id 오름차순으로 하나씩 짧은 트랜잭션에서 정리한다. 실패는 경고만 남기고 삼킨다(탈퇴는 이미 커밋됐다).
   */
  public void run(ProjectAssigneesDepartedEvent e) {
    try {
      TenantContext.runAs(e.tenantId(), () -> cleanAll(e));
    } catch (RuntimeException ex) {
      log.warn(
          "[workflow] 탈퇴 AI 노드 담당 정리 실패 projectId={} issueIds={}: {}",
          e.projectId(),
          e.removedByIssue().keySet(),
          ex.toString());
    }
  }

  private void cleanAll(ProjectAssigneesDepartedEvent e) {
    Set<Long> everyone = new HashSet<>();
    e.removedByIssue().values().forEach(everyone::addAll);
    // 탈퇴 커밋과 이 정리 사이 다시 구성원이 된 사람 — 노드 담당에 남기는 것이 맞다.
    Set<Long> rejoined =
        memberRepository
            .findMemberUserIdsByProjects(Map.of(e.projectId(), everyone))
            .getOrDefault(e.projectId(), Set.of());
    for (Long issueId : e.removedByIssue().keySet().stream().sorted().toList()) {
      List<Long> gone = new ArrayList<>(e.removedByIssue().get(issueId));
      gone.removeAll(rejoined);
      if (gone.isEmpty()) {
        continue;
      }
      cleanIssue(e.projectId(), issueId, gone, e.actorId());
    }
  }

  /**
   * 한 이슈를 정리한다(공용 — 탈퇴 이벤트와 주기적 맞추기가 함께 쓴다). 일시적 DB 오류면 짧게 쉬고 다시, 그 밖의 실패·시도 소진은 경고 뒤 다음 이슈로
   * 넘어간다(이슈 단위 격리). 예외를 밖으로 던지지 않는다. 호출 스레드에 테넌트 컨텍스트가 서 있어야 한다.
   *
   * @return 트랜잭션이 성공했으면 true, 시도 소진·비일시 예외면 경고를 남기고 false
   */
  public boolean cleanIssue(long projectId, long issueId, List<Long> gone, Long actorId) {
    for (int attempt = 1; ; attempt++) {
      try {
        tx.executeWithoutResult(s -> applyOne(issueId, gone, actorId));
        return true;
      } catch (RuntimeException ex) {
        if (attempt < MAX_ATTEMPTS && isTransient(ex)) {
          backoff(attempt);
          continue;
        }
        log.warn(
            "[workflow] 탈퇴 AI 노드 담당 정리 실패(이 이슈만 건너뜀) projectId={} issueId={} 시도={}: {}",
            projectId,
            issueId,
            attempt,
            ex.toString());
        return false;
      }
    }
  }

  /**
   * 이슈 하나의 정리(트랜잭션 안). 이슈 행을 쓰기 잠그고 → 그 잠금 아래에서 지금 이슈 담당을 읽어 다시 담당이 된 사람을 빼고 → 단건 규칙(AI 만, 사람은
   * 그대로)을 건다. 잠금 뒤에 읽으므로 담당 교체와 겹쳐도 어긋나지 않는다.
   */
  void applyOne(long issueId, List<Long> gone, Long actorId) {
    // 삭제된 이슈는 잠금에서 빠져 건너뛴다 — 이슈를 지울 때 활성 실행이 함께 취소되므로(WorkflowAgentWorkBridge) 삭제 이슈에 노드 담당 정리가 필요한
    // 활성 실행은 없다.
    if (!issueRepository.lockActiveById(issueId)) {
      return;
    }
    List<Long> remaining = new ArrayList<>(gone);
    remaining.removeAll(assigneeRepository.findUserIdsByIssue(issueId));
    if (!remaining.isEmpty()) {
      bridge.onIssueAssigneesRemoved(issueId, remaining, actorId);
    }
  }

  /** 다시 시도해 볼 만한 일시적 DB 오류인가 — 교착 패자·잠금 획득 실패 등 TransientDataAccessException, 트랜잭션(커넥션) 시작 실패. */
  private static boolean isTransient(RuntimeException ex) {
    return ex instanceof TransientDataAccessException
        || ex instanceof CannotCreateTransactionException;
  }

  private static void backoff(int attempt) {
    try {
      Thread.sleep(100L * attempt);
    } catch (InterruptedException ie) {
      Thread.currentThread().interrupt();
    }
  }
}
