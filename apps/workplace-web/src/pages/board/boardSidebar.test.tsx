// 게시판 사이드바 — 묶음 순서·글쓰기 대상·게시판 만들기 권한(WP-3158).
import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'

import { BoardSidebar } from '@/components/board-app/BoardSidebar'
import { renderScreen } from '@/test/renderScreen'
import type { BoardSummary } from '@/types/board'

import { createBoardSummary } from '../../test/kits/board/factories'

/** 게시판 목록과 내 권한 응답. */
const handlers = (boards: BoardSummary[], permissions: string[] = []) => [
  http.get('/api/v1/boards', () => HttpResponse.json(boards)),
  http.get('/api/v1/auth/me/permissions', () => HttpResponse.json(permissions)),
]

const sidebar = () => screen.getByRole('complementary', { name: '게시판 사이드바' })

describe('게시판 사이드바', () => {
  test('groups boards 전사 → 부서 → 지정 and 부서 없음', async () => {
    renderScreen(<BoardSidebar />, {
      path: '/board/1',
      handlers: handlers([
        createBoardSummary({ id: 1, name: '공지사항' }),
        createBoardSummary({ id: 2, name: '기술 공유', scope: 'DEPARTMENT', departmentId: 10, departmentName: '개발본부' }),
        createBoardSummary({ id: 3, name: '옛 부서 게시판', scope: 'DEPARTMENT', departmentId: null }),
        createBoardSummary({ id: 4, name: '개발 공지', scope: 'DEPARTMENT', departmentId: 10, departmentName: '개발본부' }),
        createBoardSummary({ id: 5, name: '디자인 모임', scope: 'MEMBERS' }),
      ]),
    })
    await within(sidebar()).findByRole('link', { name: '공지사항' })
    const groups = within(sidebar()).getAllByRole('group')
    expect(groups.map((g) => g.getAttribute('aria-label'))).toEqual(['전사', '개발본부', '지정', '부서 없음'])
    expect(within(groups[1]).getAllByRole('link').map((a) => a.textContent)).toEqual(['기술 공유', '개발 공지'])
    expect(within(groups[3]).getByRole('link', { name: '옛 부서 게시판' })).toHaveAttribute('href', '/board/3')
    // WP-3303 — 제목과 게시판 줄은 레일과 같은 아이콘이고, 지정 구성원 게시판만 자물쇠다.
    expect(sidebar().querySelector('svg')).toHaveClass('lucide-newspaper')
    expect(within(groups[0]).getByRole('link', { name: '공지사항' }).querySelector('svg')).toHaveClass('lucide-newspaper')
    expect(within(groups[2]).getByRole('link', { name: '디자인 모임' }).querySelector('svg')).toHaveClass('lucide-lock')
    // 지금 게시판만 현재 항목이다.
    expect(within(sidebar()).getByRole('link', { name: '공지사항' })).toHaveAttribute('aria-current', 'page')
    expect(within(sidebar()).getByRole('link', { name: '최근 글' })).toHaveAttribute('href', '/board/recent')
    expect(within(sidebar()).getByRole('link', { name: '북마크' })).toHaveAttribute('href', '/board/bookmarks')
  })

  test('create button only with board:manage', async () => {
    renderScreen(<BoardSidebar />, { path: '/board', handlers: handlers([createBoardSummary()], ['board:manage']) })
    expect(await screen.findByRole('link', { name: '게시판 만들기' })).toHaveAttribute('href', '/board/new')
  })

  test('권한이 없으면 게시판 만들기가 없다', async () => {
    const { queryClient } = renderScreen(<BoardSidebar />, { path: '/board', handlers: handlers([createBoardSummary()]) })
    await screen.findByRole('link', { name: '공지사항' })
    await waitFor(() => expect(queryClient.isFetching()).toBe(0))
    expect(screen.queryByRole('link', { name: '게시판 만들기' })).not.toBeInTheDocument()
  })

  const writable = [
    createBoardSummary({ id: 1, name: '읽기 전용', canWrite: false }),
    createBoardSummary({ id: 2, name: '자유 게시판' }),
    createBoardSummary({ id: 3, name: '지정 게시판', scope: 'MEMBERS' }),
  ]

  test.each([
    ['지금 게시판에 쓸 수 있으면 거기로', '/board/3', '/board/3/write'],
    ['지금 게시판에 못 쓰면 쓸 수 있는 첫 게시판', '/board/1', '/board/2/write'],
    ['게시판 밖(최근 글)이면 쓸 수 있는 첫 게시판', '/board/recent', '/board/2/write'],
  ])('write button targets current writable board — %s', async (_title, path, href) => {
    renderScreen(<BoardSidebar />, { path, handlers: handlers(writable) })
    expect(await screen.findByRole('link', { name: '글쓰기' })).toHaveAttribute('href', href)
  })

  test('write button hidden when none', async () => {
    renderScreen(<BoardSidebar />, { path: '/board/1', handlers: handlers([createBoardSummary({ canWrite: false })]) })
    await screen.findByRole('link', { name: '공지사항' })
    expect(screen.queryByRole('link', { name: '글쓰기' })).not.toBeInTheDocument()
  })

  test('목록을 불러오지 못하면 실패를 알리고 다시 시도할 수 있다', async () => {
    renderScreen(<BoardSidebar />, {
      path: '/board',
      handlers: [
        http.get('/api/v1/boards', () => HttpResponse.json({ message: 'boom' }, { status: 500 })),
        http.get('/api/v1/auth/me/permissions', () => HttpResponse.json([])),
      ],
    })
    expect(await screen.findByText('게시판 목록을 불러오지 못했습니다')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /다시 시도/ })).toBeInTheDocument()
  })
})
