// 홈 위젯 열 배치(WP-3327) — 저장 순서를 「전체 폭 블록 / 열 블록」으로 나누는 규칙과 폭에 따른 열 수(WP-3647).
import { describe, expect, it } from 'vitest'

import type { DashboardWidgetConfig } from '@/types/dashboard'

import { HOME_COLUMN_COUNT, homeColumnCount, type LayoutBlock, layoutBlocks } from './columnLayout'
import { resolveEntries } from './resolvedEntry'

// 좁은 위젯 다섯(a..e)과 폭을 다 쓰는 위젯 둘.
const [a, b, c, d, e] = ['my_tasks', 'calendar_today', 'notifications', 'recent_chats', 'unread_mail']

/** 위젯 타입 목록을 실제 해석 경로(resolveEntries)로 엔트리로 만든다. */
const entries = (...types: string[]) =>
  resolveEntries(types.map((type): DashboardWidgetConfig => ({ id: type, type, count: 5, hidden: false })))

/** 블록을 타입 이름만 남겨 비교하기 쉽게 줄인다. */
const shape = (blocks: LayoutBlock[]) =>
  blocks.map((blk) =>
    blk.kind === 'wide'
      ? { wide: blk.item.entry.cfg.type }
      : { columns: blk.columns.map((col) => col.map((i) => i.entry.cfg.type)) },
  )

describe('layoutBlocks', () => {
  it('열 수는 3', () => {
    expect(HOME_COLUMN_COUNT).toBe(3)
  })

  it('좁은 위젯은 저장 순서대로 세 열에 돌아가며 놓는다', () => {
    expect(shape(layoutBlocks(entries(a, b, c, d, e)))).toEqual([{ columns: [[a, d], [b, e], [c]] }])
  })

  it('폭을 다 쓰는 위젯은 저장된 자리에서 한 줄을 쓰고, 그 아래는 다시 왼쪽 열부터', () => {
    expect(shape(layoutBlocks(entries('synthesis', a, b, 'quick_actions', c)))).toEqual([
      { wide: 'synthesis' },
      { columns: [[a], [b], []] },
      { wide: 'quick_actions' },
      { columns: [[c], [], []] },
    ])
  })

  it('위젯이 하나면 나머지 열은 비워 둔다', () => {
    expect(shape(layoutBlocks(entries(a)))).toEqual([{ columns: [[a], [], []] }])
  })

  it('폭을 다 쓰는 위젯만 있으면 열 블록 없이 차례로 쌓는다', () => {
    expect(shape(layoutBlocks(entries('synthesis', 'priority_quadrant')))).toEqual([
      { wide: 'synthesis' },
      { wide: 'priority_quadrant' },
    ])
  })

  it('빈 목록은 빈 배열', () => {
    expect(layoutBlocks([])).toEqual([])
  })

  it.each([
    [926, 3],
    [776, 3],
    [775, 2],
    [566, 2],
    [512, 2],
    [511, 1],
    [186, 1],
  ])('폭 %i 는 %i 열', (width, count) => {
    expect(homeColumnCount(width)).toBe(count)
  })

  it('두 열이면 저장 순서대로 두 열에 돌아가며 놓고 전체 폭 위젯에서 끊는다', () => {
    expect(shape(layoutBlocks(entries(a, b, c, 'synthesis', d), 2))).toEqual([
      { columns: [[a, c], [b]] },
      { wide: 'synthesis' },
      { columns: [[d], []] },
    ])
  })

  it('한 열이면 저장 순서 그대로다', () => {
    expect(shape(layoutBlocks(entries(a, b, c), 1))).toEqual([{ columns: [[a, b, c]] }])
  })

  it('index 는 넘긴 목록에서의 자리', () => {
    const list = entries('synthesis', a, b, 'quick_actions', c)
    const items = layoutBlocks(list).flatMap((blk) => (blk.kind === 'wide' ? [blk.item] : blk.columns.flat()))
    expect(items).toHaveLength(list.length)
    for (const item of items) expect(list[item.index]).toBe(item.entry)
  })
})
