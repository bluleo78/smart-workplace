/**
 * 열린 반복 회차와 딥링크의 ?occurrence 가 서로 다른 회차인지(WP-2682).
 * 반복 회차는 모두 마스터 id 를 같이 써서 id 만으로는 같은 시리즈의 다른 회차를 가려내지 못한다 — 순간(getTime)으로 비교한다
 * (목록 API 는 0초를 줄여 '…T01:00Z' 로 쓸 수 있어 글자 비교는 틀린다).
 * 열린 쪽이 마스터(occurrenceDate 없음 — 회차를 못 찾아 마스터로 연 경우)거나 어느 쪽이든 무효 날짜면 다르다고 보지 않는다 — 무한 재조회 방지.
 */
export function isOtherOccurrence(openOccurrence: string | null | undefined, linkOccurrence: string | null | undefined): boolean {
  if (!openOccurrence || !linkOccurrence) return false
  const open = new Date(openOccurrence).getTime()
  const want = new Date(linkOccurrence).getTime()
  return !Number.isNaN(open) && !Number.isNaN(want) && open !== want
}
