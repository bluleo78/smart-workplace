// @vitest-environment jsdom
// 게시판 글 목록 모바일(WP-3158) — 표 대신 두 줄 행, 검색 칸은 본문, 알림·설정은 ⋯ 메뉴.
import { screen, waitFor, within } from '@testing-library/react'
import { http, type HttpHandler, HttpResponse } from 'msw'
import { Route, Routes } from 'react-router-dom'
import { expect, test } from 'vitest'

import { BoardPostListPage } from '@/pages/board/BoardPostListPage'
import { withAppProviders } from '@/test/kits/appProviders'
import { renderScreen } from '@/test/renderScreen'
import { mockViewport } from '@/test/viewport'

import { createBoardDetail, createBoardPostRow, createPersonRef, createPostPage } from '../../test/kits/board/factories'

mockViewport()

function renderList(canManage: boolean, extra: HttpHandler[] = [], listLayout: 'TABLE' | 'CARD' = 'TABLE') {
  // 게시판 글 목록은 탭 루트라 머리말에 검색·도움말·알림이 붙는다 — AppLayout 의 상태 Provider 가 필요하다.
  return renderScreen(
    withAppProviders(
      <Routes>
        <Route path="/board/:boardId" element={<BoardPostListPage />} />
      </Routes>,
    ),
    {
      path: '/board/1',
      handlers: [
        ...extra,
        http.get('/api/v1/notifications/unread-count', () => HttpResponse.json({ count: 0 })),
        http.get('/api/v1/boards/:id', () => HttpResponse.json(createBoardDetail({ canManage, listLayout }))),
        http.get('/api/v1/boards/:id/posts', () => HttpResponse.json(createPostPage([createBoardPostRow({ commentCount: 3 })]))),
      ],
    },
  )
}

test('모바일은 두 줄 행으로 보이고 알림·설정은 ⋯ 메뉴에 있다', async () => {
  const calls: string[] = []
  const { user } = renderList(true, [
    http.put('/api/v1/boards/1/mute', () => {
      calls.push('PUT')
      return new HttpResponse(null, { status: 204 })
    }),
  ])
  const list = await screen.findByRole('list', { name: '게시글 목록' })
  const link = within(list).getByRole('link')
  expect(link).toHaveAttribute('href', '/board/posts/101')
  expect(link).toHaveTextContent('신규 입사자 소개')
  expect(link).toHaveTextContent('댓글 [3]')
  expect(link).toHaveTextContent('김경영 · 2026-12-22 · 조회 32')
  expect(screen.queryByRole('table')).not.toBeInTheDocument()
  expect(screen.getByRole('textbox', { name: '제목·내용·작성자·첨부' })).toBeInTheDocument()
  // 머리말에는 ⋯ 만 — 알림·설정 단추가 밖에 나와 있지 않다.
  const menu = screen.getByTestId('mobile-header-more-menu')
  const mute = within(menu).getByRole('menuitem', { name: '새 글 알림 끄기' })
  const settings = within(menu).getByRole('menuitem', { name: '게시판 설정' })
  expect(settings).toHaveAttribute('href', '/board/1/settings')
  expect(screen.getAllByText('새 글 알림 끄기')).toHaveLength(1)
  expect(screen.getAllByText('게시판 설정')).toHaveLength(1)
  await user.click(screen.getByTestId('mobile-header-more'))
  await user.click(mute)
  await waitFor(() => expect(calls).toEqual(['PUT']))
})

test('관리할 수 없으면 ⋯ 메뉴에 알림만 있고, 하나뿐이어도 머리말에 꺼내지 않는다', async () => {
  renderList(false)
  await screen.findByRole('list', { name: '게시글 목록' })
  const menu = screen.getByTestId('mobile-header-more-menu')
  expect(within(menu).getByRole('menuitem', { name: '새 글 알림 끄기' })).toBeInTheDocument()
  expect(screen.getByTestId('mobile-header-more')).toBeInTheDocument()
  expect(screen.queryByTestId('mobile-header-inline-action')).not.toBeInTheDocument()
  expect(screen.queryByText('게시판 설정')).not.toBeInTheDocument()
})

