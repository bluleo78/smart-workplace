// 작업 기록을 남기면 사이클 화면 집계(cycleProgress)도 무효화된다(WP-2308).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'

import { issueWorklogsApi } from '../../api/issueWorklogs'
import { useCreateWorklog } from './useIssueWorklogs'

vi.mock('../../api/issueWorklogs', () => ({ issueWorklogsApi: { create: vi.fn(() => Promise.resolve({ data: {} })) } }))

describe('useCreateWorklog 무효화 (WP-2308)', () => {
  it('성공하면 같은 프로젝트의 cycleProgress 만 무효화한다', async () => {
    const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } })
    qc.setQueryData(['cycleProgress', 'WP'], [])
    qc.setQueryData(['cycleProgress', 'OTHER'], [])
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    const { result } = renderHook(() => useCreateWorklog('WP', 1), { wrapper })
    await act(async () => { await result.current.mutateAsync({ minutes: 30 } as never) })
    expect(issueWorklogsApi.create).toHaveBeenCalled()
    expect(qc.getQueryState(['cycleProgress', 'WP'])?.isInvalidated).toBe(true)
    expect(qc.getQueryState(['cycleProgress', 'OTHER'])?.isInvalidated).toBe(false)
  })
})
