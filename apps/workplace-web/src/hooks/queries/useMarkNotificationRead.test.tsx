// @vitest-environment jsdom
// WP-2802 알림 한 행을 읽음 처리하면 무한 스크롤 목록의 받아 둔 모든 쪽이 다시 조회되던 결함 — 성공이면 받아 둔 쪽에서 그 행만
// 읽음으로 바꾸고 안 읽은 수만 다시 받는지, 실패하면 서버 값으로 다시 맞추는지 본다. 훅을 vi.mock 으로 끊지 않고 MSW 로 요청 수를 센다.
import { type InfiniteData, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { resetOwnNotificationChanges } from '@/lib/notificationOwnChangeEcho'
import { server } from '@/test/msw/server'
import { settleAbsence } from '@/test/nextFrames'

import type { NotificationResponse } from '../../types/notification'
import { notificationKeys } from './notificationKeys'
import { useMarkNotificationRead, useMarkNotificationsRead } from './useMarkNotificationRead'
import { PAGE_SIZE, useNotifications } from './useNotifications'
import { useUnreadCount } from './useUnreadCount'

/** 테스트용 알림 한 건 — id 와 read 만 달라지고 나머지 필수 필드는 고정값. */
function notification(id: number, read = false): NotificationResponse {
  return {
    id,
    type: 'CALENDAR_RSVP_CHANGED',
    actorId: 1,
    actorName: '홍길동',
    actorKind: 'HUMAN',
    issueId: 0,
    projectKey: '',
    issueNumber: 0,
    issueTitle: '',
    commentId: null,
    eventId: 10,
    eventTitle: '주간 회의',
    eventStartsAt: '2026-12-05T01:00:00Z',
    read,
    createdAt: '2026-12-04T00:00:00Z',
  }
}

/**
 * 목록(offset 으로 20행씩 3쪽, 네 번째 요청부터 빈 배열)·안 읽은 수·읽음 POST 를 모킹하고 요청 수를 센다.
 * 행 id 는 1부터 60 까지, 모두 안 읽음이다.
 */
function mockServer(readStatus = 200) {
  const n = { list: 0, unread: 0 }
  server.use(
    http.get('/api/v1/notifications/unread-count', () => {
      n.unread += 1
      return HttpResponse.json({ count: 3 })
    }),
    http.get('/api/v1/notifications', ({ request }) => {
      n.list += 1
      const offset = Number(new URL(request.url).searchParams.get('offset') ?? 0)
      const rows = Array.from({ length: PAGE_SIZE }, (_, i) => notification(offset + i + 1))
      return HttpResponse.json(offset >= PAGE_SIZE * 3 ? [] : rows)
    }),
    http.post('/api/v1/notifications/:id/read', () =>
      readStatus === 200 ? HttpResponse.json({ changed: 1 }) : new HttpResponse(null, { status: readStatus }),
    ),
  )
  return n
}

function makeClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } },
  })
}

function wrapperOf(qc: QueryClient) {
  return ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>
}

/** 캐시에서 목록의 한 행을 찾는다. */
function rowOf(qc: QueryClient, key: readonly unknown[], id: number) {
  const data = qc.getQueryData<InfiniteData<NotificationResponse[]>>(key)
  return data?.pages.flat().find((r) => r.id === id)
}

/** 풀어 주기 전까지 목록 요청을 붙잡아 두는 문. */
function makeGate() {
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => { release = resolve })
  return { gate, release }
}

/** 목록을 세 쪽까지 불러오고 안 읽은 수가 들어올 때까지 기다린 뒤 요청 카운터를 0 으로 되돌린다. */
async function loadThreePages(
  result: { current: { list: { data?: InfiniteData<NotificationResponse[]>; fetchNextPage: () => Promise<unknown> }; unread: { data?: number } } },
  n: { list: number; unread: number },
) {
  await waitFor(() => expect(result.current.list.data?.pages.length).toBe(1))
  await act(async () => { await result.current.list.fetchNextPage() })
  await act(async () => { await result.current.list.fetchNextPage() })
  await waitFor(() => expect(result.current.list.data?.pages.length).toBe(3))
  await waitFor(() => expect(result.current.unread.data).toBeDefined())
  n.list = 0
  n.unread = 0
}

beforeEach(() => resetOwnNotificationChanges())
afterEach(() => resetOwnNotificationChanges())

