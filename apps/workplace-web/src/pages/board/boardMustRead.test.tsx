// @vitest-environment jsdom
// 필독·상단 고정(WP-3167) — 게시판 「글 기능」 칸, 글쓰기의 필독·고정 칸과 저장 본문, 목록 표시, 확인, 필독 목록·배지.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { Route, Routes } from 'react-router-dom'
import { afterEach, describe, expect, test, vi } from 'vitest'

import { BoardSidebar } from '@/components/board-app/BoardSidebar'
import { useDropBoardData } from '@/hooks/queries/useBoards'
import { addDays } from '@/lib/closedRange'
import { kstDateKey } from '@/lib/formatters'
import { invalidationTargets } from '@/lib/resourceInvalidation'
import { BoardCreatePage } from '@/pages/board/BoardCreatePage'
import { BoardMustReadPage } from '@/pages/board/BoardMustReadPage'
import { BoardPostEditorPage } from '@/pages/board/BoardPostEditorPage'
import { BoardPostListPage } from '@/pages/board/BoardPostListPage'
import { BoardPostPage } from '@/pages/board/BoardPostPage'
import { BoardSettingsPage } from '@/pages/board/BoardSettingsPage'
import { server } from '@/test/msw/server'
import { renderScreen } from '@/test/renderScreen'
import type { BoardDetail, BoardPostDetail, BoardPostRow, SaveBoardPostRequest, SaveBoardRequest } from '@/types/board'

import {
  createBoardDetail,
  createBoardPostDetail,
  createBoardPostRow,
  createBoardSummary,
  createPostPage,
} from '../../test/kits/board/factories'

const TODAY = kstDateKey(new Date())
const WEEK = addDays(TODAY, 7)

const ALL_ON = { mustReadEnabled: true, readStatusEnabled: true, pinEnabled: true }

const ui = (
  <Routes>
    <Route path="/board/new" element={<BoardCreatePage />} />
    <Route path="/board/must-read" element={<BoardMustReadPage />} />
    <Route path="/board/:boardId" element={<BoardPostListPage />} />
    <Route path="/board/:boardId/settings" element={<BoardSettingsPage />} />
    <Route path="/board/:boardId/write" element={<BoardPostEditorPage />} />
    <Route path="/board/posts/:postId" element={<BoardPostPage />} />
    <Route path="/board/posts/:postId/edit" element={<BoardPostEditorPage />} />
    <Route path="*" element={<p>다른 화면</p>} />
  </Routes>
)

const withSidebar = (
  <>
    <BoardSidebar />
    {ui}
  </>
)

const box = (name: string) => screen.getByRole('checkbox', { name })
const dateInput = (name: string) => screen.getByLabelText(name, { selector: 'input[type="date"]' })

