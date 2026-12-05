// 「모든 이슈」(/issues) — 내가 볼 수 있는 모든 프로젝트의 이슈를 한 목록으로. /me/issues 에 project(CSV) 필터를 더해 쓴다(WP-2316).
import type { IssueGroupCountsResponse, IssueSearchResponse } from '../types/issue'
import { client } from './client'

/** 여러 프로젝트 이슈 검색 — params 는 allIssuesServerParams 가 만든 서버 파라미터(필터·정렬·project), cursor·size 는 호출부가 얹는다. */
export async function searchAllIssues(params: URLSearchParams, signal?: AbortSignal): Promise<IssueSearchResponse> {
  const { data } = await client.get<IssueSearchResponse>(`/me/issues?${params.toString()}`, { signal })
  return data
}

/** 프로젝트별 총계 — 목록 묶음 머리 수. 같은 필터로 센 정확한 수(목록은 30개씩 불러온다). */
export async function fetchAllIssueGroupCounts(params: URLSearchParams, signal?: AbortSignal): Promise<IssueGroupCountsResponse> {
  const sp = new URLSearchParams(params)
  sp.set('groupBy', 'project')
  const { data } = await client.get<IssueGroupCountsResponse>(`/me/issues/group-counts?${sp.toString()}`, { signal })
  return data
}
