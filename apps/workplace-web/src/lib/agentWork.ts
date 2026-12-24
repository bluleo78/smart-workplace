// AI 작업 진행(WP-377) 순수 로직 — 라벨·정렬·대표 작업·진행률 계산. 컴포넌트는 이 모듈만 호출한다(vitest 로 검증 가능).
import { ISSUE_CHAT_QUERY } from '@/lib/issueChatParam'

import type { AgentWorkState, AgentWorkView, IssueResponse, WorkflowSuspendedView, WorkflowTurnView } from '../types/issue'
import { localParts, parseUtcDate, sameDay, WEEKDAY_KO } from './formatters'
import { ownLookup } from './ownLookup'
import { isOfflineCause, isUnassignedCause, OFFLINE_LABEL, suspendReasonText, UNASSIGNED_LABEL } from './suspendReason'

/** 사용자 관점 라벨 — "내가 할 일"이 드러나게(답변 필요·검토 필요), 메일의 "회신 필요"와 같은 어휘. */
export const AGENT_STATE_LABEL: Record<AgentWorkState | 'NOT_STARTED', string> = {
  INPUT_REQUIRED: '답변 필요',
  AUTH_REQUIRED: '인증 필요',
  REVIEW: '검토 필요',
  BLOCKED: '차단됨',
  WORKING: '작업 중',
  PAUSED: '일시 중지',
  // 다른 사람·AI 의 차례를 기다리는 작업(WP-1024 — PR 리뷰·수정, 다른 AI 의 답 등, 무엇인지는 note). 사람이 할 일이 아니라 흐린 윤곽.
  // 「답변 필요」(사람이 결정)와 섞이지 않게 「답」을 넣지 않는다.
  WAITING: '대기 중',
  // 양보 후 예정 시각 뒤 이어서 하는 작업(WP-450) — 사람이 할 일이 없어 톤은 흐린 윤곽(일시 중지와 같음).
  SCHEDULED: '다음 회차 대기',
  // 넘겨받았으나 아직 손대지 않은 작업(WP-2423) — 「시작 전」은 작업 행 없는 NOT_STARTED 전용, 「대기」는 WAITING·SCHEDULED 와 겹쳐 쓰지 않는다.
  // 데이터 값 SUBMITTED 는 그대로 두고 문구만 「작업 예정」(WP-2711) — 워크플로우가 넘긴 경로(예: 개발 → PR 리뷰·머지)는 note 로 「최근 보고」에 보인다.
  SUBMITTED: '작업 예정',
  NOT_STARTED: '시작 전',
  // 종료 상태 — AI 위임 작업 「완료」 보기의 행 배지(WP-396). 반려 = 작업자가 맡기를 거절.
  COMPLETED: '완료',
  FAILED: '실패',
  CANCELED: '취소',
  REJECTED: '반려',
}

/**
 * 목록·상세 배지가 그리는 상태(WP-2362) — AI 작업 상태 + 시작 전 + 조치 필요.
 * 조치 필요는 agent_work 의 상태가 아니라(AgentWorkState·AGENT_STATE_LABEL 에 넣지 않는다) 멈춘 워크플로우 실행에서 오는 표시라 따로 둔다.
 */
export type AgentDisplayState = AgentWorkState | 'NOT_STARTED' | 'ACTION_REQUIRED'

/** 조치 필요 배지·칩 글자 — 멈춘 워크플로우 실행(UNRESPONSIVE·BLOCKED·FAILED·VISIT_LIMIT)을 사람이 풀어야 한다는 뜻. */
export const ACTION_REQUIRED_LABEL = '조치 필요'

/**
 * 조치 필요 제목 — 「<노드 이름> — 조치 필요」. 이슈 상세 배너·실행 상세 배너·목록 최근 보고가 같은 글을 쓴다.
 * 오프라인 2시간으로 멈춘 것(cause OFFLINE, WP-3035)은 「<노드 이름> — 조치 필요 — 담당 AI 오프라인」 — 알림 문구와 같은 말이 제목에도 보이게 한다.
 */
