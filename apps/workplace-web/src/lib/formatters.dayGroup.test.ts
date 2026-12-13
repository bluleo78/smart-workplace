import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { formatClockTime, formatDayGroupLabel } from './formatters'

// 기준 시각: 2026-10-15(목) 10:00 KST(= 01:00Z). vitest 기본 TZ=Asia/Seoul 이라 기기 날짜와 KST 가 같다(WP-2709).
const NOW = new Date('2026-10-15T01:00:00Z')

describe('formatDayGroupLabel', () => {
  it('오늘·어제 — 자정 경계는 기기 날짜(기본 TZ=KST)', () => {
    expect(formatDayGroupLabel('2026-10-14T15:00:00Z', NOW)).toBe('오늘') // 10-15 00:00 KST
    expect(formatDayGroupLabel('2026-10-14T14:59:00Z', NOW)).toBe('어제') // 10-14 23:59 KST
    expect(formatDayGroupLabel('2026-10-13T15:00:00Z', NOW)).toBe('어제') // 10-14 00:00 KST
  })
  it('올해 그 이전이면 "M월 D일 요일"', () => {
    expect(formatDayGroupLabel('2026-10-09T07:25:00Z', NOW)).toBe('10월 9일 금요일')
    expect(formatDayGroupLabel('2026-01-01T00:00:00Z', NOW)).toBe('1월 1일 목요일')
  })
  it('다른 해면 연도를 붙인다', () => {
    expect(formatDayGroupLabel('2025-10-09T03:00:00Z', NOW)).toBe('2025년 10월 9일 목요일')
  })
  it('무효 입력이면 빈 문자열', () => {
    expect(formatDayGroupLabel('', NOW)).toBe('')
  })
})

// WP-2709 — 기본 TZ=Asia/Seoul 아래서는 기기 날짜 == KST 라서 기준 차이를 못 잡는다.
// 기기 시간대가 KST 가 아닐 때 제목과 항목 시각이 같은 날을 가리켜야 한다(WP-833 류 모순 방지).
describe('formatDayGroupLabel — 기기 시간대가 KST 가 아닐 때(WP-2709)', () => {
  const originalTz = process.env.TZ
  beforeEach(() => {
    process.env.TZ = 'UTC'
  })
  afterEach(() => {
    if (originalTz === undefined) delete process.env.TZ
    else process.env.TZ = originalTz
  })

  it('묶음 제목이 기기(UTC) 날짜이고 항목 시각과 같은 날을 가리킨다', () => {
    const at = '2026-10-22T16:28:00Z' // UTC 10/22 16:28 · KST 10/23 01:28
    const label = formatDayGroupLabel(at, new Date('2026-10-25T12:00:00Z'))
    expect(label).toBe('10월 22일 목요일')
    // KST 로 그리면 「2026년 10월 23일 금요일」 아래 「오후 4:28」 이 놓여 다른 날을 가리킨다.
    expect(label).not.toContain('10월 23일')
    expect(formatClockTime(at)).toBe('오후 4:28')
  })

  it('오늘·어제 경계를 기기 자정으로 판정한다', () => {
    const now = new Date('2026-10-14T16:00:00Z') // UTC 10-14 16:00 · KST 10-15 01:00
    expect(formatDayGroupLabel('2026-10-14T10:00:00Z', now)).toBe('오늘') // KST 로는 10-14 19:00 → KST 기준이면 어제
    expect(formatDayGroupLabel('2026-10-13T10:00:00Z', now)).toBe('어제')
  })
})
