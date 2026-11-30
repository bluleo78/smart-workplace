// useNextCalendarEvent — 조회 범위(오늘·week 등) 밖 종일 일정을 날짜로 거르는지 고정한다(WP-2198, WP-2200).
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

describe('useNextCalendarEvent 조회 범위 필터', () => {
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

  it('range=week 는 주 시작 전날 종일을 뺀다', () => {
    expect(ids({ range: 'week' })).toEqual([2])
  })

  it('from 이 오늘·빈 문자열이어도 오늘로 걸러진다', () => {
    expect(ids({ from: '2026-11-30' })).toEqual([2])
    expect(ids({ from: '' })).toEqual([2])
  })
})
