package com.workplace.notify.service;

import com.workplace.global.tenant.RoundBudget;
import com.workplace.global.tenant.TenantScopedRunner;
import com.workplace.notify.repository.NotificationRepository;
import com.workplace.tenant.repository.TenantRepository;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import net.javacrumbs.shedlock.spring.annotation.SchedulerLock;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * 알림 자동 보관·정리 작업(WP-1690) — 읽은 지 {@link #AUTO_ARCHIVE_DAYS}일이 지난 알림을 보관하고, 보관한 지 {@link
 * #PURGE_DAYS}일이 지난 알림을 지운다. 같은 실행 안에서 보관 → 정리 순서로 처리한다. 안 읽은 알림은 보관하지 않는다.
 *
 * <p>실시간 이벤트를 내지 않는 이유: 대상은 7일 넘게 지난 읽은 알림이라 열려 있는 창의 목록이 바로 바뀔 필요가 없고, 다음 조회에 반영되면 충분하다. 수천 건을
 * 한꺼번에 내보내는 이벤트 폭주도 피한다.
 *
 * <p>테이블이 테넌트 RLS 라 {@link TenantScopedRunner} 로 활성 테넌트마다 GUC 가 주입된 트랜잭션에서 돈다. 묶음({@link
 * #BATCH}개)마다 트랜잭션을 따로 열어 긴 락을 피하고, 한 테넌트의 실패가 다른 테넌트를 막지 않게 테넌트별로 예외를 격리한다.
 *
 * <p>회차 상한(WP-2217): 한 스케줄러 회차 전체가 {@code workplace.scheduler.retention-max-batches} 묶음을 넘겨 보관·정리하지
 * 않는다. 예산({@link RoundBudget})은 테넌트마다가 아니라 <b>회차 전체</b>에 하나만 두어, 밀린 양이 커도 한 실행이 무한정 길어지지 않는다. 테넌트마다
 * 따로 상한을 걸면 회차당 상한 × 테넌트 수 가 되어 한 실행 총량이 상한에 걸리지 않기 때문이다. 보관과 정리 두 단계는 한 테넌트의 몫 안에서 함께 쓰고(한 단계가 몫을
 * 다 쓰면 다른 단계는 다음 회차로 미룬다), 상한에 걸려 남은 양은 다음 회차(24시간 뒤)가 이어 처리한다.
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class NotificationArchiveJob {
  /** 읽은 뒤 자동 보관까지의 일수. */
  static final int AUTO_ARCHIVE_DAYS = 7;

  /** 보관 뒤 영구 삭제까지의 일수. */
  static final int PURGE_DAYS = 90;

  /** 한 트랜잭션에서 처리하는 최대 행 수. */
  static final int BATCH = 1000;

  private final TenantScopedRunner tenantRunner;
  private final TenantRepository tenantRepository;
  private final NotificationRepository repo;

  /** 묶음 크기 — 기본 {@link #BATCH}, 시험이 여러 묶음 반복을 확인하려고 줄인다. */
  int batchSize = BATCH;

  /**
   * 기동 5분 뒤 첫 실행, 이후 직전 실행 종료 24시간 뒤. 러너의 forEachActiveTenant 는 테넌트 전체를 한 트랜잭션에 묶어 묶음별 트랜잭션을 못
   * 만들므로, 활성 테넌트 id 를 받아 테넌트마다 묶음 단위로 {@code runForTenant} 를 부른다.
   *
   * <p>잠금을 23시간 잡아 두는 이유: 기본 lockAtLeastFor(10초)는 동시 실행만 막아, 파드마다 시차를 두고 하루 한 번씩(+배포 뒤 5분마다) 또 돈다.
   * 실행이 끝나도 잠금을 23시간 남겨 클러스터 전체에서 하루 한 번만 돌게 한다. lockAtLeastFor 는 lockAtMostFor 보다 길 수 없어(ShedLock
   * 이 거부) lockAtMostFor 도 같게 둔다 — 실행 중 파드가 죽으면 다음 실행이 최대 23시간 밀리지만 하루 주기 정리 작업이라 괜찮다.
   *
   * <p>회차 예산(WP-2217): 루프 밖에서 {@link RoundBudget} 을 하나 만들어 테넌트마다 몫({@code share})을 준다 — 테넌트마다 상한을
   * 따로 걸지 않아야 한 실행 총량이 회차 상한에 걸린다. 보관·정리 두 단계는 같은 몫 안에서 돈다(보관이 쓴 만큼을 뺀 나머지만 정리에 쓴다). 몫 0 을 받은 테넌트는
   * 건너뛰고, 상한에 걸려 남은 양은 다음 회차(24시간 뒤)가 이어 처리한다.
   */
  @Scheduled(initialDelay = 300_000, fixedDelay = 86_400_000)
  @SchedulerLock(
      name = "NotificationArchiveJob.run",
      lockAtLeastFor = "PT23H",
      lockAtMostFor = "PT23H")
  public void run() {
    List<Long> tenantIds = tenantRepository.findActiveTenantIds();
    // 회차 예산 하나 — 테넌트 수와 회차 상한으로 만든다. 테넌트마다 상한을 거는 게 아니라 한 실행 전체가 이 예산을 공유한다.
    RoundBudget budget = new RoundBudget(tenantIds.size(), tenantRunner.retentionMaxBatches());
    for (Long tenantId : tenantIds) {
      try {
        int share = budget.beginTenant();
        if (share <= 0) {
          // 회차 예산이 이미 떨어졌다 — 이 테넌트의 밀린 양은 다음 회차(스케줄러 주기)가 이어 처리한다.
          log.warn("알림 정리 — 회차 예산 소진, 테넌트 {} 건너뜀", tenantId);
          continue;
        }
        // 보관이 쓴 묶음 수만큼을 뺀 나머지 안에서 정리를 돈다 — 두 단계가 한 테넌트의 몫을 함께 쓴다(회차당 상한).
        int usedBefore = budget.used();
        int archived =
            drain(tenantId, AUTO_ARCHIVE_DAYS, repo::autoArchiveReadBefore, share, budget);
        int purgeAllowance = share - (budget.used() - usedBefore);
        if (purgeAllowance < 1) {
          // 보관이 몫을 다 써 정리를 다음 회차로 미룬다 — 정상 동작이라 info 로만 알린다(첨부 blob GC 의 미리보기 정리 건너뜀과 같은 꼴).
          log.info("테넌트 {} 알림 정리 — 회차 몫 소진, 정리 건너뜀(다음 회차로)", tenantId);
        }
        int purged =
            drain(tenantId, PURGE_DAYS, repo::deleteArchivedBefore, purgeAllowance, budget);
        if (archived > 0 || purged > 0) {
          log.debug("알림 정리 테넌트 {} — 보관 {} 건, 삭제 {} 건", tenantId, archived, purged);
        }
      } catch (Exception e) {
        // 한 테넌트 실패가 다른 테넌트를 막지 않게 격리한다(다음 실행에서 이어서 처리).
        log.warn("테넌트 {} 알림 보관·정리 실패 — 건너뛰고 계속", tenantId, e);
      }
    }
  }

  /** 묶음 작업 한 번 — 기준 시각 이전 행을 최대 limit 개 처리하고 처리한 수를 돌려준다. */
  @FunctionalInterface
  private interface BatchOp {
    int run(OffsetDateTime cutoff, int limit);
  }

  /**
   * 묶음 작업을 묶음마다 새 트랜잭션으로 돌려, 한 묶음이 batchSize 보다 적게 처리되거나 회차 몫({@code allowance})을 다 쓸 때까지 반복하고 총 처리
   * 수를 돌려준다. 기준 시각은 묶음마다 지금에서 days 일 전으로 다시 잡는다.
   *
   * <p>회차 상한(WP-2217): <b>행을 실제로 지은 묶음</b>({@code n > 0})만 회차 예산({@code budget})에서 1 을 쓴다 — 0행
   * 스냅숏(대상 유무 확인용 반복)은 예산을 쓰지 않는다. 이 잡은 테넌트마다 보관·정리 두 번을 부르므로 0행 스냅숏까지 소비하면 대상이 없는 빈 테넌트 하나가 회차 예산을
   * 최대 2묶음 먹어 실제 작업이 있는 테넌트가 굶는다(자매 구현 {@code MailAttachmentBlobGcSweeper} 와 같은 규칙). 보관·정리 두 단계는 같은
   * 테넌트 몫 안에서 함께 도므로 한 단계가 몫을 다 쓰면 다른 단계는 이어질 몫이 남지 않는다. 몫이 0 이하면(보관 단계가 몫을 다 쓴 뒤의 정리 단계)은 한 묶음도 열지
   * 않는다 — 몫을 넘겨 회차 예산을 더 쓰지 않기 때문이다.
   *
   * @param allowance 이 테넌트에 배정된 회차 몫(묶음 수) — 이 수만큼 묶음에서 멈춘다
   * @param budget 회차 전체가 공유하는 묶음 수 예산 — 생산적 묶음마다 기록해 다음 테넌트 몫 계산에 반영한다
   */
  private int drain(long tenantId, int days, BatchOp op, int allowance, RoundBudget budget) {
    if (allowance < 1) {
      // 앞 단계가 몫을 다 쓴 경우 — 아무것도 열지 않고 다음 회차로 넘긴다(회차 상한 유지).
      return 0;
    }
    int total = 0;
    int batches = 0;
    int n;
    do {
      AtomicInteger done = new AtomicInteger();
      tenantRunner.runForTenant(
          tenantId, t -> done.set(op.run(OffsetDateTime.now().minusDays(days), batchSize)));
      n = done.get();
      total += n;
      batches++;
      // 0행 스냅숏은 회차 예산을 쓰지 않는다 — 실제로 행을 지은 묶음만 소비한다(자매 구현과 같은 규칙).
      if (n > 0) {
        budget.spend(1);
      }
    } while (n >= batchSize && batches < allowance);
    return total;
  }
}
