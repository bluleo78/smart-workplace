// @vitest-environment jsdom
// 게시판 라우트 등록(WP-3158) — 실제 라우트 트리(App)에서 고정 경로가 :boardId 로 먹히지 않는지, 숫자가 아닌 주소가 서버를 부르지 않는지,
// 문서 제목이 맞는지 본다. 화면 내용은 화면별 테스트가 지킨다.
import '@/components/board-app/BoardModuleLayout'
import '@/pages/board/BoardBookmarksPage'
import '@/pages/board/BoardCreatePage'
import '@/pages/board/BoardDraftEditorPage'
import '@/pages/board/BoardDraftsPage'
import '@/pages/board/BoardHomePage'
import '@/pages/board/BoardPostEditorPage'
import '@/pages/board/BoardPostListPage'
import '@/pages/board/BoardPostPage'
import '@/pages/board/BoardRecentPage'
import '@/pages/board/BoardSettingsPage'

import { screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { afterEach, describe, expect, test } from 'vitest'

import { server } from '@/test/msw/server'
import { PAGE_LOAD_TIMEOUT, renderPage } from '@/test/renderPage'

import {
  createBoardDetail,
  createBoardDraftDetail,
  createBoardDraftRow,
  createBoardPostDetail,
  createBoardPostRow,
  createBoardSummary,
  createPostPage,
} from '../../test/kits/board/factories'

/** 게시판 화면이 부르는 조회. 경로의 id 를 requests 에 모은다. */
function handlers(requests: string[] = []) {
  server.events.on('request:start', ({ request }) => {
    const { pathname } = new URL(request.url)
    if (/\/(boards|board-posts)/.test(pathname)) requests.push(pathname)
  })
  return [
    http.get('/api/v1/boards', () => HttpResponse.json([createBoardSummary()])),
    http.get('/api/v1/board-posts/recent', () => HttpResponse.json(createPostPage([createBoardPostRow()]))),
    http.get('/api/v1/boards/1', () => HttpResponse.json(createBoardDetail())),
    http.get('/api/v1/boards/1/posts', () => HttpResponse.json(createPostPage([createBoardPostRow()]))),
    http.get('/api/v1/board-post-drafts', () =>
      HttpResponse.json({ content: [createBoardDraftRow()], page: 0, size: 20, totalElements: 1, totalPages: 1 }),
    ),
    http.get('/api/v1/board-post-drafts/1', () => HttpResponse.json(createBoardDraftDetail())),
    http.get('/api/v1/boards/1/mention-candidates', () => HttpResponse.json([])),
    http.get('/api/v1/board-posts/101', () => HttpResponse.json(createBoardPostDetail())),
    http.get('/api/v1/board-posts/101/comments', () => HttpResponse.json([])),
    http.post('/api/v1/board-posts/101/view', () => new HttpResponse(null, { status: 204 })),
  ]
}

const heading = (name: string) => screen.findByRole('heading', { level: 1, name }, { timeout: PAGE_LOAD_TIMEOUT })

// handlers() 가 붙인 요청 감시를 뗀다 — 남으면 다음 테스트의 요청까지 앞 배열에 쌓인다.
afterEach(() => server.events.removeAllListeners('request:start'))

describe('게시판 라우트', () => {
  test.each([
    ['/board/recent', '최근 글', '최근 글 · 게시판 · Gen:iA Works'],
    // 일반 사용자의 /board/new 는 권한 안내 화면이다.
    ['/board/new', '게시판을 만들 권한이 없습니다', '게시판 만들기 · 게시판 · Gen:iA Works'],
  ])('%s 는 게시판 번호로 읽지 않는다', async (path, name, title) => {
    const requests: string[] = []
    renderPage(path, { handlers: handlers(requests) })
    await heading(name)
    expect(screen.queryByText('없는 게시판입니다')).not.toBeInTheDocument()
    expect(requests.filter((p) => /NaN|boards\/(new|recent)/.test(p))).toEqual([])
    await waitFor(() => expect(document.title).toBe(title))
  })

  test.each([
    ['/board/abc', '없는 게시판입니다'],
    ['/board/abc/write', '없는 게시판입니다'],
    ['/board/abc/settings', '없는 게시판입니다'],
    ['/board/posts/abc', '없는 글입니다'],
    ['/board/posts/abc/edit', '없는 글입니다'],
  ])('%s 는 %s — 서버를 NaN 으로 부르지 않는다', async (path, name) => {
    const requests: string[] = []
    renderPage(path, { handlers: handlers(requests) })
    await heading(name)
    expect(requests.filter((p) => /NaN|abc|null/.test(p))).toEqual([])
  })

  test('/board 는 첫 게시판으로 가고 문서 제목은 게시판 이름이다', async () => {
    const { location } = renderPage('/board', { handlers: handlers() })
    await heading('공지사항')
    expect(location()).toBe('/board/1')
    await waitFor(() => expect(document.title).toBe('공지사항 · 게시판 · Gen:iA Works'))
  })

  test('/board/drafts 는 초안 목록이다', async () => {
    renderPage('/board/drafts', { handlers: handlers() })
    await heading('AI 초안')
    expect(await screen.findByRole('link', { name: '열어서 확인: 연말 휴무 안내' })).toHaveAttribute('href', '/board/drafts/1')
    await waitFor(() => expect(document.title).toBe('AI 초안 · 게시판 · Gen:iA Works'))
  })

  test('/board/drafts/:draftId 는 초안으로 채운 글쓰기다', async () => {
    renderPage('/board/drafts/1', { handlers: handlers() })
    await heading('글쓰기')
    expect(await screen.findByRole('textbox', { name: '제목' })).toHaveValue('연말 휴무 안내')
  })

  test('글 화면의 문서 제목은 글 제목이다', async () => {
    renderPage('/board/posts/101', { handlers: handlers() })
    await heading('신규 입사자 소개')
    await waitFor(() => expect(document.title).toBe('신규 입사자 소개 · 게시판 · Gen:iA Works'))
  })
})
