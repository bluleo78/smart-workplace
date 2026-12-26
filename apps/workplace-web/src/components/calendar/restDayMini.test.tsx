/**
 * 작은 달력·모바일 목록 머리의 쉬는 날 색·공휴일 이름(WP-3033).
 */
import { render, screen, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { CalendarSidebar } from '@/components/calendar/CalendarSidebar'
import { MobileMiniCalendarPanel } from '@/components/calendar/MobileMiniCalendarPanel'
import { MobileAgendaView } from '@/components/calendar/views/MobileAgendaView'
import type { AgendaChunks } from '@/hooks/queries/useAgendaChunks'
import { holidaysByDate } from '@/lib/restDays'
import { renderScreen } from '@/test/renderScreen'
import { renderWithProviders } from '@/test/renderWithProviders'

const HOLIDAYS = holidaysByDate([{ date: '2026-12-25', name: '성탄절' }] as never)

// 쉬는 날 색 클래스 — td 에는 ui/calendar 가 오늘(text-accent-foreground)·달 밖(text-muted-foreground) 글자색도 붙인다.
// jsdom 은 CSS 우선순위를 못 재므로, 쉬는 날 색 클래스가 모두 not-data-[today]·not-data-[selected] 변형 뒤에 있어
// 오늘·고른 날 칸에는 걸리지 않음(= 충돌 클래스가 같은 칸에 함께 적용되지 않음)을 클래스 문자열로 단언한다.
const REST_COLOR = /text-(info|destructive)-text$/
// 구현과 글자를 공유하지 않고 온전한 클래스 글자로 단언한다 — 이어 붙인 문자열은 Tailwind 가 CSS 를 못 만드는 오류를 못 잡는다.
const TONE_CLASS = {
  info: 'not-data-[today=true]:not-data-[selected=true]:text-info-text',
  destructive: 'not-data-[today=true]:not-data-[selected=true]:text-destructive-text',
} as const
function restColors(td: Element | null): string[] {
  return (td?.className ?? '').split(/\s+/).filter((c) => REST_COLOR.test(c))
}
function expectGuarded(td: Element | null, tone: 'info' | 'destructive') {
  expect(restColors(td)).toEqual([TONE_CLASS[tone]])
}

const noop = () => {}
function renderMini(kind: 'panel' | 'sidebar', month: Date, holidays: ReturnType<typeof holidaysByDate>, selected = month) {
  if (kind === 'panel') {
    render(
      <MobileMiniCalendarPanel id="p" selected={selected} month={month} onMonthChange={noop} onSelect={noop} onEscape={noop} markedDates={[]} holidays={holidays} />,
    )
    return screen.getByTestId('calendar-mobile-mini')
  }
  renderScreen(
    <CalendarSidebar
      onNew={noop}
      anchor={selected}
      onSelectDate={noop}
      onMonthChange={noop}
      layers={{ hiddenCalendarIds: [], issueDues: true, invited: true }}
      onToggleLayer={noop}
      calendars={[]}
      onToggleCalendar={noop}
      onAddCalendar={noop}
      onEditCalendar={noop}
      onResetCalendar={noop}
      onAddTag={noop}
      onEditTag={noop}
      onDeleteTag={noop}
      onOpenTagFeed={noop}
      markedDates={[]}
      holidays={holidays}
    />,
    // 사이드바가 부르는 태그 목록·캘린더 목록(WP-3053 의 실패 안내용 조회) — 빈 목록
    {
      handlers: [
        http.get('/api/v1/calendar/tags', () => HttpResponse.json([])),
        http.get('/api/v1/calendars', () => HttpResponse.json([])),
      ],
    },
  )
  return screen.getByTestId('calendar-mini')
}

afterEach(() => {
  vi.useRealTimers()
})

describe.each(['panel', 'sidebar'] as const)('작은 달력(%s) 쉬는 날', (kind) => {
  // WP-3176: 본문 월 뷰 grid 와 구분되는 접근 이름
  it('grid 이름이 「미니 달력 yyyy년 M월」이다', () => {
    renderMini(kind, new Date(2026, 11, 10), HOLIDAYS)
    expect(screen.getByRole('grid', { name: '미니 달력 2026년 12월' })).toBeInTheDocument()
  })

  const day = (root: HTMLElement, n: string, month = 12) => within(root).getByRole('button', { name: new RegExp(`2026년 ${month}월 ${n}일`) })

  it('토요일 파랑·일요일과 공휴일 빨강이고 공휴일 버튼 이름에 이름이 붙는다', () => {
    // 오늘에는 「, 오늘」이 붙으므로(WP-3075) 실제 날짜가 12/24·12/25 인 날에도 이름 단언이 맞게 오늘을 12/10 으로 고정한다.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 11, 10, 12))
    const root = renderMini(kind, new Date(2026, 11, 10), HOLIDAYS)
    expectGuarded(day(root, '26').closest('td'), 'info')
    expectGuarded(day(root, '27').closest('td'), 'destructive')
    expectGuarded(day(root, '25').closest('td'), 'destructive')
    expect(day(root, '25')).toHaveAccessibleName('2026년 12월 25일 금요일 성탄절')
    expect(restColors(day(root, '24').closest('td'))).toEqual([])
    expect(day(root, '24')).toHaveAccessibleName('2026년 12월 24일 목요일')
  })

  it('공휴일인 토요일(2026-10-03)은 빨강 하나만 걸린다', () => {
    const root = renderMini(kind, new Date(2026, 9, 10), holidaysByDate([{ date: '2026-10-03', name: '개천절' }] as never))
    expectGuarded(day(root, '3', 10).closest('td'), 'destructive')
  })

  it('고른 날 칸에는 쉬는 날 색이 걸리지 않는다(채운 원 글자색 유지)', () => {
    const root = renderMini(kind, new Date(2026, 11, 1), HOLIDAYS, new Date(2026, 11, 26))
    const td = day(root, '26').closest('td')
    expect(td).toHaveAttribute('data-selected', 'true')
    // 색 클래스는 not-data-[selected=true] 뒤라 이 칸에서는 적용되지 않는다.
    expectGuarded(td, 'info')
  })

  it('오늘이 일요일이면 오늘 강조(accent)와 쉬는 날 색이 한 칸에 함께 적용되지 않는다', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 11, 27, 12)) // 일요일
    const root = renderMini(kind, new Date(2026, 11, 1), HOLIDAYS, new Date(2026, 11, 10))
    const td = day(root, '27').closest('td')
    expect(td).toHaveAttribute('data-today', 'true')
    expect(td?.className).toMatch(/\btext-(accent-foreground|primary)\b/) // 오늘 강조(사이드바 accent·패널 primary) — 이긴다
    expectGuarded(td, 'destructive') // not-data-[today=true] 뒤라 오늘 칸에는 적용되지 않는다
  })

  it('오늘이 공휴일인 토요일이어도 같다(오늘 강조 유지)', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 9, 3, 12))
    const root = renderMini(kind, new Date(2026, 9, 1), holidaysByDate([{ date: '2026-10-03', name: '개천절' }] as never), new Date(2026, 9, 10))
    const td = day(root, '3', 10).closest('td')
    expect(td).toHaveAttribute('data-today', 'true')
    expectGuarded(td, 'destructive')
  })

  it('달 밖 쉬는 날은 색을 지키고(변형이 muted 를 이긴다) 흐려진다', () => {
    // 2026-12 그리드 첫 칸은 11-29(일, 달 밖)
    const root = renderMini(kind, new Date(2026, 11, 10), HOLIDAYS)
    const td = day(root, '29', 11).closest('td')
    expect(td).toHaveAttribute('data-outside', 'true')
    expect(td?.className).toContain('text-muted-foreground') // ui/calendar 달 밖 기본
    expectGuarded(td, 'destructive')
    expect(td?.className).toContain('data-[outside=true]:opacity-60')
  })

  it('달 밖 평일은 색·흐림 변화가 없다', () => {
    const root = renderMini(kind, new Date(2026, 11, 10), HOLIDAYS)
    // 2027-01-01 은 달 밖 평일(금)
    const td = within(root).getByRole('button', { name: /2027년 1월 1일/ }).closest('td')
    expect(restColors(td)).toEqual([])
    expect(td?.className).not.toContain('data-[outside=true]:opacity-60')
  })
})

