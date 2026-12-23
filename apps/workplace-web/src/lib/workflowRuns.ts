// 워크플로우 실행 조회 — 응답 타입과 화면용 순수 함수(WP-1991). 서버 상태 훅은 hooks/queries/useWorkflowRuns.ts.
// 이슈 하나에 걸린 실행의 시작·이동·조치는 lib/workflow.ts, 정의 편집·게시는 lib/workflows.ts. 응답 모양은 서버 WorkflowRunPage·WorkflowRunDetail·MyWorkflowTurn 과 같다.
import { MENTION_TOKEN } from '@/components/mentions/chatMarkdown'

import { withRo } from './utils'
import {
  ACTIVE_RUN_STATUSES,
  isQuestionPathNode,
  limitWaitClock,
  limitWaitSubject,
  type LimitWaitView,
  type ReassignScope,
  type RunStatus,
  unresponsiveLabel,
  type WorkflowUser,
} from './workflow'
import { outcomeDisplayName } from './workflowNames'
import type { WorkflowModel } from './workflows'

/** 실행 목록 한 줄. */
export interface WorkflowRunItem {
  runId: number
  issueId: number
  issueKey: string
  title: string
  status: RunStatus
  currentNode: string
  currentNodeName: string | null
  assignees: WorkflowUser[]
  enteredAt: string
  startedAt: string
  versionNo: number
}

export interface WorkflowRunPage {
  items: WorkflowRunItem[]
  nextCursor: string | null
}

/** 노드 방문 한 건 — 이 노드를 떠난 실행의 최근 방문(WP-2179). GET /workflows/{id}/node-visits 한 줄. */
export interface WorkflowNodeVisit {
  runId: number
  issueId: number
  issueKey: string
  title: string
  /** 떠날 때 고른 결과 키 */
  outcome: string
  /** 결과 표시 이름 — 정의에 이름이 없으면 null */
  outcomeName: string | null
  enteredAt: string
  leftAt: string
}

/** 노드 방문 하나. */
export interface WorkflowNodeRun {
  id: number
  nodeKey: string
  nodeName: string | null
  visitNo: number
  status: 'ACTIVE' | 'BLOCKED' | 'COMPLETED' | 'FAILED' | 'CANCELED'
  assignees: WorkflowUser[]
  workflowAssigned: WorkflowUser[]
  outcome: string | null
  /** 서버가 풀어 준 결과 표시 이름(WP-2158) — outcome 이 null 이면 null, 이전 서버 응답에는 없다(그때는 outcomeDisplayName 으로 키·기본 이름) */
  outcomeName?: string | null
  outputs: unknown
  commentId: number | null
  waitingReason: string | null
  error: string | null
  actor: WorkflowUser | null
  enteredAt: string
  leftAt: string | null
  viaReturn: boolean
}

export interface WorkflowRunDetail {
  run: {
    runId: number
    workflowId: number
    versionNo: number
    issueId: number
    issueNumber: number
    issueKey: string
    title: string
    status: RunStatus
    revision: number
    currentNode: string
    startedBy: WorkflowUser | null
    startedAt: string
    endedAt: string | null
    context: Record<string, unknown>
    /** 지금 노드의 담당 바꾸기 범위(WP-2698) — 서버 이슈 view 의 currentNode.reassignScope 와 같은 판정. 바꿀 수 없으면 null, 옛 서버 응답엔 없음 */
    reassignScope?: ReassignScope | null
  }
  nodeRuns: WorkflowNodeRun[]
  events: WorkflowRunEvent[]
  model: WorkflowModel
}

/** 실행 이벤트 한 건(서버 EventItem) — payload 는 종류마다 모양이 다르다. NODE_UNRESPONSIVE 는 {node, nodeRunId, rule, message, …}. */
export interface WorkflowRunEvent {
  id: number
  type: string
  payload: Record<string, unknown> | null
  actor: WorkflowUser | null
  at: string
}

/** 담당 AI 반응 없음 이벤트의 설명 글 — payload.message 가 글이 아니면 null. */
export function unresponsiveMessage(e: WorkflowRunEvent): string | null {
  const m = e.payload?.['message']
  return typeof m === 'string' && m !== '' ? m : null
}

/** 담당 AI 반응 없음 이벤트의 세부 까닭(payload.rule — OFFLINE·SILENCE·PICKUP 등, WP-3035) — 글이 아니면 null. */
export function unresponsiveCause(e: WorkflowRunEvent): string | null {
  const r = e.payload?.['rule']
  return typeof r === 'string' && r !== '' ? r : null
}

/**
 * 지금 방문(nodeRunId)에 묶인 멈춤 이벤트(NODE_UNRESPONSIVE·NODE_BLOCKED·NODE_FAILED) 중 가장 최근 것이 반응 없음이면 그 이벤트를 돌려준다.
 * 서버 WorkflowRunViews.suspendReason 과 같은 규칙 — 자동 재개가 같은 방문을 다시 열어 뒤의 차단·실패가 앞의 반응 없음을 덮을 수 있다.
 * events 는 일어난 순서(오래된 것 먼저)다. 아니면 undefined.
 */
export function latestUnresponsiveForVisit(events: readonly WorkflowRunEvent[], visitId: number | string): WorkflowRunEvent | undefined {
  const newest = newestVisitEvent(events, ['NODE_UNRESPONSIVE', 'NODE_BLOCKED', 'NODE_FAILED'], visitId)
  return newest?.type === 'NODE_UNRESPONSIVE' ? newest : undefined
}

