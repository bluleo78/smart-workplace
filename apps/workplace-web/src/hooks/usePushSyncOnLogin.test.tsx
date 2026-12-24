// @vitest-environment jsdom
// 앱 진입 푸시 재등록의 다시 시도 (WP-3359) — 재등록 1회 시도(syncPushOnLogin)는 가짜로 두고 언제 몇 번 부르는지만 본다.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { emitIdentityChange } from '../lib/auth/identityChange'
import { PUSH_LOGOUT_KEY, type PushSyncResult } from '../lib/push/subscription'
import { pushKeys } from './queries/usePush'
import { usePushSyncOnLogin } from './usePushSyncOnLogin'

const syncPushOnLogin = vi.hoisted(() => vi.fn<(isCancelled: () => boolean) => Promise<PushSyncResult>>())
const abortPushRequests = vi.hoisted(() => vi.fn<() => void>())
vi.mock('../lib/push/subscription', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/push/subscription')>()),
  syncPushOnLogin,
  abortPushRequests,
}))

beforeEach(() => {
  vi.useFakeTimers()
  syncPushOnLogin.mockReset()
  abortPushRequests.mockReset()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

function renderSync({ userId }: { userId: number | undefined } = { userId: 1 }) {
  const qc = new QueryClient()
  const invalidate = vi.spyOn(qc, 'invalidateQueries')
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  const view = renderHook((id: number | undefined) => usePushSyncOnLogin(id), { initialProps: userId, wrapper })
  return { ...view, invalidate }
}

/** 가짜 시계를 ms 만큼 돌리며 그 사이의 비동기 작업까지 끝낸다. */
const advance = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
const goOnline = () => act(async () => void window.dispatchEvent(new Event('online')))

/** 끝나지 않은 시도 1건 — 돌려주는 함수로 결과를 정한다. */
function holdAttempt() {
  let resolve: (r: PushSyncResult) => void = () => {}
  syncPushOnLogin.mockReturnValueOnce(
    new Promise((r) => {
      resolve = r
    }),
  )
  return (r: PushSyncResult) => act(async () => resolve(r))
}

describe('usePushSyncOnLogin (WP-3359)', () => {
  test('성공하면 한 번만 시도한다', async () => {
    syncPushOnLogin.mockResolvedValue('done')
    const { invalidate } = renderSync()
    await advance(3_600_000)
    expect(syncPushOnLogin).toHaveBeenCalledTimes(1)
    expect(invalidate).not.toHaveBeenCalled()
  })

  test('사용자를 모르면 시도하지 않는다', async () => {
    renderSync({ userId: undefined })
    await advance(3_600_000)
    expect(syncPushOnLogin).not.toHaveBeenCalled()
  })

  test('실패하면 5초·30초·2분·10분 뒤에 다시 시도하고 10분 간격을 유지한다', async () => {
    syncPushOnLogin.mockResolvedValue('retry')
    renderSync()
    await advance(0)
    let calls = 1
    for (const delay of [5_000, 30_000, 120_000, 600_000, 600_000]) {
      await advance(delay - 1)
      expect(syncPushOnLogin).toHaveBeenCalledTimes(calls)
      await advance(1)
      calls += 1
      expect(syncPushOnLogin).toHaveBeenCalledTimes(calls)
    }
  })

  test('다시 시도가 성공하면 멈춘다', async () => {
    syncPushOnLogin.mockResolvedValueOnce('retry').mockResolvedValue('done')
    renderSync()
    await advance(3_600_000)
    expect(syncPushOnLogin).toHaveBeenCalledTimes(2)
  })

  test('실패하면 이 기기 구독 상태를 다시 읽게 한다', async () => {
    syncPushOnLogin.mockResolvedValue('retry')
    const { invalidate } = renderSync()
    // 첫 실패부터 — 서버 키 교체 중 실패하면 구독이 없어 스위치가 꺼짐으로 보여야 한다.
    await advance(0)
    expect(invalidate).toHaveBeenCalledTimes(1)
    expect(invalidate).toHaveBeenLastCalledWith({ queryKey: pushKeys.device })
    await advance(5_000)
    expect(invalidate).toHaveBeenCalledTimes(2)
  })

  test('로그아웃이 시작되면 user 가 비기 전이라도 다시 시도하지 않는다 (WP-3359)', async () => {
    syncPushOnLogin.mockResolvedValue('retry')
    renderSync()
    await act(() => vi.advanceTimersByTimeAsync(0))
    await act(async () => {
      emitIdentityChange()
      window.dispatchEvent(new Event('online'))
      await vi.advanceTimersByTimeAsync(3_600_000)
    })
    expect(syncPushOnLogin).toHaveBeenCalledTimes(1)
    // 같은 탭의 로그아웃은 푸시 정리를 기다린 뒤 AuthContext 가 끊는다 — 여기서 먼저 끊지 않는다 (WP-3461).
    expect(abortPushRequests).not.toHaveBeenCalled()
  })

  test('다른 탭에서 로그아웃하면 나가 있는 푸시 요청도 끊는다 (WP-3461)', () => {
    syncPushOnLogin.mockResolvedValue('done')
    renderSync()
    act(() => void window.dispatchEvent(new StorageEvent('storage', { key: 'other' })))
    expect(abortPushRequests).not.toHaveBeenCalled()
    act(() => void window.dispatchEvent(new StorageEvent('storage', { key: PUSH_LOGOUT_KEY })))
    expect(abortPushRequests).toHaveBeenCalledTimes(1)
  })

  test('다른 사용자가 다른 탭에서 로그아웃하면 끊지도 멈추지도 않는다 (WP-3461)', async () => {
    syncPushOnLogin.mockResolvedValue('retry')
    renderSync()
    await act(() => vi.advanceTimersByTimeAsync(0))
    const logoutOf = (newValue: string) =>
      act(() => void window.dispatchEvent(new StorageEvent('storage', { key: PUSH_LOGOUT_KEY, newValue })))
    logoutOf('1000:2')
    expect(abortPushRequests).not.toHaveBeenCalled()
    await advance(5_000)
    expect(syncPushOnLogin).toHaveBeenCalledTimes(2)
    // 같은 사용자의 로그아웃이면 끊고 멈춘다.
    logoutOf('1001:1')
    expect(abortPushRequests).toHaveBeenCalledTimes(1)
    await advance(3_600_000)
    expect(syncPushOnLogin).toHaveBeenCalledTimes(2)
  })

  test('다른 탭에서 로그아웃하면 남은 재시도를 버린다 (WP-3359)', async () => {
    syncPushOnLogin.mockResolvedValue('retry')
    renderSync()
    await act(() => vi.advanceTimersByTimeAsync(0))
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: PUSH_LOGOUT_KEY }))
      window.dispatchEvent(new Event('online'))
      await vi.advanceTimersByTimeAsync(3_600_000)
    })
    expect(syncPushOnLogin).toHaveBeenCalledTimes(1)
  })

  test('기다리는 중에 네트워크가 돌아오면 바로 다시 시도한다', async () => {
    syncPushOnLogin.mockResolvedValue('retry')
    renderSync()
    await advance(1_000)
    await goOnline()
    expect(syncPushOnLogin).toHaveBeenCalledTimes(2)
    // 앞서 예약한 타이머는 버린다 — 원래 5초 시점에 한 번 더 부르지 않는다.
    await advance(4_000)
    expect(syncPushOnLogin).toHaveBeenCalledTimes(2)
  })

  test('시도 중에 네트워크가 돌아와도 겹쳐 시도하지 않는다', async () => {
    holdAttempt()
    renderSync()
    await goOnline()
    expect(syncPushOnLogin).toHaveBeenCalledTimes(1)
  })

  test('사용자가 바뀌면 예약을 버리고 이전 시도를 취소한다', async () => {
    syncPushOnLogin.mockResolvedValue('retry')
    const { rerender } = renderSync()
    await advance(0)
    rerender(2)
    await advance(0)
    expect(syncPushOnLogin).toHaveBeenCalledTimes(2)
    expect(syncPushOnLogin.mock.calls[0][0]()).toBe(true)
    expect(syncPushOnLogin.mock.calls[1][0]()).toBe(false)
    // 새 사용자의 예약 하나만 남는다.
    await advance(5_000)
    expect(syncPushOnLogin).toHaveBeenCalledTimes(3)
  })

  test('화면이 내려가면 예약을 버리고 진행 중인 시도를 취소한다', async () => {
    const finish = holdAttempt()
    const { unmount, invalidate } = renderSync()
    unmount()
    expect(syncPushOnLogin.mock.calls[0][0]()).toBe(true)
    await finish('retry')
    await advance(3_600_000)
    await goOnline()
    expect(syncPushOnLogin).toHaveBeenCalledTimes(1)
    expect(invalidate).not.toHaveBeenCalled()
  })
})
