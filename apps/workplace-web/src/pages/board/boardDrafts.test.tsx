// @vitest-environment jsdom
// AI 초안(WP-3169) — 초안으로 글쓰기(채움·게시·나가기 확인·409·404·권한), 확인할 초안 목록·버리기, 사이드바 항목, 글 화면 표식.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, type HttpHandler, HttpResponse } from 'msw'
import { Link, Route, Routes } from 'react-router-dom'
import { describe, expect, test } from 'vitest'

import { BoardSidebar } from '@/components/board-app/BoardSidebar'
import type { AuthContextValue } from '@/hooks/auth-context-value'
import { useNotifications } from '@/hooks/queries/useNotifications'
import { useUnreadCount } from '@/hooks/queries/useUnreadCount'
import { BoardDraftEditorPage } from '@/pages/board/BoardDraftEditorPage'
import { BoardDraftsPage } from '@/pages/board/BoardDraftsPage'
import { BoardPostPage } from '@/pages/board/BoardPostPage'
import { renderScreen } from '@/test/renderScreen'
import type { BoardPostDraftDetail, BoardPostDraftRow } from '@/types/board'

import {
  createBoardDetail,
  createBoardDraftDetail,
  createBoardDraftRow,
  createBoardPostDetail,
  createBoardSummary,
  createPersonRef,
} from '../../test/kits/board/factories'

const NOTE = 'AI 가 쓴 초안입니다. 고친 뒤 등록하면 내 이름으로 게시됩니다.'
const GONE = '이미 게시했거나 버린 초안입니다. 필요하면 내용을 복사해 새 글로 올려 주세요'
/** 편집칸의 표준 모양이 아닌 AI 마크다운 — 열기만 해서는 「고침」이 아니어야 한다. */
const AI_BODY = '## 안내\n\n* 첫째 @김경영\n* 둘째\n\n| 항목 | 값 |\n|---|---|\n| 날짜 | 12-31 |\n'

const ui = (
  <>
    <Link to="/board/drafts/2">다른 초안</Link>
    <Link to="/elsewhere">바깥 링크</Link>
    <Routes>
      <Route path="/board/drafts" element={<BoardDraftsPage />} />
      <Route path="/board/drafts/:draftId" element={<BoardDraftEditorPage />} />
      <Route path="*" element={<p>다른 화면</p>} />
    </Routes>
  </>
)

/** 게시·버리기 뒤 다시 읽는지 보려는 앱 셸의 알림 구독. */
function Bell() {
  useNotifications(true)
  useUnreadCount()
  return null
}

const page = <T,>(content: T[], over: object = {}) => ({
  content,
  page: 0,
  size: 20,
  totalElements: content.length,
  totalPages: content.length ? 1 : 0,
  ...over,
})

const boardHandlers = [
  http.get('/api/v1/boards', () => HttpResponse.json([createBoardSummary()])),
  http.get('/api/v1/boards/1', () => HttpResponse.json(createBoardDetail())),
  http.get('/api/v1/boards/1/mention-candidates', () => HttpResponse.json([])),
  http.get('/api/v1/auth/me/permissions', () => HttpResponse.json([])),
]

const draftDetail = (id: number, over: Partial<BoardPostDraftDetail> = {}) =>
  http.get(`/api/v1/board-post-drafts/${id}`, () => HttpResponse.json(createBoardDraftDetail({ id, ...over })))

const titleInput = () => screen.getByRole('textbox', { name: '제목' })
const bodyBox = () => screen.getByRole('textbox', { name: '본문' })
const submitButton = () => screen.getByRole('button', { name: '등록' })
const setTitle = (value: string) => fireEvent.change(titleInput(), { target: { value } })
const discardDialog = () => screen.queryByRole('alertdialog', { name: '저장하지 않은 내용을 버릴까요?' })

/** 초안 1 의 글쓰기 화면. 게시 요청 본문은 sent 에 모인다. */
async function openDraft(
  over: Partial<BoardPostDraftDetail> = {},
  respond: () => Response = () => HttpResponse.json(createBoardPostDetail({ id: 200 }), { status: 201 }),
  extra: HttpHandler[] = [],
  auth?: Partial<AuthContextValue>,
) {
  const sent: Record<string, unknown>[] = []
  const view = renderScreen(ui, {
    path: '/board/drafts/1',
    auth,
    handlers: [
      ...extra,
      ...boardHandlers,
      draftDetail(1, over),
      http.post('/api/v1/boards/1/posts', async ({ request }) => {
        sent.push((await request.json()) as Record<string, unknown>)
        return respond()
      }),
    ],
  })
  await screen.findByRole('textbox', { name: '본문' })
  return { ...view, sent }
}

