// Gen:iA 로그인 만료 배지 판정(WP-2175) — 「만료 n일 전」(warning) / 「로그인 만료」(destructive) /
// 배지 없음 세 갈래를 정하는 순수 함수. 렌더 중 시계를 직접 읽지 않도록 nowMs 를 인자로 받는다(WP-2174 회귀 교훈).
// 7일 경계는 서버 알림 스케줄러(AssistantLoginExpiryNoticeService.noticeDue)와 같은 기준이어야 한다 —
// 알림을 받았는데 배지가 안 보이거나 그 반대가 되지 않게, 만료 7일 전 정각은 daysLeft 7(7일 안)으로 잡는다.
import { parseUtcDate } from './formatters'

/** 배지 판정 결과 — kind 는 세 갈래, 일수는 7일 안일 때만 있고 그 밖은 null, label 은 배지에 그대로 붙일 문구. */
export type LoginExpiryBadge = {
  kind: 'none' | 'upcoming' | 'expired'
  daysLeft: number | null
  label: string
}

/** 배지 없음 — 7일을 넘겼거나 만료 시각이 없거나 읽을 수 없을 때(값 없는 공통 결과). */
const NO_BADGE: LoginExpiryBadge = { kind: 'none', daysLeft: null, label: '' }

/** 하루를 밀리초로 — 남은 시간을 나눠 일수를 셀 때 쓴다. */
const DAY_MS = 86_400_000

/**
 * 7일 전 알림 창 — 만료까지 7일 안(정각 포함)이면 upcoming. 서버 알림 스케줄러
 * (AssistantLoginExpiryNoticeService)도 같은 7일을 쓰므로, 값이 어긋나면 알림과 배지가 갈린다.
 */
const EXPIRING_DAYS = 7

/**
 * 로그인 만료 배지 — `loginExpiresAt`(ISO) 을 기준 시각 `nowMs` 와 비교해 세 갈래로 가른다.
 * - 지났다(시각 같거나 과거) → `expired` 「로그인 만료」 — 서버 noticeDue 의 `now >= expires` 와 같은 기준.
 * - 아직 안 지났고 7일 안(정각 포함) → `upcoming` 「만료 n일 전」 — 일수는 `Math.ceil` 이라 7일 정각 = 7,
 *   7일 + 1초 = 8 → `none`(알림과 같은 경계).
 * - 7일을 넘겼거나, 값 없음·파싱 실패 → `none`(파싱 실패는 지나지 않은 것으로 — `isUtcDatePast` 와 같은 규칙).
 * 「로그인 만료 예정 <날짜>」 문구는 이 함수가 만들지 않는다 — 호출부(컴포넌트)가 날짜와 함께 그려 넣는다.
 */
export function loginExpiryBadge(
  loginExpiresAt: string | null | undefined,
  nowMs: number,
): LoginExpiryBadge {
  if (!loginExpiresAt) return NO_BADGE
  const expiresMs = parseUtcDate(loginExpiresAt).getTime()
  if (Number.isNaN(expiresMs)) return NO_BADGE
  const diffMs = expiresMs - nowMs
  if (diffMs <= 0) return { kind: 'expired', daysLeft: 0, label: '로그인 만료' }
  const daysLeft = Math.ceil(diffMs / DAY_MS)
  if (daysLeft > EXPIRING_DAYS) return NO_BADGE
  return { kind: 'upcoming', daysLeft, label: `만료 ${daysLeft}일 전` }
}
