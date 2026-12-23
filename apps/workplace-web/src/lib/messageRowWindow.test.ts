// 메시지 행 껍데기(WP-3282)의 접힘 상태 순수 함수 — 무엇을 접고 펼친 채 두는지, 같은 상태면 같은 객체인지 본다.
import { describe, expect, test } from 'vitest'

import {
  COLLAPSED_ROW_ESTIMATE_PX,
  collapseRows,
  EMPTY_MESSAGE_ROW_WINDOW,
  expandRows,
  type MessageRowWindow,
  REVEAL_RADIUS,
  ROW_CHUNK,
  rowsAround,
  syncMessageRowWindow,
} from './messageRowWindow'

/** from..to (양끝 포함) id 배열 — 오래된→최신 순. */
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i)
const collapsedIds = (s: MessageRowWindow) => [...s.collapsed.keys()].sort((a, b) => a - b)

const OFF = { active: false, fromStart: false, around: [] as number[] }
const ON = { active: true, fromStart: false, around: [] as number[] }

describe('syncMessageRowWindow', () => {
  test('정해진 값', () => {
    expect([COLLAPSED_ROW_ESTIMATE_PX, ROW_CHUNK, REVEAL_RADIUS]).toEqual([44, 8, 15])
  })

  test('꺼져 있으면 아무것도 접지 않고 가장 오래된 확정 id 만 기억한다', () => {
    const s = syncMessageRowWindow(EMPTY_MESSAGE_ROW_WINDOW, range(51, 100), OFF)
    expect(s.firstId).toBe(51)
    expect(s.collapsed.size).toBe(0)
  })

  test('켜지며 앞 페이지가 붙으면 더 오래된 행만 추정 높이로 접는다', () => {
    const off = syncMessageRowWindow(EMPTY_MESSAGE_ROW_WINDOW, range(51, 150), OFF)
    const on = syncMessageRowWindow(off, range(1, 150), ON)
    expect(collapsedIds(on)).toEqual(range(1, 50))
    expect(new Set(on.collapsed.values())).toEqual(new Set([44]))
    expect(on.firstId).toBe(1)
  })

  test('처음부터 켜진 채 시작하면 끝 15행만 펼친다', () => {
    const s = syncMessageRowWindow(EMPTY_MESSAGE_ROW_WINDOW, range(1, 150), ON)
    expect(collapsedIds(s)).toEqual(range(1, 135))
    expect(s.firstId).toBe(1)
  })

  test('처음부터 그리는 목록(fromStart)은 앞 15행만 펼친다', () => {
    const s = syncMessageRowWindow(EMPTY_MESSAGE_ROW_WINDOW, range(1, 150), { ...ON, fromStart: true })
    expect(collapsedIds(s)).toEqual(range(16, 150))
  })

  test('around 주변 ±15행은 처음부터 펼친다', () => {
    const s = syncMessageRowWindow(EMPTY_MESSAGE_ROW_WINDOW, range(1, 150), { ...ON, around: [70] })
    expect(collapsedIds(s)).toEqual([...range(1, 54), ...range(86, 135)])
  })

  test('around 가 여럿이면 각 주변을 펼치고, 없는 id 는 무시한다', () => {
    const s = syncMessageRowWindow(EMPTY_MESSAGE_ROW_WINDOW, range(1, 150), { ...ON, around: [30, 90, 999] })
    expect(collapsedIds(s)).toEqual([...range(1, 14), ...range(46, 74), ...range(106, 135)])
  })

  test('새 메시지·낙관 id·확정 교체는 접지 않는다', () => {
    const base = syncMessageRowWindow(EMPTY_MESSAGE_ROW_WINDOW, range(1, 150), ON)
    const arrived = syncMessageRowWindow(base, range(1, 151), ON)
    const sending = syncMessageRowWindow(arrived, [...range(1, 151), -1], ON)
    const confirmed = syncMessageRowWindow(sending, range(1, 152), ON)
    expect(collapsedIds(confirmed)).toEqual(range(1, 135))
  })

  test('다시 꺼지면 접힌 행이 없다', () => {
    const on = syncMessageRowWindow(EMPTY_MESSAGE_ROW_WINDOW, range(1, 150), ON)
    expect(syncMessageRowWindow(on, range(1, 150), OFF).collapsed.size).toBe(0)
  })

  test('바뀐 것이 없으면 같은 객체를 돌려준다', () => {
    const off = syncMessageRowWindow(EMPTY_MESSAGE_ROW_WINDOW, range(1, 50), OFF)
    expect(syncMessageRowWindow(off, range(1, 50), OFF)).toBe(off)
    const on = syncMessageRowWindow(EMPTY_MESSAGE_ROW_WINDOW, range(1, 150), ON)
    expect(syncMessageRowWindow(on, range(1, 150), ON)).toBe(on)
    expect(syncMessageRowWindow(EMPTY_MESSAGE_ROW_WINDOW, [], ON)).toBe(EMPTY_MESSAGE_ROW_WINDOW)
    expect(collapseRows(on, new Map())).toBe(on)
    expect(expandRows(on, [150])).toBe(on)
  })
})

describe('collapseRows · expandRows', () => {
  test('새 앞 페이지의 추정 높이는 접으며 잰 높이의 평균이다 — 이미 접힌 행은 두 번 세지 않는다', () => {
    const base = syncMessageRowWindow(EMPTY_MESSAGE_ROW_WINDOW, range(51, 100), OFF)
    const once = collapseRows(base, new Map([[51, 40], [52, 80]]))
    expect(once.collapsed.get(51)).toBe(40)
    expect(collapseRows(once, new Map([[51, 40]]))).toBe(once)
    const paged = syncMessageRowWindow(once, range(1, 100), ON)
    expect(paged.collapsed.get(1)).toBe(60)
  })

  test('낙관 id(음수)는 접지 않는다', () => {
    expect(collapseRows(EMPTY_MESSAGE_ROW_WINDOW, new Map([[-1, 40]]))).toBe(EMPTY_MESSAGE_ROW_WINDOW)
  })

  test('expandRows 는 준 행만 펼친다', () => {
    const on = syncMessageRowWindow(EMPTY_MESSAGE_ROW_WINDOW, range(1, 150), ON)
    const s = expandRows(on, [1, 2])
    expect(collapsedIds(s)).toEqual(range(3, 135))
  })
})

describe('rowsAround', () => {
  test('앞뒤 radius 행을 주고 끝에서는 잘린다', () => {
    const ids = range(1, 100)
    expect(rowsAround(ids, 50, 15)).toEqual(range(35, 65))
    expect(rowsAround(ids, 3, 15)).toEqual(range(1, 18))
    expect(rowsAround(ids, 99, 15)).toEqual(range(84, 100))
    expect(rowsAround(ids, 500, 15)).toEqual([])
  })
})
