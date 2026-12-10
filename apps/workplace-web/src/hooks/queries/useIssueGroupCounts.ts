// 목록 그룹별 총계(WP-472) — 헤더에 「불러온 행 수」 대신 서버가 같은 필터로 센 정확한 수를 보인다.
import { useQuery } from '@tanstack/react-query';

import { getIssueGroupCounts } from '../../api/issues';
import { withoutViewOrder } from '../../lib/issueFilters';
import type { IssueClientGroupBy, IssueCountableGroupBy, IssueFilters, IssueGroupCountsBy, IssueListGroupBy } from '../../types/issue';
import { keepPreviousInProject } from './useIssueSearch';

const COUNTABLE: ReadonlySet<IssueClientGroupBy> = new Set<IssueCountableGroupBy>(['status', 'priority', 'assignee', 'reporter']);

/**
 * 서버에 보낼 그룹 기준 — 셀 수 없는 그룹(에픽·없음)이면 null.
 * 상태 그룹은 프로젝트 상태(statusId)별 버킷이라 총계도 statusId 로 센다(WP-808) — 키가 버킷 key(statusId 문자열)와 같다.
 * 목록은 상태 목록을 받은 뒤에만 그려(ProjectStatusesGate, WP-870) 범주 버킷으로 묶는 때가 없다.
 */
export function groupCountsBy(groupBy: IssueListGroupBy | null): IssueGroupCountsBy | null {
  if (groupBy === 'status') return 'statusId';
  // 프로젝트 그룹(「모든 이슈」, WP-2316)은 /me/issues/group-counts 가 센다 — 프로젝트 화면에서는 쓰이지 않는다.
  if (groupBy === 'project') return 'project';
  return groupBy != null && COUNTABLE.has(groupBy) ? (groupBy as IssueCountableGroupBy) : null;
}

/**
 * 키는 검색 캐시 prefix(['issues','search',projectKey]) 아래에 둔다 — 이슈 변경 뒤 검색을 무효화하는 곳들이 총계도 함께 다시 받게.
 * (그 prefix 를 패치하는 낙관적 헬퍼는 pages 가 없는 캐시를 건드리지 않는다.) 에픽 그룹·그룹 없음이면 요청하지 않는다.
 */
export function useIssueGroupCounts(
  projectKey: string,
  filters: IssueFilters,
  groupBy: IssueListGroupBy | null,
) {
  const serverGroupBy = groupCountsBy(groupBy);
  return useQuery({
    queryKey: groupCountsQueryKey(projectKey, serverGroupBy, filters),
    queryFn: () => getIssueGroupCounts(projectKey, filters, serverGroupBy!),
    enabled: !!projectKey && serverGroupBy != null,
    // 필터·검색을 바꿀 때 이전 총계를 다음 총계가 올 때까지 유지한다(WP-1929 리뷰 3) —
    // 행은 이전 결과로 자리를 채우는데(useIssueSearchKeepingPrevious 와 같은 방식) 헤더 수만 비워 두면
    // 「총계가 사라졌다가 다시 뜨는」 다른 깜빡임이 생긴다. 새 총계가 오면 그 값으로 대체된다.
    // 다만 같은 프로젝트일 때만 이어 받는다(WP-1929 리뷰 3차 1) — 프로젝트를 옮길 때 A 프로젝트의 그룹 총계가
    // B 헤더에 잠깐 보이기 때문이다. 자리채움 규칙은 검색이 이미 쓰는 keepPreviousInProject 하나로 공유한다
    // (키 셋째 칸이 프로젝트 키인 규칙도 거기서 함께 지킨다 — useIssueSearch.test.ts).
    placeholderData: keepPreviousInProject(projectKey),
  });
}

/**
 * 총계 캐시 키 — 그룹 헤더 총계와 구간 전체 수(아래)가 같은 키를 써서 같은 필터·기준이면 캐시를 나눈다.
 * 정렬(WP-1238)·「끝난 이슈 아래로」(WP-2103)는 뺀다 — 순서만 바뀌고 수는 같으니 바꿀 때마다 총계를 다시 받지 않게(서버에도 보내지 않는다).
 */
function groupCountsQueryKey(projectKey: string, by: IssueGroupCountsBy | null, filters: IssueFilters) {
  return ['issues', 'search', projectKey, 'group-counts', by, withoutViewOrder(filters)] as const;
}

/**
 * 같은 필터에 맞는 이슈 전체 수(WP-1231) — 목록 구간 끝 「더 보기」에 「전체 N건 중 M건 표시」를 보이려고 쓴다. 전용 총계 API 가 없어 group-counts 를
 * 우선순위로 받아 합한다(0건 그룹은 빠지고 우선순위 없음도 한 그룹이라 합이 전체 수다). 키가 검색 prefix 아래라 이슈 변경 무효화에 함께 걸린다.
 * enabled 가 false 면(구간이 접혔거나 다음 페이지가 없으면) 요청하지 않는다.
 * fresh 면 staleTime 을 0 으로 해 캐시된 값이 있어도 켜질 때 다시 받는다.
 */
export function useIssueTotal(projectKey: string, filters: IssueFilters, enabled: boolean, fresh = false) {
  return useQuery({
    queryKey: groupCountsQueryKey(projectKey, 'priority', filters),
    queryFn: () => getIssueGroupCounts(projectKey, filters, 'priority'),
    select: (res) => res.groups.reduce((sum, g) => sum + g.count, 0),
    enabled: !!projectKey && enabled,
    // fresh — 캐시에 남은 옛 총건수로 판정하면 안 될 때(사이클 구간 묶기의 큰 구간 판정, WP-2652) 켜면 켜지는 순간 새로 받는다.
    ...(fresh ? { staleTime: 0 } : {}),
  });
}
