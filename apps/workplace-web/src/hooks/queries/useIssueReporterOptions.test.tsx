// 보고자 후보 훅(WP-2493) — 검색어는 300ms 디바운스 뒤에 서버로 가고(size 20), 선택값 이름은 ids(정렬·쉼표)로 조회하며 선택값이 없으면 조회하지 않는다.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { server } from '@/test/msw/server'

import { issueReporterKeys, useIssueReporterNames, useIssueReporterOptions } from './useIssueReporterOptions'
import { useCreateIssue, useDeleteIssue } from './useIssues'

const sent: URLSearchParams[] = []

function wrapper(client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  return ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
}

beforeEach(() => {
  sent.length = 0
  server.use(
    http.get('/api/v1/projects/P1/issues/reporters', ({ request }) => {
      sent.push(new URL(request.url).searchParams)
      return HttpResponse.json([{ userId: 1, username: 'kim', name: '김', kind: 'HUMAN' }])
    }),
  )
  // 디바운스 타이머만 가짜로 — 네트워크·마이크로태스크는 그대로 둔다.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
})
afterEach(() => vi.useRealTimers())

describe('useIssueReporterOptions', () => {
  it('검색어를 바꿔도 300ms 전에는 요청이 없고, 지난 뒤 search 와 size=50(서버 상한)으로 나간다', async () => {
    const { result, rerender } = renderHook(({ q }) => useIssueReporterOptions('P1', q), { wrapper: wrapper(), initialProps: { q: '' } })
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0].get('search')).toBeNull()
    expect(sent[0].get('size')).toBe('50')

    rerender({ q: '김' })
    await act(async () => { vi.advanceTimersByTime(299) })
    expect(sent).toHaveLength(1)
    expect(result.current.pending).toBe(true)

    await act(async () => { vi.advanceTimersByTime(1) })
    await vi.waitFor(() => expect(sent).toHaveLength(2))
    expect(sent[1].get('search')).toBe('김')
    expect(sent[1].get('size')).toBe('50')
    await vi.waitFor(() => expect(result.current.pending).toBe(false))
  })

  it('enabled=false 면 조회하지 않는다', async () => {
    renderHook(() => useIssueReporterOptions('P1', '', false), { wrapper: wrapper() })
    await act(async () => { vi.advanceTimersByTime(1000) })
    expect(sent).toHaveLength(0)
  })
})

describe('프로젝트가 바뀌면 이전 프로젝트의 후보를 남기지 않는다', () => {
  it('options — 같은 프로젝트의 검색어 변경은 이전 결과를 유지하지만 프로젝트 변경은 비운다', async () => {
    server.use(
      http.get('/api/v1/projects/P2/issues/reporters', () =>
        new Promise<Response>(() => {}),
      ),
    )
    const { result, rerender } = renderHook(({ key }) => useIssueReporterOptions(key, ''), { wrapper: wrapper(), initialProps: { key: 'P1' } })
    await vi.waitFor(() => expect(result.current.data).toHaveLength(1))
    rerender({ key: 'P2' })
    expect(result.current.data).toBeUndefined()
  })

  it('names — 프로젝트가 바뀌면 이전 이름 조회 결과를 비운다', async () => {
    server.use(http.get('/api/v1/projects/P2/issues/reporters', () => new Promise<Response>(() => {})))
    const { result, rerender } = renderHook(({ key }) => useIssueReporterNames(key, [1]), { wrapper: wrapper(), initialProps: { key: 'P1' } })
    await vi.waitFor(() => expect(result.current.data).toHaveLength(1))
    rerender({ key: 'P2' })
    expect(result.current.data).toBeUndefined()
  })
})

describe('pending 은 입력을 따라잡는 중일 때만 — 배경 재조회는 아니다', () => {
  it('데이터가 캐시에 있는 채 다시 받아도 pending 이 켜지지 않는다', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const { result } = renderHook(() => useIssueReporterOptions('P1', ''), { wrapper: wrapper(client) })
    await vi.waitFor(() => expect(result.current.data).toHaveLength(1))
    await vi.waitFor(() => expect(result.current.pending).toBe(false))
    // 재조회 응답을 붙들어 두고, 그동안(요청 중) pending 이 꺼져 있는지 본다.
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    server.use(
      http.get('/api/v1/projects/P1/issues/reporters', async () => {
        await gate
        return HttpResponse.json([{ userId: 1, username: 'kim', name: '김', kind: 'HUMAN' }])
      }),
    )
    let refetch!: Promise<void>
    act(() => { refetch = client.invalidateQueries({ queryKey: issueReporterKeys.all('P1') }) })
    await vi.waitFor(() => expect(client.isFetching()).toBe(1))
    expect(result.current.pending).toBe(false)
    release()
    await act(async () => { await refetch })
  })
})

describe('useIssueReporterNames', () => {
  it('ids 를 정렬·중복 제거해 쉼표로 잇고 size 는 id 개수로 보낸다', async () => {
    const { result } = renderHook(() => useIssueReporterNames('P1', [9, 3, 9, 5]), { wrapper: wrapper() })
    await vi.waitFor(() => expect(result.current.data).toHaveLength(1))
    expect(sent).toHaveLength(1)
    expect(sent[0].get('ids')).toBe('3,5,9')
    expect(sent[0].get('size')).toBe('3')
    expect(sent[0].get('search')).toBeNull()
  })

  it('ids 가 비어 있으면 조회하지 않는다', async () => {
    renderHook(() => useIssueReporterNames('P1', []), { wrapper: wrapper() })
    await act(async () => { vi.advanceTimersByTime(1000) })
    expect(sent).toHaveLength(0)
  })
})

describe('이슈를 만들거나 지우면 보고자 후보를 다시 받는다', () => {
  it('생성·삭제 성공 시 그 프로젝트의 보고자 조회가 무효화된다', async () => {
    server.use(
      http.post('/api/v1/projects/P1/issues', () => HttpResponse.json({ number: 1, parent: null })),
      http.delete('/api/v1/projects/P1/issues/1', () => new HttpResponse(null, { status: 204 })),
    )
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const spy = vi.spyOn(client, 'invalidateQueries')
    const create = renderHook(() => useCreateIssue('P1'), { wrapper: wrapper(client) })
    await act(async () => { await create.result.current.mutateAsync({ title: 't' } as never) })
    expect(spy).toHaveBeenCalledWith({ queryKey: issueReporterKeys.all('P1') })
    spy.mockClear()
    const del = renderHook(() => useDeleteIssue('P1', 1), { wrapper: wrapper(client) })
    await act(async () => { await del.result.current.mutateAsync() })
    expect(spy).toHaveBeenCalledWith({ queryKey: issueReporterKeys.all('P1') })
  })
})
