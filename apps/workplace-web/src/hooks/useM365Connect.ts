// Microsoft 계정 연결·SharePoint 권한 요청 팝업 흐름(WP-2992) — 드라이브의 사이드바·안내·라이브러리 화면이 쓴다.
import { toast } from 'sonner'

import { useM365LoginAttempt } from '@/hooks/useM365LoginAttempt'
import type { M365LoginOptions } from '@/lib/m365LoginPopup'

export type M365ConnectPhase = 'idle' | 'connecting'

const BLOCKED = '팝업이 차단되었습니다. 팝업을 허용한 뒤 다시 시도하세요.'
const FAILED = 'Microsoft 계정을 연결하지 못했습니다. 다시 시도해 주세요.'

/**
 * 연결 팝업 훅 — 차단·실패는 토스트로 알리고, 사용자가 팝업을 닫거나 다른 자리가 창을 이어받으면 조용히 idle 로 돌아간다.
 * 창 열기·결과 판정·목록 새로 받기는 useM365LoginAttempt 가 한다(WP-3371).
 * onConnected 는 이 자리의 연결에 성공했을 때만 부른다 — 화면이 스스로 띄운 권한 안내를 지우는 자리(WP-3310).
 */
export function useM365Connect(options?: { onConnected?: () => void }) {
  const login = useM365LoginAttempt({
    onSuccess: () => options?.onConnected?.(),
    onFailure: () => toast.error(FAILED),
  })
  const phase: M365ConnectPhase = login.pending ? 'connecting' : 'idle'

  const start = (opts?: M365LoginOptions) => {
    if (!login.start(opts)) toast.error(BLOCKED)
  }

  return { phase, start }
}
