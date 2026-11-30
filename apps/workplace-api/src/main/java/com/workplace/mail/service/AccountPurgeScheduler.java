package com.workplace.mail.service;

import com.workplace.global.tenant.TenantScopedRunner;
import com.workplace.mail.repository.EmailAccountRepository;
import com.workplace.mail.repository.EmailAccountRepository.ActiveAccount;
import java.util.List;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import net.javacrumbs.shedlock.spring.annotation.SchedulerLock;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * 비활성(soft-deleted) 메일 계정 물리 삭제 스케줄러.
 *
 * <p>5분마다 전 활성 테넌트를 순회하며 disabled_at 이 채워진 계정을 {@link AccountPurgeService#purgeAccount} 로 완전 삭제한다.
 * 화면에서는 이미 숨겨진 상태이므로 즉시성이 필요 없고, 무거운 GC·디스크 삭제를 백그라운드로 분리한다.
 *
 * <p>요청 밖 스레드이므로 {@link TenantScopedRunner} 가 테넌트별 TenantContext·문장 제한 범위를 세우고 비운다(WP-2205). 대상 조회는
 * 제한 안, 계정마다의 영구 삭제는 {@link TenantScopedRunner#runOutsideStatementLimit} 로 제한 밖에서 돈다. 계정마다
 * try/catch 로 격리한다(한 계정 실패가 다른 계정/테넌트를 막지 않음).
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class AccountPurgeScheduler {

  private final TenantScopedRunner tenantRunner;
  private final EmailAccountRepository accountRepo;
  private final AccountPurgeService purgeService;

  /** 스케줄 진입점 — 이전 사이클 완료 후 5분 뒤(fixedDelay), 기동 후 90초 뒤 첫 실행(initialDelay). */
  @Scheduled(fixedDelay = 300_000, initialDelay = 90_000)
  @SchedulerLock(name = "AccountPurgeScheduler.scheduled")
  public void scheduled() {
    purgeAllTenants();
  }

  /** 전 활성 테넌트의 비활성 계정을 purge 한다. 테스트 진입점. */
  public void purgeAllTenants() {
    // 테넌트 컨텍스트·스케줄러 문장 제한 범위·실패 격리는 러너가 맡는다(WP-2205)
    tenantRunner.forEachActiveTenantWithoutTx(
        tenantId -> {
          List<ActiveAccount> targets = accountRepo.findDisabledForPurge();
          for (ActiveAccount a : targets) {
            try {
              // 계정 영구 삭제(cascade 대량 삭제·고아 GC)는 정당하게 오래 걸릴 수 있어 문장 제한 밖에서 돈다 — 계정 조회는 범위 안(WP-2205)
              tenantRunner.runOutsideStatementLimit(
                  () -> purgeService.purgeAccount(a.userId(), a.accountId()));
            } catch (Exception e) {
              log.warn("테넌트 {} 계정 {} purge 실패 — 다음 사이클 재시도", tenantId, a.accountId(), e);
            }
          }
        });
  }
}
