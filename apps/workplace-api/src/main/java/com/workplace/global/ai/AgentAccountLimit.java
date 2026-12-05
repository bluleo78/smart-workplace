package com.workplace.global.ai;

import java.time.Instant;

/**
 * AI 가 묶인 Claude 계정의 사용 한도 상태 한 건(WP-2401). 워크플로우 무응답 판정이 「한도 대기」인지 가르는 입력이다.
 *
 * @param accountId 계정 id
 * @param accountLabel 계정 이름(안내 문구용)
 * @param status 사용량 상태(LIMIT_REACHED·OK·NEAR_LIMIT·CHECK_FAILED·UNKNOWN 등)
 * @param resetsAt 한도가 풀리는 시각(한도에 걸렸을 때만, 아니면 null)
 * @param checkedAt 마지막 조회 시도 시각(기록이 없으면 null)
 */
public record AgentAccountLimit(
    long accountId, String accountLabel, String status, Instant resetsAt, Instant checkedAt) {

  /** 한도에 걸려 있으면 true. */
  public boolean limitReached() {
    return "LIMIT_REACHED".equals(status);
  }
}
