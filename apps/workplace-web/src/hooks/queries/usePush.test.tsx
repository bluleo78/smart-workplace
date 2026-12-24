// @vitest-environment jsdom
// 푸시 켜기 뮤테이션의 실패 안내 — 로그아웃으로 끊긴 켜기는 조용히 끝난다 (WP-3461).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { toast } from 'sonner'
import { afterEach, describe, expect, test, vi } from 'vitest'

import { enablePush, PUSH_ABORTED } from '../../lib/push/subscription'
import { useEnablePush } from './usePush'

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock('../../lib/push/subscription', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/push/subscription')>()),
  enablePush: vi.fn(),
}))

afterEach(() => {
  vi.clearAllMocks()
})

/** 켜기를 주어진 오류로 실패시키고 뮤테이션이 끝날 때까지 기다린다. */
async function failEnable(message: string) {
  vi.mocked(enablePush).mockRejectedValue(new Error(message))
  const qc = new QueryClient()
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  const { result } = renderHook(() => useEnablePush(), { wrapper })
  act(() => result.current.mutate({ vapidPublicKey: 'k', permission: Promise.resolve('granted') }))
  await waitFor(() => expect(result.current.isError).toBe(true))
}

describe('useEnablePush 실패 안내 (WP-3461)', () => {
  test('로그아웃으로 끊긴 켜기는 오류 토스트를 띄우지 않는다', async () => {
    await failEnable(PUSH_ABORTED)
    expect(toast.error).not.toHaveBeenCalled()
  })

  test('그 밖의 실패는 오류 토스트를 띄운다', async () => {
    await failEnable('boom')
    expect(toast.error).toHaveBeenCalledTimes(1)
  })
})
