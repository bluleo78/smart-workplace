import '@xyflow/react/dist/style.css'

import {
  Background, ConnectionMode, type Edge, MarkerType, type Node, Panel, type PanelPosition, ReactFlow, ReactFlowProvider,
  useReactFlow, useViewport,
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
import { parseWorkflowGraphCached, placeNodes, type WorkflowGraph } from './graphYaml'
import { useStableElements } from './stableElements'
import { useInitialRefit } from './useInitialRefit'
import { useOffscreenNodeFocus } from './useOffscreenNodeFocus'
import { type FitMode, fitViewportFor, INITIAL_FIT_VIEW_OPTIONS, MAX_ZOOM, MIN_ZOOM } from './workflowFit'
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
/**
 * 화면 밖 노드를 그리지 않기 시작하는 노드 수(WP-2805) — 노드 121개 그래프를 처음 열 때 모든 노드·선을 DOM 에 올리느라 메인 스레드가 길게 멈췄다.
 * 이 수 미만의 작은 그래프는 지금처럼 전부 DOM 에 둔다(키보드 Tab·접근성·E2E 가 전부 그려진 노드를 전제로 하고, 가상화 이득도 작다).
 */
export const VIRTUALIZE_MIN_NODES = 40
/** 노드 수 기준으로 xyflow onlyRenderVisibleElements 를 켤지 — 편집기·읽기 전용 캔버스가 같은 기준을 쓴다 */
// eslint-disable-next-line react-refresh/only-export-components -- 편집기·읽기 전용 캔버스가 함께 쓰는 판정이라 캔버스 조각과 같은 파일에 둔다(WP-2805)
export function shouldVirtualize(nodeCount: number): boolean {
  return nodeCount >= VIRTUALIZE_MIN_NODES
}
/** 간선 끝 화살표 — 위→아래 흐름의 방향을 보인다. */
const EDGE_MARKER = { type: MarkerType.ArrowClosed, width: 16, height: 16 }
const BACK_EDGE_MARKER = { ...EDGE_MARKER, color: 'var(--warning-text)' }
/** 실행이 지나간 선의 화살촉 — 선과 같은 성공색(WP-2237) */
const TRAVERSED_EDGE_MARKER = { ...EDGE_MARKER, color: 'var(--success)' }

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
 * 노드 키보드 포커스 표시(WP-2523) — Tab 으로 포커스를 받는 건 노드 안쪽 모양이 아니라 React Flow 가 감싼 .react-flow__node 래퍼다.
 * 그래서 안쪽 컴포넌트가 아니라 노드 객체의 className 으로 래퍼에 focus-visible 아웃라인을 준다(마우스 클릭엔 안 보이고 키보드 포커스에만 보인다).
 * React Flow 의 @xyflow/react/dist/style.css 는 @layer xyflow 안에서 `.react-flow__node.selectable:focus-visible { outline: none }` 을 주는데,
 * 이 층이 index.css 의 utilities 층보다 뒤라 일반 유틸리티는 진다 — 그래서 important(접미 !) 변형으로 층 순서와 무관하게 이긴다.
 * rounded-md 는 아웃라인이 래퍼 모서리를 따라 둥글게 그려지게 한다(래퍼 자체는 모서리가 각져 있다).
 */
export const NODE_FOCUS_CLASS = 'rounded-md focus-visible:outline-2! focus-visible:outline-offset-2! focus-visible:outline-ring!'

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
  // WP-3113: 배율 단추도 왼쪽 도구(TOOL_BUTTON_CLASS)와 같은 40px→32px 로 맞추고, 넓은 편집기(@3xl/editor 이상)에서만 패널 안쪽 여백·테두리를 없애 단추 윗선·아랫선이 도구 줄과 같게 한다 — 좁은 편집기는 도구와 한 줄이 아니라 오른쪽 아래에 있어 테두리·여백을 그대로 둔다(24px 는 최소 32×32 타깃에 못 미쳤다)
  // 좁은 편집기(@3xl/editor 미만 — 캔버스 폭이 아니라 편집기 폭, 서랍을 열어도 그대로)에서는 왼쪽 위 도구와 겹치지 않게 오른쪽 아래로 내린다. keydown 은 ReactFlow 로 올리지 않는다(단추의 Space 가 이동 켜짐으로 읽히지 않게)
  return (
    <FloatingPanel position="top-right" testId="workflow-graph-zoom" className="text-xs !top-auto !bottom-0 @3xl/editor:!top-0 @3xl/editor:!bottom-auto @3xl/editor:p-0 @3xl/editor:border-0">
      <Button type="button" variant="ghost" size="icon-xs" className="size-10 @3xl/editor:size-8" aria-label="축소" onClick={() => { if (zoom > MIN_ZOOM) onZoom(); void zoomOut() }}><Minus /></Button>
      <span className="w-10 text-center tabular-nums">{Math.round(zoom * 100)}%</span>
      <Button type="button" variant="ghost" size="icon-xs" className="size-10 @3xl/editor:size-8" aria-label="확대" onClick={() => { if (zoom < MAX_ZOOM) onZoom(); void zoomIn() }}><Plus /></Button>
      <Button type="button" variant="ghost" size="xs" className="h-10 @3xl/editor:h-8" onClick={onFit}>맞춤</Button>
    </FloatingPanel>
  )
}

