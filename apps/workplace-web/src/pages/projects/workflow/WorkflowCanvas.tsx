import '@xyflow/react/dist/style.css'

import {
  Background, ConnectionMode, type Edge, getViewportForBounds, MarkerType, type Node, Panel, type PanelPosition, ReactFlow, ReactFlowProvider, useReactFlow,
  useViewport,
} from '@xyflow/react'
import { MessageCircleQuestion, Minus, Plus } from 'lucide-react'
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { Button } from '@/components/ui/button'
import { formatDurationMs } from '@/lib/formatters'
import { edgeCurve, type KeyedCurveBox } from '@/lib/graphCurves'
import { TOGGLE_ON_CLASS, TOGGLE_ON_SOLID_CLASS } from '@/lib/selectionStyles'
import { cn } from '@/lib/utils'
import {
  type AskMark, collapsedDurations, collapsedRunPaint, edgeKey, type NodePaint, paintRun, questionOwners, runAskMarks, traversedEdges, type WorkflowRunDetail,
} from '@/lib/workflowRuns'

import { stopFlowKeys } from './flowKeys'
import { edgeAriaLabel, GRAPH_ARIA_LABEL_CONFIG_READONLY, nodeAriaLabel } from './graphA11y'
import { drawnEdge, edgeTangent, flowHandles, isShapeNode, nodeSize, routedPoints } from './graphLayout'
import { parseWorkflowGraph, placeNodes, type WorkflowGraph } from './graphYaml'
import { type FlowNodeData, GraphLegend, RoutedEdge, type RoutedEdgeData, WorkflowNodeView } from './WorkflowGraphShapes'

/*
 * 워크플로우 그래프 캔버스의 공용 조각(WP-2237) — 편집기(WorkflowGraphEditor)와 실행 보기 캔버스가 같은 노드·선·배율 도구로
 * 같은 그림을 그리도록 편집기에서 떼어 낸 것이다. 편집 동작(서랍·끌기·연결·문제 표시·YAML 동기)은 편집기에 남는다.
 */

// 컴포넌트 밖에 두어야 ReactFlow 가 매 렌더마다 노드·간선 종류를 다시 만들지 않는다.
// eslint-disable-next-line react-refresh/only-export-components -- 편집기·실행 보기 ReactFlow 가 같은 노드·간선 종류 객체를 함께 쓴다(WP-2237)
export const nodeTypes = { workflow: WorkflowNodeView }
// eslint-disable-next-line react-refresh/only-export-components -- 위와 같다
export const edgeTypes = { routed: RoutedEdge }
/** 간선 끝 화살표 — 위→아래 흐름의 방향을 보인다. */
const EDGE_MARKER = { type: MarkerType.ArrowClosed, width: 16, height: 16 }
const BACK_EDGE_MARKER = { ...EDGE_MARKER, color: 'var(--warning-text)' }
/** 실행이 지나간 선의 화살촉 — 선과 같은 성공색(WP-2237) */
const TRAVERSED_EDGE_MARKER = { ...EDGE_MARKER, color: 'var(--success)' }

/**
 * 배율 한계 — 하한 0.2, 상한 2. 맞춤 계산과 확대·축소 한계 판단이 ReactFlow minZoom·maxZoom 과 함께 쓴다.
 * WP-2188: 하한이 0.5 면 노드가 많은 큰 그래프의 「맞춤」이 50% 에서 멈춰 다 들어오지 않았다 — 0.2 까지 내려 큰 그래프도 한눈에 맞춘다.
 * 작은 그래프는 getViewportForBounds 가 MAX_ZOOM 까지만 키우므로 그대로 크게 맞춰진다.
 */
export const MIN_ZOOM = 0.2
export const MAX_ZOOM = 2
/** 캔버스 왼쪽 위 도구 패널이 덮는 높이(px) — FIT_VIEW_OPTIONS.padding.top 과 같다(WP-2178) */
export const TOOLS_TOP_INSET = 64
/**
 * 처음 맞춤·「맞춤」 단추가 함께 쓰는 여백(WP-2178) — 위는 왼쪽 위 도구 줄(좁은 폭 단추 40px + 패널 위치 12px + 여유 12px)을 덮을 만큼 남겨
 * 노드가 도구 밑에 가려지지 않게 한다. 아래는 왼쪽 아래 범례(좁은 폭에서 두 줄 ≈48px + 위치 12px)와 좁은 폭 배율 상자(40px + 12px)를
 * 덮을 만큼 남긴다 — 좁은 폭 실화면에서 「끝」 노드가 범례 밑에 가려졌다(WP-2178).
 */