export function actionRequiredTitle(nodeName: string, cause?: string | null): string {
  const base = `${nodeName} — ${ACTION_REQUIRED_LABEL}`
  if (isUnassignedCause(cause)) return `${base} — ${UNASSIGNED_LABEL}` // WP-3243: 담당 없음
  return isOfflineCause(cause) ? `${base} — ${OFFLINE_LABEL}` : base
}

/** 종료 상태 — 서버 AgentWorkState.TERMINAL 과 같은 넷. AI 위임 작업 「완료」 칩이 이 묶음으로 요청한다(WP-396). */
export const TERMINAL_AGENT_STATES: AgentWorkState[] = ['COMPLETED', 'FAILED', 'CANCELED', 'REJECTED']

/** 배지 톤 — action/info 는 AI 판단신호 배지, 나머지는 일반 Badge variant(muted = 흐린 윤곽). */
export type AgentStateTone = 'action' | 'info' | 'warning' | 'success' | 'destructive' | 'muted'

/**
 * 상태별 배지 톤 — 사람이 할 일(답변·인증·검토)은 action, 작업 중은 info, 차단됨은 경고.
 * 종료 결과는 실제 결과가 구분되게: 완료 성공·실패 위험, 취소·반려는 중립(일시 중지·작업 예정·시작 전과 같은 흐린 윤곽).
 */
export function agentStateTone(state: AgentWorkState | 'NOT_STARTED'): AgentStateTone {
  switch (state) {
    case 'INPUT_REQUIRED':
    case 'AUTH_REQUIRED':
    case 'REVIEW':
      return 'action'
    case 'WORKING':
      return 'info'
    case 'BLOCKED':
      return 'warning'
    case 'COMPLETED':
      return 'success'
    case 'FAILED':
      return 'destructive'
    default:
      return 'muted'
  }
}

/** 2시간 넘게 보고가 없을 때(stale) 툴팁. */
export const STALE_TOOLTIP = '2시간 넘게 보고가 없습니다'

/** 담당 AI 가 오프라인인데 끊긴 시각을 모를 때(WP-3006) 툴팁 — 서버가 시각을 못 구했다는 뜻이라 「하루 넘게」로 말한다. */
export const OFFLINE_NO_SINCE_TOOLTIP = '담당 AI 오프라인 — 하루 넘게 연결 없음'

/** 담당 AI 오프라인 툴팁(WP-3006) — rel 은 끊긴 시각의 상대 표기(예: 「3시간 전」), 시각을 모르면 null. */
export function workerOfflineTooltip(rel: string | null): string {
  return rel ? `담당 AI 오프라인 — ${rel}부터 연결 끊김` : OFFLINE_NO_SINCE_TOOLTIP
}

/** 작업 예정인데 시작 보고가 없을 때(unreported, WP-3006) 툴팁 — rel 은 넘겨받은 시각(행 updatedAt)의 상대 표기. */
export function unreportedTooltip(rel: string): string {
  return `넘겨받고 ${rel} 이후 시작 보고 없음`
}

/** 마지막 보고 칸이 무엇을 보일지(WP-3006). none = 보일 것이 없음(작업 예정이 아직 정상 범위). */
export type LastReportKind = 'offline' | 'unreported' | 'stale' | 'normal' | 'none'

/**
 * 마지막 보고 칸의 갈래를 정한다 — 우선순위는 오프라인 > (작업 예정 미시작 | 무소식) > 보통.
 * 종료 행(endedAt)은 오프라인·미시작을 보지 않고 지금대로 종료 시각을 보인다. 작업 예정은 unreported 가 아니면 none
 * (updatedAt 이 행 생성 시각일 뿐이라 「마지막 보고」가 아니다). 호출부는 none 일 때 「—」를 그릴 수 있도록 이 함수로 먼저 묻는다.
 */
export function lastReportKind(
  w: Pick<AgentWorkView, 'state' | 'stale' | 'endedAt' | 'unreported' | 'workerOffline'>,
): LastReportKind {
  if (!w.endedAt && w.workerOffline) return 'offline'
  if (w.state === 'SUBMITTED') return !w.endedAt && w.unreported ? 'unreported' : 'none'
  return w.stale ? 'stale' : 'normal'
}

