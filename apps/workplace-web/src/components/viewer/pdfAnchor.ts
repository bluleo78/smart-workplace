// PDF 는 페이지 폭을 컨테이너 폭에 맞춰 그리므로, 폭이 바뀌면 페이지 높이가 달라져 보던 자리가 밀린다(WP-3507).
// 바뀌기 전 화면 위쪽 선이 "몇 번째 쪽의 어디"였는지 잡아 두었다가 새 배치에서 같은 곳으로 되돌리는 계산.

/** 쪽의 화면상 세로 위치 — getBoundingClientRect 의 top·height. */
export interface PageBox {
  top: number
  height: number
}

/**
 * 화면 위쪽 선(viewTop)이 걸친 쪽과 그 쪽 안 비율. 선이 쪽 사이 간격이나 첫 쪽 위면 바로 아래 쪽의 처음(ratio 0)이다 —
 * 간격·여백은 폭을 따라 커지지 않아 비율로 잡을 수 없다. 마지막 쪽을 지났으면 마지막 쪽의 끝, 쪽이 없으면 null.
 */
export function topAnchor(viewTop: number, pages: PageBox[]): { index: number; ratio: number } | null {
  if (pages.length === 0) return null
  const index = pages.findIndex((p) => p.top + p.height > viewTop)
  if (index < 0) return { index: pages.length - 1, ratio: 1 }
  const { top, height } = pages[index]
  return { index, ratio: height > 0 ? Math.max(0, (viewTop - top) / height) : 0 }
}

/** 새 배치의 쪽에서 ratio 지점이 다시 viewTop 에 오는 scrollTop. */
export function anchoredTop(scrollTop: number, viewTop: number, page: PageBox, ratio: number): number {
  return scrollTop + page.top + page.height * ratio - viewTop
}

/**
 * 되돌리려던 자리가 스크롤 끝에 걸렸을 때(keptTop = 실제로 닿은 scrollTop), 그 뒤 사용자가 움직이지 않았는가.
 * 닿은 값 그대로이거나 아직 끝이면 움직이지 않은 것이다 — 브라우저는 내용·창 높이가 바뀌면 스스로 끝에 맞춰 옮기고,
 * 좁아지며 가로 스크롤바가 생기면 값은 그대로인데 끝만 멀어지므로 둘 다 본다.
 */
export function keepsClampedPlace(scrollTop: number, maxTop: number, keptTop: number): boolean {
  return Math.abs(scrollTop - keptTop) <= 1 || scrollTop >= maxTop - 1
}
