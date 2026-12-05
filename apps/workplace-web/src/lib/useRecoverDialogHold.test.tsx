// 조치 창 유지 훅(WP-2438) — 열린 창이 자기 제출을 알린 뒤에만 "붙잡힘(held)" 이 되는지 본다.
import { act, renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { useRecoverDialogHold } from './useRecoverDialogHold'

describe('useRecoverDialogHold', () => {
  it('hold_unsentOpen_isNotHeld', () => {
    const { result } = renderHook(() => useRecoverDialogHold())
    act(() => result.current.open(3))
    expect(result.current.openRevision).toBe(3)
    expect(result.current.held).toBe(false)
  })

  it('hold_sentWhileOpen_isHeld', () => {
    const { result } = renderHook(() => useRecoverDialogHold())
    act(() => result.current.open(3))
    act(() => result.current.markSent())
    expect(result.current.held).toBe(true)
  })

  it('hold_close_keepsRetainedUntilRelease', () => {
    const { result } = renderHook(() => useRecoverDialogHold())
    act(() => result.current.open(3))
    act(() => result.current.markSent())
    act(() => result.current.close())
    // 닫혔으니 붙잡지는 않지만, 닫힘이 끝나기 전까지는 그려 둔다.
    expect(result.current.openRevision).toBeNull()
    expect(result.current.held).toBe(false)
    expect(result.current.retained).toBe(true)
    act(() => result.current.release())
    expect(result.current.retained).toBe(false)
  })

  it('hold_open_clearsPreviousSent', () => {
    const { result } = renderHook(() => useRecoverDialogHold())
    act(() => result.current.open(3))
    act(() => result.current.markSent())
    act(() => result.current.close())
    // 닫힘이 끝나기 전에 다시 열어도 이번 열림은 보내지 않은 창이다.
    act(() => result.current.open(4))
    expect(result.current.held).toBe(false)
    expect(result.current.retained).toBe(false)
  })

  it('hold_markSentWhileClosed_isNotHeld', () => {
    const { result } = renderHook(() => useRecoverDialogHold())
    act(() => result.current.markSent())
    expect(result.current.openRevision).toBeNull()
    expect(result.current.held).toBe(false)
    // 아무도 release 하지 않으므로 retained 로 남으면 안 된다.
    expect(result.current.retained).toBe(false)
  })

  it('hold_markSentAfterClose_staysCleared', () => {
    const { result } = renderHook(() => useRecoverDialogHold())
    act(() => result.current.open(3))
    act(() => result.current.close())
    // 보내지 않고 닫은 뒤 늦게 도착한 신호도 무시한다.
    act(() => result.current.markSent())
    expect(result.current.retained).toBe(false)
  })

  it('hold_closeWithoutSend_isNotRetained', () => {
    const { result } = renderHook(() => useRecoverDialogHold())
    act(() => result.current.open(3))
    act(() => result.current.close())
    expect(result.current.retained).toBe(false)
  })

  it('hold_functions_areStableAcrossRenders', () => {
    const { result } = renderHook(() => useRecoverDialogHold())
    const first = { open: result.current.open, close: result.current.close, release: result.current.release, markSent: result.current.markSent }
    act(() => result.current.open(1))
    act(() => result.current.markSent())
    expect(result.current.open).toBe(first.open)
    expect(result.current.close).toBe(first.close)
    expect(result.current.release).toBe(first.release)
    expect(result.current.markSent).toBe(first.markSent)
  })
})
