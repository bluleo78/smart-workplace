// @vitest-environment jsdom
// 푸시 REST 호출이 끊기 신호를 실제 요청에 넘기는지 — 넘기지 않으면 로그아웃이 나가 있는 요청을 끊지 못한다 (WP-3461).
import type { AxiosResponse, InternalAxiosRequestConfig } from 'axios'
import { beforeEach, describe, expect, test, vi } from 'vitest'

import { client } from './client'
import { pushApi } from './push'

/** 어댑터까지 온 요청을 잡는다 — 서버에 나가는 자리. */
const adapter = vi.fn(async (config: InternalAxiosRequestConfig) => {
  return { status: 204, statusText: 'No Content', data: {}, headers: {}, config } as AxiosResponse
})

beforeEach(() => {
  adapter.mockClear()
  client.defaults.adapter = adapter
})

const calls = {
  config: (signal: AbortSignal) => pushApi.config(signal),
  subscribe: (signal: AbortSignal) => pushApi.subscribe({ endpoint: 'https://push.example.test/sub/a' }, signal),
  unsubscribe: (signal: AbortSignal) => pushApi.unsubscribe('https://push.example.test/sub/a', signal),
}

describe.each(Object.entries(calls))('pushApi.%s (WP-3461)', (_name, call) => {
  test('받은 신호를 요청에 싣는다', async () => {
    const { signal } = new AbortController()
    await call(signal)
    expect(adapter.mock.calls[0][0].signal).toBe(signal)
  })

  test('끊긴 신호로 부르면 서버에 나가지 않고 실패한다', async () => {
    const abort = new AbortController()
    abort.abort()
    await expect(call(abort.signal)).rejects.toThrow('canceled')
    expect(adapter).not.toHaveBeenCalled()
  })
})

describe('pushApi.unsubscribe', () => {
  test('지울 endpoint 를 본문에 싣는다', async () => {
    await pushApi.unsubscribe('https://push.example.test/sub/a')
    const config = adapter.mock.calls[0][0]
    expect(config.method).toBe('delete')
    expect(JSON.parse(config.data as string)).toEqual({ endpoint: 'https://push.example.test/sub/a' })
  })
})
