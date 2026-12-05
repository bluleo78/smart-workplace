// 「모든 이슈」 목록 데이터 훅(WP-2316) — 프로젝트 쪽 useIssueSearchKeepingPrevious·useIssueGroupCounts 와 같은 반환 모양.
// 키는 ['all-issues', …] 로 프로젝트 검색 캐시('issues')와 갈라 둔다 — 프로젝트 화면의 낙관적 패치가 여기를 건드리지 않게.
// 무효화는 lib/resourceInvalidation 의 issueTargets 등이 ['all-issues'] 를 직접 넣고, 이슈 쓰기 훅은 ['me-issues'] 옆에 함께 무효화한다(SSE 는 내 변경에도 오므로 이 경로가 단일 기구).
import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query'

import { fetchAllIssueGroupCounts, searchAllIssues } from '../../api/allIssues'
import { allIssuesServerParams } from '../../lib/allIssuesParams'
import { withoutViewOrder } from '../../lib/issueFilters'
import type { IssueFilters, IssueListGroupBy } from '../../types/issue'

/**
 * 여러 프로젝트 이슈 무한 조회 — 조건(프로젝트·필터)을 바꾸면 새 결과가 올 때까지 이전 목록을 둔다(isPlaceholderData 로 흐림).
 * enabled 로 범위가 「모든」 이 아닐 때 요청을 막는다(훅은 조건부 호출을 못 해 IssueListView 가 둘 다 부른다).
 * groupBy 는 서버 정렬 주입(withListOrder)만 정한다 — 그룹이 있으면 끝난 이슈 아래로를 주입하지 않는다.
 */
export function useAllIssuesSearchKeepingPrevious(
  projectKeys: string[],
  filters: IssueFilters,
  groupBy: IssueListGroupBy | null = null,
  size = 30,
  enabled = true,
) {
  return useInfiniteQuery({
    queryKey: ['all-issues', 'search', projectKeys, filters, size, groupBy] as const,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => {
      const params = allIssuesServerParams(projectKeys, filters, groupBy)
      if (pageParam) params.set('cursor', pageParam)
      params.set('size', String(size))
      return searchAllIssues(params, signal)
    },
    getNextPageParam: (last) => last.nextCursor,
    enabled,
    placeholderData: keepPreviousData,
  })
}

/**
 * 프로젝트별 총계 — groupBy 가 project 일 때만 켜진다(그 밖의 그룹은 이번 범위에서 총계를 내지 않는다).
 * 정렬은 총계에 영향이 없어 키에서 뺀다(순서만 바꿀 때 다시 받지 않게). 이전 총계를 새 총계가 올 때까지 유지한다(깜빡임 방지).
 */
export function useAllIssueGroupCounts(
  projectKeys: string[],
  filters: IssueFilters,
  groupBy: IssueListGroupBy | null,
  enabled = true,
) {
  return useQuery({
    queryKey: ['all-issues', 'group-counts', projectKeys, withoutViewOrder(filters), groupBy] as const,
    queryFn: ({ signal }) => fetchAllIssueGroupCounts(allIssuesServerParams(projectKeys, filters, groupBy), signal),
    enabled: enabled && groupBy === 'project',
    placeholderData: keepPreviousData,
  })
}
