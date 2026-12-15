// AI 위임 작업 목록(cursor 무한 스크롤)·상태별 건수 — 키 루트 'ai-tasks' 는 issue resource.changed 로 무효화된다.
// 범위·칩·facet 을 바꾸면 키가 바뀐다 — 새 결과가 올 때까지 이전 결과를 두어(keepPreviousData) "로딩 중…" 깜빡임을 없앤다.
import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query'

import { type AiTaskCounts, fetchAiTaskCounts, fetchAiTasks } from '../../api/aiTasks'
import type { IssueSearchResponse } from '../../types/issue'

// opts.enabled — false 면 조회하지 않는다(기본 true). 예: 결과 안내 영역이 AI별 보기에서 이 조회를 끈다(WP-2877).
export function useAiTasks(params: Record<string, string>, size = 30, opts?: { enabled?: boolean }) {
  return useInfiniteQuery<IssueSearchResponse, Error>({
    queryKey: ['ai-tasks', 'list', params, size],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => fetchAiTasks(params, pageParam as string | null, size),
    getNextPageParam: (last) => last.nextCursor,
    enabled: opts?.enabled,
    placeholderData: keepPreviousData,
  })
}

// opts.enabled — false 면 조회하지 않는다(기본 true). 예: 결과 안내 영역이 AI별 보기에서 이 조회를 끈다(WP-2877).
export function useAiTaskCounts(params: Record<string, string>, opts?: { enabled?: boolean }) {
  return useQuery<AiTaskCounts, Error>({
    queryKey: ['ai-tasks', 'counts', params],
    queryFn: () => fetchAiTaskCounts(params),
    enabled: opts?.enabled,
    placeholderData: keepPreviousData,
  })
}
