// @vitest-environment jsdom
// 게시판 글 목록·최근·북마크·첫 화면 — 열 내용, 주소의 쪽·검색어, 빈 상태, 접근 불가, 알림 끄기(WP-3158).
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { BoardBookmarksPage } from '@/pages/board/BoardBookmarksPage'
import { BoardHomePage } from '@/pages/board/BoardHomePage'
import { BoardPostListPage } from '@/pages/board/BoardPostListPage'
import { BoardRecentPage } from '@/pages/board/BoardRecentPage'
import { renderScreen } from '@/test/renderScreen'
import type { BoardDetail, BoardPostRow, BoardSummary } from '@/types/board'
import type { PageResponse } from '@/types/common'

import {
  createBoardDetail,
  createBoardPostRow,
  createBoardSummary,
  createPersonRef,
  createPostPage,
} from '../../test/kits/board/factories'

/** 이 파일이 띄우는 라우트 — App 없이 게시판 화면만. */
const ui = (
  <Routes>
    <Route path="/board" element={<BoardHomePage />} />
    <Route path="/board/recent" element={<BoardRecentPage />} />
    <Route path="/board/bookmarks" element={<BoardBookmarksPage />} />
    <Route path="/board/:boardId" element={<BoardPostListPage />} />
  </Routes>
)

/** 게시판 상세 + 글 목록 응답. 목록 요청의 쿼리를 requests 에 모은다. */
function listHandlers(
  page: (params: URLSearchParams) => PageResponse<BoardPostRow>,
  detail: BoardDetail = createBoardDetail(),
  requests: string[] = [],
) {
  return [
    http.get('/api/v1/boards/:id', () => HttpResponse.json(detail)),
    http.get('/api/v1/boards/:id/posts', ({ request }) => {
      const params = new URL(request.url).searchParams
      requests.push(params.toString())
      return HttpResponse.json(page(params))
    }),
  ]
}

