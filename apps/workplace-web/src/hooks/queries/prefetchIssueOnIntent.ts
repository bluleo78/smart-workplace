// 목록 행에 손이 닿는 시점(호버·포커스·누름)에 이슈 상세·워크플로우를 미리 받는다(WP-2816).
// 왜: 클릭한 뒤에야 상세 요청이 나가고, 워크플로우는 상세 응답을 기다렸다 나가는 직렬 구간이 클릭 → 첫 화면을 늦춘다.
import type { QueryClient } from '@tanstack/react-query'

import { prefetchIssueWorkflow } from './prefetchIssueWorkflow'
import { issueDetailQuery } from './useIssue'

/** 이슈 하나를 미리 받는 데 필요한 식별자 — 상세는 프로젝트 키·번호로, 워크플로우는 이슈 id 로 받는다. */
export interface IssueRef {
  projectKey: string
  number: number
  issueId: number
}

/**
 * 이슈 상세와 워크플로우 실행을 함께 미리 받아 캐시에 채운다. 기다리지 않는다(void) — 이벤트 핸들러에서 불러도 화면을 막지 않는다.
 * - 워크플로우: issueId 를 이미 알고 있으니 상세 응답을 기다리지 않고 바로 요청한다(상세→워크플로우 직렬 구간 제거가 핵심).
 *   issueDetailQuery(qc) 도 상세 응답 직후 prefetchIssueWorkflow 를 부르지만, 캐시에 있거나 진행 중이면 건너뛰므로 중복 요청은 없다.
 * - 상세: 캐시에 값이 있으면 건너뛴다(신선도는 화면의 관찰자 몫이라 호버마다 다시 받지 않는다). 진행 중 요청은 같은 키로 합쳐진다.
 * 실패는 모두 삼킨다 — 미리 받기는 보조라 실패해도 클릭 흐름을 깨면 안 되고, 화면의 useIssue 가 평소처럼 다시 요청해 오류를 맡는다.
 */
export function prefetchIssueOnIntent(qc: QueryClient, target: IssueRef): void {
  const { projectKey, number, issueId } = target
  void prefetchIssueWorkflow(qc, issueId)

  const query = issueDetailQuery(projectKey, number, qc)
  if (qc.getQueryData(query.queryKey) !== undefined) return
  void qc.prefetchQuery(query).then(() => {
    // 아무도 보기 전에 실패로 끝났으면 실패 캐시를 지운다(useInitialIssuePrefetch 와 같은 규칙) — 남겨 두면 나중에 마운트한
    // 페이지가 오류 상태로 시작해 오류 화면을 먼저 비춘 뒤 다시 요청한다. 지우면 페이지가 로딩부터 새로 요청한다.
    const cached = qc.getQueryCache().find({ queryKey: query.queryKey, exact: true })
    if (cached?.state.status === 'error' && cached.getObserversCount() === 0) {
      qc.removeQueries({ queryKey: query.queryKey, exact: true })
    }
  })
}
