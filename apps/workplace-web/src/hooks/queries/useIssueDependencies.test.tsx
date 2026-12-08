// 차단(의존성) 훅 — 다른 프로젝트 이슈를 상대로 할 때(WP-2509): 요청에 otherProjectKey 가 실리는 조건과 상대 프로젝트 캐시 무효화를 본다.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import type { ReactNode } from 'react'
import { expect, test } from 'vitest'

import { server } from '@/test/msw/server'

import { useAddIssueDependency, useRemoveIssueDependency } from './useIssueDependencies'
import { issueKeys } from './useIssues'

/** 훅을 띄우고 무효화된 queryKey 를 모은다. */
function setup() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  const invalidated: unknown[][] = []
  const original = qc.invalidateQueries.bind(qc)
  qc.invalidateQueries = ((f: { queryKey?: unknown[] }) => {
    if (f?.queryKey) invalidated.push(f.queryKey)
    return original(f as never)
  }) as typeof qc.invalidateQueries
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  return { wrapper, invalidated }
}

test('다른 프로젝트 이슈를 차단으로 걸면 body 에 otherProjectKey 가 실린다', async () => {
  let body: Record<string, unknown> | null = null
  server.use(
    http.post('/api/v1/projects/WP/issues/1/dependencies', async ({ request }) => {
      body = (await request.json()) as Record<string, unknown>
      return HttpResponse.json({})
    }),
  )
  const { wrapper } = setup()
  const { result } = renderHook(() => useAddIssueDependency('WP', 1), { wrapper })
  await act(() => result.current.mutateAsync({ otherNumber: 7, direction: 'blocks', otherProjectKey: 'OTH' }))
  expect(body).toEqual({ otherNumber: 7, direction: 'blocks', otherProjectKey: 'OTH' })
})

test('같은 프로젝트면 otherProjectKey 를 보내지 않는다', async () => {
  let body: Record<string, unknown> | null = null
  server.use(
    http.post('/api/v1/projects/WP/issues/1/dependencies', async ({ request }) => {
      body = (await request.json()) as Record<string, unknown>
      return HttpResponse.json({})
    }),
  )
  const { wrapper } = setup()
  const { result } = renderHook(() => useAddIssueDependency('WP', 1), { wrapper })
  await act(() => result.current.mutateAsync({ otherNumber: 7, direction: 'blocks' }))
  expect(body).toEqual({ otherNumber: 7, direction: 'blocks' })
  expect(body).not.toHaveProperty('otherProjectKey')
})

test('다른 프로젝트 이슈 차단을 지우면 쿼리에 otherProjectKey 가 실리고 상대 프로젝트 상세 캐시가 무효화된다', async () => {
  let url: URL | null = null
  server.use(
    http.delete('/api/v1/projects/WP/issues/1/dependencies', ({ request }) => {
      url = new URL(request.url)
      return new HttpResponse(null, { status: 204 })
    }),
  )
  const { wrapper, invalidated } = setup()
  const { result } = renderHook(() => useRemoveIssueDependency('WP', 1), { wrapper })
  await act(() => result.current.mutateAsync({ otherNumber: 7, direction: 'blockedBy', otherProjectKey: 'OTH' }))
  expect(url!.searchParams.get('otherProjectKey')).toBe('OTH')
  await waitFor(() => expect(invalidated).toContainEqual(issueKeys.detail('OTH', 7)))
  expect(invalidated).toContainEqual(issueKeys.detail('WP', 1))
  expect(invalidated).toContainEqual(issueKeys.search('OTH'))
  expect(invalidated).toContainEqual(['issue-dependencies', 'OTH'])
})

test('같은 프로젝트 삭제는 쿼리에 otherProjectKey 가 없다', async () => {
  let url: URL | null = null
  server.use(
    http.delete('/api/v1/projects/WP/issues/1/dependencies', ({ request }) => {
      url = new URL(request.url)
      return new HttpResponse(null, { status: 204 })
    }),
  )
  const { wrapper, invalidated } = setup()
  const { result } = renderHook(() => useRemoveIssueDependency('WP', 1), { wrapper })
  await act(() => result.current.mutateAsync({ otherNumber: 7, direction: 'blocks' }))
  expect(url!.searchParams.has('otherProjectKey')).toBe(false)
  expect(invalidated).toContainEqual(issueKeys.detail('WP', 7))
})