describe('게시판 글 기능 칸', () => {
  const handlers = [
    http.get('/api/v1/auth/me/permissions', () => HttpResponse.json(['board:manage'])),
    http.get('/api/v1/user-groups', () => HttpResponse.json({ shared: [], personal: [] })),
  ]

  test('만들기는 셋 다 켠 채 열고, 읽음 현황은 필독이 꺼지면 고를 수 없다', async () => {
    const sent: SaveBoardRequest[] = []
    const { user } = renderScreen(ui, {
      path: '/board/new',
      handlers: [
        ...handlers,
        http.get('/api/v1/boards', () => HttpResponse.json([createBoardSummary({ id: 9 })])),
        // 만든 뒤 옮겨 간 게시판 화면이 부른다.
        http.get('/api/v1/boards/9', () => HttpResponse.json(createBoardDetail({ id: 9 }))),
        http.get('/api/v1/boards/9/posts', () => HttpResponse.json(createPostPage([]))),
        http.post('/api/v1/boards', async ({ request }) => {
          sent.push((await request.json()) as SaveBoardRequest)
          return HttpResponse.json(createBoardDetail({ id: 9 }), { status: 201 })
        }),
      ],
    })
    fireEvent.change(await screen.findByLabelText('이름'), { target: { value: '공지' } })
    for (const name of ['필독 지정', '읽음 현황', '상단 고정', '댓글']) expect(box(name)).toBeChecked()
    expect(screen.getAllByRole('checkbox').map((c) => c.id)).toEqual([
      'board-must-read',
      'board-read-status',
      'board-pin',
      'board-comments',
    ])
    await user.click(box('필독 지정'))
    expect(box('읽음 현황')).toBeDisabled()
    expect(box('읽음 현황')).not.toBeChecked()
    // 다시 켜면 고른 값이 돌아온다.
    await user.click(box('필독 지정'))
    expect(box('읽음 현황')).toBeEnabled()
    expect(box('읽음 현황')).toBeChecked()
    await user.click(box('상단 고정'))
    await user.click(screen.getByRole('button', { name: '만들기' }))
    await waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]).toMatchObject({ mustReadEnabled: true, readStatusEnabled: true, pinEnabled: false })
  })

  test('필독 지정을 끄고 저장하면 읽음 현황도 꺼서 보낸다', async () => {
    const sent: SaveBoardRequest[] = []
    const { user } = renderScreen(ui, {
      path: '/board/1/settings',
      handlers: [
        ...handlers,
        http.get('/api/v1/boards/1', () => HttpResponse.json(createBoardDetail({ canManage: true, ...ALL_ON }))),
        http.get('/api/v1/boards/1/posts', () => HttpResponse.json(createPostPage([]))),
        http.get('/api/v1/boards', () => HttpResponse.json([createBoardSummary()])),
        http.put('/api/v1/boards/1', async ({ request }) => {
          sent.push((await request.json()) as SaveBoardRequest)
          return HttpResponse.json(createBoardDetail())
        }),
      ],
    })
    await screen.findByLabelText('이름')
    await user.click(box('필독 지정'))
    await user.click(screen.getByRole('button', { name: '저장' }))
    await waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]).toMatchObject({ mustReadEnabled: false, readStatusEnabled: false, pinEnabled: true })
  })

  test('설정 — 응답에 없는 새 글 기능은 끈 것으로 읽는다(롤링 배포)', async () => {
    const old: Partial<BoardDetail> = createBoardDetail({ canManage: true })
    delete old.mustReadEnabled
    delete old.readStatusEnabled
    delete old.pinEnabled
    const sent: SaveBoardRequest[] = []
    const { user } = renderScreen(ui, {
      path: '/board/1/settings',
      handlers: [
        ...handlers,
        http.get('/api/v1/boards/1', () => HttpResponse.json(old)),
        http.get('/api/v1/boards/1/posts', () => HttpResponse.json(createPostPage([]))),
        http.get('/api/v1/boards', () => HttpResponse.json([createBoardSummary()])),
        http.put('/api/v1/boards/1', async ({ request }) => {
          sent.push((await request.json()) as SaveBoardRequest)
          return HttpResponse.json(createBoardDetail())
        }),
      ],
    })
    await screen.findByLabelText('이름')
    for (const name of ['필독 지정', '읽음 현황', '상단 고정']) expect(box(name)).not.toBeChecked()
    expect(box('댓글')).toBeChecked()
    await user.click(screen.getByRole('button', { name: '저장' }))
    await waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]).toMatchObject({ mustReadEnabled: false, readStatusEnabled: false, pinEnabled: false })
  })

  test('설정은 저장한 값을 보인다', async () => {
    renderScreen(ui, {
      path: '/board/1/settings',
      handlers: [...handlers, http.get('/api/v1/boards/1', () => HttpResponse.json(createBoardDetail({ canManage: true, pinEnabled: true })))],
    })
    await screen.findByLabelText('이름')
    expect(box('필독 지정')).not.toBeChecked()
    expect(box('읽음 현황')).not.toBeChecked()
    expect(box('읽음 현황')).toBeDisabled()
    expect(box('상단 고정')).toBeChecked()
  })
})