describe('초안으로 글쓰기', () => {
  test('ADMIN 이어도 초안 화면에는 작성자·작성일 칸이 없다(WP-3446)', async () => {
    await openDraft({}, undefined, [], { isAdmin: true })
    expect(screen.queryByRole('combobox', { name: '작성자' })).not.toBeInTheDocument()
    expect(screen.queryByLabelText('작성일')).not.toBeInTheDocument()
  })

  test('제목·본문을 채우고 AI 초안 안내를 보인다', async () => {
    await openDraft({ title: '연말 휴무 안내', body: '31일은 쉽니다' })
    expect(titleInput()).toHaveValue('연말 휴무 안내')
    expect(bodyBox()).toHaveTextContent('31일은 쉽니다')
    expect(screen.getByRole('heading', { name: '글쓰기' })).toBeInTheDocument()
    expect(screen.getByText('AI 초안')).toBeInTheDocument()
    expect(screen.getByText(NOTE)).toBeInTheDocument()
    expect(submitButton()).toBeEnabled()
    expect(screen.getByRole('link', { name: '취소' })).toHaveAttribute('href', '/board/drafts')
  })

  test('고쳐 등록하면 고친 값과 draftId 를 보내고, 글 화면으로 가며 초안·알림을 다시 읽는다', async () => {
    const counts = { drafts: 0, list: 0, unread: 0 }
    const sent: unknown[] = []
    const { user, location } = renderScreen(
      <>
        <Bell />
        <BoardSidebar />
        {ui}
      </>,
      {
        path: '/board/drafts/1',
        handlers: [
          ...boardHandlers,
          draftDetail(1, { title: '원래 제목', body: '원래 본문' }),
          http.get('/api/v1/board-post-drafts', () => {
            counts.drafts += 1
            return HttpResponse.json(page([createBoardDraftRow()]))
          }),
          http.get('/api/v1/notifications', () => {
            counts.list += 1
            return HttpResponse.json([])
          }),
          http.get('/api/v1/notifications/unread-count', () => {
            counts.unread += 1
            return HttpResponse.json({ count: 0 })
          }),
          http.post('/api/v1/boards/1/posts', async ({ request }) => {
            sent.push(await request.json())
            return HttpResponse.json(createBoardPostDetail({ id: 200 }), { status: 201 })
          }),
        ],
      },
    )
    await screen.findByRole('textbox', { name: '본문' })
    await waitFor(() => expect(counts).toEqual({ drafts: 1, list: 1, unread: 1 }))
    setTitle('고친 제목')
    await user.click(submitButton())
    await waitFor(() => expect(location()).toBe('/board/posts/200'))
    expect(sent).toEqual([expect.objectContaining({ title: '고친 제목', body: '원래 본문', draftId: 1 })])
    await waitFor(() => expect(counts).toEqual({ drafts: 2, list: 2, unread: 2 }))
  })

  test('안 고쳤으면 묻지 않고 나간다', async () => {
    const { user, location } = await openDraft({ title: '제목', body: AI_BODY })
    await user.click(screen.getByRole('link', { name: '바깥 링크' }))
    expect(discardDialog()).not.toBeInTheDocument()
    await waitFor(() => expect(location()).toBe('/elsewhere'))
  })

  test('고친 뒤 다른 초안으로 가면 묻고, 버리면 그 초안이 열린다', async () => {
    const { user } = await openDraft({ title: '초안 하나', body: '하나 본문' }, undefined, [
      draftDetail(2, { title: '초안 둘', body: '둘 본문' }),
    ])
    setTitle('쓰던 제목')
    await user.click(screen.getByRole('link', { name: '다른 초안' }))
    expect(discardDialog()).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '버리고 나가기' }))
    await waitFor(() => expect(titleInput()).toHaveValue('초안 둘'))
    expect(bodyBox()).toHaveTextContent('둘 본문')
  })

  test('409 BOARD_DRAFT_GONE 이면 안내하고 본문은 남기며 다시 보내지 않는다', async () => {
    const { user, sent, queryClient } = await openDraft({ body: '쓰던 본문' }, () =>
      HttpResponse.json({ status: 409, message: '이미 게시했거나 버린 초안입니다', errors: { code: 'BOARD_DRAFT_GONE' } }, { status: 409 }),
    )
    await user.click(submitButton())
    expect(await screen.findByText(GONE)).toBeInTheDocument()
    expect(bodyBox()).toHaveTextContent('쓰던 본문')
    expect(submitButton()).toBeDisabled()
    expect(screen.queryByRole('button', { name: '새로 불러오기' })).not.toBeInTheDocument()
    // 단축키로도 보내지 않는다.
    fireEvent.keyDown(bodyBox(), { key: 'Enter', ctrlKey: true })
    // 보냈다면 요청이 핸들러에 닿을 때까지 기다린다.
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)))
    await waitFor(() => expect(queryClient.isMutating()).toBe(0))
    setTitle('고쳐도')
    expect(submitButton()).toBeDisabled()
    expect(sent).toHaveLength(1)
    expect(sent[0]).toHaveProperty('draftId', 1)
  })

  test.each([
    ['없는 초안(404)', '/board/drafts/9'],
    ['숫자가 아닌 주소', '/board/drafts/abc'],
  ])('%s 는 「초안을 찾을 수 없습니다」', async (_title, path) => {
    const { user, location } = renderScreen(ui, {
      path,
      handlers: [http.get('/api/v1/board-post-drafts/9', () => HttpResponse.json({ status: 404 }, { status: 404 }))],
    })
    expect(await screen.findByRole('heading', { name: '초안을 찾을 수 없습니다' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '게시판으로' }))
    await waitFor(() => expect(location()).toBe('/board'))
  })

  test('canPublish 가 거짓이면 권한 안내를 보이고, 초안을 버릴 수 있는 목록으로 보낸다', async () => {
    const { user, location } = renderScreen(ui, {
      path: '/board/drafts/1',
      handlers: [
        ...boardHandlers,
        draftDetail(1, { canPublish: false }),
        http.get('/api/v1/board-post-drafts', () => HttpResponse.json(page([createBoardDraftRow({ id: 1, title: '못 올리는 초안' })]))),
      ],
    })
    expect(await screen.findByRole('heading', { name: '글을 쓸 권한이 없습니다' })).toBeInTheDocument()
    expect(screen.queryByRole('textbox', { name: '제목' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'AI 초안으로' }))
    await waitFor(() => expect(location()).toBe('/board/drafts'))
    expect(await screen.findByRole('button', { name: '버리기: 못 올리는 초안' })).toBeInTheDocument()
  })
})

