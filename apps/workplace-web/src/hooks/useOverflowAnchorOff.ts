// useOverflowAnchorOff — 창 렌더링 중 브라우저 스크롤 앵커링을 끄는 훅(WP-2881 프로젝트 목록에서 꺼냄, WP-3278 드라이브와 함께 쓴다).
// spacer 높이가 바뀔 때 브라우저가 스크롤 위치를 보정하면 useScrollAnchor 의 보정과 겹쳐 scroll 이 되먹임되고 범위가 흔들린다.
import { useLayoutEffect } from 'react'

/** on 인 동안 scrollEl 에 overflow-anchor: none 을 건다. 스크롤 요소는 호출 측 소유가 아닐 수 있어 style prop 대신 직접 걸고 푼다. */
export function useOverflowAnchorOff(scrollEl: HTMLElement | null, on: boolean): void {
  useLayoutEffect(() => {
    if (!on || !scrollEl) return
    scrollEl.style.setProperty('overflow-anchor', 'none')
    return () => {
      scrollEl.style.removeProperty('overflow-anchor')
    }
  }, [on, scrollEl])
}
