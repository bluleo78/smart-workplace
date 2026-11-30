package com.workplace.airun.capacity;

import com.workplace.global.tenant.TenantScopedRunner;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import net.javacrumbs.shedlock.spring.annotation.SchedulerLock;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * AI 처리 용량 표본(ai_capacity_sample) 보관 정리(WP-1830) — 표본 시각이 {@link #RETENTION_DAYS} 일을 넘긴 행을 테넌트마다
 * 지운다.
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class AiCapacitySampleRetentionScheduler {

  /** 보관 일수. */
  static final int RETENTION_DAYS = 90;

  private final TenantScopedRunner tenantRunner;
  private final AiCapacitySampleRepository repo;

  /** 기동 5분 뒤 첫 실행, 이후 직전 실행 종료 24시간 뒤. */
  @Scheduled(initialDelay = 300_000, fixedDelay = 86_400_000)
  @SchedulerLock(name = "AiCapacitySampleRetentionScheduler.purge")
  public void purge() {
    // 테넌트마다 묶음 단위로 새 트랜잭션에서 지워 한 문장이 문장 제한을 넘지 않게 한다(WP-2205).
    int deleted = tenantRunner.drainInBatches(b -> repo.deleteOlderThan(RETENTION_DAYS, b));
    if (deleted > 0) {
      log.info("AI 처리 용량 표본 {}일 초과 {} 건 삭제", RETENTION_DAYS, deleted);
    }
  }
}
