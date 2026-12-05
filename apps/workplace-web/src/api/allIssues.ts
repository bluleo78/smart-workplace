// 「모든 이슈」(/issues) — 내가 볼 수 있는 모든 프로젝트의 이슈를 한 목록으로. /me/issues 에 project(CSV) 필터를 더해 쓴다(WP-2316).
import type { IssueFilterOptions, IssueGroupCountsResponse, IssueSearchResponse } from '../types/issue'
import { client } from './client'

/** 총계를 내는 그룹 기준(WP-2317) — 서버 /me/issues/group-counts 가 받는 넷. */
export type AllIssueGroupCountsBy = 'project' | 'status' | 'assignee' | 'priority'

/** 여러 프로젝트 이슈 검색 — params 는 allIssuesServerParams 가 만든 서버 파라미터(필터·정렬·project), cursor·size 는 호출부가 얹는다. */
export async function searchAllIssues(params: URLSearchParams, signal?: AbortSignal): Promise<IssueSearchResponse> {
  const { data } = await client.get<IssueSearchResponse>(`/me/issues?${params.toString()}`, { signal })
  return data
}

/** 그룹 총계 — 목록 묶음 머리 수. params 는 검색과 같은 서버 파라미터(allIssuesServerParams, 이름 필터 포함)에 호출부가 groupBy 를 얹은 것. */
export async function fetchAllIssueGroupCounts(params: URLSearchParams, signal?: AbortSignal): Promise<IssueGroupCountsResponse> {
  const { data } = await client.get<IssueGroupCountsResponse>(`/me/issues/group-counts?${params.toString()}`, { signal })
  return data
}

/** 이름 필터 선택지(WP-2317) — 고른 프로젝트 범위(없으면 내가 볼 수 있는 모든 프로젝트)의 라벨·상태·유형·담당자 이름. */
export async function fetchIssueFilterOptions(projectKeys: string[], signal?: AbortSignal): Promise<IssueFilterOptions> {
  const qs = projectKeys.length ? `?${new URLSearchParams({ project: projectKeys.join(',') }).toString()}` : ''
  const { data } = await client.get<IssueFilterOptions>(`/me/issue-filter-options${qs}`, { signal })
  return data
}