test('카드 게시판은 모바일에서도 카드 목록이다', async () => {
  renderList(false, [], 'CARD')
  const list = await screen.findByRole('list', { name: '게시글 목록' })
  expect(list).toHaveAttribute('data-layout', 'card')
  expect(within(list).getByRole('link')).toHaveTextContent('새로 합류한 분들을 소개합니다.')
})

test('모바일 카드도 고정 핀·필독 배지·읽음 수를 보인다(WP-3167)', async () => {
  const post = createBoardPostRow({ title: '고정 필독', mustRead: true, pinned: true, readCount: 41, targetCount: 58 })
  renderList(false, [http.get('/api/v1/boards/:id/posts', () => HttpResponse.json(createPostPage([post])))], 'CARD')
  const card = within(await screen.findByRole('list', { name: '게시글 목록' })).getByRole('link')
  expect(within(card).getByText('상단 고정')).toHaveClass('sr-only')
  expect(within(card).getByText('필독')).toBeInTheDocument()
  expect(within(card).getByText('고정 필독')).toHaveClass('font-semibold')
  expect(card).toHaveTextContent('읽음 41/58')
})

test('모바일 행도 고정 핀·필독 배지·굵은 제목을 보이고 조회 자리에 읽음 수를 쓴다(WP-3167)', async () => {
  renderList(false, [
    http.get('/api/v1/boards/:id/posts', () =>
      HttpResponse.json(
        createPostPage([
          createBoardPostRow({ id: 201, title: '고정 필독', mustRead: true, pinned: true, readCount: 41, targetCount: 58 }),
          createBoardPostRow({ id: 202, title: '보통 글' }),
        ]),
      ),
    ),
  ])
  const list = await screen.findByRole('list', { name: '게시글 목록' })
  const [first, second] = within(list).getAllByRole('link')
  expect(within(first).getByText('상단 고정')).toHaveClass('sr-only')
  expect(first).toHaveTextContent('필독')
  expect(within(first).getByText('고정 필독')).toHaveClass('font-semibold')
  expect(first).toHaveTextContent('읽음 41/58')
  expect(first).not.toHaveTextContent('조회')
  expect(within(second).queryByText('상단 고정')).not.toBeInTheDocument()
  expect(within(second).queryByText('필독')).not.toBeInTheDocument()
  expect(within(second).getByText('보통 글')).not.toHaveClass('font-semibold')
  expect(second).toHaveTextContent('조회 32')
})

test('좁은 줄의 AI 작성자는 링크 이름에 「AI」가 하나 들어가고, 사람·알 수 없는 작성자에는 없다(WP-3169)', async () => {
  const posts = [
    createBoardPostRow({ id: 201, author: createPersonRef({ name: '공지 도우미', kind: 'AGENT' }) }),
    createBoardPostRow({ id: 202, author: createPersonRef({ name: '이인사', kind: 'HUMAN' }) }),
    createBoardPostRow({ id: 203, author: createPersonRef({ userId: null, name: '알 수 없음', kind: null }) }),
  ]
  renderList(false, [http.get('/api/v1/boards/:id/posts', () => HttpResponse.json(createPostPage(posts)))])
  const [agent, human, unknown] = within(await screen.findByRole('list', { name: '게시글 목록' })).getAllByRole('link')
  expect(within(agent).getAllByText('AI')).toHaveLength(1)
  expect(agent).toHaveAccessibleName(/공지 도우미 AI ?· 2026-12-22 · 조회 32/)
  expect(within(human).queryByText('AI')).not.toBeInTheDocument()
  expect(human).toHaveTextContent('이인사 · 2026-12-22 · 조회 32')
  expect(within(unknown).queryByText('AI')).not.toBeInTheDocument()
})

test('모바일 두 줄 행은 작성자·날짜 줄 다음에 맞은 첨부를 보인다(WP-3451)', async () => {
  const post = createBoardPostRow({ matchedAttachment: { fileName: '취업규칙_2026.pdf', excerpt: '…제32조(연차 휴가) 회사는…' } })
  renderList(false, [http.get('/api/v1/boards/:id/posts', () => HttpResponse.json(createPostPage([post])))])
  const link = within(await screen.findByRole('list', { name: '게시글 목록' })).getByRole('link')
  expect(link).toHaveTextContent(/김경영 · 2026-12-22 · 조회 32.*첨부에서 찾음.*취업규칙_2026\.pdf: …제32조/)
})
