// 인증 뒤 첫 주소가 연락처 목록(/contacts)이면 목록 첫 페이지를 미리 요청한다(WP-3217).
// 화면 청크를 받은 뒤에야 useContacts 가 요청을 내던 직렬 구간을, 청크 받기와 나란히 돌려 첫 화면을 앞당긴다.
import type { QueryClient } from '@tanstack/react-query';

import { parseGroupId } from '@/components/contacts/groupTree.helpers';
import { effectiveContactSort, isExternalView, readContactSort } from '@/lib/contactSortPrefs';
import type { StorageOwner } from '@/lib/userScopedKey';

import { contactsListQuery, readContactsListFilters } from './queries/useContacts';

// 문서당 한 번만 — 연락처 목록 주소에서 판정(요청했거나 그룹 보기라 건너뜀)을 마쳤으면 true 다.
// 연락처 목록 주소가 아니면 소비하지 않는다(같은 문서의 다시 시도 refresh 가 /contacts 에서 다시 부를 수 있게).
// 부르는 곳은 AuthContext 의 토큰 직후 경로 하나다(로그인 뒤 /contacts 로 오는 경로는 미리 요청하지 않는다).
let done = false;

/** 테스트 전용 — 문서당 한 번 플래그를 되돌린다. */
export function resetInitialContactsPrefetchForTest(): void {
  done = false;
}

/**
 * 첫 주소가 /contacts 면 목록 첫 페이지를 미리 요청한다 — 문서당 한 번(WP-3217).
 * AuthContext 가 토큰을 받은 직후(users/me 와 병렬)에 부른다.
 * 목록 필터는 페이지와 같은 readContactsListFilters 로 읽는다 — 키가 같아야 페이지가 이 요청에 붙는다.
 * 그룹 보기(group 이 그룹 id 로 읽힘)는 통합 목록을 끄므로 요청하지 않는다 — 판정은 페이지와 같은 parseGroupId.
 * 외부 보기의 정렬은 사용자별 저장값(owner)을 따른다(WP-3320) — 주인을 모르면 키를 맞출 수 없어 보내지도 소비하지도 않는다.
 */
export function startInitialContactsPrefetch(
  queryClient: QueryClient,
  location: Pick<Location, 'pathname' | 'search'> = window.location,
  owner?: StorageOwner,
): void {
  if (done) return;
  // 정확히 /contacts(끝 슬래시 허용)만 — 하위 경로(/contacts/123)는 대상이 아니다.
  if (!/^\/contacts\/?$/.test(location.pathname)) return;
  const params = new URLSearchParams(location.search);
  const groupId = parseGroupId(params.get('group'));
  const { search, type, organizations, title } = readContactsListFilters(params);
  if (isExternalView(groupId, type) && !owner) return;
  done = true;
  if (groupId != null) return;
  const saved = owner ? readContactSort(owner.userId, owner.tenantId) : 'name';
  const sort = effectiveContactSort(groupId, type, saved);
  const query = contactsListQuery(search, type, organizations, title, { sort, matchProfile: true });
  // 재시도는 앱 전역 정책 그대로 둔다 — 청크가 먼저 와 페이지의 useContacts 가 이 진행 중 요청에 붙으면 이 요청의 설정을 따른다.
  void queryClient.prefetchInfiniteQuery(query).then(() => {
    // 아무도 보기 전에 실패로 끝났으면 실패 캐시를 지운다 — 남겨 두면 나중에 마운트한 페이지가 오류 상태로 시작한다.
    const cached = queryClient.getQueryCache().find({ queryKey: query.queryKey, exact: true });
    if (cached?.state.status === 'error' && cached.getObserversCount() === 0) {
      queryClient.removeQueries({ queryKey: query.queryKey, exact: true });
    }
  });
}
