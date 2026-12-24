// Microsoft 로그인 결과 수신 훅(WP-3420) — 중복 판정이 ok 와 state 를 함께 보는지 확인한다.
import { renderHook } from '@testing-library/react'
import { describe, expect, test, vi } from 'vitest'

import { M365_OAUTH_SOURCE, useM365OAuthResult } from './m365-oauth'

/** 동일 출처 message 를 보낸다 — jsdom 의 postMessage 는 origin 이 비어 훅이 버리므로 이벤트를 직접 만든다. */
function send(state?: string) {
  window.dispatchEvent(
    new MessageEvent('message', {
      data: { source: M365_OAUTH_SOURCE, ok: true, ...(state !== undefined && { state }) },
      origin: window.location.origin,
    }),
  )
}

describe('useM365OAuthResult 중복 판정', () => {
  test('같은 state 의 같은 결과가 거듭 오면 한 번만 부른다', () => {
    const onResult = vi.fn()
    renderHook(() => useM365OAuthResult(onResult))
    send('a')
    send('a')
    expect(onResult).toHaveBeenCalledTimes(1)
  })

  test('state 가 없는 결과도 한 번만 전달하고 중복은 버린다', () => {
    const onResult = vi.fn()
    renderHook(() => useM365OAuthResult(onResult))
    send()
    send()
    expect(onResult).toHaveBeenCalledTimes(1)
  })

  test('state 가 다르면 바로 이어 와도 각각 부른다', () => {
    const onResult = vi.fn()
    renderHook(() => useM365OAuthResult(onResult))
    send('a')
    send('b')
    expect(onResult).toHaveBeenCalledTimes(2)
  })
})
