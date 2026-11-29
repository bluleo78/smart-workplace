// 워크플로우 탭이 「좁은 폭」(두 줄 머리·바닥 저장 줄·아래 시트)으로 바꿀지 정하는 훅(WP-2178).
// 화면(viewport)이 아니라 탭 루트 요소 폭을 기준으로 한다 — 사이드 패널이 열려 캔버스가 좁아진 경우도 같은 규칙으로 따라간다.
import { useEffect, useState } from 'react'

/** 캔버스 폭 @3xl(768px) 미만이 좁은 폭. */
export const NARROW_WIDTH = 768

/**
 * 머리 줄 전용 기준(WP-2178 실화면 후속) — 탭 루트 폭이 960 미만이면 두 줄 머리·바닥 저장 줄로 바꾼다.
 * 편집이 있어 되돌리기·초안 저장이 붙은 한 줄 머리가 약 950px 를 필요로 해 768 에서 바꾸면 740~950 구간에서 머리가 줄바꿈된다.
 * 그래프 편집기의 서랍·캔버스 판정은 계속 NARROW_WIDTH(편집기 루트)를 쓴다.
 */
export const HEADER_NARROW_WIDTH = 960

/**
 * el 의 폭이 threshold(기본 NARROW_WIDTH) 미만이면 true, 이상이면 false, 아직 못 쟀으면(관측 전·요소 없음) null.
 * 폭 픽셀이 아니라 불리언만 상태로 들어 크기가 바뀌어도 판정이 같으면 다시 그리지 않는다(리사이즈 중 매 픽셀 렌더 방지).
 * null 을 따로 두는 까닭: 값을 붙들어 두는 호출자가 「모름」을 붙들지 않게 하려는 것 — 배치만 정하는 호출자는 `=== true` 로 넓음을 기본으로 한다.
 */
export function useNarrowWidth(el: HTMLElement | null, threshold: number = NARROW_WIDTH): boolean | null {
  const [narrow, setNarrow] = useState<boolean | null>(null)
  useEffect(() => {
    if (!el) return
    const ro = new ResizeObserver(([e]) => setNarrow(e.contentRect.width < threshold))
    ro.observe(el)
    return () => ro.disconnect()
  }, [el, threshold])
  return narrow
}
