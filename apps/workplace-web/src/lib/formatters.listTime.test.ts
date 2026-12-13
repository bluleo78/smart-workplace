import { afterEach, describe, expect, it } from 'vitest'

import { formatListTime } from './formatters'

// 기준 시각: 2026-10-01 15:00 — vitest 설정이 TZ=Asia/Seoul 을 강제하므로 아래 기대값은 그 기기 시간(KST) 기준이다(WP-2787).
const NOW = new Date('2026-10-01T06:00:00Z')

describe('formatListTime', () => {
  it('오늘이면 오전/오후 시각', () => {
    expect(formatListTime('2026-10-01T04:05:00Z', NOW)).toBe('오후 1:05') // 13:05 KST
    expect(formatListTime('2026-09-30T15:00:00Z', NOW)).toBe('오전 12:00') // 10-01 00:00 KST(자정 직후 = 오늘)
  })
  it('어제면 "어제" — 자정 직전 포함', () => {
    expect(formatListTime('2026-09-30T14:59:00Z', NOW)).toBe('어제') // 09-30 23:59 KST
    expect(formatListTime('2026-09-29T15:00:00Z', NOW)).toBe('어제') // 09-30 00:00 KST
  })
  it('올해 그 이전이면 "M월 D일"', () => {
    expect(formatListTime('2026-09-28T03:00:00Z', NOW)).toBe('9월 28일')
    expect(formatListTime('2026-01-01T00:00:00Z', NOW)).toBe('1월 1일')
  })
  it('작년 이전이면 "YYYY. M. D."', () => {
    expect(formatListTime('2025-12-31T05:00:00Z', NOW)).toBe('2025. 12. 31.')
    expect(formatListTime('2025-12-03T05:00:00Z', NOW)).toBe('2025. 12. 3.')
  })
  it('무효 입력이면 빈 문자열', () => {
    expect(formatListTime('', NOW)).toBe('')
  })
})

// WP-2787 — vitest 기본 TZ=Asia/Seoul 아래서는 기기 == KST 라서 기기 시간 전환을 못 잡는다.
describe('formatListTime — 기기 시간(TZ 전치)', () => {
  const originalTz = process.env.TZ
  afterEach(() => {
    if (originalTz === undefined) delete process.env.TZ
    else process.env.TZ = originalTz
  })

  it('TZ=UTC — 목록 시각이 KST 가 아니라 기기 시각이다', () => {
    process.env.TZ = 'UTC'
    const now = new Date('2026-10-01T06:00:00Z') // UTC 10-01 06:00
    expect(formatListTime('2026-10-01T04:05:00Z', now)).toBe('오전 4:05') // KST 였으면 「오후 1:05」
    expect(formatListTime('2026-09-30T23:30:00Z', now)).toBe('어제') // UTC 09-30 = 기기 날짜의 어제
  })

  it('TZ=America/New_York — 어제 판정이 24시간 감산이 아니라 로컬 자정 기준이다(DST 전환)', () => {
    // DST 전환(2026-03-08 02:00 EST → 03:00 EDT) 뒤 — 24시간 감산이면 어제가 03-07 로 어긋난다.
    process.env.TZ = 'America/New_York'
    const now = new Date('2026-03-09T04:30Z') // EDT(UTC-4) 03-09 00:30
    expect(formatListTime('2026-03-08T06:00:00Z', now)).toBe('어제') // EST(UTC-5) 03-08 01:00 — 24시간 감산은 「3월 8일」
    expect(formatListTime('2026-03-09T05:00:00Z', now)).toBe('오전 1:00') // EDT 03-09 01:00 = 오늘
  })

  it('TZ=UTC — 연도 경계도 기기 날짜 기준이다', () => {
    process.env.TZ = 'UTC'
    const now = new Date('2026-01-03T02:00:00Z') // UTC 2026-01-03 02:00 (어제는 01-02)
    // KST 판정이면 12-31 23:00Z → 01-01 08:00 KST 라 「2026. 1. 1.」 이 된다.
    expect(formatListTime('2025-12-31T23:00:00Z', now)).toBe('2025. 12. 31.')
  })

  it('TZ=UTC — 연도를 넘는 어제 판정도 로컬 자정 기준이다', () => {
    process.env.TZ = 'UTC'
    const now = new Date('2026-01-01T10:00:00Z') // UTC 2026-01-01 10:00
    // 로컬 자정 산술이면 어제 = new Date(2026, 0, -1) = 2025-12-31 → 「어제」.
    // KST 판정이면 at 는 01-01 05:00 KST 라 「오전 5:00」 이 된다.
    expect(formatListTime('2025-12-31T20:00:00Z', now)).toBe('어제')
  })
})
