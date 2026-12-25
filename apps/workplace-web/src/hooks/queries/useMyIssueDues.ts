// 캘린더 오버레이용 — "내게 할당 + 마감일 보유" 이슈를 가시 범위로 조회.
// 백엔드 모듈 경계 유지를 위해 캘린더 API 가 아닌 이슈 API(/me/issues)로 조회 후 프론트에서 병합한다.
import { queryOptions, useQuery } from '@tanstack/react-query'
import { format } from 'date-fns'

import { fetchMeIssues } from '../../api/meIssues'
import { flattenUniqueCursorPages } from '../../lib/cursorPaging'
import type { IssueDueMarker } from '../../types/calendar'
import type { IssueResponse, IssueSearchResponse } from '../../types/issue'

// 한 쪽 크기(서버 상한). 마감 이슈는 이보다 많을 수 있어 쪽을 끝까지 이어 받는다(WP-3573).
const PAGE_SIZE = 100
// 완료·취소를 서버에서 빼는 조건(WP-3573).
const OPEN_STATUSES = 'TODO,IN_PROGRESS'

// 쪽을 넘기는 순서. 기본 정렬(최근 수정순)이면 받는 사이 갱신된 이슈가 이미 지나간 앞쪽으로 옮겨가 빠지므로
// 바뀌지 않는 생성 시각 순으로 받는다. 오름차순이라 받는 사이 새로 생긴 이슈도 뒤쪽에서 받는다(WP-3573).
const STABLE_ORDER = { sort: 'createdAt', direction: 'asc' }

// 모든 쪽을 받는다. 어느 쪽이든 실패하면 일부만 센 값 대신 전체를 거부한다(WP-3573).
async function fetchAllDues(params: Record<string, string>, signal: AbortSignal): Promise<IssueResponse[]> {
  const pages: IssueSearchResponse[] = []
  let cursor: string | null = null
  do {
    const page: IssueSearchResponse = await fetchMeIssues({ ...params, ...STABLE_ORDER }, cursor, PAGE_SIZE, signal)
    pages.push(page)
    cursor = page.nextCursor
  } while (cursor)
  // 같은 이슈가 두 쪽에 와도 한 번만 센다. 화면 순서는 서버 기본 정렬(최근 수정순)과 같게 되돌린다 — 같은 날 마감끼리의 순서가 이 순서를 따른다.
  return flattenUniqueCursorPages(pages, (issue) => issue.id).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id - a.id)
}

// from/to(ISO 범위)와 겹치는 내 이슈 마감일 마커 조회 옵션 — useMyIssueDues 와 모바일 목록 청크 조회(useAgendaChunks)가
// 같은 키(['my-issue-dues', dueFrom, dueTo])·조회 함수를 공유해 캐시·무효화가 함께 동작한다(WP-136).
// openOnly 는 열린 이슈만 받는다 — 결과가 달라 키 끝에 'open' 을 붙여 캐시를 나눈다(WP-3573).
export function myIssueDuesQueryOptions(from: string, to: string, options?: { openOnly?: boolean }) {
  // 백엔드 dueFrom/dueTo 는 LocalDate(yyyy-MM-dd) — ISO 범위를 날짜로 변환.
  const dueFrom = format(new Date(from), 'yyyy-MM-dd')
  const dueTo = format(new Date(to), 'yyyy-MM-dd')

  const openOnly = options?.openOnly ?? false
  const params: Record<string, string> = { assignee: 'me', dueFrom, dueTo }
  if (openOnly) params.status = OPEN_STATUSES

  return queryOptions<IssueDueMarker[]>({
    queryKey: openOnly ? ['my-issue-dues', dueFrom, dueTo, 'open'] : ['my-issue-dues', dueFrom, dueTo],
    // signal 을 모든 쪽 요청에 넘겨, 화면을 떠나면 남은 쪽을 받지 않는다(WP-3573).
    queryFn: async ({ signal }) => {
      const issues = await fetchAllDues(params, signal)
      return issues
        .filter((i) => i.dueDate)
        .map((i) => ({
          issueId: i.id,
          projectKey: i.projectKey,
          number: i.number,
          title: i.title,
          dueDate: i.dueDate as string,
          status: i.status,
        }))
    },
    staleTime: 10_000,
    refetchOnWindowFocus: false,
  })
}

// from/to(ISO, 가시 범위)와 겹치는 내 이슈 마감일 마커를 조회한다.
export function useMyIssueDues(from: string, to: string, options?: { enabled?: boolean; openOnly?: boolean }) {
  return useQuery({ ...myIssueDuesQueryOptions(from, to, options), enabled: options?.enabled ?? true })
}
