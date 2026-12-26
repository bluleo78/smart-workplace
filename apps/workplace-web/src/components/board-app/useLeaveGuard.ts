// 저장 안 한 글을 두고 나갈 때의 확인(WP-3158). 앱은 BrowserRouter 라 라우터 차단(useBlocker)이 없어, 있는 장치를 묶는다:
// 새로고침·창 닫기·문서 이동(라우터를 안 거치는 <a href>) = useUnsavedChangesWarning, 뒤로 가기 = useSheetHistory(탭 편집 화면과 같은 방식),
// 앱 안 이동(<Link>·코드의 navigate) = useNavigationHold(라우터 내부에 기대는 곳은 그 파일 하나다).
import { useState } from 'react'
import { type Path, useLocation, useNavigate } from 'react-router-dom'

import { useMobileBack } from '@/components/mobile/useMobileBack'
import { useAfterEntryWithdrawn } from '@/hooks/useAfterEntryWithdrawn'
import { useSheetHistory } from '@/hooks/useSheetHistory'
import { useUnsavedChangesWarning } from '@/hooks/useUnsavedChangesWarning'

import { useNavigationHold } from './useNavigationHold'

const HISTORY_KEY = 'boardPostEditor'

/** 갈 곳 — back 은 브라우저 뒤로 가기, run 은 붙들어 둔(또는 저장 뒤의) 이동. */
type Destination = { back: true } | { back?: false; run: () => void }
/** 나가는 중 — from 은 떠나는 주소. */
type Leaving = Destination & { from: string }

/**
 * fallback — 뒤로 갈 앱 화면이 없을 때(새 탭·바로 연 주소) 버리고 나갈 곳.
 * staysOn — pathname 이 같은 이동이 화면에 남는 것인지(기본은 늘 남는다). 남지 않으면 나가기로 보고 묻는다(WP-3399).
 */
export function useLeaveGuard(dirty: boolean, fallback: string, staysOn: (to: Partial<Path>) => boolean = () => true) {
  const navigate = useNavigate()
  const goBack = useMobileBack(fallback)
  const { pathname } = useLocation()
  // 확인 창이 묻는 갈 곳.
  const [asking, setAsking] = useState<Destination | null>(null)
  // 나가기로 정한 곳 — 켜지면 확인 장치를 모두 끈다.
  const [leaving, setLeaving] = useState<Leaving | null>(null)
  // 주소가 바뀌었는데도 화면이 남아 있으면(새 기안이 저장 뒤 같은 폼으로 고치기 주소가 됨, WP-3193) 다 나간 것이라 확인 장치를 다시 켠다.
  if (leaving && leaving.from !== pathname) setLeaving(null)
  const guarded = dirty && !leaving

  useUnsavedChangesWarning(guarded)
  useSheetHistory({
    historyKey: HISTORY_KEY,
    open: guarded,
    hasContent: true,
    onClose: () => {},
    onBlockedBack: () => setAsking({ back: true }),
  })

  useNavigationHold(guarded, (run) => setAsking({ run }), (to, from) => to.pathname === from && staysOn(to))

  // 뒤로 가기 확인용 히스토리 표식이 걷힌 뒤에 옮긴다 — 걷히기 전에 옮기면 표식 항목만 바뀌어 폼이 히스토리에 남는다.
  useAfterEntryWithdrawn(HISTORY_KEY, leaving != null, () => {
    if (!leaving) return
    // 확인 장치는 leaving 과 함께 걷혔으므로 여기서의 이동은 묻지 않는다.
    if (!leaving.back) leaving.run()
    else goBack()
  })

  return {
    /** 확인 창이 떠 있는가. */
    asking: asking != null,
    stay: () => setAsking(null),
    discard: () => {
      if (asking) setLeaving({ ...asking, from: pathname })
      setAsking(null)
    },
    /** 저장 뒤 이동 — 묻지 않는다. */
    leaveTo: (to: string) => {
      // 보내는 사이 떠 있던 확인 창은 닫는다 — 저장이 끝나 버릴 것이 없다(WP-3193).
      setAsking(null)
      setLeaving({ run: () => navigate(to, { replace: true }), from: pathname })
    },
    /** 나가는 중 — 저장 단추를 다시 누르지 못하게. */
    leaving: leaving != null,
  }
}
