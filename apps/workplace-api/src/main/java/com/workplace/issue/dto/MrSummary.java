package com.workplace.issue.dto;

import java.util.List;

/**
 * 이슈의 MR 대표 상태와 나머지 MR 수(WP-2342) — 목록 응답의 mrState·mrExtra.
 *
 * <p>DevLinkSyncService 는 MR state 를 OPENED·MERGED·CLOSED 세 값만 저장한다 — 그 밖의 값이 오면 대표값이 없는 것으로 보아
 * 필터에선 NONE, 열에선 「—」로 보인다.
 *
 * @param state 대표 상태 — OPENED > MERGED > CLOSED
 * @param extra 대표 말고 연결된 MR 수(전체 − 1)
 */
public record MrSummary(String state, int extra) {

  /** 대표를 고르는 우선순위 — 앞쪽이 센 상태. */
  private static final List<String> PRIORITY = List.of("OPENED", "MERGED", "CLOSED");

  /**
   * MR 상태들(MR 하나에 값 하나)에서 대표를 고른다. 알려진 상태가 하나도 없으면(빈 목록·null 상태뿐) null — 응답에서 두 필드를 생략한다. 순수 함수라 DB
   * 없이 검증한다.
   */
  public static MrSummary of(List<String> states) {
    for (String candidate : PRIORITY) {
      if (states.contains(candidate)) {
        return new MrSummary(candidate, states.size() - 1);
      }
    }
    return null;
  }
}
