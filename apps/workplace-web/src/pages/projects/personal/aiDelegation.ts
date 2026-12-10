// WP-2636 개인 체크리스트 「AI 위임」 상자의 순수 로직 — 위임 판정·정렬·상태별 건수.
import { ACTION_REQUIRED_LABEL, AGENT_STATE_LABEL, type AgentDisplayState,displayState, primaryWork } from '@/lib/agentWork'
import type { IssueResponse } from '@/types/issue'

/** 위임 판정에 필요한 필드 — 화면 목록 항목이면 충분하다. */
type DelegationSource = Pick<IssueResponse, 'assignees' | 'status' | 'agentWork'>

/**
 * 사람이 AI 에게 맡겨 둔(열린) 이슈인지 — AI(AGENT) 담당이거나 AI 작업(agentWork)이 붙어 있고, 종료(DONE·CANCELED)가 아닌 것.
 * 서버 aiDelegation 필터와 같은 뜻으로 클라이언트 목록에서도 상자와 나머지를 가른다.
 */
export function isAiDelegated(issue: DelegationSource): boolean {
  if (issue.status === 'DONE' || issue.status === 'CANCELED') return false
  return issue.assignees.some((a) => a.kind === 'AGENT') || (issue.agentWork?.length ?? 0) > 0
}

/** 사람이 할 일이 먼저 — 0 사람 차례, 1 진행 중, 2 대기·예약(그 밖). */
function rank(state: AgentDisplayState | null): number {
  switch (state) {
    case 'INPUT_REQUIRED':
    case 'AUTH_REQUIRED':
    case 'REVIEW':
    case 'ACTION_REQUIRED':
    case 'FAILED':
      return 0
    case 'WORKING':
    case 'BLOCKED':
      return 1
    default:
      return 2
  }
}

const isHuman = (state: AgentDisplayState | null) => rank(state) === 0

/** 위임 이슈 정렬 — 사람이 할 일 → 진행 중 → 대기·예약, 같은 순위면 대표 작업의 최근 보고(updatedAt)가 먼저. 원본은 바꾸지 않는다. */
export function sortAiDelegated(items: IssueResponse[]): IssueResponse[] {
  const at = (i: IssueResponse) => Date.parse(primaryWork(i.agentWork)?.updatedAt ?? '') || 0
  return [...items].sort((a, b) => rank(displayState(a)) - rank(displayState(b)) || at(b) - at(a))
}

function labelOf(state: AgentDisplayState | null): string {
  if (state === null) return AGENT_STATE_LABEL.NOT_STARTED
  return state === 'ACTION_REQUIRED' ? ACTION_REQUIRED_LABEL : AGENT_STATE_LABEL[state]
}

/** 상자 머리의 상태별 건수 배지 — 라벨별로 세어 정렬 순서(사람이 할 일 먼저)로 낸다. human = 사람이 할 일(강조 대상). */
export function aiDelegationStatusCounts(items: IssueResponse[]): { label: string; count: number; human: boolean }[] {
  const byLabel = new Map<string, { count: number; human: boolean; rank: number }>()
  for (const item of items) {
    const s = displayState(item)
    const label = labelOf(s)
    const cur = byLabel.get(label)
    if (cur) cur.count += 1
    else byLabel.set(label, { count: 1, human: isHuman(s), rank: rank(s) })
  }
  return [...byLabel].sort((a, b) => a[1].rank - b[1].rank).map(([label, v]) => ({ label, count: v.count, human: v.human }))
}