/** 다음 회차 예정 시각이 2시간 넘게 지났는데 시작하지 않았을 때(overdue) 툴팁. */
export const OVERDUE_TOOLTIP = '예정 시각이 2시간 넘게 지났습니다'

/** 다음 회차 시작 예정 라벨(WP-450). kind: none=시각 없음/해석 불가, due=이미 지남, at=아직 남음(text 가 「… 이후」). absolute 는 기기(브라우저 로컬) 「YYYY-MM-DD HH:mm」(시각이 있을 때). */
export type NextRunLabel = { kind: 'none' | 'due' | 'at'; text: string; absolute: string | null }

/**
 * SCHEDULED 작업이 언제 이어지는지 사람 말로. 날짜 경계는 기기(브라우저 로컬) 기준(WP-2709 — 원칙 WP-2574), 시각은 24시간제 zero-pad.
 * 「이후」는 정확한 시작이 아니라 그 시각부터 가능하다는 뜻.
 * - 없음 → 「다른 작업 뒤 이어서」 · 이미 지남 → 「곧 시작」
 * - 오늘 → 「오늘 15:00 이후」 · 내일 → 「내일 09:00 이후」 · 올해 → 「10/21(수) 09:00 이후」 · 다른 해 → 「2027/1/5(화) 09:00 이후」
 */
export function nextRunLabel(nextRunAt: string | null | undefined, now: Date = new Date()): NextRunLabel {
  const none: NextRunLabel = { kind: 'none', text: '다른 작업 뒤 이어서', absolute: null }
  if (!nextRunAt) return none
  const at = parseUtcDate(nextRunAt)
  if (Number.isNaN(at.getTime())) return none
  const t = localParts(at)
  const pad = (n: number) => String(n).padStart(2, '0')
  const clock = `${pad(t.h)}:${pad(t.min)}`
  const absolute = `${t.y}-${pad(t.m)}-${pad(t.d)} ${clock}`
  if (at.getTime() <= now.getTime()) return { kind: 'due', text: '곧 시작', absolute }
  const n = localParts(now)
  if (sameDay(t, n)) return { kind: 'at', text: `오늘 ${clock} 이후`, absolute }
  // 내일 판정은 24시간을 더하지 않고 로컬 자정 산술로 한다 — 기기 시간대에는 DST 가 있어 24시간 뒤가 같은 시각이 아니고, 달력상 다음 날과 어긋날 수 있다.
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
  if (sameDay(t, localParts(tomorrow))) {
    return { kind: 'at', text: `내일 ${clock} 이후`, absolute }
  }
  const year = t.y === n.y ? '' : `${t.y}/`
  // at 은 기기 날짜로 이미 파싱됐으므로 getDay() 가 그 날의 요일이다(WEEKDAY_KO 한 글자).
  return { kind: 'at', text: `${year}${t.m}/${t.d}(${WEEKDAY_KO[at.getDay()]}) ${clock} 이후`, absolute }
}

/** 다음 회차 대기인데 예정 시각이 2시간 넘게 지났는가(WP-3422) — 서버의 overdue 는 이 상태에서만 뜻이 있다. */
export function isNextRunOverdue(w: Pick<AgentWorkView, 'state' | 'overdue'>): boolean {
  return w.state === 'SCHEDULED' && !!w.overdue
}

/** 「다음 회차 대기」 배지 툴팁(WP-3422) — 예정 라벨 뒤에 정확한 시각을 괄호로. 시각이 없으면 라벨(「다른 작업 뒤 이어서」)만.
 *  예정이 2시간 넘게 지난 행은 경고 아이콘과 어긋나지 않게 「곧 시작」 없이 시각만 보인다. */
export function nextRunTooltip(w: Pick<AgentWorkView, 'state' | 'nextRunAt' | 'overdue'>, now: Date = new Date()): string {
  const { text, absolute } = nextRunLabel(w.nextRunAt, now)
  if (!absolute) return text
  return isNextRunOverdue(w) ? `예정 ${absolute}` : `${text} (예정 ${absolute})`
}

const TOOL_LABEL: Record<string, string> = { 'claude-code': 'Claude Code', cursor: 'Cursor' }

