// 홈 위젯의 끊김 낭독을 한 번으로 모은다(WP-3604) — 끊긴 채 홈을 열면 위젯 수만큼 같은 안내가 읽히던 것을 막는다.
import { createContext, type ReactNode, useCallback, useContext, useEffect, useState } from 'react'

import { ListPausedStatus } from '@/components/ListPausedStatus'

/** 멈춘 위젯을 하나 알리고, 풀 때 부를 함수를 돌려받는다. 모으는 곳이 없으면(AI 채팅) null. */
const PausedReportContext = createContext<(() => () => void) | null>(null)

/** 안의 위젯이 하나라도 끊겨 멈춰 있으면 status 하나로 한 번만 읽는다. paused 는 위젯 밖(홈 배치 조회)의 멈춤. */
export function WidgetPausedAnnouncer({ paused, children }: { paused: boolean; children: ReactNode }) {
  const [count, setCount] = useState(0)
  const report = useCallback(() => {
    setCount((n) => n + 1)
    return () => setCount((n) => n - 1)
  }, [])
  return (
    <PausedReportContext.Provider value={report}>
      <ListPausedStatus paused={paused || count > 0} />
      {children}
    </PausedReportContext.Provider>
  )
}

/** 위젯 하나의 끊김 낭독 — 홈 안에서는 모으는 곳에 알리기만 하고, 밖에서는 스스로 읽는다. 보이는 안내는 silent 로 둔다. label 은 밖에서 읽을 때만 쓴다. */
export function WidgetPausedStatus({ paused, label }: { paused: boolean; label?: string }) {
  const report = useContext(PausedReportContext)
  useEffect(() => (paused && report ? report() : undefined), [paused, report])
  return report ? null : <ListPausedStatus paused={paused} label={label} />
}
