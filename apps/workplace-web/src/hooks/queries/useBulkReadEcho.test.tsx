// @vitest-environment jsdom
// WP-2617 일괄 읽음·모두 읽음 한 번에 안 읽은 수·탭 합계가 두 번 조회되던 결함 — 서버는 일괄 읽음 때 메일마다, 모두 읽음 때 계정당 하나
// (messageId 없음) resource.changed(mail) 반향을 내 세션에도 보낸다. 끝날 때 직접 다시 받는 수 키를 그 반향이 또 받지 않는지 본다.
// 한 건 읽음(useToggleReadEcho.test.tsx)과 같은 구성 — 훅을 vi.mock 으로 끊지 않고 MSW 로 네트워크 계층에서 요청 수를 센다.
// 메일 id 와 모두 읽음 테스트의 계정 id 는 테스트마다 다르게 쓴다(반향 거르기 표지가 모듈 상태라 3초 유예가 다음 테스트로 새지 않게 —
// 같은 계정을 쓰면 앞 테스트가 남긴 유예가 반향을 걸러 줘서 onMutate 의 표지 등록을 지워도 통과해 버린다).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { server } from '@/test/msw/server'
import type { MailUnreadCounts } from '@/types/mailMessage'

import { handleResourceEvent } from '../useResourceStream'
import { useBulkMarkRead, useMailMessages, useMarkAllRead, useUnreadCounts, useUnreadSummary } from './useMailMessages'

const ACCOUNT = 5
/** 배처 지연(기본 100ms)보다 넉넉히 — 반향이 만든 무효화가 재조회까지 닿을 시간. */
const BATCH_WAIT_MS = 300
/** 모두 읽음 요청 본문(범위 조건 없음, 기준 시각만). */
const ALL_BODY = { category: '', needsReply: false, query: '', asOf: '2026-12-09T00:00:00Z' }

const counts: MailUnreadCounts = {
  classificationActive: false,
  inbox: 3,
  byCategory: {} as MailUnreadCounts['byCategory'],
  needsReply: 0,
}

/** 메일 목록(`['mail-messages', 계정, …]`) GET 횟수 — 안 읽은 수 쪽 카운터(n)와 따로 센다(모두 읽음 때만 단언). */
const list = { n: 0 }

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** 읽음 POST 를 풀 때까지 붙잡는 문. */
function gate() {
  let open!: () => void
  const promise = new Promise<void>((resolve) => { open = resolve })
  return { promise, open }
}

/**
 * 요청 수를 세는 핸들러를 건다. readHandler 는 메일별 읽음 POST(id 를 받는다), allHandler 는 모두 읽음 POST 의 응답을 바꾼다(기본 204·{ updated: 2 }).
 */
function mockMail(
  readHandler?: (id: number) => Promise<Response> | Response,
  allHandler?: () => Promise<Response> | Response,
) {
  const n = { counts: 0, summary: 0 }
  server.use(
    http.get('/api/v1/mail/accounts/:accountId/unread-counts', () => { n.counts += 1; return HttpResponse.json(counts) }),
    http.get('/api/v1/mail/accounts/:accountId/messages', () => { list.n += 1; return HttpResponse.json([]) }),
    http.get('/api/v1/mail/unread-summary', () => { n.summary += 1; return HttpResponse.json({ workUnread: 2 }) }),
    http.post('/api/v1/mail/messages/:id/read', ({ params }) =>
      (readHandler ? readHandler(Number(params.id)) : new HttpResponse(null, { status: 204 }))),
    http.post('/api/v1/mail/accounts/:accountId/messages/mark-all-read', () =>
      (allHandler ? allHandler() : HttpResponse.json({ updated: 2 }))),
  )
  return n
}

/** 세 쿼리(안 읽은 수·탭 합계)와 일괄·모두 읽음을 한 훅에서 쓰고 첫 조회가 끝난 뒤 요청 수를 0 으로 되돌린다. */
async function setup(n: { counts: number; summary: number }, account = ACCOUNT) {
  // account — 안 읽은 수 조회와 모두 읽음 훅의 계정(모두 읽음 테스트는 계정마다 슬롯을 나누려고 테스트별 값을 준다). 모두 읽음 훅의 계정은
  // rerender 로 바꿀 수 있게 props 로 받는다(진행 중 계정 전환 시나리오).
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } } })
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  const hook = renderHook(
    ({ allAccount }: { allAccount: number }) => ({
      counts: useUnreadCounts(account),
      summary: useUnreadSummary(true),
      list: useMailMessages(account, 'INBOX', ''),
      bulk: useBulkMarkRead(),
      all: useMarkAllRead(allAccount),
    }),
    { wrapper, initialProps: { allAccount: account } },
  )
  await waitFor(() => {
    expect(hook.result.current.counts.data).toBeDefined()
    expect(hook.result.current.summary.data).toBeDefined()
    expect(hook.result.current.list.isSuccess).toBe(true)
  })
  n.counts = 0
  n.summary = 0
  list.n = 0
  return { qc, ...hook }
}

