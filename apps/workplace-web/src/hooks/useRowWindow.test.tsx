// useRowWindow — 스크롤 영역에서 보이는 행 범위를 구독하는 훅 테스트 (WP-2241).
// jsdom 은 레이아웃이 없으니 clientHeight·scrollTop 을 Object.defineProperty 로 흉내 낸 div 를 넘긴다.
import { act, renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { prefixOffsets, ROW_WINDOW_OVERSCAN_PX } from '@/lib/rowWindow'

import { useRowWindow } from './useRowWindow'

/** clientHeight·scrollTop 을 가진 스크롤 영역 대역. scrollTop 은 나중에 바꿀 수 있다. */
function makeScrollEl(clientHeight: number, scrollTop = 0): HTMLDivElement {
  const el = document.createElement('div')
  let top = scrollTop
  Object.defineProperty(el, 'clientHeight', { configurable: true, get: () => clientHeight })
  Object.defineProperty(el, 'scrollTop', { configurable: true, get: () => top, set: (v: number) => (top = v) })
  return el
}

/** 균일 40px 행 150개. */
const OFFSETS = prefixOffsets(Array.from({ length: 150 }, () => 40))

/** 스크롤 위치를 바꾸고 scroll 이벤트를 쏜다. */
function scrollTo(el: HTMLElement, top: number) {
  act(() => {
    el.scrollTop = top
    el.dispatchEvent(new Event('scroll'))
  })
}

describe('useRowWindow', () => {
  it('enabled=false 이면 null(전부 그린다)', () => {
    const el = makeScrollEl(600)
    const { result } = renderHook(() => useRowWindow(el, OFFSETS, false, 0))
    expect(result.current).toBeNull()
  })

  it('scrollEl 이 없으면 null', () => {
    const { result } = renderHook(() => useRowWindow(null, OFFSETS, true, 0))
    expect(result.current).toBeNull()
  })

  it('clientHeight 가 0 이면 null', () => {
    const el = makeScrollEl(0)
    const { result } = renderHook(() => useRowWindow(el, OFFSETS, true, 0))
    expect(result.current).toBeNull()
  })

  it('맨 위: 뷰포트 + overscan 만큼의 행까지 그린다', () => {
    const el = makeScrollEl(600)
    const { result } = renderHook(() => useRowWindow(el, OFFSETS, true, 0))
    // ceil((600 + ROW_WINDOW_OVERSCAN_PX) / 40) = 25
    expect(ROW_WINDOW_OVERSCAN_PX).toBe(400)
    expect(result.current).toEqual({ start: 0, end: 25 })
  })

  it('headOffset(thead 높이)만큼 뺀 위치로 계산한다', () => {
    const el = makeScrollEl(600, 2040)
    const { result } = renderHook(() => useRowWindow(el, OFFSETS, true, 40))
    // 실효 scrollTop 2000 → 구간 [1600, 3000) → 행 40..75
    expect(result.current).toEqual({ start: 40, end: 75 })
  })

  it('scroll 이벤트로 범위가 바뀐다', () => {
    const el = makeScrollEl(600)
    const { result } = renderHook(() => useRowWindow(el, OFFSETS, true, 0))
    scrollTo(el, 2000)
    // 구간 [1600, 3000) → 행 40..75
    expect(result.current).toEqual({ start: 40, end: 75 })
  })

  it('같은 범위가 되는 작은 스크롤은 결과 객체가 동일 참조다', () => {
    const el = makeScrollEl(600, 5)
    const { result } = renderHook(() => useRowWindow(el, OFFSETS, true, 0))
    const before = result.current
    scrollTo(el, 10) // 둘 다 start 0, end 26
    expect(result.current).toBe(before)
  })

  it('offsets 가 바뀌면 다시 계산한다', () => {
    const el = makeScrollEl(600)
    const { result, rerender } = renderHook(({ o }) => useRowWindow(el, o, true, 0), {
      initialProps: { o: OFFSETS },
    })
    expect(result.current).toEqual({ start: 0, end: 25 })
    rerender({ o: prefixOffsets(Array.from({ length: 150 }, () => 80)) })
    expect(result.current).toEqual({ start: 0, end: 13 }) // ceil(1000/80)
  })

  it('resetKey 가 바뀌면 offsets 가 같아도 지금 스크롤 위치로 범위를 다시 계산한다', () => {
    const el = makeScrollEl(600, 2000)
    const { result, rerender } = renderHook(({ k }) => useRowWindow(el, OFFSETS, true, 0, k), {
      initialProps: { k: 'a' },
    })
    expect(result.current).toEqual({ start: 40, end: 75 })
    el.scrollTop = 0 // scroll 이벤트 없이 위치만 바뀐다
    rerender({ k: 'b' })
    expect(result.current).toEqual({ start: 0, end: 25 })
  })

  it('unmount 하면 달았던 scroll 리스너를 같은 함수로 뗀다', () => {
    const el = makeScrollEl(600)
    const add = vi.spyOn(el, 'addEventListener')
    const remove = vi.spyOn(el, 'removeEventListener')
    const { unmount } = renderHook(() => useRowWindow(el, OFFSETS, true, 0))
    const added = add.mock.calls.find(([type]) => type === 'scroll')
    expect(added).toBeDefined()
    expect(remove).not.toHaveBeenCalledWith('scroll', added![1])
    unmount()
    // 달 때 쓴 핸들러 그대로 떼야 실제로 해제된다(다른 함수를 넘기면 리스너가 남는다).
    expect(remove).toHaveBeenCalledWith('scroll', added![1])
  })
})
