// 읽기 전용 워크플로우 캔버스(WP-2237) — 편집 도구 없이 그래프를 그리고, 실행 한 건을 노드 칠·지나간 선·질문 표식으로 칠한다.
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import type { WorkflowNodeRun, WorkflowRunDetail } from '@/lib/workflowRuns'
import type { WorkflowModel } from '@/lib/workflows'
import { renderWithProviders } from '@/test/renderWithProviders'

import { WorkflowCanvas } from './WorkflowCanvas'

// jsdom 에는 ReactFlow 가 쓰는 DOMMatrixReadOnly 가 없다 — 편집기 테스트와 같은 최소 스텁(ResizeObserver 는 setup.ts 가 깐다)
beforeAll(() => {
  vi.stubGlobal('DOMMatrixReadOnly', class { m22 = 1 })
})

// 시작 → 분류 → 개발(질문 경로 develop_ask 를 가짐) → 끝
const YAML = `schema: genia/workflow@1
name: 개발 흐름
roles:
  lead: { name: 팀장 }
  dev: { name: 개발자 }
nodes:
  start: { type: start }
  triage:
    type: agent_task
    name: 분류
    role: lead
    outcomes:
      ready: { to: develop }
  develop:
    type: agent_task
    name: 개발
    role: dev
    outcomes:
      ask: { to: develop_ask, assignTo: lead, requireComment: true }
      done: { to: done }
  develop_ask:
    type: human_task
    name: 개발 질문 답변
    role: lead
    returnTo: develop
    outcomes:
      answered: { to: develop }
  done: { type: end }
start:
  - { when: { assigneeRole: lead }, to: triage }
`

/** 위 YAML 과 같은 모양의 서버 모델 — 칠하기·질문 표식 계산이 읽는다 */
const n = (key: string, type: string, extra: object = {}) => ({ key, type, use: [], requires: [], outputs: [], outcomes: [], conditions: [], ...extra })
const MODEL = {
  schema: 'genia/workflow@1', roles: [], shared: [], start: [], layout: [],
  nodes: [
    n('start', 'start', { defaultTo: 'triage' }),
    n('triage', 'agent_task', { name: '분류', outcomes: [{ key: 'ready', to: 'develop', requireComment: false }] }),
    n('develop', 'agent_task', { name: '개발', outcomes: [{ key: 'ask', to: 'develop_ask', requireComment: true }, { key: 'done', to: 'done', requireComment: false }] }),
    n('develop_ask', 'human_task', { name: '개발 질문 답변', returnTo: 'develop', outcomes: [{ key: 'answered', to: 'develop', requireComment: false }] }),
    n('done', 'end'),
  ],
} as WorkflowModel

const visit = (id: number, nodeKey: string, status: WorkflowNodeRun['status']): WorkflowNodeRun => ({
  id, nodeKey, nodeName: null, visitNo: 1, status, assignees: [], workflowAssigned: [], outcome: null, outcomeName: null, outputs: null,
  commentId: null, waitingReason: null, error: null, actor: null, enteredAt: '2026-11-20T00:00:00Z', leftAt: null, viaReturn: false,
})

/** 지금 노드가 currentNode 인 진행 중 실행 */
function detail(currentNode: string, nodeRuns: WorkflowNodeRun[]): WorkflowRunDetail {
  return {
    run: {
      runId: 7, workflowId: 42, versionNo: 2, issueId: 70, issueNumber: 70, issueKey: 'WP-70', title: '로그인 개선', status: 'WAITING', revision: 3,
      currentNode, startedBy: null, startedAt: '2026-11-20T00:00:00Z', endedAt: null, context: {},
    },
    nodeRuns, events: [], model: MODEL,
  }
}

const flowNode = (key: string) => document.querySelector<HTMLElement>(`.react-flow__node[data-id="${key}"]`)
const paintOf = (key: string) => flowNode(key)?.querySelector('[data-paint]')?.getAttribute('data-paint') ?? null

function renderCanvas(props: Parameters<typeof WorkflowCanvas>[0]) {
  return renderWithProviders(<div style={{ width: 1000, height: 600 }}><WorkflowCanvas {...props} /></div>)
}

