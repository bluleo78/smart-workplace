// 드롭 시 서버로 보낼 position 결정(WP-2527).
// 날짜 묶음 부모의 자식은 화면 순서(묶음 밖 먼저, 연·월 최신순, 접힌 항목 생략)로 그려져
// 화면에서 센 index 가 서버 형제 index 가 아니다. 다른 부모에서 묶음 부모 아래로 옮길 때는
// 센 값 대신 맨 끝(서버가 clamp)으로 보낸다. 그 밖은 센 값 그대로.
export function dragMovePosition(args: {
  parentId: number | null
  currentParentId: number | null
  countedPosition: number
  groupedParents: ReadonlySet<number>
  moveToEnd: number
}): number {
  const { parentId, currentParentId, countedPosition, groupedParents, moveToEnd } = args
  if (parentId != null && parentId !== currentParentId && groupedParents.has(parentId)) return moveToEnd
  return countedPosition
}
