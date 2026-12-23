// 홈 편집 키보드 이동 — 화살표로 갈 다음 카드를 사각형만으로 정하는 순수 함수 테스트(WP-3327).
import type { ClientRect } from '@dnd-kit/core'
import { describe, expect, it } from 'vitest'

import { type MoveKey, nextCardId } from './columnKeyboard'

/** top·left·width·height 로 ClientRect(bottom·right 포함)를 만든다. */
function rect(top: number, left: number, width: number, height: number): ClientRect {
  return { top, left, width, height, bottom: top + height, right: left + width }
}

// 위 전체 폭 요약 / 세 열(왼쪽 a·d, 가운데 b·e, 오른쪽 c) / 아래 전체 폭 q.
const RECTS = new Map<string, ClientRect>([
  ['summary', rect(0, 0, 1440, 100)],
  ['a', rect(116, 0, 469, 200)],
  ['d', rect(332, 0, 469, 100)],
  ['b', rect(116, 485, 469, 100)],
  ['e', rect(232, 485, 469, 100)],
  ['c', rect(116, 970, 469, 300)],
  ['q', rect(448, 0, 1440, 60)],
])

/** [지금 카드, 갈 카드] 표를 한 방향키에 대해 확인한다. */
function expectMoves(key: MoveKey, moves: [string, string | null][]) {
  expect(moves.map(([from]) => [from, nextCardId(key, from, RECTS)])).toEqual(moves)
}

describe('nextCardId', () => {
  it('↓ 는 가로로 겹치는 아래 카드 중 가장 가까운 것 — 여럿이면 가장 왼쪽', () => {
    expectMoves('ArrowDown', [['summary', 'a'], ['a', 'd'], ['d', 'q'], ['c', 'q'], ['q', null]])
  })

  it('↑ 는 가로로 겹치는 위 카드 중 아래 끝이 가장 가까운 것', () => {
    expectMoves('ArrowUp', [['q', 'd'], ['d', 'a'], ['a', 'summary'], ['summary', null]])
  })

  it('→ 는 바로 오른쪽 열에서 세로로 가장 가까운 카드', () => {
    expectMoves('ArrowRight', [['a', 'b'], ['b', 'c'], ['c', null], ['summary', null], ['d', 'e']])
  })

  it('← 는 바로 왼쪽 열에서 세로로 가장 가까운 카드', () => {
    expectMoves('ArrowLeft', [['c', 'b'], ['b', 'a'], ['a', null]])
  })

  it('지금 카드의 사각형을 모르면 null', () => {
    expect(nextCardId('ArrowDown', 'none', RECTS)).toBeNull()
  })
})
