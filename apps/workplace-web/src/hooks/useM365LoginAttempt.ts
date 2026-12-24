// Microsoft 로그인 시도 하나의 수명 관리(WP-3371) — 메일 계정 창과 드라이브 연결이 함께 쓴다.
// 창을 열고(lib/m365LoginPopup) 내 결과(state)·취소·밀려남을 가려 알리는 일을 여기서 하고, 무엇을 보여 줄지는 부르는 쪽이 정한다.
import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'

import { calendarKeys } from '@/hooks/queries/calendarKeys'
import { m365DriveKeys } from '@/hooks/queries/m365DriveKeys'
import { mailAccountKeys } from '@/hooks/queries/useMailAccounts'
import { useLatest } from '@/hooks/useLatest'
import { useM365OAuthResult } from '@/lib/m365-oauth'
import { type M365LoginAttempt, type M365LoginOptions, startM365Login } from '@/lib/m365LoginPopup'

/** 로그인 창이 닫혔는지·다른 자리가 가져갔는지 확인하는 간격(ms) */
const WATCH_MS = 600

/**
 * 내 시도가 끝난 까닭마다 한 번 — 버린 시도의 늦은 응답과 다른 연결의 결과에는 부르지 않는다.
 * 밀려난 시도라도 감시(WATCH_MS)가 놓기 전에 내 state 가 실린 성공이 오면 알린다. 밀려난 시도의 실패는 밀려남으로만 본다.
 */
interface M365LoginHandlers {
  onSuccess: () => void
  /** 연결 실패 또는 인가 주소 조회 실패 — 창을 넘겨준 시도의 실패 결과는 여기가 아니라 onSuperseded 로 간다 */
  onFailure: () => void
  /** 사용자가 결과 없이 로그인 창을 닫음 */
  onCancel?: () => void
  /** 다른 자리가 같은 창으로 새 로그인을 시작함(그 뒤 이 시도의 실패가 온 경우 포함) — 놓은 뒤에 온 이 시도의 결과는 목록만 다시 받는다 */
  onSuperseded?: () => void
}

/**
 * pending 은 내 시도가 결과를 기다리는 중인가, start 는 창을 여는 함수(팝업이 막히면 false).
 * 다른 연결(state 가 다름)의 결과는 내 시도를 끝내지 않는다(WP-3420).
 * 연결 성공은 기다리지 않을 때도, 다른 연결의 것이어도 듣고 계정이 보이는 목록을 다시 받는다 — 연결을 누른 자리가 먼저 사라져도 남은 화면이 새 계정을 보인다.
 */
export function useM365LoginAttempt(handlers: M365LoginHandlers) {
  const queryClient = useQueryClient()
  const [attempt, setAttempt] = useState<M365LoginAttempt | null>(null)
  // 감시·조회 실패는 연결을 누른 뒤에 늦게 온다 — 그때의 화면 상태로 판단하도록 최신 콜백을 부른다.
  const latest = useLatest(handlers)

  useM365OAuthResult((result) => {
    if (result.ok) {
      // 같은 계정이 드라이브·메일·캘린더 연결 목록에 모두 생기므로 함께 다시 받게 한다.
      void queryClient.invalidateQueries({ queryKey: m365DriveKeys.all })
      void queryClient.invalidateQueries({ queryKey: mailAccountKeys.all })
      void queryClient.invalidateQueries({ queryKey: calendarKeys.calendars })
    }
    // 다른 연결의 결과면 내 시도는 그대로 두고 계속 기다린다.
    if (!attempt || !attempt.isOwnResult(result.state)) return
    attempt.abandon()
    setAttempt(null)
    // 창을 넘겨준 시도는 내 state 의 성공만 알린다 — 실패는 새 로그인이 앞 콜백 화면의 완료 요청을 끊어 생긴 것일 수 있고,
    // state 가 없는 결과는 누구 것인지 알 수 없다. 둘 다 밀려남으로 본다.
    if (attempt.isSuperseded() && (!result.ok || result.state === undefined)) handlers.onSuperseded?.()
    else if (result.ok) handlers.onSuccess()
    else handlers.onFailure()
  })

  // 결과 없이 창이 닫히면 취소로, 다른 자리가 창을 가져가면 밀려남으로 본다.
  // 시도가 바뀌거나 화면을 떠나면 그 시도를 버려, 늦은 응답이 주소를 싣거나 알림을 띄우지 않게 한다.
  useEffect(() => {
    if (!attempt) return
    const timer = window.setInterval(() => {
      const superseded = attempt.isSuperseded()
      if (!superseded && !attempt.isClosed()) return
      setAttempt(null)
      if (superseded) latest.current.onSuperseded?.()
      else latest.current.onCancel?.()
    }, WATCH_MS)
    return () => {
      window.clearInterval(timer)
      attempt.abandon()
    }
  }, [attempt, latest])

  const start = (opts?: M365LoginOptions): boolean => {
    // 팝업이 차단돼도 앞 시도는 지난 것이 되어야 하므로 먼저 버린다.
    attempt?.abandon()
    const next = startM365Login(opts, () => {
      setAttempt(null)
      latest.current.onFailure()
    })
    setAttempt(next)
    return next !== null
  }

  return { pending: attempt !== null, start }
}