describe('게시판 글 목록', () => {
  test('shows number title attachment comment-count author department date views', async () => {
    renderScreen(ui, {
      path: '/board/1',
      handlers: listHandlers(() =>
        createPostPage([createBoardPostRow({ hasAttachment: true, commentCount: 7, author: createPersonRef({ name: '이인사', department: '인사팀' }) })]),
      ),
    })
    const table = await screen.findByRole('table', { name: '게시글 목록' })
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['번호', '제목', '작성자', '작성일', '조회'])
    const cells = within(within(table).getAllByRole('row')[1]).getAllByRole('cell')
    expect(cells[0]).toHaveTextContent('128')
    expect(cells[1]).toHaveTextContent('신규 입사자 소개')
    expect(within(cells[1]).getByText('첨부 있음')).toBeInTheDocument()
    expect(cells[1]).toHaveTextContent('댓글 [7]')
    expect(cells[2]).toHaveTextContent('이인사')
    expect(cells[2]).toHaveTextContent('인사팀')
    expect(cells[3]).toHaveTextContent('2026-12-22')
    expect(cells[4]).toHaveTextContent('32')
    expect(screen.getByRole('heading', { level: 1, name: '공지사항' })).toBeInTheDocument()
  })

  // AI 작성자 표식(WP-3169) — AGENT 만 이름 옆 「AI」 하나.
  test('AI 가 쓴 글은 작성자 칸 이름 옆에 「AI」 하나만 붙고, 사람·알 수 없는 작성자에는 없다', async () => {
    renderScreen(ui, {
      path: '/board/1',
      handlers: listHandlers(() =>
        createPostPage([
          createBoardPostRow({ id: 201, author: createPersonRef({ name: '공지 도우미', kind: 'AGENT', department: null }) }),
          createBoardPostRow({ id: 202, author: createPersonRef({ name: '이인사', kind: 'HUMAN' }) }),
          createBoardPostRow({ id: 203, author: createPersonRef({ userId: null, name: '알 수 없음', kind: null }) }),
        ]),
      ),
    })
    const [, agent, human, unknown] = within(await screen.findByRole('table')).getAllByRole('row')
    expect(within(agent).getAllByText('AI')).toHaveLength(1)
    expect(within(agent).getAllByRole('cell')[2]).toHaveTextContent('공지 도우미 AI')
    expect(within(human).queryByText('AI')).not.toBeInTheDocument()
    expect(within(unknown).queryByText('AI')).not.toBeInTheDocument()
  })

  test('title is a link', async () => {
    const { user, location } = renderScreen(
      <Routes>
        <Route path="/board/:boardId" element={<BoardPostListPage />} />
        <Route path="*" element={<p>글 화면</p>} />
      </Routes>,
      { path: '/board/1', handlers: listHandlers(() => createPostPage([createBoardPostRow()])) },
    )
    const link = await screen.findByRole('link', { name: '신규 입사자 소개' })
    expect(link).toHaveAttribute('href', '/board/posts/101')
    await user.click(link)
    await screen.findByText('글 화면')
    expect(location()).toBe('/board/posts/101')
  })

  test('page and q live in the URL', async () => {
    const requests: string[] = []
    const { user, location } = renderScreen(ui, {
      path: '/board/1?page=2&q=%ED%9C%B4%EB%AC%B4',
      handlers: listHandlers(
        (p) => createPostPage([createBoardPostRow()], { page: Number(p.get('page')), totalElements: 50, totalPages: 3 }),
        createBoardDetail(),
        requests,
      ),
    })
    await screen.findByRole('table')
    expect(screen.getByRole('textbox', { name: '제목·내용·작성자·첨부' })).toHaveValue('휴무')
    expect(new URLSearchParams(requests[0]).get('page')).toBe('1')
    expect(new URLSearchParams(requests[0]).get('q')).toBe('휴무')

    await user.click(screen.getByRole('button', { name: '3쪽' }))
    await waitFor(() => expect(location()).toBe('/board/1?page=3&q=%ED%9C%B4%EB%AC%B4'))
    await waitFor(() => expect(new URLSearchParams(requests.at(-1)).get('page')).toBe('2'))

    // 검색어를 바꾸면 1쪽으로 돌아간다.
    const input = screen.getByRole('textbox', { name: '제목·내용·작성자·첨부' })
    await user.clear(input)
    await user.paste('회의실')
    await waitFor(() => expect(location()).toBe('/board/1?q=%ED%9A%8C%EC%9D%98%EC%8B%A4'))
    await waitFor(() => expect(new URLSearchParams(requests.at(-1)).get('q')).toBe('회의실'))
    expect(new URLSearchParams(requests.at(-1)).get('page')).toBe('0')
  })

  test('clamps out-of-range page', async () => {
    const { location } = renderScreen(ui, {
      path: '/board/1?page=9',
      handlers: listHandlers((p) =>
        createPostPage(p.get('page') === '2' ? [createBoardPostRow()] : [], {
          page: Number(p.get('page')),
          totalElements: 41,
          totalPages: 3,
        }),
      ),
    })
    expect(await screen.findByRole('link', { name: '신규 입사자 소개' })).toBeInTheDocument()
    expect(location()).toBe('/board/1?page=3')
    expect(screen.queryByText('아직 글이 없습니다')).not.toBeInTheDocument()
  })

  test('범위를 넘은 쪽에서 마지막 쪽을 받는 동안에는 빈 표가 아니라 로딩이다', async () => {
    let release = () => {}
    const gate = new Promise<void>((resolve) => (release = resolve))
    const { location } = renderScreen(ui, {
      path: '/board/1?page=9',
      handlers: [
        http.get('/api/v1/boards/:id', () => HttpResponse.json(createBoardDetail())),
        http.get('/api/v1/boards/:id/posts', async ({ request }) => {
          const page = Number(new URL(request.url).searchParams.get('page'))
          if (page !== 2) return HttpResponse.json(createPostPage([], { page, totalElements: 41, totalPages: 3 }))
          await gate
          return HttpResponse.json(createPostPage([createBoardPostRow()], { page, totalElements: 41, totalPages: 3 }))
        }),
      ],
    })
    await waitFor(() => expect(location()).toBe('/board/1?page=3'))
    expect(screen.getByRole('status', { name: '글 목록을 불러오는 중' })).toBeInTheDocument()
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
    release()
    expect(await screen.findByRole('link', { name: '신규 입사자 소개' })).toBeInTheDocument()
  })

  test('empty board shows 글쓰기 only when canWrite', async () => {
    renderScreen(ui, { path: '/board/1', handlers: listHandlers(() => createPostPage([])) })
    await screen.findByText('아직 글이 없습니다')
    expect(screen.getByRole('link', { name: '글쓰기' })).toHaveAttribute('href', '/board/1/write')
  })

  test('쓸 수 없는 게시판의 빈 상태에는 글쓰기가 없다', async () => {
    renderScreen(ui, {
      path: '/board/1',
      handlers: listHandlers(() => createPostPage([]), createBoardDetail({ canWrite: false })),
    })
    await screen.findByText('아직 글이 없습니다')
    expect(screen.queryByRole('link', { name: '글쓰기' })).not.toBeInTheDocument()
  })

  test('검색 결과가 없으면 초기화할 수 있다', async () => {
    const { user, location } = renderScreen(ui, {
      path: '/board/1?q=none',
      handlers: listHandlers((p) => createPostPage(p.get('q') ? [] : [createBoardPostRow()])),
    })
    await screen.findByText('검색 결과가 없습니다')
    await user.click(screen.getByRole('button', { name: '검색 초기화' }))
    await screen.findByRole('table')
    expect(location()).toBe('/board/1')
    expect(screen.getByRole('textbox', { name: '제목·내용·작성자·첨부' })).toHaveFocus()
  })

  test('검색을 초기화하고 받는 동안에는 빈 게시판으로 보이지 않는다', async () => {
    let release = () => {}
    const gate = new Promise<void>((resolve) => (release = resolve))
    const { user } = renderScreen(ui, {
      path: '/board/1?q=none',
      handlers: [
        http.get('/api/v1/boards/:id', () => HttpResponse.json(createBoardDetail())),
        http.get('/api/v1/boards/:id/posts', async ({ request }) => {
          if (new URL(request.url).searchParams.get('q')) return HttpResponse.json(createPostPage([]))
          await gate
          return HttpResponse.json(createPostPage([createBoardPostRow()]))
        }),
      ],
    })
    await user.click(await screen.findByRole('button', { name: '검색 초기화' }))
    expect(await screen.findByRole('status', { name: '글 목록을 불러오는 중' })).toBeInTheDocument()
    expect(screen.queryByText('아직 글이 없습니다')).not.toBeInTheDocument()
    release()
    await screen.findByRole('table')
  })

  test('글 목록 조회 실패는 빈 상태가 아니라 실패로 보인다', async () => {
    renderScreen(ui, {
      path: '/board/1',
      handlers: [
        http.get('/api/v1/boards/:id', () => HttpResponse.json(createBoardDetail())),
        http.get('/api/v1/boards/:id/posts', () => HttpResponse.json({ message: 'boom' }, { status: 500 })),
      ],
    })
    await screen.findByText('글 목록을 불러오지 못했습니다')
    expect(screen.queryByText('아직 글이 없습니다')).not.toBeInTheDocument()
  })

  test.each([
    [403, '볼 수 없는 게시판입니다'],
    [404, '없는 게시판입니다'],
  ])('%i shows %s', async (status, title) => {
    const error = () => HttpResponse.json({ message: 'no' }, { status })
    renderScreen(ui, {
      path: '/board/1',
      handlers: [http.get('/api/v1/boards/:id', error), http.get('/api/v1/boards/:id/posts', error)],
    })
    expect(await screen.findByText(title)).toBeInTheDocument()
    expect(screen.queryByText('아직 글이 없습니다')).not.toBeInTheDocument()
  })

  test('숫자가 아닌 게시판 주소는 요청 없이 없는 게시판', async () => {
    renderScreen(ui, { path: '/board/abc' })
    expect(await screen.findByText('없는 게시판입니다')).toBeInTheDocument()
  })

  test('mute toggle', async () => {
    let muted = false
    const calls: string[] = []
    const { user } = renderScreen(ui, {
      path: '/board/1',
      handlers: [
        http.get('/api/v1/boards', () => HttpResponse.json([createBoardSummary({ muted })])),
        http.get('/api/v1/boards/:id', () => HttpResponse.json(createBoardDetail({ muted }))),
        http.get('/api/v1/boards/:id/posts', () => HttpResponse.json(createPostPage([createBoardPostRow()]))),
        http.put('/api/v1/boards/1/mute', () => {
          muted = true
          calls.push('PUT')
          return new HttpResponse(null, { status: 204 })
        }),
        http.delete('/api/v1/boards/1/mute', () => {
          muted = false
          calls.push('DELETE')
          return new HttpResponse(null, { status: 204 })
        }),
      ],
    })
    await user.click(await screen.findByRole('button', { name: '새 글 알림 끄기' }))
    await user.click(await screen.findByRole('button', { name: '새 글 알림 켜기' }))
    await screen.findByRole('button', { name: '새 글 알림 끄기' })
    expect(calls).toEqual(['PUT', 'DELETE'])
  })

  test('설정 단추는 관리할 수 있는 사람에게만 보인다', async () => {
    renderScreen(ui, {
      path: '/board/1',
      handlers: listHandlers(() => createPostPage([]), createBoardDetail({ canManage: true })),
    })
    expect(await screen.findByRole('link', { name: '게시판 설정' })).toHaveAttribute('href', '/board/1/settings')
  })
})

