// 녹음 전문의 지금 줄 고르기(WP-3232) — 재생 위치마다 불리므로 긴 전문을 처음부터 훑지 않는다.
import type { Utterance } from '@/types/wikiRecording'

/** 전문에서 가리킨 자리. heard 는 실제로 듣던 자리(그대로의 밀리초)면 true, 근거 링크처럼 줄 시작을 초로 내림한 시각이면 false 다. */
export interface FocusPosition {
  ms: number
  heard: boolean
}

/** 근거 링크의 시각은 줄 시작을 초로 내림한 값이다 — 줄은 그 시각부터 이만큼 안에서 시작한다. */
const FLOORED_MS = 1000

/**
 * target 을 지정해 튼 소리가 positionMs 에서 지워졌을 때 전문에서 가리킬 자리(WP-3369). 듣던 자리를 가리키되, 지정한 자리의 1초 안이면
 * 아직 가리킨 줄에 닿지 않았을 수 있어 지정한 자리를 그대로 쓴다.
 */
export function focusAfterListening(target: number, positionMs: number): FocusPosition {
  // 초 → 밀리초 계산의 소수 오차를 없앤다 — 움직이지 않은 자리가 지정한 자리보다 앞선 것으로 보이지 않게.
  const ms = Math.round(positionMs)
  return ms >= target && ms < target + FLOORED_MS ? { ms: target, heard: false } : { ms, heard: true }
}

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
 * 듣던 자리(heard)는 내림한 값이 아니라 그 1초를 보지 않는다 — 듣던 줄 대신 곧 시작할 다음 줄을 고르지 않게(WP-3369).
 * 없으면 지금 줄(findCurrentLine), 빈틈이면 바로 앞 줄. hasMore(뒤쪽이 더 있음)이고 받은 줄이 아직 그 1초를 지나지 않았으면 needMore —
 * 이때는 빈틈의 앞 줄을 넘겨짚지 않는다.
 */
export function findFocusLine(lines: readonly Utterance[], { ms, heard }: FocusPosition, hasMore: boolean): { line: Utterance | undefined; needMore: boolean } {
  // 시작이 ms 이상인 첫 줄 — 줄이 startMs 순이라 이진 탐색.
  let lo = 0
  let hi = lines.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (lines[mid].startMs < ms) lo = mid + 1
    else hi = mid
  }
  const next = lines.at(lo)
  if (!heard && next && next.startMs < ms + FLOORED_MS) return { line: next, needMore: false }
  const needMore = hasMore && next == null
  return { line: findCurrentLine(lines, ms) ?? (needMore ? undefined : lines[lo - 1]), needMore }
}
