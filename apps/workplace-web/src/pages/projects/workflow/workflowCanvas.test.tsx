// 읽기 전용 워크플로우 캔버스(WP-2237) — 편집 도구 없이 그래프를 그리고, 실행 한 건을 노드 칠·지나간 선·질문 표식으로 칠한다.
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseDocument } from 'yaml'

import { formatDurationMs } from '@/lib/formatters'
import type { WorkflowNodeRun, WorkflowRunDetail } from '@/lib/workflowRuns'
import type { WorkflowModel } from '@/lib/workflows'
import { renderWithProviders } from '@/test/renderWithProviders'

import { WorkflowCanvas } from './WorkflowCanvas'
import { INITIAL_FIT_VIEW_OPTIONS, INITIAL_MAX_ZOOM, INITIAL_MIN_ZOOM } from './workflowFit'

// 첫 그리기 옵션(fitViewOptions)을 잡고 시야 이동(setViewport)을 기록한다 — jsdom 은 노드를 재지 않아 useNodesInitialized 도 강제로 준다(WP-2282)
const spy = vi.hoisted(() => ({
  props: null as null | { fitViewOptions?: unknown; minZoom?: number; maxZoom?: number },
  setViewport: [] as { x: number; y: number; zoom: number }[],
  nodesInitialized: null as null | boolean,
}))
vi.mock('@xyflow/react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@xyflow/react')>()
  const { useMemo } = await import('react')
  return {
    ...actual,
    useNodesInitialized: (...args: Parameters<typeof actual.useNodesInitialized>) => {
      const real = actual.useNodesInitialized(...args)
      return spy.nodesInitialized ?? real
    },
    ReactFlow: (props: React.ComponentProps<typeof actual.ReactFlow>) => {
      spy.props = props as never
      return <actual.ReactFlow {...props} />
    },
    useReactFlow: () => {
      const flow = actual.useReactFlow()
      return useMemo(() => ({
        ...flow,
        setViewport: (v: { x: number; y: number; zoom: number }, o?: { duration?: number }) => {
          spy.setViewport.push(v)
          return flow.setViewport(v, o)
        },
      }), [flow])
    },
  }
})

// WP-2810 — 같은 YAML 로 캔버스를 다시 마운트해도 문서를 다시 파싱하지 않는지 세려고 원본을 그대로 부르는 spy 로 감싼다
vi.mock('yaml', async (importOriginal) => {
  const actual = await importOriginal<typeof import('yaml')>()
  return { ...actual, parseDocument: vi.fn(actual.parseDocument) }
})

