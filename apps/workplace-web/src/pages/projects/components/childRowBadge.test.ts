// childRowAiState — 하위 이슈 줄 오른쪽에 AI 진행 배지를 보일지(WP-2825).
import { describe, expect, it } from 'vitest'

import { agentWorker, createAgentWork } from '../../../../e2e/factories/agentWork.factory'
import { createIssue } from '../../../../e2e/factories/issue.factory'
import { childRowAiState } from './childRowBadge'

describe('childRowAiState', () => {
  it('AI 작업이 진행 중이면 WORKING', () => {
    const issue = createIssue({ status: 'IN_PROGRESS', assignees: [agentWorker], agentWork: [createAgentWork({ state: 'WORKING' })] })
    expect(childRowAiState(issue)).toBe('WORKING')
  })
  it('답변 대기면 INPUT_REQUIRED', () => {
    const issue = createIssue({ status: 'IN_PROGRESS', assignees: [agentWorker], agentWork: [createAgentWork({ state: 'INPUT_REQUIRED' })] })
    expect(childRowAiState(issue)).toBe('INPUT_REQUIRED')
  })
  it.each(['TODO', 'IN_PROGRESS'] as const)('AI 담당 %s 이고 기록이 없으면 null(시작 전·예전 위임 배지 없음)', (status) => {
    expect(childRowAiState(createIssue({ status, assignees: [agentWorker], agentWork: [] }))).toBeNull()
  })
  it('사람 담당이면 null', () => {
    expect(childRowAiState(createIssue({ status: 'IN_PROGRESS', assignees: [], agentWork: [] }))).toBeNull()
  })
  it.each(['DONE', 'CANCELED'] as const)('끝난(%s) 이슈는 과거 WORKING 기록이 있어도 null', (status) => {
    const issue = createIssue({ status, assignees: [agentWorker], agentWork: [createAgentWork({ state: 'WORKING' })] })
    expect(childRowAiState(issue)).toBeNull()
  })
  it('열린 하위에 워크플로우 차례(workflowTurn)가 있고 기록이 없으면 displayState 대로 INPUT_REQUIRED', () => {
    const issue = createIssue({ status: 'IN_PROGRESS', assignees: [], agentWork: [], workflowTurn: { id: 1 } as never })
    expect(childRowAiState(issue)).toBe('INPUT_REQUIRED')
  })
  it('끝난 하위는 workflowTurn 이 있어도 null', () => {
    const issue = createIssue({ status: 'DONE', assignees: [], agentWork: [], workflowTurn: { id: 1 } as never })
    expect(childRowAiState(issue)).toBeNull()
  })
})
