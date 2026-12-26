import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Editor } from '@tiptap/core'
import { type Connection, ConnectionMode, type Edge, getViewportForBounds, NodeChangeset } from '@xyflow/react'
import { http, HttpResponse } from 'msw'
import { useMemo, useState } from 'react'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { parse } from 'yaml'

import { afterNextPaint } from '@/lib/afterNextPaint'
import { TOGGLE_ON_CLASS, TOGGLE_ON_SOLID_CLASS } from '@/lib/selectionStyles'
import { flushAutoLayout } from '@/test/kits/projects/workflowAutoLayout'
import { server } from '@/test/msw/server'
import { renderWithProviders } from '@/test/renderWithProviders'

import { applyConnection } from './applyConnection'
import type { DrawerState, GraphProblems } from './drawerModel'
import { computeGraphLayout, drawnEdge, SHAPE_SIZE } from './graphLayout'
import { addAskPath, autoLayout, connectFromFlow, moveManyFromDrag, parseWorkflowGraph, placeNodes, REFUSE_NO_ROLE, REFUSE_SELF, type WorkflowGraph } from './graphYaml'
import { FIT_VIEW_OPTIONS, INITIAL_FIT_VIEW_OPTIONS, INITIAL_MAX_ZOOM, INITIAL_MIN_ZOOM, MAX_ZOOM, MIN_ZOOM } from './workflowFit'
import { WorkflowGraphEditor } from './WorkflowGraphEditor'
import { ASK_TIP, COMMON_RECOVERY_BADGE } from './WorkflowGraphShapes'

// 서랍의 「역할」 절이 담당 지정표를 읽는다(WP-2261) — 기본은 빈 지정표
beforeEach(() => server.use(http.get('/api/v1/workflows/42/assignments', () => HttpResponse.json({ roles: [], nodes: [], warnings: [] }))))

// 서랍의 「역할」 절이 프로젝트 구성원을 읽는다 — 네트워크 없이 고정 목록
vi.mock('@/hooks/queries/useProjectMembers', () => ({ useProjectMembers: () => ({ data: [] }) }))
// 시작 노드 서랍의 「트리거」·「시작 단계」 절이 읽는 유형·라벨·상태 목록(WP-2182) — 이 파일의 관심 밖이라 네트워크 없이 비운다
vi.mock('@/hooks/queries/useIssueTypes', () => ({ useIssueTypes: () => ({ data: [] }) }))
vi.mock('@/hooks/queries/useLabels', () => ({ useLabels: () => ({ data: [] }) }))
vi.mock('@/hooks/queries/useProjectStatuses', () => ({ useProjectStatusList: () => [] }))

const FIXTURE = `schema: genia/workflow@1
name: AI 개발 흐름
roles:
  lead: { name: 팀장 }
  planner: { name: 기획자 }
  owner: { name: 확인자 }

nodes:
  start: { type: start }

  # 분류 노드
  triage:
    type: agent_task
    name: 분류
    role: lead
    outcomes:
      ready: { to: dev, assignTo: developer }

  # 개발
  dev:
    type: agent_task
    name: 개발
    role: developer
    instructions: |
      개발한다
    outcomes:
      submitted: { to: plan_ok, assignTo: owner }

  plan_ok:
    type: human_task
    name: 기획 확정
    role: owner
    outcomes:
      approve: { to: dev, assignTo: developer }
      revise: { to: triage, assignTo: planner, requireComment: true }

  done: { type: end }

start:
  - { when: { assigneeRole: lead }, to: triage }
  - { when: { assigneeRole: developer }, to: dev }
`

// 값 지우기 알림(toast.info)을 확인하려고 sonner 를 가로챈다
const toastInfo = vi.hoisted(() => vi.fn())
vi.mock('sonner', async (importOriginal) => {
  const actual = await importOriginal<typeof import('sonner')>()
  return { ...actual, toast: Object.assign(actual.toast, { info: toastInfo }) }
})

// ReactFlow 속성(connectionMode·onConnect·edges)을 가로채려고 감싼다 — jsdom 에서는 끌어 잇기를 흉내 낼 수 없다(WP-2089).
const captured = vi.hoisted(() => ({
  props: null as null | { connectionMode?: unknown; onConnect?: (c: Connection) => void; edges?: Edge[]; onNodesChange?: (changes: NodeChangeset) => void; onConnectStart?: () => void },
}))
// 시야 이동(setViewport)을 기록하고, viewport 를 주면 getViewport 가 그 값을 돌려준다 — 노드 보이기 이동의 기준 시야를 보는 테스트용(WP-2184 리뷰).
// 비어 있으면(null) 실제 값 그대로라 다른 테스트에는 영향이 없다.
const flowSpy = vi.hoisted(() => ({
  setViewport: [] as { x: number; y: number; zoom: number }[],
  viewport: null as null | { x: number; y: number; zoom: number },
  // useNodesInitialized 를 강제로 돌려준다 — jsdom 은 노드를 재지 않아 실제 값이 끝내 false 라 처음 맞춤 재계산(WP-2282)을 흉내 낸다. null 이면 실제 값.
  nodesInitialized: null as null | boolean,
}))
vi.mock('@xyflow/react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@xyflow/react')>()
  const { useMemo: useMemoReal } = await import('react')
  return {
    ...actual,
    useNodesInitialized: (...args: Parameters<typeof actual.useNodesInitialized>) => {
      const real = actual.useNodesInitialized(...args)
      return flowSpy.nodesInitialized ?? real
    },
    ReactFlow: (props: React.ComponentProps<typeof actual.ReactFlow>) => {
      captured.props = props as never
      return <actual.ReactFlow {...props} />
    },
    useReactFlow: () => {
      const flow = actual.useReactFlow()
      return useMemoReal(() => ({
        ...flow,
        setViewport: (v: { x: number; y: number; zoom: number }, o?: { duration?: number }) => {
          flowSpy.setViewport.push(v)
          // 시야를 고정한 테스트에서는 실제로 옮기지 않는다 — 멈춘 시계(performance.now)로 d3 애니메이션이 끝나지 않는다.
          // 그래서 끝나지 않는 promise 를 돌려 애니메이션이 아직 도는 중으로 둔다 — 바로 풀면 animateTo 가 목표 시야(revealTarget)를
          // 곧바로 지워, 「진행 중 목표 시야를 기준으로 본다」를 확인할 수 없다(WP-2189 의 promise 기반 목표 지우기와 WP-2184 테스트를 합친 손 머지).
          return flowSpy.viewport ? new Promise<boolean>(() => {}) : flow.setViewport(v, o)
        },
        getViewport: () => flowSpy.viewport ?? flow.getViewport(),
      }), [flow])
    },
  }
})

// 테스트 사이에 이전 렌더의 props 가 새어 들어가 단언이 우연히 통과하지 않도록 매번 비운다
beforeEach(() => {
  captured.props = null
  flowSpy.setViewport = []
  flowSpy.viewport = null
  flowSpy.nodesInitialized = null
})

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const doc = (y: string) => parse(y) as Record<string, any>

// jsdom 에는 ReactFlow 가 노드 크기를 재는 데 쓰는 ResizeObserver·DOMMatrixReadOnly 가 없어 최소 스텁을 둔다.
beforeAll(() => {
  // 편집기 루트(@container)를 관측하는 콜백만 붙들어 두었다가 setEditorWidth 가 부른다 — 좁은 폭(WP-2178) 흉내. 그 밖의 관측(ReactFlow)은 아무 일도 안 한다.
  class ResizeObserverStub {
    cb: ResizeObserverCallback
    constructor(cb: ResizeObserverCallback) { this.cb = cb }
    observe(el: Element) {
      if (el.classList.contains('@container/editor')) rootObservers.add({ el, cb: this.cb, ro: this as unknown as ResizeObserver })
      // 캔버스 크기 변화 다시 맞춤(WP-2282)을 부르려고 캔버스 관찰자도 붙든다
      if (el.getAttribute('data-testid') === 'workflow-graph-canvas') canvasObservers.add({ el, cb: this.cb, ro: this as unknown as ResizeObserver })
    }
    unobserve() {}
    disconnect() {
      for (const o of rootObservers) if (o.ro === (this as unknown as ResizeObserver)) rootObservers.delete(o)
      for (const o of canvasObservers) if (o.ro === (this as unknown as ResizeObserver)) canvasObservers.delete(o)
    }
  }
  class DOMMatrixStub {
    m22 = 1
  }
  vi.stubGlobal('ResizeObserver', ResizeObserverStub)
  vi.stubGlobal('DOMMatrixReadOnly', DOMMatrixStub)
})

const rootObservers = new Set<{ el: Element; cb: ResizeObserverCallback; ro: ResizeObserver }>()
/** 편집기 루트 폭을 width 로 알린다(가짜 ResizeObserver) */
function setEditorWidth(width: number) {
  act(() => {
    for (const o of rootObservers) o.cb([{ target: o.el, contentRect: { width, height: 600 } } as unknown as ResizeObserverEntry], o.ro)
  })
}
const canvasObservers = new Set<{ el: Element; cb: ResizeObserverCallback; ro: ResizeObserver }>()
/** 캔버스 크기가 바뀐 것처럼 알린다(가짜 ResizeObserver) — 만지기 전 자동 다시 맞춤을 부른다(WP-2282) */
function resizeCanvas() {
  act(() => {
    for (const o of canvasObservers) o.cb([{ target: o.el } as unknown as ResizeObserverEntry], o.ro)
  })
}
afterEach(() => { rootObservers.clear(); canvasObservers.clear() })

/** 검사 결과가 없는 기본값 — 렌더마다 새 객체를 만들지 않게 밖에 둔다 */
const NO_GRAPH_PROBLEMS: GraphProblems = { problems: [], checking: false, failed: false, stale: false, onRetry: () => {} }

/**
 * 부모가 yaml·서랍 상태를 들고 있는 것처럼 onChange·onDrawerChange 결과를 다시 내려 주는 하네스 — 연속 편집이 쌓이는지 본다.
 * initial 이 바뀌면(rerender) 그 YAML 로 갈아 끼운다 — 바깥(YAML 편집기 등)에서 문서가 바뀐 경우를 흉내 낸다.
 */
function Harness({ initial, readOnly = false, onYaml, onOpenYaml = () => {}, problems = NO_GRAPH_PROBLEMS, withBadge = false, withViewSwitch = false, onRename = async () => {}, onDelete = () => {}, isLayoutHeld }: {
  initial: string; readOnly?: boolean; onYaml?: (y: string) => void; onOpenYaml?: () => void; problems?: GraphProblems
  /** 편집기 밖의 헤더 검사 배지 흉내 — 눌러 개요 서랍을 연다(포커스가 편집기 밖에 남는 경로) */
  withBadge?: boolean
  /** 다른 보기에 다녀오는 흉내(WP-2178) — 눌러 편집기만 내렸다 올린다(서랍 상태는 부모(이 하네스)에 남는다) */
  withViewSwitch?: boolean
  onRename?: (name: string) => Promise<void>
  onDelete?: () => void
  isLayoutHeld?: () => boolean
}) {
  const [yaml, setYaml] = useState(initial)
  const [prevInitial, setPrevInitial] = useState(initial)
  if (prevInitial !== initial) {
    setPrevInitial(initial)
    setYaml(initial)
  }
  const [drawer, setDrawer] = useState<DrawerState>(null)
  const [editorHidden, setEditorHidden] = useState(false)
  const parsed = useMemo(() => parseWorkflowGraph(yaml), [yaml])
  return (
    <div style={{ width: 1000, height: 600 }}>
      {withBadge && <button type="button" onClick={() => setDrawer({ kind: 'overview' })}>검사 배지</button>}
      {withViewSwitch && <button type="button" onClick={() => setEditorHidden((hidden) => !hidden)}>보기 전환</button>}
      {!editorHidden && (
        <WorkflowGraphEditor
          yaml={yaml}
          parsed={parsed}
          readOnly={readOnly}
          isLayoutHeld={isLayoutHeld}
          onChange={(next) => { setYaml(next); onYaml?.(next) }}
          onOpenYaml={onOpenYaml}
          drawer={drawer}
          onDrawerChange={setDrawer}
          problems={problems}
          workflowId={42}
          savedYaml={initial}
          workflowName="기획 흐름"
          projectKey="WP"
          onRenameWorkflow={onRename}
          onDeleteWorkflow={onDelete}
        />
      )}
    </div>
  )
}

it('graphEditor_rendersNodesWithKindLabel', () => {
  renderWithProviders(<Harness initial={FIXTURE} />)
  expect(screen.getByText('분류')).toBeInTheDocument()
  expect(screen.getByText('AI · 팀장')).toBeInTheDocument()
  expect(screen.getByText('기획 확정')).toBeInTheDocument()
  expect(screen.getByText('사람 · 확인자')).toBeInTheDocument()
})

it('addNode_fromMenu_callsOnChangeWithNewNode', async () => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness initial={FIXTURE} onYaml={onYaml} />)
  await userEvent.click(screen.getByRole('button', { name: '+ 노드' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: '사람 차례' }))
  expect(doc(onYaml.mock.lastCall![0]).nodes.human_1.type).toBe('human_task')
  // 새 노드가 선택되어 패널이 열린다.
  expect(await screen.findByRole('heading', { level: 3, name: '새 사람 차례' })).toBeInTheDocument()
})

// WP-2750 — 긴 이름은 말줄임으로 잘리지만 호버하면 전체 이름이 보여야 한다 — 카드 이름 span 에 화면 글자와 같은 title
it('nodeCard_longName_titleShowsFullName', async () => {
  const LONG = '이름'.repeat(30)
  renderWithProviders(<Harness initial={FIXTURE} />)
  await userEvent.click(screen.getByRole('button', { name: '+ 노드' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: '사람 차례' }))
  // 방금 만든 노드의 이름을 60자 이상으로 고친다(서랍 머리 ✎)
  await renameNode(LONG)
  expect(await screen.findByRole('heading', { level: 3, name: LONG })).toBeInTheDocument()
  await waitFor(() => expect(flowNode('human_1')).not.toBeNull())
  const card = flowNode('human_1')!.querySelector<HTMLElement>('[data-shape="card"]')!
  const nameSpan = within(card).getByText(LONG)
  expect(nameSpan).toHaveClass('truncate')
  expect(nameSpan).toHaveAttribute('title', LONG)
})

// WP-2750 — 이름이 없는 노드는 키를 화면에 보인다 — title 도 키와 같아야 툴팁이 거짓이 되지 않는다
it('nodeCard_noName_titleIsKey', () => {
  const y = `schema: genia/workflow@1
name: 이름 없는 노드
roles:
  lead: { name: 팀장 }
nodes:
  start: { type: start }
  bare:
    type: human_task
    role: lead
start:
  - { when: { assigneeRole: lead }, to: bare }
`
  renderWithProviders(<Harness initial={y} />)
  const card = flowNode('bare')!.querySelector<HTMLElement>('[data-shape="card"]')!
  const nameSpan = within(card).getByText('bare')
  expect(nameSpan).toHaveClass('truncate')
  expect(nameSpan).toHaveAttribute('title', 'bare')
})

// WP-2750 리뷰 후속 — 분기(마름모) 노드 긴 이름도 카드와 같은 label 의 title 을 가진다(호버로 전체 이름)
it('shapeNode_branchLongName_titleShowsFullName', () => {
  const LONG = '이름'.repeat(30)
  const y = `schema: genia/workflow@1
name: 분기 노드 툴팁
roles:
  lead: { name: 팀장 }
nodes:
  start: { type: start }
  pick:
    type: decision
    name: ${LONG}
    conditions:
      - { when: { assigneeRole: lead }, to: start }
    default: start
start:
  - { when: { assigneeRole: lead }, to: pick }
`
  renderWithProviders(<Harness initial={y} />)
  const shapeNode = flowNode('pick')!
  expect(shapeNode.querySelector('[data-shape="diamond"]')).not.toBeNull()
  const nameSpan = within(shapeNode).getByText(LONG)
  expect(nameSpan).toHaveClass('truncate')
  expect(nameSpan).toHaveAttribute('title', LONG)
})

// WP-2750 리뷰 후속 — 공통 복구 목적지가 도형 노드면 툴팁은 이름을 앞에 두고 복구 안내를 이어 붙인다(이름만으로 잘린 이름을 읽지 못하게)
it('shapeNode_commonRecovery_titleKeepsNameFirst', () => {
  const LONG = '이름'.repeat(30)
  const y = `schema: genia/workflow@1
name: 공통 복구 도형
roles:
  lead: { name: 팀장 }
nodes:
  start: { type: start }
  a:
    type: agent_task
    name: 작업A
    role: lead
    onError: { to: pick }
    outcomes:
      done: { to: pick }
  b:
    type: agent_task
    name: 작업B
    role: lead
    onError: { to: pick }
    outcomes:
      done: { to: pick }
  pick:
    type: decision
    name: ${LONG}
    conditions:
      - { when: { assigneeRole: lead }, to: a }
    default: a
start:
  - { when: { assigneeRole: lead }, to: a }
`
  renderWithProviders(<Harness initial={y} />)
  const shapeNode = flowNode('pick')!
  expect(shapeNode.querySelector('[data-shape="diamond"]')).not.toBeNull()
  const nameSpan = within(shapeNode).getByText(LONG)
  expect(nameSpan).toHaveAttribute('title', `${LONG} — ${COMMON_RECOVERY_BADGE}`)
})

it('nodeDrawer_editsInstructionsRoleOutputs', async () => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness initial={FIXTURE} onYaml={onYaml} />)
  fireEvent.click(screen.getByText('개발'))
  await expandInstructions()
  await typeInstruction('테스트 지시')
  await userEvent.click(screen.getByRole('button', { name: '저장' }))
  expect(doc(onYaml.mock.lastCall![0]).nodes.dev.instructions.trim()).toBe('테스트 지시')

  fireEvent.change(screen.getByLabelText('담당 역할 선택'), { target: { value: 'lead' } })
  expect(doc(onYaml.mock.lastCall![0]).nodes.dev.role).toBe('lead')

  // 출력이 없는 AI 노드는 ⋯ 「출력 추가」로 첫 출력을 만든다 — 새 줄은 펼친 채 열린다(WP-2179)
  await chooseNodeMenu('출력 추가')
  const outputs = await screen.findByRole('region', { name: '출력' })
  fireEvent.change(within(outputs).getByLabelText('키'), { target: { value: 'prUrl' } })
  fireEvent.change(within(outputs).getByLabelText('유형'), { target: { value: 'url' } })
  fireEvent.click(within(outputs).getByLabelText('필수'))
  const last = doc(onYaml.mock.lastCall![0]).nodes.dev
  expect(last.outputs.prUrl).toEqual({ type: 'url', required: true, name: '값 1' })
  expect(last.role).toBe('lead')
})

// 리뷰 후속 ④ — 쓸 수 없는 키(빈 값·겹침)를 입력하면 저장하지 않은 까닭을 줄 아래에 알리고, 고치면 알림이 사라진다
it('nodeDrawer_outputKey_invalidInput_showsAlert', async () => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness initial={FIXTURE} onYaml={onYaml} />)
  fireEvent.click(screen.getByText('개발'))
  await chooseNodeMenu('출력 추가')
  const outputs = await screen.findByRole('region', { name: '출력' })
  // 절 머리 「+ 추가」로 더한 줄도 펼친 채 열린다
  fireEvent.click(within(outputs).getByRole('button', { name: '+ 추가' }))
  const [first, second] = within(outputs).getAllByLabelText('키')
  const before = onYaml.mock.calls.length
  fireEvent.change(second, { target: { value: 'value_1' } })
  expect(within(outputs).getByRole('alert')).toHaveTextContent('같은 키가 있어 저장하지 않았습니다')
  expect(second).toHaveAttribute('aria-invalid', 'true')
  fireEvent.change(first, { target: { value: '' } })
  expect(within(outputs).getByText('키를 비울 수 없어 저장하지 않았습니다')).toBeInTheDocument()
  // 쓸 수 없는 입력은 YAML 에 옮기지 않는다
  expect(onYaml.mock.calls.length).toBe(before)
  fireEvent.change(first, { target: { value: 'prUrl' } })
  // 첫 줄이 비켜 겹침이 풀리면 둘째 줄의 입력(value_1)이 그때 저장되고 알림이 사라진다
  await waitFor(() => expect(Object.keys(doc(onYaml.mock.lastCall![0]).nodes.dev.outputs)).toEqual(['prUrl', 'value_1']))
  expect(within(outputs).queryByRole('alert')).not.toBeInTheDocument()
})

// 읽기 전용이면 문서에 원래 적힌 키에 알림을 띄우지 않는다
it('nodeDrawer_outputKey_readOnly_noAlert', async () => {
  const y = FIXTURE.replace('      개발한다\n', '      개발한다\n    outputs:\n      "": { type: string }\n')
  renderWithProviders(<Harness initial={y} readOnly />)
  fireEvent.click(screen.getByText('개발'))
  const outputs = await screen.findByRole('region', { name: '출력' })
  // 읽기 전용이어도 줄은 펼쳐 볼 수 있다
  await userEvent.click(within(outputs).getByRole('button', { name: /^이름 없음/, expanded: false }))
  expect(within(outputs).getByLabelText('키')).toHaveValue('')
  expect(within(outputs).queryByRole('alert')).not.toBeInTheDocument()
})

// 지운 값을 보던 분기 조건이 함께 지워지면 몇 개인지 알린다
it('nodeDrawer_removeOutput_withContextRefs_notifies', async () => {
  const y = FIXTURE.replace('      개발한다\n', '      개발한다\n    outputs:\n      ok: { type: boolean, name: 승인 }\n')
    .replace('  done: { type: end }\n', '  done: { type: end }\n  pick:\n    type: decision\n    conditions:\n      - { when: { context: dev.ok, equals: true }, to: done }\n    default: done\n')
  const onYaml = vi.fn()
  renderWithProviders(<Harness initial={y} onYaml={onYaml} />)
  fireEvent.click(screen.getByText('개발'))
  const outputs = await screen.findByRole('region', { name: '출력' })
  fireEvent.click(within(outputs).getByRole('button', { name: '승인 출력 지우기' }))
  expect(doc(onYaml.mock.lastCall![0]).nodes.pick).toEqual({ type: 'decision', default: 'done' })
  // 화면에 영어 키 대신 출력 이름으로 알린다(WP-2179)
  expect(toastInfo).toHaveBeenCalledWith('「승인」을 보던 분기 조건 1개도 함께 지웠습니다')
})