/** 관찰을 시작하자마자 화면에 들어온 것으로 알린다 — 기본 대역은 교차를 알리지 않는다. */
function showAllCovers() {
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      private notify: IntersectionObserverCallback
      constructor(notify: IntersectionObserverCallback) {
        this.notify = notify
      }
      observe() {
        this.notify([{ isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver)
      }
      unobserve() {}
      disconnect() {}
    },
  )
}

describe('카드 목록', () => {
  // 작성일 표기가 올해인지에 따라 달라 「지금」을 고정한다.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-24T12:00:00+09:00'))
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  const cardBoard = createBoardDetail({ listLayout: 'CARD' })
  const cards = (...rows: BoardPostRow[]) => listHandlers(() => createPostPage(rows), cardBoard)
  const PATTERN = 'board-card-cover-pattern'
  const IMAGE_PATH = '/api/v1/boards/1/images/7'

  test('표 대신 카드로 제목·요약·작성자·날짜·댓글·조회를 보이고, 카드 전체가 글 링크다', async () => {
    const { user, location } = renderScreen(
      <Routes>
        <Route path="/board/:boardId" element={<BoardPostListPage />} />
        <Route path="*" element={<p>글 화면</p>} />
      </Routes>,
      { path: '/board/1', handlers: cards(createBoardPostRow({ commentCount: 7 })) },
    )
    const list = await screen.findByRole('list', { name: '게시글 목록' })
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
    const link = within(list).getByRole('link')
    expect(link).toHaveAttribute('href', '/board/posts/101')
    for (const text of ['신규 입사자 소개', '새로 합류한 분들을 소개합니다.', '김경영', '12-22', '댓글 7', '조회 32']) {
      expect(link).toHaveTextContent(text)
    }
    expect(link).not.toHaveTextContent('2026-12-22')
    expect(within(link).getByTestId(PATTERN)).toBeInTheDocument()
    await user.click(within(link).getByText('새로 합류한 분들을 소개합니다.'))
    await screen.findByText('글 화면')
    expect(location()).toBe('/board/posts/101')
  })

  test('댓글이 없는 카드는 댓글 수를 보이지 않는다', async () => {
    renderScreen(ui, { path: '/board/1', handlers: cards(createBoardPostRow({ commentCount: 0 })) })
    const link = await screen.findByRole('link', { name: /신규 입사자 소개/ })
    expect(link).not.toHaveTextContent('댓글')
    expect(link).toHaveTextContent('· 12-22 · 조회 32')
  })

  test('올해가 아닌 글은 작성일에 연도까지 보인다(WP-3446)', async () => {
    renderScreen(ui, {
      path: '/board/1',
      handlers: cards(
        createBoardPostRow({ id: 201, createdAt: '2026-06-15T03:00:00Z' }),
        createBoardPostRow({ id: 202, createdAt: '2024-03-04T03:00:00Z' }),
      ),
    })
    const [thisYear, past] = within(await screen.findByRole('list', { name: '게시글 목록' })).getAllByRole('link')
    expect(thisYear).toHaveTextContent('· 06-15 ·')
    expect(thisYear).not.toHaveTextContent('2026-06-15')
    expect(past).toHaveTextContent('· 2024-03-04 ·')
  })

  test('https 표지는 그대로 지연 로딩하고, 실패하면 무늬를 보인다', async () => {
    renderScreen(ui, { path: '/board/1', handlers: cards(createBoardPostRow({ coverImageUrl: 'https://example.com/a.png' })) })
    const link = await screen.findByRole('link', { name: /신규 입사자 소개/ })
    const img = link.querySelector('img')!
    expect(img).toHaveAttribute('src', 'https://example.com/a.png')
    expect(img).toHaveAttribute('loading', 'lazy')
    expect(img).toHaveAttribute('referrerpolicy', 'no-referrer')
    expect(within(link).queryByTestId(PATTERN)).not.toBeInTheDocument()
    fireEvent.error(img)
    expect(link.querySelector('img')).toBeNull()
    expect(within(link).getByTestId(PATTERN)).toBeInTheDocument()
  })

  test('게시판 그림 표지는 화면에 들어올 때 인증 요청으로 받는다', async () => {
    showAllCovers()
    const requested: string[] = []
    renderScreen(ui, {
      path: '/board/1',
      handlers: [
        ...cards(createBoardPostRow({ coverImageUrl: IMAGE_PATH })),
        http.get(IMAGE_PATH, () => {
          requested.push(IMAGE_PATH)
          return new HttpResponse(new Uint8Array([1]), { headers: { 'Content-Type': 'image/png' } })
        }),
      ],
    })
    const link = await screen.findByRole('link', { name: /신규 입사자 소개/ })
    await waitFor(() => expect(link.querySelector('img')).toHaveAttribute('src', expect.stringMatching(/^blob:/)))
    expect(requested).toEqual([IMAGE_PATH])
  })

  test('화면에 들어오기 전에는 표지를 받지 않는다', async () => {
    // 그림 핸들러가 없으므로 요청하면 테스트가 실패한다.
    const { queryClient } = renderScreen(ui, { path: '/board/1', handlers: cards(createBoardPostRow({ coverImageUrl: IMAGE_PATH })) })
    const link = await screen.findByRole('link', { name: /신규 입사자 소개/ })
    await waitFor(() => expect(queryClient.isFetching()).toBe(0))
    expect(link.querySelector('img')).toBeNull()
  })

  test('표지를 받지 못하면 무늬를 보인다', async () => {
    showAllCovers()
    renderScreen(ui, {
      path: '/board/1',
      handlers: [
        ...cards(createBoardPostRow({ coverImageUrl: IMAGE_PATH })),
        http.get(IMAGE_PATH, () => new HttpResponse(null, { status: 404 })),
      ],
    })
    expect(await screen.findByTestId(PATTERN)).toBeInTheDocument()
  })

  test('이 게시판의 그림이 아닌 경로는 요청하지 않고 무늬다', async () => {
    showAllCovers()
    renderScreen(ui, { path: '/board/1', handlers: cards(createBoardPostRow({ coverImageUrl: '/api/v1/boards/2/images/7' })) })
    expect(await screen.findByTestId(PATTERN)).toBeInTheDocument()
  })

  test('고정 핀·필독 배지·굵은 제목을 보이고 조회 자리에 읽음 수를 쓴다(WP-3167)', async () => {
    renderScreen(ui, {
      path: '/board/1',
      handlers: cards(
        createBoardPostRow({ id: 201, title: '고정 필독', mustRead: true, pinned: true, readCount: 41, targetCount: 58 }),
        createBoardPostRow({ id: 202, title: '보통 글' }),
      ),
    })
    const list = await screen.findByRole('list', { name: '게시글 목록' })
    const [first, second] = within(list).getAllByRole('link')
    expect(within(first).getByText('상단 고정')).toHaveClass('sr-only')
    expect(within(first).getByText('필독')).toBeInTheDocument()
    expect(within(first).getByText('고정 필독')).toHaveClass('font-semibold')
    expect(first).toHaveTextContent('읽음 41/58')
    expect(first).not.toHaveTextContent('조회')
    expect(within(second).queryByText('상단 고정')).not.toBeInTheDocument()
    expect(within(second).queryByText('필독')).not.toBeInTheDocument()
    expect(within(second).getByText('보통 글')).not.toHaveClass('font-semibold')
    expect(second).toHaveTextContent('조회 32')
  })

  test('AI 가 쓴 글 카드는 이름 옆에 「AI」 하나, 사람·알 수 없는 작성자 카드에는 없다(WP-3169)', async () => {
    renderScreen(ui, {
      path: '/board/1',
      handlers: cards(
        createBoardPostRow({ id: 201, author: createPersonRef({ name: '공지 도우미', kind: 'AGENT' }) }),
        createBoardPostRow({ id: 202, author: createPersonRef({ name: '이인사', kind: 'HUMAN' }) }),
        createBoardPostRow({ id: 203, author: createPersonRef({ userId: null, name: '알 수 없음', kind: null }) }),
      ),
    })
    const [agent, human, unknown] = within(await screen.findByRole('list', { name: '게시글 목록' })).getAllByRole('link')
    expect(within(agent).getAllByText('AI')).toHaveLength(1)
    expect(agent).toHaveAccessibleName(/공지 도우미 AI/)
    expect(within(human).queryByText('AI')).not.toBeInTheDocument()
    expect(within(unknown).queryByText('AI')).not.toBeInTheDocument()
  })

  test('검색 결과도 카드다', async () => {
    renderScreen(ui, { path: '/board/1?q=%EC%9E%85%EC%82%AC', handlers: cards(createBoardPostRow()) })
    expect(await screen.findByRole('list', { name: '게시글 목록' })).toBeInTheDocument()
    expect(screen.queryByRole('table')).not.toBeInTheDocument()
  })
})

