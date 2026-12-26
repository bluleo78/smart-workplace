// 끊긴 채 처음 연 홈의 요약 위젯과 홈 배치(WP-3604) — 0·「없습니다」 대신 끊김을 알리고, 다시 연결되면 내용(또는 진짜 빈 상태)으로 바뀐다.
import { act, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse, type JsonBodyType } from 'msw'
import { useState } from 'react'
import { describe, expect, test } from 'vitest'

import { Dashboard } from '@/components/home/Dashboard'
import { SynthesisLayer } from '@/components/home/synthesis/SynthesisLayer'
import { InboxProvider } from '@/components/layout/InboxContext'
import { LIST_PAUSED_LABEL } from '@/hooks/useNextPageRequest'
import { gate, showElementsWithin } from '@/test/loadErrorRetry'
import { pausedStatuses } from '@/test/offline'
import { expectPausedNotice, offlineWidgets } from '@/test/offlineWidgets'
import { renderScreen } from '@/test/renderScreen'
import type { MailSummary, MessagingSummary } from '@/types/dashboard'
import type { NotificationResponse } from '@/types/notification'

import { createIssue, createIssueSearchResponse } from '../../../e2e/factories/issue.factory'
import { createMeDaySummary } from '../../../e2e/factories/meOverview.factory'

const API = '/api/v1'
const PARTIAL_PAUSED = '연결이 끊겨 일부 항목을 불러오지 못했습니다'
const CELL_LABELS = ['오늘 마감', '멘션', '안 읽음', '오늘 일정', '확인 필요']
const { goOffline, goOnline } = offlineWidgets()

const mention: NotificationResponse = {
  id: 5, type: 'ISSUE_COMMENT_MENTION', actorId: 2, actorName: '양동희', actorKind: 'HUMAN', issueId: 1, projectKey: 'WP', issueNumber: 7,
  issueTitle: '코멘트 달린 이슈', commentId: 9, eventId: null, eventTitle: null, eventStartsAt: null, read: false, createdAt: '2026-06-16T00:00:00Z',
}
const overdue = createIssue({ id: 1, projectKey: 'WP', number: 7, title: '지연된 이슈', dueDate: '2020-01-01' })
const emptyMail: MailSummary = { unreadCount: 0, needsReplyCount: 0, classificationActive: false, recent: [] }
const emptyMessaging: MessagingSummary = { unreadConversationCount: 0, needsReplyCount: 0, aiAttentionCount: 0, attentionCount: 0, recent: [] }

type SummaryData = { issues?: ReturnType<typeof createIssue>[]; notifications?: NotificationResponse[] }

/** 요약이 부르는 조회 전부 — hold 를 주면 경로마다 돌려준 약속이 풀릴 때까지 응답을 붙잡는다. */
function summaryHandlers({ issues = [overdue], notifications = [mention] }: SummaryData = {}, hold?: (path: string) => Promise<void>) {
  const get = (path: string, body: JsonBodyType) =>
    http.get(`${API}${path}`, async () => {
      await hold?.(path)
      return HttpResponse.json(body)
    })
  return [
    get('/me/overview/today', createMeDaySummary()),
    get('/me/issues', createIssueSearchResponse(issues)),
    get('/notifications', notifications),
    get('/me/mail-summary', emptyMail),
    get('/calendar/events', []),
    get('/calendars', []),
    get('/me/messaging-summary', emptyMessaging),
    get('/me/priority-items', { items: [] }),
  ]
}

/** 끊긴 채 요약을 연다 — release 할 때까지 응답을 붙잡는다. */
function openSummaryOffline(data?: SummaryData) {
  goOffline()
  const hold = gate()
  renderScreen(
    <InboxProvider>
      <SynthesisLayer />
    </InboxProvider>,
    { handlers: summaryHandlers(data, () => hold.promise) },
  )
  return { release: () => act(async () => hold.release()) }
}