it('nodeDrawer_outcomesAndMaxVisits', async () => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness initial={FIXTURE} onYaml={onYaml} />)
  fireEvent.click(screen.getByText('개발'))
  await openPathsTab()
  const outcomes = await screen.findByRole('region', { name: '결과' })
  fireEvent.click(within(outcomes).getByRole('button', { name: '+ 추가' }))
  expect(doc(onYaml.mock.lastCall![0]).nodes.dev.outcomes.done).toEqual({ to: 'triage', name: '결과 1' }) // 다른 결과가 쓰지 않은 가장 작은 N(리뷰 #9)
  fireEvent.change(screen.getByLabelText('반복 알림 횟수'), { target: { value: '3' } })
  expect(doc(onYaml.mock.lastCall![0]).nodes.dev.maxVisits).toBe(3)
  fireEvent.change(screen.getByLabelText('반복 알림 횟수'), { target: { value: '' } })
  expect(doc(onYaml.mock.lastCall![0]).nodes.dev.maxVisits).toBeUndefined()
})

it('nodeDrawer_outcomeDisplayName_writesYamlName', async () => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness initial={FIXTURE} onYaml={onYaml} />)
  fireEvent.click(screen.getByText('개발'))
  await openPathsTab()
  const outcomes = await screen.findByRole('region', { name: '결과' })
  fireEvent.click(within(outcomes).getByRole('button', { name: '+ 추가' }))
  // 새 결과 줄만 펼친 채라 「이름」 칸은 하나다
  fireEvent.change(within(outcomes).getByLabelText('이름'), { target: { value: '완료' } })
  expect(doc(onYaml.mock.lastCall![0]).nodes.dev.outcomes.done.name).toBe('완료')
})

// WP-2179 — 출력 이름은 펼친 줄의 「이름」 칸에서 고친다. 접힌 머리 이름도 따라 바뀐다
it('nodeDrawer_outputName_writesYamlName', async () => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness initial={FIXTURE} onYaml={onYaml} />)
  fireEvent.click(screen.getByText('개발'))
  await chooseNodeMenu('출력 추가')
  const outputs = await screen.findByRole('region', { name: '출력' })
  fireEvent.change(within(outputs).getByLabelText('이름'), { target: { value: '결과 링크' } })
  expect(doc(onYaml.mock.lastCall![0]).nodes.dev.outputs.value_1.name).toBe('결과 링크')
  expect(within(outputs).getByRole('button', { name: '결과 링크 출력 지우기' })).toBeInTheDocument()
})

// 입력 칸은 YAML 을 다시 읽어 채우므로, 쓸 때 공백을 걷으면 「빠른 」 의 끝 공백이 사라져 띄어쓰기를 칠 수 없다
it('nodeDrawer_outcomeDisplayName_keepsTypedSpace', async () => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness initial={FIXTURE} onYaml={onYaml} />)
  fireEvent.click(screen.getByText('개발'))
  await openPathsTab()
  const outcomes = await screen.findByRole('region', { name: '결과' })
  fireEvent.click(within(outcomes).getByRole('button', { name: '+ 추가' }))
  const input = within(outcomes).getByLabelText('이름') as HTMLInputElement
  fireEvent.change(input, { target: { value: '빠른 ' } })
  expect(input.value).toBe('빠른 ')
  fireEvent.change(input, { target: { value: '빠른 확인' } })
  expect(doc(onYaml.mock.lastCall![0]).nodes.dev.outcomes.done.name).toBe('빠른 확인')
})

it('nodeDrawer_deleteNode', async () => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness initial={FIXTURE} onYaml={onYaml} />)
  fireEvent.click(screen.getByText('개발'))
  await chooseNodeMenu('노드 삭제')
  expect(doc(onYaml.mock.lastCall![0]).nodes.dev).toBeUndefined()
})

// WP-2091 리뷰·WP-2610 — 서랍에서 노드를 지우면 포커스는 사라진 노드 대신 캔버스의 첫 노드로 돌아간다(.react-flow 루트는 tabindex 가 없다)
it('nodeDrawer_deleteNode_returnsFocusToFirstNode', async () => {
  renderWithProviders(<Harness initial={FIXTURE} />)
  fireEvent.click(screen.getByText('개발'))
  await chooseNodeMenu('노드 삭제')
  await waitFor(() => expect(flowNode('dev')).toBeNull())
  await waitFor(() => expect(document.querySelector<HTMLElement>('.react-flow__node')).toHaveFocus())
})

// WP-2610 — 실제 브라우저처럼 노드를 눌러(초점이 노드 요소로 간다) 연 노드 서랍에서 그 노드를 지워도, 지워질 노드가 아니라 첫 노드가 초점을 받는다.
// 캔버스 안 요소는 「연 요소」로 기억하지 않는다 — 기억하면 곧 사라질 노드에 focus() 가 성공한 뒤 노드가 지워져 초점이 body 로 떨어진다.
it('nodeDrawer_deleteNodeOpenedByClick_focusesFirstNodeNotDeletedOne', async () => {
  renderWithProviders(<Harness initial={FIXTURE} />)
  const dev = flowNode('dev')!
  // userEvent.click 은 d3-drag 의 mousedown 처리가 이 환경에서 터지므로, 브라우저가 눌린 노드에 초점을 주는 것을 focus() 로 흉내 낸다
  dev.focus()
  fireEvent.click(screen.getByText('개발'))
  await screen.findByRole('complementary', { name: '노드 설정' })
  expect(dev).toHaveFocus()
  await chooseNodeMenu('노드 삭제')
  await waitFor(() => expect(flowNode('dev')).toBeNull())
  expect(dev.isConnected).toBe(false)
  const first = document.querySelector<HTMLElement>('.react-flow__node')!
  await waitFor(() => expect(first).toHaveFocus())
  expect(document.body).not.toHaveFocus()
})

// WP-2610 최종 리뷰 — 지운 노드가 캔버스의 첫 노드여도 초점은 곧 사라질 그 노드가 아니라 남은 첫 노드로 간다
// (시작 노드가 없는 초안: 분류 노드가 첫 노드. 지운 노드의 요소는 스토어 동기가 뒤에 와서 복귀 effect 가 도는 순간 아직 문서에 있다)
it('nodeDrawer_deleteFirstNode_focusesRemainingFirstNode', async () => {
  const noStart = FIXTURE.replace('  start: { type: start }\n\n', '').replace(/\nstart:\n( {2}- .*\n)+/, '\n')
  renderWithProviders(<Harness initial={noStart} />)
  const triage = document.querySelector<HTMLElement>('.react-flow__node')!
  expect(triage.getAttribute('data-id')).toBe('triage')
  triage.focus()
  fireEvent.click(screen.getByText('분류'))
  await screen.findByRole('complementary', { name: '노드 설정' })
  await chooseNodeMenu('노드 삭제')
  await waitFor(() => expect(flowNode('triage')).toBeNull())
  expect(triage.isConnected).toBe(false)
  const first = document.querySelector<HTMLElement>('.react-flow__node')!
  expect(first.getAttribute('data-id')).not.toBe('triage')
  await waitFor(() => expect(first).toHaveFocus())
})

// WP-3672 — 마지막 노드를 지우면 되돌아갈 노드도 연 요소도 없다. 도구 줄의 「+ 노드」가 받아 이어서 더할 수 있다
// (좁은 폭의 아래 시트까지 겹치는 경로는 E2E workflowGraph_deleteLastNode_focusesAddNodeButton 이 본다)
const ONE_NODE = `schema: genia/workflow@1
name: 노드 하나
nodes:
  done: { type: end }
`

it('nodeDrawer_deleteLastNode_focusesAddNodeButton', async () => {
  renderWithProviders(<Harness initial={ONE_NODE} />)
  const done = flowNode('done')!
  done.focus()
  fireEvent.click(done.querySelector('[data-shape]')!)
  await screen.findByRole('complementary', { name: '노드 설정' })
  await chooseNodeMenu('노드 삭제')
  await waitFor(() => expect(document.querySelector('.react-flow__node')).toBeNull())
  await waitFor(() => expect(screen.getByRole('button', { name: '+ 노드' })).toHaveFocus())
  await userEvent.keyboard('{Enter}')
  expect(await screen.findByRole('menuitem', { name: '종료' })).toBeInTheDocument()
})

// WP-3672 — 노드가 하나도 없는 그래프는 닫은 노드·첫 노드 후보가 없어 도구 줄이 마지막 자리다
const NO_NODES = `schema: genia/workflow@1
name: 빈 흐름
nodes: {}
`

/** 빈 곳을 눌러 연 개요 서랍을 Esc 로 닫는다 — fireEvent 는 초점을 옮기지 않아 연 요소가 없는 경로가 된다
 *  (실제 브라우저에서는 빈 곳 클릭이 둘러싼 탭 패널에 초점을 줘 그리로 돌아간다) */
async function openAndEscapeOverview() {
  expect(document.querySelector('.react-flow__node')).toBeNull()
  expect(await openOverview()).toHaveFocus()
  await userEvent.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('complementary', { name: '워크플로우 개요' })).toBeNull())
}

it('emptyGraph_closeOverview_focusesAddNodeButton', async () => {
  renderWithProviders(<Harness initial={NO_NODES} />)
  await openAndEscapeOverview()
  await waitFor(() => expect(screen.getByRole('button', { name: '+ 노드' })).toHaveFocus())
})

// 저장·게시 중에는 「+ 노드」가 꺼져 초점을 못 받는다 — 다음 켜진 도구가 받는다
it('emptyGraph_readOnly_closeOverview_focusesNextEnabledTool', async () => {
  renderWithProviders(<Harness initial={NO_NODES} readOnly />)
  await openAndEscapeOverview()
  expect(screen.getByRole('button', { name: '+ 노드' })).toBeDisabled()
  await waitFor(() => expect(screen.getByRole('button', { name: '질문 경로' })).toHaveFocus())
})

// 노드가 없어도 서랍을 연 요소가 도구 줄보다 앞선다
it('emptyGraph_badgeOpened_returnsToBadge', async () => {
  renderWithProviders(<Harness initial={NO_NODES} withBadge />)
  await userEvent.click(screen.getByRole('button', { name: '검사 배지' }))
  expect(await screen.findByRole('complementary', { name: '워크플로우 개요' })).toHaveFocus()
  await userEvent.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('complementary', { name: '워크플로우 개요' })).toBeNull())
  await waitFor(() => expect(screen.getByRole('button', { name: '검사 배지' })).toHaveFocus())
})

it('graphEditor_invalidYaml_showsHint', () => {
  const onOpenYaml = vi.fn()
  renderWithProviders(<Harness initial="nodes: [" onOpenYaml={onOpenYaml} />)
  expect(screen.getByRole('alert')).toHaveTextContent('YAML 에 문법 오류가 있어 그래프로 볼 수 없습니다.')
  fireEvent.click(screen.getByRole('button', { name: 'YAML 에서 고치기' }))
  expect(onOpenYaml).toHaveBeenCalled()
})

// 최종 리뷰 6 — 저장 중(readOnly)에는 도구 줄과 노드 메뉴(⋯)·이름 고치기(✎)가 사라지지 않고 꺼진 채 보인다(WP-2179)
it('graphEditor_readOnly_disablesToolbarAndDelete', async () => {
  renderWithProviders(<Harness initial={FIXTURE} readOnly />)
  expect(screen.getByRole('button', { name: '+ 노드' })).toBeDisabled()
  expect(screen.getByRole('button', { name: '자동 정렬' })).toBeDisabled()
  expect(screen.getByText('분류')).toBeInTheDocument()
  clickNode('dev')
  expect(await screen.findByRole('button', { name: '노드 메뉴' })).toBeDisabled()
  expect(screen.getByRole('button', { name: '이름 고치기' })).toBeDisabled()
})

it('autoLayout_button_writesLayout', async () => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness initial={FIXTURE} onYaml={onYaml} />)
  await waitFor(() => expect(screen.getByRole('button', { name: '자동 정렬' })).toBeEnabled())
  fireEvent.click(screen.getByRole('button', { name: '자동 정렬' }))
  await waitFor(() => expect(onYaml).toHaveBeenCalledTimes(1))
  expect(doc(onYaml.mock.lastCall![0]).layout.triage).toBeDefined()
})

const clickAutoLayout = () => fireEvent.click(screen.getByRole('button', { name: '자동 정렬' }))

// WP-3290 — 누른 상태가 먼저 그려지게 계산과 반영을 뒤 작업으로 미룬다
it('자동 정렬은 누른 그 자리에서 계산하지 않고 뒤에 반영한다', async () => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness initial={RECOVERY} onYaml={onYaml} />)
  clickAutoLayout()
  expect(onYaml).not.toHaveBeenCalled()
  await flushAutoLayout()
  expect(onYaml).toHaveBeenCalledTimes(1)
  expect(onYaml.mock.lastCall![0]).toBe(autoLayout(RECOVERY))
})

it('두 번 눌러도 한 번만 반영한다', async () => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness initial={RECOVERY} onYaml={onYaml} />)
  clickAutoLayout()
  clickAutoLayout()
  await flushAutoLayout()
  await flushAutoLayout()
  expect(onYaml).toHaveBeenCalledTimes(1)
})

// WP-3290 — 계산과 반영은 서로 다른 작업이다. 그사이에 입력·그리기가 끼어들 수 있어야 한다
it('자동 정렬은 계산한 작업에서 바로 반영하지 않는다', async () => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness initial={RECOVERY} onYaml={onYaml} />)
  clickAutoLayout()
  let callsAfterCompute = -1
  await act(async () => {
    // 단추가 건 프레임·타이머 바로 뒤에 줄 선다 — 계산은 끝났고 반영 작업은 아직인 시점이다
    await afterNextPaint()
    callsAfterCompute = onYaml.mock.calls.length
  })
  expect(callsAfterCompute).toBe(0)
  await flushAutoLayout()
  expect(onYaml).toHaveBeenCalledTimes(1)
})

it('기다리는 사이 YAML 이 바뀌면 반영하지 않는다', async () => {
  const onYaml = vi.fn()
  const { rerender } = renderWithProviders(<Harness initial={RECOVERY} onYaml={onYaml} />)
  clickAutoLayout()
  rerender(<Harness initial={RECOVERY + '\n# 갱신\n'} onYaml={onYaml} />)
  await flushAutoLayout()
  expect(onYaml).not.toHaveBeenCalled()
  expect(screen.queryByRole('button', { name: '실행 취소' })).not.toBeInTheDocument()
})

it('기다리는 사이 readOnly 가 되면 반영하지 않는다', async () => {
  const onYaml = vi.fn()
  const { rerender } = renderWithProviders(<Harness initial={RECOVERY} onYaml={onYaml} />)
  clickAutoLayout()
  rerender(<Harness initial={RECOVERY} readOnly onYaml={onYaml} />)
  await flushAutoLayout()
  expect(onYaml).not.toHaveBeenCalled()
})

it('기다리는 사이 닫히면 반영하지 않는다', async () => {
  const onYaml = vi.fn()
  const { unmount } = renderWithProviders(<Harness initial={RECOVERY} onYaml={onYaml} />)
  clickAutoLayout()
  unmount()
  await flushAutoLayout()
  expect(onYaml).not.toHaveBeenCalled()
})

// WP-3290 리뷰 후속 — 끄는 도중에 모든 노드가 새 자리로 옮겨 가지 않게
it('기다리는 사이 노드를 끌기 시작하면 정렬을 버리고 끈 자리만 반영한다', async () => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness initial={RECOVERY} onYaml={onYaml} />)
  const drag = (dragging: boolean) => act(() => {
    captured.props!.onNodesChange!(new NodeChangeset([{ id: 'triage', type: 'position', position: { x: 40, y: 80 }, dragging }]))
  })
  clickAutoLayout()
  drag(true)
  await flushAutoLayout()
  expect(onYaml).not.toHaveBeenCalled()
  drag(false)
  expect(onYaml).toHaveBeenCalledTimes(1)
  expect(onYaml.mock.lastCall![0]).not.toBe(autoLayout(RECOVERY))
})

it('끝 알림 없이 끊긴 끌기 뒤에 다시 누른 자동 정렬은 반영한다', async () => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness initial={RECOVERY} onYaml={onYaml} />)
  act(() => {
    captured.props!.onNodesChange!(new NodeChangeset([{ id: 'triage', type: 'position', position: { x: 40, y: 80 }, dragging: true }]))
  })
  clickAutoLayout()
  await flushAutoLayout()
  expect(onYaml).toHaveBeenCalledTimes(1)
})

it.each([
  ['문서를 붙잡아 두면', { held: true, connect: false }],
  ['연결선을 끌기 시작하면', { held: false, connect: true }],
])('기다리는 사이 %s 정렬을 버린다', async (_name, { held, connect }) => {
  const onYaml = vi.fn()
  let holding = false
  renderWithProviders(<Harness initial={RECOVERY} onYaml={onYaml} isLayoutHeld={() => holding} />)
  clickAutoLayout()
  // 누른 뒤에 붙잡는다 — 다시 그리지 않아도 읽혀야 한다
  holding = held
  if (connect) act(() => { captured.props!.onConnectStart!() })
  await flushAutoLayout()
  expect(onYaml).not.toHaveBeenCalled()
})

/** 캔버스의 노드 카드를 누른다 — 패널의 도착 노드 목록에도 같은 이름이 있어 글자 대신 ReactFlow 의 data-id 로 찾는다. */
function clickNode(key: string) {
  const el = document.querySelector(`.react-flow__node[data-id="${key}"]`)
  if (!el) throw new Error(`노드 없음: ${key}`)
  fireEvent.click(el)
}

/** 노드 서랍의 「흐름」 탭을 연다(WP-2091) — Radix 탭은 mousedown 으로 바뀌어 fireEvent.click 이 아닌 userEvent 로 누른다. */
async function openPathsTab() {
  await userEvent.click(await screen.findByRole('tab', { name: '흐름' }))
}

/** 서랍 머리 ⋯ 「노드 메뉴」를 열어 항목을 고른다(WP-2179) — Radix 메뉴는 pointerdown 으로 열려 userEvent 로 누른다. */
async function chooseNodeMenu(label: string) {
  await userEvent.click(await screen.findByRole('button', { name: '노드 메뉴' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: label }))
}

/** 서랍 머리 ✎ 로 이름을 고쳐 Enter 로 저장한다(WP-2179). */
async function renameNode(name: string) {
  await userEvent.click(await screen.findByRole('button', { name: '이름 고치기' }))
  const input = await screen.findByLabelText('노드 이름')
  fireEvent.change(input, { target: { value: name } })
  fireEvent.keyDown(input, { key: 'Enter' })
}

/** 지시 절의 「편집」(접근 이름 「지시 편집」)으로 넓은 편집 창을 연다(WP-2091·2092·2179). */
async function expandInstructions() {
  await userEvent.click(await screen.findByRole('button', { name: '지시 편집' }))
}

/** 접힌 출력 줄의 머리를 눌러 펼친다(WP-2179) — Radix 펼침은 click 으로 바뀐다. */
async function expandOutput(title: string | RegExp) {
  const outputs = await screen.findByRole('region', { name: '출력' })
  // 휴지통(「… 출력 지우기」)이 아닌 펼침 머리(aria-expanded)만 고른다
  await userEvent.click(within(outputs).getAllByRole('button', { name: title, expanded: false })[0])
  return outputs
}

/** 지시 편집 창의 서식 편집칸(WP-2177) — 고칠 수 있으면 role=textbox, 창이 잠기면 document. */
async function instructionBox(role: 'textbox' | 'document' = 'textbox'): Promise<HTMLElement & { editor: Editor }> {
  return (await screen.findByRole(role, { name: '지시' })) as HTMLElement & { editor: Editor }
}

/** 편집칸 글을 마크다운으로 통째로 바꾼다 — jsdom 은 contenteditable 입력을 흉내 내지 못해 편집기 명령으로 넣는다(사용자 입력과 같은 onUpdate). */
async function typeInstruction(md: string) {
  const box = await instructionBox()
  act(() => {
    box.editor.commands.setContent(md, true)
  })
}

/** 노드의 role 줄 바로 아래에 내놓을 값 줄을 넣는다. */
function withOutputs(y: string, node: 'dev' | 'plan_ok' | 'triage', lines: string[]) {
  const anchor = { dev: '    role: developer\n', plan_ok: '    role: owner\n', triage: '    role: lead\n' }[node]
  return y.replace(anchor, `${anchor}    outputs:\n${lines.map((l) => `      ${l}\n`).join('')}`)
}

// 최종 리뷰 1 — 노드를 바꿔 골라도 앞 노드의 값 키가 줄에 남지 않는다
it('nodeDrawer_switchingNodes_showsOwnOutputKeys', async () => {
  const onYaml = vi.fn()
  const y = withOutputs(withOutputs(FIXTURE, 'triage', ['planDoc: { type: url }']), 'dev', ['prUrl: { type: url, required: true }'])
  renderWithProviders(<Harness initial={y} onYaml={onYaml} />)
  clickNode('triage')
  await expandOutput(/이름 없음/)
  expect(await screen.findByLabelText('키')).toHaveValue('planDoc')
  clickNode('dev')
  expect(await screen.findByRole('heading', { level: 3, name: '개발' })).toBeInTheDocument()
  // 노드를 바꾸면 서랍이 새로 시작해 줄도 접혀 있다
  expect(screen.queryByLabelText('키')).toBeNull()
  await expandOutput(/이름 없음/)
  expect(screen.getByLabelText('키')).toHaveValue('prUrl')
  fireEvent.change(screen.getByLabelText('유형'), { target: { value: 'string' } })
  const dev = doc(onYaml.mock.lastCall![0]).nodes.dev
  expect(dev.outputs).toEqual({ prUrl: { type: 'string', required: true } })
})

