// @vitest-environment jsdom
// 파일이 .tsx 인 이유: MSW 서버(setup.ts)는 vitest 의 dom 프로젝트(.tsx)에만 깔려 있고 node 프로젝트(.ts)에는 없다.
// prefetchIssueWorkflow / issueDetailQuery(qc) (WP-2806) — 이슈 상세 응답 직후 워크플로우 조회를 미리 받아
// 「내 차례」 배너가 상세와 같은 첫 커밋에 들어가게 한다. 요청 수는 MSW 핸들러 카운터로 센다(훅·api 를 목으로 끊지 않는다).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'

import { server } from '@/test/msw/server'

import { createIssue, createIssueDetail } from '../../../e2e/factories/issue.factory'
import { issueWorkflowKeys } from './issueWorkflowKeys'
import { prefetchIssueWorkflow } from './prefetchIssueWorkflow'
import { issueDetailQuery, useIssue } from './useIssue'
import { issueKeys } from './useIssues'

/** 서버 실행 응답의 최소 모양 — 캐시에 들어갔는지만 본다. */
const view = { runId: 9, status: 'WAITING', revision: 1 }

function issueDetailKey() {
  return issueKeys.detail('WP', 1)
}

function newClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } })
}

/** 이슈 id 별 워크플로우 요청 수를 세는 핸들러를 건다. */
function countWorkflowRequests(status = 200) {
  const counts: Record<string, number> = {}
  server.use(
    http.get('/api/v1/issues/:id/workflow', ({ params }) => {
      const id = String(params.id)
      counts[id] = (counts[id] ?? 0) + 1
      return status === 200 ? HttpResponse.json(view) : HttpResponse.json({}, { status })
    }),
  )
  return counts
}

describe('prefetchIssueWorkflow', () => {
  it('prefetchIssueWorkflow_fetchesOnceAndFillsCache', async () => {
    const counts = countWorkflowRequests()
    const qc = newClient()
    await prefetchIssueWorkflow(qc, 5)
    expect(counts['5']).toBe(1)
    expect(qc.getQueryData([...issueWorkflowKeys.all, 5])).toEqual(view)
  })

  it('prefetchIssueWorkflow_calledTwice_requestsOnce', async () => {
    const counts = countWorkflowRequests()
    const qc = newClient()
    await prefetchIssueWorkflow(qc, 5)
    await prefetchIssueWorkflow(qc, 5)
    expect(counts['5']).toBe(1)
  })

  it('prefetchIssueWorkflow_alreadyCached_sendsNoRequest', async () => {
    const counts = countWorkflowRequests()
    const qc = newClient()
    // 1분 전에 받은 값 — 낡았어도 값이 있으면 다시 요청하지 않는다(신선도는 화면의 관찰자 몫).
    qc.setQueryData([...issueWorkflowKeys.all, 5], view, { updatedAt: Date.now() - 60_000 })
    await prefetchIssueWorkflow(qc, 5)
    expect(counts['5']).toBeUndefined()
  })

  it('prefetchIssueWorkflow_serverError_swallowsAndLeavesCacheEmpty', async () => {
    const counts = countWorkflowRequests(500)
    const qc = newClient()
    await expect(prefetchIssueWorkflow(qc, 5)).resolves.toBeUndefined()
    expect(counts['5']).toBe(1)
    expect(qc.getQueryData([...issueWorkflowKeys.all, 5])).toBeUndefined()
  })
})

