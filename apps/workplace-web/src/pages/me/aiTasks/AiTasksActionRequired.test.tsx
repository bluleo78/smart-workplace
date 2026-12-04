// 조치 필요 행(WP-2362) — 멈춘 워크플로우 실행(workflowSuspended)이 있는 이슈를 AI 위임 작업 표·모바일 카드가 빨간 「조치 필요」로 그린다.
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, test } from 'vitest'

import { createAgentWork } from '../../../../e2e/factories/agentWork.factory'
import { createIssue } from '../../../../e2e/factories/issue.factory'
import { actionRequiredNote, displayState, humanTurnOnly, stateLinkPath } from '../../../lib/agentWork'
import type { IssueResponse, WorkflowSuspendedView } from '../../../types/issue'
import { AiTasksMobileList } from './AiTasksMobileList'
import { AiTasksTable } from './AiTasksTable'

const bot = { id: 9, username: 'bot', name: '봇', kind: 'AGENT' as const }

function suspended(over: Partial<WorkflowSuspendedView> = {}): WorkflowSuspendedView {
  return {
    nodeKey: 'build',
    nodeName: '구현',
    suspendReason: { rule: 'UNRESPONSIVE', message: '2시간째 보고가 없어요' },
    suspendedAt: new Date(Date.now() - 5 * 3600_000).toISOString(),
    ...over,
  }
}

/** AI 작업 없이 멈춘 실행만 있는 이슈. */
function stuckIssue(over: Partial<WorkflowSuspendedView> = {}): IssueResponse {
  return createIssue({ id: 701, number: 11, projectKey: 'WP', assignees: [bot], agentWork: undefined, workflowSuspended: suspended(over) })
}

/** 살아 있는 AI 작업(작업 중 3/5)이 있으면서 멈춘 실행도 있는 이슈. */
function stuckWithWork(): IssueResponse {
  return createIssue({
    id: 702, number: 12, projectKey: 'WP', assignees: [bot],
    agentWork: [createAgentWork({ worker: bot, state: 'WORKING', tool: 'claude-code', stepsDone: 3, stepsTotal: 5, note: '코드 작성 중', updatedAt: new Date().toISOString() })],
    workflowSuspended: suspended(),
  })
}

describe('조치 필요 순수 함수', () => {
  test('workflowSuspended 가 있으면 AI 작업·사람 차례보다 먼저 ACTION_REQUIRED', () => {
    expect(displayState(stuckIssue())).toBe('ACTION_REQUIRED')
    expect(displayState(stuckWithWork())).toBe('ACTION_REQUIRED')
    const both = createIssue({ assignees: [], agentWork: undefined, workflowSuspended: suspended(), workflowTurn: { nodeKey: 'r', nodeName: '검토', assignees: [], enteredAt: new Date().toISOString(), asking: false } })
    expect(displayState(both)).toBe('ACTION_REQUIRED')
    expect(displayState(createIssue({ assignees: [], workflowSuspended: undefined }))).not.toBe('ACTION_REQUIRED')
  })

  test('사람 차례 전용 판정(humanTurnOnly)은 그대로다', () => {
    expect(humanTurnOnly(stuckIssue())).toBeNull()
  })

  test('링크 — 조치 필요 배지는 이슈 상세', () => {
    expect(stateLinkPath(stuckIssue(), 'ACTION_REQUIRED')).toBe('/projects/WP/issues/11')
  })

  test('노트 — 까닭이 있으면 까닭, 없으면 「<노드 이름> — 조치 필요」', () => {
    expect(actionRequiredNote(suspended())).toBe('담당 AI 반응 없음 — 2시간째 보고가 없어요')
    expect(actionRequiredNote(suspended({ suspendReason: { rule: 'FAILED', message: '빌드가 실패했어요' } }))).toBe('빌드가 실패했어요')
    expect(actionRequiredNote(suspended({ suspendReason: null }))).toBe('구현 — 조치 필요')
    expect(actionRequiredNote(suspended({ suspendReason: { rule: 'BLOCKED', message: null } }))).toBe('구현 — 조치 필요')
  })
})

