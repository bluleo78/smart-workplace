// @vitest-environment jsdom
// 게시글 캐시를 손대는 훅 — 조회수·북마크가 옛 본문을 새로 받은 글처럼 보이게 하지 않는지, 조회수가 겹쳐 세지지 않는지(WP-3158).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import type { ReactNode } from 'react'
import { describe, expect, test } from 'vitest'

import { boardKeys } from '@/hooks/queries/boardKeys'
import { useBoardPost, useRecordBoardView, useToggleBookmark } from '@/hooks/queries/useBoardPost'
import { server } from '@/test/msw/server'
import type { BoardPostDetail } from '@/types/board'

import { createBoardPostDetail } from '../../test/kits/board/factories'

const KEY = boardKeys.post(101)
const post = createBoardPostDetail({ viewCount: 10 })

/** 응답을 잡아 두었다 놓는 문. */
function gate() {
  let open = () => {}
  const wait = new Promise<void>((resolve) => (open = resolve))
  return { open, wait }
}

/** 1초 전에 받은 상세를 캐시에 둔 채 훅을 띄운다. */
function setup<T>(hook: () => T) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } })
  const receivedAt = Date.now() - 1000
  queryClient.setQueryData(KEY, post, { updatedAt: receivedAt })
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  )
  const view = renderHook(hook, { wrapper })
  const data = () => queryClient.getQueryData<BoardPostDetail>(KEY)
  const updatedAt = () => queryClient.getQueryState(KEY)?.dataUpdatedAt
  return { ...view, queryClient, receivedAt, data, updatedAt }
}

describe('북마크', () => {
  test('캐시의 북마크만 바꾸고 받은 시각은 그대로 둔다', async () => {
    server.use(http.put('/api/v1/board-posts/101/bookmark', () => new HttpResponse(null, { status: 204 })))
    const { result, data, updatedAt, receivedAt } = setup(() => useToggleBookmark(1, 101))

    await act(() => result.current.mutateAsync(false))

    expect(data()?.bookmarked).toBe(true)
    expect(updatedAt()).toBe(receivedAt)
  })
})

describe('조회수 기록', () => {
  const view = (wait?: Promise<void>) =>
    http.post('/api/v1/board-posts/101/view', async () => {
      await wait
      return new HttpResponse(null, { status: 204 })
    })

  /** GET 은 부를 때마다 responses 의 다음 것을 준다. */
  function detail(...responses: { viewCount: number; wait?: Promise<void> }[]) {
    let calls = 0
    return {
      calls: () => calls,
      handler: http.get('/api/v1/board-posts/101', async () => {
        const next = responses[Math.min(calls++, responses.length - 1)]
        await next.wait
        return HttpResponse.json({ ...post, viewCount: next.viewCount })
      }),
    }
  }

  const useBoth = () => ({ query: useBoardPost(101), record: useRecordBoardView(1, 101) })

  test('받는 중이 아니면 1 을 더하고 다시 받지 않는다 — 받은 시각은 그대로', async () => {
    const get = detail({ viewCount: 99 })
    server.use(view(), get.handler)
    const { result, data, updatedAt, receivedAt } = setup(useBoth)

    await act(() => result.current.record())

    expect(data()?.viewCount).toBe(11)
    expect(updatedAt()).toBe(receivedAt)
    expect(get.calls()).toBe(0)
  })

  test.each([
    ['옛 값', 10],
    ['이미 센 값', 11],
  ])('보낼 때 상세를 받는 중이면 더하지 않고 다시 받는다 — 앞 응답이 %s', async (_, first) => {
    const slow = gate()
    const get = detail({ viewCount: first, wait: slow.wait }, { viewCount: 11 })
    server.use(view(), get.handler)
    const { result, data } = setup(useBoth)
    act(() => void result.current.query.refetch())
    await waitFor(() => expect(get.calls()).toBe(1))

    await act(() => result.current.record())
    await act(async () => slow.open())

    await waitFor(() => expect(get.calls()).toBe(2))
    await waitFor(() => expect(data()?.viewCount).toBe(11))
  })

  test('보낸 뒤 시작해 먼저 끝난 조회가 있으면 겹쳐 더하지 않는다', async () => {
    const slow = gate()
    const get = detail({ viewCount: 11 })
    server.use(view(slow.wait), get.handler)
    const { result, data } = setup(useBoth)
    let recording: Promise<void> = Promise.resolve()
    act(() => void (recording = result.current.record()))
    await act(() => result.current.query.refetch())

    await act(async () => {
      slow.open()
      await recording
    })

    await waitFor(() => expect(get.calls()).toBe(2))
    expect(data()?.viewCount).toBe(11)
  })
})