// 최종 리뷰 1 — 앞 줄을 지우면 남은 줄이 자기 키를 보이고, 값 종류를 바꿔도 지운 키가 되살아나지 않는다
it('nodeDrawer_removingFirstOutput_keepsRemainingKey', async () => {
  const onYaml = vi.fn()
  const y = withOutputs(FIXTURE, 'dev', ['a1: { type: string }', 'b2: { type: number }'])
  renderWithProviders(<Harness initial={y} onYaml={onYaml} />)
  clickNode('dev')
  const outputs = await screen.findByRole('region', { name: '출력' })
  fireEvent.click(within(outputs).getAllByRole('button', { name: '이름 없음 출력 지우기' })[0])
  await expandOutput(/이름 없음/)
  expect(within(outputs).getByLabelText('키')).toHaveValue('b2')
  fireEvent.change(within(outputs).getByLabelText('유형'), { target: { value: 'url' } })
  expect(doc(onYaml.mock.lastCall![0]).nodes.dev.outputs).toEqual({ b2: { type: 'url' } })
})

// 최종 리뷰 2 — 종류마다 서버가 허용하는 칸만 보인다(x-nodeTypes). WP-2091 — 칸은 「설정」·「흐름」 두 탭에 나뉜다.
// WP-2179 — 설정은 담당·지시(AI)/안내(사람)·출력(AI, 출력이 있을 때만). 흐름은 결과·조치 필요 시·반복 알림
const PATH_SECTIONS = ['결과', '조치 필요 시', '반복 알림']
it.each([
  ['dev', ['담당', '지시'], PATH_SECTIONS],
  ['plan_ok', ['담당', '안내'], PATH_SECTIONS],
])('nodeDrawer_%s_showsAllowedSectionsOnly', async (key, settings, paths) => {
  renderWithProviders(<Harness initial={FIXTURE} />)
  clickNode(key)
  const drawer = await screen.findByRole('complementary', { name: '노드 설정' })
  const shown = () => within(drawer).queryAllByRole('region').map((r) => r.getAttribute('aria-label'))
  expect(shown()).toEqual(settings)
  await openPathsTab()
  expect(shown()).toEqual(paths)
})

// WP-2179 — 노드 종류별 틀: 일하는 노드만 탭, start 는 「시작 단계」 절 하나, decision 은 「조건」 절 하나(WP-2181 — 「YAML 에서 고치기」 없음), end 는 머리만. 시작 노드만 ⋯ 가 없다
it.each([
  ['pick', 'decision', true],
  ['done', 'end', true],
  ['start', 'start', false],
])('nodeDrawer_%s_kindFrameWithoutTabs', async (key, kind, hasMenu) => {
  const y = FIXTURE.replace('  done: { type: end }', '  done: { type: end }\n  pick: { type: decision, name: 고르기 }')
  renderWithProviders(<Harness initial={y} />)
  clickNode(key)
  const drawer = await screen.findByRole('complementary', { name: '노드 설정' })
  expect(within(drawer).queryByRole('tablist')).toBeNull()
  expect(within(drawer).queryAllByRole('region').map((r) => r.getAttribute('aria-label'))).toEqual(kind === 'start' ? ['트리거', '시작 단계'] : kind === 'decision' ? ['조건'] : [])
  expect(within(drawer).queryByRole('button', { name: '노드 메뉴' }) !== null).toBe(hasMenu)
  expect(within(drawer).queryByRole('button', { name: 'YAML 에서 고치기' })).toBeNull()
  expect(within(drawer).getByRole('button', { name: '이름 고치기' })).toBeEnabled()
})

// 최종 리뷰 13 — 반복 알림은 1 이상 정수만 고를 수 있다(WP-2179 — 입력 칸 대신 「제한 없음」·1~10 목록)
it('nodeDrawer_maxVisits_offersPositiveIntegersOnly', async () => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness initial={FIXTURE} onYaml={onYaml} />)
  clickNode('dev')
  await openPathsTab()
  const select = await screen.findByLabelText('반복 알림 횟수')
  const values = within(select).getAllByRole('option').map((o) => o.getAttribute('value'))
  expect(values).toEqual(['', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10'])
  fireEvent.change(select, { target: { value: '2' } })
  expect(doc(onYaml.mock.lastCall![0]).nodes.dev.maxVisits).toBe(2)
})

// 최종 리뷰 13 — 「+ 추가」 결과는 자기 자신·시작이 아닌 첫 노드로 간다
it('nodeDrawer_addOutcome_targetsFirstOtherNonStartNode', async () => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness initial={FIXTURE} onYaml={onYaml} />)
  clickNode('triage')
  await openPathsTab()
  const outcomes = await screen.findByRole('region', { name: '결과' })
  fireEvent.click(within(outcomes).getByRole('button', { name: '+ 추가' }))
  expect(doc(onYaml.mock.lastCall![0]).nodes.triage.outcomes.done.to).toBe('dev')
})

// 최종 리뷰 15 — 시작 노드가 없을 때만 「+ 노드」에 「시작」이 있다
it('addNode_menu_offersStartOnlyWhenMissing', async () => {
  const onYaml = vi.fn()
  const noStart = FIXTURE.replace('  start: { type: start }\n', '')
  const { unmount } = renderWithProviders(<Harness initial={noStart} onYaml={onYaml} />)
  await userEvent.click(screen.getByRole('button', { name: '+ 노드' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: '시작' }))
  expect(doc(onYaml.mock.lastCall![0]).nodes.start).toEqual({ type: 'start' })
  unmount()
  renderWithProviders(<Harness initial={FIXTURE} />)
  await userEvent.click(screen.getByRole('button', { name: '+ 노드' }))
  expect(await screen.findByRole('menuitem', { name: 'AI 작업' })).toBeInTheDocument()
  expect(screen.queryByRole('menuitem', { name: '시작' })).not.toBeInTheDocument()
})

/** FIXTURE 를 그래프로 읽어 선 끌기 도우미에 넘긴다. */
function fixtureGraph(yaml: string) {
  const r = parseWorkflowGraph(yaml)
  if (!('graph' in r)) throw new Error('parse')
  return r.graph
}

it('dragStop_writesRoundedLayout', () => {
  const out = moveManyFromDrag(FIXTURE, [{ id: 'dev', position: { x: 100.4, y: 200.6 } }])
  expect(doc(out).layout.dev).toEqual({ x: 100, y: 201 })
})

// WP-2805 리뷰 — 끌기가 끝났는데 YAML 이 안 바뀐 경우(layout 절이 없는 문서 등) 노드가 끌린 자리에 남지 않고 파생 자리로 돌아온다.
// 파생 노드가 안정돼(stableElements) 렌더마다 setNodes 가 돌지 않으므로 끌기 종료 때 직접 되돌려야 한다.
const nodeTransform = (id: string) => document.querySelector<HTMLElement>(`.react-flow__node[data-id="${id}"]`)!.style.transform
// 실제 브라우저(xyflow 13.0.3)가 보내는 순서 — 끌기 중 dragging:true 위치 변경이 먼저 오고, 놓을 때 같은 자리의 dragging:false 변경이 온다(WP-2805 라이브 확인).
const dropNode = (id: string, x: number, y: number) => {
  act(() => { captured.props!.onNodesChange!(new NodeChangeset([{ id, type: 'position', position: { x, y }, dragging: true }])) })
  act(() => { captured.props!.onNodesChange!(new NodeChangeset([{ id, type: 'position', position: { x, y }, dragging: false }])) })
}

const SAVED_LAYOUT = FIXTURE + `layout:
  start: { x: 0, y: 0 }
  triage: { x: 0, y: 100 }
  dev: { x: 0, y: 200 }
  plan_ok: { x: 0, y: 300 }
  done: { x: 0, y: 400 }
`

it('dragEnd_yamlUnchanged_nodeReturnsToDerivedPosition', async () => {
  // 반올림하면 저장된 자리와 같은 자리에 놓았다 — YAML 이 그대로라 파생 노드도 그대로다
  const onYaml = vi.fn()
  renderWithProviders(<Harness initial={SAVED_LAYOUT} onYaml={onYaml} />)
  await screen.findByLabelText('개발, AI · developer')
  const before = nodeTransform('dev')
  dropNode('dev', 0.3, 200.2)
  expect(onYaml).not.toHaveBeenCalled()
  await waitFor(() => expect(nodeTransform('dev')).toBe(before))
})

it('dragEnd_yamlChanged_nodeStaysAtDroppedPosition', async () => {
  // 놓은 자리가 다르면 YAML 로 쓰이고 노드는 그 자리에 남는다(되돌리지 않는다)
  const saved = SAVED_LAYOUT
  const onYaml = vi.fn()
  renderWithProviders(<Harness initial={saved} onYaml={onYaml} />)
  await screen.findByLabelText('개발, AI · developer')
  dropNode('dev', 300, 500)
  expect(onYaml).toHaveBeenCalledTimes(1)
  await waitFor(() => expect(nodeTransform('dev')).toContain('300px,500px'))
})

it('dragEnd_readOnly_nodeReturnsToDerivedPosition', async () => {
  renderWithProviders(<Harness initial={FIXTURE} readOnly />)
  await screen.findByLabelText('개발, AI · developer')
  const before = nodeTransform('dev')
  dropNode('dev', 777, 888)
  await waitFor(() => expect(nodeTransform('dev')).toBe(before))
})

it('connect_fromAgentTask_addsNextOutcome', () => {
  const out = connectFromFlow(FIXTURE, fixtureGraph(FIXTURE), { source: 'dev', target: 'done' }).yaml
  expect(doc(out).nodes.dev.outcomes.done.to).toBe('done')
  expect(doc(out).nodes.dev.outcomes.submitted.to).toBe('plan_ok')
})

it.each(['done'])('connect_from_%s_isIgnored', (source) => {
  expect(connectFromFlow(FIXTURE, fixtureGraph(FIXTURE), { source, target: 'dev' }).yaml).toBe(FIXTURE)
})


it('applyConnection_refused_toastsAndKeepsYaml', () => {
  toastInfo.mockClear()
  const y = FIXTURE.replace(/roles:[\s\S]*?\nnodes:/, 'roles: {}\n\nnodes:')
  const onChange = vi.fn()
  applyConnection(y, fixtureGraph(y), { source: 'start', target: 'triage' }, onChange)
  expect(toastInfo).toHaveBeenCalledWith(REFUSE_NO_ROLE)
  expect(onChange).not.toHaveBeenCalled()
})

it('applyConnection_success_changesWithoutToast', () => {
  toastInfo.mockClear()
  const onChange = vi.fn()
  applyConnection(FIXTURE, fixtureGraph(FIXTURE), { source: 'dev', target: 'done' }, onChange)
  expect(onChange).toHaveBeenCalledTimes(1)
  expect(doc(onChange.mock.calls[0][0]).nodes.dev.outcomes.done.to).toBe('done')
  expect(toastInfo).not.toHaveBeenCalled()
})

it('applyConnection_unknownNode_doesNothing', () => {
  toastInfo.mockClear()
  const onChange = vi.fn()
  applyConnection(FIXTURE, fixtureGraph(FIXTURE), { source: 'nope', target: 'dev' }, onChange)
  expect(onChange).not.toHaveBeenCalled()
  expect(toastInfo).not.toHaveBeenCalled()
})

// 코드 리뷰 2 — 반복 알림의 지금 값은 목록 밖이어도(사람이 YAML 에 쓴 값) 「제한 없음」으로 잘못 보이지 않고, 다른 칸을 고쳐도 남는다.
// 「제한 없음」을 고를 때만 지운다(WP-2179 — 입력 칸 대신 목록)
it('nodeDrawer_maxVisits_outOfRangeValueKept_noneDeletes', async () => {
  const onYaml = vi.fn()
  const y = FIXTURE.replace('    role: developer\n', '    role: developer\n    maxVisits: 0\n')
  renderWithProviders(<Harness initial={y} onYaml={onYaml} />)
  clickNode('dev')
  await openPathsTab()
  const select = (await screen.findByLabelText('반복 알림 횟수')) as HTMLSelectElement
  expect(select).toHaveValue('0')
  fireEvent.click(within(screen.getByRole('radiogroup', { name: '조치 필요 시' })).getByRole('radio', { name: '직접 지정' }))
  fireEvent.change(screen.getByLabelText('조치 필요 시 도착 노드'), { target: { value: 'triage' } })
  expect(doc(onYaml.mock.lastCall![0]).nodes.dev.maxVisits).toBe(0)
  fireEvent.change(select, { target: { value: '' } })
  expect(doc(onYaml.mock.lastCall![0]).nodes.dev.maxVisits).toBeUndefined()
})

// jsdom 스텁은 노드 크기를 재지 못해 React Flow 가 노드를 visibility:hidden 으로 두므로 접근 이름이 계산되지 않아(role 조회 불가) 노드는 aria-label 로 찾는다.
// WP-2052 — 접근 이름(한국어)·키보드(Enter·Space)로 편집 패널 열기
it('graphEditor_a11y_namesCanvasAndNodesInKorean', () => {
  renderWithProviders(<Harness initial={FIXTURE} />)
  expect(screen.getByRole('application', { name: '워크플로우 그래프 편집' })).toBeInTheDocument()
  expect(screen.getByLabelText('분류, AI · 팀장')).toBeInTheDocument()
  expect(screen.getByLabelText('기획 확정, 사람 · 확인자')).toBeInTheDocument()
})
it('graphEditor_keyboardEnterOrSpace_opensNodePanel', async () => {
  renderWithProviders(<Harness initial={FIXTURE} />)
  const node = screen.getByLabelText('개발, AI · developer')
  node.focus()
  fireEvent.keyDown(node, { key: 'Enter' })
  expect(await screen.findByRole('heading', { level: 3, name: '개발' })).toBeInTheDocument()
  // 다른 노드로 Space
  const plan = screen.getByLabelText('기획 확정, 사람 · 확인자')
  fireEvent.keyDown(plan, { key: ' ' })
  expect(await screen.findByRole('heading', { level: 3, name: '기획 확정' })).toBeInTheDocument()
})
// WP-2091 — 빈 곳을 누르면 노드 서랍이 닫히는 대신 워크플로우 개요 서랍으로 바뀐다
it('graphEditor_keyboardOpenedPanel_paneClickSwitchesToOverview_andOpensWhenReadOnly', async () => {
  renderWithProviders(<Harness initial={FIXTURE} readOnly />)
  fireEvent.keyDown(screen.getByLabelText('분류, AI · 팀장'), { key: 'Enter' })
  expect(await screen.findByRole('heading', { level: 3, name: '분류' })).toBeInTheDocument()
  fireEvent.click(document.querySelector('.react-flow__pane')!)
  await waitFor(() => expect(screen.queryByRole('button', { name: '이름 고치기' })).toBeNull())
  expect(screen.getByRole('complementary', { name: '워크플로우 개요' })).toBeInTheDocument()
})

// Space 는 페이지 스크롤이 아니라 노드 선택으로만 쓰인다
it('graphEditor_space_preventsDefaultScroll', () => {
  renderWithProviders(<Harness initial={FIXTURE} />)
  const notPrevented = fireEvent.keyDown(screen.getByLabelText('개발, AI · developer'), { key: ' ' })
  expect(notPrevented).toBe(false)
})
// 질문 경로(가상) 노드는 패널을 열지 않지만, 그 위의 Space 도 페이지를 스크롤하지 않는다
it('graphEditor_spaceOnVirtualNode_preventsScrollWithoutOpeningPanel', async () => {
  renderWithProviders(<Harness initial={'name: 질문\nnodes:\n  work:\n    name: 작업\n    type: agent_task\n    ask: { role: owner }'} />)
  // 질문 경로 노드는 기본으로 접혀 있어(WP-2089) 펼친 뒤에 본다
  fireEvent.click(screen.getByRole('button', { name: '질문 경로' }))
  const virtualNode = await screen.findByLabelText(/질문 경로\(편집 불가\)$/)
  const notPrevented = fireEvent.keyDown(virtualNode, { key: ' ' })
  expect(notPrevented).toBe(false)
  expect(screen.queryByRole('button', { name: '이름 고치기' })).toBeNull()
})
// 떠 있는 도구 패널은 ReactFlow 가 쓰는 키(Space·화살표·Delete/Backspace)만 막고, 나머지 키는 앱 전역 단축키에 닿게 둔다
it('graphEditor_floatingPanelKeys_onlyReactFlowKeysStopped', () => {
  renderWithProviders(<Harness initial={FIXTURE} />)
  const zoom = screen.getByRole('button', { name: '확대' })
  const seen: string[] = []
  const spy = (event: KeyboardEvent) => seen.push(event.key)
  document.addEventListener('keydown', spy)
  for (const key of [' ', 'ArrowLeft', 'ArrowDown', 'Delete', 'Backspace', 'Escape', 'k']) fireEvent.keyDown(zoom, { key })
  document.removeEventListener('keydown', spy)
  expect(seen).toEqual(['Escape', 'k'])
})
// Esc 는 선택을 풀고 패널도 닫는다
it('graphEditor_escapeOnNode_closesPanel', async () => {
  renderWithProviders(<Harness initial={FIXTURE} />)
  const node = screen.getByLabelText('개발, AI · developer')
  fireEvent.keyDown(node, { key: 'Enter' })
  expect(await screen.findByRole('heading', { level: 3, name: '개발' })).toBeInTheDocument()
  fireEvent.keyDown(node, { key: 'Escape' })
  await waitFor(() => expect(screen.queryByRole('button', { name: '이름 고치기' })).toBeNull())
})
// 「+ 노드」 메뉴가 열려 있을 때 Esc 는 메뉴만 닫는다 — 위로 올라가 열려 있던 노드 편집 패널까지 닫으면 안 된다
it('graphEditor_escapeInAddNodeMenu_closesMenuKeepsPanel', async () => {
  const user = userEvent.setup()
  renderWithProviders(<Harness initial={FIXTURE} />)
  fireEvent.keyDown(screen.getByLabelText('개발, AI · developer'), { key: 'Enter' })
  expect(await screen.findByRole('heading', { level: 3, name: '개발' })).toBeInTheDocument()
  await user.click(screen.getByRole('button', { name: '+ 노드' }))
  expect(await screen.findByRole('menu')).toBeInTheDocument()
  // Radix 메뉴가 Esc 를 소비하고, 패널 닫기 Esc 는 포커스가 노드 안일 때만 동작한다(메뉴는 포털) — 회귀 방지
  await user.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
  expect(screen.getByRole('heading', { level: 3, name: '개발' })).toBeInTheDocument()
})

// WP-2089 — 질문 경로(ask 줄임)와 공통 오류 처리(onError 3개가 모두 triage)를 가진 작은 흐름
const RECOVERY = `schema: genia/workflow@1
name: 복구 흐름
roles:
  lead: { name: 팀장 }
  owner: { name: 확인자 }

nodes:
  start: { type: start }
  triage:
    type: agent_task
    name: 분류
    role: lead
    outcomes:
      ready: { to: dev }
  dev:
    type: agent_task
    name: 개발
    role: lead
    ask: { role: owner }
    onError: { to: triage }
    outcomes:
      submitted: { to: review }
  review:
    type: agent_task
    name: 리뷰
    role: lead
    onError: { to: triage }
    outcomes:
      merged: { to: pick }
  pick:
    type: decision
    name: 고르기
    conditions:
      - { when: { context: review.ok, equals: true }, to: qa }
    default: done
  qa:
    type: agent_task
    name: 검증
    role: lead
    onError: { to: triage }
    outcomes:
      ok: { to: done }
  done: { type: end, name: 끝 }

start:
  - { when: { assigneeRole: lead }, to: triage }
`

/** ReactFlow 노드 감싸개(data-id)를 찾는다. */
function flowNode(key: string) {
  return document.querySelector<HTMLElement>(`.react-flow__node[data-id="${key}"]`)
}

it('shapes_decisionDiamond_startEndCircle', () => {
  renderWithProviders(<Harness initial={RECOVERY} />)
  expect(flowNode('start')!.querySelector('[data-shape="circle"]')).not.toBeNull()
  expect(flowNode('done')!.querySelector('[data-shape="circle"]')).not.toBeNull()
  expect(flowNode('pick')!.querySelector('[data-shape="diamond"]')).not.toBeNull()
  expect(flowNode('dev')!.querySelector('[data-shape="card"]')).not.toBeNull()
  // 이름은 모양 오른쪽에 그대로 보인다
  expect(within(flowNode('pick')!).getByText('고르기')).toBeInTheDocument()
})

it('askCollapsed_byDefault_showsIconHidesQuestionNode', () => {
  renderWithProviders(<Harness initial={RECOVERY} />)
  expect(within(flowNode('dev')!).getByLabelText(ASK_TIP)).toHaveAttribute('title', ASK_TIP)
  expect(document.querySelector('.react-flow__node[data-id$="_ask"]')).toBeNull()
  expect(screen.getByRole('button', { name: '질문 경로' })).toHaveAttribute('aria-pressed', 'false')
})

it('askToggle_showsQuestionNodes', async () => {
  // 읽기 전용이어도 보기 토글은 켤 수 있다
  renderWithProviders(<Harness initial={RECOVERY} readOnly />)
  const toggle = screen.getByRole('button', { name: '질문 경로' })
  expect(toggle).toBeEnabled()
  fireEvent.click(toggle)
  expect(toggle).toHaveAttribute('aria-pressed', 'true')
  await waitFor(() => expect(flowNode('dev_ask')).not.toBeNull())
})

