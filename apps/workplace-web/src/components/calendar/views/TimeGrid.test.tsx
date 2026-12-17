// TimeGrid 접근성 테스트(WP-1906) — 날짜 열 이름·시간 칸 이름·로빙 tabIndex·키보드 조작.
import { act, fireEvent, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { HOUR_SLOT_PX, timedSegmentLabel } from '@/lib/calendar'
import { renderWithProviders } from '@/test/renderWithProviders'
import type { IssueDueMarker } from '@/types/calendar'

import { calendarEvent } from '../../../../e2e/factories/calendar.factory'
import { TimeGrid } from './TimeGrid'

const SLOT = /새 일정$/
const TODAY_10 = '11월 21일 토요일 10:00 새 일정'

const weekOf = (startDay: number) => Array.from({ length: 7 }, (_, i) => new Date(2026, 10, startDay + i))

function setup(withEvent = false) {
  const onCreateAt = vi.fn()
  const props = {
    // 2026-11-21 10:00~11:00 (KST) 타임드 일정 — 칸 위에 얹히는 블록 버튼
    events: withEvent ? [calendarEvent({ id: 1, title: '회의', startsAt: '2026-11-21T01:00:00Z', endsAt: '2026-11-21T02:00:00Z' })] : [],
    issueDues: [],
    anchor: new Date(2026, 10, 21),
    onCreateAt,
    onSelectEvent: vi.fn(),
    onSelectIssue: vi.fn(),
    testid: 'calendar-view-week',
  }
  const view = renderWithProviders(<TimeGrid {...props} days={weekOf(15)} />)
  const rerenderDays = (days: Date[]) => view.rerender(<TimeGrid {...props} days={days} />)
  return { onCreateAt, rerenderDays }
}

const slots = () => screen.getAllByRole('button', { name: SLOT })
const zeroTabSlots = () => slots().filter((c) => c.tabIndex === 0)

describe('TimeGrid 접근성', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 10, 21, 10))
  })
  afterEach(() => vi.useRealTimers())

  it('날짜 열·종일 칸이 group 이름을 가진다', () => {
    setup()
    expect(screen.getAllByRole('group', { name: /^11월 \d+일 .요일$/ })).toHaveLength(7)
    expect(screen.getByRole('group', { name: '11월 21일 토요일 종일' })).toBeInTheDocument()
  })

  it('시간 칸 168개, tabIndex 0 은 오늘 10시 하나', () => {
    setup()
    expect(slots()).toHaveLength(168)
    expect(zeroTabSlots()).toHaveLength(1)
    expect(zeroTabSlots()[0]).toHaveAccessibleName(TODAY_10)
  })

  it('방향키로 초점이 옮겨 가고 tabIndex 0 은 그 칸 하나', async () => {
    const user = userEvent.setup()
    setup()
    screen.getByRole('button', { name: TODAY_10 }).focus()
    await user.keyboard('{ArrowUp}')
    expect(document.activeElement).toHaveAccessibleName('11월 21일 토요일 09:00 새 일정')
    await user.keyboard('{ArrowLeft}')
    expect(document.activeElement).toHaveAccessibleName('11월 20일 금요일 09:00 새 일정')
    expect(zeroTabSlots()).toHaveLength(1)
    expect(zeroTabSlots()[0]).toBe(document.activeElement)
  })

  it('Enter·Space 는 그 칸 정각으로 onCreateAt(끝 인자 없음), Space 는 기본 동작을 막는다', async () => {
    const user = userEvent.setup()
    const { onCreateAt } = setup()
    screen.getByRole('button', { name: TODAY_10 }).focus()
    await user.keyboard('{ArrowUp}{ArrowLeft}{Enter}')
    expect(onCreateAt).toHaveBeenCalledTimes(1)
    const [start, end] = onCreateAt.mock.calls[0]
    expect(start.getDate()).toBe(20)
    expect(start.getHours()).toBe(9)
    expect(start.getMinutes()).toBe(0)
    expect(end).toBeUndefined()
    await user.keyboard(' ')
    expect(onCreateAt).toHaveBeenCalledTimes(2)
    const cell = document.activeElement as HTMLElement
    expect(fireEvent.keyDown(cell, { key: ' ' })).toBe(false)
  })

  it('Alt·Ctrl·Meta 와 함께 누른 키는 가로채지 않는다', () => {
    setup()
    const cell = screen.getByRole('button', { name: TODAY_10 })
    cell.focus()
    expect(fireEvent.keyDown(cell, { key: 'ArrowRight', altKey: true })).toBe(true)
    expect(document.activeElement).toBe(cell)
  })

  it('일정 블록 버튼의 Enter·방향키는 칸의 새 일정·이동을 일으키지 않는다', () => {
    const { onCreateAt } = setup(true)
    const block = screen.getByRole('button', { name: /회의/ })
    block.focus()
    fireEvent.keyDown(block, { key: 'Enter' })
    fireEvent.keyDown(block, { key: 'ArrowDown' })
    expect(onCreateAt).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(block)
  })

  it('날짜가 바뀌어 오늘이 없으면 첫 열 오전 8시가 유일한 Tab 정지점', () => {
    const { rerenderDays } = setup()
    rerenderDays(weekOf(22))
    expect(zeroTabSlots()).toHaveLength(1)
    expect(zeroTabSlots()[0]).toHaveAccessibleName('11월 22일 일요일 08:00 새 일정')
  })

  it('칸을 클릭하면 정각으로 열리고 그 칸이 초점 칸이 된다', async () => {
    const user = userEvent.setup()
    const { onCreateAt } = setup()
    const cell = screen.getByRole('button', { name: '11월 18일 수요일 15:00 새 일정' })
    await user.click(cell)
    expect(onCreateAt).toHaveBeenCalledTimes(1)
    expect(onCreateAt.mock.calls[0][0].getHours()).toBe(15)
    expect(cell.tabIndex).toBe(0)
    expect(zeroTabSlots()).toHaveLength(1)
  })

  it('마우스로 누른 칸에서 키를 쓰면 초점 링이 켜진다 — 클릭 초점에는 링이 없다가 키보드로 넘어오면 보인다', async () => {
    setup()
    const cell = screen.getByRole('button', { name: '11월 18일 수요일 15:00 새 일정' })
    // 마우스 클릭과 같은 초점 — jsdom 은 프로그램 초점도 :focus-visible 로 보므로 그 판정을 「아님」으로 바꿔 흉내 낸다.
    vi.spyOn(cell, 'matches').mockReturnValue(false)
    act(() => cell.focus())
    fireEvent.click(cell)
    expect(screen.queryByTestId('calendar-slot-focus-ring')).not.toBeInTheDocument()
    // 같은 칸에서 Enter — 초점은 그대로라 focus 이벤트 없이 키 입력만으로 링이 켜져야 한다.
    fireEvent.keyDown(cell, { key: 'Enter' })
    const ring = screen.getByTestId('calendar-slot-focus-ring')
    expect(ring.style.top).toBe(`${15 * HOUR_SLOT_PX}px`)
  })

  it('키보드로 칸에 초점이 가면 그 열에 초점 링 오버레이가 그 시각 위치로 뜨고, blur 뒤 사라진다', async () => {
    const user = userEvent.setup()
    setup(true)
    expect(screen.queryByTestId('calendar-slot-focus-ring')).not.toBeInTheDocument()
    // Tab 으로 들어가 키보드 초점(:focus-visible)이 되게 한다 — 로빙 정지점은 오늘 10시 칸.
    await user.tab()
    // 헤더·종일 칸의 버튼이 먼저 잡힐 수 있어 칸에 닿을 때까지 이동한다.
    for (let i = 0; i < 5 && document.activeElement?.getAttribute('aria-label') !== TODAY_10; i++) await user.tab()
    expect(document.activeElement).toHaveAccessibleName(TODAY_10)
    const ring = screen.getByTestId('calendar-slot-focus-ring')
    expect(ring.style.top).toBe(`${10 * HOUR_SLOT_PX}px`)
    expect(ring.closest('[data-testid="calendar-day-column"]')).toHaveAccessibleName('11월 21일 토요일')
    act(() => (document.activeElement as HTMLElement).blur())
    expect(screen.queryByTestId('calendar-slot-focus-ring')).not.toBeInTheDocument()
  })

  it('초점이 tabIndex=-1 칸에도 가면 그 칸이 로빙 초점 칸이 된다(리뷰 후속 1)', () => {
    setup()
    const cell = screen.getByRole('button', { name: '11월 18일 수요일 15:00 새 일정' })
    expect(cell.tabIndex).toBe(-1)
    act(() => cell.focus())
    expect(cell.tabIndex).toBe(0)
    expect(zeroTabSlots()).toHaveLength(1)
    expect(zeroTabSlots()[0]).toBe(cell)
    // 초점 링도 그 칸의 시각 위치로 따라간다 — 로빙 표식과 실제 초점이 어긋나지 않게.
    const ring = screen.getByTestId('calendar-slot-focus-ring')
    expect(ring.style.top).toBe(`${15 * HOUR_SLOT_PX}px`)
  })

  it('Enter 을 길게 누르면(ev.repeat) 한 번만 연다(리뷰 후속 3)', () => {
    const { onCreateAt } = setup()
    const cell = screen.getByRole('button', { name: TODAY_10 })
    cell.focus()
    fireEvent.keyDown(cell, { key: 'Enter' })
    fireEvent.keyDown(cell, { key: 'Enter', repeat: true })
    fireEvent.keyDown(cell, { key: 'Enter', repeat: true })
    expect(onCreateAt).toHaveBeenCalledTimes(1)
    // 반복 막음은 Enter·Space 만 — 방향키 길게 누르기(시간 이동)는 그대로여야 한다.
    fireEvent.keyDown(cell, { key: 'ArrowUp', repeat: true })
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: 'ArrowUp', repeat: true })
    expect(document.activeElement).toHaveAccessibleName('11월 21일 토요일 08:00 새 일정')
    expect(zeroTabSlots()).toHaveLength(1)
  })

  it('시각이 흘러도 Tab 정지점이 다른 칸으로 옮겨가지 않는다(리뷰 후속 2)', () => {
    const { rerenderDays } = setup()
    expect(zeroTabSlots()[0]).toHaveAccessibleName(TODAY_10)
    // 같은 날 안에서 시각이 한 시간 넘게 흘러도 기본 초점 칸은 그대로여야 한다(새 Date() 를 쓰면 11시로 옮겨 간다).
    vi.setSystemTime(new Date(2026, 10, 21, 11, 30))
    rerenderDays(weekOf(15))
    expect(zeroTabSlots()).toHaveLength(1)
    expect(zeroTabSlots()[0]).toHaveAccessibleName(TODAY_10)
  })
})

