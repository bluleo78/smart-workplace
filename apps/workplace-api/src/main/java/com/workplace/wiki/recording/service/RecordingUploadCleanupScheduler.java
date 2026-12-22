package com.workplace.wiki.recording.service;

import com.workplace.global.tenant.TenantScopedRunner;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import net.javacrumbs.shedlock.spring.annotation.SchedulerLock;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * 버려진 녹음 올리기와 남은 임시 파일을 주기적으로 지운다(WP-3231). 드라이브 나눠 올리기 정리({@code
 * DriveUploadSessionCleanupScheduler})와 같은 주기다.
 *
 * <p>wiki_recording 은 테넌트 RLS 라 {@link TenantScopedRunner} 로 테넌트마다 돈다. 파일은 행 삭제가 커밋된 뒤에 지워야 해서
 * 트랜잭션은 {@link RecordingUploadService#purgeExpired} 가 연다.
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class RecordingUploadCleanupScheduler {

  private final TenantScopedRunner tenantRunner;
  private final RecordingUploadService uploads;

  /** 시작 1분 뒤 첫 실행, 이후 1시간 간격. 한 테넌트의 실패는 러너가 격리한다. */
  @Scheduled(initialDelay = 60_000, fixedDelay = 3_600_000)
  @SchedulerLock(name = "RecordingUploadCleanupScheduler.purgeExpired")
  public void purgeExpired() {
    tenantRunner.forEachActiveTenantWithoutTx(
        tenantId -> {
          int deleted = uploads.purgeExpired();
          if (deleted > 0) {
            log.info("버려진 녹음 올리기 {}건 정리 tenant={}", deleted, tenantId);
          }
        });
  }
}