describe('issueDetailQuery(qc)', () => {
  const detail = createIssueDetail({ summary: createIssue({ id: 77, projectKey: 'WP', number: 1 }) })

  it('issueDetailQuery_withQueryClient_prefetchesWorkflowAfterDetail', async () => {
    const counts = countWorkflowRequests()
    server.use(http.get('/api/v1/projects/WP/issues/1', () => HttpResponse.json(detail)))
    const qc = newClient()
    await qc.fetchQuery(issueDetailQuery('WP', 1, qc))
    await vi.waitFor(() => expect(qc.getQueryData([...issueWorkflowKeys.all, 77])).toEqual(view))
    expect(counts['77']).toBe(1)
  })

  it('issueDetailQuery_withoutQueryClient_doesNotPrefetchWorkflow', async () => {
    const counts = countWorkflowRequests()
    server.use(http.get('/api/v1/projects/WP/issues/1', () => HttpResponse.json(detail)))
    const qc = newClient()
    await qc.fetchQuery(issueDetailQuery('WP', 1))
    // 「요청이 안 나감」은 기다릴 조건이 없다 — 한 틱 넘겨 나갈 요청이 있었다면 잡히게 한다.
    await vi.waitFor(() => expect(qc.getQueryData(issueDetailKey())).toBeDefined())
    await new Promise((r) => setTimeout(r, 0))
    expect(counts['77']).toBeUndefined()
  })

  it('issueDetailQuery_withQueryClient_doesNotWaitForWorkflowResponse', async () => {
    // 워크플로우 응답이 영영 오지 않아도 상세는 곧바로 끝나야 한다 — 미리 받기를 기다리지 않는다.
    server.use(
      http.get('/api/v1/issues/:id/workflow', () => new Promise<never>(() => {})),
      http.get('/api/v1/projects/WP/issues/1', () => HttpResponse.json(detail)),
    )
    const qc = newClient()
    const result = await Promise.race([
      qc.fetchQuery(issueDetailQuery('WP', 1, qc)),
      new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), 2000)),
    ])
    expect(result).not.toBe('timeout')
    expect(result).toEqual(detail)
  })

  it('issueDetailQuery_withQueryClient_workflowServerError_detailStillResolves', async () => {
    const counts = countWorkflowRequests(500)
    server.use(http.get('/api/v1/projects/WP/issues/1', () => HttpResponse.json(detail)))
    const qc = newClient()
    await expect(qc.fetchQuery(issueDetailQuery('WP', 1, qc))).resolves.toEqual(detail)
    await vi.waitFor(() => expect(counts['77']).toBe(1))
    expect(qc.getQueryData([...issueWorkflowKeys.all, 77])).toBeUndefined()
  })
})

describe('useIssue prefetchWorkflow 옵션', () => {
  const detail = createIssueDetail({ summary: createIssue({ id: 77, projectKey: 'WP', number: 1 }) })

  function wrapperFor(qc: QueryClient) {
    return ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  }

  it('useIssue_withoutOption_doesNotRequestWorkflow', async () => {
    const counts = countWorkflowRequests()
    server.use(http.get('/api/v1/projects/WP/issues/1', () => HttpResponse.json(detail)))
    const qc = newClient()
    const { result } = renderHook(() => useIssue('WP', 1), { wrapper: wrapperFor(qc) })
    await vi.waitFor(() => expect(result.current.data).toBeDefined())
    await new Promise((r) => setTimeout(r, 0))
    expect(counts['77']).toBeUndefined()
  })

  it('useIssue_withPrefetchWorkflow_requestsWorkflowOnce', async () => {
    const counts = countWorkflowRequests()
    server.use(http.get('/api/v1/projects/WP/issues/1', () => HttpResponse.json(detail)))
    const qc = newClient()
    const { result } = renderHook(() => useIssue('WP', 1, { prefetchWorkflow: true }), { wrapper: wrapperFor(qc) })
    await vi.waitFor(() => expect(result.current.data).toBeDefined())
    await vi.waitFor(() => expect(counts['77']).toBe(1))
    // 상세를 다시 받아도 캐시에 값이 있으면 워크플로우를 또 요청하지 않는다.
    await qc.refetchQueries({ queryKey: issueKeys.detail('WP', 1) })
    await new Promise((r) => setTimeout(r, 0))
    expect(counts['77']).toBe(1)
  })
})
