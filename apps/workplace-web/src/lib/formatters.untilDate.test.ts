import { describe, expect, it } from 'vitest'

import { formatUntilDate } from './formatters'

// 필독·상단 고정의 끝 날짜 표시(WP-3167).
describe('formatUntilDate', () => {
  const now = new Date('2026-12-22T03:00:00Z')
  it('올해는 월-일, 해가 다르면 연도까지', () => {
    expect(formatUntilDate('2026-12-31', now)).toBe('~12-31')
    expect(formatUntilDate('2027-01-16', now)).toBe('~2027-01-16')
  })
  it('값이 없거나 날짜가 아니면 빈 문자열', () => {
    expect(formatUntilDate(null, now)).toBe('')
    expect(formatUntilDate('내일', now)).toBe('')
  })
})
