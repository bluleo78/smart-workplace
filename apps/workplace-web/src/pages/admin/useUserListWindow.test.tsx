// 구성원 목록 창 렌더링 훅(WP-3292) — 행 높이가 역할 배지 줄바꿈으로 제각각이라 행마다 재는 판정을 가짜 요소로 지킨다.
// jsdom 은 레이아웃이 없어 clientHeight·getBoundingClientRect·ResizeObserver 를 흉내 낸다.
import { act, fireEvent, renderHook } from '@testing-library/react'
import type { FocusEvent } from 'react'
import { useEffect } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { useUserListWindow } from './useUserListWindow'

/** 흉내 낸 스크롤 영역 높이(px). */
const VIEWPORT_H = 800
/** 스크롤 내용 안에서 tbody 위에 있는 것(검색 칸·표 머리)의 높이(px). */
const HEAD_H = 40

/** 살아 있는 가짜 ResizeObserver 의 콜백 — resize() 가 한꺼번에 부른다. */
const observers = new Set<() => void>()

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      private readonly callback: () => void
      constructor(callback: () => void) {
        this.callback = callback
      }
      observe() {
        observers.add(this.callback)
      }
      disconnect() {
        observers.delete(this.callback)
      }
    },
  )
})
afterEach(() => {
  observers.clear()
  vi.unstubAllGlobals()
})

/** 크기 변화를 알린다. */
function resize() {
  act(() => observers.forEach((callback) => callback()))
}

/** 화면 순서의 행 키 n개. */
function makeKeys(n: number) {
  return Array.from({ length: n }, (_, i) => String(i + 1))
}

/** 스크롤 영역·표·tbody 를 흉내 낸다. 행은 draw 로 넣은 것만 있고 높이·표 폭은 테스트가 바꾼다. */
function makeDom() {
  const scrollEl = document.createElement('div')
  Object.defineProperty(scrollEl, 'clientHeight', { value: VIEWPORT_H })
  scrollEl.getBoundingClientRect = () => ({ top: 0 }) as DOMRect
  const scrollTo = vi.fn()
  scrollEl.scrollTo = scrollTo

  const table = document.createElement('table')
  const size = { width: 1000, head: HEAD_H }
  table.getBoundingClientRect = () => ({ width: size.width }) as DOMRect
  const bodyEl = table.createTBody()
  bodyEl.getBoundingClientRect = () => ({ top: size.head - scrollEl.scrollTop }) as DOMRect

  /** index 행을 heights[index] 높이로 그린 것처럼 tbody 를 다시 채운다. */
  function draw(heights: Record<number, number>) {
    bodyEl.replaceChildren(
      ...Object.keys(heights).map((index) => {
        const row = document.createElement('tr')
        row.setAttribute('data-index', index)
        row.getBoundingClientRect = () => ({ height: heights[Number(index)] }) as DOMRect
        return row
      }),
    )
  }
  return { scrollEl, bodyEl, size, scrollTo, draw }
}

/** 훅을 띄운다. commits 는 커밋된 렌더 수. */
function renderWindow(keys: string[], dom: ReturnType<typeof makeDom> | null) {
  const commits = { count: 0 }
  const hook = renderHook(() => {
    useEffect(() => {
      commits.count += 1
    })
    return useUserListWindow({ keys, scrollEl: dom?.scrollEl ?? null, bodyEl: dom?.bodyEl ?? null, resetKey: '' })
  })
  return { ...hook, commits }
}

/** i 번째 행의 간격(px). */
function gap(offsets: readonly number[], i: number) {
  return offsets[i + 1] - offsets[i]
}

