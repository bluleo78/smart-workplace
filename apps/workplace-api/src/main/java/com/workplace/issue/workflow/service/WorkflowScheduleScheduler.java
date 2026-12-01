package com.workplace.issue.workflow.service;

import com.workplace.global.tenant.TenantScopedRunner;
import com.workplace.issue.service.IssueClock;
import java.time.Instant;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import net.javacrumbs.shedlock.spring.annotation.SchedulerLock;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * 워크플로우 일정 트리거(WP-2185) 폴러. 15초마다 활성 테넌트마다 테넌트 컨텍스트만 세우고({@link
 * TenantScopedRunner#forEachActiveTenantWithoutTx} — WP-2205 문장 시간 제한 포함), 트랜잭션은 {@link
 * WorkflowScheduleService#runDue} 가 후보 조회와 회차마다 짧게 연다. 지금 분만 보므로 지난 분의 회차는 따라잡지 않는다.
 *
 * <p>왜 분 안에서 여러 번(0·15·30·45초) 도는가: 서비스는 「지금」이 든 KST 분 하나만 처리한다. 회차 트랜잭션이 일시 오류·잠금 시간 초과나 후보를 읽은 뒤의
 * 재게시로 되돌아가면 선점도 함께 사라지는데, 분마다 한 번만 돌면 그 회차를 다시 볼 폴이 없어 영영 지나간다. 분 안에서 네 번 돌면 되돌아간 회차만 같은 분의 다음 틱이
 * 다시 시도하고, 커밋된 회차(이슈를 만들었거나 SKIPPED)는 선점 유일 색인이 다시 처리하지 않는다. 지난 분은 여전히 보지 않으니 catch-up 금지도 지킨다.
 *
 * <p>왜 고정 cron 인가: fixedRate 는 분 경계와 어긋나 틱이 분 끝에서 다음 분으로 밀리면 한 분을 통째로 건너뛸 수 있다. 0초에 맞춘 cron 은 매분 첫
 * 틱이 분 경계에 있고, 시각은 폴 하나에서 한 번만 읽어 모든 테넌트에 같은 분을 넘긴다 — 테넌트가 많아 폴이 길어져도 뒤 테넌트가 다음 분을 보지 않는다.
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class WorkflowScheduleScheduler {

  /** 매분 0·15·30·45초 — 분 경계에 맞춘 첫 틱과, 되돌아간 회차를 같은 분에 다시 시도할 틱 셋. */
  static final String CRON = "0/15 * * * * *";

  /** 일정 시각의 기준 시간대. */
  static final String ZONE = "Asia/Seoul";

  /** 잠금 최대 — 폴 간격(15초)보다 짧게. */
  static final String LOCK_AT_MOST_FOR = "PT14S";

  /** 잠금 최소 — 같은 틱의 파드 간 시차를 흡수할 만큼만. */
  static final String LOCK_AT_LEAST_FOR = "PT5S";

  private final WorkflowScheduleService scheduleService;
  private final TenantScopedRunner tenantRunner;
  private final IssueClock issueClock;

  /**
   * 15초마다 폴링 — 다중 인스턴스에서는 ShedLock 으로 한 곳만 돈다. lockAtMostFor 는 간격(15초)보다 짧게 둬 잠금을 쥔 파드가 죽어도 다음 틱을
   * 막지 않고, lockAtLeastFor 5초는 같은 틱에 조금 늦게 깬 다른 파드가 막 끝난 폴을 곧바로 되풀이하지 않게 한다(기본 10초는 간격에 비해 길다). 잠금이
   * 풀려 두 곳이 겹쳐 돌아도 회차 선점이 이슈를 하나로 막는다.
   */
  @Scheduled(cron = CRON, zone = ZONE)
  @SchedulerLock(
      name = "WorkflowScheduleScheduler.poll",
      lockAtMostFor = LOCK_AT_MOST_FOR,
      lockAtLeastFor = LOCK_AT_LEAST_FOR)
  public void poll() {
    // 폴 하나의 기준 시각 — 테넌트마다 다시 읽지 않는다.
    Instant now = issueClock.now();
    tenantRunner.forEachActiveTenantWithoutTx(
        tenantId -> {
          int created = scheduleService.runDue(now);
          if (created > 0) log.info("[workflow-schedule] 테넌트 {} 일정 이슈 {}건", tenantId, created);
        });
  }
}
