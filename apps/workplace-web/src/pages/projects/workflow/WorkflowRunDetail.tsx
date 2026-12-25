// 워크플로우 실행 상세(WP-1991) — 머리·사람 차례/조치 필요 배너·그래프(지나온 노드 칠하기)·이동 기록.
// 왜: 어느 이슈가 어느 단계에서 누구를 기다리는지 한 화면에서 보고, 막힌 실행은 여기서 바로 조치하게 한다.
// WP-2237: 실행 보기 세 칸(목록 | 그래프 | 이동 기록)의 가운데·오른쪽 두 칸을 낸다. 그래프는 편집기와 같은 읽기 전용 캔버스로,
// 실행이 걸린 버전(run.versionNo)의 원문을 그린다 — 게시 버전이 바뀌어도 그 실행이 지난 그림 그대로 보이게.
import { useQueryClient } from '@tanstack/react-query'
import { MoreHorizontal } from 'lucide-react'
import { type ComponentProps, type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { toast } from 'sonner'

import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/overlay/dropdown-menu'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { useProjectMembers } from '@/hooks/queries/useProjectMembers'
import { invalidateRunListAndCounts, useWorkflowRun } from '@/hooks/queries/useWorkflowRuns'
import { useDeferredMount } from '@/hooks/useDeferredMount'
import { focusRow } from '@/hooks/useListFocusRescue'
import { useResetOnChange } from '@/hooks/useResetOnChange'
import { actionRequiredTitle, issueChatPath } from '@/lib/agentWork'
import { isNotFoundError } from '@/lib/api-error'
import { issuePath } from '@/lib/appUrl'
import { formatDateTimeMinute } from '@/lib/formatters'
import { isUnassignedCause } from '@/lib/suspendReason'
import { useRecoverDialogHold } from '@/lib/useRecoverDialogHold'
import { canCancelRunningStatus, canReassignStatus, isAskWaitingState, isLimitWaitStatus, limitWaitReasonText, limitWaitTitle, RUN_STATUS_DOT, RUN_STATUS_LABEL, RUN_STATUS_TEXT, unresponsiveLabel, useIssueWorkflow, useRecoverRequestPending } from '@/lib/workflow'
import {
  isRunActive,
  latestLimitWaitForVisit,
  latestUnresponsiveForVisit,
  liveNodeKey,
  mentionTokensAsNames,
  nodeDurationsMs,
  pendingQuestion,
  questionFirstLine,
  type ReassignRow,
  type RunLogEvent,
  runLogEvents,
  runTimelineRows,
  runUserNames,
  unresponsiveCause,
  unresponsiveMessage,
  type WorkflowRunDetail as RunDetail,
} from '@/lib/workflowRuns'
import { reassignScopeOf, useWorkflowVersion } from '@/lib/workflows'
import { IssueWorkflowBanner } from '@/pages/projects/components/IssueWorkflowBanner'

import { assigneeLabel, assigneeLine } from './assigneeLabel'
import { CancelRunDialog } from './CancelRunDialog'
import { ReassignDialog } from './ReassignDialog'
import { RecoverDialog } from './RecoverDialog'
import { type CanvasRun, WorkflowCanvas } from './WorkflowCanvas'

interface Props {
  runId: number
  /** 지금 열어 둔 워크플로우 정의 — 실행이 다른 정의의 것이면 상세 대신 안내만 보인다. */
  workflowId: number
  projectKey: string
  canManage: boolean
  /**
   * 조치를 할 수 있는 사람 — 서버 조치는 이슈 쓰기 + 프로젝트 구성원이 필요하다(viewerIsMember).
   * 닫힌 이슈는 서버가 409 로 거절한다(실행 응답에 이슈 상태가 없어 단추는 막지 않고 서버 메시지로 알린다).
   */
  canRecover: boolean
  meId: number
  /** 좁은 폭의 「‹ 실행 목록」 — 실행 선택을 풀어 목록으로 돌아간다(부모가 주소 run 을 지운다). */
  onBack: () => void
}

/** 중립색 이벤트 줄 모양 — 자동 재개·한도 대기·풀림·버전 옮김이 함께 쓴다. */
const NEUTRAL_RUN_LOG_STYLE = { dot: 'bg-muted-foreground/60', text: '' }

/** 이동 기록 이벤트 줄의 종류별 모양 — 반응 없음은 경고색, 자동 재개(WP-2347)·한도 대기·풀림(WP-2402)·버전 옮김(WP-2491)은 중립색. */
const RUN_LOG_EVENT_STYLE: Record<RunLogEvent['kind'], { testId: string; dot: string; text: string }> = {
  unresponsive: { testId: 'run-move-unresponsive', dot: 'bg-destructive', text: 'text-destructive' },
  resumed: { testId: 'run-move-resumed', ...NEUTRAL_RUN_LOG_STYLE },
  limitWait: { testId: 'run-move-limit-wait', ...NEUTRAL_RUN_LOG_STYLE },
  limitCleared: { testId: 'run-move-limit-cleared', ...NEUTRAL_RUN_LOG_STYLE },
  migrated: { testId: 'run-move-migrated', ...NEUTRAL_RUN_LOG_STYLE },
}

/** 캔버스가 올라오기 전(첫 페인트 전)까지 캔버스 칸을 채우는 자리표시 — 같은 칸 높이를 그대로 써서 올라올 때 레이아웃이 흔들리지 않는다. 움직임 줄이기 설정이면 맥동을 끈다. */
function GraphSkeleton() {
  return <Skeleton role="status" aria-busy="true" aria-label="그래프 불러오는 중" className="h-full w-full rounded-none motion-reduce:animate-none" />
}

/**
 * 실행 그래프 캔버스를 첫 페인트 뒤 transition 으로 올린다(WP-2810) — 클릭 직후 한 덩어리 render 를 쪼갠다.
 * 지연 훅을 이 자식에서 부르는 이유: 원문(version.data)이 도착한 때 마운트되므로, 부모가 먼저 마운트돼 훅이 이미 true 인 채로
 * 원문이 늦게 오는 경우(캐시 없음)에도 도착 시점의 render 가 스켈레톤 → 캔버스 둘로 나뉜다.
 */
function DeferredRunCanvas(props: ComponentProps<typeof WorkflowCanvas>) {
  const ready = useDeferredMount()
  return ready ? <WorkflowCanvas {...props} /> : <GraphSkeleton />
}

/** 가운데 칸 공통 모양 — 넓은 폭에서 칸 안에서 스크롤하고 왼쪽 경계선을 긋는다(세 칸 보기, WP-2237). */
const CENTER_PANE = 'flex min-h-0 min-w-0 flex-col gap-3 @3xl/runs:overflow-y-auto @3xl/runs:border-l @3xl/runs:px-4'

/** 좁은 폭에서만 보이는 「‹ 실행 목록」 단추 — 넓은 폭은 목록 칸이 늘 옆에 있어 숨긴다. */
function BackToList({ onBack }: { onBack: () => void }) {
  return (
    <Button variant="ghost" size="sm" className="-ml-2 self-start @3xl/runs:hidden" onClick={onBack}>‹ 실행 목록</Button>
  )
}

/** 상세 대신 보이는 안내 한 줄(로딩·오류·다른 워크플로우) — 가운데 칸 하나에 「‹ 실행 목록」과 함께 둔다(좁은 폭에서도 돌아갈 길이 있게). */
function CenterNotice({ onBack, children }: { onBack: () => void; children: ReactNode }) {
  return (
    <div className={CENTER_PANE}>
      <BackToList onBack={onBack} />
      {children}
    </div>
  )
}

/** WP-3073: 질문 글 없이 질문 대기에 든 옛 실행의 배너 안내 — 서버가 이제 의견 없는 질문을 막지만 이미 대기 중인 실행은 남아 있다. 조치 창의 「다른 노드로 옮기기」도 옛 경로였다(WP-3084에서 질문 필수로 막음). */
const ASK_EMPTY_NOTICE = '질문 글이 남지 않았습니다 — 질문한 사람에게 이슈 챗에 물을 내용을 남겨 달라고 요청해 주세요.'

/**
 * 실행 상세 — 고른 실행 하나를 읽어 가운데 칸(머리·배너·캔버스)과 오른쪽 칸(이동 기록) 두 형제 section 으로 그린다(부모 grid 의 두 칸).
 * 없으면(404)·실패·다른 워크플로우면 가운데 칸 하나에 안내만 보이고 목록은 그대로 남는다(부모가 따로 그린다).
 */
export function WorkflowRunDetail({ runId, workflowId, projectKey, canManage, canRecover, meId, onBack }: Props) {
  const query = useWorkflowRun(runId, { poll: true })
  const queryClient = useQueryClient()
  const headingId = useId()
  // WP-2055 리뷰 후속: 배너에서 넘긴 뒤 다음 단계가 남의 차례라 배너가 물러나면 초점을 실행 제목으로 옮긴다(body 로 떨어지지 않게).
  // 제목은 탭 순서에 없으니 초점 받는 동안만 tabindex=-1 을 단다(focusRow). 배너 효과가 렌더마다 다시 돌지 않게 참조를 고정한다.
  const headingRef = useRef<HTMLHeadingElement>(null)
  const focusHeading = useCallback(() => {
    if (headingRef.current) focusRow(headingRef.current)
  }, [])
  const detail = query.data
  // 그래프 원문 — 실행이 걸린 버전의 원문. 다른 워크플로우의 실행이면 이 정의의 버전을 묻지 않는다(null 이면 요청 없음).
  const version = useWorkflowVersion(workflowId, detail && detail.run.workflowId === workflowId ? detail.run.versionNo : null)
  // 노드별 머문 시간은 상세를 처음 받은 시각(dataUpdatedAt)으로 잰다 — 상세 객체가 바뀔 때만 새로 잰다(WP-2286).
  // 바뀐 것 없는 재조회는 구조 공유로 같은 detail 이라 시각을 그대로 둔다 — 30초마다 캔버스를 다시 칠하지 않게(리뷰 후속).
  // 지금 노드의 늘어나는 경과는 캔버스의 그 글자가 이 시각부터 스스로 센다(liveNode) — 1초마다 캔버스 전체를 다시 칠하지 않게.
  const [measuredAt] = useResetOnChange(detail, query.dataUpdatedAt)
  const durations = useMemo(() => (detail ? nodeDurationsMs(detail, new Date(measuredAt)) : undefined), [detail, measuredAt])
  // 캔버스에 넘길 실행 — 칠하기 계산이 이 객체를 의존성으로 쓰므로 상세·소요 시간이 바뀔 때만 새로 만든다.
  const canvasRun = useMemo<CanvasRun | undefined>(
    () => (detail && durations ? { detail, durations, at: measuredAt, liveNode: liveNodeKey(detail) } : undefined),
    [detail, durations, measuredAt],
  )
  const rows = useMemo(() => (detail ? runTimelineRows(detail) : []), [detail])
  // 이동 기록에 섞는 「담당 AI 반응 없음」(WP-2246)·「자동 재개」(WP-2347) 줄 — 방문 줄과 같은 시간 역순으로 끼운다(이벤트는 그 방문에 들어간 뒤라 방문 줄 위에 온다).
  const logItems = useMemo(() => {
    const events = runLogEvents(detail?.events ?? [])
    const moves = rows.map((r, index) => ({ kind: 'move' as const, id: r.id, at: r.at, row: r, index }))
    return [...events, ...moves].sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime())
  }, [detail, rows])
  // 담당 바꾸기 창 — 조치 창과 같이 연 순간의 revision 을 고정한다(null 이면 닫힘).
  const [reassignRevision, setReassignRevision] = useState<number | null>(null)
  // 실행 취소 확인 창(WP-2408) — 같은 방식으로 연 순간의 revision 을 고정한다(null 이면 닫힘).
  const [cancelRevision, setCancelRevision] = useState<number | null>(null)
  // 조치 창 — 창을 열 때의 revision(openRevision, 열린 동안 상세가 새로 고쳐져도 이 값으로 보냄, null 이면 닫힘)과 보낸 창 판정(held)을 공용 훅이 맡는다.
  // 배너 단추와 ⋯ 메뉴가 같은 창을 연다. 창이 확인을 눌러 markSent 로 직접 알린 뒤에는 실패해도 닫을 때까지 남겨 오류를 창 안에서 보여 준다(WP-2428·2438).
  // 이슈 단위 요청 수를 효과에서 짐작하지 않으므로 다른 창의 요청을 자기 것으로 세지 않고, 즉시 실패한 요청도 놓치지 않는다.
  const { openRevision, held, retained, open: openRecover, close: closeRecover, release: releaseRecover, markSent } = useRecoverDialogHold()
  // 되돌릴 수 없는 단계 경고 대상 — 실행 상세 응답엔 없어 이슈 workflow 응답에서 읽는다(조치할 수 있는 멈춘 실행에서만 묻는다, WP-2246).
  const guardIssueId = detail && detail.run.status === 'SUSPENDED' && canRecover ? detail.run.issueId : undefined
  const guardView = useIssueWorkflow(guardIssueId)
  // 30초 재조회로 실행이 다른 곳에서 진행되면(조치·담당 바꾸기를 더 할 수 없거나 revision 이 바뀜) 열린 창의 고정 revision 을 지운다
  // — 그대로 두면 창이 사라졌다가 나중에 조건이 다시 맞을 때 옛 revision 으로 저절로 열린다(WP-2286 리뷰 후속).
  const runRevision = detail?.run.revision
  // 조치 — 멈춘 실행에서 조치 권한이 있을 때만. 담당 바꾸기 — 관리자만, 진행 중 실행이고 서버 view 의 reassignScope(옛 서버면 역할·직접 지정 규칙)가 바꿀 수 있다고 할 때만(WP-2697·WP-2698)(이슈가 닫혔으면 서버가 409 로 알린다).
  const canAct = detail != null && detail.run.status === 'SUSPENDED' && canRecover
  // 담당 바꾸기 범위(WP-2698) — 30초마다 다시 읽는 실행 상세 응답의 run.reassignScope 를 그대로 따른다(서버가 이슈 view 와 같은 판정으로 싣는다).
  // 칸이 없는 옛 서버 응답이면 옛 규칙(역할·직접 지정)으로 되돌아간다.
  const reassignScope = detail ? reassignScopeOf(detail.run.reassignScope, detail.model.nodes.find((n) => n.key === detail.run.currentNode)) : null
  const canReassign = detail != null && canManage && canReassignStatus(detail.run.status) && reassignScope != null
  // 실행 취소 — 관리자만, 진행 중(RUNNING·WAITING) 실행에서만(WP-2408). 멈춘 실행은 조치 창이 맡는다.
  const canCancel = detail != null && canManage && canCancelRunningStatus(detail.run.status)
  // 실행 취소 창은 자기 요청이 도는 동안 저절로 닫지 않는다 — 결과 알림·오류가 사라지지 않게(WP-2408 리뷰). 다른 창의 요청은 붙들지 않는다(리뷰 후속 5).
  // 조치 창은 위 훅의 held 가 같은 일을 한다.
  const cancelPending = useRecoverRequestPending(detail?.run.issueId, 'cancel')
  useEffect(() => {
    // 실행이 움직였나(열 때 고정한 revision 이 지금과 다름) — 움직였거나 더는 할 수 없으면 창을 닫는다(보낸 창은 붙잡는다)
    const openMoved = !held && openRevision !== null && openRevision !== runRevision
    const reassignMoved = reassignRevision !== null && reassignRevision !== runRevision
    const staleOpen = !held && openRevision !== null && (!canAct || openMoved)
    const staleReassign = reassignRevision !== null && (!canReassign || reassignMoved)
    const cancelMoved = !cancelPending && cancelRevision !== null && cancelRevision !== runRevision
    const staleCancel = !cancelPending && cancelRevision !== null && (!canCancel || cancelMoved)
    if (!staleOpen && !staleReassign && !staleCancel) return
    // 바깥(서버 재조회)에서 바뀐 실행에 맞춰 열린 창을 닫는 동기화다.
    if (staleOpen) closeRecover()
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 바깥(서버 재조회)에서 바뀐 실행에 맞춰 창을 닫는 동기화다(WP-2286)
    if (staleReassign) setReassignRevision(null)
    if (staleCancel) setCancelRevision(null)
    // 실행이 움직였을 때(revision 바뀜)만 알린다 — 보는 사람의 권한만 바뀐 것은 실행이 진행된 게 아니라 조용히 닫는다(리뷰 후속).
    if (openMoved || reassignMoved || cancelMoved) toast.info('실행이 다른 곳에서 진행돼 창을 닫았습니다')
  }, [openRevision, held, closeRecover, reassignRevision, cancelRevision, runRevision, canAct, canReassign, canCancel, cancelPending])

  // WP-2428 리뷰 후속 1: 요청을 보낸 창(held)인데 실행이 다른 곳에서 움직였거나 더는 조치할 수 없으면 — 위의 닫힘 동기화는 보낸 창을 남기므로
  // 그대로 두고, 대신 확인을 막고 창 안에서 닫으라고 안내한다. 낡은 revision 으로 다시 보내는 것을 막는다(요청이 도는 중의 안내는 창이 숨긴다).
  const recoverMovedAway = held && (openRevision !== runRevision || !canAct)

  // 오류 화면은 보여 줄 상세가 없거나 실행이 없어졌을(404) 때만 — 이미 보이는 상세는 30초 배경 재조회 한 번이 실패해도
  // 그대로 둔다(열린 조치 창·입력을 잃지 않게, WP-2286).
  if (query.isError && (!detail || isNotFoundError(query.error))) {
    if (isNotFoundError(query.error)) return <CenterNotice onBack={onBack}><p role="alert" className="text-sm">실행을 찾을 수 없습니다</p></CenterNotice>
    return (
      <CenterNotice onBack={onBack}>
        <p role="alert" className="text-sm">
          실행을 불러오지 못했습니다. <Button variant="link" size="sm" onClick={() => void query.refetch()}>다시 불러오기</Button>
        </p>
      </CenterNotice>
    )
  }
  if (!detail || !canvasRun) return <CenterNotice onBack={onBack}><p className="text-sm text-muted-foreground">실행을 불러오는 중…</p></CenterNotice>

  const { run } = detail
  // 주소의 run 이 다른 워크플로우의 실행이면(링크·주소 편집) 이 정의의 화면으로 그리지 않는다.
  if (run.workflowId !== workflowId) return <CenterNotice onBack={onBack}><p role="alert" className="text-sm">이 실행은 다른 워크플로우의 실행입니다</p></CenterNotice>
  // 지금 방문 — 지금 노드의 아직 떠나지 않은 가장 늦은 방문.
  const atCurrent = [...detail.nodeRuns].reverse().filter((v) => v.nodeKey === run.currentNode)
  // 열린 방문이 없는 SUSPENDED 실행(연쇄 한도 초과 — 서버가 닫힌 FAILED 방문을 씀)은 가장 늦은 방문이 멈춘 방문(FAILED·BLOCKED)일 때만
  // 거기서 이유를 찾는다 — 정상으로 끝난 앞 회차 방문의 낡은 사유를 이번 멈춤의 이유로 보이지 않게.
  const latest = atCurrent[0]
  const latestStopped = latest?.status === 'FAILED' || latest?.status === 'BLOCKED'
  const visit = atCurrent.find((v) => v.leftAt == null) ?? (run.status === 'SUSPENDED' && latestStopped ? latest : null)

  const node = detail.model.nodes.find((n) => n.key === run.currentNode)
  const currentName = node?.name ?? run.currentNode
  const assigneeNames = (visit?.assignees ?? []).map((u) => u.name).join(', ')
  const meta = [
    currentName,
    assigneeNames || null,
    run.issueKey,
    `실행 #${run.runId}`,
    `v${run.versionNo}`,
    `${formatDateTimeMinute(run.startedAt)}${run.startedBy ? ` ${run.startedBy.name} 시작` : ''}`,
  ].filter(Boolean).join(' · ')
  // 메뉴는 modal={false} — 메뉴에서 조치 창(Dialog)을 열 때 body 에 pointer-events:none·낡은 포커스 트랩이 남지 않게 한다.

  return (
    <>
      {/* WP-2053: 상세를 영역(region)·제목(h2)으로 둔다 — 스크린리더 영역 탐색에서 어느 실행인지 보인다.
          열림 안내는 목록 쪽 ResultStatus 가 읽으므로 여기서 포커스를 옮기지 않는다(목록 줄에서 계속 탐색하게). */}
      <section aria-labelledby={headingId} className={CENTER_PANE} data-testid="run-detail">
        <div className="flex items-start gap-2">
          <BackToList onBack={onBack} />
          <div className="min-w-0 flex-1 space-y-0.5">
            <h2 ref={headingRef} id={headingId} className="truncate text-base font-medium"><span className="sr-only">{`${run.issueKey} `}</span>{run.title}</h2>
            <p className="text-xs text-muted-foreground">
              <span className={RUN_STATUS_TEXT[run.status]}>{`● ${RUN_STATUS_LABEL[run.status]}`}</span>
              <span>{` · ${meta}`}</span>
            </p>
          </div>
          {/* 앱 안으로 이어지는 링크는 ↗ 대신 › 표기 — 새 창으로 여는 외부 링크와 구분한다(WP-2160, 이슈 6번). */}
          <Link className="shrink-0 text-xs text-primary hover:underline" to={issuePath(projectKey, run.issueNumber)}>이슈 열기 ›</Link>
          {(canAct || canReassign || canCancel) && (
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" className="size-7 shrink-0" aria-label="실행 메뉴"><MoreHorizontal className="size-4" /></Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {canAct && <DropdownMenuItem onSelect={() => openRecover(run.revision)}>조치 고르기</DropdownMenuItem>}
                {canReassign && <DropdownMenuItem onSelect={() => setReassignRevision(run.revision)}>담당 바꾸기</DropdownMenuItem>}
                {canCancel && <DropdownMenuItem onSelect={() => setCancelRevision(run.revision)}>실행 취소</DropdownMenuItem>}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
        <RunBanner detail={detail} visit={visit} projectKey={projectKey} canRecover={canRecover} meId={meId} onLeave={focusHeading} onPickRecover={() => openRecover(run.revision)} />
        {/* 요청 중·요청 실패 후에도 창을 남긴다(canAct 이 깨져도) — 오류를 창 안에서 보여 주고 닫을 수 있게(WP-2428).
            「보낸 창」 표시는 닫힘이 끝난 뒤에(onClosed) 비운다 — 지금 비우면 창이 즉시 언마운트돼 퇴장 애니메이션이 끊긴다(WP-2428 리뷰 후속 2). */}
        {(canAct || retained) && (
          <RecoverDialog
            open={openRevision !== null}
            onOpenChange={(o) => { if (!o) closeRecover() }}
            onSubmitted={markSent}
            onClosed={releaseRecover}
            movedAway={recoverMovedAway}
            issueId={run.issueId} projectKey={projectKey} revision={openRevision ?? run.revision}
            // 담당 없음(UNASSIGNED)으로 멈춘 실행은 다시 시도를 막는다(WP-3243) — 이슈 워크플로우 view 의 지금 노드 멈춘 까닭이 근거.
            unassigned={isUnassignedCause(guardView.data?.currentNode?.suspendReason?.cause)}
            currentNode={node} model={detail.model} irreversibleGuardNodes={guardView.data?.irreversibleGuardNodes}
            guardState={guardView.data ? 'ready' : guardView.isError ? 'error' : 'loading'} onReloadGuard={() => void guardView.refetch()} passedNodeKeys={guardView.data?.path.filter((p) => p.leftAt != null).map((p) => p.key)} canManage={canManage} onDone={() => {
              void query.refetch()
              // WP-2157: 조치로 상태가 바뀌면 목록 줄·탭 숫자(run-counts)도 낡으므로 함께 다시 읽게 한다.
              void invalidateRunListAndCounts(queryClient, workflowId)
            }}
          />
        )}
        {canReassign && node && (
          <ReassignDialog
            open={reassignRevision !== null} onOpenChange={(o) => { if (!o) setReassignRevision(null) }}
            issueId={run.issueId} projectKey={projectKey} revision={reassignRevision ?? run.revision}
            node={node} model={detail.model} scope={reassignScope} workflowId={workflowId} currentAssignees={visit?.assignees ?? []} onDone={() => {
              void query.refetch()
              void invalidateRunListAndCounts(queryClient, workflowId)
            }}
          />
        )}
        {/* 요청 중에는 재조회로 상태가 바뀌어도 창을 내리지 않는다 — 결과·오류를 창과 함께 보이게(WP-2408 리뷰). */}
        {(canCancel || cancelPending) && (
          <CancelRunDialog
            open={cancelRevision !== null} onOpenChange={(o) => { if (!o) setCancelRevision(null) }}
            issueId={run.issueId} projectKey={projectKey} revision={cancelRevision ?? run.revision} onDone={() => {
              void query.refetch()
              void invalidateRunListAndCounts(queryClient, workflowId)
            }}
          />
        )}
        {/* 캔버스 — 넓은 폭은 남은 높이를 채우고(배너가 길어도 너무 줄지 않게 최소 높이), 좁은 폭은 고정 높이(칸이 위아래로 쌓여 남은 높이가 없다). */}
        <div className="h-[360px] shrink-0 overflow-hidden rounded-md border @3xl/runs:h-auto @3xl/runs:min-h-60 @3xl/runs:flex-1">
          {version.isError ? (
            <p role="alert" className="p-3 text-sm">
              실행 버전을 불러오지 못했습니다. <Button variant="link" size="sm" onClick={() => void version.refetch()}>다시 불러오기</Button>
            </p>
          ) : version.data ? (
            // 버전 오류·로딩 문구는 지연 없이 바로 보이고, 원문이 와 있을 때만 첫 페인트 전까지 스켈레톤으로 칸을 채운다.
            <DeferredRunCanvas yaml={version.data.sourceYaml} run={canvasRun} ariaLabel={`${run.issueKey} 실행 그래프`} />
          ) : (
            <p className="p-3 text-sm text-muted-foreground">실행 버전을 불러오는 중…</p>
          )}
        </div>
      </section>
      {/* 오른쪽 칸 — 이동 기록. 상세와 형제라 넓은 폭에서 따로 스크롤하고, 좁은 폭에서는 캔버스 아래로 쌓인다.
          wrap-anywhere — 질문에 든 긴 주소처럼 띄어쓰기 없는 글자가 칸을 넘어 가로로 밀지 않게(WP-3546 리뷰 후속). */}
      <section aria-label="이동 기록" data-testid="run-moves" className="min-h-0 min-w-0 space-y-2 wrap-anywhere @3xl/runs:overflow-y-auto @3xl/runs:border-l @3xl/runs:pl-4">
        <h3 className="text-sm font-medium">이동 기록</h3>
        <ul className="space-y-2.5 text-sm">
          {logItems.map((item) => {
            if ('text' in item) {
              // 이벤트 줄 — 반응 없음은 경고색, 자동 재개(WP-2347)는 중립색. 모양은 같다.
              const style = RUN_LOG_EVENT_STYLE[item.kind]
              return (
                <li key={item.id} className="flex gap-2" data-testid={style.testId}>
                  <span className={`mt-1.5 size-2 shrink-0 rounded-full ${style.dot}`} aria-hidden="true" />
                  <div className="min-w-0">
                    <div className={`font-medium ${style.text}`}>{item.text}</div>
                    <div className="text-xs text-muted-foreground">{formatDateTimeMinute(item.at)}</div>
                  </div>
                </li>
              )
            }
            const r = item.row
            const i = item.index
            if ('kind' in r) {
              // 담당 변경 줄(WP-2242) — 「담당 변경 앞 → 새 (바꾼 사람)」, 둘째 줄에 노드·시각.
              return (
                <li key={r.id} className="flex gap-2">
                  <span className="mt-1.5 size-2 shrink-0 rounded-full bg-muted-foreground/60" aria-hidden="true" />
                  <div className="min-w-0">
                    <ReassignLine row={r} projectKey={projectKey} />
                    <div className="text-xs text-muted-foreground">{[r.nodeName, formatDateTimeMinute(r.at)].join(' · ')}</div>
                  </div>
                </li>
              )
            }
            const first = r.from !== null ? `${r.from} → ${r.to}` : r.soleStart ? '워크플로우 시작' : `워크플로우 시작 → ${r.to}`
            const second = [
              r.actorName,
              r.outcome ? `결과 ${r.outcome}` : null,
              formatDateTimeMinute(r.at),
              r.assigned.length > 0 ? `담당 → ${r.assigned.join(', ')}` : null,
            ].filter(Boolean).join(' · ')
            // 가장 최근 줄의 점은 진행 중이면 상태 색, 그 밖은 지나온 초록.
            const dot = i === 0 && isRunActive(run.status) ? RUN_STATUS_DOT[run.status] : 'bg-success'
            return (
              <li key={r.id} className="flex gap-2">
                <span className={`mt-1.5 size-2 shrink-0 rounded-full ${dot}`} aria-hidden="true" />
                <div className="min-w-0">
                  <div className="font-medium">{first}</div>
                  <div className="text-xs text-muted-foreground">{second}</div>
                  {r.question && <div className="text-xs">{`「${r.question}」`}</div>}
                </div>
              </li>
            )
          })}
        </ul>
      </section>
    </>
  )
}

/**
 * 담당 변경 줄의 글(WP-2242) — 「담당 변경 앞 → 새 (바꾼 사람)」. 상세에 안 실린 사람(이전 담당 등)은 프로젝트 구성원에서 이름을 보충한다.
 * 이 줄이 있을 때만 구성원을 읽도록 따로 둔 컴포넌트다(없는 실행은 요청이 늘지 않는다).
 */
function ReassignLine({ row, projectKey }: { row: ReassignRow; projectKey: string }) {
  const members = useProjectMembers(projectKey)
  const nameOf = (u: { id: number; name: string | null }) => u.name ?? members.data?.find((m) => m.userId === u.id)?.name ?? '사용자'
  const join = (us: { id: number; name: string | null }[]) => assigneeLabel(us.map((u) => ({ name: nameOf(u) })))
  // 이슈 담당에서 뺀 AI 가 자동으로 노드 담당에서 빠진 경우(WP-2407)는 사람이 직접 바꾼 것과 가리도록 꼬리표를 붙인다. 새 담당이 비면 「담당 없음」.
  const auto = row.reason === 'ISSUE_ASSIGNEE_REMOVED' ? ' · 이슈 담당에서 뺌' : ''
  return <div className="font-medium">{`담당 변경 ${join(row.previous)} → ${join(row.next)}${row.actorName ? ` (${row.actorName})` : ''}${auto}`}</div>
}

/** 상태별 배너 — 사람 차례(주황)·조치 필요(빨강). 그 밖의 상태는 배너가 없다. */
function RunBanner({ detail, visit, projectKey, canRecover, meId, onLeave, onPickRecover }: {
  detail: RunDetail
  visit: RunDetail['nodeRuns'][number] | null
  projectKey: string
  canRecover: boolean
  meId: number
  /** 내가 넘겨 사람 차례 배너가 물러났을 때 — 초점을 둘 곳(실행 제목). */
  onLeave: () => void
  /** 「조치 고르기」 — 상세가 가진 조치 창을 연다. */
  onPickRecover: () => void
}) {
  const { run, model } = detail
  const node = model.nodes.find((n) => n.key === run.currentNode)

  // 사용 한도 대기(WP-2402) — 지금 방문에 묶인 가장 최근 한도 이벤트가 아직 안 풀렸으면 주황 배너. 기다리는 중이라 단추는 없다.
  // RUNNING 뿐 아니라 사람 차례(WAITING)에도 보인다 — 다른 분기보다 앞에 둔다.
  const limitWait = isLimitWaitStatus(run.status) && visit?.status === 'ACTIVE' ? latestLimitWaitForVisit(detail.events, visit.id) : null
  if (limitWait) {
    return (
      <div className="space-y-1 rounded-md border border-warning/40 bg-warning-subtle p-3 text-sm" data-testid="run-limit-wait-banner">
        <div className="font-medium text-warning-text">{limitWaitTitle(node?.name ?? visit?.nodeName ?? run.currentNode)}</div>
        <p className="text-xs text-warning-text">{limitWaitReasonText(limitWait)}</p>
      </div>
    )
  }

  if (run.status === 'WAITING' && node?.type === 'human_task') {
    const assignees = visit?.assignees ?? []
    // 질문 대기(returnTo 있고 결과가 answered 뿐, WP-2093) — 결과 단추 대신 질문 첫 줄과 이슈 챗 링크. 사람 챗 글이 실행을 움직인다.
    // 질문 노드에 다른 결과도 있으면 아래 일반 사람 차례로 그린다(배너가 answered 만 뺀다).
    // 질문 원문은 챗 글이라 멘션 토큰(<@id>)이 있다 — 상세에 실린 사람 이름으로 바꿔 보인다.
    if (isAskWaitingState(run.status, node.type, node.returnTo, node.outcomes.map((o) => o.key))) {
      const line = questionFirstLine(pendingQuestion(run.context, run.currentNode))
      const first = line == null ? null : mentionTokensAsNames(line, runUserNames(detail))
      return (
        <div className="space-y-1 rounded-md border border-warning/40 bg-warning-subtle p-3 text-sm" data-testid="run-waiting-banner">
          <div className="font-medium text-warning-text">{`${node.name ?? node.key} — 질문 대기`}</div>
          {first && <p>{`「${first}」`}</p>}
          {/* WP-3073: 질문 글 없이 질문 대기에 든 옛 실행 — 왜 답할 내용이 안 보이는지 알리고 질문자에게 챗에 남겨 달라 하도록 안내한다. */}
          {!first && <p className="text-xs text-warning-text" data-testid="run-ask-empty">{ASK_EMPTY_NOTICE}</p>}
          <p className="text-xs">{assigneeLine(assignees)}</p>
          <Button asChild variant="outline" size="sm"><Link to={issueChatPath(projectKey, run.issueNumber)}>챗에서 답하기</Link></Button>
        </div>
      )
    }
    // 내가 지금 방문의 담당이면 답할 수 있는 배너, 아니면 질문과 담당만 보인다.
    if (assignees.some((a) => a.id === meId)) return <IssueWorkflowBanner issueId={run.issueId} projectKey={projectKey} issueNumber={run.issueNumber} meId={meId} onLeave={onLeave} />
    const q = pendingQuestion(run.context, run.currentNode)
    return (
      <div className="space-y-1 rounded-md border border-warning/40 bg-warning-subtle p-3 text-sm" data-testid="run-waiting-banner">
        <div className="font-medium text-warning-text">{`${node.name ?? node.key} — 사람 차례`}</div>
        {q && <p>{`「${q}」`}</p>}
        <p className="text-xs">{assigneeLine(assignees)}</p>
      </div>
    )
  }

  if (run.status === 'SUSPENDED') {
    // 담당 AI 반응 없음 이벤트가 이 방문에 묶여 있으면 말머리를 붙여 까닭으로 보인다(WP-2246).
    // 같은 방문의 가장 최근 멈춤 이벤트가 반응 없음일 때만(자동 재개 뒤 차단·실패가 덮을 수 있다).
    const unresponsive = visit ? latestUnresponsiveForVisit(detail.events, visit.id) : undefined
    const unresponsiveText = unresponsive && unresponsiveMessage(unresponsive)
    // WP-3035: 이벤트 payload.rule 이 OFFLINE 이면 말머리·제목이 「담당 AI 오프라인」 — 이슈 상세 배너와 같은 말.
    const cause = unresponsive ? unresponsiveCause(unresponsive) : null
    const reason = unresponsiveText ? `${unresponsiveLabel(cause)} — ${unresponsiveText}` : (visit?.error ?? visit?.waitingReason ?? '멈춘 이유가 기록되지 않았습니다')
    return (
      <div className="space-y-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm" data-testid="run-suspended-banner">
        <div className="font-medium text-destructive">{actionRequiredTitle(node?.name ?? run.currentNode, cause)}</div>
        <p>{reason}</p>
        {canRecover && <Button size="sm" variant="outline" onClick={onPickRecover}>조치 고르기</Button>}
      </div>
    )
  }
  return null
}
