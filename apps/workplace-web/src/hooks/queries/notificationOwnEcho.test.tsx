// @vitest-environment jsdom
// WP-2619 알림 읽음·모두 읽음·보관 한 번에 안 읽은 수·목록이 두 번 조회되던 결함 — 끝나며 직접 다시 받는 알림 키를
// 같은 변경의 SSE 반향(resource.changed notification updated)이 또 무효화하지 않는지, 다른 탭의 변경·새 알림은 그대로 반영되는지 본다.
// 훅을 vi.mock 으로 끊지 않고 MSW 로 네트워크 계층에서 요청 수를 센다(본보기: WP-2615 useToggleReadEcho.test.tsx).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { resetOwnNotificationChanges } from '@/lib/notificationOwnChangeEcho'
import { server } from '@/test/msw/server'

import { handleResourceEvent } from '../useResourceStream'
import { useArchiveReadNotifications } from './useArchiveReadNotifications'
import { useMarkAllNotificationsRead } from './useMarkAllNotificationsRead'
import { useMarkNotificationRead, useMarkNotificationsRead } from './useMarkNotificationRead'
import { useNotifications } from './useNotifications'
import { useUnarchiveNotification } from './useUnarchiveNotification'
import { useUnreadCount } from './useUnreadCount'

/** 배처 지연(기본 100ms)보다 넉넉히 — 반향이 만든 무효화가 재조회까지 닿을 시간. */
const BATCH_WAIT_MS = 300

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** POST 를 풀 때까지 붙잡는 문. */
function gate() {
  let open!: () => void
  const promise = new Promise<void>((resolve) => { open = resolve })
  return { promise, open }
}

type Post = () => Promise<Response> | Response
const ok204: Post = () => new HttpResponse(null, { status: 204 })

/** 요청 수를 세는 핸들러. post 로 읽음·모두 읽음·보관 POST 응답을 바꾼다. */
function mockNotifications(post: Post = ok204) {
  const n = { count: 0, list: 0 }
  server.use(
    http.get('/api/v1/notifications/unread-count', () => { n.count += 1; return HttpResponse.json({ count: 3 }) }),
    http.get('/api/v1/notifications', () => { n.list += 1; return HttpResponse.json([]) }),
    http.post('/api/v1/notifications/:id/read', post),
    http.post('/api/v1/notifications/read-all', post),
    http.post('/api/v1/notifications/unarchive', post),
    http.post('/api/v1/notifications/archive-read', async () => {
      const res = await post()
      return res.status === 204 ? HttpResponse.json({ archivedIds: [31, 32] }) : res
    }),
  )
  return n
}

/** 안 읽은 수·목록·세 변경 훅을 한 번에 쓰고 첫 조회가 끝난 뒤 요청 수를 0 으로 되돌린다. */
async function setup(n: { count: number; list: number }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } } })
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  const hook = renderHook(
    () => ({
      unread: useUnreadCount(),
      list: useNotifications(true),
      read: useMarkNotificationRead(),
      readMany: useMarkNotificationsRead(),
      readAll: useMarkAllNotificationsRead(),
      archive: useArchiveReadNotifications(),
      unarchive: useUnarchiveNotification(),
    }),
    { wrapper },
  )
  await waitFor(() => {
    expect(hook.result.current.unread.data).toBeDefined()
    expect(hook.result.current.list.data).toBeDefined()
  })
  n.count = 0
  n.list = 0
  return { qc, ...hook }
}

/** 서버 반향 — 내 변경의 반향은 행위자(actorId)가 있다. */
const echo = (qc: QueryClient, ids: number[], actorId: number | null = 7) =>
  handleResourceEvent(qc, { resource: 'notification', op: 'updated', ids, actorId, scopeType: 'user', scopeId: 7 })

beforeEach(() => { vi.restoreAllMocks(); resetOwnNotificationChanges() })
afterEach(() => { vi.restoreAllMocks(); resetOwnNotificationChanges() })