/** 이벤트 payload.agents 에서 이름(글)만 뽑는다 — 배열이 아니거나 이름이 글이 아닌 항목은 뺀다. */
function limitAgentNames(payload: Record<string, unknown> | null): string[] {
  const agents = payload?.['agents']
  if (!Array.isArray(agents)) return []
  return agents
    .map((a) => (a != null && typeof a === 'object' ? (a as Record<string, unknown>)['name'] : undefined))
    .filter((n): n is string => typeof n === 'string')
}

/** 방문(nodeRunId)에 묶인 events 중 types 에 드는 가장 최근 것 — 뒤에서부터 훑어 배열을 복사하지 않는다. 없으면 undefined. */
function newestVisitEvent(
  events: readonly WorkflowRunEvent[],
  types: readonly string[],
  visitId: number | string,
): WorkflowRunEvent | undefined {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]
    if (types.includes(e.type) && e.payload?.['nodeRunId'] === visitId) return e
  }
  return undefined
}

/**
 * 지금 방문(nodeRunId)에 묶인 한도 이벤트(NODE_LIMIT_WAIT·NODE_LIMIT_CLEARED) 중 가장 최근 것이 대기면 그 정보를 돌려준다(WP-2402).
 * latestUnresponsiveForVisit 와 같은 규칙 — 풀림 뒤 다시 걸린 대기가 새 값이다. events 는 일어난 순서(오래된 것 먼저). 아니면 null.
 * 임시 판정 — 실행 상세 API 에 currentNode.limitWait 가 없어 이벤트로 판정한다. 서버가 실어 주면 이 판정을 지운다(WP-2402).
 */
export function latestLimitWaitForVisit(events: readonly WorkflowRunEvent[], visitId: number | string): LimitWaitView | null {
  const newest = newestVisitEvent(events, ['NODE_LIMIT_WAIT', 'NODE_LIMIT_CLEARED'], visitId)
  if (newest?.type !== 'NODE_LIMIT_WAIT') return null
  const resetsAt = newest.payload?.['resetsAt']
  return { agentNames: limitAgentNames(newest.payload), resetsAt: typeof resetsAt === 'string' ? resetsAt : null }
}

/** 이동 기록에 섞는 이벤트 줄 — unresponsive(담당 AI 반응 없음) · resumed(자동 재개, WP-2347) · limitWait·limitCleared(사용 한도 대기·풀림, WP-2402) · migrated(게시 버전으로 옮김, WP-2491). */
export interface RunLogEvent {
  kind: 'unresponsive' | 'resumed' | 'limitWait' | 'limitCleared' | 'migrated'
  id: string
  at: string
  text: string
}

/**
 * 실행 이벤트를 이동 기록 줄로 바꾼다 — NODE_UNRESPONSIVE 는 「담당 AI 반응 없음 — 설명」(설명 없으면 뺌),
 * NODE_RESUMED(WP-2347, 반응 없음으로 멈춘 실행을 담당 AI 보고·이동이 푼 것)는 「자동 재개 — 사유」, 사람이 담당을 채워 푼 것(WP-3243)은 「재개 — 사유 · 누가」,
 * NODE_LIMIT_WAIT·NODE_LIMIT_CLEARED(WP-2402)는 「사용 한도 대기 — …」·「사용 한도 풀림 — …」. VERSION_MIGRATED(WP-2491)는 「버전 2 → 3으로 옮김 · 누가」. 그 밖의 종류는 뺀다.
 * 초기화 시각은 오늘이면 HH:mm, 다른 날이면 M월 d일 HH:mm 로 적는다. now 는 「오늘」을 고정하려는 테스트용.
 */
export function runLogEvents(events: readonly WorkflowRunEvent[], now: Date = new Date()): RunLogEvent[] {
  const lines: RunLogEvent[] = []
  for (const e of events) {
    if (e.type === 'NODE_UNRESPONSIVE') {
      const message = unresponsiveMessage(e)
      // WP-3035: payload.rule 이 OFFLINE 이면 말머리를 「담당 AI 오프라인」으로 — 멈춘 까닭 줄(suspendReasonText)과 같은 말.
      if (message != null) lines.push({ kind: 'unresponsive', id: `ev-${e.id}`, at: e.at, text: `${unresponsiveLabel(unresponsiveCause(e))} — ${message}` })
    } else if (e.type === 'NODE_RESUMED') {
      const reason = e.payload?.['reason']
      // 사유가 없으면 via(REPORT·MOVE)로 서버와 같은 기본 문구를 고른다 — 이동으로 풀린 것을 보고로 적지 않게.
      const via = e.payload?.['via']
      const fallback = via === 'MOVE' ? '담당 AI 이동으로 자동 재개' : '담당 AI 보고로 자동 재개'
      const text = typeof reason === 'string' && reason !== '' ? reason : fallback
      // WP-3243: 사람이 담당을 채워 푼 것(REASSIGN·ISSUE_ASSIGN)은 자동 재개가 아니다 — 말머리를 「재개」로 하고 누가 했는지 붙인다.
      const byPerson = via === 'REASSIGN' || via === 'ISSUE_ASSIGN'
      const who = byPerson && e.actor?.name ? ` · ${e.actor.name}` : ''
      lines.push({ kind: 'resumed', id: `ev-${e.id}`, at: e.at, text: `${byPerson ? '재개' : '자동 재개'} — ${text}${who}` })
    } else if (e.type === 'NODE_LIMIT_WAIT') {
      // 이름·초기화 시각은 알 때만 적는다 — 모르는 값 자리에 빈 글을 남기지 않게.
      const subject = limitWaitSubject(limitAgentNames(e.payload))
      const resetsAt = e.payload?.['resetsAt']
      const clock = limitWaitClock(typeof resetsAt === 'string' ? resetsAt : null, now)
      const text = clock == null ? subject : `${subject} · ${clock} 초기화 예정`
      lines.push({ kind: 'limitWait', id: `ev-${e.id}`, at: e.at, text })
    } else if (e.type === 'NODE_LIMIT_CLEARED') {
      const text = e.payload?.['via'] === 'alive' ? '사용 한도 풀림 — 담당이 일을 시작함' : '사용 한도 풀림 — 다시 깨움'
      lines.push({ kind: 'limitCleared', id: `ev-${e.id}`, at: e.at, text })
    } else if (e.type === 'VERSION_MIGRATED') {
      // 「버전 2 → 3으로 옮김 · 누가」 — 버전 번호가 숫자가 아니면 뜻을 알 수 없어 줄을 뺀다.
      const from = e.payload?.['fromVersionNo']
      const to = e.payload?.['toVersionNo']
      if (typeof from === 'number' && typeof to === 'number') {
        const who = e.actor?.name ? ` · ${e.actor.name}` : ''
        lines.push({ kind: 'migrated', id: `ev-${e.id}`, at: e.at, text: `버전 ${from} → ${withRo(to)} 옮김${who}` })
      }
    }
  }
  return lines
}

