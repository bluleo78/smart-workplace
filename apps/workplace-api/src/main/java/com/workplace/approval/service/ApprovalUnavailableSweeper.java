package com.workplace.approval.service;

import com.workplace.approval.repository.ApprovalDocumentRepository;
import com.workplace.approval.repository.ApprovalDocumentRepository.TurnRef;
import com.workplace.global.tenant.TenantScopedRunner;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import net.javacrumbs.shedlock.spring.annotation.SchedulerLock;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * 차례인 동안 정지·비활성된 결재자 주기 점검(WP-3196) — 차례가 넘어온 뒤에 결재자가 정지되면 차례 이동 시점 검사로는 못 잡으므로, 10분마다 진행 중 문서의 차례
 * 결재자를 훑어 처리할 수 없는 사람이면 기안자에게 알린다. 같은 단계는 {@code unavailable_notified_seq} 로 한 번만 알리고, 그 결재자가 다시
 * 활성이면 표시를 비우며 결재자에게 차례를 알린다.
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class ApprovalUnavailableSweeper {

  private final TenantScopedRunner tenantRunner;
  private final ApprovalDocumentRepository documentRepository;
  private final ApprovalNotifier notifier;

  /** 스케줄 진입점 — 이전 사이클이 끝난 10분 뒤 재실행. 여러 인스턴스 중 하나만 돈다. */
  @Scheduled(fixedDelayString = "PT10M")
  @SchedulerLock(name = "ApprovalUnavailableSweeper.sweep")
  public void sweep() {
    // 테넌트마다 별도 트랜잭션·실패 격리는 러너가 맡는다.
    tenantRunner.forEachActiveTenant(this::sweepTenant);
  }

  /**
   * 한 테넌트의 점검 — 호출자가 테넌트 컨텍스트와 트랜잭션을 세워 둔 상태에서 부른다. 테스트가 직접 부르는 진입점.
   *
   * @return 이번에 처리 불가로 표시한 문서 수(기안자도 정지돼 알림이 나가지 않은 문서 포함)
   */
  public int sweepTenant(long tenantId) {
    int recovered = 0;
    for (TurnRef t : documentRepository.findRecoveredTurns()) {
      if (notifier.turnRecovered(t.documentId(), t.turnUserId(), t.seq())) {
        recovered++;
      }
    }
    if (recovered > 0) {
      log.info("복귀한 결재자 차례 알림 {}건 (테넌트 {})", recovered, tenantId);
    }
    int notified = 0;
    for (TurnRef t : documentRepository.findUnavailableTurns()) {
      // 대상을 읽은 뒤 회수·처리된 문서는 unavailable 이 걸러 false 를 준다.
      if (notifier.unavailable(t.documentId(), t.drafterId(), t.seq())) {
        notified++;
      }
    }
    if (notified > 0) {
      log.info("결재자 처리 불가 표시 {}건 (테넌트 {})", notified, tenantId);
    }
    return notified;
  }
}
