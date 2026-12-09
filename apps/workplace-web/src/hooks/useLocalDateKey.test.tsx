// 기기 날짜 구독(useLocalDateKey)이 화면 전체에 하나인지 본다(WP-2574 리뷰 후속) — 마운트 시각이 다른 두 구독자가
// 자정 뒤 같은 확인 시점에 함께 새 날짜로 바뀌어야 요약·오늘 일정 위젯이 서로 다른 날을 보이지 않는다.
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { useLocalDateKey } from './useLocalDateKey'

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 11, 8, 23, 59, 0))
})
afterEach(() => {
  vi.useRealTimers()
})

test('마운트 시각이 다른 두 구독자가 자정 뒤 같은 확인 시점에 함께 새 날짜로 바뀐다', () => {
  const first = renderHook(() => useLocalDateKey())
  // 두 번째 구독자는 30초 뒤에 붙는다 — 따로 타이머를 걸면 첫째보다 30초 늦게 바뀐다.
  act(() => {
    vi.advanceTimersByTime(30_000)
  })
  const second = renderHook(() => useLocalDateKey())
  expect(first.result.current).toBe('2026-12-08')
  expect(second.result.current).toBe('2026-12-08')
  // 23:59:30 → 첫 구독자의 확인 시점(23:59:00 + 60초 = 00:00:00) 직후로 간다.
  act(() => {
    vi.advanceTimersByTime(30_001)
  })
  expect(first.result.current).toBe('2026-12-09')
  expect(second.result.current).toBe('2026-12-09')
  first.unmount()
  second.unmount()
})

test('모든 구독자가 떠난 뒤 새로 붙으면 지금 날짜로 시작한다', () => {
  const first = renderHook(() => useLocalDateKey())
  expect(first.result.current).toBe('2026-12-08')
  first.unmount()
  // 아무도 구독하지 않는 동안 날짜가 넘어갔다(확인 타이머도 없다).
  vi.setSystemTime(new Date(2026, 11, 9, 9, 0, 0))
  const next = renderHook(() => useLocalDateKey())
  expect(next.result.current).toBe('2026-12-09')
  next.unmount()
})

test('탭이 다시 보이면 확인 주기를 기다리지 않고 바로 새 날짜로 바뀐다', () => {
  const hook = renderHook(() => useLocalDateKey())
  vi.setSystemTime(new Date(2026, 11, 9, 0, 0, 5))
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'))
  })
  expect(hook.result.current).toBe('2026-12-09')
  hook.unmount()
})
