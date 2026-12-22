// @vitest-environment jsdom
// startInitialProjectsPrefetch — 문서당 한 번, 정확히 /projects 일 때만, 대기 푸시가 있으면 보내지 않고, 관찰자 없이 실패하면 캐시를 지운다 (WP-3204).
import { QueryClient } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { resetInitialProjectsPrefetchForTest, startInitialProjectsPrefetch } from './initialProjectsPrefetch'

const listFetcher = vi.fn()
const pendingTarget = vi.fn()

// 페이지와 같은 키(['projects','list','all'])의 쿼리로 대신한다 — 조회 함수만 센다.
vi.mock('./queries/useProjects', () => ({
  allProjectsQuery: () => ({
    queryKey: ['projects', 'list', 'all'],
    queryFn: () => listFetcher(),
  }),
}))
vi.mock('@/lib/push/openTarget', () => ({
  peekPendingPushTarget: () => pendingTarget(),
}))

function newClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } })
}

beforeEach(() => {
  resetInitialProjectsPrefetchForTest()
  listFetcher.mockReset()
  pendingTarget.mockReset()
  pendingTarget.mockReturnValue(null)
})

describe('startInitialProjectsPrefetch', () => {
  it('requestsOnceOnProjectsPath', async () => {
    listFetcher.mockResolvedValue({ content: [] })
    const client = newClient()
    startInitialProjectsPrefetch(client, '/projects')
    startInitialProjectsPrefetch(client, '/projects')
    await vi.waitFor(() => expect(client.getQueryData(['projects', 'list', 'all'])).toEqual({ content: [] }))
    expect(listFetcher).toHaveBeenCalledTimes(1)
  })

  it('acceptsTrailingSlash', async () => {
    listFetcher.mockResolvedValue({ content: [] })
    startInitialProjectsPrefetch(newClient(), '/projects/')
    await vi.waitFor(() => expect(listFetcher).toHaveBeenCalledTimes(1))
  })

  it('noopOffTargetPathsAndDoesNotConsume', async () => {
    listFetcher.mockResolvedValue({ content: [] })
    const client = newClient()
    for (const p of ['/projects/WP', '/', '/login', '/projectsx']) startInitialProjectsPrefetch(client, p)
    expect(listFetcher).not.toHaveBeenCalled()
    // 대상이 아닌 주소는 소비하지 않으므로 이후 /projects 는 요청한다.
    startInitialProjectsPrefetch(client, '/projects')
    await vi.waitFor(() => expect(listFetcher).toHaveBeenCalledTimes(1))
  })

  it('skipsWhenPendingPushTargetAndDoesNotConsume', async () => {
    listFetcher.mockResolvedValue({ content: [] })
    const client = newClient()
    pendingTarget.mockReturnValue({ tenantId: 1, url: '/chat' })
    startInitialProjectsPrefetch(client, '/projects')
    expect(listFetcher).not.toHaveBeenCalled()
    pendingTarget.mockReturnValue(null)
    startInitialProjectsPrefetch(client, '/projects')
    await vi.waitFor(() => expect(listFetcher).toHaveBeenCalledTimes(1))
  })

  it('removesUnobservedErrorCache', async () => {
    listFetcher.mockRejectedValue(new Error('500'))
    const client = newClient()
    startInitialProjectsPrefetch(client, '/projects')
    await vi.waitFor(() => expect(listFetcher).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(client.getQueryState(['projects', 'list', 'all'])).toBeUndefined())
  })
})
