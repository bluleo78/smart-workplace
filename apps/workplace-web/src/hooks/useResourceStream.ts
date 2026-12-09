// resource.changed SSE 핸들러 (WP-59) — 통합 스트림 라우터(useEventStream)가 호출.
// 서버의 범용 변경 이벤트를 리소스별 무효화 규칙(lib/resourceInvalidation)으로 풀어 배처에 넣는다.

import type { QueryClient } from '@tanstack/react-query';

import { getContactFavoriteOriginId } from '../lib/contactFavoriteEvents';
import {
  createInvalidationBatcher,
  invalidationTargets,
  type ResourceChangedPayload,
} from '../lib/resourceInvalidation';

// QueryClient 는 앱에 하나 — 배처도 qc 당 하나를 재사용해 이벤트 간 중복을 합친다.
const batchers = new WeakMap<QueryClient, ReturnType<typeof createInvalidationBatcher>>();

export function handleResourceEvent(qc: QueryClient, data: unknown) {
  const p = data as ResourceChangedPayload | undefined;
  if (!p?.resource) return;
  if (p.resource === 'contact') {
    // 요청을 보낸 탭은 HTTP 성공 콜백이 조회한다 — 동일 변경의 SSE 반향을 건너뛴다.
    if (p.favorite && p.favoriteOriginId === getContactFavoriteOriginId()) return;
    // 첫 목록·상세 GET 이 진행 중이면 배치 무효화가 그 응답을 재사용할 수 있어 먼저 취소한다 — 뒤의 배치가 active 쿼리를 새로 받는다.
    void qc.cancelQueries({ queryKey: ['contacts'] });
  }
  let b = batchers.get(qc);
  if (!b) {
    b = createInvalidationBatcher(qc);
    batchers.set(qc, b);
  }
  b.enqueue(invalidationTargets(p));
}
