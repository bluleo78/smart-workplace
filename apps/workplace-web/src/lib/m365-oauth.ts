import { useEffect, useRef } from 'react'

// M365 OAuth 팝업 ↔ 메인 창 통신 단일 출처.
// 1차: window.opener.postMessage(targetOrigin 명시). 폴백: BroadcastChannel(COOP 로 opener 끊김 대비).
export const M365_OAUTH_CHANNEL = 'm365-oauth'
export const M365_OAUTH_SOURCE = 'm365-oauth'

/** 팝업 → 메인 창 통지 페이로드. source 로 무관한 message 이벤트와 구분. */
export type M365OAuthResult = {
  source: typeof M365_OAUTH_SOURCE
  ok: boolean
  error?: string
  /** 인가 요청의 state — 어느 연결의 결과인지 가린다. 콜백 주소에 없으면 싣지 않는다. */
  state?: string
}

/** 새 로그인이 가져간 팝업 문서에 남기는 표시 — 문서가 바뀌면 함께 사라진다. */
const TAKEN_FLAG = '__m365PopupTaken'

/**
 * 팝업에 아직 떠 있는 앞 콜백 화면에 「이 창은 새 로그인이 쓴다」고 알린다 — 그 화면의 자동 닫기가 새 로그인의 창을 닫지 않게(WP-3420).
 * Microsoft 화면(다른 출처)이면 접근이 거절되며, 거기에는 자동 닫기가 없다.
 */
export function markPopupTaken(popup: Window): void {
  try {
    ;(popup as unknown as Record<string, unknown>)[TAKEN_FLAG] = true
  } catch {
    /* 다른 출처 — 표시할 것이 없다 */
  }
}

/** 지금 이 팝업 문서를 새 로그인이 가져갔는가. */
export function isPopupTaken(): boolean {
  return (window as unknown as Record<string, unknown>)[TAKEN_FLAG] === true
}

/**
 * 연결 결과를 메인 창에 통지한다(두 경로 동시 — 메인은 idempotent 수신).
 * - postMessage: opener 가 살아 있으면 즉시 전달. targetOrigin 은 동일 출처로 제한.
 * - BroadcastChannel: COOP 로 opener 가 끊긴 경우의 폴백.
 */
export function notifyOpener(result: M365OAuthResult): void {
  try {
    window.opener?.postMessage(result, window.location.origin)
  } catch {
    /* opener 접근 불가(COOP) — BroadcastChannel 폴백에 의존 */
  }
  try {
    const ch = new BroadcastChannel(M365_OAUTH_CHANNEL)
    ch.postMessage(result)
    ch.close()
  } catch {
    /* BroadcastChannel 미지원 환경 — 무해 */
  }
}

/** 같은 연결의 postMessage·BroadcastChannel 중복 수신으로 보는 간격(ms) */
const DUPLICATE_WINDOW_MS = 1000

/**
 * 팝업의 연결 결과를 받는다 — notifyOpener 의 수신 쪽.
 * - postMessage(동일 출처만)·BroadcastChannel 두 경로를 모두 듣는다.
 * - 한 번의 연결이 두 경로로 와도 콜백은 한 번만 부른다(짧은 간격 안에 ok·state 가 모두 같은 결과는 중복으로 본다).
 * - 화면에 있는 동안 늘 듣고, 언마운트되면 정리한다.
 * onResult 는 최신 값을 ref 로 읽어 구독을 다시 하지 않는다.
 */
export function useM365OAuthResult(onResult: (result: M365OAuthResult) => void): void {
  const handlerRef = useRef(onResult)
  useEffect(() => {
    handlerRef.current = onResult
  })

  useEffect(() => {
    let lastAt = 0
    let lastKey: string | null = null
    const receive = (data: unknown) => {
      const d = data as M365OAuthResult | undefined
      if (d?.source !== M365_OAUTH_SOURCE) return
      const now = Date.now()
      // 중복 수신 방어 — 같은 연결(state)의 같은 결과가 짧은 간격 안에 다시 오면 무시. 다른 연결의 결과는 걸러내지 않는다
      const key = `${d.ok}:${d.state ?? ''}`
      if (lastKey === key && now - lastAt < DUPLICATE_WINDOW_MS) return
      lastAt = now
      lastKey = key
      handlerRef.current(d)
    }
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== window.location.origin) return // 출처 검증(보안)
      receive(e.data)
    }
    window.addEventListener('message', onMessage)
    let channel: BroadcastChannel | null = null
    try {
      channel = new BroadcastChannel(M365_OAUTH_CHANNEL)
      channel.onmessage = (e: MessageEvent) => receive(e.data)
    } catch {
      /* BroadcastChannel 미지원 환경 — postMessage 만으로 충분 */
    }
    return () => {
      window.removeEventListener('message', onMessage)
      channel?.close()
    }
  }, [])
}
