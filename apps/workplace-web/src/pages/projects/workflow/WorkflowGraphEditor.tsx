import '@xyflow/react/dist/style.css'

import {
  Background, type Connection, ConnectionMode, MiniMap, type Node, type OnNodesChange, ReactFlow,
  ReactFlowProvider, useNodesState, useReactFlow, type Viewport,
} from '@xyflow/react'
import { MessageCircleQuestion, Undo2 } from 'lucide-react'
import { type KeyboardEvent, type SyntheticEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react'

import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from '@/components/overlay/dropdown-menu'
import { Button } from '@/components/ui/button'
import { useLatest, useLatestLayout } from '@/hooks/useLatest'
import { useNarrowWidth } from '@/hooks/useNarrowWidth'
import { useObservedHeight } from '@/hooks/useObservedHeight'
import { focusLostOrDetached } from '@/hooks/useRestoreFocusOnExit'
import { sleep } from '@/lib/abortableWait'
import { afterNextPaint } from '@/lib/afterNextPaint'
import { isEditableTarget } from '@/lib/escapeOverlay'
import { cn } from '@/lib/utils'
import { useWorkflowAssignments, type WorkflowProblem } from '@/lib/workflows'

import { applyConnection } from './applyConnection'
import { entryOf } from './assignmentModel'
import {
  type DrawerFocus, type DrawerState, fieldTab, type GraphProblems, levelsByNode, type NodeDrawerTab, problemField, problemsByNode, problemTargetNode,
} from './drawerModel'
import { YamlFixButton } from './DrawerShell'
import { GRAPH_ARIA_LABEL_CONFIG, GRAPH_ARIA_LABEL_CONFIG_READONLY, GRAPH_EDITOR_ARIA_LABEL, panelActionFromKeyDown } from './graphA11y'
import {
  addAskPath, addNodeAtFreeSpot, autoLayout, moveManyFromDrag, type NewNodeType, parseWorkflowGraph, warmEditorGraph, type WorkflowGraph,
} from './graphYaml'
import type { InstructionEditorTarget } from './instructionLock'
import { NodeDrawer } from './NodeDrawer'
import { NodeInstructionEditor } from './NodeInstructionEditor'
import { OverviewDrawer } from './OverviewDrawer'
import { resizeRefitAction } from './resizeRefit'
import { useFitButton } from './useFitButton'
import { useInitialRefit } from './useInitialRefit'
import { useOffscreenNodeFocus } from './useOffscreenNodeFocus'
import { nodeScreenRect, revealOffset, visibleAboveSheet } from './viewportReveal'
import {
  ASK_ON_CLASS, edgeTypes, FloatingPanel, nodeTypes, TOOL_BUTTON_CLASS, useFlowElements, ZoomControls,
} from './WorkflowCanvas'
import { type FitMode, fitViewportFor, INITIAL_FIT_VIEW_OPTIONS, MAX_ZOOM, MIN_ZOOM, shouldVirtualize,TOOLS_TOP_INSET } from './workflowFit'
import { type FlowNodeData, GraphLegend } from './WorkflowGraphShapes'

/** 문제 없는 서랍에 넘기는 빈 목록 — 렌더마다 새 배열을 만들어 서랍의 문제 배치 memo 가 다시 돌지 않게 한 값을 쓴다 */
const NO_PROBLEMS: WorkflowProblem[] = []

/** 문서에 시작 노드가 없을 때만 「+ 노드」 메뉴 맨 앞에 더하는 항목. */
const START_MENU_ITEM: { type: NewNodeType; label: string } = { type: 'start', label: '시작' }
const NEW_NODE_MENU: { type: NewNodeType; label: string }[] = [
  { type: 'agent_task', label: 'AI 작업' },
  { type: 'human_task', label: '사람 차례' },
  { type: 'decision', label: '분기' },
  { type: 'end', label: '종료' },
]
// 미니맵: xyflow 가 자기 배경색을 먼저 입히므로 ! 로 이기고, 좁은 폭에서는 숨긴다. 모서리·테두리·그림자는 패널과 같다
const MINIMAP_CLASS = '!hidden !rounded-md !border !bg-popover !shadow-sm @3xl/editor:!block'

/**
 * 그래프 편집 화면의 본체 — ReactFlow 캔버스 위에 떠 있는 도구(+ 노드·자동 정렬·실행 취소·질문 경로, 배율·맞춤)·미니맵·범례와,
 * 캔버스 옆 서랍(노드 설정 또는 워크플로우 서랍, WP-2091·WP-2180). 검사 결과는 노드 「!」 배지와 워크플로우 서랍의 「문제」 절로 보인다.
 * 노드·선은 매번 graph(YAML 을 읽은 것)에서 만들고, 끌기·연결·추가는 graphYaml 함수로 YAML 을 고쳐 onChange 로 올린다.
 * 서랍 상태(drawer)는 부모가 든다 — 탭 머리 검사 배지도 같은 서랍을 열어야 하기 때문이다.
 * 지역 상태는 드래그 중 좌표·질문 경로 펼침·자동 정렬 실행 취소 기억뿐이다 — 원본을 둘로 들지 않으려는 것이다.
 */
function Canvas({ yaml, readOnly, isLayoutHeld, onChange, graph, drawer, onDrawerChange, problems, onOpenYaml, onOpenInstructions, workflowId, savedYaml, workflowName, projectKey, onRenameWorkflow, onDeleteWorkflow }: {
  yaml: string
  readOnly: boolean
  /** 게시 확인 창·저장 요청처럼 지금 문서를 붙잡아 둔 동안 true — 기다리던 「자동 정렬」을 버린다(WP-3290). 다시 그리기 전에도 최신이어야 해서 부를 때 읽는 함수다 */
  isLayoutHeld?: () => boolean
  onChange: (yaml: string) => void
  graph: WorkflowGraph
  drawer: DrawerState
  onDrawerChange: (drawer: DrawerState) => void
  problems: GraphProblems
  onOpenYaml: () => void
  /** 노드 서랍 「지시 편집 ⤢」 — 창은 서랍 밖(WorkflowGraphEditor)이 띄운다 */
  onOpenInstructions: (target: InstructionEditorTarget) => void
  /** 노드 서랍 「최근 실행」 조회용 정의 id */
  workflowId: number
  /** 서버에 저장된 초안 YAML — 워크플로우 서랍 역할 절이 지정 가능한 역할을 가린다(WP-2261) */
  savedYaml: string | undefined
  /** 워크플로우 서랍 머리·역할 절이 쓰는 값 — 이름·프로젝트 키·이름 바꾸기·삭제(확인 창은 부모가 연다). 프로젝트 키는 시작 노드 서랍이 유형·라벨·상태 이름을 읽는 데도 쓴다(WP-2182) */
  workflowName: string
  projectKey: string
  onRenameWorkflow: (name: string) => Promise<void>
  onDeleteWorkflow: () => void
}) {
  // 노드 서랍이 열려 있으면 그 노드가 캔버스에서도 선택 표시된다(선택의 원본은 서랍 상태 하나)
  const nodeDrawer = drawer?.kind === 'node' ? drawer : null
  const selected = nodeDrawer?.key ?? null
  // 「+ 노드」로 방금 더한 노드가 화면에 들어올 때까지 기다리는 키 — 비면 더 옮길 것이 없어 멈춘다.
  const [pendingReveal, setPendingReveal] = useState<string | null>(null)
  const flow = useReactFlow()
  // 캔버스 컨테이너 자체의 화면 사각형을 재기 위한 ref — 노드와 캔버스를 같은 기준으로 비교한다.
  const canvasRef = useRef<HTMLDivElement>(null)
  // 편집기 루트(@container/editor) — 폭이 768 미만이면 서랍을 아래 시트로 그린다(WP-2178). 콜백 ref 로 요소를 상태에 담아 훅이 관측하게 한다
  const [rootEl, setRootEl] = useState<HTMLDivElement | null>(null)
  const measuredNarrow = useNarrowWidth(rootEl)
  // 서랍이 열려 있는 동안은 연 순간의 narrow 값을 붙들어 둔다(WP-2178) — 서랍이 열린 채 폭이 바뀌어(예: AI 옆 패널이 열림)
  // aside ↔ 아래 시트가 갈리면 서랍 안 컴포넌트가 다시 마운트되어 열어 둔 지시 편집 창·입력 중인 글이 사라진다.
  // 붙드는 것은 요소의 갈래(aside/모달 시트)뿐이다 — 넓을 때 연 aside 는 좁아지면 요소 그대로 CSS 로 바닥 시트 모양이 된다(WP-3703).
  // 닫았다 다시 열면 그때의 폭으로 다시 정한다. (렌더 중 상태 조정 — 서랍 열림/닫힘 전환 때만 한 번 갱신)
  const [latchedNarrow, setLatchedNarrow] = useState<boolean | null>(null)
  // 폭을 잰 뒤에만 붙든다 — 다른 보기에 다녀와 편집기가 다시 마운트되면 서랍은 열린 채인데 폭은 아직 모르므로,
  // 그때의 「모름 = 넓음」을 붙들면 좁은 화면에서 aside 가 닫을 때까지 남는다. 재기 전에는 실시간 값을 따른다.
  if (drawer === null && latchedNarrow !== null) setLatchedNarrow(null)
  else if (drawer !== null && latchedNarrow === null && measuredNarrow !== null) setLatchedNarrow(measuredNarrow)
  // 폭을 모르는 동안(첫 관측 전)은 넓은 배치가 기본
  const drawerNarrow = latchedNarrow ?? (measuredNarrow === true)
  // 아래 시트가 떠 있는지 — 시트는 캔버스 크기를 바꾸지 않고 그 위를 덮으므로 노드를 시트 위 띠 안으로 들여야 한다(WP-2178)
  const sheetOpen = drawer !== null && drawerNarrow
  // 바닥 시트가 떠 있는지(WP-3703) — 넓을 때 연 aside 가 좁아져 CSS 로 캔버스 바닥을 덮는 상태. 모달 시트처럼 덮은 만큼 노드를 위로 드러내야 한다
  const dockedSheet = drawer !== null && !drawerNarrow && measuredNarrow === true
  const coveringSheet = sheetOpen || dockedSheet
  // 서랍 요소(넓으면 aside, 좁으면 시트 내용) — DrawerShell 이 shellRef 로 알려 준다(WP-2178). 이벤트·효과는 ref 로 바로 읽고,
  // 시트 높이 관측은 요소를 상태로도 들어 요소가 생기고 사라질 때 관측을 걸고 푼다.
  const drawerElRef = useRef<HTMLElement | null>(null)
  const [drawerEl, setDrawerEl] = useState<HTMLElement | null>(null)
  const setDrawerShell = useCallback((element: HTMLElement | null) => {
    drawerElRef.current = element
    setDrawerEl(element)
  }, [])
  // applyReveal 이 시트 여부를 ref 로 읽는다 — 시트가 열고 닫혀도 applyReveal 주소가 그대로라 이를 쓰는 effect 가 다시 구독하지 않는다
  const sheetOpenRef = useLatest(sheetOpen)
  // 캔버스 크기 변화에 처음 맞춤을 다시 할지 정하는 값(WP-2178) — 사용자가 끌기·휠·노드 조작으로 시야를 바꿨거나 서랍이 열려 있으면 하지 않는다
  const viewTouched = useRef(false)
  // 진행 중인 노드 드러내기 이동의 목표 시야(WP-2189) — d3 보간은 이동 중 배율을 잠깐 내려, 끝나기 전에 지금 시야를 읽으면 사용자의 배율이 1~2% 낮아진다
  const revealTarget = useRef<Viewport | null>(null)
  const drawerOpenRef = useLatest(drawer !== null)
  // 크기 변화 판정이 관찰자를 다시 걸지 않고 읽는 값(WP-3147)
  const selectedRef = useLatest(selected)
  // 자동 다시 맞춤의 배율 범위(WP-2282) — 처음·만지기 전 자동 다시 맞춤은 80%~120%(initial), 「맞춤」 단추를 한 번 누른 뒤로는 전체 범위(full)
  const fitMode = useRef<FitMode>('initial')
  // 프로그램이 거는 시야 이동(맞춤·드러내기) — 애니메이션이 끝날 때까지 목표 시야를 revealTarget 에 남긴다(WP-2189).
  // d3 보간은 이동 중 배율을 잠깐 내리므로, 그사이 다시 불린 드러내기가 지금 시야 대신 이 목표를 기준으로 삼아야 사용자 배율이 줄지 않는다.
  // 목표는 전환이 끝나거나 끊길 때(setViewport 의 promise — xyflow 는 end·interrupt·cancel 모두에서 끝낸다) 지운다 — 시계 마감에 기대지 않는다.
  // duration 0 은 바로 끝나므로 목표를 남기지 않는다.
  const animateTo = useCallback((next: Viewport, duration: number) => {
    if (duration <= 0) {
      revealTarget.current = null
      void flow.setViewport(next, { duration })
      return
    }
    revealTarget.current = next
    void flow.setViewport(next, { duration }).then(() => {
      if (revealTarget.current === next) revealTarget.current = null
    })
  }, [flow])
  // 처음 맞춤과 같은 시야로 지금 바로 맞춘다(WP-2178) — ReactFlow 의 fitView() 는 노드 갱신이 올 때까지 미뤄져(대기열) 크기 변화·시트 닫기
  // 때 부르면 끝내 돌지 않았다. 노드 경계와 캔버스 크기로 시야를 계산해 setViewport 로 바로 건다(배율 한계는 MIN_ZOOM·MAX_ZOOM).
  // duration — 시트 닫기처럼 한 번 바뀌는 때는 200ms 로 부드럽게, 창 끝을 끌어 계속 바뀌는 크기 변화에는 0(애니메이션이 쌓여 계속 움직이지 않게)
  const fitNow = useCallback((duration = 200): Viewport | null => {
    const canvas = canvasRef.current
    const nodesNow = flow.getNodes()
    if (!canvas || nodesNow.length === 0) return null
    const rect = canvas.getBoundingClientRect()
    if (rect.width === 0 || rect.height === 0) return null
    // 맞춤도 애니메이션 동안은 목표 시야로 남겨 둔다 — 그사이 불린 드러내기가 보간 중 배율을 읽지 않게(WP-2189)
    // WP-2282 — 모드에 따라 80%~120%(처음) 또는 전체 범위(「맞춤」 단추 뒤)로 계산한다
    const next = fitViewportFor(flow.getNodesBounds(nodesNow), rect.width, rect.height, fitMode.current)
    animateTo(next, duration)
    // 건 시야를 돌려준다(WP-2282, WP-3147) — 못 걸었으면 null. 호출자는 건 시야를 기준으로 노드 드러내기를 이어 계산한다(duration 0 직후에도 스토어 반영을 기다리지 않게)
    return next
  }, [flow, animateTo])
  // 사용자가 시야를 바꿨다(확대·축소 단추·끌기·휠·노드 끌기) — 크기 변화에 다시 맞추지 않고, 진행 중이던 프로그램 이동 목표도 버린다
  const markViewTouched = useCallback(() => { viewTouched.current = true; revealTarget.current = null }, [])
  // 미니맵으로 옮기거나 확대하는 것도 사용자가 시야를 만진 것으로 센다(WP-2191) — xyflow 미니맵은 panZoom.setViewportConstrained·scaleTo 를
  // 직접 불러 ReactFlow 의 onMoveStart 에 event 가 null 로 오므로 그 경로로는 잡히지 않고, MiniMap 은 임의 props(onPointerDown 등)를 svg 에
  // 넘기지도 않는다. 그래서 캔버스 div 에서 받는다 — d3-zoom 은 mousedown·wheel 의 전파를 막지만 pointerdown 은 막지 않고
  // mousedown 보다 먼저 나므로 끌기는 pointerdown 으로 잡고, 휠은 캡처 단계여야 d3-zoom 이 막기 전에 반드시 본다.
  // 다른 사용자 조작과 같게 markViewTouched 로 진행 중이던 프로그램 이동 목표(WP-2189)도 버린다.
  const markMinimapTouched = useCallback((event: SyntheticEvent) => {
    if (event.target instanceof Element && event.target.closest('.react-flow__minimap')) markViewTouched()
  }, [markViewTouched])
  const { fit: fitFromButton, cancel: cancelFit } = useFitButton(fitNow, viewTouched, fitMode)
  // 좁은 폭 아래 시트·바닥 시트(WP-3703)를 닫을 때 사용자가 시야를 만지지 않았으면 처음 맞춤으로 돌린다(WP-2178) — 시트 위로 노드를 보이게 하려고 올린 시야가
  // 닫은 뒤에도 남아 노드가 왼쪽 위 도구 밑에 깔렸고, 시트를 연 동안 고쳐 바닥 저장 줄이 붙으면 캔버스도 줄어 있다(390×844 실화면).
  // 실제로 닫혔을 때만 — 바닥 시트가 넓어져 옆 서랍이 되는 것은 닫기가 아니며 아래 바닥 시트 전환 effect 가 맡는다(WP-3703)
  const sheetWasOpen = useRef(false)
  useEffect(() => {
    if (sheetWasOpen.current && drawer === null && !viewTouched.current) fitNow()
    sheetWasOpen.current = coveringSheet
  }, [drawer, coveringSheet, fitNow])
  // 노드별 가장 센 검사 등급 — 숨은 질문 노드의 문제는 그 질문을 낸 노드에 단다(WP-2091)
  // 질문 경로(ask) 펼침 여부 — 보기만 바꾸는 지역 상태라 읽기 전용이어도 켤 수 있다(기본은 접힘).
  const [showAsk, setShowAsk] = useState(false)
  // 펼치면 질문 노드가 화면에 있으니 그 노드 자신에게 단다(접힌 동안만 호스트로 옮긴다)
  // 문제를 노드 키별로 한 번만 모아 배지 등급과 열린 서랍의 문제 목록(panelProblems)이 함께 쓴다
  const byNode = useMemo(() => problemsByNode(graph, problems.problems, showAsk, yaml), [graph, problems.problems, showAsk, yaml])
  // 「자동 정렬」 직전·직후 YAML — 지금 YAML 이 직후와 같은 동안만 「실행 취소」를 보인다(다른 편집이 끼면 덮지 않게).
  const [undoLayout, setUndoLayout] = useState<{ before: string; after: string } | null>(null)
  // 「자동 정렬」은 누른 상태를 먼저 그린 뒤 계산·반영을 서로 다른 작업에서 한다(WP-3290) — 큰 그래프에서 클릭이 주 스레드를 오래 붙잡지 않게.
  // 그사이 문서·읽기 전용이 바뀔 수 있으니 반영할 때는 최신 값을 읽는다 — layout effect 에서 고쳐, 커밋 직후에 도는 타이머도 옛 값을 보지 않는다.
  const latest = useLatestLayout({ yaml, readOnly, isLayoutHeld, onChange })
  // 진행 중에 또 누른 것은 무시한다 — 단추를 끄면 초점이 빠지므로 ref 로 막는다
  const layoutPending = useRef(false)
  // 「자동 정렬」을 기다리는 사이 노드나 연결선을 끌기 시작했는지 — 끄는 도중에 모든 노드가 옮겨 가지 않게 정렬을 버린다(WP-3290).
  // 「끄는 중」이 아니라 「끌었음」으로 두는 것은 끝 알림(dragging:false) 없이 끊긴 끌기가 이후 정렬을 막지 않게 하려는 것이다
  const draggedSinceLayout = useRef(false)
  // ReactFlow 는 처리기가 바뀔 때마다 옵션 저장소를 다시 쓰므로 고정한다
  const markConnectStarted = useCallback(() => { draggedSinceLayout.current = true }, [])
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  const runAutoLayout = async () => {
    if (layoutPending.current) return
    layoutPending.current = true
    draggedSinceLayout.current = false
    const base = yaml
    try {
      // 닫혔거나 읽기 전용이 됐거나 그사이 다른 편집이 있었으면 버린다 — 옛 문서의 결과로 덮지 않는다
      const stale = () => !mounted.current || latest.current.readOnly || latest.current.isLayoutHeld?.() || draggedSinceLayout.current || latest.current.yaml !== base
      await afterNextPaint()
      if (stale()) return
      const after = autoLayout(base)
      await sleep(0)
      if (stale()) return
      // 반영하며 다시 그릴 때 파싱까지 겹치지 않게 결과 문서를 여기서 먼저 읽어 둔다
      warmEditorGraph(after)
      await sleep(0)
      if (stale()) return
      // 이미 정렬된 상태에서 또 누르면 before===after 가 되어 실행 취소가 사라지므로 원래 before 를 지킨다
      setUndoLayout((prev) => ({ before: base === prev?.after ? prev.before : base, after }))
      latest.current.onChange(after)
    } finally {
      layoutPending.current = false
    }
  }
  // 노드·선은 공용 캔버스 모듈이 graph 에서 만든다(실행 보기 캔버스와 같은 그림 — WP-2237)
  // 직접 지정인데 지정표의 활성 사람이 0명인 노드(WP-2262) — 지정표를 받은 뒤 그 NODE 줄이 있는 노드만 센다
  const assignments = useWorkflowAssignments(workflowId).data
  const assignMissing = useMemo(() => new Set(graph.nodes
    .filter((n) => n.assign === 'direct' && (entryOf(assignments, 'NODE', n.key)?.users.some((u) => u.active) === false))
    .map((n) => n.key)), [graph.nodes, assignments])
  // 검사 등급 맵 — 검사 결과가 우선이고, 없는 빈 직접 지정 노드만 경고로 더해 캔버스에 한 번에 넘긴다
  const problemLevels = useMemo(() => {
    const levels = new Map(levelsByNode(byNode))
    for (const key of assignMissing) if (!levels.has(key)) levels.set(key, 'WARNING')
    return levels
  }, [byNode, assignMissing])
  const { nodes: derivedNodes, edges, positions, commonRecoveryName, freshNodes } = useFlowElements(graph, { showAsk, selected, problemLevels })
  // 드래그 중 노드가 커서를 따라오려면 ReactFlow 가 바뀐 좌표를 들고 있어야 한다(v12 의 제어 노드는 onNodesChange 가 적용해야 움직인다).
  // YAML 에서 만든 노드가 바뀌면 지역 상태를 다시 맞춘다 — 드래그가 끝나면 moveManyFromDrag 가 YAML 을 고쳐 같은 좌표로 수렴한다.
  const [nodes, setNodes, onNodesChange] = useNodesState<Node<FlowNodeData>>(derivedNodes)
  // 노드가 많으면 화면 밖 노드를 그리지 않는다(WP-2805) — 그려지지 않은 노드는 Tab 으로 닿지 못하므로, 다음·이전 노드가 화면 밖이면
  // 시야를 그 노드로 옮겨 그려지게 한 뒤 초점을 준다. 사용자가 시야를 옮긴 것과 같아 크기 변화 다시 맞춤이 되돌리지 않게 markViewTouched 를 건다.
  const virtualize = shouldVirtualize(derivedNodes.length)
  const offscreenTab = useOffscreenNodeFocus(virtualize, markViewTouched)
  useEffect(() => { setNodes(derivedNodes) }, [derivedNodes, setNodes])
  // 노드를 다 잰 뒤 한 번 처음 맞춤(WP-2282, useInitialRefit) — 서랍이 열린 채 쟀으면(딥 링크) 이 한 번은 쓰고 넘긴다.
  // 그 뒤 캔버스 크기가 바뀌면 아래 관찰자가 맞춤·드러내기를 하고 이 한 번도 끝난 것으로 친다(WP-3147).
  // 서랍을 연 동안의 노드 보이기 이동을 닫을 때 되돌리지 않게 — 좁은 폭 시트 닫기 다시 맞춤은 따로 있다(WP-2282 리뷰).
  // useInitialRefit 은 시야를 걸었는지(boolean)만 본다 — 주소를 고정해 그 effect 가 렌더마다 다시 돌지 않게 한다(WP-3147)
  const fitNowApplied = useCallback((duration?: number) => fitNow(duration) !== null, [fitNow])
  const markInitialRefitDone = useInitialRefit(fitNowApplied, viewTouched, drawer !== null, freshNodes, virtualize)
  // 노드를 캔버스 안에 들이는 시야 이동 — 지금 캔버스 크기 기준으로 그 노드 상자를 재서 벗어난 만큼만 옮긴다(effect 와 크기 변화 뒤 재맞춤이 함께 쓴다)
  // baseOverride — 방금 건 시야(fitNow 의 반환)를 기준 시야로 쓴다(WP-3147). duration 0 이동 직후엔 스토어 시야가 아직 옛 값일 수 있다
  // duration — 한 번 일어나는 드러내기는 250ms 로 부드럽게, 크기 변화 관찰자처럼 연달아 불리는 곳은 0(애니메이션이 프레임마다 끊겨 흔들리지 않게, WP-3147)
  const applyReveal = useCallback((key: string, baseOverride?: Viewport, duration = 250) => {
    const canvas = canvasRef.current
    if (!canvas) return
    const fullRect = canvas.getBoundingClientRect()
    // 좁은 폭의 아래 시트가 떠 있으면 캔버스 아래쪽이 시트에 덮인다 — 시트 높이(레이아웃 높이: 슬라이드 인 애니메이션의 transform 에 흔들리지 않게 offsetHeight)를
    // 재어 보이는 띠로 줄인다. 아직 안 그려졌으면(0) 보수적 비율을 쓴다. 시트 아래 모서리는 뷰포트 아래라 캔버스가 뷰포트보다 위에서 끝나면 그 차는 덮이지 않는다.
    // 바닥 시트(WP-3703)는 캔버스 줄 바닥에 붙는데, 낮은 창에서는 캔버스(최소 24rem)가 줄 아래로 넘쳐 덮인 높이가 시트 높이보다 크다 —
    // 그래서 캔버스 아래 끝에서 시트 위 끝까지를 실제 사각형으로 잰다(바닥 시트에는 슬라이드 애니메이션이 없다). 상태(dockedSheet)가 아니라 지금 CSS 모양으로 본다 —
    // 폭이 바뀌면 캔버스 크기 관찰자가 다시 그리기 전에 돌아, 옆 서랍으로 돌아온 aside 의 전체 높이를 덮인 높이로 빼 버린다.
    const modal = sheetOpenRef.current
    const drawerNow = drawerElRef.current
    const docked = !modal && drawerNow !== null && getComputedStyle(drawerNow).position === 'absolute'
    const covered = modal || docked
    const sheetHeight = docked ? fullRect.bottom - drawerNow.getBoundingClientRect().top : drawerNow?.offsetHeight ?? null
    const sheetBottomGap = modal ? Math.max(0, window.innerHeight - fullRect.bottom) : 0
    const canvasRect = covered ? visibleAboveSheet(fullRect, sheetHeight, { sheetBottomGap }) : fullRect
    const bounds = flow.getNodesBounds([key])
    // 계산 기준 시야 — 이전 이동이 아직 진행 중이면 그 목표 시야를 쓴다(지금 시야는 보간 중이라 배율이 잠깐 낮다, WP-2189)
    const current = flow.getViewport()
    const base = baseOverride ?? revealTarget.current ?? current
    // 캔버스 원점은 지금 변환으로 되짚는다 — flowToScreenPosition(0,0) = 원점 + 이동(x·y)
    const p0 = flow.flowToScreenPosition({ x: 0, y: 0 })
    const origin = { x: p0.x - current.x, y: p0.y - current.y }
    // 노드 화면 사각형은 기준 시야로 환산한다(배율 포함 — WP-2039)
    const nodeRect = nodeScreenRect(bounds, base, origin)
    // 위쪽은 왼쪽 위 도구 패널(TOOLS_TOP_INSET)이 덮는 만큼 비운다. 시트가 떠 있어 보이는 띠가 노드보다 낮으면 세로로는 옮기지 않는다(WP-2178).
    const { dx, dy } = revealOffset(canvasRect, nodeRect, undefined, { topInset: TOOLS_TOP_INSET, holdIfCramped: covered })
    if (dx !== 0 || dy !== 0) {
      // 배율은 기준 시야 그대로 둔다 — 이동만 더한다
      animateTo({ x: base.x + dx, y: base.y + dy, zoom: base.zoom }, duration)
    }
  }, [flow, sheetOpenRef, animateTo])
  // 만지지 않은 시야를 지금 캔버스에 다시 맞춘 뒤 그 노드를 드러낸다 — 크기 변화 관찰자와 바닥 시트 전환이 함께 쓴다.
  // 노드가 스토어에 있을 때만 — 없으면 맞추지도 않는다(아직 그려지기 전)
  const refitReveal = useCallback((key: string): void => {
    if (!flow.getInternalNode(key)) return
    const fitted = fitNow(0)
    if (fitted) {
      markInitialRefitDone()
      applyReveal(key, fitted, 0)
    }
  }, [flow, fitNow, markInitialRefitDone, applyReveal])
  // 바닥 시트 ↔ 옆 서랍이 바뀐 순간 시야를 다시 정한다(WP-3703). AI 옆 패널(기본 폭이 서랍과 같은 380px)을 여닫으면
  // 캔버스 크기가 그대로라 아래 관찰자가 돌지 않는다. 닫힘은 위의 닫기 effect 가 맡는다.
  // 시트가 되면 고른 노드를 시트 위로 — 만지지 않은 시야는 다시 맞추고, 만진 시야는 최소한만 옮긴다(개요 서랍은 고른 노드가 없어 그대로).
  // 옆 서랍이 되면 만지지 않은 시야만 다시 맞춘다 — 만진 시야는 덮던 것이 사라질 뿐이라 옮기지 않는다. 개요 서랍도 맞춘다
  // (시트 위로 올려 둔 채 개요로 바꾸면 올린 시야가 남아 있다)
  const wasDocked = useRef(false)
  useEffect(() => {
    const changed = wasDocked.current !== dockedSheet
    wasDocked.current = dockedSheet
    if (!changed || drawer === null) return
    // 숨는 도구(배율·범례)에 있던 초점은 body 로 떨어진다 — 서랍으로 옮겨 Tab·Esc 가 서랍에서 이어지게 한다
    if (dockedSheet && focusLostOrDetached()) drawerElRef.current?.focus({ preventScroll: true })
    if (viewTouched.current) {
      if (dockedSheet && selected) applyReveal(selected, undefined, 0)
    } else if (selected) refitReveal(selected)
    else if (!dockedSheet) fitNow(0)
  }, [dockedSheet, drawer, selected, applyReveal, refitReveal, fitNow])
  // 서랍을 연 직후 크기 변화에서 다시 맞출 노드와 그 마감 시각
  const lateReveal = useRef<{ key: string } | null>(null)
  // 「+ 노드」로 더한 노드가 보이지 않으면 최소한만큼 시야를 옮긴다 — ReactFlow 의 fitView 는 처음 그릴 때 한 번뿐이라 그 뒤로는 화면을 따라가지 않는다.
  // 노드 크기는 nodeSize 로 미리 주므로(측정을 기다리지 않는다) useNodesInitialized 게이트를 쓰지 않는다 — 크기를 준 노드는
  // ReactFlow 가 「측정 완료」로 치지 않아 그 값이 끝내 false 에 머물러 시야가 영영 옮겨지지 않았다(WP-2089).
  useEffect(() => {
    if (!pendingReveal) return
    const node = derivedNodes.find((n) => n.id === pendingReveal)
    const canvas = canvasRef.current
    // yaml·derivedNodes 어디에도 없으면 끝내 안 오는 노드다(추가가 실제로 실패했거나 이미 지워진 경우) — 영구 대기를 막기 위해 비운다.
    if (!node || !canvas) { setPendingReveal(null); return }
    // 같은 커밋의 효과 시점에는 새 노드가 아직 스토어에 없다 — nodes 상태 동기(setNodes)와 StoreUpdater 가 effects 에서
    // 뒤에야 채우기 때문이다. 지역 상태 nodes 가 바뀌어 다시 그려진 뒤에는(자식 ReactFlow 의 동기 효과가 먼저 돈다) 스토어에 있다.
    const stored = flow.getInternalNode(pendingReveal)
    if (!stored) return // 스토어에 들어올 때까지 — 소진하지 말고 기다린다
    // 크기가 없으면 원점 기준으로 헛이동하므로 기다린다(크기는 노드에 미리 준 width·height 또는 측정값).
    if (!(stored.measured?.width || stored.width) || !(stored.measured?.height || stored.height)) return
    applyReveal(pendingReveal)
    // 스토어·측정 상태를 확인한 뒤에야 소진할 수 있어 렌더·핸들러로 옮길 수 없다 — 계산이 끝난 이 시점에서만 비운다.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 영구 대기를 막는 소진(pendingReveal 비움)은 effect 안에서만 가능하다.
    setPendingReveal(null)
  }, [pendingReveal, derivedNodes, nodes, flow, applyReveal])
  // 서랍이 열리며 캔버스 크기가 한 번 더 바뀌는 때(넓은 폭에서 서랍 aside 가 생겨 캔버스가 줄거나, AI 옆 패널 폭 반영. 좁은 폭의 아래 시트는 캔버스 크기를 바꾸지 않고 그 위를 덮으므로 시트 높이가 자라는 때는 아래 effect 가 따로 본다)를 따라간다.
  // 위 effect 는 서랍을 그린 커밋 직후 한 번만 도는데 ResizeObserver·flex 재배치는 그 뒤에 와서, 그때 맞춘 시야가 줄어든 캔버스 밖(아래쪽에 반쯤 걸림)이 된다.
  // 넓은 폭(aside)에서는 서랍이 열려 있는 동안 크기가 바뀔 때마다(서랍 열림·창 폭·AI 옆 패널) 따라간다(WP-3147) — 만지지 않은 시야는 줄어든 캔버스에 다시 맞춘 뒤
  // 고른 노드를 드러내고, 만진 시야는 고른 노드가 잘렸을 때만 최소한만큼 옮긴다(맞춤으로 되돌리지 않는다). 좁은 폭 시트는 openNode 가 건 마감 안에서만 그 노드를 맞춘다.
  // 서랍이 닫혀 있으면 만지지 않은 시야만 처음 맞춤을 다시 한다. 판정은 resizeRefitAction.
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      // 크기 변화 때 할 일은 순수 함수가 정한다(WP-3147) — 서랍이 열린 채 폭이 줄어도 만지지 않은 시야는 줄어든 캔버스에 다시 맞추고,
      // 고른 노드는 늘 캔버스 안에 들인다. 시트(좁은 폭)에서는 서랍을 연 직후 마감 안의 노드만 드러낸다(기존 동작).
      const action = resizeRefitAction({
        drawerOpen: drawerOpenRef.current,
        selectedKey: selectedRef.current,
        sheetOpen: sheetOpenRef.current,
        viewTouched: viewTouched.current,
        lateKey: lateReveal.current?.key ?? null,
      })
      switch (action.kind) {
        case 'none':
          return
        case 'fit':
          // 여기서 맞췄으면 노드를 다 잰 뒤 한 번 하는 처음 맞춤도 끝난 것으로 친다 — 남겨 두면 뒤늦은 노드 변화가 시야를 다시 튀게 한다(WP-2282 리뷰)
          if (fitNow(0)) markInitialRefitDone()
          return
        case 'fitReveal':
          refitReveal(action.key)
          return
        case 'reveal':
          // 서랍을 연 직후 한 번 일어나는 이동은 기본 250ms, 연달아 바뀌는 크기 변화(창 끝 끌기)는 0 — 판정은 resizeRefitAction 의 animate
          if (flow.getInternalNode(action.key)) applyReveal(action.key, undefined, action.animate ? undefined : 0)
          return
      }
    })
    observer.observe(canvas)
    return () => observer.disconnect()
  }, [flow, applyReveal, refitReveal, drawerOpenRef, selectedRef, sheetOpenRef, fitNow, markInitialRefitDone])
  // 캔버스를 덮는 두 시트(좁은 폭의 아래 시트·바닥 시트)는 캔버스를 줄이지 않아 위 관찰자가 못 본다 — 시트 높이를 따로 본다. 시트 요소는 서랍을 그린 커밋 뒤에 문서에 있다.
  // 1) 서랍을 연 직후 마감 안(두 시트): 본문이 늦게 차 높이가 바뀌면 그 노드를 다시 시트 위 띠로 맞춘다(WP-2178).
  // 2) 바닥 시트가 자람(WP-3703): 모달이 아니라 띄워 둔 채 오래 쓰므로 마감 뒤에도, 줄을 펼치거나 탭을 바꿔 자라면 고른 노드를 드러낸다. 사용자가 시야를 만졌으면 그대로 둔다.
  //    첫 관측(null 에서)은 자란 것이 아니다 — 시트가 된 순간은 위 전환 effect 가 맡는다.
  // 3) 바닥 시트가 되었거나 낮아짐(WP-3703): 쓰던 칸이 보이는 범위 밖으로 밀리므로 초점이 서랍 안의 칸에 있으면 보일 만큼만 스크롤한다.
  //    전환 순간 한 번으로는 모자란다 — 좁아진 탭 머리가 여러 줄로 접히며 시트가 곧이어 한 번 더 낮아진다.
  const lastSheetHeight = useRef<number | null>(null)
  useObservedHeight(coveringSheet ? drawerEl : null, (height) => {
    const previous = lastSheetHeight.current
    lastSheetHeight.current = height
    if (height === null) return
    const grew = previous !== null && height > previous
    // 폭만 바뀐 때(높이 같음)는 스크롤하지 않는다 — 초점을 둔 채 다른 곳을 읽으려고 내린 자리를 되돌리지 않게. 서랍 자신에 있는 초점은 칸이 아니다
    const focused = document.activeElement
    const lowered = previous === null || height < previous
    if (dockedSheet && lowered && focused !== drawerEl && drawerEl?.contains(focused)) focused?.scrollIntoView({ block: 'nearest' })
    const key = lateReveal.current?.key ?? (dockedSheet && grew && !viewTouched.current ? selected : null)
    if (key && flow.getInternalNode(key)) applyReveal(key)
  })
  const canUndoLayout = undoLayout !== null && undoLayout.before !== undoLayout.after && yaml === undoLayout.after
  // YAML 에 실제로 있는 노드의 키(가상 노드 제외)
  const realKeys = useMemo(() => new Set(graph.nodes.filter((n) => !n.virtual).map((n) => n.key)), [graph])
  // 서랍을 바꾼 뒤 포커스를 둘 곳 — 서랍이 바뀌면(effect 로 옮긴다) 옛 서랍 안에 있던 포커스가 body 로 떨어지기 때문이다.
  // 'drawer' = 새 서랍 영역(개요↔노드로 바뀔 때), { node } = 서랍을 닫은 뒤 그 노드(없거나 지워졌으면 아래 「되돌아갈 자리 순서」의 다음 자리).
  const pendingFocus = useRef<'drawer' | { node: string | null } | null>(null)
  /**
   * 서랍을 바꾸는 단 하나의 길(WP-2091) — 포커스 되돌릴 곳을 정해 두고 부모에 알린다. 노드 클릭·「+ 노드」·검사 결과 행·빈 곳 클릭·닫기가 모두 거친다.
   * 닫을 때: 열린 서랍이 없으면 할 일이 없다 — 복귀 자리를 남기면 다시 그려지지 않아 소모되지 않고,
   *   다음 편집(끌기·자동 정렬)으로 다시 그려질 때 포커스를 캔버스로 빼앗는다.
   * 개요↔노드로 바꿀 때: 포커스가 옛 서랍 안에 있었을 때만 새 서랍으로 옮긴다.
   */
  function changeDrawer(next: DrawerState) {
    if (next === null) {
      if (drawer === null) return
      pendingFocus.current = { node: nodeDrawer?.key ?? null }
    } else if (drawer !== null && drawer.kind !== next.kind && drawerElRef.current?.contains(document.activeElement)) {
      pendingFocus.current = 'drawer'
    }
    onDrawerChange(next)
  }
  function closeDrawer() { changeDrawer(null) }
  // 서랍이 열리거나 종류가 바뀔 때(빈 캔버스 클릭·헤더 검사 배지) 포커스가 서랍·캔버스 밖(body·배지)에 있으면 서랍으로 옮긴다.
  // 안 옮기면 Esc 가 캔버스 onKeyDown·서랍 onKeyDown 어디에도 닿지 않아 열자마자는 Esc 로 닫히지 않는다(WP-2091 라이브 검증).
  // 포커스가 이미 캔버스·서랍 안(노드 클릭 등)이면 건드리지 않는다. 마운트 때 이미 열려 있던 서랍(보기 전환 복귀)은 포커스를 뺏지 않는다.
  const prevDrawerKind = useRef(drawer?.kind ?? null)
  // 서랍을 연 순간 초점이 있던 캔버스 밖 요소(WP-2610) — 탭 머리의 「검사 결과」 배지처럼 캔버스 밖 단추가 연 서랍을 닫으면 그 단추로 돌아가게 한다.
  // 서랍을 처음 여는 순간(닫힘 → 열림)에만 적고, 닫고 복귀를 마치면 비운다 — 개요↔노드로 바뀌는 동안에는 처음 자리를 그대로 둔다.
  // 캔버스 안 요소(눌러 연 노드 등)는 적지 않는다 — 그 노드를 서랍에서 지우면 요소가 아직 문서에 있어 focus() 가 성공한 뒤 사라져 초점이 body 로 떨어진다.
  // 캔버스 안에서 연 서랍의 복귀는 아래 「되돌아갈 자리 순서」의 나머지 후보가 맡는다.
  const drawerOpener = useRef<HTMLElement | null>(null)
  // 마지막으로 마우스·터치로 누른 단추류 요소(WP-2610 리뷰 후속) — Safari·macOS Firefox 는 마우스로 누른 단추에 초점을 주지 않아
  // 서랍이 열린 순간 document.activeElement 가 body 라 연 요소를 못 잡는다. 누른 요소를 따로 기억해 두었다가 그때만 대신 쓴다.
  const lastPressed = useRef<{ el: HTMLElement; at: number } | null>(null)
  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      const el = e.target instanceof Element ? e.target.closest<HTMLElement>('button, a[href], [role="button"], [tabindex]') : null
      lastPressed.current = el ? { el, at: Date.now() } : null
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [])
  useEffect(() => {
    const kind = drawer?.kind ?? null
    const was = prevDrawerKind.current
    prevDrawerKind.current = kind
    if (kind !== null && was === null) {
      // 초점이 있는 요소가 우선이고, 없으면(body) 방금(1초 안) 누른 단추를 쓴다.
      const active = document.activeElement
      const pressed = lastPressed.current
      const opener = active instanceof HTMLElement && active !== document.body ? active : pressed && Date.now() - pressed.at < 1000 ? pressed.el : null
      drawerOpener.current = opener && opener.isConnected && !canvasRef.current?.contains(opener) ? opener : null
    }
    // 닫힘·같은 종류 유지(탭 바꿈·노드 바꿈)면 건드리지 않는다. 노드 서랍 → 개요(빈 캔버스 클릭)는 포커스가 body 로 빠지므로 여기서 잡는다
    if (kind === null || kind === was) return
    const aside = drawerElRef.current
    const active = document.activeElement
    if (!aside || (active && (aside.contains(active) || canvasRef.current?.contains(active)))) return
    aside.focus()
  }, [drawer])
  useEffect(() => {
    const target = pendingFocus.current
    if (!target) return
    if (target === 'drawer') {
      if (drawer === null) return
      pendingFocus.current = null
      drawerElRef.current?.focus()
      return
    }
    if (drawer !== null) return
    pendingFocus.current = null
    const opener = drawerOpener.current
    drawerOpener.current = null
    const canvas = canvasRef.current
    if (!canvas) return
    // 지금 YAML 에 남은 노드의 요소만 모은다 — 방금 지운 노드의 요소는 스토어 동기가 뒤에 와서 이 시점에 아직 문서에 있고, 그 노드에 초점을 주면 곧 사라져 body 로 떨어진다.
    const nodeEls = Array.from(canvas.querySelectorAll<HTMLElement>('.react-flow__node'))
      .filter((el) => realKeys.has(el.getAttribute('data-id') ?? ''))
    // 되돌아갈 자리 순서(WP-2610): 닫은 노드 → 서랍을 연 요소(「검사 결과」 배지 등, 캔버스 밖) → 캔버스의 (보이는) 첫 노드 → 도구 줄의 첫 켜진 단추.
    // 캔버스 루트(.react-flow)는 tabindex 가 없어 focus() 가 실제 브라우저에서 아무 일도 하지 않으므로(초점이 body 로 떨어졌다) 대체 자리로 쓰지 않는다 —
    // 노드(.react-flow__node)가 캔버스의 Tab 정지 지점이다. 초점을 받은 첫 자리에서 멈추므로, 앞 자리가 사라졌거나 못 받으면(문서에서 빠진·비활성 단추 등) 다음 자리를 시도한다.
    // 대체 노드는 화면에 보이는 첫 노드를 먼저 쓴다 — React Flow 는 키보드 초점을 받은 화면 밖 노드로 뷰를 옮기므로(autoPanOnNodeFocus)
    // 서랍을 닫았을 뿐인데 캔버스가 움직이지 않게. 보이는 노드가 없으면 첫 노드.
    const view = canvas.getBoundingClientRect()
    const firstVisible = nodeEls.find((el) => {
      const r = el.getBoundingClientRect()
      return r.right >= view.left && r.left <= view.right && r.bottom >= view.top && r.top <= view.bottom
    })
    // 그려진 노드가 하나도 없으면(마지막 노드를 지움 등) 앞 자리가 모두 비어 초점이 body 로 떨어진다 — 도구 줄의 첫 켜진 단추(평소 「+ 노드」)가 받는다(WP-3672).
    const firstTool = canvas.querySelector<HTMLElement>('[data-testid="workflow-graph-tools"] button:not(:disabled)')
    const candidates = [nodeEls.find((el) => el.getAttribute('data-id') === target.node), opener, firstVisible ?? nodeEls[0], firstTool]
    for (const el of candidates) {
      el?.focus()
      if (el && document.activeElement === el) return
    }
  }, [drawer, realKeys])
  /**
   * 노드 서랍을 연다(WP-2091) — 노드 클릭·Enter/Space·「+ 노드」·검사 결과 행이 함께 쓴다. 서랍이 같은 커밋에 그려져 캔버스가 줄어드므로
   * 줄어든 캔버스 기준으로 그 노드가 보이게 시야를 옮긴다(「+ 노드」의 pendingReveal effect 를 그대로 쓴다).
   */
  // 서랍 focus 번호 — 고를 때마다 커진다. 서랍 상태는 부모가 들어 이 캔버스가 다시 마운트돼도 남으므로 지금 focus 의 번호보다 늘 크게 낸다
  // (같은 번호가 다시 나오면 열린 서랍의 칸이 「새로 골랐다」를 모른다). 이벤트 처리기에서만 부른다
  const focusNonce = useRef(0)
  const nextFocusNonce = () => {
    focusNonce.current = Math.max(focusNonce.current, nodeDrawer?.focus?.nonce ?? 0) + 1
    return focusNonce.current
  }
  function openNode(key: string, tab: NodeDrawerTab = 'settings', focus?: DrawerFocus) {
    // focus 에 새 번호를 붙인다 — 같은 문제를 다시 골라도 열린 서랍의 칸이 접은 줄을 다시 펼치게(WP-2179 리뷰)
    // 기다리는 「맞춤」은 버린다 — 늦은 맞춤이 연 노드를 시트 밑으로 되돌리지 않게(WP-3290)
    cancelFit()
    changeDrawer(focus ? { kind: 'node', key, tab, focus: { ...focus, nonce: nextFocusNonce() } } : { kind: 'node', key, tab })
    setPendingReveal(key)
    lateReveal.current = { key }
    // 마감 — 지나면 사용자가 일부러 옮긴 화면을 되돌리지 않도록 멈춘다
    window.setTimeout(() => { if (lateReveal.current?.key === key) lateReveal.current = null }, 800)
  }
  // 검사 결과 행 — 가리키는 노드(숨어 있는 질문 노드면 질문을 낸 노드)를 문제에 맞는 탭으로 연다. 질문 경로는 펼치지 않는다(호스트를 고른다).
  // 노드를 못 찾으면(문서 수준 문제·지워진 키) YAML 보기에서 고치게 넘긴다.
  function selectProblem(problem: WorkflowProblem) {
    // 그 문제가 붙은 칸(출력·결과 줄 등)을 펼쳐 열도록 focus 를 함께 넘긴다(WP-2179)
    const focus = problemField(problem, yaml)
    // nodeKey 없는 start 항목 문제(START_*·start 줄의 역할·도착 문제)는 시작 노드로 — yaml 의 줄 위치로 가른다
    const key = problemTargetNode(graph, problem.nodeKey, showAsk, problem.code, { yaml, line: problem.line })
    if (key !== null && realKeys.has(key) && positions.has(key)) openNode(key, fieldTab(focus.field), focus)
    else onOpenYaml()
  }
  // 편집 패널은 마우스 클릭(onNodeClick)과 키보드 Enter·Space 로만 연다. onSelectionChange 로 열지 않는 까닭: React Flow 는
  // 드래그를 시작할 때도 노드를 선택하므로, 선택 변경을 패널 열기로 받으면 노드를 끌기만 해도 패널이 열린다(마우스 동작을 바꾸면 안 된다).
  // 노드 wrapper 의 keydown 은 ReactFlow 루트로 버블링되므로 여기서 받아 눌린 곳의 노드(data-id)를 찾는다.
  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    // 가상화한 그래프에서 화면 밖 다음 노드로 Tab — 처리하면 기본 이동을 막는다(아래 Enter·Space·Esc 판정과 겹치지 않는 키)
    offscreenTab(e)
    const target = e.target as HTMLElement
    if (closeDrawerOnEscape(e)) return
    const nodeId = target.closest('.react-flow__node')?.getAttribute('data-id') ?? null
    const action = panelActionFromKeyDown(e.key, nodeId, realKeys)
    // 닫는 키(close)는 위에서 처리했다 — 여기는 열기·기본 동작 막기만
    if (!action || 'close' in action) return
    // Space 의 기본 동작(페이지 스크롤)을 막는다 — 노드를 고르는 키로 쓰기 때문이다
    e.preventDefault()
    if ('open' in action) openNode(action.open)
  }
  /**
   * 노드에 초점이 있을 때의 Esc(WP-2611) — React Flow 의 노드 keydown 보다 먼저(캡처 단계) 서랍을 닫고 그 처리기가 못 돌게 막는다.
   * React Flow 는 노드 위 Esc 에서 requestAnimationFrame 으로 노드를 blur() 한다(@xyflow/react 13.0.3 dist/index.js 의 노드 클릭 처리 함수: unselectNodesAndEdges 뒤 requestAnimationFrame(() => nodeRef.current.blur())). 우리 복귀 effect(노드로 초점)는 그보다 먼저 돌아
   * 초점이 노드에 갔다가 곧 body 로 빠졌다. 선택 표시는 서랍 상태에서 파생(selected)되므로 React Flow 가 선택을 푸는 일은 필요 없다 —
   * 처리기를 막으면 blur 가 예약되지 않아 타이머 순서에 기대지 않고 초점이 노드에 남는다. 노드 밖(빈 캔버스 등)의 Esc 는 기존대로 onKeyDown 이 받는다.
   */
  function onKeyDownCapture(e: KeyboardEvent<HTMLDivElement>) {
    if ((e.target as HTMLElement).closest('.react-flow__node') && closeDrawerOnEscape(e)) e.stopPropagation()
  }
  /** Esc 로 열린 서랍을 닫았으면 true — 캔버스 안(노드·빈 곳) Esc 의 공통 처리 */
  function closeDrawerOnEscape(e: KeyboardEvent<HTMLDivElement>): boolean {
    const target = e.target as HTMLElement
    // Esc 는 캔버스 어디에서 눌렀든(노드 위·빈 곳) 열린 서랍을 닫는다(WP-2091) — React Flow 가 노드 위 Esc 로 선택을 풀므로 서랍도 닫아 둘이 어긋나지 않게 한다.
    // 포털로 뜬 메뉴(+ 노드)의 Esc 는 React 트리로는 여기까지 올라오지만 DOM 으로는 캔버스 밖이라 거른다 — 메뉴만 닫히고 서랍은 남게.
    // 서랍을 실제로 닫을 때만 막는다 — 안 막으면 앱 전역 Esc 가 AI 패널까지 함께 닫는다(서랍이 없으면 그대로 두어 AI 패널이 닫히게)
    // 입력 칸(편집기 포함) 안의 Esc 는 그 칸의 몫이라 서랍을 닫지 않는다(DrawerShell 과 같은 규칙).
    // 서랍은 캔버스 밖 형제라 서랍 안 입력은 이미 contains 로 걸러진다 — 이 가드는 캔버스 안(ReactFlow 아래)의 편집 요소용이라 둔다.
    if (e.key === 'Escape' && drawer !== null && !e.defaultPrevented && !isEditableTarget(target) && canvasRef.current?.contains(target)) {
      e.preventDefault()
      closeDrawer()
      return true
    }
    return false
  }
  // 노드 자리를 YAML 에 쓰는 곳은 여기 한 곳이다. React Flow 는 마우스 드래그가 끝날 때와 키보드(화살표)로 옮길 때 모두
  // onNodesChange 로 position 변경(dragging:false)을 보낸다 — 키보드 이동은 onNodeDragStop 을 부르지 않으므로 거기서 쓰면
  // 다시 그릴 때 노드가 제자리로 되돌아간다. 여러 노드를 함께 끌었으면 모두의 자리를 한 번에 쓴다.
  // v13 의 변경 묶음은 배열이 아니라 Changeset 이라 getByType 으로 position 변경만 꺼낸다
  const handleNodesChange: OnNodesChange<Node<FlowNodeData>> = (changes) => {
    onNodesChange(changes)
    const positions = changes.getByType('position')
    if (positions.some((c) => c.dragging)) draggedSinceLayout.current = true
    // 끌기가 끝난 노드(dragging:false) — 키보드 이동도 같은 변경으로 온다
    const dropped = positions.filter((c) => c.dragging === false && c.position)
    if (dropped.length === 0) return
    // 질문 경로를 펼친 보기는 보기 전용 배치라 그 좌표를 저장하지 않는다 — 놓인 자리를 그대로 두지 않고 파생 자리로 되돌린다
    if (readOnly || showAsk) { restoreDerivedPositions(dropped.map((c) => c.id)); return }
    const moved = dropped
      .filter((c) => realKeys.has(c.id))
      .map((c) => ({ id: c.id, position: c.position! }))
    const next = moved.length === 0 ? yaml : moveManyFromDrag(yaml, moved)
    if (next !== yaml) onChange(next)
    // YAML 이 안 바뀌었으면(layout 절이 없는 문서 등) 파생 노드가 그대로라 위 setNodes 효과가 다시 돌지 않는다 —
    // 안 되돌리면 노드가 놓인 자리에 남아 YAML·저장 자리와 화면이 어긋난다. 파생 노드가 안정돼(stableElements) 생긴 일이라 직접 되돌린다.
    else restoreDerivedPositions(dropped.map((c) => c.id))
  }
  // 지역 노드 상태의 해당 노드 자리를 파생 노드(YAML·배치가 정한 자리)로 되돌린다 — 끌기 종료 때 YAML 이 바뀌지 않은 경우용
  const restoreDerivedPositions = (ids: string[]) => {
    const idSet = new Set(ids)
    setNodes((current) => current.map((node) => {
      const derived = idSet.has(node.id) ? derivedNodes.find((d) => d.id === node.id) : undefined
      return derived ? { ...node, position: derived.position } : node
    }))
  }
  // 지워진 노드(YAML 쪽 편집·삭제)를 가리키는 서랍은 그리지 않는다.
  // 질문 경로를 접어 화면에서 사라진 노드도 서랍을 닫는다 — 보이지 않는 노드를 고치는 서랍이 남지 않게.
  const panelKey = selected && realKeys.has(selected) && positions.has(selected) ? selected : null
  // 그런 서랍 상태는 부모에게서도 비운다(WP-2091) — 남겨 두면 같은 키의 노드가 다시 생길 때 저절로 열린다.
  // 부모 상태라 렌더 중에 바꿀 수 없어 effect 에서 비운다(그 사이 한 번은 위 panelKey 가 서랍을 숨긴다).
  const staleNodeDrawer = nodeDrawer !== null && panelKey === null
  // 열린 노드 서랍에 보일 이 노드의 검사 문제(WP-2179) — 숨은 질문 노드의 문제는 질문을 낸 노드로 모은다(배지와 같은 판정)
  const panelProblems = useMemo(() => (panelKey === null ? NO_PROBLEMS : byNode.get(panelKey) ?? NO_PROBLEMS), [panelKey, byNode])
  useEffect(() => {
    if (staleNodeDrawer) onDrawerChange(null)
  }, [staleNodeDrawer, onDrawerChange])
  // 시작 노드가 없는 초안(만들기 템플릿 등)은 시작 노드를 그래프에서 더할 수 있어야 한다
  const menu = graph.nodes.some((n) => n.type === 'start') ? NEW_NODE_MENU : [START_MENU_ITEM, ...NEW_NODE_MENU]

  function onConnect(c: Connection) {
    if (readOnly) return
    applyConnection(yaml, graph, c, onChange)
  }

  return (
    // @container/editor — 아래 행·패널의 @3xl/editor 판정 기준은 여기(뷰포트가 아니라 편집기 폭)다. YAML 모드와 같은 규약.
    // 이름을 붙여 둔다(WP-2190 리뷰): 안쪽 캔버스 div 도 범례용 컨테이너(@container/canvas)라, 이름 없는 @3xl: 은 가장 가까운 캔버스 폭을 재
    // 넓은 화면에서 서랍을 열면(캔버스 약 720px) 확대 도구가 아래로 내려가고 미니맵이 숨었다 — 편집기 폭으로 가르는 것은 모두 @3xl/editor: 로 쓴다.
    <div ref={setRootEl} className="@container/editor flex h-full min-h-0 min-w-0 flex-col rounded-md border">
      {/* 편집기가 넓으면(@3xl/editor 이상) 서랍 aside 가 캔버스 옆에 선다. 좁을 때 열면 모달 아래 시트(WP-2178), 넓을 때 연 채 좁아지면
          aside 가 흐름에서 빠져 이 줄(relative) 바닥에 겹치는 시트가 된다(WP-3703) — 어느 쪽이든 좁으면 이 줄의 흐름에는 캔버스만 남는다 */}
      <div className="relative flex min-h-0 flex-1">
        {/* ReactFlow 가 쓰는 `.react-flow` 는 `height: 100%` 이라 부모 높이가 확정(definite)이 아니면 0 으로 풀려 캔버스가 통째로 사라진다.
            그래서 높이는 `h-full`(부모를 채움)로 확정하고 min-h 로 눌리지 않게 한다 — 서랍이 아래에 쌓이지 않으므로(좁으면 시트) 남은 높이를 모두 쓴다. */}
        <div ref={canvasRef} className="@container/canvas relative h-full min-h-[24rem] min-w-0 flex-1" data-testid="workflow-graph-canvas" onPointerDownCapture={markMinimapTouched} onWheelCapture={markMinimapTouched}>
          <ReactFlow
            nodes={nodes}
            onNodesChange={handleNodesChange}
            edges={edges}
            aria-label={GRAPH_EDITOR_ARIA_LABEL}
            ariaLabelConfig={readOnly ? GRAPH_ARIA_LABEL_CONFIG_READONLY : GRAPH_ARIA_LABEL_CONFIG}
            onKeyDown={onKeyDown}
            onKeyDownCapture={onKeyDownCapture}
            onlyRenderVisibleElements={virtualize}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            fitView
            fitViewOptions={INITIAL_FIT_VIEW_OPTIONS}
            minZoom={MIN_ZOOM}
            maxZoom={MAX_ZOOM}
            // 사용자가 일으킨 이동(event 있음)·노드 끌기 뒤로는 크기 변화에 다시 맞추지 않는다(WP-2178) — 프로그램 이동(fitView·시야 옮기기)은 event 가 null
            onMoveStart={(event) => { if (event) markViewTouched() }}
            onConnectStart={markConnectStarted}
            onNodeDragStart={markViewTouched}
            nodesDraggable={!readOnly}
            nodesConnectable={!readOnly}
            connectionMode={ConnectionMode.Loose}
            deleteKeyCode={null}
            proOptions={{ hideAttribution: true }}
            onNodeClick={(_, node) => { if (realKeys.has(node.id)) openNode(node.id) }}
            // 빈 곳을 누르면 워크플로우 서랍으로 바뀐다(WP-2091·WP-2180) — 노드 밖의 정보(「문제」·「역할」 절)를 보는 자리
            onPaneClick={() => changeDrawer({ kind: 'overview' })}
            onConnect={onConnect}
          >
            <Background />
            {/* 저장·게시 중(readOnly)에도 도구는 자리를 지키고 꺼진 채 보인다 — 사라졌다 나타나며 화면이 흔들리지 않게 */}
            <FloatingPanel position="top-left" testId="workflow-graph-tools" bare className="max-w-[calc(100%-1.5rem)] flex-nowrap overflow-x-auto">
              <DropdownMenu>
                <DropdownMenuTrigger asChild disabled={readOnly}><Button type="button" variant="outline" size="sm" className={TOOL_BUTTON_CLASS} disabled={readOnly}>+ 노드</Button></DropdownMenuTrigger>
                <DropdownMenuContent align="start">
                  {menu.map((item) => (
                    <DropdownMenuItem
                      key={item.type}
                      onSelect={() => {
                        // 좌표를 정해 두면 새 노드가 겹쳐 그려지지 않는다 — 저장·자동 배치 자리를 모두 피한 빈 자리(가장 아래 노드 밑, 가장 왼쪽 x)에 놓는다.
                        const added = addNodeAtFreeSpot(yaml, item.type)
                        onChange(added.yaml)
                        // addNode 가 실패하면(yaml·layout 없음 등) 새 키가 없다 — 앞서 기다리던 노드도 그 시점에 대체된 것이므로
                        // 측정되지 못한 채 계속 기다리는 pendingReveal 을 남기지 않기 위해 통째로 비운다.
                        if (added.key) openNode(added.key)
                        else setPendingReveal(null)
                      }}
                    >{item.label}</DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className={TOOL_BUTTON_CLASS}
                disabled={readOnly}
                onClick={() => void runAutoLayout()}
              >자동 정렬</Button>
              {canUndoLayout && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className={TOOL_BUTTON_CLASS}
                  disabled={readOnly}
                  onClick={() => {
                    onChange(undoLayout.before)
                    setUndoLayout(null)
                  }}
                ><Undo2 aria-hidden="true" />실행 취소</Button>
              )}
              {/* 켜짐은 디자인 시스템 「토글 켜짐」 클래스로 보인다 — aria-pressed 만으로는 색·테두리 변화가 없어 켠 상태를 알기 어렵다 */}
              <Button type="button" variant="outline" size="sm" aria-pressed={showAsk} className={cn(TOOL_BUTTON_CLASS, showAsk && ASK_ON_CLASS)} onClick={() => setShowAsk((v) => !v)}><MessageCircleQuestion aria-hidden="true" />질문 경로</Button>
            </FloatingPanel>
            {/* 바닥 시트(WP-3703)가 캔버스 아래쪽을 덮는 동안에는 거기 있는 배율 도구·범례를 그리지 않는다 — Tab 초점이 가려진 단추로 가지 않게 */}
            {!dockedSheet && <ZoomControls onZoom={markViewTouched} onFit={fitFromButton} />}
            {/* 미니맵은 편집기가 넓을 때(@3xl/editor 이상) 캔버스 오른쪽 아래 — 범례(왼쪽 아래)와 겹치지 않게 범례 폭을 미니맵만큼 줄여 둔다. 좁으면 숨긴다 */}
            <MiniMap
              position="bottom-right"
              pannable
              zoomable
              ariaLabel="미니맵"
              className={MINIMAP_CLASS}
              nodeColor="var(--muted-foreground)"
              maskColor="color-mix(in oklab, var(--background) 70%, transparent)"
            />
          </ReactFlow>
          {!dockedSheet && <GraphLegend commonRecoveryName={commonRecoveryName} />}
        </div>
        {/* 서랍은 화면 고정이 아니라 캔버스의 flex 형제 — 캔버스를 밀어 줄이고, 좁으면 아래 시트로 뜬다(WP-2091·WP-2178) */}
        {panelKey && nodeDrawer && (
          <NodeDrawer
            key={panelKey}
            yaml={yaml}
            graph={graph}
            nodeKey={panelKey}
            tab={nodeDrawer.tab}
            onTabChange={(tab) => onDrawerChange({ kind: 'node', key: panelKey, tab })}
            readOnly={readOnly}
            onChange={onChange}
            onClose={closeDrawer}
            onOpenYaml={onOpenYaml}
            onOpenInstructions={onOpenInstructions}
            workflowId={workflowId}
            projectKey={projectKey}
            savedYaml={savedYaml}
            narrow={drawerNarrow}
            shellRef={setDrawerShell}
            problems={panelProblems}
            focus={nodeDrawer.focus}
          />
        )}
        {drawer?.kind === 'overview' && (
          <OverviewDrawer
            yaml={yaml}
            graph={graph}
            problems={problems}
            readOnly={readOnly}
            workflowName={workflowName}
            projectKey={projectKey}
            workflowId={workflowId}
            savedYaml={savedYaml}
            onChange={onChange}
            onRename={onRenameWorkflow}
            onDelete={onDeleteWorkflow}
            onSelectProblem={selectProblem}
            onAddAskPath={(nodeKey) => onChange(addAskPath(yaml, nodeKey))}
            onClose={closeDrawer}
            narrow={drawerNarrow}
            shellRef={setDrawerShell}
          />
        )}
      </div>
    </div>
  )
}

/**
 * 워크플로우 초안을 그래프로 보고 고치는 편집기. 그래프의 모든 편집은 graphYaml 함수로 YAML 문자열을 고쳐
 * onChange 로 올릴 뿐이다 — 원본은 언제나 YAML 이다.
 */
export function WorkflowGraphEditor({ yaml, parsed, readOnly, onChange, onOpenYaml, drawer, onDrawerChange, problems, workflowId, savedYaml, workflowName, projectKey, onRenameWorkflow, onDeleteWorkflow, isLayoutHeld }: {
  yaml: string
  /** yaml 을 부모가 이미 읽은 결과 — 부모(탭 머리 배지 판정)와 같은 파싱을 한 번만 하려고 받는다 */
  parsed: ReturnType<typeof parseWorkflowGraph>
  readOnly: boolean
  /** 게시 확인 창·저장 요청처럼 지금 문서를 붙잡아 둔 동안 true — 기다리던 「자동 정렬」을 버린다(WP-3290). 다시 그리기 전에도 최신이어야 해서 부를 때 읽는 함수다 */
  isLayoutHeld?: () => boolean
  onChange: (yaml: string) => void
  /** YAML 보기로 넘어간다 — 문법 오류 안내·노드 서랍·「문제」 절에서 노드로 갈 수 없는 문제 줄이 쓴다 */
  onOpenYaml: () => void
  /** 열린 서랍(노드 설정·워크플로우 서랍, WP-2091·WP-2180) — 탭 머리 검사 배지도 열 수 있게 부모가 든다 */
  drawer: DrawerState
  onDrawerChange: (drawer: DrawerState) => void
  /** 탭 머리 배지와 같은 검사 결과 — 워크플로우 서랍의 「문제」 절과 노드 「!」 배지 */
  problems: GraphProblems
  /** 이 워크플로우 정의 id — 노드 서랍 「최근 실행」이 실행을 조회하는 데 쓴다 */
  workflowId: number
  /** 서버에 저장된 초안 YAML(WorkflowTab 의 detail.draftYaml) — 역할 지정 가능 판정 */
  savedYaml: string | undefined
  workflowName: string
  /** 프로젝트 키 — 워크플로우 서랍 역할 절과 시작 노드 서랍의 트리거·시작 조건 값 목록(WP-2182) */
  projectKey: string
  /** 서랍 머리의 이름 바꾸기 — 서버 오류는 reject(Error.message 를 머리가 보인다) */
  onRenameWorkflow: (name: string) => Promise<void>
  /** 서랍 머리 메뉴의 「워크플로우 삭제」 — 확인 창은 부모가 연다 */
  onDeleteWorkflow: () => void
}) {
  // 지시 편집 창(WP-2092)을 연 노드 — 서랍 안이 아니라 여기서 든다. 창이 열린 사이 노드 키가 바뀌거나 YAML 이 깨지면
  // 서랍(과 문법 오류면 캔버스 전체)이 사라지는데, 창과 고치던 글은 남아야 하기 때문이다(문법 오류 안내 쪽에도 같이 그린다)
  // seq 는 연 횟수 — 창의 key 로 써서 열 때마다(같은 노드를 다시 열어도) 창의 초안·기준 노드가 새로 시작하게 한다.
  // 창이 열린 채 다른 노드의 「지시 편집 ⤢」가 눌려도(AI 패널과 함께 non-modal) 앞 노드의 글을 새 노드에 적용하지 않는다.
  // YAML 변경·문법 오류로는 seq 가 바뀌지 않아 다시 마운트되지 않는다(고치던 글 유지)
  const [instructionSession, setInstructionSession] = useState<{ target: InstructionEditorTarget; seq: number } | null>(null)
  const openInstructions = useCallback((target: InstructionEditorTarget) => {
    setInstructionSession((cur) => ({ target, seq: (cur?.seq ?? 0) + 1 }))
  }, [])
  const instructionEditor = instructionSession && (
    <NodeInstructionEditor
      key={instructionSession.seq}
      yaml={yaml}
      syntaxError={!('graph' in parsed)}
      target={instructionSession.target}
      readOnly={readOnly}
      onChange={onChange}
      onClose={() => setInstructionSession(null)}
    />
  )
  // 창은 두 갈래 모두 같은 자리(조각의 둘째 자식)에 둔다 — 갈래마다 다른 부모 아래 그리면 YAML 이 깨지는 순간 창이 다시 마운트돼 고치던 글이 사라진다
  return (
    <>
      {'graph' in parsed ? (
        <ReactFlowProvider>
          <Canvas
            yaml={yaml}
            readOnly={readOnly}
            isLayoutHeld={isLayoutHeld}
            onChange={onChange}
            graph={parsed.graph}
            drawer={drawer}
            onDrawerChange={onDrawerChange}
            problems={problems}
            onOpenYaml={onOpenYaml}
            onOpenInstructions={openInstructions}
            workflowId={workflowId}
            savedYaml={savedYaml}
            workflowName={workflowName}
            projectKey={projectKey}
            onRenameWorkflow={onRenameWorkflow}
            onDeleteWorkflow={onDeleteWorkflow}
          />
        </ReactFlowProvider>
      ) : (
        <div role="alert" className="flex flex-wrap items-center gap-2 rounded-md border p-3 text-sm">
          <p>YAML 에 문법 오류가 있어 그래프로 볼 수 없습니다.</p>
          <YamlFixButton onClick={onOpenYaml} />
        </div>
      )}
      {instructionEditor}
    </>
  )
}
