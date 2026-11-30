// useNextCalendarEvent — 기간이 오늘일 때(params 없음·range=today)만 어제 종일 일정을 날짜로 거르는지 고정한다(WP-2198).
// 쿼리 훅은 데이터만 돌려주도록 목으로 끊는다. vitest 는 TZ=Asia/Seoul.
import { renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { CalendarEvent } from '@/types/calendar'

const mockData: { events: CalendarEvent[] } = { events: [] }
vi.mock('@/hooks/queries/useVisibleCalendarEvents', () => ({
  useVisibleCalendarEvents: () => ({ data: mockData.events, isLoading: false, isError: false }),
}))

import { useNextCalendarEvent } from './summarize'

const ev = (id: number, startsAt: string, endsAt: string) =>
  ({ id, title: 't' + id, allDay: true, startsAt, endsAt }) as CalendarEvent

describe('useNextCalendarEvent 오늘 필터', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-30T03:00:00Z')) // KST 11/30 12:00
    // 어제 M365 종일(UTC 자정 저장) + 오늘 종일.
    mockData.events = [
      ev(1, '2026-11-29T00:00:00Z', '2026-11-30T00:00:00Z'),
      ev(2, '2026-11-30T00:00:00Z', '2026-12-01T00:00:00Z'),
    ]
  })
  afterEach(() => vi.useRealTimers())

  const ids = (params?: Record<string, unknown>) =>
    renderHook(() => useNextCalendarEvent(params)).result.current.events.map((e) => e.id)

  it('params 없음·range=today 는 어제 종일을 뺀다', () => {
    expect(ids()).toEqual([2])
    expect(ids({ range: 'today' })).toEqual([2])
  })

  it('range=week 는 거르지 않는다', () => {
    expect(ids({ range: 'week' })).toEqual([1, 2])
  })
})
