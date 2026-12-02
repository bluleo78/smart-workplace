// 사람 차례 행(WP-2265) — agent_work 없이 workflowTurn 만 있는 이슈를 AI 위임 작업 표·모바일 카드가 「답변 필요」로 그린다.
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, test } from 'vitest'

import { createIssue } from '../../../../e2e/factories/issue.factory'
import { displayState, humanTurnNote, humanTurnOnly, stateLinkPath } from '../../../lib/agentWork'
import type { IssueResponse, WorkflowTurnView } from '../../../types/issue'
import { AiTasksMobileList } from './AiTasksMobileList'
import { AiTasksTable } from './AiTasksTable'

const person = { id: 3, username: 'kim', name: '김사람', kind: 'HUMAN' as const }

function turn(over: Partial<WorkflowTurnView> = {}): WorkflowTurnView {
  return {
    nodeKey: 'review',
    nodeName: '검토',
    assignees: [person],
    enteredAt: new Date(Date.now() - 3 * 3600_000).toISOString(),
    asking: false,
    ...over,
  }
}

function turnIssue(over: Partial<WorkflowTurnView> = {}): IssueResponse {
  return createIssue({ id: 501, number: 9, projectKey: 'WP', assignees: [], agentWork: undefined, workflowTurn: turn(over) })
}

describe('사람 차례 순수 함수', () => {
  test('agentWork 없고 workflowTurn 있으면 답변 필요', () => {
    expect(displayState(turnIssue())).toBe('INPUT_REQUIRED')
    expect(displayState(createIssue({ assignees: [], workflowTurn: null }))).not.toBe('INPUT_REQUIRED')
  })
  test('humanTurnOnly·노트 문구', () => {
    expect(humanTurnOnly(turnIssue())?.nodeKey).toBe('review')
    expect(humanTurnNote(turn())).toBe('검토 — 결과 고르기')
  })
  test('링크 — asking=false 는 이슈 상세, true 는 이슈 챗', () => {
    const a = turnIssue()
    expect(stateLinkPath(a, 'INPUT_REQUIRED')).toBe('/projects/WP/issues/9')
    const b = turnIssue({ asking: true })
    expect(stateLinkPath(b, 'INPUT_REQUIRED')).toContain('/projects/WP/issues/9?')
    expect(stateLinkPath(a, 'WORKING')).toBeUndefined()
  })
})

describe('사람 차례 행 렌더', () => {
  test('데스크톱 표 — 배지·최근 보고·담당자·비어 있는 칸·마지막 보고', () => {
    const it = turnIssue()
    render(
      <MemoryRouter>
        <AiTasksTable items={[it]} />
      </MemoryRouter>,
    )
    expect(screen.getByTestId('ai-row-501-state')).toHaveTextContent('답변 필요')
    expect(screen.getByTestId('ai-row-501-state').closest('a')).toHaveAttribute('href', '/projects/WP/issues/9')
    expect(screen.getByTestId('ai-row-501-note')).toHaveTextContent('검토 — 결과 고르기')
    expect(screen.getByTestId('ai-row-501-assignee')).toHaveAttribute('title', '김사람')
    expect(screen.queryByTestId('ai-row-501-progress')).toBeNull()
    expect(screen.queryByTestId('ai-row-501-tool')).toBeNull()
    expect(screen.getByTestId('ai-row-501-last')).toHaveTextContent('3시간 전')
  })

  test('질문 대기(asking)는 배지가 이슈 챗 링크', () => {
    render(
      <MemoryRouter>
        <AiTasksTable items={[turnIssue({ asking: true })]} />
      </MemoryRouter>,
    )
    expect(screen.getByTestId('ai-row-501-state').closest('a')?.getAttribute('href')).toContain('/projects/WP/issues/9?')
  })

  test('노드 담당이 비면 담당자 칸은 이슈의 AI 담당으로 떨어지지 않고 비운다', () => {
    const agent = { id: 9, username: 'bot', name: '봇', kind: 'AGENT' as const }
    const it = createIssue({ id: 502, number: 10, projectKey: 'WP', assignees: [agent], agentWork: undefined, workflowTurn: turn({ assignees: [] }) })
    render(
      <MemoryRouter>
        <AiTasksTable items={[it]} />
      </MemoryRouter>,
    )
    expect(screen.queryByTestId('ai-row-502-assignee')).toBeNull()
  })

  test('모바일 — 사람 차례만 있는 에픽 머리에도 최근 보고·시각이 보인다', () => {
    const head = createIssue({
      id: 600, number: 1, projectKey: 'WP', assignees: [], agentWork: undefined,
      workflowTurn: turn(), aiGroup: { epicNumber: 1, size: 2, epicChildCount: 1, epicChildDoneCount: 0 },
    })
    const child = createIssue({ id: 601, number: 2, projectKey: 'WP', aiGroup: { epicNumber: 1, size: 2, epicChildCount: 1, epicChildDoneCount: 0 },
      agentWork: [{ id: 1, state: 'WORKING', worker: { id: 9, username: 'bot', name: '봇', kind: 'AGENT' }, updatedAt: new Date().toISOString() } as never] })
    render(
      <MemoryRouter>
        <AiTasksMobileList items={[head, child]} />
      </MemoryRouter>,
    )
    expect(screen.getByTestId('ai-epic-1-meta')).toHaveTextContent('검토 — 결과 고르기')
    expect(screen.getByTestId('ai-epic-1-meta')).toHaveTextContent('3시간 전')
  })

  test('모바일 카드', () => {
    render(
      <MemoryRouter>
        <AiTasksMobileList items={[turnIssue()]} />
      </MemoryRouter>,
    )
    expect(screen.getByTestId('ai-row-501-state')).toHaveTextContent('답변 필요')
    expect(screen.getByTestId('ai-row-501-note')).toHaveTextContent('검토 — 결과 고르기')
    expect(screen.getByTestId('ai-row-501-last')).toHaveTextContent('3시간 전')
  })
})
