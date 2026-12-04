package com.workplace.devlink.service;

import com.workplace.devlink.service.DevLinkSyncService.SyncOutcome;
import com.workplace.global.tenant.TenantScopedRunner;
import java.time.Instant;
import java.util.concurrent.atomic.AtomicInteger;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import net.javacrumbs.shedlock.spring.annotation.SchedulerLock;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * GitLab 개발 연결 조회기(WP-2340) — 2분마다 활성 테넌트의 조회 대상 프로젝트를 차례로 동기화한다.
 *
 * <p>한 프로젝트를 동시에 두 곳에서 돌리면 MR 상태 이력이 중복될 수 있어 한 번에 하나만 돈다 — 파드 간에는 ShedLock(lockAtMostFor 5분, 폴이
 * 길어져도 죽은 파드가 영영 막지 않게), 한 폴 안에서는 테넌트·프로젝트를 직렬로 돈다. {@link DevLinkSyncService#syncProject} 는 HTTP
 * 호출을 하므로 트랜잭션 없이 불러야 한다 — {@link TenantScopedRunner#forEachActiveTenantWithoutTx} 가 테넌트 컨텍스트(와 문장
 * 제한)만 세우고 서비스가 안에서 짧은 트랜잭션을 연다.
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class DevLinkSyncScheduler {

  /** 2분 간격(매 짝수 분 0초). */
  static final String CRON = "0 0/2 * * * *";

  static final String ZONE = "Asia/Seoul";

  /** 잠금 최대 — 간격(2분)보다 길게 두되, 쥔 파드가 죽어도 5분 뒤에는 풀린다. */
  static final String LOCK_AT_MOST_FOR = "PT5M";

  private final DevLinkSyncService syncService;
  private final TenantScopedRunner tenantRunner;

  /** 2분마다 한 파드에서만 돈다(ShedLock). */
  @Scheduled(cron = CRON, zone = ZONE)
  @SchedulerLock(name = "DevLinkSyncScheduler.poll", lockAtMostFor = LOCK_AT_MOST_FOR)
  public void poll() {
    int processed = pollOnce();
    if (processed > 0) log.info("[devlink] GitLab 개발 연결 조회 프로젝트 {}건", processed);
  }

  /** 모든 활성 테넌트를 차례로 한 번 돈다(테스트·수동 실행 진입점). 처리한 프로젝트 수 — 실패한 프로젝트도 센다. */
  int pollOnce() {
    AtomicInteger processed = new AtomicInteger();
    tenantRunner.forEachActiveTenantWithoutTx(tenantId -> processed.addAndGet(syncTenant()));
    return processed.get();
  }

  /**
   * 현재 테넌트 컨텍스트의 조회 대상 프로젝트를 직렬로 동기화한다. 한 프로젝트의 예외는 경고 로그(예외 종류만 — 메시지에 토큰이 들 수 있는 길을 열지 않는다)만 남기고
   * 다음 프로젝트로 넘어간다.
   *
   * @return 처리한 프로젝트 수
   */
  int syncTenant() {
    int processed = 0;
    for (long projectId : syncService.eligibleProjectIds()) {
      processed++;
      try {
        // 조회 시작 시각이 커서가 된다 — 프로젝트마다 지금을 읽는다.
        SyncOutcome outcome = syncService.syncProject(projectId, Instant.now());
        log.debug("[devlink] projectId={} → {}", projectId, outcome);
      } catch (RuntimeException e) {
        log.warn(
            "[devlink] 프로젝트 동기화 중 예외: projectId={} type={}", projectId, e.getClass().getName());
      }
    }
    return processed;
  }
}
