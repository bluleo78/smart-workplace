// HTML 「글자 고치기」 부모 쪽 훅(WP-1309) — iframe 안 글자 고치기 스크립트(lib/htmlTextEdit)와 메시지를 주고받아 고친 것을 모으고,
// 붙여넣기를 정리기로 걸러 돌려준다. HTML 문서 페이지의 「편집」과 노트 HTML 블록의 「글자 고치기」가 함께 쓴다.
// 모은 것을 원본에 되돌리는 일(prepareHtmlTextEdit 의 apply)은 부르는 화면이 한다 — 기준 원본(편집 화면을 띄운 소스)을 그 화면이 쥐고 있다.
import { useCallback, useEffect, useRef } from 'react'

import { HTML_TEXT_EDIT_MESSAGE, type HtmlTextEditCommand, type HtmlTextEditEvent, htmlTextEditEventFromMessage } from '@/lib/htmlTextEdit'
import { type HtmlTextEdit, plainTextToHtml, sanitizeEditedHtml } from '@/lib/htmlTextEditSource'

import { useFrameChannel } from './useFrameChannel'
import { useLatest } from './useLatest'

/** flush 가 iframe 의 답을 기다리는 시간(ms) 기본값 — iframe 이 없어졌거나 멈춰도 「저장」이 묶이지 않게. 넘으면 complete=false 로 지금까지 받은 것을 돌려준다. */
export const HTML_TEXT_EDIT_FLUSH_TIMEOUT_MS = 500
/**
 * 기다리는 시간이 지난 뒤 더 주는 여유(ms, WP-3505) — 같은 프로세스의 iframe 이 부모까지 멈췄다 풀리면, 밀린 타이머가 이미 와 있는 답보다
 * 먼저 울린다. 그 답을 받을 틈을 준다.
 */
const FLUSH_ANSWER_GRACE_MS = 100
/** waitMs 를 주지 않은 flush 가 답을 포기할 때까지 걸리는 시간(ms). */
export const HTML_TEXT_EDIT_FLUSH_GIVE_UP_MS = HTML_TEXT_EDIT_FLUSH_TIMEOUT_MS + FLUSH_ANSWER_GRACE_MS
/** 입력이 이만큼(ms) 쉬면 모은 것을 onChange 로 알린다 — 글자마다 원본에 되돌려 직렬화하지 않게. */
export const HTML_TEXT_EDIT_IDLE_MS = 300
/** 쉬지 않고 쳐도 이 간격(ms)에 한 번은 알린다 — 화면이 모르는 글이 오래 쌓이면 권한을 잃을 때 화면을 지키지 못한다(WP-3477). */
export const HTML_TEXT_EDIT_MAX_WAIT_MS = 1000

/** flush 의 결과 — edits 는 지금까지 고친 것 전부, complete 는 iframe 에 남은 입력이 없다고 볼 수 있는지(false 면 답을 못 받았다, WP-3505). */
export interface HtmlTextEditFlush {
  edits: HtmlTextEdit[]
  complete: boolean
}

/** flush 한 것을 되돌린 원본 — complete 의 뜻은 {@link HtmlTextEditFlush} 와 같다(WP-3505). */
export interface HtmlFlushedSource {
  html: string
  complete: boolean
}

/** 답을 기다리는 flush 하나 — 답은 번호로 짝짓는다. */
interface PendingFlush {
  /** 물어본 iframe 창 — 그 문서가 뜨면(ready) 같은 번호로 다시 묻는다. */
  frame: Window
  /** 풀어 준다 — answered 는 iframe 의 답으로 풀리는지. 답이 아니면 그 창에서 메시지를 받은 적이 없을 때만 빠진 입력이 없다고 본다. */
  finish: (answered: boolean) => void
}

