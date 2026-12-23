// 큰 워크플로우 그래프의 화면 밖 노드 가상화(WP-2805) — 노드가 VIRTUALIZE_MIN_NODES 개 이상이면 xyflow 의
// onlyRenderVisibleElements 를 켜 화면 밖 노드를 그리지 않는다. 40개 미만은 지금처럼 전부 DOM 에 있어야 하고,
// 켠 그래프에서도 키보드(Tab)로 화면 밖 노드까지 닿고 처음 맞춤(useInitialRefit)이 끝나야 한다.
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { useMemo } from 'react'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { afterNextPaint } from '@/lib/afterNextPaint'
import { server } from '@/test/msw/server'
import { renderWithProviders } from '@/test/renderWithProviders'

import type { DrawerState, GraphProblems } from './drawerModel'
import { parseWorkflowGraph } from './graphYaml'
import { fallbackNode } from './useOffscreenNodeFocus'
import { WorkflowCanvas } from './WorkflowCanvas'
import { shouldVirtualize, TOOLS_TOP_INSET, VIRTUALIZE_MIN_NODES } from './workflowFit'
import { WorkflowGraphEditor } from './WorkflowGraphEditor'

// 서랍의 「역할」 절이 읽는 데이터 — 이 파일의 관심 밖이라 편집기 테스트와 같이 비운다
vi.mock('@/hooks/queries/useProjectMembers', () => ({ useProjectMembers: () => ({ data: [] }) }))
vi.mock('@/hooks/queries/useIssueTypes', () => ({ useIssueTypes: () => ({ data: [] }) }))
vi.mock('@/hooks/queries/useLabels', () => ({ useLabels: () => ({ data: [] }) }))
vi.mock('@/hooks/queries/useProjectStatuses', () => ({ useProjectStatusList: () => [] }))

// 처음 맞춤이 걸었는지(setViewport)·ReactFlow 가 받은 prop 을 잡는다. useNodesInitialized 는 진짜 값을 그대로 쓴다(강제하지 않는다) —
// 가상화로 안 그려진 노드를 기다리다 멈추지 않는지(WP-2805)를 보려는 것이다.
const spy = vi.hoisted(() => ({
  props: null as null | { onlyRenderVisibleElements?: boolean },
  setViewport: [] as { x: number; y: number; zoom: number }[],
  // setViewport 에 함께 넘긴 애니메이션 시간(ms) — 「맞춤」 단추 확인용(WP-3290)
  durations: [] as (number | undefined)[],
  // true 면 시야 이동을 기록만 한다 — jsdom 의 d3 전환(200ms)이 테스트 끝에 걸쳐 흔들리지 않게
  stubViewport: false,
  setCenter: [] as { x: number; y: number }[],
  // 시야 이동(setCenter)을 막아 「화면 밖 노드가 끝내 안 그려지는」 상황을 흉내 낸다
  blockCenter: false,
  // 값이 있으면 setCenter 가 그 자리로 대신 옮긴다 — 다음 노드가 아닌 엉뚱한 자리로 가 원래 노드·다음 노드가 모두 시야 밖이 되는 상황
  centerOverride: null as null | { x: number; y: number },
  // 테스트가 읽는 ReactFlow 핸들 — 시야·노드 경계와 내장 fitView 예약(fitViewQueued) 상태
  flow: null as null | ReturnType<typeof import('@xyflow/react').useReactFlow>,
  optionsStore: null as null | ReturnType<typeof import('@xyflow/react').useReactFlowStoreApi>['optionsStore'],
}))
vi.mock('@xyflow/react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@xyflow/react')>()
  const { useMemo: useMemoReact } = await import('react')
  return {
    ...actual,
    ReactFlow: (props: React.ComponentProps<typeof actual.ReactFlow>) => {
      spy.props = props as never
      return <actual.ReactFlow {...props} />
    },
    useReactFlowStoreApi: () => {
      const api = actual.useReactFlowStoreApi()
      spy.optionsStore = api.optionsStore
      return api
    },
    useReactFlow: () => {
      const flow = actual.useReactFlow()
      spy.flow = flow
      return useMemoReact(() => ({
        ...flow,
        setViewport: (v: { x: number; y: number; zoom: number }, o?: { duration?: number }) => {
          spy.setViewport.push(v)
          spy.durations.push(o?.duration)
          if (spy.stubViewport) return Promise.resolve(true)
          return flow.setViewport(v, o)
        },
        setCenter: (x: number, y: number, o?: { zoom?: number; duration?: number }) => {
          spy.setCenter.push({ x, y })
          if (spy.blockCenter) return Promise.resolve(false)
          return spy.centerOverride ? flow.setCenter(spy.centerOverride.x, spy.centerOverride.y, o) : flow.setCenter(x, y, o)
        },
      }), [flow])
    },
  }
})

