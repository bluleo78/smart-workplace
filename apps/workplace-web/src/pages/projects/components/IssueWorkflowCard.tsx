// 이슈 상세 「AI 작업 단계」 카드(WP-1989·WP-2160) — 실행의 단계를 한 단계 한 줄 타임라인으로 보인다.
// 왜: 워크플로우는 이슈 상태와 별개의 진행축이라 상태 칸과 섞지 않고 따로 둔다. 노드는 사람이 옮기기 전에는 저절로 바뀌지 않는다.
// 단계 계산(본 흐름·방문 순서·질문 접기)은 lib/issueWorkflowSteps 순수 함수가 하고, 카드는 결과를 그리기만 한다 —
// 계산 회귀는 그 모듈의 vitest 로, 화면 결과는 이 파일의 vitest 로 잡는다.
// 워크플로우를 켜지 않은 프로젝트(실행도 없음)면 아무것도 그리지 않아 이슈 상세가 예전과 같다.
import { Bot, Check } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { useWorkflowRun } from '@/hooks/queries/useWorkflowRuns'
import { issueChatPath } from '@/lib/agentWork'
import { buildWorkflowStepRows, type WorkflowStepRow, type WorkflowStepState } from '@/lib/issueWorkflowSteps'
import { type RecoverDialogHold, useRecoverDialogHold } from '@/lib/useRecoverDialogHold'
import { cn, withRo } from '@/lib/utils'
import {
  canCancelRunningStatus,
  canReassignStatus,
  hasAssignedStartWorkflow,
  isAskWaiting,
  isLimitWaitStatus,
  isRunEnded,
  isRunStatusEnded,
  type IssueWorkflowView,
  isWorkflowEnabledProject,
  limitWaitCardText,
  RUN_STATUS_LABEL,
  RUN_STATUS_TONE,
  type RunStatus,
  startConditionSuffix,
  suspendReasonText,
  useAssignPreview,
  useIssueWorkflow,
  useIssueWorkflowCardVisible,
  useRecoverRequestPending,
} from '@/lib/workflow'
import { reassignScopeOf, useProjectWorkflows, useWorkflowVersion, type WorkflowModel } from '@/lib/workflows'

import { CancelRunDialog } from '../workflow/CancelRunDialog'
import { IssueMigrateDialog } from '../workflow/IssueMigrateDialog'
import { ReassignDialog } from '../workflow/ReassignDialog'
import { IssuePropertyGroup } from './IssuePropertyGroup'
import { RecoverActions } from './RecoverActions'

/** 레일의 「AI 작업 단계」 그룹 — 카드를 보일 때만 그룹 머리째 그린다(숨길 때 레일은 예전과 한 줄도 다르지 않다). */
export function IssueWorkflowGroup(props: IssueWorkflowCardProps) {
  const visible = useIssueWorkflowCardVisible(props.issueId, props.projectId)
  // 조치 창 유지 상태를 그룹에서 쥔다(WP-2439 리뷰 후속) — 실행이 없어지고 켜진 워크플로우도 없어 그룹이 숨을 조건이 돼도,
  // 보낸 창(실패 오류가 남은 창)이 있으면 그룹·카드를 내리지 않아 창과 오류가 사라지지 않게.
  const hold = useRecoverDialogHold()
  const hidden = !visible && !hold.retained
  const { openRevision, close } = hold
  // WP-2442: 보내지 않은 창이 열린 채 그룹이 숨으면 카드가 내려가 카드의 닫기 효과가 돌지 않는다.
  // 그대로 두면 openRevision 이 남아, 그룹이 멈춘 실행으로 다시 보일 때 창이 옛 revision 으로 저절로 뜬다 — 숨을 때 여기서 닫는다.
  useEffect(() => {
    if (hidden && openRevision !== null) close()
  }, [hidden, openRevision, close])
  if (hidden) return null
  return (
    <IssuePropertyGroup
      title="AI 작업 단계"
      storageKey="issue-rail:workflow"
      defaultOpen={true}
      testId="property-group-workflow"
    >
      <IssueWorkflowCard {...props} hold={hold} />
    </IssuePropertyGroup>
  )
}

