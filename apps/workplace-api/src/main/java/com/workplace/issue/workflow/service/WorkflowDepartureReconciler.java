package com.workplace.issue.workflow.service;

import com.workplace.global.tenant.TenantContext;
import com.workplace.issue.workflow.repository.WorkflowRunRepository;
import com.workplace.issue.workflow.repository.WorkflowRunRepository.DepartureCandidate;
import com.workplace.project.repository.ProjectMemberRepository;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 탈퇴 AI 노드 담당 주기 맞추기(WP-2719) — 커밋 뒤 정리({@link WorkflowDepartureCleanup#onDeparted}, 빠른 경로)의 안전망이다.
 * 빠른 경로는 이벤트·실행기에 기대므로 큐 초과·재시작·실패로 놓칠 수 있고, 이벤트 없이 구성원이 사라지는 경로도 있다. 이 맞추기는 원인과 상관없이 「지금 방문 담당에
 * 있는데 이슈 담당도 구성원(직접·부서)도 아닌 AI」라는 결과를 직접 찾아 이슈 단위 정리({@link WorkflowDepartureCleanup#cleanIssue})로
 * 뺀다.
 *
 * <p>진행 보장(커서·상한): 한 회차는 이슈를 최대 {@code batchSize} 개만 읽는다(밀린 양이 커도 회차가 무한정 길어지지 않게). 고칠 수 없는 이슈(계속
 * 실패)가 앞자리를 차지해 뒤 이슈가 굶지 않도록, 테넌트별 커서(메모리)를 <b>처리 전에</b> 읽은 마지막 이슈 id 로 옮긴다 — 처리 중 예외가 나도 같은 앞자리에
 * 묶이지 않는다. 읽은 수가 상한 미만이면 끝까지 닿은 것이라 커서를 0 으로 되돌려 다음 회차가 처음부터 다시 훑는다(앞서 실패한 이슈도 다시 시도된다). 커서는 재시작하면
 * 사라지지만 처음부터 다시 훑을 뿐이라 안전하다.
 *
 * <p>트랜잭션: 후보·구성원 조회는 짧은 읽기 트랜잭션 하나(테넌트 RLS GUC 가 들어가야 보인다), 이슈마다 정리는 {@link
 * WorkflowDepartureCleanup#cleanIssue} 가 자기 트랜잭션을 연다(잠금 순서: 이슈 → 실행 → 방문, 이슈 id 오름차순). 행위자는
 * null(시스템).
 *
 * <p>받아들인 차이:
 *
 * <ul>
 *   <li>커서가 파드마다 따로라 ShedLock 아래에서도 파드 수만큼 회차가 돌 수 있고, 배포로 파드가 바뀌면 처음부터 읽는다 — 진행은 보장되고 늦어질 뿐이다.
 *   <li>구성원 판정은 읽기 트랜잭션에서 한 번 하므로, 그 뒤 처리 전에 다시 구성원이 된 AI 가 빠질 수 있다(WP-2413 커밋 뒤 정리와 같은 받아들인 차이이고
 *       창이 더 길다) — 다시 넣으면 된다.
 *   <li>이슈 잠금 대기가 길면 lockAtMostFor 를 넘겨 다른 파드와 겹칠 수 있으나, 이슈 단위 잠금과 단건 규칙의 멱등으로 안전하다.
 * </ul>
 */
@Slf4j
@Component
public class WorkflowDepartureReconciler {

  private final WorkflowRunRepository runRepository;
  private final ProjectMemberRepository memberRepository;
  private final WorkflowDepartureCleanup cleanup;
  private final TransactionTemplate tx;
  private final int batchSize;

  /** 테넌트 id → 다음 회차가 읽기 시작할 앞 이슈 id(이 id 보다 큰 이슈부터). 없으면 0 — 처음부터. */
  private final Map<Long, Long> cursors = new ConcurrentHashMap<>();

  public WorkflowDepartureReconciler(
      WorkflowRunRepository runRepository,
      ProjectMemberRepository memberRepository,
      WorkflowDepartureCleanup cleanup,
      PlatformTransactionManager txManager,
      @Value("${workplace.workflow.departure-reconcile.batch-size:200}") int batchSize) {
    this.runRepository = runRepository;
    this.memberRepository = memberRepository;
    this.cleanup = cleanup;
    // 상한이 1 보다 작으면 회차가 아무것도 읽지 못해 맞추기가 멈추므로 시작할 때 막는다.
    if (batchSize < 1) {
      throw new IllegalArgumentException("탈퇴 AI 노드 담당 맞추기 batch-size 는 1 이상이어야 합니다: " + batchSize);
    }
    this.tx = new TransactionTemplate(txManager);
    this.batchSize = batchSize;
  }

  /**
   * 지금 테넌트({@link TenantContext#get()})의 한 회차 — 후보 이슈를 읽어 실효 구성원이 아닌 AI 를 이슈마다 뺀다.
   *
   * @return 빠진 AI 가 있어 정리에 성공한 이슈 수(실패·이미 맞는 이슈는 세지 않는다)
   */
  public int reconcileTenant() {
    long tenantId = TenantContext.get();
    long after = cursors.getOrDefault(tenantId, 0L);
    // 후보와 실효 구성원을 한 읽기 트랜잭션에서 본다 — 두 조회 사이 구성원이 바뀌는 틈을 줄인다.
    Round round = tx.execute(s -> read(after));
    // 처리 전에 커서를 옮긴다 — 처리 중 예외가 나도 같은 앞자리에 묶이지 않는다. 상한 미만이면 끝에 닿은 것이라 처음으로 돌린다.
    List<DepartureCandidate> candidates = round.candidates();
    boolean reachedEnd = candidates.size() < batchSize;
    cursors.put(tenantId, reachedEnd ? 0L : candidates.getLast().issueId());

    int fixed = 0;
    for (DepartureCandidate c : candidates) {
      List<Long> gone = new ArrayList<>(c.agentIds());
      gone.removeAll(round.members().getOrDefault(c.projectId(), Set.of()));
      // 경합으로 후보 AI 가 비었거나 모두 구성원이면 뺄 것이 없다.
      if (gone.isEmpty()) {
        continue;
      }
      if (cleanup.cleanIssue(c.projectId(), c.issueId(), gone, null)) {
        fixed++;
        log.info(
            "[workflow] 탈퇴 AI 노드 담당 맞추기 tenant={} issueId={} removed={}",
            tenantId,
            c.issueId(),
            gone.size());
      }
    }
    return fixed;
  }

  /** 후보와, 프로젝트별 후보 AI 합집합 중 실효 구성원(직접·부서)인 사람을 읽는다 — 읽기 트랜잭션 안에서 부른다. */
  private Round read(long after) {
    List<DepartureCandidate> candidates = runRepository.findDepartureCandidates(after, batchSize);
    Map<Long, Set<Long>> union = new LinkedHashMap<>();
    for (DepartureCandidate c : candidates) {
      union.computeIfAbsent(c.projectId(), k -> new HashSet<>()).addAll(c.agentIds());
    }
    Map<Long, Set<Long>> members =
        union.isEmpty() ? Map.of() : memberRepository.findMemberUserIdsByProjects(union);
    return new Round(candidates, members);
  }

  /** 한 회차가 읽은 후보와 프로젝트별 실효 구성원. */
  private record Round(List<DepartureCandidate> candidates, Map<Long, Set<Long>> members) {}

  /** 모든 테넌트의 커서를 처음으로 되돌린다(테스트용 — 시험마다 같은 앞자리에서 시작하게). */
  public void resetCursors() {
    cursors.clear();
  }

  /** 테넌트의 현재 커서를 읽는다(테스트 전용 — 커서가 처음으로 되돌아갔는지 확인한다). 없으면 0. */
  public long cursor(long tenantId) {
    return cursors.getOrDefault(tenantId, 0L);
  }

  /** 테넌트의 커서를 지정한다(테스트용 — 다른 시험의 잔여 데이터가 상한·순서 단언을 흔들지 않게 이 시험의 첫 이슈 앞으로 둔다). */
  public void setCursor(long tenantId, long issueId) {
    cursors.put(tenantId, issueId);
  }
}
