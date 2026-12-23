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
 * 목록이 prevKeys 에서 keys 로 바뀔 때 화면 위치의 기준으로 삼을 항목의 이전 인덱스(from)와 새 인덱스(to) — 보통은 앵커(index) 자신이다.
 * 앵커가 혼자 옮겨 갔으면(이름순 목록에서 이름이 바뀜) 따라가지 않고 그 뒤 항목(없으면 앞 항목)을 돌려준다 — 따라가면 보던 자리를 떠나
 * 그 항목의 새 자리로 튄다(WP-3278 리뷰 후속). 「혼자 옮겨 갔다」 = 새 목록에도 남은 앞·뒤 이웃은 순서가 그대로인데 앵커가 그 사이에 없다.
 * 이웃의 순서도 바뀌었으면(정렬이 통째로 바뀜·그룹째 옮김) 앵커를 그대로 따라간다. 앵커가 새 목록에 없으면 null.
 */
export function resolveAnchor(prevKeys: readonly string[], keys: readonly string[], index: number): { from: number; to: number } | null {
  const nextIndex = new Map(keys.map((key, i) => [key, i]))
  const locate = (from: number) => {
    const to = nextIndex.get(prevKeys[from])
    return to === undefined ? null : { from, to }
  }
  /** step 방향으로 새 목록에도 남은 가장 가까운 이웃. */
  const neighbor = (step: 1 | -1) => {
    for (let i = index + step; i >= 0 && i < prevKeys.length; i += step) {
      const found = locate(i)
      if (found) return found
    }
    return null
  }
  const anchor = locate(index)
  if (!anchor) return null
  const before = neighbor(-1)
  const after = neighbor(1)
  const lo = before?.to ?? -1
  const hi = after?.to ?? keys.length
  const movedAlone = lo < hi && (anchor.to < lo || anchor.to > hi)
  return movedAlone ? (after ?? before) : anchor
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
