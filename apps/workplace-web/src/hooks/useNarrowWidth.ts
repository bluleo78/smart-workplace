// 요소의 폭으로 「좁은 폭」 배치를 쓸지 정하는 훅 — 워크플로우 탭(WP-2178)·기안 작성 화면(WP-3399)·이슈 상세 머리 줄(WP-3649)이 쓴다.
// 화면(viewport)이 아니라 요소 폭을 기준으로 한다 — 사이드 패널이 열려 내용이 좁아진 경우도 같은 규칙으로 따라간다.
import { useEffect, useState } from 'react'

/** 워크플로우 캔버스 폭 @3xl(768px) 미만이 좁은 폭. */
export const NARROW_WIDTH = 768

/**
 * 워크플로우 탭 머리 줄 전용 기준(WP-2178 실화면 후속) — 탭 루트 폭이 1000 미만이면 세 줄 머리·바닥 저장 줄로 바꾼다.
 * 게시본이 있고 편집·경고 배지 하나가 붙은 한 줄 머리가 실측 약 986px 를 필요로 한다(「⋯」 포함, WP-3326).
 * 선택 상자는 160px 로 셈한 값이다 — 줄바꿈 판정에서 160px 만 차지하고 남는 폭이 있을 때만 커지므로 이름 길이와 무관하다.
 * 경고·오류가 함께라 배지 글이 길어지면 이 값보다 더 필요할 수 있다.
 * 게시 전 초안은 「게시하면 켤 수 있습니다」가 더해져 약 1125px 라 1000~1124 에서는 접힌다. 그 값까지 올리면
 * 사이드바를 연 1280 화면(탭 폭 1000)이 좁은 배치가 되므로 올리지 않는다.
 * 그래프 편집기의 서랍·캔버스 판정은 계속 NARROW_WIDTH(편집기 루트)를 쓴다.
 */
export const HEADER_NARROW_WIDTH = 1000

/**
 * 이슈 상세 본문 전용 기준(WP-3649) — 본문이 720 미만이면 머리 줄의 링크 복사·구독·삭제를 ⋯ 로 모은다.
 * 다 펼친 단추 358 + 상단 가운데 단추(헤더에 들어왔을 때) 112 + ← ·경로·여백 = 약 705 가 필요하다.
 * 1024px 화면에서 패널을 닫은 본문은 744(스크롤바가 자리를 차지하면 727 안팎)라 다 펼친 배치를 그대로 쓴다 — 기준을 더 올리지 않는 까닭.
 */
export const ISSUE_HEADER_NARROW_WIDTH = 720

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