// 질문 경로 토글은 켜지면 디자인 시스템의 「토글 켜짐」 클래스(TOGGLE_ON_CLASS)를 붙여 켜짐을 보인다(WP-2090 리뷰 반려)
it('askToggle_onShowsToggleOnClass_offRemovesIt', () => {
  renderWithProviders(<Harness initial={RECOVERY} />)
  const toggle = screen.getByRole('button', { name: '질문 경로' })
  // WP-2188: 채움 색(bg-primary/N)은 TOGGLE_ON_SOLID_CLASS 의 불투명 바탕 + 틴트 이미지로 바뀌므로(tailwind-merge 가 색 토큰을 덮는다) 채움 토큰은 뺀다
  const onTokens = TOGGLE_ON_CLASS.split(' ').filter((t) => !/(^|:)(hover:)?bg-primary/.test(t))
  fireEvent.click(toggle)
  expect(toggle).toHaveAttribute('aria-pressed', 'true')
  for (const token of onTokens) expect(toggle).toHaveClass(token)
  // 틴트 퍼센트의 대비는 actionTokens.test 가 TOGGLE_ON_SOLID_CLASS 를 직접 재므로 여기서는 클래스가 붙었는지만 본다
  const solidTokens = TOGGLE_ON_SOLID_CLASS.split(' ')
  for (const token of solidTokens) expect(toggle).toHaveClass(token)
  // 다시 누르면 꺼짐 — 켜짐 클래스가 남지 않아야 한다
  fireEvent.click(toggle)
  expect(toggle).toHaveAttribute('aria-pressed', 'false')
  for (const token of onTokens) expect(toggle).not.toHaveClass(token)
  // 불투명 바탕(bg-popover)은 꺼짐에도 있으니 켜짐 틴트 이미지만 사라졌는지 본다
  for (const token of solidTokens.filter((t) => t.includes('color-mix'))) expect(toggle).not.toHaveClass(token)
})

it('commonError_badgeAndLegend_noEdges', async () => {
  renderWithProviders(<Harness initial={RECOVERY} />)
  expect(within(flowNode('triage')!).getByText('↺ 모든 단계에서')).toBeInTheDocument()
  expect(within(flowNode('dev')!).queryByText('↺ 모든 단계에서')).not.toBeInTheDocument()
  expect(screen.getByText('막힌 단계는 실행 조치에서 「분류」로 되돌릴 수 있음')).toBeInTheDocument()
  // 다른 선은 그려지는데(양성 대조) 공통 목적지로 가는 「오류」 선만 없다
  expect(await screen.findByText('submitted')).toBeInTheDocument()
  // 범례에도 「오류」가 있으므로 선 라벨 층에서만 본다(WP-2184)
  expect(within(document.querySelector<HTMLElement>('.react-flow__edgelabel-renderer')!).queryByText('오류')).not.toBeInTheDocument()
})

it('legend_showsProgressAndBack', () => {
  renderWithProviders(<Harness initial={FIXTURE} />)
  expect(screen.getByText('진행')).toBeInTheDocument()
  expect(screen.getByText('되돌림')).toBeInTheDocument()
  // 공통 오류 처리가 없으면 복구 줄은 없다
  expect(screen.queryByText(/막힌 단계는 실행 조치에서/)).not.toBeInTheDocument()
})

// WP-2190: 좁은 폭에서는 범례가 카드 대신 「범례」 단추 + 팝오버로 접힌다
it('legend_narrow_toggle_opensAndCloses', async () => {
  const user = userEvent.setup()
  renderWithProviders(<Harness initial={FIXTURE} />)
  const toggle = screen.getByRole('button', { name: '범례' })
  expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await user.click(toggle)
  expect(toggle).toHaveAttribute('aria-expanded', 'true')
  const popover = await screen.findByTestId('workflow-graph-legend-popover')
  expect(within(popover).getByText('진행')).toBeInTheDocument()
  expect(within(popover).getByText('되돌림')).toBeInTheDocument()
  await user.click(toggle)
  await waitFor(() => expect(screen.queryByTestId('workflow-graph-legend-popover')).not.toBeInTheDocument())
})

it('legend_narrow_showsRecoveryHint', async () => {
  const user = userEvent.setup()
  renderWithProviders(<Harness initial={RECOVERY} />)
  await user.click(screen.getByRole('button', { name: '범례' }))
  const popover = await screen.findByTestId('workflow-graph-legend-popover')
  expect(within(popover).getByText('막힌 단계는 실행 조치에서 「분류」로 되돌릴 수 있음')).toBeInTheDocument()
})

it('legend_narrow_escape_closesAndRestoresFocus', async () => {
  const user = userEvent.setup()
  renderWithProviders(<Harness initial={FIXTURE} />)
  const toggle = screen.getByRole('button', { name: '범례' })
  await user.click(toggle)
  await screen.findByTestId('workflow-graph-legend-popover')
  await user.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByTestId('workflow-graph-legend-popover')).not.toBeInTheDocument())
  expect(toggle).toHaveFocus()
})

// WP-2190 리뷰: 범례 단추에서 Space 가 감싸개 밖(React Flow)으로 새지 않는다
it('legend_toggle_spaceKey_doesNotBubble', () => {
  const outer = vi.fn()
  // React 합성 이벤트는 루트에서 처리되므로 바깥 감싸개도 React onKeyDown 으로 걸어 전파를 본다
  renderWithProviders(<div onKeyDown={outer}><Harness initial={FIXTURE} /></div>)
  const toggle = screen.getByTestId('workflow-graph-legend-toggle')
  fireEvent.keyDown(toggle, { key: ' ' })
  expect(outer).not.toHaveBeenCalled()
})

// WP-2190 리뷰: 연 채 캔버스가 넓어져 단추가 숨으면(그려진 상자 없음) 팝오버를 닫는다 — 숨기기만 하면 다시 좁아질 때 저절로 다시 뜬다
it('legend_popoverClosesWhenToggleHidden', async () => {
  const user = userEvent.setup()
  // 범례 단추 감싸개를 관찰하는 ResizeObserver 콜백만 모은다(Radix 가 만드는 관찰자는 건드리지 않는다)
  const watched: Array<{ target: Element; cb: ResizeObserverCallback; self: ResizeObserver }> = []
  const Original = globalThis.ResizeObserver
  globalThis.ResizeObserver = class {
    private cb: ResizeObserverCallback
    constructor(cb: ResizeObserverCallback) { this.cb = cb }
    observe(target: Element) { watched.push({ target, cb: this.cb, self: this as unknown as ResizeObserver }) }
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
  try {
    renderWithProviders(<Harness initial={FIXTURE} />)
    const toggle = screen.getByTestId('workflow-graph-legend-toggle')
    await user.click(toggle)
    await screen.findByTestId('workflow-graph-legend-popover')
    // 단추 바로 위 감싸개(@xl/canvas:hidden)를 보는 관찰자 — 편집기 루트 관찰자(폭 판정)는 빼야 한다
    const mine = watched.filter((w) => w.target === toggle.parentElement)
    expect(mine.length).toBeGreaterThan(0)
    // 넓어져 감싸개가 display:none 이 되면 관찰 상자 폭이 0 으로 온다
    act(() => { for (const w of mine) w.cb([{ target: w.target, contentRect: { width: 0, height: 0 } } as unknown as ResizeObserverEntry], w.self) })
    await waitFor(() => expect(screen.queryByTestId('workflow-graph-legend-popover')).not.toBeInTheDocument())
  } finally {
    globalThis.ResizeObserver = Original
  }
})

it('backEdge_markedWithWarning', async () => {
  renderWithProviders(<Harness initial={FIXTURE} />)
  // FIXTURE 의 revise(기획 확정 → 분류)는 위로 되돌아가는 선이다
  const revise = await screen.findByText('revise')
  expect(revise.closest('[data-back]')).toHaveAttribute('data-back', 'true')
  expect(screen.getByText('submitted').closest('[data-back]')).toHaveAttribute('data-back', 'false')
})

it('autoLayout_undo_restoresPreviousYaml', async () => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness initial={RECOVERY} onYaml={onYaml} />)
  expect(screen.queryByRole('button', { name: '실행 취소' })).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '자동 정렬' }))
  await waitFor(() => expect(onYaml).toHaveBeenCalledTimes(1))
  expect(doc(onYaml.mock.lastCall![0]).layout.triage).toBeDefined()
  fireEvent.click(await screen.findByRole('button', { name: '실행 취소' }))
  expect(onYaml.mock.lastCall![0]).toBe(RECOVERY)
  expect(screen.queryByRole('button', { name: '실행 취소' })).not.toBeInTheDocument()
})

it('undoAutoLayout_hiddenAfterOtherEdit', async () => {
  renderWithProviders(<Harness initial={RECOVERY} />)
  fireEvent.click(screen.getByRole('button', { name: '자동 정렬' }))
  expect(await screen.findByRole('button', { name: '실행 취소' })).toBeInTheDocument()
  clickNode('dev')
  await renameNode('개발2')
  await waitFor(() => expect(screen.queryByRole('button', { name: '실행 취소' })).not.toBeInTheDocument())
})

it('autoLayout_twice_undoStillRestoresOriginal', async () => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness initial={RECOVERY} onYaml={onYaml} />)
  fireEvent.click(screen.getByRole('button', { name: '자동 정렬' }))
  await waitFor(() => expect(onYaml).toHaveBeenCalledTimes(1))
  // 첫 정렬이 반영된 뒤에 다시 누른다 — 진행 중에 누른 것은 무시되기 때문
  fireEvent.click(screen.getByRole('button', { name: '자동 정렬' }))
  await waitFor(() => expect(onYaml).toHaveBeenCalledTimes(2))
  fireEvent.click(await screen.findByRole('button', { name: '실행 취소' }))
  expect(onYaml.mock.lastCall![0]).toBe(RECOVERY)
})

it('showAsk_nodesAreNotDraggable', async () => {
  const { container } = renderWithProviders(<Harness initial={RECOVERY} />)
  const node = () => container.querySelector('.react-flow__node[data-id="dev"]')!
  await waitFor(() => expect(node()).toHaveClass('draggable'))
  fireEvent.click(screen.getByRole('button', { name: '질문 경로' }))
  await waitFor(() => expect(node()).not.toHaveClass('draggable'))
})

it('showAsk_collapse_closesPanelOfHiddenQuestionNode', async () => {
  // 실제 질문 노드(dev_ask)를 펼친 보기에서 골랐다가 접으면 보이지 않는 노드의 패널이 남지 않는다
  renderWithProviders(<Harness initial={addAskPath(RECOVERY, 'dev')} />)
  fireEvent.click(screen.getByRole('button', { name: '질문 경로' }))
  await waitFor(() => expect(flowNode('dev_ask')).not.toBeNull())
  fireEvent.click(within(flowNode('dev_ask')!).getByText('개발 질문 답변'))
  expect(await screen.findByRole('heading', { level: 3, name: '개발 질문 답변' })).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '질문 경로' }))
  await waitFor(() => expect(screen.queryByRole('button', { name: '이름 고치기' })).toBeNull())
})

it('addNode_whileShowAsk_usesCollapsedPositions', async () => {
  // 펼친 보기의 좌표는 보기 전용이다 — 새 노드의 저장 좌표는 접은 배치의 가장 아래 노드 밑으로 정한다
  const onYaml = vi.fn()
  const laid = autoLayout(RECOVERY)
  renderWithProviders(<Harness initial={laid} onYaml={onYaml} />)
  fireEvent.click(screen.getByRole('button', { name: '질문 경로' }))
  await userEvent.click(screen.getByRole('button', { name: '+ 노드' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: '사람 차례' }))
  const collapsed = [...placeNodes((parseWorkflowGraph(laid) as { graph: WorkflowGraph }).graph).positions.values()]
  const at = doc(onYaml.mock.lastCall![0]).layout.human_1
  expect(at.y).toBe(Math.max(...collapsed.map((p) => p.y)) + 64 + 64)
  expect(at.x).toBe(Math.min(...collapsed.map((p) => p.x)))
})

it('backEdge_strokeAndArrowUseWarningText', async () => {
  const { container } = renderWithProviders(<Harness initial={FIXTURE} />)
  await screen.findByText('revise')
  const path = container.querySelector('[data-back="true"] path.react-flow__edge-path')
  expect(path?.getAttribute('style')).toContain('var(--warning-text)')
  // 화살촉 마커 id·정의에 되돌림 색이 실려 있다
  expect(container.innerHTML).toContain('color=var(--warning-text)')
})

it('editor_legacyLeftRightLayout_edgesUseSideHandles', () => {
  // 옛 좌→우 좌표가 저장된 YAML — 그려지는 자리는 저장 좌표라 두 노드의 상대 위치(가로)로 변을 골라야 한다
  const legacy = FIXTURE + `layout:
  start: { x: 0, y: 0 }
  triage: { x: 240, y: 0 }
  dev: { x: 480, y: 0 }
  plan_ok: { x: 720, y: 0 }
  done: { x: 960, y: 0 }
`
  const parsed = parseWorkflowGraph(legacy)
  if ('error' in parsed) throw new Error(parsed.error)
  const { positions, view } = placeNodes(parsed.graph, { showAsk: false })
  const layout = computeGraphLayout(view)
  const laid = layout.edges.find((e) => e.from === 'start' && e.to === 'triage')!
  expect(drawnEdge(laid, positions, layout)).toMatchObject({ sourceHandle: 's-right', targetHandle: 's-left' })
  // 편집기가 실제로 그린 선 — 저장 좌표가 옛 배치라 대체 경로(손잡이를 잇는 베지어 곡선)를 쓰므로 선이 start 의 오른쪽 변에서 시작한다
  renderWithProviders(<Harness initial={legacy} />)
  const edge = [...document.querySelectorAll('.react-flow__edge')].find((e) => e.getAttribute('data-id')?.startsWith('start->triage'))
  const d = edge?.querySelector('path')?.getAttribute('d') ?? ''
  // 시작 원의 오른쪽 변(x = SHAPE_SIZE 근처, y = 원 가운데)에서 나가 triage 의 왼쪽 변(x = 240 근처, y = 카드 가운데)으로 들어온다
  // WP-2184 리뷰 후속: 옛 저장 좌표에서도 꺾은선(L)이 아니라 곡선(C)이다 — 「선은 부드러운 곡선」이 자동 정렬을 다시 누르지 않아도 보인다
  expect(d.startsWith(`M${SHAPE_SIZE + 0.5},${SHAPE_SIZE / 2} C`)).toBe(true)
  expect(d).not.toContain('L')
  expect(d).toMatch(/ 239\.5,32$/)
})

it('legend_showsGrayDashed', () => {
  renderWithProviders(<Harness initial={FIXTURE} />)
  expect(within(screen.getByTestId('workflow-graph-legend')).getByText('오류').querySelector('line')).toHaveAttribute('stroke-dasharray', '5 4')
})

// WP-2184 — 질문 경로를 펼친 RECOVERY 를 그리고 dev ↔ dev_ask 선의 DOM 요소를 찾는다
async function renderAskShown() {
  const r = renderWithProviders(<Harness initial={RECOVERY} />)
  fireEvent.click(screen.getByRole('button', { name: '질문 경로' }))
  await waitFor(() => expect(flowNode('dev_ask')).not.toBeNull())
  const edgeEl = (from: string, to: string) => {
    const e = captured.props!.edges!.find((x) => x.source === from && x.target === to)
    expect(e, `${from} → ${to} 선`).toBeDefined()
    return document.querySelector<HTMLElement>(`.react-flow__edge[data-id="${e!.id}"]`)!
  }
  return { ...r, edgeEl }
}

it('questionNode_rendersPill', async () => {
  await renderAskShown()
  const pill = flowNode('dev_ask')!.querySelector('[data-shape="pill"]')!
  expect(pill).not.toBeNull()
  for (const cls of ['rounded-full', 'border-dashed', 'text-muted-foreground']) expect(pill).toHaveClass(cls)
  // 사람 아이콘(lucide User)과 잘리는 이름
  expect(pill.querySelector('svg.lucide-user')).not.toBeNull()
  expect(within(pill as HTMLElement).getByText('개발 질문 답변')).toHaveClass('truncate')
  // 그려진 크기는 배치 계산의 알약 크기(높이 40)와 같다 — 카드 크기(64)가 아니다
  expect((pill as HTMLElement).style.height).toBe('40px')
})

// WP-2750 — 질문 알약 이름에도 카드와 같은 값(화면 글자)의 title 을 붙인다
it('questionPill_longName_titleShowsFullName', async () => {
  const LONG = '이름'.repeat(30)
  // dev_ask 를 실제 YAML 노드로 만든 문서여야 서랍이 열린다(파생 질문 노드는 서랍을 열지 않는다)
  renderWithProviders(<Harness initial={addAskPath(RECOVERY, 'dev')} />)
  fireEvent.click(screen.getByRole('button', { name: '질문 경로' }))
  await waitFor(() => expect(flowNode('dev_ask')).not.toBeNull())
  fireEvent.click(within(flowNode('dev_ask')!).getByText('개발 질문 답변'))
  expect(await screen.findByRole('heading', { level: 3, name: '개발 질문 답변' })).toBeInTheDocument()
  await renameNode(LONG)
  const pill = flowNode('dev_ask')!.querySelector<HTMLElement>('[data-shape="pill"]')!
  const nameSpan = within(pill).getByText(LONG)
  expect(nameSpan).toHaveClass('truncate')
  expect(nameSpan).toHaveAttribute('title', LONG)
})

it('questionEdge_thinMutedDotted', async () => {
  const { edgeEl } = await renderAskShown()
  const g = edgeEl('dev', 'dev_ask').querySelector('[data-question]')!
  expect(g).toHaveAttribute('data-question', 'true')
  const style = g.querySelector('path.react-flow__edge-path')!.getAttribute('style') ?? ''
  expect(style).toMatch(/stroke-width: 1(px)?;/)
  expect(style).toContain('stroke: var(--muted-foreground)')
  expect(style).toContain('stroke-dasharray: 2 3')
  // 메인 선은 질문 선이 아니다
  expect(edgeEl('dev', 'review').querySelector('[data-question]')).toHaveAttribute('data-question', 'false')
})

it('returnEdge_hasNoLabel', async () => {
  await renderAskShown()
  const labels = document.querySelector<HTMLElement>('.react-flow__edgelabel-renderer')!
  expect(within(labels).getByText('질문')).toHaveClass('text-muted-foreground')
  expect(within(labels).queryByText('돌아가기')).toBeNull()
  expect(screen.queryByText('답변 · 돌아가기')).toBeNull()
})

it('routedEdge_curvedPath', async () => {
  const { edgeEl } = await renderAskShown()
  const d = edgeEl('dev', 'review').querySelector('path.react-flow__edge-path')!.getAttribute('d') ?? ''
  expect(d).toContain('C')
  expect(d).not.toContain(' L ')
})

it('legend_hasQuestionEntry', () => {
  renderWithProviders(<Harness initial={FIXTURE} />)
  const legend = screen.getByTestId('workflow-graph-legend')
  for (const name of ['진행', '되돌림', '오류', '질문']) expect(within(legend).getByText(name)).toBeInTheDocument()
  expect(within(legend).queryByText('질문·오류')).toBeNull()
  // 질문 줄은 가는 흐린 점선(2 3)이다
  const q = within(legend).getByText('질문').querySelector('line')!
  expect(q).toHaveAttribute('stroke-dasharray', '2 3')
  expect(q).toHaveAttribute('stroke-width', '1')
})

it('card_handlesHolderNotOverflowHidden_textWrapperIs', () => {
  renderWithProviders(<Harness initial={FIXTURE} />)
  const card = flowNode('dev')!.querySelector('[data-shape="card"]')!
  const handle = card.querySelector('.react-flow__handle')!
  // 손잡이를 가진 바깥 상자는 자르지 않고, 글자 줄을 감싼 안쪽 상자만 자른다
  expect(handle.parentElement).toBe(card)
  expect(card.className).not.toContain('overflow-hidden')
  const wrapper = screen.getByText('개발', { selector: 'span.truncate' }).closest('.overflow-hidden')
  expect(wrapper).not.toBeNull()
  expect(wrapper).not.toBe(card)
  expect(card.contains(wrapper)).toBe(true)
})

// WP-2188: 떠 있는 상자(배율 패널·범례·미니맵)는 다크의 반투명 --card 가 아니라 불투명 bg-popover 를 입는다
it('floatingSurfaces_useOpaquePopover', () => {
  renderWithProviders(<Harness initial={FIXTURE} />)
  expect(screen.getByTestId('workflow-graph-zoom')).toHaveClass('bg-popover')
  expect(screen.getByTestId('workflow-graph-legend')).toHaveClass('bg-popover')
  // 좁은 폭의 「범례」 단추도 불투명 바탕 + 터치 40px(WP-2190)
  expect(screen.getByTestId('workflow-graph-legend-toggle')).toHaveClass('bg-popover', 'size-10')
  expect(screen.getByTestId('workflow-graph-canvas').querySelector('.react-flow__minimap')).toHaveClass('!bg-popover')
  for (const el of [screen.getByTestId('workflow-graph-zoom'), screen.getByTestId('workflow-graph-legend')]) expect(el.className).not.toMatch(/bg-card|gradient/)
})

it('legend_doesNotBlockPointer', () => {
  renderWithProviders(<Harness initial={FIXTURE} />)
  expect(screen.getByTestId('workflow-graph-legend').closest('div.absolute')!.className).toContain('pointer-events-none')
})

it('backEdge_savedLeftRightLayout_forwardEdgeIsNotBack', async () => {
  const legacy = FIXTURE + `layout:
  start: { x: 0, y: 0 }
  triage: { x: 240, y: 0 }
  dev: { x: 480, y: 0 }
  plan_ok: { x: 720, y: 0 }
  done: { x: 960, y: 0 }
`
  renderWithProviders(<Harness initial={legacy} />)
  // 옛 좌→우 배치에서는 어느 선도 위로 가지 않는다 — dagre 층으로 되돌림이라 하지 않는다
  expect((await screen.findByText('submitted')).closest('[data-back]')).toHaveAttribute('data-back', 'false')
  expect(screen.getByText('revise').closest('[data-back]')).toHaveAttribute('data-back', 'false')
})