describe('알림 읽음·보관 반향 중복 조회 거르기 (WP-2619)', () => {
  it('개별 읽음 뒤 같은 id 반향이 와도 안 읽은 수·목록을 한 번씩만 받는다', async () => {
    const n = mockNotifications()
    const { qc, result } = await setup(n)
    result.current.read.mutate(12)
    await waitFor(() => expect(result.current.read.isSuccess).toBe(true))
    await waitFor(() => expect(n).toEqual({ count: 1, list: 0 }))
    echo(qc, [12])
    await wait(BATCH_WAIT_MS)
    expect(n).toEqual({ count: 1, list: 0 })
  })

  it('응답보다 반향이 먼저 와도 한 번씩만 받는다', async () => {
    const g = gate()
    const n = mockNotifications(async () => { await g.promise; return new HttpResponse(null, { status: 204 }) })
    const { qc, result } = await setup(n)
    result.current.read.mutate(12)
    await waitFor(() => expect(result.current.read.isPending).toBe(true))
    echo(qc, [12])
    await wait(BATCH_WAIT_MS)
    expect(n).toEqual({ count: 0, list: 0 })
    g.open()
    await waitFor(() => expect(result.current.read.isSuccess).toBe(true))
    await waitFor(() => expect(n).toEqual({ count: 1, list: 0 }))
    await wait(BATCH_WAIT_MS)
    expect(n).toEqual({ count: 1, list: 0 })
  })

  it('모두 읽음 뒤 ids 빈 반향이 와도 한 번씩만 받는다', async () => {
    const n = mockNotifications()
    const { qc, result } = await setup(n)
    result.current.readAll.mutate()
    await waitFor(() => expect(result.current.readAll.isSuccess).toBe(true))
    await waitFor(() => expect(n).toEqual({ count: 1, list: 1 }))
    echo(qc, [])
    await wait(BATCH_WAIT_MS)
    expect(n).toEqual({ count: 1, list: 1 })
  })

  it('보관 뒤 archivedIds 반향이 와도 한 번씩만 받는다', async () => {
    const n = mockNotifications()
    const { qc, result } = await setup(n)
    result.current.archive.mutate()
    await waitFor(() => expect(result.current.archive.isSuccess).toBe(true))
    await waitFor(() => expect(n).toEqual({ count: 1, list: 1 }))
    echo(qc, [31, 32])
    await wait(BATCH_WAIT_MS)
    expect(n).toEqual({ count: 1, list: 1 })
  })

  it('보관 요청 중 도착한 반향은 응답 전까지 재조회하지 않고, 성공 뒤 한 번씩만 받는다', async () => {
    const g = gate()
    const n = mockNotifications(async () => { await g.promise; return new HttpResponse(null, { status: 204 }) })
    const { qc, result } = await setup(n)
    result.current.archive.mutate()
    await waitFor(() => expect(result.current.archive.isPending).toBe(true))
    echo(qc, [31, 32])
    await wait(BATCH_WAIT_MS)
    expect(n).toEqual({ count: 0, list: 0 })
    g.open()
    await waitFor(() => expect(result.current.archive.isSuccess).toBe(true))
    await waitFor(() => expect(n).toEqual({ count: 1, list: 1 }))
    await wait(BATCH_WAIT_MS)
    expect(n).toEqual({ count: 1, list: 1 })
  })

  it('보관 실패(500) 때 요청 중 삼킨 반향이 있어도 목록·안 읽은 수를 다시 받는다', async () => {
    const g = gate()
    const n = mockNotifications(async () => { await g.promise; return new HttpResponse(null, { status: 500 }) })
    const { qc, result } = await setup(n)
    result.current.archive.mutate()
    await waitFor(() => expect(result.current.archive.isPending).toBe(true))
    echo(qc, [5])
    await wait(BATCH_WAIT_MS)
    expect(n).toEqual({ count: 0, list: 0 })
    g.open()
    await waitFor(() => expect(result.current.archive.isError).toBe(true))
    await waitFor(() => {
      expect(n.count).toBeGreaterThanOrEqual(1)
      expect(n.list).toBeGreaterThanOrEqual(1)
    })
  })

  it('보관 되돌리기(단건) 뒤 같은 id 반향이 와도 안 읽은 수·목록을 한 번씩만 받는다', async () => {
    const n = mockNotifications()
    const { qc, result } = await setup(n)
    result.current.unarchive.mutate(12)
    await waitFor(() => expect(result.current.unarchive.isSuccess).toBe(true))
    await waitFor(() => expect(n).toEqual({ count: 1, list: 1 }))
    echo(qc, [12])
    await wait(BATCH_WAIT_MS)
    expect(n).toEqual({ count: 1, list: 1 })
  })

  it('다른 탭의 읽음(다른 id) 반향은 다시 받는다', async () => {
    const n = mockNotifications()
    const { qc, result } = await setup(n)
    result.current.read.mutate(12)
    await waitFor(() => expect(result.current.read.isSuccess).toBe(true))
    await waitFor(() => expect(n).toEqual({ count: 1, list: 0 }))
    echo(qc, [99])
    await waitFor(() => expect(n).toEqual({ count: 2, list: 1 }))
  })

  it('내 읽음이 등록돼 있어도 새 알림(created) 이벤트는 다시 받는다', async () => {
    const n = mockNotifications()
    const { qc, result } = await setup(n)
    result.current.read.mutate(12)
    await waitFor(() => expect(result.current.read.isSuccess).toBe(true))
    await waitFor(() => expect(n).toEqual({ count: 1, list: 0 }))
    handleResourceEvent(qc, { resource: 'notification', op: 'created', ids: [12], actorId: 7, scopeType: 'user', scopeId: 7 })
    await waitFor(() => expect(n).toEqual({ count: 2, list: 1 }))
  })

  it('읽음 실패(500) 뒤에도 3초가 지나면 같은 id 반향을 다시 받는다', async () => {
    const n = mockNotifications(() => new HttpResponse(null, { status: 500 }))
    const { qc, result } = await setup(n)
    result.current.read.mutate(12)
    await waitFor(() => expect(result.current.read.isError).toBe(true))
    // 실패해도 onSettled 가 한 번 다시 받는다.
    await waitFor(() => expect(n).toEqual({ count: 1, list: 1 }))
    // 시각만 4초 앞당긴다 — MSW·실제 타이머는 그대로 둔다.
    const real = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(real + 4000)
    echo(qc, [12])
    await waitFor(() => expect(n).toEqual({ count: 2, list: 2 }))
  })

  // WP-2619 리뷰 후속 1: 서버가 바뀐 것 없음(changed 0·restoredIds [])이라 답하면 반향이 오지 않는다 — 등록을 바로 지워
  // 유예(3초) 동안 다른 탭의 같은 모양 변경을 삼키지 않는다.
  it('읽음 응답이 changed 0 이면 끝난 직후 같은 id 반향(다른 탭 변경)을 다시 받는다', async () => {
    const n = mockNotifications()
    server.use(http.post('/api/v1/notifications/:id/read', () => HttpResponse.json({ changed: 0 })))
    const { qc, result } = await setup(n)
    result.current.read.mutate(12)
    await waitFor(() => expect(result.current.read.isSuccess).toBe(true))
    await waitFor(() => expect(n).toEqual({ count: 1, list: 0 }))
    echo(qc, [12])
    await waitFor(() => expect(n).toEqual({ count: 2, list: 1 }))
  })

  it('읽음 응답이 changed 1 이면 같은 id 반향은 여전히 거른다', async () => {
    const n = mockNotifications()
    server.use(http.post('/api/v1/notifications/:id/read', () => HttpResponse.json({ changed: 1 })))
    const { qc, result } = await setup(n)
    result.current.read.mutate(12)
    await waitFor(() => expect(result.current.read.isSuccess).toBe(true))
    await waitFor(() => expect(n).toEqual({ count: 1, list: 0 }))
    echo(qc, [12])
    await wait(BATCH_WAIT_MS)
    expect(n).toEqual({ count: 1, list: 0 })
  })

  it('모두 읽음 응답이 changed 0 이면 끝난 직후 ids 빈 반향(다른 탭의 모두 읽음)을 다시 받는다', async () => {
    const n = mockNotifications()
    server.use(http.post('/api/v1/notifications/read-all', () => HttpResponse.json({ changed: 0 })))
    const { qc, result } = await setup(n)
    result.current.readAll.mutate()
    await waitFor(() => expect(result.current.readAll.isSuccess).toBe(true))
    await waitFor(() => expect(n).toEqual({ count: 1, list: 1 }))
    echo(qc, [])
    await waitFor(() => expect(n).toEqual({ count: 2, list: 2 }))
  })

  it('되돌리기 응답이 restoredIds 빈 목록이면 끝난 직후 같은 id 반향을 다시 받는다', async () => {
    const n = mockNotifications()
    server.use(http.post('/api/v1/notifications/unarchive', () => HttpResponse.json({ restoredIds: [] })))
    const { qc, result } = await setup(n)
    result.current.unarchive.mutate(12)
    await waitFor(() => expect(result.current.unarchive.isSuccess).toBe(true))
    await waitFor(() => expect(n).toEqual({ count: 1, list: 1 }))
    echo(qc, [12])
    await waitFor(() => expect(n).toEqual({ count: 2, list: 2 }))
  })

  // WP-2619 리뷰 후속 4: 홈 위젯 묶음 확인은 id 마다 POST 하되 안 읽은 수·목록은 한 번만 다시 받는다.
  it('묶음 읽음은 id 마다 POST 하고 안 읽은 수만 한 번 받고 목록은 다시 받지 않으며, 그 id 들의 반향도 거른다', async () => {
    const n = mockNotifications()
    const posted: string[] = []
    server.use(
      http.post('/api/v1/notifications/:id/read', ({ params }) => {
        posted.push(String(params.id))
        return HttpResponse.json({ changed: 1 })
      }),
    )
    const { qc, result } = await setup(n)
    result.current.readMany.mutate([1, 2, 3])
    await waitFor(() => expect(result.current.readMany.isSuccess).toBe(true))
    await waitFor(() => expect(n).toEqual({ count: 1, list: 0 }))
    expect(posted.sort()).toEqual(['1', '2', '3'])
    echo(qc, [1])
    echo(qc, [2])
    echo(qc, [3])
    await wait(BATCH_WAIT_MS)
    expect(n).toEqual({ count: 1, list: 0 })
  })

  it('묶음 읽음 중 일부가 실패하면 실패 토스트를 띄우고 한 번 다시 받는다', async () => {
    const n = mockNotifications()
    server.use(
      http.post('/api/v1/notifications/:id/read', ({ params }) =>
        params.id === '2' ? new HttpResponse(null, { status: 500 }) : HttpResponse.json({ changed: 1 }),
      ),
    )
    const toastError = vi.spyOn(await import('sonner').then((m) => m.toast), 'error')
    const { result } = await setup(n)
    result.current.readMany.mutate([1, 2])
    await waitFor(() => expect(result.current.readMany.isSuccess).toBe(true))
    await waitFor(() => expect(n).toEqual({ count: 1, list: 1 }))
    expect(toastError).toHaveBeenCalledWith('읽음 처리하지 못했습니다', { id: 'notification-read-error' })
  })

  it('묶음 읽음이 모두 실패하면 변경 실패(isError)로 끝나고 한 번 다시 받는다', async () => {
    const n = mockNotifications(() => new HttpResponse(null, { status: 500 }))
    const { result } = await setup(n)
    result.current.readMany.mutate([1, 2])
    await waitFor(() => expect(result.current.readMany.isError).toBe(true))
    await waitFor(() => expect(n).toEqual({ count: 1, list: 1 }))
  })

  it('묶음 읽음에서 4xx 로 실패한 id 는 반향을 기다리지 않는다(다른 탭 변경을 반영)', async () => {
    const n = mockNotifications()
    server.use(
      http.post('/api/v1/notifications/:id/read', ({ params }) =>
        params.id === '2' ? new HttpResponse(null, { status: 404 }) : HttpResponse.json({ changed: 1 }),
      ),
    )
    const { qc, result } = await setup(n)
    result.current.readMany.mutate([1, 2])
    await waitFor(() => expect(result.current.readMany.isSuccess).toBe(true))
    await waitFor(() => expect(n).toEqual({ count: 1, list: 1 }))
    echo(qc, [2])
    await waitFor(() => expect(n).toEqual({ count: 2, list: 2 }))
  })
})

