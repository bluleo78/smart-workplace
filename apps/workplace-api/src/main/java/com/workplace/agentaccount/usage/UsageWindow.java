package com.workplace.agentaccount.usage;

import java.time.Duration;

/** 사용량 측정 창 — 5시간 창과 주간(7일) 창. DB window_key 값과 1:1 이다. */
public enum UsageWindow {
  FIVE_HOUR("5h", Duration.ofHours(5)),
  WEEKLY("7d", Duration.ofDays(7));

  private final String key;
  private final Duration period;

  UsageWindow(String key, Duration period) {
    this.key = key;
    this.period = period;
  }

  /** DB 에 저장되는 창 키('5h'·'7d'). */
  public String key() {
    return key;
  }

  /** 창 한 주기의 길이(5시간·7일) — 초기화 시각을 모르는 옛 값이 아직 같은 주기의 것인지 가를 때 쓴다(WP-3043 리뷰 후속). */
  public Duration period() {
    return period;
  }

  /** 저장된 키로 창을 찾는다. 알 수 없는 키면 IllegalArgumentException. */
  public static UsageWindow fromKey(String key) {
    for (UsageWindow w : values()) {
      if (w.key.equals(key)) return w;
    }
    throw new IllegalArgumentException("알 수 없는 사용량 창: " + key);
  }
}
