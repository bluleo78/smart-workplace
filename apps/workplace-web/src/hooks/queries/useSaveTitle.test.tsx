// useSaveTitle — 내가 제목을 바꾸면 「최근」·「즐겨찾기」도 다시 받는다(WP-2687 리뷰).
// 내 캐시(상세·트리)는 이미 새 제목이라 SSE 메아리로는 제목 변경을 판정하지 못한다 — 상위 페이지 이름을 바꾸면 하위 행의 경로가 낡은 채 남았다.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, test, vi } from 'vitest'

import { wikiApi } from '../../api/wiki'
import { useSaveTitle } from './useWikiMutations'
import { wikiKeys } from './wikiKeys'

describe('useSaveTitle — 최근·즐겨찾기 갱신', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  test('제목 저장에 성공하면 최근·즐겨찾기 목록을 무효화한다', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    client.setQueryData(wikiKeys.recent(), { pages: [], pageParams: [] })
    client.setQueryData(wikiKeys.starred(), { pages: [], pageParams: [] })
    vi.spyOn(wikiApi, 'savePageTitle').mockResolvedValue({ data: { id: 3, title: '새 부모' } } as never)
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    )
    const { result } = renderHook(() => useSaveTitle(1), { wrapper })
    await act(async () => {
      await result.current.mutateAsync({ pageId: 3, title: '새 부모' })
    })
    expect(client.getQueryState(wikiKeys.recent())?.isInvalidated).toBe(true)
    expect(client.getQueryState(wikiKeys.starred())?.isInvalidated).toBe(true)
    client.clear()
  })
})