interface IssueWorkflowCardProps {
  issueId: number
  projectKey: string
  projectId: number
  /** 이슈 번호 — 질문 대기 줄의 「챗에서 답하기」 딥링크(issueChatPath)에 쓴다(WP-2160). */
  issueNumber: number
  /** 이슈를 고칠 수 있는 사람(멈춘 실행의 조치 노출). */
  canEdit: boolean
  /** 프로젝트 관리자·소유자 — 멈춘 실행 조치(후속 작업)에서 쓴다. */
  isManager: boolean
  /** 닫힌(완료·취소) 이슈 — 서버가 조치를 409 로 거절하므로 단추를 그리지 않고, 시작 조건 안내도 보이지 않는다. */
  closed?: boolean
  /** 지금 담당자 id — 실행이 없거나 끝났을 때 「이 담당으로 시작되는가」를 서버에 묻는 데 쓴다(WP-2120). */
  assigneeIds: number[]
}

/** 카드 속성 — 조치 창 유지 상태는 그룹이 쥐고 넘긴다(그룹이 보낸 창 동안 숨지 않게, WP-2439 리뷰 후속). */
interface IssueWorkflowCardOwnProps extends IssueWorkflowCardProps {
  hold: RecoverDialogHold
}

/**
 * 실행이 없거나 끝났을 때의 안내(WP-2120) — 시작 단추 대신, 담당이 시작 조건에 안 맞는 이유와 관리자용 「워크플로우 열기」 링크.
 * 왜: 시작은 담당 지정이 한다(서버가 같은 요청에서 시작). 카드에는 시작 단추가 없고 조건만 알린다.
 */
function StartConditionNote({
  projectKey, issueId, assigneeIds, isManager, show,
}: { projectKey: string; issueId: number; assigneeIds: number[]; isManager: boolean; show: boolean }) {
  // 담당이 없으면 「담당을 지정하면 시작돼요」에 시작 조건 역할을 붙인다 — 누구를 넣어야 시작되는지 알게(리뷰 후속). 역할은 미리보기 응답에서
  // 받으므로 빈 담당으로도 묻는다(서버는 빈 담당이면 시작 없음과 역할만 준다). 응답 전·실패면 역할 없이 기본 문구만 보인다.
  const noAssignee = assigneeIds.length === 0
  // 지금 담당 기준(current)으로 묻는다 — 새로 더한 사람 기준이면 늘 「시작 안 함」이 나와 맞는 담당이 있어도 조건 문구를 냈다(코드 리뷰).
  const preview = useAssignPreview(issueId, assigneeIds, show, true)
  // 지금 담당으로 시작될 수 있는데 아직 안 시작된 경우(담당 지정 전 켠 워크플로우 등)에는 조건 문구를 내지 않는다.
  let note: string | null = null
  if (show) {
    if (noAssignee) note = `담당을 지정하면 워크플로우가 시작돼요${startConditionSuffix(preview.data?.startRoles ?? [])}`
    else if (preview.data && !preview.data.start) note = `이 담당으로는 시작하지 않아요${startConditionSuffix(preview.data.startRoles)}`
  }
  if (!note && !isManager) return null
  return (
    <div className="space-y-1">
      {note && <p className="text-xs text-muted-foreground" data-testid="workflow-start-condition">{note}</p>}
      {isManager && (
        <Link className="text-xs text-primary hover:underline" to={`/projects/${projectKey}/workflow`}>
          워크플로우 열기
        </Link>
      )}
    </div>
  )
}

/**
 * 지금 단계 줄 끝의 「담당 바꾸기」 글자 단추와 창(WP-2242) — 관리자에게만. 창은 실행 상세와 같은 ReassignDialog.
 * 왜: 노드 담당이 자리를 비웠을 때 이슈 화면에서 바로 같은 역할(또는 그 노드에 직접 지정한) 다른 구성원으로 바꾼다. 창을 열 때의 revision 을 고정해 보낸다.
 * 범위는 서버 view 의 reassignScope 를 따른다(WP-2698) — null 이면 숨기고, 칸이 없는 옛 서버 응답일 때만 역할·직접 지정(실행 버전 모델의 노드, WP-2697)으로 판정한다.
 */