it('backEdge_savedTargetAboveSource_isBack', async () => {
  // dev 가 triage 위에 그려져 있으면 triage → dev 선은 위로 되돌아간다
  const saved = FIXTURE + `layout:
  start: { x: 0, y: 0 }
  triage: { x: 0, y: 300 }
  dev: { x: 0, y: 100 }
  plan_ok: { x: 0, y: 500 }
  done: { x: 0, y: 700 }
`
  const { container } = renderWithProviders(<Harness initial={saved} />)
  expect((await screen.findByText('ready')).closest('[data-back]')).toHaveAttribute('data-back', 'true')
  expect(container.querySelector('[data-back="true"] path.react-flow__edge-path')?.getAttribute('style')).toContain('var(--warning-text)')
})

// 손잡이는 자리마다 s-* 하나뿐이다 — 같은 자리에 t-* 를 겹치면 느슨한 모드가 연결 불가 쪽을 잡는다(WP-2089)
it('handles_onlyOneSourceHandlePerSide_onEveryShape', () => {
  // 카드·마름모(decision)·원(start/end)이 모두 들어 있는 그래프 — RECOVERY 는 decision(pick)을 가진다
  const { container } = renderWithProviders(<Harness initial={RECOVERY} />)
  for (const shape of ['card', 'diamond', 'circle']) {
    const node = container.querySelector(`[data-shape="${shape}"]`)
    // 모양이 없어 검사가 건너뛰어지지 않게 한다
    expect(node, `${shape} 모양 노드`).not.toBeNull()
    const ids = [...node!.closest('.react-flow__node')!.querySelectorAll('.react-flow__handle')].map((h) => h.getAttribute('data-handleid'))
    expect(ids.sort()).toEqual(['s-bottom', 's-left', 's-right', 's-top'])
  }
  // 마름모·원의 위·아래 손잡이는 상자 가운데가 아니라 도형 가운데 x(SHAPE_SIZE / 2), 오른쪽은 도형 오른쪽 변(SHAPE_SIZE)에 놓인다
  for (const shape of ['diamond', 'circle']) {
    const wrap = container.querySelector(`[data-shape="${shape}"]`)!.closest('.react-flow__node')!
    const left = (id: string) => wrap.querySelector<HTMLElement>(`[data-handleid="${id}"]`)!.style.left
    expect(left('s-top'), `${shape} 위`).toBe(`${SHAPE_SIZE / 2}px`)
    expect(left('s-bottom'), `${shape} 아래`).toBe(`${SHAPE_SIZE / 2}px`)
    expect(left('s-right'), `${shape} 오른쪽`).toBe(`${SHAPE_SIZE}px`)
  }
})

// 느슨한 연결 모드의 대체 동작 고정 — 모든 선의 출발·도착 손잡이 id 가 그려진 노드에 실제로 있어야 한다(선 끝이 사라지지 않는다). 손잡이가 s-* 하나뿐이라는 것은 위 테스트가 확인한다
it('edges_endpointHandleIdsExistOnRenderedNodes', () => {
  const { container } = renderWithProviders(<Harness initial={FIXTURE} />)
  const edges = captured.props!.edges!
  expect(edges.length).toBeGreaterThan(0)
  const handlesOf = (id: string) =>
    [...container.querySelector(`.react-flow__node[data-id="${id}"]`)!.querySelectorAll('[data-handleid]')].map((h) => h.getAttribute('data-handleid'))
  for (const e of edges) {
    expect(handlesOf(e.source), `${e.id} 출발`).toContain(e.sourceHandle)
    expect(handlesOf(e.target), `${e.id} 도착`).toContain(e.targetHandle)
  }
})

it('reactFlow_usesLooseConnectionMode', () => {
  renderWithProviders(<Harness initial={FIXTURE} />)
  expect(captured.props?.connectionMode).toBe(ConnectionMode.Loose)
})

it.each(['s-top', 's-left'])('onConnect_dropOnHandle_%s_keepsDirectionFromStartNode', (targetHandle) => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness initial={FIXTURE} onYaml={onYaml} />)
  captured.props!.onConnect!({ source: 'triage', target: 'done', sourceHandle: 's-right', targetHandle })
  const out = doc(onYaml.mock.lastCall![0])
  expect(Object.values(out.nodes.triage.outcomes).map((o) => (o as { to: string }).to)).toContain('done')
  expect(out.nodes.done.outcomes).toBeUndefined()
})

it('onConnect_selfConnection_refusedWithToast', () => {
  toastInfo.mockClear()
  const onYaml = vi.fn()
  renderWithProviders(<Harness initial={FIXTURE} onYaml={onYaml} />)
  captured.props!.onConnect!({ source: 'dev', target: 'dev', sourceHandle: 's-right', targetHandle: 's-top' })
  expect(onYaml).not.toHaveBeenCalled()
  expect(toastInfo).toHaveBeenCalledWith(REFUSE_SELF)
})

// WP-2090 — 도구는 캔버스 위에 뜨고, 미니맵이 함께 있다
it('floatingTools_render_inCanvas', () => {
  renderWithProviders(<Harness initial={FIXTURE} />)
  const canvas = screen.getByTestId('workflow-graph-canvas')
  for (const name of ['+ 노드', '자동 정렬', '질문 경로', '축소', '확대', '맞춤']) {
    expect(within(canvas).getByRole('button', { name })).toBeInTheDocument()
  }
})

it('minimap_rendered', () => {
  renderWithProviders(<Harness initial={FIXTURE} />)
  expect(screen.getByTestId('workflow-graph-canvas').querySelector('.react-flow__minimap')).not.toBeNull()
})

it('readOnly_disablesFloatingTools', () => {
  renderWithProviders(<Harness initial={FIXTURE} readOnly />)
  expect(screen.getByRole('button', { name: '+ 노드' })).toBeDisabled()
  expect(screen.getByRole('button', { name: '자동 정렬' })).toBeDisabled()
  for (const name of ['질문 경로', '축소', '확대', '맞춤']) expect(screen.getByRole('button', { name })).toBeEnabled()
})

// WP-2188 리뷰 — 다크에서 꺼진 도구 단추도 배경이 불투명해야 한다(Button 기본 disabled:opacity-50 이 배경을 반투명하게 만들어 밝은 노드 글자가 비침).
// 다크 꺼짐은 muted 글자색으로 보이고, 라이트는 앱 공통 opacity-50 을 그대로 쓴다
it('readOnly_disabledToolButtons_stayOpaque', () => {
  renderWithProviders(<Harness initial={FIXTURE} readOnly />)
  for (const name of ['+ 노드', '자동 정렬']) {
    const b = screen.getByRole('button', { name })
    expect(b).toBeDisabled()
    expect(b).toHaveClass('dark:disabled:opacity-100')
    expect(b).toHaveClass('dark:disabled:text-muted-foreground')
    expect(b).not.toHaveClass('disabled:opacity-100')
  }
})

// WP-2178 — 캔버스 도구는 한 겹(바깥 상자 없이 단추마다 카드 배경·그림자), 맞춤은 위 여백을 남기고, 단추는 좁은 폭에서 터치 크기
it('graphTools_singleLayer', () => {
  renderWithProviders(<Harness initial={FIXTURE} />)
  const tools = screen.getByTestId('workflow-graph-tools')
  for (const c of ['border', 'bg-card', 'p-1', 'shadow-sm']) expect(tools.classList.contains(c)).toBe(false)
  const buttons = within(tools).getAllByRole('button')
  expect(buttons.length).toBeGreaterThan(0)
  for (const b of buttons) {
    // WP-2188: 불투명 bg-popover — 다크에서도 뒤의 노드가 비치지 않는다(outline 의 dark 배경도 덮는다)
    for (const c of ['bg-popover', 'dark:bg-popover', 'dark:hover:bg-popover', 'shadow-sm']) expect(b.classList.contains(c)).toBe(true)
  }
})

it('graphTools_singleRow_noWrap', () => {
  renderWithProviders(<Harness initial={FIXTURE} />)
  const tools = screen.getByTestId('workflow-graph-tools')
  expect(tools.classList.contains('flex-nowrap')).toBe(true)
  expect(tools.classList.contains('overflow-x-auto')).toBe(true)
  expect(tools.classList.contains('flex-wrap')).toBe(false)
  for (const b of within(tools).getAllByRole('button')) expect(b.classList.contains('shrink-0')).toBe(true)
})

it('graphTools_askToggleOn_winsInDark', async () => {
  renderWithProviders(<Harness initial={FIXTURE} />)
  const ask = screen.getByRole('button', { name: '질문 경로' })
  await userEvent.click(ask)
  // 켜짐 채움은 불투명 bg-popover 위 틴트 이미지로 — 카드·accent 틴트(TOOL_BUTTON_CLASS)로 돌아가지 않는다
  expect(ask.classList.contains('dark:bg-popover')).toBe(true)
  for (const token of TOGGLE_ON_SOLID_CLASS.split(' ')) expect(ask.classList.contains(token)).toBe(true)
  expect(ask.classList.contains('hover:bg-[image:linear-gradient(var(--accent),var(--accent))]')).toBe(false)
})

it('graphFit_reservesTopForTools', () => {
  expect(FIT_VIEW_OPTIONS.padding).toEqual({ top: '64px', right: '24px', bottom: '72px', left: '24px' })
  expect(captured.props).toBeNull()
  renderWithProviders(<Harness initial={FIXTURE} />)
  // WP-2282 — 처음 맞춤 옵션은 여백 그대로에 배율 0.8~1.2, ReactFlow 의 minZoom·maxZoom 은 손 조작용 0.2·2 그대로
  const props = captured.props as { fitViewOptions?: unknown; minZoom?: number; maxZoom?: number } | null
  expect(props?.fitViewOptions).toBe(INITIAL_FIT_VIEW_OPTIONS)
  expect(INITIAL_FIT_VIEW_OPTIONS.padding).toEqual(FIT_VIEW_OPTIONS.padding)
  expect(props?.minZoom).toBe(0.2)
  expect(props?.maxZoom).toBe(2)
})

// WP-2282 — 처음 맞춤·만지기 전 자동 다시 맞춤은 0.8~1.2, 「맞춤」 단추부터는 전체 범위(0.2~2)
it('fit_initialThenButton_usesModeRange', async () => {
  const { rerender } = renderWithProviders(<Harness initial={FIXTURE} />)
  const canvas = screen.getByTestId('workflow-graph-canvas')
  // 세로가 낮은 캔버스 — 전체 범위로 맞추면 0.8 밑으로 줄어야 그래프가 다 들어온다
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, right: 1000, bottom: 300, width: 1000, height: 300, x: 0, y: 0, toJSON: () => ({}) })
  const lastZoom = () => flowSpy.setViewport[flowSpy.setViewport.length - 1].zoom
  // (a) 노드를 잰 뒤 처음 맞춤 재계산 — 0.8~1.2 안
  flowSpy.nodesInitialized = true
  rerender(<Harness initial={FIXTURE} />) // 강제 값을 읽도록 다시 그린다 — 노드를 잰 뒤 처음 맞춤이 한 번 돈다
  expect(flowSpy.setViewport.length).toBeGreaterThan(0)
  expect(lastZoom()).toBeGreaterThanOrEqual(INITIAL_MIN_ZOOM)
  expect(lastZoom()).toBeLessThanOrEqual(INITIAL_MAX_ZOOM)
  // (b) 「맞춤」 단추 — 전체 범위라 0.8 밑으로 내려가 그래프 전체를 담는다
  // 시야를 고정해 실제 이동(애니메이션)은 하지 않는다 — jsdom 에서 d3 전환이 돌면 미니맵이 갱신 한계를 넘긴다
  flowSpy.viewport = { x: 0, y: 0, zoom: 1 }
  const beforeClick = flowSpy.setViewport.length
  fireEvent.click(within(screen.getByTestId('workflow-graph-zoom')).getByRole('button', { name: '맞춤' }))
  // WP-3290 — 누른 상태를 먼저 그리고 다음 프레임 뒤에 맞춘다
  expect(flowSpy.setViewport).toHaveLength(beforeClick)
  await waitFor(() => expect(flowSpy.setViewport.length).toBeGreaterThan(beforeClick))
  const full = lastZoom()
  expect(full).toBeLessThan(INITIAL_MIN_ZOOM)
  expect(full).toBeGreaterThanOrEqual(MIN_ZOOM)
  // (c) 그 뒤 크기 변화 자동 다시 맞춤도 전체 범위
  const before = flowSpy.setViewport.length
  resizeCanvas()
  expect(flowSpy.setViewport.length).toBeGreaterThan(before)
  expect(lastZoom()).toBe(full)
})

// WP-2282 — 노드를 다 잰 뒤(useNodesInitialized) 시야를 만지기 전이면 처음 맞춤을 한 번 다시 계산한다(큰 그래프 위쪽 정렬)
it('fit_nodesInitialized_refitsOnceUnlessTouched', () => {
  const { rerender } = renderWithProviders(<Harness initial={FIXTURE} />)
  screen.getByTestId('workflow-graph-canvas').getBoundingClientRect = () => ({ left: 0, top: 0, right: 1000, bottom: 700, width: 1000, height: 700, x: 0, y: 0, toJSON: () => ({}) })
  expect(flowSpy.setViewport).toHaveLength(0)
  flowSpy.nodesInitialized = true
  rerender(<Harness initial={FIXTURE} />)
  expect(flowSpy.setViewport).toHaveLength(1)
  // 한 번뿐 — 다시 그려도 더 맞추지 않는다
  rerender(<Harness initial={FIXTURE} />)
  expect(flowSpy.setViewport).toHaveLength(1)
})

// WP-2282 — 노드를 잰 순간 캔버스 크기가 0 이면 처음 다시 맞춤을 소진하지 않고, 크기가 생긴 뒤 다시 시도한다
it('fit_nodesInitialized_zeroRect_retriesLater', () => {
  const { rerender } = renderWithProviders(<Harness initial={FIXTURE} />)
  const canvas = screen.getByTestId('workflow-graph-canvas')
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) })
  flowSpy.nodesInitialized = true
  rerender(<Harness initial={FIXTURE} />)
  expect(flowSpy.setViewport).toHaveLength(0)
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, right: 1000, bottom: 700, width: 1000, height: 700, x: 0, y: 0, toJSON: () => ({}) })
  // 노드가 바뀌어(YAML 갱신) 효과가 다시 돈다 — 소진되지 않았으니 이번에는 맞춘다
  rerender(<Harness initial={FIXTURE + '\n# 갱신\n'} />)
  expect(flowSpy.setViewport).toHaveLength(1)
})

// WP-2282 리뷰 — 크기 변화 다시 맞춤으로 이미 맞췄으면 노드를 다 잰 뒤의 처음 맞춤을 다시 하지 않는다(뒤늦게 시야가 튀지 않게)
it('fit_resizeRefit_consumesInitialRefit', () => {
  const { rerender } = renderWithProviders(<Harness initial={FIXTURE} />)
  screen.getByTestId('workflow-graph-canvas').getBoundingClientRect = () => ({ left: 0, top: 0, right: 1000, bottom: 700, width: 1000, height: 700, x: 0, y: 0, toJSON: () => ({}) })
  resizeCanvas()
  expect(flowSpy.setViewport).toHaveLength(1)
  flowSpy.nodesInitialized = true
  rerender(<Harness initial={FIXTURE} />)
  expect(flowSpy.setViewport).toHaveLength(1)
})

// WP-2282 리뷰 — 서랍이 열린 채 노드를 다 쟀으면 그 처음 맞춤은 쓰고 넘긴다 — 서랍을 닫을 때 서랍을 연 동안의 시야를 되돌리지 않는다
it('fit_drawerOpenAtMeasure_doesNotRefitOnClose', async () => {
  const { rerender } = renderWithProviders(<Harness initial={FIXTURE} />)
  screen.getByTestId('workflow-graph-canvas').getBoundingClientRect = () => ({ left: 0, top: 0, right: 1000, bottom: 700, width: 1000, height: 700, x: 0, y: 0, toJSON: () => ({}) })
  const node = screen.getByLabelText('개발, AI · developer')
  fireEvent.keyDown(node, { key: 'Enter' })
  expect(await screen.findByRole('heading', { level: 3, name: '개발' })).toBeInTheDocument()
  flowSpy.nodesInitialized = true
  rerender(<Harness initial={FIXTURE} />)
  const afterOpen = flowSpy.setViewport.length
  fireEvent.keyDown(node, { key: 'Escape' })
  await waitFor(() => expect(screen.queryByRole('button', { name: '이름 고치기' })).toBeNull())
  expect(flowSpy.setViewport).toHaveLength(afterOpen)
})

it('fit_nodesInitialized_afterUserMove_doesNotRefit', () => {
  const { rerender } = renderWithProviders(<Harness initial={FIXTURE} />)
  screen.getByTestId('workflow-graph-canvas').getBoundingClientRect = () => ({ left: 0, top: 0, right: 1000, bottom: 700, width: 1000, height: 700, x: 0, y: 0, toJSON: () => ({}) })
  act(() => { (captured.props as unknown as { onMoveStart: (e: unknown) => void }).onMoveStart(new MouseEvent('wheel')) })
  flowSpy.nodesInitialized = true
  rerender(<Harness initial={FIXTURE} />)
  expect(flowSpy.setViewport).toHaveLength(0)
})

it('zoomBounds_minZoomIsPointTwo_fitCanShowLargeGraphs', () => {
  expect(MIN_ZOOM).toBe(0.2)
  // 세로로 긴 큰 그래프 — 하한이 0.5 였다면 0.5 에서 멈춰 다 들어오지 않던 경계
  const big = getViewportForBounds({ x: 0, y: 0, width: 400, height: 3000 }, 1000, 700, MIN_ZOOM, MAX_ZOOM, FIT_VIEW_OPTIONS.padding)
  expect(big.zoom).toBeLessThan(0.5)
  expect(big.zoom).toBeGreaterThanOrEqual(0.2)
  // 작은 그래프는 여전히 크게(상한까지) 맞춘다
  const small = getViewportForBounds({ x: 0, y: 0, width: 200, height: 100 }, 1000, 700, MIN_ZOOM, MAX_ZOOM, FIT_VIEW_OPTIONS.padding)
  expect(small.zoom).toBe(MAX_ZOOM)
})

it('graphTools_touchSize', () => {
  renderWithProviders(<Harness initial={FIXTURE} />)
  const tools = within(screen.getByTestId('workflow-graph-tools')).getAllByRole('button')
  for (const b of tools) {
    expect(b.classList.contains('h-10')).toBe(true)
    expect(b.classList.contains('@3xl/editor:h-8')).toBe(true)
  }
  const zoom = screen.getByTestId('workflow-graph-zoom')
  for (const name of ['축소', '확대']) {
    const b = within(zoom).getByRole('button', { name })
    expect(b.classList.contains('size-10')).toBe(true)
    expect(b.classList.contains('@3xl/editor:size-8')).toBe(true) // WP-3113: 최소 32×32 타깃, 도구 단추와 같은 높이
  }
  const fit = within(zoom).getByRole('button', { name: '맞춤' })
  expect(fit.classList.contains('h-10')).toBe(true)
  expect(fit.classList.contains('@3xl/editor:h-8')).toBe(true)
  // 넓은 편집기에서만 패널 여백·테두리가 없어야 단추 윗선·아랫선이 도구 줄과 같다 — 좁은 편집기는 테두리·여백을 그대로 둔다
  expect(zoom).toHaveClass('@3xl/editor:p-0', '@3xl/editor:border-0')
  expect(zoom.classList.contains('p-0')).toBe(false)
  expect(zoom.classList.contains('border-0')).toBe(false)
})

// WP-2091·WP-2179 — 노드 서랍 머리: 종류 아이콘·이름 제목, 탭 셋(설정·흐름·실행). 닫기 단추와 Esc 로 닫힌다
it('nodeDrawer_header_showsNameKeyAndTabs', async () => {
  renderWithProviders(<Harness initial={FIXTURE} />)
  clickNode('dev')
  const drawer = await screen.findByRole('complementary', { name: '노드 설정' })
  expect(within(drawer).getByRole('heading', { level: 3, name: '개발' })).toBeInTheDocument()
  // WP-2178 — 키는 머리에 보이지 않는다
  expect(within(drawer).queryByText('dev', { selector: 'code' })).toBeNull()
  expect(within(drawer).getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['설정', '흐름', '실행'])
  expect(within(drawer).getByRole('tab', { name: '설정' })).toHaveAttribute('aria-selected', 'true')
  fireEvent.click(within(drawer).getByRole('button', { name: '서랍 닫기' }))
  await waitFor(() => expect(screen.queryByRole('complementary', { name: '노드 설정' })).toBeNull())
  // 이름 없는 노드는 키로 제목을 단다. 서랍 안에서 Esc 를 누르면 닫힌다
  clickNode('done')
  expect(await screen.findByRole('heading', { level: 3, name: 'done' })).toBeInTheDocument()
  fireEvent.keyDown(screen.getByRole('heading', { level: 3, name: 'done' }), { key: 'Escape' })
  await waitFor(() => expect(screen.queryByRole('complementary', { name: '노드 설정' })).toBeNull())
})

