import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { HEADER_NARROW_WIDTH, NARROW_WIDTH, useNarrowWidth } from './useNarrowWidth'

// 콜백을 붙들어 두었다가 테스트가 원하는 폭으로 직접 부르는 가짜 ResizeObserver
let fire: (width: number) => void = () => {}
function stubObserver() {
  vi.stubGlobal('ResizeObserver', class {
    constructor(cb: ResizeObserverCallback) {
      fire = (width) => cb([{ contentRect: { width, height: 100 } } as unknown as ResizeObserverEntry], this as unknown as ResizeObserver)
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  })
}
afterEach(() => vi.unstubAllGlobals())

it('NARROW_WIDTH 는 768 이다', () => expect(NARROW_WIDTH).toBe(768))

it('관측 전에는 모른다(null)', () => {
  stubObserver()
  const { result } = renderHook(() => useNarrowWidth(document.createElement('div')))
  expect(result.current).toBeNull()
})

it('요소가 없으면 null', () => {
  stubObserver()
  const { result } = renderHook(() => useNarrowWidth(null))
  expect(result.current).toBeNull()
})

it('판정이 같은 폭 변화에는 다시 그리지 않는다', () => {
  stubObserver()
  const el = document.createElement('div')
  let renders = 0
  const { result } = renderHook(() => { renders++; return useNarrowWidth(el) })
  act(() => fire(700))
  const after = renders
  act(() => fire(650))
  act(() => fire(500))
  act(() => fire(400))
  act(() => fire(300))
  expect(result.current).toBe(true)
  // 같은 값 갱신은 React 가 한 번 더 그린 뒤 건너뛸 수 있다 — 네 번의 변화가 네 번의 렌더로 이어지지 않으면 된다
  expect(renders).toBeLessThanOrEqual(after + 1)
})

it('767 은 좁고 768 은 넓다', () => {
  stubObserver()
  const el = document.createElement('div')
  const { result } = renderHook(() => useNarrowWidth(el))
  act(() => fire(767))
  expect(result.current).toBe(true)
  act(() => fire(768))
  expect(result.current).toBe(false)
})

it('threshold 를 주면 그 폭 미만이 좁다(머리 줄 기준 1000)', () => {
  stubObserver()
  expect(HEADER_NARROW_WIDTH).toBe(1000)
  const el = document.createElement('div')
  const { result } = renderHook(() => useNarrowWidth(el, HEADER_NARROW_WIDTH))
  act(() => fire(999))
  expect(result.current).toBe(true)
  act(() => fire(1000))
  expect(result.current).toBe(false)
})
