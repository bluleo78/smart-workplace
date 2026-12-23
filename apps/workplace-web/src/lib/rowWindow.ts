// rowWindow — 이슈 목록 창 렌더링(WP-2241)의 범위 계산 순수 함수.
// 300건 전체선택처럼 모든 행이 한꺼번에 다시 그려지면 INP 가 길어지므로, 스크롤 영역에 보이는 행(+overscan)만
// 그리고 나머지는 높이만 차지하는 spacer 로 대신한다. 이 파일은 DOM 을 모르는 계산만 맡는다(훅: hooks/useRowWindow).

/** 이 건수를 초과할 때만 창 렌더링을 쓴다(호출 측이 `>` 로 비교) — 적은 목록은 전부 그리는 편이 단순하고 빠르다. */
export const ROW_WINDOW_THRESHOLD = 100

/** 보이는 구간 위아래로 더 그리는 여유(px) — 빠른 스크롤에서 빈 영역이 비치지 않게 한다. */
export const ROW_WINDOW_OVERSCAN_PX = 400

/** 창 범위 — [start, end) 행 인덱스. */
export interface RowWindowRange {
  start: number
  end: number
}

/** windowedSegments 의 조각 — 그릴 행 하나, 또는 생략한 연속 구간(from 포함, to 미포함)의 spacer. */
export type RowWindowSegment =
  | { kind: 'row'; index: number }
  | { kind: 'spacer'; from: number; to: number }

/**
 * 행 높이 배열의 누적 오프셋. 길이 n+1, [0]=0, [i+1]=[i]+heights[i].
 * i 번째 행은 offsets[i] 에서 offsets[i+1] 까지를 차지한다.
 */
export function prefixOffsets(heights: readonly number[]): number[] {
  const offsets = new Array<number>(heights.length + 1)
  offsets[0] = 0
  for (let i = 0; i < heights.length; i++) offsets[i + 1] = offsets[i] + heights[i]
  return offsets
}

/** offsets 에서 pred 가 처음 참이 되는 인덱스(이분 탐색, pred 는 단조 — 거짓…거짓,참…참). 없으면 hi. */
function firstIndex(lo: number, hi: number, pred: (i: number) => boolean): number {
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (pred(mid)) hi = mid
    else lo = mid + 1
  }
  return lo
}

/**
 * 보이는 구간 [scrollTop-overscan, scrollTop+viewport+overscan) 과 겹치는 행의 [start, end).
 * - 행 i 가 구간과 겹친다 = offsets[i+1] > 구간 시작 && offsets[i] < 구간 끝. 두 경계를 이분 탐색으로 구한다.
 * - 행이 있으면 범위는 [0,n] 로 clamp 하고, 구간이 전부 밖(과한 스크롤·오버스크롤)이어도 end>start 를 보장한다
 *   (빈 범위면 화면이 spacer 만 남아 깜빡이므로 가장 가까운 끝 행 하나는 그린다).
 */
export function computeRowWindow(
  offsets: readonly number[],
  scrollTop: number,
  viewportHeight: number,
  overscanPx: number,
): RowWindowRange {
  const n = offsets.length - 1
  if (n <= 0) return { start: 0, end: 0 }
  const from = scrollTop - overscanPx
  const to = scrollTop + viewportHeight + overscanPx
  // 끝이 from 보다 뒤인 첫 행 / 시작이 to 이상인 첫 행(= 포함 범위의 exclusive end)
  let start = firstIndex(0, n, (i) => offsets[i + 1] > from)
  let end = firstIndex(0, n, (i) => offsets[i] >= to)
  start = Math.min(start, n - 1)
  end = Math.min(Math.max(end, start + 1), n)
  return { start, end }
}

/**
 * 0..n-1 행을 그릴 행(range 안 + pinned)과 생략 구간(spacer)으로 나눈다. 연속한 생략 구간은 spacer 하나로 합친다.
 * pinned 는 범위 밖이어도 늘 그려야 하는 행(예: 포커스·편집 중인 행)이라 DOM 에서 사라지지 않게 한다. n 이상의 값은 무시한다.
 */
