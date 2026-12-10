// useMovePage(WP-2685) — 페이지를 옮긴 뒤 열려 있는 「최근」·「즐겨찾기」 목록이 낡은 상위 경로를 보이지 않도록 무효화하는지 본다.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import type { ReactNode } from 'react'
import { expect, test } from 'vitest'

import { server } from '@/test/msw/server'

import { useMovePage } from './useWikiMutations'

/**
 * useMovePage 를 돌려 성공 뒤 무효화된 쿼리 키를 모아 돌려준다.
 * 실제 재조회 대신 invalidateQueries 를 가로채 키만 기록한다(useRenameSpace.test 와 같은 방식).
 */
async function moveAndCollectInvalidated(targetSpaceId?: number) {
  server.use(http.patch('/api/v1/wiki/pages/5/move', () => new HttpResponse(null, { status: 204 })))
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const invalidated: unknown[][] = []
  queryClient.invalidateQueries = ((filters?: { queryKey?: unknown[] }) => {
    invalidated.push(filters?.queryKey ?? [])
    return Promise.resolve()
  }) as typeof queryClient.invalidateQueries
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  )
  const { result } = renderHook(() => useMovePage(7), { wrapper })
  await act(async () => {
    await result.current.mutateAsync({ pageId: 5, parentId: null, position: 0, targetSpaceId })
  })
  return invalidated
}

test('같은 스페이스 이동 성공 뒤 최근·즐겨찾기·트리 키를 무효화한다', async () => {
  const invalidated = await moveAndCollectInvalidated()
  expect(invalidated).toEqual(
    expect.arrayContaining([
      ['wiki', 'tree', 7],
      ['wiki', 'recent'],
      ['wiki', 'starred'],
    ]),
  )
})

test('다른 스페이스 이동 성공 뒤에도 최근·즐겨찾기 키를 무효화한다', async () => {
  const invalidated = await moveAndCollectInvalidated(8)
  expect(invalidated).toEqual(
    expect.arrayContaining([
      ['wiki', 'tree', 7],
      ['wiki', 'tree', 8],
      ['wiki', 'recent'],
      ['wiki', 'starred'],
    ]),
  )
})