describe('확인할 초안 목록', () => {
  const rows: BoardPostDraftRow[] = [
    createBoardDraftRow({ id: 1, title: 'AI 계정이 쓴 것', createdBy: createPersonRef({ userId: 9, name: '공지 도우미', kind: 'AGENT' }) }),
    createBoardDraftRow({ id: 2, title: '내 비서가 쓴 것', createdBy: createPersonRef({ userId: 1, name: 'Tester' }) }),
  ]

  test('만든 쪽을 보이고, 버리기는 확인 뒤 DELETE 한다', async () => {
    let current = rows
    const deleted: string[] = []
    const counts = { list: 0, unread: 0 }
    const { user } = renderScreen(
      <>
        <Bell />
        {ui}
      </>,
      {
      path: '/board/drafts',
      handlers: [
        http.get('/api/v1/notifications', () => {
          counts.list += 1
          return HttpResponse.json([])
        }),
        http.get('/api/v1/notifications/unread-count', () => {
          counts.unread += 1
          return HttpResponse.json({ count: 0 })
        }),
        http.get('/api/v1/board-post-drafts', () => HttpResponse.json(page(current))),
        http.delete('/api/v1/board-post-drafts/:id', ({ params }) => {
          deleted.push(String(params.id))
          current = current.filter((r) => String(r.id) !== params.id)
          return new HttpResponse(null, { status: 204 })
        }),
      ],
      },
    )
    await waitFor(() => expect(counts).toEqual({ list: 1, unread: 1 }))
    const row = async (title: string) => (await screen.findByText(title)).closest('li') as HTMLElement
    const first = await row('AI 계정이 쓴 것')
    expect(first).toHaveTextContent('공지 도우미')
    expect(first).toHaveTextContent('공지사항')
    expect(within(first).getByRole('link', { name: /열어서 확인/ })).toHaveAttribute('href', '/board/drafts/1')
    const second = await row('내 비서가 쓴 것')
    expect(second).toHaveTextContent('내 AI 비서')
    expect(second).not.toHaveTextContent('Tester')

    await user.click(within(first).getByRole('button', { name: /버리기/ }))
    expect(deleted).toEqual([])
    expect(screen.getByRole('alertdialog')).toHaveAccessibleDescription(/「AI 계정이 쓴 것」/)
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '버리기' }))
    await waitFor(() => expect(deleted).toEqual(['1']))
    await waitFor(() => expect(screen.queryByText('AI 계정이 쓴 것')).not.toBeInTheDocument())
    await waitFor(() => expect(counts).toEqual({ list: 2, unread: 2 }))
  })

  test('확인 창을 연 초안이 다른 탭에서 게시돼 목록에서 빠지면 창을 닫는다', async () => {
    let current = rows
    const { user, queryClient } = renderScreen(ui, {
      path: '/board/drafts',
      handlers: [http.get('/api/v1/board-post-drafts', () => HttpResponse.json(page(current)))],
    })
    await user.click(await screen.findByRole('button', { name: '버리기: AI 계정이 쓴 것' }))
    expect(screen.getByRole('alertdialog')).toBeInTheDocument()

    current = [rows[1]]
    await act(() => queryClient.invalidateQueries())
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
  })

  test('확인 창을 연 초안이 다음 쪽으로 밀리면 창을 닫고, 그 쪽으로 넘겨도 다시 열지 않는다', async () => {
    let pages = [[rows[0]], [rows[1]]]
    const { user, queryClient } = renderScreen(ui, {
      path: '/board/drafts',
      handlers: [
        http.get('/api/v1/board-post-drafts', ({ request }) => {
          const n = Number(new URL(request.url).searchParams.get('page'))
          return HttpResponse.json(page(pages[n], { page: n, totalElements: 21, totalPages: 2 }))
        }),
      ],
    })
    await user.click(await screen.findByRole('button', { name: '버리기: AI 계정이 쓴 것' }))
    expect(screen.getByRole('alertdialog')).toBeInTheDocument()

    pages = [[rows[1]], [rows[0]]]
    await act(() => queryClient.invalidateQueries())
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())

    await user.click(screen.getByRole('button', { name: /다음/ }))
    expect(await screen.findByRole('button', { name: '버리기: AI 계정이 쓴 것' })).toBeInTheDocument()
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })

  test('마지막 줄을 버려 쪽이 비면 앞 쪽으로 간다', async () => {
    let last = true
    const { user, location } = renderScreen(ui, {
      path: '/board/drafts?page=2',
      handlers: [
        http.get('/api/v1/board-post-drafts', ({ request }) => {
          const n = Number(new URL(request.url).searchParams.get('page'))
          const content = n === 0 ? [rows[0]] : last ? [rows[1]] : []
          return HttpResponse.json(page(content, { page: n, totalElements: last ? 21 : 20, totalPages: last ? 2 : 1 }))
        }),
        http.delete('/api/v1/board-post-drafts/2', () => {
          last = false
          return new HttpResponse(null, { status: 204 })
        }),
      ],
    })
    await user.click(await screen.findByRole('button', { name: '버리기: 내 비서가 쓴 것' }))
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '버리기' }))
    expect(await screen.findByText('AI 계정이 쓴 것')).toBeInTheDocument()
    // 첫 쪽은 주소에서 ?page 를 뺀다.
    await waitFor(() => expect(location()).toBe('/board/drafts'))
  })

  test('비면 안내', async () => {
    renderScreen(ui, { path: '/board/drafts', handlers: [] })
    expect(await screen.findByText('확인할 AI 초안이 없습니다')).toBeInTheDocument()
  })
})