/** 글쓰기·고치기 화면의 게시판·저장 응답. */
function editorHandlers(board: Partial<BoardDetail>, sent: SaveBoardPostRequest[], post?: BoardPostDetail, respond?: () => Response) {
  const save = async ({ request }: { request: Request }) => {
    sent.push((await request.json()) as SaveBoardPostRequest)
    return respond ? respond() : HttpResponse.json(createBoardPostDetail({ id: 101 }), { status: 200 })
  }
  return [
    http.get('/api/v1/boards/1', () => HttpResponse.json(createBoardDetail(board))),
    http.get('/api/v1/boards/1/mention-candidates', () => HttpResponse.json([])),
    http.get('/api/v1/board-posts/101', () => HttpResponse.json(post ?? createBoardPostDetail({ canEdit: true }))),
    http.post('/api/v1/boards/1/posts', save),
    http.put('/api/v1/board-posts/101', save),
    // 저장 뒤 옮겨 간 글 화면이 부른다.
    http.get('/api/v1/board-posts/101/comments', () => HttpResponse.json([])),
    http.post('/api/v1/board-posts/101/view', () => new HttpResponse(null, { status: 204 })),
  ]
}

async function openEditor(path: string, handlers: ReturnType<typeof editorHandlers>) {
  const view = renderScreen(ui, { path, handlers })
  await screen.findByRole('textbox', { name: '본문' })
  return view
}
const titleInput = () => screen.getByRole('textbox', { name: '제목' })
const submit = (name = '등록') => screen.getByRole('button', { name })

