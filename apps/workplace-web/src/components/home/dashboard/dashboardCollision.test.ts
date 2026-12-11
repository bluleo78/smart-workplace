// 홈 편집 모드 충돌 판정(dashboardCollisionDetection) 순수 함수 테스트 — DOM 불필요(WP-2734).
// 실제 1440px 홈 편집 화면 기하(요약·빠른 액션·내 할 일)로, 키보드로 위젯을 옮길 때 over 가 이웃 카드로 잡히는지 본다.
import type { ClientRect, CollisionDetection, DroppableContainer } from '@dnd-kit/core'
import { describe, expect, it } from 'vitest'

import { dashboardCollisionDetection } from './dashboardCollision'

type Args = Parameters<CollisionDetection>[0]

/** top·left·width·height 로 ClientRect(bottom·right 포함)를 만든다. */
function rect(top: number, left: number, width: number, height: number): ClientRect {
  return { top, left, width, height, bottom: top + height, right: left + width }
}

const RECTS: Record<string, ClientRect> = {
  summary: rect(138, 72, 1352, 424),
  quick: rect(578, 72, 1352, 154),
  my_tasks: rect(748, 72, 440, 382),
}

/** 충돌 판정 인자를 만든다 — active 는 summary, 충돌 사각형·포인터 좌표만 케이스마다 바꾼다. */
function makeArgs(collisionRect: ClientRect, pointerCoordinates: Args['pointerCoordinates']): Args {
  const containers = Object.keys(RECTS).map(
    (id) =>
      ({ id, key: id, data: { current: undefined }, disabled: false, node: { current: null }, rect: { current: null } }) as unknown as DroppableContainer,
  )
  return {
    active: { id: 'summary', data: { current: undefined }, rect: { current: { initial: null, translated: null } } },
    collisionRect,
    droppableRects: new Map(Object.entries(RECTS)),
    droppableContainers: containers,
    pointerCoordinates,
  } as unknown as Args
}

describe('dashboardCollisionDetection', () => {
  it('키보드로 요약을 ↓ 옮겼을 때(이웃 아래 변에 맞춘 사각형) 빠른 액션이 1순위다', () => {
    const result = dashboardCollisionDetection(makeArgs(rect(308, 72, 1352, 424), null))
    expect(result[0].id).toBe('quick')
  })

  it('집은 직후(사각형이 원래 자리)에는 자기 자신이 1순위다', () => {
    const result = dashboardCollisionDetection(makeArgs(RECTS.summary, null))
    expect(result[0].id).toBe('summary')
  })

  it('이동했지만 겹치는 다른 후보가 없으면 자기 자신을 돌려준다', () => {
    const result = dashboardCollisionDetection(makeArgs(rect(150, 72, 1352, 424), null))
    expect(result[0].id).toBe('summary')
  })

  it('포인터 좌표가 있으면 pointerWithin 결과가 우선이다', () => {
    const result = dashboardCollisionDetection(makeArgs(RECTS.summary, { x: 100, y: 600 }))
    expect(result[0].id).toBe('quick')
  })
})
