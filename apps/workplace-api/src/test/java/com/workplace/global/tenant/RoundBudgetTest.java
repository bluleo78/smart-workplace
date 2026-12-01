package com.workplace.global.tenant;

import static org.assertj.core.api.Assertions.assertThat;
import static org.junit.jupiter.api.Assertions.assertThrows;

import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;

/** {@link RoundBudget}(회차 예산) 순수 단위 테스트 — 보존 정리 회차(WP-2217)가 테넌트에 묶음 예산을 나누는 배분 식을 검증한다. */
class RoundBudgetTest {

  /**
   * 몫 배분 검증은 반드시 {@code spend(...)} 를 함께 부른다 — 안 하면 남은 예산이 그대로라 몫이 커져 배분 식을 검증하지 못한다. 실제 잡처럼 테넌트가
   * 자기 몫을 다 소비하는 경우다.
   */
  @Test
  void 예산이_테넌트마다_고르게_나뉜다() {
    RoundBudget budget = new RoundBudget(4, 8);
    List<Integer> shares = new ArrayList<>();
    for (int i = 0; i < 4; i++) {
      int share = budget.beginTenant();
      budget.spend(share);
      shares.add(share);
    }
    assertThat(shares).containsExactly(2, 2, 2, 2);
    assertThat(budget.used()).isEqualTo(8);
  }

  @Test
  void 앞_테넌트가_다_쓰면_뒤_테넌트_몫은_늘_않는다() {
    RoundBudget budget = new RoundBudget(4, 4);
    for (int i = 0; i < 4; i++) {
      assertThat(budget.beginTenant()).isEqualTo(1);
      budget.spend(1);
    }
    // 예산을 다 썼으므로 5번째 테넌트는 몫이 없다.
    assertThat(budget.beginTenant()).isEqualTo(0);
  }

  @Test
  void 예산이_다_쓰면_0을_준다() {
    RoundBudget budget = new RoundBudget(2, 1);
    assertThat(budget.beginTenant()).isEqualTo(1);
    budget.spend(1);
    assertThat(budget.beginTenant()).isEqualTo(0);
  }

  @Test
  void 테넌트보다_예산이_적어도_최소_하나는_준다() {
    RoundBudget budget = new RoundBudget(3, 1);
    assertThat(budget.beginTenant()).isEqualTo(1);
    budget.spend(1);
    // 남은 예산이 없으므로 뒤 테넌트들은 0 을 받아 건너뛴다.
    assertThat(budget.beginTenant()).isEqualTo(0);
    assertThat(budget.beginTenant()).isEqualTo(0);
  }

  @Test
  void 남은_예산이_테넌트보다_적으면_최소_하나를_준다() {
    RoundBudget budget = new RoundBudget(3, 4);
    List<Integer> shares = new ArrayList<>();
    for (int i = 0; i < 3; i++) {
      int share = budget.beginTenant();
      budget.spend(1);
      shares.add(share);
    }
    assertThat(shares).allMatch(share -> share >= 1);
  }

  @Test
  void maxBatches가_1_미만이면_거부한다() {
    assertThrows(IllegalArgumentException.class, () -> new RoundBudget(1, 0));
  }

  @Test
  void used가_누적된다() {
    RoundBudget budget = new RoundBudget(1, 10);
    budget.spend(3);
    assertThat(budget.used()).isEqualTo(3);
  }
}
