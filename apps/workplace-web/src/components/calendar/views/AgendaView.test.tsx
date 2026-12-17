// AgendaView(데스크톱 목록 보기) — 거절한 일정 표시(WP-2149).
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { renderWithProviders } from '@/test/renderWithProviders'

import { calendarEvent } from '../../../../e2e/factories/calendar.factory'
import { AgendaView } from './AgendaView'

describe('AgendaView 거절 일정 (WP-2149)', () => {
  const at = { startsAt: '2026-11-21T01:00:00Z', endsAt: '2026-11-21T02:00:00Z', myRole: 'ATTENDEE' as const }
  const declined = calendarEvent({ id: 1, title: '거절 회의', myRsvpStatus: 'DECLINED', ...at })
  const accepted = calendarEvent({ id: 2, title: '수락 회의', myRsvpStatus: 'ACCEPTED', ...at })

  function setup() {
    const onSelectEvent = vi.fn()
    renderWithProviders(
      <AgendaView
        events={[declined, accepted]}
        issueDues={[]}
        anchor={new Date(2026, 10, 21)}
        onCreateAt={vi.fn()}
        onSelectEvent={onSelectEvent}
        onSelectIssue={vi.fn()}
      />,
    )
    return { onSelectEvent }
  }

  it('거절한 일정은 흐린 글자 + 「거절」 배지(제목 앞) + 제목 취소선', () => {
    setup()
    const row = screen.getByTestId('calendar-event-1')
    const badge = within(row).getByTestId('calendar-event-declined-badge')
    const title = within(row).getByText('거절 회의')
    expect(badge).toHaveTextContent('거절')
    expect(title).toHaveClass('line-through')
    expect(title.closest('.text-muted-foreground')).not.toBeNull()
    expect(badge.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('수락한 일정은 배지·취소선 없이 그대로', () => {
    setup()
    const row = screen.getByTestId('calendar-event-2')
    expect(within(row).queryByTestId('calendar-event-declined-badge')).toBeNull()
    expect(row.querySelector('.line-through')).toBeNull()
    // 일정이 있으면 빈 상태는 없다(WP-2466)
    expect(screen.queryByTestId('calendar-agenda-empty')).toBeNull()
  })

  it('거절한 일정도 누르면 상세가 열린다', async () => {
    const { onSelectEvent } = setup()
    await userEvent.click(screen.getByTestId('calendar-event-1'))
    expect(onSelectEvent).toHaveBeenCalledWith(declined)
  })
})

// WP-2466 — 일정·마감이 0건인 목록 보기는 공용 EmptyState(아이콘·제목·설명·「새 일정」)로 안내한다.
describe('AgendaView 빈 상태 (WP-2466)', () => {
  const base = { anchor: new Date(2026, 10, 21), onCreateAt: vi.fn(), onSelectEvent: vi.fn(), onSelectIssue: vi.fn() }

  it('일정·마감이 0건이면 아이콘·제목·설명·「새 일정」 버튼, 누르면 onCreate', async () => {
    const onCreate = vi.fn()
    renderWithProviders(<AgendaView {...base} events={[]} issueDues={[]} onCreate={onCreate} />)
    const empty = screen.getByTestId('calendar-agenda-empty')
    expect(empty).toHaveTextContent('일정이 없습니다')
    expect(empty).toHaveTextContent('이 기간에 표시할 일정이 없습니다.')
    expect(empty.querySelector('svg')).not.toBeNull()
    await userEvent.click(within(empty).getByTestId('calendar-agenda-empty-new'))
    expect(onCreate).toHaveBeenCalledTimes(1)
  })

  it('onCreate 가 없으면 버튼을 그리지 않는다', () => {
    renderWithProviders(<AgendaView {...base} events={[]} issueDues={[]} />)
    expect(screen.getByTestId('calendar-agenda-empty')).toBeInTheDocument()
    expect(screen.queryByTestId('calendar-agenda-empty-new')).toBeNull()
  })

  it('0건을 아직 믿을 수 없으면(loaded=false — 불러오는 중·실패) 빈 상태도 「새 일정」도 그리지 않는다', () => {
    renderWithProviders(<AgendaView {...base} events={[]} issueDues={[]} onCreate={vi.fn()} loaded={false} />)
    expect(screen.getByTestId('calendar-view-agenda')).toBeInTheDocument()
    expect(screen.queryByTestId('calendar-agenda-empty')).toBeNull()
    expect(screen.queryByTestId('calendar-agenda-empty-new')).toBeNull()
    expect(screen.queryByTestId('calendar-agenda-loading')).toBeNull()
  })

  it('받는 중(loading)이면 빈 상태 대신 스피너를 보인다', () => {
    renderWithProviders(<AgendaView {...base} events={[]} issueDues={[]} onCreate={vi.fn()} loaded={false} loading />)
    expect(screen.getByTestId('calendar-agenda-loading')).toHaveAttribute('aria-busy', 'true')
    expect(screen.getByTestId('calendar-agenda-loading')).toHaveTextContent('불러오는 중…')
    expect(screen.queryByTestId('calendar-agenda-empty')).toBeNull()
  })

  it('마감만 있으면 빈 상태가 아니다', () => {
    const marker = { issueId: 7, projectKey: 'WP', number: 42, title: '로그인 버그', dueDate: '2026-11-21' }
    renderWithProviders(<AgendaView {...base} events={[]} issueDues={[marker]} onCreate={vi.fn()} />)
    expect(screen.getByTestId('calendar-issue-due-7')).toBeInTheDocument()
    expect(screen.queryByTestId('calendar-agenda-empty')).toBeNull()
  })
})

// WP-2928 — 표시 형식: busy(기본)가 아닌 일정만 시간 옆에 이름을 보인다.
describe('AgendaView 표시 형식 (WP-2928)', () => {
  const at = { startsAt: '2026-11-21T01:00:00Z', endsAt: '2026-11-21T02:00:00Z' }

  function setup() {
    renderWithProviders(
      <AgendaView
        events={[
          calendarEvent({ id: 1, title: '가제 회의', showAs: 'tentative', ...at }),
          calendarEvent({ id: 2, title: '보통 회의', showAs: 'busy', ...at }),
        ]}
        issueDues={[]}
        anchor={new Date(2026, 10, 21)}
        onCreateAt={vi.fn()}
        onSelectEvent={vi.fn()}
        onSelectIssue={vi.fn()}
      />,
    )
  }

  it('tentative 일정 행에는 「미정」이 보이고 busy 행에는 없다', () => {
    setup()
    expect(within(screen.getByTestId('calendar-event-1')).getByTestId('agenda-show-as')).toHaveTextContent('미정')
    expect(within(screen.getByTestId('calendar-event-2')).queryByTestId('agenda-show-as')).toBeNull()
  })
})