/** 내 작업 「내 차례」 한 줄. */
export interface MyWorkflowTurn {
  runId: number
  issueId: number
  issueNumber: number
  issueKey: string
  title: string
  projectId: number
  projectKey: string
  workflowId: number
  workflowName: string
  versionNo: number
  nodeKey: string
  nodeName: string | null
  enteredAt: string
  handedBy: WorkflowUser | null
  /** 지금 노드의 미답 질문의 첫 줄 */
  question: string | null
  /** 지금 노드가 질문 경로(returnTo 있음)인가 — 이면 이슈 챗에서 답한다(WP-2093) */
  asking: boolean
}

/** 실행 목록 필터 — 서버가 상태는 값 하나만 받는다. */
export interface RunFilters {
  status?: RunStatus | 'ACTIVE'
  node?: string
}

/** run-counts 응답(GET /workflows/{id}/run-counts) — 노드별 진행 중 수와 상태별 실행 수(WP-2157). */
export interface WorkflowRunCounts {
  counts: Record<string, number>
  byStatus: Record<RunStatus, number>
}

/** 내 차례 응답(GET /me/workflow-turns). */
export interface MyWorkflowTurnList {
  items: MyWorkflowTurn[]
}

export type NodePaint = 'passed' | 'failed' | 'current' | 'unvisited'

/** 실행이 아직 어딘가에서 기다리거나 도는 중인가(끝난 실행에는 「지금 노드」가 없다). */
export function isRunActive(status: RunStatus): boolean {
  return ACTIVE_RUN_STATUSES.includes(status)
}

/** run-counts·실행 상세를 다시 읽는 주기(ms) — 워크플로우 탭이 열려 있는 동안 돈다(WP-2238, WP-2286). */
export const WORKFLOW_RUN_REFETCH_MS = 30_000

/**
 * 실행 상세를 다시 읽을 주기 — 진행 중(RUNNING·WAITING·SUSPENDED)이면 30초, 끝났거나 아직 못 읽었으면 false(멈춤).
 * 다른 곳(AI·다른 사용자)이 실행을 진행시켜도 열어 둔 상세가 낡지 않게 하되, 끝난 실행은 더 변하지 않으므로 묻지 않는다(WP-2286).
 */
export function runDetailPollMs(detail: WorkflowRunDetail | undefined): number | false {
  return detail && isRunActive(detail.run.status) ? WORKFLOW_RUN_REFETCH_MS : false
}

/**
 * 머문 시간이 지금도 늘어나는 노드 — 진행 중이고 지금 노드에 열린(떠나지 않은) 방문이 있으면 그 노드 키, 아니면 null(WP-2286).
 * 열린 방문이 없으면(연쇄 한도로 멈춘 SUSPENDED — 닫힌 방문뿐) 머문 시간이 더 늘지 않는다. 화면은 이 노드의 경과 글자만 따로 갱신한다.
 */
export function liveNodeKey(detail: WorkflowRunDetail): string | null {
  if (!isRunActive(detail.run.status)) return null
  const { currentNode } = detail.run
  return detail.nodeRuns.some((v) => v.nodeKey === currentNode && v.leftAt == null) ? currentNode : null
}

/**
 * 경과 시간 표시를 갱신할 틱 간격(ms) — 1시간 미만은 초 단위가 보이므로 1초, 그 이상은 분 단위라 1분.
 * 값이 없거나 음수·NaN 이면 null(틱 없음)(WP-2286).
 */
export function elapsedTickMs(elapsedMs: number | undefined): number | null {
  if (elapsedMs === undefined || Number.isNaN(elapsedMs) || elapsedMs < 0) return null
  return elapsedMs < 3_600_000 ? 1_000 : 60_000
}