describe('WorkflowCanvas', () => {
  it('withoutRun_drawsNodes_noPaint_onlyViewTools', () => {
    renderCanvas({ yaml: YAML })
    // 바깥은 배율 도구의 @3xl/editor 기준(@container/editor), 바로 안쪽은 범례의 @xl/canvas 기준(@container/canvas)
    const root = screen.getByTestId('workflow-canvas')
    expect(root).toHaveClass('@container/editor', 'relative', 'h-full', 'min-h-0', 'w-full')
    expect(root.firstElementChild).toHaveClass('@container/canvas', 'relative', 'h-full', 'min-h-0', 'w-full')
    expect(screen.getByText('분류')).toBeInTheDocument()
    expect(screen.getByText('개발')).toBeInTheDocument()
    expect(document.querySelector('[data-paint]')).toBeNull()
    expect(screen.queryByRole('button', { name: '+ 노드' })).toBeNull()
    expect(screen.queryByRole('button', { name: '자동 정렬' })).toBeNull()
    expect(screen.getByRole('button', { name: '질문 경로' })).toHaveAttribute('aria-pressed', 'false')
    for (const name of ['축소', '확대', '맞춤']) expect(screen.getByRole('button', { name })).toBeInTheDocument()
    // 미니맵은 없다
    expect(document.querySelector('.react-flow__minimap')).toBeNull()
  })

  it('run_paintsNodesAndTraversedEdges', async () => {
    const run = detail('develop', [visit(1, 'start', 'COMPLETED'), visit(2, 'triage', 'COMPLETED'), visit(3, 'develop', 'ACTIVE')])
    renderCanvas({ yaml: YAML, run: { detail: run, durations: { triage: 12300 } } })
    expect(paintOf('triage')).toBe('passed')
    expect(paintOf('develop')).toBe('current')
    expect(paintOf('done')).toBe('unvisited')
    expect(flowNode('done')!.querySelector('[data-paint]')).toHaveClass('opacity-50')
    expect(flowNode('develop')!.querySelector('[data-paint]')).toHaveClass('ring-2', 'ring-primary')
    expect(flowNode('triage')!.querySelector('[aria-label="지나온 노드"]')).not.toBeNull()
    // 걸린 시간은 담당 줄 오른쪽 흐린 작은 글자
    expect(screen.getByText('12.3초')).toHaveClass('text-xs', 'text-muted-foreground')
    // 실제로 지나간 선(시작→분류, 분류→개발)만 칠한다
    await waitFor(() => expect(document.querySelectorAll('[data-traversed="true"]')).toHaveLength(2))
    const traversedIds = [...document.querySelectorAll('[data-traversed="true"]')].map((g) => g.closest('.react-flow__edge')!.getAttribute('data-id'))
    expect(traversedIds.some((id) => id?.startsWith('start->triage'))).toBe(true)
    const path = document.querySelector('[data-traversed="true"] path.react-flow__edge-path')!.getAttribute('style') ?? ''
    expect(path).toContain('stroke: var(--success)')
    expect(path).toMatch(/stroke-width: 2(px)?;/)
  })

  it('run_failedNode_showsDestructiveBorderAndIcon', () => {
    const run = detail('develop', [visit(1, 'start', 'COMPLETED'), visit(2, 'triage', 'FAILED')])
    renderCanvas({ yaml: YAML, run: { detail: run, durations: {} } })
    const root = flowNode('triage')!.querySelector('[data-paint]')!
    expect(root).toHaveAttribute('data-paint', 'failed')
    expect(root).toHaveClass('border-destructive')
    expect(root.querySelector('[aria-label="실패한 노드"]')).not.toBeNull()
  })

  it('run_currentIsQuestionNode_collapsedPaintsHost_expandedPaintsQuestion', async () => {
    const run = detail('develop_ask', [
      visit(1, 'start', 'COMPLETED'), visit(2, 'triage', 'COMPLETED'), visit(3, 'develop', 'COMPLETED'), visit(4, 'develop_ask', 'ACTIVE'),
    ])
    renderCanvas({ yaml: YAML, run: { detail: run, durations: {} } })
    // 접힘 — 질문 노드는 숨고, 그 주인 노드가 지금이며 「사람 차례」 배지를 단다
    expect(flowNode('develop_ask')).toBeNull()
    expect(paintOf('develop')).toBe('current')
    expect(screen.getByText('사람 차례')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '질문 경로' }))
    await waitFor(() => expect(flowNode('develop_ask')).not.toBeNull())
    expect(screen.getByRole('button', { name: '질문 경로' })).toHaveAttribute('aria-pressed', 'true')
    expect(paintOf('develop_ask')).toBe('current')
    expect(paintOf('develop')).toBe('passed')
    expect(screen.queryByText('사람 차례')).toBeNull()
  })

  it('syntaxError_showsAlert', () => {
    renderCanvas({ yaml: 'nodes: [' })
    expect(screen.getByRole('alert')).toHaveTextContent('YAML 에 문법 오류가 있어 그래프로 볼 수 없습니다.')
  })
})
