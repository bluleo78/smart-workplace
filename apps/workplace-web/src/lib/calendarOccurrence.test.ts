import { describe, expect, it } from 'vitest'

import { isOtherOccurrence } from './calendarOccurrence'

// 열린 회차와 링크의 회차 비교(WP-2682) — 순간이 다를 때만 참.
describe('isOtherOccurrence', () => {
  it('순간이 다르면 참, 표기만 다르고 같은 순간이면 거짓', () => {
    expect(isOtherOccurrence('2026-11-25T01:00:00Z', '2026-12-02T01:00:00Z')).toBe(true)
    expect(isOtherOccurrence('2026-11-25T01:00Z', '2026-11-25T01:00:00Z')).toBe(false)
  })
  it('열린 쪽이 마스터(없음)·링크 없음·무효 날짜면 거짓', () => {
    expect(isOtherOccurrence(null, '2026-11-25T01:00:00Z')).toBe(false)
    expect(isOtherOccurrence(undefined, '2026-11-25T01:00:00Z')).toBe(false)
    expect(isOtherOccurrence('2026-11-25T01:00:00Z', null)).toBe(false)
    expect(isOtherOccurrence('2026-11-25T01:00:00Z', 'nope')).toBe(false)
  })
})
