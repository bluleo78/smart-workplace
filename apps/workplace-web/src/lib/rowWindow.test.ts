// rowWindow — 이슈 목록 창 렌더링의 범위 계산 순수 함수 테스트 (WP-2241).
// 보이는 구간(+overscan)과 겹치는 행 범위, 누적 오프셋, 생략 구간(spacer) 분할 규칙을 지킨다.
import { describe, expect, it } from 'vitest'

import { anchorScrollTop, computeRowWindow, firstVisibleEntry, prefixOffsets, resolveAnchor, windowedSegments } from './rowWindow'

/** 균일 높이 h 인 n 개 항목의 누적 오프셋. */
function uniform(n: number, h = 40): number[] {
  return prefixOffsets(Array.from({ length: n }, () => h))
}

describe('prefixOffsets', () => {
  it('길이 n+1 의 누적 합을 만든다', () => {
    expect(prefixOffsets([10, 20, 30])).toEqual([0, 10, 30, 60])
  })

  it('빈 배열이면 [0] 이다', () => {
    expect(prefixOffsets([])).toEqual([0])
  })
})

describe('computeRowWindow', () => {
  it('맨 위: overscan 0 이면 viewport 에 걸친 행만 포함한다', () => {
    expect(computeRowWindow(uniform(100), 0, 400, 0)).toEqual({ start: 0, end: 10 })
  })

  it('중간 스크롤 위치의 범위를 구한다', () => {
    expect(computeRowWindow(uniform(100), 2000, 400, 0)).toEqual({ start: 50, end: 60 })
  })

  it('overscan 400 이면 위아래로 10칸씩 더 포함한다', () => {
    expect(computeRowWindow(uniform(100), 2000, 400, 400)).toEqual({ start: 40, end: 70 })
  })

  it('행 경계에 걸친 행도 포함한다', () => {
    // scrollTop 2010 → 50번 행(2000~2040)이 일부 보인다. 끝은 2410 → 60번 행(2400~2440) 포함.
    expect(computeRowWindow(uniform(100), 2010, 400, 0)).toEqual({ start: 50, end: 61 })
  })

  it('항목이 없으면 {0,0} 이다', () => {
    expect(computeRowWindow([0], 0, 400, 400)).toEqual({ start: 0, end: 0 })
  })

  it('scrollTop 이 총 높이를 넘으면 마지막 쪽으로 붙고 빈 범위가 되지 않는다', () => {
    const r = computeRowWindow(uniform(100), 100000, 400, 0)
    expect(r.end).toBe(100)
    expect(r.start).toBeLessThan(r.end)
  })

  it('scrollTop 이 음수(오버스크롤)여도 빈 범위가 되지 않는다', () => {
    const r = computeRowWindow(uniform(100), -5000, 400, 0)
    expect(r.start).toBe(0)
    expect(r.end).toBeGreaterThan(0)
  })

  it('행 높이가 제각각이어도 이분 탐색이 맞다', () => {
    // 높이 10,20,30,40 → 오프셋 [0,10,30,60,100]. 구간 [25,65) → 행1(10~30)·행2(30~60)·행3(60~100)
    expect(computeRowWindow(prefixOffsets([10, 20, 30, 40]), 25, 40, 0)).toEqual({ start: 1, end: 4 })
  })
})

describe('windowedSegments', () => {
  it('범위 밖 구간은 spacer 하나로 합치고 고정 인덱스는 row 로 남긴다', () => {
    expect(windowedSegments(10, { start: 3, end: 6 }, new Set([0, 9]))).toEqual([
      { kind: 'row', index: 0 },
      { kind: 'spacer', from: 1, to: 3 },
      { kind: 'row', index: 3 },
      { kind: 'row', index: 4 },
      { kind: 'row', index: 5 },
      { kind: 'spacer', from: 6, to: 9 },
      { kind: 'row', index: 9 },
    ])
  })

  it('고정 인덱스가 범위 안이면 중복 없이 한 번만 나온다', () => {
    const segs = windowedSegments(5, { start: 1, end: 4 }, new Set([2]))
    expect(segs.filter((s) => s.kind === 'row' && s.index === 2)).toHaveLength(1)
    expect(segs).toEqual([
      { kind: 'spacer', from: 0, to: 1 },
      { kind: 'row', index: 1 },
      { kind: 'row', index: 2 },
      { kind: 'row', index: 3 },
      { kind: 'spacer', from: 4, to: 5 },
    ])
  })

  it('범위가 전부면 spacer 가 없다', () => {
    const segs = windowedSegments(3, { start: 0, end: 3 }, new Set())
    expect(segs.every((s) => s.kind === 'row')).toBe(true)
    expect(segs).toHaveLength(3)
  })

  it('항목이 없으면 빈 배열이다', () => {
    expect(windowedSegments(0, { start: 0, end: 0 }, new Set())).toEqual([])
  })

  it('범위를 벗어난 고정 인덱스(n 이상)는 무시한다', () => {
    expect(windowedSegments(3, { start: 0, end: 1 }, new Set([7]))).toEqual([
      { kind: 'row', index: 0 },
      { kind: 'spacer', from: 1, to: 3 },
    ])
  })
})

