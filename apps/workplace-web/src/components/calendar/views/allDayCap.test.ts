// capAllDay 순수 함수 테스트(WP-2669) — 종일 칸 최대 3줄 계산.
import { describe, expect, it } from 'vitest'

import { capAllDay } from './allDayCap'

describe('capAllDay', () => {
  it.each([
    [3, 0, { shownEvents: 3, shownDues: 0, overflow: 0 }],
    [0, 3, { shownEvents: 0, shownDues: 3, overflow: 0 }],
    [4, 0, { shownEvents: 2, shownDues: 0, overflow: 2 }],
    [20, 0, { shownEvents: 2, shownDues: 0, overflow: 18 }],
    [2, 3, { shownEvents: 2, shownDues: 0, overflow: 3 }],
    [1, 3, { shownEvents: 1, shownDues: 1, overflow: 2 }],
    [0, 5, { shownEvents: 0, shownDues: 2, overflow: 3 }],
  ])('일정 %i · 마감 %i', (events, dues, expected) => {
    expect(capAllDay(events, dues)).toEqual(expected)
  })
})
