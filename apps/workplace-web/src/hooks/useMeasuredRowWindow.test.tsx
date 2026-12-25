// 행마다 높이를 재는 창 렌더링 공용 훅(WP-3574) — 구성원 목록에서 꺼내며 넓힌 것(항목별 어림 높이·여러 tbody·고정 범위·pinKey)만 지킨다.
// 그 밖의 재기·앵커 판정은 pages/admin/useUserListWindow.test.tsx 가 지킨다. jsdom 은 레이아웃이 없어 크기와 ResizeObserver 를 흉내 낸다.
import { act, fireEvent, renderHook } from '@testing-library/react'
import type { FocusEvent } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { useMeasuredRowWindow } from './useMeasuredRowWindow'

/** 흉내 낸 스크롤 영역 높이(px). */
const VIEWPORT_H = 800
/** 스크롤 내용 안에서 첫 tbody 위에 있는 것(표 머리 등)의 높이(px). */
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

/** 화면 순서의 항목 키 200개 — 창이 켜지는 수. */
const KEYS = Array.from({ length: 200 }, (_, i) => `k${i}`)

/** 스크롤 영역과 tbody 가 둘인 표를 흉내 낸다. 표 자체의 윗면은 스크롤 영역 위라, 첫 tbody 가 아닌 표를 기준으로 재면 어긋난다. */
function makeDom() {
  const scrollEl = document.createElement('div')
  Object.defineProperty(scrollEl, 'clientHeight', { value: VIEWPORT_H })
  scrollEl.getBoundingClientRect = () => ({ top: 0 }) as DOMRect
  const scrollTo = vi.fn()
  scrollEl.scrollTo = scrollTo

  const size = { head: HEAD_H }
  const table = document.createElement('table')
  table.getBoundingClientRect = () => ({ top: -scrollEl.scrollTop, width: 1000 }) as DOMRect
  const bodies = [table.createTBody(), table.appendChild(document.createElement('tbody'))]
  bodies[0].getBoundingClientRect = () => ({ top: size.head - scrollEl.scrollTop }) as DOMRect
  // 둘째 tbody 는 size.head 를 따라 움직이지 않는다 — 첫 tbody 가 아닌 것을 기준으로 재면 윗면 테스트가 실패하게.
  bodies[1].getBoundingClientRect = () => ({ top: 5000 - scrollEl.scrollTop }) as DOMRect

  /** body 번째 tbody 를 index 행을 heights[index] 높이로 그린 것처럼 다시 채운다. */
  function draw(body: 0 | 1, heights: Record<number, number>) {
    bodies[body].replaceChildren(
      ...Object.keys(heights).map((index) => {
        const row = document.createElement('tr')
        row.setAttribute('data-index', index)
        row.getBoundingClientRect = () => ({ height: heights[Number(index)] }) as DOMRect
        return row
      }),
    )
  }
  return { scrollEl, table, size, scrollTo, draw }
}

/** 훅을 띄운다. */
function renderWindow({
  dom = null,
  estimate = 53,
  pinNeighbors,
}: { dom?: ReturnType<typeof makeDom> | null; estimate?: number | readonly number[]; pinNeighbors?: number } = {}) {
  return renderHook(() =>
    useMeasuredRowWindow({ keys: KEYS, scrollEl: dom?.scrollEl ?? null, bodyEl: dom?.table ?? null, estimate, resetKey: '', pinNeighbors }),
  )
}

/** 지금 그리는 항목 번호들. */
function drawnRows(segments: ReturnType<typeof useMeasuredRowWindow>['segments']) {
  return segments!.flatMap((s) => (s.kind === 'row' ? [s.index] : []))
}

/** index 번 항목의 링크에 초점이 들어온 것처럼 알린다. */
function focusRow(onFocusCapture: (e: FocusEvent<HTMLElement>) => void, index: number) {
  const row = document.createElement('tr')
  row.setAttribute('data-index', String(index))
  const link = row.appendChild(document.createElement('a'))
  act(() => onFocusCapture({ target: link, currentTarget: row } as unknown as FocusEvent<HTMLElement>))
}

describe('useMeasuredRowWindow', () => {
  test('어림 높이를 배열로 주면 안 잰 항목의 간격은 자기 어림값이다', () => {
    const estimate = KEYS.map((_, i) => (i % 3 === 0 ? 30 : 70))
    const { result } = renderWindow({ estimate })
    const gaps = result.current.offsets.slice(1).map((end, i) => end - result.current.offsets[i])
    expect(gaps).toEqual(estimate)
  })

  test('표를 주면 두 tbody 의 행을 모두 잰다', () => {
    const dom = makeDom()
    dom.draw(0, { 0: 91 })
    dom.draw(1, { 1: 65 })
    const { result } = renderWindow({ dom })
    expect(result.current.offsets[1]).toBe(91)
    expect(result.current.offsets[2]).toBe(156)
  })

  test('표를 주면 첫 tbody 윗면을 항목 시작 위치로 삼는다', () => {
    const dom = makeDom()
    dom.draw(0, { 45: 53 })
    renderWindow({ dom })
    const top = 53 * 50
    act(() => {
      dom.scrollEl.scrollTop = top
      fireEvent.scroll(dom.scrollEl)
    })
    dom.scrollTo.mockClear()
    // 첫 tbody 위의 머리가 40px 높아지면 그만큼 따라 내려간다.
    dom.size.head += 40
    resize()
    expect(dom.scrollTo).toHaveBeenCalledWith({ top: top + 40, behavior: 'instant' })
  })

  test('pinNeighbors 만큼 초점 항목의 앞뒤를 함께 그린다', () => {
    const { result } = renderWindow({ dom: makeDom(), pinNeighbors: 3 })
    focusRow(result.current.onFocusCapture, 150)
    const drawn = drawnRows(result.current.segments)
    expect(drawn).toEqual(expect.arrayContaining([147, 148, 149, 150, 151, 152, 153]))
    expect(drawn).not.toContain(146)
    expect(drawn).not.toContain(154)
  })

  test('pinKey 로 고정하면 창 밖 항목도 그린다', () => {
    const { result } = renderWindow({ dom: makeDom() })
    expect(drawnRows(result.current.segments)).not.toContain(150)
    act(() => result.current.pinKey(KEYS[150]))
    expect(drawnRows(result.current.segments)).toContain(150)
  })
})
