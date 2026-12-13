// 이슈 워크플로우 실행 조회 + 미리 받기(WP-2806).
// 왜 별도 파일인가: lib/workflow.ts(useIssueWorkflow)와 hooks/queries/useIssue.ts(issueDetailQuery)가 함께 써야 하는데,
// 한쪽에 두면 서로를 불러오는 순환이 생긴다. 여기는 api client·키 팩토리·타입만 가져온다.
import type { QueryClient } from '@tanstack/react-query'

import { client } from '@/api/client'
import type { IssueWorkflowView } from '@/lib/workflow'

import { issueWorkflowKeys } from './issueWorkflowKeys'

/** 이슈 하나의 워크플로우 실행 조회 — useIssueWorkflow 와 미리 받기가 같은 조회 함수를 쓴다. */
export function fetchIssueWorkflow(issueId: number, signal?: AbortSignal): Promise<IssueWorkflowView> {
  return client.get<IssueWorkflowView>(`/issues/${issueId}/workflow`, { signal }).then((r) => r.data)
}

/**
 * 이슈 상세 응답 직후 워크플로우 실행을 미리 받아 캐시에 채운다(WP-2806).
 * 왜: 상세가 그려진 뒤에야 useIssueWorkflow 가 요청을 내면 「내 차례」 배너가 늦게 끼어들어 본문이 밀린다(CLS).
 * 키는 useIssueWorkflow 와 정확히 같아야 한다. 실패는 prefetchQuery 가 삼킨다 — 배너 보조 조회라 상세 흐름을 깨면 안 되고,
 * 캐시가 비면 화면의 useIssueWorkflow 가 평소처럼 다시 요청해 오류 처리를 맡는다. 진행 중 요청은 같은 키로 합쳐진다.
 */
export async function prefetchIssueWorkflow(qc: QueryClient, issueId: number): Promise<void> {
  const queryKey = issueWorkflowKeys.detail(issueId)
  // 이미 받아 둔 값이 있으면 건너뛴다 — 그 뒤의 신선도는 화면의 useIssueWorkflow 관찰자가 맡으므로, 상세를 다시 받을 때마다 워크플로우를 또 요청하지 않는다.
  if (qc.getQueryData(queryKey) !== undefined) return
  await qc.prefetchQuery({ queryKey, queryFn: ({ signal }) => fetchIssueWorkflow(issueId, signal) })
}
