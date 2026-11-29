import { describe, expect, it } from 'vitest'

import { nodeScreenRect, revealOffset, visibleAboveSheet } from './viewportReveal'

const canvas = { left: 300, top: 100, right: 1140, bottom: 620 } // 840x520

describe('revealOffset', () => {
  it('캔버스 안에 완전히 들어 있으면 움직이지 않는다', () => {
    expect(revealOffset(canvas, { left: 400, top: 200, right: 700, bottom: 320 })).toEqual({ dx: 0, dy: 0 })
  })
  it('오른쪽으로만 벗어나면 그 축만 최소한 움직인다', () => {
    expect(revealOffset(canvas, { left: 1200, top: 200, right: 1400, bottom: 320 }, 8))
      .toEqual({ dx: -268, dy: 0 }) // 1140 - 8 - 1400
  })
  it('아래로만 벗어나면 y 만 움직인다', () => {
    expect(revealOffset(canvas, { left: 400, top: 700, right: 700, bottom: 820 }, 8))
      .toEqual({ dx: 0, dy: -208 }) // 620 - 8 - 820
  })
  it('두 축이 모두 벗어나면 둘 다 보정한다', () => {
    expect(revealOffset(canvas, { left: 1200, top: 700, right: 1400, bottom: 820 }, 8))
      .toEqual({ dx: -268, dy: -208 })
  })
  it('왼쪽·위쪽으로 벗어나도 같은 방식으로 돌려 놓는다', () => {
    expect(revealOffset(canvas, { left: 100, top: 20, right: 260, bottom: 90 }, 8))
      .toEqual({ dx: 208, dy: 88 })
  })
  it('캔버스가 아직 그려지지 않았으면(너비·높이 0) 움직이지 않는다', () => {
    const empty = { left: 0, top: 0, right: 0, bottom: 0 }
    expect(revealOffset(empty, { left: 10, top: 10, right: 100, bottom: 100 })).toEqual({ dx: 0, dy: 0 })
  })
  it('여백(pad) 안쪽까지는 벗어나지 않은 것으로 친다', () => {
    expect(revealOffset(canvas, { left: 1134, top: 200, right: 1400, bottom: 320 }, 8))
      .toEqual({ dx: -268, dy: 0 }) // right(1400) > 1140 - 8
    expect(revealOffset(canvas, { left: 1120, top: 200, right: 1130, bottom: 320 }, 8))
      .toEqual({ dx: 0, dy: 0 })
  })
  it('노드가 캔버스보다 넓으면 왼쪽 모서리를 캔버스에 맞춘다', () => {
    // 두 조건이 함께면 대상이 캔버스 안쪽보다 넓다 — 왼쪽을 맞춰 왼쪽 모서리가 보이게 한다.
    expect(revealOffset(canvas, { left: 200, top: 200, right: 1400, bottom: 320 }, 8))
      .toEqual({ dx: 108, dy: 0 }) // 300 + 8 - 200
  })
  it('노드가 캔버스보다 높으면 위쪽 모서리를 캔버스에 맞춘다', () => {
    expect(revealOffset(canvas, { left: 400, top: 50, right: 700, bottom: 700 }, 8))
      .toEqual({ dx: 0, dy: 58 }) // 100 + 8 - 50
  })
  it('오른쪽에만 벗어나면서 캔버스 안쪽보다 넓은 노드는 왼쪽 모서리를 맞춘다', () => {
    // 왼쪽은 안쪽인데 오른쪽만·더 넓은 노드 — 오른쪽을 맞추면 왼쪽 모서리가 잘린다(리뷰 지적 ①).
    const narrow = { left: 300, top: 100, right: 500, bottom: 620 } // 안쪽 폭 200 - 여백 16 = 184
    const offset = revealOffset(narrow, { left: 450, top: 200, right: 800, bottom: 320 }, 8)
    expect(offset).toEqual({ dx: -142, dy: 0 })
    expect(450 + offset.dx).toBe(narrow.left + 8) // 노드 왼쪽 모서리가 캔버스 여백에 맞는다
  })
  it('아래에만 벗어나면서 캔버스 안쪽보다 높은 노드는 위쪽 모서리를 맞춘다', () => {
    const offset = revealOffset(canvas, { left: 400, top: 400, right: 700, bottom: 1000 }, 8)
    expect(offset).toEqual({ dx: 0, dy: -292 })
    expect(400 + offset.dy).toBe(canvas.top + 8) // 노드 윗모서리가 캔버스 여백에 맞는다
  })
  it('topInset 이 있으면 위쪽 여백을 그만큼 비운다(도구 패널 밑에 깔리지 않게)', () => {
    // 윗모서리 120 은 캔버스 위(100)에서 20 아래 — 여백(8)은 만족하지만 inset 64 에는 못 미친다 → 164 에 맞춘다
    expect(revealOffset(canvas, { left: 400, top: 120, right: 700, bottom: 200 }, 8, { topInset: 64 })).toEqual({ dx: 0, dy: 44 })
    // inset 밖(윗모서리 170)이면 움직이지 않는다
    expect(revealOffset(canvas, { left: 400, top: 170, right: 700, bottom: 250 }, 8, { topInset: 64 })).toEqual({ dx: 0, dy: 0 })
  })
  it('holdIfCramped: 보이는 세로가 노드 높이보다 작고 노드가 띠에 걸쳐 보이면 세로로 옮기지 않는다', () => {
    const strip = { left: 0, top: 0, right: 390, bottom: 150 } // 시트 위 띠 150 - inset 64 - 여백 8 = 78 < 노드 100
    // 노드 100~200 은 띠(64~142)에 걸쳐 보인다 → 붙든다
    expect(revealOffset(strip, { left: 20, top: 100, right: 200, bottom: 200 }, 8, { topInset: 64, holdIfCramped: true })).toEqual({ dx: 0, dy: 0 })
    // 켜지 않으면 기존대로 위로 끌어올린다
    expect(revealOffset(strip, { left: 20, top: 100, right: 200, bottom: 200 }, 8, { topInset: 64 }).dy).toBe(64 - 100)
  })
  it('holdIfCramped 여도 노드가 시트 밑에 완전히 숨었으면 노드 위 끝을 띠 위에 맞춘다(검사 결과로 연 아래쪽 노드)', () => {
    const strip = { left: 0, top: 0, right: 390, bottom: 150 }
    expect(revealOffset(strip, { left: 20, top: 400, right: 200, bottom: 500 }, 8, { topInset: 64, holdIfCramped: true })).toEqual({ dx: 0, dy: 64 - 400 })
    // 위 끝만 띠에 조금(10px) 걸친 노드도 사실상 숨은 것이라 맞춘다
    expect(revealOffset(strip, { left: 20, top: 140, right: 200, bottom: 240 }, 8, { topInset: 64, holdIfCramped: true })).toEqual({ dx: 0, dy: 64 - 140 })
    // 도구 위로 완전히 벗어난 노드도 같다
    expect(revealOffset(strip, { left: 20, top: -200, right: 200, bottom: -100 }, 8, { topInset: 64, holdIfCramped: true })).toEqual({ dx: 0, dy: 64 + 200 })
  })
  it('holdIfCramped 여도 띠가 노드보다 넉넉하면 inset 을 지켜 옮긴다', () => {
    const strip = { left: 0, top: 0, right: 390, bottom: 400 } // 400 - 64 - 8 = 328 >= 100
    expect(revealOffset(strip, { left: 20, top: 600, right: 200, bottom: 700 }, 8, { topInset: 64, holdIfCramped: true })).toEqual({ dx: 0, dy: 392 - 700 })
  })
})

