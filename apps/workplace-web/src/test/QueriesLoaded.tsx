// 이슈 워크플로우 화면 테스트의 「조회 반영됨」 탐침(WP-2912 리뷰 후속) — 실행 조회와 정의 목록 조회가 모두 반영된 뒤에 부재를 단언하게 한다.
// 왜: 고정 대기(setTimeout)는 느린 부하에서 응답 전에 거짓 통과한다. 같은 탐침을 파일마다 복제하지 않도록 한 곳에 둔다.
import { useIssueWorkflow } from '@/lib/workflow'
import { useProjectWorkflows } from '@/lib/workflows'

/** 두 조회가 성공하면 「조회 반영됨」을 그린다 — `await screen.findByText('조회 반영됨')` 뒤에 부재를 단언한다. */
export function QueriesLoaded({ issueId, projectId }: { issueId: number; projectId: number }) {
  const view = useIssueWorkflow(issueId)
  const list = useProjectWorkflows(projectId)
  return view.isSuccess && list.isSuccess ? <p>조회 반영됨</p> : null
}