// 거절한 일정 표시(WP-2149) — 흐림·취소선(제목만)·「거절」 배지. 시간 블록·종일 칩 모두.
describe('TimeGrid 거절 일정 (WP-2149)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 10, 21, 10))
  })
  afterEach(() => vi.useRealTimers())

  function setupDeclined() {
    const onSelectEvent = vi.fn()
    const events = [
      calendarEvent({ id: 1, title: '수락 회의', myRsvpStatus: 'ACCEPTED', startsAt: '2026-11-21T01:00:00Z', endsAt: '2026-11-21T02:00:00Z' }),
      calendarEvent({ id: 2, title: '거절 회의', myRsvpStatus: 'DECLINED', startsAt: '2026-11-21T03:00:00Z', endsAt: '2026-11-21T04:00:00Z' }),
      calendarEvent({ id: 3, title: '거절 워크숍', myRsvpStatus: 'DECLINED', allDay: true, startsAt: '2026-11-20T15:00:00Z', endsAt: '2026-11-21T15:00:00Z' }),
    ]
    renderWithProviders(
      <TimeGrid events={events} issueDues={[]} anchor={new Date(2026, 10, 21)} onCreateAt={vi.fn()} onSelectEvent={onSelectEvent} onSelectIssue={vi.fn()} testid="calendar-view-week" days={weekOf(15)} />,
    )
    return { onSelectEvent, events }
  }

  it.each([
    ['2', /거절 회의/],
    ['3', /거절 워크숍/],
  ])('거절 일정 %s 는 흐리고 배지가 있으며 제목만 취소선', (id, title) => {
    setupDeclined()
    const block = screen.getByTestId(`calendar-event-${id}`)
    expect(block).toHaveClass('opacity-50')
    const badge = within(block).getByTestId('calendar-event-declined-badge')
    expect(badge).toBeInTheDocument()
    expect(within(block).getByText(title)).toHaveClass('line-through')
    expect(block).not.toHaveClass('line-through')
    expect(badge).not.toHaveClass('line-through')
  })

  it('수락한 일정은 그대로 보인다', () => {
    setupDeclined()
    const block = screen.getByTestId('calendar-event-1')
    expect(block).not.toHaveClass('opacity-50')
    expect(within(block).queryByTestId('calendar-event-declined-badge')).toBeNull()
    expect(block.querySelector('.line-through')).toBeNull()
  })

  it('거절 블록을 눌러도 그 일정이 열린다', () => {
    const { onSelectEvent, events } = setupDeclined()
    fireEvent.click(screen.getByTestId('calendar-event-2'))
    expect(onSelectEvent).toHaveBeenCalledWith(events[1])
  })
})