describe('firstVisibleEntry', () => {
  // 균일 40px 항목, sticky thead 32px — 화면 맨 위(viewport top)는 offsets 좌표로 scrollTop-32 이고 thead 가 그 아래 32px 를 덮는다.
  const offsets = uniform(100)

  it('맨 위(scrollTop 0)면 첫 항목이고 delta 는 thead 높이(항목이 thead 바로 아래)다', () => {
    expect(firstVisibleEntry(offsets, 0, 32)).toEqual({ index: 0, delta: 32 })
  })

  it('항목 중간에 걸치면 그 항목이고 delta 는 화면 맨 위에서 항목 윗면까지의 거리다', () => {
    // scrollTop 100: 행 2(80~120) — 표 안 윗면 y=112, 화면에서는 112-100=12
    expect(firstVisibleEntry(offsets, 100, 32)).toEqual({ index: 2, delta: 12 })
  })

  it('thead 에 완전히 가린 항목은 건너뛴다 — 가린 부분이 아니라 실제로 보이는 첫 항목을 잡는다', () => {
    // scrollTop 8: 행 0 은 40>8 이라 아직 thead 아래로 보인다
    expect(firstVisibleEntry(offsets, 8, 32)).toEqual({ index: 0, delta: 24 })
    // scrollTop 40: 행 0 의 아랫면(40)이 thead 아랫면과 같아 완전히 가려졌다 → 행 1
    expect(firstVisibleEntry(offsets, 40, 32)).toEqual({ index: 1, delta: 32 })
  })

  it('끝을 넘은 scrollTop 은 마지막 항목으로 clamp 한다', () => {
    const last = firstVisibleEntry(offsets, 1_000_000, 32)
    expect(last?.index).toBe(99)
  })

  it('항목이 없으면 null 이다', () => {
    expect(firstVisibleEntry([0], 0, 32)).toBeNull()
  })
})

