// 홈 대화 요약 조회(WP-3632) — 다시 받기가 한 번 일시 실패해도 앱 기본 재시도로 이어져 위젯이 실패 안내로 바뀌지 않는다.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { expect, it, vi } from 'vitest'

vi.mock('../../api/messagingSummary', () => ({ messagingSummaryApi: { get: vi.fn() } }))

import { messagingSummaryApi } from '../../api/messagingSummary'
import { shouldRetryQuery } from '../../lib/queryRetry'
import { useMessagingSummary } from './useMessagingSummary'

it('다시 받기가 한 번 실패하면 앱 기본 재시도를 따라 새 값을 받고 실패로 바뀌지 않는다', async () => {
  const get = vi.mocked(messagingSummaryApi.get)
  get.mockResolvedValueOnce({ unreadConversationCount: 0 } as never)
  // 앱(main.tsx)처럼 기본 재시도를 켠 클라이언트 — 대기 시간만 없앤다.
  const qc = new QueryClient({ defaultOptions: { queries: { retry: shouldRetryQuery, retryDelay: 0 } } })
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  const sawError: boolean[] = []
  const { result } = renderHook(
    () => {
      const q = useMessagingSummary()
      sawError.push(q.isError)
      return q
    },
    { wrapper },
  )
  await waitFor(() => expect(result.current.data?.unreadConversationCount).toBe(0))

  get.mockRejectedValueOnce(new Error('502')).mockResolvedValueOnce({ unreadConversationCount: 1 } as never)
  await act(() => qc.invalidateQueries({ queryKey: ['messaging-summary'], exact: true }))

  await waitFor(() => expect(result.current.data?.unreadConversationCount).toBe(1))
  expect(sawError).not.toContain(true)
})