describe('조치 필요 행 렌더', () => {
  test('데스크톱 표 — 빨간 배지가 이슈 상세로 링크, 최근 보고에 까닭, 마지막 보고에 멈춘 시각', () => {
    render(
      <MemoryRouter>
        <AiTasksTable items={[stuckIssue()]} />
      </MemoryRouter>,
    )
    const badge = screen.getByTestId('ai-row-701-state')
    expect(badge).toHaveTextContent('조치 필요')
    expect(badge.closest('a')).toHaveAttribute('href', '/projects/WP/issues/11')
    // 빨간 톤(RUN_STATUS_TONE.SUSPENDED) — 시맨틱 destructive 토큰.
    expect(badge.className).toContain('text-destructive')
    expect(screen.getByTestId('ai-row-701-note')).toHaveTextContent('담당 AI 반응 없음 — 2시간째 보고가 없어요')
    expect(screen.getByTestId('ai-row-701-last')).toHaveTextContent('5시간 전')
  })

  test('살아 있는 AI 작업이 있어도 배지는 조치 필요, 진행률·에이전트 유형 칸은 AI 작업 그대로', () => {
    render(
      <MemoryRouter>
        <AiTasksTable items={[stuckWithWork()]} />
      </MemoryRouter>,
    )
    expect(screen.getByTestId('ai-row-702-state')).toHaveTextContent('조치 필요')
    expect(screen.getByTestId('ai-row-702-note')).toHaveTextContent('담당 AI 반응 없음 — 2시간째 보고가 없어요')
    expect(screen.getByTestId('ai-row-702-progress')).toHaveTextContent('3/5')
    expect(screen.getByTestId('ai-row-702-tool')).toHaveTextContent('Claude Code')
    expect(screen.getByTestId('ai-row-702-last')).toHaveTextContent('5시간 전')
  })

  // WP-2362 리뷰 후속 — 가족 머리 행이 더 늦은 가족 최근 보고를 가지면(서버가 그 시각으로 정렬) 멈춘 시각이 아니라 그 시각을 보인다.
  test('가족 머리 행의 마지막 보고는 가족 최근 시각과 맞춘다(표·모바일)', () => {
    const head = createIssue({
      id: 703, number: 13, projectKey: 'WP', assignees: [bot], agentWork: undefined, workflowSuspended: suspended(),
      aiGroup: { epicNumber: null, size: 2, epicChildCount: 0, epicChildDoneCount: 0, family: { headNumber: 13, lastReportAt: new Date(Date.now() - 1 * 3600_000).toISOString(), stale: false } },
    })
    render(
      <MemoryRouter>
        <AiTasksTable items={[head]} />
        <AiTasksMobileList items={[head]} />
      </MemoryRouter>,
    )
    const lasts = screen.getAllByTestId('ai-row-703-last')
    expect(lasts).toHaveLength(2)
    for (const l of lasts) expect(l).toHaveTextContent('1시간 전')
  })

  test('좁은 폭 합친 배지 — 살아 있는 AI 작업의 진행률(3/5)을 붙이지 않고 「조치 필요」만 보인다', () => {
    render(
      <MemoryRouter>
        <AiTasksTable items={[stuckWithWork()]} />
      </MemoryRouter>,
    )
    const compact = screen.getByTestId('ai-row-702-state-compact')
    expect(compact).toHaveTextContent(/^조치 필요$/)
    expect(compact).not.toHaveTextContent('3/5')
  })

  test('모바일 카드 — 배지 링크·까닭·멈춘 시각, AI 작업이 있으면 도구·진행률도 그대로', () => {
    render(
      <MemoryRouter>
        <AiTasksMobileList items={[stuckIssue(), stuckWithWork()]} />
      </MemoryRouter>,
    )
    expect(screen.getByTestId('ai-row-701-state')).toHaveTextContent('조치 필요')
    expect(screen.getByTestId('ai-row-701-state').closest('a')).toHaveAttribute('href', '/projects/WP/issues/11')
    expect(screen.getByTestId('ai-row-701-note')).toHaveTextContent('담당 AI 반응 없음 — 2시간째 보고가 없어요')
    expect(screen.getByTestId('ai-row-701-last')).toHaveTextContent('5시간 전')
    expect(screen.getByTestId('ai-row-702-state')).toHaveTextContent('조치 필요')
    expect(screen.getByTestId('ai-row-702-tool')).toHaveTextContent('Claude Code')
    expect(screen.getByTestId('ai-row-702-progress')).toHaveTextContent('3/5')
    expect(screen.getByTestId('ai-row-702-last')).toHaveTextContent('5시간 전')
  })
})
