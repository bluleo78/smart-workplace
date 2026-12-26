// 리액션 누르기가 실패했을 때 — 스레드를 받는 중이면 끝난 뒤 리액션을 다시 쓰는데(patchReactionEverywhere), 실패한 것이 되살아나면 안 된다(WP-3678).
import { type InfiniteData, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import type { ReactNode } from 'react'
import { expect, test } from 'vitest'

import { server } from '@/test/msw/server'
import type { MessagePage } from '@/types/messaging'

import { createMessage } from '../../../e2e/factories/messaging.factory'
import { messagingKeys } from './messagingKeys'
import { useToggleReaction } from './useToggleReaction'

test('스레드를 받는 중에 누른 리액션이 실패하면 응답 뒤에도 누르기 전 수로 남는다', async () => {
  const key = messagingKeys.thread(50)
  const message = { ...createMessage({ id: 10, channelId: 3, parentMessageId: 50 }), reactions: [{ emoji: '👍', count: 1, reacted: false }] }
  const page: MessagePage = { items: [message], nextCursor: null, hasMore: false }
  const qc = new QueryClient()
  qc.setQueryData(key, { pages: [page], pageParams: [undefined] })
  const like = () => qc.getQueryData<InfiniteData<MessagePage>>(key)!.pages[0].items[0].reactions[0]

  let respond!: (p: MessagePage) => void
  const fetched = qc.fetchInfiniteQuery({
    queryKey: key,
    queryFn: () => new Promise<MessagePage>((ok) => (respond = ok)),
    initialPageParam: undefined as string | undefined,
  })
  let fail!: () => void
  const failed = new Promise<void>((ok) => (fail = ok))
  server.use(
    http.post('/api/v1/messaging/messages/10/reactions', async () => {
      await failed
      return HttpResponse.json({ message: '실패' }, { status: 500 })
    }),
  )
  const { result } = renderHook(() => useToggleReaction(3), {
    wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>,
  })
  act(() => result.current.mutate({ message, emoji: '👍' }))
  await waitFor(() => expect(like()).toEqual({ emoji: '👍', count: 2, reacted: true }))
  fail()
  await waitFor(() => expect(result.current.isError).toBe(true))
  expect(like()).toEqual({ emoji: '👍', count: 1, reacted: false })

  respond(page)
  await act(async () => {
    await fetched
    await new Promise((r) => setTimeout(r, 0))
  })
  expect(like()).toEqual({ emoji: '👍', count: 1, reacted: false })
})