describe('종일 칸 최대 3줄(WP-2669)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 10, 21, 10))
  })
  afterEach(() => vi.useRealTimers())

  const allDay = (n: number) =>
    Array.from({ length: n }, (_, i) =>
      calendarEvent({ id: 100 + i, title: `종일 ${i + 1}`, allDay: true, startsAt: '2026-11-21T00:00:00+09:00', endsAt: '2026-11-22T00:00:00+09:00' }),
    )
  const dueMarkers = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ issueId: 500 + i, projectKey: 'WP', number: i + 1, title: `마감 ${i + 1}`, dueDate: '2026-11-21' }) as unknown as IssueDueMarker)

  function setupAllDay(eventCount: number, dueCount = 0) {
    const onCreateAt = vi.fn()
    const onSelectEvent = vi.fn()
    const onSelectIssue = vi.fn()
    renderWithProviders(
      <TimeGrid
        events={allDay(eventCount)}
        issueDues={dueMarkers(dueCount)}
        anchor={new Date(2026, 10, 21)}
        onCreateAt={onCreateAt}
        onSelectEvent={onSelectEvent}
        onSelectIssue={onSelectIssue}
        testid="calendar-view-week"
        days={weekOf(15)}
      />,
    )
    const cell = () => screen.getByRole('group', { name: '11월 21일 토요일 종일' })
    return { onCreateAt, onSelectEvent, cell }
  }

  it('3개면 전부 보이고 「+N」 이 없다', () => {
    const { cell } = setupAllDay(3)
    expect(within(cell()).getAllByTestId(/^calendar-event-/)).toHaveLength(3)
    expect(screen.queryByTestId('calendar-more-2026-11-21')).toBeNull()
  })

  it('4개면 2개와 「+2」', () => {
    const { cell } = setupAllDay(4)
    expect(within(cell()).getAllByTestId(/^calendar-event-/)).toHaveLength(2)
    expect(screen.getByTestId('calendar-more-2026-11-21')).toHaveTextContent('+2')
  })

  it('20개면 「+18」', () => {
    setupAllDay(20)
    expect(screen.getByTestId('calendar-more-2026-11-21')).toHaveTextContent('+18')
  })

  it('일정 2 + 마감 3 이면 일정 2개와 「일정·마감 이슈 3개 더 보기」', () => {
    const { cell } = setupAllDay(2, 3)
    expect(within(cell()).getAllByTestId(/^calendar-event-/)).toHaveLength(2)
    expect(screen.getByRole('button', { name: '11월 21일 일정·마감 이슈 3개 더 보기' })).toBeInTheDocument()
  })

  it('팝오버에 전체 5개가 나오고 항목을 누르면 닫히며 onSelectEvent', async () => {
    const user = userEvent.setup()
    const { onSelectEvent } = setupAllDay(5)
    await user.click(screen.getByTestId('calendar-more-2026-11-21'))
    const pop = screen.getByTestId('calendar-more-popover-2026-11-21')
    expect(within(pop).getAllByTestId(/^calendar-more-event-/)).toHaveLength(5)
    await user.click(within(pop).getAllByTestId(/^calendar-more-event-/)[4])
    expect(onSelectEvent).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('calendar-more-popover-2026-11-21')).toBeNull()
  })

  it('「+N」·팝오버 클릭은 onCreateAt 을 부르지 않는다', async () => {
    const user = userEvent.setup()
    const { onCreateAt } = setupAllDay(5)
    await user.click(screen.getByTestId('calendar-more-2026-11-21'))
    await user.click(screen.getByTestId('calendar-more-popover-2026-11-21'))
    expect(onCreateAt).not.toHaveBeenCalled()
  })
})

