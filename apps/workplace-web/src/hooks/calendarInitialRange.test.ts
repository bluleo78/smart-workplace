// @vitest-environment jsdom
// calendarQueryRanges·initialCalendarView — 캘린더 첫 진입 미리 요청과 페이지가 같은 범위를 쓰는지 지킨다 (WP-3215).
import { beforeEach, describe, expect, it } from 'vitest'

import { saveLastView, visibleRange } from '@/lib/calendar'
import { agendaChunkRange } from '@/lib/calendarAgenda'

import { calendarQueryRanges, holidayEndDateKey, initialCalendarView } from './calendarInitialRange'
import { AGENDA_MAX_CHUNKS } from './queries/useAgendaChunks'

const anchor = new Date(2026, 11, 22, 0, 0, 0)

describe('calendarQueryRanges', () => {
  it('desktop month: events 는 visibleRange, holidays 는 6주 그리드 날짜 키', () => {
    const r = calendarQueryRanges('month', anchor, false)
    expect(r.events).toEqual(visibleRange('month', anchor))
    expect(r.holidays).toEqual({ from: '2026-11-29', to: '2027-01-09' })
  })

  it('mobile agenda: events 없음, holidays 는 anchor ~ 마지막 청크 끝', () => {
    const r = calendarQueryRanges('agenda', anchor, true)
    expect(r.events).toBeNull()
    expect(r.holidays.from).toBe('2026-12-22')
    expect(r.holidays.to).toBe(holidayEndDateKey(agendaChunkRange(anchor, AGENDA_MAX_CHUNKS - 1).to))
  })

  it('mobile week: events 는 visibleRange', () => {
    expect(calendarQueryRanges('week', anchor, true).events).toEqual(visibleRange('week', anchor))
  })
})

describe('initialCalendarView', () => {
  const owner = { userId: 1, tenantId: 1 }
  beforeEach(() => localStorage.clear())

  it('저장값 없음 → desktop month / mobile agenda', () => {
    expect(initialCalendarView(owner, false)).toBe('month')
    expect(initialCalendarView(owner, true)).toBe('agenda')
  })

  it('알 수 없는 값 → 기본값, week 저장 → week', () => {
    localStorage.setItem('calendar.lastView.desktop:1:1', 'bogus')
    expect(initialCalendarView(owner, false)).toBe('month')
    saveLastView(owner, false, 'week')
    expect(initialCalendarView(owner, false)).toBe('week')
  })
})