/** 도구 식별자의 표시 이름 — 모르는 도구(프로토타입 키 포함, WP-416)는 원문 그대로. */
export function agentToolLabel(tool: string): string {
  return ownLookup(TOOL_LABEL, tool) ?? tool
}

/** 이슈 상세 + 챗 드로워가 열린 채 진입하는 딥링크(`?chat=1`, useIssueChatDrawerParam 과 같은 규칙) — notifTarget 의 이슈 챗 알림과 같은 경로 조합. */
export function issueChatPath(projectKey: string, issueNumber: number): string {
  return `/projects/${projectKey}/issues/${issueNumber}?${ISSUE_CHAT_QUERY}`
}

/** 이슈의 대표 작업 — 서버가 보고가 살아 있는 것(stale=false) → 상태 순위 → 최근 보고 순으로 내려주므로 첫 `!stale` 건(WP-2689).
 *  보고가 끊긴 기록뿐이면 첫 건. 없으면 null. */
export function primaryWork(list?: AgentWorkView[]): AgentWorkView | null {
  return list?.find((w) => !w.stale) ?? list?.[0] ?? null
}

/** 배지에 무소식 표시를 달지 — 배지 상태가 대표 작업 기록에서 온 경우(조치 필요·작업 없는 사람 차례·시작 전이 아닐 때)만 그 작업의 stale. */
export function displayStale(issue: Pick<IssueResponse, 'agentWork' | 'workflowSuspended'>): boolean {
  if (issue.workflowSuspended) return false
  return primaryWork(issue.agentWork)?.stale ?? false
}

/** AI 구성원(AGENT)이 이슈 채팅에서 답을 기다리는 작업인지 — 이슈 상세 AI 진행 칸의 「답변 필요」 채팅 링크·질문 전체 표시 대상(WP-1079).
 *  사람의 답변 필요는 터미널에서 답하므로 제외. */
export function isAgentQuestion(w: Pick<AgentWorkView, 'state' | 'worker'>): boolean {
  return w.state === 'INPUT_REQUIRED' && w.worker.kind === 'AGENT'
}

/** 질문 글 판정 재료(WP-391) — 그 AI 가 답변을 기다리는지(isAgentQuestion 과 같은 판정)와 작업의 마지막 갱신 시각(epoch ms). */
export interface AgentQuestionWork {
  waiting: boolean
  updatedAt: number
}

/** AI 구성원(AGENT) 사용자 id → 질문 판정 재료. 사람 작업은 빼고, 이슈·작업자당 진행 중 작업은 하나라 id 가 겹치지 않는다. 질문 글의 「답변됨」 계산에 쓴다. */
export function agentQuestionWorks(list?: AgentWorkView[]): Map<number, AgentQuestionWork> {
  return new Map(
    (list ?? [])
      .filter((w) => w.worker.kind === 'AGENT')
      .map((w) => [w.worker.id, { waiting: isAgentQuestion(w), updatedAt: Date.parse(w.updatedAt) }]),
  )
}

/** 진행률 — 막대와 글자가 같은 근거(단계 우선, 없으면 progress)로 나온다. 단계가 있으면 막대도 글자도 단계 환산, progress 만 있으면 퍼센트, 둘 다 없으면 null. */
export function progressView(
  w: Pick<AgentWorkView, 'progress' | 'stepsDone' | 'stepsTotal'>,
): { pct: number; text: string } | null {
  if (w.stepsTotal) {
    const done = w.stepsDone ?? 0
    return { pct: Math.round((done / w.stepsTotal) * 100), text: `${done}/${w.stepsTotal}` }
  }
  if (w.progress == null) return null
  return { pct: w.progress, text: `${w.progress}%` }
}

/**
 * 사람 차례만 있는 행인지(WP-2265) — AI 작업(agent_work)은 없고 워크플로우 실행이 사람 노드에서 결과 선택을 기다리는 이슈.
 * 이 행은 AI 진행 칸을 「답변 필요」로 채우고 최근 보고·담당자·마지막 보고를 workflowTurn 으로 그린다.
 */
export function humanTurnOnly(issue: Pick<IssueResponse, 'agentWork' | 'workflowTurn'>): WorkflowTurnView | null {
  return primaryWork(issue.agentWork) ? null : (issue.workflowTurn ?? null)
}