describe('글쓰기의 필독·상단 고정', () => {
  test('게시판이 끈 기능은 보이지 않고 notice 를 보내지 않는다', async () => {
    const sent: SaveBoardPostRequest[] = []
    const { user } = await openEditor('/board/1/write', editorHandlers({}, sent))
    fireEvent.change(titleInput(), { target: { value: '제목' } })
    expect(screen.queryByRole('checkbox', { name: '필독' })).not.toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: '상단 고정' })).not.toBeInTheDocument()
    await user.click(submit())
    await waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]).not.toHaveProperty('notice')
  })

  test('켜면 끝 날짜는 오늘+7일·최소 오늘이고 저장 본문에 실린다', async () => {
    const sent: SaveBoardPostRequest[] = []
    const { user } = await openEditor('/board/1/write', editorHandlers(ALL_ON, sent))
    fireEvent.change(titleInput(), { target: { value: '제목' } })
    await user.click(box('필독'))
    expect(dateInput('필독 끝 날짜')).toHaveValue(WEEK)
    expect(dateInput('필독 끝 날짜')).toHaveAttribute('min', TODAY)
    await user.click(submit())
    await waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0].notice).toEqual({ mustReadUntil: WEEK, pinnedUntil: null })
  })

  test('날짜가 비었거나 오늘보다 이르면 저장하지 않는다', async () => {
    const sent: SaveBoardPostRequest[] = []
    const { user } = await openEditor('/board/1/write', editorHandlers(ALL_ON, sent))
    fireEvent.change(titleInput(), { target: { value: '제목' } })
    await user.click(box('상단 고정'))
    fireEvent.change(dateInput('상단 고정 끝 날짜'), { target: { value: '' } })
    await user.click(submit())
    expect(await screen.findByText('끝 날짜를 입력해 주세요')).toBeInTheDocument()
    fireEvent.change(dateInput('상단 고정 끝 날짜'), { target: { value: addDays(TODAY, -1) } })
    await user.click(submit())
    expect(await screen.findByText('오늘 이후 날짜를 골라 주세요')).toBeInTheDocument()
    expect(sent).toEqual([])
    fireEvent.change(dateInput('상단 고정 끝 날짜'), { target: { value: TODAY } })
    await user.click(submit())
    await waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0].notice).toEqual({ mustReadUntil: null, pinnedUntil: TODAY })
  })

  test('고치기 — 안 바꾸면 notice 없음, 지난 날짜는 그대로 저장된다', async () => {
    const sent: SaveBoardPostRequest[] = []
    const post = createBoardPostDetail({ canEdit: true, mustReadUntil: '2020-01-01' })
    const { user } = await openEditor('/board/posts/101/edit', editorHandlers(ALL_ON, sent, post))
    expect(await screen.findByRole('checkbox', { name: '필독' })).toBeChecked()
    await user.click(submit('저장'))
    await waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]).not.toHaveProperty('notice')
  })

  test('고치기 — 옛 응답에 두 날짜가 없으면 꺼진 것으로 연다', async () => {
    const post: Partial<BoardPostDetail> = createBoardPostDetail({ canEdit: true })
    delete post.mustReadUntil
    delete post.pinnedUntil
    await openEditor('/board/posts/101/edit', editorHandlers(ALL_ON, [], post as BoardPostDetail))
    expect(await screen.findByRole('checkbox', { name: '필독' })).not.toBeChecked()
    expect(box('상단 고정')).not.toBeChecked()
  })

  test('고치기 — 끈 기능의 저장 날짜는 그대로 두 값에 실린다', async () => {
    const sent: SaveBoardPostRequest[] = []
    const post = createBoardPostDetail({ canEdit: true, mustReadUntil: WEEK, pinnedUntil: '2020-01-01' })
    const { user } = await openEditor('/board/posts/101/edit', editorHandlers({ mustReadEnabled: true }, sent, post))
    expect(screen.queryByRole('checkbox', { name: '상단 고정' })).not.toBeInTheDocument()
    await user.click(await screen.findByRole('checkbox', { name: '필독' }))
    await user.click(submit('저장'))
    await waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0].notice).toEqual({ mustReadUntil: null, pinnedUntil: '2020-01-01' })
  })

  test.each([
    ['필독', { mustReadEnabled: false }, { mustReadUntil: WEEK, pinnedUntil: null }, '이 게시판은 필독 지정을 쓰지 않습니다'],
    ['상단 고정', { pinEnabled: false }, { mustReadUntil: null, pinnedUntil: WEEK }, '이 게시판은 상단 고정을 쓰지 않습니다'],
  ])('쓰는 동안 게시판이 %s 기능을 꺼도 넣은 날짜를 버리지 않고 서버 거절을 보인다', async (name, off, notice, message) => {
    const sent: SaveBoardPostRequest[] = []
    const respond = () =>
      sent.at(-1)?.notice ? HttpResponse.json({ message }, { status: 400 }) : HttpResponse.json(createBoardPostDetail({ id: 101 }))
    const { user, location, queryClient } = await openEditor('/board/1/write', editorHandlers(ALL_ON, sent, undefined, respond))
    fireEvent.change(titleInput(), { target: { value: '제목' } })
    await user.click(box(name))
    server.use(http.get('/api/v1/boards/1', () => HttpResponse.json(createBoardDetail({ ...ALL_ON, ...off }))))
    await act(() => queryClient.invalidateQueries({ queryKey: ['boards', 'detail', 1] }))
    expect(dateInput(`${name} 끝 날짜`)).toHaveValue(WEEK)

    await user.click(submit())
    expect(await screen.findByText(message)).toBeInTheDocument()
    expect(sent[0].notice).toEqual(notice)
    expect(location()).toBe('/board/1/write')

    // 끄면 일반 글로 등록된다. 끄는 순간 칸이 사라져 초점을 잃지 않는다.
    await user.click(box(name))
    expect(box(name)).toHaveFocus()
    await user.click(submit())
    await waitFor(() => expect(sent).toHaveLength(2))
    expect(sent[1]).not.toHaveProperty('notice')
  })

  test('필독만 바꿔도 dirty 다', async () => {
    const { user, location } = await openEditor('/board/1/write', editorHandlers(ALL_ON, []))
    await user.click(box('필독'))
    await user.click(screen.getByRole('link', { name: '취소' }))
    expect(await screen.findByRole('alertdialog')).toHaveTextContent('저장하지 않은 내용을 버릴까요?')
    expect(location()).toBe('/board/1/write')
  })

  test('409 새로 불러오기는 필독·고정도 최신 값으로 바꾼다', async () => {
    const sent: SaveBoardPostRequest[] = []
    const { user } = await openEditor(
      '/board/posts/101/edit',
      editorHandlers(ALL_ON, sent, undefined, () =>
        HttpResponse.json({ message: '충돌', errors: { code: 'BOARD_POST_CONFLICT' } }, { status: 409 }),
      ),
    )
    await user.click(await screen.findByRole('checkbox', { name: '필독' }))
    await user.click(submit('저장'))
    server.use(
      http.get('/api/v1/board-posts/101', () => HttpResponse.json(createBoardPostDetail({ canEdit: true, pinnedUntil: WEEK, version: 9 }))),
    )
    await user.click(await screen.findByRole('button', { name: '새로 불러오기' }))
    await user.click(await screen.findByRole('button', { name: '버리고 불러오기' }))
    await waitFor(() => expect(box('상단 고정')).toBeChecked())
    expect(box('필독')).not.toBeChecked()
    expect(dateInput('상단 고정 끝 날짜')).toHaveValue(WEEK)
    // 다시 저장하면 새로 받은 version 과 그 위에서 바꾼 notice 가 나간다.
    await user.click(box('필독'))
    await user.click(submit('저장'))
    await waitFor(() => expect(sent).toHaveLength(2))
    expect(sent[1].version).toBe(9)
    expect(sent[1].notice).toEqual({ mustReadUntil: WEEK, pinnedUntil: WEEK })
  })
})

