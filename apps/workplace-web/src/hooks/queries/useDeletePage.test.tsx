// useDeletePage(WP-3636) — 상위 노트를 지운 뒤에도 하위 문서를 보고 있을 수 있어, 하위 상세까지 다시 받게 하는지 본다.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import type { ReactNode } from 'react'
import { expect, test } from 'vitest'

import { server } from '@/test/msw/server'

import { useDeletePage } from './useWikiMutations'
import { wikiKeys } from './wikiKeys'

test('지운 노트의 하위 상세를 낡음 처리하고, 하위가 아닌 노트는 그대로 둔다', async () => {
  server.use(http.delete('/api/v1/wiki/pages/7', () => new HttpResponse(null, { status: 204 })))
  const queryClient = new QueryClient()
  queryClient.setQueryData(wikiKeys.tree(1), [
    { id: 7, parentId: null },
    { id: 8, parentId: 7 },
    { id: 9, parentId: 8 },
    { id: 10, parentId: null },
  ])
  for (const id of [8, 9, 10]) queryClient.setQueryData(wikiKeys.page(id), { id, spaceId: 1 })
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  const { result } = renderHook(() => useDeletePage(1), { wrapper })
  await act(async () => {
    await result.current.mutateAsync(7)
  })
  const stale = (id: number) => queryClient.getQueryState(wikiKeys.page(id))?.isInvalidated
  expect([8, 9].map(stale)).toEqual([true, true])
  expect(stale(10)).toBe(false)
})
