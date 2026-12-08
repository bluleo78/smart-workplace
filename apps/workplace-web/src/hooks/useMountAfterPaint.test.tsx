import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { MOUNT_FALLBACK_MS, useMountAfterPaint } from './useMountAfterPaint'

// WP-2531 — 켜진 첫 렌더는 false, 다음 프레임에 true, 꺼지면 다시 false(다음 열기 때 처음부터).
describe('useMountAfterPaint', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] })
  })
  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('꺼져 있으면 false, 켜진 첫 렌더와 첫 프레임까지도 false 이고 두 번째 프레임에 true 가 된다', () => {
    const { result, rerender } = renderHook(({ on }) => useMountAfterPaint(on), { initialProps: { on: false } })
    expect(result.current).toBe(false)
    rerender({ on: true })
    expect(result.current).toBe(false)
    act(() => { vi.advanceTimersToNextFrame() })
    expect(result.current).toBe(false)
    act(() => { vi.advanceTimersToNextFrame() })
    expect(result.current).toBe(true)
  })

  it('준비된 뒤 꺼져도 true 를 유지하고(닫힘 애니메이션 동안), 다시 켜면 즉시 false 에서 두 프레임 뒤 true 가 된다', () => {
    const { result, rerender } = renderHook(({ on }) => useMountAfterPaint(on), { initialProps: { on: true } })
    act(() => { vi.advanceTimersToNextFrame() })
    act(() => { vi.advanceTimersToNextFrame() })
    expect(result.current).toBe(true)
    rerender({ on: false })
    expect(result.current).toBe(true)
    rerender({ on: true })
    expect(result.current).toBe(false)
    act(() => { vi.advanceTimersToNextFrame() })
    expect(result.current).toBe(false)
    act(() => { vi.advanceTimersToNextFrame() })
    expect(result.current).toBe(true)
  })

  it('두 번째 프레임을 기다리는 중 언마운트하면 대기 중인 프레임 요청을 취소한다', () => {
    const spy = vi.spyOn(window, 'requestAnimationFrame')
    const cancel = vi.spyOn(window, 'cancelAnimationFrame')
    const { unmount } = renderHook(() => useMountAfterPaint(true))
    act(() => { vi.advanceTimersToNextFrame() }) // 첫 프레임 — 두 번째 프레임 요청이 걸린 상태
    expect(spy).toHaveBeenCalledTimes(2)
    const pendingId = spy.mock.results[1].value as number
    unmount()
    // 걸어 둔 두 번째 프레임 요청을 취소해야 언마운트 뒤 setState 가 돌지 않는다.
    expect(cancel).toHaveBeenCalledWith(pendingId)
  })

  it('프레임이 오지 않아도(백그라운드 탭) 정한 시간 뒤에는 true 가 된다', () => {
    vi.useRealTimers()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 0)
    const { result } = renderHook(() => useMountAfterPaint(true))
    act(() => { vi.advanceTimersByTime(MOUNT_FALLBACK_MS - 1) })
    expect(result.current).toBe(false)
    act(() => { vi.advanceTimersByTime(1) })
    expect(result.current).toBe(true)
  })
})
