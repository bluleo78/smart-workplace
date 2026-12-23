// 시트의 히스토리 표식이 걷힌 뒤에 할 일(나가기 등)을 한 번 실행하는 훅(WP-3340).
import { useEffect, useEffectEvent, useRef } from 'react'
import { useLocation } from 'react-router-dom'

import { isHistoryEntryWithdrawn } from '@/lib/historyParam'

/**
 * waiting 동안 historyKey 표식이 걷히고 라우터 위치가 브라우저를 따라잡으면 run 을 한 번 부른다. waiting 이 꺼지면 다시 쓸 수 있다.
 * useSheetHistory 호출 뒤에 둔다(표식 걷기가 먼저 돌아야 한다).
 */
export function useAfterEntryWithdrawn(historyKey: string, waiting: boolean, run: () => void): void {
  const { key: locationKey } = useLocation()
  const onWithdrawn = useEffectEvent(run)
  const done = useRef(false)
  useEffect(() => {
    if (!waiting) {
      done.current = false
      return
    }
    const check = () => {
      if (done.current || !isHistoryEntryWithdrawn(historyKey, locationKey)) return
      done.current = true
      onWithdrawn()
    }
    check()
    // popstate 도 본다 — 위치가 따라오기 전에 사용자가 먼저 뒤로 가면 브라우저가 이미 그려진 항목으로 돌아와
    // 위치 key 가 안 바뀌므로 이 이펙트가 다시 돌지 않는다.
    window.addEventListener('popstate', check)
    return () => window.removeEventListener('popstate', check)
  }, [historyKey, waiting, locationKey])
}
