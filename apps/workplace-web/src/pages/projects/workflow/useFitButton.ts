import { useReactFlow } from '@xyflow/react'
import { type RefObject, useCallback, useRef } from 'react'

import { afterNextPaint } from '@/lib/afterNextPaint'

import { fitButtonDuration, type FitMode } from './workflowFit'

/**
 * 「맞춤」 단추 동작 — 편집기·읽기 전용 캔버스가 함께 쓴다(WP-3290).
 * 누른 상태를 먼저 그린 뒤 맞춘다. 그사이 사용자가 시야를 만졌거나(viewTouched) cancel 을 불렀으면 그 조작이 나중 것이라 덮지 않는다.
 * 누른 뒤로는 자동 다시 맞춤(크기 변화·시트 닫기)도 전체 범위로 맞춘다(WP-2282).
 */
export function useFitButton(
  fitNow: (duration: number) => unknown,
  viewTouchedRef: RefObject<boolean>,
  fitModeRef: RefObject<FitMode>,
) {
  const flow = useReactFlow()
  // 기다리는 중인 「맞춤」 번호 — 다시 누르거나 cancel 하면 올라가 앞의 것이 버려진다
  const pending = useRef(0)
  const cancel = useCallback(() => { pending.current++ }, [])
  const fit = useCallback(() => {
    viewTouchedRef.current = false
    fitModeRef.current = 'full'
    const request = ++pending.current
    // 그사이 캔버스가 닫혔으면 fitNow 가 아무것도 하지 않는다
    void afterNextPaint().then(() => {
      if (!viewTouchedRef.current && request === pending.current) fitNow(fitButtonDuration(flow.getNodes().length))
    })
  }, [fitNow, flow, viewTouchedRef, fitModeRef])
  return { fit, cancel }
}
