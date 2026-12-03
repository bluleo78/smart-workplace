package com.workplace.issue.dto;

/**
 * 상세 「시간」 절의 「하위 포함」 합계(WP-2307) — 이 이슈 자신 + 조회자가 읽을 수 있는 하위 1단계(완료·취소 포함)의 예상·쓴·남은 합. 조회 때 계산하고
 * 저장하지 않는다. 읽을 수 있는 하위가 없으면 상세 응답에 싣지 않는다(null).
 *
 * @param estimateMinutes 예상 합(분) — 예상이 있는 이슈만 더한다. 모두 없으면 null
 * @param spentMinutes 쓴 시간 합(분) — 작업 기록 합. 기록이 없으면 0
 * @param remainingMinutes 남은 합(분) — 이슈마다 표시값(저장 남은 ?? max(예상 − 쓴, 0))을 더한다. 값 있는 이슈가 없으면 null
 * @param childCount 합계에 든 하위 수 — 조회자가 읽을 수 있는 하위만 센다(못 읽는 하위는 수도 드러내지 않는다)
 */
public record IssueTimeRollup(
    Integer estimateMinutes, int spentMinutes, Integer remainingMinutes, int childCount) {}
