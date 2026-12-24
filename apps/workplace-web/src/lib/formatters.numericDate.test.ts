// 연도 없는 MM-DD 표기(WP-3446) — 올해가 아니면 연도까지 붙인다.
import { describe, expect, test } from 'vitest'

import { formatNumericDateOmitThisYear } from './formatters'

describe('formatNumericDateOmitThisYear', () => {
  // 시간대와 무관하게 같은 로컬 날짜가 되도록 로컬 시각으로 만든다.
  const at = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h).toISOString()
  const now = new Date(2026, 11, 24, 12)

  test('올해는 MM-DD', () => {
    expect(formatNumericDateOmitThisYear(at(2026, 1, 1, 0), now)).toBe('01-01')
    expect(formatNumericDateOmitThisYear(at(2026, 12, 21), now)).toBe('12-21')
  })

  test('다른 해는 YYYY-MM-DD', () => {
    expect(formatNumericDateOmitThisYear(at(2025, 12, 31, 23), now)).toBe('2025-12-31')
    expect(formatNumericDateOmitThisYear(at(2027, 1, 1, 0), now)).toBe('2027-01-01')
  })

  test('빈 값·무효 입력은 빈 문자열', () => {
    expect(formatNumericDateOmitThisYear(null, now)).toBe('')
    expect(formatNumericDateOmitThisYear(undefined, now)).toBe('')
    expect(formatNumericDateOmitThisYear('nope', now)).toBe('')
  })
})
