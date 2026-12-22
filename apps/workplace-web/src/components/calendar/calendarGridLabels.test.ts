// WP-3176: 두 달력 grid 의 접근 이름 순수 함수 테스트.
import { describe, expect, it } from 'vitest'

import { miniCalendarGridLabel, monthViewGridLabel } from './calendarGridLabels'

describe('캘린더 grid 이름', () => {
  it('미니 달력 이름은 표시 달을 따른다(달을 넘기면 바뀐다)', () => {
    expect(miniCalendarGridLabel(new Date(2026, 11, 15))).toBe('미니 달력 2026년 12월')
    expect(miniCalendarGridLabel(new Date(2027, 0, 1))).toBe('미니 달력 2027년 1월')
  })

  it('월 뷰 이름은 미니 달력 이름과 다르다', () => {
    expect(monthViewGridLabel(new Date(2026, 11, 15))).toBe('월 달력 2026년 12월')
    expect(monthViewGridLabel(new Date(2026, 11, 15))).not.toBe(miniCalendarGridLabel(new Date(2026, 11, 15)))
  })
})
