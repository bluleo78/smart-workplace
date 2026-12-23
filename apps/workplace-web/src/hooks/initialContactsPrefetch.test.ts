// @vitest-environment jsdom
// startInitialContactsPrefetch — 문서당 한 번, /contacts 에서만, 페이지와 같은 키, 관찰자 없이 실패하면 캐시를 지운다 (WP-3217).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import { createElement, type ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { contactsApi } from '../api/contacts'
import { writeContactSort } from '../lib/contactSortPrefs'
import { resetInitialContactsPrefetchForTest, startInitialContactsPrefetch } from './initialContactsPrefetch'
import { contactKeys } from './queries/contactKeys'
import { useContacts } from './queries/useContacts'

vi.mock('../api/contacts', () => ({ contactsApi: { list: vi.fn() } }))

const page = { items: [], nextCursor: null }
function newClient() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } })
}
const loc = (pathname: string, search = '') => ({ pathname, search })

beforeEach(() => {
  localStorage.clear()
  resetInitialContactsPrefetchForTest()
  vi.mocked(contactsApi.list).mockReset()
  vi.mocked(contactsApi.list).mockResolvedValue({ data: page } as never)
})

describe('startInitialContactsPrefetch', () => {
  it('requestsFirstPageWithDefaultFilters', async () => {
    const client = newClient()
    startInitialContactsPrefetch(client, loc('/contacts'))
    await waitFor(() => expect(client.getQueryData(contactKeys.list('', 'ALL', [], '', 'name', true))).toBeDefined())
    expect(contactsApi.list).toHaveBeenCalledTimes(1)
    expect(contactsApi.list).toHaveBeenCalledWith({
      search: undefined, type: 'ALL', favorite: undefined, organization: undefined, title: undefined,
      sort: undefined, matchProfile: true, cursor: undefined,
    })
  })

  it('requestsWithTrailingSlash', async () => {
    startInitialContactsPrefetch(newClient(), loc('/contacts/'))
    await waitFor(() => expect(contactsApi.list).toHaveBeenCalledTimes(1))
  })

  it('usesSameKeyAsPageForUrlFilters', async () => {
    const client = newClient()
    startInitialContactsPrefetch(client, loc('/contacts', '?type=MEMBER&q=김'))
    await waitFor(() => expect(client.getQueryData(contactKeys.list('김', 'MEMBER', [], '', 'name', true))).toBeDefined())
  })

  it('favoriteTypeBecomesFavoriteFlag', async () => {
    startInitialContactsPrefetch(newClient(), loc('/contacts', '?type=FAVORITE'))
    await waitFor(() => expect(contactsApi.list).toHaveBeenCalledTimes(1))
    expect(vi.mocked(contactsApi.list).mock.calls[0][0]).toMatchObject({ favorite: true, type: undefined })
  })

  it('skipsGroupViewAndConsumes', () => {
    const client = newClient()
    startInitialContactsPrefetch(client, loc('/contacts', '?group=3'))
    startInitialContactsPrefetch(client, loc('/contacts'))
    expect(contactsApi.list).not.toHaveBeenCalled()
  })

  it('requestsWhenGroupParamIsNotAGroupId', async () => {
    // ?group=abc 는 페이지(parseGroupId)도 그룹 보기로 보지 않고 통합 목록을 그린다 — 같은 판정으로 미리 요청한다
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    startInitialContactsPrefetch(client, loc('/contacts', '?group=abc'))
    await vi.waitFor(() => expect(contactsApi.list).toHaveBeenCalledTimes(1))
  })

  it('loginPathDoesNotConsume', async () => {
    const client = newClient()
    startInitialContactsPrefetch(client, loc('/login'))
    expect(contactsApi.list).not.toHaveBeenCalled()
    startInitialContactsPrefetch(client, loc('/contacts'))
    await waitFor(() => expect(contactsApi.list).toHaveBeenCalledTimes(1))
  })

  it.each(['/contacts/123', '/contactsx'])('ignores %s', (p) => {
    startInitialContactsPrefetch(newClient(), loc(p))
    expect(contactsApi.list).not.toHaveBeenCalled()
  })

  it('requestsOnlyOnce', async () => {
    const client = newClient()
    startInitialContactsPrefetch(client, loc('/contacts'))
    startInitialContactsPrefetch(client, loc('/contacts'))
    await waitFor(() => expect(client.getQueryData(contactKeys.list('', 'ALL', [], '', 'name', true))).toBeDefined())
    expect(contactsApi.list).toHaveBeenCalledTimes(1)
  })

  it('failureWithoutObserversLeavesNoCache', async () => {
    vi.mocked(contactsApi.list).mockRejectedValue(new Error('500'))
    const client = newClient()
    startInitialContactsPrefetch(client, loc('/contacts'))
    await waitFor(() => expect(contactsApi.list).toHaveBeenCalledTimes(1))
    await waitFor(() =>
      expect(client.getQueryCache().find({ queryKey: contactKeys.list('', 'ALL', [], '', 'name', true), exact: true })).toBeUndefined(),
    )
  })

  it('pageHookAfterPrefetchDoesNotRequestAgain', async () => {
    const client = newClient()
    startInitialContactsPrefetch(client, loc('/contacts'))
    const wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client }, children)
    const { result } = renderHook(() => useContacts('', 'ALL', [], '', { matchProfile: true }), { wrapper })
    await waitFor(() => expect(result.current.data).toBeDefined())
    expect(contactsApi.list).toHaveBeenCalledTimes(1)
  })

  // WP-3320: 외부 보기의 키는 사용자별 저장 정렬에 달려 있어, 주인을 모르면 보내지 않고 소비하지도 않는다.
  it('externalViewWithoutOwnerIsSkippedAndNotConsumed', async () => {
    const client = newClient()
    startInitialContactsPrefetch(client, loc('/contacts', '?type=EXTERNAL'))
    expect(contactsApi.list).not.toHaveBeenCalled()
    startInitialContactsPrefetch(client, loc('/contacts', '?type=EXTERNAL'), { userId: 1, tenantId: 5 })
    await waitFor(() => expect(contactsApi.list).toHaveBeenCalledTimes(1))
  })

  it('externalViewUsesSavedSortAndPageSharesTheRequest', async () => {
    writeContactSort(1, 5, 'organization')
    const client = newClient()
    startInitialContactsPrefetch(client, loc('/contacts', '?type=EXTERNAL&organization=a&organization=b'), { userId: 1, tenantId: 5 })
    const wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client }, children)
    const { result } = renderHook(
      () => useContacts('', 'EXTERNAL', ['a', 'b'], '', { sort: 'organization', matchProfile: true }),
      { wrapper },
    )
    await waitFor(() => expect(result.current.data).toBeDefined())
    expect(contactsApi.list).toHaveBeenCalledTimes(1)
    expect(vi.mocked(contactsApi.list).mock.calls[0][0]).toMatchObject({ sort: 'organization', organization: ['a', 'b'] })
  })
})
