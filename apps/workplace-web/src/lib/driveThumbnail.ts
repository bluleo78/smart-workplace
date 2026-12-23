// 곧 만들어질 썸네일을 다시 물을 간격(WP-3262) — 서버가 준 간격으로 시작해, 오래 걸리면 띄엄띄엄 묻는다.

/** 같은 간격으로 묻는 횟수 — 이만큼 물어도 안 되면 간격을 두 배로 늘린다. */
const ASKS_PER_STEP = 4
/** 가장 긴 간격. 생성에 실패한 썸네일은 서버가 10분 뒤에야 다시 만들므로 그 안에서 두 번은 묻는다. */
const MAX_INTERVAL_MS = 5 * 60_000

/** 다음 조회까지의 간격. retryAfterMs 가 없으면(만들어졌거나 만들 것이 없으면) 묻지 않는다. asked 는 지금까지 답을 받은 횟수(1부터). */
export function thumbnailRefetchInterval(retryAfterMs: number | null | undefined, asked: number): number | false {
  if (!retryAfterMs) return false
  return Math.min(retryAfterMs * 2 ** Math.floor((asked - 1) / ASKS_PER_STEP), MAX_INTERVAL_MS)
}
