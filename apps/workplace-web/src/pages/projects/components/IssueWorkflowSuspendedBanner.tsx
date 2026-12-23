// 워크플로우 조치 필요 배너(WP-2362) — 실행이 멈춰(SUSPENDED) 사람이 풀어 주어야 할 때 이슈 상세 위쪽에 빨갛게 보인다.
// 왜: 멈춘 실행은 조치 칩이 레일 카드에만 있어 이슈를 열어도 눈에 띄지 않았다. 사람 차례 배너(IssueWorkflowBanner, WAITING)와
// 상태가 배타라 둘이 동시에 뜨지 않는다. 멈춘 까닭(suspendReasonText)과 「조치」 단추(RecoverDialog)를 함께 둔다.
// WP-2439: 보낸 조치 창(hold.retained)은 이슈가 닫히거나 멈춤이 풀려도 남기고, 그동안 버전 모델도 계속 묻는다 — 늦게 온 모델로 선택지를 채우기 위해서다.
// 권한은 카드와 같다 — 이슈를 고칠 수 있고 닫히지 않은 이슈에만 단추를 그리고, 아니면 안내 문구만 보인다.
import { useEffect, useState } from 'react'

import { Button } from '@/components/ui/button'
import { actionRequiredTitle } from '@/lib/agentWork'
import { formatRelativeTime } from '@/lib/formatters'
import { isUnassignedCause } from '@/lib/suspendReason'
import { useRecoverDialogHold } from '@/lib/useRecoverDialogHold'
import { type IssueWorkflowView, suspendReasonText, useIssueWorkflow } from '@/lib/workflow'
import { reassignScopeOf, useWorkflowVersion, type WorkflowModel } from '@/lib/workflows'