describe('MobileAgendaView 날짜 머리', () => {
  const agenda = {
    start: new Date(2026, 11, 20),
    days: [25, 26, 28].map((d) => ({ key: `2026-12-${d}`, day: new Date(2026, 11, d), items: [] })),
    count: 0,
    loadedRange: { from: '', to: '' },
    loadedChunks: 1,
    isLoading: false,
    isLoadingMore: false,
    isFetching: false,
    isError: false,
    isMorePaused: false,
    hasMore: false,
    autoPaused: false,
    loadMore: vi.fn(),
    retry: vi.fn(),
    reset: vi.fn(),
    scrollKey: 'k',
    topDay: null,
    setTopDay: vi.fn(),
  } as unknown as AgendaChunks

  it('공휴일 머리는 빨강+이름, 토요일은 파랑, 평일은 그대로다', () => {
    renderWithProviders(
      <MobileAgendaView agenda={agenda} now={new Date(2026, 11, 20, 9)} holidays={HOLIDAYS} onSelectEvent={vi.fn()} onSelectIssue={vi.fn()} />,
    )
    const head = (d: string) => screen.getByTestId(`calendar-agenda-day-2026-12-${d}`).firstElementChild
    expect(head('25')).toHaveClass('text-destructive-text')
    expect(head('25')).toHaveTextContent('성탄절')
    expect(head('26')).toHaveClass('text-info-text')
    expect(head('26')).not.toHaveTextContent('성탄절')
    expect(head('28')).toHaveClass('text-muted-foreground')
  })

  it('오늘 머리는 primary 강조를 지키고 쉬는 날 색을 입히지 않는다(이름은 보인다)', () => {
    renderWithProviders(
      <MobileAgendaView agenda={agenda} now={new Date(2026, 11, 25, 9)} holidays={HOLIDAYS} onSelectEvent={vi.fn()} onSelectIssue={vi.fn()} />,
    )
    const h = screen.getByTestId('calendar-agenda-day-2026-12-25').firstElementChild
    expect(h).toHaveClass('text-primary')
    expect(h).not.toHaveClass('text-destructive-text')
    expect(h).toHaveTextContent('성탄절')
  })
})