function ReassignAction({ issueId, projectKey, run, model }: { issueId: number; projectKey: string; run: IssueWorkflowView; model: WorkflowModel | undefined }) {
  const [openRevision, setOpenRevision] = useState<number | null>(null)
  const cur = run.currentNode
  if (!cur) return null
  const scope = reassignScopeOf(cur.reassignScope, { roleKey: cur.roleKey, assignDirect: model?.nodes.find((n) => n.key === cur.key)?.assignDirect })
  if (scope == null) return null
  return (
    <>
      <Button type="button" variant="link" size="sm" className="ml-auto h-auto p-0 text-xs" onClick={() => setOpenRevision(run.revision)}>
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

/**
 * 머리 줄의 「실행 취소」 글자 단추와 확인 창(WP-2408) — 진행 중(RUNNING·WAITING) 실행을 관리자가 끝낸다.
 * 왜: 멈춘 실행의 「조치」 단추는 RecoverActions 가, 멈추지 않은 실행의 중도 취소 단추는 이 단추가 맡는다(단추는 상태로 배타적).
 * RecoverActions 는 모든 상태에서 붙으므로, 붙잡은(보낸) 조치 창은 실행이 멈춤에서 풀려도 이 취소 단추 옆에 남을 수 있다(WP-2438).
 * 창을 열 때의 revision 을 고정해 보낸다(ReassignAction 과 같은 방식).
 */
function CancelRunAction({ issueId, projectKey, run, pending }: { issueId: number; projectKey: string; run: IssueWorkflowView; pending: boolean }) {
  const [openRevision, setOpenRevision] = useState<number | null>(null)
  // WP-2408: 열 때 고정한 revision 이 지금과 다르거나 더는 취소할 수 없는 상태면 창을 닫는다(실행 상세와 같은 규칙).
  // revision 이 움직인 경우에만 알린다 — 상태만 바뀐 것은 조용히 닫는다.
  const cancellable = canCancelRunningStatus(run.status)
  // 요청 중(pending — 부모가 읽어 넘긴다)에는 저절로 닫지 않는다 — 결과 알림·오류가 사라지지 않게(WP-2408 리뷰).
  useEffect(() => {
    if (openRevision === null || pending) return
    const moved = openRevision !== run.revision
    if (cancellable && !moved) return
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 바깥(서버 재조회)에서 바뀐 실행에 맞춰 열린 창을 닫는 동기화다
    setOpenRevision(null)
    if (moved) toast.info('실행이 다른 곳에서 진행돼 창을 닫았습니다')
  }, [openRevision, run.revision, cancellable, pending])
  return (
    <>
      <Button type="button" variant="link" size="sm" className="h-auto p-0 text-xs" onClick={() => setOpenRevision(run.revision)}>
        실행 취소
      </Button>
      <CancelRunDialog
        open={openRevision !== null} onOpenChange={(o) => { if (!o) setOpenRevision(null) }}
        issueId={issueId} projectKey={projectKey} revision={openRevision ?? run.revision}
      />
    </>
  )
}

/**
 * 머리 줄 아래 「버전 N로 진행 중 · 버전 M으로 옮기기」 줄과 한 건 옮기기 창(WP-2491).
 * 왜: 게시해도 진행 중 실행은 시작한 버전에 남는다 — 관리자가 이 실행만 최신 게시 버전으로 옮길 수 있게 한다.
 * 창은 줄 조건(showLine)과 분리해 열려 있는 동안 계속 그린다 — 다시 읽은 실행이 최신·끝남이 돼 줄이 내려가도 안내가 사라지지 않게.
 * 열 때의 revision·목표 버전·단계 이름을 고정한다(CancelRunAction 과 같은 방식).
 */
function MigrateVersionLine({ issueId, projectKey, run, activeVersionNo, showLine }: { issueId: number; projectKey: string; run: IssueWorkflowView; activeVersionNo: number; showLine: boolean }) {
  const [opened, setOpened] = useState<{ revision: number; toVersionNo: number; nodeName: string } | null>(null)
  const { refetch } = useIssueWorkflow(issueId)
  return (
    <>
      {showLine && (
        <div className="text-xs text-muted-foreground" data-testid="workflow-version-line">
          {`버전 ${withRo(run.versionNo ?? 0)} 진행 중 · `}
          <Button
            type="button" variant="link" size="sm" className="h-auto p-0 text-xs"
            onClick={() => setOpened({ revision: run.revision, toVersionNo: activeVersionNo, nodeName: run.currentNode?.name ?? run.currentNode?.key ?? '' })}
          >
            {`버전 ${withRo(activeVersionNo)} 옮기기`}
          </Button>
        </div>
      )}
      {opened && (
        <IssueMigrateDialog
          open onOpenChange={(o) => { if (!o) setOpened(null) }}
          issueId={issueId} projectKey={projectKey} revision={opened.revision}
          toVersionNo={opened.toVersionNo} currentNodeName={opened.nodeName}
          // 성공 직후 무효화가 이미 같은 조회를 시작했을 수 있어 진행 중이면 합친다(GET 이 두 번 나가지 않게).
          onDone={() => { void refetch({ cancelRefetch: false }) }}
          // 새로 읽은 revision 을 창에 돌려준다 — 읽기 실패면 undefined(창이 오류로 멈춘다).
          onReload={async () => {
            const r = await refetch({ cancelRefetch: false })
            return r.isError ? undefined : r.data?.revision
          }}
        />
      )}
    </>
  )
}

/**
 * 단계 행의 점(WP-2160) — 지나온 단계는 ✓, 남은 단계는 흐린 테두리 원, 지금 단계는 실행 상태 색 원
 * (사람 차례=경고, 조치 필요=오류, 그 밖의 지금 상태=AI 강조). 시맨틱 토큰만 쓴다.
 */
function StepDot({ state, status }: { state: WorkflowStepState; status: RunStatus | null }) {
  if (state === 'passed') return <Check className="size-3 text-success" />
  if (state === 'remaining') return <span className="block size-2.5 rounded-full border border-muted-foreground/40" />
  let tone: string
  if (status === 'WAITING') tone = 'bg-warning'
  else if (status === 'SUSPENDED') tone = 'bg-destructive'
  else tone = 'bg-ai-accent'
  return <span className={cn('block size-2.5 rounded-full ring-2 ring-background', tone)} />
}

/** 행의 시간 문구 — 지금은 머문 시간(「방금」은 그대로, 「째」를 붙이지 않는다), 끝 행은 도착 시각, 지난 행은 걸린 시간. */
function rowTimeText(row: WorkflowStepRow): string | null {
  if (row.timeLabel == null) return null
  if (row.isEnd) return `도착 ${row.timeLabel}`
  if (row.state === 'current' && row.timeLabel !== '방금') return `${row.timeLabel}째`
  return row.timeLabel
}

/**
 * 행의 메타 한 줄 — 질문 대기면 앞에 「질문 대기」, 시작 행은 시작자와 시각(시작자를 아직 못 읽었으면 「시작 시각」,
 * 첫 줄이 지금 단계이면 머문 시간과 함께 「시작 5분째」), 끝 행은 도착 시각뿐.
 * 쓰는 문구는 정해진 것만 쓰고(새 상태 이름·새 단계 이름을 만들지 않는다), 이름은 쉼표로 이어 붙인다.
 */
function rowMetaText(row: WorkflowStepRow): string | null {
  const time = rowTimeText(row)
  if (row.isEnd) return time
  const names = row.actors.map((a) => a.name).join(', ')
  // 시작 표식이 붙는 때 — ① 첫 줄이 지금 단계일 때(「시작 5분째」): 이 실행이 막 시작됐다는 표식이 없으면
  // 첫 줄이 지금인지 지난 줄인지 읽히지 않는다(리뷰 ④). ② 시작자를 아직 못 읽을 때(「시작 13:15」): 시간만 남는다.
  // 이때는 담당 이름을 함께 두지 않는다 — 시작 표식이 목적이므로. 「방금」에는 붙이지 않는다(「시작 방금」이 되어 읽히지 않으므로).
  const startTagged = row.isStart && time != null && time !== '방금' && (row.state === 'current' || names === '')
  const timePart = startTagged ? `시작 ${time}` : time
  const parts = [row.questionWaiting ? '질문 대기' : null, startTagged || names === '' ? null : names, timePart]
  return parts.filter((p): p is string => p != null).join(' · ') || null
}

export function IssueWorkflowCard({ issueId, projectKey, projectId, issueNumber, canEdit, isManager, closed = false, assigneeIds, hold }: IssueWorkflowCardOwnProps) {
  const view = useIssueWorkflow(issueId)
  const list = useProjectWorkflows(projectId)
  const run = view.data
  // 시작·조치를 그릴 수 있는가 — 닫힌 이슈는 서버가 둘 다 409 로 거절한다.
  const editable = canEdit && !closed
  // 이 이슈의 실행 취소 요청이 도는 중인지 — 실행 취소 창을 요청이 끝날 때까지 내리지 않는다(WP-2408). 다른 조치 요청은 세지 않는다.
  const recoverPending = useRecoverRequestPending(issueId, 'cancel')
  // 조치 창 유지 상태(WP-2439)는 그룹이 넘긴 hold — 닫힌 이슈·실행이 없어져도 보낸 창을 RecoverActions 와 함께 남긴다.
  // 부모가 RecoverActions 에 넘기는 canAct 와 같은 식 — 아래 닫기 효과와 그리는 쪽이 같은 값을 보게 한다.
  const canAct = editable && run?.status === 'SUSPENDED'
  const { openRevision, held, close } = hold
  // WP-2439 리뷰: 보내지 않은 창이 열린 채 이슈가 닫히면 RecoverActions 가 내려가 창이 언마운트로 사라지는데 close() 가 안 불려
  // openRevision 이 남는다. 이슈가 다시 열렸을 때 누르지 않았는데 옛 revision 으로 창이 저절로 뜨므로, 부모가 닫기를 맡는다.
  // 조기 반환(`if (!run) return null`) 전에 둔다(훅 규칙). 보내지 않은 창은 부모의 이 효과만 닫는다(RecoverActions 안에는 같은 효과가 없다).
  useEffect(() => {
    if (openRevision !== null && !held && !canAct) close()
  }, [openRevision, held, canAct, close])
  const workflowId = run?.workflowId ?? null
  const versionNo = run?.versionNo ?? null
  // 실행이 고정한 버전(run.versionNo)의 모델 — 단계 타임라인 행 계산과 「조치」 창의 노드 이름에 쓴다. 못 읽으면 undefined(남은 단계는 키로).
  const version = useWorkflowVersion(workflowId ?? 0, workflowId != null ? versionNo : null)
  // 실행 상세 — 시작자·시각을 얻는 데 쓴다. 실행이 없으면 묻지 않는다(skipToken).
  const runDetail = useWorkflowRun(view.data?.runId ?? null)
  // 시작자·시각·주체 종류 — 실행 상세의 startedBy(name·kind)·startedAt. 아직 못 읽었으면(로딩·실패) 첫 방문 시각으로 시간을 대체하고
  // 시작자는 비워 둔다. kind 를 함께 넘겨야 시작 행의 에이전트 시작자가 Bot 아이콘으로 그려진다(이름·시각만 넘기면 글자만 남는다).
  const start = useMemo(
    () => ({
      name: runDetail.data?.run.startedBy?.name ?? null,
      at: runDetail.data?.run.startedAt ?? view.data?.path[0]?.enteredAt ?? null,
      kind: runDetail.data?.run.startedBy?.kind ?? null,
    }),
    [runDetail.data, view.data],
  )
  // 지금 시각 — 지금 단계 머문 시간의 기준. 경과 시간 표시는 렌더 시각 기준이 맞다(AiAgentsView 와 같은 예외 — 값이 매 렌더 바뀌므로 deps 에 함께 둔다).
  // eslint-disable-next-line react-hooks/purity -- 경과 시간 표시는 렌더 시각 기준이 맞다(재렌더될 때마다 다시 계산)
  const now = Date.now()
  // 단계 타임라인 행 — 방문 먼저 → 지금 → 서버가 준 남은 단계 순(되돌려 다시 남은 단계가 된 방문은 남은 쪽으로),
  // 질문 노드는 질문 대기 여부와 무관하게 원래 단계로 접는다
  // (「질문 대기」 꾸밈·챗 상자는 isAskWaiting 이 true 일 때만, WP-2160).
  const rows = useMemo(
    () =>
      view.data
        ? buildWorkflowStepRows(view.data, version.data?.model, { start, now, askWaiting: isAskWaiting(view.data) })
        : [],
    [view.data, version.data?.model, start, now],
  )
  // 시작 조건 안내를 물을 때 — 실행이 없거나 끝났고 워크플로우를 켠 프로젝트이며 닫힌 이슈가 아닐 때(훅이라 일찍 반환하기 전에 계산).
  // 담당 지정이 시작한다는 약속(「담당을 지정하면 … 시작돼요」·「이 담당으로는 시작하지 않아요」)은 담당 지정 트리거가 있는 정의가 있을 때만 한다(WP-2182)
  const askStartNote = run != null && isRunEnded(run) && hasAssignedStartWorkflow(list.data) && !closed
  // 카드는 IssueWorkflowGroup 안에서만 그려진다 — 그룹이 이미 「실행 있음 || 켜진 프로젝트」일 때만 보이므로 여기서 다시 거르지 않는다.
  if (!run) return null
  const enabled = isWorkflowEnabledProject(list.data)
  // 조치 단추·창 — 실행 없음 분기와 본 카드가 같은 요소를 같은 트리 자리에 그린다(아래 runId null 분기 주석).
  const recoverActions = (
    <RecoverActions
      issueId={issueId}
      projectKey={projectKey}
      run={run}
      isManager={isManager}
      model={version.data?.model}
      variant="icon"
      canAct={canAct}
      hold={hold}
    />
  )

  if (run.runId == null) {
    return (
      <div className="space-y-2" data-testid="issue-workflow-card">
        {/* WP-2439 리뷰 후속: 보낸 창이 있는 동안 실행이 없어져도(runId null) 창과 실패 오류를 남긴다(배너는 !hold.retained 로 같은 일을 한다).
            RecoverActions 는 아래 본 카드와 같은 트리 자리(머리 줄 › 오른쪽 묶음의 첫 칸)에 둔다 — 자리가 바뀌면 다시 마운트되고,
            RecoverDialog 의 언마운트 정리(onClosed → release)가 보낸 표시를 풀어 창이 사라진다. canAct 는 멈춤이 아니라 false — 확인은 movedAway 로 막힌다. */}
        {hold.retained && (
          <div className="contents">
            <div className="contents" />
            <div className="contents">
              {recoverActions}
            </div>
          </div>
        )}
        <p className="text-sm text-muted-foreground">아직 워크플로우가 없어요.</p>
        <StartConditionNote projectKey={projectKey} issueId={issueId} assigneeIds={assigneeIds} isManager={isManager} show={askStartNote} />
      </div>
    )
  }

  const defName = list.data?.find((w) => w.id === workflowId)?.name
  const status = run.status
  const ended = isRunEnded(run)
  const reasonText = suspendReasonText(run.currentNode?.suspendReason)
  // 최신 게시 버전 — 실행이 그보다 이전 버전이고 진행 중이며 관리자이고 열린 이슈일 때만 옮기기 줄을 그린다(WP-2491).
  const activeVersionNo = list.data?.find((w) => w.id === workflowId)?.activeVersionNo ?? null
  const showMigrate = isManager && !closed && status != null && !isRunStatusEnded(status) && run.versionNo != null && activeVersionNo != null && run.versionNo < activeVersionNo

  return (
    <div className="space-y-2 text-sm" data-testid="issue-workflow-card">
      {/* 머리 줄 — 정의 이름·상태 칩·조치(멈춤일 때)·실행 상세 링크. ↗ 대신 › 로 앱 안 링크 표기를 통일한다(WP-2160). */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 truncate font-medium">{defName ?? '워크플로우'}</span>
          {status && (
            <span className={cn('shrink-0 rounded-full px-2 py-0.5 text-xs font-medium', RUN_STATUS_TONE[status])}>
              {RUN_STATUS_LABEL[status]}
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {/* 요청 중·실패 뒤에도 창을 남기려 멈춤이 아니어도 그린다 — 단추·창 노출은 canAct 로 RecoverActions 가 가린다(WP-2437).
              WP-2439: 이슈가 닫혀 editable 이 풀려도 보낸 창(hold.retained)이 있으면 남긴다. */}
          {(editable || hold.retained) && recoverActions}
          {/* 요청 중에는 재조회로 상태가 바뀌어도 단추·창을 내리지 않는다 — 결과·오류를 창과 함께 보이게(WP-2408 리뷰). */}
          {editable && isManager && (canCancelRunningStatus(status) || recoverPending) && (
            <CancelRunAction issueId={issueId} projectKey={projectKey} run={run} pending={recoverPending} />
          )}
          {/* 실행 상세 링크 — 정의 id 를 아직 못 받았으면 주소에 `workflow=null` 을 남기지 않는다(리뷰 후속 ③ null 가드).
              run id 만으로 실행 상세는 열리므로 링크 자체는 그대로 둔다(워크플로우 탭은 정의가 없을 때 첫 정의를 고른다). */}
          <Link
            className="text-xs text-primary hover:underline"
            to={`/projects/${projectKey}/workflow?view=runs${workflowId != null ? `&workflow=${workflowId}` : ''}&run=${run.runId}`}
          >
            자세히 ›
          </Link>
        </div>
      </div>
      {isManager && activeVersionNo != null && (
        <MigrateVersionLine issueId={issueId} projectKey={projectKey} run={run} activeVersionNo={activeVersionNo} showLine={showMigrate} />
      )}
      {/* 단계 타임라인 — 한 단계 한 줄. 세로 점선으로 이어 붙이고 지나온 점은 ✓, 지금 점은 상태 색, 남은 점은 흐린 테두리. */}
      <ol className="space-y-0 text-sm">
        {rows.map((row, i) => {
          const meta = rowMetaText(row)
          return (
            <li key={row.key} className="relative flex gap-2 pb-3 pl-5 last:pb-0">
              {/* 세로 점선 — 마지막 행은 이어 그리지 않는다. 점 중심(left-[3.5px])에 맞춘다. */}
              {i < rows.length - 1 && (
                <span aria-hidden className="absolute left-[3.5px] top-4 bottom-0 w-px border-l border-dashed border-muted-foreground/40" />
              )}
              <span aria-hidden className="absolute left-0 top-1.5">
                <StepDot state={row.state} status={status} />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline gap-1">
                  <span className={cn(row.state === 'remaining' ? 'text-muted-foreground' : 'text-foreground')}>
                    {row.name}
                  </span>
                  {row.repeat && <span className="text-[10px] text-muted-foreground">{row.repeat}</span>}
                  {/* 에이전트 주체 표식 — Bot 아이콘 하나만 쓴다(글자 배지·이모지 금지, WP-2160). */}
                  {row.actors.some((a) => a.kind === 'AGENT') && <Bot className="size-3 shrink-0 text-ai-accent" aria-hidden />}
                  {/* 담당 바꾸기 — 관리자·진행 중 실행·열린 이슈의 지금 단계 줄에만(WP-2242). */}
                  {row.state === 'current' && !row.isEnd && isManager && !closed && canReassignStatus(status) && (
                    <ReassignAction issueId={issueId} projectKey={projectKey} run={run} model={version.data?.model} />
                  )}
                </div>
                {meta && (
                  <div className={cn('text-xs', row.questionWaiting ? 'text-warning-text' : 'text-muted-foreground')}>{meta}</div>
                )}
                {/* 멈춘 까닭 — 조치 필요일 때 지금 단계 줄 아래(담당 AI 반응 없음·막힘·실패 공통, WP-2246). */}
                {row.state === 'current' && status === 'SUSPENDED' && reasonText && (
                  <div className="text-xs text-destructive" data-testid="workflow-suspend-reason">{reasonText}</div>
                )}
                {/* 사용 한도 대기(WP-2402) — 담당 AI 계정이 한도에 걸려 풀리길 기다리는 중. 멈춤이 아니라 상태 칩은 그대로 두고 줄만 보탠다. RUNNING·WAITING 에서만 그린다. */}
                {row.state === 'current' && isLimitWaitStatus(status) && run.currentNode?.limitWait && (
                  <div className="text-xs text-warning-text" data-testid="workflow-limit-wait">{limitWaitCardText(run.currentNode.limitWait)}</div>
                )}
                {/* 답한 질문 수 — 0 이면 줄을 그리지 않는다. */}
                {row.questionAnswered > 0 && (
                  <div className="text-xs text-muted-foreground">{`질문 ${row.questionAnswered}건 · 답변함`}</div>
                )}
                {/* 질문 상자 — 질문 대기에서만: 질문 첫 줄과 이슈 챗 답 링크(결과 단추 대신 챗에서 답한다, WP-2093). */}
                {row.questionWaiting && (
                  <div className="mt-1 space-y-1 rounded-md border border-warning/40 bg-warning-subtle p-2">
                    {row.questionFirstLine && <p className="text-xs">{row.questionFirstLine}</p>}
                    <Link className="text-xs text-primary hover:underline" to={issueChatPath(projectKey, issueNumber)}>
                      챗에서 답하기
                    </Link>
                  </div>
                )}
              </div>
            </li>
          )
        })}
      </ol>
      {ended && enabled && (
        <StartConditionNote projectKey={projectKey} issueId={issueId} assigneeIds={assigneeIds} isManager={isManager} show={askStartNote} />
      )}
    </div>
  )
}