import { ReassignDialog } from '../workflow/ReassignDialog'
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
  // 조치 창 유지 상태(WP-2439) — 조기 반환 전에 불러 RecoverActions 에 넘긴다. 그리는 조건과 모델 조회 조건에도 쓴다.
  const hold = useRecoverDialogHold()
  // 부모가 RecoverActions 에 넘기는 canAct 와 같은 식 — 아래 닫기 효과와 그리는 쪽이 같은 값을 보게 한다.
  const canAct = canEdit && !closed && run?.status === 'SUSPENDED'
  const { openRevision, held, close } = hold
  // WP-2439 리뷰: 보내지 않은 창이 열린 채 이슈가 닫히면 RecoverActions 가 내려가 창이 언마운트로 사라지는데 close() 가 안 불려
  // openRevision 이 남는다. 이슈가 다시 열렸을 때 누르지 않았는데 옛 revision 으로 창이 저절로 뜨므로, 부모가 닫기를 맡는다.
  // 조기 반환 전에 둔다(훅 규칙). 보내지 않은 창은 부모의 이 효과만 닫는다(RecoverActions 안에는 같은 효과가 없다).
  useEffect(() => {
    if (openRevision !== null && !held && !canAct) close()
  }, [openRevision, held, canAct, close])
  // 실행이 고정한 버전의 모델 — 조치 창의 오류 경로·옮기기 후보에 쓴다. 실행이 없거나 멈추지 않았고 붙잡은 창도 없으면(배너를 그리지 않으니) 묻지 않는다.
  const version = useWorkflowVersion(
    run?.workflowId ?? 0,
    (run?.status === 'SUSPENDED' || hold.retained) && run?.workflowId != null ? (run.versionNo ?? null) : null,
  )
  if (!run || (run.runId == null && !hold.retained)) return null
  const editable = canEdit && !closed
  const isSuspended = run.status === 'SUSPENDED'
  if (!isSuspended && !editable && !hold.retained) return null
  const cur = run.currentNode
  const reason = suspendReasonText(cur?.suspendReason)
  // WP-2437: 멈춤이 풀려도(다른 사람의 조치로 RUNNING 등) 조치 요청이 도는 중이거나 실패한 창은 남겨야 한다. RecoverActions 가
  // 배너 틀이 사라지는 순간 다시 만들어지면 붙잡은 상태를 잃으므로, 틀·줄·단추 감싸개를 같은 자리에 두고 멈춤이 아닐 때는
  // 모양만 없앤다(display: contents, data-testid 없음). 멈춤이 아니면 「조치」 단추는 없고 붙잡은 창이 없으면 아무것도 보이지 않는다.
  return (
    <div className={isSuspended ? 'space-y-2 rounded-md border border-destructive/40 bg-destructive-subtle p-3 text-sm' : 'contents'} data-testid={isSuspended ? 'issue-workflow-suspended-banner' : undefined}>
      <div className={isSuspended ? 'flex flex-wrap items-start justify-between gap-2' : 'contents'}>
        {isSuspended ? (
          <div className="min-w-0 space-y-1">
            <div className="font-medium text-destructive-text" data-testid="issue-workflow-suspended-title">
              {actionRequiredTitle(cur?.name ?? cur?.key ?? '워크플로우', cur?.suspendReason?.cause)}
              {cur?.enteredAt && <span className="ml-1 text-xs font-normal">{`· 단계 진입 ${formatRelativeTime(cur.enteredAt)}`}</span>}
            </div>
            {reason && <p className="text-xs text-destructive-text" data-testid="issue-workflow-suspended-reason">{reason}</p>}
            {!editable && (
              <p className="text-xs text-muted-foreground" data-testid="issue-workflow-suspended-guide">
                {closed ? '닫힌 이슈라 조치할 수 없습니다.' : '프로젝트 관리자·담당자에게 조치를 요청하세요.'}
              </p>
            )}
          </div>
        ) : null}
        {(editable || hold.retained) && (
          <div className={isSuspended ? 'flex flex-wrap gap-2' : 'contents'}>
            {isSuspended && isManager && canAct && isUnassignedCause(cur?.suspendReason?.cause) && (
              <ReassignButton issueId={issueId} projectKey={projectKey} run={run} model={version.data?.model} />
            )}
            <RecoverActions issueId={issueId} projectKey={projectKey} run={run} isManager={isManager} model={version.data?.model} variant="button" canAct={canAct} hold={hold} />
          </div>
        )}
      </div>
    </div>
  )
}

/**
 * 담당 없음 멈춤 배너의 「담당 바꾸기」 주 단추와 창(WP-3243) — 관리자에게만, 「조치」 앞에 둔다.
 * 왜: 담당이 0명인 멈춤은 다시 시도로 풀리지 않고 담당을 정하면 서버가 바로 재개하므로 가장 먼저 눈에 띄어야 한다.
 * 창은 이슈 카드와 같은 ReassignDialog 이고, 열 때의 revision 을 고정해 보낸다. 범위를 못 정하면(null) 단추를 그리지 않는다(카드와 같다).
 */
function ReassignButton({ issueId, projectKey, run, model }: { issueId: number; projectKey: string; run: IssueWorkflowView; model: WorkflowModel | undefined }) {
  const [openRevision, setOpenRevision] = useState<number | null>(null)
  const cur = run.currentNode
  if (!cur) return null
  const scope = reassignScopeOf(cur.reassignScope, { roleKey: cur.roleKey, assignDirect: model?.nodes.find((n) => n.key === cur.key)?.assignDirect })
  if (scope == null) return null
  return (
    <>
      <Button type="button" size="sm" onClick={() => setOpenRevision(run.revision)}>
        담당 바꾸기
      </Button>
      <ReassignDialog
        open={openRevision !== null} onOpenChange={(o) => { if (!o) setOpenRevision(null) }}
        issueId={issueId} projectKey={projectKey} revision={openRevision ?? run.revision}
        node={{ key: cur.key, name: cur.name, roleKey: cur.roleKey }} scope={scope} model={model} workflowId={run.workflowId ?? undefined} currentAssignees={cur.assignees} onDone={() => {}}
      />
    </>
  )
}
