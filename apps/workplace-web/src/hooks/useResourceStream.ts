// resource.changed SSE 핸들러 (WP-59) — 통합 스트림 라우터(useEventStream)가 호출.
// 서버의 범용 변경 이벤트를 리소스별 무효화 규칙(lib/resourceInvalidation)으로 풀어 배처에 넣는다.

import type { QueryClient } from '@tanstack/react-query';

import { getContactFavoriteOriginId } from '../lib/contactFavoriteEvents';
import { withoutOwnReadEchoCounts } from '../lib/mailOwnReadEcho';
import { isOwnNotificationEcho } from '../lib/notificationOwnChangeEcho';
import {
  createInvalidationBatcher,
  invalidationTargets,
  type ResourceChangedPayload,
} from '../lib/resourceInvalidation';
import { enqueueDriveLinkRefresh } from './messageDriveLinkRefresh';
import { invalidateSpacePageDetails } from './useWikiStream';

// QueryClient 는 앱에 하나 — 배처도 qc 당 하나를 재사용해 이벤트 간 중복을 합친다.
const batchers = new WeakMap<QueryClient, ReturnType<typeof createInvalidationBatcher>>();

export function handleResourceEvent(qc: QueryClient, data: unknown) {
  const p = data as ResourceChangedPayload | undefined;
  if (!p?.resource) return;
  // 메시지 캐시는 무효화 규칙 밖이다 — 열린 메시지의 드라이브 링크는 따로 다시 읽는다(WP-3411).
  enqueueDriveLinkRefresh(qc, p);
  // 내가 건 알림 읽음·보관 변경의 반향은 그 훅이 직접 다시 받으므로 중복 무효화를 건너뛴다(WP-2619).
  if (isOwnNotificationEcho(p)) return;
  if (p.resource === 'contact') {
    // 요청을 보낸 탭은 HTTP 성공 콜백이 조회한다 — 동일 변경의 SSE 반향을 건너뛴다(WP-2618).
    if (p.favorite && p.favoriteOriginId === getContactFavoriteOriginId()) return;
  }
  // 노트 상세 키에는 스페이스가 없어 규칙(키 목록)으로 좁힐 수 없다 — 지워진 스페이스의 상세만 캐시에서 찾아 다시 받는다(WP-3636).
  if (p.resource === 'wiki-space' && p.op === 'deleted' && p.spaceId != null) invalidateSpacePageDetails(qc, p.spaceId);
  let b = batchers.get(qc);
  if (!b) {
    b = createInvalidationBatcher(qc);
    batchers.set(qc, b);
  }
  // WP-2615: 내 읽음 전환의 반향이면 전환이 이미 다시 받는 수 키(안 읽은 수·탭 합계·홈 요약)는 뺀다 — 같은 조회가 두 번 나가지 않게.
  // 다른 탭·기기의 변경이나 목록·상세·연결 이슈 무효화는 그대로 반영된다.
  b.enqueue(withoutOwnReadEchoCounts(p, invalidationTargets(p)));
}
