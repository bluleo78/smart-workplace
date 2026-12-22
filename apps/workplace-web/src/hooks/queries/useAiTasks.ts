// AI 위임 작업 목록(cursor 무한 스크롤)·상태별 건수 — 키 루트 'ai-tasks' 는 issue resource.changed 로 무효화된다.
// 범위·칩·facet 을 바꾸면 키가 바뀐다 — 새 결과가 올 때까지 이전 결과를 두어(keepPreviousData) "로딩 중…" 깜빡임을 없앤다.
import { infiniteQueryOptions, keepPreviousData, queryOptions, useInfiniteQuery, useQuery } from '@tanstack/react-query'

import { fetchAiTaskCounts, fetchAiTasks } from '../../api/aiTasks'

/** 목록 한 쪽 크기 — 보기(useAiTasks 기본값)와 안내 영역(aiTasksKeys.list 기본값)이 같은 키를 쓰게 한 곳에 둔다. */
export const AI_TASKS_PAGE_SIZE = 30

/** 쿼리 키 한 곳 — 결과 안내 영역(AiTasksResultStatus)이 관찰자 없이 같은 캐시 항목을 읽는다(WP-2877). */
export const aiTasksKeys = {
  list: (params: Record<string, string>, size = AI_TASKS_PAGE_SIZE) => ['ai-tasks', 'list', params, size] as const,
  counts: (params: Record<string, string>) => ['ai-tasks', 'counts', params] as const,
}

/**
 * 목록 쿼리 정의 — 화면(useAiTasks)과 첫 진입 미리 받기(WP-3218)가 같은 키·조회 함수를 쓰게 한 곳에 둔다.
 * placeholderData 는 화면 전용이라 넣지 않는다.
 */
export function aiTasksListQuery(params: Record<string, string>, size = AI_TASKS_PAGE_SIZE) {
  return infiniteQueryOptions({
    queryKey: aiTasksKeys.list(params, size),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => fetchAiTasks(params, pageParam, size),
    getNextPageParam: (last) => last.nextCursor,
  })
}

/** 건수 쿼리 정의 — 화면(useAiTaskCounts)과 첫 진입 미리 받기(WP-3218)가 공유한다. */
export function aiTaskCountsQuery(params: Record<string, string>) {
  return queryOptions({
    queryKey: aiTasksKeys.counts(params),
    queryFn: () => fetchAiTaskCounts(params),
  })
}

export function useAiTasks(params: Record<string, string>, size = AI_TASKS_PAGE_SIZE) {
  return useInfiniteQuery({ ...aiTasksListQuery(params, size), placeholderData: keepPreviousData })
}

export function useAiTaskCounts(params: Record<string, string>) {
  return useQuery({ ...aiTaskCountsQuery(params), placeholderData: keepPreviousData })
}
