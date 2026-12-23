// 창 렌더링(WP-3280)이 켜졌을 때 목록 항목에 다는 속성 — 보통 행(MessageRow)과 대화 묶음 행(ConversationRow)이 함께 쓴다.

/** 우클릭 메뉴 여닫힘에 따른 고정 행 — 닫힘은 지금 고정된 행이 그 행일 때만 푼다(다른 행의 메뉴가 이미 열렸을 수 있다). */
export function nextMenuRowId(current: number | null, id: number, open: boolean): number | null {
  if (open) return id
  return current === id ? null : current
}

/** position(0부터)·setSize 가 둘 다 있을 때만 속성을 준다 — 창이 꺼지면 DOM 은 그대로다. */
export function mailRowPositionAttrs(position: number | undefined, setSize: number | undefined) {
  if (position === undefined || setSize === undefined) return {}
  return { 'data-index': position, 'aria-posinset': position + 1, 'aria-setsize': setSize }
}
