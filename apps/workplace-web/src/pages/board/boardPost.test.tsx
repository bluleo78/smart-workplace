// 게시글 상세 — 본문·첨부·메타, 조회수 한 번, 수정·삭제 권한, 북마크, 403·404(WP-3158).
import { act, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { StrictMode } from 'react'
import { Route, Routes } from 'react-router-dom'
import { describe, expect, test, vi } from 'vitest'

import { BoardSidebar } from '@/components/board-app/BoardSidebar'
import { boardKeys } from '@/hooks/queries/boardKeys'
import { BoardPostPage } from '@/pages/board/BoardPostPage'
import { currentScreenContext, ScreenContextProbe } from '@/test/kits/ai/ScreenContextProbe'
import { withAppProviders } from '@/test/kits/appProviders'
import { server } from '@/test/msw/server'
import { renderScreen } from '@/test/renderScreen'
import type { BoardPostDetail } from '@/types/board'

import { createBoardPostDetail, createBoardSummary, createPersonRef } from '../../test/kits/board/factories'

// 인증 그림 요청은 끊고 고정 blob 주소를 준다 — 어떤 경로를 인증으로 받는지만 본다.
const blobPaths: string[] = []
vi.mock('@/hooks/queries/useApiBlobUrl', () => ({
  useApiBlobUrl: (path: string | null | undefined) => {
    if (path) blobPaths.push(path)
    return { url: path ? 'blob:fixed' : null, blob: null, isPending: false, isError: false }
  },
}))

const ui = (
  <Routes>
    <Route path="/board/posts/:postId" element={<BoardPostPage />} />
    <Route path="*" element={<p>다른 화면</p>} />
  </Routes>
)

/** 상세 화면을 띄운다. 조회수·북마크·삭제 요청은 calls 에 모인다. */
function open(post: BoardPostDetail | number, { strict = false, viewStatus = 204 } = {}) {
  const calls: string[] = []
  const record = ({ request }: { request: Request }) => {
    calls.push(`${request.method} ${new URL(request.url).pathname}`)
    return new HttpResponse(null, { status: 204 })
  }
  const view = renderScreen(strict ? <StrictMode>{ui}</StrictMode> : ui, {
    path: '/board/posts/101',
    handlers: [
      http.get('/api/v1/board-posts/101', () =>
        typeof post === 'number' ? HttpResponse.json({ message: '오류' }, { status: post }) : HttpResponse.json(post),
      ),
      http.get('/api/v1/board-posts/101/comments', () => HttpResponse.json([])),
      http.get('/api/v1/board-posts/101/attachments/31/content', () => new HttpResponse(new Blob(['%PDF-1.4'], { type: 'application/pdf' }))),
      http.post('/api/v1/board-posts/101/view', (info) => {
        record(info)
        return new HttpResponse(null, { status: viewStatus })
      }),
      http.put('/api/v1/board-posts/101/bookmark', record),
      http.delete('/api/v1/board-posts/101/bookmark', record),
      http.delete('/api/v1/board-posts/101', record),
      http.get('/api/v1/boards', () => HttpResponse.json([createBoardSummary()])),
    ],
  })
  return { ...view, calls }
}

const views = (calls: string[]) => calls.filter((c) => c.endsWith('/view')).length

describe('게시글 상세', () => {
  // AI 작성자 표식(WP-3169) — 「AI 초안」(사람이 AI 초안을 게시한 글)과 다른 표식이다.
  test('AI 가 쓴 글은 글쓴이 이름 옆에 「AI」 하나가 붙는다', async () => {
    open(createBoardPostDetail({ author: createPersonRef({ name: '공지 도우미', kind: 'AGENT', department: null }) }))
    const meta = await screen.findByTestId('board-post-meta')
    expect(meta).toHaveTextContent('공지 도우미 AI · 2026-12-22 12:00')
    expect(within(meta).getAllByText('AI')).toHaveLength(1)
    expect(within(meta).queryByText('AI 초안')).not.toBeInTheDocument()
  })

  test.each(['HUMAN', null] as const)('글쓴이 kind 가 %s 이면 「AI」 가 없고 「AI 초안」 표식은 그대로다', async (kind) => {
    open(createBoardPostDetail({ author: createPersonRef({ name: '김경영', kind }), aiDrafted: true }))
    const meta = await screen.findByTestId('board-post-meta')
    expect(within(meta).queryByText('AI')).not.toBeInTheDocument()
    expect(within(meta).getByText('AI 초안')).toBeInTheDocument()
    expect(meta).toHaveTextContent('김경영 · 경영지원팀 · 2026-12-22 12:00')
  })

  test('renders markdown, attachments, meta', async () => {
    const { user } = open(
      createBoardPostDetail({
        title: '연말 정산 안내',
        body: '## 제출 서류\n\n![표](/api/v1/boards/1/images/7)\n\n![남의 그림](/api/v1/boards/2/images/8)\n\n담당 <@2>',
        mentions: [{ id: 2, username: 'kim', name: '김경영', kind: 'HUMAN' }],
        attachments: [{ fileId: 31, name: '안내.pdf', mimeType: 'application/pdf', sizeBytes: 1258291 }],
        viewCount: 214,
        edited: true,
      }),
    )
    expect(await screen.findByRole('heading', { name: '연말 정산 안내', level: 1 })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '제출 서류' })).toBeInTheDocument()
    const meta = screen.getByTestId('board-post-meta')
    expect(meta).toHaveTextContent('김경영 · 경영지원팀 · 2026-12-22 12:00 · 조회 214 · (수정됨)')
    expect(screen.getByRole('button', { name: /안내\.pdf/ })).toHaveTextContent('1.2 MB')
    expect(screen.getByText('@김경영')).toBeInTheDocument()
    // 이 게시판 그림만 인증으로 받는다 — 다른 게시판 경로는 alt 만.
    expect(screen.getByRole('img', { name: '표' })).toHaveAttribute('src', 'blob:fixed')
    expect(screen.queryByRole('img', { name: '남의 그림' })).not.toBeInTheDocument()
    expect(blobPaths).not.toContain('/api/v1/boards/2/images/8')
    const crumbs = screen.getByRole('navigation', { name: '경로' })
    expect(within(crumbs).getAllByRole('link', { name: '공지사항' })[0]).toHaveAttribute('href', '/board/1')
    await user.click(screen.getByRole('button', { name: /안내\.pdf/ }))
    expect(await screen.findByRole('dialog')).toHaveTextContent('안내.pdf')
  })

  test('records one view per open even under refetch', async () => {
    const { calls, queryClient } = open(createBoardPostDetail(), { strict: true })
    await screen.findByRole('heading', { level: 1 })
    await waitFor(() => expect(views(calls)).toBe(1))
    server.use(http.get('/api/v1/board-posts/101', () => HttpResponse.json(createBoardPostDetail({ title: '새 제목' }))))
    await queryClient.refetchQueries({ queryKey: boardKeys.post(101) })
    await screen.findByRole('heading', { name: '새 제목', level: 1 })
    expect(views(calls)).toBe(1)
  })

  test('조회 기록 실패는 조용하다', async () => {
    const { calls } = open(createBoardPostDetail(), { viewStatus: 500 })
    await waitFor(() => expect(views(calls)).toBe(1))
    expect(await screen.findByRole('heading', { level: 1 })).toBeInTheDocument()
    expect(screen.queryByText('오류')).not.toBeInTheDocument()
  })

  test('조회를 세면 받아 둔 상세에 바로 더하고 목록을 새로 받게 한다', async () => {
    const { calls, queryClient } = open(createBoardPostDetail({ viewCount: 0 }))
    queryClient.setQueryData(boardKeys.recent(0), { content: [] })
    let finish = () => {}
    const gate = new Promise<void>((resolve) => (finish = resolve))
    server.use(
      http.post('/api/v1/board-posts/101/view', async ({ request }) => {
        calls.push(`${request.method} ${new URL(request.url).pathname}`)
        await gate
        return new HttpResponse(null, { status: 204 })
      }),
    )
    await screen.findByRole('heading', { level: 1 })
    // 갱신 시각이 그대로여야 고치기 화면이 옛 본문으로 폼을 열지 않는다.
    const fetchedAt = queryClient.getQueryState(boardKeys.post(101))?.dataUpdatedAt
    await act(async () => finish())
    await waitFor(() => expect(screen.getByTestId('board-post-meta')).toHaveTextContent('조회 1'))
    expect(views(calls)).toBe(1)
    expect(queryClient.getQueryState(boardKeys.recent(0))?.isInvalidated).toBe(true)
    expect(queryClient.getQueryState(boardKeys.post(101))?.dataUpdatedAt).toBe(fetchedAt)
  })

  test('조회 기록에 실패하면 수를 더하지 않는다', async () => {
    const { calls } = open(createBoardPostDetail({ viewCount: 3 }), { viewStatus: 500 })
    await waitFor(() => expect(views(calls)).toBe(1))
    await screen.findByRole('heading', { level: 1 })
    await act(() => new Promise((resolve) => setTimeout(resolve, 30)))
    expect(screen.getByTestId('board-post-meta')).toHaveTextContent('조회 3')
  })

  test('edit and delete only when canEdit', async () => {
    open(createBoardPostDetail())
    await screen.findByRole('heading', { level: 1 })
    expect(screen.queryByRole('link', { name: '수정' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '글 메뉴' })).not.toBeInTheDocument()
  })

  test('delete asks then returns to board', async () => {
    const { user, calls, location } = open(createBoardPostDetail({ canEdit: true }))
    expect(await screen.findByRole('link', { name: '수정' })).toHaveAttribute('href', '/board/posts/101/edit')
    const trigger = screen.getByRole('button', { name: '글 메뉴' })
    await user.click(trigger)
    await user.click(await screen.findByRole('menuitem', { name: '삭제' }))
    const dialog = await screen.findByRole('alertdialog')
    await user.click(within(dialog).getByRole('button', { name: '취소' }))
    await waitFor(() => expect(trigger).toHaveFocus())
    expect(calls).not.toContain('DELETE /api/v1/board-posts/101')
    await user.click(trigger)
    await user.click(await screen.findByRole('menuitem', { name: '삭제' }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '삭제' }))
    await screen.findByText('다른 화면')
    expect(calls).toContain('DELETE /api/v1/board-posts/101')
    expect(location()).toBe('/board/1')
  })

  test('bookmark toggles', async () => {
    const { user, calls } = open(createBoardPostDetail())
    const button = await screen.findByRole('button', { name: '북마크' })
    expect(button).toHaveAttribute('aria-pressed', 'false')
    await user.click(button)
    await waitFor(() => expect(button).toHaveAttribute('aria-pressed', 'true'))
    await user.click(button)
    await waitFor(() => expect(button).toHaveAttribute('aria-pressed', 'false'))
    expect(calls.filter((c) => c.endsWith('/bookmark'))).toEqual([
      'PUT /api/v1/board-posts/101/bookmark',
      'DELETE /api/v1/board-posts/101/bookmark',
    ])
  })

  test.each([
    [403, '볼 수 없는 글입니다'],
    [404, '없는 글입니다'],
  ])('403 볼 수 없는 글입니다, 404 없는 글입니다 — %i', async (status, title) => {
    const { calls } = open(status)
    expect(await screen.findByText(title)).toBeInTheDocument()
    expect(views(calls)).toBe(0)
  })

  test('그 밖의 실패는 다시 시도', async () => {
    open(500)
    expect(await screen.findByText('글을 불러오지 못했습니다')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeInTheDocument()
  })

  test('글 화면의 사이드바는 그 글의 게시판을 지금 게시판으로 본다', async () => {
    renderScreen(
      <Routes>
        <Route
          path="/board/posts/:postId"
          element={
            <>
              <BoardSidebar />
              <BoardPostPage />
            </>
          }
        />
      </Routes>,
      {
        path: '/board/posts/101',
        handlers: [
          http.get('/api/v1/boards', () =>
            HttpResponse.json([createBoardSummary(), createBoardSummary({ id: 2, name: '자유 게시판' })]),
          ),
          http.get('/api/v1/auth/me/permissions', () => HttpResponse.json([])),
          http.get('/api/v1/board-posts/101', () =>
            HttpResponse.json(
              createBoardPostDetail({ boardId: 2, board: { id: 2, name: '자유 게시판', scope: 'COMPANY', departmentName: null } }),
            ),
          ),
          http.get('/api/v1/board-posts/101/comments', () => HttpResponse.json([])),
          http.post('/api/v1/board-posts/101/view', () => new HttpResponse(null, { status: 204 })),
        ],
      },
    )
    const sidebar = screen.getByRole('complementary', { name: '게시판 사이드바' })
    await waitFor(() =>
      expect(within(sidebar).getByRole('link', { name: '자유 게시판' })).toHaveAttribute('aria-current', 'page'),
    )
    expect(within(sidebar).getByRole('link', { name: '공지사항' })).not.toHaveAttribute('aria-current')
    expect(within(sidebar).getByRole('link', { name: '글쓰기' })).toHaveAttribute('href', '/board/2/write')
  })
})

