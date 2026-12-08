// useConversationLinkJump 테스트(WP-2550) — 행을 나눠 그리는 동안(rowsReady=false)은 앞 페이지를 받거나 「없음」을 알리지 않고,
// 다 그린 뒤(true)에 이어서 찾는다. 그려지지 않은 행을 못 찾아 앞 페이지로 잘못 거슬러 가는 것을 막는 게이트다.
import { renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, test, vi } from 'vitest'

import { useConversationLinkJump } from './useMessageLinkJump'

const toastError = vi.hoisted(() => vi.fn())
vi.mock('sonner', () => ({ toast: { error: toastError } }))

function wrapper({ children }: { children: ReactNode }) {
  return <MemoryRouter initialEntries={['/chat/channels/1?message=7']}>{children}</MemoryRouter>
}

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
