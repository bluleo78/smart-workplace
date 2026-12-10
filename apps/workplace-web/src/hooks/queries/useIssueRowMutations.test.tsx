// 행 메뉴 담당 낙관적 갱신(WP-2642 반려 후속) — 메뉴 스냅샷으로 캐시를 덮지 않고 캐시의 지금 담당에 add/remove 만 적용한다.
import { type InfiniteData, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import type { ReactNode } from 'react'
import { describe, expect, it } from 'vitest'

import { server } from '../../test/msw/server'
import type { IssueSearchResponse } from '../../types/issue'
import type { UserSummary } from '../../types/user'
import { useSetIssueAssignees } from './useIssueRowMutations'

const u = (id: number, name: string): UserSummary => ({ id, username: name, name, kind: 'HUMAN' }) as UserSummary

describe('useSetIssueAssignees onMutate', () => {
  it('메뉴를 연 뒤 다른 세션이 넣은 담당을 낙관적 갱신에서도 유지한다', async () => {
    // 서버 응답을 붙잡아 요청이 진행 중인 동안의 캐시를 본다.
    let release: () => void = () => {}
    const gate = new Promise<void>((r) => (release = r))
    server.use(http.patch('/api/v1/projects/WP/issues/7/assignees', async () => { await gate; return HttpResponse.json([]) }))
    const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } })
    const key = ['issues', 'search', 'WP', {}]
    // 캐시엔 메뉴를 연 시점(1)에 더해 다른 세션이 넣은 2 가 있다.
    qc.setQueryData<InfiniteData<IssueSearchResponse>>(key, {
      pageParams: [undefined],
      pages: [{ items: [{ number: 7, assignees: [u(1, 'a'), u(2, 'b')] }] } as unknown as IssueSearchResponse],
    })
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    const { result } = renderHook(() => useSetIssueAssignees('WP'), { wrapper })

    // 나는 3 을 더하고 1 을 뺀다 — 2 는 건드리지 않았다.
    act(() => { result.current.mutate({ number: 7, addUsers: [u(3, 'c')], add: [3], remove: [1] }) })

    await waitFor(() => {
      const items = qc.getQueryData<InfiniteData<IssueSearchResponse>>(key)!.pages[0].items
      expect(items[0].assignees.map((a) => a.id)).toEqual([2, 3])
    })
    release()
  })
})