/**
 * 서버 반향 — 일괄 읽음은 메일 id 가 있고, 모두 읽음은 messageId 없이 계정만 있으며 change="read-all" 을 싣는다(이동·휴지통 같은 다른 계정 단위
 * 변경은 change 가 없다). 행위자(actorId)는 내 변경이면 있고 시스템 변경이면 null.
 */
const echo = (
  qc: QueryClient,
  messageId?: number,
  accountId = ACCOUNT,
  actorId: number | null = 7,
  change: string | null = messageId == null ? 'read-all' : null,
) =>
  handleResourceEvent(qc, {
    resource: 'mail',
    op: 'updated',
    accountId,
    ...(messageId != null ? { messageId } : {}),
    ...(change != null ? { change } : {}),
    actorId,
  })

beforeEach(() => vi.restoreAllMocks())
afterEach(() => vi.restoreAllMocks())

describe('useBulkMarkRead 반향 중복 조회 거르기 (WP-2617)', () => {
  it('일괄 읽음 뒤 메일마다 반향이 와도 안 읽은 수·탭 합계는 한 번씩만 다시 받는다', async () => {
    const n = mockMail()
    const { qc, result } = await setup(n)
    // 6통 — 청크(5개) 두 개로 나뉘는 크기.
    const ids = [101, 102, 103, 104, 105, 106]
    result.current.bulk.mutate(ids)
    await waitFor(() => expect(result.current.bulk.isSuccess).toBe(true))
    await waitFor(() => expect(n).toEqual({ counts: 1, summary: 1 }))
    ids.forEach((id) => echo(qc, id))
    await wait(BATCH_WAIT_MS)
    expect(n).toEqual({ counts: 1, summary: 1 })
  })

  it('응답보다 반향이 먼저 와도 한 번씩만', async () => {
    const g = gate()
    const n = mockMail(async () => { await g.promise; return new HttpResponse(null, { status: 204 }) })
    const { qc, result } = await setup(n)
    const ids = [111, 112, 113, 114, 115, 116]
    result.current.bulk.mutate(ids)
    await waitFor(() => expect(result.current.bulk.isPending).toBe(true))
    // 아직 요청을 보내지 않은 둘째 청크의 메일(116)도 시작 때 모두 등록돼 걸러진다.
    ids.forEach((id) => echo(qc, id))
    await wait(BATCH_WAIT_MS)
    expect(n).toEqual({ counts: 0, summary: 0 })
    g.open()
    await waitFor(() => expect(result.current.bulk.isSuccess).toBe(true))
    await waitFor(() => expect(n).toEqual({ counts: 1, summary: 1 }))
    await wait(BATCH_WAIT_MS)
    expect(n).toEqual({ counts: 1, summary: 1 })
  })

  it('일부가 실패해도 등록이 모두 마감된다', async () => {
    const n = mockMail((id) => (id === 122 ? new HttpResponse(null, { status: 500 }) : new HttpResponse(null, { status: 204 })))
    const { qc, result } = await setup(n)
    result.current.bulk.mutate([121, 122, 123])
    await waitFor(() => expect(result.current.bulk.isSuccess).toBe(true))
    await waitFor(() => expect(n).toEqual({ counts: 1, summary: 1 }))
    // 시각만 3.1초 앞당긴다 — 실패한 메일의 표지도 마감돼 유예가 지났으면 그 반향은 수 키를 다시 받는다.
    const real = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(real + 3100)
    echo(qc, 122)
    await waitFor(() => expect(n).toEqual({ counts: 2, summary: 2 }))
  })
})

