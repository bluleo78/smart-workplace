package com.workplace.agentaccount.usage;

import java.math.BigDecimal;
import java.time.Instant;

/**
 * 한 창의 최신 사용률 스냅샷.
 *
 * @param window 5시간·주간 창
 * @param usedPercent 사용률(0~100, 소수 둘째 자리)
 * @param resetsAt 창이 리셋되는 시각(모르면 null)
 * @param limitStatus provider 가 알린 창별 상태 문구(없으면 null)
 * @param observedAt 이 값을 관측한 시각
 * @param secondaryUsedPercent Claude·GPT 계열 사용률(Antigravity 계정만, 없으면 null) — 표시용이며 판정에 쓰지 않는다
 * @param secondaryResetsAt Claude·GPT 계열 창이 리셋되는 시각(모르면 null)
 */
public record UsageSnapshot(
    UsageWindow window,
    BigDecimal usedPercent,
    Instant resetsAt,
    String limitStatus,
    Instant observedAt,
    BigDecimal secondaryUsedPercent,
    Instant secondaryResetsAt) {

  /** Claude·GPT 계열 값이 없는 스냅샷(Claude·ChatGPT 조회기 등 기존 경로). */
  public UsageSnapshot(
      UsageWindow window,
      BigDecimal usedPercent,
      Instant resetsAt,
      String limitStatus,
      Instant observedAt) {
    this(window, usedPercent, resetsAt, limitStatus, observedAt, null, null);
  }
}
