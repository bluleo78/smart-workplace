// 이미 받은 쿼리의 값만 고쳐 쓰는 공용 규칙 — SSE 이벤트로 캐시를 고치는 곳(이슈 챗 스레드·메시지의 드라이브 링크)이 함께 쓴다(WP-3411).

import type { Query, QueryClient } from '@tanstack/react-query';

/** 그사이 캐시에서 빠지지 않은 같은 쿼리인가 — 빠진 쿼리에 setQueryData 를 부르면 새 쿼리가 생긴다. */
export function isCachedQuery(qc: QueryClient, q: Query): boolean {
  return qc.getQueryCache().get(q.queryHash) === q;
}

/**
 * 받은 시각과 무효화 표시를 그대로 둔 채 값만 쓴다.
 * setQueryData 는 시각을 올리고 무효화 표시를 지워, 그대로 부르면 다음에 열 때 다시 읽어야 할 쿼리가 신선한 것으로 보인다.
 */
export function setDataKeepingFreshness<T>(qc: QueryClient, q: Query, data: T): void {
  const wasInvalidated = q.state.isInvalidated;
  qc.setQueryData<T>(q.queryKey, data, { updatedAt: q.state.dataUpdatedAt });
  // 표시만 다시 건다 — 요청은 보내지 않는다.
  if (wasInvalidated) q.invalidate();
}
