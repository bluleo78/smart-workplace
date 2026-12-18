// 주·작업주·일 보기 종일 칸의 줄 수 상한 계산(WP-2669).

/** 종일 칸의 최대 줄 수 — 「+N」 줄을 포함한다(넘치면 칩 2개 + 「+N」 한 줄). */
export const ALL_DAY_MAX_ROWS = 3

/**
 * 한 날 종일 칸에 그릴 일정·마감 이슈 개수를 정한다.
 * 합계가 상한(maxRows) 이하면 전부, 넘으면 「+N」 줄 자리를 남기려 앞 (상한-1)개만 그린다(일정 먼저, 마감 이슈 다음).
 * 막대가 위 줄을 차지한 칸은 남은 줄 수를 maxRows 로 넘긴다.
 * 종일 줄이 시간 그리드를 밀어내지 않게 하려는 고정 높이 규칙이다.
 */
export function capAllDay(
  events: number,
  dues: number,
  maxRows: number = ALL_DAY_MAX_ROWS,
): { shownEvents: number; shownDues: number; overflow: number } {
  const total = events + dues
  if (total <= maxRows) return { shownEvents: events, shownDues: dues, overflow: 0 }
  // 상한이 0 이하(막대가 칸을 다 채움)면 아무것도 못 그리고 전부 「+N」 로 돌린다.
  const shown = Math.max(maxRows - 1, 0)
  const shownEvents = Math.min(events, shown)
  const shownDues = Math.min(dues, shown - shownEvents)
  return { shownEvents, shownDues, overflow: total - shown }
}