// WP-2091 — 조치 필요 시(옛 막혔을 때): 라디오로 onError.to 만 바꾸고 assignTo 는 남긴다. 「없음」은 onError 를 지운다
it('nodeDrawer_onError_radioWritesToOnly', async () => {
  const onYaml = vi.fn()
  const y = RECOVERY.replace('    onError: { to: triage }\n', '    onError: { to: triage, assignTo: lead }\n')
  renderWithProviders(<Harness initial={y} onYaml={onYaml} />)
  clickNode('dev')
  await openPathsTab()
  const group = await screen.findByRole('radiogroup', { name: '조치 필요 시' })
  expect(within(group).getByRole('radio', { name: '공통 규칙(분류)' })).toBeChecked()
  expect(screen.queryByLabelText('조치 필요 시 도착 노드')).toBeNull()
  fireEvent.click(within(group).getByRole('radio', { name: '직접 지정' }))
  const select = screen.getByLabelText('조치 필요 시 도착 노드')
  // 자기 자신·가상(질문 경로 줄임) 노드는 도착 노드로 고를 수 없다
  const options = within(select).getAllByRole('option').map((o) => o.getAttribute('value'))
  expect(options).not.toContain('dev')
  expect(options).not.toContain('dev_ask')
  // 시작 노드로는 되돌릴 수 없다(시작은 실행의 입구일 뿐 일을 받지 않는다)
  expect(options).not.toContain('start')
  fireEvent.change(select, { target: { value: 'qa' } })
  expect(doc(onYaml.mock.lastCall![0]).nodes.dev.onError).toEqual({ to: 'qa', assignTo: 'lead' })
  expect(within(group).getByRole('radio', { name: '직접 지정' })).toBeChecked()
  fireEvent.click(within(group).getByRole('radio', { name: '없음' }))
  expect(doc(onYaml.mock.lastCall![0]).nodes.dev.onError).toBeUndefined()
  expect(onYaml.mock.lastCall![0]).not.toContain('assignTo: lead')
  fireEvent.click(within(group).getByRole('radio', { name: '공통 규칙(분류)' }))
  expect(doc(onYaml.mock.lastCall![0]).nodes.dev.onError).toEqual({ to: 'triage' })
})

// WP-2091 최종 리뷰 — 공통 오류 목적지 노드 자신의 서랍에는 「공통 규칙으로」(자기 자신으로 보내기)를 보이지 않는다
it('nodeDrawer_onError_commonTargetHidesSelfRadio', async () => {
  renderWithProviders(<Harness initial={RECOVERY} />)
  clickNode('triage')
  await openPathsTab()
  const group = await screen.findByRole('radiogroup', { name: '조치 필요 시' })
  expect(within(group).queryByRole('radio', { name: /공통 규칙/ })).toBeNull()
  expect(within(group).getByRole('radio', { name: '직접 지정' })).toBeInTheDocument()
})

// WP-2091 리뷰 — onError.to 가 공통 목적지이자 자기 자신이면 숨은 「공통 규칙」 대신 「직접 지정」가 골라진다
it('nodeDrawer_onError_selfCommonTarget_selectsCustom', async () => {
  const y = RECOVERY.replace('      ready: { to: dev }\n', '      ready: { to: dev }\n    onError: { to: triage }\n')
  renderWithProviders(<Harness initial={y} />)
  clickNode('triage')
  await openPathsTab()
  const group = await screen.findByRole('radiogroup', { name: '조치 필요 시' })
  expect(within(group).getByRole('radio', { name: '직접 지정' })).toBeChecked()
})

// WP-2091 리뷰 — 「직접 지정」를 눌러 둔 채 YAML 쪽에서 onError 가 바뀌면 선택이 저장된 값을 따른다
it('nodeDrawer_onError_externalChange_resetsPendingCustom', async () => {
  const { rerender } = renderWithProviders(<Harness initial={RECOVERY} />)
  clickNode('dev')
  await openPathsTab()
  const group = await screen.findByRole('radiogroup', { name: '조치 필요 시' })
  fireEvent.click(within(group).getByRole('radio', { name: '직접 지정' }))
  expect(within(group).getByRole('radio', { name: '직접 지정' })).toBeChecked()
  rerender(<Harness initial={RECOVERY.replace('    onError: { to: triage }\n', '')} />)
  await waitFor(() => expect(within(screen.getByRole('radiogroup', { name: '조치 필요 시' })).getByRole('radio', { name: '없음' })).toBeChecked())
})

// WP-2179 — 「사람에게 묻기」 절은 설정 탭에서 뺐다(질문 경로는 캔버스 「질문 경로」·검사 결과 빠른 조치로 만든다). YAML 의 ask 는 그대로 남는다
it('nodeDrawer_settings_noAskSection_keepsAskYaml', async () => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness initial={RECOVERY} onYaml={onYaml} />)
  clickNode('dev')
  const drawer = await screen.findByRole('complementary', { name: '노드 설정' })
  expect(within(drawer).queryByRole('region', { name: '사람에게 묻기' })).toBeNull()
  expect(within(drawer).queryByRole('button', { name: '질문 경로 추가' })).toBeNull()
  fireEvent.change(within(drawer).getByLabelText('담당 역할 선택'), { target: { value: 'owner' } })
  expect(doc(onYaml.mock.lastCall![0]).nodes.dev.ask).toEqual({ role: 'owner' })
})

// WP-2091·2092·2179 — 지시는 앞 3줄 미리 보기로 보이고(통계 줄 없음) 「편집」으로 넓은 편집 창이 열린다
it('nodeDrawer_instructionSummary_previewAndOpenDialog', async () => {
  const text = '# 목표\n개발한다\n## 표\n| a | b |\n| - | - |'
  const y = FIXTURE.replace('      개발한다\n', text.split('\n').map((l) => '      ' + l + '\n').join(''))
  const onYaml = vi.fn()
  renderWithProviders(<Harness initial={y} onYaml={onYaml} />)
  clickNode('dev')
  const section = await screen.findByRole('region', { name: '지시' })
  expect(within(section).queryByText(`${text.length}자 · 표 1 · 제목 2`)).toBeNull()
  expect(within(section).getByText(/# 목표\s+개발한다\s+## 표/)).toBeInTheDocument()
  expect(screen.queryByRole('dialog')).toBeNull()
  const edit = within(section).getByRole('button', { name: '지시 편집' })
  expect(edit).toHaveTextContent(/^편집$/)
  fireEvent.click(edit)
  const dialog = await screen.findByRole('dialog')
  expect(within(dialog).getByRole('heading', { name: '개발 지시' })).toBeInTheDocument()
  // 고친 뒤 취소하면 버릴지 묻고, 버리면 초안 YAML 은 그대로다(onYaml 새 호출 없음)
  const before = onYaml.mock.calls.length
  await typeInstruction('# 목표\n\n개발한다 고침')
  fireEvent.click(within(dialog).getByRole('button', { name: '취소' }))
  await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '버리기' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(onYaml.mock.calls.length).toBe(before)
  expect(within(section).getByText(/# 목표\s+개발한다\s+## 표/)).toBeInTheDocument()
})

// WP-2091 — 읽기 전용이면 서랍의 편집 컨트롤이 모두 꺼진다
it('nodeDrawer_readOnly_disablesControls', async () => {
  renderWithProviders(<Harness initial={RECOVERY} readOnly />)
  clickNode('review')
  const drawer = await screen.findByRole('complementary', { name: '노드 설정' })
  expect(within(drawer).getByRole('button', { name: '이름 고치기' })).toBeDisabled()
  expect(within(drawer).getByLabelText('담당 역할 선택')).toBeDisabled()
  expect(within(drawer).getByRole('checkbox', { name: '저장소 사용' })).toBeDisabled()
  // 읽기 전용이면 「편집」 대신 「보기」 — 창은 열 수 있다
  expect(within(drawer).getByRole('button', { name: '지시 보기' })).toBeEnabled()
  await openPathsTab()
  const radios = within(drawer).getAllByRole('radio')
  expect(radios.length).toBe(3)
  for (const radio of radios) expect(radio).toBeDisabled()
})

/** 빈 캔버스를 눌러 워크플로우 개요 서랍을 연다(WP-2091). */
async function openOverview() {
  fireEvent.click(document.querySelector('.react-flow__pane')!)
  return screen.findByRole('complementary', { name: '워크플로우 개요' })
}

/** 서랍 테스트용 검사 결과 묶음 */
function graphProblems(problems: GraphProblems['problems']): GraphProblems {
  return { ...NO_GRAPH_PROBLEMS, problems }
}
const OUTCOME_PROBLEM = { severity: 'ERROR' as const, code: 'TASK_OUTCOME_MISSING', message: '결과 도착 노드가 없습니다', line: 1, column: 1, nodeKey: 'review' }

// WP-2180 — 빈 캔버스를 누르면 워크플로우 서랍이 열린다: 머리에 이름, 탭 없음, 「역할」 절(문제가 없으면 「문제」 절 없음)
it('graphEditor_paneClick_opensOverview', async () => {
  renderWithProviders(<Harness initial={FIXTURE} />)
  const drawer = await openOverview()
  expect(within(drawer).getByRole('heading', { level: 3, name: '기획 흐름' })).toBeInTheDocument()
  expect(within(drawer).queryByRole('tab')).toBeNull()
  expect(within(drawer).queryByText('공통 지시')).toBeNull()
  expect(within(drawer).queryByRole('button', { name: 'YAML 에서 고치기' })).toBeNull()
  expect(within(drawer).getByRole('heading', { name: '역할' })).toBeInTheDocument()
  expect(within(drawer).queryByRole('heading', { name: '문제' })).toBeNull()
})

// WP-2180 — 문제가 있으면 「문제」 절이 줄로 보인다
it('overview_withProblems_showsProblemsSection', async () => {
  renderWithProviders(<Harness initial={RECOVERY} problems={graphProblems([OUTCOME_PROBLEM])} />)
  const drawer = await openOverview()
  expect(within(drawer).getByRole('heading', { name: '문제' })).toBeInTheDocument()
  expect(within(drawer).getByRole('button', { name: /결과 도착 노드가 없습니다/ })).toBeInTheDocument()
})

// WP-2180 — 역할을 고치면 YAML 이 바뀐다(초안 변경으로 올라간다)
it('overview_rolesSection_addRole_changesYaml', async () => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness initial={FIXTURE} onYaml={onYaml} />)
  const drawer = await openOverview()
  await userEvent.click(within(drawer).getByRole('button', { name: '+ 역할' }))
  expect(onYaml).toHaveBeenCalledTimes(1)
  expect(doc(onYaml.mock.lastCall![0]).roles).toHaveProperty('role_1')
})

// WP-2180 — 머리의 이름 바꾸기는 부모 핸들러로 넘기고, 입력 칸의 Esc 는 편집만 취소하며 서랍을 닫지 않는다
it('overview_header_rename_callsHandler_andEscKeepsDrawer', async () => {
  const onRename = vi.fn(async () => {})
  renderWithProviders(<Harness initial={FIXTURE} onRename={onRename} />)
  const drawer = await openOverview()
  await userEvent.click(within(drawer).getByRole('button', { name: '이름 바꾸기' }))
  const input = within(drawer).getByRole('textbox', { name: '워크플로우 이름' })
  await userEvent.clear(input)
  await userEvent.type(input, '새 이름{Escape}')
  expect(onRename).not.toHaveBeenCalled()
  expect(within(drawer).queryByRole('textbox', { name: '워크플로우 이름' })).toBeNull()
  expect(screen.getByRole('complementary', { name: '워크플로우 개요' })).toBeInTheDocument()
  await userEvent.click(within(drawer).getByRole('button', { name: '이름 바꾸기' }))
  const again = within(drawer).getByRole('textbox', { name: '워크플로우 이름' })
  await userEvent.clear(again)
  await userEvent.type(again, '새 이름')
  await userEvent.click(within(drawer).getByRole('button', { name: '저장' }))
  expect(onRename).toHaveBeenCalledWith('새 이름')
})

// WP-2180 — 머리 메뉴의 「워크플로우 삭제」는 부모의 삭제 핸들러를 부른다
it('overview_header_deleteMenu_callsHandler', async () => {
  const onDelete = vi.fn()
  renderWithProviders(<Harness initial={FIXTURE} onDelete={onDelete} />)
  const drawer = await openOverview()
  await userEvent.click(within(drawer).getByRole('button', { name: '워크플로우 메뉴' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: '워크플로우 삭제' }))
  expect(onDelete).toHaveBeenCalledTimes(1)
})

// WP-2091 — 노드를 가리키는 검사 결과 행을 누르면 그 노드의 서랍이 문제에 맞는 탭으로 열린다
it('overview_problemRow_selectsNodeAndTab', async () => {
  renderWithProviders(<Harness initial={RECOVERY} problems={graphProblems([OUTCOME_PROBLEM])} />)
  const drawer = await openOverview()
  fireEvent.click(within(drawer).getByRole('button', { name: /결과 도착 노드가 없습니다/ }))
  const nodeDrawer = await screen.findByRole('complementary', { name: '노드 설정' })
  expect(within(nodeDrawer).getByRole('heading', { level: 3, name: '리뷰' })).toBeInTheDocument()
  expect(within(nodeDrawer).getByRole('tab', { name: '흐름' })).toHaveAttribute('aria-selected', 'true')
  expect(screen.queryByRole('complementary', { name: '워크플로우 개요' })).toBeNull()
  // 고른 노드는 캔버스에서도 선택 표시된다
  expect(flowNode('review')).toHaveClass('selected')
})

// WP-2091 — 숨은 질문 노드를 가리키는 결과는 질문 경로를 펼치지 않고 질문을 낸 노드를 연다
it('overview_problemRowOnQuestionNode_opensAskerWithoutShowingAsk', async () => {
  const y = RECOVERY.replace('    ask: { role: owner }\n', '').replace('      submitted: { to: review }\n', '      submitted: { to: review }\n      ask: { to: answer }\n')
    .replace('  done: { type: end, name: 끝 }\n', '  done: { type: end, name: 끝 }\n  answer:\n    type: human_task\n    name: 답변\n    role: owner\n    returnTo: dev\n')
  const problem = { ...OUTCOME_PROBLEM, code: 'TASK_ROLE_MISSING', nodeKey: 'answer', message: '역할 없음' }
  renderWithProviders(<Harness initial={y} problems={graphProblems([problem])} />)
  const drawer = await openOverview()
  fireEvent.click(within(drawer).getByRole('button', { name: /역할 없음/ }))
  const nodeDrawer = await screen.findByRole('complementary', { name: '노드 설정' })
  expect(within(nodeDrawer).getByRole('heading', { level: 3, name: '개발' })).toBeInTheDocument()
  expect(within(nodeDrawer).getByRole('tab', { name: '설정' })).toHaveAttribute('aria-selected', 'true')
  expect(screen.getByRole('button', { name: '질문 경로' })).toHaveAttribute('aria-pressed', 'false')
})

// WP-2091 리뷰 — 질문 경로를 펼치면 질문 노드 자신에게 배지·접근 이름·행 클릭이 간다
it('overview_problemOnQuestionNode_showAsk_targetsQuestionNodeItself', async () => {
  const y = RECOVERY.replace('    ask: { role: owner }\n', '').replace('      submitted: { to: review }\n', '      submitted: { to: review }\n      ask: { to: answer }\n')
    .replace('  done: { type: end, name: 끝 }\n', '  done: { type: end, name: 끝 }\n  answer:\n    type: human_task\n    name: 답변\n    role: owner\n    returnTo: dev\n')
  const problem = { ...OUTCOME_PROBLEM, code: 'TASK_ROLE_MISSING', nodeKey: 'answer', message: '역할 없음' }
  renderWithProviders(<Harness initial={y} problems={graphProblems([problem])} />)
  const drawer = await openOverview()
  fireEvent.click(screen.getByRole('button', { name: '질문 경로' }))
  expect(flowNode('answer')!.querySelector('[data-problem-badge]')).not.toBeNull()
  expect(flowNode('dev')!.querySelector('[data-problem-badge]')).toBeNull()
  expect(flowNode('answer')!.getAttribute('aria-label')).toContain('오류 있음')
  fireEvent.click(within(drawer).getByRole('button', { name: /역할 없음/ }))
  const nodeDrawer = await screen.findByRole('complementary', { name: '노드 설정' })
  expect(within(nodeDrawer).getByRole('heading', { level: 3, name: '답변' })).toBeInTheDocument()
})

// WP-2091 리뷰 — 검증 실패 안내는 헤더 배지가 알리므로 개요 서랍의 목록은 role=status 를 또 두지 않는다
it('overview_failedProblems_doesNotAnnounceTwice', async () => {
  renderWithProviders(<Harness initial={RECOVERY} problems={{ ...NO_GRAPH_PROBLEMS, failed: true }} />)
  const drawer = await openOverview()
  expect(within(drawer).getByText('검증 결과를 불러오지 못했습니다.')).toBeInTheDocument()
  expect(within(drawer).queryByRole('status')).toBeNull()
})

// WP-2091 리뷰 — 서랍 안에 있던 포커스는 개요↔노드 서랍이 바뀌어도 body 로 떨어지지 않고 새 서랍 안으로 간다
it('drawerSwap_keepsFocusInsideNewDrawer', async () => {
  renderWithProviders(<Harness initial={RECOVERY} problems={graphProblems([OUTCOME_PROBLEM])} />)
  const overview = await openOverview()
  const row = within(overview).getByRole('button', { name: /결과 도착 노드가 없습니다/ })
  row.focus()
  fireEvent.click(row)
  const nodeDrawer = await screen.findByRole('complementary', { name: '노드 설정' })
  await waitFor(() => expect(nodeDrawer.contains(document.activeElement)).toBe(true))
  // 노드 서랍 안에서 빈 캔버스를 눌러 개요로 바뀔 때도 같다
  within(nodeDrawer).getByRole('button', { name: '서랍 닫기' }).focus()
  fireEvent.click(document.querySelector('.react-flow__pane')!)
  const next = await screen.findByRole('complementary', { name: '워크플로우 개요' })
  await waitFor(() => expect(next.contains(document.activeElement)).toBe(true))
})

// WP-2091 — 노드를 가리키지 않는 검사 결과는 YAML 보기로 넘어간다
it('overview_problemRowWithoutNode_opensYaml', async () => {
  const onOpenYaml = vi.fn()
  const problem = { ...OUTCOME_PROBLEM, code: 'SCHEMA_INVALID', nodeKey: null, message: '스키마 오류' }
  renderWithProviders(<Harness initial={RECOVERY} onOpenYaml={onOpenYaml} problems={graphProblems([problem])} />)
  const drawer = await openOverview()
  fireEvent.click(within(drawer).getByRole('button', { name: /스키마 오류/ }))
  expect(onOpenYaml).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole('complementary', { name: '노드 설정' })).toBeNull()
})

// WP-2091 — 검사 결과가 걸린 노드는 오른쪽 위 「!」 배지를 달고, 접근 이름에 오류·경고를 붙인다
it('graphNode_problemBadge_inAccessibleName', () => {
  const warning = { ...OUTCOME_PROBLEM, severity: 'WARNING' as const, code: 'W', nodeKey: 'qa', message: '주의' }
  renderWithProviders(<Harness initial={RECOVERY} problems={graphProblems([OUTCOME_PROBLEM, warning])} />)
  expect(screen.getByLabelText('리뷰, AI · 팀장, 오류 있음')).toBeInTheDocument()
  expect(screen.getByLabelText('검증, AI · 팀장, 경고 있음')).toBeInTheDocument()
  expect(screen.getByLabelText('분류, AI · 팀장')).toBeInTheDocument()
  const errorBadge = flowNode('review')!.querySelector('[data-problem-badge]')!
  expect(errorBadge).toHaveTextContent('!')
  expect(errorBadge).toHaveAttribute('aria-hidden', 'true')
  expect(errorBadge).toHaveClass('bg-destructive')
  expect(flowNode('qa')!.querySelector('[data-problem-badge]')).toHaveClass('bg-warning')
  expect(flowNode('triage')!.querySelector('[data-problem-badge]')).toBeNull()
})

// WP-2091 리뷰 — 서랍 안 입력 칸의 Esc 는 서랍을 닫지 않고 칸의 포커스만 푼다(쓰던 글을 잃지 않게). 포커스가 칸 밖으로 나온 뒤의 Esc 가 닫는다
it('drawer_escapeInField_blursOnly_thenSecondEscCloses', async () => {
  renderWithProviders(<Harness initial={FIXTURE} />)
  clickNode('dev')
  await userEvent.click(await screen.findByRole('button', { name: '이름 고치기' }))
  const input = await screen.findByLabelText('노드 이름')
  input.focus()
  fireEvent.keyDown(input, { key: 'Escape' })
  expect(screen.getByRole('complementary', { name: '노드 설정' })).toBeInTheDocument()
  expect(input).not.toHaveFocus()
  // 포커스는 body 가 아니라 서랍으로 옮겨져야 한다(body 면 두 번째 Esc 가 AI 패널을 닫는다) — 실제 포커스 요소로 보낸 Esc 가 서랍을 닫는다
  expect(screen.getByRole('complementary', { name: '노드 설정' })).toHaveFocus()
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
  await waitFor(() => expect(screen.queryByRole('complementary', { name: '노드 설정' })).toBeNull())
})

// WP-2091 — 한글 조합 중의 Esc 는 조합을 끝낼 뿐 서랍을 닫지 않는다
it('drawer_escapeWhileComposing_keepsOpen', async () => {
  renderWithProviders(<Harness initial={FIXTURE} />)
  clickNode('dev')
  await userEvent.click(await screen.findByRole('button', { name: '이름 고치기' }))
  fireEvent.keyDown(await screen.findByLabelText('노드 이름'), { key: 'Escape', isComposing: true })
  expect(screen.getByRole('complementary', { name: '노드 설정' })).toBeInTheDocument()
})

// WP-2091·WP-2610 — 빈 캔버스를 눌러 연 개요 서랍(연 요소 없음)을 닫으면 포커스가 캔버스의 첫 노드로 돌아간다.
// 캔버스 루트(.react-flow)는 tabindex 가 없어 실제 브라우저에서는 focus() 가 body 로 떨어진다 — jsdom 은 tabindex 없는 요소에도 초점을 주므로
// 루트가 아니라 노드(Tab 정지 지점)가 초점을 받는지로 지킨다.
it('drawer_closeOverview_afterPaneOpen_fallsBackToFirstNode', async () => {
  renderWithProviders(<Harness initial={FIXTURE} />)
  const drawer = await openOverview()
  fireEvent.click(within(drawer).getByRole('button', { name: '서랍 닫기' }))
  await waitFor(() => expect(screen.queryByRole('complementary', { name: '워크플로우 개요' })).toBeNull())
  const first = document.querySelector<HTMLElement>('.react-flow__node')!
  await waitFor(() => expect(first).toHaveFocus())
  expect(screen.getByRole('application', { name: '워크플로우 그래프 편집' })).not.toHaveFocus()
})

// WP-2610 — 편집기 밖 단추(검사 배지)로 연 개요 서랍을 Esc 로 닫으면 초점이 그 단추로 돌아온다
it('drawer_closeOverview_returnsFocusToOpener', async () => {
  renderWithProviders(<Harness initial={FIXTURE} withBadge />)
  await userEvent.click(screen.getByRole('button', { name: '검사 배지' }))
  expect(await screen.findByRole('complementary', { name: '워크플로우 개요' })).toHaveFocus()
  await userEvent.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('complementary', { name: '워크플로우 개요' })).toBeNull())
  await waitFor(() => expect(screen.getByRole('button', { name: '검사 배지' })).toHaveFocus())
})

