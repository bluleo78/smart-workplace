// @vitest-environment jsdom
// 파일이 .tsx 인 이유: MSW 서버(setup.ts)는 vitest 의 dom 프로젝트(.tsx)에만 깔려 있고 node 프로젝트(.ts)에는 없다.
// prefetchIssueOnIntent (WP-2816) — 목록 행에 손이 닿는 시점(호버·포커스·터치 시작)에 상세·워크플로우를 미리 받는다.
// 요청 수는 MSW 핸들러 카운터로 센다(훅·api 를 목으로 끊지 않는다).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'

import { useIssueWorkflow } from '@/lib/workflow'
import { countIssueRequests } from '@/test/msw/issueRequestCounter'
import { server } from '@/test/msw/server'

import { createIssue, createIssueDetail } from '../../../e2e/factories/issue.factory'
import { issueWorkflowKeys } from './issueWorkflowKeys'
import { prefetchIssueOnIntent } from './prefetchIssueOnIntent'
import { useIssue } from './useIssue'
import { issueKeys } from './useIssues'

const view = { runId: 9, status: 'WAITING', revision: 1 }
const detail = createIssueDetail({ summary: createIssue({ id: 77, projectKey: 'WP', number: 1 }) })
const target = { projectKey: 'WP', number: 1, issueId: 77 }

function newClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } })
}

/** 상세·워크플로우 요청 수를 세는 핸들러를 건다. */
function countRequests(detailStatus = 200) {
  const counts = { detail: 0, workflow: 0 }
  server.use(
    http.get('/api/v1/projects/WP/issues/1', () => {
      counts.detail += 1
      return detailStatus === 200 ? HttpResponse.json(detail) : HttpResponse.json({}, { status: detailStatus })
    }),
    http.get('/api/v1/issues/77/workflow', () => {
      counts.workflow += 1
      return HttpResponse.json(view)
    }),
  )
  return counts
}

describe('prefetchIssueOnIntent', () => {
  it('prefetchIssueOnIntent_requestsDetailAndWorkflowOnceAndFillsCache', async () => {
    const counts = countRequests()
    const qc = newClient()
    prefetchIssueOnIntent(qc, target)
    await vi.waitFor(() => expect(qc.getQueryData(issueKeys.detail('WP', 1))).toEqual(detail))
    await vi.waitFor(() => expect(qc.getQueryData(issueWorkflowKeys.detail(77))).toEqual(view))
    expect(counts).toEqual({ detail: 1, workflow: 1 })
  })

  it('prefetchIssueOnIntent_workflowStartsWithoutWaitingForDetail', async () => {
    // 상세 응답이 영영 오지 않아도 워크플로우 요청은 나간다 — 상세→워크플로우 직렬 구간이 없다.
    let workflow = 0
    server.use(
      http.get('/api/v1/projects/WP/issues/1', () => new Promise<never>(() => {})),
      http.get('/api/v1/issues/77/workflow', () => {
        workflow += 1
        return HttpResponse.json(view)
      }),
    )
    const qc = newClient()
    prefetchIssueOnIntent(qc, target)
    await vi.waitFor(() => expect(workflow).toBe(1))
    await vi.waitFor(() => expect(qc.getQueryData(issueWorkflowKeys.detail(77))).toEqual(view))
    expect(qc.getQueryData(issueKeys.detail('WP', 1))).toBeUndefined()
  })

  it('prefetchIssueOnIntent_calledThreeTimes_requestsOnce', async () => {
    const counts = countRequests()
    const qc = newClient()
    prefetchIssueOnIntent(qc, target)
    prefetchIssueOnIntent(qc, target)
    prefetchIssueOnIntent(qc, target)
    await vi.waitFor(() => expect(qc.getQueryData(issueKeys.detail('WP', 1))).toBeDefined())
    await vi.waitFor(() => expect(qc.getQueryData(issueWorkflowKeys.detail(77))).toBeDefined())
    // 응답 뒤 한 틱 더 넘겨 늦게 나가는 요청이 있었다면 잡히게 한다.
    await new Promise((r) => setTimeout(r, 0))
    expect(counts).toEqual({ detail: 1, workflow: 1 })
  })

  it('prefetchIssueOnIntent_alreadyCached_sendsNoRequest', async () => {
    const counts = countRequests()
    const qc = newClient()
    // 1분 전에 받은 값 — 낡았어도 값이 있으면 다시 요청하지 않는다(신선도는 화면의 관찰자 몫).
    qc.setQueryData(issueKeys.detail('WP', 1), detail, { updatedAt: Date.now() - 60_000 })
    qc.setQueryData(issueWorkflowKeys.detail(77), view, { updatedAt: Date.now() - 60_000 })
    prefetchIssueOnIntent(qc, target)
    await new Promise((r) => setTimeout(r, 20))
    expect(counts).toEqual({ detail: 0, workflow: 0 })
  })

  it('prefetchIssueOnIntent_detailServerError_doesNotThrowAndLeavesNoErrorCache', async () => {
    const counts = countRequests(500)
    const qc = newClient()
    expect(() => prefetchIssueOnIntent(qc, target)).not.toThrow()
    await vi.waitFor(() => expect(counts.detail).toBe(1))
    // 실패 캐시는 관찰자가 없으면 지워진다 — 나중에 마운트한 페이지가 오류 상태로 시작하지 않게.
    await vi.waitFor(() =>
      expect(qc.getQueryCache().find({ queryKey: issueKeys.detail('WP', 1), exact: true })).toBeUndefined(),
    )
  })
})

// 미리 받기의 핵심 주장 — 받아 둔 캐시를 상세 화면이 그대로 쓰고, 마운트 때 다시 요청하지 않는다.
// 운영(main.tsx)·renderScreen 과 같은 staleTime(30초)에서만 성립하므로 같은 값으로 검증한다.
describe('prefetchIssueOnIntent → 상세 화면 소비자', () => {
  it('prefetchThenMountDetailConsumers_requestsStayDetail1Workflow1', async () => {
    const counts = countIssueRequests(detail, view)
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000, refetchOnWindowFocus: false } } })
    prefetchIssueOnIntent(qc, target)
    await vi.waitFor(() => expect(qc.getQueryData(issueKeys.detail('WP', 1))).toEqual(detail))
    await vi.waitFor(() => expect(qc.getQueryData(issueWorkflowKeys.detail(77))).toEqual(view))

    // 이슈 상세 화면(IssueDetailPage)이 마운트할 때 부르는 두 훅 — 상세는 워크플로우 미리 받기를 켠 채로.
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    const { result } = renderHook(
      () => ({ issue: useIssue('WP', 1, { prefetchWorkflow: true }), workflow: useIssueWorkflow(77) }),
      { wrapper },
    )
    // 캐시 값으로 첫 렌더부터 성공 상태 — 로딩을 거치지 않는다.
    expect(result.current.issue.data).toEqual(detail)
    expect(result.current.workflow.data).toEqual(view)
    // 응답 뒤 한 틱 더 넘겨 마운트가 늦게 내는 요청이 있었다면 잡히게 한다.
    await new Promise((r) => setTimeout(r, 50))
    expect(counts).toMatchObject({ detail: 1, workflow: 1 })
  })
})
