/**
 * 목록에서 빠진 연락처 대신 초점을 받을 이웃 행의 키를 가까운 차례로 고른다 (WP-2875·WP-3661).
 *
 * 연락처를 지우거나 즐겨찾기에서 풀면 행이 사라져 초점이 BODY 로 떨어진다.
 * 목록 흐름을 이어가도록 뒤 행들을 차례로, 그다음 앞 행들을 가까운 것부터 돌려준다 — 그사이 함께 빠진 이웃은 호출 쪽이 건너뛴다.
 * 목록에 없거나 혼자뿐이면 빈 배열 (호출 쪽이 검색 칸 등으로 대체).
 * 키는 contactRowKey 꼴이다 — 연락처는 구성원/외부가 id 를 따로 매기므로 type 과 id 를 함께 담는다.
 */
export function contactNeighbors(keys: readonly string[], gone: string): string[] {
  const at = keys.indexOf(gone);
  return at < 0 ? [] : [...keys.slice(at + 1), ...keys.slice(0, at).reverse()];
}
