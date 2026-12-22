/** 노트 트리 행의 포커스 계산에 필요한 최소 정보. */
export interface FocusTreeItem {
  id: number
  depth: number
  parentId: number | null
}

/**
 * 노트 트리에서 페이지를 지운 뒤 포커스를 옮길 행의 id 를 고른다(WP-3156).
 *
 * 지운 행이 사라지면 포커스가 body 로 떨어지므로, 가까운 행을 미리 골라 둔다.
 * 순서: 같은 부모의 다음 행(후손은 건너뜀) → 같은 부모의 이전 행 → 부모 행 → null.
 * items 는 depth-first 순서여야 한다. 지운 행이 없거나 옮길 곳이 없으면 null(호출부가 트리 영역으로 처리).
 */
export function pickFocusAfterDelete(
  items: ReadonlyArray<FocusTreeItem>,
  deletedId: number,
): number | null {
  const index = items.findIndex((item) => item.id === deletedId)
  if (index < 0) return null
  const { depth, parentId } = items[index]

  // 다음 형제: depth 가 더 깊은 행은 후손이라 건너뛰고, 같은 깊이를 만나면 형제, 더 얕아지면 형제 없음
  for (let i = index + 1; i < items.length; i++) {
    if (items[i].depth > depth) continue
    if (items[i].depth === depth) return items[i].id
    break
  }

  // 이전 형제: 뒤에서부터 같은 방식으로 훑는다(앞쪽 형제의 후손은 건너뜀)
  for (let i = index - 1; i >= 0; i--) {
    if (items[i].depth > depth) continue
    if (items[i].depth === depth) return items[i].id
    break
  }

  // 외동이면 부모 행(목록에 있을 때만)
  if (parentId !== null && items.some((item) => item.id === parentId)) return parentId
  return null
}