describe('resolveAnchor', () => {
  const prev = ['a', 'b', 'c', 'd', 'e', 'f']

  it.each([
    ['앞에 끼거나 빠져도 앵커 그대로', ['x', 'b', 'y', 'c', 'd', 'e', 'f'], 2, 2],
    ['다른 항목이 옮겨 가도 앵커 그대로', ['b', 'c', 'd', 'e', 'f', 'a'], 2, 2],
    ['앵커가 뒤로 옮겨 가면 다음 항목', ['a', 'b', 'd', 'e', 'f', 'c'], 2, 3],
    ['앵커가 앞으로 옮겨 가면 다음 항목', ['c', 'a', 'b', 'd', 'e', 'f'], 2, 3],
    ['앵커가 옮겨 간 자리에 새 항목이 끼어도 다음 항목', ['a', 'b', 'x', 'd', 'e', 'f', 'c'], 2, 3],
    ['바로 다음 항목과 자리만 바뀌어도 다음 항목', ['a', 'b', 'd', 'c', 'e', 'f'], 2, 3],
    ['다음 항목도 사라졌으면 그다음', ['a', 'b', 'e', 'f', 'c'], 2, 4],
    ['마지막 항목이 옮겨 가면 뒤가 없어 앞의 가장 가까운 항목', ['f', 'a', 'b', 'c', 'd', 'e'], 5, 4],
    ['순서가 통째로 뒤집히면 앵커를 따라간다', ['f', 'e', 'd', 'c', 'b', 'a'], 2, 2],
    ['순서를 지킨 항목이 꼭 절반이면 앵커를 따라간다', ['d', 'e', 'f', 'a', 'b', 'c'], 1, 1],
    ['앞·뒤 이웃이 함께 뒤로 옮겨 가도 앵커 그대로', ['b', 'd', 'e', 'f', 'a', 'c'], 1, 1],
    ['다음 항목과 함께 옮겨 가면 그다음 항목', ['a', 'd', 'e', 'f', 'b', 'c'], 1, 3],
    ['옮겨 가면서 다른 항목이 끼고 빠져도 남은 항목으로 판단한다', ['x', 'b', 'e', 'y', 'f', 'c'], 2, 4],
    ['함께 남은 항목이 앵커뿐이면 앵커', ['x', 'c', 'y'], 2, 2],
    ['끝의 묶음째 앞으로 옮겨 가면 뒤가 없어 앞의 가장 가까운 항목', ['e', 'f', 'a', 'b', 'c', 'd'], 4, 3],
  ])('%s', (_name, next, index, expected) => {
    expect(resolveAnchor(prev, next, index)).toEqual({ from: expected, to: next.indexOf(prev[expected]) })
  })

  it('앞·뒤 이웃이 함께 앞으로 옮겨 가도 앵커 그대로 (WP-3301)', () => {
    const eight = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']
    expect(resolveAnchor(eight, ['c', 'e', 'a', 'b', 'd', 'f', 'g', 'h'], 3)).toEqual({ from: 3, to: 4 })
  })

  it('이웃과 함께 옮겨 간 앵커를 따라가지 않는다 — 순서를 지킨 행이 동률이어도 (WP-3301)', () => {
    expect(resolveAnchor(['a', 'b', 'c', 'd', 'e'], ['a', 'd', 'e', 'b', 'c'], 1)).toEqual({ from: 3, to: 1 })
  })

  it('보이던 뒤 항목이 모두 함께 옮겨 갔으면 화면 밖의 먼 항목 대신 앞 항목을 기준으로 삼는다 (WP-3301)', () => {
    // a b [c d] e f g — 화면에는 c·d 만 보였고 둘 다 맨 뒤로 갔다
    const seven = ['a', 'b', 'c', 'd', 'e', 'f', 'g']
    const next = ['a', 'b', 'e', 'f', 'g', 'c', 'd']
    expect(resolveAnchor(seven, next, 2, (i) => i < 4)).toEqual({ from: 1, to: 1 })
    // 앞에 순서를 지킨 항목이 없으면 보던 항목이 계속 보이게 앵커
    expect(resolveAnchor(seven, ['c', 'd', 'e', 'f', 'g', 'a', 'b'], 0, (i) => i < 2)).toEqual({ from: 0, to: 5 })
  })

  describe('화면에 보이던 행부터 본다 (WP-3301)', () => {
    /** r0..r299, 보던 행 r30, 화면에는 15행. */
    const rows = Array.from({ length: 300 }, (_, i) => `r${i}`)
    const visible = (i: number) => i < 45
    /** moved 를 뺀 목록의 맨 앞(front)이나 맨 뒤에 moved 를 붙인다. */
    const relocate = (moved: readonly string[], front = true) => {
      const rest = rows.filter((row) => !moved.includes(row))
      return front ? [...moved, ...rest] : [...rest, ...moved]
    }

    it.each([
      ['건너뛴 구간과 같은 수의 아래 행이 맨 앞으로 가도 보던 행', relocate(rows.slice(45, 91)), 30],
      ['건너뛴 구간보다 많은 아래 행이 맨 앞으로 가도 보던 행', relocate(rows.slice(45, 200)), 30],
      ['그때 보던 행도 함께 맨 앞으로 가면 다음 행', relocate(['r30', ...rows.slice(45, 200)]), 31],
      ['보던 행을 포함해 몇 행이 맨 앞으로 가면 남은 첫 행', relocate(['r30', 'r31', 'r33']), 32],
      ['보이던 행의 절반이 맨 앞으로 가도 남은 첫 행', relocate(rows.slice(30, 38)), 38],
      ['보던 화면이 통째로 맨 뒤로 가면 바로 위 행', relocate(rows.slice(30, 60), false), 29],
      ['보던 화면이 통째로 맨 앞으로 가면 바로 위 행', relocate(rows.slice(30, 55)), 29],
      ['보던 행만 남고 보이던 나머지가 모두 맨 앞으로 가도 보던 행', relocate(rows.slice(31, 45)), 30],
      ['보이던 행의 2/3 가 맨 앞으로 가도 보던 행', relocate(rows.slice(31, 41)), 30],
      ['보이는 행 사이에 50행이 끼어도(그룹 펼치기) 보던 행', [...rows.slice(0, 33), ...Array.from({ length: 50 }, (_, i) => `x${i}`), ...rows.slice(33)], 30],
      ['보던 행 바로 뒤 10행이 빠져도(그룹 접기) 보던 행', rows.filter((_, i) => i < 31 || i > 40), 30],
      ['순서가 통째로 뒤집히면 보던 행', [...rows].reverse(), 30],
    ])('%s', (_name, next, expected) => {
      expect(resolveAnchor(rows, next, 30, visible)).toEqual({ from: expected, to: next.indexOf(`r${expected}`) })
    })

    /** from 부터 count 행을 떼어 남은 목록의 at 자리에 넣는다. */
    const shift = (from: number, count: number, at: number) => {
      const next = [...rows]
      const moved = next.splice(from, count)
      next.splice(at, 0, ...moved)
      return next
    }

    it.each([
      ['보던 행이 한 화면보다 짧게 위로 가면 다음 행', 12, shift(12, 1, 0), 13],
      ['보던 행이 몇 칸 위로 가면 다음 행', 30, shift(30, 1, 20), 31],
      ['보던 행이 몇 칸 아래로 가면 다음 행', 30, shift(30, 1, 36), 31],
      ['보던 네 행이 몇 칸 위로 가면 남은 첫 행', 30, shift(30, 4, 20), 34],
      ['다음 행이 바로 위로 가도 보던 행', 30, shift(31, 1, 28), 30],
      ['다음 행이 몇 칸 아래로 가도 보던 행', 30, shift(31, 1, 36), 30],
      ['보던 행이 바로 위 여덟 행과 함께 맨 앞으로 가면 다음 행', 30, relocate(rows.slice(22, 31)), 31],
      ['첫 행을 보는 중 아래의 많은 행이 맨 앞으로 가도 보던 행', 0, relocate(rows.slice(45)), 0],
      ['다음 행과 위의 두 행이 함께 맨 앞으로 가도 보던 행', 30, relocate(['r28', 'r29', 'r31']), 30],
      ['보이던 행 일부와 화면 밖의 많은 행이 함께 맨 앞으로 가면 남은 첫 행', 30, relocate([...rows.slice(30, 35), ...rows.slice(45, 200)]), 35],
    ])('%s', (_name, index, next, expected) => {
      expect(resolveAnchor(rows, next, index, (i) => i < index + 15)).toEqual({ from: expected, to: next.indexOf(`r${expected}`) })
    })

    it.each([
      ['아래의 많은 행이 맨 앞으로 가도 보던 행', relocate(rows.slice(45, 200)), 30],
      ['보던 행과 이웃 몇 행이 맨 앞으로 가면 바로 위 남은 행', relocate(rows.slice(29, 34)), 28],
    ])('두 행만 보일 때 %s', (_name, next, expected) => {
      expect(resolveAnchor(rows, next, 30, (i) => i < 32)).toEqual({ from: expected, to: next.indexOf(`r${expected}`) })
    })
  })

  it('앵커가 새 목록에 없으면 null 이다', () => {
    expect(resolveAnchor(prev, ['a', 'b', 'd'], 2)).toBeNull()
  })
})

