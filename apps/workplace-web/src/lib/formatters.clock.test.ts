import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { formatCellValue, formatClockTime, formatLocalClockTime24, formatLocalDayClock24, localDayRelative, localParts } from './formatters'

/** describe 안에서 타임존(TZ)을 잠시 바꾸고 그 describe 가 끝나면 되돌린다 — 기기 시간대·DST 전제 검증용(기본 TZ=Asia/Seoul 고정). */
function useTz(tz: string) {
  const originalTz = process.env.TZ
  beforeEach(() => { process.env.TZ = tz })
  afterEach(() => {
    if (originalTz === undefined) delete process.env.TZ
    else process.env.TZ = originalTz
  })
}

describe('formatClockTime', () => {
  it('null/undefined → "-"', () => {
    expect(formatClockTime(null)).toBe('-')
    expect(formatClockTime(undefined)).toBe('-')
  })
  it('기본 TZ=KST 아래서 시:분 형태(오전/오후)로 포맷', () => {
    // 2026-06-06T06:24:00Z = KST 15:24
    expect(formatClockTime('2026-06-06T06:24:00Z')).toBe('오후 3:24')
  })
  it('타임존 미표기 문자열은 UTC 로 간주', () => {
    // 00:05 UTC = KST 09:05
    expect(formatClockTime('2026-06-06T00:05:00')).toBe('오전 9:05')
  })
  it('오전/오후는 ICU 로케일 데이터와 무관하게 한국어 — 자정은 오전 12시, 정오는 오후 12시(WP-1029)', () => {
    // Node 24(ICU 78)는 ko-KR 에도 「AM/PM」을 내므로 Intl 에 맡기면 여기서 깨진다.
    expect(formatClockTime('2026-06-05T15:00:00Z')).toBe('오전 12:00')
    expect(formatClockTime('2026-06-06T03:00:00Z')).toBe('오후 12:00')
    expect(formatClockTime('2026-06-06T14:59:00Z')).toBe('오후 11:59')
  })
})

describe('formatLocalClockTime24', () => {
  it('null/undefined → "-"', () => {
    expect(formatLocalClockTime24(null)).toBe('-')
    expect(formatLocalClockTime24(undefined)).toBe('-')
  })
  it('24시간 "HH:mm" — 오전/오후 접두어 없음', () => {
    // 13:00 UTC = KST 22:00 → "22:00", 오전/오후 문자 없음
    const pm = formatLocalClockTime24('2026-06-06T13:00:00Z')
    expect(pm).toBe('22:00')
    expect(pm).not.toMatch(/오전|오후/)
  })
  it('자정 이전 한 자리 시간도 2자리로 zero-pad', () => {
    // 00:05 UTC = KST 09:05 → "09:05"
    expect(formatLocalClockTime24('2026-06-06T00:05:00')).toBe('09:05')
  })
  it('기기(UTC) 시각이다 — KST 고정이면 13:00 이 아니라 22:00 이 나온다', () => {
    const originalTz = process.env.TZ
    process.env.TZ = 'UTC'
    try {
      expect(formatLocalClockTime24('2026-06-06T13:00:00Z')).toBe('13:00')
      expect(formatLocalClockTime24(null)).toBe('-')
      expect(formatLocalClockTime24('nope')).toBe('-')
    } finally {
      if (originalTz === undefined) delete process.env.TZ
      else process.env.TZ = originalTz
    }
  })
})

describe('formatCellValue', () => {
  it('TIMESTAMP 는 로컬 「2026. 7. 5. 오후 2:30」 — 오전/오후는 ICU 와 무관(WP-1029)', () => {
    expect(formatCellValue('2026-07-05T05:30:00Z', 'TIMESTAMP')).toBe('2026. 7. 5. 오후 2:30')
    expect(formatCellValue('2026-07-04T15:05:00Z')).toBe('2026. 7. 5. 오전 12:05')
  })
})

// WP-2709 — vitest 의 TZ=Asia/Seoul 아래서는 로컬 == KST 라서 기존 케이스로는 기기 시간대를 못 증명한다.
// 기기 시간대가 KST 가 아닐 때도 기기 값이 나와야 한다(WP-2574).
describe('기기 시간대로 표시한다(WP-2709)', () => {
  useTz('UTC')

  it('formatClockTime 는 KST 가 아니라 기기(UTC) 시각에 오전/오후를 붙인다', () => {
    expect(new Date('2026-06-06T13:00:00Z').getHours()).toBe(13) // 전제: 로컬이 실제로 UTC
    expect(formatClockTime('2026-06-06T13:00:00Z')).toBe('오후 1:00') // KST 로면 22:00
    expect(formatClockTime('2026-06-05T15:00:00Z')).toBe('오후 3:00')
  })

  it('오전/오후는 ICU 와 무관하게 한국어다(WP-1029) — 자정은 오전 12시, 정오는 오후 12시', () => {
    expect(formatClockTime('2026-06-06T00:00:00Z')).toBe('오전 12:00') // UTC 자정(16:00Z 는 자정이 아니라 16시다)
    expect(formatClockTime('2026-06-06T12:00:00Z')).toBe('오후 12:00')
  })

  it('읽지 못하는 시각은 "-"(WP-2046)', () => {
    expect(formatClockTime('not-a-date')).toBe('-')
  })
})