/** 단추로 요약을 여닫는다 — 먼저 열어 캐시를 채우고, 닫은 동안 일부를 지운 뒤 끊고 다시 연다. */
function Toggle() {
  const [open, setOpen] = useState(true)
  return (
    <InboxProvider>
      <button type="button" onClick={() => setOpen((v) => !v)}>요약 여닫기</button>
      {open && <SynthesisLayer />}
    </InboxProvider>
  )
}

/** kept 에 든 조회(쿼리 키 첫 낱말)만 캐시에 남긴 채 끊고 요약을 연다. data 로 행이 없는 응답도 준다. */
async function openSummaryWithCache(kept: (root: string) => boolean, data?: SummaryData) {
  const { user, queryClient } = renderScreen(<Toggle />, { handlers: summaryHandlers(data) })
  // 모든 조회가 끝나 행(없으면 빈 상태)이 보일 때까지 기다린 뒤 닫는다.
  if (data) await screen.findByTestId('dashboard-attention-empty')
  else await screen.findByRole('link', { name: '이슈 열기: 지연된 이슈' })
  await waitFor(() => expect(queryClient.isFetching()).toBe(0))
  const toggle = screen.getByRole('button', { name: '요약 여닫기' })
  await user.click(toggle)
  goOffline()
  act(() => queryClient.removeQueries({ predicate: (q) => !kept(String(q.queryKey[0])) }))
  await user.click(toggle)
}

/** 요약의 다섯 숫자 칸 가운데 label 칸. */
const cell = (label: string) => within(screen.getByTestId('dashboard-counts')).getByLabelText(new RegExp(`^${label} `))

