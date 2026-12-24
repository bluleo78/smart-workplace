// HTML 편집 iframe(HTML 문서 「편집」·노트 HTML 블록 「글자 고치기」) 테스트 도우미 — 창이 바뀌는 것과 고르기 스크립트의 메시지를 흉내 낸다(WP-3478·WP-3488).
import { act } from '@testing-library/react'
import { expect } from 'vitest'

/** 셸이 바뀔 때처럼 iframe 을 떼었다 붙인다(useNodeBridge) — 브라우저는 같은 요소를 새 창(contentWindow)으로 다시 로드한다. */
export function moveIframe(iframe: HTMLIFrameElement) {
  const before = iframe.contentWindow
  const parent = iframe.parentElement!
  const next = iframe.nextSibling
  iframe.remove()
  parent.insertBefore(iframe, next)
  expect(iframe.contentWindow).not.toBe(before) // 이 전제가 깨지면 테스트가 뜻을 잃는다
}

/** 그 iframe 의 고르기 스크립트가 보낸 것처럼 알린다 — 글자 고치기 스크립트도 토큰을 실어, 고르기 스크립트의 것을 짚어 읽는다. */
export function sendPickerMessage(iframe: HTMLIFrameElement, data: Record<string, unknown>) {
  const token = /<script data-wp-html-picker[^>]*>[\s\S]*?var TOKEN="([^"]+)"/.exec(iframe.getAttribute('srcdoc') ?? '')![1]
  act(() => {
    window.dispatchEvent(new MessageEvent('message', { source: iframe.contentWindow, data: { type: 'wp-html-picker', token, ...data } }))
  })
}
