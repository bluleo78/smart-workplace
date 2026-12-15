/**
 * 연락처 삭제 뒤 초점을 받을 인접 행을 고른다 (WP-2875).
 *
 * 상세 패널에서 삭제를 확인하면 상세가 닫히며 초점이 BODY 로 떨어진다.
 * 목록 흐름을 이어가도록 삭제된 행의 다음 행을, 마지막이면 이전 행을 돌려준다.
 * 목록에 없거나 혼자뿐이면 null (호출 쪽이 검색 칸 등으로 대체).
 * 연락처는 구성원/외부가 id 를 따로 매기므로 type 과 id 를 함께 비교한다.
 */
export function pickContactAfterDelete<T extends { type: string; id: number }>(
  items: readonly T[],
  deleted: { type: string; id: number },
): T | null {
  const index = items.findIndex((item) => item.type === deleted.type && item.id === deleted.id);
  if (index < 0) return null;
  return items[index + 1] ?? items[index - 1] ?? null;
}
