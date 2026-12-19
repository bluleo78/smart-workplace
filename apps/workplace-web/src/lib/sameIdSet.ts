/**
 * 두 id 목록이 같은 집합인가 — 순서·중복과 무관하게 같은 id 들이면 true (WP-3072).
 * 역할 선택이 서버에서 읽은 역할과 같은지(바뀐 것이 없는지) 가릴 때 쓴다.
 */
export function sameIdSet(a: readonly number[], b: readonly number[]): boolean {
  const setB = new Set(b)
  return new Set(a).size === setB.size && a.every((id) => setB.has(id))
}