describe('요약 위젯 — 연결이 끊긴 채 열기(WP-3604)', () => {
  test('요약 — 끊긴 채 열면 숫자 칸은 0 이 아니라 「–」이고 먼저 볼 일은 끊김을 알린다', async () => {
    openSummaryOffline()
    await expectPausedNotice('dashboard-attention-error')
    for (const label of CELL_LABELS) {
      expect(cell(label)).toHaveAccessibleName(`${label} ${LIST_PAUSED_LABEL}`)
      expect(cell(label)).toHaveTextContent(`–${label}`)
    }
    expect(screen.queryByTestId('dashboard-attention-skeleton')).toBeNull()
    expect(screen.queryByTestId('dashboard-attention-empty')).toBeNull()
  })

  test('요약 — 다시 연결돼 받는 동안 안내가 남고, 받으면 숫자와 행이 보인다', async () => {
    const view = openSummaryOffline()
    await expectPausedNotice('dashboard-attention-error')

    goOnline()
    expect(screen.getByTestId('dashboard-attention-error')).toHaveTextContent(LIST_PAUSED_LABEL)
    expect(screen.queryByTestId('dashboard-attention-skeleton')).toBeNull()
    // 아직 모르는 건수를 「0건」으로 읽지 않는다 — 받는 동안의 이름은 「불러오는 중」.
    await waitFor(() => expect(cell('멘션')).toHaveAccessibleName('멘션 불러오는 중'))

    await view.release()
    expect(await screen.findByRole('link', { name: '이슈 열기: 지연된 이슈' })).toBeInTheDocument()
    await waitFor(() => expect(cell('멘션')).toHaveAccessibleName('멘션 1건'))
    expect(cell('오늘 마감')).toHaveAccessibleName('오늘 마감 0건')
    expect(screen.queryByTestId('dashboard-attention-error')).toBeNull()
    expect(screen.queryByTestId('dashboard-attention-partial-error')).toBeNull()
  })

  test('요약 — 다시 연결한 뒤 정말 비었으면 「먼저 볼 일이 없습니다」를 보인다', async () => {
    const view = openSummaryOffline({ issues: [], notifications: [] })
    await expectPausedNotice('dashboard-attention-error')

    goOnline()
    await view.release()
    expect(await screen.findByTestId('dashboard-attention-empty')).toHaveTextContent('먼저 볼 일이 없습니다')
    expect(screen.queryByTestId('dashboard-attention-error')).toBeNull()
  })

  test('요약 — 알림만 캐시에 있고 나머지가 끊겼으면 행 위에 끊김 배너를 보인다', async () => {
    // 기준일 확정(anchor·오늘 요약)은 행을 만드는 소스가 아니라 함께 남긴다 — 없으면 행 자체가 보류된다.
    await openSummaryWithCache((root) => ['notifications', 'home-today-anchor', 'me'].includes(root))
    const banner = await screen.findByTestId('dashboard-attention-partial-error')
    expect(banner).toHaveTextContent(PARTIAL_PAUSED)
    expect(banner).not.toHaveAttribute('role')
    expect(within(banner).getByRole('button', { name: /다시 시도/ })).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByRole('link', { name: /코멘트 달린 이슈/ })).toBeInTheDocument()
    // 받지 못한 소스가 있으니 받은 1건을 전체 건수로 말하지 않는다(WP-3642).
    expect(screen.getByRole('heading', { name: '먼저 볼 일' })).toBeInTheDocument()
    // 배너는 alert 가 아니라 status 가 읽는다 — 낭독도 배너와 같이 「일부」라고 말한다.
    await waitFor(() => expect(pausedStatuses(PARTIAL_PAUSED)).toHaveLength(1))
    expect(pausedStatuses(LIST_PAUSED_LABEL)).toHaveLength(0)

    goOnline()
    expect(await screen.findByRole('link', { name: '이슈 열기: 지연된 이슈' })).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByTestId('dashboard-attention-partial-error')).toBeNull())
    expect(await screen.findByRole('heading', { name: '먼저 볼 일 (2)' })).toBeInTheDocument()
    expect(pausedStatuses(PARTIAL_PAUSED)).toHaveLength(0)
  })

  test('요약 — AI 우선순위만 끊겼으면 행을 그대로 두고 배너를 띄우지 않는다', async () => {
    await openSummaryWithCache((root) => root !== 'priority-items')
    expect(await screen.findByRole('link', { name: '이슈 열기: 지연된 이슈' })).toBeInTheDocument()
    expect(screen.queryByTestId('dashboard-attention-partial-error')).toBeNull()
  })

  test('요약 — AI 우선순위만 끊기고 행이 0건이면 빈 상태가 아니라 끊김을 알린다', async () => {
    await openSummaryWithCache((root) => root !== 'priority-items', { issues: [], notifications: [] })
    await expectPausedNotice('dashboard-attention-error')
    expect(screen.queryByTestId('dashboard-attention-empty')).toBeNull()

    goOnline()
    expect(await screen.findByTestId('dashboard-attention-empty')).toBeInTheDocument()
    expect(screen.queryByTestId('dashboard-attention-error')).toBeNull()
  })

  test('요약 — 다시 연결돼 행이 먼저 도착해도 「다시 시도」에 있던 초점이 body 로 빠지지 않는다', async () => {
    showElementsWithin('[data-testid="dashboard-attention"]')
    goOffline()
    // 행을 만드는 마감 조회 쪽을 먼저 풀고 나머지는 붙잡는다.
    const first = gate()
    const rest = gate()
    const early = ['/me/overview/today', '/me/issues', '/notifications']
    renderScreen(
      <InboxProvider>
        <SynthesisLayer />
      </InboxProvider>,
      { handlers: summaryHandlers({}, (path) => (early.includes(path) ? first.promise : rest.promise)) },
    )
    await expectPausedNotice('dashboard-attention-error')
    const retry = screen.getByTestId('dashboard-attention-error-retry')
    act(() => retry.focus())

    goOnline()
    expect(retry).toHaveFocus()
    await act(async () => first.release())
    // 안내가 부분 배너로 바뀌면 초점은 배너의 「다시 시도」로 간다.
    await waitFor(() => expect(screen.getByTestId('dashboard-attention-partial-error-retry')).toHaveFocus())

    await act(async () => rest.release())
    await waitFor(() => expect(screen.queryByTestId('dashboard-attention-partial-error')).toBeNull())
    await waitFor(() => expect(screen.getByTestId('dashboard-attention')).toContainElement(document.activeElement as HTMLElement))
    expect(document.activeElement).not.toBe(document.body)
  })

  test('요약 — 기준일만 끊겼으면 마감 칸은 「–」이고 뼈대에 머물지 않고 끊김을 알린다', async () => {
    await openSummaryWithCache((root) => root !== 'home-today-anchor')
    await expectPausedNotice('dashboard-attention-error')
    expect(cell('오늘 마감')).toHaveAccessibleName(`오늘 마감 ${LIST_PAUSED_LABEL}`)
    expect(cell('멘션')).toHaveAccessibleName('멘션 1건')
    expect(screen.queryByTestId('dashboard-attention-skeleton')).toBeNull()
  })
})

