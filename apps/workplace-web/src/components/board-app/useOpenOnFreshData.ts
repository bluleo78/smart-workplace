import { useState } from 'react'

/**
 * 편집 폼을 새 응답으로 한 번만 연다(WP-3158·WP-3169).
 * - 화면을 열 때 이미 있던 캐시로는 열지 않는다 — 옛 값·옛 version 이거나 그사이 사라진 것일 수 있다.
 * - 한 번 열면 붙잡는다 — 뒤의 재조회 실패·권한 변화가 쓰던 폼을 없애지 않게.
 * opened 는 폼을 연 값, fresh 는 화면을 연 뒤 받은 값(아직이면 undefined).
 */
export function useOpenOnFreshData<T>(query: { data?: T; dataUpdatedAt: number }, canOpen: (data: T) => boolean) {
  const [cachedAt] = useState(query.dataUpdatedAt)
  const [opened, setOpened] = useState<T | null>(null)
  const fresh = query.dataUpdatedAt > cachedAt ? query.data : undefined
  if (opened === null && fresh !== undefined && canOpen(fresh)) setOpened(() => fresh)
  return { opened, fresh }
}