const CANVAS_WIDTH = 1000
const CANVAS_HEIGHT = 600
const realGetBoundingClientRect = Element.prototype.getBoundingClientRect
// true 면 두 캔버스의 크기를 0 으로 잰다 — 숨은 칸에서 열려 처음 맞춤이 막힌 상황을 흉내 낸다
let canvasHidden = false
const realOffsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')
const realOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')

beforeAll(() => {
  // jsdom 에는 ReactFlow 가 쓰는 DOMMatrixReadOnly 가 없다(ResizeObserver 는 setup.ts 가 깐다)
  vi.stubGlobal('DOMMatrixReadOnly', class { m22 = 1 })
  // xyflow 는 .react-flow 의 offsetWidth·offsetHeight 로 보이는 영역을 안다 — jsdom 은 0 이라 화면 크기를 흉내 낸다
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get() { return this.classList.contains('react-flow') ? CANVAS_WIDTH : 0 } })
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get() { return this.classList.contains('react-flow') ? CANVAS_HEIGHT : 0 } })
  // 처음 맞춤(fitNow)은 캔버스 div 의 getBoundingClientRect 로 크기를 잰다 — 두 캔버스(편집기·읽기 전용)의 크기를 흉내 낸다
  Element.prototype.getBoundingClientRect = function getBoundingClientRect(this: Element) {
    const testId = this.getAttribute('data-testid')
    if (testId === 'workflow-canvas' || testId === 'workflow-graph-canvas') {
      if (canvasHidden) return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}) }
      return { left: 0, top: 0, right: CANVAS_WIDTH, bottom: CANVAS_HEIGHT, width: CANVAS_WIDTH, height: CANVAS_HEIGHT, x: 0, y: 0, toJSON: () => ({}) }
    }
    return realGetBoundingClientRect.call(this)
  }
})
beforeEach(() => {
  canvasHidden = false
  spy.props = null
  spy.setViewport = []
  spy.durations = []
  spy.stubViewport = false
  spy.setCenter = []
  spy.blockCenter = false
  spy.centerOverride = null
  spy.flow = null
  spy.optionsStore = null
  server.use(http.get('/api/v1/workflows/42/assignments', () => HttpResponse.json({ roles: [], nodes: [], warnings: [] })))
})
// 파일이 끝나면 원래 접근자를 복구한다
afterAll(() => {
  Element.prototype.getBoundingClientRect = realGetBoundingClientRect
  if (realOffsetWidth) Object.defineProperty(HTMLElement.prototype, 'offsetWidth', realOffsetWidth)
  if (realOffsetHeight) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', realOffsetHeight)
})

/** 시작 → n1 → … → n{count} → 끝 체인 YAML — 노드는 count + 2 개 */
function chainYaml(count: number): string {
  const keys = Array.from({ length: count }, (_, i) => `n${i + 1}`)
  return [
    'schema: genia/workflow@1',
    'name: 긴 흐름',
    'roles:',
    '  lead: { name: 팀장 }',
    'nodes:',
    '  start: { type: start }',
    ...keys.flatMap((key, i) => [
      `  ${key}:`,
      '    type: agent_task',
      `    name: 단계 ${i + 1}`,
      '    role: lead',
      '    outcomes:',
      `      done: { to: ${i + 1 < count ? keys[i + 1] : 'finish'} }`,
    ]),
    '  finish: { type: end }',
    'start:',
    `  - { when: { assigneeRole: lead }, to: ${keys[0]} }`,
    '',
  ].join('\n')
}

