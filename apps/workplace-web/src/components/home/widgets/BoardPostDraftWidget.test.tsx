// 홈 AI 의 게시판 초안 카드(WP-3169) — 챗 도크와 같은 경로(getChatWidget)로 띄운다.
import { type QueryClient, useQueryClient } from '@tanstack/react-query'
import { act, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse, type RequestHandler } from 'msw'
import { Suspense } from 'react'
import { describe, expect, test } from 'vitest'

import { boardKeys } from '@/hooks/queries/boardKeys'
import { useBoardDrafts } from '@/hooks/queries/useBoardDrafts'
import { PAGE_LOAD_TIMEOUT } from '@/test/renderPage'
import { renderScreen } from '@/test/renderScreen'

import { createBoardDraftDetail } from '../../../test/kits/board/factories'
import { getChatWidget } from './chatWidgetRegistry'

/**
 * 챗 도크처럼 type 으로 위젯을 찾아 그린다. 사이드바 배지처럼 초안 목록을 구독하는 곳(Badge)을 함께 두고,
 * 배지가 목록을 받은 뒤에 카드를 띄운다(이미 받아 둔 배지가 다시 받는지 보려고).
 */
function renderCard(params: Record<string, unknown>, handlers: RequestHandler[]) {
  const Widget = getChatWidget('board_post_draft')!
  let queryClient: QueryClient
  function Badge() {
    queryClient = useQueryClient()
    const drafts = useBoardDrafts()
    return drafts.data ? <Widget params={params} /> : null
  }
  const view = renderScreen(
    <Suspense fallback={null}>
      <Badge />
    </Suspense>,
    { handlers },
  )
  /** 초안 상세를 다시 받게 한다(다른 곳에서 게시·버린 뒤처럼). */
  const refetchDraft = () => act(() => queryClient.invalidateQueries({ queryKey: boardKeys.draft(7) }))
  return { ...view, refetchDraft }
}

const emptyPage = { content: [], page: 0, size: 20, totalElements: 0, totalPages: 0 }
const gone = () => HttpResponse.json({ message: '없음' }, { status: 404 })

/** 요청 수를 세는 기본 핸들러 — detail 이 응답을 정한다. */
function setup(detail: () => Response = () => HttpResponse.json(createBoardDraftDetail({ id: 7 }))) {
  const calls = { detail: 0, list: 0, deleted: 0 }
  const handlers = [
    http.get('/api/v1/board-post-drafts', () => {
      calls.list += 1
      return HttpResponse.json(emptyPage)
    }),
    http.get('/api/v1/board-post-drafts/7', () => {
      calls.detail += 1
      return detail()
    }),
  ]
  return { calls, handlers }
}

const find = (text: string) => screen.findByText(text, {}, { timeout: PAGE_LOAD_TIMEOUT })

describe('게시판 초안 카드', () => {
  test('AI 초안·제목·게시 전 안내·열어서 확인·버리기를 보이고 초안 배지를 다시 받는다', async () => {
    const { calls, handlers } = setup()
    renderCard({ draftId: 7 }, handlers)
    expect(await find('연말 휴무 안내')).toBeInTheDocument()
    expect(screen.getByText('AI 초안')).toBeInTheDocument()
    expect(screen.getByText('공지사항 · 아직 게시되지 않음')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '열어서 확인' })).toHaveAttribute('href', '/board/drafts/7')
    expect(screen.getByRole('button', { name: '버리기' })).toBeInTheDocument()
    // 홈 AI 가 만든 초안은 알림이 없다 — 카드가 뜨면 목록(배지)을 한 번 더 받는다. 되풀이하지 않는다.
    await waitFor(() => expect(calls.list).toBe(2))
    await new Promise((r) => setTimeout(r, 100))
    expect(calls.list).toBe(2)
    expect(calls.detail).toBeLessThanOrEqual(2)
  })

  test('버리기는 확인한 뒤 DELETE 하고 사라진 안내로 바뀐다', async () => {
    let discarded = false
    const { calls, handlers } = setup(() => (discarded ? gone() : HttpResponse.json(createBoardDraftDetail({ id: 7 }))))
    const { user } = renderCard({ draftId: 7 }, [
      ...handlers,
      http.delete('/api/v1/board-post-drafts/7', () => {
        calls.deleted += 1
        discarded = true
        return new HttpResponse(null, { status: 204 })
      }),
    ])
    await find('연말 휴무 안내')
    await user.click(screen.getByRole('button', { name: '버리기' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(calls.deleted).toBe(0)
    await user.click(within(dialog).getByRole('button', { name: '버리기' }))
    expect(await find('이미 게시했거나 버린 초안입니다')).toBeInTheDocument()
    expect(calls.deleted).toBe(1)
    expect(screen.queryByRole('link', { name: '열어서 확인' })).not.toBeInTheDocument()
  })

  test('404 는 이미 게시했거나 버린 초안 — 다시 시도 단추가 없다', async () => {
    renderCard({ draftId: 7 }, setup(gone).handlers)
    expect(await find('이미 게시했거나 버린 초안입니다')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument()
  })

  test('5xx 는 다시 시도할 수 있다', async () => {
    let fail = true
    const { handlers } = setup(() =>
      fail ? HttpResponse.json({ message: '오류' }, { status: 500 }) : HttpResponse.json(createBoardDraftDetail({ id: 7 })),
    )
    const { user } = renderCard({ draftId: 7 }, handlers)
    const retry = await screen.findByRole('button', { name: '다시 시도' }, { timeout: PAGE_LOAD_TIMEOUT })
    fail = false
    await user.click(retry)
    expect(await find('연말 휴무 안내')).toBeInTheDocument()
  })

  test('받아 둔 카드와 열린 확인 창은 재조회가 5xx 로 실패해도 남고, 404 면 사라진 안내로 바뀐다', async () => {
    let status = 200
    const { calls, handlers } = setup(() =>
      status === 200 ? HttpResponse.json(createBoardDraftDetail({ id: 7 })) : HttpResponse.json({ message: '실패' }, { status }),
    )
    const { user, refetchDraft } = renderCard({ draftId: 7 }, handlers)
    await find('연말 휴무 안내')
    await user.click(screen.getByRole('button', { name: '버리기' }))
    await screen.findByRole('alertdialog')

    status = 500
    const before = calls.detail
    await refetchDraft()
    expect(calls.detail).toBeGreaterThan(before)
    expect(screen.getByRole('alertdialog')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument()

    status = 404
    await refetchDraft()
    expect(await find('이미 게시했거나 버린 초안입니다')).toBeInTheDocument()
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
  })

  test('사라진 안내는 다시 부르는 동안에도 그대로다', async () => {
    let hold: Promise<void> | null = null
    let calls = 0
    const { refetchDraft } = renderCard({ draftId: 7 }, [
      http.get('/api/v1/board-post-drafts', () => HttpResponse.json(emptyPage)),
      http.get('/api/v1/board-post-drafts/7', async () => {
        calls += 1
        await hold
        return gone()
      }),
    ])
    await find('이미 게시했거나 버린 초안입니다')
    let release = () => {}
    hold = new Promise((resolve) => (release = resolve))
    const before = calls
    const done = refetchDraft()
    await waitFor(() => expect(calls).toBeGreaterThan(before))
    expect(screen.getByText('이미 게시했거나 버린 초안입니다')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument()
    release()
    await done
  })

  test('초안 번호가 없으면 조회 없이 안내만 보인다', async () => {
    const { calls, handlers } = setup()
    renderCard({}, handlers)
    expect(await find('초안 번호가 없습니다')).toBeInTheDocument()
    expect(calls.detail).toBe(0)
  })
})
