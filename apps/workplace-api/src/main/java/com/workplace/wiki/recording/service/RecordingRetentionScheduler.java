package com.workplace.wiki.recording.service;

import com.workplace.global.realtime.ResourceChangedEvent;
import com.workplace.global.tenant.TenantContext;
import com.workplace.global.tenant.TenantScopedRunner;
import com.workplace.wiki.outbound.WikiChangeNotifier;
import com.workplace.wiki.recording.repository.RecordingPolicyRepository;
import com.workplace.wiki.recording.repository.RecordingRow;
import com.workplace.wiki.recording.repository.WikiRecordingRepository;
import com.workplace.wiki.repository.WikiPageRepository;
import java.util.HashSet;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import lombok.extern.slf4j.Slf4j;
import net.javacrumbs.shedlock.spring.annotation.SchedulerLock;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 소리 보관 정리(WP-3232) — 워크스페이스가 정한 보관 기간이 지난 녹음의 소리(원본·변환한 소리)만 지운다. 전문·화자·회의록은 남긴다. 기능이 꺼져 있어도 돈다(이미
 * 올린 소리는 기간대로 지워야 한다). 계속 보관(null)이면 건너뛴다.
 *
 * <p>녹음 하나마다 짧은 트랜잭션을 따로 연다 — 테넌트 전체를 한 트랜잭션으로 묶으면 행 잠금이 끝까지 남고 파일 삭제·알림이 늦어진다. 변환·전사가 선점 중인 녹음은
 * 건너뛰고 다음 회차에 다시 본다.
 */
@Slf4j
@Component
public class RecordingRetentionScheduler {

  /** 한 번에 찾는 녹음 수. */
  static final int BATCH = 100;

  private final TenantScopedRunner tenantRunner;
  private final RecordingPolicyRepository policies;
  private final WikiRecordingRepository recordings;
  private final RecordingReclaimer reclaimer;
  private final WikiPageRepository pages;
  private final WikiChangeNotifier notifier;
  private final TransactionTemplate tx;

  public RecordingRetentionScheduler(
      TenantScopedRunner tenantRunner,
      RecordingPolicyRepository policies,
      WikiRecordingRepository recordings,
      RecordingReclaimer reclaimer,
      WikiPageRepository pages,
      WikiChangeNotifier notifier,
      PlatformTransactionManager txManager) {
    this.tenantRunner = tenantRunner;
    this.policies = policies;
    this.recordings = recordings;
    this.reclaimer = reclaimer;
    this.pages = pages;
    this.notifier = notifier;
    this.tx = new TransactionTemplate(txManager);
  }

  /** 매일 새벽 3시 40분 — 활성 테넌트마다. 한 테넌트의 실패는 러너가 격리한다. */
  @Scheduled(cron = "0 40 3 * * *")
  @SchedulerLock(name = "RecordingRetentionScheduler.purge")
  public void purge() {
    tenantRunner.forEachActiveTenantWithoutTx(
        tenantId -> {
          int removed = purgeCurrentTenant();
          if (removed > 0) {
            log.info("보관 기간이 지난 녹음 소리 {}건 정리 tenant={}", removed, tenantId);
          }
        });
  }

  /**
   * 지금 테넌트의 보관 기간이 지난 소리를 지운다. 트랜잭션 밖에서, 테넌트 컨텍스트를 세운 채 부른다(관리자가 기간을 줄였을 때도 같은 스레드에서 부른다).
   *
   * @return 소리를 지운 녹음 수
   */
  public int purgeCurrentTenant() {
    long tenantId = TenantContext.require();
    int removed = 0;
    // 이번 회차에 지우지 못한 녹음(선점 중·실패) — 다시 찾혀도 건너뛰어 같은 녹음을 맴돌지 않게.
    Set<Long> skipped = new HashSet<>();
    while (true) {
      // 도는 사이 기간이 바뀔 수 있어 회차마다 다시 읽는다 — 계속 보관(null)이면 그만둔다.
      Integer days = tx.execute(st -> policies.find(tenantId).retentionDays());
      if (days == null) {
        return removed;
      }
      int limit = BATCH + skipped.size();
      List<Long> found = tx.execute(st -> recordings.findAudioExpired(days, limit));
      List<Long> targets = found.stream().filter(id -> !skipped.contains(id)).toList();
      if (targets.isEmpty()) {
        return removed;
      }
      for (long id : targets) {
        if (removeOne(id, tenantId)) {
          removed++;
        } else {
          skipped.add(id);
        }
      }
      if (found.size() < limit) {
        return removed;
      }
    }
  }

  /** 녹음 하나의 소리를 짧은 트랜잭션에서 지우고 알린다. 지우지 못했으면 false(다음 회차에 다시 본다). */
  private boolean removeOne(long recordingId, long tenantId) {
    try {
      return Boolean.TRUE.equals(
          tx.execute(
              st -> {
                // 도는 사이 관리자가 기간을 늘렸을 수 있다 — 지운 소리는 되돌릴 수 없어 녹음마다 지금 기간을 다시 읽는다.
                Integer retentionDays = policies.find(tenantId).retentionDays();
                if (retentionDays == null) {
                  return false;
                }
                Optional<RecordingRow> removed = reclaimer.removeAudio(recordingId, retentionDays);
                // 지운 녹음의 노트 공간에 알린다 — 잠근 행을 그대로 받아 다시 찾지 않는다.
                removed.ifPresent(
                    row ->
                        pages
                            .findSpaceId(row.pageId())
                            .ifPresent(
                                spaceId ->
                                    notifier.recordingChanged(
                                        ResourceChangedEvent.OP_UPDATED,
                                        spaceId,
                                        row.pageId(),
                                        null)));
                return removed.isPresent();
              }));
    } catch (RuntimeException e) {
      // DB 오류 메시지에는 회의 내용이 섞일 수 있어 종류만 남긴다. 다음 회차에 다시 본다.
      log.warn("녹음 소리 정리 실패 id={} cause={}", recordingId, e.getClass().getSimpleName());
      return false;
    }
  }
}
