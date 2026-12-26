// useConversationLinkJump 테스트(WP-2550) — 행을 나눠 그리는 동안(rowsReady=false)은 앞 페이지를 받거나 「없음」을 알리지 않고,
// 다 그린 뒤(true)에 이어서 찾는다. 그려지지 않은 행을 못 찾아 앞 페이지로 잘못 거슬러 가는 것을 막는 게이트다.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter, useSearchParams } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { messagingKeys } from './queries/messagingKeys'
import { useConversationLinkJump } from './useMessageLinkJump'

const toastError = vi.hoisted(() => vi.fn())
vi.mock('sonner', () => ({ toast: { error: toastError } }))

/** 그 주소로 연 대화 화면 — 스레드 조회 상태를 읽으므로 QueryClient 가 있어야 한다. */
function makeWrapper(path: string, client = new QueryClient()) {
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>{children}</MemoryRouter>
    </QueryClientProvider>
  )
}
const wrapper = makeWrapper('/chat/channels/1?message=7')

/** 7번 메시지가 DOM 에 없고 앞 페이지가 더 있는 조회 — 찾으려면 앞 페이지를 받아야 한다. */
function makeQuery(over: { hasNextPage?: boolean } = {}) {
  return {
    data: { pages: [{ items: [{ id: 50 }] }] },
    hasNextPage: over.hasNextPage ?? true,
    isFetchingNextPage: false,
    fetchNextPage: vi.fn(),
  }
}

describe('useConversationLinkJump rowsReady', () => {
  beforeEach(() => {
    toastError.mockReset()
  })

  test('rowsReady=false 면 앞 페이지를 받지 않고, true 가 되면 받는다', () => {
    const query = makeQuery()
    const { rerender } = renderHook(({ ready }) => useConversationLinkJump(query, ready), { wrapper, initialProps: { ready: false } })
    expect(query.fetchNextPage).not.toHaveBeenCalled()
    rerender({ ready: true })
    expect(query.fetchNextPage).toHaveBeenCalledTimes(1)
  })

  test('rowsReady=false 면 더 받을 페이지가 없어도 「없음」을 알리지 않고, true 가 되면 알린다', () => {
    const query = makeQuery({ hasNextPage: false })
    const { rerender } = renderHook(({ ready }) => useConversationLinkJump(query, ready), { wrapper, initialProps: { ready: false } })
    expect(toastError).not.toHaveBeenCalled()
    rerender({ ready: true })
    expect(toastError).toHaveBeenCalledTimes(1)
  })
})

// WP-3678: 뒤쪽 답글은 여러 쪽을 받아야 나온다 — 스레드 칸이 받는 동안에는 오래 걸려도 「없음」을 알리지 않는다.
describe('스레드 답글 링크 기다리기 (WP-3678)', () => {
  const ROOT = 5
  const LONG = 60_000
  const page = (nextCursor: string | null) => ({ pages: [{ items: [], nextCursor, hasMore: nextCursor != null }], pageParams: [undefined] })
  let panel: HTMLElement

  beforeEach(() => {
    toastError.mockReset()
    vi.useFakeTimers()
    panel = document.createElement('div')
    panel.dataset.testid = 'thread-panel'
    document.body.append(panel)
  })
  afterEach(() => {
    panel.remove()
    vi.useRealTimers()
  })

  function openLink() {
    const client = new QueryClient()
    const view = renderHook(() => useConversationLinkJump(makeQuery()), { wrapper: makeWrapper(`/chat/channels/1?thread=${ROOT}&message=7`, client) })
    return { client, ...view }
  }
  const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms))

  test('뒤가 남은 동안은 8초가 넘어도 기다리고, 끝까지 받은 뒤 8초가 지나도 없으면 알린다', () => {
    const { client } = openLink()
    client.setQueryData(messagingKeys.thread(ROOT), page('c1'))
    wait(LONG)
    expect(toastError).not.toHaveBeenCalled()
    client.setQueryData(messagingKeys.thread(ROOT), page(null))
    wait(7000)
    expect(toastError).not.toHaveBeenCalled()
    wait(2000)
    expect(toastError).toHaveBeenCalledTimes(1)
  })

  test('첫 조회가 오래 걸려도 기다리고, 늦게 온 답글을 찾아 강조한다', () => {
    const { client } = openLink()
    void client.fetchQuery({ queryKey: messagingKeys.thread(ROOT), queryFn: () => new Promise<never>(() => {}) })
    wait(LONG)
    expect(toastError).not.toHaveBeenCalled()
    const row = document.createElement('div')
    row.dataset.messageId = '7'
    row.scrollIntoView = vi.fn()
    panel.append(row)
    wait(500)
    expect(row.dataset.linkHighlight).toBe('true')
    expect(toastError).not.toHaveBeenCalled()
  })

  test('찾는 중에 스레드 칸을 닫으면 찾기를 그만둔다 — 본 목록을 거슬러 받지 않는다', () => {
    const client = new QueryClient()
    client.setQueryData(messagingKeys.thread(ROOT), page('c1'))
    const query = makeQuery()
    const { result } = renderHook(
      () => {
        useConversationLinkJump(query)
        return useSearchParams()
      },
      { wrapper: makeWrapper(`/chat/channels/1?thread=${ROOT}&message=7`, client) },
    )
    wait(1000)
    act(() => result.current[1]((p) => {
      p.delete('thread')
      return p
    }))
    wait(LONG)
    expect(result.current[0].toString()).toBe('')
    expect(query.fetchNextPage).not.toHaveBeenCalled()
    expect(toastError).not.toHaveBeenCalled()
  })
})
