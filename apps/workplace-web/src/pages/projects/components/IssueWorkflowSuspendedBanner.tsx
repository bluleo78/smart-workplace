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
  if (!run || run.runId == null) return null
  const editable = canEdit && !closed
  const isSuspended = run.status === 'SUSPENDED'
  if (!isSuspended && !editable) return null
  const cur = run.currentNode
  const reason = suspendReasonText(cur?.suspendReason)
  // WP-2437: 멈춤이 풀려도(다른 사람의 조치로 RUNNING 등) 조치 요청이 도는 중이거나 실패한 창은 남겨야 한다. RecoverActions 가
  // 배너 틀이 사라지는 순간 다시 만들어지면 붙잡은 상태를 잃으므로, 틀·줄·단추 감싸개를 같은 자리에 두고 멈춤이 아닐 때는
  // 모양만 없앤다(display: contents, data-testid 없음). 멈춤이 아니면 「조치」 단추는 없고 붙잡은 창이 없으면 아무것도 보이지 않는다.
  return (
    <div className={isSuspended ? 'space-y-2 rounded-md border border-destructive/40 bg-destructive-subtle p-3 text-sm' : 'contents'} data-testid={isSuspended ? 'issue-workflow-suspended-banner' : undefined}>
      <div className={isSuspended ? 'flex items-start justify-between gap-2' : 'contents'}>
        {isSuspended ? (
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
        ) : null}
        {editable && (
          <div className={isSuspended ? 'shrink-0' : 'contents'}>
            <RecoverActions issueId={issueId} projectKey={projectKey} run={run} isManager={isManager} model={version.data?.model} variant="button" suspended={isSuspended} />
          </div>
        )}
      </div>
    </div>
  )
}