beforeEach(() => {
  spy.props = null
  spy.setViewport = []
  spy.nodesInitialized = null
})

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
  // WP-2810 — 실행 행을 누를 때마다 key=runId 로 캔버스가 다시 마운트되지만 같은 게시본 YAML 은 한 번만 파싱한다
  it('remountWithSameYaml_parsesOnlyOnce', () => {
    const yaml = `${YAML}# remount-cache-case\n`
    vi.mocked(parseDocument).mockClear()
    const first = renderCanvas({ yaml })
    first.unmount()
    renderCanvas({ yaml })
    expect(screen.getByText('분류')).toBeInTheDocument()
    expect(parseDocument).toHaveBeenCalledTimes(1)
  })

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

  // WP-2523 — 키보드 포커스를 받는 건 React Flow 가 감싼 .react-flow__node 래퍼라 래퍼에 focus-visible 아웃라인 class 가 있어야 포커스가 보인다.
  // React Flow 의 @layer xyflow 가 outline:none 을 주므로 important(!) 변형이어야 이긴다.
  it('nodes_keyboardFocusRing_classOnEveryNodeWrapper', () => {
    renderCanvas({ yaml: YAML })
    const wrappers = document.querySelectorAll<HTMLElement>('.react-flow__node')
    expect(wrappers.length).toBeGreaterThan(0)
    // 실제 표시는 jsdom 이 못 재므로 E2E(workflowGraph_keyboardFocusNode_…)가 본다
    for (const w of wrappers) expect(w).toHaveClass('focus-visible:outline-2!', 'focus-visible:outline-ring!')
  })

  // WP-2282 — 첫 그리기 옵션은 0.8~1.2, 노드를 잰 뒤 시야를 만지기 전이면 한 번 다시 맞추고, 「맞춤」 단추는 전체 범위(0.2~2)로 맞춘다
  it('fit_initialThenButton_usesModeRange', async () => {
    const { rerender } = renderWithProviders(<div style={{ width: 1000, height: 600 }}><WorkflowCanvas yaml={YAML} /></div>)
    expect(spy.props?.fitViewOptions).toBe(INITIAL_FIT_VIEW_OPTIONS)
    expect(spy.props?.minZoom).toBe(0.2)
    expect(spy.props?.maxZoom).toBe(2)
    // 세로가 낮은 캔버스 — 전체 범위로 맞추면 0.8 밑으로 줄어야 그래프가 다 들어온다
    screen.getByTestId('workflow-canvas').getBoundingClientRect = () => ({ left: 0, top: 0, right: 1000, bottom: 300, width: 1000, height: 300, x: 0, y: 0, toJSON: () => ({}) })
    spy.nodesInitialized = true
    rerender(<div style={{ width: 1000, height: 600 }}><WorkflowCanvas yaml={YAML} /></div>)
    const lastZoom = () => spy.setViewport[spy.setViewport.length - 1].zoom
    expect(spy.setViewport).toHaveLength(1)
    expect(lastZoom()).toBeGreaterThanOrEqual(INITIAL_MIN_ZOOM)
    expect(lastZoom()).toBeLessThanOrEqual(INITIAL_MAX_ZOOM)
    fireEvent.click(screen.getByRole('button', { name: '맞춤' }))
    // WP-3290 — 누른 상태를 먼저 그리고 다음 프레임 뒤에 맞춘다
    expect(spy.setViewport).toHaveLength(1)
    await waitFor(() => expect(spy.setViewport).toHaveLength(2))
    expect(lastZoom()).toBeLessThan(INITIAL_MIN_ZOOM)
    expect(lastZoom()).toBeGreaterThanOrEqual(0.2)
  })

  // WP-2282 — 노드를 잰 순간 캔버스 크기가 0 이면 처음 다시 맞춤을 소진하지 않고, 크기가 생긴 뒤 다시 시도한다
  it('fit_nodesInitialized_zeroRect_retriesLater', () => {
    const ui = (yaml: string) => <div style={{ width: 1000, height: 600 }}><WorkflowCanvas yaml={yaml} /></div>
    const { rerender } = renderWithProviders(ui(YAML))
    const canvas = screen.getByTestId('workflow-canvas')
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) })
    spy.nodesInitialized = true
    rerender(ui(YAML))
    expect(spy.setViewport).toHaveLength(0)
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, right: 1000, bottom: 300, width: 1000, height: 300, x: 0, y: 0, toJSON: () => ({}) })
    rerender(ui(YAML + '\n# 갱신\n'))
    expect(spy.setViewport).toHaveLength(1)
  })

  // WP-2282 리뷰 — 크기 변화(숨은 칸이 보이게 됨)로 이미 맞췄으면 노드를 다 잰 뒤·노드 갱신 때 처음 맞춤을 다시 하지 않는다
  it('fit_resizeRefit_consumesInitialRefit', () => {
    const observers: { cb: ResizeObserverCallback; ro: ResizeObserver }[] = []
    const Original = globalThis.ResizeObserver
    globalThis.ResizeObserver = class {
      cb: ResizeObserverCallback
      constructor(cb: ResizeObserverCallback) { this.cb = cb; observers.push({ cb, ro: this as unknown as ResizeObserver }) }
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver
    try {
      const ui = (yaml: string) => <div style={{ width: 1000, height: 600 }}><WorkflowCanvas yaml={yaml} /></div>
      const { rerender } = renderWithProviders(ui(YAML))
      screen.getByTestId('workflow-canvas').getBoundingClientRect = () => ({ left: 0, top: 0, right: 1000, bottom: 300, width: 1000, height: 300, x: 0, y: 0, toJSON: () => ({}) })
      // 캔버스 관찰자가 여럿 걸려 있을 수 있어(효과 다시 실행) 맞춘 횟수 자체가 아니라 그 뒤로 늘지 않는지를 본다
      act(() => { for (const o of observers) o.cb([], o.ro) })
      const fitted = spy.setViewport.length
      expect(fitted).toBeGreaterThanOrEqual(1)
      spy.nodesInitialized = true
      rerender(ui(YAML + '\n# 갱신\n'))
      expect(spy.setViewport).toHaveLength(fitted)
    } finally {
      globalThis.ResizeObserver = Original
    }
  })

  it('fit_nodesInitialized_afterUserMove_doesNotRefit', () => {
    const { rerender } = renderWithProviders(<div style={{ width: 1000, height: 600 }}><WorkflowCanvas yaml={YAML} /></div>)
    screen.getByTestId('workflow-canvas').getBoundingClientRect = () => ({ left: 0, top: 0, right: 1000, bottom: 300, width: 1000, height: 300, x: 0, y: 0, toJSON: () => ({}) })
    act(() => { (spy.props as unknown as { onMoveStart: (e: unknown) => void }).onMoveStart(new MouseEvent('wheel')) })
    spy.nodesInitialized = true
    rerender(<div style={{ width: 1000, height: 600 }}><WorkflowCanvas yaml={YAML} /></div>)
    expect(spy.setViewport).toHaveLength(0)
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

  // WP-2286 리뷰 후속: 늘어나는 경과는 그 노드 글자만 스스로 갱신한다 — 접힌 질문 노드면 주인 노드 글자가(주인 머문 시간 + 질문 경과) 센다.
  it('run_liveQuestionNode_collapsedOwnerLabelTicks', async () => {
    const at = new Date('2026-11-20T03:00:00Z').getTime()
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      vi.setSystemTime(at)
      const run = detail('develop_ask', [
        visit(1, 'start', 'COMPLETED'), visit(2, 'triage', 'COMPLETED'), visit(3, 'develop', 'COMPLETED'), visit(4, 'develop_ask', 'ACTIVE'),
      ])
      renderCanvas({ yaml: YAML, run: { detail: run, durations: { develop: 60_000, develop_ask: 5_000 }, at, liveNode: 'develop_ask' } })
      expect(flowNode('develop')).toHaveTextContent(formatDurationMs(65_000))
      await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
      expect(flowNode('develop')).toHaveTextContent(formatDurationMs(66_000))
    } finally {
      vi.useRealTimers()
    }
  })

  it('syntaxError_showsAlert', () => {
    renderCanvas({ yaml: 'nodes: [' })
    expect(screen.getByRole('alert')).toHaveTextContent('YAML 에 문법 오류가 있어 그래프로 볼 수 없습니다.')
  })
})
