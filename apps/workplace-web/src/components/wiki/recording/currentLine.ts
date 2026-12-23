// 녹음 전문의 지금 줄 고르기(WP-3232) — 재생 위치마다 불리므로 긴 전문을 처음부터 훑지 않는다.
import type { Utterance } from '@/types/wikiRecording'

/** 지금 자리(cur)가 이 줄 안인가 — endMs 가 시작보다 크지 않은 줄은 시작이 같을 때만. */
function isInLine(u: Utterance, cur: number): boolean {
  return u.endMs > u.startMs ? cur >= u.startMs && cur < u.endMs : cur === u.startMs
}

/**
 * 지금 자리의 줄 — 줄이 startMs 순이라 이진 탐색으로 「시작이 cur 이하인 마지막 줄」을 찾는다.
 * 시작이 같은 줄이 여럿이면(겹쳐 말함·길이 0 인 줄) 그중 cur 를 품은 첫 줄을 고른다 — 먼저 끝난 줄에 가려 뒷줄 강조가 사라지지 않게.
 */
export function findCurrentLine(lines: readonly Utterance[], cur: number | null): Utterance | undefined {
  if (cur == null) return undefined
  let lo = 0
  let hi = lines.length - 1
  let last = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (lines[mid].startMs <= cur) {
      last = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  if (last < 0) return undefined
  let first = last
  while (first > 0 && lines[first - 1].startMs === lines[last].startMs) first--
  return lines.slice(first, last + 1).find((u) => isInLine(u, cur))
}

/**
 * 가리킨 자리(근거 링크의 t)의 줄(WP-3234). 링크의 시각은 줄 시작을 초로 내림한 값이라, 그 1초 안([ms, ms+1000))에서 시작하는 첫 줄을 먼저 고른다.
 * 없으면 지금 줄(findCurrentLine), 빈틈이면 바로 앞 줄. hasMore(뒤쪽이 더 있음)이고 받은 줄이 아직 그 1초를 지나지 않았으면 needMore —
 * 이때는 빈틈의 앞 줄을 넘겨짚지 않는다.
 */
export function findFocusLine(lines: readonly Utterance[], ms: number, hasMore: boolean): { line: Utterance | undefined; needMore: boolean } {
  // 시작이 ms 이상인 첫 줄 — 줄이 startMs 순이라 이진 탐색.
  let lo = 0
  let hi = lines.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (lines[mid].startMs < ms) lo = mid + 1
    else hi = mid
  }
  const next = lines.at(lo)
  if (next && next.startMs < ms + 1000) return { line: next, needMore: false }
  const needMore = hasMore && next == null
  return { line: findCurrentLine(lines, ms) ?? (needMore ? undefined : lines[lo - 1]), needMore }
}