// R3 — 어제 판정은 로컬 자정 산술이어야 한다. 2026-03-08 은 미국 동부 DST 전환일이라 그 하루가 23시간이고,
// now(03-09 00:30) 에서 24시간을 빼면 03-07 23:30 으로 두 날을 건너뛴다 — 그때 「어제」 가 사라진다.
describe('localDayRelative — DST 가 있는 시간대', () => {
  useTz('America/New_York')

  it('어제는 24시간 빼기가 아니라 로컬 자정 하루 앞 날이다', () => {
    // TZ 전제 — America/New_York(EDT, UTC-4) 이 실제로 적용됐는지 먼저 확인한다(공전 방지).
    expect(new Date(2026, 2, 9, 0, 30).getTimezoneOffset()).toBe(240)
    const now = new Date(2026, 2, 9, 0, 30)      // 로컬 2026-03-09 00:30
    const yesterday = new Date(2026, 2, 8, 12, 0) // 로컬 2026-03-08 12:00 (23시간 하루의 한가운데)
    expect(localDayRelative(localParts(yesterday), now)).toBe('yesterday')
    expect(localDayRelative(localParts(now), now)).toBe('today')
    expect(localDayRelative(localParts(new Date(2026, 2, 7, 23, 59)), now)).toBeNull()
  })
})

// WP-2797 — 「내일」 판정은 로컬 자정 산술이어야 한다. 2026-03-08 은 미국 동부 DST 전환일이라 그 하루가 23시간이고,
// 03-07 23:30 에서 03-08 23:30 은 24시간이 아니라 23시간 뒤다 — 그때도 날짜가 맞으면 「내일」이 나와야 한다.
describe('formatLocalDayClock24 — DST 가 있는 시간대', () => {
  useTz('America/New_York')

  it('전환일 다음 날은 24시간이 아니라 23시간 뒤여도 「내일 HH:mm」이다', () => {
    // TZ 전제 — America/New_York 이 실제로 적용됐는지(전환 전 EST 300분, 전환 후 EDT 240분) 먼저 확인한다(공전 방지).
    const now = new Date(2026, 2, 7, 23, 30) // 로컬 2026-03-07 23:30 (EST)
    expect(now.getTimezoneOffset()).toBe(300)
    const tomorrow = new Date(2026, 2, 8, 23, 30) // 로컬 2026-03-08 23:30 (EDT, 23시간 하루의 끝)
    expect(tomorrow.getTimezoneOffset()).toBe(240)
    expect(tomorrow.getTime() - now.getTime()).toBe(23 * 3_600_000) // 전제: 하루가 24시간이 아니다
    expect(formatLocalDayClock24(tomorrow.toISOString(), now)).toBe('내일 23:30')
  })
})

describe('formatLocalDayClock24 — 오늘은 시각만, 아니면 날짜까지(WP-2797)', () => {
  const now = new Date(2026, 11, 13, 20, 0) // 2026-12-13 20:00 (로컬)
  it('null/undefined/무효 → "-"', () => {
    expect(formatLocalDayClock24(null, now)).toBe('-')
    expect(formatLocalDayClock24(undefined, now)).toBe('-')
    expect(formatLocalDayClock24('nope', now)).toBe('-')
  })
  it('오늘 → 시각만', () => {
    expect(formatLocalDayClock24('2026-12-13T00:30:00+09:00', now)).toBe('00:30')
  })
  it('내일 → 「내일 HH:mm」', () => {
    expect(formatLocalDayClock24('2026-12-14T00:30:00+09:00', now)).toBe('내일 00:30')
  })
  it('올해의 다른 날 → 「M/d(요일) HH:mm」', () => {
    expect(formatLocalDayClock24('2026-12-15T09:00:00+09:00', now)).toBe('12/15(화) 09:00')
  })
  it('다른 해 → 「yyyy/M/d(요일) HH:mm」', () => {
    expect(formatLocalDayClock24('2027-01-05T09:00:00+09:00', now)).toBe('2027/1/5(화) 09:00')
  })
})
