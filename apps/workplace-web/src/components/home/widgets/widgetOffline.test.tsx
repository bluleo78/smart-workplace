// 끊긴 채 처음 연 홈 목록 위젯(WP-3604) — 「없습니다」 대신 끊김을 알리고, 다시 연결되면 내용(또는 진짜 빈 상태)으로 바뀐다.
// 드라이브 위젯의 같은 판정은 pages/home/homeWidgetChat.test.tsx 에 있다.
import { act, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { describe, expect, test } from 'vitest'

import { useMailMessages } from '@/hooks/queries/useMailMessages'
import { useProject } from '@/hooks/queries/useProjects'
import { LIST_PAUSED_LABEL } from '@/hooks/useNextPageRequest'
import { gate } from '@/test/loadErrorRetry'
import { expectPausedNotice, type OfflineWidgetRow, offlineWidgets } from '@/test/offlineWidgets'
import { renderScreen } from '@/test/renderScreen'
import type { ActivityPage } from '@/types/home'
import type { AccessibleSavedView } from '@/types/savedView'

import { calendar, calendarEvent } from '../../../../e2e/factories/calendar.factory'
import { external, externalDetail, page } from '../../../../e2e/factories/contacts.factory'
import { createIssue, createIssueDetail, createIssueSearchResponse } from '../../../../e2e/factories/issue.factory'
import { mailAccount, summary } from '../../../../e2e/factories/mail.factory'
import { createChannel } from '../../../../e2e/factories/messaging.factory'
import { createMember, createProject } from '../../../../e2e/factories/project.factory'
import { wikiPageDetail, wikiPageSummary, wikiSpace } from '../../../../e2e/factories/wiki.factory'
import { createBoardDraftDetail } from '../../../test/kits/board/factories'
import ActivityWidget from './ActivityWidget'
import BoardPostDraftWidget from './BoardPostDraftWidget'
import CalendarWidget from './CalendarWidget'
import ChannelsWidget from './ChannelsWidget'
import ContactsWidget from './ContactsWidget'
import ContactWidget from './ContactWidget'
import EventWidget from './EventWidget'
import IssueDetailWidget from './IssueDetailWidget'
import IssueListWidget from './IssueListWidget'
import MailListWidget from './MailListWidget'
import MyTasksWidget from './MyTasksWidget'
import ProjectsWidget from './ProjectsWidget'
import ProjectWidget from './ProjectWidget'
import WikiPageWidget from './WikiPageWidget'
import WikiWidget from './WikiWidget'

const API = '/api/v1'
const { goOffline, goOnline, openOffline, testRows } = offlineWidgets()

/** 오늘 오전 9시 — 일정 위젯의 기본 범위(오늘)에 들어가게 한다. */
const today = new Date()
today.setHours(9, 0, 0, 0)
const event = calendarEvent({ title: '팀 회의', startsAt: today.toISOString(), endsAt: new Date(today.getTime() + 3_600_000).toISOString() })

const activity: ActivityPage = {
  items: [
    {
      id: 1, issueId: 1, projectKey: 'WP', issueNumber: 1, issueTitle: '로그인 고치기', actorId: 1, actorName: '김멤버',
      actorKind: 'HUMAN', eventType: 'CREATED', createdAt: '2024-01-01T00:00:00Z',
    },
  ],
  nextCursor: null,
}

/** 건수만 보는 이슈 목록 — 번호만 다른 n 건. */
const issues = (n: number) => createIssueSearchResponse(Array.from({ length: n }, (_, i) => createIssue({ id: i + 1, number: i + 1 })))

const accountsHandler = http.get(`${API}/mail/accounts`, () => HttpResponse.json([mailAccount()]))
const MAIL_PATH = '/mail/accounts/1/messages'

/** 저장한 뷰 — 프로젝트 뷰(3)와 「모든 이슈」 뷰(7). */
const savedView = (over: Partial<AccessibleSavedView> & { id: number }): AccessibleSavedView => ({
  name: '뷰', query: '', visibility: 'PRIVATE', mine: true, projectId: null, projectKey: null, projectName: null, ...over,
})
const views = [savedView({ id: 3, projectId: 1, projectKey: 'WP', projectName: '워크플레이스' }), savedView({ id: 7, query: 'project=WP' })]
const viewsHandler = http.get(`${API}/me/saved-views/accessible`, () => HttpResponse.json(views))
const projectList = { content: [createProject({ key: 'WP', name: '워크플레이스' })], page: 0, size: 1, totalElements: 1, totalPages: 1 }
const projectsHandler = http.get(`${API}/projects`, () => HttpResponse.json(projectList))
const oneIssue = createIssueSearchResponse([createIssue({ title: '로그인 고치기' })])
const noIssue = createIssueSearchResponse([])

const rows: OfflineWidgetRow[] = [
  { name: '일정', element: <CalendarWidget />, path: '/calendar/events', full: [event], empty: [], errorId: 'calendar-error', emptyId: 'calendar-empty', itemText: '팀 회의' },
  { name: '채널', element: <ChannelsWidget />, path: '/messaging/channels', full: [createChannel({ name: 'general' })], empty: [], errorId: 'channels-error', emptyId: 'channels-empty', itemText: 'general' },
  { name: '연락처', element: <ContactsWidget />, path: '/contacts', full: page([external({ name: '박외부' })]), empty: page([]), errorId: 'contacts-error', emptyId: 'contacts-empty', itemText: '박외부' },
  {
    name: '프로젝트', element: <ProjectsWidget />, path: '/projects', errorId: 'projects-error', emptyId: 'projects-empty', itemText: '워크플레이스',
    full: { content: [createProject({ name: '워크플레이스' })], page: 0, size: 20, totalElements: 1, totalPages: 1 },
    empty: { content: [], page: 0, size: 20, totalElements: 0, totalPages: 0 },
  },
  { name: '노트(공간)', element: <WikiWidget />, path: '/wiki/spaces', full: [wikiSpace({ name: '팀 노트' })], empty: [], errorId: 'wiki-error', emptyId: 'wiki-empty', itemText: '팀 노트' },
  {
    name: '노트(페이지 트리)', element: <WikiWidget params={{ spaceId: 3 }} />, path: '/wiki/spaces/3/pages', errorId: 'wiki-error', emptyId: 'wiki-empty', itemText: '회의록',
    full: [wikiPageSummary({ title: '회의록' })], empty: [],
    others: [http.get(`${API}/wiki/spaces`, () => HttpResponse.json([]))],
  },
  { name: '활동', element: <ActivityWidget />, path: '/me/activity', full: activity, empty: { items: [], nextCursor: null }, errorId: 'activity-error', emptyId: 'activity-empty', itemText: '로그인 고치기' },
  { name: '메일 목록', element: <MailListWidget />, path: MAIL_PATH, full: [summary({ subject: '주간 보고' })], empty: [], errorId: 'maillist-error', emptyId: 'maillist-empty', itemText: '주간 보고', others: [accountsHandler] },
  {
    name: '내 할 일', element: <MyTasksWidget />, path: '/me/issues', full: issues(3), empty: issues(0), errorId: 'mytasks-error', itemText: '3',
    others: [http.get(`${API}/me/watched-issues`, () => HttpResponse.json(issues(0)))],
  },
  { name: '이슈 목록(내 이슈)', element: <IssueListWidget />, path: '/me/issues', full: oneIssue, empty: noIssue, errorId: 'issuelist-error', emptyId: 'issuelist-empty', itemText: '로그인 고치기' },
  {
    name: '이슈 목록(저장한 프로젝트 뷰)', element: <IssueListWidget params={{ savedViewId: 3 }} />, path: '/projects/WP/issues', full: oneIssue, empty: noIssue,
    errorId: 'issuelist-error', emptyId: 'issuelist-empty', itemText: '로그인 고치기', others: [viewsHandler],
  },
  {
    name: '이슈 목록(저장한 「모든 이슈」 뷰)', element: <IssueListWidget params={{ savedViewId: 7 }} />, path: '/me/issues', full: oneIssue, empty: noIssue,
    errorId: 'issuelist-error', emptyId: 'issuelist-empty', itemText: '로그인 고치기', others: [viewsHandler, projectsHandler],
  },
  {
    name: '이슈 상세', element: <IssueDetailWidget params={{ projectKey: 'WP', number: 1 }} />, path: '/projects/WP/issues/1',
    full: createIssueDetail({ summary: createIssue({ title: '상세 이슈' }) }), errorId: 'issuedetail-error', itemText: '상세 이슈',
  },
  { name: '일정 상세', element: <EventWidget params={{ eventId: 1 }} />, path: '/calendar/events/1', full: event, errorId: 'event-error', itemText: '팀 회의' },
  { name: '연락처 상세', element: <ContactWidget params={{ externalId: 5 }} />, path: '/contacts/external/5', full: externalDetail({ name: '박외부' }), errorId: 'contact-error', itemText: '박외부' },
  {
    name: '프로젝트 상세', element: <ProjectWidget params={{ projectKey: 'WP' }} />, path: '/projects/WP', full: createProject({ key: 'WP', name: '워크플레이스' }),
    errorId: 'project-error', itemText: '워크플레이스', others: [http.get(`${API}/projects/WP/members`, () => HttpResponse.json([createMember()]))],
  },
  { name: '노트 페이지', element: <WikiPageWidget params={{ pageId: 9 }} />, path: '/wiki/pages/9', full: wikiPageDetail({ id: 9, title: '회의록' }), errorId: 'wiki_page-error', itemText: '회의록' },
  { name: '게시판 초안', element: <BoardPostDraftWidget params={{ draftId: 7 }} />, path: '/board-post-drafts/7', full: createBoardDraftDetail({ id: 7 }), errorId: 'board_post_draft-error', itemText: '연말 휴무 안내' },
]

describe('홈 목록 위젯 — 연결이 끊긴 채 열기(WP-3604)', () => {
  testRows(rows)

  test('메일 목록 — 계정을 받은 뒤 메일을 받는 동안에도 끊김 안내가 남는다', async () => {
    let accounts = 0
    const view = openOffline(<MailListWidget />, MAIL_PATH, [summary({ subject: '주간 보고' })], [
      http.get(`${API}/mail/accounts`, () => {
        accounts += 1
        return HttpResponse.json([mailAccount()])
      }),
    ])
    await expectPausedNotice('maillist-error')

    goOnline()
    // 메일 조회는 계정 응답을 받아야 시작된다.
    await waitFor(() => expect(view.calls()).toBe(1))
    expect(accounts).toBe(1)
    expect(screen.getByTestId('maillist-error')).toHaveTextContent(LIST_PAUSED_LABEL)

    await view.release()
    expect(await screen.findByText('주간 보고')).toBeInTheDocument()
  })

  test('메일 목록 — 지정한 계정의 메일이 캐시에 있으면 계정 조회가 끊겨도 메일을 그대로 보인다', async () => {
    const hold = gate()
    let accountCalls = 0
    // 계정을 지정한 메일 목록을 먼저 받아 캐시에 둔 뒤(다른 화면에서 본 상태), 끊고 위젯을 연다.
    function Harness() {
      const [open, setOpen] = useState(false)
      const cached = useMailMessages(1, 'INBOX', '', false, '', false)
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>{cached.data ? '위젯 열기' : '받는 중'}</button>
          {open && <MailListWidget params={{ accountId: 1 }} />}
        </>
      )
    }
    const { user } = renderScreen(<Harness />, {
      handlers: [
        http.get(`${API}${MAIL_PATH}`, () => HttpResponse.json([summary({ subject: '주간 보고' })])),
        http.get(`${API}/mail/accounts`, async () => {
          accountCalls += 1
          await hold.promise
          return HttpResponse.json([mailAccount()])
        }),
      ],
    })
    const openButton = await screen.findByRole('button', { name: '위젯 열기' })
    goOffline()
    await user.click(openButton)
    expect(screen.getByText('주간 보고')).toBeInTheDocument()
    expect(screen.queryByTestId('maillist-error')).toBeNull()

    // 다시 연결돼 계정을 받는 동안에도 메일이 뼈대로 가려지지 않는다.
    goOnline()
    await waitFor(() => expect(accountCalls).toBe(1))
    expect(screen.getByText('주간 보고')).toBeInTheDocument()
    await act(async () => hold.release())
  })

  test('저장한 뷰 — 다시 연결됐는데 프로젝트 목록이 500 이면 끊김에 갇히지 않고 실패를 알린다', async () => {
    goOffline()
    renderScreen(<IssueListWidget params={{ savedViewId: 7 }} />, {
      handlers: [viewsHandler, http.get(`${API}/projects`, () => new HttpResponse(null, { status: 500 }))],
    })
    await expectPausedNotice('issuelist-error')

    goOnline()
    // 「불러오지 못했습니다」는 끊김 문구의 부분 문자열이라, 끊김 문구가 사라진 뒤에 실패 문구를 본다.
    await waitFor(() => expect(screen.getByTestId('issuelist-error')).not.toHaveTextContent(LIST_PAUSED_LABEL))
    expect(screen.getByTestId('issuelist-error')).toHaveTextContent('불러오지 못했습니다')
  })

  test('저장한 뷰 — 다시 연결됐는데 뷰가 지워졌으면 「뷰를 찾을 수 없음」', async () => {
    goOffline()
    renderScreen(<IssueListWidget params={{ savedViewId: 99 }} />, { handlers: [viewsHandler] })
    await expectPausedNotice('issuelist-error')

    goOnline()
    expect(await screen.findByText('뷰를 찾을 수 없음')).toBeInTheDocument()
    expect(screen.queryByTestId('issuelist-error')).toBeNull()
  })

  test('끊긴 채 미리보기(previewData)를 그리면 안내 없이 미리보기를 보인다', () => {
    goOffline()
    renderScreen(<IssueListWidget previewData={oneIssue} />)
    expect(screen.getByText('로그인 고치기')).toBeInTheDocument()
    expect(screen.queryByTestId('issuelist-error')).toBeNull()
  })

  test('끊겨도 캐시된 목록은 그대로 보인다', async () => {
    const { queryClient } = renderScreen(<IssueListWidget />, {
      handlers: [http.get(`${API}/me/issues`, () => HttpResponse.json(oneIssue))],
    })
    expect(await screen.findByText('로그인 고치기')).toBeInTheDocument()

    goOffline()
    // 다시 받기를 걸어 조회가 끊김으로 멈춘 상태를 만든다.
    act(() => void queryClient.invalidateQueries())
    await waitFor(() => expect(queryClient.isFetching()).toBe(0))
    expect(screen.getByText('로그인 고치기')).toBeInTheDocument()
    expect(screen.queryByTestId('issuelist-error')).toBeNull()
  })

  test('프로젝트 상세 — 상세가 캐시에 있고 멤버만 끊기면 이름·설명은 두고 멤버 자리에서만 알린다', async () => {
    // 상세만 먼저 받아 캐시에 둔 뒤, 끊고 위젯을 연다.
    function Harness() {
      const [open, setOpen] = useState(false)
      const cached = useProject('WP')
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>{cached.data ? '위젯 열기' : '받는 중'}</button>
          {open && <ProjectWidget params={{ projectKey: 'WP' }} />}
        </>
      )
    }
    const { user } = renderScreen(<Harness />, {
      handlers: [
        http.get(`${API}/projects/WP`, () => HttpResponse.json(createProject({ key: 'WP', name: '워크플레이스', description: '프로젝트 설명' }))),
        http.get(`${API}/projects/WP/members`, () => HttpResponse.json([createMember({ name: '김멤버' })])),
      ],
    })
    const openButton = await screen.findByRole('button', { name: '위젯 열기' })
    goOffline()
    await user.click(openButton)
    await expectPausedNotice('project-members-error')
    expect(screen.getByText('워크플레이스')).toBeInTheDocument()
    expect(screen.getByText('프로젝트 설명')).toBeInTheDocument()
    expect(screen.queryByTestId('project-error')).toBeNull()

    goOnline()
    expect(await screen.findByText('김멤버')).toBeInTheDocument()
    expect(screen.queryByTestId('project-members-error')).toBeNull()
  })

  test('프로젝트 상세 — 멤버 조회만 실패하면 이름은 두고 멤버 자리에서 알리며, 다시 시도는 멤버만 부른다', async () => {
    let projects = 0
    let members = 0
    const { user } = renderScreen(<ProjectWidget params={{ projectKey: 'WP' }} />, {
      handlers: [
        http.get(`${API}/projects/WP`, () => {
          projects += 1
          return HttpResponse.json(createProject({ key: 'WP', name: '워크플레이스' }))
        }),
        http.get(`${API}/projects/WP/members`, () => {
          members += 1
          return members === 1 ? new HttpResponse(null, { status: 500 }) : HttpResponse.json([createMember({ name: '김멤버' })])
        }),
      ],
    })
    expect(await screen.findByTestId('project-members-error')).toHaveAttribute('role', 'alert')
    expect(screen.getByText('워크플레이스')).toBeInTheDocument()

    await user.click(screen.getByTestId('project-members-error-retry'))
    expect(await screen.findByText('김멤버')).toBeInTheDocument()
    expect(projects).toBe(1)
  })

  test('일정 — 캘린더 목록이 늦어도 뼈대로 바뀌지 않는다', async () => {
    let events = 0
    // 홈 대시보드 카드 모드 — 일정은 곧바로 답하고 내 캘린더 목록만 붙잡는다.
    const view = openOffline(<CalendarWidget followCalendarLayers />, '/calendars', [calendar()], [
      http.get(`${API}/calendar/events`, () => {
        events += 1
        return HttpResponse.json([event])
      }),
    ])
    await expectPausedNotice('calendar-error')

    goOnline()
    await waitFor(() => expect(view.calls()).toBe(1))
    await waitFor(() => expect(events).toBe(1))
    // 일정 응답이 화면에 반영될 틈을 준 뒤에도 안내가 그대로다.
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 50)))
    expect(screen.getByTestId('calendar-error')).toHaveTextContent(LIST_PAUSED_LABEL)
    // 목록을 기다리는 동안 「다시 시도」는 진행 중으로 잠겨, 눌러도 받은 일정을 다시 부르지 않는다.
    const retry = screen.getByTestId('calendar-error-retry')
    expect(retry).toHaveAttribute('aria-busy', 'true')
    act(() => retry.click())
    expect(events).toBe(1)

    await view.release()
    expect(await screen.findByText('팀 회의')).toBeInTheDocument()
    expect(screen.queryByTestId('calendar-error')).toBeNull()
  })
})
