// Microsoft 계정 연결·SharePoint 권한 요청 팝업 흐름(WP-2992) — MailAccountDialog 의 같은 흐름을 훅으로 뗀 것.
import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'

import { getM365AuthorizeUrl } from '@/api/mailAccounts'
import { calendarKeys } from '@/hooks/queries/calendarKeys'
import { m365DriveKeys } from '@/hooks/queries/m365DriveKeys'
import { mailAccountKeys } from '@/hooks/queries/useMailAccounts'
import { useM365OAuthResult } from '@/lib/m365-oauth'

export type M365ConnectPhase = 'idle' | 'connecting'

const BLOCKED = '팝업이 차단되었습니다. 팝업을 허용한 뒤 다시 시도하세요.'
const FAILED = 'Microsoft 계정을 연결하지 못했습니다. 다시 시도해 주세요.'

/**
 * 연결 팝업 훅 — start 가 팝업을 동기로 열고(차단 회피) 인가 주소로 보낸다.
 * 성공하면 m365 쿼리를 무효화해 사이드바가 새로 받게 하고, 차단·실패는 토스트, 사용자가 팝업을 닫으면 조용히 idle 로 돌아간다.
 * onConnected 는 연결에 성공했을 때만 부른다 — 화면이 스스로 띄운 권한 안내를 지우는 자리(WP-3310).
 */
export function useM365Connect(options?: { onConnected?: () => void }) {
  const queryClient = useQueryClient()
  const [phase, setPhase] = useState<M365ConnectPhase>('idle')
  const popupRef = useRef<Window | null>(null)

  useM365OAuthResult((result) => {
    setPhase('idle')
    if (result.ok) {
      // 같은 계정이 메일·캘린더 연결 목록에도 생기므로 함께 다시 받게 한다(Outlook 연결 후와 같은 키).
      void queryClient.invalidateQueries({ queryKey: m365DriveKeys.all })
      void queryClient.invalidateQueries({ queryKey: mailAccountKeys.all })
      void queryClient.invalidateQueries({ queryKey: calendarKeys.calendars })
      options?.onConnected?.()
    } else toast.error(FAILED)
  }, phase === 'connecting')

  // 결과 없이 팝업이 닫히면 취소로 본다(connecting 동안만 600ms 간격 확인).
  useEffect(() => {
    if (phase !== 'connecting') return
    const timer = window.setInterval(() => {
      if (popupRef.current?.closed) setPhase('idle')
    }, 600)
    return () => window.clearInterval(timer)
  }, [phase])

  const start = (opts?: { sharepoint?: boolean; sharepointWrite?: boolean }) => {
    // 동기 open 필수 — 비동기 뒤에는 사용자 제스처가 풀려 팝업이 차단된다.
    const popup = window.open('', 'm365-oauth', 'width=520,height=640')
    if (!popup) {
      toast.error(BLOCKED)
      return
    }
    popupRef.current = popup
    setPhase('connecting')
    getM365AuthorizeUrl(opts)
      .then((url) => {
        popup.location.href = url
      })
      .catch(() => {
        popup.close()
        popupRef.current = null
        setPhase('idle')
        toast.error(FAILED)
      })
  }

  return { phase, start }
}
