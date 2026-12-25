// 모바일 타일 요약 — 「이슈 목록」의 저장한 뷰 모드(WP-2319)가 데스크톱 본문과 같은 데이터·문구를 쓰는지, 모든 요약이 끊김을 알리는지(WP-3565) 본다.
import { useQueryClient } from '@tanstack/react-query'
import { act, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse, type JsonBodyType } from 'msw'
import { type ReactNode, useState } from 'react'
import { describe, expect, test } from 'vitest'

import { mailMessageKeys } from '@/hooks/queries/mailMessageKeys'
import { ACCESSIBLE_VIEWS_KEY } from '@/hooks/queries/savedViewKeys'
import { LIST_PAUSED_LABEL } from '@/hooks/useNextPageRequest'
import { controlOnline } from '@/test/offline'
import { renderScreen } from '@/test/renderScreen'
import type { AccessibleSavedView } from '@/types/savedView'

import { createMeDaySummary } from '../../../../../../e2e/factories/meOverview.factory'
import type { MobileSummaryData, MobileSummaryProps } from '../types'
import { ActivitySummary, CalendarSummary, ChannelsSummary, ContactsSummary, DriveSummary, IssueListSummary, MailListSummary, ProjectsSummary, WikiSummary } from './catalogSummaries'
import { ApprovalPendingSummary, CalendarTodaySummary, MustReadPostsSummary, MyTasksSummary, NotificationsSummary, RecentChatsSummary, SynthesisSummary, UnreadMailSummary } from './systemSummaries'

const API = '/api/v1'
const view = (over: Partial<AccessibleSavedView> & { id: number }): AccessibleSavedView => ({
  name: '뷰', query: '', visibility: 'PRIVATE', mine: true, projectId: 1, projectKey: 'CLA', projectName: 'CLA', ...over,
})
const page = { items: [{ id: 1, projectKey: 'CLA', number: 5, title: '뷰 결과 이슈', status: 'TODO', statusName: '할 일' }], nextCursor: null, hasMore: false }
const ui = (params: Record<string, unknown>) => (
  <IssueListSummary params={params} render={(d) => <div data-testid="s">{d.status}|{d.count ?? ''}|{d.prefix}{d.text}</div>} />
)

test('뷰 모드는 뷰 결과로 요약하고 내 이슈(/me/issues assignee)를 부르지 않는다', async () => {
  const mine: URL[] = []
  const proj: URL[] = []
  renderScreen(ui({ savedViewId: 3 }), {
    handlers: [
      http.get(`${API}/me/saved-views/accessible`, () => HttpResponse.json([view({ id: 3, query: 'priority=HIGH' })])),
      http.get(`${API}/me/issues`, ({ request }) => { mine.push(new URL(request.url)); return HttpResponse.json(page) }),
      http.get(`${API}/projects/CLA/issues`, ({ request }) => { proj.push(new URL(request.url)); return HttpResponse.json(page) }),
    ],
  })
  expect(await screen.findByText(/뷰 결과 이슈/)).toHaveTextContent('ready|1|CLA-5뷰 결과 이슈')
  expect(proj[0].searchParams.get('priority')).toBe('HIGH')
  expect(mine).toHaveLength(0)
})

test('뷰가 목록에 없으면 데스크톱과 같은 문구', async () => {
  renderScreen(ui({ savedViewId: 99 }), { handlers: [http.get(`${API}/me/saved-views/accessible`, () => HttpResponse.json([]))] })
  const el = await screen.findByTestId('s')
  await screen.findByText(/뷰를 찾을 수 없음/)
  expect(el).toHaveTextContent('설정에서 다른 뷰를 고르세요')
})

test('뷰 목록 조회가 실패하면 오류 상태', async () => {
  renderScreen(ui({ savedViewId: 3 }), { handlers: [http.get(`${API}/me/saved-views/accessible`, () => new HttpResponse(null, { status: 500 }))] })
  expect(await screen.findByText(/^error/)).toBeInTheDocument()
})

test('뷰 목록을 받는 동안은 로딩', () => {
  renderScreen(ui({ savedViewId: 3 }), { handlers: [http.get(`${API}/me/saved-views/accessible`, () => new Promise<never>(() => {}))] })
  expect(screen.getByTestId('s')).toHaveTextContent(/^loading/)
})

test('savedViewId 없으면 기존처럼 /me/issues', async () => {
  renderScreen(ui({ assignee: 'me' }), { handlers: [http.get(`${API}/me/issues`, () => HttpResponse.json(page))] })
  expect(await screen.findByText(/뷰 결과 이슈/)).toBeInTheDocument()
})