export const FIT_VIEW_OPTIONS = { padding: { top: `${TOOLS_TOP_INSET}px`, right: '24px', bottom: '72px', left: '24px' } } as const

/** 도구 패널 단추 공통 — 바깥 상자가 없으니 단추마다 불투명 배경·그림자를 입고, 좁은 편집기(터치)는 40px·편집기 폭 @3xl/editor 이상은 32px */
// WP-2188: 다크의 --card·--accent 는 알파(4.5%·7%)라 단추 배경으로 깔면 뒤의 노드가 비친다. 그래서 불투명한 bg-popover 로 고정한다
// (outline 변형의 dark:bg-input/30 · hover:bg-accent · dark:hover:bg-input/50 도 같은 색으로 덮는다). hover 는 불투명한 토큰이 없어
// 배경 이미지 한 겹(accent 틴트)만 올린다 — 이미지는 색 위에 그려지므로 단추는 불투명한 채 hover 만 눈에 띈다. shrink-0 — 한 줄 스크롤에서 단추가 찌그러지지 않게.
// 꺼짐(저장·게시 중 readOnly): Button 기본 disabled:opacity-50 은 불투명 배경까지 반투명으로 만든다. 다크는 노드 글자가 밝아 또렷이 비치므로
// 다크에서만 opacity-100 으로 되돌리고 꺼짐은 muted 글자색으로 보인다. 라이트는 흰 바탕 위 흰 노드라 비침이 거의 없어 앱 공통 꺼짐(opacity-50)을 그대로 둔다.
export const TOOL_BUTTON_CLASS = 'h-10 shrink-0 dark:disabled:opacity-100 dark:disabled:text-muted-foreground bg-popover dark:bg-popover hover:bg-popover dark:hover:bg-popover hover:bg-[image:linear-gradient(var(--accent),var(--accent))] shadow-sm @3xl/editor:h-8'
// 질문 경로 켜짐: 토글 켜짐(TOGGLE_ON_CLASS)에 불투명 바탕을 더한 TOGGLE_ON_SOLID_CLASS 를 뒤에 병합해 hover 틴트를 켜짐 틴트로 덮는다
export const ASK_ON_CLASS = cn(TOGGLE_ON_CLASS, TOGGLE_ON_SOLID_CLASS)
// 캔버스에 떠 있는 상자(패널·범례·미니맵) 공통 모양 — 불투명 bg-popover 로 뒤의 노드·선이 비치지 않게 한다(다크 --card 는 반투명)
export const PANEL_SURFACE_CLASS = 'rounded-md border bg-popover p-1 shadow-sm'

/**
 * 캔버스 위에 떠 있는 도구 패널 — 카드 배경·테두리로 얹혀도 읽히게 하고, ReactFlow 키(Space·화살표·Delete/Backspace)만 올리지 않는다
 * (단추의 Space 가 이동 켜짐으로 읽히지 않게). 위치·testid·추가 class 만 받는다.
 */
export function FloatingPanel({ position, testId, className, bare, children }: {
  position: PanelPosition
  testId: string
  className?: string
  /** true 면 바깥 테두리·배경·그림자·패딩 없이 단추만 띄운다(도구 패널 — 단추가 각자 카드 배경을 입는다, WP-2178) */
  bare?: boolean
  children: ReactNode
}) {
  return (
    <Panel position={position} data-testid={testId} onKeyDown={stopFlowKeys} className={cn('flex items-center gap-1', !bare && PANEL_SURFACE_CLASS, className)}>
      {children}
    </Panel>
  )
}

/**
 * 확대·축소·맞춤 단추와 현재 배율. ReactFlow 안(Provider 아래)에서만 쓸 수 있다. 읽기 전용이어도 보기 조작이라 켜 둔다.
 * onZoom — 확대·축소로 배율이 실제로 바뀔 때(한계 배율이 아닐 때) 알린다: 사용자가 배율을 정했으니 편집기는 자동 다시 맞춤을 끈다(WP-2178 리뷰).
 *   단추로 바꾼 시야는 onMoveStart 의 event 가 null 이라 거기서 잡히지 않는다.
 * onFit — 「맞춤」: 편집기가 처음 맞춤으로 바로 돌리고 자동 다시 맞춤을 다시 켠다(ReactFlow fitView() 는 노드 갱신까지 미뤄질 수 있어 쓰지 않는다).
 */
