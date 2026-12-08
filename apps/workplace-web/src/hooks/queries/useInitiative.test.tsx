// useInitiative(WP-2511) — 이니셔티브 요약·미완료 이슈(커서)·에픽 담기/빼기 요청을 네트워크 계층(MSW)에서 본다.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import type { ReactNode } from 'react'
import { expect, test } from 'vitest'

import { server } from '@/test/msw/server'

import { useInitiativeOpenIssues, useInitiativeSummary, useSetEpicInitiative } from './useInitiative'

function makeWrapper() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return ({ children }: { children: ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
}

const summary = {
  epicCount: 1, hiddenEpicCount: 0, childTotal: 4, childDone: 1, openCount: 3,
  startDate: '2026-11-03', dueDate: null, epics: [],
}

function issue(n: number) {
  return { key: `SYN-${n}`, projectKey: 'SYN', number: n, title: `t${n}`, status: 'TODO', statusName: '할 일', statusColor: '#000', epicKey: 'SYN-3' }
}

test('summary 가 GET 경로로 응답을 그대로 돌려준다', async () => {
  server.use(http.get('/api/v1/projects/PLN/issues/1/initiative-summary', () => HttpResponse.json(summary)))
  const { result } = renderHook(() => useInitiativeSummary('PLN', 1, true), { wrapper: makeWrapper() })
  await waitFor(() => expect(result.current.isSuccess).toBe(true))
  expect(result.current.data).toEqual(summary)
})

test('enabled 가 false 면 요청하지 않는다', async () => {
  let called = false
  server.use(http.get('/api/v1/projects/PLN/issues/1/initiative-summary', () => { called = true; return HttpResponse.json(summary) }))
  const { result } = renderHook(() => useInitiativeSummary('PLN', 1, false), { wrapper: makeWrapper() })
  expect(result.current.fetchStatus).toBe('idle')
  expect(called).toBe(false)
})

test('openIssues 는 nextCursor 로 다음 페이지를 cursor=c1&size=100 으로 받는다', async () => {
  const urls: URL[] = []
  server.use(
    http.get('/api/v1/projects/PLN/issues/1/initiative-open-issues', ({ request }) => {
      const url = new URL(request.url)
      urls.push(url)
      return HttpResponse.json(
        url.searchParams.get('cursor') === 'c1'
          ? { items: [issue(2)], nextCursor: null }
          : { items: [issue(1)], nextCursor: 'c1' },
      )
    }),
  )
  const { result } = renderHook(() => useInitiativeOpenIssues('PLN', 1, true), { wrapper: makeWrapper() })
  await waitFor(() => expect(result.current.isSuccess).toBe(true))
  expect(urls[0].searchParams.has('cursor')).toBe(false)
  expect(urls[0].searchParams.get('size')).toBe('100')
  expect(result.current.hasNextPage).toBe(true)
  await act(async () => { await result.current.fetchNextPage() })
  expect(urls[1].searchParams.get('cursor')).toBe('c1')
  expect(urls[1].searchParams.get('size')).toBe('100')
  await waitFor(() => expect(result.current.data?.pages).toHaveLength(2))
  expect(result.current.data?.pages.flatMap((p) => p.items).map((i) => i.number)).toEqual([1, 2])
  expect(result.current.hasNextPage).toBe(false)
})

function patchRecorder(bodies: { path: string; body: unknown }[]) {
  server.use(
    http.patch('/api/v1/projects/:pk/issues/:n/parent', async ({ request, params }) => {
      bodies.push({ path: `/projects/${String(params.pk)}/issues/${String(params.n)}/parent`, body: await request.json() })
      return HttpResponse.json({})
    }),
  )
}

test('다른 프로젝트 에픽을 담으면 parentKey 로 보낸다', async () => {
  const calls: { path: string; body: unknown }[] = []
  patchRecorder(calls)
  const { result } = renderHook(() => useSetEpicInitiative('PLN', 1), { wrapper: makeWrapper() })
  await act(async () => { await result.current.mutateAsync({ epic: { projectKey: 'SYN', number: 3 }, attach: true }) })
  expect(calls).toEqual([{ path: '/projects/SYN/issues/3/parent', body: { parentKey: 'PLN-1' } }])
})

test('같은 프로젝트 에픽을 담으면 parentNumber, 빼면 parentNumber:null', async () => {
  const calls: { path: string; body: unknown }[] = []
  patchRecorder(calls)
  const { result } = renderHook(() => useSetEpicInitiative('PLN', 1), { wrapper: makeWrapper() })
  await act(async () => { await result.current.mutateAsync({ epic: { projectKey: 'PLN', number: 5 }, attach: true }) })
  await act(async () => { await result.current.mutateAsync({ epic: { projectKey: 'SYN', number: 3 }, attach: false }) })
  expect(calls).toEqual([
    { path: '/projects/PLN/issues/5/parent', body: { parentNumber: 1 } },
    { path: '/projects/SYN/issues/3/parent', body: { parentNumber: null } },
  ])
})

test('에픽을 담으면 모든 이니셔티브의 요약·미완료 목록을 다시 읽는다(옛 이니셔티브 포함)', async () => {
  patchRecorder([])
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  // 다른 프로젝트의 옛 이니셔티브 캐시.
  queryClient.setQueryData(['issues', 'search', 'OLD', 'initiative-summary', 9], summary)
  queryClient.setQueryData(['issues', 'search', 'OLD', 'initiative-open', 9], { pages: [], pageParams: [] })
  const { result } = renderHook(() => useSetEpicInitiative('PLN', 1), { wrapper })
  await act(async () => { await result.current.mutateAsync({ epic: { projectKey: 'SYN', number: 3 }, attach: true }) })
  expect(queryClient.getQueryState(['issues', 'search', 'OLD', 'initiative-summary', 9])?.isInvalidated).toBe(true)
  expect(queryClient.getQueryState(['issues', 'search', 'OLD', 'initiative-open', 9])?.isInvalidated).toBe(true)
})
