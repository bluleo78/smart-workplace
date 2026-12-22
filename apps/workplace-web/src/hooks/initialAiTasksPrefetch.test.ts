// @vitest-environment jsdom
// startInitialAiTasksPrefetch — 문서당 한 번, /me/ai-tasks(작업 보기)에서만, URL 필터와 같은 키로, 관찰자 없이 실패하면 캐시를 지운다 (WP-3218).
import { QueryClient } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { PENDING_PUSH_TARGET_KEY, savePendingPushTarget } from '@/lib/push/openTarget'
import { aiTaskParams } from '@/pages/me/aiTasks/aiTaskParams'

import { aiTasksKeys } from './queries/useAiTasks'
import { resetInitialAiTasksPrefetchForTest, startInitialAiTasksPrefetch } from './useInitialAiTasksPrefetch'

const listFetcher = vi.fn()
const countsFetcher = vi.fn()
vi.mock('@/api/aiTasks', () => ({
  fetchAiTasks: (...args: unknown[]) => listFetcher(...args),
  fetchAiTaskCounts: (...args: unknown[]) => countsFetcher(...args),
}))

function newClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } })
}

/** 목록·건수 요청이 하나도 나가지 않았다. */
function expectNoRequests() {
  expect(listFetcher).not.toHaveBeenCalled()
  expect(countsFetcher).not.toHaveBeenCalled()
}

/** 그 검색어의 필터 키로 목록·건수가 각 1회 채워졌다. */
async function expectPrefetched(client: QueryClient, search = '') {
  const p = aiTaskParams(new URLSearchParams(search))
  await vi.waitFor(() => expect(client.getQueryState(aiTasksKeys.list(p.list))?.status).toBe('success'))
  await vi.waitFor(() => expect(client.getQueryState(aiTasksKeys.counts(p.counts))?.status).toBe('success'))
  expect(listFetcher).toHaveBeenCalledTimes(1)
  expect(countsFetcher).toHaveBeenCalledTimes(1)
}

const at = (pathname: string, search = '') => ({ pathname, search })

beforeEach(() => {
  // node 프로젝트(.test.ts)에는 전역 reset(setup.ts)이 돌지 않아 직접 되돌린다.
  resetInitialAiTasksPrefetchForTest()
  sessionStorage.removeItem(PENDING_PUSH_TARGET_KEY)
  listFetcher.mockReset()
  countsFetcher.mockReset()
  listFetcher.mockResolvedValue({ items: [], nextCursor: null })
  countsFetcher.mockResolvedValue({})
})

describe('startInitialAiTasksPrefetch', () => {
  it('requestsListAndCountsOnceForAiTasksPath', async () => {
    const client = newClient()
    startInitialAiTasksPrefetch(client, at('/me/ai-tasks'))
    startInitialAiTasksPrefetch(client, at('/me/ai-tasks'))
    await expectPrefetched(client)
  })

  it('usesUrlFilters', async () => {
    const client = newClient()
    startInitialAiTasksPrefetch(client, at('/me/ai-tasks', '?state=BLOCKED&scope=all'))
    await expectPrefetched(client, 'state=BLOCKED&scope=all')
  })

  it('skipsAgentsView', () => {
    startInitialAiTasksPrefetch(newClient(), at('/me/ai-tasks', '?view=agents'))
    expectNoRequests()
  })

  it.each(['/me', '/me/ai-tasks/x', '/login'])('noopOffPath %s', (path) => {
    startInitialAiTasksPrefetch(newClient(), at(path))
    expectNoRequests()
  })

  it('laterCallOnPathStillFetchesOnce', async () => {
    const client = newClient()
    startInitialAiTasksPrefetch(client, at('/login'))
    expectNoRequests()
    startInitialAiTasksPrefetch(client, at('/me/ai-tasks'))
    startInitialAiTasksPrefetch(client, at('/me/ai-tasks'))
    await vi.waitFor(() => expect(listFetcher).toHaveBeenCalledTimes(1))
  })

  it('removesUnobservedErrorCache', async () => {
    listFetcher.mockRejectedValue(new Error('500'))
    countsFetcher.mockRejectedValue(new Error('500'))
    const client = newClient()
    startInitialAiTasksPrefetch(client, at('/me/ai-tasks'))
    const p = aiTaskParams(new URLSearchParams(''))
    await vi.waitFor(() => expect(listFetcher).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(client.getQueryState(aiTasksKeys.list(p.list))).toBeUndefined())
    await vi.waitFor(() => expect(client.getQueryState(aiTasksKeys.counts(p.counts))).toBeUndefined())
  })

  // WP-3218: 알림 탭 로그인 — 대기 푸시 목적지가 있으면 목적지를 따른다(main 의 initialHomePrefetch·useInitialIssuePrefetch 와 같은 규칙).
  it('skipsWhenPushTargetPending', () => {
    savePendingPushTarget({ tenantId: null, url: '/projects' })
    startInitialAiTasksPrefetch(newClient(), at('/me/ai-tasks'), 5)
    expectNoRequests()
  })

  it('skipsWhenPushTargetNeedsTenantSwitch', () => {
    savePendingPushTarget({ tenantId: 9, url: '/me/ai-tasks?state=BLOCKED' })
    startInitialAiTasksPrefetch(newClient(), at('/'), 5)
    expectNoRequests()
  })

  it('prefetchesPushTargetWhenItIsAiTasks', async () => {
    savePendingPushTarget({ tenantId: 5, url: '/me/ai-tasks?state=BLOCKED' })
    const client = newClient()
    startInitialAiTasksPrefetch(client, at('/'), 5)
    await expectPrefetched(client, 'state=BLOCKED')
  })
})