export function ZoomControls({ onZoom, onFit }: { onZoom: () => void; onFit: () => void }) {
  const { zoomIn, zoomOut } = useReactFlow()
  const { zoom } = useViewport()
  // 좁은 편집기(@3xl/editor 미만 — 캔버스 폭이 아니라 편집기 폭, 서랍을 열어도 그대로)에서는 왼쪽 위 도구와 겹치지 않게 오른쪽 아래로 내린다. keydown 은 ReactFlow 로 올리지 않는다(단추의 Space 가 이동 켜짐으로 읽히지 않게)
  return (
    <FloatingPanel position="top-right" testId="workflow-graph-zoom" className="text-xs !top-auto !bottom-0 @3xl/editor:!top-0 @3xl/editor:!bottom-auto">
      <Button type="button" variant="ghost" size="icon-xs" className="size-10 @3xl/editor:size-6" aria-label="축소" onClick={() => { if (zoom > MIN_ZOOM) onZoom(); void zoomOut() }}><Minus /></Button>
      <span className="w-10 text-center tabular-nums">{Math.round(zoom * 100)}%</span>
      <Button type="button" variant="ghost" size="icon-xs" className="size-10 @3xl/editor:size-6" aria-label="확대" onClick={() => { if (zoom < MAX_ZOOM) onZoom(); void zoomIn() }}><Plus /></Button>
      <Button type="button" variant="ghost" size="xs" className="h-10 @3xl/editor:h-6" onClick={onFit}>맞춤</Button>
    </FloatingPanel>
  )
}

/** 노드에 입히는 실행 칠(WP-2237) — 접힘에 맞춘 노드별 칠·머문 시간(ms)·질문 표식 */
interface NodeOverlay {
  paint: Record<string, NodePaint>
  durations: Record<string, number>
  askMarks: Record<string, AskMark>
}

/** useFlowElements 의 보기 선택 — 질문 경로 펼침, 선택 노드, 노드별 검사 등급(편집기), 실행 칠(실행 보기) */
export interface FlowElementsOptions {
  showAsk: boolean
  selected?: string | null
  problemLevels?: Map<string, 'ERROR' | 'WARNING'>
  run?: CanvasRun
}

/**
 * graph 를 ReactFlow 노드·선으로 바꾸는 훅 — placeNodes 배치 결과에서 보이는 노드(view.nodes)와 배치된 선(layout.edges)을 만든다.
 * 편집기와 실행 보기가 함께 써 두 화면의 그림이 같다. 반환하는 view·layout·positions 는 편집기의 시야·서랍 판정이 쓴다.
 */