export function windowedSegments(
  n: number,
  range: RowWindowRange,
  pinned: ReadonlySet<number>,
): RowWindowSegment[] {
  const segments: RowWindowSegment[] = []
  // 고정(pin)이 없고 범위가 비지 않았으면 [생략][범위][생략] 셋뿐이라 n 을 훑지 않고 바로 만든다(스크롤마다 호출되는 경로 — O(n) → O(창)).
  const end = Math.min(range.end, n)
  if (pinned.size === 0 && range.start < end) {
    if (range.start > 0) segments.push({ kind: 'spacer', from: 0, to: range.start })
    for (let i = range.start; i < end; i++) segments.push({ kind: 'row', index: i })
    if (end < n) segments.push({ kind: 'spacer', from: end, to: n })
    return segments
  }
  let skipFrom = -1 // 진행 중인 생략 구간의 시작(-1 = 없음)
  for (let i = 0; i < n; i++) {
    if ((i >= range.start && i < range.end) || pinned.has(i)) {
      if (skipFrom >= 0) {
        segments.push({ kind: 'spacer', from: skipFrom, to: i })
        skipFrom = -1
      }
      segments.push({ kind: 'row', index: i })
    } else if (skipFrom < 0) {
      skipFrom = i
    }
  }
  if (skipFrom >= 0) segments.push({ kind: 'spacer', from: skipFrom, to: n })
  return segments
}

/** 스크롤 앵커 — 화면 맨 위에서 보이는 첫 항목의 인덱스와, 그 항목 윗면이 화면(스크롤 칸 가시 영역) 맨 위에서 떨어진 거리. */
export interface ScrollAnchor {
  index: number
  delta: number
}

/**
 * 화면 맨 위에서 실제로 보이는 첫 항목과 그 위치(delta)를 구한다 — 항목이 앞쪽에 끼어도 같은 자리에 두는 보정(anchorScrollTop)의 기록용.
 * - offsets 는 표 본문(thead 아래) 기준 누적 오프셋이라 화면 맨 위는 offsets 좌표로 scrollTop-theadH 이고, sticky thead 가 그 아래 theadH 를 덮는다.
 *   그래서 thead 에 완전히 가린 항목(아랫면 <= scrollTop)은 건너뛰고 그 아래 첫 항목을 앵커로 삼는다(가린 항목을 잡으면 그 뒤 항목이 흔들릴 수 있다).
 * - delta = offsets[index] - (scrollTop - theadH) = 화면 맨 위에서 항목 윗면까지의 거리(thead 가 항목을 덮으면 항목이 thead 아래부터 시작하므로 음수가 되지 않는다).
 * - 스크롤이 끝을 넘으면 마지막 항목으로 clamp 하고, 항목이 없으면 null.
 */
export function firstVisibleEntry(
  offsets: readonly number[],
  scrollTop: number,
  theadH: number,
): ScrollAnchor | null {
  const n = offsets.length - 1
  if (n <= 0) return null
  const index = Math.min(firstIndex(0, n, (i) => offsets[i + 1] > scrollTop), n - 1)
  return { index, delta: offsets[index] - (scrollTop - theadH) }
}

/**
 * values 의 최장 증가 부분 수열을 이루는 자리(values 의 인덱스, 오름차순). O(n log n).
 * tails[k] = 길이 k+1 인 증가 수열 중 끝값이 가장 작은 것의 끝 자리, before[i] = i 앞에 오는 자리(-1 = 처음).
 */
function longestIncreasing(values: readonly number[]): number[] {
  const tails: number[] = []
  const before = new Array<number>(values.length)
  for (let i = 0; i < values.length; i++) {
    const k = firstIndex(0, tails.length, (j) => values[tails[j]] >= values[i])
    before[i] = k > 0 ? tails[k - 1] : -1
    tails[k] = i
  }
  const picked = new Array<number>(tails.length)
  for (let k = tails.length - 1, i = tails[k] ?? -1; k >= 0; k--, i = before[i]) picked[k] = i
  return picked
}

/** 두 목록에 모두 있는 항목 — 이전 인덱스(from)와 새 인덱스(to). */
interface MovedRow {
  from: number
  to: number
}