/** 노드에 입히는 실행 칠(WP-2237) — 접힘에 맞춘 노드별 칠·머문 시간(ms)·질문 표식 */
interface NodeOverlay {
  paint: Record<string, NodePaint>
  durations: Record<string, number>
  askMarks: Record<string, AskMark>
  /** 경과를 스스로 갱신하는 노드와 그 「경과 0」 시각(epoch ms) — 없으면 null(WP-2286) */
  live: { key: string; since: number } | null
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
  const overlay = useMemo<NodeOverlay | undefined>(() => {
    if (!run || !detail || !fullPaint) return undefined
    const durations = collapsedDurations(run.durations, owners)
    // 머문 시간이 늘어나는 노드(접혔으면 그 주인) — 그 글자만 「경과 0」 시각(at - 그때까지 머문 시간)으로 스스로 갱신한다(WP-2286)
    const liveKey = run.liveNode == null ? null : owners.get(run.liveNode) ?? run.liveNode
    return {
      paint: collapsedRunPaint(fullPaint, owners),
      durations,
      askMarks: runAskMarks(detail, fullPaint, owners),
      live: liveKey != null && run.at != null && liveKey in durations ? { key: liveKey, since: run.at - durations[liveKey] } : null,
    }
  }, [run, detail, fullPaint, owners])
  // 실제로 지나간 선 — 그래프의 선 모두를 후보로 잰다(배치 결과의 선은 그래프 선의 출발·도착 쌍을 합친 것이라 edgeKey 판정 결과가 같다)
  const traversed = useMemo(() => (detail ? traversedEdges(detail.nodeRuns, graph.edges) : undefined), [detail, graph.edges])
  // 화면에 그리는 노드는 보이는 것(view.nodes)뿐이다 — 접혀 숨은 질문 노드는 positions 에도 없다.
  // width·height 를 배치 계산의 nodeSize 와 같게 주어 그려진 상자가 겹침 검사의 상자와 똑같게 한다.
  // 질문 노드(layout.questionKeys)는 알약 크기 — 크기·손잡이 모두 같은 질문 여부로 잰다(WP-2184)
  const freshNodes: Node<FlowNodeData>[] = useMemo(() => view.nodes.map((n) => {
    const question = layout.questionKeys.has(n.key)
    const size = nodeSize(n, { question })
    const roleName = n.role ? roleNames.get(n.role) ?? n.role : undefined
    const problem = problemLevels?.get(n.key)
    return {
      id: n.key,
      type: 'workflow',
      position: positions.get(n.key) ?? { x: 0, y: 0 },
      className: NODE_FOCUS_CLASS,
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
          durationSince: overlay.live?.key === n.key ? overlay.live.since : undefined,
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
  // 입력(problems·지정표·실행 칠)이 새 객체로 바뀌어 위에서 노드를 다시 만들어도 내용이 같은 노드는 이전 객체를 유지한다(WP-2805) —
  // 안 그러면 ReactFlow 가 모든 노드를 바뀐 것으로 보고 전부 다시 그린다. 바뀐 노드(선택·문제 수준 등)만 새 객체가 된다.
  const nodes = useStableElements(freshNodes)
  // 간선은 배치 결과(평행 간선을 합치고 숨길 선을 뺀 것)를 그대로 쓴다. 배치 때 양 끝 자리를 실어 옮겼는지 판정하게 한다.
  // 선 이름용 「노드 키 → 표시 이름」 맵(WP-2052)
  const nodeNames = useMemo(() => new Map(graph.nodes.map((n) => [n.key, n.name ?? n.key])), [graph.nodes])
  // 선 모양(곡선·장애물 검사)은 배치에만 달렸다 — 실행 칠과 나눠, 머문 시간이 바뀔 때 모든 선을 다시 계산하지 않는다
  const freshEdges: Edge<RoutedEdgeData>[] = useMemo(() => {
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
  // 선도 노드와 같다 — 내용이 같은 선은 이전 객체를 유지해 다시 그려지지 않게 한다(WP-2805)
  const baseEdges = useStableElements(freshEdges)
  // 실행이 실제로 지나간 선(WP-2237) — 그 선과 화살촉만 성공색으로 덧입힌다
  const freshTraversedEdges = useMemo(() => (traversed ? baseEdges.map((edge) => (traversed.has(edgeKey(edge.source, edge.target))
    ? { ...edge, markerEnd: TRAVERSED_EDGE_MARKER, data: { ...edge.data!, traversed: true } }
    : edge)) : baseEdges), [baseEdges, traversed])
  const edges = useStableElements(freshTraversedEdges)
  const commonRecoveryName = view.commonErrorTo
    ? (graph.nodes.find((n) => n.key === view.commonErrorTo)?.name ?? view.commonErrorTo)
    : null
  // freshNodes — 입력이 바뀔 때마다 새로 만든 노드 배열. 노드 객체는 값 기준으로 안정화돼(nodes) 내용이 같으면 참조가 안 바뀌지만,
  // 처음 맞춤 재시도(useInitialRefit)는 「그래프가 다시 계산됐다」는 신호가 필요해 이 배열을 retryKey 로 쓴다(YAML 갱신 때 막혔던 맞춤을 다시 시도)
  return { nodes, edges, view, layout, positions, commonRecoveryName, freshNodes }
}


/** 실행 보기 캔버스가 받는 실행 한 건 — 상세 응답과 노드별 머문 시간(ms, nodeDurationsMs 결과) */
export interface CanvasRun {
  detail: WorkflowRunDetail
  durations: Record<string, number>
  /** durations 를 잰 시각(epoch ms) — liveNode 의 경과 글자가 여기서부터 이어 센다(WP-2286) */
  at?: number
  /** 머문 시간이 지금도 늘어나는 노드(liveNodeKey) — 없으면(null·생략) 고정 글자. 그 노드 글자만 스스로 갱신하고 캔버스는 다시 칠하지 않는다 */
  liveNode?: string | null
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
  const { nodes, edges, commonRecoveryName, freshNodes } = useFlowElements(graph, { showAsk, run })
  // 사용자가 시야를 만졌는지 — 만지지 않았으면 캔버스 크기가 바뀔 때 다시 맞춘다(편집기와 같은 규칙, WP-2178)
  const viewTouched = useRef(false)
  const markViewTouched = useCallback(() => { viewTouched.current = true }, [])
  // 노드가 많으면 화면 밖 노드를 그리지 않는다(WP-2805) — 그려지지 않은 노드로 Tab 이 닿도록 처리기를 건다.
  // Tab 으로 시야를 옮기는 것도 사용자가 시야를 옮긴 것과 같아 markViewTouched 를 건다 — 안 그러면 뒤이은 크기 변화 다시 맞춤이
  // 시야를 처음 맞춤으로 되돌려 초점을 준 노드가 다시 시야 밖으로 밀린다(편집기와 같다).
  const virtualize = shouldVirtualize(nodes.length)
  const onOffscreenTab = useOffscreenNodeFocus(virtualize, markViewTouched)
  // 자동 다시 맞춤의 배율 범위(WP-2282) — 처음·만지기 전은 80%~120%(initial), 「맞춤」 단추를 누른 뒤로는 전체 범위(full)
  const fitMode = useRef<FitMode>('initial')
  // 처음 맞춤과 같은 시야로 지금 바로 맞춘다 — 편집기 fitNow 와 같은 계산(ReactFlow fitView() 는 노드 갱신까지 미뤄질 수 있다)
  const fitNow = useCallback((duration = 200) => {
    const canvas = canvasRef.current
    const nodesNow = flow.getNodes()
    if (!canvas || nodesNow.length === 0) return false
    const rect = canvas.getBoundingClientRect()
    if (rect.width === 0 || rect.height === 0) return false
    void flow.setViewport(fitViewportFor(flow.getNodesBounds(nodesNow), rect.width, rect.height, fitMode.current), { duration })
    // 실제로 시야를 걸었는지 알린다(WP-2282) — 노드를 잰 뒤 처음 다시 맞춤이 캔버스 크기 0 등에 막혔는지 가린다
    return true
  }, [flow])
  const fitFromButton = useCallback(() => {
    viewTouched.current = false
    // WP-2282 — 「맞춤」 을 누르면 이후 자동 다시 맞춤도 전체 범위로 맞춘다
    fitMode.current = 'full'
    fitNow()
  }, [fitNow])
  // 노드를 다 잰 뒤 한 번 처음 맞춤 — 편집기와 같은 규칙(WP-2282, useInitialRefit)
  const markInitialRefitDone = useInitialRefit(fitNow, viewTouched, false, freshNodes, virtualize)
  // 세 칸 보기의 칸 폭이 바뀌거나 창 크기가 바뀌면 줄어든 캔버스에 다시 맞춘다 — 계속 바뀌는 크기 변화라 애니메이션 없이(0)
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || typeof ResizeObserver === 'undefined') return
    // 여기서 맞췄으면 노드를 다 잰 뒤 한 번 하는 처음 맞춤도 끝난 것으로 친다 — 숨은 칸에서 열려 크기 변화로 맞춘 뒤 실행 갱신(노드 변화)이 시야를 다시 튀게 하지 않게(WP-2282 리뷰)
    const observer = new ResizeObserver(() => { if (!viewTouched.current && fitNow(0)) markInitialRefitDone() })
    observer.observe(canvas)
    return () => observer.disconnect()
  }, [fitNow, markInitialRefitDone])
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
          fitViewOptions={INITIAL_FIT_VIEW_OPTIONS}
          minZoom={MIN_ZOOM}
          maxZoom={MAX_ZOOM}
          // 사용자가 일으킨 이동(event 있음)만 센다 — 프로그램 이동(맞춤)은 event 가 null
          onMoveStart={(event) => { if (event) markViewTouched() }}
          onlyRenderVisibleElements={virtualize}
          onKeyDown={onOffscreenTab}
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
  const parsed = useMemo(() => parseWorkflowGraphCached(yaml), [yaml])
  if (!('graph' in parsed)) return <p role="alert">YAML 에 문법 오류가 있어 그래프로 볼 수 없습니다.</p>
  return (
    <ReactFlowProvider>
      <ReadOnlyCanvas graph={parsed.graph} run={run} ariaLabel={ariaLabel} />
    </ReactFlowProvider>
  )
}