describe('KST 자정을 넘긴 저장', () => {
  afterEach(() => vi.useRealTimers())

  test('오늘은 그린 때가 아니라 저장하는 때의 날짜다', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-22T14:59:00Z')) // KST 12-22 23:59
    const sent: SaveBoardPostRequest[] = []
    const { user } = await openEditor('/board/1/write', editorHandlers(ALL_ON, sent))
    fireEvent.change(titleInput(), { target: { value: '제목' } })
    await user.click(box('상단 고정'))
    fireEvent.change(dateInput('상단 고정 끝 날짜'), { target: { value: '2026-12-22' } })
    vi.setSystemTime(new Date('2026-12-22T15:01:00Z')) // KST 12-23 00:01
    fireEvent.click(submit())
    expect(await screen.findByText('오늘 이후 날짜를 골라 주세요')).toBeInTheDocument()
    expect(sent).toEqual([])
  })
})

describe('글 저장·삭제 뒤 필독', () => {
  /** 필독 요청 횟수를 센다 — 사이드바 배지가 떠 있는 채로 저장·삭제한다. */
  function counting(post: BoardPostDetail) {
    const count = { mustRead: 0 }
    const handlers = [
      // 조회수 기록이 성공해도 목록을 다시 받는다 — 막아 두어 저장·삭제의 무효화만 센다.
      http.post('/api/v1/board-posts/101/view', () => new HttpResponse(null, { status: 500 })),
      http.get('/api/v1/board-posts/must-read', () => {
        count.mustRead += 1
        return HttpResponse.json(createPostPage([]))
      }),
      http.get('/api/v1/boards', () => HttpResponse.json([createBoardSummary()])),
      http.get('/api/v1/auth/me/permissions', () => HttpResponse.json([])),
      http.get('/api/v1/boards/1/posts', () => HttpResponse.json(createPostPage([]))),
      http.delete('/api/v1/board-posts/101', () => new HttpResponse(null, { status: 204 })),
      ...editorHandlers(ALL_ON, [], post),
    ]
    return { count, handlers }
  }

  test('저장하면 다시 받는다', async () => {
    const { count, handlers } = counting(createBoardPostDetail({ canEdit: true }))
    const { user } = renderScreen(withSidebar, { path: '/board/posts/101/edit', handlers })
    await screen.findByRole('textbox', { name: '본문' })
    await waitFor(() => expect(count.mustRead).toBe(1))
    await user.click(submit('저장'))
    await waitFor(() => expect(count.mustRead).toBe(2))
  })

  test('삭제하면 다시 받는다', async () => {
    const { count, handlers } = counting(createBoardPostDetail({ canEdit: true }))
    const { user } = renderScreen(withSidebar, { path: '/board/posts/101', handlers })
    await waitFor(() => expect(count.mustRead).toBe(1))
    await user.click(await screen.findByRole('button', { name: '글 메뉴' }))
    await user.click(await screen.findByRole('menuitem', { name: '삭제' }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '삭제' }))
    await waitFor(() => expect(count.mustRead).toBe(2))
  })
})