describe('사이드바 「AI 초안」', () => {
  const drafts = (total: number) =>
    http.get('/api/v1/board-post-drafts', () => HttpResponse.json(page([], { totalElements: total })))
  const entry = () => screen.queryByRole('link', { name: /AI 초안/ })

  test('1건 이상이면 개수와 함께 보인다', async () => {
    renderScreen(<BoardSidebar />, { path: '/board/1', handlers: [...boardHandlers, drafts(3)] })
    const link = await screen.findByRole('link', { name: '확인할 AI 초안 3건' })
    expect(link).toHaveAttribute('href', '/board/drafts')
    expect(link).toHaveTextContent('3')
  })

  test.each([
    ['0건이면 없다', '/board/1', false],
    ['0건이어도 목록 화면이면 남긴다', '/board/drafts', true],
    ['0건이어도 초안 화면이면 남긴다', '/board/drafts/1', true],
  ])('%s', async (_title, path, shown) => {
    const { queryClient } = renderScreen(<BoardSidebar />, { path, handlers: [...boardHandlers, drafts(0)] })
    await screen.findByRole('link', { name: '공지사항' })
    await waitFor(() => expect(queryClient.isFetching()).toBe(0))
    expect(entry() != null).toBe(shown)
  })
})

describe('글 화면의 AI 초안 표식', () => {
  test.each([true, false])('aiDrafted=%s', async (aiDrafted) => {
    renderScreen(
      <Routes>
        <Route path="/board/posts/:postId" element={<BoardPostPage />} />
      </Routes>,
      {
        path: '/board/posts/101',
        handlers: [
          http.get('/api/v1/board-posts/101', () => HttpResponse.json(createBoardPostDetail({ aiDrafted }))),
          http.post('/api/v1/board-posts/101/view', () => new HttpResponse(null, { status: 204 })),
          http.get('/api/v1/board-posts/101/comments', () => HttpResponse.json([])),
          http.get('/api/v1/boards/1', () => HttpResponse.json(createBoardDetail())),
        ],
      },
    )
    const meta = await screen.findByTestId('board-post-meta')
    expect(meta.textContent?.includes('AI 초안')).toBe(aiDrafted)
  })
})
