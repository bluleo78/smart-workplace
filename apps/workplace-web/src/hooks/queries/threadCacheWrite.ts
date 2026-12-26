// 스레드 답글 캐시를 이벤트로 고치는 공용 규칙(WP-3678) — 실시간 답글·수정·삭제와 리액션이 함께 쓴다.
import type { InfiniteData, Query, QueryClient } from '@tanstack/react-query';

import { isCachedQuery } from '../../lib/queryCacheWrite';
import type { MessagePage } from '../../types/messaging';
import { messagingKeys } from './messagingKeys';

/** 스레드 캐시를 고치는 함수 — 바꿀 것이 없으면 undefined. again 은 받던 조회가 끝난 뒤 다시 쓰는 때 true. */
type ThreadUpdate = (old: InfiniteData<MessagePage>, again: boolean) => InfiniteData<MessagePage> | undefined;

/**
 * 스레드 캐시 하나를 고친다(WP-3678). 가져오는 중(첫 조회·다음 쪽)이면 그 결과가 시작할 때의 캐시로 덮으므로,
 * 끝난 뒤(성공·실패 모두) 같은 고침을 온 순서대로 한 번 더 쓴다(again=true).
 * 바꿀 것이 없으면 update 가 undefined 를 돌려 캐시를 건드리지 않는다 — 그대로 다시 써도 다음 쪽 실패 상태가 지워진다.
 */
export function writeThread(qc: QueryClient, query: Query, update: ThreadUpdate, again = false) {
  if (!isCachedQuery(qc, query)) return;
  if (query.state.fetchStatus !== 'idle') {
    const retry = () => writeThread(qc, query, update, true);
    void query.promise?.then(retry, retry);
  }
  qc.setQueryData<InfiniteData<MessagePage>>(query.queryKey, (old) => old && update(old, again));
}

/** 받아 둔 모든 스레드에 writeThread 를 한다 — 고침은 스레드마다 따로 만든다(다시 쓸 때 볼 값을 스레드별로 들 수 있게). */
export function writeAllThreads(qc: QueryClient, makeUpdate: (query: Query) => ThreadUpdate) {
  for (const query of qc.getQueryCache().findAll({ queryKey: messagingKeys.threads() })) writeThread(qc, query, makeUpdate(query));
}
