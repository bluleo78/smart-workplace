import { useReactFlow } from '@xyflow/react'
import { type RefObject, useCallback, useRef } from 'react'

import { afterNextPaint } from '@/lib/afterNextPaint'

import { fitButtonDuration, type FitMode } from './workflowFit'

/**
 * 「맞춤」 단추 동작 — 편집기·읽기 전용 캔버스가 함께 쓴다(WP-3290).
 * 누른 상태를 먼저 그린 뒤 맞춘다. 그사이 사용자가 시야를 만졌거나(viewTouched) cancel 을 불렀으면 그 조작이 나중 것이라 덮지 않는다.
 * 누른 뒤로는 자동 다시 맞춤(크기 변화·시트 닫기)도 전체 범위로 맞춘다(WP-2282) — 「맞춤」 이 버려지면 누르기 전 상태로 되돌린다.
 */
export function useFitButton(
  fitNow: (duration: number) => unknown,
  viewTouchedRef: RefObject<boolean>,
  fitModeRef: RefObject<FitMode>,
) {
  const flow = useReactFlow()
  // 기다리는 중인 「맞춤」 — 누르기 전의 상태를 든다. 객체 자체가 요청 번호라 다시 누르거나 cancel 하면 앞의 것이 버려진다.
  // 연달아 누르면 맞춤 범위는 첫 번째 앞의 것을, 「만졌음」은 그사이 한 번이라도 만졌으면 만진 것으로 남긴다
  const pending = useRef<{ touched: boolean; mode: FitMode } | null>(null)
  // 기다리는 「맞춤」 을 버리고 표지를 되돌린다 — 그대로 두면 다음 크기 변화 때 사용자가 맞춘 시야가 전체 맞춤으로 바뀐다(WP-3290)
  const cancel = useCallback(() => {
    if (!pending.current) return
    viewTouchedRef.current = pending.current.touched || viewTouchedRef.current
    fitModeRef.current = pending.current.mode
    pending.current = null
  }, [viewTouchedRef, fitModeRef])
  const fit = useCallback(() => {
    const request = {
      touched: viewTouchedRef.current || (pending.current?.touched ?? false),
      mode: pending.current?.mode ?? fitModeRef.current,
    }
    pending.current = request
    viewTouchedRef.current = false
    fitModeRef.current = 'full'
    // 그사이 캔버스가 닫혔으면 fitNow 가 아무것도 하지 않는다
    void afterNextPaint().then(() => {
      if (request !== pending.current) return
      if (viewTouchedRef.current) return cancel()
      pending.current = null
      fitNow(fitButtonDuration(flow.getNodes().length))
    })
  }, [fitNow, flow, cancel, viewTouchedRef, fitModeRef])
  return { fit, cancel }
}