/** 그 노드의 마지막 방문(id 가 가장 큰)이 실패·차단으로 멈췄는지 — 멈춘(SUSPENDED) 실행의 지금 노드를 실패로 칠할지 가린다. */
function stoppedAt(nodeRuns: WorkflowRunDetail['nodeRuns'], nodeKey: string): boolean {
  let last: WorkflowRunDetail['nodeRuns'][number] | undefined
  for (const v of nodeRuns) if (v.nodeKey === nodeKey && (!last || v.id > last.id)) last = v
  return last?.status === 'FAILED' || last?.status === 'BLOCKED'
}

/**
 * 그래프 칠하기 — 정상 끝난(COMPLETED) 방문이 있는 노드는 passed, 실패(FAILED) 방문이 있고 지나온 적이 없으면 failed,
 * 실행이 활성이면 지금 노드는 current, 모델의 나머지는 unvisited. 실패 방문을 지나옴(체크)으로 칠하면 오해를 부른다.
 * 모델에 없는 노드(옛 버전 방문 등)는 키에서 뺀다.
 */
export function paintRun(detail: WorkflowRunDetail): Record<string, NodePaint> {
  const paint: Record<string, NodePaint> = {}
  for (const node of detail.model.nodes) paint[node.key] = 'unvisited'
  for (const visit of detail.nodeRuns) {
    if (!(visit.nodeKey in paint)) continue
    if (visit.status === 'COMPLETED') paint[visit.nodeKey] = 'passed'
    else if (visit.status === 'FAILED' && paint[visit.nodeKey] !== 'passed') paint[visit.nodeKey] = 'failed'
  }
  const current = detail.run.currentNode
  // 멈춘 실행(SUSPENDED)의 지금 노드는 그 방문이 실패·막힘(FAILED·BLOCKED)으로 멈춘 때만 실패로 칠한다 — 질문 단계에서
  // 막혀 멈췄을 때 곁 노드가 사람 차례(주황)로 보이지 않게 한다. 다른 까닭(상태 삭제·방문 상한 등)으로 멈춰 방문이 진행 중이면
  // 그 노드에서 실패한 것이 아니므로 「지금」 그대로 둔다(WP-2157 리뷰 후속).
  if (detail.run.status === 'SUSPENDED' && current in paint && stoppedAt(detail.nodeRuns, current)) paint[current] = 'failed'
  else if (isRunActive(detail.run.status) && current in paint) paint[current] = 'current'
  return paint
}

/** 그래프 선 하나의 식별자 — 편집기·실행 그래프가 같은 키로 선을 가리킨다. */
export function edgeKey(from: string, to: string): string {
  return `${from}->${to}`
}

/**
 * 실제로 지나간 선 — 방문을 id 순으로 늘어놓고 이웃한 (앞, 뒤) 쌍 중 그래프에 선이 있는 것의 edgeKey 모음.
 * 선이 없는 전이(예: 복구 이동)는 그릴 선이 없으므로 뺀다. 입력 순서와 무관하다.
 */
export function traversedEdges(
  nodeRuns: readonly Pick<WorkflowNodeRun, 'id' | 'nodeKey'>[],
  edges: readonly { from: string; to: string }[],
): Set<string> {
  const exists = new Set(edges.map((e) => edgeKey(e.from, e.to)))
  const visits = [...nodeRuns].sort((a, b) => a.id - b.id)
  const out = new Set<string>()
  for (let i = 1; i < visits.length; i++) {
    const key = edgeKey(visits[i - 1].nodeKey, visits[i].nodeKey)
    if (exists.has(key)) out.add(key)
  }
  return out
}

/** 질문 단계 표식 — passed: 질문을 거쳐 감, waiting: 지금 질문 답을 기다림. */
export type AskMark = 'passed' | 'waiting'

/**
 * 접힌 질문 노드 → 그 질문을 한 주인 노드 — 화면에서 숨는 질문 노드(hidden, 그래프 배치의 questionNodeKeys)마다 그 노드로 가는 ask 선의 출발.
 * 숨김 판정과 주인 찾기를 한 곳에 두어, 칠 옮기기·표식·머문 시간이 그래프가 실제로 숨긴 노드와 늘 같은 집합을 쓰게 한다(WP-2237 리뷰).
 */
export function questionOwners(
  hidden: ReadonlySet<string>,
  edges: readonly { from: string; to: string; kind?: string }[],
): Map<string, string> {
  const owners = new Map<string, string>()
  for (const e of edges) {
    if (e.kind === 'ask' && hidden.has(e.to) && !hidden.has(e.from) && !owners.has(e.to)) owners.set(e.to, e.from)
  }
  return owners
}

/**
 * 접힌 질문 노드를 주인 노드의 표식으로 모은다 — 질문 노드가 「지금」(paintRun 의 current)이면 waiting, 그 밖에 방문했으면 passed(waiting 우선).
 * 실패로 멈춘 질문 노드(paint failed)는 사람 차례가 아니므로 waiting 으로 보이지 않는다 — 실패는 collapsedRunPaint 가 주인에 옮긴다.
 */
export function runAskMarks(
  detail: WorkflowRunDetail,
  paint: Record<string, NodePaint>,
  owners: ReadonlyMap<string, string>,
): Record<string, AskMark> {
  const visited = new Set(detail.nodeRuns.map((v) => v.nodeKey))
  const marks: Record<string, AskMark> = {}
  for (const [q, owner] of owners) {
    if (paint[q] === 'current') marks[owner] = 'waiting'
    else if (visited.has(q) && marks[owner] !== 'waiting') marks[owner] = 'passed'
  }
  return marks
}