describe('홈 배치 — 연결이 끊긴 채 열기(WP-3604)', () => {
  test('홈 — 레이아웃을 받기 전에 끊기면 「보이는 위젯이 없습니다」가 아니라 끊김을 알리고, 다시 연결되면 위젯을 보인다', async () => {
    goOffline()
    const hold = gate()
    renderScreen(
      <InboxProvider>
        <Dashboard />
      </InboxProvider>,
      {
        handlers: [
          http.get(`${API}/me/dashboard`, async () => {
            await hold.promise
            return HttpResponse.json({ widgets: [{ id: 'quick_actions', type: 'quick_actions', count: 5, hidden: false }], version: 0 })
          }),
        ],
      },
    )
    await expectPausedNotice('dashboard-load-error')
    expect(screen.queryByTestId('dashboard-empty')).toBeNull()
    expect(screen.queryByTestId('dashboard-skeleton')).toBeNull()
    expect(screen.getByTestId('dashboard-edit-toggle')).toHaveAttribute('aria-disabled', 'true')
    await waitFor(() => expect(pausedStatuses(LIST_PAUSED_LABEL)).toHaveLength(1))

    goOnline()
    expect(screen.getByTestId('dashboard-load-error')).toHaveTextContent(LIST_PAUSED_LABEL)

    await act(async () => hold.release())
    expect(await screen.findByTestId('dashboard-quickactions')).toBeInTheDocument()
    expect(screen.queryByTestId('dashboard-load-error')).toBeNull()
    expect(pausedStatuses(LIST_PAUSED_LABEL)).toHaveLength(0)
  })

  test('홈 — 여러 위젯이 함께 끊겨도 끊김은 status 하나로 한 번만 읽고, 다시 연결되면 비운다', async () => {
    const widgets = ['synthesis', 'calendar_today', 'unread_mail'].map((type) => ({ id: type, type, count: 5, hidden: false }))
    function Home() {
      const [open, setOpen] = useState(true)
      return (
        <InboxProvider>
          <button type="button" onClick={() => setOpen((v) => !v)}>홈 여닫기</button>
          {open && <Dashboard />}
        </InboxProvider>
      )
    }
    const { user, queryClient } = renderScreen(<Home />, {
      handlers: [http.get(`${API}/me/dashboard`, () => HttpResponse.json({ widgets, version: 0 })), ...summaryHandlers()],
    })
    await screen.findByRole('link', { name: '이슈 열기: 지연된 이슈' })
    await waitFor(() => expect(queryClient.isFetching()).toBe(0))
    // 홈 배치만 캐시에 남긴 채 끊고 다시 연다.
    const toggle = screen.getByRole('button', { name: '홈 여닫기' })
    await user.click(toggle)
    goOffline()
    act(() => queryClient.removeQueries({ predicate: (q) => !(q.state.data as { widgets?: unknown } | undefined)?.widgets }))
    await user.click(toggle)

    for (const id of ['dashboard-attention-error', 'dash-calendar-error', 'dash-mail-error']) {
      await expectPausedNotice(id)
      expect(screen.getByTestId(id)).not.toHaveAttribute('role')
    }
    await waitFor(() => expect(pausedStatuses(LIST_PAUSED_LABEL)).toHaveLength(1))

    goOnline()
    await waitFor(() => expect(pausedStatuses(LIST_PAUSED_LABEL)).toHaveLength(0))
    expect(await screen.findByRole('link', { name: '이슈 열기: 지연된 이슈' })).toBeInTheDocument()
  })
})