// 화면 맥락(WP-3169) — 「이 글 요약해 줘」가 되게 글을 불러온 뒤에만 postId·boardId 를 싣는다.
describe('게시글 상세 — AI 화면 맥락', () => {
  const probed = withAppProviders(
    <>
      {ui}
      <ScreenContextProbe />
    </>,
  )

  test('불러오기 전에는 등록하지 않고, 불러온 뒤 refs 를 싣는다', async () => {
    let release = () => {}
    const gate = new Promise<void>((resolve) => (release = resolve))
    renderScreen(probed, {
      path: '/board/posts/101',
      handlers: [
        http.get('/api/v1/board-posts/101', async () => {
          await gate
          return HttpResponse.json(createBoardPostDetail({ title: '연말 휴무' }))
        }),
        http.get('/api/v1/board-posts/101/comments', () => HttpResponse.json([])),
        http.post('/api/v1/board-posts/101/view', () => new HttpResponse(null, { status: 204 })),
      ],
    })
    await screen.findByRole('status', { name: '글을 불러오는 중' })
    expect(currentScreenContext()).toBeNull()
    release()
    await screen.findByRole('heading', { name: '연말 휴무', level: 1 })
    await waitFor(() => expect(currentScreenContext()?.focus?.refs).toEqual({ postId: '101', boardId: '1' }))
  })

  test('볼 수 없는 글이면 등록하지 않는다', async () => {
    renderScreen(probed, {
      path: '/board/posts/101',
      handlers: [http.get('/api/v1/board-posts/101', () => HttpResponse.json({ message: '없음' }, { status: 404 }))],
    })
    expect(await screen.findByText('없는 글입니다')).toBeInTheDocument()
    expect(currentScreenContext()).toBeNull()
  })
})
