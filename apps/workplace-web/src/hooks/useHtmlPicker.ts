// HTML 요소 고르기 부모 쪽 훅(WP-1301) — iframe 안 고르기 스크립트(lib/htmlPicker)와 메시지를 주고받아 켜짐·고른 목록을 들고 있는다.
// 노트 HTML 블록과 HTML 문서 페이지(WP-1299 §6-3)가 함께 쓴다. 고른 목록(items)이 「AI로 고치기」(WP-1302)가 꺼내 쓰는 API 다.
import { useCallback, useRef, useState } from 'react'

import { useLatest } from '@/hooks/useLatest'
import { HTML_PICKER_MESSAGE, type HtmlPickerCommand, type HtmlPickerEvent, htmlPickerEventFromMessage, type PickedElement } from '@/lib/htmlPicker'

import { useFrameChannel } from './useFrameChannel'

export interface HtmlPicker {
  /** srcdoc 에 넣을 토큰(htmlPickerScript 인자) — 화면에 붙어 있는 동안 그대로다. */
  token: string
  /** 고르기가 켜져 있나(막대 단추 또는 iframe 안 ⌘/Ctrl+클릭). */
  enabled: boolean
  /** 고른 순서대로 — 칩 번호 = 순서 + 1. */
  items: PickedElement[]
  /** iframe 창이 붙으면 부른다 — 돌려준 함수로 뗀다(iframe 콜백 ref 의 정리 함수로 쓴다). */
  attach: (frameWindow: Window) => () => void
  setEnabled: (on: boolean) => void
  remove: (index: number) => void
  clear: () => void
  highlight: (index: number) => void
  /** 다음에 문서가 새로 뜰 때 고른 것을 풀지 않고 새 문서에서 다시 고른다 — 같은 내용으로 iframe 만 다시 띄우기 직전에 부른다(WP-3478). */
  keepOnReload: () => void
  /**
   * 같은 문서가 새 창으로 다시 뜬 것을 붙인 직후 부른다(WP-3488) — 고른 것이 있으면 다시 고르게 하고, 켜져만 있으면 다시 켠다.
   * 새 창의 ready 를 이미 놓쳤을 수 있어(Chromium·Firefox 는 ready 가 load 보다 먼저) 기다리지 않고 바로 보낸다.
   */
  resume: () => void
}

/** 새로 뜬 문서에 고르기 상태를 다시 보낸다 — 고른 것이 있으면 다시 고르게 하고(켜기도 함께 된다), 켜져만 있으면 다시 켠다. */
function replayPicks(send: (command: HtmlPickerCommand) => void, enabled: boolean, items: PickedElement[]) {
  if (items.length > 0) send({ cmd: 'restore', items })
  else if (enabled) send({ cmd: 'enable' })
}

/**
 * iframe 안 고르기 상태를 부모에 비춘다 — 원본은 iframe 이다(고른 요소가 거기 있다). 부모는 명령만 보내고 「state」 메시지로 따라간다.
 * - 문서가 새로 뜨면(소스가 바뀌어 iframe 이 다시 그려짐) 「ready」 가 오고 고른 것은 사라진다 — 켜져 있었으면 다시 켜 보낸다.
 *   다시 띄우기 전에 keepOnReload 를 불렀으면 고른 것을 지키고 새 문서에서 같은 경로로 다시 고른다(WP-3478).
 * - 보낸 창·토큰이 맞는 메시지만 받는다(htmlPickerEventFromMessage).
 * - iframe 안 Esc 는 한 단계씩(설계 §1): 고른 것 풀기는 iframe 이 스스로 하고, 고른 것 없이 누른 Esc 만 와서 고르기를 끈 뒤 onExit — 그다음(블록 선택 등)은 부르는 화면이 한다.
 */
export function useHtmlPicker({ onExit }: { onExit?: () => void } = {}): HtmlPicker {
  const [enabled, setEnabledState] = useState(false)
  const [items, setItems] = useState<PickedElement[]>([])
  const keepRef = useRef(false)
  // resume 을 부른 창의 ready 가 뒤늦게 오면(WebKit) 고른 것을 비우지 않는다 — 다음 창이 붙으면 지운다(소스가 바뀐 새 문서까지 이어지지 않게).
  const resumedRef = useRef(false)
  // 통로(토큰·창 붙이기·명령 보내기)는 공용 훅 — 처리기는 최신 렌더의 것을 부르므로 enabled·onExit 를 그대로 읽는다.
  const { token, send, attach: attachChannel } = useFrameChannel<HtmlPickerCommand, HtmlPickerEvent>(HTML_PICKER_MESSAGE, htmlPickerEventFromMessage, (msg, reply) => {
    if (msg.event === 'ready') {
      const keep = keepRef.current || resumedRef.current
      keepRef.current = false
      resumedRef.current = false
      if (!keep) setItems([])
      replayPicks(reply, enabled, keep ? items : [])
    } else if (msg.event === 'state') {
      setEnabledState(msg.enabled)
      setItems(msg.items)
    } else {
      // 고른 것 없이 누른 Esc — 고르기를 끄고(setEnabled(false) 와 같다) 부르는 화면에 알린다.
      setEnabledState(false)
      setItems([])
      reply({ cmd: 'disable' })
      onExit?.()
    }
  })

  const attach = useCallback(
    (win: Window) => {
      resumedRef.current = false
      return attachChannel(win)
    },
    [attachChannel],
  )
  const latest = useLatest({ enabled, items })
  const resume = useCallback(() => {
    resumedRef.current = true
    replayPicks(send, latest.current.enabled, latest.current.items)
  }, [latest, send])

  const setEnabled = useCallback(
    (on: boolean) => {
      // 화면은 바로 바꾸고 iframe 의 state 로 맞춘다 — 끄면 고른 것도 푼다.
      setEnabledState(on)
      if (!on) setItems([])
      send({ cmd: on ? 'enable' : 'disable' })
    },
    [send],
  )

  return {
    token,
    enabled,
    items,
    attach,
    setEnabled,
    remove: useCallback((index: number) => send({ cmd: 'remove', index }), [send]),
    clear: useCallback(() => send({ cmd: 'clear' }), [send]),
    highlight: useCallback((index: number) => send({ cmd: 'highlight', index }), [send]),
    keepOnReload: useCallback(() => {
      keepRef.current = true
    }, []),
    resume,
  }
}