/**
 * 질문 단계를 접은 그래프용 칠하기 — 접힌 질문 노드의 「지금」·「실패」 칠을 주인 노드로 옮긴다(숨은 노드의 칠은 화면에 없으므로).
 * 실패가 지금보다 앞선다. 옮길 것이 없으면 같은 객체를, 있으면 새 객체를 돌려준다(원본은 바꾸지 않는다).
 */
export function collapsedRunPaint(
  paint: Record<string, NodePaint>,
  owners: ReadonlyMap<string, string>,
): Record<string, NodePaint> {
  let out = paint
  for (const [q, owner] of owners) {
    const p = paint[q]
    if (p !== 'current' && p !== 'failed') continue
    if (out[owner] === 'failed') continue
    if (out === paint) out = { ...paint }
    out[owner] = p
  }
  return out
}

/** 접힌 질문 노드의 머문 시간을 주인 노드에 더한다 — 숨은 질문 단계에서 기다린 시간이 화면에서 사라지지 않게 한다. */
export function collapsedDurations(
  durations: Record<string, number>,
  owners: ReadonlyMap<string, string>,
): Record<string, number> {
  const out = { ...durations }
  for (const [q, owner] of owners) {
    if (!(q in durations)) continue
    out[owner] = (out[owner] ?? 0) + durations[q]
    delete out[q]
  }
  return out
}

/** 노드별 머문 시간 합(ms) — 아직 머무는 방문은 now 까지. 같은 노드를 여러 번 방문하면 더한다. */
export function nodeDurationsMs(detail: WorkflowRunDetail, now: Date): Record<string, number> {
  const out: Record<string, number> = {}
  for (const v of detail.nodeRuns) {
    const end = v.leftAt != null ? new Date(v.leftAt).getTime() : now.getTime()
    out[v.nodeKey] = (out[v.nodeKey] ?? 0) + Math.max(0, end - new Date(v.enteredAt).getTime())
  }
  return out
}

export interface RunMoveRow {
  id: string
  from: string | null
  to: string
  actorName: string | null
  outcome: string | null
  at: string
  assigned: string[]
  /** 질문 단계로 들어간 줄의 질문 첫 줄(멘션은 이름으로) — 아니거나 원문이 없으면 null(WP-2157). */
  question: string | null
  /** 방문이 start 노드 하나뿐인 시작 줄 — 화면이 「워크플로우 시작」만 보인다(WP-2157). */
  soleStart: boolean
}

/** 질문 글 id·질문 단계 방문 id 를 싣는 복구 이벤트 종류(WP-3084·WP-3098) — 이 이벤트들만 복구 질문과 방문을 짝짓는다. */
const RECOVER_QUESTION_EVENTS: ReadonlySet<string> = new Set(['OVERRIDE_MOVED', 'ON_ERROR_MOVED', 'RETRIED'])

/**
 * 이동 기록 — 방문마다 한 줄(앞 노드 → 이 노드), 시간 역순.
 * 이동을 한 사람·결과는 앞 방문이 가진 값이고, 첫 줄(시작)은 시작한 사람이다. assigned 는 이 방문에서 워크플로우가 담당으로 넣은 사람.
 * WP-2157: 가장 이른 방문이 start 노드이고 다음 방문이 있으면 「시작 → 첫 노드」 두 줄 대신 한 줄(from null, to 첫 노드)로 합친다.
 * 질문 단계로 들어간 줄에는 run.context._qa 의 질문 첫 줄을 붙인다(일반 질문 방문은 항목 목록과 끝을 맞추고, 복구로 들어온 방문은 질문 글 id 로 짝지음).
 */
