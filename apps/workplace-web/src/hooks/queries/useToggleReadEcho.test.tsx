// @vitest-environment jsdom
// WP-2615 읽음 전환 한 번에 안 읽은 수·탭 합계가 두 번 조회되던 결함 — 전환이 끝나며 직접 다시 받는 수 키를
// 같은 메일의 SSE 반향(resource.changed mail)이 또 무효화하지 않는지, 그러면서 다른 메일·상세·목록 무효화는 남는지 본다.
// 훅을 vi.mock 으로 끊지 않고 MSW 로 네트워크 계층에서 요청 수를 센다.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { server } from '@/test/msw/server'
import type { MailUnreadCounts } from '@/types/mailMessage'

import { handleResourceEvent } from '../useResourceStream'
import { useToggleRead, useUnreadCounts, useUnreadSummary } from './useMailMessages'

const ACCOUNT = 5
/** 배처 지연(기본 100ms)보다 넉넉히 — 반향이 만든 무효화가 재조회까지 닿을 시간. */
const BATCH_WAIT_MS = 300

const counts: MailUnreadCounts = {
  classificationActive: false,
  inbox: 3,
  byCategory: {} as MailUnreadCounts['byCategory'],
  needsReply: 0,
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** 읽음 POST 를 풀 때까지 붙잡는 문. */
function gate() {
  let open!: () => void
  const promise = new Promise<void>((resolve) => { open = resolve })
  return { promise, open }
}

/** 요청 수를 세는 핸들러를 건다. readHandler 로 읽음 POST 응답을 바꾼다(기본 204). */
function mockMail(readHandler?: () => Promise<Response> | Response) {
  const n = { counts: 0, summary: 0 }
  server.use(
    http.get('/api/v1/mail/accounts/:accountId/unread-counts', () => { n.counts += 1; return HttpResponse.json(counts) }),
    http.get('/api/v1/mail/unread-summary', () => { n.summary += 1; return HttpResponse.json({ workUnread: 2 }) }),
    http.post('/api/v1/mail/messages/:id/read', readHandler ?? (() => new HttpResponse(null, { status: 204 }))),
  )
  return n
}

/** 세 쿼리(안 읽은 수·탭 합계·읽음 전환)를 한 훅에서 쓰고 첫 조회가 끝난 뒤 요청 수를 0 으로 되돌린다. */
async function setup(n: { counts: number; summary: number }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } } })
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  const hook = renderHook(
    () => ({ counts: useUnreadCounts(ACCOUNT), summary: useUnreadSummary(true), toggle: useToggleRead() }),
    { wrapper },
  )
  await waitFor(() => {
    expect(hook.result.current.counts.data).toBeDefined()
    expect(hook.result.current.summary.data).toBeDefined()
  })
  n.counts = 0
  n.summary = 0
  return { qc, ...hook }
}

/** 서버 반향 — 내 읽음 전환의 반향은 행위자(actorId)가 있고, 분류 같은 시스템 변경은 없다(null). */
const echo = (qc: QueryClient, messageId: number, actorId: number | null = 7) =>
  handleResourceEvent(qc, { resource: 'mail', op: 'updated', accountId: ACCOUNT, messageId, actorId })

beforeEach(() => vi.restoreAllMocks())
afterEach(() => vi.restoreAllMocks())