// WP-2610 — 「서랍 닫기」 단추로 닫아도 같다
it('drawer_closeOverviewByButton_returnsFocusToOpener', async () => {
  renderWithProviders(<Harness initial={FIXTURE} withBadge />)
  await userEvent.click(screen.getByRole('button', { name: '검사 배지' }))
  const drawer = await screen.findByRole('complementary', { name: '워크플로우 개요' })
  await userEvent.click(within(drawer).getByRole('button', { name: '서랍 닫기' }))
  await waitFor(() => expect(screen.queryByRole('complementary', { name: '워크플로우 개요' })).toBeNull())
  await waitFor(() => expect(screen.getByRole('button', { name: '검사 배지' })).toHaveFocus())
})

// WP-2610 — 연 요소가 비활성으로 바뀌어 초점을 못 받으면 캔버스의 첫 노드로 돌아간다
it('drawer_closeOverview_openerDisabled_fallsBackToFirstNode', async () => {
  renderWithProviders(<Harness initial={FIXTURE} withBadge />)
  const badge = screen.getByRole<HTMLButtonElement>('button', { name: '검사 배지' })
  await userEvent.click(badge)
  const drawer = await screen.findByRole('complementary', { name: '워크플로우 개요' })
  act(() => { badge.disabled = true })
  fireEvent.click(within(drawer).getByRole('button', { name: '서랍 닫기' }))
  await waitFor(() => expect(screen.queryByRole('complementary', { name: '워크플로우 개요' })).toBeNull())
  const first = document.querySelector<HTMLElement>('.react-flow__node')!
  await waitFor(() => expect(first).toHaveFocus())
})

// WP-2610 리뷰 후속 — Safari·macOS Firefox 처럼 마우스로 누른 단추가 초점을 받지 않아도(서랍이 열릴 때 activeElement 가 body) 누른 단추를 연 요소로 기억한다.
// fireEvent 는 userEvent 와 달리 단추에 초점을 주지 않는다 — 그 환경을 흉내 낸다.
it('drawer_closeOverview_openedByUnfocusedPress_returnsFocusToPressedButton', async () => {
  renderWithProviders(<Harness initial={FIXTURE} withBadge />)
  const badge = screen.getByRole('button', { name: '검사 배지' })
  fireEvent.pointerDown(badge)
  fireEvent.click(badge)
  const drawer = await screen.findByRole('complementary', { name: '워크플로우 개요' })
  expect(badge).not.toHaveFocus()
  fireEvent.keyDown(drawer, { key: 'Escape' })
  await waitFor(() => expect(screen.queryByRole('complementary', { name: '워크플로우 개요' })).toBeNull())
  await waitFor(() => expect(badge).toHaveFocus())
})

// WP-2610 리뷰 후속 — 오래전에 누른 단추는 연 요소로 쓰지 않는다(1초 안에 누른 것만) — 뒤늦게 엉뚱한 단추로 초점이 가지 않게.
it('drawer_closeOverview_stalePress_isNotUsedAsOpener', async () => {
  renderWithProviders(<Harness initial={FIXTURE} withBadge />)
  const badge = screen.getByRole('button', { name: '검사 배지' })
  const now = Date.now()
  const spy = vi.spyOn(Date, 'now').mockReturnValue(now)
  fireEvent.pointerDown(badge)
  spy.mockReturnValue(now + 5000)
  fireEvent.click(badge)
  const drawer = await screen.findByRole('complementary', { name: '워크플로우 개요' })
  spy.mockRestore()
  fireEvent.keyDown(drawer, { key: 'Escape' })
  await waitFor(() => expect(screen.queryByRole('complementary', { name: '워크플로우 개요' })).toBeNull())
  const first = document.querySelector<HTMLElement>('.react-flow__node')!
  await waitFor(() => expect(first).toHaveFocus())
  expect(badge).not.toHaveFocus()
})

// WP-2610 리뷰 후속 — 대체 초점은 화면 안의 첫 노드를 먼저 쓴다(화면 밖 노드에 초점을 주면 React Flow 가 뷰를 그 노드로 옮긴다).
// jsdom 은 레이아웃이 없어 노드 위치를 getBoundingClientRect 로 흉내 낸다 — 첫 노드는 화면 밖, 둘째부터 안.
it('drawer_closeOverview_afterPaneOpen_prefersVisibleNodeOverOffscreenFirst', async () => {
  renderWithProviders(<Harness initial={FIXTURE} />)
  const nodes = Array.from(document.querySelectorAll<HTMLElement>('.react-flow__node'))
  expect(nodes.length).toBeGreaterThan(1)
  const rect = (l: number, t: number, w: number, h: number) => ({ left: l, top: t, right: l + w, bottom: t + h, width: w, height: h, x: l, y: t, toJSON: () => ({}) }) as DOMRect
  const spy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this === nodes[0]) return rect(5000, 5000, 100, 40)
    if (this.classList.contains('react-flow__node')) return rect(100, 100, 100, 40)
    return rect(0, 0, 800, 600)
  })
  try {
    const drawer = await openOverview()
    fireEvent.click(within(drawer).getByRole('button', { name: '서랍 닫기' }))
    await waitFor(() => expect(screen.queryByRole('complementary', { name: '워크플로우 개요' })).toBeNull())
    await waitFor(() => expect(nodes[1]).toHaveFocus())
    expect(nodes[0]).not.toHaveFocus()
  } finally {
    spy.mockRestore()
  }
})

// WP-2610 — 연 요소가 문서에서 사라졌으면 캔버스의 첫 노드로 돌아간다
it('drawer_closeOverview_openerGone_fallsBackToFirstNode', async () => {
  renderWithProviders(<Harness initial={FIXTURE} withBadge />)
  const badge = screen.getByRole('button', { name: '검사 배지' })
  await userEvent.click(badge)
  const drawer = await screen.findByRole('complementary', { name: '워크플로우 개요' })
  act(() => { badge.remove() })
  fireEvent.click(within(drawer).getByRole('button', { name: '서랍 닫기' }))
  await waitFor(() => expect(screen.queryByRole('complementary', { name: '워크플로우 개요' })).toBeNull())
  const first = document.querySelector<HTMLElement>('.react-flow__node')!
  await waitFor(() => expect(first).toHaveFocus())
})

// WP-2091 — 캔버스에 포커스가 있을 때 Esc 는 열린 서랍을 닫는다
it('drawer_escapeOnCanvas_closesOverview', async () => {
  renderWithProviders(<Harness initial={FIXTURE} />)
  await openOverview()
  fireEvent.keyDown(screen.getByRole('application', { name: '워크플로우 그래프 편집' }), { key: 'Escape' })
  await waitFor(() => expect(screen.queryByRole('complementary', { name: '워크플로우 개요' })).toBeNull())
})

// WP-2091 라이브 검증 — 빈 캔버스를 누른 직후(포커스가 body 에 남은 채) 키보드 Esc 가 개요 서랍을 닫는다.
// fireEvent 는 대상 요소에 바로 쏘지만 userEvent.keyboard 는 실제처럼 포커스된 요소(없으면 body)로 보낸다 — 포커스가 서랍으로 옮겨져야 닫힌다
it('drawer_escapeRightAfterPaneClick_closesOverview', async () => {
  renderWithProviders(<Harness initial={FIXTURE} />)
  const drawer = await openOverview()
  expect(drawer).toHaveFocus()
  await userEvent.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('complementary', { name: '워크플로우 개요' })).toBeNull())
})

// WP-2091 라이브 검증 — 노드 서랍이 열린 채 빈 캔버스를 눌러 개요로 바뀐 직후에도(포커스가 body 로 빠진 채) Esc 가 닫는다
it('drawer_escapeAfterNodeToOverviewPaneClick_closesOverview', async () => {
  renderWithProviders(<Harness initial={FIXTURE} />)
  clickNode('dev')
  await screen.findByRole('complementary', { name: '노드 설정' })
  ;(document.activeElement as HTMLElement | null)?.blur()
  const drawer = await openOverview()
  await waitFor(() => expect(drawer).toHaveFocus())
  await userEvent.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('complementary', { name: '워크플로우 개요' })).toBeNull())
})

// WP-2091 라이브 검증 — 헤더 검사 배지로 연 직후(포커스가 편집기 밖 배지에 남은 채)에도 Esc 가 닫는다
it('drawer_escapeRightAfterBadgeOpen_closesOverview', async () => {
  renderWithProviders(<Harness initial={FIXTURE} withBadge />)
  await userEvent.click(screen.getByRole('button', { name: '검사 배지' }))
  expect(await screen.findByRole('complementary', { name: '워크플로우 개요' })).toHaveFocus()
  await userEvent.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('complementary', { name: '워크플로우 개요' })).toBeNull())
})

// WP-2091 최종 리뷰 — 서랍을 실제로 닫는 Esc 는 기본 동작을 막아 앱 전역 Esc(AI 패널 닫기)가 따라 닫히지 않게 하고,
// 닫을 서랍이 없으면 그대로 둬 AI 패널이 닫히게 한다(fireEvent 는 defaultPrevented 면 false 를 돌려준다)
it('drawer_escape_preventsDefaultOnlyWhenClosingDrawer', async () => {
  renderWithProviders(<Harness initial={FIXTURE} />)
  const canvas = screen.getByRole('application', { name: '워크플로우 그래프 편집' })
  // 서랍 없음 — 캔버스·노드 모두 막지 않는다
  expect(fireEvent.keyDown(canvas, { key: 'Escape' })).toBe(true)
  expect(fireEvent.keyDown(flowNode('dev')!, { key: 'Escape' })).toBe(true)
  // 개요 서랍 — 캔버스에서 누른 Esc
  await openOverview()
  expect(fireEvent.keyDown(canvas, { key: 'Escape' })).toBe(false)
  await waitFor(() => expect(screen.queryByRole('complementary', { name: '워크플로우 개요' })).toBeNull())
  // 노드 서랍 — 노드에서 누른 Esc
  clickNode('dev')
  expect(await screen.findByRole('complementary', { name: '노드 설정' })).toBeInTheDocument()
  expect(fireEvent.keyDown(flowNode('dev')!, { key: 'Escape' })).toBe(false)
  await waitFor(() => expect(screen.queryByRole('complementary', { name: '노드 설정' })).toBeNull())
  // 서랍 안 입력 칸의 Esc(DrawerShell) — 칸의 포커스만 풀고 서랍은 그대로, 앱 전역 Esc 는 막는다. 칸 밖의 Esc 가 서랍을 닫는다
  clickNode('dev')
  await userEvent.click(await screen.findByRole('button', { name: '이름 고치기' }))
  expect(fireEvent.keyDown(await screen.findByLabelText('노드 이름'), { key: 'Escape' })).toBe(false)
  expect(screen.getByRole('complementary', { name: '노드 설정' })).toBeInTheDocument()
  expect(fireEvent.keyDown(screen.getByRole('button', { name: '서랍 닫기' }), { key: 'Escape' })).toBe(false)
  await waitFor(() => expect(screen.queryByRole('complementary', { name: '노드 설정' })).toBeNull())
})

// WP-2091 — 연 노드가 문서에서 사라지면(YAML 쪽 편집 등) 서랍을 닫는다
it('drawer_nodeRemoved_closes', async () => {
  const { rerender } = renderWithProviders(<Harness initial={FIXTURE} />)
  clickNode('dev')
  expect(await screen.findByRole('complementary', { name: '노드 설정' })).toBeInTheDocument()
  const withoutDev = FIXTURE.replace(/ {2}# 개발\n {2}dev:[\s\S]*?\n\n {2}plan_ok:/, '  plan_ok:')
  expect(withoutDev).not.toContain('  dev:')
  rerender(<Harness initial={withoutDev} />)
  await waitFor(() => expect(screen.queryByRole('complementary', { name: '노드 설정' })).toBeNull())
  // 같은 키의 노드를 다시 더해도 저절로 열리지 않는다(서랍 상태가 비워졌다)
  rerender(<Harness initial={FIXTURE} />)
  expect(screen.queryByRole('complementary', { name: '노드 설정' })).toBeNull()
})

// WP-2091 리뷰 — 서랍이 없을 때 노드에서 누른 Esc 는 포커스 복귀를 남기지 않는다(다음 편집 때 캔버스로 포커스를 빼앗지 않게)
it('drawer_escapeWithoutDrawer_doesNotStealFocusOnNextEdit', async () => {
  const { rerender } = renderWithProviders(<Harness initial={FIXTURE} />)
  const node = flowNode('dev')!
  node.focus()
  fireEvent.keyDown(node, { key: 'Escape' })
  expect(node).toHaveFocus()
  rerender(<Harness initial={FIXTURE.replace('name: 개발', 'name: 개발 바뀜')} />)
  expect(await screen.findByText('개발 바뀜')).toBeInTheDocument()
  expect(screen.getByRole('application', { name: '워크플로우 그래프 편집' })).not.toHaveFocus()
  expect(flowNode('dev')).toHaveFocus()
})

// WP-2091 리뷰 — 부모가 고칠 수 없다고 하면(충돌 등) 개요 검사 목록의 「질문 경로 추가」를 끈다(헤더 배지와 같은 판정)
it('overview_problemsReadOnlyFromParent_disablesQuickFix', async () => {
  const ask = { ...OUTCOME_PROBLEM, severity: 'WARNING' as const, code: 'ASK_PATH_MISSING', nodeKey: 'review', message: '질문 경로 없음' }
  const { rerender } = renderWithProviders(<Harness initial={RECOVERY} problems={graphProblems([ask])} />)
  const drawer = await openOverview()
  expect(within(drawer).getByRole('button', { name: '질문 경로 추가' })).toBeEnabled()
  rerender(<Harness initial={RECOVERY} problems={{ ...graphProblems([ask]), readOnly: true }} />)
  expect(within(screen.getByRole('complementary', { name: '워크플로우 개요' })).getByRole('button', { name: '질문 경로 추가' })).toBeDisabled()
})

// WP-2179 — 설정 탭에는 「YAML 에서 고치는 칸」이 없다(returnTo 가 있는 사람 노드도)
it('nodeDrawer_settings_humanTask_noYamlSection', async () => {
  const y = FIXTURE.replace('  done: { type: end }\n', '  done: { type: end }\n  answer:\n    type: human_task\n    name: 답변\n    role: owner\n    returnTo: dev\n')
  renderWithProviders(<Harness initial={y} />)
  clickNode('answer')
  const drawer = await screen.findByRole('complementary', { name: '노드 설정' })
  expect(within(drawer).queryByRole('region', { name: 'YAML 에서 고치는 칸' })).toBeNull()
  expect(within(drawer).queryByRole('button', { name: 'YAML 에서 고치기' })).toBeNull()
})

// 리뷰 — 시작 노드에 걸린 검사 결과(START_INCOMING 등)는 「시작 단계」 절에서 고친다(WP-2179) — 「YAML 에서 고치기」는 없다
it('nodeDrawer_start_showsStartStepsInsteadOfFixInYaml', async () => {
  renderWithProviders(<Harness initial={FIXTURE} />)
  clickNode('start')
  const drawer = await screen.findByRole('complementary', { name: '노드 설정' })
  expect(within(drawer).getByRole('region', { name: '시작 단계' })).toBeInTheDocument()
  expect(within(drawer).queryByRole('button', { name: 'YAML 에서 고치기' })).toBeNull()
})

// WP-2181 — 분기 조건·default 를 가리키는 검사 결과는 YAML 대신 분기 서랍 「조건」 절에서 고친다 — 조건 줄 문제는 그 줄을 펼친 채 보인다
it('nodeDrawer_decision_conditionProblemShownInConditionsSection', async () => {
  const y = FIXTURE.replace('  done: { type: end }\n', '  done: { type: end }\n  pick:\n    type: decision\n    conditions:\n      - { when: { context: dev.ok, equals: true }, to: done }\n    default: done\n')
  const line = y.split('\n').findIndex((l) => l.includes('context: dev.ok')) + 1
  renderWithProviders(<Harness initial={y} problems={{ ...NO_GRAPH_PROBLEMS, problems: [{ severity: 'ERROR', code: 'REF_CONTEXT_UNKNOWN', message: '없는 값', line, column: 1, nodeKey: 'pick' }] }} />)
  clickNode('pick')
  const drawer = await screen.findByRole('complementary', { name: '노드 설정' })
  const conditions = within(drawer).getByRole('region', { name: '조건' })
  expect(within(conditions).getByText('없는 값')).toBeInTheDocument()
  expect(within(drawer).queryByRole('button', { name: 'YAML 에서 고치기' })).toBeNull()
})

// 리뷰 후속(WP-2092) — 지시 편집 창이 열린 사이 노드 키가 바뀌거나 YAML 이 깨져 서랍이 사라져도 창과 고치던 글이 남는다.
// 적용할 곳이 없으니 읽기 전용 + 안내로 바꾸고, 노드가 돌아오면 다시 고칠 수 있다.
it('instructionEditor_nodeGone_keepsDialogReadOnlyWithNotice', async () => {
  const onYaml = vi.fn()
  const { rerender } = renderWithProviders(<Harness initial={FIXTURE} onYaml={onYaml} />)
  clickNode('dev')
  await expandInstructions()
  await screen.findByRole('dialog')
  await typeInstruction('고친 지시')
  // 노드 키가 바뀐다(AI 패널이 dev → develop 으로 고친 경우)
  rerender(<Harness initial={FIXTURE.replace('  dev:\n', '  develop:\n')} onYaml={onYaml} />)
  expect(screen.getByRole('dialog')).toBeInTheDocument()
  expect(screen.getByRole('status')).toHaveTextContent('이 노드가 사라져 저장할 수 없습니다')
  expect((await instructionBox('document')).textContent).toBe('고친 지시')
  expect(screen.queryByRole('button', { name: '저장' })).toBeNull()
  // YAML 이 깨져 그래프 편집기가 오류 안내로 바뀌어도 창이 남는다
  rerender(<Harness initial={FIXTURE + '\n  : : bad'} onYaml={onYaml} />)
  expect(screen.getByRole('dialog')).toBeInTheDocument()
  expect((await instructionBox('document')).textContent).toBe('고친 지시')
  // 노드가 돌아오면 다시 저장할 수 있다
  rerender(<Harness initial={FIXTURE} onYaml={onYaml} />)
  expect(screen.queryByRole('status')).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: '저장' }))
  expect(doc(onYaml.mock.lastCall![0]).nodes.dev.instructions.trim()).toBe('고친 지시')
})

/** 「개발(dev)」 노드의 지시 편집 창을 열고 서식 편집칸의 글을 고친다 — 아래 리뷰 후속 테스트 공용 */
async function openDevInstructionsAndEdit(initial: string, onYaml: (y: string) => void) {
  const utils = renderWithProviders(<Harness initial={initial} onYaml={onYaml} />)
  clickNode('dev')
  await expandInstructions()
  await screen.findByRole('dialog')
  await typeInstruction('고친 지시')
  return utils
}

// 리뷰 후속(WP-2092) — 노드 유형이 지시를 받지 않는 것으로 바뀌면 적용하지 않는다(서버가 막는 칸을 쓰지 않게)
it('instructionEditor_typeWithoutInstructions_readOnlyWithNotice', async () => {
  const onYaml = vi.fn()
  const { rerender } = await openDevInstructionsAndEdit(FIXTURE, onYaml)
  rerender(<Harness initial={FIXTURE.replace('    type: agent_task\n    name: 개발', '    type: decision\n    name: 개발')} onYaml={onYaml} />)
  expect(screen.getByRole('status')).toHaveTextContent('이 노드 유형은 지시를 받지 않아 저장할 수 없습니다')
  expect(screen.queryByRole('button', { name: '저장' })).toBeNull()
  expect((await instructionBox('document')).textContent).toBe('고친 지시')
})

// 리뷰 후속(WP-2092) — YAML 문법 오류는 노드가 사라진 것과 다른 안내(고치면 다시 저장할 수 있다)
it('instructionEditor_syntaxError_showsSyntaxNotice', async () => {
  const onYaml = vi.fn()
  const { rerender } = await openDevInstructionsAndEdit(FIXTURE, onYaml)
  rerender(<Harness initial={FIXTURE + '\n  : : bad'} onYaml={onYaml} />)
  expect(screen.getByRole('status')).toHaveTextContent('YAML 문법 오류로 잠시 저장할 수 없습니다 — 고치면 다시 저장할 수 있습니다')
})

// 리뷰 후속(WP-2092) — 사라졌던 키에 유형이나 이름이 다른 노드가 생기면 그 노드에 몰래 붙지 않는다
it('instructionEditor_differentNodeWithSameKey_staysReadOnly', async () => {
  const onYaml = vi.fn()
  const { rerender } = await openDevInstructionsAndEdit(FIXTURE, onYaml)
  rerender(<Harness initial={FIXTURE.replace('  dev:\n', '  develop:\n')} onYaml={onYaml} />)
  rerender(<Harness initial={FIXTURE.replace('    name: 개발\n', '    name: 다른 일\n')} onYaml={onYaml} />)
  expect(screen.getByRole('status')).toHaveTextContent('같은 키의 다른 노드가 생겨 저장할 수 없습니다')
  expect(screen.queryByRole('button', { name: '저장' })).toBeNull()
})

