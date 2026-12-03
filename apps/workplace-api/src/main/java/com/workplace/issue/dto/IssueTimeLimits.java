package com.workplace.issue.dto;

/** 이슈 시간 입력의 상한(WP-2306) — DTO 검증이 함께 쓴다. MCP·웹(duration.ts)의 같은 이름 상수와 값이 같다. */
public final class IssueTimeLimits {

  private IssueTimeLimits() {}

  /** 예상·남은 시간 한 값의 최대 분 — 9999시간. */
  public static final int MAX_ESTIMATE_MINUTES = 9999 * 60;

  /** 한 작업 기록의 최대 분 — 7일(1440 × 7). 잘못 친 큰 값(예: 분 대신 초)이 합계를 망치지 않게 막는다. */
  public static final int MAX_WORKLOG_MINUTES = 1440 * 7;
}
