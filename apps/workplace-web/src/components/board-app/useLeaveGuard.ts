// 저장 안 한 글을 두고 나갈 때의 확인(WP-3158). 앱은 BrowserRouter 라 라우터 차단(useBlocker)이 없어, 있는 장치를 묶는다:
// 새로고침·창 닫기·문서 이동(라우터를 안 거치는 <a href>) = useUnsavedChangesWarning, 뒤로 가기 = useSheetHistory(탭 편집 화면과 같은 방식),
// 앱 안 이동(<Link>·코드의 navigate) = 라우터 navigator 의 push·replace 를 감싼다.
// UNSAFE_NavigationContext 를 쓰는 까닭: 알림 클릭·검색 결과·사용자 메뉴처럼 코드가 부르는 navigate 를 막을 공개 API 가 없다.
// react-router 내부에 기대므로 이 훅 밖에서는 쓰지 않는다.
import { useContext, useEffect, useRef, useState } from 'react'
import { type Navigator, parsePath, UNSAFE_NavigationContext, useLocation, useNavigate } from 'react-router-dom'

import { useMobileBack } from '@/components/mobile/useMobileBack'
import { useSheetHistory } from '@/hooks/useSheetHistory'
import { useUnsavedChangesWarning } from '@/hooks/useUnsavedChangesWarning'
import { isHistoryEntryWithdrawn } from '@/lib/historyParam'

const HISTORY_KEY = 'boardPostEditor'

/** 갈 곳 — back 은 브라우저 뒤로 가기, run 은 붙들어 둔(또는 저장 뒤의) 이동. */
type Destination = { back: true } | { back?: false; run: () => void }

/**
 * pathname 을 벗어나는 push·replace 를 붙들어 hold 로 넘긴다. 같은 화면 안의 변화(?preview·해시, 뒤로 가기 표식)는 그대로 보낸다.
 * 돌려주는 함수가 원래 것을 되돌린다.
 */
function interceptNavigator(navigator: Navigator, pathname: string, hold: (run: () => void) => void) {
  const { push, replace } = navigator
  const wrap =
    (original: Navigator['push']): Navigator['push'] =>
    (to, state, opts) => {
      const target = (typeof to === 'string' ? parsePath(to) : to).pathname
      const run = () => original(to, state, opts)
      if (target === undefined || target === pathname) run()
      else hold(run)
    }
  navigator.push = wrap(push)
  navigator.replace = wrap(replace)
  return () => {
    navigator.push = push
    navigator.replace = replace
  }
}

/** fallback — 뒤로 갈 앱 화면이 없을 때(새 탭·바로 연 주소) 버리고 나갈 곳. */
export function useLeaveGuard(dirty: boolean, fallback: string) {
  const navigate = useNavigate()
  const goBack = useMobileBack(fallback)
  const { navigator } = useContext(UNSAFE_NavigationContext)
  const { key: locationKey, pathname } = useLocation()
  // 확인 창이 묻는 갈 곳.
  const [asking, setAsking] = useState<Destination | null>(null)
  // 나가기로 정한 곳 — 켜지면 확인 장치를 모두 끈다. 한 방향이라 되돌리지 않는다.
  const [leaving, setLeaving] = useState<Destination | null>(null)
  const guarded = dirty && !leaving

  useUnsavedChangesWarning(guarded)
  useSheetHistory({
    historyKey: HISTORY_KEY,
    open: guarded,
    hasContent: true,
    onClose: () => {},
    onBlockedBack: () => setAsking({ back: true }),
  })

  useEffect(() => {
    if (guarded) return interceptNavigator(navigator, pathname, (run) => setAsking({ run }))
  }, [guarded, navigator, pathname])

  // 뒤로 가기 확인용 히스토리 표식이 걷힌 뒤에 옮긴다 — 걷히기 전에 옮기면 표식 항목만 바뀌어 폼이 히스토리에 남는다.
  const moved = useRef(false)
  useEffect(() => {
    if (!leaving || moved.current || !isHistoryEntryWithdrawn(HISTORY_KEY, locationKey)) return
    moved.current = true
    // 확인 장치는 leaving 과 함께 걷혔으므로 여기서의 이동은 묻지 않는다.
    if (!leaving.back) leaving.run()
    else goBack()
  }, [leaving, locationKey, goBack])

  return {
    /** 확인 창이 떠 있는가. */
    asking: asking != null,
    stay: () => setAsking(null),
    discard: () => {
      setLeaving(asking)
      setAsking(null)
    },
    /** 저장 뒤 이동 — 묻지 않는다. */
    leaveTo: (to: string) => setLeaving({ run: () => navigate(to, { replace: true }) }),
    /** 나가는 중 — 저장 단추를 다시 누르지 못하게. */
    leaving: leaving != null,
  }
}
