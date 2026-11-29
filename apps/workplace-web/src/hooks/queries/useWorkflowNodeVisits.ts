// 노드 서랍 「최근」 — 이 노드를 떠난 실행의 최근 방문(WP-2179). 타입은 lib/workflowRuns.ts.
import { skipToken, useQuery } from '@tanstack/react-query'

import { client } from '@/api/client'
import type { WorkflowNodeVisit } from '@/lib/workflowRuns'

import { workflowRunKeys } from './workflowRunKeys'

/** 노드의 최근 방문 5건 — 실행 탭이 열렸을 때(enabled)만 묻는다. 키는 workflowRunKeys 아래라 실행 조회 무효화에 함께 걸린다. */
export function useWorkflowNodeVisits(workflowId: number | undefined, node: string, enabled: boolean) {
  return useQuery({
    queryKey: workflowRunKeys.nodeVisits(workflowId, node),
    queryFn:
      enabled && workflowId != null
        ? ({ signal }) =>
            client
              .get<WorkflowNodeVisit[]>(`/workflows/${workflowId}/node-visits`, { params: { node, size: 5 }, signal })
              .then((r) => r.data)
        : skipToken,
  })
}