describe('useMarkAllRead 반향 중복 조회 거르기 (WP-2617)', () => {
  it('모두 읽음 뒤 계정 단위 반향이 와도 한 번씩만 다시 받는다', async () => {
    const n = mockMail()
    const { qc, result } = await setup(n, 21)
    result.current.all.mutate(ALL_BODY)
    await waitFor(() => expect(result.current.all.isSuccess).toBe(true))
    await waitFor(() => expect(n).toEqual({ counts: 1, summary: 1 }))
    // 목록도 끝날 때 한 번 직접 다시 받는다(onSettled — 시작 계정 기준). 반향은 목록 키도 걸러 두 번째 조회가 없다.
    await waitFor(() => expect(list.n).toBe(1))
    echo(qc, undefined, 21)
    await wait(BATCH_WAIT_MS)
    expect(n).toEqual({ counts: 1, summary: 1 })
    expect(list.n).toBe(1)
  })

  it('change 가 없는 계정 단위 반향(이동·휴지통 등)은 모두 읽음 진행 중·직후에도 수 키·목록을 그대로 다시 받는다', async () => {
    const n = mockMail()
    const { qc, result } = await setup(n, 29)
    result.current.all.mutate(ALL_BODY)
    await waitFor(() => expect(result.current.all.isSuccess).toBe(true))
    await waitFor(() => expect(n).toEqual({ counts: 1, summary: 1 }))
    await waitFor(() => expect(list.n).toBe(1))
    // 유예(3초) 안이지만 모두 읽음 종류가 아니라 걸러지지 않는다 — 다른 기기의 이동·삭제는 그대로 반영.
    echo(qc, undefined, 29, 7, null)
    await waitFor(() => expect(n).toEqual({ counts: 2, summary: 2 }))
    await waitFor(() => expect(list.n).toBe(2))
  })

  it('응답보다 반향이 먼저 와도 한 번씩만 다시 받는다', async () => {
    const g = gate()
    const n = mockMail(undefined, async () => { await g.promise; return HttpResponse.json({ updated: 2 }) })
    const { qc, result } = await setup(n, 22)
    result.current.all.mutate(ALL_BODY)
    await waitFor(() => expect(result.current.all.isPending).toBe(true))
    echo(qc, undefined, 22)
    await wait(BATCH_WAIT_MS)
    // 반향의 수 키 무효화는 걸러졌고 모두 읽음은 아직 끝나지 않았다.
    expect(n).toEqual({ counts: 0, summary: 0 })
    g.open()
    await waitFor(() => expect(result.current.all.isSuccess).toBe(true))
    await waitFor(() => expect(n).toEqual({ counts: 1, summary: 1 }))
    await wait(BATCH_WAIT_MS)
    expect(n).toEqual({ counts: 1, summary: 1 })
  })

  it('모두 읽음: 다른 계정·시스템 변경 반향은 수 키를 그대로 다시 받는다', async () => {
    const n = mockMail()
    const { qc, result } = await setup(n, 23)
    result.current.all.mutate(ALL_BODY)
    await waitFor(() => expect(result.current.all.isSuccess).toBe(true))
    await waitFor(() => expect(n).toEqual({ counts: 1, summary: 1 }))
    // 다른 계정의 변경 — 이 화면의 계정(23) 수 조회는 아니라 탭 합계·홈 요약만 다시 받는다(걸러졌다면 둘 다 그대로다).
    echo(qc, undefined, 6)
    await waitFor(() => expect(n).toEqual({ counts: 1, summary: 2 }))
    // 같은 계정이어도 행위자 없는 시스템 변경 — 걸러지지 않아 둘 다 다시 받는다.
    echo(qc, undefined, 23, null)
    await waitFor(() => expect(n).toEqual({ counts: 2, summary: 3 }))
  })

  it('모두 읽음이 실패해도 수를 한 번 다시 받고 표지가 남지 않는다', async () => {
    const n = mockMail(undefined, () => new HttpResponse(null, { status: 500 }))
    const { qc, result } = await setup(n, 24)
    result.current.all.mutate(ALL_BODY)
    await waitFor(() => expect(result.current.all.isError).toBe(true))
    // 실패해도 onSettled 가 수 키를 한 번 다시 받는다(서버가 커밋한 뒤 오류를 받았을 수 있고, 그때 반향은 걸러져 직접 갱신이 없으면 낡는다).
    await waitFor(() => expect(n).toEqual({ counts: 1, summary: 1 }))
    await wait(BATCH_WAIT_MS)
    expect(n).toEqual({ counts: 1, summary: 1 })
    const real = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(real + 3100)
    echo(qc, undefined, 24)
    await waitFor(() => expect(n).toEqual({ counts: 2, summary: 2 }))
  })

  it('요청 중에 화면 계정이 바뀌어도 원래 계정의 표지가 남지 않는다', async () => {
    const g = gate()
    const n = mockMail(undefined, async () => { await g.promise; return HttpResponse.json({ updated: 2 }) })
    const { qc, result, rerender } = await setup(n, 25)
    result.current.all.mutate(ALL_BODY)
    await waitFor(() => expect(result.current.all.isPending).toBe(true))
    // 진행 중 mutation 에도 새 옵션(클로저)이 덮어써진다 — 모두 읽음 요청 중에 다른 계정(28)으로 화면이 바뀐 상황.
    rerender({ allAccount: 28 })
    g.open()
    await waitFor(() => expect(result.current.all.isSuccess).toBe(true))
    await wait(BATCH_WAIT_MS)
    const before = { ...n }
    // 원래 계정(25)의 표지가 마감됐다면 유예(3초)가 지난 뒤의 다른 기기 반향은 수 키를 다시 받는다.
    // 목록 무효화도 시작 계정(25) 기준이다 — 새 옵션(클로저)의 계정(28)이면 화면의 25 목록은 다시 받지 않는다.
    expect(list.n).toBe(1)
    const real = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(real + 3100)
    echo(qc, undefined, 25)
    await waitFor(() => expect(n).toEqual({ counts: before.counts + 1, summary: before.summary + 1 }))
  })
})