describe('목록의 필독·고정 표시', () => {
  const rows = [
    createBoardPostRow({ id: 201, postNo: 5, title: '고정 필독', mustRead: true, pinned: true, readCount: 41, targetCount: 58 }),
    createBoardPostRow({ id: 202, postNo: 4, title: '보통 글' }),
  ]
  const handlers = [
    http.get('/api/v1/boards/1', () => HttpResponse.json(createBoardDetail())),
    http.get('/api/v1/boards/1/posts', () => HttpResponse.json(createPostPage(rows))),
  ]

  test('고정 글은 번호 대신 핀, 필독 배지·굵은 제목, 조회 칸에 읽음 수', async () => {
    renderScreen(ui, { path: '/board/1', handlers })
    const table = await screen.findByRole('table', { name: '게시글 목록' })
    const [, first, second] = within(table).getAllByRole('row')
    expect(within(table).getByRole('columnheader', { name: '조회·읽음' })).toBeInTheDocument()
    const cells = within(first).getAllByRole('cell')
    expect(within(cells[0]).getByText('상단 고정')).toHaveClass('sr-only')
    expect(cells[0]).not.toHaveTextContent('5')
    expect(cells[1]).toHaveTextContent('필독')
    expect(within(cells[1]).getByRole('link', { name: '고정 필독' })).toHaveClass('font-semibold')
    expect(cells[4]).toHaveTextContent('읽음 41/58')
    const plain = within(second).getAllByRole('cell')
    expect(plain[0]).toHaveTextContent('4')
    expect(plain[1]).not.toHaveTextContent('필독')
    expect(plain[4]).toHaveTextContent('32')
    expect(plain[4]).not.toHaveTextContent('읽음')
  })

  test('읽음 수가 있는 글이 없으면 머리글은 「조회」다', async () => {
    renderScreen(ui, {
      path: '/board/1',
      handlers: [handlers[0], http.get('/api/v1/boards/1/posts', () => HttpResponse.json(createPostPage([rows[1]])))],
    })
    const table = await screen.findByRole('table', { name: '게시글 목록' })
    expect(within(table).getByRole('columnheader', { name: '조회' })).toBeInTheDocument()
  })
})