// 긴 제목 툴팁 (WP-2744) — 칩이 잘려도 호버(title)로 전체 제목을 읽는다.
describe('TimeGrid 긴 제목 툴팁 (WP-2744)', () => {
  const LONG = '긴 제목 '.repeat(20).trim()

  it('시간 블록 title 은 시각 라벨 + 제목, 종일 칩 title 은 제목이다', () => {
    const timed = calendarEvent({ id: 1, title: LONG, startsAt: '2026-11-21T01:00:00Z', endsAt: '2026-11-21T02:00:00Z' })
    const allDay = calendarEvent({ id: 2, title: LONG, allDay: true, startsAt: '2026-11-21T00:00:00+09:00', endsAt: '2026-11-22T00:00:00+09:00' })
    renderWithProviders(
      <TimeGrid events={[timed, allDay]} issueDues={[]} anchor={new Date(2026, 10, 21)} onCreateAt={vi.fn()} onSelectEvent={vi.fn()} onSelectIssue={vi.fn()} testid="calendar-view-week" days={weekOf(15)} />,
    )
    expect(screen.getByTestId('calendar-event-1')).toHaveAttribute('title', `${timedSegmentLabel(timed, new Date(2026, 10, 21))} ${LONG}`)
    expect(screen.getByTestId('calendar-event-2')).toHaveAttribute('title', LONG)
  })
})

