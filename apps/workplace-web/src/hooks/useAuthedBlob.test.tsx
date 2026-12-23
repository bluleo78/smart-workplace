// 인증 첨부 원본 훅(WP-3282) — 채널 목록이 먼 행을 언마운트했다 다시 그려도 원본을 다시 받지 않고, objectURL 이 새지 않는지 본다.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, renderHook, waitFor } from '@testing-library/react'
import { type ReactNode, StrictMode } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { useAuthedBlob } from './useAuthedBlob'

let client: QueryClient
const created: string[] = []
const revoked: string[] = []

const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
const fetchOk = () => vi.fn(async () => new Blob(['x']))

function mount(key: string | null, fetchBlob: () => Promise<Blob>) {
  return renderHook(({ k }) => useAuthedBlob(k, fetchBlob), { wrapper, initialProps: { k: key } })
}

describe('useAuthedBlob', () => {
  beforeEach(() => {
    client = new QueryClient()
    created.length = 0
    revoked.length = 0
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => {
      const url = `blob:${created.length + 1}`
      created.push(url)
      return url
    })
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation((url) => void revoked.push(url))
  })
  afterEach(() => {
    client.clear()
    vi.restoreAllMocks()
  })

  test('언마운트 뒤 다시 마운트하면 원본을 다시 받지 않고, objectURL 은 거둔 뒤 새로 만든다', async () => {
    const fetchBlob = fetchOk()
    const first = mount('a', fetchBlob)
    await waitFor(() => expect(first.result.current.url).toBe('blob:1'))
    first.unmount()
    expect(revoked).toEqual(['blob:1'])
    const second = mount('a', fetchBlob)
    expect(second.result.current.url).toBe('blob:2')
    expect(fetchBlob).toHaveBeenCalledTimes(1)
  })

  test('캐시가 있으면 첫 칠하기 전에 url 이 있다', async () => {
    const fetchBlob = fetchOk()
    const first = mount('a', fetchBlob)
    await waitFor(() => expect(first.result.current.url).not.toBeNull())
    first.unmount()

    function Probe() {
      return <span>{useAuthedBlob('a', fetchBlob).url ?? '자리표시자'}</span>
    }
    // act 를 거치지 않는 동기 렌더 — 칠하기 전에 끝나는 작업(레이아웃 효과)만 반영된다.
    const g = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
    const env = g.IS_REACT_ACT_ENVIRONMENT
    g.IS_REACT_ACT_ENVIRONMENT = false
    const host = document.createElement('div')
    const root = createRoot(host)
    try {
      flushSync(() =>
        root.render(
          <QueryClientProvider client={client}>
            <Probe />
          </QueryClientProvider>,
        ),
      )
      expect(host.textContent).toBe('blob:2')
    } finally {
      root.unmount()
      g.IS_REACT_ACT_ENVIRONMENT = env
    }
  })

  test('대상이 바뀌면 이전 url 을 바로 버리고 새로 받는다', async () => {
    const fetchBlob = fetchOk()
    const view = mount('a', fetchBlob)
    await waitFor(() => expect(view.result.current.url).toBe('blob:1'))
    view.rerender({ k: 'b' })
    expect(view.result.current.url).toBeNull()
    await waitFor(() => expect(view.result.current.url).toBe('blob:2'))
    expect(fetchBlob).toHaveBeenCalledTimes(2)
    expect(revoked).toEqual(['blob:1'])
  })

  test('key 가 null 이면 요청하지 않는다', () => {
    const fetchBlob = fetchOk()
    const view = mount(null, fetchBlob)
    expect(view.result.current).toMatchObject({ url: null, error: false })
    expect(fetchBlob).not.toHaveBeenCalled()
  })

  test('실패하면 다시 시도하지 않고 error', async () => {
    const fetchBlob = vi.fn(async () => Promise.reject(new Error('404')))
    const view = mount('a', fetchBlob)
    await waitFor(() => expect(view.result.current.error).toBe(true))
    expect(view.result.current.url).toBeNull()
    expect(fetchBlob).toHaveBeenCalledTimes(1)
  })

  test('StrictMode 에서도 만든 objectURL 이 모두 거둬진다', async () => {
    const fetchBlob = fetchOk()
    function Probe() {
      return <span>{useAuthedBlob('a', fetchBlob).url}</span>
    }
    const tree = (
      <StrictMode>
        <QueryClientProvider client={client}>
          <Probe />
        </QueryClientProvider>
      </StrictMode>
    )
    const first = render(tree)
    await waitFor(() => expect(first.container.textContent).toMatch(/^blob:/))
    expect(revoked).not.toContain(first.container.textContent)
    first.unmount()
    // 캐시가 있는 채 다시 마운트 — 효과를 두 번 도는 경로.
    const second = render(tree)
    expect(revoked).not.toContain(second.container.textContent)
    second.unmount()
    expect([...revoked].sort()).toEqual([...created].sort())
    expect(fetchBlob).toHaveBeenCalledTimes(1)
  })
})