describe('anchorScrollTop', () => {
  it('앵커 항목이 같은 자리에 오는 scrollTop 을 돌려준다(오프셋이 그대로면 원래 scrollTop)', () => {
    const offsets = uniform(100)
    const a = firstVisibleEntry(offsets, 1234, 32)!
    expect(anchorScrollTop(offsets, a.index, a.delta, 32)).toBe(1234)
  })

  it('앵커 위에 항목 30개(1200px)가 끼면 scrollTop 이 그만큼 늘어난다', () => {
    const before = uniform(100)
    const a = firstVisibleEntry(before, 1234, 32)!
    // 앵커 위에 30개가 늘면 앵커의 오프셋이 1200 커진다.
    const after = uniform(130)
    expect(anchorScrollTop(after, a.index + 30, a.delta, 32)).toBe(1234 + 1200)
  })

  it('thead 높이가 바뀌어도 화면 맨 위에서 앵커 윗면까지의 거리를 지킨다', () => {
    const offsets = uniform(100)
    const a = firstVisibleEntry(offsets, 1000, 32)! // 항목 윗면은 화면 맨 위에서 a.delta
    const next = anchorScrollTop(offsets, a.index, a.delta, 36)!
    // 화면상 윗면 = thead + offsets[index] - scrollTop 이 delta 와 같아야 한다.
    expect(36 + offsets[a.index] - next).toBe(a.delta)
  })

  it('음수가 되면 0 으로 clamp 한다', () => {
    expect(anchorScrollTop(uniform(10), 0, 500, 32)).toBe(0)
  })

  it('인덱스가 범위 밖이면 null 이다', () => {
    expect(anchorScrollTop(uniform(10), 10, 0, 32)).toBeNull()
    expect(anchorScrollTop(uniform(10), -1, 0, 32)).toBeNull()
  })
})

describe('windowedSegments — 고정이 없을 때의 빠른 경로', () => {
  it('빈 범위는 spacer 하나, 범위 끝이 n 을 넘으면 n 으로 자른다', () => {
    expect(windowedSegments(10, { start: 3, end: 3 }, new Set())).toEqual([{ kind: 'spacer', from: 0, to: 10 }])
    expect(windowedSegments(5, { start: 2, end: 9 }, new Set())).toEqual([
      { kind: 'spacer', from: 0, to: 2 },
      { kind: 'row', index: 2 },
      { kind: 'row', index: 3 },
      { kind: 'row', index: 4 },
    ])
  })
})
