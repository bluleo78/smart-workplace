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