/**
 * rows(이전 순서) 가운데 새 목록에서도 순서를 지킨 행. 앵커(anchorFrom)를 빼도 길이가 줄지 않으면 앵커 없는 수열을 돌려준다 —
 * 그때 앵커는 옮겨 간 것으로 본다(자리 맞바꿈 같은 동률 포함).
 */
function keptRows(rows: readonly MovedRow[], anchorFrom: number): MovedRow[] {
  const pick = (from: readonly MovedRow[]) => longestIncreasing(from.map((row) => row.to)).map((i) => from[i])
  const all = pick(rows)
  const others = pick(rows.filter((row) => row.from !== anchorFrom))
  return others.length < all.length ? all : others
}

/** 보이던 행과 견줄 위쪽 행의 최소 수 — 보이던 행이 한두 개뿐이어도 옮겨 간 이웃 몇 행에 흔들리지 않게 한다. */
const MIN_ROWS_ABOVE = 10

/**
 * 화면에 보이던 행이 제자리일 때 그 기준 행 — 앵커나 보이던 행 대부분이 바로 위 행 대부분(가운데 값)과 같은 만큼 움직였으면 화면 밖의 행이 끼거나 건너뛴 것이라 제자리로 본다.
 * 목록 전체의 순서로는 화면 밖의 많은 행이 보던 자리를 건너뛸 때 보이던 쪽이 옮겨 간 것처럼 보여서 먼저 본다(WP-3301).
 * 둘 다 다르면 어느 쪽이 옮겨 갔는지 여기서 알 수 없어 undefined(목록 전체로 판단한다).
 * - rows 는 두 목록에 모두 있는 항목(이전 순서). 움직임은 이 항목들끼리의 순번으로 잰다 — 그룹을 펼치거나 접어 사이에 행이 끼고 빠져도 0 이다.
 * - 견주는 위쪽 행은 한 화면(보이던 행 수, 적어도 MIN_ROWS_ABOVE)이고, 한 화면까지의 차이는 같은 것으로 본다 — 몇 행이 이웃과 자리를 바꾼 만큼은 어긋난다.
 * - 멀리 옮겨 간 행부터 빼고 순서를 지킨 첫 행을 고른다. 멀리 간 행을 남기면 그 행이 제자리인 앵커 대신 순서를 잇는다.
 * - 한계: 보이던 행 대부분과 위쪽 행 대부분이 한 묶음으로 함께 옮겨 가면 화면 밖의 묶음이 건너뛴 것과 구별할 수 없어 따라간다 — 보던 행들은 계속 보인다.
 */
function settledVisibleRow(
  rows: readonly MovedRow[],
  anchorFrom: number,
  isVisible: (from: number) => boolean,
): MovedRow | undefined {
  const rank = new Map([...rows].sort((a, b) => a.to - b.to).map((row, i) => [row.from, i]))
  const moves = rows.map((row, i) => ({ row, by: rank.get(row.from)! - i }))
  const at = rows.findIndex((row) => row.from === anchorFrom)
  const visible = moves.slice(at).filter(({ row }) => isVisible(row.from))
  const reach = Math.max(visible.length, MIN_ROWS_ABOVE)
  const above = moves.slice(Math.max(0, at - reach), at)
  if (visible.length === 0 || above.length === 0) return undefined
  const middle = (part: typeof moves) => part.map(({ by }) => by).sort((a, b) => a - b)[part.length >> 1]
  const base = middle(above)
  const seen = middle(visible)
  const isNear = (by: number) => Math.abs(by - base) <= visible.length
  // 앵커만 위쪽 행들과 같이 움직였고 위쪽에 보이던 행 대부분과 같이 움직인 행이 섞여 있으면, 앵커가 위쪽 행들과 함께 옮겨 간 것일 수 있다.
  const splitAbove = above.some(({ by }) => Math.abs(by - seen) <= reach)
  if (!isNear(seen) && (!isNear(moves[at].by) || splitAbove)) return undefined
  const near = [...above, ...visible].filter(({ by }) => isNear(by)).map(({ row }) => row)
  return keptRows(near, anchorFrom).find((row) => row.from >= anchorFrom)
}