describe('연결이 끊긴 채 열기(WP-3565)', () => {
  const { goOffline, goOnline } = controlOnline()
  const render = (d: MobileSummaryData) => <div data-testid="s">{d.status}|{d.text}</div>

  // 멈춘 조회는 로딩도 실패도 아니라, 그냥 두면 받은 적 없는 목록을 「없음」이라고 말한다.
  test.each<[string, (props: MobileSummaryProps) => ReactNode, Record<string, unknown>?]>([
    ['이슈', IssueListSummary],
    ['저장한 뷰', IssueListSummary, { savedViewId: 3 }],
    ['메일 계정', MailListSummary],
    ['메일 목록', MailListSummary, { accountId: 3 }],
    ['캘린더', CalendarSummary],
    ['활동', ActivitySummary],
    ['노트', WikiSummary],
    ['연락처', ContactsSummary],
    ['프로젝트', ProjectsSummary],
    ['드라이브', DriveSummary],
    ['채널', ChannelsSummary],
    ['요약', SynthesisSummary],
    ['내 작업', MyTasksSummary],
    ['오늘 일정', CalendarTodaySummary],
    ['알림', NotificationsSummary],
    ['안 읽은 메일', UnreadMailSummary],
    ['최근 대화', RecentChatsSummary],
    ['필독 글', MustReadPostsSummary],
    ['결재 대기', ApprovalPendingSummary],
  ])('%s 요약은 「없음」이 아니라 끊김을 알린다', async (_name, Summary, params) => {
    goOffline()
    const { unmount } = renderScreen(<Summary params={params} render={render} />)
    expect(await screen.findByTestId('s')).toHaveTextContent(`ready|${LIST_PAUSED_LABEL}`)
    // 다시 연결하기 전에 뗀다 — 멈춘 조회가 이어져 요청이 나가지 않게.
    unmount()
  })

  /** 그리기 전에 캐시를 채운다 — 일부만 받아 둔 채 끊긴 상태를 만든다. */
  function Seeded({ entry: [key, data], children }: { entry: [readonly unknown[], unknown]; children: ReactNode }) {
    const queryClient = useQueryClient()
    useState(() => queryClient.setQueryData(key, data))
    return children
  }

  test('뷰 목록만 받아 두고 결과 조회가 끊기면 「이슈 없음」이 아니라 끊김을 알린다', async () => {
    goOffline()
    const { unmount } = renderScreen(
      <Seeded entry={[ACCESSIBLE_VIEWS_KEY, [view({ id: 3 })]]}>
        <IssueListSummary params={{ savedViewId: 3 }} render={render} />
      </Seeded>,
    )
    expect(await screen.findByTestId('s')).toHaveTextContent(`ready|${LIST_PAUSED_LABEL}`)
    unmount()
  })

  test('계정이 정해진 메일 위젯은 계정 목록이 끊겨도 받아 둔 메일을 보인다', async () => {
    goOffline()
    const key = [...mailMessageKeys.list(3, 'INBOX', '', false, '', false), { limit: 1 }]
    const { unmount } = renderScreen(
      <Seeded entry={[key, [{ id: 1, subject: '견적 요청', fromName: '김철수', fromAddress: 'kim@a.com' }]]}>
        <MailListSummary params={{ accountId: 3 }} render={render} />
      </Seeded>,
    )
    expect(await screen.findByTestId('s')).toHaveTextContent('ready|김철수 · 견적 요청')
    unmount()
  })

  /** 단추로 요약 한 줄을 여닫는다 — 먼저 열어 캐시를 채운다. */
  function Toggle({ Summary }: { Summary: (props: MobileSummaryProps) => ReactNode }) {
    const [open, setOpen] = useState(true)
    return (
      <>
        <button type="button" onClick={() => setOpen((v) => !v)}>요약 여닫기</button>
        {open && <Summary render={render} />}
      </>
    )
  }

  const get = (path: string, body: JsonBodyType) => http.get(`${API}${path}`, () => HttpResponse.json(body))

  // 기준일 조회만 멈추면 나머지가 캐시에 있어도 확정되지 않는다 — 끊김을 보지 않으면 뼈대가 끝나지 않는다(WP-3604).
  test.each<[string, (props: MobileSummaryProps) => ReactNode, RegExp]>([
    ['내 작업', MyTasksSummary, /뷰 결과 이슈/],
    ['요약', SynthesisSummary, /마감/],
  ])('%s — 기준일만 끊겼으면 뼈대에 머물지 않고 끊김을 알리며, 다시 연결되면 내용을 보인다', async (_name, Summary, content) => {
    const { user, queryClient } = renderScreen(<Toggle Summary={Summary} />, {
      handlers: [
        get('/me/overview/today', createMeDaySummary()),
        get('/me/issues', page),
        get('/me/watched-issues', { items: [], nextCursor: null, hasMore: false }),
        get('/notifications', []),
        get('/me/mail-summary', { unreadCount: 0, needsReplyCount: 0, classificationActive: false, recent: [] }),
        get('/calendar/events', []),
        get('/calendars', []),
        get('/me/messaging-summary', { unreadConversationCount: 0, needsReplyCount: 0, aiAttentionCount: 0, attentionCount: 0, recent: [] }),
      ],
    })
    await waitFor(() => expect(screen.getByTestId('s')).toHaveTextContent(content))
    await waitFor(() => expect(queryClient.isFetching()).toBe(0))
    const toggle = screen.getByRole('button', { name: '요약 여닫기' })
    await user.click(toggle)
    goOffline()
    act(() => queryClient.removeQueries({ queryKey: ['home-today-anchor'] }))
    await user.click(toggle)

    await waitFor(() => expect(screen.getByTestId('s')).toHaveTextContent(`ready|${LIST_PAUSED_LABEL}`))

    goOnline()
    await waitFor(() => expect(screen.getByTestId('s')).toHaveTextContent(content))
    expect(screen.queryByText(LIST_PAUSED_LABEL)).toBeNull()
  })

  test('다시 연결되면 내용을 보인다', async () => {
    goOffline()
    renderScreen(<DriveSummary render={render} />, {
      handlers: [
        http.get(`${API}/drive/spaces`, () =>
          HttpResponse.json([{ id: 1, name: '디자인팀', type: 'TEAM', ownerId: 1, role: 'VIEWER', archived: false, createdAt: '2024-01-01T00:00:00Z' }]),
        ),
      ],
    })
    expect(await screen.findByText(LIST_PAUSED_LABEL)).toBeInTheDocument()

    goOnline()
    expect(await screen.findByText(/디자인팀/)).toBeInTheDocument()
    expect(screen.queryByText(LIST_PAUSED_LABEL)).toBeNull()
  })
})