/** 글 화면 — 확인 요청이 오면 그 뒤의 상세는 확인된 값이다. */
function postHandlers(post: Partial<BoardPostDetail>, calls: string[], { confirmStatus = 204 } = {}) {
  let confirmed = false
  return [
    http.get('/api/v1/board-posts/101', () =>
      HttpResponse.json(
        createBoardPostDetail({
          mustRead: true,
          mustReadUntil: WEEK,
          canConfirm: !confirmed,
          confirmedAt: confirmed ? '2026-12-22T02:00:00Z' : null,
          ...post,
        }),
      ),
    ),
    http.get('/api/v1/board-posts/101/comments', () => HttpResponse.json([])),
    http.post('/api/v1/board-posts/101/view', () => new HttpResponse(null, { status: 204 })),
    http.post('/api/v1/board-posts/101/confirm', () => {
      calls.push('confirm')
      if (confirmStatus !== 204) return HttpResponse.json({ message: '확인할 필독 글이 아닙니다' }, { status: confirmStatus })
      confirmed = true
      return new HttpResponse(null, { status: 204 })
    }),
    http.get('/api/v1/board-posts/must-read', () => {
      calls.push('must-read')
      return HttpResponse.json(createPostPage(confirmed ? [] : [createBoardPostRow({ mustRead: true })]))
    }),
    http.get('/api/v1/boards', () => HttpResponse.json([createBoardSummary()])),
    http.get('/api/v1/auth/me/permissions', () => HttpResponse.json([])),
  ]
}

const badge = () => within(screen.getByRole('complementary', { name: '게시판 사이드바' })).queryByRole('link', { name: /필독/ })

describe('확인', () => {
  test('확인하면 「확인했습니다」로 바뀌고 배지가 줄어든다', async () => {
    const calls: string[] = []
    const { user } = renderScreen(withSidebar, { path: '/board/posts/101', handlers: postHandlers({}, calls) })
    const button = await screen.findByRole('button', { name: '확인' })
    await waitFor(() => expect(badge()).toHaveAccessibleName('필독 확인 안 한 글 1건'))
    await user.click(button)
    const done = await screen.findByText('확인했습니다')
    await waitFor(() => expect(done.closest('[tabindex="-1"]')).toHaveFocus())
    expect(screen.queryByRole('button', { name: '확인' })).not.toBeInTheDocument()
    await waitFor(() => expect(badge()).toHaveAccessibleName('필독'))
    expect(badge()).not.toHaveTextContent('1')
  })

  test('다른 탭에서 확인하면 신호를 받은 글 화면의 「확인」 단추도 사라진다', async () => {
    const { queryClient } = renderScreen(ui, { path: '/board/posts/101', handlers: postHandlers({}, []) })
    await screen.findByRole('button', { name: '확인' })
    server.use(...postHandlers({ canConfirm: false, confirmedAt: '2026-12-22T02:00:00Z' }, []))
    await act(async () => {
      for (const target of invalidationTargets({ resource: 'board-post', op: 'updated', ids: [101], boardId: 1, change: 'confirmed' })) {
        await queryClient.invalidateQueries(target)
      }
    })
    expect(await screen.findByText('확인했습니다')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '확인' })).not.toBeInTheDocument()
  })

  test('「필독」「상단 고정」 배지를 보인다', async () => {
    renderScreen(ui, {
      path: '/board/posts/101',
      handlers: postHandlers({ pinned: true, pinnedUntil: `${TODAY.slice(0, 4)}-12-31`, canConfirm: false }, []),
    })
    const badges = await screen.findByTestId('board-post-badges')
    expect(badges).toHaveTextContent('필독')
    expect(badges).toHaveTextContent('상단 고정 ~12-31')
  })

  test('대상이 아니면 확인 상자가 없다', async () => {
    renderScreen(ui, { path: '/board/posts/101', handlers: postHandlers({ canConfirm: false, confirmedAt: null }, []) })
    await screen.findByRole('heading', { level: 1 })
    expect(screen.queryByRole('button', { name: '확인' })).not.toBeInTheDocument()
    expect(screen.queryByText(/내 필독 목록/)).not.toBeInTheDocument()
  })

  test('400 이면 서버 문구를 알린다', async () => {
    const { user } = renderScreen(ui, { path: '/board/posts/101', handlers: postHandlers({}, [], { confirmStatus: 400 }) })
    await user.click(await screen.findByRole('button', { name: '확인' }))
    expect(await screen.findByText('확인할 필독 글이 아닙니다')).toBeInTheDocument()
  })
})