describe('보관 성공 뒤 재조회 중 다른 탭 변경 반영 (WP-2784 리뷰 후속)', () => {
  it('보관 성공 직후 재조회가 끝나기 전에 온 다른 알림의 반향은 삼키지 않고 다시 받는다', async () => {
    const n = mockNotifications()
    const { qc, result } = await setup(n)
    // 성공 뒤 무효화 재조회(목록)를 붙잡아 onSuccess 가 돌려준 promise 가 끝나지 않은 동안을 만든다.
    const listGate = gate()
    server.use(http.get('/api/v1/notifications', async () => { n.list += 1; await listGate.promise; return HttpResponse.json([]) }))
    result.current.archive.mutate()
    // 보관 응답(archivedIds 31·32)은 왔고 목록 재조회가 붙잡혀 있다.
    await waitFor(() => expect(n.list).toBe(1))
    await waitFor(() => expect(n.count).toBe(1))
    // 다른 탭이 읽은 알림 99 의 반향 — 내 보관(31·32)과 무관하니 걸러지면 안 된다.
    echo(qc, [99])
    await waitFor(() => expect(n.count).toBe(2), { timeout: 2000 })
    listGate.open()
    await waitFor(() => expect(result.current.archive.isSuccess).toBe(true))
  })
})

describe('모두 읽음 mutateAsync 재진입 막기 (WP-2781 리뷰 후속)', () => {
  it('처리 중에 다시 부른 mutateAsync 는 요청을 보내지 않고 거절된다', async () => {
    const g = gate()
    let posts = 0
    mockNotifications(async () => { posts += 1; await g.promise; return new HttpResponse(null, { status: 204 }) })
    const n = { count: 0, list: 0 }
    const { result } = await setup(n)
    const first = result.current.readAll.mutateAsync(undefined)
    const second = result.current.readAll.mutateAsync(undefined)
    await expect(second).rejects.toThrow()
    g.open()
    await first
    expect(posts).toBe(1)
  })
})