export interface HtmlTextEditor {
  /** srcdoc 에 넣을 토큰(htmlTextEditScript 인자) — 화면에 붙어 있는 동안 그대로다. */
  token: string
  /** iframe 창이 붙으면 부른다 — 돌려준 함수로 뗀다. */
  attach: (frameWindow: Window) => () => void
  /** 고르기 중엔 멈춘다 — 점선·편집을 끄고 클릭을 고르기에 넘긴다. */
  setPaused: (paused: boolean) => void
  /**
   * iframe 에 남은 입력(아직 부모에 닿지 않은 것)을 받아 지금까지 고친 것 전부(ref 별 최신, 처음 받은 순서)를 돌려준다 — 「저장」·「소스」 전환 전에 부른다.
   * waitMs 안에 그 flush 의 답이 없으면 complete=false — 다만 그 창에서 아무 메시지도 받은 적이 없으면(문서가 아직 뜨기 전) 잃을 입력이 없어 true.
   * reset 으로 먼저 풀릴 때도 같다. 물을 창이 없으면 더 올 답이 없어 complete=true.
   */
  flush: (waitMs?: number) => Promise<HtmlTextEditFlush>
  /** 모은 것을 비운다 — 기준 원본이 바뀌어 편집 화면을 다시 띄울 때. 기다리던 flush 는 비우기 전 목록으로 바로 풀고(WP-3478), 미룬 알림은 버린다(WP-3505). */
  reset: () => void
  /** 창에 초점을 돌려준 뒤 고치던 요소에도 초점을 돌려 달라고 iframe 에 청한다(WP-3593). */
  refocus: () => void
  /**
   * iframe 이 load 될 때마다 그 창으로 부른다. 처음 띄운 문서의 load 면 아무것도 바꾸지 않는다 — 그 직후 문서가 바빠도 남은 입력을 놓치지 않게.
   * 문서가 스스로 다른 화면으로 바뀐 load(이동·document.write)면 그 창을 「메시지를 받기 전」으로 되돌리고 새 문서에 묻는다. 새 문서에 글자 고치기 스크립트가 없으면
   * 답이 없고, 그 창의 flush 는 답을 못 받아도 complete=true 다 — 입력은 칠 때마다 받았으니 빠진 것이 없고, 아니면 「저장」이 계속 막힌다(WP-3505).
   */
  frameLoaded: (frameWindow: Window | null) => void
  /** 받았지만 아직 onChange 로 알리지 않은 것이 있으면 지금 알린다(없으면 아무것도 안 함) — 화면을 떠나거나 iframe 을 다시 띄우기 직전에 부른다(WP-3505). */
  emitPending: () => void
}

/**
 * 글자 고치기 상태를 iframe 에서 부모로 비춘다 — 원본은 iframe 이다(고친 요소가 거기 있다). iframe 은 지난번 뒤 바뀐 요소만 보내므로 ref 별로 합친다(덮어 쓴다).
 * - onChange: 모은 전부를 넘긴다 — 화면은 원본에 되돌려 임시 저장·동기화로 보낸다. iframe 은 입력마다 바로 보내고 모으기는 여기서 한다(WP-3505):
 *   새 묶음의 첫 입력은 바로(화면이 「고침」을 곧바로 알게), 그 뒤는 입력이 {@link HTML_TEXT_EDIT_IDLE_MS} 쉴 때, 쉬지 않아도 {@link HTML_TEXT_EDIT_MAX_WAIT_MS} 마다.
 *   flush 가 끝날 때는 미룬 것을 먼저 알린다. 부모가 늘 최신 입력을 쥐므로 화면을 떠날 때 iframe 없이 동기로 넘길 수 있다(emitPending).
 *   새로 받은 것이 없으면 같은 항목 객체가 그대로 가므로 받는 쪽(prepareHtmlTextEdit 의 apply)이 다시 직렬화하지 않는다.
 * - onInput: 입력을 받은 그때 알린다(모으기 전). flush 의 답을 기다리는 동안 온 것은 앞서 친 글자가 늦게 온 것이라 알리지 않는다(WP-3641).
 * - 붙여넣기: 클립보드 HTML(없으면 글자)을 정리기로 걸러 iframe 에 넣으라고 돌려준다 — 정리는 부모만 한다(iframe 안 스크립트를 믿지 않는다).
 * - 문서가 새로 뜨면(ready) 멈춤 상태를 다시 보낸다. 받은 것은 그대로 둔다 — 같은 기준 원본에서 고친 것이고 새 문단 id 는 문서마다 달라 겹치지 않는다.
 */
