package com.workplace.issue.workflow.service;

import com.workplace.global.tenant.TenantScopedRunner;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import net.javacrumbs.shedlock.spring.annotation.SchedulerLock;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * 탈퇴 AI 노드 담당 주기 맞추기(WP-2719) 폴러 — 활성 테넌트마다 테넌트 컨텍스트만 세우고 {@link
 * WorkflowDepartureReconciler#reconcileTenant} 를 부른다. 트랜잭션은 맞추기가 조회와 이슈마다 짧게 열어 커밋한다(테넌트 전체를 한
 * 트랜잭션으로 감싸면 이슈 행 잠금이 오래 남는다 — {@link WorkflowTimerScheduler} 와 같은 이유).
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class WorkflowDepartureReconcileScheduler {

  private final WorkflowDepartureReconciler reconciler;
  private final TenantScopedRunner tenantRunner;

  /**
   * 기본 5분마다(앞 실행이 끝난 뒤) — 다중 인스턴스에서는 ShedLock 으로 보통 한 곳만 돈다(커서가 파드별이라 틈에 겹쳐도 이슈 단위 잠금과 멱등으로 안전하다).
   * lockAtMostFor 는 간격보다 짧게 둬 잠금을 쥔 파드가 죽어도 다음 틱을 막지 않는다. 한 테넌트의 실패는 경고만 남기고 다음 테넌트로 넘어간다.
   */
  @Scheduled(fixedDelayString = "${workplace.workflow.departure-reconcile.delay:PT5M}")
  @SchedulerLock(name = "WorkflowDepartureReconciler.poll", lockAtMostFor = "PT4M")
  public void poll() {
    tenantRunner.forEachActiveTenantWithoutTx(
        tenantId -> {
          try {
            reconciler.reconcileTenant();
          } catch (Exception e) {
            log.warn("[workflow] 탈퇴 AI 노드 담당 맞추기 실패 tenant={}", tenantId, e);
          }
        });
  }
}
