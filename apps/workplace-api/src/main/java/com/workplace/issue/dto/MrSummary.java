package com.workplace.issue.dto;

import java.util.List;

/**
 * 이슈의 MR 대표 상태와 나머지 MR 수(WP-2342) — 목록 응답의 mrState·mrExtra.
 *
 * <p>DevLinkSyncService 는 MR state 를 OPENED·MERGED·CLOSED 세 값만 저장한다 — 그 밖의 값(알 수 없는 상태)이 오면 대표값이 없는
 * 것으로 본다. 열은 「—」, 필터는 NONE 에 든다 — 판정이 어긋나지 않게 필터 쪽({@code IssueDevLinkConditions})도 {@link
 * #PRIORITY} 에 든 상태의 MR 만 MR 로 센다(WP-2342 리뷰 후속).
 *
 * @param state 대표 상태 — OPENED > MERGED > CLOSED
 * @param extra 대표 말고 연결된 MR 수(전체 − 1)
 */
public record MrSummary(String state, int extra) {

  /** 대표를 고르는 우선순위 — 앞쪽이 센 상태. 「알려진 MR 상태」의 정의이기도 하다(필터 NONE 이 같은 집합을 쓴다). */
  public static final List<String> PRIORITY = List.of("OPENED", "MERGED", "CLOSED");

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
