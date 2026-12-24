// 실제 앱 메뉴를 숨겼을 때의 동작(WP-3398) — 새 항목 점의 재료(메일·대화·결재·게시판)와 노트 메뉴의 닫힘 규칙.
// 틀 자체(접기·초점·저장)는 sidebarHide.test.tsx 가 메뉴 대역으로 본다. 여기서는 앱 레이아웃과 메뉴를 그대로 띄우고 본문만 빈 화면으로 둔다.
import { act, screen, waitFor } from '@testing-library/react'
import type { UserEvent } from '@testing-library/user-event'
import { http, HttpResponse, type RequestHandler } from 'msw'
import type { ComponentType } from 'react'
import { Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest'

import { ApprovalModuleLayout } from '@/components/approval-app/ApprovalModuleLayout'
import { BoardModuleLayout } from '@/components/board-app/BoardModuleLayout'
import { ChatModuleLayout } from '@/components/chat/ChatModuleLayout'
import { Page } from '@/components/layout/Page'
import { MailModuleLayout } from '@/components/mail/MailModuleLayout'
import { WikiModuleLayout } from '@/components/wiki/WikiModuleLayout'
import { listenRenderProbe } from '@/lib/renderProbe'
import { createApprovalPage } from '@/test/kits/approval/factories'
import { createPostPage } from '@/test/kits/board/factories'
import { calendarHandlers, renderCalendarPage } from '@/test/kits/calendar/testkit-b8'
import { shellHandlers } from '@/test/msw/baseHandlers'
import { renderScreen } from '@/test/renderScreen'
import type { MailUnreadCounts } from '@/types/mailMessage'

import { calendar } from '../../../../e2e/factories/calendar.factory'
import { mailAccount } from '../../../../e2e/factories/mail.factory'
import { createChannel, createDm, createDmParticipant } from '../../../../e2e/factories/messaging.factory'
import { wikiPageSummary, wikiSpace } from '../../../../e2e/factories/wiki.factory'

/** 앱 레이아웃을 메뉴를 숨긴 채 띄운다. routes 는 그 앱이 주소에서 읽는 값(:accountId 등)을 주는 패턴이다. */
function renderHidden(Layout: ComponentType, { widthKey, path, routes, handlers }: { widthKey: string; path: string; routes: string[]; handlers: RequestHandler[] }) {
  localStorage.setItem(`sidebar-collapsed:${widthKey}`, '1')
  const body = (
    <Page>
      <Page.Header title="화면" />
    </Page>
  )
  return renderScreen(
    <Routes>
      <Route element={<Layout />}>
        {routes.map((r) => (
          <Route key={r} path={r} element={body} />
        ))}
      </Route>
    </Routes>,
    { path, handlers: [...handlers, ...shellHandlers] },
  )
}

const mode = () => screen.getByTestId('sidebar-frame').dataset.mode
const opener = () => screen.getByTestId('sidebar-open')

beforeEach(() => localStorage.clear())

// ── 새 항목 점 ─────────────────────────────────────────────

const mailCounts = (over: Partial<MailUnreadCounts> = {}) =>
  http.get('/api/v1/mail/accounts/:id/unread-counts', () =>
    HttpResponse.json({
      classificationActive: true,
      inbox: 0,
      byCategory: { 업무: 0, 개인: 0, 알림: 0, 프로모션: 0, 뉴스레터: 0 },
      needsReply: 0,
      ...over,
    } satisfies MailUnreadCounts),
  )
const channels = (over: Parameters<typeof createChannel>[0]) => http.get('/api/v1/messaging/channels', () => HttpResponse.json([createChannel({ id: 1, ...over })]))
const dms = (unreadCount: number) =>
  http.get('/api/v1/messaging/dms', () =>
    HttpResponse.json([
      createDm({ id: 2, unreadCount, participants: [createDmParticipant({ userId: 1, name: 'Tester' }), createDmParticipant({ userId: 2, name: '김상대' })] }),
    ]),
  )
const threads = (count: number) => http.get('/api/v1/messaging/threads/inbox/unread-count', () => HttpResponse.json({ count }))
/** 함마다 건수를 준다 — 적지 않은 함은 0건. */
const approvals = (totals: Record<string, number>) =>
  http.get('/api/v1/approval/documents', ({ request }) => HttpResponse.json(createApprovalPage([], { total: totals[new URL(request.url).searchParams.get('box') ?? ''] ?? 0 })))
const mustRead = (totalElements: number) => http.get('/api/v1/board-posts/must-read', () => HttpResponse.json(createPostPage([], { totalElements })))
/** 응답하지 않는 조회. onRequest 는 요청이 도착할 때마다 불린다. */
const never = (path: string, onRequest: () => void) =>
  http.get(path, () => {
    onRequest()
    return new Promise<never>(() => {})
  })

const APPS = {
  메일: {
    Layout: MailModuleLayout,
    widthKey: 'mail',
    path: '/mail/1',
    routes: ['/mail/:accountId'],
    base: [http.get('/api/v1/mail/accounts', () => HttpResponse.json([mailAccount({ id: 1 })])), mailCounts()],
  },
  대화: { Layout: ChatModuleLayout, widthKey: 'chat', path: '/chat', routes: ['/chat'], base: [] },
  결재: { Layout: ApprovalModuleLayout, widthKey: 'approval', path: '/approval/pending', routes: ['/approval/:box'], base: [approvals({})] },
  게시판: { Layout: BoardModuleLayout, widthKey: 'board', path: '/board', routes: ['/board'], base: [http.get('/api/v1/boards', () => HttpResponse.json([]))] },
}
type AppName = keyof typeof APPS
const renderAppHidden = (app: AppName, handlers: RequestHandler[]) => {
  const { Layout, base, ...options } = APPS[app]
  return renderHidden(Layout, { ...options, handlers: [...handlers, ...base] })
}

describe('숨긴 메뉴의 새 항목 점', () => {
  it.each<[AppName, string, RequestHandler[]]>([
    ['메일', '받은편지함에 안 읽은 메일', [mailCounts({ inbox: 3 })]],
    ['대화', '안 읽은 채널', [channels({ unreadCount: 2 })]],
    ['대화', '채널의 안 읽은 스레드', [channels({ unreadCount: 0, hasUnreadThreads: true })]],
    ['대화', '안 읽은 DM', [dms(1)]],
    ['대화', '스레드함의 안 읽은 스레드', [threads(4)]],
    ['결재', '결재 대기 문서', [approvals({ PENDING: 1 })]],
    ['게시판', '확인 안 한 필독', [mustRead(2)]],
  ])('%s — 점과 이름으로 알린다: %s', async (app, _what, handlers) => {
    renderAppHidden(app, handlers)
    expect(await screen.findByRole('button', { name: `${app} 메뉴 열기, 새 항목 있음` })).toBe(opener())
    expect(screen.getByTestId('sidebar-open-dot')).toBeInTheDocument()
  })

  it.each<[AppName, string, RequestHandler[]]>([
    ['메일', '별표·회신필요만 있고 받은편지함은 0', [mailCounts({ flagged: 5, needsReply: 1 })]],
    ['대화', '모두 읽음', [channels({ unreadCount: 0, hasUnreadThreads: false }), dms(0), threads(0)]],
    ['결재', '내 차례가 아닌 함(예정·참조·진행 중·임시 저장)만 있음', [approvals({ UPCOMING: 2, REFERENCE: 1, MY_IN_PROGRESS: 3, MY_DRAFTS: 4 })]],
    [
      '게시판',
      '필독은 0 이고 AI 초안만 있음',
      [mustRead(0), http.get('/api/v1/board-post-drafts', () => HttpResponse.json({ content: [], page: 0, size: 20, totalElements: 2, totalPages: 1 }))],
    ],
  ])('%s — 점이 없다: %s', async (app, _what, handlers) => {
    const { queryClient } = renderAppHidden(app, handlers)
    await waitFor(() => {
      expect(queryClient.isFetching()).toBe(0)
      expect(queryClient.getQueryCache().getAll().some((q) => q.state.status === 'success')).toBe(true)
    })
    expect(opener()).toHaveAccessibleName(`${app} 메뉴 열기`)
    expect(screen.queryByTestId('sidebar-open-dot')).toBeNull()
  })

  it.each<[AppName, string]>([
    ['메일', '/api/v1/mail/accounts/1/unread-counts'],
    ['대화', '/api/v1/messaging/channels'],
    ['결재', '/api/v1/approval/documents'],
    ['게시판', '/api/v1/board-posts/must-read'],
  ])('%s — 수를 아직 못 읽었으면 점이 없다', async (app, pending) => {
    let stuck = 0
    const { queryClient } = renderAppHidden(app, [never(pending, () => stuck++)])
    // 다른 조회가 모두 끝나고 멈춘 조회만 남을 때까지 기다린다 — 결재는 함마다 하나씩이라 하나 이상.
    await waitFor(() => {
      expect(stuck).toBeGreaterThan(0)
      expect(queryClient.isFetching()).toBe(stuck)
    })
    expect(opener()).toHaveAccessibleName(`${app} 메뉴 열기`)
    expect(screen.queryByTestId('sidebar-open-dot')).toBeNull()
  })
})

// ── 노트 메뉴 ─────────────────────────────────────────────

/** 노트 메뉴를 숨긴 채 띄우고 잠깐 연다 — 공간 둘, 공간마다 페이지 둘. */
async function peekWiki(path = '/wiki/spaces/1') {
  const view = renderHidden(WikiModuleLayout, {
    widthKey: 'wiki',
    path,
    routes: ['/wiki/spaces/:spaceId', '/wiki/spaces/:spaceId/pages/:pageId'],
    handlers: [
      http.get('/api/v1/wiki/spaces', () =>
        HttpResponse.json([wikiSpace({ id: 1, name: '내 노트', role: 'OWNER' }), wikiSpace({ id: 2, type: 'TEAM', name: '제품팀 노트', role: 'OWNER' })]),
      ),
      http.get('/api/v1/wiki/spaces/:id/pages', ({ params }) =>
        HttpResponse.json([
          wikiPageSummary({ id: Number(params.id) * 10, title: `첫 쪽 ${params.id}`, position: 0 }),
          wikiPageSummary({ id: Number(params.id) * 10 + 1, title: `둘째 쪽 ${params.id}`, position: 1 }),
        ]),
      ),
    ],
  })
  await screen.findByTestId('wiki-tree-row-10')
  await view.user.click(opener())
  expect(mode()).toBe('peek')
  return view
}

describe('잠깐 연 노트 메뉴', () => {
  it('공간을 고르면 주소가 바뀌어도 열린 채고, 이어서 페이지를 누르면 닫힌다', async () => {
    const { user, location } = await peekWiki()
    await user.click(screen.getByRole('combobox', { name: '노트 스페이스' }))
    await user.click(await screen.findByRole('option', { name: '제품팀 노트' }))
    await waitFor(() => expect(location()).toBe('/wiki/spaces/2'))
    expect(mode()).toBe('peek')

    await user.click(await screen.findByTestId('wiki-tree-open-20'))
    await waitFor(() => expect(location()).toBe('/wiki/spaces/2/pages/20'))
    expect(mode()).toBe('hidden')
    expect(opener()).toHaveFocus()
  })

  // 주소가 그대로라 이동으로는 닫히지 않는다 — 고른 순간 닫는다.
  it.each([
    ['행 누르기', async (user: UserEvent) => user.click(screen.getByTestId('wiki-tree-open-10'))],
    [
      '행에서 Enter',
      async (user: UserEvent) => {
        act(() => screen.getByTestId('wiki-tree-row-10').focus())
        await user.keyboard('{Enter}')
      },
    ],
  ])('보고 있는 페이지를 다시 골라도 닫힌다: %s', async (_how, choose) => {
    const { user, location } = await peekWiki('/wiki/spaces/1/pages/10')
    await choose(user)
    expect(mode()).toBe('hidden')
    expect(opener()).toHaveFocus()
    expect(location()).toBe('/wiki/spaces/1/pages/10')
  })

  it('고정한 메뉴는 페이지를 골라도 숨지 않는다', async () => {
    const { user } = await peekWiki()
    await user.click(screen.getByTestId('sidebar-pin'))
    await user.click(screen.getByTestId('wiki-tree-open-10'))
    expect(mode()).toBe('pinned')
  })

  // 선택된 행 드러내기(WP-3398 리뷰 후속)는 메뉴 상태를 구독하지 않고 한다 — 구독하면 여닫을 때마다 트리 전체를 다시 그린다.
  it('메뉴를 여닫아도 트리 행 본문을 다시 그리지 않는다', async () => {
    const { user, queryClient } = await peekWiki('/wiki/spaces/1/pages/10')
    await waitFor(() => expect(queryClient.isFetching()).toBe(0))
    await act(async () => {})
    const renders: string[] = []
    onTestFinished(listenRenderProbe((id) => renders.push(id)))
    await user.keyboard('{Escape}')
    expect(mode()).toBe('hidden')
    await user.click(opener())
    expect(mode()).toBe('peek')
    await user.click(screen.getByTestId('sidebar-pin'))
    expect(mode()).toBe('pinned')
    expect(renders).toEqual([])
    // 듣는 자리가 살아 있는지 — 선택이 바뀐 행은 다시 그려져 기록된다.
    await user.click(screen.getByTestId('wiki-tree-open-11'))
    await waitFor(() => expect(renders).toContain('wiki-tree-row-body-11'))
  })

  // dnd-kit 은 document 에서 Esc 를 듣는다 — 메뉴의 Esc 처리(body)가 먼저 돌아 메뉴만 닫히고 끌기는 남았다.
  it('키보드로 페이지를 끄는 중의 Esc 는 끌기만 취소하고, 한 번 더 누르면 메뉴를 닫는다', async () => {
    const { user } = await peekWiki()
    act(() => screen.getByTestId('wiki-tree-row-10').focus())
    await user.keyboard(' ')
    expect(await screen.findByText('「첫 쪽 1」 페이지를 집었습니다.')).toBeInTheDocument()
    // 센서는 집은 다음 태스크에 키 리스너를 붙인다.
    await act(() => new Promise((r) => setTimeout(r, 0)))

    await user.keyboard('{Escape}')
    expect(await screen.findByText('「첫 쪽 1」 페이지 이동을 취소했습니다.')).toBeInTheDocument()
    expect(mode()).toBe('peek')

    await user.keyboard('{Escape}')
    expect(mode()).toBe('hidden')
  })
})

// ── 메뉴 안의 ⋯·계정 메뉴 ─────────────────────────────────

describe('잠깐 연 메일 메뉴의 계정 고르기', () => {
  const accounts = http.get('/api/v1/mail/accounts', () =>
    HttpResponse.json([mailAccount({ id: 1 }), mailAccount({ id: 2, emailAddress: 'second@example.com' })]),
  )
  async function openAccounts(user: UserEvent) {
    await user.click(await screen.findByTestId('mail-account-switcher'))
    await screen.findByRole('menu')
  }

  it.each([
    ['보고 있는 계정(보낸편지함 → 받은편지함)', 1],
    ['다른 계정', 2],
  ])('%s — 고르면 닫히고 초점은 여는 버튼으로 간다', async (_what, id) => {
    const { user, location } = renderHidden(MailModuleLayout, { ...APPS.메일, path: '/mail/1?folder=sent', handlers: [accounts, ...APPS.메일.base] })
    await user.click(opener())
    await openAccounts(user)
    await user.click(screen.getByTestId(`mail-account-${id}`))
    await waitFor(() => expect(mode()).toBe('hidden'))
    await waitFor(() => expect(opener()).toHaveFocus())
    expect(location()).toBe(`/mail/${id}`)
  })

  it('고정한 메뉴는 그대로고 초점은 계정 버튼으로 돌아온다', async () => {
    const { user } = renderHidden(MailModuleLayout, { ...APPS.메일, handlers: [accounts, ...APPS.메일.base] })
    await user.click(opener())
    await user.click(screen.getByTestId('sidebar-pin'))
    await openAccounts(user)
    await user.click(screen.getByTestId('mail-account-1'))
    await waitFor(() => expect(screen.getByTestId('mail-account-switcher')).toHaveFocus())
    expect(mode()).toBe('pinned')
  })
})

// 대화상자는 캘린더 화면이 그려 메뉴의 React 트리 밖이다 — 메뉴가 열려 있으면 그 안을 누르는 것이 바깥 누르기가 된다.
describe('잠깐 연 캘린더 메뉴의 ⋯ 에서 연 대화상자', () => {
  it.each([
    ['캘린더 편집', 'calendar-menu-1', 'calendar-edit-1'],
    ['태그 이름·색 바꾸기', 'calendar-tag-menu-2', 'calendar-tag-edit-2'],
    ['태그 지우기', 'calendar-tag-menu-2', 'calendar-tag-delete-2'],
  ])('%s — 메뉴는 닫히고, 대화상자를 닫으면 초점이 여는 버튼으로 온다', async (_what, menu, item) => {
    localStorage.setItem('sidebar-collapsed:calendar', '1')
    const { user } = renderCalendarPage(
      '/calendar',
      calendarHandlers({
        calendars: [calendar({ id: 1, name: '캘린더 1', isDefault: false })],
        tags: [{ id: 2, name: '운영', color: 'amber', eventCount: 5, hasFeed: false, fromOutlook: false }],
      }),
    )
    await user.click(await screen.findByTestId('sidebar-open'))
    await user.click(await screen.findByTestId(menu))
    await user.click(await screen.findByTestId(item))
    const title = await screen.findByRole('heading', { level: 2 })
    const dialog = title.closest<HTMLElement>('[role=dialog], [role=alertdialog]')!
    await waitFor(() => expect(mode()).toBe('hidden'))
    expect(dialog).toContainElement(document.activeElement as HTMLElement)
    await user.click(title)
    await user.keyboard('{Escape}')
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
    await waitFor(() => expect(opener()).toHaveFocus())
  })
})
