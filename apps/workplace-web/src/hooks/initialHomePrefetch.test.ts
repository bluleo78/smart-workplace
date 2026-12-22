// @vitest-environment jsdom
// startInitialHomePrefetch — 문서당 한 번, 주소가 정확히 / 일 때만, 관찰자 없이 실패하면 캐시를 지운다 (WP-3220).
import { QueryClient } from '@tanstack/react-query'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { resetInitialHomePrefetchForTest, startInitialHomePrefetch } from './useInitialHomePrefetch'

const layoutFetcher = vi.fn()
const notificationsFetcher = vi.fn()
const isMobile = vi.fn()

vi.mock('./queries/useDashboard', () => ({
  dashboardLayoutQuery: (device: string) => ({
    queryKey: ['layout-test', device],
    queryFn: () => layoutFetcher(device),
  }),
}))
vi.mock('./queries/useNotifications', () => ({
  notificationsListQuery: () => ({
    queryKey: ['notifications-test'],
    queryFn: () => notificationsFetcher(),
    initialPageParam: 0,
    getNextPageParam: () => undefined,
  }),
}))
vi.mock('@/lib/mobile/mediaQueryStore', () => ({
  mobileWidthStore: { getSnapshot: () => isMobile() },
}))

function newClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } })
}

beforeEach(() => {
  resetInitialHomePrefetchForTest()
  layoutFetcher.mockReset()
  notificationsFetcher.mockReset()
  isMobile.mockReset()
  isMobile.mockReturnValue(false)
  window.history.pushState({}, '', '/')
})

describe('startInitialHomePrefetch', () => {
  it('requestsLayoutAndNotificationsOnceOnHomePath', async () => {
    layoutFetcher.mockResolvedValue({ widgets: [] })
    notificationsFetcher.mockResolvedValue([])
    const client = newClient()
    startInitialHomePrefetch(client)
    startInitialHomePrefetch(client)
    await vi.waitFor(() => expect(client.getQueryData(['layout-test', 'desktop'])).toEqual({ widgets: [] }))
    await vi.waitFor(() => expect(notificationsFetcher).toHaveBeenCalledTimes(1))
    expect(layoutFetcher).toHaveBeenCalledTimes(1)
    expect(layoutFetcher).toHaveBeenCalledWith('desktop')
  })

  it('noopOffHomePath', () => {
    window.history.pushState({}, '', '/projects')
    startInitialHomePrefetch(newClient())
    expect(layoutFetcher).not.toHaveBeenCalled()
    expect(notificationsFetcher).not.toHaveBeenCalled()
  })

  it('laterCallOnHomePathStillFetchesOnce', async () => {
    layoutFetcher.mockResolvedValue({})
    notificationsFetcher.mockResolvedValue([])
    const client = newClient()
    window.history.pushState({}, '', '/login')
    startInitialHomePrefetch(client)
    expect(layoutFetcher).not.toHaveBeenCalled()
    window.history.pushState({}, '', '/')
    startInitialHomePrefetch(client)
    startInitialHomePrefetch(client)
    await vi.waitFor(() => expect(layoutFetcher).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(notificationsFetcher).toHaveBeenCalledTimes(1))
  })

  it('usesMobileLayoutKeyOnMobileWidth', async () => {
    isMobile.mockReturnValue(true)
    layoutFetcher.mockResolvedValue({})
    notificationsFetcher.mockResolvedValue([])
    startInitialHomePrefetch(newClient())
    await vi.waitFor(() => expect(layoutFetcher).toHaveBeenCalledWith('mobile'))
  })

  it('removesUnobservedErrorCache', async () => {
    layoutFetcher.mockRejectedValue(new Error('500'))
    notificationsFetcher.mockRejectedValue(new Error('500'))
    const client = newClient()
    startInitialHomePrefetch(client)
    await vi.waitFor(() => expect(layoutFetcher).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(notificationsFetcher).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(client.getQueryState(['layout-test', 'desktop'])).toBeUndefined())
    await vi.waitFor(() => expect(client.getQueryState(['notifications-test'])).toBeUndefined())
  })
})
