// 게시글 댓글 — 쓰기·고치기·지우기, 댓글을 끈 게시판, 실패 시 글자 보존, 한글 조합 Enter(WP-3158).
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse, type RequestHandler } from 'msw'
import { useState } from 'react'
import { describe, expect, test, vi } from 'vitest'

import { BoardCommentSection } from '@/components/board-app/BoardCommentSection'
import { boardKeys } from '@/hooks/queries/boardKeys'
import { hasUnsavedInput } from '@/lib/unsavedInput'
import { gate } from '@/test/loadErrorRetry'
import { server } from '@/test/msw/server'
import { settleAbsence } from '@/test/nextFrames'
import { renderScreen } from '@/test/renderScreen'
import type { BoardComment } from '@/types/board'

import { createBoardComment, createPersonRef } from '../../test/kits/board/factories'

const mine = createBoardComment({ id: 502, author: createPersonRef({ userId: 1, name: '나' }), body: '내 댓글', canEdit: true, canDelete: true })

const settle = () => settleAbsence(30)

/** 댓글 칸을 띄운다. 서버의 댓글 목록을 흉내 내고 쓰기 요청을 sent 에 모은다. handlers 는 기본 흉내보다 먼저 걸린다. */
function open({ enabled = true, initial = [createBoardComment(), mine] as BoardComment[], fail = 0, handlers = [] as RequestHandler[] } = {}) {
  let comments = initial
  const sent: string[] = []
  const failure = () => HttpResponse.json({ message: '댓글을 쓸 수 없는 게시판입니다' }, { status: fail })
  // 열어 둔 채 게시판의 댓글이 꺼지는 상황 — 감싸개의 상태만 바꿔 같은 화면을 다시 그린다.
  let disable = () => {}
  function Host() {
    const [on, setOn] = useState(enabled)
    disable = () => setOn(false)
    return <BoardCommentSection postId={101} boardId={1} enabled={on} />
  }
  const view = renderScreen(<Host />, {
    handlers: [
      ...handlers,
      http.get('/api/v1/board-posts/101/comments', () => HttpResponse.json(comments)),
      http.post('/api/v1/board-posts/101/comments', async ({ request }) => {
        const { body } = (await request.json()) as { body: string }
        sent.push(`POST ${body}`)
        if (fail) return failure()
        comments = [...comments, createBoardComment({ id: 600, body })]
        return HttpResponse.json(comments.at(-1), { status: 201 })
      }),
      http.put('/api/v1/board-comments/502', async ({ request }) => {
        const { body } = (await request.json()) as { body: string }
        sent.push(`PUT ${body}`)
        if (fail) return failure()
        comments = comments.map((c) => (c.id === 502 ? { ...c, body, edited: true } : c))
        return HttpResponse.json(comments[1])
      }),
      http.delete('/api/v1/board-comments/502', () => {
        sent.push('DELETE')
        comments = comments.filter((c) => c.id !== 502)
        return new HttpResponse(null, { status: 204 })
      }),
    ],
  })
  return { ...view, sent, disable: () => act(() => disable()) }
}

const composer = () => screen.getByRole('textbox', { name: '댓글 입력' })

