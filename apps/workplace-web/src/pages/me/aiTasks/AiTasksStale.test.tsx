// 무소식(WP-2689) — /me/ai-tasks 는 마지막 보고 칸(AgentLastReport)이 경고를 그리므로 상태 배지에는 무소식 표시를 달지 않는다(두 번 나오지 않게).
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, test } from 'vitest'

import { STALE_TOOLTIP } from '@/lib/agentWork'

import { createAgentWork, minutesAgo } from '../../../../e2e/factories/agentWork.factory'
import { createIssue } from '../../../../e2e/factories/issue.factory'
import { AiTasksMobileList } from './AiTasksMobileList'
import { AiTasksTable } from './AiTasksTable'

const bot = { id: 9, username: 'bot', name: '봇', kind: 'AGENT' as const }
const staleIssue = () =>
  createIssue({ id: 801, number: 21, projectKey: 'WP', assignees: [bot], agentWork: [createAgentWork({ worker: bot, state: 'WORKING', stale: true, updatedAt: minutesAgo(300) })] })

describe('stale 대표 작업 행', () => {
  test.each([
    ['데스크톱 표', <AiTasksTable key="t" items={[staleIssue()]} />],
    ['모바일 목록', <AiTasksMobileList key="m" items={[staleIssue()]} />],
  ])('%s — 배지에는 무소식 표시가 없고 마지막 보고 칸에 하나만 있다', (_n, ui) => {
    render(<MemoryRouter>{ui}</MemoryRouter>)
    expect(screen.queryByTestId('ai-row-801-state-stale')).toBeNull()
    expect(screen.queryByTestId('agent-stale-mark')).toBeNull()
    expect(screen.getAllByTitle(STALE_TOOLTIP)).toHaveLength(1)
    expect(screen.getByTestId('ai-row-801-last')).toHaveAttribute('title', STALE_TOOLTIP)
  })
})
