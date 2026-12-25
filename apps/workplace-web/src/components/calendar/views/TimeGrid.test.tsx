// TimeGrid 접근성 테스트(WP-1906) — 날짜 열 이름·시간 칸 이름·로빙 tabIndex·키보드 조작.
import { act, fireEvent, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { HOUR_SLOT_PX, timedSegmentLabel, workWeekDays } from '@/lib/calendar'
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

  it('종일 줄 칩·마감·+N 은 24px(h-6)이고 줄 높이는 1.5rem 이다 (WP-3177)', () => {
    const { cell } = setupAllDay(1, 3)
    const el = cell()
    expect(el.querySelector('[data-testid^="calendar-event-"]')).toHaveClass('h-6')
    expect(el.querySelector('[data-testid^="calendar-issue-due-"]')).toHaveClass('h-6')
    expect(el.querySelector('[data-testid^="calendar-more-"]')).toHaveClass('h-6')
    // 종일 칸(group) 자체가 줄 그리드다
    expect(el.style.gridAutoRows).toBe('1.5rem')
    expect(el.style.rowGap).toBe('0.125rem')
  })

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

// 여러 날 종일 일정 막대 (WP-3024) — 종일 줄 위 겹층에 하나의 막대로 그리고, 칸은 막대 줄만큼 위를 비운다.
describe('여러 날 종일 일정 막대 (WP-3024)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 10, 21, 10))
  })
  afterEach(() => {
    vi.useRealTimers()
    // 끌기 테스트가 심은 elementsFromPoint 를 걷는다(jsdom 엔 원래 없다).
    delete (document as { elementsFromPoint?: unknown }).elementsFromPoint
  })

  const multi = (id: number, title: string, from: string, to: string) =>
    calendarEvent({ id, title, allDay: true, startsAt: `${from}T00:00:00+09:00`, endsAt: `${to}T00:00:00+09:00` })
  const oneDay = (id: number, title: string, day: string, next: string) => multi(id, title, day, next)
  const cellOf = (label: string) => screen.getByRole('group', { name: `${label} 종일` })

  function setupBars(events: ReturnType<typeof calendarEvent>[], extra: Record<string, unknown> = {}) {
    const onSelectEvent = vi.fn()
    renderWithProviders(
      <TimeGrid
        events={events}
        issueDues={[]}
        anchor={new Date(2026, 10, 21)}
        onCreateAt={vi.fn()}
        onSelectEvent={onSelectEvent}
        onSelectIssue={vi.fn()}
        testid="calendar-view-week"
        days={weekOf(15)}
        {...extra}
      />,
    )
    return { onSelectEvent }
  }

  it('3일 종일 일정은 막대 하나(제목 한 번)이고 3칸에 걸친다', () => {
    setupBars([multi(1, '출장', '2026-11-17', '2026-11-20')])
    const bar = screen.getByTestId('calendar-event-1')
    expect(screen.getAllByTestId('calendar-event-1')).toHaveLength(1)
    expect(screen.getAllByText('출장')).toHaveLength(1)
    expect(bar.style.gridColumn).toBe('3 / span 3')
    expect(bar).not.toHaveAttribute('data-continues-before')
    expect(bar).not.toHaveAttribute('data-continues-after')
  })

  it('막대 접근 이름에 일정의 실제 날짜 범위가 들어간다', () => {
    setupBars([multi(1, '출장', '2026-11-17', '2026-11-20'), multi(2, '이틀', '2026-11-16', '2026-11-18')])
    expect(screen.getByRole('button', { name: /11월 17일 \(화\) – 11월 19일 \(목\)/ })).toBe(screen.getByTestId('calendar-event-1'))
    expect(screen.getByTestId('calendar-event-2')).toHaveAccessibleName(/11월 16일 \(월\) – 11월 17일 \(화\)/)
  })

  it('앞 주에서 이어지는 일정은 앞 이어짐 표시만 단다', () => {
    setupBars([multi(1, '장기 출장', '2026-11-12', '2026-11-17')])
    const bar = screen.getByTestId('calendar-event-1')
    expect(bar).toHaveAttribute('data-continues-before', 'true')
    expect(bar).not.toHaveAttribute('data-continues-after')
    expect(within(bar).getByText('앞에서 이어짐')).toBeInTheDocument()
    expect(within(bar).queryByText('뒤로 이어짐')).toBeNull()
    expect(bar.style.gridColumn).toBe('1 / span 2')
  })

  // 막대는 날짜 칸 밖 겹층이라, 초점을 돌려줄 종일 칸을 페이지가 이 속성으로 찾는다.
  it('막대는 덮는 첫 보이는 날을 data-opener-day 로 알린다 (WP-3611)', () => {
    setupBars([multi(1, '출장', '2026-11-17', '2026-11-20')])
    expect(screen.getByTestId('calendar-event-1')).toHaveAttribute('data-opener-day', '2026-11-17')
  })

  it('앞 주에서 이어진 막대는 보이는 첫날을 알린다 (WP-3611)', () => {
    setupBars([multi(1, '장기 출장', '2026-11-12', '2026-11-17')])
    expect(screen.getByTestId('calendar-event-1')).toHaveAttribute('data-opener-day', '2026-11-15')
  })

  it('막대를 누르면 onSelectEvent 가 그 일정으로 한 번 불린다', async () => {
    const user = userEvent.setup()
    const e = multi(1, '출장', '2026-11-17', '2026-11-20')
    const { onSelectEvent } = setupBars([e])
    await user.click(screen.getByTestId('calendar-event-1'))
    expect(onSelectEvent).toHaveBeenCalledTimes(1)
    expect(onSelectEvent.mock.calls[0][0].id).toBe(1)
  })

  it('막대 2줄을 덮는 날은 하루 일정 2개가 칩 없이 「+2」 가 되고, 막대 없는 날은 칩 2개다', () => {
    setupBars([
      multi(1, '막대 A', '2026-11-16', '2026-11-18'),
      multi(2, '막대 B', '2026-11-16', '2026-11-18'),
      oneDay(3, '하루 1', '2026-11-16', '2026-11-17'),
      oneDay(4, '하루 2', '2026-11-16', '2026-11-17'),
      oneDay(5, '하루 3', '2026-11-19', '2026-11-20'),
      oneDay(6, '하루 4', '2026-11-19', '2026-11-20'),
    ])
    const covered = cellOf('11월 16일 월요일')
    expect(within(covered).queryByTestId('calendar-event-3')).toBeNull()
    expect(within(covered).queryByTestId('calendar-event-4')).toBeNull()
    expect(screen.getByTestId('calendar-more-2026-11-16')).toHaveTextContent('+2')
    const free = cellOf('11월 19일 목요일')
    expect(within(free).getAllByTestId(/^calendar-event-/)).toHaveLength(2)
    expect(screen.queryByTestId('calendar-more-2026-11-19')).toBeNull()
  })

  it('첫째 줄 막대가 끝난 날, 둘째 줄 막대만 지나는 날 하루 일정 2개는 칩 2개·「+N」 없음', () => {
    setupBars([
      // A 가 먼저 시작해 첫째 줄(lane 0), B 는 겹쳐 둘째 줄(lane 1)로 배치된다.
      multi(1, '막대 A', '2026-11-15', '2026-11-18'),
      multi(2, '막대 B', '2026-11-16', '2026-11-21'),
      oneDay(3, '하루 1', '2026-11-19', '2026-11-20'),
      oneDay(4, '하루 2', '2026-11-19', '2026-11-20'),
    ])
    const cell = cellOf('11월 19일 목요일')
    expect(within(cell).getAllByTestId(/^calendar-event-/)).toHaveLength(2)
    expect(screen.queryByTestId('calendar-more-2026-11-19')).toBeNull()
    // 막대 B(둘째 줄)가 지나는 자리만 자리표로 비운다 — 칩은 1·3번째 줄에 자동 배치된다.
    const holders = cell.querySelectorAll('[aria-hidden="true"][data-bar-lane]')
    expect(holders).toHaveLength(1)
    expect(holders[0]).toHaveAttribute('data-bar-lane', '1')
    expect((holders[0] as HTMLElement).style.gridRow).toBe('2')
  })

  it('겹치는 여러 날 일정 3개 — 셋째는 막대 대신 덮는 날마다 칸 안 칩으로 남는다', () => {
    setupBars([
      multi(1, 'A', '2026-11-16', '2026-11-19'),
      multi(2, 'B', '2026-11-16', '2026-11-19'),
      multi(3, 'C', '2026-11-16', '2026-11-19'),
    ])
    expect(within(screen.getByTestId('calendar-allday-bars')).queryByTestId('calendar-event-3')).toBeNull()
    for (const label of ['11월 16일 월요일', '11월 17일 화요일', '11월 18일 수요일']) {
      expect(within(cellOf(label)).getByTestId('calendar-event-3')).toBeInTheDocument()
    }
  })

  it('반복 종일 일정은 회차마다 다른 막대 testid 를 가진다', () => {
    const a = { ...multi(7, '반복', '2026-11-16', '2026-11-18'), occurrenceDate: '2026-11-16' }
    const b = { ...multi(7, '반복', '2026-11-18', '2026-11-20'), occurrenceDate: '2026-11-18' }
    setupBars([a, b])
    expect(screen.getByTestId('calendar-event-7-2026-11-16')).toBeInTheDocument()
    expect(screen.getByTestId('calendar-event-7-2026-11-18')).toBeInTheDocument()
  })

  // 막대를 눌러 끌고(미리보기로 막대가 언마운트된다) 끌기 중 상태까지 진행하는 도우미 — 잡은 막대를 미리 눌러 초점을 둔다.
  function pressAndDragBar(extra: Record<string, unknown> = {}) {
    setupBars([multi(1, '출장', '2026-11-17', '2026-11-20')], { onMoveEvent: vi.fn(), canMoveEvent: () => true, ...extra })
    const bar = screen.getByTestId('calendar-event-1')
    const grid = screen.getByTestId('calendar-allday-bars')
    grid.getBoundingClientRect = () => ({ left: 0, width: 700, top: 0, height: 20, right: 700, bottom: 20, x: 0, y: 0, toJSON: () => ({}) })
    bar.focus()
    const target = cellOf('11월 19일 목요일')
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: () => [target] })
    const at = (x: number) => ({ pointerId: 1, pointerType: 'mouse', button: 0, buttons: 1, clientX: x, clientY: 10 })
    fireEvent.pointerDown(bar, at(350))
    fireEvent.pointerMove(bar, at(380))
    fireEvent.pointerMove(bar, at(450))
    return { bar, at }
  }

  it('막대를 끌어 놓은 뒤 초점이 그 일정의 막대로 돌아온다(미리보기로 바뀌며 눌렀던 막대가 언마운트된다)', () => {
    const { bar, at } = pressAndDragBar()
    expect(bar.isConnected).toBe(false)
    fireEvent.pointerUp(document.body, at(450))
    expect(document.activeElement).toBe(screen.getByTestId('calendar-event-1'))
  })

  it('옮긴 뒤 저장 응답으로 일정이 다른 칸에 다시 그려져도(다른 요소) 초점이 그 일정 요소로 간다', () => {
    const before = [oneDay(4, '옮길 일정', '2026-11-21', '2026-11-22')]
    const props = { issueDues: [], anchor: new Date(2026, 10, 21), onCreateAt: vi.fn(), onSelectEvent: vi.fn(), onSelectIssue: vi.fn(), testid: 'calendar-view-week', onMoveEvent: vi.fn(), canMoveEvent: () => true }
    const view = renderWithProviders(<TimeGrid {...props} events={before} days={weekOf(15)} />)
    const chip = screen.getByTestId('calendar-event-4')
    chip.focus()
    const target = cellOf('11월 17일 화요일')
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: () => [target] })
    const at = (x: number) => ({ pointerId: 1, pointerType: 'mouse', button: 0, buttons: 1, clientX: x, clientY: 10 })
    fireEvent.pointerDown(chip, at(650))
    fireEvent.pointerMove(chip, at(620))
    fireEvent.pointerMove(chip, at(250))
    fireEvent.pointerUp(document.body, at(250))
    // 저장 응답: 일정이 17일 칸으로 옮겨져 새 요소로 그려진다 — 초점이 body 로 떨어졌다가 되찾아야 한다.
    view.rerender(<TimeGrid {...props} events={[oneDay(4, '옮길 일정', '2026-11-17', '2026-11-18')]} days={weekOf(15)} />)
    const moved = screen.getByTestId('calendar-event-4')
    expect(moved).not.toBe(chip)
    expect(cellOf('11월 17일 화요일').contains(moved)).toBe(true)
    expect(document.activeElement).toBe(moved)
  })

  it('조각이 둘인 자정 넘김 일정의 둘째 조각을 끌어 놓으면 초점이 잡은 쪽(둘째) 조각으로 돌아온다', () => {
    setupBars(
      [calendarEvent({ id: 9, title: '야근', startsAt: '2026-11-17T22:00:00+09:00', endsAt: '2026-11-18T02:00:00+09:00' })],
      { onMoveEvent: vi.fn(), canMoveEvent: () => true },
    )
    const pieces = screen.getAllByTestId('calendar-event-9')
    expect(pieces).toHaveLength(2)
    const second = pieces[1]
    second.focus()
    const target = document.querySelector<HTMLElement>('[data-move-day="2026-11-20"][data-move-kind="grid"]')!
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: () => [target] })
    const at = (x: number) => ({ pointerId: 1, pointerType: 'mouse', button: 0, buttons: 1, clientX: x, clientY: 600 })
    fireEvent.pointerDown(second, at(200))
    fireEvent.pointerMove(second, at(230))
    fireEvent.pointerMove(second, at(500))
    fireEvent.pointerUp(document.body, at(500))
    const after = screen.getAllByTestId('calendar-event-9')
    // 놓은 날(20일) 조각이 없으니 잡은 날(18일) 조각 — 첫 조각(17일)이 아니다.
    expect(document.activeElement?.closest('[data-move-day]')?.getAttribute('data-move-day')).toBe('2026-11-18')
    expect(after).toContain(document.activeElement)
  })

  it('끄는 중 Esc 로 취소해도 초점이 원래 막대로 돌아온다', () => {
    const { at } = pressAndDragBar()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(document.activeElement).toBe(screen.getByTestId('calendar-event-1'))
    fireEvent.pointerUp(document.body, at(450))
  })

  it('일정을 끌어 놓은 직후(600ms 안)에도 빈 시간 칸을 클릭하면 새 일정 만들기가 열린다', () => {
    const onCreateAt = vi.fn()
    const { at } = pressAndDragBar({ onCreateAt })
    fireEvent.pointerUp(document.body, at(450))
    // 그 제스처의 click 은 문서 캡처에서 삼켜진다(만들기는 열리지 않는다)
    fireEvent.click(document.body, { detail: 1 })
    expect(onCreateAt).not.toHaveBeenCalled()
    // 곧바로 이어진 새 클릭(누름 → 뗌 → click, detail 1)은 막히지 않는다
    const slot = document.querySelector<HTMLElement>('[data-slot="0-9"]')!
    fireEvent.pointerDown(slot, { pointerId: 2, pointerType: 'mouse', button: 0, buttons: 1, clientX: 10, clientY: 10 })
    fireEvent.pointerUp(slot, { pointerId: 2, pointerType: 'mouse', button: 0, clientX: 10, clientY: 10 })
    fireEvent.click(slot, { detail: 1 })
    expect(onCreateAt).toHaveBeenCalledTimes(1)
  })

  it('막대의 둘째 날을 눌러 다음 날 칸에 놓으면 하루 뒤로 옮긴다', () => {
    const onMoveEvent = vi.fn()
    setupBars([multi(1, '출장', '2026-11-17', '2026-11-20')], { onMoveEvent, canMoveEvent: () => true })
    const bar = screen.getByTestId('calendar-event-1')
    // 겹층 격자 폭 700px 에 7칸(11/15~11/21) — 열 폭 100px, x=350 은 넷째 열(11/18) = 막대의 둘째 날
    const grid = screen.getByTestId('calendar-allday-bars')
    grid.getBoundingClientRect = () => ({ left: 0, width: 700, top: 0, height: 20, right: 700, bottom: 20, x: 0, y: 0, toJSON: () => ({}) })
    const target = cellOf('11월 19일 목요일')
    // 막대 겹층이 맨 위에 있어도 아래 칸을 찾는지 — elementsFromPoint 는 [막대, 칸] 순으로 돌려준다
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: () => [bar, target] })
    const at = (x: number) => ({ pointerId: 1, pointerType: 'mouse', button: 0, buttons: 1, clientX: x, clientY: 10 })
    fireEvent.pointerDown(bar, at(350))
    fireEvent.pointerMove(bar, at(380))
    fireEvent.pointerMove(bar, at(450))
    // 끄는 동안 잡은 막대는 미리보기로 바뀌어 언마운트되므로 놓는 pointerup 은 문서에 닿는다(window 리스너가 받는다).
    fireEvent.pointerUp(document.body, at(450))
    fireEvent.click(document.body)
    expect(onMoveEvent).toHaveBeenCalledTimes(1)
    const range = onMoveEvent.mock.calls[0][1]
    expect(new Date(range.startsAt).getDate()).toBe(18)
    expect(new Date(range.endsAt).getDate()).toBe(21)
  })

  // 끌기 중간 화면을 보는 도우미 — pointerUp 전에 콜백을 돌리고 elementsFromPoint 를 정리한다.
  function dragMidway(from: HTMLElement, target: HTMLElement, x0: number, x1: number, check: () => void) {
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: () => [target] })
    const at = (x: number) => ({ pointerId: 1, pointerType: 'mouse', button: 0, buttons: 1, clientX: x, clientY: 10 })
    fireEvent.pointerDown(from, at(x0))
    fireEvent.pointerMove(from, at(x0 + 30))
    fireEvent.pointerMove(from, at(x1))
    check()
    fireEvent.pointerCancel(from, at(x1))
  }

  it('막대를 끄는 동안 칸 안에 미리보기 칩이 없고 겹층에 미리보기 막대 하나가 원래 줄에 놓인다', () => {
    setupBars([multi(1, '출장', '2026-11-17', '2026-11-20')], { onMoveEvent: vi.fn(), canMoveEvent: () => true })
    const bar = screen.getByTestId('calendar-event-1')
    const grid = screen.getByTestId('calendar-allday-bars')
    grid.getBoundingClientRect = () => ({ left: 0, width: 700, top: 0, height: 20, right: 700, bottom: 20, x: 0, y: 0, toJSON: () => ({}) })
    dragMidway(bar, cellOf('11월 19일 목요일'), 350, 450, () => {
      const previews = within(grid).getAllByTestId('calendar-move-preview')
      expect(previews).toHaveLength(1)
      // 11/18~11/20 — 주(11/15 시작)의 넷째 열부터 3칸, 원래 막대와 같은 첫째 줄
      expect((previews[0] as HTMLElement).style.gridColumn).toBe('4 / span 3')
      expect((previews[0] as HTMLElement).style.gridRow).toBe('1')
      for (const cell of screen.getAllByTestId('calendar-allday-cell')) {
        expect(within(cell).queryByTestId('calendar-move-preview')).toBeNull()
      }
    })
  })

  it('넘친 셋째 여러 날 일정을 끄는 동안 겹층 미리보기 막대 없이 놓일 날 칸마다 미리보기 칩 하나', () => {
    setupBars(
      [
        multi(1, 'A', '2026-11-16', '2026-11-19'),
        multi(2, 'B', '2026-11-16', '2026-11-19'),
        multi(3, 'C', '2026-11-16', '2026-11-19'),
      ],
      { onMoveEvent: vi.fn(), canMoveEvent: () => true },
    )
    const grid = screen.getByTestId('calendar-allday-bars')
    const source = within(cellOf('11월 16일 월요일')).getByTestId('calendar-event-3')
    dragMidway(source, cellOf('11월 19일 목요일'), 150, 350, () => {
      expect(within(grid).queryByTestId('calendar-move-preview')).toBeNull()
      // 16일 잡고 19일에 놓으면 19~21일
      for (const label of ['11월 19일 목요일', '11월 20일 금요일', '11월 21일 토요일']) {
        expect(within(cellOf(label)).getAllByTestId('calendar-move-preview')).toHaveLength(1)
      }
      expect(screen.getAllByTestId('calendar-move-preview')).toHaveLength(3)
    })
  })

  it('둘째 줄 막대를 빈 쪽으로 끄는 동안 미리보기는 놓은 뒤 배치와 같은 첫째 줄에 놓이고 원래 자리의 막대는 그려지지 않는다', () => {
    setupBars(
      [multi(1, 'A', '2026-11-16', '2026-11-19'), multi(2, 'B', '2026-11-16', '2026-11-19')],
      { onMoveEvent: vi.fn(), canMoveEvent: () => true },
    )
    const grid = screen.getByTestId('calendar-allday-bars')
    grid.getBoundingClientRect = () => ({ left: 0, width: 700, top: 0, height: 40, right: 700, bottom: 40, x: 0, y: 0, toJSON: () => ({}) })
    const bar = screen.getByTestId('calendar-event-2')
    dragMidway(bar, cellOf('11월 19일 목요일'), 150, 350, () => {
      const preview = within(grid).getByTestId('calendar-move-preview')
      expect(preview.style.gridRow).toBe('1')
      expect(preview.className).toContain('pointer-events-none')
      // 원래 자리의 막대(B)는 사본(미리보기)이 대신한다.
      expect(screen.queryByTestId('calendar-event-2')).toBeNull()
      expect(bar.isConnected).toBe(false)
    })
  })

  it('팀 워크숍(16~18)을 17~19 로 끄는 동안 연말 휴가(18~)가 미리보기에 가려지지 않고 둘째 줄로 비켜나며, 놓으면 저장된다', () => {
    const onMoveEvent = vi.fn()
    setupBars(
      [multi(1, '팀 워크숍', '2026-11-16', '2026-11-18'), multi(2, '연말 휴가', '2026-11-18', '2026-11-21')],
      { onMoveEvent, canMoveEvent: () => true },
    )
    const grid = screen.getByTestId('calendar-allday-bars')
    grid.getBoundingClientRect = () => ({ left: 0, width: 700, top: 0, height: 40, right: 700, bottom: 40, x: 0, y: 0, toJSON: () => ({}) })
    const workshop = screen.getByTestId('calendar-event-1')
    // 끌기 전에는 둘 다 첫째 줄
    expect(screen.getByTestId('calendar-event-2').style.gridRow).toBe('1')
    const target = cellOf('11월 17일 화요일')
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: () => [target] })
    const at = (x: number) => ({ pointerId: 1, pointerType: 'mouse', button: 0, buttons: 1, clientX: x, clientY: 10 })
    fireEvent.pointerDown(workshop, at(150))
    fireEvent.pointerMove(workshop, at(180))
    fireEvent.pointerMove(workshop, at(250))
    const preview = within(grid).getByTestId('calendar-move-preview')
    expect(preview.style.gridColumn).toBe('3 / span 2')
    expect(preview.style.gridRow).toBe('1')
    expect(screen.getByTestId('calendar-event-2').style.gridRow).toBe('2')
    // 잡았던 원래 막대 요소는 언마운트됐지만 window 리스너라 놓기가 이어진다.
    expect(workshop.isConnected).toBe(false)
    fireEvent.pointerUp(document.body, at(250))
    expect(onMoveEvent).toHaveBeenCalledTimes(1)
    expect(onMoveEvent.mock.calls[0][0].id).toBe(1)
    expect(new Date(onMoveEvent.mock.calls[0][1].startsAt).getDate()).toBe(17)
    expect(screen.queryByTestId('calendar-move-preview')).toBeNull()
  })

  it('하루 일정을 칩이 꽉 찬 날로 끄는 동안 그 칸은 3줄을 넘지 않고 「+N」 이 나온다', () => {
    setupBars(
      [
        oneDay(3, '하루 1', '2026-11-19', '2026-11-20'),
        oneDay(4, '하루 2', '2026-11-19', '2026-11-20'),
        oneDay(5, '하루 3', '2026-11-19', '2026-11-20'),
        oneDay(6, '옮길 일정', '2026-11-16', '2026-11-17'),
      ],
      { onMoveEvent: vi.fn(), canMoveEvent: () => true },
    )
    const target = cellOf('11월 19일 목요일')
    const source = within(cellOf('11월 16일 월요일')).getByTestId('calendar-event-6')
    dragMidway(source, target, 50, 350, () => {
      const items = target.querySelectorAll('[data-testid^="calendar-event-"], [data-testid="calendar-move-preview"], [data-testid^="calendar-more-"]')
      expect(items.length).toBeLessThanOrEqual(3)
      expect(within(target).getByTestId('calendar-move-preview')).toBeInTheDocument()
      expect(screen.getByTestId('calendar-more-2026-11-19')).toHaveTextContent('+2')
      expect(rowCount(target)).toBeLessThanOrEqual(3)
    })
  })

  it('막대를 끄는 동안 놓일 날 칸에 미리보기 줄이 자리표로 예약되고 그 칸의 하루 칩은 그대로 보인다', () => {
    // 일~화 막대 A(첫째 줄), 목요일 하루 일정 X — A 를 수~금으로 끈다.
    setupBars(
      [multi(1, 'A', '2026-11-15', '2026-11-18'), oneDay(2, 'X', '2026-11-19', '2026-11-20')],
      { onMoveEvent: vi.fn(), canMoveEvent: () => true },
    )
    const grid = screen.getByTestId('calendar-allday-bars')
    grid.getBoundingClientRect = () => ({ left: 0, width: 700, top: 0, height: 20, right: 700, bottom: 20, x: 0, y: 0, toJSON: () => ({}) })
    const bar = screen.getByTestId('calendar-event-1')
    const thursday = cellOf('11월 19일 목요일')
    expect(thursday.querySelector('[data-bar-lane]')).toBeNull()
    dragMidway(bar, cellOf('11월 18일 수요일'), 50, 350, () => {
      const preview = within(grid).getByTestId('calendar-move-preview')
      expect(preview.style.gridRow).toBe('1')
      expect(preview.style.gridColumn).toBe('4 / span 3')
      expect(thursday.querySelector('[data-bar-lane="0"]')).not.toBeNull()
      expect(within(thursday).getByTestId('calendar-event-2')).toBeInTheDocument()
    })
  })

  // 칸의 줄 수 — 자리표(막대가 덮은 줄)·칩·마감·미리보기·「+N」 요소를 센다.
  const rowCount = (cell: HTMLElement) =>
    cell.querySelectorAll(
      '[data-bar-lane], [data-testid^="calendar-event-"], [data-testid^="calendar-issue-due-"], [data-testid="calendar-move-preview"], [data-testid^="calendar-more-"]',
    ).length

  it('막대 줄에 못 들어가 칩으로 남은 여러 날 일정을 끌어도 칩이 사라진 뒤 놓으면 저장되고 미리보기가 사라진다', () => {
    const onMoveEvent = vi.fn()
    setupBars(
      [
        multi(1, 'A', '2026-11-16', '2026-11-20'),
        multi(2, 'B', '2026-11-16', '2026-11-20'),
        multi(3, 'C', '2026-11-16', '2026-11-20'),
      ],
      { onMoveEvent, canMoveEvent: () => true },
    )
    const tuesday = cellOf('11월 17일 화요일')
    const source = within(tuesday).getByTestId('calendar-event-3')
    const wednesday = cellOf('11월 18일 수요일')
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: () => [wednesday] })
    const at = (x: number) => ({ pointerId: 1, pointerType: 'mouse', button: 0, buttons: 1, clientX: x, clientY: 10 })
    fireEvent.pointerDown(source, at(250))
    fireEvent.pointerMove(source, at(280))
    fireEvent.pointerMove(source, at(350))
    // 미리보기가 칸 cap 을 줄여 잡은 칩이 언마운트된다 — 그래도 끌기는 이어진다.
    expect(source.isConnected).toBe(false)
    expect(screen.getAllByTestId('calendar-move-preview').length).toBeGreaterThan(0)
    for (const cell of screen.getAllByTestId('calendar-allday-cell')) expect(rowCount(cell)).toBeLessThanOrEqual(3)
    // 놓는 pointerup 은 이미 사라진 칩이 아니라 문서에 닿는다.
    fireEvent.pointerUp(document.body, at(350))
    expect(onMoveEvent).toHaveBeenCalledTimes(1)
    expect(onMoveEvent.mock.calls[0][0].id).toBe(3)
    expect(new Date(onMoveEvent.mock.calls[0][1].startsAt).getDate()).toBe(17)
    expect(screen.queryByTestId('calendar-move-preview')).toBeNull()
  })