export function runMoveRows(detail: WorkflowRunDetail): RunMoveRow[] {
  const visits = [...detail.nodeRuns].sort((a, b) => a.id - b.id)
  const nodeByKey = new Map(detail.model.nodes.map((n) => [n.key, n]))
  const names = runUserNames(detail)
  const qa = detail.run.context['_qa']
  const entries = Array.isArray(qa) ? (qa as { answerNode?: string; question?: unknown; via?: unknown; questionMessageId?: unknown }[]) : []
  // WP-2157: 질문과 짝지을 수 있는 방문 = 앞 방문이 이 질문 단계의 returnTo 노드이고, 그 방문의 결과가 이 질문 단계로 가는 결과인 방문
  // (원래 노드에서 질문 결과로 들어온 방문 — 서버가 _qa 항목을 남기는 경우). 이 방문들은 같은 노드의 일반 항목과 끝을 맞춰 짝짓는다.
  // WP-3084·WP-3098: 관리자 복구(옮기기·오류 경로·다시 시도)로 질문 단계에 들어온 방문은 서버가 질문 글을 올리고 _qa 항목(via:'recover')과
  // 복구 이벤트(OVERRIDE_MOVED·ON_ERROR_MOVED·RETRIED)에 같은 questionMessageId 를 남긴다 — 끝 맞추기 대신 이 id 로 정확히 짝짓는다
  // (다른 노드 결과·옛 복구로 들어온 방문은 이벤트에 질문 글 id 가 없어 질문이 붙지 않고, 순서가 밀리지도 않는다).
  const askVisitsOfNode = new Map<string, number[]>()
  // 첫 방문은 앞 방문이 없어 질문으로 들어온 방문일 수 없다 — 1부터 본다.
  for (let i = 1; i < visits.length; i++) {
    const v = visits[i]
    const prev = visits[i - 1]
    const node = nodeByKey.get(v.nodeKey)
    if (!node || !isQuestionPathNode(node.type, node.returnTo, node.outcomes.map((o) => o.key))) continue
    const owner = nodeByKey.get(prev.nodeKey)
    const viaOutcome =
      prev.nodeKey === node.returnTo &&
      prev.outcome != null &&
      owner?.outcomes.some((o) => o.key === prev.outcome && o.to === v.nodeKey)
    if (!viaOutcome) continue
    const ids = askVisitsOfNode.get(v.nodeKey)
    if (ids) ids.push(v.id)
    else askVisitsOfNode.set(v.nodeKey, [v.id])
  }
  // 질문 항목을 답할 노드별로 한 번 묶어 둔다(방문마다 다시 거르지 않게). 복구 옮기기 항목은 질문 글 id 로 따로 찾는다.
  const entriesOfNode = new Map<string, { question?: unknown }[]>()
  const recoverEntryByMessage = new Map<number, { question?: unknown }>()
  for (const x of entries) {
    if (!x || x.answerNode === undefined) continue
    if (x.via === 'recover') {
      if (typeof x.questionMessageId === 'number') recoverEntryByMessage.set(x.questionMessageId, x)
      continue
    }
    const list = entriesOfNode.get(x.answerNode)
    if (list) list.push(x)
    else entriesOfNode.set(x.answerNode, [x])
  }
  // 복구 이벤트(옮기기·오류 경로·다시 시도) → 그 이벤트가 연 질문 단계 방문: 서버가 이벤트에 그 방문 id(questionNodeRunId)를 싣는다 — 시각으로 짝짓지 않아
  // 시각 정밀도가 다르거나 같은 질문 단계에 다시 들어와도 뒤 방문에 질문이 붙지 않는다(리뷰 후속).
  const recoverMessageOfVisit = new Map<number, number>()
  for (const e of detail.events ?? []) {
    const qid = e.payload?.['questionMessageId']
    const visitId = e.payload?.['questionNodeRunId']
    if (!RECOVER_QUESTION_EVENTS.has(e.type) || typeof qid !== 'number' || typeof visitId !== 'number') continue
    recoverMessageOfVisit.set(visitId, qid)
  }
  const questionOf = (v: WorkflowNodeRun): string | null => {
    let e: { question?: unknown } | undefined
    const qid = recoverMessageOfVisit.get(v.id)
    if (qid !== undefined) {
      e = recoverEntryByMessage.get(qid)
    } else {
      const ids = askVisitsOfNode.get(v.nodeKey)
      if (!ids || !ids.includes(v.id)) return null
      const mine = entriesOfNode.get(v.nodeKey) ?? []
      // 서버는 최근 QA_MAX 개만 남기므로 앞이 잘릴 수 있다 — 짝지을 방문 목록의 끝과 항목 목록의 끝을 맞춘다. 항목이 더 적으면 앞 방문은 null.
      e = mine[mine.length - (ids.length - ids.indexOf(v.id))]
    }
    if (!e || typeof e.question !== 'string') return null
    const line = questionFirstLine(e.question)
    return line == null ? null : mentionTokensAsNames(line, names)
  }
  const startedBy = detail.run.startedBy?.name ?? null
  // 방문마다 한 줄(앞 방문 → 이 방문). 첫 방문은 시작 줄(시작한 사람).
  const rows: RunMoveRow[] = visits.map((v, i) => {
    const prev = i > 0 ? visits[i - 1] : null
    return {
      id: String(v.id),
      from: prev ? (prev.nodeName ?? prev.nodeKey) : null,
      to: v.nodeName ?? v.nodeKey,
      actorName: prev ? (prev.actor?.name ?? null) : startedBy,
      // 옛 서버 응답(outcomeName 없음)이어도 빈칸이 아니라 키·기본 이름으로 보인다(WP-2158 리뷰 후속).
      outcome: prev?.outcome ? outcomeDisplayName(prev.outcome, prev.outcomeName) : null,
      at: v.enteredAt,
      assigned: v.workflowAssigned.map((u) => u.name),
      question: questionOf(v),
      soleStart: false,
    }
  })
  if (visits.length > 1 && nodeByKey.get(visits[0].nodeKey)?.type === 'start') {
    // 시작 줄을 다음 줄에 합친다 — 0번 줄을 빼고 1번 줄을 「시작 → 첫 노드」(시작자·첫 방문 시각)로 고친다.
    const [start, first] = rows
    rows.splice(0, 2, { ...first, from: null, actorName: start.actorName, outcome: null, at: start.at })
  } else if (visits.length === 1 && nodeByKey.get(visits[0].nodeKey)?.type === 'start') {
    // 방문이 start 하나뿐(다음 단계 전)이면 화면이 「→」 없이 시작만 보이게 표시한다.
    rows[0].soleStart = true
  }
  return rows.reverse()
}

