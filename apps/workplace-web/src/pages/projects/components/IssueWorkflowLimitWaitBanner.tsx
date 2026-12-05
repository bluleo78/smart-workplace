// 사용 한도 대기 배너(WP-2402) — 담당 AI 계정이 사용 한도에 걸려 노드가 기다릴 때 이슈 상세 위쪽에 주황으로 보인다.
// 왜: 한도 대기는 멈춤(SUSPENDED)이 아니라 풀리면 저절로 다시 깨어나는 정상 대기다. 빨간 조치 배너와 섞이지 않게
// RUNNING·WAITING 에서만 그리고, 사람이 할 일이 없으니 단추는 두지 않는다. 문구는 lib/workflow 의 공용 함수를 쓴다.
import { formatRelativeTime } from '@/lib/formatters'
import { isLimitWaitStatus, limitWaitReasonText, limitWaitTitle, useIssueWorkflow } from '@/lib/workflow'

export function IssueWorkflowLimitWaitBanner({ issueId }: { issueId: number }) {
  const run = useIssueWorkflow(issueId).data
  const cur = run?.currentNode
  const wait = cur?.limitWait
  if (!run || run.runId == null || !isLimitWaitStatus(run.status) || !cur || !wait) return null
  return (
    <div className="rounded-md border border-warning/40 bg-warning-subtle p-3 text-sm" data-testid="issue-workflow-limit-wait-banner">
      <div className="min-w-0 space-y-1">
        <div className="font-medium text-warning-text" data-testid="issue-workflow-limit-wait-title">
          {limitWaitTitle(cur.name ?? cur.key ?? '워크플로우')}
          {cur.enteredAt && <span className="ml-1 text-xs font-normal">{`· 단계 진입 ${formatRelativeTime(cur.enteredAt)}`}</span>}
        </div>
        <p className="text-xs text-warning-text" data-testid="issue-workflow-limit-wait-reason">{limitWaitReasonText(wait)}</p>
      </div>
    </div>
  )
}
