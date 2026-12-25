// 끊긴 채 처음 연 홈의 펼친 본문(WP-3604) — 「없습니다」·끝없는 뼈대 대신 끊김을 알리고, 다시 연결되면 내용(또는 진짜 빈 상태)으로 바뀐다.
import { act, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { describe, expect, test } from 'vitest'

import { useSynthesisToday } from '@/components/home/synthesis/useSynthesisToday'
import { InboxProvider } from '@/components/layout/InboxContext'
import { useMyIssues, useWatchedIssues } from '@/hooks/queries/useHomeQueries'
import { LIST_PAUSED_LABEL } from '@/hooks/useNextPageRequest'
import { createApprovalPage, createApprovalSummary } from '@/test/kits/approval/factories'
import { expectPausedNotice, type OfflineWidgetRow, offlineWidgets } from '@/test/offlineWidgets'
import { renderScreen } from '@/test/renderScreen'

import { calendar, calendarEvent } from '../../../../../e2e/factories/calendar.factory'
import { createIssue, createIssueSearchResponse } from '../../../../../e2e/factories/issue.factory'
import { createMeDaySummary } from '../../../../../e2e/factories/meOverview.factory'
import { createPostPage } from '../../../../test/kits/board/factories'
import { widgetPreviewFixtures } from '../widgetPreviewFixtures'
import ApprovalPendingBody from './ApprovalPendingBody'
import CalendarTodayBody from './CalendarTodayBody'
import ConversationsBody from './ConversationsBody'
import MustReadPostsBody from './MustReadPostsBody'
import MyTasksBody from './MyTasksBody'
import NotificationsBody from './NotificationsBody'
import PriorityQuadrantBody from './PriorityQuadrantBody'
import UnreadMailBody from './UnreadMailBody'

const API = '/api/v1'
const { goOffline, goOnline, testRows } = offlineWidgets()

/** 오늘 오전 9시 — 오늘 일정 본문에 남는다. */
const today = new Date()
today.setHours(9, 0, 0, 0)
const event = calendarEvent({ title: '팀 회의', startsAt: today.toISOString(), endsAt: new Date(today.getTime() + 3_600_000).toISOString() })

const doc = createApprovalSummary({ id: 301, title: '결재 문서 1', myTurnKind: 'APPROVAL' })
const oneIssue = createIssueSearchResponse([createIssue({ title: '로그인 고치기', status: 'IN_PROGRESS' })])
const noIssue = createIssueSearchResponse([])

const todayHandler = http.get(`${API}/me/overview/today`, () => HttpResponse.json(createMeDaySummary()))
const watchedHandler = http.get(`${API}/me/watched-issues`, () => HttpResponse.json(noIssue))

const rows: OfflineWidgetRow[] = [
  {
    name: '결재 대기', element: <ApprovalPendingBody />, path: '/approval/documents', full: createApprovalPage([doc]), empty: createApprovalPage([]),
    errorId: 'dash-approval-error', emptyId: 'dash-approval-empty', itemText: '결재 문서 1',
  },
  {
    name: '오늘 일정', element: <CalendarTodayBody />, path: '/calendar/events', full: [event], empty: [], errorId: 'dash-calendar-error',
    emptyId: 'dash-calendar-empty', itemText: '팀 회의', others: [http.get(`${API}/calendars`, () => HttpResponse.json([calendar()]))],
  },
  {
    name: '대화', element: <ConversationsBody />, path: '/me/messaging-summary', errorId: 'dash-chat-error', emptyId: 'dash-chat-empty', itemText: /검토 끝나면/,
    full: { unreadConversationCount: 1, needsReplyCount: 1, aiAttentionCount: 0, attentionCount: 2, recent: widgetPreviewFixtures.recent_chats as never },
    empty: { unreadConversationCount: 0, needsReplyCount: 0, aiAttentionCount: 0, attentionCount: 0, recent: [] },
  },
  {
    name: '필독 글', element: <MustReadPostsBody />, path: '/board-posts/must-read', full: createPostPage(widgetPreviewFixtures.must_read_posts as never),
    empty: createPostPage([]), errorId: 'dash-must-read-error', emptyId: 'dash-must-read-empty', itemText: '연말 정산 서류 제출',
  },
  {
    name: '알림', element: <InboxProvider><NotificationsBody /></InboxProvider>, path: '/notifications', full: widgetPreviewFixtures.notifications as never,
    empty: [], errorId: 'dash-notif-error', emptyId: 'dash-notif-empty', itemText: /대시보드 위젯 프리뷰 추가/,
  },
  {
    name: '안 읽은 메일', element: <UnreadMailBody />, path: '/me/mail-summary', errorId: 'dash-mail-error', emptyId: 'dash-mail-empty', itemText: /스프린트 리뷰 일정/,
    full: { unreadCount: 1, needsReplyCount: 1, classificationActive: true, recent: widgetPreviewFixtures.unread_mail as never },
    empty: { unreadCount: 0, needsReplyCount: 0, classificationActive: true, recent: [] },
  },
  {
    name: 'AI 우선순위', element: <PriorityQuadrantBody />, path: '/me/priority-items', full: { items: widgetPreviewFixtures.priority_quadrant as never },
    empty: { items: [] }, errorId: 'priority-quadrant-error', emptyId: 'priority-quadrant-empty', itemText: '로그인 세션 만료 버그 수정',
  },
  {
    name: '내 작업', element: <MyTasksBody />, path: '/me/issues', full: oneIssue, empty: noIssue, errorId: 'dash-mytasks-error',
    emptyId: 'dash-mytasks-empty', itemText: '로그인 고치기', others: [watchedHandler, todayHandler],
  },
]

/** ready 가 참이 될 때까지 다른 조회로 캐시를 채운 뒤, 단추를 눌러 「내 작업」을 연다. */
function CachedThenOpen({ useCache }: { useCache: () => boolean }) {
  const [open, setOpen] = useState(false)
  const ready = useCache()
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>{ready ? '위젯 열기' : '받는 중'}</button>
      {open && <MyTasksBody />}
    </>
  )
}

