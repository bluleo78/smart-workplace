// 편집 iframe 이 새 창으로 다시 뜬 것을 알아채는 훅(WP-3488) — 진짜 iframe 을 떼었다 붙여 새 창을 만들고 ready 메시지를 보낸다.
import { renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { HTML_TEXT_EDIT_MESSAGE } from '@/lib/htmlTextEdit'
import { moveIframe } from '@/test/kits/wiki/htmlEditFrame'

import { useHtmlFrameReload } from './useHtmlFrameReload'

const TOKEN = 'token-1'

/** 문서에 붙인 iframe — 붙어 있어야 contentWindow 가 있다. */
function mountFrame() {
  const el = document.createElement('iframe')
  document.body.appendChild(el)
  return el
}

/** iframe 의 창이 보낸 것처럼 ready 메시지를 상위 창에 보낸다. */
function sendReady(source: Window | null, token = TOKEN) {
  window.dispatchEvent(new MessageEvent('message', { source, data: { type: HTML_TEXT_EDIT_MESSAGE, token, event: 'ready' } }))
}

/** 훅을 띄우고 iframe 하나를 처음 알린 상태를 만든다. */
function setup() {
  const onReload = vi.fn()
  const hook = renderHook(() => useHtmlFrameReload(TOKEN, onReload))
  const el = mountFrame()
  expect(hook.result.current(el, el.contentWindow!)).toBe(false) // 처음 창
  return { onReload, el, track: hook.result.current, unmount: hook.unmount }
}

describe('useHtmlFrameReload', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('처음 붙은 창의 ready 는 다시 로드가 아니다', () => {
    const { onReload, el } = setup()
    sendReady(el.contentWindow)
    expect(onReload).not.toHaveBeenCalled()
  })

  it('iframe 이 새 창이 된 뒤 그 창의 ready 가 오면 부른다', () => {
    const { onReload, el } = setup()
    moveIframe(el)
    sendReady(el.contentWindow)
    expect(onReload).toHaveBeenCalledTimes(1)
  })

  it('load 가 먼저 와 새 창을 이미 알렸어도(track 다시 부름) ready 에서 부른다', () => {
    const { onReload, el, track } = setup()
    moveIframe(el)
    track(el, el.contentWindow!)
    sendReady(el.contentWindow)
    expect(onReload).toHaveBeenCalledTimes(1)
  })

  it('토큰이 다르거나 다른 창이 보낸 ready 는 무시한다', () => {
    const { onReload, el } = setup()
    moveIframe(el)
    sendReady(el.contentWindow, 'token-2')
    sendReady(mountFrame().contentWindow)
    expect(onReload).not.toHaveBeenCalled()
  })

  it('track 은 같은 요소에 기준과 다른 창이 붙었을 때만 다시 로드로 알려 준다', () => {
    const { el, track } = setup()
    expect(track(el, el.contentWindow!)).toBe(false)
    moveIframe(el)
    expect(track(el, el.contentWindow!)).toBe(true)
    const next = mountFrame()
    expect(track(next, next.contentWindow!)).toBe(false)
  })

  it('새 iframe 요소를 알리면 그 창이 기준이 된다', () => {
    const { onReload, el, track } = setup()
    moveIframe(el)
    const next = mountFrame()
    track(next, next.contentWindow!)
    sendReady(next.contentWindow)
    expect(onReload).not.toHaveBeenCalled()
    // 새 요소가 정말 기준이 됐는지 — 그 요소가 새 창이 되면 다시 로드로 알아챈다.
    moveIframe(next)
    sendReady(next.contentWindow)
    expect(onReload).toHaveBeenCalledTimes(1)
  })

  it('꺼진 동안은 message 를 듣지 않고, 켜면 그때부터 듣는다 — 붙은 창 기록은 꺼진 동안에도 이어진다', () => {
    const addSpy = vi.spyOn(window, 'addEventListener')
    const messageListeners = () => addSpy.mock.calls.filter(([type]) => type === 'message').length
    const onReload = vi.fn()
    const { result, rerender } = renderHook(({ on }) => useHtmlFrameReload(TOKEN, onReload, on), { initialProps: { on: false } })
    const el = mountFrame()
    result.current(el, el.contentWindow!)
    moveIframe(el)
    expect(result.current(el, el.contentWindow!)).toBe(true)
    sendReady(el.contentWindow)
    expect(messageListeners()).toBe(0)
    expect(onReload).not.toHaveBeenCalled()
    rerender({ on: true })
    expect(messageListeners()).toBe(1)
    sendReady(el.contentWindow)
    expect(onReload).toHaveBeenCalledTimes(1)
    addSpy.mockRestore()
  })

  it('내려가면 더 듣지 않는다', () => {
    const { onReload, el, unmount } = setup()
    moveIframe(el)
    unmount()
    sendReady(el.contentWindow)
    expect(onReload).not.toHaveBeenCalled()
  })
})