// 리뷰 후속 3(WP-2092) — 노드가 있는 동안 AI 가 이름을 바꾼 뒤 YAML 이 잠깐 깨졌다 돌아오면, 돌아온 노드는 마지막으로 본 그 노드라 다시 고칠 수 있다
// (잠김 기준이 연 때의 이름에 머물면 「같은 키의 다른 노드」로 영영 잠겼다)
it('instructionEditor_renamedWhilePresent_thenSyntaxError_restoresEditable', async () => {
  const onYaml = vi.fn()
  const renamed = FIXTURE.replace('    name: 개발\n', '    name: 개발 단계\n')
  const { rerender } = await openDevInstructionsAndEdit(FIXTURE, onYaml)
  rerender(<Harness initial={renamed} onYaml={onYaml} />)
  expect(screen.queryByRole('status')).toBeNull()
  rerender(<Harness initial={renamed + '\n  : : bad'} onYaml={onYaml} />)
  expect(screen.getByRole('status')).toHaveTextContent('YAML 문법 오류')
  rerender(<Harness initial={renamed} onYaml={onYaml} />)
  expect(screen.queryByRole('status')).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: '저장' }))
  const applied = doc(onYaml.mock.lastCall![0]).nodes.dev
  expect(applied.instructions.trim()).toBe('고친 지시')
  expect(applied.name).toBe('개발 단계')
})

// 리뷰 후속 4(WP-2092) — 창이 열린 채 다른 노드의 지시 편집을 열면 창은 새 노드로 새로 시작한다
// (앞 노드의 제목·글을 보이면서 새 노드에 적용하지 않게)
it('instructionEditor_switchingTarget_restartsWithNewNode', async () => {
  const onYaml = vi.fn()
  await openDevInstructionsAndEdit(FIXTURE, onYaml)
  expect(screen.getByRole('heading', { name: '개발 지시' })).toBeInTheDocument()
  // 모달 창 아래(aria-hidden)의 서랍을 직접 눌러 기획 확정 노드의 지시 편집을 연다 — AI 패널과 함께 non-modal 일 때 생길 수 있는 경로
  clickNode('plan_ok')
  fireEvent.click(await screen.findByRole('button', { name: '안내 편집', hidden: true }))
  expect(await screen.findByRole('heading', { name: '기획 확정 지시' })).toBeInTheDocument()
  // 새로 시작한 창 — 앞 노드에서 고친 글은 없고, 지시가 없는 새 노드라 편집칸이 비어 있다
  expect(screen.queryByText('고친 지시')).toBeNull()
  expect((await instructionBox()).textContent).toBe('')
})

// 리뷰 후속 4(WP-2092) — 사라졌다 같은 노드로 돌아와 풀린 뒤에는, 있는 동안의 이름 바꾸기로 다시 잠기지 않는다
it('instructionEditor_restoredThenRenamedWhilePresent_staysEditable', async () => {
  const onYaml = vi.fn()
  const { rerender } = await openDevInstructionsAndEdit(FIXTURE, onYaml)
  rerender(<Harness initial={FIXTURE + '\n  : : bad'} onYaml={onYaml} />)
  rerender(<Harness initial={FIXTURE} onYaml={onYaml} />)
  expect(screen.queryByRole('status')).toBeNull()
  rerender(<Harness initial={FIXTURE.replace('    name: 개발\n', '    name: 개발 단계\n')} onYaml={onYaml} />)
  expect(screen.queryByRole('status')).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: '저장' }))
  expect(doc(onYaml.mock.lastCall![0]).nodes.dev.instructions.trim()).toBe('고친 지시')
})

// WP-2178 — 노드 종류 아이콘: 에이전트는 lucide Bot(Sparkles 아님). 서랍 머리에는 키 코드가 없다
it('nodeDrawer_agentIconIsBot_noKey', async () => {
  renderWithProviders(<Harness initial={FIXTURE} />)
  clickNode('dev')
  const drawer = await screen.findByRole('complementary', { name: '노드 설정' })
  expect(drawer.querySelector('svg.lucide-bot')).not.toBeNull()
  expect(within(drawer).queryByText('dev', { selector: 'code' })).toBeNull()
  expect(within(drawer).getByRole('heading', { level: 3, name: '개발' })).toBeInTheDocument()
})

it('graphNode_agentIconIsBot', () => {
  renderWithProviders(<Harness initial={FIXTURE} />)
  const node = document.querySelector('.react-flow__node[data-id="dev"]')!
  expect(node.querySelector('svg.lucide-bot')).not.toBeNull()
  expect(node.querySelector('svg.lucide-sparkles')).toBeNull()
})

// WP-2178 — 편집기 폭 768 미만이면 서랍이 캔버스 아래 aside 가 아니라 아래 시트(dialog)로 뜬다
it('narrow_nodeOpensBottomSheet', async () => {
  const user = userEvent.setup()
  renderWithProviders(<Harness initial={FIXTURE} />)
  setEditorWidth(390)
  clickNode('dev')
  const sheet = await screen.findByRole('dialog', { name: '노드 설정' })
  expect(within(sheet).getByRole('heading', { level: 3, name: '개발' })).toBeInTheDocument()
  expect(screen.queryByRole('complementary', { name: '노드 설정' })).toBeNull()
  // 손가락으로 누르는 탭 단추가 40px 이 되게 탭 줄 기본 높이(h-9)를 같은 선택자로 48px 로 덮는다 — 실제 높이는 E2E @layout 이 잰다
  expect(within(sheet).getByRole('tablist')).toHaveClass('group-data-[orientation=horizontal]/tabs:h-12')
  await user.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '노드 설정' })).toBeNull())
  expect(document.querySelector('.react-flow__node.selected[data-id="dev"]')).toBeNull()
})

// WP-2178 — 시트 안 입력 칸의 Esc 는 시트를 닫지 않는다(쓰던 글을 지킨다). 한 번 더 누르면 닫힌다
it('narrow_escapeInField_keepsSheet', async () => {
  const user = userEvent.setup()
  renderWithProviders(<Harness initial={FIXTURE} />)
  setEditorWidth(390)
  clickNode('dev')
  await user.click(await screen.findByRole('button', { name: '이름 고치기' }))
  const input = await screen.findByLabelText('노드 이름')
  input.focus()
  await user.keyboard('{Escape}')
  expect(screen.getByRole('dialog', { name: '노드 설정' })).toBeInTheDocument()
  await user.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '노드 설정' })).toBeNull())
})

// WP-2178 — 서랍이 열려 있는 동안은 폭이 바뀌어도 연 순간의 요소(aside/시트)를 지킨다. 바뀌면 안쪽이 다시 마운트되어 열어 둔 창·입력이 사라진다.
// aside 의 모양은 CSS 로 바닥 시트가 된다(WP-3703, E2E 가 잰다).
it('drawerOpenWide_thenNarrow_staysSameAside_reopenBecomesSheet', async () => {
  const user = userEvent.setup()
  renderWithProviders(<Harness initial={FIXTURE} />)
  setEditorWidth(1200)
  clickNode('dev')
  const aside = await screen.findByRole('complementary', { name: '노드 설정' })
  setEditorWidth(390)
  // 같은 요소 그대로(다시 마운트되지 않음), 시트는 뜨지 않는다
  expect(screen.getByRole('complementary', { name: '노드 설정' })).toBe(aside)
  expect(screen.queryByRole('dialog', { name: '노드 설정' })).toBeNull()
  // 닫고 다시 열면 그때의 좁은 폭으로 시트가 뜬다
  await user.click(within(aside).getByRole('button', { name: '서랍 닫기' }))
  await waitFor(() => expect(screen.queryByRole('complementary', { name: '노드 설정' })).toBeNull())
  clickNode('dev')
  expect(await screen.findByRole('dialog', { name: '노드 설정' })).toBeInTheDocument()
})

// WP-3703 — 이름을 고치던 중 폭이 줄어 서랍이 바닥 시트 모양이 되어도 쓰던 글과 초점이 그대로다(다시 마운트하지 않는다)
it('drawerOpenWide_thenNarrow_keepsNameDraftAndFocus', async () => {
  const user = userEvent.setup()
  renderWithProviders(<Harness initial={FIXTURE} />)
  setEditorWidth(1200)
  clickNode('dev')
  await user.click(await screen.findByRole('button', { name: '이름 고치기' }))
  const input = await screen.findByLabelText('노드 이름')
  await user.clear(input)
  await user.type(input, '쓰던 이름')
  setEditorWidth(390)
  expect(screen.getByLabelText('노드 이름')).toBe(input)
  expect(input).toHaveValue('쓰던 이름')
  expect(input).toHaveFocus()
})

// WP-2178 — 반대로 시트가 열린 채 폭이 넓어져도 닫을 때까지 시트로 남는다
it('drawerOpenNarrow_thenWide_staysSheet', async () => {
  renderWithProviders(<Harness initial={FIXTURE} />)
  setEditorWidth(390)
  clickNode('dev')
  await screen.findByRole('dialog', { name: '노드 설정' })
  setEditorWidth(1200)
  expect(screen.getByRole('dialog', { name: '노드 설정' })).toBeInTheDocument()
  expect(screen.queryByRole('complementary', { name: '노드 설정' })).toBeNull()
})

// WP-2178 — 서랍을 연 채 다른 보기에 다녀와 편집기가 다시 마운트되면 폭을 재기 전의 「모름(넓음)」을 붙들면 안 된다 —
// 잰 뒤의 좁은 폭을 따라 아래 시트가 떠야 한다.
it('remountWithOpenDrawer_unmeasuredThenNarrow_becomesSheet', async () => {
  renderWithProviders(<Harness initial={FIXTURE} withViewSwitch />)
  setEditorWidth(390)
  clickNode('dev')
  await screen.findByRole('dialog', { name: '노드 설정' })
  // 편집기를 내렸다 올린다 — 새 편집기는 아직 폭을 못 쟀다(관측 콜백 전). 모달 시트가 바깥을 접근성 트리에서 가리므로 텍스트로 찾는다
  fireEvent.click(screen.getByText('보기 전환'))
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '노드 설정' })).toBeNull())
  fireEvent.click(screen.getByText('보기 전환'))
  setEditorWidth(390)
  expect(await screen.findByRole('dialog', { name: '노드 설정' })).toBeInTheDocument()
  expect(screen.queryByRole('complementary', { name: '노드 설정' })).toBeNull()
})

// WP-2178 코드 리뷰 후속 — 좁은 폭(아래 시트)에서도 개요 → 노드 서랍으로 바뀔 때 시트 안에 있던 포커스가 새 시트 안으로 옮겨진다
// (예전엔 형제 aside 만 찾아 시트에서는 조용히 실패해 포커스가 body 로 떨어졌다).
it('narrow_overviewToNode_focusMovesIntoNewSheet', async () => {
  renderWithProviders(<Harness initial={RECOVERY} problems={graphProblems([OUTCOME_PROBLEM])} />)
  setEditorWidth(390)
  fireEvent.click(document.querySelector('.react-flow__pane')!)
  const overview = await screen.findByRole('dialog', { name: '워크플로우 개요' })
  const row = within(overview).getByRole('button', { name: /결과 도착 노드가 없습니다/ })
  act(() => row.focus())
  expect(overview.contains(document.activeElement)).toBe(true)
  fireEvent.click(row)
  const sheet = await screen.findByRole('dialog', { name: '노드 설정' })
  expect(within(sheet).getByRole('heading', { level: 3, name: '리뷰' })).toBeInTheDocument()
  await waitFor(() => expect(sheet.contains(document.activeElement)).toBe(true))
})

// WP-2184 리뷰 — 노드 보이기 이동 애니메이션(250ms) 도중 사용자가 끌기·휠로 시야를 옮기면 그 목표 시야를 버린다.
// 남겨 두면 다음 보이기 계산이 사용자가 옮긴 시야가 아니라 옛 목표를 기준으로 해, 노드가 화면 밖이어도 옮기지 않거나 사용자 시야를 되돌린다.
it.each([
  ['사용자 이동이 없으면 진행 중 목표 시야를 기준으로 본다', false, 1],
  ['사용자 이동(event 있음) 뒤에는 지금 시야를 기준으로 다시 옮긴다', true, 2],
])('reveal_userMoveDuringAnimation_dropsTarget (%s)', async (_name, userMove, expectedMoves) => {
  // 애니메이션 마감이 지나지 않게 시계를 멈추고, 캔버스는 300×300 으로 재며, 지금 시야는 늘 원점(배율 1)이다
  const now = vi.spyOn(performance, 'now').mockReturnValue(1000)
  try {
    flowSpy.viewport = { x: 0, y: 0, zoom: 1 }
    renderWithProviders(<Harness initial={FIXTURE} />)
    const canvas = screen.getByTestId('workflow-graph-canvas')
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, right: 300, bottom: 300, width: 300, height: 300, x: 0, y: 0, toJSON: () => ({}) })
    // 원점 시야에서 300×300 밖에 있는 가장 아래 노드
    const parsed = parseWorkflowGraph(FIXTURE)
    if ('error' in parsed) throw new Error(parsed.error)
    const placed = placeNodes(parsed.graph, { showAsk: false })
    const far = [...placed.positions].sort((a, b) => b[1].y - a[1].y)[0][0]
    expect(placed.positions.get(far)!.y).toBeGreaterThan(300)
    clickNode(far)
    await waitFor(() => expect(flowSpy.setViewport).toHaveLength(1))
    if (userMove) act(() => { (captured.props as unknown as { onMoveStart: (e: unknown, v: unknown) => void }).onMoveStart(new MouseEvent('wheel'), flowSpy.viewport) })
    // 같은 노드를 다시 연다 — 목표 시야 기준이면 이미 보이므로 옮기지 않고, 지금 시야(원점) 기준이면 다시 옮긴다
    clickNode(far)
    await act(async () => { await new Promise((r) => setTimeout(r, 50)) })
    expect(flowSpy.setViewport).toHaveLength(expectedMoves)
  } finally {
    now.mockRestore()
  }
})

// WP-2179 — nodeKey 가 없는 START_* 문제(START_CONDITIONS_EMPTY)를 고르면 시작 노드 서랍이 열리고 「시작 단계」 절 아래에 문구가 보인다
it('overview_startConditionsEmptyProblem_opensStartDrawerUnderStartSteps', async () => {
  const onOpenYaml = vi.fn()
  const y = FIXTURE.replace(/start:\n {2}- \{ when: \{ assigneeRole: lead \}, to: triage \}\n {2}- \{ when: \{ assigneeRole: developer \}, to: dev \}\n/, 'start: []\n')
  const problem = { severity: 'ERROR' as const, code: 'START_CONDITIONS_EMPTY', message: '시작 조건이 비어 있습니다', line: 1, column: 1, nodeKey: null }
  renderWithProviders(<Harness initial={y} onOpenYaml={onOpenYaml} problems={graphProblems([problem])} />)
  const drawer = await openOverview()
  fireEvent.click(within(drawer).getByRole('button', { name: /시작 조건이 비어 있습니다/ }))
  const nodeDrawer = await screen.findByRole('complementary', { name: '노드 설정' })
  // 고른 노드는 시작 노드(캔버스 선택 표시)
  expect(flowNode('start')).toHaveClass('selected')
  const section = within(nodeDrawer).getByRole('region', { name: '시작 단계' })
  expect(within(section).getByText('시작 조건이 비어 있습니다')).toBeInTheDocument()
  expect(onOpenYaml).not.toHaveBeenCalled()
})

// WP-2179 — 시작 노드 서랍에서 시작 단계를 고치면 YAML start 가 바뀐다(편집기 경로)
it('startDrawer_addCondition_appendsStartEntry', async () => {
  const onYaml = vi.fn()
  renderWithProviders(<Harness initial={FIXTURE} onYaml={onYaml} />)
  clickNode('start')
  const drawer = await screen.findByRole('complementary', { name: '노드 설정' })
  fireEvent.click(within(drawer).getByRole('button', { name: '+ 조건' }))
  expect(doc(onYaml.mock.lastCall![0]).start).toEqual([
    { when: { assigneeRole: 'lead' }, to: 'triage' },
    { when: { assigneeRole: 'developer' }, to: 'dev' },
    // 새 줄은 아직 시작 단계에 안 쓴 첫 역할(planner)로 — 이미 있는 lead 줄과 중복되지 않게
    { when: { assigneeRole: 'planner' }, to: 'triage' },
  ])
})

// WP-2179 — 서버가 nodeKey 없이 내는 start 항목의 역할 문제(REF_ROLE_UNKNOWN)도 시작 노드 서랍의 그 줄을 펼쳐 연다
it('overview_startEntryRoleProblemWithoutNodeKey_opensStartDrawerRow', async () => {
  const line = FIXTURE.split('\n').findIndex((l) => l.includes('assigneeRole: developer')) + 1
  const problem = { severity: 'ERROR' as const, code: 'REF_ROLE_UNKNOWN', message: '역할 developer 이(가) roles 에 없습니다.', line, column: 1, nodeKey: null }
  renderWithProviders(<Harness initial={FIXTURE} problems={graphProblems([problem])} />)
  const drawer = await openOverview()
  fireEvent.click(within(drawer).getByRole('button', { name: /roles 에 없습니다/ }))
  const nodeDrawer = await screen.findByRole('complementary', { name: '노드 설정' })
  const section = within(nodeDrawer).getByRole('region', { name: '시작 단계' })
  const row = within(section).getAllByRole('button').find((b) => b.textContent?.startsWith('담당이 developer이면'))!
  expect(row).toHaveAttribute('aria-expanded', 'true')
  expect(within(section).getByText('역할 developer 이(가) roles 에 없습니다.')).toBeInTheDocument()
})

it('editor_truncatedMergedLabel_keepsFullTextForA11yAndHover', async () => {
  // 같은 두 끝(plan_ok → triage)을 잇는 결과가 여럿이라 합친 라벨이 폭 상한을 넘어 「…」로 준다(WP-2195).
  // 리뷰 후속: 줄인 라벨이어도 선의 접근 이름과 마우스 올림(<title>)에는 전체 문구가 남는다.
  const long = FIXTURE.replace(
    '      revise: { to: triage, assignTo: planner, requireComment: true }',
    [
      '      revise: { to: triage, assignTo: planner, requireComment: true }',
      '      rework_scope_is_too_large: { to: triage, assignTo: planner }',
      '      rework_estimate_exceeds_limit: { to: triage, assignTo: planner }',
    ].join('\n'),
  )
  const full = 'revise · rework_scope_is_too_large · rework_estimate_exceeds_limit'
  renderWithProviders(<Harness initial={long} />)
  await waitFor(() => expect(captured.props?.edges?.some((e) => e.source === 'plan_ok' && e.target === 'triage')).toBe(true))
  const edge = captured.props!.edges!.find((e) => e.source === 'plan_ok' && e.target === 'triage')!
  const shown = (edge.data as { label: string }).label
  expect(shown.endsWith('…')).toBe(true)
  expect(edge.ariaLabel).toContain(`(${full})`)
  const el = document.querySelector<HTMLElement>(`.react-flow__edge[data-id="${edge.id}"]`)!
  expect(el.querySelector('g > title')?.textContent).toBe(full)
  // 줄지 않은 선에는 <title> 을 달지 않는다
  const plain = captured.props!.edges!.find((e) => e.source === 'triage' && e.target === 'dev')!
  expect(document.querySelector(`.react-flow__edge[data-id="${plain.id}"] g > title`)).toBeNull()
})

// WP-2262 — 직접 지정 노드는 부제가 「직접 지정」이고, 지정표 NODE 줄의 활성 사람이 0명이면 기존 문제 표식과 같은 「!」 를 단다
const DIRECT_YAML = `schema: genia/workflow@1
name: 직접
nodes:
  start: { type: start }
  pick:
    type: human_task
    name: 고르기
    assign: direct
    outcomes:
      done: { to: end }
  fill:
    type: agent_task
    name: 채움
    assign: direct
    outcomes:
      done: { to: end }
  free:
    type: human_task
    name: 자유
    outcomes:
      done: { to: end }
  end: { type: end }
`

it('graphNode_directAssign_subtitleAndMissingBadge', async () => {
  server.use(http.get('/api/v1/workflows/42/assignments', () => HttpResponse.json({
    roles: [],
    nodes: [
      { key: 'pick', users: [] },
      // 나간 사람만 남은 줄도 활성 0명이라 「!」
      { key: 'fill', users: [{ id: 9, name: '나간이', active: false }] },
    ],
    warnings: [],
  })))
  renderWithProviders(<Harness initial={DIRECT_YAML} />)
  await waitFor(() => expect(flowNode('pick')!.querySelector('[data-problem-badge]')).not.toBeNull())
  expect(flowNode('pick')).toHaveTextContent('사람 · 직접 지정')
  expect(flowNode('fill')).toHaveTextContent('AI · 직접 지정')
  expect(flowNode('free')).toHaveTextContent('사람 · 지정 없음')
  expect(flowNode('fill')!.querySelector('[data-problem-badge]')).not.toBeNull()
  expect(flowNode('free')!.querySelector('[data-problem-badge]')).toBeNull()
  expect(flowNode('pick')!.getAttribute('aria-label')).toBe('고르기, 사람 · 직접 지정, 경고 있음')
})

it('graphNode_directAssign_withActiveUser_noBadge', async () => {
  server.use(http.get('/api/v1/workflows/42/assignments', () => HttpResponse.json({
    roles: [],
    nodes: [{ key: 'pick', users: [{ id: 1, name: '김', active: true }] }, { key: 'fill', users: [{ id: 1, name: '김', active: true }] }],
    warnings: [],
  })))
  renderWithProviders(<Harness initial={DIRECT_YAML} />)
  await waitFor(() => expect(flowNode('pick')).toHaveTextContent('직접 지정'))
  // 지정표를 받은 뒤에도 활성 사람이 있으면 표식이 없다
  await new Promise((r) => setTimeout(r, 50))
  expect(flowNode('pick')!.querySelector('[data-problem-badge]')).toBeNull()
})
