// 홈 편집 모드 충돌 판정(dashboardCollisionDetection) 순수 함수 테스트 — DOM 불필요(WP-2734).
// 실제 1440px 홈 편집 화면 기하(요약·새로 만들기·내 할 일)로, 키보드로 위젯을 옮길 때 over 가 이웃 카드로 잡히는지 본다.
import type { ClientRect, CollisionDetection, DroppableContainer } from '@dnd-kit/core'
import { describe, expect, it } from 'vitest'

import { dashboardCollisionDetection, desktopCollisionDetection } from './dashboardCollision'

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

/** 전체 폭 카드로 쓰는 id — 실제 카드처럼 data.wide 를 싣는다. */
const WIDE_IDS = ['summary', 'quick', 'wide', 'top', 'bottom']

/** 충돌 판정 인자를 만든다 — active 는 summary, 충돌 사각형·포인터 좌표(필요하면 카드 배치)를 케이스마다 바꾼다. */
function makeArgs(
  collisionRect: ClientRect,
  pointerCoordinates: Args['pointerCoordinates'],
  rects: Record<string, ClientRect> = RECTS,
): Args {
  const containers = Object.keys(rects).map(
    (id) =>
      ({ id, key: id, data: { current: { wide: WIDE_IDS.includes(id) } }, disabled: false, node: { current: null }, rect: { current: null } }) as unknown as DroppableContainer,
  )
  return {
    active: { id: 'summary', data: { current: undefined }, rect: { current: { initial: null, translated: null } } },
    collisionRect,
    droppableRects: new Map(Object.entries(rects)),
    droppableContainers: containers,
    pointerCoordinates,
  } as unknown as Args
}

describe('dashboardCollisionDetection', () => {
  it('키보드로 요약을 ↓ 옮겼을 때(이웃 아래 변에 맞춘 사각형) 새로 만들기가 1순위다', () => {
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

describe('desktopCollisionDetection', () => {
  it('키보드 — 목표 카드의 왼쪽 위에 맞춘 사각형이면 목표가 1순위다', () => {
    // 카드는 원래 크기(전체 폭) 그대로라 자기 자신·다른 카드와 함께 겹친다.
    const result = desktopCollisionDetection(makeArgs(rect(748, 72, 1352, 424), null))
    expect(result[0].id).toBe('my_tasks')
  })

  it('키보드 — 집은 직후에는 자기 자신이 1순위다', () => {
    expect(desktopCollisionDetection(makeArgs(RECTS.summary, null))[0].id).toBe('summary')
  })

  it('키보드 — 전체 폭 카드를 좁은 카드 자리에 맞춰도 그 카드가 1순위다', () => {
    const result = desktopCollisionDetection(makeArgs(rect(578, 72, 1352, 424), null))
    expect(result[0].id).toBe('quick')
  })

  it('키보드 — 키 큰 카드를 낮은 카드 자리에 맞추면, 더 많이 겹치는 아래 카드가 아니라 그 낮은 카드가 1순위다', () => {
    // 가운데 열에 낮은 카드(low)와 큰 카드(tall)가 위아래로 있고, 왼쪽 열의 키 큰 카드(summary)를 low 의 왼쪽 위에 맞춘다.
    const columns = { summary: rect(116, 0, 469, 400), low: rect(116, 485, 469, 60), tall: rect(192, 485, 469, 400) }
    const args = makeArgs(rect(116, 485, 469, 400), null, columns)
    expect(dashboardCollisionDetection(args)[0].id).toBe('tall')
    expect(desktopCollisionDetection(args)[0].id).toBe('low')
  })

  // 위 전체 폭 wide / 세 열(왼쪽 큰 tall, 가운데 낮은 low, 오른쪽은 빈 열이거나 낮은 right).
  const SHORT_COLUMNS = {
    wide: rect(0, 0, 1440, 100),
    tall: rect(116, 0, 469, 800),
    low: rect(116, 485, 469, 100),
  }

  it('포인터 — 짧은 열 아래 빈 곳이면, 끄는 카드가 더 겹치는 옆 카드가 아니라 그 열의 카드가 1순위다', () => {
    const rects = { ...SHORT_COLUMNS, right: rect(116, 970, 469, 100) }
    const args = makeArgs(rect(600, 300, 469, 200), { x: 700, y: 650 }, rects)
    expect(dashboardCollisionDetection(args)[0].id).toBe('tall')
    expect(desktopCollisionDetection(args)[0].id).toBe('low')
  })

  it('포인터 — 카드가 없는 열이면, 위의 전체 폭 카드가 아니라 옆 열의 가장 가까운 카드가 1순위다', () => {
    const args = makeArgs(rect(130, 1000, 469, 200), { x: 1200, y: 150 }, SHORT_COLUMNS)
    expect(desktopCollisionDetection(args)[0].id).toBe('low')
  })

  // 전체 폭 카드(wide) 위아래로 묶음이 둘 — 위는 [긴 tall, 짧은 schedule, 빈 열], 아래는 [alerts, chat, mail].
  const TWO_GROUPS = {
    tall: rect(0, 0, 469, 800),
    schedule: rect(0, 485, 469, 100),
    wide: rect(816, 0, 1440, 100),
    alerts: rect(932, 0, 469, 200),
    chat: rect(932, 485, 469, 200),
    mail: rect(932, 970, 469, 100),
  }

  it.each([
    ['위 묶음의 빈 열', { x: 1200, y: 400 }, 'schedule'],
    ['위 묶음의 빈 열에서 전체 폭 카드 바로 위', { x: 1200, y: 790 }, 'schedule'],
    ['위 묶음의 짧은 열 아래', { x: 700, y: 780 }, 'schedule'],
    ['아래 묶음의 짧은 열 아래', { x: 1200, y: 1100 }, 'mail'],
    ['전체 폭 카드와 아래 묶음 사이 틈', { x: 1200, y: 920 }, 'mail'],
  ])('포인터 — %s이면, 전체 폭 카드 너머가 아니라 같은 묶음의 카드가 1순위다', (_, pointer, expected) => {
    const args = makeArgs(rect(pointer.y - 20, pointer.x - 20, 469, 800), pointer, TWO_GROUPS)
    expect(desktopCollisionDetection(args)[0].id).toBe(expected)
  })

  it('포인터 — 전체 폭 카드 사이 틈이면 세로로 가장 가까운 전체 폭 카드가 1순위다', () => {
    const rects = { top: rect(0, 0, 1440, 100), bottom: rect(116, 0, 1440, 100), low: rect(232, 0, 469, 100) }
    const args = makeArgs(rect(100, 600, 469, 100), { x: 700, y: 112 }, rects)
    expect(desktopCollisionDetection(args)[0].id).toBe('bottom')
  })

  it('포인터가 카드 위에 있으면 기존 판정 그대로다', () => {
    const args = makeArgs(RECTS.summary, { x: 100, y: 600 })
    expect(desktopCollisionDetection(args)).toEqual(dashboardCollisionDetection(args))
  })
})