describe('필독 목록·배지', () => {
  afterEach(() => vi.useRealTimers())

  const base = (rows: BoardPostRow[], total = rows.length) => [
    http.get('/api/v1/board-posts/must-read', () => HttpResponse.json(createPostPage(rows, { totalElements: total }))),
    http.get('/api/v1/boards', () => HttpResponse.json([createBoardSummary()])),
    http.get('/api/v1/auth/me/permissions', () => HttpResponse.json([])),
  ]

  test('배지 수는 totalElements 이고 「필독」이 메뉴 맨 위다', async () => {
    renderScreen(<BoardSidebar />, { path: '/board/must-read', handlers: base([createBoardPostRow()], 23) })
    const link = await screen.findByRole('link', { name: '필독 확인 안 한 글 23건' })
    expect(link).toHaveAttribute('href', '/board/must-read')
    expect(link).toHaveTextContent('23')
    const nav = screen.getByRole('navigation', { name: '게시판 목록' })
    expect(within(nav).getAllByRole('link')[0]).toBe(link)
  })

  test('0이면 배지가 없다', async () => {
    const { queryClient } = renderScreen(<BoardSidebar />, { path: '/board', handlers: base([]) })
    await screen.findByRole('link', { name: '공지사항' })
    await waitFor(() => expect(queryClient.isFetching()).toBe(0))
    expect(screen.getByRole('link', { name: '필독' })).toHaveTextContent(/^필독$/)
  })

  test('필독 화면 — 게시판 이름과 글', async () => {
    renderScreen(ui, { path: '/board/must-read', handlers: base([createBoardPostRow({ mustRead: true })]) })
    const table = await screen.findByRole('table', { name: '게시글 목록' })
    expect(within(table).getByRole('link', { name: '신규 입사자 소개' })).toBeInTheDocument()
    expect(table).toHaveTextContent('공지사항')
  })

  test('빈 상태', async () => {
    renderScreen(ui, { path: '/board/must-read', handlers: base([]) })
    expect(await screen.findByText('확인할 필독이 없습니다')).toBeInTheDocument()
  })

  test('알림이 오지 않아도 창에 돌아오면 배지를 다시 받는다', async () => {
    let total = 0
    renderScreen(<BoardSidebar />, {
      path: '/board',
      handlers: [
        http.get('/api/v1/board-posts/must-read', () => HttpResponse.json(createPostPage([], { totalElements: total }))),
        http.get('/api/v1/boards', () => HttpResponse.json([createBoardSummary()])),
        http.get('/api/v1/auth/me/permissions', () => HttpResponse.json([])),
      ],
    })
    await screen.findByRole('link', { name: '공지사항' })
    expect(await screen.findByRole('link', { name: '필독' })).toBeInTheDocument()
    total = 1
    // 받은 지 30초(staleTime)가 지난 값만 다시 받는다.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 31_000 })
    fireEvent(window, new Event('visibilitychange'))
    expect(await screen.findByRole('link', { name: '필독 확인 안 한 글 1건' })).toBeInTheDocument()
  })

  test('게시판 캐시를 버려도 떠 있는 배지는 다시 받는다', async () => {
    let total = 2
    function Drop() {
      const drop = useDropBoardData()
      return (
        <button type="button" onClick={drop}>
          버리기
        </button>
      )
    }
    const { user } = renderScreen(
      <>
        <BoardSidebar />
        <Drop />
      </>,
      {
        path: '/board',
        handlers: [
          http.get('/api/v1/board-posts/must-read', () => HttpResponse.json(createPostPage([], { totalElements: total }))),
          http.get('/api/v1/boards', () => HttpResponse.json([createBoardSummary()])),
          http.get('/api/v1/auth/me/permissions', () => HttpResponse.json([])),
        ],
      },
    )
    await screen.findByRole('link', { name: '필독 확인 안 한 글 2건' })
    total = 0
    await user.click(screen.getByRole('button', { name: '버리기' }))
    expect(await screen.findByRole('link', { name: '필독' })).toBeInTheDocument()
  })
})
