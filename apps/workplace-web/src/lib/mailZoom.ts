/**
 * 메일 본문 확대·축소 계산(WP-2276) — 80~200%, 10% 단위, 기본 100.
 * 비율은 정수 pct 로만 다룬다. 0.1 씩 더하면 부동소수 오차가 쌓이므로 배율(zoomFactor)은 마지막에 한 번만 나눈다.
 */

/** 가장 작은 비율(%). */
export const MAIL_ZOOM_MIN = 80
/** 가장 큰 비율(%). */
export const MAIL_ZOOM_MAX = 200
/** 한 번에 바뀌는 크기(%). */
export const MAIL_ZOOM_STEP = 10
/** 기본(원래 크기) 비율(%). */
export const MAIL_ZOOM_DEFAULT = 100

/** 한 단계 키운다 — 최대에서 고정. */
export function zoomIn(pct: number): number {
  return Math.min(MAIL_ZOOM_MAX, pct + MAIL_ZOOM_STEP)
}

/** 한 단계 줄인다 — 최소에서 고정. */
export function zoomOut(pct: number): number {
  return Math.max(MAIL_ZOOM_MIN, pct - MAIL_ZOOM_STEP)
}

/** 더 키울 수 있나(단추 활성 판정). */
export function canZoomIn(pct: number): boolean {
  return pct < MAIL_ZOOM_MAX
}

/** 더 줄일 수 있나(단추 활성 판정). */
export function canZoomOut(pct: number): boolean {
  return pct > MAIL_ZOOM_MIN
}

/** 확대 막대를 열 때 초점을 받을 단추 — 확대(+)·축소(−). */
export type ZoomBarFocusTarget = 'in' | 'out'

/**
 * 확대 막대를 열 때 초점을 받을 단추를 고른다 — 켜진 단추여야 초점이 body 로 떨어지지 않는다.
 * + 가 켜져 있으면 +, 최대(200%)라 꺼졌으면 −(MIN < MAX 라 둘이 함께 꺼지는 일은 없다).
 */
export function zoomBarFocusTarget(pct: number): ZoomBarFocusTarget {
  return canZoomIn(pct) ? 'in' : 'out'
}

/** CSS zoom 에 넣을 배율 — 120 → 1.2. */
export function zoomFactor(pct: number): number {
  return pct / 100
}
