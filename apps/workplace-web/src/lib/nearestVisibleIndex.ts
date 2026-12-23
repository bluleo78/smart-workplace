/**
 * 스크롤 목록을 굴려 고른 항목이 가려졌을 때 대신 고를 항목의 순번 — 화면 밖 항목이 Enter 로 실행되지 않게(WP-3294·WP-3295).
 * 고른 항목이 절반 넘게 보이면 그대로 둔다(끝이 조금 잘린 항목을 조금 굴렸다고 바꾸지 않게).
 * 가려졌으면 다 보이는 항목 가운데 고른 것에 가까운 끝을 고르고, 다 보이는 항목이 없으면 그대로 둔다.
 */
export function nearestVisibleIndex(container: HTMLElement, options: Element[], selected: number): number {
  const current = options[selected]?.getBoundingClientRect()
  if (!current) return selected
  const box = container.getBoundingClientRect()
  const middle = (current.top + current.bottom) / 2
  if (middle >= box.top && middle <= box.bottom) return selected
  // 1px 은 소수점 자리 어긋남이다.
  const shown = options.map((option) => {
    const r = option.getBoundingClientRect()
    return r.top >= box.top - 1 && r.bottom <= box.bottom + 1
  })
  const next = middle < box.top ? shown.indexOf(true) : shown.lastIndexOf(true)
  return next >= 0 ? next : selected
}