/** 사람 차례 행의 최근 보고 글 — 「<노드 이름> — 결과 고르기」. */
export function humanTurnNote(turn: Pick<WorkflowTurnView, 'nodeName'>): string {
  return `${turn.nodeName} — 결과 고르기`
}

/**
 * 「답변 필요」 배지·행이 가리킬 링크 — 사람 차례는 질문 대기(asking)면 이슈 챗, 아니면 이슈 상세(결과를 거기서 고른다).
 * AI 질문(INPUT_REQUIRED)은 기존처럼 이슈 챗. 그 밖의 상태는 링크 없음.
 */
export function stateLinkPath(
  issue: Pick<IssueResponse, 'projectKey' | 'number' | 'agentWork' | 'workflowTurn'>,
  state: AgentDisplayState | null,
): string | undefined {
  // 조치 필요(WP-2362) — 멈춘 실행은 이슈 상세의 워크플로우 배너에서 조치한다(챗이 아니다).
  if (state === 'ACTION_REQUIRED') return `/projects/${issue.projectKey}/issues/${issue.number}`
  if (state !== 'INPUT_REQUIRED') return undefined
  const turn = humanTurnOnly(issue)
  if (turn && !turn.asking) return `/projects/${issue.projectKey}/issues/${issue.number}`
  return issueChatPath(issue.projectKey, issue.number)
}

/**
 * 조치 필요 행의 최근 보고 글(WP-2362) — 멈춘 까닭(suspendReasonText: UNRESPONSIVE 면 「담당 AI 반응 없음 — …」)이 있으면 그것,
 * 까닭 메시지가 없으면 「<노드 이름> — 조치 필요」. 사람 차례 노트(humanTurnNote)와 같은 자리에 들어간다.
 */
export function actionRequiredNote(s: Pick<WorkflowSuspendedView, 'nodeName' | 'suspendReason'>): string {
  return suspendReasonText(s.suspendReason) ?? actionRequiredTitle(s.nodeName, s.suspendReason?.cause)
}

/**
 * AI 위임 작업 행의 최근 보고 글·마지막 보고 시각 — 우선순위: 멈춘 실행(조치 필요) > 사람 차례만 있는 행 > 대표 AI 작업의 note.
 * 데스크톱 표·모바일 행·묶음 머리가 같은 규칙을 쓰도록 한 곳에 둔다. 마지막 보고 시각은 AI 작업이면 없고(호출부가 AgentLastReport 로 그린다) 멈춤·사람 차례일 때만 있다.
 */
export function reportLine(
  issue: Pick<IssueResponse, 'agentWork' | 'workflowTurn' | 'workflowSuspended'>,
): { note?: string; lastAt?: string } {
  const stuck = issue.workflowSuspended
  if (stuck) return { note: actionRequiredNote(stuck), lastAt: stuck.suspendedAt }
  const turn = humanTurnOnly(issue)
  if (turn) return { note: humanTurnNote(turn), lastAt: turn.enteredAt }
  return { note: primaryWork(issue.agentWork)?.note ?? undefined }
}

/** 목록·상세에 보일 AI 진행 상태 — 멈춘 워크플로우 실행이 있으면 조치 필요(WP-2362, AI 작업·사람 차례보다 먼저), 대표 작업 상태, 작업이 없고 사람 차례면 답변 필요(WP-2265), 작업이 없고 AI 담당 + TODO 면 시작 전, 그 외 null(배지 없음). */
export function displayState(
  // workflowSuspended 는 /me/ai-tasks 항목에만 실린다 — 다른 목록·상세의 이슈에는 없어 판정이 그대로다.
  issue: Pick<IssueResponse, 'assignees' | 'status' | 'agentWork' | 'workflowTurn' | 'workflowSuspended'>,
): AgentDisplayState | null {
  if (issue.workflowSuspended) return 'ACTION_REQUIRED'
  const p = primaryWork(issue.agentWork)
  if (p) return p.state
  if (issue.workflowTurn) return 'INPUT_REQUIRED'
  if (issue.status === 'TODO' && issue.assignees.some((a) => a.kind === 'AGENT')) return 'NOT_STARTED'
  return null
}
