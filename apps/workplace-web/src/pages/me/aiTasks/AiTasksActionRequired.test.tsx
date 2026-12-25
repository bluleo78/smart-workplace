// 조치 필요 행(WP-2362) — 멈춘 워크플로우 실행(workflowSuspended)이 있는 이슈를 AI 위임 작업 표·모바일 카드가 빨간 「조치 필요」로 그린다.
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, test, vi } from 'vitest'

import { createAgentWork } from '../../../../e2e/factories/agentWork.factory'
import { createIssue } from '../../../../e2e/factories/issue.factory'
import { actionRequiredNote, displayState, humanTurnOnly, stateLinkPath } from '../../../lib/agentWork'
import type { IssueResponse, WorkflowSuspendedView } from '../../../types/issue'
import { AiTasksMobileList } from './AiTasksMobileList'
import { AiTasksTable } from './AiTasksTable'

// 행이 그려진 횟수를 세려고 우선순위 막대의 호출 횟수를 센다 — 행마다 한 번 그려지는 자식이고, 원래 컴포넌트를 그대로 그린다(WP-2804).
const { priorityBarsRender } = vi.hoisted(() => ({ priorityBarsRender: vi.fn() }))
vi.mock('@/components/issues/IssuePriorityBars', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/issues/IssuePriorityBars')>()
  return {
    ...actual,
    IssuePriorityBars: (props: Parameters<typeof actual.IssuePriorityBars>[0]) => {
      priorityBarsRender(props.priority)
      return <actual.IssuePriorityBars {...props} />
    },
  }
})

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

describe('표 재렌더 절약(WP-2804)', () => {
  // 표의 일반 행 id 목록(화면 순서) — 행 안쪽 칸의 testid(ai-row-<id>-state 등)는 걸러낸다.
  function rowIds(): string[] {
    return screen.queryAllByTestId(/^ai-row-\d+$/).map((el) => el.getAttribute('data-testid')!.replace('ai-row-', ''))
  }
  function makeRows(startId: number, count: number): IssueResponse[] {
    return Array.from({ length: count }, (_, i) =>
      createIssue({ id: startId + i, number: startId + i, projectKey: 'WP', assignees: [bot], agentWork: undefined, workflowSuspended: suspended() }),
    )
  }
  function table(items: IssueResponse[], resetKey?: string) {
    return (
      <MemoryRouter>
        <AiTasksTable items={items} resetKey={resetKey} />
      </MemoryRouter>
    )
  }

  test('페이지가 이어 붙어도 기존 행은 다시 그려지지 않고 새 행만 그려진다', async () => {
    const base = makeRows(801, 3)
    const extra = makeRows(804, 1)[0]
    priorityBarsRender.mockClear()
    const { rerender } = render(table(base))
    expect(priorityBarsRender).toHaveBeenCalledTimes(3)
    // 같은 행 객체 + 새 행 1개를 담은 새 배열(무한 스크롤로 다음 페이지가 붙은 모양).
    rerender(table([...base, extra]))
    expect(await screen.findByTestId('ai-row-804')).toBeInTheDocument()
    // 3(처음) + 1(새 행) — 기존 3행을 다시 그렸다면 6 이상.
    expect(priorityBarsRender).toHaveBeenCalledTimes(4)
  })

  // 아래 세 테스트는 창 렌더링(WP-3574)이 꺼지는 크기에서 본다 — 프로젝트 머리 줄까지 100줄을 넘으면 화면 근처만 그려 붙은 행 수를 셀 수 없다.
  test('큰 목록은 앞 40행만 먼저 붙고 나머지가 서버 순서대로 이어 붙는다', async () => {
    const rows = makeRows(1000, 99)
    render(table(rows))
    // act 직후에는 INITIAL_ROWS(40)행까지만 — 한 번에 99행을 붙이면 commit 이 길어 INP 가 나빠진다.
    expect(rowIds()).toHaveLength(40)
    expect(await screen.findByTestId('ai-row-1098')).toBeInTheDocument()
    // 모두 붙은 뒤에도 서버 순서 그대로(앞에서부터).
    expect(rowIds()).toEqual(rows.map((r) => String(r.id)))
  })

  test('resetKey 가 바뀌면(조회 조건 전환·복귀) 같은 행이어도 다시 앞 40행부터 붙는다', async () => {
    const rows = makeRows(1000, 99)
    const { rerender } = render(table(rows, 'all'))
    expect(await screen.findByTestId('ai-row-1098')).toBeInTheDocument()
    rerender(table(rows, 'working'))
    expect(rowIds()).toEqual(rows.slice(0, 40).map((r) => String(r.id)))
    expect(await screen.findByTestId('ai-row-1098')).toBeInTheDocument()
    expect(rowIds()).toEqual(rows.map((r) => String(r.id)))
  })

  test('같은 resetKey 에서 목록이 줄고 늘고 첫 행이 바뀌고 쪽이 붙어도(백그라운드 재조회) 붙은 행은 접히지 않는다', async () => {
    const rows = makeRows(1000, 88)
    const { rerender } = render(table(rows, 'all'))
    expect(await screen.findByTestId('ai-row-1087')).toBeInTheDocument()
    // 단계마다 동기로 붙은 행 수가 목록 길이와 같다 — 40행으로 접히면 사용자의 스크롤 위치가 눌린다.
    const urgent = makeRows(3000, 1)
    const more = makeRows(1100, 10)
    const steps = [
      rows.slice(0, 87), // 작업 하나가 끝나 줄어듦
      rows, // 다시 늘어남
      [...urgent, ...rows], // 새 급한 행이 맨 앞에 생겨 첫 행이 바뀜
      [...urgent, ...rows, ...more], // 다음 쪽이 뒤에 붙음
    ]
    for (const list of steps) {
      rerender(table(list, 'all'))
      expect(rowIds()).toHaveLength(list.length)
    }
    expect(screen.getByTestId('ai-row-1109')).toBeInTheDocument()
  })
})