describe('useToggleRead 반향 중복 조회 거르기 (WP-2615)', () => {
  it('읽음 전환 뒤 같은 메일의 반향이 와도 안 읽은 수·탭 합계는 한 번씩만 다시 받는다', async () => {
    const n = mockMail()
    const { qc, result } = await setup(n)
    result.current.toggle.mutate({ id: 9, seen: true })
    await waitFor(() => expect(result.current.toggle.isSuccess).toBe(true))
    await waitFor(() => expect(n).toEqual({ counts: 1, summary: 1 }))
    echo(qc, 9)
    await wait(BATCH_WAIT_MS)
    expect(n).toEqual({ counts: 1, summary: 1 })
  })

  it('응답보다 반향이 먼저 와도 한 번씩만 다시 받는다', async () => {
    const g = gate()
    const n = mockMail(async () => { await g.promise; return new HttpResponse(null, { status: 204 }) })
    const { qc, result } = await setup(n)
    result.current.toggle.mutate({ id: 12, seen: true })
    await waitFor(() => expect(result.current.toggle.isPending).toBe(true))
    echo(qc, 12)
    await wait(BATCH_WAIT_MS)
    // 반향의 수 키 무효화는 걸러졌고 전환은 아직 끝나지 않았다.
    expect(n).toEqual({ counts: 0, summary: 0 })
    g.open()
    await waitFor(() => expect(result.current.toggle.isSuccess).toBe(true))
    await waitFor(() => expect(n).toEqual({ counts: 1, summary: 1 }))
    await wait(BATCH_WAIT_MS)
    expect(n).toEqual({ counts: 1, summary: 1 })
  })

  it('같은 메일의 반향이 내 전환 수보다 많으면 남는 반향(다른 탭의 되돌림 등)은 수 키를 다시 받는다 (WP-2615 후속)', async () => {
    const g = gate()
    const n = mockMail(async () => { await g.promise; return new HttpResponse(null, { status: 204 }) })
    const { qc, result } = await setup(n)
    result.current.toggle.mutate({ id: 16, seen: true })
    await waitFor(() => expect(result.current.toggle.isPending).toBe(true))
    // 진행 중에 같은 메일의 반향 둘 — 첫째는 내 것(걸러짐), 둘째는 다른 탭의 변경이라 통과한다.
    echo(qc, 16)
    echo(qc, 16)
    await waitFor(() => expect(n).toEqual({ counts: 1, summary: 1 }))
    g.open()
    await waitFor(() => expect(result.current.toggle.isSuccess).toBe(true))
    await waitFor(() => expect(n).toEqual({ counts: 2, summary: 2 }))
    // 내 반향은 이미 왔으므로 응답 뒤 유예 안에서도 더는 걸러지지 않는다.
    echo(qc, 16)
    await waitFor(() => expect(n).toEqual({ counts: 3, summary: 3 }))
  })

  it('다른 메일의 반향(다른 탭·기기)은 수 키를 그대로 다시 받는다', async () => {
    const n = mockMail()
    const { qc, result } = await setup(n)
    result.current.toggle.mutate({ id: 14, seen: true })
    await waitFor(() => expect(result.current.toggle.isSuccess).toBe(true))
    await waitFor(() => expect(n).toEqual({ counts: 1, summary: 1 }))
    echo(qc, 10)
    await waitFor(() => expect(n).toEqual({ counts: 2, summary: 2 }))
  })

  it('읽음 요청이 실패해도 등록이 남지 않아 3초 뒤의 반향은 수 키를 다시 받는다', async () => {
    const n = mockMail(() => new HttpResponse(null, { status: 500 }))
    const { qc, result } = await setup(n)
    result.current.toggle.mutate({ id: 11, seen: true })
    await waitFor(() => expect(result.current.toggle.isError).toBe(true))
    // 실패해도 onSettled 가 수 키를 한 번 다시 받는다.
    await waitFor(() => expect(n).toEqual({ counts: 1, summary: 1 }))
    // 시각만 3.1초 앞당긴다 — MSW·실제 타이머는 그대로 둔다.
    const real = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(real + 3100)
    echo(qc, 11)
    await waitFor(() => expect(n).toEqual({ counts: 2, summary: 2 }))
  })

  it('같은 메일이어도 시스템 변경(actorId 없음) 반향은 수 키를 다시 받는다', async () => {
    const n = mockMail()
    const { qc, result } = await setup(n)
    result.current.toggle.mutate({ id: 16, seen: true })
    await waitFor(() => expect(result.current.toggle.isSuccess).toBe(true))
    await waitFor(() => expect(n).toEqual({ counts: 1, summary: 1 }))
    echo(qc, 16, null)
    await waitFor(() => expect(n).toEqual({ counts: 2, summary: 2 }))
  })

  it('반향의 상세·목록 무효화는 그대로 남는다', async () => {
    const n = mockMail()
    const { qc, result } = await setup(n)
    qc.setQueryData(['mail-message', 15], { id: 15 })
    qc.setQueryData(['mail-messages', ACCOUNT, 'INBOX'], [])
    result.current.toggle.mutate({ id: 15, seen: true })
    await waitFor(() => expect(result.current.toggle.isSuccess).toBe(true))
    await waitFor(() => expect(n).toEqual({ counts: 1, summary: 1 }))
    expect(qc.getQueryState(['mail-message', 15])?.isInvalidated).toBe(false)
    echo(qc, 15)
    await waitFor(() => expect(qc.getQueryState(['mail-message', 15])?.isInvalidated).toBe(true))
    expect(qc.getQueryState(['mail-messages', ACCOUNT, 'INBOX'])?.isInvalidated).toBe(true)
    // 수 키는 이번 반향에서 다시 받지 않았다.
    expect(n).toEqual({ counts: 1, summary: 1 })
  })
})