// WP-2178 — 아래 시트가 캔버스를 덮을 때 노드가 들어야 할 보이는 띠
describe('visibleAboveSheet', () => {
  const full = { left: 0, top: 100, right: 390, bottom: 800 } // 390x700
  it('시트 높이를 알면 캔버스 아래에서 그만큼 덜어 낸다', () => {
    expect(visibleAboveSheet(full, 400)).toEqual({ ...full, bottom: 400 })
  })
  it('캔버스가 뷰포트 아래에서 떠 있으면(아래 간격) 그만큼은 덮이지 않은 것으로 센다', () => {
    expect(visibleAboveSheet(full, 400, { sheetBottomGap: 50 })).toEqual({ ...full, bottom: 450 })
  })
  it('시트 높이를 모르면 캔버스 높이의 비율만큼 덜어 낸다', () => {
    // 700 * 0.55 = 385 덜어 냄 → 415(부동소수 오차 허용)
    expect(visibleAboveSheet(full, null).bottom).toBeCloseTo(415, 5)
    expect(visibleAboveSheet(full, 0).bottom).toBeCloseTo(415, 5)
  })
  it('시트가 캔버스를 거의 다 덮어도 최소 띠는 남긴다', () => {
    expect(visibleAboveSheet(full, 690)).toEqual({ ...full, bottom: 196 })
  })
  it('시트가 캔버스 아래 간격보다 낮으면 캔버스를 그대로 둔다', () => {
    expect(visibleAboveSheet(full, 30, { sheetBottomGap: 50 })).toEqual(full)
  })
  it('아직 그려지지 않은 캔버스(높이 0)는 그대로 돌려준다', () => {
    const empty = { left: 0, top: 0, right: 0, bottom: 0 }
    expect(visibleAboveSheet(empty, 300)).toEqual(empty)
  })
  it('아래 노드는 시트 위 띠 안으로 올라오도록 revealOffset 이 옮긴다', () => {
    const strip = visibleAboveSheet(full, 400) // bottom 400
    const node = { left: 100, top: 600, right: 250, bottom: 680 }
    expect(revealOffset(strip, node, 8)).toEqual({ dx: 0, dy: 392 - 680 }) // 400 - 8 - 680
  })
})

describe('nodeScreenRect', () => {
  it('배율과 이동, 캔버스 원점을 더해 화면 사각형을 만든다', () => {
    expect(nodeScreenRect({ x: 100, y: 50, width: 200, height: 80 }, { x: -30, y: 10, zoom: 2 }, { x: 300, y: 100 }))
      .toEqual({ left: 470, top: 210, right: 870, bottom: 370 })
  })
})
