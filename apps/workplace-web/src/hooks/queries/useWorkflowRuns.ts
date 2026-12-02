// 워크플로우 실행 조회 서버 상태 훅 — 정의의 실행 목록·상세·노드별 진행 수·내 차례(WP-1991). 타입·순수 함수는 lib/workflowRuns.ts.
import { keepPreviousData, type Query, type QueryClient, skipToken, useInfiniteQuery, useQuery } from '@tanstack/react-query'

import { client } from '@/api/client'
import { apiErrorStatus, isPermanentClientStatus } from '@/lib/api-error'
import {
  type MyWorkflowTurnList,
  runDetailPollMs,
  type RunFilters,
  WORKFLOW_RUN_REFETCH_MS,
  type WorkflowRunCounts,
  type WorkflowRunDetail,
  type WorkflowRunPage,
} from '@/lib/workflowRuns'

import { workflowRunKeys } from './workflowRunKeys'

/**
 * 실행 목록 — cursor 로 다음 쪽을 이어 읽는다. 정의를 고르기 전·enabled 가 false 일 때(노드 서랍이 닫혀 있을 때 등)는 묻지 않는다 — 기본은 묻는다.
 * size 는 한 쪽 줄 수(기본 30) — 몇 줄만 보이는 곳(노드 서랍 「진행 중」)이 줄여 묻는다(WP-2179). 기본과 다르면 캐시 키에 넣어
 * 같은 필터의 실행 보기(30줄)와 쪽 크기가 섞이지 않게 하고, 기본이면 키를 그대로 둔다.
 * poll 이면 열어 둔 동안 포커스·30초 주기로 다시 읽는다 — 실행 보기의 목록이 머리 「진행 중 N」·탭 숫자(run-counts)와 함께 낡지 않게(WP-2238).
 */
export function useWorkflowRuns(workflowId: number | undefined, filters: RunFilters, enabled = true, size = 30, poll = false) {
  return useInfiniteQuery({
    queryKey: workflowRunKeys.list(workflowId, size === 30 ? filters : { ...filters, size }),
    initialPageParam: null as string | null,
    queryFn:
      !enabled || workflowId == null
        ? skipToken
        : ({ pageParam, signal }) =>
            client
              .get<WorkflowRunPage>(`/workflows/${workflowId}/runs`, {
                params: { ...filters, cursor: pageParam ?? undefined, size },
                signal,
              })
              .then((r) => r.data),
    getNextPageParam: (last) => last.nextCursor,
    placeholderData: keepPreviousData,
    // 목록 줄도 run-counts 와 같은 방식으로 갱신한다 — 한쪽만 주기로 읽으면 숫자와 줄이 어긋난다(WP-2238). 백그라운드 탭은 쉰다.
    ...(poll ? { staleTime: 0, refetchOnWindowFocus: true, refetchInterval: WORKFLOW_RUN_REFETCH_MS, refetchIntervalInBackground: false } : {}),
  })
}

/**
 * 정의 하나의 실행 목록과 탭 숫자(run-counts)를 함께 다시 읽게 한다(WP-2157).
 * 목록 줄과 탭 숫자는 같은 실행 상태에서 나오므로 어느 한쪽만 새로 읽으면 어긋난다 — 목록을 다시 읽는 모든 곳이 이 한 곳을 쓴다.
 */
export function invalidateRunListAndCounts(queryClient: QueryClient, workflowId: number | undefined) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: workflowRunKeys.lists(workflowId) }),
    queryClient.invalidateQueries({ queryKey: workflowRunKeys.counts(workflowId) }),
  ])
}

/**
 * 실행 상세의 주기 재조회를 멈출 실패인가 — 다시 물어도 같은 답인 4xx(없어짐 404·로그인 상실 401·권한 없음 403 등, 408·429 제외).
 * 쿼리 재시도·토큰 갱신이 쓰는 같은 규칙(isPermanentClientStatus)을 따른다.
 */
function isPollStopError(error: unknown): boolean {
  return isPermanentClientStatus(apiErrorStatus(error))
}