/**
 * 목록이 prevKeys 에서 keys 로 바뀔 때 화면 위치의 기준으로 삼을 항목의 이전 인덱스(from)와 새 인덱스(to) — 보통은 앵커(index) 자신이다.
 * 앵커가 옮겨 갔으면(이름순 목록에서 이름이 바뀜) 따라가지 않고 화면에 보이던(isVisible) 뒤 항목 중 순서를 지킨 가장 가까운 것을 돌려준다 —
 * 따라가면 보던 자리를 떠나 그 항목의 새 자리로 튄다(WP-3278 리뷰 후속). 보이던 뒤 항목이 모두 옮겨 갔으면 순서를 지킨 앞 항목이 기준이다 —
 * 화면 밖의 먼 뒤 항목을 제자리에 두면 옮겨 간 만큼 목록이 위로 밀린다(WP-3301). 앞 항목도 없으면 앵커를 따라간다.
 * 옮겨 갔는지는 가까운 이웃이 아니라 두 목록에 함께 있는 항목들의 최장 증가 부분 수열(= 순서를 지킨 항목)로 판단한다 —
 * 이웃은 앵커와 함께(또는 앵커 곁에서) 옮겨 갔을 수 있어 몇 행이 움직이면 틀린다(WP-3301).
 * - isVisible 을 주면 화면에 보이던 행들이 제자리인지부터 본다(settledVisibleRow). 알 수 없으면 목록 전체로 판단한다.
 * - 앵커를 빼도 그 길이가 줄지 않으면 앵커는 옮겨 간 것이다(자리 맞바꿈처럼 동률이면 다음 항목이 기준). 줄면 제자리다.
 * - 순서를 지킨 항목이 함께 있는 항목의 절반 이하면 정렬이 통째로 바뀐 것이라 앵커를 따라간다.
 * - 한계: 길이가 같은 수열이 여럿이면 그중 하나를 쓴다. 목록 맨 앞·맨 뒤 근처에서는 어느 쪽이 옮겨 갔는지 순서만으로 가릴 수 없어,
 *   옮겨 간 항목 수 안팎만큼 움직일 수 있다.
 * 앵커가 새 목록에 없으면 null.
 */
export function resolveAnchor(
  prevKeys: readonly string[],
  keys: readonly string[],
  index: number,
  isVisible?: (from: number) => boolean,
): MovedRow | null {
  const nextIndex = new Map(keys.map((key, i) => [key, i]))
  const anchorTo = nextIndex.get(prevKeys[index])
  if (anchorTo === undefined) return null
  const anchor = { from: index, to: anchorTo }
  /** 두 목록에 모두 있는 항목(이전 순서). */
  const common = prevKeys.flatMap((key, from) => {
    const to = nextIndex.get(key)
    return to === undefined ? [] : [{ from, to }]
  })
  const stayed = keptRows(common, index)
  if (common.length >= 2 && stayed.length * 2 <= common.length) return anchor
  const settled = isVisible && settledVisibleRow(common, index, isVisible)
  if (settled) return settled
  if (stayed.some((row) => row.from === index)) return anchor
  const after = stayed.find((row) => row.from > index)
  if (after && (isVisible?.(after.from) ?? true)) return after
  return stayed.filter((row) => row.from < index).at(-1) ?? anchor
}

/**
 * 앵커 항목(index)이 화면 맨 위에서 delta 만큼 떨어진 자리에 다시 오게 하는 scrollTop.
 * 표 안 항목 윗면의 화면 위치 = theadH + offsets[index] - scrollTop 이므로, 이것이 delta 가 되도록 풀면
 * scrollTop = offsets[index] - delta + theadH (thead 높이가 달라져도 화면상 위치가 같다). 음수는 0 으로 clamp, 인덱스가 범위 밖이면 null.
 */
export function anchorScrollTop(
  offsets: readonly number[],
  index: number,
  delta: number,
  theadH: number,
): number | null {
  if (index < 0 || index >= offsets.length - 1) return null
  return Math.max(0, offsets[index] - delta + theadH)
}
