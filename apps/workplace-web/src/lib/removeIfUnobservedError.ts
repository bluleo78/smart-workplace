import type { QueryClient } from '@tanstack/react-query'

/**
 * 미리 받기가 아무도 보기 전에 실패로 끝났으면 그 조회의 실패 캐시를 지운다(WP-2087 규칙 — WP-3220 에서 한 곳으로 모음).
 * 왜: 남겨 두면 나중에 마운트한 화면이 오류 상태로 시작해 오류 화면을 먼저 비춘 뒤 다시 요청한다.
 * 지우면 화면이 로딩부터 새로 요청하고 오류 처리는 화면 한 곳에 남는다. 관찰자가 있으면 그 화면이 오류를 맡으므로 두지 않는다.
 */
export function removeIfUnobservedError(queryClient: QueryClient, queryKey: readonly unknown[]): void {
  const cached = queryClient.getQueryCache().find({ queryKey, exact: true })
  if (cached?.state.status === 'error' && cached.getObserversCount() === 0) {
    queryClient.removeQueries({ queryKey, exact: true })
  }
}