/**
 * 실행 한 건의 상세 — 고른 실행이 없으면 묻지 않는다.
 * poll 이면 진행 중인 실행을 열어 둔 동안 포커스·30초 주기로 다시 읽는다 — 다른 곳(AI·다른 사용자)이 진행시켜도 낡지 않게(WP-2286).
 * 끝난 실행·없어진 실행(404)은 멈추고, 백그라운드 탭은 쉰다. 시작 정보만 쓰는 곳(이슈 워크플로우 카드)은 poll 을 넘기지 않는다 —
 * 바뀌지 않는 값 때문에 큰 상세를 30초마다 받지 않게.
 */
export function useWorkflowRun(runId: number | null, { poll = false }: { poll?: boolean } = {}) {
  return useQuery({
    queryKey: workflowRunKeys.detail(runId),
    queryFn:
      runId == null
        ? skipToken
        : ({ signal }) => client.get<WorkflowRunDetail>(`/workflow-runs/${runId}`, { signal }).then((r) => r.data),
    // poll 이 아니면 전역 기본값(staleTime·포커스 재조회 끔·주기 없음)을 그대로 쓴다.
    ...(poll
      ? {
          staleTime: 0,
          // 실패 뒤에도 state.data 는 마지막 성공(진행 중) 값이라, 없어진 실행(404)·권한을 잃은 실행(401·403) 같은 4xx 는 따로 멈춘다
          // — 다시 물어도 같은 답이라 30초마다 두드리지 않게(WP-2286 리뷰 후속).
          refetchInterval: (q: Query<WorkflowRunDetail>) => (isPollStopError(q.state.error) ? false : runDetailPollMs(q.state.data)),
          refetchOnWindowFocus: (q: Query<WorkflowRunDetail>) => !isPollStopError(q.state.error) && runDetailPollMs(q.state.data) !== false,
          refetchIntervalInBackground: false,
        }
      : {}),
  })
}

/** run-counts 전체(노드별 진행 중 수 + 상태별 실행 수) — enabled 일 때만 묻는다. */
export function useWorkflowRunCounts(workflowId: number | undefined, enabled: boolean) {
  return useQuery({
    queryKey: workflowRunKeys.counts(workflowId),
    queryFn:
      enabled && workflowId != null
        ? ({ signal }) =>
            client
              .get<WorkflowRunCounts>(`/workflows/${workflowId}/run-counts`, { signal })
              .then((r) => r.data)
        : skipToken,
    // 다른 곳(AI·다른 사용자)에서 실행이 시작·끝나도 탭 숫자와 목록 머리가 낡지 않게 — 전역 기본(staleTime 30초·포커스 재조회 끔)에
    // 기대지 않고 탭에 돌아오면·열어 둔 동안 30초마다 다시 읽는다. 백그라운드 탭은 쉰다(WP-2238, useMyWorkflowTurns 와 같은 방식).
    staleTime: 0,
    refetchOnWindowFocus: true,
    refetchInterval: WORKFLOW_RUN_REFETCH_MS,
    refetchIntervalInBackground: false,
  })
}

/** 내 차례를 다시 읽는 주기(ms) — 까닭은 useMyWorkflowTurns 주석. 내 작업 화면(탭 배지 포함)이 열려 있는 동안 돈다(WP-2042). */
export const MY_WORKFLOW_TURNS_REFETCH_MS = 30_000

/** 내 차례 — 모든 프로젝트에서 내가 담당인 활성 사람 노드(오래 기다린 순). */
export function useMyWorkflowTurns() {
  return useQuery({
    queryKey: workflowRunKeys.myTurns(),
    queryFn: ({ signal }) =>
      client.get<MyWorkflowTurnList>('/me/workflow-turns', { signal }).then((r) => r.data.items),
    // 남이 넘긴 차례는 이 화면이 모르는 변화다 — 전역 기본(staleTime 30초·포커스 재조회 끔)에 기대지 않고
    // 이 쿼리만 항상 낡은 것으로 보고, 탭에 돌아오면·열어 둔 동안 30초마다 다시 읽는다. 백그라운드 탭은 쉰다(WP-2042).
    staleTime: 0,
    refetchOnWindowFocus: true,
    refetchInterval: MY_WORKFLOW_TURNS_REFETCH_MS,
    refetchIntervalInBackground: false,
  })
}