const NO_PROBLEMS: GraphProblems = { problems: [], checking: false, failed: false, stale: false, onRetry: () => {} }

function Editor({ yaml, drawer = null }: { yaml: string; drawer?: DrawerState }) {
  const parsed = useMemo(() => parseWorkflowGraph(yaml), [yaml])
  return (
    <div style={{ width: CANVAS_WIDTH, height: CANVAS_HEIGHT }}>
      <WorkflowGraphEditor
        yaml={yaml}
        parsed={parsed}
        readOnly={false}
        onChange={() => {}}
        onOpenYaml={() => {}}
        drawer={drawer}
        onDrawerChange={() => {}}
        problems={NO_PROBLEMS}
        workflowId={42}
        savedYaml={yaml}
        workflowName="긴 흐름"
        projectKey="WP"
        onRenameWorkflow={async () => {}}
        onDeleteWorkflow={() => {}}
      />
    </div>
  )
}

/**
 * 캔버스 바깥 div(workflow-canvas·workflow-graph-canvas)를 보는 크기 변화 관찰자만 잡아 직접 부른다 — jsdom 은 크기 변화를 알리지 않는다.
 * xyflow 의 노드 측정 관찰자는 건드리지 않는다. 그리기 전에 부르고, 끝나면 restore 한다.
 */
