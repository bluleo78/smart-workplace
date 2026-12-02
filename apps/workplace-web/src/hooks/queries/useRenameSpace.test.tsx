// useRenameSpace(WP-2271 리뷰 후속) — 이름을 바꾼 뒤 스페이스 이름을 싣는 목록(공유 중 목록·백링크 포함)을 무효화하는지 본다.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import type { ReactNode } from 'react'
import { expect, test } from 'vitest'

import { server } from '@/test/msw/server'

import { useRenameSpace } from './useWikiMutations'

test('이름 바꾸기 성공 뒤 공유 중 목록·백링크 키도 무효화한다', async () => {
  server.use(http.patch('/api/v1/wiki/spaces/7', () => HttpResponse.json({ id: 7, name: '새 이름' })))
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
  const { result } = renderHook(() => useRenameSpace(), { wrapper })
  await act(async () => {
    await result.current.mutateAsync({ spaceId: 7, name: '새 이름' })
  })
  await waitFor(() => expect(result.current.isSuccess).toBe(true))
  expect(invalidated).toEqual(
    expect.arrayContaining([
      ['wiki', 'spaces'],
      ['wiki', 'starred'],
      ['wiki', 'recent'],
      ['wiki', 'sharedPages', 7],
      ['wiki', 'myShares'],
      ['wiki', 'allShares'],
      ['wiki', 'backlinks'],
    ]),
  )
})
