// @vitest-environment jsdom
// WP-3280 깊이 내린 메일 목록을 떠나면 캐시를 앞 3페이지만 남긴다 — 돌아올 때 20번이 아니라 3번만 다시 받는다.
// 훅을 vi.mock 으로 끊지 않고 MSW 로 네트워크 계층에서 요청 수를 센다.
import { type InfiniteData, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import type { ReactNode } from 'react'
import { describe, expect, it } from 'vitest'

import { MAIL_PAGE_SIZE } from '@/lib/mailListPages'
import { gate } from '@/test/kits/mail/compose-default'
import { server } from '@/test/msw/server'
import { settleAbsence } from '@/test/nextFrames'
import type { EmailMessageSummary, MailListCursor } from '@/types/mailMessage'

import { summary } from '../../../e2e/factories/mail.factory'
import { mailMessageKeys } from './mailMessageKeys'
import { useMailMessages } from './useMailMessages'

const ACCOUNT = 5
const KEY = mailMessageKeys.list(ACCOUNT, 'INBOX', '')
type Pages = InfiniteData<EmailMessageSummary[], MailListCursor | null>

/** 꽉 찬 한 페이지 — 다음 페이지 커서가 계속 생기게 MAIL_PAGE_SIZE 건. */
const page = (p: number): EmailMessageSummary[] =>
  Array.from({ length: MAIL_PAGE_SIZE }, (_, i) => {
    const id = p * MAIL_PAGE_SIZE + i + 1
    return summary({ id, accountId: ACCOUNT, receivedAt: '2026-12-01T00:00:00Z' })
  })

const deepData = (n: number): Pages => ({
  pages: Array.from({ length: n }, (_, p) => page(p)),
  pageParams: Array.from({ length: n }, (_, p) => (p === 0 ? null : { receivedAt: '2026-12-01T00:00:00Z', id: p * MAIL_PAGE_SIZE })),
})

/** 검색어 없는 목록 요청만 센다. hold() 를 부르면 그 뒤 요청은 release() 까지 응답을 붙잡는다. */
function mockList() {
  const calls = { n: 0 }
  let held: ReturnType<typeof gate> | null = null
  server.use(
    http.get('/api/v1/mail/accounts/:accountId/messages', async ({ request }) => {
      if (new URL(request.url).searchParams.get('query')) return HttpResponse.json([])
      calls.n += 1
      const index = calls.n - 1
      await held?.held
      return HttpResponse.json(page(index % 20))
    }),
  )
  return {
    calls,
    hold: () => { held = gate() },
    release: () => held?.release(),
  }
}

/** 캐시에 n 페이지를 넣어 두고 목록을 띄운 뒤(마운트 재조회가 끝날 때까지 기다리고) 요청 수를 0 으로 되돌린다. */
async function setup(n: number) {
  const api = mockList()
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } })
  qc.setQueryData(KEY, deepData(n))
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  const hook = renderHook(({ query }: { query: string }) => useMailMessages(ACCOUNT, 'INBOX', query), {
    wrapper,
    initialProps: { query: '' },
  })
  await waitFor(() => expect(api.calls.n).toBe(n))
  await waitFor(() => expect(qc.isFetching()).toBe(0))
  api.calls.n = 0
  return { api, qc, wrapper, ...hook }
}

const pageCount = (qc: QueryClient) => qc.getQueryData<Pages>(KEY)?.pages.length
/** 자르기는 마이크로태스크로 미뤄지고 조회 취소를 기다린다 — 한 매크로태스크를 넘겨 끝나게 한다. */
const flush = () => settleAbsence(0)

describe('useMailMessages 떠난 깊은 목록 자르기 (WP-3280)', () => {
  it('깊이 내린 목록을 떠나면 앞 3페이지만 남고, 돌아오면 요청이 3번이다', async () => {
    const { api, qc, rerender } = await setup(20)
    rerender({ query: 'x' })
    await waitFor(() => expect(pageCount(qc)).toBe(3))
    expect(qc.getQueryData<Pages>(KEY)?.pageParams).toHaveLength(3)

    rerender({ query: '' })
    await waitFor(() => expect(api.calls.n).toBe(3))
    await waitFor(() => expect(qc.isFetching()).toBe(0))
    expect(api.calls.n).toBe(3)
    expect(pageCount(qc)).toBe(3)
  })

  it('화면을 벗어나(unmount)도 앞 3페이지만 남는다', async () => {
    const { qc, unmount } = await setup(5)
    unmount()
    await waitFor(() => expect(pageCount(qc)).toBe(3))
  })

  it('3페이지 이하 목록은 그대로다', async () => {
    const { qc, rerender } = await setup(3)
    const before = qc.getQueryData(KEY)
    rerender({ query: 'x' })
    await flush()
    expect(qc.getQueryData(KEY)).toBe(before)
  })

  it('같은 목록을 보는 다른 관찰자가 있으면 자르지 않는다', async () => {
    const { qc, wrapper, rerender } = await setup(5)
    renderHook(() => useMailMessages(ACCOUNT, 'INBOX', ''), { wrapper })
    await waitFor(() => expect(qc.isFetching()).toBe(0))
    rerender({ query: 'x' })
    await flush()
    expect(pageCount(qc)).toBe(5)
  })

  it('다시 받는 중에 떠나면 남은 페이지를 요청하지 않고, 응답이 자른 목록을 덮지 않는다', async () => {
    const { api, qc, result, rerender } = await setup(5)
    api.hold()
    act(() => { void result.current.refetch() })
    await waitFor(() => expect(api.calls.n).toBe(1))
    rerender({ query: 'x' })
    await waitFor(() => expect(pageCount(qc)).toBe(3))
    api.release()
    // 붙잡았던 응답과 그 뒤를 이을 요청이 돌 시간을 준다.
    await settleAbsence(200)
    expect(api.calls.n).toBe(1)
    expect(pageCount(qc)).toBe(3)
  })

  it('짧은 목록은 다시 받는 중에 떠나도 끝까지 받아 캐시에 둔다', async () => {
    const { api, qc, result, rerender } = await setup(2)
    api.hold()
    act(() => { void result.current.refetch() })
    await waitFor(() => expect(api.calls.n).toBe(1))
    const before = qc.getQueryState(KEY)?.dataUpdateCount ?? 0
    rerender({ query: 'x' })
    api.release()
    await waitFor(() => expect(qc.getQueryState(KEY)?.dataUpdateCount).toBe(before + 1))
    expect(api.calls.n).toBe(2)
  })

  it('무효화된 목록은 자른 뒤에도 무효화 상태다', async () => {
    const { qc, rerender } = await setup(5)
    await act(() => qc.invalidateQueries({ queryKey: KEY, exact: true, refetchType: 'none' }))
    const updatedAt = qc.getQueryState(KEY)?.dataUpdatedAt
    rerender({ query: 'x' })
    await waitFor(() => expect(pageCount(qc)).toBe(3))
    expect(qc.getQueryState(KEY)?.isInvalidated).toBe(true)
    // 받은 시각도 그대로 — 자르기가 낡은 목록을 새 것처럼 만들지 않는다.
    expect(qc.getQueryState(KEY)?.dataUpdatedAt).toBe(updatedAt)
  })
})