function captureCanvasResize() {
  const observers: { cb: ResizeObserverCallback; ro: ResizeObserver }[] = []
  const Original = globalThis.ResizeObserver
  globalThis.ResizeObserver = class {
    cb: ResizeObserverCallback
    constructor(cb: ResizeObserverCallback) { this.cb = cb }
    observe(target: Element) {
      if (['workflow-canvas', 'workflow-graph-canvas'].includes(target.getAttribute('data-testid') ?? '')) observers.push({ cb: this.cb, ro: this as unknown as ResizeObserver })
    }
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
  return {
    // 잡은 관찰자가 없으면 「안 불렸다」 단언이 헛통과한다
    resize: () => {
      expect(observers.length).toBeGreaterThan(0)
      for (const o of observers) o.cb([], o.ro)
    },
    restore: () => { globalThis.ResizeObserver = Original },
  }
}

/** 노드가 그려질 때까지 기다린다 — 가상화하면 특정 노드가 화면 밖일 수 있어 아무 노드나 하나 보이면 된다 */
const ready = () => waitFor(() => expect(document.querySelector('.react-flow__node')).not.toBeNull())
/** 조건을 만족하는 마지막 원소의 위치(없으면 -1) — 타입 라이브러리(es2022)에 findLastIndex 가 없어 직접 둔다 */
const lastIndexWhere = (items: string[], test: (item: string) => boolean) => items.reduce((last, item, i) => (test(item) ? i : last), -1)
/** 그려진 노드 요소(없으면 null) */
const nodeEl = (id: string) => document.querySelector<HTMLElement>(`.react-flow__node[data-id="${id}"]`)
const mountedIds = () => Array.from(document.querySelectorAll('.react-flow__node')).map((el) => el.getAttribute('data-id')!)
/** 그래프 노드 개수(시작·끝 포함)가 total 이 되는 체인 YAML */
const yamlWithTotal = (total: number) => chainYaml(total - 2)

describe('shouldVirtualize', () => {
  it('threshold_is40_boundary', () => {
    expect(VIRTUALIZE_MIN_NODES).toBe(40)
    expect(shouldVirtualize(0)).toBe(false)
    expect(shouldVirtualize(39)).toBe(false)
    expect(shouldVirtualize(40)).toBe(true)
    expect(shouldVirtualize(121)).toBe(true)
  })
})

describe.each([
  ['편집기', (yaml: string) => renderWithProviders(<Editor yaml={yaml} />)],
  ['읽기 전용 캔버스', (yaml: string) => renderWithProviders(<div style={{ width: CANVAS_WIDTH, height: CANVAS_HEIGHT }}><WorkflowCanvas yaml={yaml} /></div>)],
] as const)('%s — 화면 밖 노드 가상화', (_name, render) => {
  it('39nodes_allMounted_flagOff', async () => {
    render(yamlWithTotal(39))
    await ready()
    expect(spy.props?.onlyRenderVisibleElements).toBeFalsy()
    expect(mountedIds()).toHaveLength(39)
  })

  it('40nodes_offscreenNodesNotMounted_flagOn', async () => {
    render(yamlWithTotal(40))
    await ready()
    expect(spy.props?.onlyRenderVisibleElements).toBe(true)
    const ids = mountedIds()
    expect(ids.length).toBeGreaterThan(0)
    expect(ids.length).toBeLessThan(40)
  })

  it('60nodes_initialRefit_completesWithVirtualization_finalViewportKeptAndBuiltInFitCleared', async () => {
    render(yamlWithTotal(60))
    await ready()
    // 처음 맞춤(useInitialRefit)이 가상화 때문에 그려지지 않은 노드를 기다리다 멈추지 않는다 — 노드를 다 잰다고 보고 시야를 한 번 건다
    await waitFor(() => expect(spy.setViewport.length).toBeGreaterThanOrEqual(1))
    // 80% 이상 배율로, 큰 그래프라 윗변을 도구 줄 바로 아래에 맞춘 위 정렬 시야다(처음 맞춤 규칙, workflowFit)
    const last = spy.setViewport[spy.setViewport.length - 1]
    expect(last.zoom).toBeGreaterThanOrEqual(0.8)
    const bounds = spy.flow!.getNodesBounds(spy.flow!.getNodes())
    expect(last.y).toBeCloseTo(TOOLS_TOP_INSET - bounds.y * last.zoom)
    // 걸어 둔 시야가 그대로 최종 시야다 — 내장 fitView 가 그려진 일부만으로 다시 맞춰 덮지 않았다
    expect(spy.flow!.getViewport()).toEqual(last)
    // 내장 fitView 예약이 비워졌다(가상화 그래프에서 측정 콜백이 내장 맞춤을 돌려 시야를 덮어쓰는 길을 닫는다) — 60개 전부는 한 화면에 안 들어와 일부만 그려진다
    expect(spy.optionsStore!.getState().fitViewQueued).toBe(false)
    await waitFor(() => expect(mountedIds().length).toBeLessThan(60))
  })

  it('under40_builtInFitViewStaysQueued_untouched', async () => {
    render(yamlWithTotal(39))
    await ready()
    // 40 미만은 지금 동작 그대로 — 내장 fitView 예약을 건드리지 않는다(jsdom 은 노드를 재지 않아 예약이 소비되지 않고 남는다)
    expect(spy.optionsStore!.getState().fitViewQueued).toBe(true)
  })

  it.each([
    [39, 200],
    [40, 0],
  ])('fitButton_%dnodes_duration%d', async (total, duration) => {
    render(yamlWithTotal(total))
    await ready()
    spy.durations = []
    spy.stubViewport = true
    fireEvent.click(screen.getByRole('button', { name: '맞춤' }))
    await waitFor(() => expect(spy.durations).toEqual([duration]))
  })

  it('fitButton_userZoomsWhileWaiting_fitDropped', async () => {
    render(yamlWithTotal(40))
    await ready()
    spy.durations = []
    spy.stubViewport = true
    fireEvent.click(screen.getByRole('button', { name: '맞춤' }))
    // 맞춤이 돌기 전에 사용자가 확대했다 — 나중 조작이 이긴다
    fireEvent.click(screen.getByRole('button', { name: '확대' }))
    await act(() => afterNextPaint())
    expect(spy.durations).toEqual([])
  })

  it('edgeToOffscreenNode_stillRendersWhenOneEndIsVisible', async () => {
    render(yamlWithTotal(60))
    await ready()
    const order = ['start', ...Array.from({ length: 58 }, (_, i) => `n${i + 1}`), 'finish']
    const mounted = new Set(mountedIds())
    const idx = lastIndexWhere(order, (id) => mounted.has(id))
    expect(idx).toBeLessThan(order.length - 1)
    // 마지막으로 그려진 노드 → 화면 밖 다음 노드로 가는 선은 한쪽 끝이 보이므로 그려진다
    const from = order[idx]
    const to = order[idx + 1]
    expect(mounted.has(to)).toBe(false)
    expect(document.querySelector(`.react-flow__edge[data-id^="${from}->${to}:"]`)).not.toBeNull()
  })
})

describe('편집기 — 「맞춤」 을 기다리는 사이의 조작', () => {
  it('fitButton_nodeOpenedWhileWaiting_fitDropped', async () => {
    renderWithProviders(<Editor yaml={yamlWithTotal(40)} />)
    await ready()
    spy.durations = []
    spy.stubViewport = true
    fireEvent.click(screen.getByRole('button', { name: '맞춤' }))
    // 맞춤이 돌기 전에 노드를 열었다 — 늦은 맞춤(duration 0)은 버려진다
    fireEvent.click(document.querySelector('.react-flow__node')!)
    await act(() => afterNextPaint())
    expect(spy.durations).not.toContain(0)
  })

  // WP-3290 리뷰 후속 — 버려진 「맞춤」 이 「만지지 않은 시야」 표지를 남기면 다음 크기 변화 때 시야가 전체 맞춤으로 바뀐다
  it.each([
    ['맞춤 뒤 노드를 연다', ['축소', '맞춤', '노드']],
    ['두 번 누른 뒤 노드를 연다', ['축소', '맞춤', '맞춤', '노드']],
    ['두 번 누르는 사이 시야를 만진다', ['맞춤', '축소', '맞춤', '노드']],
  ])('fitButton_cancelled_keepsUserViewportOnResize — %s', async (_name, steps) => {
    const canvas = captureCanvasResize()
    try {
      renderWithProviders(<Editor yaml={yamlWithTotal(40)} />)
      await ready()
      await waitFor(() => expect(spy.setViewport.length).toBeGreaterThanOrEqual(1))
      spy.stubViewport = true
      for (const step of steps) {
        fireEvent.click(step === '노드' ? document.querySelector('.react-flow__node')! : screen.getByRole('button', { name: step }))
      }
      await act(() => afterNextPaint())
      const before = spy.setViewport.length
      act(() => canvas.resize())
      expect(spy.setViewport).toHaveLength(before)
    } finally {
      canvas.restore()
    }
  })
})

describe('편집기 — 가상화한 그래프의 키보드 이동', () => {
  /** 화면에 그려진 마지막 노드(배열 순서상) — 그다음 노드는 그려지지 않았다 */
  async function lastMountedWithOffscreenNext(total: number) {
    renderWithProviders(<Editor yaml={yamlWithTotal(total)} />)
    await ready()
    const order = ['start', ...Array.from({ length: total - 2 }, (_, i) => `n${i + 1}`), 'finish']
    const mounted = new Set(mountedIds())
    const idx = lastIndexWhere(order, (id) => mounted.has(id))
    return { order, idx, mounted }
  }

  it('tabFromLastVisibleNode_panToOffscreenNext_mountsAndFocusesIt', async () => {
    const { order, idx, mounted } = await lastMountedWithOffscreenNext(60)
    expect(idx).toBeGreaterThanOrEqual(0)
    expect(idx).toBeLessThan(order.length - 1)
    const next = order[idx + 1]
    expect(mounted.has(next)).toBe(false)
    const current = nodeEl(order[idx])!
    current.focus()
    fireEvent.keyDown(current, { key: 'Tab' })
    // 다음 노드가 뷰포트로 옮겨 와 그려지고 초점을 받는다
    await waitFor(() => {
      const el = nodeEl(next)
      expect(el).not.toBeNull()
      expect(document.activeElement).toBe(el)
    })
  })

  it('shiftTabFromFirstVisibleNode_panToOffscreenPrevious_mountsAndFocusesIt', async () => {
    const { order, idx: lastIdx } = await lastMountedWithOffscreenNext(60)
    // 맨 끝 노드로 이동해 앞쪽이 화면 밖인 상태를 만든다 — 마지막 노드로 가는 Tab 을 반복하는 대신 마지막 노드를 직접 연다
    const current = nodeEl(order[lastIdx])!
    current.focus()
    fireEvent.keyDown(current, { key: 'Tab' })
    const next = order[lastIdx + 1]
    await waitFor(() => expect(document.activeElement?.getAttribute('data-id')).toBe(next))
    // 이제 화면에 그려진 가장 앞 노드에서 Shift+Tab — 앞 노드는 화면 밖이다
    const mountedNow = new Set(mountedIds())
    const firstIdx = order.findIndex((id) => mountedNow.has(id))
    expect(firstIdx).toBeGreaterThan(0)
    const first = nodeEl(order[firstIdx])!
    first.focus()
    fireEvent.keyDown(first, { key: 'Tab', shiftKey: true })
    const prev = order[firstIdx - 1]
    await waitFor(() => expect(document.activeElement?.getAttribute('data-id')).toBe(prev))
  })

  it('tabToMountedNode_leavesBrowserDefault', async () => {
    renderWithProviders(<Editor yaml={yamlWithTotal(60)} />)
    await ready()
    const ids = mountedIds()
    const current = nodeEl(ids[0])!
    current.focus()
    const notPrevented = fireEvent.keyDown(current, { key: 'Tab' })
    // 다음 노드가 이미 그려져 있으면 브라우저 기본 Tab 이동에 맡긴다(막지 않는다)
    expect(notPrevented).toBe(true)
    expect(spy.setCenter).toHaveLength(0)
  })

  it('under40_tabIsLeftToBrowser_noPanning', async () => {
    renderWithProviders(<Editor yaml={yamlWithTotal(39)} />)
    await ready()
    const current = nodeEl('n1')!
    current.focus()
    const notPrevented = fireEvent.keyDown(current, { key: 'Tab' })
    expect(notPrevented).toBe(true)
    expect(spy.setCenter).toHaveLength(0)
  })

  it('tabTargetNeverMounts_giveUp_refocusesOriginNode_tabNotDead', async () => {
    const { order, idx } = await lastMountedWithOffscreenNext(60)
    const current = nodeEl(order[idx])!
    current.focus()
    spy.blockCenter = true
    fireEvent.keyDown(current, { key: 'Tab' })
    // 시야가 안 옮겨져 다음 노드가 끝내 안 그려진다 — 포기하면 그 방향에 그려진 노드가 없으니 원래 노드로 초점을 돌려 둔다(body 로 떨어지지 않게)
    await waitFor(() => expect(document.activeElement).toBe(current), { timeout: 3000 })
    expect(nodeEl(order[idx + 1])).toBeNull()
  })

  it('tabTargetNeverMounts_originAlsoGone_giveUp_focusesNearestDrawnNodeInDirection', async () => {
    const { order, idx } = await lastMountedWithOffscreenNext(60)
    const next = order[idx + 1]
    const current = nodeEl(order[idx])!
    current.focus()
    // 시야가 뒤쪽 한참 아래(n45 근처)로 가 원래 노드·다음 노드가 모두 시야 밖이 된다
    const far = spy.flow!.getInternalNode('n45')!.internals.positionAbsolute
    spy.centerOverride = { x: far.x + 50, y: far.y + 20 }
    fireEvent.keyDown(current, { key: 'Tab' })
    await waitFor(() => expect(document.activeElement?.getAttribute('data-id')).toBeTruthy(), { timeout: 3000 })
    // Tab 이 죽지 않고, 그 방향(앞)에서 그래프 순서상 가장 가까운 그려진 노드가 초점을 받는다
    const drawn = mountedIds()
    expect(drawn).not.toContain(next)
    expect(drawn).not.toContain(order[idx])
    expect(document.activeElement?.getAttribute('data-id')).toBe(fallbackNode(order, drawn, order[idx], true))
    expect(document.activeElement?.classList.contains('react-flow__node')).toBe(true)
  })

  it('userMovesFocusWhileWaiting_lateMountedNodeDoesNotStealFocus', async () => {
    const { order, idx } = await lastMountedWithOffscreenNext(60)
    const next = order[idx + 1]
    const current = nodeEl(order[idx])!
    current.focus()
    spy.blockCenter = true
    fireEvent.keyDown(current, { key: 'Tab' })
    // 기다리는 동안 사용자가 다른 곳(질문 경로 단추)으로 초점을 옮긴다
    const other = document.querySelector<HTMLElement>('[data-testid="workflow-graph-tools"] button:last-of-type')!
    other.focus()
    expect(document.activeElement).toBe(other)
    // 그 뒤 노드가 그려져도(시야 이동을 풀어 직접 옮긴다) 초점을 빼앗지 않는다
    spy.blockCenter = false
    const internal = spy.flow!.getInternalNode(next)!
    await spy.flow!.setCenter(internal.internals.positionAbsolute.x + 50, internal.internals.positionAbsolute.y + 20, { zoom: spy.flow!.getZoom(), duration: 0 })
    await waitFor(() => expect(nodeEl(next)).not.toBeNull())
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(document.activeElement).toBe(other)
  })

  it('a11yLabelsAndSelection_stillWorkOnMountedNodes', async () => {
    renderWithProviders(<Editor yaml={yamlWithTotal(60)} drawer={{ kind: 'node', key: 'n1', tab: 'settings' }} />)
    await ready()
    const el = nodeEl('n1')!
    expect(el.getAttribute('aria-label')).toBe('단계 1, AI · 팀장')
    expect(el.querySelector('[data-shape="card"]')).toHaveClass('ring-2')
  })
})

// WP-2805 리뷰 — Tab 으로 화면 밖 노드에 옮겨 간 시야는 사용자가 옮긴 것과 같아, 그 뒤 캔버스 크기가 바뀌어도 처음 맞춤으로 되돌리지 않는다
// (되돌리면 초점 노드가 다시 시야 밖으로 밀려 사라진다). 편집기·읽기 전용 캔버스가 같아야 한다.
describe.each([
  ['편집기', (yaml: string) => renderWithProviders(<Editor yaml={yaml} />)],
  ['읽기 전용 캔버스', (yaml: string) => renderWithProviders(<div style={{ width: CANVAS_WIDTH, height: CANVAS_HEIGHT }}><WorkflowCanvas yaml={yaml} /></div>)],
] as const)('%s — Tab 이동 뒤 크기 변화', (_name, render) => {
  it('tabPan_thenResize_doesNotRefitAndKeepsFocusedNodeInView', async () => {
    const canvas = captureCanvasResize()
    try {
      render(yamlWithTotal(60))
      await ready()
      await waitFor(() => expect(spy.setViewport.length).toBeGreaterThanOrEqual(1))
      const order = ['start', ...Array.from({ length: 58 }, (_, i) => `n${i + 1}`), 'finish']
      const mounted = new Set(mountedIds())
      const idx = lastIndexWhere(order, (id) => mounted.has(id))
      const next = order[idx + 1]
      const current = nodeEl(order[idx])!
      current.focus()
      fireEvent.keyDown(current, { key: 'Tab' })
      await waitFor(() => expect(document.activeElement?.getAttribute('data-id')).toBe(next))
      const afterTab = spy.setViewport.length
      const viewport = spy.flow!.getViewport()
      // 크기가 바뀌었다고 알린다 — 처음 맞춤으로 되돌리지 않는다
      act(() => canvas.resize())
      expect(spy.setViewport).toHaveLength(afterTab)
      expect(spy.flow!.getViewport()).toEqual(viewport)
      expect(nodeEl(next)).not.toBeNull()
    } finally {
      canvas.restore()
    }
  })
})

// WP-2805 리뷰 — 서랍이 열려 시야를 서랍 노드로 옮긴 뒤에 막혔던 처음 맞춤이 재시도돼도(가상화 그래프) 옮긴 시야를 되돌리지 않는다
describe('편집기 — 서랍이 열린 가상화 그래프의 처음 맞춤', () => {
  const OPEN_N30: DrawerState = { kind: 'node', key: 'n30', tab: 'settings' }

  it('drawerOpen_viewAlreadyMoved_retriedInitialFitDoesNotOverrideIt', async () => {
    // 캔버스가 0 크기일 때 열려 처음 맞춤이 막힌다
    canvasHidden = true
    const yaml = yamlWithTotal(60)
    const { rerender } = renderWithProviders(<Editor yaml={yaml} />)
    await ready()
    expect(spy.setViewport).toHaveLength(0)
    // 서랍이 열리며 시야가 서랍 노드로 옮겨졌다(드러내기가 한 일) — 같은 효과를 직접 건다
    rerender(<Editor yaml={yaml} drawer={OPEN_N30} />)
    const n30 = spy.flow!.getInternalNode('n30')!.internals.positionAbsolute
    const moved = { x: -n30.x + 100, y: -n30.y + 100, zoom: 1 }
    await act(async () => { await spy.flow!.setViewport(moved, { duration: 0 }) })
    // 캔버스가 보이게 되고 YAML 이 다시 계산돼(막힌 처음 맞춤 재시도) 와도 옮긴 시야가 남는다
    canvasHidden = false
    rerender(<Editor yaml={yaml + '# 갱신\n'} drawer={OPEN_N30} />)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(spy.setViewport).toHaveLength(0)
    expect(spy.flow!.getViewport()).toEqual(moved)
  })

  it('drawerOpen_viewNeverMoved_retriedInitialFitStillFits', async () => {
    // 시야를 아직 아무도 옮기지 않았으면(서랍이 열린 채 마운트된 딥링크) 개요 맞춤을 건다 — 시야가 기본 자리(0,0)에 남지 않게
    canvasHidden = true
    const yaml = yamlWithTotal(60)
    const { rerender } = renderWithProviders(<Editor yaml={yaml} drawer={OPEN_N30} />)
    await ready()
    expect(spy.setViewport).toHaveLength(0)
    canvasHidden = false
    rerender(<Editor yaml={yaml + '# 갱신\n'} drawer={OPEN_N30} />)
    await waitFor(() => expect(spy.setViewport.length).toBeGreaterThanOrEqual(1))
  })
})

describe('fallbackNode — 끝내 안 그려질 때 초점 둘 노드', () => {
  const order = ['a', 'b', 'c', 'd', 'e']
  it('forward_picksNearestDrawnAfterCurrent', () => {
    expect(fallbackNode(order, ['a', 'd', 'e'], 'b', true)).toBe('d')
  })
  it('backward_picksNearestDrawnBeforeCurrent', () => {
    expect(fallbackNode(order, ['a', 'b', 'e'], 'd', false)).toBe('b')
  })
  it('noDrawnNodeInThatDirection_null', () => {
    expect(fallbackNode(order, ['a', 'b'], 'b', true)).toBeNull()
    expect(fallbackNode(order, ['d', 'e'], 'd', false)).toBeNull()
    expect(fallbackNode(order, ['a'], 'zz', true)).toBeNull()
  })
})