/** 캐시를 채운 뒤 끊고 「내 작업」을 연다. */
async function openMyTasksWithCache(useCache: () => boolean) {
  const { user } = renderScreen(<CachedThenOpen useCache={useCache} />, {
    handlers: [http.get(`${API}/me/issues`, () => HttpResponse.json(oneIssue)), watchedHandler, todayHandler],
  })
  const button = await screen.findByRole('button', { name: '위젯 열기' })
  goOffline()
  await user.click(button)
}

/** 담당 이슈와 기준일(오늘 요약)만 받아 둔다 — 구독 이슈는 비어 있다. */
function useAssignedAndAnchor() {
  const assigned = useMyIssues({ assignee: 'me', size: 50 })
  const { serverKey } = useSynthesisToday()
  return !!assigned.data && serverKey !== null
}

/** 두 목록만 받아 둔다 — 기준일은 비어 있다. */
function useBothLists() {
  const assigned = useMyIssues({ assignee: 'me', size: 50 })
  const watched = useWatchedIssues()
  return !!assigned.data && !!watched.data
}

describe('홈 펼친 본문 — 연결이 끊긴 채 열기(WP-3604)', () => {
  testRows(rows)

  test('내 작업 — 담당 이슈는 캐시에 있고 구독 이슈만 끊겼으면 끊김을 알린다', async () => {
    await openMyTasksWithCache(useAssignedAndAnchor)
    await expectPausedNotice('dash-mytasks-error')
    // 담당 이슈만으로 반쪽 목록·「없습니다」를 그리지 않는다.
    expect(screen.queryByTestId('dash-mytasks')).toBeNull()
  })

  test('내 작업 — 목록은 캐시에 있고 기준일만 끊겼으면 뼈대에 머물지 않고 끊김을 알린다', async () => {
    await openMyTasksWithCache(useBothLists)
    await expectPausedNotice('dash-mytasks-error')
    expect(screen.queryByLabelText('불러오는 중')).toBeNull()

    goOnline()
    expect(await screen.findByText('로그인 고치기')).toBeInTheDocument()
    expect(screen.queryByTestId('dash-mytasks-error')).toBeNull()
  })

  test('AI 우선순위 — 서버 오류면 실패 문구와 다시 시도를 보인다', async () => {
    renderScreen(<PriorityQuadrantBody />, {
      handlers: [http.get(`${API}/me/priority-items`, () => new HttpResponse(null, { status: 500 }))],
    })
    const notice = await screen.findByTestId('priority-quadrant-error')
    expect(notice).toHaveTextContent('우선순위 정보를 불러오지 못했습니다')
    expect(notice).not.toHaveTextContent(LIST_PAUSED_LABEL)
    expect(within(notice).getByRole('button', { name: /다시 시도/ })).toBeInTheDocument()
  })

  test('결재 — 반려 의견을 쓰는 중에는 끊겨도 행이 남는다', async () => {
    const { user, queryClient } = renderScreen(<ApprovalPendingBody />, {
      handlers: [http.get(`${API}/approval/documents`, () => HttpResponse.json(createApprovalPage([doc, createApprovalSummary({ id: 302, title: '결재 문서 2' })])))],
    })
    await user.click(await screen.findByRole('button', { name: '반려: 결재 문서 1' }))
    await user.type(screen.getByRole('textbox', { name: '의견: 결재 문서 1' }), '금액 확인')

    goOffline()
    // 캐시를 지워 다시 받기가 끊김으로 멈춘 상태(데이터 없음)를 만든다.
    await act(async () => void queryClient.resetQueries())
    // 쓰지 않던 행이 빠지면 끊긴 상태가 화면에 반영된 것이다.
    await waitFor(() => expect(screen.queryByText('결재 문서 2')).toBeNull())
    expect(screen.getByRole('textbox', { name: '의견: 결재 문서 1' })).toHaveValue('금액 확인')
    expect(screen.queryByTestId('dash-approval-error')).toBeNull()
    expect(screen.queryByText(LIST_PAUSED_LABEL)).toBeNull()
  })
})
