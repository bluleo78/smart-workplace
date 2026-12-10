// WP-2636 개인 체크리스트 「AI 위임」 상자의 순수 로직 — 위임 판정·정렬·상태별 건수.
import { delegationState } from '@/components/ai/agentWork/AiDelegationBadge'
import { ACTION_REQUIRED_LABEL, AGENT_STATE_LABEL, type AgentDisplayState,displayState, primaryWork } from '@/lib/agentWork'
import type { IssueResponse } from '@/types/issue'

/** 위임 판정에 필요한 필드 — 화면 목록 항목이면 충분하다. */
type DelegationSource = Pick<IssueResponse, 'assignees' | 'status' | 'agentWork'>

/**
 * 사람이 AI 에게 맡겨 둔(열린) 이슈인지 — AI(AGENT) 담당이거나 AI 작업(agentWork)이 붙어 있고, 종료(DONE·CANCELED)가 아닌 것.
 * 서버 aiDelegation 필터와 같은 뜻으로 클라이언트 목록에서도 상자와 나머지를 가른다.
 *
 * 전제: 서버 조건은 「ended_at IS NULL 인 활성 작업」이고, 검색 응답의 agentWork 도 활성 작업만 싣는다.
 * 그래서 여기서 agentWork 길이만 보아도 서버 조건과 같아진다(종료된 작업이 응답에 실리게 되면 이 판정을 다시 봐야 한다).
 * 운영 코드에서는 쓰이지 않는다 — 서버 조건과 같은 기준을 테스트(목 서버의 상자·본 목록 분리, 단위 테스트)로 고정하는 기준 함수다.
 */
export function isAiDelegated(issue: DelegationSource): boolean {
  if (issue.status === 'DONE' || issue.status === 'CANCELED') return false
  return issue.assignees.some((a) => a.kind === 'AGENT') || (issue.agentWork?.length ?? 0) > 0
}

/** 사람이 할 일이 먼저 — 0 사람 차례, 1 진행 중, 2 대기·예약(그 밖). 검색 응답은 활성 작업만 싣는 터라 FAILED 는 오지 않지만, 전제가 깨져도 사람이 할 일이 묻히지 않게 방어용으로 0 에 둔다. */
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

/** 행 배지와 같은 문구 — delegationState 판정을 그대로 쓴다(작업 기록 없는 AI 담당은 「AI 위임」, 「시작 전」은 실제 NOT_STARTED 일 때만). */
const DELEGATED_LABEL = 'AI 위임'

function labelOf(state: AgentDisplayState | 'DELEGATED' | null): string {
  if (state === null || state === 'DELEGATED') return DELEGATED_LABEL
  return state === 'ACTION_REQUIRED' ? ACTION_REQUIRED_LABEL : AGENT_STATE_LABEL[state]
}

/** 상자 머리의 상태별 건수 배지 — 라벨별로 세어 정렬 순서(사람이 할 일 먼저)로 낸다. human = 사람이 할 일(강조 대상). */
export function aiDelegationStatusCounts(items: IssueResponse[]): { label: string; count: number; human: boolean }[] {
  const byLabel = new Map<string, { count: number; human: boolean; rank: number }>()
  for (const item of items) {
    // 행 배지(AiDelegationBadge)와 같은 판정 — 접힌 머리 배지와 행 배지가 같은 말을 하게 한다. 정렬 순위는 작업 기록 상태(displayState) 기준.
    const s = displayState(item)
    const label = labelOf(delegationState(item))
    const cur = byLabel.get(label)
    // 같은 라벨 버킷에 다른 상태가 섞여도 응답 순서와 무관하게 같은 결과 — 순위는 최소, 사람이 할 일은 OR 로 모은다.
    if (cur) {
      cur.count += 1
      cur.human = cur.human || isHuman(s)
      cur.rank = Math.min(cur.rank, rank(s))
    } else byLabel.set(label, { count: 1, human: isHuman(s), rank: rank(s) })
  }
  return [...byLabel].sort((a, b) => a[1].rank - b[1].rank || a[0].localeCompare(b[0])).map(([label, v]) => ({ label, count: v.count, human: v.human }))
}