/** 이동 기록에 섞이는 「담당 변경」 줄(WP-2242) — NODE_ASSIGNEES_CHANGED 이벤트 한 건. */
export interface ReassignRow {
  kind: 'reassign'
  id: string
  /** 바뀐 노드 이름(정의에 없으면 키) */
  nodeName: string
  /** 담당 id 와, 상세에 실려 이름을 아는 사람이면 이름(모르면 null — 화면이 프로젝트 구성원에서 보충한다) */
  previous: { id: number; name: string | null }[]
  next: { id: number; name: string | null }[]
  actorName: string | null
  /** 이벤트 payload.reason — ISSUE_ASSIGNEE_REMOVED(WP-2407)면 이슈 담당에서 뺀 AI 가 자동으로 빠진 것. 없으면 null */
  reason: string | null
  at: string
}

/**
 * 이동 기록 줄 + 담당 변경 줄을 시각 역순으로 합친다(WP-2242).
 * 왜: 담당 바꾸기는 노드를 옮기지 않아 방문 줄이 늘지 않는다 — 이벤트(NODE_ASSIGNEES_CHANGED)로만 남으므로 따로 줄을 만들어 끼운다.
 * 이벤트 payload 의 previous·assignees 는 사용자 id 라 상세에 실린 사람(runUserNames)으로 이름을 풀고, 모르는 id 는 name null 로 둔다.
 * 시각이 같으면 담당 변경 줄이 위(더 나중 일).
 */
export function runTimelineRows(detail: WorkflowRunDetail): (RunMoveRow | ReassignRow)[] {
  const moves = runMoveRows(detail)
  const names = runUserNames(detail)
  const nodeName = new Map(detail.model.nodes.map((n) => [n.key, n.name ?? n.key]))
  const toNames = (v: unknown) => (Array.isArray(v) ? v.map((id) => ({ id: Number(id), name: names.get(Number(id)) ?? null })) : [])
  const changes: ReassignRow[] = []
  for (const e of detail.events) {
    const ev = e as { id?: number; type?: string; payload?: { node?: string; previous?: unknown; assignees?: unknown; reason?: unknown } | null; actor?: WorkflowUser | null; at?: string }
    if (ev.type !== 'NODE_ASSIGNEES_CHANGED' || !ev.payload || !ev.at) continue
    changes.push({
      kind: 'reassign',
      id: `e${ev.id}`,
      nodeName: nodeName.get(ev.payload.node ?? '') ?? ev.payload.node ?? '',
      previous: toNames(ev.payload.previous),
      next: toNames(ev.payload.assignees),
      actorName: ev.actor?.name ?? null,
      reason: typeof ev.payload.reason === 'string' ? ev.payload.reason : null,
      at: ev.at,
    })
  }
  if (changes.length === 0) return moves
  const merged: (RunMoveRow | ReassignRow)[] = [...moves]
  for (const c of changes) {
    const i = merged.findIndex((m) => Date.parse(m.at) <= Date.parse(c.at))
    merged.splice(i === -1 ? merged.length : i, 0, c)
  }
  return merged
}

/**
 * 지금 노드에서 아직 답하지 않은 질문 — 서버 _qa 의 마지막 미답 항목(answerNode 가 그 노드). 없으면 null.
 * 뒤 질문에 밀려난 항목(superseded, WP-3084 리뷰 후속 C)은 대기 질문이 아니다 — 서버 질문 대기 판정과 같은 기준.
 */
export function pendingQuestion(context: Record<string, unknown>, nodeKey: string): string | null {
  const qa = context['_qa']
  if (!Array.isArray(qa)) return null
  for (let i = qa.length - 1; i >= 0; i--) {
    const e = qa[i] as { answerNode?: string; answer?: unknown; question?: unknown; superseded?: unknown }
    if (e && e.answerNode === nodeKey && e.answer == null && e.superseded !== true && typeof e.question === 'string') return e.question
  }
  return null
}

/**
 * 질문 글의 첫 줄(WP-2093) — 앞뒤 빈 줄·공백을 건너뛴 첫 줄을 trim, 비면 null. 서버 MyWorkflowTurn.question 과 같은 규칙.
 * 질문 원문(이슈 챗 질문)은 여러 줄·목록일 수 있어 한 줄 자리에는 첫 줄만 보인다.
 */
export function questionFirstLine(q: string | null): string | null {
  if (q == null) return null
  for (const line of q.split(/\r?\n|\r/)) {
    const t = line.trim()
    if (t !== '') return t
  }
  return null
}

/** 접힌 요약 줄이 이 글자 수를 넘으면 한 줄 자리에서 잘리므로 「자세히」를 둔다(WP-2344). */
const SUMMARY_FOLD_LENGTH = 80

/**
 * 머리·목록·인용 기호 하나 — 「> - 항목」 처럼 겹쳐 올 수 있어 남지 않을 때까지 되풀이해 걷는다(WP-2344 리뷰 후속).
 * 줄 끝이면 뒤 공백이 없어도 기호다(「#」·「-」 한 글자 줄). 번호 목록(「1. 」)은 여기 넣지 않는다 — 되풀이하면 「2026. 12. 04.」 날짜까지 걷는다.
 */