// 끌기 도우미 — pointerId 를 고를 수 있다.
  const ptr = (x: number, pointerId = 1) => ({ pointerId, pointerType: 'mouse', button: 0, buttons: 1, clientX: x, clientY: 10 })

  it('다른 pointerId 의 pointerup 은 끌기를 끝내지도 저장하지도 않는다', () => {
    const onMoveEvent = vi.fn()
    setupBars([oneDay(4, '옮길 일정', '2026-11-21', '2026-11-22')], { onMoveEvent, canMoveEvent: () => true })
    const source = screen.getByTestId('calendar-event-4')
    const target = cellOf('11월 17일 화요일')
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: () => [target] })
    fireEvent.pointerDown(source, ptr(650))
    fireEvent.pointerMove(source, ptr(620))
    fireEvent.pointerMove(source, ptr(250))
    fireEvent.pointerUp(document.body, ptr(250, 2))
    expect(onMoveEvent).not.toHaveBeenCalled()
    expect(screen.getByTestId('calendar-move-preview')).toBeInTheDocument()
    fireEvent.pointerUp(document.body, ptr(250, 1))
    expect(onMoveEvent).toHaveBeenCalledTimes(1)
  })

  it('Esc 로 끌기를 취소하면 「+N」 이 돌아오고, 이후 다른 곳 pointerup 은 다음 클릭을 막지 않는다', async () => {
    const onMoveEvent = vi.fn()
    const { onSelectEvent } = setupBars(
      [
        multi(1, 'A', '2026-11-16', '2026-11-19'),
        multi(2, 'B', '2026-11-16', '2026-11-19'),
        oneDay(3, '칩', '2026-11-17', '2026-11-18'),
        oneDay(5, '칩 둘', '2026-11-17', '2026-11-18'),
        oneDay(4, '옮길 일정', '2026-11-21', '2026-11-22'),
      ],
      { onMoveEvent, canMoveEvent: () => true },
    )
    const target = cellOf('11월 17일 화요일')
    expect(screen.getByTestId('calendar-more-2026-11-17')).toBeInTheDocument()
    const source = within(cellOf('11월 21일 토요일')).getByTestId('calendar-event-4')
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: () => [target] })
    fireEvent.pointerDown(source, ptr(650))
    fireEvent.pointerMove(source, ptr(620))
    fireEvent.pointerMove(source, ptr(250))
    expect(screen.queryByTestId('calendar-more-2026-11-17')).toBeNull()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.getByTestId('calendar-more-2026-11-17')).toBeInTheDocument()
    expect(screen.queryByTestId('calendar-move-preview')).toBeNull()
    // 다른 포인터의 pointerup 은 무시하고, 같은 포인터의 놓기 click 만 삼킨다 — 틱이 지난 뒤의 클릭은 열린다.
    fireEvent.pointerUp(document.body, ptr(250, 2))
    fireEvent.pointerUp(document.body, ptr(250, 1))
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0))
    })
    fireEvent.click(within(cellOf('11월 21일 토요일')).getByTestId('calendar-event-4'))
    expect(onMoveEvent).not.toHaveBeenCalled()
    expect(onSelectEvent).toHaveBeenCalledTimes(1)
  })

  it('끌어 옮겨 놓은 뒤 첫 click 은 잡은 요소가 없어도 window 에서 삼켜 조상까지 닿지 않는다', async () => {
    const onMoveEvent = vi.fn()
    setupBars([oneDay(4, '옮길 일정', '2026-11-21', '2026-11-22')], { onMoveEvent, canMoveEvent: () => true })
    const source = screen.getByTestId('calendar-event-4')
    const target = cellOf('11월 17일 화요일')
    const reached = vi.fn()
    document.body.addEventListener('click', reached)
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: () => [target] })
    try {
      fireEvent.pointerDown(source, ptr(650))
      fireEvent.pointerMove(source, ptr(620))
      fireEvent.pointerMove(source, ptr(250))
      fireEvent.pointerUp(document.body, ptr(250))
      // 실제 누름이 만든 click 은 detail 이 1 이상이다(공용 swallowNextClick 은 detail 0 프로그램 click 은 지나가게 한다).
      fireEvent.click(document.body, { detail: 1 })
      expect(reached).not.toHaveBeenCalled()
      // 일회성 — 다음 클릭은 닿는다.
      fireEvent.click(document.body)
      expect(reached).toHaveBeenCalledTimes(1)
    } finally {
      document.body.removeEventListener('click', reached)
    }
    expect(onMoveEvent).toHaveBeenCalledTimes(1)
  })

  it('끄는 동안 막대 2줄 칸의 하루 칩은 미리보기에 자리를 내주어 줄 수가 3 을 넘지 않는다', () => {
    setupBars(
      [
        multi(1, 'A', '2026-11-16', '2026-11-19'),
        multi(2, 'B', '2026-11-16', '2026-11-19'),
        oneDay(3, '칩', '2026-11-17', '2026-11-18'),
        oneDay(4, '옮길 일정', '2026-11-21', '2026-11-22'),
      ],
      { onMoveEvent: vi.fn(), canMoveEvent: () => true },
    )
    const target = cellOf('11월 17일 화요일')
    const source = within(cellOf('11월 21일 토요일')).getByTestId('calendar-event-4')
    dragMidway(source, target, 650, 250, () => {
      // 남는 줄이 하나라 미리보기가 「+N」 자리를 차지한다 — 「+N」 은 안 보인다.
      expect(within(target).getByTestId('calendar-move-preview')).toBeInTheDocument()
      expect(within(target).queryByTestId('calendar-event-3')).toBeNull()
      expect(screen.queryByTestId('calendar-more-2026-11-17')).toBeNull()
      expect(rowCount(target)).toBeLessThanOrEqual(3)
    })
  })
})

