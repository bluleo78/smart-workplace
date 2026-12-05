// 「모든 이슈」 목록 데이터 훅(WP-2316) — 프로젝트 쪽 useIssueSearchKeepingPrevious·useIssueGroupCounts 와 같은 반환 모양.
// 키는 ['all-issues', …] 로 프로젝트 검색 캐시('issues')와 갈라 둔다 — 프로젝트 화면의 낙관적 패치가 여기를 건드리지 않게.
// 무효화는 lib/resourceInvalidation 의 issueTargets 등이 ['all-issues'] 를 직접 넣고, 이슈 쓰기 훅은 ['me-issues'] 옆에 함께 무효화한다(SSE 는 내 변경에도 오므로 이 경로가 단일 기구).
import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query'

import { type AllIssueGroupCountsBy, fetchAllIssueGroupCounts, fetchIssueFilterOptions, searchAllIssues } from '../../api/allIssues'
import { type AllIssueNameFilters, allIssuesServerParams, EMPTY_NAME_FILTERS, needsFilterOptions } from '../../lib/allIssuesParams'
import { withoutViewOrder } from '../../lib/issueFilters'
import type { IssueFilterOptions, IssueFilters, IssueListGroupBy } from '../../types/issue'

/** 총계를 낼 수 있는 그룹 기준이면 그 값, 아니면 null(에픽·보고자·없음 — 서버가 세지 않는다, WP-2317). */
export function allGroupCountsBy(groupBy: IssueListGroupBy | null): AllIssueGroupCountsBy | null {
  return groupBy === 'project' || groupBy === 'status' || groupBy === 'assignee' || groupBy === 'priority' ? groupBy : null
}

/**
 * 이름 필터 선택지(WP-2317) — 고른 프로젝트 범위의 라벨·상태·유형·담당자 이름. 프로젝트 칩을 바꾸면 범위가 달라져 키에 키 목록을 싣는다.
 * 이슈 쓰기로 라벨 등이 바뀌어도 선택지는 천천히 변하므로 기본 stale 규칙에 맡긴다. enabled 로 모든 이슈 화면이 아닐 때 막는다.
 */
export function useIssueFilterOptions(projectKeys: string[], enabled = true) {
  return useQuery({
    queryKey: ['me', 'issue-filter-options', projectKeys.join(',')] as const,
    queryFn: ({ signal }) => fetchIssueFilterOptions(projectKeys, signal),
    enabled,
    placeholderData: keepPreviousData,
  })
}

/**
 * 이름 필터가 있을 때만 선택지가 파라미터에 영향을 준다 — keyOptions 는 쿼리 키용(없을 때 키에 넣으면 선택지가 도착하는 순간 같은 요청이 키만 바뀌어
 * 다시 나간다), ready 는 조회 가능 여부(이름 필터가 있으면 선택지가 와야 서버 파라미터를 만든다 — 먼저 보내면 필터 없는 목록이 잠깐 보인다, WP-2317).
 */
function nameFilterGate(names: AllIssueNameFilters, options: IssueFilterOptions | undefined) {
  const needs = needsFilterOptions(names)
  return { keyOptions: needs ? options : undefined, ready: !needs || options != null }
}

/**
 * 여러 프로젝트 이슈 무한 조회 — 조건(프로젝트·필터)을 바꾸면 새 결과가 올 때까지 이전 목록을 둔다(isPlaceholderData 로 흐림).
 * enabled 로 범위가 「모든」 이 아닐 때 요청을 막는다(훅은 조건부 호출을 못 해 IssueListView 가 둘 다 부른다).
 * groupBy 는 서버 정렬 주입(withListOrder)만 정한다 — 그룹이 있으면 끝난 이슈 아래로를 주입하지 않는다.
 */
export function useAllIssuesSearchKeepingPrevious(
  projectKeys: string[],
  filters: IssueFilters,
  groupBy: IssueListGroupBy | null = null,
  names: AllIssueNameFilters = EMPTY_NAME_FILTERS,
  options: IssueFilterOptions | undefined = undefined,
  size = 30,
  enabled = true,
) {
  const { keyOptions, ready } = nameFilterGate(names, options)
  return useInfiniteQuery({
    queryKey: ['all-issues', 'search', projectKeys, filters, size, groupBy, names, keyOptions] as const,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => {
      const params = allIssuesServerParams(projectKeys, filters, groupBy, names, options)
      if (pageParam) params.set('cursor', pageParam)
      params.set('size', String(size))
      return searchAllIssues(params, signal)
    },
    getNextPageParam: (last) => last.nextCursor,
    enabled: enabled && ready,
    placeholderData: keepPreviousData,
  })
}

/**
 * 그룹 총계 — groupBy 가 project·status·assignee·priority 일 때 켜진다(그 밖의 그룹은 서버가 세지 않는다, WP-2317).
 * 정렬은 총계에 영향이 없어 키에서 뺀다(순서만 바꿀 때 다시 받지 않게). 이전 총계를 새 총계가 올 때까지 유지한다(깜빡임 방지).
 * 이름 필터가 있으면 선택지가 온 뒤에 센다(목록 조회와 같은 파라미터여야 총계가 행과 맞는다).
 */
export function useAllIssueGroupCounts(
  projectKeys: string[],
  filters: IssueFilters,
  groupBy: IssueListGroupBy | null,
  names: AllIssueNameFilters = EMPTY_NAME_FILTERS,
  options: IssueFilterOptions | undefined = undefined,
  enabled = true,
) {
  const by = allGroupCountsBy(groupBy)
  const { keyOptions, ready } = nameFilterGate(names, options)
  return useQuery({
    queryKey: ['all-issues', 'group-counts', projectKeys, withoutViewOrder(filters), by, names, keyOptions] as const,
    queryFn: ({ signal }) => {
      const params = allIssuesServerParams(projectKeys, filters, by, names, options)
      params.set('groupBy', by!)
      return fetchAllIssueGroupCounts(params, signal)
    },
    enabled: enabled && by != null && ready,
    placeholderData: keepPreviousData,
  })
}
