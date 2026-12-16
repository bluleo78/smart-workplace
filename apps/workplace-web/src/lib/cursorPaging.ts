// 커서 페이징 API 를 무한 스크롤(useInfiniteQuery)로 이어 붙일 때 쓰는 공통 규칙 (WP-2898).

/**
 * 커서 페이지 합본을 키 기준 중복 제거해 평탄화한다.
 * 정렬 키(예: 이름)가 커서라 페이지를 받는 사이 항목이 개명되면 같은 행이 두 페이지에 오므로,
 * 그대로 이어 붙이면 같은 행이 두 번 보이고 React key 가 충돌한다. 처음 나온 자리만 남긴다.
 * 처음 나온 쪽은 앞 페이지의 옛 값일 수 있지만, 개명은 연락처 실시간 이벤트로 목록 전체를 다시 받게 하므로(새 커서로 처음부터)
 * 잠깐의 옛 값은 받아들인다 — 새 값 쪽을 고르면 이름순 자리와 맞지 않는 곳에 그려진다.
 */
export function flattenUniqueCursorPages<T>(pages: { items: T[] }[] | undefined, idOf: (item: T) => unknown): T[] {
  const seen = new Set<unknown>()
  const out: T[] = []
  for (const p of pages ?? []) {
    for (const item of p.items) {
      const id = idOf(item)
      if (seen.has(id)) continue
      seen.add(id)
      out.push(item)
    }
  }
  return out
}