describe('useMarkNotificationRead 캐시 패치 (WP-2802)', () => {
  it('읽음 성공이면 받아 둔 쪽을 다시 받지 않고 안 읽은 수만 다시 받는다', async () => {
    const n = mockServer()
    const qc = makeClient()
    const { result } = renderHook(() => ({ list: useNotifications(true), unread: useUnreadCount(), read: useMarkNotificationRead() }), {
      wrapper: wrapperOf(qc),
    })
    await loadThreePages(result, n)

    result.current.read.mutate(25)
    await waitFor(() => expect(result.current.read.isSuccess).toBe(true))
    await waitFor(() => expect(n.unread).toBe(1))
    await settleAbsence(300)

    expect(n.list).toBe(0)
    expect(n.unread).toBe(1)
    expect(rowOf(qc, notificationKeys.list(), 25)?.read).toBe(true)
    expect(rowOf(qc, notificationKeys.list(), 24)?.read).toBe(false)
    expect(qc.getQueryData<InfiniteData<NotificationResponse[]>>(notificationKeys.list())?.pages.length).toBe(3)
  })

  it('읽음 성공 뒤 인박스를 닫았다 다시 열어도(재마운트) 받아 둔 쪽을 다시 받지 않는다', async () => {
    const n = mockServer()
    const qc = makeClient()
    const read = renderHook(() => useMarkNotificationRead(), { wrapper: wrapperOf(qc) })
    const first = renderHook(() => ({ list: useNotifications(true), unread: useUnreadCount() }), { wrapper: wrapperOf(qc) })
    await loadThreePages(first.result, n)

    read.result.current.mutate(25)
    await waitFor(() => expect(read.result.current.isSuccess).toBe(true))
    await waitFor(() => expect(n.unread).toBe(1))
    // 낡음 표시가 없어야 staleTime 안의 재마운트가 다시 받지 않는다
    expect(qc.getQueryState(notificationKeys.list())?.isInvalidated).toBe(false)

    first.unmount()
    const reopened = renderHook(() => useNotifications(true), { wrapper: wrapperOf(qc) })
    await settleAbsence(300)

    expect(n.list).toBe(0)
    expect(reopened.result.current.data?.pages.length).toBe(3)
    expect(rowOf(qc, notificationKeys.list(), 25)?.read).toBe(true)
  })

  it('읽음 POST 보다 먼저 떠난 목록 재조회가 낡은 read:false 를 싣고 와도 끝난 뒤 다시 읽음으로 맞추고, 그 재조회의 새 데이터는 살린다', async () => {
    mockServer()
    const qc = makeClient()
    const { result } = renderHook(() => ({ list: useNotifications(true), read: useMarkNotificationRead() }), {
      wrapper: wrapperOf(qc),
    })
    await waitFor(() => expect(result.current.list.data?.pages.length).toBe(1))
    // 이제부터 오는 목록 요청은 우리가 풀어 줄 때까지 붙잡고, 풀리면 5번 행이 안 읽음인 낡은 응답에 새 행(999)을 얹어 돌려준다.
    const { gate, release } = makeGate()
    let inFlight = 0
    server.use(
      http.get('/api/v1/notifications', async () => {
        inFlight += 1
        await gate
        return HttpResponse.json([notification(999), ...Array.from({ length: PAGE_SIZE - 1 }, (_, i) => notification(i + 1))])
      }),
    )
    // POST 보다 먼저 목록 재조회를 띄워 둔다(다른 탭 이벤트·포커스 재조회에 해당).
    void qc.refetchQueries({ queryKey: notificationKeys.list() })
    await waitFor(() => expect(inFlight).toBe(1))

    result.current.read.mutate(5)
    await waitFor(() => expect(result.current.read.isSuccess).toBe(true))
    // 패치는 onSettled 에서 동기로 — 진행 중 조회가 있어도 바로 읽음으로 보인다.
    expect(rowOf(qc, notificationKeys.list(), 5)?.read).toBe(true)

    // 붙잡아 둔 낡은 응답을 푼다 — 취소되지 않았으니 새 행이 들어오고, 5번 행은 다시 읽음으로 맞춰져야 한다.
    release()
    await waitFor(() => expect(rowOf(qc, notificationKeys.list(), 999)).toBeDefined())
    await waitFor(() => expect(rowOf(qc, notificationKeys.list(), 5)?.read).toBe(true))
    expect(rowOf(qc, notificationKeys.list(), 4)?.read).toBe(false)
    expect(inFlight).toBe(1)
  })

  it('읽음 중에 진행 중이던 다음 쪽 받기는 취소되지 않고 끝나 다음 쪽이 이어 붙는다', async () => {
    mockServer()
    const qc = makeClient()
    const { result } = renderHook(() => ({ list: useNotifications(true), read: useMarkNotificationRead() }), {
      wrapper: wrapperOf(qc),
    })
    await waitFor(() => expect(result.current.list.data?.pages.length).toBe(1))
    // 다음 쪽 요청(offset>0)만 붙잡는다 — 풀리면 21~40 행(안 읽음)을 돌려준다.
    const { gate, release } = makeGate()
    let nextPageRequests = 0
    server.use(
      http.get('/api/v1/notifications', async ({ request }) => {
        const offset = Number(new URL(request.url).searchParams.get('offset') ?? 0)
        if (offset > 0) {
          nextPageRequests += 1
          await gate
        }
        return HttpResponse.json(Array.from({ length: PAGE_SIZE }, (_, i) => notification(offset + i + 1)))
      }),
    )
    void result.current.list.fetchNextPage()
    await waitFor(() => expect(nextPageRequests).toBe(1))

    // 첫 쪽의 5번 행을 읽음 처리한다.
    result.current.read.mutate(5)
    await waitFor(() => expect(result.current.read.isSuccess).toBe(true))

    release()
    await waitFor(() => expect(result.current.list.data?.pages.length).toBe(2))
    expect(rowOf(qc, notificationKeys.list(), 25)).toBeDefined()
    // 받기가 첫 쪽의 옛 스냅샷으로 다시 짜도 읽음은 유지된다.
    await waitFor(() => expect(rowOf(qc, notificationKeys.list(), 5)?.read).toBe(true))
    expect(nextPageRequests).toBe(1)
  })

  it('읽음 실패(500)이면 목록과 안 읽은 수를 다시 받는다', async () => {
    const n = mockServer(500)
    const qc = makeClient()
    const { result } = renderHook(() => ({ list: useNotifications(true), unread: useUnreadCount(), read: useMarkNotificationRead() }), {
      wrapper: wrapperOf(qc),
    })
    await waitFor(() => expect(result.current.list.data).toBeDefined())
    await waitFor(() => expect(result.current.unread.data).toBeDefined())
    n.list = 0
    n.unread = 0

    result.current.read.mutate(5)
    await waitFor(() => expect(result.current.read.isError).toBe(true))
    await waitFor(() => {
      expect(n.list).toBeGreaterThanOrEqual(1)
      expect(n.unread).toBe(1)
    })
  })

  it('목록 캐시가 없어도 읽음 성공이 오류 없이 끝난다', async () => {
    const n = mockServer()
    const qc = makeClient()
    const { result } = renderHook(() => ({ unread: useUnreadCount(), read: useMarkNotificationRead() }), {
      wrapper: wrapperOf(qc),
    })
    await waitFor(() => expect(result.current.unread.data).toBeDefined())
    n.unread = 0

    result.current.read.mutate(1)
    await waitFor(() => expect(result.current.read.isSuccess).toBe(true))
    await waitFor(() => expect(n.unread).toBe(1))
    expect(n.list).toBe(0)
    expect(qc.getQueryData(notificationKeys.list())).toBeUndefined()
  })

  it('보관함 캐시의 같은 id 도 읽음으로 바뀐다', async () => {
    mockServer()
    const qc = makeClient()
    qc.setQueryData(notificationKeys.archived(), {
      pages: [[notification(25), notification(26)]],
      pageParams: [{ offset: 0 }],
    })
    const { result } = renderHook(() => useMarkNotificationRead(), { wrapper: wrapperOf(qc) })

    result.current.mutate(25)
    await waitFor(() => expect(result.current.isSuccess).toBe(true))

    expect(rowOf(qc, notificationKeys.archived(), 25)?.read).toBe(true)
    expect(rowOf(qc, notificationKeys.archived(), 26)?.read).toBe(false)
  })
})

describe('useMarkNotificationsRead 캐시 패치 (WP-2802)', () => {
  it('묶음 읽음이 모두 성공하면 목록을 다시 받지 않고 그 행들만 읽음으로 바꾼다', async () => {
    const n = mockServer()
    const qc = makeClient()
    const { result } = renderHook(
      () => ({ list: useNotifications(true), unread: useUnreadCount(), readMany: useMarkNotificationsRead() }),
      { wrapper: wrapperOf(qc) },
    )
    await loadThreePages(result, n)

    result.current.readMany.mutate([3, 25, 41])
    await waitFor(() => expect(result.current.readMany.isSuccess).toBe(true))
    await waitFor(() => expect(n.unread).toBe(1))
    await settleAbsence(300)

    expect(n.list).toBe(0)
    expect(n.unread).toBe(1)
    for (const id of [3, 25, 41]) expect(rowOf(qc, notificationKeys.list(), id)?.read).toBe(true)
    expect(rowOf(qc, notificationKeys.list(), 4)?.read).toBe(false)
    expect(qc.getQueryData<InfiniteData<NotificationResponse[]>>(notificationKeys.list())?.pages.length).toBe(3)
  })
})