// eslint-disable-next-line react-refresh/only-export-components -- 편집기·실행 보기 캔버스가 함께 쓰는 훅이라 캔버스 조각과 같은 파일에 둔다(WP-2237)
export function useFlowElements(graph: WorkflowGraph, { showAsk, selected = null, problemLevels, run }: FlowElementsOptions) {
  const roleNames = useMemo(() => new Map(graph.roles.map((r) => [r.key, r.name ?? r.key])), [graph.roles])
  const placed = useMemo(() => placeNodes(graph, { showAsk }), [graph, showAsk])
  const { positions, layout, view } = placed
  // 실행 칠(WP-2237) — 접혔으면 배치가 실제로 숨긴 질문 노드(graph 에 있고 view 에 없는 노드)의 「지금」·「실패」 칠과 머문 시간을
  // 주인 노드로 옮기고 💬 표식을 단다. 숨김 판정을 배치 결과 하나에서 읽어 그림과 칠이 늘 같은 집합을 쓴다.
  // 칠(paintRun)·지나간 선은 상세가 바뀔 때만, 머문 시간은 분마다 바뀌므로 노드 칠에만 닿게 나눠 계산한다.
  const detail = run?.detail
  const fullPaint = useMemo(() => (detail ? paintRun(detail) : undefined), [detail])
  const owners = useMemo(() => {
    const shown = new Set(view.nodes.map((n) => n.key))
    return questionOwners(new Set(graph.nodes.filter((n) => !shown.has(n.key)).map((n) => n.key)), graph.edges)
  }, [graph, view])
  const overlay = useMemo<NodeOverlay | undefined>(() => (run && detail && fullPaint ? {
    paint: collapsedRunPaint(fullPaint, owners),
    durations: collapsedDurations(run.durations, owners),
    askMarks: runAskMarks(detail, fullPaint, owners),
  } : undefined), [run, detail, fullPaint, owners])
  // 실제로 지나간 선 — 그래프의 선 모두를 후보로 잰다(배치 결과의 선은 그래프 선의 출발·도착 쌍을 합친 것이라 edgeKey 판정 결과가 같다)
  const traversed = useMemo(() => (detail ? traversedEdges(detail.nodeRuns, graph.edges) : undefined), [detail, graph.edges])
  // 화면에 그리는 노드는 보이는 것(view.nodes)뿐이다 — 접혀 숨은 질문 노드는 positions 에도 없다.
  // width·height 를 배치 계산의 nodeSize 와 같게 주어 그려진 상자가 겹침 검사의 상자와 똑같게 한다.
  // 질문 노드(layout.questionKeys)는 알약 크기 — 크기·손잡이 모두 같은 질문 여부로 잰다(WP-2184)
  const nodes: Node<FlowNodeData>[] = useMemo(() => view.nodes.map((n) => {
    const question = layout.questionKeys.has(n.key)
    const size = nodeSize(n, { question })
    const roleName = n.role ? roleNames.get(n.role) ?? n.role : undefined
    const problem = problemLevels?.get(n.key)
    return {
      id: n.key,
      type: 'workflow',
      position: positions.get(n.key) ?? { x: 0, y: 0 },
      width: size.width,
      height: size.height,
      handles: flowHandles(n, { question }),
      data: {
        node: n,
        roleName,
        askHost: !showAsk && view.askHosts.has(n.key),
        commonRecovery: n.key === view.commonErrorTo,
        problem,
        question,
        // 실행 칠(WP-2237) — 질문 표식은 접혔을 때만 생긴다(펼치면 owners 가 비어 질문 노드가 직접 칠해진다)
        ...(overlay && {
          paint: overlay.paint[n.key],
          duration: n.key in overlay.durations ? formatDurationMs(overlay.durations[n.key]) : undefined,
          ask: overlay.askMarks[n.key],
        }),
      },
      // 스크린리더용 한국어 이름(표시 이름, 담당) — React Flow 기본은 영어 안내라 직접 준다(WP-2052). 검사 결과가 있으면 끝에 붙인다(WP-2091)
      ariaLabel: nodeAriaLabel(n, roleName, problem),
      selected: n.key === selected,
      // 가상 노드만 막고, 나머지는 undefined 로 두어 ReactFlow 의 nodesDraggable·nodesConnectable(readOnly)을 따르게 한다
      // 질문 경로를 펼친 보기는 보기 전용 배치라 끌어 옮길 수 없다(끌면 접힘 배치 좌표를 덮어쓴다)
      draggable: n.virtual || showAsk ? false : undefined,
      connectable: n.virtual ? false : undefined,
    }
  }), [view, layout, positions, roleNames, selected, showAsk, problemLevels, overlay])
  // 간선은 배치 결과(평행 간선을 합치고 숨길 선을 뺀 것)를 그대로 쓴다. 배치 때 양 끝 자리를 실어 옮겼는지 판정하게 한다.
  // 선 이름용 「노드 키 → 표시 이름」 맵(WP-2052)
  const nodeNames = useMemo(() => new Map(graph.nodes.map((n) => [n.key, n.name ?? n.key])), [graph.nodes])
  // 선 모양(곡선·장애물 검사)은 배치에만 달렸다 — 실행 칠과 나눠, 머문 시간이 바뀔 때 모든 선을 다시 계산하지 않는다
  const baseEdges: Edge<RoutedEdgeData>[] = useMemo(() => {
    const shapeKeys = new Set(view.nodes.filter(isShapeNode).map((n) => n.key))
    // 출발·도착 쌍마다 ask 가 아닌 선이 있는지 — 선마다 view.edges 를 훑지 않도록 미리 모은다
    const pairKey = (from: string, to: string) => `${from}\u0000${to}`
    const nonAskPairs = new Set(view.edges.filter((x) => x.kind !== 'ask').map((x) => pairKey(x.from, x.to)))
    // 곡선이 피할 노드 상자 — 그리는 자리(positions)와 배치 크기(layout.sizes). 간선마다 양 끝 노드만 뺀다(WP-2184)
    const boxes: KeyedCurveBox[] = []
    for (const [key, { x, y }] of positions) {
      const size = layout.sizes.get(key)
      if (size) boxes.push({ key, x, y, width: size.width, height: size.height })
    }
    return layout.edges.map((e) => {
      // 되돌림·점선·손잡이는 그린 자리로 한 번에 정한다(양 끝이 배치 자리를 벗어났으면 두 노드 가운데 y 로 가른다)
      const { back, dashed, sourceHandle, targetHandle } = drawnEdge(e, positions, layout)
      // 합친 묶음이 모두 질문 경로 선이면 접근 이름을 「(질문)」으로 읽는다 — 묶음에는 종류가 없어 원래 간선에서 본다
      const askOnly = !nonAskPairs.has(pairKey(e.from, e.to))
      const points = routedPoints(e, layout, shapeKeys)
      // 돌아오는 질문 선은 배치가 라벨 자리를 비웠다(labelPos null) — 끌어 옮긴 대체 경로에서도 라벨을 그리지 않게 글자를 비운다
      const label = e.question && e.labelPos === null ? '' : e.label
      return {
      id: e.id,
      source: e.from,
      target: e.to,
      type: 'routed',
      sourceHandle,
      targetHandle,
      // 스크린리더용 한국어 이름(출발 → 도착, WP-2052)
      ariaLabel: edgeAriaLabel({ id: e.id, from: e.from, to: e.to, label: e.fullLabel, kind: askOnly ? 'ask' : 'outcome' }, nodeNames),
      // 되돌림 선은 화살촉도 선과 같은 글자 강도 색으로 — 기본 화살촉(회색)이면 선과 따로 보인다(질문 선은 drawnEdge 가 back=false 로 준다)
      markerEnd: back ? BACK_EDGE_MARKER : EDGE_MARKER,
      data: {
        label, fullLabel: e.fullLabel, points, path: edgeCurve(points, boxes, e.from, e.to, edgeTangent(e)), labelPos: e.labelPos, back, dashed, question: e.question,
        fromAt: layout.positions.get(e.from), toAt: layout.positions.get(e.to),
      },
      }
    })
  }, [layout, view, nodeNames, positions])
  // 실행이 실제로 지나간 선(WP-2237) — 그 선과 화살촉만 성공색으로 덧입힌다
  const edges = useMemo(() => (traversed ? baseEdges.map((edge) => (traversed.has(edgeKey(edge.source, edge.target))
    ? { ...edge, markerEnd: TRAVERSED_EDGE_MARKER, data: { ...edge.data!, traversed: true } }
    : edge)) : baseEdges), [baseEdges, traversed])
  const commonRecoveryName = view.commonErrorTo
    ? (graph.nodes.find((n) => n.key === view.commonErrorTo)?.name ?? view.commonErrorTo)
    : null
  return { nodes, edges, view, layout, positions, commonRecoveryName }
}