// 쉬는 날 색·공휴일 이름(WP-3033)
describe('TimeGrid 쉬는 날', () => {
  const HOLIDAYS = new Map([['2027-01-01', ['신정']]])
  const week = [27, 28, 29, 30, 31, 32, 33].map((n) => new Date(2026, 11, n))

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 11, 22, 10))
  })
  afterEach(() => vi.useRealTimers())

  it('머리: 일·공휴일 빨강, 토 파랑, 공휴일 이름과 종일 칸 이름', () => {
    renderWithProviders(
      <TimeGrid events={[]} issueDues={[]} anchor={week[0]} holidays={HOLIDAYS} days={week} testid="calendar-view-week" onCreateAt={vi.fn()} onSelectEvent={vi.fn()} onSelectIssue={vi.fn()} />,
    )
    expect(screen.getByText('12.27 (일)')).toHaveClass('text-destructive-text')
    expect(screen.getByText('1.1 (금)')).toHaveClass('text-destructive-text')
    expect(screen.getByText('신정')).toBeInTheDocument()
    expect(screen.getByText('1.2 (토)')).toHaveClass('text-info-text')
    expect(screen.getByText('12.28 (월)')).not.toHaveClass('text-destructive-text')
    expect(screen.getByRole('group', { name: '1월 1일 금요일 신정 종일' })).toBeInTheDocument()
  })

  const props = { events: [], issueDues: [], testid: 'calendar-view-week', onCreateAt: vi.fn(), onSelectEvent: vi.fn(), onSelectIssue: vi.fn() }

  it('오늘이 공휴일이면 머리는 primary 배지를 지키고 빨강을 입히지 않으며 이름은 보인다', () => {
    // 2026-12-22(화)가 오늘이고 그 날이 공휴일이라고 둔다.
    const thisWeek = [20, 21, 22, 23, 24, 25, 26].map((n) => new Date(2026, 11, n))
    renderWithProviders(<TimeGrid {...props} anchor={thisWeek[0]} days={thisWeek} holidays={new Map([['2026-12-22', ['임시공휴일']]])} />)
    const badge = screen.getByTestId('calendar-today-badge')
    expect(badge).toHaveTextContent('12.22 (화)')
    expect(badge).toHaveClass('bg-primary', 'text-primary-foreground')
    expect(badge).not.toHaveClass('text-destructive-text')
    expect(screen.getByText('임시공휴일')).toBeInTheDocument()
  })

  it('오늘이 일요일이면 머리는 primary 배지를 지키고 빨강을 입히지 않는다(다른 일요일 머리는 빨강)', () => {
    vi.setSystemTime(new Date(2026, 11, 27, 10))
    const twoSundays = [27, 28, 29, 30, 31, 32, 33, 34].map((n) => new Date(2026, 11, n))
    renderWithProviders(<TimeGrid {...props} anchor={twoSundays[0]} days={twoSundays} />)
    const badge = screen.getByTestId('calendar-today-badge')
    expect(badge).toHaveTextContent('12.27 (일)')
    expect(badge).toHaveClass('bg-primary')
    expect(badge).not.toHaveClass('text-destructive-text')
    expect(screen.getByText('1.3 (일)')).toHaveClass('text-destructive-text')
  })

  it('작업주(월~금)는 토·일 머리가 없고, 월~금 공휴일만 빨강+이름이며 평일은 그대로다', () => {
    const days = workWeekDays(new Date(2026, 11, 28))
    renderWithProviders(
      <TimeGrid {...props} anchor={days[0]} days={days} testid="calendar-view-workweek" holidays={new Map([['2026-12-30', ['연말 휴무']]])} />,
    )
    expect(screen.getAllByTestId('calendar-day-header')).toHaveLength(5)
    expect(screen.queryByText(/\(토\)/)).toBeNull()
    expect(screen.queryByText(/\(일\)/)).toBeNull()
    expect(screen.getByText('12.30 (수)')).toHaveClass('text-destructive-text')
    expect(screen.getByText('연말 휴무')).toBeInTheDocument()
    expect(screen.getByText('12.29 (화)')).not.toHaveClass('text-destructive-text')
    expect(screen.getByText('12.29 (화)')).not.toHaveClass('text-info-text')
  })

  // WP-3143 — 오늘 배지가 인접 날짜와 한 줄에 놓이도록 모든 날짜 span 이 같은 박스를 쓴다.
  it('주 보기 날짜 헤더는 오늘과 다른 날이 같은 박스(min-h-7·items-center)를 쓴다', () => {
    const thisWeek = [20, 21, 22, 23, 24, 25, 26].map((n) => new Date(2026, 11, n))
    renderWithProviders(<TimeGrid {...props} anchor={thisWeek[0]} days={thisWeek} />)
    const labels = screen.getAllByTestId('calendar-day-header').map((h) => h.querySelector('span') as HTMLElement)
    expect(labels).toHaveLength(7)
    for (const label of labels) {
      expect(label).toHaveClass('inline-flex', 'max-w-full', 'min-h-7', 'items-center', 'justify-center')
    }
    // 강조 배경은 오늘 배지에만 있다
    const filled = labels.filter((l) => l.classList.contains('bg-primary'))
    expect(filled).toEqual([screen.getByTestId('calendar-today-badge')])
    // 평일은 쉬는 날 색 클래스를 그대로 가진다(일요일 빨강)
    expect(screen.getByText('12.20 (일)')).toHaveClass('text-destructive-text')
  })
})
