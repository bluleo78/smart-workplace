// 드래그 중 active 행의 들여쓰기 미리보기 depth(WP-2527).
// 날짜 묶음 부모의 자식은 논리 depth + 2(연·월 단계)로 그려지므로, 투영 부모가 바뀌면
// 논리 depth 가 아니라 "투영 부모의 화면 depth + 1 (+ 부모가 묶음 부모면 2)" 로 맞춰야 미리보기가 어긋나지 않는다.
export function dragPreviewDepth(
  item: { parentId: number | null; displayDepth: number },
  projected: { parentId: number | null; depth: number } | null,
  items: ReadonlyArray<{ id: number; displayDepth: number }>,
  groupedParents: ReadonlySet<number>,
): number {
  // 투영이 없거나 부모가 그대로면 제자리 화면 depth.
  if (!projected || projected.parentId === item.parentId) return item.displayDepth
  if (projected.parentId == null) return 0
  const parent = items.find((i) => i.id === projected.parentId)
  // 부모를 못 찾으면 논리 투영 depth 로 대체.
  if (!parent) return projected.depth
  return parent.displayDepth + 1 + (groupedParents.has(projected.parentId) ? 2 : 0)
}
