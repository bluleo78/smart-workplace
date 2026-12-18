/**
 * 타임라인 왼쪽 목록(SVAR 그리드) 정렬 비교 함수(WP-3027 리뷰 후속).
 *
 * 미정 하위(undated)·막대 없는 에픽 요약(nobar) 행은 SVAR 가 그리기 위해 placeholder 날짜를 갖는다.
 * SVAR 기본 정렬은 그 날짜로 비교해 미정 행이 날짜 있는 행 사이에 섞였다 — 화면에 보이는 값(「미정」·빈 칸)으로
 * 비교하고, 보이는 값이 없는 행은 오름·내림 어느 방향이든 늘 뒤로 보낸다(「날짜 없는 이슈는 마지막」, WP-1330).
 */
import { parseISO } from 'date-fns'

/** 정렬 방향 — SVAR sort-tasks 의 order 와 같다. */
export type GridSortOrder = 'asc' | 'desc'

/** 그리드 시작일/기간 컬럼에서 "미정" 으로 표기할 행 — 미정 하위(undated) 또는 막대 없는 에픽 요약(nobar). */
export const isUndatedRow = (row: unknown): boolean => {
  const r = row as { undated?: boolean; nobar?: boolean }
  return !!r.undated || !!r.nobar
}

/** 시작일 열에 보이는 값 — 미정 행은 시작일만 있는 하위(WP-484)의 그 날짜, 없으면 null(「미정」). */
export const shownStart = (row: unknown): number | null => {
  const r = row as { start?: Date | null; undatedStart?: string | null }
  if (isUndatedRow(row)) return r.undatedStart ? parseISO(r.undatedStart).getTime() : null
  return r.start ? r.start.getTime() : null
}

/** 기간 열에 보이는 값 — 미정 행은 빈 칸이라 null. */
export const shownDuration = (row: unknown): number | null => {
  if (isUndatedRow(row)) return null
  return (row as { duration?: number | null }).duration ?? null
}

/**
 * SVAR 열의 sort 함수를 만든다. SVAR 는 이 함수의 결과를 내림차순일 때 부호를 뒤집으므로(gantt-store sortBy),
 * 값이 없는 행을 늘 뒤로 보내려면 지금 방향을 알아야 한다 — getOrder 로 그 열의 지금 방향을 읽는다.
 * 같은 값끼리는 0 을 돌려 입력 순서(Array.prototype.sort 는 안정 정렬)를 둔다.
 */
export function nullsLastSort(valueOf: (row: unknown) => number | null, getOrder: () => GridSortOrder) {
  // SVAR 타입(TSortFunction)이 -1·0·1 만 받아 부호로 줄인다.
  return (a: unknown, b: unknown): -1 | 0 | 1 => {
    const va = valueOf(a)
    const vb = valueOf(b)
    if (va == null && vb == null) return 0
    // 값 없는 쪽을 뒤로 — 내림차순이면 SVAR 가 부호를 뒤집으니 미리 뒤집어 둔다.
    if (va == null || vb == null) return (va == null) === (getOrder() === 'asc') ? 1 : -1
    return Math.sign(va - vb) as -1 | 0 | 1
  }
}
