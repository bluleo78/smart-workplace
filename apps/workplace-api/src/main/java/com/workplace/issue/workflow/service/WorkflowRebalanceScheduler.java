package com.workplace.issue.workflow.service;

import com.workplace.global.tenant.TenantScopedRunner;
import com.workplace.issue.service.IssueClock;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import net.javacrumbs.shedlock.spring.annotation.SchedulerLock;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * 줄 선 개발 노드 다시 나누기(WP-2778) 폴러 — 활성 테넌트마다 테넌트 컨텍스트만 세우고({@link
 * TenantScopedRunner#forEachActiveTenantWithoutTx}) {@link WorkflowRebalanceService#runDue} 를 부른다.
 * 트랜잭션은 서비스가 후보 조회와 방문마다 짧게 열어 커밋한다 — 테넌트 전체를 한 트랜잭션으로 감싸면 이슈 행 잠금이 오래 남는다({@link
 * WorkflowTimerScheduler}, {@link WorkflowDepartureReconcileScheduler} 와 같은 이유).
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class WorkflowRebalanceScheduler {

  private final WorkflowRebalanceService rebalanceService;
  private final TenantScopedRunner tenantRunner;
  private final IssueClock issueClock;

  /**
   * 기본 1시간마다(앞 실행이 끝난 뒤) — 다중 인스턴스에서는 ShedLock 으로 보통 한 곳만 돈다. lockAtMostFor 는 간격보다 짧게 둬 잠금을 쥔 파드가
   * 죽어도 다음 틱을 막지 않는다. lockAtLeastFor 는 간격에 가깝게(PT50M) 둬 회차가 빨리 끝나도 잠금을 붙잡는다 — 파드마다 fixedDelay 가 어긋나
   * 있어 짧게 풀면 다른 파드가 곧바로 잡아 N 파드면 한 시간에 약 N 번 훑게 된다. 간격 설정을 50분 아래로 줄이면 실제 주기는 50분이 된다. 한 테넌트의 실패는
   * 경고만 남기고 다음 테넌트로 넘어간다.
   */
  @Scheduled(fixedDelayString = "${workplace.workflow.rebalance.delay:PT1H}")
  @SchedulerLock(
      name = "WorkflowRebalanceService.poll",
      lockAtMostFor = "PT50M",
      lockAtLeastFor = "PT50M")
  public void poll() {
    tenantRunner.forEachActiveTenantWithoutTx(
        tenantId -> {
          try {
            int moved = rebalanceService.runDue(issueClock.now());
            if (moved > 0)
              log.info("[workflow-rebalance] 테넌트 {} 줄 선 노드 {}건 다시 나눔", tenantId, moved);
          } catch (Exception e) {
            log.warn("[workflow-rebalance] 테넌트 {} 다시 나누기 실패", tenantId, e);
          }
        });
  }
}
