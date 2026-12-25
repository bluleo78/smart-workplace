// 편집 iframe 이 새 창으로 다시 뜬 것을 알아채는 공용 훅(WP-3478 의 판정을 WP-3488 에서 꺼냄) — HTML 문서 편집과 노트 HTML 블록이 함께 쓴다.
import { useCallback, useEffect, useRef } from 'react'

import { useLatest } from '@/hooks/useLatest'
import { htmlTextEditEventFromMessage } from '@/lib/htmlTextEdit'

/**
 * 셸이 바뀌어(폭이 lg 경계를 넘음) iframe 이 떼었다 붙으면 같은 요소에 새 창이 생기고 옛 기준 문서를 다시 로드한다. 통로는 붙일 때의 창만
 * 들으므로, 새 창의 글자 고치기 ready 를 여기서 받아 onReload 를 부른다. 처음 뜰 때(같은 창)의 ready 는 건드리지 않는다.
 * 돌려준 track 은 iframe 에 창이 붙을 때마다 부른다(정체 고정). 기준 창은 요소가 바뀔 때만 새로 적는다 — load 가 ready 보다 먼저 와
 * 새 창에 다시 붙여도 다시 로드한 것을 놓치지 않게.
 * 실측: 옮긴 iframe 의 load 는 Chromium·Firefox 에선 ready 뒤에 오지만 WebKit 은 load → ready 순서라, load 때 붙이는 화면은 ready 보다 먼저 새 창을 알린다.
 * track 은 그때(같은 요소에 기준과 다른 창) true 를 돌려준다 — 부르는 화면이 옛 기준 문서의 새 창에 통로를 붙이지 않을 수 있게.
 * enabled=false 면 message 를 듣지 않는다 — 글자 고치기를 켜지 않은 노트 블록마다 리스너가 붙지 않게. track 은 그동안에도 창을 견준다.
 * 전제: onReload 는 iframe 요소를 새로 만들어야 한다(key 바꾸기) — 안 그러면 기준 창이 그대로라 그 요소의 뒤 ready 마다 다시 불린다.
 */
export function useHtmlFrameReload(token: string, onReload: () => void, enabled = true) {
  // 붙인 iframe 과 그때의 창 — 창이 달라졌는지(다시 로드됐는지) 견준다.
  const attachedRef = useRef<{ el: HTMLIFrameElement; win: Window } | null>(null)
  const onReloadRef = useLatest(onReload)
  const track = useCallback((el: HTMLIFrameElement, win: Window) => {
    const attached = attachedRef.current
    if (attached?.el === el) return win !== attached.win
    attachedRef.current = { el, win }
    return false
  }, [])

  useEffect(() => {
    if (!enabled) return
    const onMessage = (event: MessageEvent) => {
      const attached = attachedRef.current
      const win = attached?.el.contentWindow
      if (!attached || !win || win === attached.win) return
      if (htmlTextEditEventFromMessage(event, win, token)?.event !== 'ready') return
      onReloadRef.current()
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [enabled, onReloadRef, token])

  return track
}
