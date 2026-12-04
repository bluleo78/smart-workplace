// 워크플로우 조치 필요 배너(WP-2362) — 실행이 멈춰(SUSPENDED) 사람이 풀어 주어야 할 때 이슈 상세 위쪽에 빨갛게 보인다.
// 왜: 멈춘 실행은 조치 칩이 레일 카드에만 있어 이슈를 열어도 눈에 띄지 않았다. 사람 차례 배너(IssueWorkflowBanner, WAITING)와
// 상태가 배타라 둘이 동시에 뜨지 않는다. 멈춘 까닭(suspendReasonText)과 「조치」 단추(RecoverDialog)를 함께 둔다.
// 권한은 카드와 같다 — 이슈를 고칠 수 있고 닫히지 않은 이슈에만 단추를 그리고, 아니면 안내 문구만 보인다.
import { actionRequiredTitle } from '@/lib/agentWork'
import { formatRelativeTime } from '@/lib/formatters'
import { suspendReasonText, useIssueWorkflow } from '@/lib/workflow'
import { useWorkflowVersion } from '@/lib/workflows'

import { RecoverActions } from './RecoverActions'

interface Props {
  issueId: number
  projectKey: string
  /** 이슈를 고칠 수 있는 사람(서버 viewerCanEditWorkflow). */
  canEdit: boolean
  /** 프로젝트 관리자·소유자 — 조치 창의 「다른 노드로 옮기기」에 쓴다. */
  isManager: boolean
  /** 닫힌(완료·취소) 이슈 — 서버가 조치를 409 로 거절하므로 단추 대신 안내만 둔다. */
  closed: boolean
}

export function IssueWorkflowSuspendedBanner({ issueId, projectKey, canEdit, isManager, closed }: Props) {
  const view = useIssueWorkflow(issueId)
  const run = view.data
  // 실행이 고정한 버전의 모델 — 조치 창의 오류 경로·옮기기 후보에 쓴다. 실행이 없거나 멈추지 않았으면(배너를 그리지 않으니) 묻지 않는다.
  const version = useWorkflowVersion(
    run?.workflowId ?? 0,
    run?.status === 'SUSPENDED' && run.workflowId != null ? (run.versionNo ?? null) : null,
  )
  if (!run || run.runId == null || run.status !== 'SUSPENDED') return null
  const cur = run.currentNode
  const reason = suspendReasonText(cur?.suspendReason)
  const editable = canEdit && !closed
  return (
    <div className="space-y-2 rounded-md border border-destructive/40 bg-destructive-subtle p-3 text-sm" data-testid="issue-workflow-suspended-banner">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 space-y-1">
          <div className="font-medium text-destructive-text" data-testid="issue-workflow-suspended-title">
            {actionRequiredTitle(cur?.name ?? cur?.key ?? '워크플로우')}
            {cur?.enteredAt && <span className="ml-1 text-xs font-normal">{`· 단계 진입 ${formatRelativeTime(cur.enteredAt)}`}</span>}
          </div>
          {reason && <p className="text-xs text-destructive-text" data-testid="issue-workflow-suspended-reason">{reason}</p>}
          {!editable && (
            <p className="text-xs text-muted-foreground" data-testid="issue-workflow-suspended-guide">
              {closed ? '닫힌 이슈라 조치할 수 없어요.' : '프로젝트 관리자·담당자에게 조치를 요청하세요.'}
            </p>
          )}
        </div>
        {editable && (
          <div className="shrink-0">
            <RecoverActions issueId={issueId} projectKey={projectKey} run={run} isManager={isManager} model={version.data?.model} variant="button" />
          </div>
        )}
      </div>
    </div>
  )
}