describe('게시글 댓글', () => {
  test('댓글의 게시판 글 주소에는 링크 카드를 더하지 않는다(WP-3168)', async () => {
    const body = `${window.location.origin}/board/posts/12`
    const { container } = open({ initial: [createBoardComment({ body })] })
    expect(await screen.findByRole('heading', { name: '댓글 1' })).toBeInTheDocument()
    expect(await screen.findByText(/board\/posts\/12/)).toBeInTheDocument()
    expect(container.querySelector('[data-testid^="app-link"], [data-testid^="comment-app-link"]')).toBeNull()
  })

  test('add edit delete', async () => {
    const { user, sent } = open()
    expect(await screen.findByRole('heading', { name: '댓글 2' })).toBeInTheDocument()
    // Shift+Enter 는 줄바꿈, 조합 중 Enter 는 보내지 않는다.
    await user.type(composer(), '첫 줄{Shift>}{Enter}{/Shift}둘째 줄')
    fireEvent.keyDown(composer(), { key: 'Enter', isComposing: true })
    fireEvent.keyDown(composer(), { key: 'Enter', keyCode: 229 })
    expect(sent).toEqual([])
    await user.keyboard('{Enter}')
    expect(await screen.findByRole('heading', { name: '댓글 3' })).toBeInTheDocument()
    expect(sent).toEqual(['POST 첫 줄\n둘째 줄'])
    expect(composer()).toHaveValue('')

    await user.click(screen.getByRole('button', { name: '댓글 수정' }))
    const edit = screen.getByRole('textbox', { name: '댓글 고치기' })
    expect(edit).toHaveValue('내 댓글')
    expect(edit).toHaveFocus()
    fireEvent.change(edit, { target: { value: ' 고친 댓글 ' } })
    await user.click(screen.getByRole('button', { name: '저장' }))
    expect(await screen.findByText('고친 댓글')).toBeInTheDocument()
    expect(screen.getByText('(수정됨)')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('button', { name: '댓글 수정' })).toHaveFocus())

    await user.click(screen.getByRole('button', { name: '댓글 삭제' }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '삭제' }))
    await waitFor(() => expect(screen.queryByText('고친 댓글')).not.toBeInTheDocument())
    expect(sent.slice(1)).toEqual(['PUT 고친 댓글', 'DELETE'])
    await waitFor(() => expect(screen.getByRole('heading', { name: '댓글 2' })).toHaveFocus())
  })

  test('남의 댓글에는 단추가 없고, 2000자를 넘으면 보내지 않는다', async () => {
    const { user, sent } = open({ initial: [createBoardComment()] })
    await screen.findByText('확인했습니다')
    expect(screen.queryByRole('button', { name: '댓글 수정' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '댓글 삭제' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '등록' }))
    expect(await screen.findByText('댓글을 입력해 주세요')).toBeInTheDocument()
    fireEvent.change(composer(), { target: { value: '가'.repeat(2001) } })
    await user.click(screen.getByRole('button', { name: '등록' }))
    expect(await screen.findByText('댓글은 2000자까지 입력할 수 있습니다')).toBeInTheDocument()
    expect(composer()).toHaveAttribute('aria-invalid', 'true')
    expect(composer()).toHaveAccessibleDescription('댓글은 2000자까지 입력할 수 있습니다')
    expect(sent).toEqual([])
  })

  test('AI 가 쓴 댓글은 이름 옆에 「AI」 표식이 한 번만 나오고, 사람·알 수 없는 작성자에는 없다(WP-3169)', async () => {
    open({
      initial: [
        createBoardComment({ id: 701, author: createPersonRef({ userId: 9, name: '공지 도우미', kind: 'AGENT' }) }),
        createBoardComment({ id: 702, author: createPersonRef({ name: '이인사', kind: 'HUMAN' }) }),
        createBoardComment({ id: 703, author: createPersonRef({ userId: null, name: '알 수 없음', kind: null, department: null }) }),
      ],
    })
    const list = await screen.findByRole('list', { name: '댓글 목록' })
    const [agent, human, unknown] = within(list).getAllByRole('listitem')
    expect(within(agent).getAllByText('AI')).toHaveLength(1)
    // 맨 글자가 아니라 AI 표식(AiLabel, 아이콘 포함)이다. 에이전트의 부서는 전처럼 보이지 않는다.
    expect(within(agent).getByText('AI').querySelector('svg')).not.toBeNull()
    expect(agent).not.toHaveTextContent('경영지원팀')
    expect(within(human).queryByText('AI')).not.toBeInTheDocument()
    expect(within(human).getByText('경영지원팀')).toBeInTheDocument()
    expect(within(unknown).queryByText('AI')).not.toBeInTheDocument()
  })

  test('disabled board hides composer but lists comments', async () => {
    open({ enabled: false })
    expect(await screen.findByText('내 댓글')).toBeInTheDocument()
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '댓글 수정' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '댓글 삭제' })).toBeInTheDocument()
  })

  test('failed submit keeps text', async () => {
    const { user } = open({ fail: 409 })
    await screen.findByText('내 댓글')
    await user.type(composer(), '남을 글{Enter}')
    expect(await screen.findByText('댓글을 쓸 수 없는 게시판입니다')).toBeInTheDocument()
    expect(composer()).toHaveValue('남을 글')
    await user.click(screen.getByRole('button', { name: '댓글 수정' }))
    const edit = screen.getByRole('textbox', { name: '댓글 고치기' })
    fireEvent.change(edit, { target: { value: '고치던 글' } })
    await user.click(screen.getByRole('button', { name: '저장' }))
    await waitFor(() => expect(edit).toHaveAccessibleDescription('댓글을 쓸 수 없는 게시판입니다'))
    expect(edit).toHaveValue('고치던 글')
  })

  test('댓글이 없으면 빈 안내를 보인다', async () => {
    open({ initial: [] })
    expect(await screen.findByText('아직 댓글이 없습니다')).toBeInTheDocument()
  })

  test('쓰던 댓글은 저장 안 한 입력으로 알리고, 비우거나 보내면 걷는다', async () => {
    const { user } = open()
    await screen.findByText('내 댓글')
    expect(hasUnsavedInput()).toBe(false)
    await user.type(composer(), '쓰는 중')
    expect(hasUnsavedInput()).toBe(true)
    await user.keyboard('{Enter}')
    await waitFor(() => expect(composer()).toHaveValue(''))
    expect(hasUnsavedInput()).toBe(false)
    // 고치기는 처음 값과 다를 때만.
    await user.click(screen.getByRole('button', { name: '댓글 수정' }))
    expect(hasUnsavedInput()).toBe(false)
    await user.type(screen.getByRole('textbox', { name: '댓글 고치기' }), '!')
    expect(hasUnsavedInput()).toBe(true)
  })

  test('지우기가 실패하면 초점이 그 댓글의 삭제 단추에 남는다', async () => {
    const { user } = open()
    await screen.findByText('내 댓글')
    server.use(http.delete('/api/v1/board-comments/502', () => HttpResponse.json({ message: '삭제 거절' }, { status: 500 })))
    const trigger = screen.getByRole('button', { name: '댓글 삭제' })
    await user.click(trigger)
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '삭제' }))
    await screen.findByText('삭제 거절')
    await waitFor(() => expect(screen.getByRole('button', { name: '댓글 삭제' })).toHaveFocus())
  })

  test('지우는 사이 다른 칸으로 옮겼으면 초점을 빼앗지 않는다', async () => {
    let finish = () => {}
    const gate = new Promise<void>((resolve) => (finish = resolve))
    const { user } = open()
    await screen.findByText('내 댓글')
    server.use(
      http.delete('/api/v1/board-comments/502', async () => {
        await gate
        return new HttpResponse(null, { status: 204 })
      }),
      http.get('/api/v1/board-posts/101/comments', () => HttpResponse.json([createBoardComment()])),
    )
    await user.click(screen.getByRole('button', { name: '댓글 삭제' }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '삭제' }))
    await act(() => new Promise((resolve) => setTimeout(resolve, 30)))
    await user.click(composer())
    await act(async () => finish())
    await waitFor(() => expect(screen.queryByText('내 댓글')).not.toBeInTheDocument())
    await act(() => new Promise((resolve) => setTimeout(resolve, 30)))
    expect(composer()).toHaveFocus()
  })

  test('댓글이 꺼진 409 는 알리고 글을 다시 받는다', async () => {
    const { user, queryClient } = open()
    await screen.findByText('내 댓글')
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries')
    server.use(
      http.post('/api/v1/board-posts/101/comments', () =>
        HttpResponse.json({ message: '댓글을 쓸 수 없는 게시판입니다', errors: { code: 'BOARD_COMMENTS_DISABLED' } }, { status: 409 }),
      ),
    )
    await user.type(composer(), '늦은 댓글{Enter}')
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: boardKeys.post(101) }))
    expect(screen.getAllByText('댓글을 쓸 수 없는 게시판입니다').length).toBeGreaterThan(1)
  })

  test('불러오지 못하면 다시 시도', async () => {
    renderScreen(<BoardCommentSection postId={101} boardId={1} enabled />, {
      handlers: [http.get('/api/v1/board-posts/101/comments', () => new HttpResponse(null, { status: 500 }))],
    })
    expect(await screen.findByText('댓글을 불러오지 못했습니다')).toBeInTheDocument()
    expect(screen.queryByText('아직 댓글이 없습니다')).not.toBeInTheDocument()
  })

  test('댓글을 끈 게시판은 댓글이 없으면 불러오는 동안에도 영역을 보이지 않는다', async () => {
    const hold = gate()
    const { queryClient } = open({
      enabled: false,
      handlers: [
        http.get('/api/v1/board-posts/101/comments', async () => {
          await hold.promise
          return HttpResponse.json([])
        }),
      ],
    })
    const expectHidden = () => {
      expect(screen.queryByRole('heading')).not.toBeInTheDocument()
      expect(screen.queryByRole('status', { name: '댓글을 불러오는 중' })).not.toBeInTheDocument()
      expect(screen.queryByText('아직 댓글이 없습니다')).not.toBeInTheDocument()
      expect(screen.queryByText('댓글이 없습니다')).not.toBeInTheDocument()
    }
    await settle()
    expectHidden()
    await act(async () => hold.release())
    await waitFor(() => expect(queryClient.getQueryData(boardKeys.comments(101))).toEqual([]))
    await settle()
    expectHidden()
  })

  test('댓글을 끈 게시판에서 마지막 댓글을 지우면 영역이 사라지고 초점은 그 자리에 남는다', async () => {
    const { user } = open({ enabled: false, initial: [mine] })
    await screen.findByRole('heading', { name: '댓글 1' })
    await user.click(screen.getByRole('button', { name: '댓글 삭제' }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '삭제' }))
    await waitFor(() => expect(screen.getByText('댓글이 없습니다')).toHaveFocus())
    expect(screen.queryByRole('heading')).not.toBeInTheDocument()
    await settle()
    expect(screen.getByText('댓글이 없습니다')).toHaveFocus()
  })

  test('댓글을 끈 게시판에서 마지막 댓글을 지우는 사이 옮긴 초점은 빼앗지 않는다', async () => {
    const hold = gate()
    const outside = document.body.appendChild(document.createElement('button'))
    outside.textContent = '다른 곳'
    try {
      const { user } = open({ enabled: false, initial: [mine] })
      await screen.findByText('내 댓글')
      server.use(
        http.delete('/api/v1/board-comments/502', async () => {
          await hold.promise
          return new HttpResponse(null, { status: 204 })
        }),
        http.get('/api/v1/board-posts/101/comments', () => HttpResponse.json([])),
      )
      await user.click(screen.getByRole('button', { name: '댓글 삭제' }))
      await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '삭제' }))
      await settle()
      await user.click(outside)
      await act(async () => hold.release())
      await screen.findByText('댓글이 없습니다')
      await settle()
      expect(outside).toHaveFocus()
    } finally {
      outside.remove()
    }
  })

  test('댓글을 끈 게시판도 불러오지 못하면 오류와 다시 시도를 보이고, 다시 받아 0개면 영역이 사라진다', async () => {
    const hold = gate()
    let calls = 0
    const { user } = open({
      enabled: false,
      handlers: [
        http.get('/api/v1/board-posts/101/comments', async () => {
          if (++calls === 1) return new HttpResponse(null, { status: 500 })
          await hold.promise
          return HttpResponse.json([])
        }),
      ],
    })
    expect(await screen.findByText('댓글을 불러오지 못했습니다')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '다시 시도' }))
    await settle()
    expect(screen.getByRole('heading', { name: '댓글' })).toBeInTheDocument()
    await act(async () => hold.release())
    await waitFor(() => expect(screen.getByText('댓글이 없습니다')).toHaveFocus())
    expect(screen.queryByRole('heading')).not.toBeInTheDocument()
  })

  test('쓰는 사이 댓글이 꺼지고 댓글이 없으면 영역이 사라져도 초점을 잃지 않는다', async () => {
    const { user, disable } = open({ initial: [] })
    await screen.findByText('아직 댓글이 없습니다')
    await user.click(composer())
    expect(composer()).toHaveFocus()
    await disable()
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
    expect(screen.getByText('댓글이 없습니다')).toHaveFocus()
  })

  test('댓글을 건드리지 않고 읽던 중 영역이 사라지면 초점을 끌어오지 않는다', async () => {
    const { disable } = open({ initial: [] })
    await screen.findByText('아직 댓글이 없습니다')
    await disable()
    expect(screen.getByText('댓글이 없습니다')).toBeInTheDocument()
    await settle()
    expect(document.body).toHaveFocus()
  })
})