describe('최근 글·북마크', () => {
  test.each([
    ['/board/recent', '/api/v1/board-posts/recent', '최근 글'],
    ['/board/bookmarks', '/api/v1/board-posts/bookmarks', '북마크'],
  ])('%s 는 번호 대신 게시판 이름을 보인다', async (path, api, title) => {
    renderScreen(ui, {
      path,
      handlers: [http.get(api, () => HttpResponse.json(createPostPage([createBoardPostRow({ boardName: '사내 소식' })])))],
    })
    const table = await screen.findByRole('table', { name: '게시글 목록' })
    expect(within(table).getAllByRole('columnheader')[0]).toHaveTextContent('게시판')
    expect(within(within(table).getAllByRole('row')[1]).getAllByRole('cell')[0]).toHaveTextContent('사내 소식')
    expect(screen.getByRole('heading', { level: 1, name: title })).toBeInTheDocument()
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
  })
})

describe('게시판 첫 화면', () => {
  /** 첫 화면이 부르는 게시판 목록·권한. */
  const home = (boards: BoardSummary[], permissions: string[] = []) => [
    http.get('/api/v1/boards', () => HttpResponse.json(boards)),
    http.get('/api/v1/auth/me/permissions', () => HttpResponse.json(permissions)),
  ]

  test('읽을 수 있는 첫 게시판으로 보낸다', async () => {
    const { location } = renderScreen(ui, {
      path: '/board',
      handlers: [
        ...home([createBoardSummary({ id: 7 })]),
        ...listHandlers(() => createPostPage([createBoardPostRow()]), createBoardDetail({ id: 7 })),
      ],
    })
    await screen.findByRole('table')
    expect(location()).toBe('/board/7')
  })

  test('no boards shows 게시판 만들기 only with permission', async () => {
    renderScreen(ui, { path: '/board', handlers: home([], ['board:manage']) })
    await screen.findByText('게시판이 없습니다')
    expect(await screen.findByRole('link', { name: '게시판 만들기' })).toHaveAttribute('href', '/board/new')
  })

  test('권한이 없으면 빈 상태에 만들기가 없다', async () => {
    const { queryClient } = renderScreen(ui, { path: '/board', handlers: home([]) })
    await screen.findByText('게시판이 없습니다')
    await waitFor(() => expect(queryClient.isFetching()).toBe(0))
    expect(screen.queryByRole('link', { name: '게시판 만들기' })).not.toBeInTheDocument()
  })
})

