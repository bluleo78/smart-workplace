// 하위 이슈 줄 오른쪽 배지 판정(WP-2825).
// 상태는 줄 앞 상태 아이콘이 맡으므로 오른쪽에는 AI 가 지금 하는 일(작업 중·답변 필요 등)만 보인다.
import { type AgentDisplayState, displayState } from '@/lib/agentWork'

import { isClosedStatus } from '../../../lib/issueGrouping'

/**
 * 하위 줄에 보일 AI 진행 상태 — 보일 것이 없으면 null.
 * 규칙: 끝난 이슈(완료·취소)는 null, displayState 가 NOT_STARTED(시작 전)·null 이면 null, 그 외엔 displayState(AI 진행 상태).
 * 입력 타입은 displayState 가 읽는 필드(workflowTurn·workflowSuspended 포함) 전부를 받도록 그 시그니처를 따른다.
 */
export function childRowAiState(
  issue: Parameters<typeof displayState>[0],
): Exclude<AgentDisplayState, 'NOT_STARTED'> | null {
  if (isClosedStatus(issue.status)) return null
  const s = displayState(issue)
  return s === null || s === 'NOT_STARTED' ? null : s
}
