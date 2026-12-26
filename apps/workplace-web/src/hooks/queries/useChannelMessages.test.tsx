// 채널 메시지 조회 끄기(WP-3635) — 비구성원인 동안에는 받아 둔 메시지·실패 기록을 비우고 다시 받지 않는다.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import type { ReactNode } from 'react'
import { describe, expect, it } from 'vitest'

import { gate } from '@/test/loadErrorRetry'
import { server } from '@/test/msw/server'

import { useChannelMessages } from './useChannelMessages'

const MESSAGES = '/api/v1/messaging/channels/7/messages'
const page = { items: [{ id: 1, content: '안녕' }], nextCursor: null }

/** 응답 상태를 차례로 돌려주는 핸들러를 걸고 훅을 띄운다. 마지막 상태는 그 뒤 요청에도 이어진다. */
function setup(...statuses: number[]) {
  const requests: string[] = []
  server.use(
    http.get(MESSAGES, ({ request }) => {
      requests.push(request.url)
      const status = statuses[Math.min(requests.length, statuses.length) - 1]
      return status === 200 ? HttpResponse.json(page) : new HttpResponse(null, { status })
    }),
  )
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  )
  const view = renderHook(({ enabled }) => useChannelMessages(7, enabled), {
    wrapper,
    initialProps: { enabled: true },
  })
  return { ...view, requests }
}

describe('useChannelMessages', () => {
  it('enabled 가 false 로 바뀌면 받아 둔 메시지를 비우고 다시 받지 않는다', async () => {
    const { result, rerender, requests } = setup(200)
    await waitFor(() => expect(result.current.isSuccess).toBe(true))

    rerender({ enabled: false })

    await waitFor(() => expect(result.current.data).toBeUndefined())
    expect(result.current.fetchStatus).toBe('idle')
    expect(requests).toHaveLength(1)
  })

  it('403 뒤 꺼졌다 켜지면 실패 기록 없이 새로 받는다', async () => {
    const { result, rerender, requests } = setup(403, 200)
    await waitFor(() => expect(result.current.isError).toBe(true))

    rerender({ enabled: false })
    await waitFor(() => expect(result.current.errorUpdateCount).toBe(0))

    rerender({ enabled: true })
    await waitFor(() => expect(result.current.data?.pages[0].items).toEqual(page.items))
    expect(result.current.errorUpdateCount).toBe(0)
    expect(requests).toHaveLength(2)
  })

  it('첫 요청이 가는 중에 꺼지면 늦게 온 응답이 캐시에 담기지 않는다', async () => {
    const held = gate()
    let answered = false
    const { result, rerender, requests } = setup(200)
    // setup 의 핸들러보다 앞에 두어 응답을 붙잡는다.
    server.use(
      http.get(MESSAGES, async ({ request }) => {
        requests.push(request.url)
        await held.promise
        answered = true
        return HttpResponse.json(page)
      }),
    )
    await waitFor(() => expect(requests).toHaveLength(1))

    rerender({ enabled: false })
    held.release()
    await waitFor(() => expect(answered).toBe(true))
    // 응답이 훅까지 닿을 틈을 준 뒤 부재를 본다.
    await new Promise((resolve) => setTimeout(resolve, 100))

    expect(result.current.data).toBeUndefined()
    expect(result.current.fetchStatus).toBe('idle')
    expect(requests).toHaveLength(1)
  })
})
