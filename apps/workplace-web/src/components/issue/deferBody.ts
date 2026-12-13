// 긴 본문의 마크다운 렌더를 첫 페인트 뒤로 늦추는 판정(WP-2803).
// 왜: 긴 본문의 마크다운 렌더가 첫 진입 한 덩어리 render 에 들어가 정지를 키운다 — 짧은 본문은 비용이 작아 지연 없이 바로 그린다.

/** 이 글자 수를 넘는 본문만 첫 페인트 뒤로 늦춘다. */
export const DEFER_BODY_MIN_CHARS = 2000

/** 본문이 길어 렌더를 늦출지 — null·undefined·빈 문자열은 늦추지 않는다. */
export function shouldDeferBody(body: string | null | undefined): boolean {
  return !!body && body.length > DEFER_BODY_MIN_CHARS
}

/** 스켈레톤 줄 수 — 본문 길이에 비례해 5줄에서 시작해 2000자마다 한 줄 늘고 6줄이 상한(첫 페인트 높이 흔들림을 줄인다). */
export function deferBodySkeletonLines(body: string | null | undefined): number {
  const extra = Math.floor(((body?.length ?? 0) - DEFER_BODY_MIN_CHARS) / DEFER_BODY_MIN_CHARS)
  return Math.min(6, 5 + Math.max(0, extra))
}