export function useHtmlTextEdit({
  onChange,
  onInput,
}: { onChange?: (edits: HtmlTextEdit[]) => void; onInput?: () => void } = {}): HtmlTextEditor {
  const editsRef = useRef(new Map<string, HtmlTextEdit>())
  const pausedRef = useRef(false)
  // 답을 기다리는 flush(번호별)·마지막으로 쓴 번호·지금 붙은 iframe 창.
  const pendingRef = useRef(new Map<number, PendingFlush>())
  const flushIdRef = useRef(0)
  const frameRef = useRef<Window | null>(null)
  // 메시지를 받은 적이 있는 창 — 글자 고치기 스크립트는 문서 맨 뒤에 있어, 받기 전(느린 CDN 스크립트 등)에는 고칠 수 없고 잃을 입력도 없다(WP-3505).
  // 창마다 적으므로 새 창은 저절로 「받기 전」이고, 같은 창을 다시 붙이거나 reset 해도 지우지 않는다(문서가 다른 화면으로 바뀔 때만 — frameLoaded·rewritten) — 그 창의 문서에 남은 입력을 놓치지 않게.
  const heardRef = useRef(new WeakSet<Window>())
  // 다음 load 가 다른 문서의 것인 창 — 이미 load 됐거나, load 전에 문서가 떠났다(leave).
  const nextLoadIsNewDocRef = useRef(new WeakSet<Window>())
  // 모은 것 전부 — ref 별 최신, 처음 받은 순서(새 문단이 앞 문단 뒤에 오게).
  const edits = useCallback(() => Array.from(editsRef.current.values()), [])

  // 미룬 알림의 타이머(있으면 아직 알리지 않은 것이 있다)와 마지막으로 알린 시각.
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const notifiedAtRef = useRef<number | null>(null)
  // 타이머·emitPending 이 늘 최신 콜백을 부르게.
  const onChangeRef = useLatest(onChange)
  const onInputRef = useLatest(onInput)
  const dropPending = useCallback(() => {
    clearTimeout(timerRef.current)
    timerRef.current = undefined
  }, [])
  const notify = useCallback(() => {
    // 콜백 안에서 reset 이 불릴 수 있어 상태를 먼저 정리한다.
    dropPending()
    notifiedAtRef.current = Date.now()
    onChangeRef.current?.(edits())
  }, [dropPending, edits, onChangeRef])
  const emitPending = useCallback(() => {
    if (timerRef.current !== undefined) notify()
  }, [notify])
  // 받은 입력을 언제 알릴지 정한다.
  const schedule = useCallback(() => {
    const now = Date.now()
    const last = notifiedAtRef.current
    if (last == null || (timerRef.current === undefined && now - last > HTML_TEXT_EDIT_IDLE_MS)) {
      notify()
      return
    }
    dropPending()
    timerRef.current = setTimeout(notify, Math.max(0, Math.min(HTML_TEXT_EDIT_IDLE_MS, last + HTML_TEXT_EDIT_MAX_WAIT_MS - now)))
  }, [dropPending, notify])
  // 훅이 사라지면 타이머만 지운다 — 떠나며 알릴 것은 화면이 그 전에(layout effect) emitPending 으로 넘긴다.
  useEffect(() => dropPending, [dropPending])

  const { token, send, attach: attachChannel, connected } = useFrameChannel<HtmlTextEditCommand, HtmlTextEditEvent>(
    HTML_TEXT_EDIT_MESSAGE,
    htmlTextEditEventFromMessage,
    (msg, reply) => {
      if (msg.event === 'leave') {
        // 여기서 「받은 적 있음」을 지우지 않는다 — iframe 을 옮겨 붙일 때도 옛 문서가 떠나는데, 그 창에는 받지 못한 입력이 남았을 수 있다.
        if (frameRef.current) nextLoadIsNewDocRef.current.add(frameRef.current)
        return
      }
      if (msg.event === 'rewritten') {
        // 같은 창에서 문서만 사라졌다 — 이 알림은 새 문서의 load 보다 늦게 올 수도 있어 load 를 기다리지 않고 바로 되돌린다.
        if (frameRef.current) heardRef.current.delete(frameRef.current)
        return
      }
      if (frameRef.current) heardRef.current.add(frameRef.current)
      if (msg.event === 'ready') {
        if (pausedRef.current) reply({ cmd: 'pause' })
        // 문서가 뜨기 전에 보낸 flush 는 iframe 이 받지 못했다 — 이 창에 보내 아직 기다리는 것을 같은 번호로 다시 묻는다(WP-3505).
        for (const [id, pending] of pendingRef.current) if (pending.frame === frameRef.current) reply({ cmd: 'flush', id })
      } else if (msg.event === 'paste') {
        const html = msg.html ? sanitizeEditedHtml(msg.html) : plainTextToHtml(msg.text)
        if (html) reply({ cmd: 'insert', html })
      } else {
        for (const item of msg.items) editsRef.current.set(item.ref, item)
        if (msg.items.length > 0) {
          if (pendingRef.current.size === 0) onInputRef.current?.()
          schedule()
        }
        // flush 의 답만 그 번호의 flush 를 푼다 — 보통 입력 뒤에는 글자가 더 있을 수 있다(WP-3505). 없는 번호(시간 초과한 것)면 풀 것이 없다.
        const pending = msg.flushed === undefined ? undefined : pendingRef.current.get(msg.flushed)
        if (pending) {
          // 화면이 고친 것을 알고 나서 「저장」이 이어지게 먼저 알린다.
          emitPending()
          pending.finish(true)
        }
      }
    },
  )

  const setPaused = useCallback(
    (paused: boolean) => {
      pausedRef.current = paused
      // 고르기·AI 가 방금 고친 글자까지 보게 먼저 알린다.
      if (paused) emitPending()
      send({ cmd: paused ? 'pause' : 'resume' })
    },
    [emitPending, send],
  )

  // 붙은 창을 적어 둔다 — flush 를 어느 창에 보냈는지 가린다.
  const attach = useCallback(
    (frameWindow: Window) => {
      frameRef.current = frameWindow
      return attachChannel(frameWindow)
    },
    [attachChannel],
  )

  const frameLoaded = useCallback(
    (frameWindow: Window | null) => {
      // iframe 이 옮겨져 새 창이 되면 그 load 가 새 창을 붙이기 전에 올 수 있다 — 옛 창의 표시를 지우지 않는다.
      if (!frameWindow || frameWindow !== frameRef.current) return
      if (nextLoadIsNewDocRef.current.has(frameWindow)) {
        heardRef.current.delete(frameWindow)
        // 새 문서의 ready 는 load 보다 먼저 왔을 수도 있어 다시 묻는다. 기다리는 것이 없는 번호의 flush 라 답은 「받은 적 있음」만 남긴다.
        send({ cmd: 'flush', id: ++flushIdRef.current })
      }
      nextLoadIsNewDocRef.current.add(frameWindow)
    },
    [send],
  )

  const flush = useCallback(
    (waitMs = HTML_TEXT_EDIT_FLUSH_TIMEOUT_MS) => {
      const frame = frameRef.current
      if (!connected() || !frame) {
        // 물을 창이 없다 — 미룬 것만 알린다(부르는 화면이 뒤이어 reset 하면 버려진다).
        emitPending()
        return Promise.resolve<HtmlTextEditFlush>({ edits: edits(), complete: true })
      }
      return new Promise<HtmlTextEditFlush>((resolve) => {
        const id = ++flushIdRef.current
        const finish = (answered: boolean) => {
          // 이미 풀린 것(답·시간 초과·reset)은 다시 풀지 않는다.
          if (!pendingRef.current.delete(id)) return
          clearTimeout(timer)
          resolve({ edits: edits(), complete: answered || !heardRef.current.has(frame) })
        }
        let timer = setTimeout(() => {
          timer = setTimeout(() => {
            emitPending()
            // 한 번도 받은 적 없는 창이면 빠진 입력이 없다. 바로 풀지 않고 기다린 뒤에 보는 것은, 창을 늦게 붙여 ready 를 놓쳤어도 답은 올 수 있어서다.
            finish(false)
          }, FLUSH_ANSWER_GRACE_MS)
        }, waitMs)
        pendingRef.current.set(id, { frame, finish })
        send({ cmd: 'flush', id })
      })
    },
    [connected, edits, emitPending, send],
  )

  const reset = useCallback(() => {
    // WP-3478: 「저장」이 답을 기다리는 사이 iframe 이 새 창이 되면 옛 창의 답은 오지 않는다 —
    // 비운 뒤 시간 초과로 풀리면 옛 원본이 저장되므로, 비우기 전에 지금까지 모은 것으로 풀어 준다.
    // 받은 적 있는 창이면 답하지 못한 입력이 남았을 수 있어 complete=false 다(WP-3505).
    // finish 가 자신을 목록에서 빼므로 떠 둔 목록을 돈다.
    Array.from(pendingRef.current.values()).forEach((pending) => pending.finish(false))
    dropPending()
    notifiedAtRef.current = null
    editsRef.current = new Map()
  }, [dropPending])

  /** 화면 초점을 돌려준 뒤 고치던 요소에도 초점을 돌려 달라고 한다(WP-3593). */
  const refocus = useCallback(() => send({ cmd: 'refocus' }), [send])

  return { token, attach, setPaused, flush, reset, emitPending, frameLoaded, refocus }
}
