import { describe, expect, it } from 'vitest'

import { type GridSortOrder, nullsLastSort, shownDuration, shownStart } from './timelineGridSort'

// SVAR gantt-store sortBy 와 같게 — 열 sort 함수 결과를 내림차순이면 부호를 뒤집어 정렬한다.
function svarSort<T>(rows: T[], cmp: (a: unknown, b: unknown) => number, order: GridSortOrder): T[] {
  return [...rows].sort((a, b) => (order === 'asc' ? cmp(a, b) : -cmp(a, b)))
}

const d = (s: string) => new Date(`${s}T00:00:00`)
const rows = [
  { id: 'undated-1', start: d('2026-07-01'), duration: 1, undated: true },
  { id: 2, start: d('2026-07-05'), duration: 3 },
  { id: 'g-nobar', start: d('2026-07-01'), duration: 1, nobar: true },
  { id: 3, start: d('2026-07-02'), duration: 5 },
  { id: 'undated-4', start: d('2026-07-01'), duration: 1, undated: true, undatedStart: '2026-07-03' },
]
const ids = (list: { id: unknown }[]) => list.map((r) => r.id)

describe('timelineGridSort — 미정 행은 정렬 방향과 상관없이 뒤로', () => {
  for (const order of ['asc', 'desc'] as const) {
    it(`시작일 ${order} — placeholder 날짜가 아니라 보이는 값으로 비교하고 「미정」은 뒤에 입력 순서대로`, () => {
      const sorted = ids(svarSort(rows, nullsLastSort(shownStart, () => order), order))
      // 시작일만 있는 미정 하위(undated-4, 7/3)는 그 날짜로 섞이고, 날짜가 없는 두 행은 뒤에 원래 순서로
      expect(sorted).toEqual(order === 'asc' ? [3, 'undated-4', 2, 'undated-1', 'g-nobar'] : [2, 'undated-4', 3, 'undated-1', 'g-nobar'])
    })

    it(`기간 ${order} — 기간이 빈 미정 행은 뒤로`, () => {
      const sorted = ids(svarSort(rows, nullsLastSort(shownDuration, () => order), order))
      expect(sorted).toEqual(order === 'asc' ? [2, 3, 'undated-1', 'g-nobar', 'undated-4'] : [3, 2, 'undated-1', 'g-nobar', 'undated-4'])
    })
  }
})