/** 실행 보기 캔버스가 받는 실행 한 건 — 상세 응답과 노드별 머문 시간(ms, nodeDurationsMs 결과) */
export interface CanvasRun {
  detail: WorkflowRunDetail
  durations: Record<string, number>
}

/**
 * 읽기 전용 그래프 본체(WP-2237) — ReactFlowProvider 안에서만 쓴다. 편집기와 같은 노드·선(useFlowElements)·배율 도구·범례를 그리되
 * 끌기·연결·선택·서랍·미니맵은 없다. 보기 조작은 「질문 경로」 펼침과 확대·축소·맞춤뿐이다.
 */
function ReadOnlyCanvas({ graph, run, ariaLabel }: { graph: WorkflowGraph; run?: CanvasRun; ariaLabel: string }) {
  const flow = useReactFlow()
  const canvasRef = useRef<HTMLDivElement>(null)
  // 질문 경로 펼침 — 편집기와 같은 기본(접힘)
  const [showAsk, setShowAsk] = useState(false)
  const { nodes, edges, commonRecoveryName } = useFlowElements(graph, { showAsk, run })
  // 사용자가 시야를 만졌는지 — 만지지 않았으면 캔버스 크기가 바뀔 때 다시 맞춘다(편집기와 같은 규칙, WP-2178)
  const viewTouched = useRef(false)
  const markViewTouched = useCallback(() => { viewTouched.current = true }, [])
  // 처음 맞춤과 같은 시야로 지금 바로 맞춘다 — 편집기 fitNow 와 같은 계산(ReactFlow fitView() 는 노드 갱신까지 미뤄질 수 있다)
  const fitNow = useCallback((duration = 200) => {
    const canvas = canvasRef.current
    const nodesNow = flow.getNodes()
    if (!canvas || nodesNow.length === 0) return
    const rect = canvas.getBoundingClientRect()
    if (rect.width === 0 || rect.height === 0) return
    void flow.setViewport(getViewportForBounds(flow.getNodesBounds(nodesNow), rect.width, rect.height, MIN_ZOOM, MAX_ZOOM, FIT_VIEW_OPTIONS.padding), { duration })
  }, [flow])
  const fitFromButton = useCallback(() => {
    viewTouched.current = false
    fitNow()
  }, [fitNow])
  // 세 칸 보기의 칸 폭이 바뀌거나 창 크기가 바뀌면 줄어든 캔버스에 다시 맞춘다 — 계속 바뀌는 크기 변화라 애니메이션 없이(0)
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => { if (!viewTouched.current) fitNow(0) })
    observer.observe(canvas)
    return () => observer.disconnect()
  }, [fitNow])
  return (
    // ReactFlow 의 .react-flow 는 height: 100% 라 부모 높이가 확정이어야 한다 — 부르는 칸이 높이를 준다(h-full)
    // 바깥은 @container/editor — 배율 도구·도구 단추(ZoomControls·TOOL_BUTTON_CLASS)의 @3xl/editor 규칙이 이 캔버스 폭으로 갈린다
    // (넓으면 오른쪽 위 작은 단추, 좁으면 오른쪽 아래 40px). 한 요소에는 컨테이너 이름을 하나만 달 수 있어 범례용 @container/canvas 는 안쪽에 둔다.
    <div ref={canvasRef} data-testid="workflow-canvas" className="@container/editor relative h-full min-h-0 w-full">
      <div className="@container/canvas relative h-full min-h-0 w-full">
        <ReactFlow
          nodes={nodes}
          edges={edges}
          aria-label={ariaLabel}
          ariaLabelConfig={GRAPH_ARIA_LABEL_CONFIG_READONLY}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          fitView
          fitViewOptions={FIT_VIEW_OPTIONS}
          minZoom={MIN_ZOOM}
          maxZoom={MAX_ZOOM}
          // 사용자가 일으킨 이동(event 있음)만 센다 — 프로그램 이동(맞춤)은 event 가 null
          onMoveStart={(event) => { if (event) markViewTouched() }}
          nodesDraggable={false}
          nodesConnectable={false}
          elementsSelectable={false}
          // 선의 도착 끝도 s-* (source) 손잡이라 느슨한 모드여야 선이 그려진다 — 편집기와 같다(WP-2089)
          connectionMode={ConnectionMode.Loose}
          deleteKeyCode={null}
          proOptions={{ hideAttribution: true }}
        >
          <Background />
          <FloatingPanel position="top-left" testId="workflow-canvas-tools" bare>
            {/* 켜짐은 편집기와 같은 「토글 켜짐」 클래스로 보인다 */}
            <Button type="button" variant="outline" size="sm" aria-pressed={showAsk} className={cn(TOOL_BUTTON_CLASS, showAsk && ASK_ON_CLASS)} onClick={() => setShowAsk((v) => !v)}>
              <MessageCircleQuestion aria-hidden="true" />질문 경로
            </Button>
          </FloatingPanel>
          <ZoomControls onZoom={markViewTouched} onFit={fitFromButton} />
        </ReactFlow>
        <GraphLegend commonRecoveryName={commonRecoveryName} />
      </div>
    </div>
  )
}

/**
 * 읽기 전용 워크플로우 캔버스(WP-2237) — 실행 보기의 그래프 칸과 비관리자 그래프 탭이 편집기와 같은 그림으로 워크플로우를 보인다.
 * run 을 주면 그 실행을 칠한다(지나옴·지금·실패·안 감, 머문 시간, 지나간 선, 접힌 질문 단계 표식). YAML 문법 오류면 그래프 대신 안내 한 줄.
 */
export function WorkflowCanvas({ yaml, run, ariaLabel = '워크플로우 그래프' }: { yaml: string; run?: CanvasRun; ariaLabel?: string }) {
  const parsed = useMemo(() => parseWorkflowGraph(yaml), [yaml])
  if (!('graph' in parsed)) return <p role="alert">YAML 에 문법 오류가 있어 그래프로 볼 수 없습니다.</p>
  return (
    <ReactFlowProvider>
      <ReadOnlyCanvas graph={parsed.graph} run={run} ariaLabel={ariaLabel} />
    </ReactFlowProvider>
  )
}