// 첨부로만 맞은 글(WP-3451) — 제목 밑에 어느 첨부의 어디가 맞았는지 한 줄로 보인다.
describe('맞은 첨부 줄', () => {
  const matched = [
    createBoardPostRow({ id: 301, title: '내규 개정', matchedAttachment: { fileName: '취업규칙_2026.pdf', excerpt: '…제32조(연차 휴가) 회사는…' } }),
    createBoardPostRow({ id: 302, title: '양식 모음', matchedAttachment: { fileName: '휴가신청서_양식.docx', excerpt: null } }),
    createBoardPostRow({ id: 303, title: '휴가 안내', matchedAttachment: null }),
  ]
  const marks = (el: HTMLElement) => Array.from(el.querySelectorAll('mark'), (m) => m.textContent)

  test('표의 제목 칸에 이름과 발췌를 보이고, 이름만 맞으면 이름만 보인다', async () => {
    renderScreen(ui, { path: '/board/1?q=%ED%9C%B4%EA%B0%80', handlers: listHandlers(() => createPostPage(matched)) })
    const [, content, name, none] = within(await screen.findByRole('table')).getAllByRole('row')
    const cell = (row: HTMLElement) => within(row).getAllByRole('cell')[1]

    expect(cell(content)).toHaveTextContent('취업규칙_2026.pdf: …제32조(연차 휴가) 회사는…')
    expect(marks(content)).toEqual(['휴가'])
    expect(within(content).getByText('첨부에서 찾음')).toHaveClass('sr-only')
    expect(within(content).getByTitle('취업규칙_2026.pdf')).toBeInTheDocument()
    // 좁은 칸에서 잘려도 마우스를 올리면 발췌 전체가 보인다.
    expect(within(content).getByTitle('…제32조(연차 휴가) 회사는…')).toBeInTheDocument()

    expect(cell(name)).toHaveTextContent('휴가신청서_양식.docx')
    expect(cell(name).textContent).not.toContain('docx:')
    expect(marks(name)).toEqual(['휴가'])

    expect(within(none).queryByText('첨부에서 찾음')).not.toBeInTheDocument()
    expect(marks(none)).toEqual([])
  })

  test('matchedAttachment 가 없는 옛 서버 응답도 그려진다', async () => {
    const old = createBoardPostRow()
    delete old.matchedAttachment
    renderScreen(ui, { path: '/board/1?q=x', handlers: listHandlers(() => createPostPage([old])) })
    expect(await screen.findByRole('link', { name: '신규 입사자 소개' })).toBeInTheDocument()
    expect(screen.queryByText('첨부에서 찾음')).not.toBeInTheDocument()
  })

  test('카드는 요약 다음, 작성자 앞에 보인다', async () => {
    renderScreen(ui, {
      path: '/board/1?q=%ED%9C%B4%EA%B0%80',
      handlers: listHandlers(() => createPostPage([matched[0]]), createBoardDetail({ listLayout: 'CARD' })),
    })
    const card = within(await screen.findByRole('list', { name: '게시글 목록' })).getByRole('link')
    expect(card).toHaveTextContent(/소개합니다\..*첨부에서 찾음.*취업규칙_2026\.pdf: …제32조.*김경영/)
    expect(marks(card)).toEqual(['휴가'])
  })
})
