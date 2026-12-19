// 이슈의 워크플로우 실행 API — 「AI 작업 단계」 카드·시작 창·이동 창이 함께 쓰는 조회·시작·이동·조치 훅(WP-1989).
// 정의(편집·게시)는 lib/workflows.ts, 여기는 이슈 하나에 걸린 실행이다. 응답 모양은 서버 IssueWorkflowView 와 같다.
import { type QueryClient, skipToken, useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { client } from '@/api/client'
import { issueWorkflowKeys } from '@/hooks/queries/issueWorkflowKeys'
import { fetchIssueWorkflow } from '@/hooks/queries/prefetchIssueWorkflow'
import { issueKeys } from '@/hooks/queries/useIssues'
import { workflowRunKeys } from '@/hooks/queries/workflowRunKeys'
import { apiErrorResponse, apiErrorStatus, extractApiError, extractApiErrorCode, isPermanentClientStatus } from '@/lib/api-error'
import { formatTodayOrMonthDayClock } from '@/lib/formatters'
import { directionParticle, objectParticle, subjectParticle, withRo } from '@/lib/utils'

import type { SuspendReason } from './suspendReason'
import { type MigrationReason, useProjectWorkflows, type WorkflowSummary } from './workflows'

// 멈춘 까닭 타입·문구는 의존성 없는 lib/suspendReason 에 있다 — 기존 import 경로가 그대로 되도록 다시 내보낸다(WP-2362).
export { OFFLINE_LABEL, type SuspendReason, suspendReasonText, UNRESPONSIVE_LABEL, unresponsiveLabel } from './suspendReason'

export type RunStatus = 'RUNNING' | 'WAITING' | 'SUSPENDED' | 'COMPLETED' | 'CANCELED'

export interface WorkflowUser {
  id: number
  username: string
  name: string
  kind?: 'HUMAN' | 'AGENT'
}

export interface WorkflowNodeView {
  key: string
  name: string | null
  type: string
  roleKey: string | null
  assignees: WorkflowUser[]
  enteredAt: string | null
  nodeRunStatus: 'ACTIVE' | 'BLOCKED' | 'COMPLETED' | 'FAILED'
  instructions: string | null
  /** 질문 경로 노드(returnTo 가 있는 사람 노드)면 돌아갈 노드 키 — 이 노드는 결과 단추 대신 이슈 챗에서 답한다(WP-2093) */
  returnTo?: string | null
  /** 지금 방문이 BLOCKED·FAILED 일 때 멈춘 까닭(WP-2246) — 아니면 없음/null. rule 이 UNRESPONSIVE 면 담당 AI 반응 없음. */
  suspendReason?: SuspendReason | null
  /** 넘겨받은 의견(WP-2266) — 이 노드로 넘긴 마지막 일반 이동의 의견 댓글. 없거나 댓글이 지워졌거나 옛 서버 응답이면 null·없음 */
  handoff?: WorkflowHandoffView | null
  /** 지금 노드의 대기 질문 속 멘션(WP-2266) — 질문 줄의 <@id> 를 이름으로 푼다. 없거나 옛 서버 응답이면 빈 목록·없음 */
  questionMentions?: { id: number; name: string; kind: string }[]
  /** 지금 방문이 담당 AI 계정의 사용 한도 때문에 기다리는 중이면 그 정보(WP-2401) — 아니면 null, 옛 서버 응답엔 없음 */
  limitWait?: LimitWaitView | null
  /** 담당 바꾸기 후보(WP-2691) — 서버가 LIVE 담당 지정에서 읽어 싣는다(진행 중 실행의 작업 노드이고 역할 또는 직접 지정이 있을 때 그 구성원, 아니면 [] — WP-2697). 옛 서버 응답엔 없어 화면이 게시 스냅샷으로 되돌아간다. */
  reassignCandidates?: WorkflowUser[]
  /** 담당 바꾸기 범위(WP-2698) — 서버가 이 노드의 후보 범위를 판정해 싣는다(ROLE 역할 구성원·DIRECT 직접 지정 구성원·ANY 역할 없는 노드의 활성 구성원). null 이면 서버가 바꿀 수 없다고 본 것(단추 숨김), 칸이 없으면 옛 서버 응답(옛 규칙으로 판정). */
  reassignScope?: ReassignScope | null
}

/** 담당 바꾸기 후보 범위(WP-2698) — 서버 IssueWorkflowView.NodeView.reassignScope 와 같은 값 */
export type ReassignScope = 'ROLE' | 'DIRECT' | 'ANY'

/** 사용 한도 대기 정보 — 서버 IssueWorkflowView.NodeView.limitWait 와 같은 모양(WP-2401). resetsAt 이 null 이면 풀리는 시각을 모른다. */
export interface LimitWaitView {
  agentNames: string[]
  resetsAt: string | null
}

/** 사용 한도 대기 상태의 이름표 — 배지·칩·로그가 같은 말을 쓰게 한 곳에 둔다. */
export const LIMIT_WAIT_LABEL = '사용 한도 대기'

/** 한도에 걸린 담당 AI 이름을 한 덩어리로 줄인다 — 없으면 빈 글, 둘 이상이면 「첫 이름 외 n명」. */
export function limitWaitAgentLabel(names: readonly string[]): string {
  if (names.length === 0) return ''
  if (names.length === 1) return names[0]
  return `${names[0]} 외 ${names.length - 1}명`
}

/**
 * 다시 깨우는 때 안내 — 초기화 시각이 읽히면 「<시각> 초기화 뒤 다시 깨움」, 모르거나 무효면 「풀리면 다시 깨움」.
 * 시각은 오늘이면 HH:mm, 다른 날이면 M월 d일 HH:mm(주간 한도가 다른 날에 풀리는 것을 오늘로 읽지 않게, WP-2402 리뷰 후속). now 는 「오늘」을 고정하려는 테스트용.
 */
export function limitWaitResumeText(resetsAt: string | null | undefined, now: Date = new Date()): string {
  const clock = limitWaitClock(resetsAt, now)
  return clock == null ? '풀리면 다시 깨움' : `${clock} 초기화 뒤 다시 깨움`
}

/** 초기화 시각 글 — 오늘이면 HH:mm, 다른 날이면 M월 d일 HH:mm. 모르거나 무효면 null(카드·배너·로그가 같은 판정을 쓰게 한 곳에 둔다). */
export function limitWaitClock(resetsAt: string | null | undefined, now: Date = new Date()): string | null {
  const clock = formatTodayOrMonthDayClock(resetsAt, now)
  return clock === '-' ? null : clock
}

/** 한도 대기의 머리말 — 「사용 한도 대기」, 담당 AI 이름을 알면 「사용 한도 대기 — 이름 계정」. 카드 줄·이동 기록이 함께 쓴다. */
export function limitWaitSubject(names: readonly string[]): string {
  const who = limitWaitAgentLabel(names)
  return who === '' ? LIMIT_WAIT_LABEL : `${LIMIT_WAIT_LABEL} — ${who} 계정`
}

/** 한도 대기 노드의 제목 — 「노드 — 사용 한도 대기」. */
export function limitWaitTitle(nodeName: string): string {
  return `${nodeName} — ${LIMIT_WAIT_LABEL}`
}

/** 한도 대기의 설명 글 — 「담당 AI 이름 계정 사용 한도 도달 · 시각 초기화 뒤 다시 깨움」(이름이 없으면 이름 자리를 뺀다). */
export function limitWaitReasonText(w: LimitWaitView, now: Date = new Date()): string {
  const who = limitWaitAgentLabel(w.agentNames)
  const subject = who === '' ? '담당 AI 계정' : `담당 AI ${who} 계정`
  return `${subject} 사용 한도 도달 · ${limitWaitResumeText(w.resetsAt, now)}`
}

/** 한도 대기의 카드 한 줄 — 「사용 한도 대기 — 이름 계정 · 시각 초기화 뒤 다시 깨움」(이름이 없으면 이름 자리를 뺀다). */
export function limitWaitCardText(w: LimitWaitView, now: Date = new Date()): string {
  const subject = limitWaitSubject(w.agentNames)
  const resume = limitWaitResumeText(w.resetsAt, now)
  // 이름이 없으면 머리말 뒤를 대시로, 있으면 가운뎃점으로 잇는다(기존 문구 그대로).
  return w.agentNames.length === 0 ? `${subject} — ${resume}` : `${subject} · ${resume}`
}

/** 넘겨받은 의견 — 서버 IssueWorkflowView.HandoffView 와 같은 모양(WP-2266). */
export interface WorkflowHandoffView {
  fromNodeKey: string
  /** 넘긴 노드 이름 — 모델에 없으면 null */
  fromNodeName: string | null
  /** 넘긴 사람 — 알 수 없으면 null */
  by: WorkflowUser | null
  at: string
  /** 의견 댓글 id — 「댓글에서 보기」가 이 댓글로 간다 */
  commentId: number
  /** 의견 본문(마크다운) */
  comment: string
  /** 의견·질문 본문의 <@id> 를 이름으로 풀 멘션 — 옛 서버 응답엔 없을 수 있다 */
  mentions?: { id: number; name: string; kind: 'HUMAN' | 'AGENT' }[]
}

export interface WorkflowOutcomeView {
  key: string
  /** 표시 이름(WP-2158) — 서버가 name → 기본 이름 → key 로 풀어 준다. 옛 서버 응답엔 없을 수 있어 화면은 outcomeDisplayName 으로 읽는다. */
  name?: string | null
  toNode: string
  /** 다음 노드의 표시 이름(WP-2344) — 정의에 이름이 없으면 null, 옛 응답엔 없다. 화면은 toNodeName ?? toNode 로 읽는다. */
  toNodeName?: string | null
  /**
   * name: 출력 표시 이름(WP-2158) — 옛 서버 응답엔 없을 수 있어 화면은 outputDisplayName 으로 읽는다.
   * options: 유형 「선택」(choice)의 항목(WP-2181) — 그 밖의 유형·옛 서버 응답엔 없다.
   */
  requiredOutputs: { key: string; type: 'string' | 'url' | 'number' | 'boolean' | 'choice'; name?: string | null; options?: string[] | null }[]
  requireComment: boolean
  assignTo: string | null
  candidateAssignees: WorkflowUser[]
  assigneeRequired: boolean | null
}

export interface WorkflowPathStep {
  key: string
  name: string | null
  outcome: string | null
  /** 고른 결과의 표시 이름(WP-2158) — 결과가 없으면 null. */
  outcomeName?: string | null
  actor: WorkflowUser | null
  enteredAt: string
  leftAt: string | null
}

/** 실행이 없으면 runId 등이 null 이고 목록은 비어 있다(200). */
export interface IssueWorkflowView {
  runId: number | null
  status: RunStatus | null
  /** 실행이 끝난 시각(진행 중·실행 없음이면 null) */
  endedAt: string | null
  revision: number
  workflowId: number | null
  versionNo: number | null
  currentNode: WorkflowNodeView | null
  outcomes: WorkflowOutcomeView[]
  path: WorkflowPathStep[]
  remainingNodeKeys: string[]
  context: Record<string, unknown>
  /** 「다른 노드로 옮기기」 때 되돌릴 수 없는 단계를 이미 지났다는 경고가 필요한 대상 노드 키(WP-2246) — 판정은 서버, 옛 응답엔 없다. */
  irreversibleGuardNodes?: string[]
}

/** 실행 상태 칩 문구 — 쉬운 우리말로 통일. */
export const RUN_STATUS_LABEL: Record<RunStatus, string> = {
  RUNNING: 'AI 작업 중',
  WAITING: '사람 차례',
  SUSPENDED: '조치 필요',
  COMPLETED: '완료',
  CANCELED: '취소됨',
}

/**
 * 상태 칩·배지 색 — 같은 상태는 모든 화면에서 같은 색(WP-2049). 시맨틱 토큰만 쓴다.
 * 사람 차례는 내가 처리할 일이라 warning. 작은 글자라 완료는 대비를 맞춘 success-text, 취소는 outline 기본 테두리를 그대로 둔다.
 * 카드 칩은 테두리 폭이 없어 border 색은 보이지 않고, 목록·상세 Badge(outline)에서만 보인다.
 */
export const RUN_STATUS_TONE: Record<RunStatus, string> = {
  RUNNING: 'border-ai-accent/40 bg-ai-accent-subtle text-ai-accent',
  WAITING: 'border-warning/40 bg-warning-subtle text-warning-text',
  SUSPENDED: 'border-destructive/40 bg-destructive/10 text-destructive',
  COMPLETED: 'border-success/40 bg-success/10 text-success-text',
  CANCELED: 'bg-muted text-muted-foreground',
}

/** 실행 상태 글자 색(WP-2157) — 칩 없이 글자만 보이는 자리용. 같은 상태는 RUN_STATUS_TONE 과 같은 계열. */
export const RUN_STATUS_TEXT: Record<RunStatus, string> = {
  RUNNING: 'text-ai-accent',
  WAITING: 'text-warning-text',
  SUSPENDED: 'text-destructive',
  COMPLETED: 'text-success-text',
  CANCELED: 'text-muted-foreground',
}

/** 실행 상태 점 색(WP-2157) — 목록 줄·필터 앞의 작은 점용. */
export const RUN_STATUS_DOT: Record<RunStatus, string> = {
  RUNNING: 'bg-ai-accent',
  WAITING: 'bg-warning',
  SUSPENDED: 'bg-destructive',
  COMPLETED: 'bg-success',
  CANCELED: 'bg-muted-foreground',
}

export const issueWorkflowKey = issueWorkflowKeys.detail

/** 멈춘 실행의 조치 종류 — 서버 recover 의 action. 카드의 메뉴·확인 창과 훅이 함께 쓴다. */
export type RecoverAction = 'RETRY' | 'ON_ERROR' | 'MOVE_TO' | 'CANCEL'

/** 진행 중으로 치는 실행 상태(서버 status=ACTIVE 와 같은 집합) — 탭 숫자 합·진행 판정이 함께 쓴다(WP-2157). */
export const ACTIVE_RUN_STATUSES: readonly RunStatus[] = ['RUNNING', 'WAITING', 'SUSPENDED']

/** 한도 대기를 보이는 실행 상태 — 실행 중·사람 차례. 멈춤(SUSPENDED)은 조치 필요 배너 몫이다. */
export function isLimitWaitStatus(status: RunStatus | null | undefined): boolean {
  return status === 'RUNNING' || status === 'WAITING'
}

/** 목록 필터·표시에서 쓰는 실행 상태 순서 — 조치가 필요한 것부터(WP-2157). */
export const RUN_STATUS_ORDER: readonly RunStatus[] = ['SUSPENDED', 'WAITING', 'RUNNING', 'COMPLETED', 'CANCELED']

/** 실행 상태가 끝(완료·취소)인가 — 끝났다고 보는 상태 집합의 단일 정의. */
export function isRunStatusEnded(status: RunStatus): boolean {
  return status === 'COMPLETED' || status === 'CANCELED'
}

/** 실행이 없거나 끝났는가(완료·취소) — 새로 시작을 권해도 되는 때. */
export function isRunEnded(run: Pick<IssueWorkflowView, 'runId' | 'status'>): boolean {
  return run.runId == null || (run.status != null && isRunStatusEnded(run.status))
}

/** 질문 대기 노드에서 질문한 AI 노드로 돌아가는 결과 키 — 서버 WorkflowRunService.ANSWERED 와 같다(WP-2093). 사람 챗 글이 이 결과로 옮긴다. */
export const ANSWERED_OUTCOME = 'answered'

/** 배너에 보일 결과 — 질문 노드(returnTo 있음)의 `answered` 는 이슈 챗 답으로만 고르므로 뺀다(WP-2093). */
export function bannerOutcomes<T extends { key: string }>(returnTo: string | null | undefined, outcomes: readonly T[]): T[] {
  return returnTo ? outcomes.filter((o) => o.key !== ANSWERED_OUTCOME) : [...outcomes]
}

/**
 * 지금 AI 의 질문에 사람 답만 기다리는가(WP-2093) — 사람 차례(WAITING)이고 지금 노드가 결과가 `answered` 뿐인 질문 노드일 때.
 * 이때는 결과 단추 대신 이슈 챗에서 답하고, 사람 챗 글이 실행을 `answered` 로 움직인다.
 */
export function isAskWaiting(view: IssueWorkflowView): boolean {
  const cur = view.currentNode
  return view.runId != null && !!cur && isAskWaitingState(view.status, cur.type, cur.returnTo, view.outcomes.map((o) => o.key))
}

/**
 * 질문 대기 판정의 낮은 층 — 실행 상태·노드 종류·returnTo·결과 키만으로 가른다(WP-2093). 실행 상세(WorkflowRunDetail)도 같은 조건을 쓴다.
 * 사람 차례(WAITING)의 human_task 이고 returnTo 가 있으며 결과가 `answered` 뿐인 노드 — 표준 질문 경로(expandAsk)가 만드는 모양이다.
 * 이 노드는 챗 답 글이 실행을 움직이므로 결과 단추가 필요 없어 배너를 그리지 않는다. 다른 결과가 있으면 배너는 보이되 `answered` 만 뺀다.
 */
export function isAskWaitingState(
  status: string | null | undefined,
  nodeType: string | null | undefined,
  returnTo: string | null | undefined,
  outcomeKeys: readonly string[],
): boolean {
  return status === 'WAITING' && isQuestionPathNode(nodeType, returnTo, outcomeKeys)
}

/**
 * 질문 단계인가(WP-2157) — 실행 상태와 무관하게 노드 모양만 본다: human_task 이고 returnTo 가 있으며 결과가 모두 `answered`(빈 배열은 아님).
 * 표준 질문 경로(expandAsk)가 만드는 모양이라, 이동 기록이 이 단계로 들어간 줄에 질문 첫 줄을 붙이는 데도 쓴다.
 */
export function isQuestionPathNode(
  type: string | null | undefined,
  returnTo: string | null | undefined,
  outcomeKeys: readonly string[],
): boolean {
  return type === 'human_task' && !!returnTo && outcomeKeys.length > 0 && outcomeKeys.every((k) => k === ANSWERED_OUTCOME)
}

export function useIssueWorkflow(issueId: number | undefined) {
  return useQuery({
    // 이슈 id 가 아직 없으면 조회하지 않는다(skipToken) — 키도 가짜 id 대신 그대로 비워 둔다.
    queryKey: [...issueWorkflowKeys.all, issueId],
    queryFn:
      issueId == null
        ? skipToken
        : ({ signal }) => fetchIssueWorkflow(issueId, signal),
  })
}

/**
 * 워크플로우 실행이 바뀐 뒤 낡는 화면을 모두 무효화한다 — 한 건 옮기기·시작·조치(useIssueWorkflowRefresh)와 일괄 옮기기 창이 함께 쓴다.
 * issueId 가 있으면 그 이슈의 실행만, 없으면 모든 이슈의 실행을 무효화한다. projectKey 도 같아서 모르면 모든 이슈 상세(['issues', *, 'detail'])를 고른다.
 */
export function invalidateWorkflowRunViews(qc: QueryClient, opts: { issueId?: number; projectKey?: string }) {
  const { issueId, projectKey } = opts
  qc.invalidateQueries({ queryKey: issueId !== undefined ? issueWorkflowKey(issueId) : issueWorkflowKeys.all })
  qc.invalidateQueries(
    projectKey !== undefined
      ? { queryKey: issueKeys.details(projectKey) }
      : { predicate: (q) => q.queryKey[0] === issueKeys.all[0] && q.queryKey[2] === 'detail' },
  )
  // 실행 목록·상세·집계와 내 차례도 새로 읽는다(배너·조치로 옮긴 뒤 다른 화면이 낡지 않게).
  qc.invalidateQueries({ queryKey: workflowRunKeys.all })
  qc.invalidateQueries({ queryKey: workflowRunKeys.myTurns() })
  // AI 위임 작업 목록·건수의 「조치 필요」·「답변 필요」 행도 실행 상태에서 계산하므로 조치·이동 뒤 낡지 않게 함께 새로 읽는다(WP-2362).
  qc.invalidateQueries({ queryKey: ['ai-tasks'] })
  // 워크플로우 탭의 「진행 중인 실행 N개」·탭 수·게시 이력의 「실행 N개」는 버전 요약(activeRuns)이라 실행이 끝나거나 옮겨지면 같이 낡는다.
  // 워크플로우 id 를 모를 수 있어 workflowKeys.versions 모양(['workflows','detail',<id>,'versions'], 길이 4)만 고른다.
  // 길이 5 인 버전 본문(workflowKeys.version)과 정의 상세는 불변·무관해 다시 읽지 않는다.
  qc.invalidateQueries({
    predicate: (q) => {
      const k = q.queryKey
      return k.length === 4 && k[0] === 'workflows' && k[1] === 'detail' && k[3] === 'versions'
    },
  })
}

/**
 * 시작·이동·조치가 끝난 뒤 새로 읽기 — 워크플로우 카드·배너와 이슈 상세(활동 등)를 함께 무효화한다.
 * refreshIfStale 은 「그사이 단계가 바뀜(WORKFLOW_STALE)」 오류일 때만 새로 읽는다(낡은 화면을 바로잡게).
 */
function useIssueWorkflowRefresh(issueId: number, projectKey: string) {
  const qc = useQueryClient()
  const refresh = () => invalidateWorkflowRunViews(qc, { issueId, projectKey })
  const refreshIfStale = (e: unknown) => {
    if (extractApiErrorCode(e) === 'WORKFLOW_STALE') refresh()
  }
  return { refresh, refreshIfStale, qc }
}

/** 시작 창의 단계 선택지(WP-2912) — 서버 StartOptionsView.NodeOption 과 같은 모양. candidates 는 그 단계 담당 후보(비면 담당을 정할 수 없다). */
export interface StartNodeOption {
  key: string
  name: string | null
  type: string
  roleKey: string | null
  /** 관리자만 시작할 수 있는 단계 — 일반 구성원에게는 목록에서 뺀다 */
  managerOnly: boolean
  candidates: WorkflowUser[]
}

/** 시작 창이 서버에서 받는 선택지(WP-2912) — 기본 단계·담당은 서버 계산을 그대로 따른다. */
export interface StartOptions {
  workflowId: number
  /** 이 사용자가 프로젝트 관리자인가 — managerOnly 단계 노출 판정의 유일한 근거 */
  manager: boolean
  nodes: StartNodeOption[]
  defaultNode: string | null
  defaultAssigneeIds: number[]
  /** 인자 없는 시작(시작 규칙)이 기본 단계·담당과 똑같이 시작하는가 — 참이면 기본값 그대로일 때 startNode·assigneeIds 를 빼고 보낸다(WP-2912 리뷰 후속). 옛 서버는 없다 */
  ruleStart?: boolean
}

/**
 * 시작 창의 start-options 조회(WP-2912) — 워크플로우를 골랐을 때만 묻는다(창은 열린 동안만 마운트된다).
 * 열 때마다 최신 담당 후보·기본값을 받도록 staleTime 0, 실패해도 재시도하지 않아 창이 바로 오류를 보인다.
 */
export function useStartOptions(issueId: number, workflowId: number | null) {
  return useQuery({
    queryKey: issueWorkflowKeys.startOptions(issueId, workflowId),
    queryFn:
      workflowId != null
        ? ({ signal }) => client.get<StartOptions>(`/issues/${issueId}/workflow/start-options`, { params: { workflowId }, signal }).then((r) => r.data)
        : skipToken,
    staleTime: 0,
    retry: false,
  })
}

/**
 * 워크플로우 시작(WP-2912) — 고른 정의·시작 단계·담당으로 새 실행을 만든다. 성공하면 실행 화면들을 무효화한다.
 * 이미 진행 중(409 WORKFLOW_ALREADY_ACTIVE)이면 카드가 낡은 것이므로 그때도 새로 읽고 onAlreadyActive 를 부른다(창 닫기 등은 호출한 쪽).
 * 이 오류는 여기서만 판별한다 — 호출한 쪽은 onAlreadyActive 가 불린 경우 다른 오류 문구를 내지 않는다.
 * 그 밖의 4xx(422 담당 필수·403 관리자 아님 등)는 창의 선택지가 낡았을 수 있어 이 이슈의 start-options 를 무효화한다 — 열린 창이 최신 후보·기본값을 다시 받는다(WP-2912 리뷰 후속).
 */
export function useStartIssueWorkflow(issueId: number, projectKey: string, options?: { onAlreadyActive?: () => void }) {
  const { refresh, qc } = useIssueWorkflowRefresh(issueId, projectKey)
  return useMutation({
    mutationFn: (v: { workflowId: number; startNode?: string; assigneeIds?: number[] }) =>
      client.post<IssueWorkflowView>(`/issues/${issueId}/workflow/start`, v).then((r) => r.data),
    onSuccess: refresh,
    onError: (e) => {
      if (extractApiErrorCode(e) === 'WORKFLOW_ALREADY_ACTIVE') {
        refresh()
        options?.onAlreadyActive?.()
      } else if (isPermanentClientStatus(apiErrorStatus(e))) {
        void qc.invalidateQueries({ queryKey: [...issueWorkflowKeys.startOptionsAll, issueId] })
      }
    },
  })
}

/** 담당 미리보기 응답(WP-2120) — 이 담당 집합으로 지정하면 시작될 워크플로우(없으면 null)와 시작 조건의 역할 키들. */
export interface AssignPreview {
  start: { workflowId: number; workflowName: string; stageName: string } | null
  /** 시작은 되지만 배정 규칙 위반으로 실패해 저장도 거절될 때의 이유 */
  blocked: { message: string } | null
  /** 이슈에 진행 중인 실행이 있는가 — 있으면 시작 조건 경고를 내지 않는다 */
  active: boolean
  startRoles: string[]
}

/**
 * 담당 미리보기(WP-2120) — 저장하지 않고 이 담당 집합이 워크플로우를 시작할지 서버에 묻는다.
 * 키는 실행 조회와 다른 미리보기 루트(issueWorkflowKeys.preview) 아래라 실시간 실행 무효화마다 POST 가 다시 나가지 않는다 — 담당 id 는 정렬해 같은 집합이 같은 캐시를 쓴다.
 * current 가 참이면 userIds 를 지금 담당으로 보고 「지금 담당으로 시작될 수 있나」를 묻는다(카드), 거짓이면 새로 더한 사람만 본다(팝오버 — 실제 자동 시작과 같은 판정).
 * 실패해도(5xx 등) 화면은 안내 줄만 빼고 그대로 — 재시도하지 않는다.
 */
export function useAssignPreview(issueId: number | undefined, userIds: number[], enabled: boolean, current = false) {
  const ids = [...userIds].sort((x, y) => x - y)
  return useQuery({
    queryKey: [...issueWorkflowKeys.previewAll, issueId, 'assign', current, ids],
    queryFn:
      enabled && issueId != null
        ? ({ signal }) =>
            client
              .post<AssignPreview>(`/issues/${issueId}/workflow/assign-preview`, current ? { userIds: ids, current } : { userIds: ids }, { signal })
              .then((r) => r.data)
        : skipToken,
    retry: false,
  })
}

/**
 * 담당 미리보기 → 안내 줄(WP-2120). 시작이 막히면(blocked) 「⚠ 저장되지 않습니다」, 시작되면 「▶」 안내, 안 되는데 새로 더한 AI 가 있으면
 * (활성 실행이 없을 때만) 「⚠」 경고, 아니면 줄 없음.
 * 경고의 이름은 AI username 의 @ 앞부분, 역할은 키를 쉼표로 잇는다.
 */
export function assignHint(
  preview: AssignPreview | undefined,
  addedAgents: { username: string; name: string }[],
): { kind: 'start' | 'warn'; text: string } | null {
  if (!preview) return null
  // 안내 문구에 두 번씩 쓰는 워크플로우 이름(「」 안 + 조사 고르기, WP-2487)
  const name = preview.start?.workflowName ?? ''
  if (preview.start && preview.blocked) {
    return {
      kind: 'warn',
      // 조사(WP-2487) — 워크플로우 이름 받침에 맞춰 「을/를」(고정 「을」은 받침 없는 이름에서 틀린다), 한글로 끝나지 않으면 「을(를)」
      text: `⚠ 이 담당으로는 「${name}」${objectParticle(name)} 시작할 수 없어 저장되지 않습니다 · ${preview.blocked.message}`,
    }
  }
  if (preview.start) {
    // 조사(WP-2487) — 이름 받침에 맞춰 「이/가」(고정 「이」는 받침 없는 이름에서 틀린다), 한글로 끝나지 않으면 「이(가)」
    return { kind: 'start', text: `▶ 지정하면 「${name}」${subjectParticle(name)} ${preview.start.stageName} 단계부터 시작됩니다` }
  }
  // 실행 중이면 AI 가 일하지 않는 이유는 시작 조건이 아니라 이미 실행 중이라서다 — 엉뚱한 조건을 대지 않는다.
  if (preview.active || addedAgents.length === 0) return null
  const names = addedAgents.map((u) => u.username.split('@')[0]).join(', ')
  return { kind: 'warn', text: `⚠ 워크플로우가 켜진 프로젝트라 ${names} 는 이 할당으로 일하지 않습니다${startConditionSuffix(preview.startRoles)}` }
}

/** 「 · 시작 조건: a, b 역할」 꼬리 — 역할이 없으면 빈 문자열. 팝오버 경고와 카드 안내가 같은 문구를 쓴다(WP-2120). */
export function startConditionSuffix(roles: string[]): string {
  return roles.length > 0 ? ` · 시작 조건: ${roles.join(', ')} 역할` : ''
}

/** 이동 — 멱등 키는 훅이 만든다(같은 노드·revision·결과의 재시도는 서버가 한 번만 넘긴다). 낡은 화면(STALE)이어도 새로 읽는다. */
export function useMoveIssueWorkflow(issueId: number, projectKey: string) {
  const { refresh, refreshIfStale } = useIssueWorkflowRefresh(issueId, projectKey)
  return useMutation({
    mutationFn: (v: {
      fromNode: string
      outcome: string
      outputs?: Record<string, unknown>
      assigneeIds?: number[]
      comment?: string
      expectedRevision: number
      runId: number
    }) =>
      client
        .post<IssueWorkflowView>(`/issues/${issueId}/workflow/move`, {
          ...v,
          idempotencyKey: `web:${issueId}:${v.fromNode}:${v.expectedRevision}:${v.outcome}`,
        })
        .then((r) => r.data),
    onSuccess: refresh,
    onError: refreshIfStale,
  })
}

/**
 * 이슈 조치 요청을 어느 창이 보냈는지 — 실행 취소 창(cancel)과 멈춘 실행 조치 창(recover)이 같은 엔드포인트를 쓰지만 mutation 키를 나눠,
 * 다른 조치가 도는 동안 「실행 취소」 단추가 보이거나 취소 창이 아닌 창까지 붙들리지 않게 한다(WP-2408 리뷰 후속).
 */
export type RecoverPurpose = 'cancel' | 'recover'

/** 이슈 조치 요청의 mutation 키 — 실행 취소 창을 연 부모가 그 창의 요청이 도는 중인지 읽는다({@link useRecoverRequestPending}, WP-2408). 'recover' 값은 조치 창 mutation 의 키로만 남는다(WP-2438). */
const recoverMutationKey = (issueId: number, purpose: RecoverPurpose) => ['issue-workflow-recover', issueId, purpose] as const

/**
 * 이 이슈에서 그 창(purpose)이 보낸 조치 요청이 도는 중인지(WP-2408) — 지금은 실행 취소 창('cancel')이 쓴다. 부모가 재조회로 실행이 움직여도
 * 요청 중에는 그 창만 저절로 닫지 않게 한다(닫으면 결과 알림·오류가 사라진다). 다른 창의 요청은 세지 않는다.
 * 조치 창은 이슈 단위 요청 수를 짐작하지 않고 창이 직접 알리는 신호(useRecoverDialogHold)로 「보낸 창」을 판정한다(WP-2438).
 */
export function useRecoverRequestPending(issueId: number | undefined, purpose: RecoverPurpose): boolean {
  return useIsMutating({ mutationKey: recoverMutationKey(issueId ?? -1, purpose) }) > 0
}

/**
 * 멈춘 실행의 조치 — 다시 시도·onError·관리자 옮기기·취소. 진행 중(RUNNING·WAITING) 실행의 취소도 이 훅으로 보낸다(관리자만, WP-2408).
 * purpose 는 보낸 창 — 실행 취소 창은 'cancel' 로 불러 {@link useRecoverRequestPending} 이 세게 하고, 조치 창은 기본값 'recover'(mutation 키로만 남는다, WP-2438).
 */
export function useRecoverIssueWorkflow(issueId: number, projectKey: string, purpose: RecoverPurpose = 'recover') {
  const { refresh, refreshIfStale, qc } = useIssueWorkflowRefresh(issueId, projectKey)
  return useMutation({
    mutationKey: recoverMutationKey(issueId, purpose),
    mutationFn: (v: { action: RecoverAction; toNode?: string; comment?: string; expectedRevision: number; confirmIrreversible?: boolean }) =>
      client.post<IssueWorkflowView>(`/issues/${issueId}/workflow/recover`, v).then((r) => r.data),
    onSuccess: refresh,
    // 「되돌릴 수 없는 단계를 이미 지남」 409 는 경고 대상 자료(이슈 워크플로우)만 낡은 것이다 — 그것만 다시 읽어 체크 상자가 보이게 한다(WP-2246).
    // 훅에 두어 조치 창을 여는 모든 화면(이슈 카드·실행 상세)이 함께 고쳐지고, 다시 읽기를 기다려 돌려주므로 그동안 조치가 진행 중(확인 꺼짐)으로 남는다.
    onError: (e: unknown) => {
      if (extractApiErrorCode(e) === 'WORKFLOW_IRREVERSIBLE_PASSED') return qc.invalidateQueries({ queryKey: issueWorkflowKey(issueId) })
      refreshIfStale(e)
    },
  })
}

/** 이슈 워크플로우 옮기기 응답 — dryRun 이면 migrated 는 「옮길 수 있음」 여부이고 workflow 는 그대로다. */
export interface WorkflowMigrateResult {
  fromVersionNo: number
  toVersionNo: number
  dryRun: boolean
  migrated: boolean
  workflow: IssueWorkflowView
}

/**
 * 이 실행을 최신 게시 버전으로 옮긴다(WP-2491, 관리자만). dryRun 은 호환 검사만 하므로 화면을 새로 읽지 않고,
 * 실제로 옮기면 이슈 워크플로우·실행·버전 쿼리를 refresh 로 새로 읽는다. 낡은 화면(STALE)이면 새로 읽는다.
 * 호환 안 됨 422 는 호출한 쪽이 {@link migrationReasonsOf} 로 까닭을 읽는다.
 */
export function useMigrateIssueWorkflow(issueId: number, projectKey: string) {
  const { refresh, refreshIfStale } = useIssueWorkflowRefresh(issueId, projectKey)
  return useMutation({
    mutationFn: (v: { expectedRevision: number; dryRun: boolean }) =>
      client.post<WorkflowMigrateResult>(`/issues/${issueId}/workflow/migrate`, v).then((r) => r.data),
    onSuccess: (data) => (data.dryRun ? undefined : refresh()),
    onError: refreshIfStale,
  })
}

/** 옮기기 422 WORKFLOW_MIGRATE_INCOMPATIBLE 의 까닭 목록 — 다른 오류면 null. errors 타입이 문자열 맵이라 reasons 는 캐스팅해 읽는다. */
export function migrationReasonsOf(e: unknown): MigrationReason[] | null {
  if (extractApiErrorCode(e) !== 'WORKFLOW_MIGRATE_INCOMPATIBLE') return null
  const reasons = (apiErrorResponse(e)?.errors as unknown as { reasons?: unknown } | undefined)?.reasons
  return Array.isArray(reasons) ? (reasons as MigrationReason[]) : null
}

/**
 * 진행 중 노드의 담당 바꾸기(WP-2242) — 노드는 그대로 두고 그 노드 방문의 담당만 같은 역할 구성원으로 바꾼다. 관리자만.
 * 낡은 화면(STALE)이어도 새로 읽는다.
 */
export function useReassignIssueWorkflow(issueId: number, projectKey: string) {
  const { refresh, refreshIfStale } = useIssueWorkflowRefresh(issueId, projectKey)
  return useMutation({
    mutationFn: (v: { nodeKey: string; expectedRevision: number; assigneeIds: number[]; comment?: string }) =>
      client.post<IssueWorkflowView>(`/issues/${issueId}/workflow/reassign`, v).then((r) => r.data),
    onSuccess: refresh,
    onError: refreshIfStale,
  })
}

/** 담당 바꾸기를 할 수 있는 실행 상태 — 진행 중(RUNNING·WAITING·SUSPENDED)만. 끝난 실행은 서버가 WORKFLOW_NOT_ACTIVE 로 거절한다. */
export function canReassignStatus(status: RunStatus | null | undefined): boolean {
  return status === 'RUNNING' || status === 'WAITING' || status === 'SUSPENDED'
}

/** 진행 중(멈추지 않은) 실행 취소를 할 수 있는 상태 — RUNNING·WAITING 만(WP-2408). 멈춘 실행의 취소는 기존 조치 창이 맡는다. */
export function canCancelRunningStatus(status: RunStatus | null | undefined): boolean {
  return status === 'RUNNING' || status === 'WAITING'
}

/** 이슈 이력 탭에 섞는 한 줄 — 워크플로우 단계 이동 기록(WP-1989). 이력 줄(IssueHistoryEntry)과 `kind` 로 가른다. */
export interface TimelineRow {
  kind: 'workflow'
  id: string
  actorName: string
  actorKind: 'HUMAN' | 'AGENT'
  createdAt: string
  text: string
}

/** 이력 합친 목록의 원소가 워크플로우 이동 줄인가 — 이력 줄과 가르는 타입 가드. */
export function isWorkflowTimelineRow(e: object): e is TimelineRow {
  return 'kind' in e && e.kind === 'workflow'
}

/**
 * 단계 이름 뒤 방향 조사 — 받침에 맞춘 로/으로 를 공백 없이 붙인다(WP-2678).
 * 숫자로 끝나면 받침은 「마지막 숫자 하나」 로만 정해진다(withRo 의 digitJong 도 마지막 자리만 봄) —
 * 마지막 자리만 떼어 withRo 를 부르므로 앞자리 0(검토007)인 숫자 꼬리와 16자리 이상 초장 숫자에서도
 * Number 변환 정밀도에 조사가 흔들리지 않는다. 그 밖 한글은 directionParticle, 비한글은 (으)로 를 쓴다.
 */
function stepDirectionParticle(name: string): string {
  const digits = /\d+$/.exec(name)?.[0]
  if (digits !== undefined) return withRo(Number(digits.slice(-1))).slice(1)
  return directionParticle(name)
}

/**
 * 실행 path 와 지금 단계를 이력 줄로 바꾼다 — 서버 뜻 그대로.
 * 서버 path 는 「지금 단계의 방문을 뺀 지나온 방문」이고, 각 방문의 actor 는 그 방문을 마치게(= 다음 단계로 옮기게) 한 사람이다.
 * 그래서 이동 줄은 「path[i].actor 가 path[i] → 다음 단계(path[i+1], 없으면 지금 단계)」이고 시각은 path[i].leftAt 이다.
 * 시작 줄은 시작한 사람을 path 로 알 수 없으므로 행위자 없이 첫 단계(path[0], 없으면 지금 단계)만 적는다.
 * 앞뒤 단계가 같으면(다시 시도로 같은 노드에 새 방문) 「다시 시작했습니다」, 실행이 끝나 다음이 없으면 「마쳤습니다」.
 */
export function workflowStepsToTimelineRows(
  path: WorkflowPathStep[],
  current: { key: string; name: string | null; enteredAt: string | null } | null = null,
  runStatus?: RunStatus | null,
  endedAt?: string | null,
): TimelineRow[] {
  const first = path[0] ?? current
  if (!first) return []
  // 시작 시각을 모르면(서버가 현재 방문을 못 줄 때 null) 시작 줄을 뺀다 — 정렬 비교가 NaN 이 되지 않게.
  const rows: TimelineRow[] = !first.enteredAt ? [] : [
    {
      kind: 'workflow',
      id: 'workflow-start',
      actorName: '',
      actorKind: 'HUMAN',
      createdAt: first.enteredAt,
      text: `워크플로우를 시작했습니다 — ${first.name ?? first.key}`,
    },
  ]
  path.forEach((s, i) => {
    // 아직 머물러 있는(leftAt 없음) 방문은 이동이 없다.
    if (!s.leftAt) return
    const next = path[i + 1] ?? current
    const name = s.name ?? s.key
    const who = s.actor?.name ?? ''
    const prefix = who ? `${who} ` : ''
    let text: string
    // 다음 단계가 없을 때 — 취소된 실행이면 「마쳤습니다」가 아니라 취소로 쓴다(끝까지 간 것이 아니므로).
    if (!next) text = runStatus === 'CANCELED' ? `${prefix}실행을 취소했습니다` : `${prefix}${name} 단계를 마쳤습니다`
    else if (next.key === s.key) text = `${prefix}${name} 단계를 다시 시작했습니다`
    else {
      // 이동 대상 이름을 한 번만 읽어 문구와 조사가 같은 값을 쓰게 한다.
      const to = next.name ?? next.key
      text = `${prefix}단계를 ${name} → ${to}${stepDirectionParticle(to)} 옮겼습니다`
    }
    rows.push({
      kind: 'workflow',
      id: `workflow-${s.key}-${i}`,
      actorName: who,
      actorKind: s.actor?.kind === 'AGENT' ? 'AGENT' : 'HUMAN',
      createdAt: s.leftAt,
      text,
    })
  })
  // 서버는 취소해도 current_node 를 지우지 않아 취소된 실행에도 current 가 있다 — 마지막 방문 뒤에 취소 줄을 더한다.
  // 취소 시각(endedAt)을 모르면 줄을 뺀다(정렬 비교가 NaN 이 되지 않게). 행위자는 path 로 알 수 없어 이름 없이 쓴다.
  if (runStatus === 'CANCELED' && current && endedAt) {
    rows.push({ kind: 'workflow', id: 'workflow-canceled', actorName: '', actorKind: 'HUMAN', createdAt: endedAt, text: '실행을 취소했습니다' })
  }
  return rows
}

/**
 * 워크플로우 일정이 만든 이슈의 「만든 기록」 한 줄(WP-2185) — 이슈 생성은 이력(issue_history)에 남지 않으므로, 상세 응답의 일정 출처(scheduleSource)와
 * 이슈 생성 시각으로 이력 탭에 한 줄을 더한다. 새 이력 종류·마이그레이션 없이 워크플로우 이동 줄과 같은 모양(TimelineRow)을 쓴다.
 * 출처가 없거나(사람이 만든 이슈) 시각을 모르면 줄을 내지 않는다.
 */
export function scheduleCreatedTimelineRow(
  source: { workflowName: string } | null | undefined,
  createdAt: string | null | undefined,
): TimelineRow | null {
  if (!source || !createdAt) return null
  return {
    kind: 'workflow',
    id: 'workflow-schedule-created',
    actorName: '',
    actorKind: 'HUMAN',
    createdAt,
    text: `시스템이 워크플로우 「${source.workflowName}」 일정으로 이 이슈를 만들었습니다`,
  }
}

/** 오류 문구 — 그사이 단계가 바뀐 경우(WORKFLOW_STALE)는 서버 문구 대신 쉬운 안내. */
export function workflowErrorMessage(e: unknown, fallback: string): string {
  if (extractApiErrorCode(e) === 'WORKFLOW_STALE') return '그사이 단계가 바뀌었어요. 새로 불러왔어요.'
  if (extractApiErrorCode(e) === 'WORKFLOW_IRREVERSIBLE_PASSED') return '되돌릴 수 없는 단계를 이미 지났어요. 새로 불러온 뒤 다시 골라 확인해 주세요.'
  return extractApiError(e, fallback)
}

/** 시작할 수 있는 워크플로우 — 켜져 있고 게시본이 있는 것만. */
export function startableWorkflows(list: WorkflowSummary[] | undefined): WorkflowSummary[] {
  return (list ?? []).filter((w) => w.enabled && w.activeVersionNo != null)
}

/** 「워크플로우 시작」 창·단추가 쓰는 수동 시작 가능 정의 — 시작할 수 있는 것 중 수동 시작 트리거가 있는 것만(담당 지정·생성 트리거만 있는 정의는 제외). */
export function manualStartWorkflows(list: WorkflowSummary[] | undefined): WorkflowSummary[] {
  return startableWorkflows(list).filter((w) => w.manualStart)
}

/** 고른 워크플로우가 목록에 있으면 그것, 없으면(꺼짐·삭제 등 낡은 선택) 첫 워크플로우, 목록이 비면 null. */
export function resolveStartWorkflowId(workflows: { id: number }[], picked: number | null): number | null {
  return (picked != null && workflows.some((w) => w.id === picked) ? picked : null) ?? workflows[0]?.id ?? null
}

/** 시작 창의 선택 계산 결과(WP-2912) */
export interface StartSelection {
  /** 일반 구성원에게는 관리자 전용 단계를 뺀 시작 단계 목록 */
  nodes: StartNodeOption[]
  nodeKey: string | null
  node: StartNodeOption | undefined
  candidates: WorkflowUser[]
  /** 시작 요청에 실어 보낼 담당들(비면 대기열) */
  assigneeIds: number[]
  /** 담당 칸에 보일 첫 담당 */
  assigneeId: number | null
  /** 사람이 직접 고른 담당이 유효한가 — 참이면 「외 N명」을 내지 않는다 */
  assigneePicked: boolean
  /** 단계·담당을 서버 기본값 그대로 두었고 규칙 시작이 같은 결과를 내는가 — 참이면 시작 요청에서 startNode·assigneeIds 를 뺀다 */
  ruleDefault: boolean
  /** 칸에 안 보이는 나머지 기본 담당 수 */
  extraAssignees: number
}

/**
 * 시작 기본값(단계·담당·규칙 시작 여부)이 같은가(WP-2912 리뷰 후속) — 인자 없는 시작 직전에 다시 읽은 선택지와 비교한다.
 * 어느 쪽이든 없으면(조회 실패) 같다고 보지 않는다.
 */
export function startDefaultsEqual(a: StartOptions | undefined, b: StartOptions | undefined): boolean {
  if (!a || !b) return false
  return (
    a.defaultNode === b.defaultNode &&
    a.ruleStart === b.ruleStart &&
    a.defaultAssigneeIds.length === b.defaultAssigneeIds.length &&
    a.defaultAssigneeIds.every((id, i) => id === b.defaultAssigneeIds[i])
  )
}

/**
 * 「고른 값이 새 목록에 있으면 쓰고 없으면 기본값」 계산(WP-2912) — 단계·담당을 정한다(워크플로우는 resolveStartWorkflowId).
 * - 단계: 일반 구성원에게는 managerOnly 단계를 뺀다(관리자 여부는 서버 응답 manager 만 근거). 고른 단계가 목록에 없으면 버리고
 *   서버 기본 단계, 그것도 목록에 없으면(관리자 전용이라 빠짐) 첫 허용 단계.
 * - 담당: 직접 고른 값(후보에 없으면 버린다) > (사람이 단계를 바꾼 적 없고 서버 기본 단계 그대로면 서버 기본 담당 중 후보에 있는 사람 전부, 비어 있으면 대기열) > 후보 첫 사람.
 *   서버 기본 담당을 후보로 거르는 것은 낡은 기본값(후보에서 빠진 사람)을 보내 422 를 받지 않으려는 것이다 — 걸러 빠졌으면 규칙 기본값으로 보지 않는다.
 *   단계를 A→B→A 로 되돌렸다면 기본 단계여도 사람이 바꾼 것이라 후보 첫 사람이다.
 */
export function resolveStartSelection(
  data: StartOptions | undefined,
  pickedNode: string | null,
  pickedAssignee: number | undefined,
): StartSelection {
  const nodes = data ? (data.manager ? data.nodes : data.nodes.filter((n) => !n.managerOnly)) : []
  const validNode = pickedNode != null && nodes.some((n) => n.key === pickedNode) ? pickedNode : null
  const nodeKey = validNode ?? (nodes.some((n) => n.key === data?.defaultNode) ? data?.defaultNode : nodes[0]?.key) ?? null
  const node = nodes.find((n) => n.key === nodeKey)
  const candidates = node?.candidates ?? []
  const onDefaultNode = validNode == null && nodeKey === data?.defaultNode
  const serverDefaults = data?.defaultAssigneeIds ?? []
  const filteredDefaults = serverDefaults.filter((id) => candidates.some((u) => u.id === id))
  const firstCandidate: number[] = candidates[0] ? [candidates[0].id] : []
  // 서버 기본 담당 중 후보에서 빠진 사람이 있으면 낡은 기본값이다. 모두 빠졌으면 대기열로 보지 않고 후보 첫 사람을 권한다 — 빈 담당으로 보내 422 를 받지 않게.
  const staleDefaults = filteredDefaults.length !== serverDefaults.length
  const defaultIds: number[] = !onDefaultNode || (staleDefaults && filteredDefaults.length === 0) ? firstCandidate : filteredDefaults
  const validPicked = pickedAssignee !== undefined && candidates.some((u) => u.id === pickedAssignee) ? pickedAssignee : undefined
  const assigneeIds = validPicked != null ? [validPicked] : defaultIds
  const ruleDefault = data?.ruleStart === true && onDefaultNode && validPicked == null && !staleDefaults
  return {
    nodes,
    nodeKey,
    node,
    candidates,
    assigneeIds,
    assigneeId: assigneeIds[0] ?? null,
    assigneePicked: validPicked != null,
    extraAssignees: assigneeIds.length - 1,
    ruleDefault,
  }
}

/**
 * 담당 지정으로 시작될 수 있는 워크플로우가 있는가(WP-2182) — 켜져 있고 게시본이 있으며 활성 게시본에 담당 지정 트리거가 있는 정의가 하나라도 있으면.
 * 「담당을 지정하면 워크플로우가 시작돼요」처럼 담당 지정이 시작한다는 약속은 이 판정이 참일 때만 한다
 * (수동 시작·이슈 생성 트리거만 있는 정의는 담당을 지정해도 시작하지 않는다).
 */
export function hasAssignedStartWorkflow(list: WorkflowSummary[] | undefined): boolean {
  return startableWorkflows(list).some((w) => w.assignedStart)
}

/**
 * 카드(그룹)를 보일지 — 실행이 있거나(끝난 실행 포함), 실행이 없으면 「워크플로우 시작」 단추를 그릴 수 있을 때만(WP-2912).
 * canStart 는 호출부가 고칠 수 있는 열린 이슈인가(canEdit && !closed)를 넘긴다 — 실행이 없는데 단추도 안 보이면 빈 머리글만 남기 때문이다.
 * 이슈 상세 레일이 그룹 머리를 그리기 전에 같은 조회(캐시 공유)로 묻는다. 조회 중에는 숨겨 깜빡임 없이 예전 모습을 지킨다.
 * 조회가 실패(5xx 등)해 view.data 가 없으면 숨긴다 — 실행이 없는 프로젝트와 같게 조용히 숨기는 것이 의도다(화면을 깨지 않는다).
 */
export function useIssueWorkflowCardVisible(issueId: number | undefined, projectId: number | undefined, canStart: boolean): boolean {
  const view = useIssueWorkflow(issueId)
  const list = useProjectWorkflows(projectId)
  if (!view.data) return false
  return view.data.runId != null || (canStart && manualStartWorkflows(list.data).length > 0)
}
