// 홈 「이슈 목록」 위젯의 저장한 뷰 모드 데이터 훅(WP-2319) — 뷰 → 이슈 한 쪽.
// 프로젝트 뷰는 프로젝트 이슈 검색, 「모든 이슈」 뷰는 /issues 화면(AllIssuesPage)과 같은 변환 순서로 /me/issues 를 부른다:
// 프로젝트 키 가르기(볼 수 있는 것만) → 필터·이름 필터 파싱 → 이름 필터가 있으면 선택지 대기 → 서버 파라미터 → 검색.
// 어떤 경우에도 범위를 넓히지 않는다 — 뷰가 지목한 프로젝트가 모두 볼 수 없으면 요청 없이 빈 결과를 낸다(빈 키는 서버가 「내 모든 프로젝트」로 읽는다).
import { useQuery } from '@tanstack/react-query'
import { useMemo } from 'react'

import { useAllIssuesSearchKeepingPrevious,useIssueFilterOptions } from '@/hooks/queries/useAllIssues'
import { useIssueSearch } from '@/hooks/queries/useIssueSearch'
import { allProjectsQuery } from '@/hooks/queries/useProjects'
import type { ListQueryWithLoading } from '@/hooks/useListUnavailable'
import { needsFilterOptions, parseNameFilters, parseProjectKeys, splitVisibleProjectKeys } from '@/lib/allIssuesParams'
import { parseFilters } from '@/lib/issueFilters'
import { showsLoadError } from '@/lib/queryFailure'
import { savedViewQueryToParams } from '@/lib/savedViewQuery'
import type { IssueResponse } from '@/types/issue'
import type { AccessibleSavedView } from '@/types/savedView'

/** 위젯이 한 번에 보이는 최대 행 수 — 위젯은 첫 쪽만 그린다(다음 쪽 없음). */
export const SAVED_VIEW_ROW_LIMIT = 20

export interface SavedViewIssuesResult {
  /** 받은 이슈 — 아직 없으면 undefined, 볼 수 있는 프로젝트가 하나도 없어 부르지 않았으면 빈 배열. */
  items: IssueResponse[] | undefined
  /** 첫 쪽 뒤에 더 있는지 — 건수 표기에 「N+」를 붙이는 기준. */
  hasMore: boolean
  /** 첫 조회 대기 중(요청을 아직 못 보내는 대기 포함). */
  isLoading: boolean
  /** 실패 안내를 그릴지 — 프로젝트 목록·필터 선택지·검색 중 하나라도 실패. */
  failed: boolean
  isFetching: boolean
  /** 실패한 조회를 다시 부른다. */
  refetch: () => void
  /** 판정에 쓴 조회들 — 끊겨 멈췄는지·그 끊김이 이어지는지 묶어 보는 데 쓴다(WP-3604). 부르지 않는 경우는 빈 배열. */
  queries: ListQueryWithLoading[]
}

/** 부르지 않았을 때의 빈 결과 — 각 분기가 필요한 필드(items·failed 등)만 덮어쓴다. */
const EMPTY: SavedViewIssuesResult = {
  items: undefined,
  hasMore: false,
  isLoading: false,
  failed: false,
  isFetching: false,
  refetch: () => {},
  queries: [],
}