describe('useUserListWindow', () => {
  test('100행이면 창을 켜지 않는다', () => {
    const { result } = renderWindow(makeKeys(100), null)
    expect(result.current.segments).toBeNull()
  })

  test('101행이면 첫 렌더부터 일부만 그린다', () => {
    const keys = makeKeys(101)
    const rendered: ReturnType<typeof useUserListWindow>['segments'][] = []
    renderHook(() => {
      const value = useUserListWindow({ keys, scrollEl: null, bodyEl: null, resetKey: '' })
      rendered.push(value.segments)
      return value
    })
    const first = rendered[0]!
    expect(first.filter((s) => s.kind === 'row').length).toBeGreaterThan(0)
    expect(first.filter((s) => s.kind === 'row').length).toBeLessThan(60)
    expect(first.at(-1)).toMatchObject({ kind: 'spacer', to: 101 })
  })

  test('높이가 다른 행은 잰 높이로 자리를 잡는다', () => {
    const dom = makeDom()
    dom.draw({ 0: 91, 1: 53, 2: 53 })
    const { result } = renderWindow(makeKeys(200), dom)
    expect(result.current.offsets[1]).toBe(91)
    expect(result.current.offsets[2]).toBe(144)
    expect(gap(result.current.offsets, 199)).toBe(53)
  })

  test('같은 높이로 다시 재도 다시 그리지 않는다', () => {
    const dom = makeDom()
    dom.draw({ 0: 91, 1: 53 })
    const { result, commits } = renderWindow(makeKeys(200), dom)
    expect(result.current.offsets[1]).toBe(91)
    const before = commits.count
    const offsets = result.current.offsets
    resize()
    resize()
    expect(commits.count).toBe(before)
    expect(result.current.offsets).toBe(offsets)
  })

  test('표 폭이 바뀌면 옛 높이를 버리고 다시 잰다', () => {
    const dom = makeDom()
    dom.draw({ 0: 91, 1: 53 })
    const { result } = renderWindow(makeKeys(200), dom)
    expect(gap(result.current.offsets, 0)).toBe(91)
    // 0번 행은 화면 밖으로 나갔고 1번 행만 남은 채 표 폭이 바뀐다.
    dom.draw({ 1: 65 })
    dom.size.width = 700
    resize()
    expect(gap(result.current.offsets, 0)).toBe(53)
    expect(gap(result.current.offsets, 1)).toBe(65)
  })

  test('위쪽 행이 어림값보다 크게 재어져도 보던 행의 자리를 지킨다', () => {
    const dom = makeDom()
    dom.draw({ 45: 53 })
    renderWindow(makeKeys(200), dom)
    const top = 53 * 50
    act(() => {
      dom.scrollEl.scrollTop = top
      fireEvent.scroll(dom.scrollEl)
    })
    dom.scrollTo.mockClear()
    dom.draw({ 45: 91 })
    resize()
    expect(dom.scrollTo).toHaveBeenCalledWith({ top: top + 38, behavior: 'instant' })
  })

  test('소수 배율의 1px 미만 높이 차이도 자리에 담는다', () => {
    const dom = makeDom()
    dom.draw({ 0: 52.6, 1: 52.6 })
    const { result } = renderWindow(makeKeys(200), dom)
    expect(result.current.offsets[2]).toBeCloseTo(105.2)
    expect(gap(result.current.offsets, 2)).toBeCloseTo(53)
  })

  test('표 위 검색 줄의 높이가 바뀌어도 보던 행의 자리를 지킨다', () => {
    const dom = makeDom()
    dom.draw({ 45: 53 })
    renderWindow(makeKeys(200), dom)
    const top = 53 * 50
    act(() => {
      dom.scrollEl.scrollTop = top
      fireEvent.scroll(dom.scrollEl)
    })
    dom.scrollTo.mockClear()
    dom.size.head += 40
    resize()
    expect(dom.scrollTo).toHaveBeenCalledWith({ top: top + 40, behavior: 'instant' })
  })

  test('초점 행과 그 앞뒤 행은 창 밖이어도 그린다', () => {
    const dom = makeDom()
    const { result } = renderWindow(makeKeys(200), dom)
    const row = document.createElement('tr')
    row.setAttribute('data-index', '150')
    const link = row.appendChild(document.createElement('a'))
    act(() => result.current.onFocusCapture({ target: link, currentTarget: row } as unknown as FocusEvent<HTMLElement>))
    const drawn = result.current.segments!.flatMap((s) => (s.kind === 'row' ? [s.index] : []))
    expect(drawn).toEqual(expect.arrayContaining([149, 150, 151]))
    expect(drawn).not.toContain(148)
  })
})