// 그날 끝(24시)까지 이어지는 조각의 아래쪽 틈 (WP-2927 리뷰 후속) — 리뷰 지적은 화면 결과("24:00 줄보다 2px 위에서 끝난다")
// 였으므로 순수 함수가 아니라 렌더 결과를 재서 TimeGrid 까지 dayEnd 가 전달되는 것을 회귀로 잡는다.
describe('그날 끝까지 이어지는 조각은 틈 없이 그려진다 (WP-2927 리뷰 후속)', () => {
  it('자정 넘김 일정의 첫날 조각은 레이아웃 높이 그대로, 이어지는 날 조각·같은 날 일정은 2px 짧게', () => {
    const crossing = calendarEvent({ id: 1, title: '밤 회의', startsAt: '2026-11-20T13:00:00Z', endsAt: '2026-11-20T16:30:00Z' })
    const sameDay = calendarEvent({ id: 2, title: '오전 회의', startsAt: '2026-11-21T00:00:00Z', endsAt: '2026-11-21T01:00:00Z' })
    renderWithProviders(
      <TimeGrid events={[crossing, sameDay]} issueDues={[]} anchor={new Date(2026, 10, 21)} onCreateAt={vi.fn()} onSelectEvent={vi.fn()} onSelectIssue={vi.fn()} testid="calendar-view-week" days={weekOf(15)} />,
    )
    const [startDay, endDay] = screen.getAllByTestId('calendar-event-1')
    // 11/20 22:00~24:00 — 그날 24시까지 그려지는 조각이라 틈 없이 레이아웃 높이(48px)를 그대로 쓴다.
    expect(startDay.style.top).toBe(`${22 * HOUR_SLOT_PX}px`)
    expect(startDay.style.height).toBe(`${2 * HOUR_SLOT_PX}px`)
    // 11/21 00:00~01:30 — 날 안에서 끝나는 조각은 아래쪽으로 2px 줄어 틈이 생긴다.
    expect(endDay.style.top).toBe('0px')
    expect(endDay.style.height).toBe(`${1.5 * HOUR_SLOT_PX - 2}px`)
    // 같은 날 일정(09:00~10:00)도 기본 규칙 그대로 틈이 있다.
    expect(screen.getByTestId('calendar-event-2').style.height).toBe(`${HOUR_SLOT_PX - 2}px`)
  })
})

// 자정 직전 짧은 조각(WP-2947) — 최소 16px 를 지키려면 top 을 올려야 하고, 그 결과 블록과 그 아래 끝의 늘리기 손잡이가
// 24:00 줄 안에서 끝나는지 렌더 결과로 확인한다( handoff 리뷰 지적 1·2 — 0~4px 로 잘려 사라지거나 손잡이가 블록을 덮던 것).
describe('자정 직전 짧은 조각은 24:00 줄 안에서 끝난다 (WP-2947)', () => {
  it('23:50~24:00 조각은 16px 로 24:00 줄에서 끝나고 늘리기 손잡이도 그 안에 있다', () => {
    const toMidnight = calendarEvent({ id: 1, title: '밤 회의', startsAt: '2026-11-20T14:50:00Z', endsAt: '2026-11-20T15:00:00Z' })
    renderWithProviders(
      <TimeGrid events={[toMidnight]} issueDues={[]} anchor={new Date(2026, 10, 21)} onCreateAt={vi.fn()} onSelectEvent={vi.fn()} onSelectIssue={vi.fn()} onMoveEvent={vi.fn()} testid="calendar-view-week" days={weekOf(15)} />,
    )
    const block = screen.getByTestId('calendar-event-1')
    const top = parseInt(block.style.top, 10)
    const height = parseInt(block.style.height, 10)
    expect(height).toBe(16) // 남은 공간(8px)으로 잘리지 않고 최소 높이를 그대로 그린다
    expect(top + height).toBe(24 * HOUR_SLOT_PX) // 정확히 24:00 줄에서 끝난다
    // 아래쪽 늘리기 손잡이(h-1.5 = 6px)는 블록 아래 끝(bottom-0)에 붙고, 블록(16px)이 손잡이보다 커 블록 전체를 덮지 않는다.
    const handle = block.querySelector('[data-testid="calendar-event-resize-end"]')
    expect(handle).not.toBeNull()
    expect(handle?.className).toContain('bottom-0')
    expect(handle?.className).toContain('h-1.5')
    expect(height).toBeGreaterThanOrEqual(6)
  })
})
