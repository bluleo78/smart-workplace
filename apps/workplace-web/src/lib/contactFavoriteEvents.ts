// 즐겨찾기 요청 탭 식별자 — 같은 탭의 SSE 반향만 건너뛰어 성공 후 목록 재조회를 한 번으로 유지한다.
const favoriteOriginId =
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `favorite-${Date.now()}-${Math.random().toString(36).slice(2)}`

/** 즐겨찾기 요청과 이벤트에 공통으로 실을 브라우저 탭 식별자. */
export function getContactFavoriteOriginId(): string {
  return favoriteOriginId
}