/** view 가 없으면(없는 뷰·모드 아님) 아무것도 부르지 않는다. */
export function useSavedViewIssues(view: AccessibleSavedView | undefined, size = SAVED_VIEW_ROW_LIMIT): SavedViewIssuesResult {
  const isProjectView = !!view?.projectKey
  const isAllView = !!view && !view.projectKey
  const query = view?.query ?? ''

  // ── 프로젝트 뷰: 저장 뷰를 여는 것과 같은 변환(group 기본 보정 포함) 뒤 프로젝트 이슈 검색. ──
  const projectFilters = useMemo(() => parseFilters(savedViewQueryToParams(query)), [query])
  const projectSearch = useIssueSearch(view?.projectKey ?? '', projectFilters, size, isProjectView)

  // ── 모든 이슈 뷰: AllIssuesPage 와 같은 순서. query 하나에서 파생되는 조각을 한 번에 파싱한다. ──
  const { filters, names, urlKeys } = useMemo(() => {
    const urlParams = new URLSearchParams(query)
    return { filters: parseFilters(urlParams), names: parseNameFilters(urlParams), urlKeys: parseProjectKeys(urlParams) }
  }, [query])
  // 볼 수 있는 프로젝트 목록(AllIssuesPage 와 같은 캐시) — 받기 전에는 판정할 수 없어 요청을 미룬다(받기 전 키 그대로 보내면 볼 수 없는 키까지 간다).
  // 모든 이슈 뷰일 때만 받는다 — 내 이슈 모드 위젯이 프로젝트 목록을 괜히 부르지 않게.
  const projects = useQuery({ ...allProjectsQuery(), enabled: isAllView })
  const visibleKeys = useMemo(() => (projects.data ? projects.data.content.map((p) => p.key) : undefined), [projects.data])
  const { visible: projectKeys, hidden: hiddenKeys } = useMemo(() => splitVisibleProjectKeys(urlKeys, visibleKeys), [urlKeys, visibleKeys])
  const allHidden = projectKeys.length === 0 && hiddenKeys.length > 0
  const needsOptions = needsFilterOptions(names)
  const filterOptions = useIssueFilterOptions(projectKeys, isAllView && !allHidden && needsOptions && projects.data != null)
  // 선택지 쿼리도 keepPreviousData 라, 다른 「모든 이슈」 뷰로 바꾸면 새 프로젝트 선택지가 오기 전까지 이전 뷰의 선택지를 준다.
  // 그것으로 이름을 풀면 잘못된(또는 빈) 검색이 돌므로 자리표시 데이터는 아직 없는 것으로 본다(WP-2319 리뷰 후속).
  const optionsData = filterOptions.isPlaceholderData ? undefined : filterOptions.data
  const allSearch = useAllIssuesSearchKeepingPrevious(
    projectKeys,
    filters,
    null,
    names,
    optionsData,
    size,
    isAllView && !allHidden && projects.data != null,
  )

  if (isProjectView) {
    return {
      items: projectSearch.data?.pages[0]?.items,
      hasMore: projectSearch.data?.pages[0]?.hasMore === true,
      isLoading: projectSearch.isLoading,
      failed: showsLoadError(projectSearch),
      isFetching: projectSearch.isFetching,
      refetch: () => void projectSearch.refetch(),
      queries: [projectSearch],
    }
  }
  if (!isAllView) {
    return EMPTY
  }
  // 모든 볼 수 없음 — 요청 없이 빈 결과(프로젝트 목록을 받은 뒤에만 판정되므로 로딩 중에는 해당 없음).
  if (allHidden) return { ...EMPTY, items: [] }

  const needed = [projects, ...(needsOptions ? [filterOptions] : []), allSearch]
  const failedQueries = needed.filter((q) => showsLoadError(q))
  // 프로젝트 목록·선택지를 기다리는 동안에도 로딩으로 본다 — 검색이 enabled 가 아니면 isLoading 이 거짓이라 빈 상태가 번쩍인다.
  const waiting = projects.data == null || (needsOptions && optionsData == null)
  return {
    items: allSearch.data?.pages[0]?.items,
    hasMore: allSearch.data?.pages[0]?.hasMore === true,
    // 뷰를 바꾸면 keepPreviousData 가 이전 뷰의 행을 남긴다 — 위젯은 그것을 새 뷰의 결과로 보이지 않게 로딩으로 본다.
    isLoading: failedQueries.length === 0 && (waiting || allSearch.isLoading || allSearch.isPlaceholderData),
    failed: failedQueries.length > 0,
    isFetching: projects.isFetching || filterOptions.isFetching || allSearch.isFetching,
    refetch: () => failedQueries.forEach((q) => void q.refetch()),
    queries: needed,
  }
}