const SUMMARY_HEAD_MARK = /^(?:#+(?:\s+|$)|[-*+](?:\s+|$)|>\s*)/

/** 번호 목록 기호 — 한 번만 걷는다(위 기호를 다 걷은 뒤). */
const SUMMARY_NUMBER_MARK = /^\d+\.(?:\s+|$)/

/** 구분선뿐인 줄(「---」·「* * *」·「> ___」·「===」) — 요약할 글이 없어 다음 줄을 쓴다. */
const SUMMARY_RULE_LINE = /^(?:>\s*)*([-*_=])(?:\s*\1){2,}$/

/** 줄 앞의 머리·목록·인용 기호를 모두 걷고 번호 목록 기호는 한 번만 걷는다. */
function stripHeadMarks(s: string): string {
  let out = s.trim()
  let prev: string
  do {
    prev = out
    out = out.replace(SUMMARY_HEAD_MARK, '').trim()
  } while (out !== prev)
  return out.replace(SUMMARY_NUMBER_MARK, '').trim()
}

/**
 * 「볼 것」 접힌 한 줄 요약(WP-2344) — 의견에서 빈 줄 아닌 첫 줄을 마크다운 기호 없는 평문으로 돌려주고,
 * 펼칠 내용이 있으면 more 로 알린다(줄이 둘 이상 · 요약이 원문과 다름 · 첫 줄에 링크). 한 줄 자리에 긴 원문이 결정 줄을 묻지 않게 하되,
 * 한 줄짜리 의견의 마크다운(링크 등)도 펼쳐 볼 수 있게 한다.
 * 멘션 토큰(<@id>)은 그대로 두며, 이름으로 바꾸는 일은 호출부가 mentionTokensAsNames 로 한다.
 */
export function handoffSummaryLine(comment: string): { line: string; more: boolean } {
  const lines = comment.split(/\r?\n|\r/).filter((l) => l.trim() !== '')
  // 코드 펜스 줄(```ts)·구분선·기호뿐인 줄(「>」)은 요약 후보가 아니다 — 다음 줄을 요약으로 쓴다.
  // 기호를 걷은 글은 한 번만 만들어 후보 판정과 요약에 같이 쓴다.
  const first = lines
    .map((l) => ({ original: l.trim(), stripped: stripHeadMarks(l) }))
    .find(({ original, stripped }) => !original.startsWith('```') && !SUMMARY_RULE_LINE.test(original) && stripped !== '')
  // 요약할 줄이 없으면(펜스·구분선뿐) 빈 요약에 펼침을 열어 본문은 볼 수 있게 한다.
  if (!first) return { line: '', more: lines.length > 0 }
  const { original } = first
  const line = first.stripped
    // 짝을 이룬 강조·코드만 걷는다 — 단어 안의 _·*(my_file.ts)는 글자이므로 남긴다.
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/__(.+?)__/g, '$1')
    // 단어 경계는 한글까지 글자로 본다(\p{L}) — 「값_a_를」의 _ 를 강조로 오해해 지우지 않게.
    .replace(/(?<![\p{L}\p{N}_*])\*(?!\s)([^*]+?)(?<!\s)\*(?![\p{L}\p{N}_*])/gu, '$1')
    .replace(/(?<![\p{L}\p{N}_])_(?!\s)([^_]+?)(?<!\s)_(?![\p{L}\p{N}_])/gu, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .trim()
  // 펼칠 가치가 있으면 more — 줄이 더 있거나, 요약이 원문과 달라 마크다운 서식을 잃었거나, 링크가 있어 눌러 볼 수 있어야 할 때.
  // 첫 줄이 길면 화면이 한 줄로 자르므로 펼쳐 볼 수 있어야 한다(좁은 화면의 잘림은 화면이 재서 따로 연다 — WorkflowHandoffBox).
  const more = lines.length > 1 || line !== original || line.length > SUMMARY_FOLD_LENGTH || /https?:\/\/|\]\(/.test(original)
  return { line, more }
}

/**
 * 실행 상세에 실린 사람의 id → 이름(WP-2093) — 시작한 사람·방문 담당·워크플로우가 넣은 담당·행위자. 질문 글의 멘션 토큰을 이름으로 보이는 데 쓴다
 * (상세 응답에 따로 사람 목록이 없어 이미 실린 사람만 안다).
 */
export function runUserNames(detail: Pick<WorkflowRunDetail, 'run' | 'nodeRuns'>): Map<number, string> {
  const names = new Map<number, string>()
  const add = (u: WorkflowUser | null | undefined) => {
    if (u) names.set(u.id, u.name)
  }
  add(detail.run.startedBy)
  for (const v of detail.nodeRuns) {
    v.assignees.forEach(add)
    v.workflowAssigned.forEach(add)
    add(v.actor)
  }
  return names
}

/**
 * 글의 멘션 토큰(`<@id>`)을 `@이름` 으로 바꾼다(WP-2093) — 서버 MentionParser.replaceWithNames 와 같은 표기라 모르는 id 는 `@사용자`.
 * 질문 원문(_qa.question)은 챗 글 그대로라 토큰이 들어 있고, 한 줄 글자로 보이는 자리에서 숫자 토큰이 드러나지 않게 한다.
 */
export function mentionTokensAsNames(text: string, names: ReadonlyMap<number, string>): string {
  return text.replace(MENTION_TOKEN, (_, id: string) => `@${names.get(Number(id)) ?? '사용자'}`)
}

/** 실행 상세가 열렸을 때 스크린리더에 읽힐 문구(WP-2053) — 어느 이슈의 상세인지 알린다. */
export function runDetailOpenedText(issueKey: string): string {
  return `${issueKey} 실행 상세를 열었습니다`
}

/** 내 차례 상세가 열렸을 때 스크린리더에 읽힐 문구(WP-2053). */
export function turnDetailOpenedText(issueKey: string): string {
  return `${issueKey} 내 차례 상세를 열었습니다`
}
