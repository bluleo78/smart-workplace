// Gen:iA 로그인 만료 배지 판정(WP-2175) — 「만료 n일 전」 / 「로그인 만료」 / 배지 없음 세 갈래를 정한다.
// 7일 경계는 서버 알림 스케줄러(AssistantLoginExpiryNoticeService.noticeDue)와 반드시 같은 기준이어야 한다
// (사용자가 알림을 받았는데 배지가 안 보이거나 그 반대가 되면 안 된다 — 계획 Review Focus 1).
// nowMs 를 인자로 받아 렌더 중 시계에 기대지 않는다(WP-2174 회귀 교훈).
import { describe, expect, it } from 'vitest'

import { loginExpiryBadge } from './assistantLoginExpiry'

const NOW = Date.parse('2026-06-15T12:00:00+09:00')
const DAY_MS = 86_400_000
const at = (offsetMs: number) => new Date(NOW + offsetMs).toISOString()

describe('loginExpiryBadge', () => {
  it('만료_7일_안은_warning_배지와_일수를_준다', () => {
    expect(loginExpiryBadge(at(6 * DAY_MS), NOW)).toEqual({
      kind: 'upcoming',
      daysLeft: 6,
      label: '만료 6일 전',
    })
  })

  it('7일_정각을_잡는다', () => {
    // 만료 7일 전 정각 — 알림(noticeDue)과 같은 쪽(7일 안)에 있어야 한다.
    expect(loginExpiryBadge(at(7 * DAY_MS), NOW)).toEqual({
      kind: 'upcoming',
      daysLeft: 7,
      label: '만료 7일 전',
    })
    // 7일 + 1초는 이미 7일을 넘겼다 → 배지 없음(알림과 같은 기준).
    expect(loginExpiryBadge(at(7 * DAY_MS + 1_000), NOW).kind).toBe('none')
  })

  it('만료_됐으면_expired_배지를_준다', () => {
    expect(loginExpiryBadge(at(-1_000), NOW)).toEqual({
      kind: 'expired',
      daysLeft: 0,
      label: '로그인 만료',
    })
  })

  it('7일_넘었으면_배지가_없다', () => {
    expect(loginExpiryBadge(at(8 * DAY_MS), NOW)).toEqual({ kind: 'none', daysLeft: null, label: '' })
  })

  it('날짜가_없거나_잘_못된_값이면_배지가_없다', () => {
    // 파싱 실패는 지나지 않은 것으로 — isUtcDatePast 와 같은 규칙(예정 문구를 그대로 두기 때문).
    const none = { kind: 'none', daysLeft: null, label: '' }
    expect(loginExpiryBadge(null, NOW)).toEqual(none)
    expect(loginExpiryBadge(undefined, NOW)).toEqual(none)
    expect(loginExpiryBadge('not-a-date', NOW)).toEqual(none)
  })
})
