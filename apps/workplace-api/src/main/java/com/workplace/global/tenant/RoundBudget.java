package com.workplace.global.tenant;

import java.util.concurrent.atomic.AtomicInteger;

/**
 * 보존 정리 회차(WP-2217)의 묶음 수 예산 — 한 스케줄러 실행(회차) 전체가 이 예산 하나를 공유하고, 테넌트가 시작할 때 남은 예산을 남은 테넌트 수로 나눠 몫을
 * 받는다(지연 배분 — WP-2208 {@code TenantScopedRunner.drainInBatches} 와 같은 배분 식).
 *
 * <p>앞 테넌트가 몫을 다 쓰지 않으면 남은 예산은 뒤 테넌트 몫으로 자연스럽게 넘어가고, 회차 예산을 다 쓰면 남은 테넌트는 몫 0 을 받아 건너뛴다 — 남은 양은 다음
 * 회차(스케줄러 주기)가 이어 처리한다. 정수 나눗셈이 0 이 되어도 테넌트마다 최소 1묶음은 받되, 예산이 떨어진 뒤에는 새 묶음을 주지 않는다.
 *
 * <p>단일 스레드 전제(스케줄러가 한 실행에서 한 번씩 호출): 한 스케줄러 실행이 이 {@link RoundBudget} 하나를 독점하므로(회차마다 새로 만들어 그 실행
 * 안에서만 쓴다) 여기서는 상태 카운터만 {@link AtomicInteger} 로 둔다 — {@code beginTenant()} 가 {@code used}·{@code
 * started} 를 따로 읽어 실제 동시 호출이 있으면 몫 합계가 상한을 넘을 수 있다(운영의 단일 스케줄러 스레드에서는 문제가 없다).
 */
public class RoundBudget {

  /** 한 회차 전체의 묶음 수 상한 — 1 미만이면 상한 없는 회차가 되므로 생성 시 거부한다(WP-2208 과 같은 뜻). */
  private final int maxBatches;

  /** 이번 회차의 테넌트 수 — 남은 테넌트 수를 계산할 때 쓴다. */
  private final int totalTenants;

  /** 이미 몫을 받은(시작한) 테넌트 수 — beginTenant 마다 늘어 남은 테넌트 수를 줄인다. */
  private final AtomicInteger started = new AtomicInteger();

  /** 지금까지 실제로 쓴 묶음 수 — 남은 예산(maxBatches - used)을 계산하는 기준이 된다. */
  private final AtomicInteger used = new AtomicInteger();

  /**
   * 회차 예산 하나를 만든다.
   *
   * @param totalTenants 이번 회차에 돌아갈 테넌트 수
   * @param maxBatches 한 회차 전체가 공유하는 묶음 수 상한 — 1 미만이면 {@code IllegalArgumentException}
   */
  public RoundBudget(int totalTenants, int maxBatches) {
    // 회차당 상한이 1 미만이면 상한 없는 회차가 되어 그대로 둘 수 없다(WP-2208 requireMaxBatches 와 같은 뜻).
    if (maxBatches < 1) {
      throw new IllegalArgumentException("maxBatches 는 1 이상이어야 합니다: " + maxBatches);
    }
    this.totalTenants = totalTenants;
    this.maxBatches = maxBatches;
  }

  /**
   * 다음 테넌트에 줄 몫(WP-2217) — 남은 예산 {@code left = maxBatches - used} 를 남은 테넌트 수 {@code remaining =
   * totalTenants - (이미 시작한 테넌트 수)} 로 나눈다.
   *
   * <p>예산이 떨어졌으면(left &lt;= 0) 0 을 돌려 그 테넌트는 건너뛴다. 그 밖에는 정수 나눗셈이 0 이 되어도 테넌트마다 최소 1묶음은 받도록 {@code
   * max(1, left / remaining)} — 앞 테넌트 하나가 예산을 다 쓰면 뒤 테넌트들이 회차마다 한 묶음도 못 하는 것을 막는다(WP-2208 리뷰 1 과 같은
   * 취지). 테넌트를 다 넘겼으면(remaining &lt;= 0) 나눌 테넌트가 없어 0 을 돌려준다.
   *
   * @return 이번 테넌트의 몫(0 이면 건너뛴다)
   */
  public int beginTenant() {
    int left = maxBatches - used.get();
    // 시작한 테넌트를 먼저 세어 남은 테넌트 수를 계산한다 — 건너뛴 테넌트도 세어야 WP-2208 1차 패스와 같다.
    int remaining = totalTenants - started.getAndIncrement();
    if (left <= 0 || remaining <= 0) {
      return 0;
    }
    return Math.max(1, left / remaining);
  }

  /** {@code batches} 만큼 실제로 쓴 묶음 수를 누적한다 — 다음 {@link #beginTenant()} 의 남은 예산 계산에 쓰인다. */
  public void spend(int batches) {
    used.addAndGet(batches);
  }

  /**
   * 지금까지 쓴 묶음 수 — 다음 테넌트 몫 계산({@link #beginTenant()} 이 남은 예산 {@code maxBatches - used} 로 몫을 정하는 데)과
   * 알림 정리의 테넌트 허용분 계산({@code NotificationArchiveJob} 의 정리 허용분 = 몫 − 보관이 방금 쓴 수)에 쓴다.
   */
  public int used() {
    return used.get();
  }
}
