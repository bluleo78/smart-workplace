// 워크플로우 편집 그래프 자리 계산(WP-2089) — dagre 위→아래(TB)로 노드 위치·간선 꺾임점·라벨 자리를 구하는 순수 함수 모음.
// 왜: 저장된 position 에 의존하던 배치를 자동 배치로 바꾸고, 그리기와 분리해 vitest(node)에서 겹침을 수치로 검증하기 위해서다.
// 최종 상수: nodesep 48 · ranksep 64 · edgesep 16 · margin 16 · 간선 라벨 높이 18 (AI 주도 개발 흐름 픽스처 접힘·펼침에서 겹침 없음 확인).
import dagre from '@dagrejs/dagre'
import { type NodeHandle, Position } from '@xyflow/react'

import type { CurvePoint, CurveTangent } from '../../../lib/graphCurves'
import { labelWidth } from '../../../lib/labelWidth'
import { groupByEndpoints, mergedEdgeLabels } from '../../../lib/parallelEdges'
import type { GraphEdge, GraphEdgeKind, GraphNode, WorkflowGraph } from './graphYaml'

// labelWidth 는 src/lib/labelWidth 로 옮겼다(parallelEdges 와의 순환 방지) — 기존 import 경로(./graphLayout)를
// 그대로 두기 위해 여기서 다시 내보낸다(graphLayout.test.ts 등 기존 import 가 깨지지 않게).
export { labelWidth }

/** 카드형 노드(작업 노드)의 크기. */
export const CARD_WIDTH = 200
export const CARD_HEIGHT = 64
/** 마름모·원 모양 노드의 한 변, 그리고 모양과 옆 라벨 사이 간격. */
export const SHAPE_SIZE = 40
export const SHAPE_LABEL_GAP = 8
/** 간선 라벨 사각형의 높이. */
const EDGE_LABEL_HEIGHT = 18

/** 질문 노드(알약)의 높이(모바일 터치 대상 40px)와 폭 범위(WP-2184). */
export const QUESTION_HEIGHT = 40
export const QUESTION_MIN_WIDTH = 96
export const QUESTION_MAX_WIDTH = 180
/** 알약 폭에서 이름 글자 폭 밖의 몫 — 사람 아이콘·좌우 여백. */
const QUESTION_CHROME_WIDTH = 46

/**
 * 노드 크기 — 질문 노드(opts.question)는 메인 노드보다 작은 알약, 분기·시작·종료는 모양 옆에 이름을 붙여 가로로 길고, 나머지는 고정 카드.
 * 왜 질문을 따로 받나: 질문 노드인지는 노드 하나가 아니라 그래프의 선으로 정해지므로(questionNodeKeys) 부르는 곳이 알려 준다.
 */
export function nodeSize(node: GraphNode, opts?: { question?: boolean }): { width: number; height: number } {
  if (opts?.question) {
    const width = Math.min(QUESTION_MAX_WIDTH, Math.max(QUESTION_MIN_WIDTH, labelWidth(node.name ?? node.key) + QUESTION_CHROME_WIDTH))
    return { width, height: QUESTION_HEIGHT }
  }
  if (isShapeNode(node)) {
    return { width: SHAPE_SIZE + SHAPE_LABEL_GAP + labelWidth(node.name ?? node.key), height: SHAPE_SIZE }
  }
  return { width: CARD_WIDTH, height: CARD_HEIGHT }
}

/**
 * 「+ 노드」가 놓을 빈 자리 — 주어진 모든 노드 자리(저장 좌표와 자동 배치 좌표가 섞인 것)의 맨 아래 밑, 가장 왼쪽 x.
 * 왜: 노드 높이는 카드(CARD_HEIGHT)가 가장 크므로 바닥을 그 높이로 잡으면 어떤 모양과도 겹치지 않는다. 자리가 없으면 원점.
 */
export function findFreeSpot(points: Array<{ x: number; y: number }>): { x: number; y: number } {
  if (points.length === 0) return { x: 0, y: 0 }
  return { x: Math.min(...points.map((p) => p.x)), y: Math.max(...points.map((p) => p.y)) + CARD_HEIGHT + 64 }
}

/**
 * 거의 모든 노드가 같은 곳으로 오류를 보낼 때 그 목적지(공통 오류 처리 노드). 선을 다 그리면 한 곳으로 모여 지저분하므로 숨기는 기준이다.
 * 최빈 목적지가 2개 이상이고 onError 간선 수의 절반 이상일 때만 인정하며, 동률이면 먼저 나온 것을 고른다.
 */
export function commonErrorTarget(graph: WorkflowGraph): string | null {
  const counts = new Map<string, number>()
  const keys = new Set(graph.nodes.map((n) => n.key))
  let total = 0
  for (const e of graph.edges) {
    // 없는 노드(오타)를 가리키는 선은 공통 목적지로 세지 않는다 — 숨기지 않고 끊긴 연결로 보이게 둔다.
    if (e.kind !== 'onError' || !keys.has(e.to)) continue
    total++
    counts.set(e.to, (counts.get(e.to) ?? 0) + 1)
  }
  let best: string | null = null
  let bestCount = 0
  for (const [to, n] of counts) {
    if (n > bestCount) {
      best = to
      bestCount = n
    }
  }
  if (best === null || bestCount < 2 || bestCount * 2 < total) return null
  // onError 로만 닿는 목적지는 그 선을 숨기면 어디서도 이어지지 않는 고아 노드가 된다 — 다른 경로로 닿을 때만 공통 목적지로 본다.
  // 단 출발이 접힘에서 숨는 질문 노드(ask 줄임 표기의 가상 노드 등)인 선은 함께 사라지므로 닿는 경로로 세지 않는다.
  const questionKeys = questionNodeKeys(graph)
  return graph.edges.some((e) => e.to === best && e.kind !== 'onError' && !questionKeys.has(e.from)) ? best : null
}

/**
 * 질문 경로에만 속한 노드 — 가상 노드 전부와, 들어오는 간선이 모두 ask 이고 나가는 간선이 모두 물은 노드로 돌아가는 실제 노드.
 * 나가는 흐름이 따로 있는 노드는 ask 로만 닿아도 흐름의 일부라 숨기지 않는다.
 */
export function questionNodeKeys(graph: WorkflowGraph): Set<string> {
  const keys = new Set(graph.nodes.filter((n) => n.virtual).map((n) => n.key))
  const incoming = new Map<string, GraphEdge[]>()
  const outgoing = new Map<string, GraphEdge[]>()
  for (const e of graph.edges) {
    incoming.set(e.to, [...(incoming.get(e.to) ?? []), e])
    outgoing.set(e.from, [...(outgoing.get(e.from) ?? []), e])
  }
  for (const n of graph.nodes) {
    const ins = incoming.get(n.key) ?? []
    if (ins.length === 0 || !ins.every((e) => e.kind === 'ask')) continue
    const askers = new Set(ins.map((e) => e.from))
    const outs = outgoing.get(n.key) ?? []
    // 나가는 선이 하나도 없는 노드는 물은 노드로 돌아가는 질문 노드가 아니다(every 는 빈 배열에서 참) — 숨기면 실제 노드가 사라진다
    if (outs.length > 0 && outs.every((e) => askers.has(e.to))) keys.add(n.key)
  }
  return keys
}

export interface VisibleGraph {
  nodes: GraphNode[]
  edges: GraphEdge[]
  /** 숨긴 공통 오류 목적지(없으면 null) — 화면이 「모든 오류 → X」 안내를 띄우는 데 쓴다 */
  commonErrorTo: string | null
  askHosts: Set<string>
  /**
   * 보이는 노드 중 질문 경로 노드(WP-2184 리뷰) — 걸러진 보기가 아니라 전체 그래프 기준 questionNodeKeys 에서 보이는 것만 고른다.
   * 왜: 접힌 보기에서 다시 세면 숨은 질문 때문에 실제 흐름 노드가 질문처럼 보여(질문에 답하며 또 묻는 노드) 알약·옆 배치되고 그 자리가 YAML 에 저장된다.
   */
  questionKeys: Set<string>
}

/** 화면에 그릴 노드·간선만 고른다. showAsk=false 면 질문 경로를, 늘 공통 오류 목적지로 가는 onError 선을 뺀다. */
export function visibleGraph(graph: WorkflowGraph, opts: { showAsk: boolean }): VisibleGraph {
  const commonErrorTo = commonErrorTarget(graph)
  const allQuestions = questionNodeKeys(graph)
  const hidden = opts.showAsk ? new Set<string>() : allQuestions
  const nodes = graph.nodes.filter((n) => !hidden.has(n.key))
  const edges = graph.edges.filter((e) => {
    if (hidden.has(e.from) || hidden.has(e.to)) return false
    // ask 선은 도착이 숨는 질문 노드일 때만 뺀다(위 hidden 검사) — 흐름이 있는 보이는 노드로 가는 ask 선은 접어도 남긴다.
    if (e.kind === 'onError' && commonErrorTo !== null && e.to === commonErrorTo) return false
    return true
  })
  // 💬 는 접힘에서 ask 선이 실제로 숨은(도착이 질문 노드인) 노드에만 단다 — 선이 그대로 그려지는 노드에 달면 같은 정보가 둘이다
  const askHosts = new Set(graph.edges.filter((e) => e.kind === 'ask' && hidden.has(e.to)).map((e) => e.from))
  const questionKeys = new Set(nodes.filter((n) => allQuestions.has(n.key)).map((n) => n.key))
  return { nodes, edges, commonErrorTo, askHosts, questionKeys }
}

export interface LaidEdge {
  id: string
  from: string
  to: string
  label: string
  /** 줄이지 않은 합친 라벨 — label 이 「…」로 줄었어도 접근 이름·마우스 올림에 전체 문구를 쓴다(WP-2195 리뷰 후속) */
  fullLabel: string
  /** 도착 층이 출발 층보다 위 — 되돌아가는 선 */
  back: boolean
  /** 되돌림 여부와 상관없이 종류(오류·되돌림·질문)만으로 점선인지 — 실제 점선 여부는 drawnEdge 가 되돌림과 합쳐 정한다 */
  kindDashed: boolean
  points: { x: number; y: number }[]
  /** 라벨 중심 좌표(라벨이 없거나, 질문 노드에서 물은 노드로 돌아오는 선이라 그리지 않으면 null) */
  labelPos: { x: number; y: number } | null
  /** 질문 경로 선(WP-2184) — ask 종류이거나 출발·도착 중 하나가 질문 노드. 가늘고 흐린 점선으로 그린다 */
  question: boolean
  /** 묻는 노드 ↔ 옆 질문 노드 왕복 선(WP-2123) — 점을 직접 계산했으므로 routedPoints 가 도형 끝점 보정을 하지 않는다 */
  side?: boolean
}

export interface GraphLayoutResult {
  /** 노드 왼쪽 위 모서리(ReactFlow 기준) */
  positions: Map<string, { x: number; y: number }>
  sizes: Map<string, { width: number; height: number }>
  edges: LaidEdge[]
  /** 노드의 층 번호(0부터, 위→아래) */
  rank: Map<string, number>
  /** 이 배치에서 알약으로 그린 질문 노드(WP-2184) — 보기의 질문 경로 노드(VisibleGraph.questionKeys) 중 도형이 아닌 것 */
  questionKeys: Set<string>
}

/** 점선으로 그리는 간선 종류 — 오류·되돌림·질문 경로는 정상 흐름과 구분한다. */
const DASHED_KINDS: ReadonlySet<GraphEdgeKind> = new Set<GraphEdgeKind>(['onError', 'returnTo', 'ask'])

/** 최근 배치 결과 캐시의 최대 개수 — 오래된 것부터 버린다. */
const LAYOUT_CACHE_MAX = 8
/**
 * 배치 결과 캐시. YAML 한 글자를 고쳐도 렌더마다 dagre 를 다시 돌리면 큰 그래프에서 입력이 끊기므로,
 * 노드 이름·크기와 간선 구조가 같으면 같은 결과 객체를 돌려준다(Map 은 삽입 순서를 지켜 맨 앞이 가장 오래됐다).
 */
const layoutCache = new Map<string, GraphLayoutResult>()

/**
 * 배치에 영향을 주는 값(노드 키·크기, 간선 출발·도착·라벨·종류)의 캐시 키.
 * JSON 으로 직렬화해 라벨에 구분 기호가 들어 있어도 다른 구조의 키가 겹치지 않게 한다.
 * 캐시된 결과 객체는 호출자들이 공유하므로 읽기 전용으로만 써야 한다(고치면 다른 화면의 배치가 바뀐다).
 */
function layoutKey(view: VisibleGraph, pills: ReadonlySet<string>): string {
  const nodes = view.nodes.map((n) => {
    const s = nodeSize(n, { question: pills.has(n.key) })
    // 가상 여부(질문 노드 판정 — 옆 배치)·도형 여부(대칭 상자·끝점 보정 x)·질문 경로 여부(선 모양·돌아오는 선 라벨)·알약 여부(크기·옆 배치)도
    // 배치를 바꾸므로 키에 넣는다(WP-2123 리뷰·WP-2184 리뷰)
    return [n.key, s.width, s.height, n.virtual === true, isShapeNode(n), view.questionKeys.has(n.key), pills.has(n.key)]
  })
  const edges = view.edges.map((e) => [e.from, e.to, e.label, e.kind])
  return JSON.stringify([nodes, edges])
}

/** dagre 로 위→아래 배치한다(같은 구조는 캐시를 쓴다). 평행 간선은 (출발, 도착)마다 한 줄·한 라벨로 합쳐 넣는다. */
export function computeGraphLayout(view: VisibleGraph): GraphLayoutResult {
  // 알약 판정은 키와 배치가 같이 쓰므로 한 번만 센다
  const pills = pillKeys(view)
  const key = layoutKey(view, pills)
  const hit = layoutCache.get(key)
  if (hit) return hit
  const result = layoutUncached(view, pills)
  layoutCache.set(key, result)
  if (layoutCache.size > LAYOUT_CACHE_MAX) layoutCache.delete(layoutCache.keys().next().value as string)
  return result
}

/** 옆 질문 노드 사이 세로 간격 — 같은 묻는 노드의 둘째 질문부터 앞 질문 아래로 이만큼 띄운다(WP-2123). */
const SIDE_STACK_GAP = 24
/** 묻는 노드와 옆 질문 노드 사이 간격 — 「질문」 선 라벨 폭에 더하는 여유, 그리고 최소값(WP-2123). */
const SIDE_GAP_PADDING = 24
const SIDE_GAP_MIN = 48
/** 왕복하는 두 선이 겹치지 않게 가운데 줄에서 위·아래로 비키는 거리(WP-2123). */
const SIDE_LINE_OFFSET = 6
/** ask 선 라벨을 선 가운데에서 위로 올리는 거리 — 라벨 높이의 절반(9) + 여유 2(WP-2184). */
const SIDE_LABEL_LIFT = EDGE_LABEL_HEIGHT / 2 + 2
/** 옆 질문 자리 후보를 아래로 옮기는 간격과 최대 거리(한 층 높이 = ranksep 64 + 카드 높이 64)(WP-2184). */
const SIDE_SLOT_STEP = 8
const SIDE_SLOT_RANGE = 64 + CARD_HEIGHT
/** 기본 간격 자리가 모두 막혔을 때 오른쪽·왼쪽 후보를 바깥으로 더 비키는 간격과 최대 거리(WP-2184). */
const SIDE_SLOT_OUTWARD_STEP = 16
const SIDE_SLOT_OUTWARD = 320
/** 옆 질문 자리의 겹침 판정 때 질문 상자를 사방으로 넓히는 여유 — 다른 노드·라벨·선에 바짝 붙지 않게(WP-2184). */
const SIDE_CLEARANCE = 8
/** 왼쪽 위·크기 상자. */
type Rect = { x: number; y: number; w: number; h: number }

/**
 * 선분이 상자 안쪽(경계에서 0.5px 들어간 곳)을 지나는지 — Liang–Barsky 로 잘라 남는 길이가 있으면 지난다.
 * 왜: 옆 질문 노드 자리 후보 중 메인 간선이 지나는 자리를 피하는 데 쓴다(WP-2184).
 */
function segmentEntersBox(p: CurvePoint, q: CurvePoint, b: { x: number; y: number; w: number; h: number }): boolean {
  const dx = q.x - p.x
  const dy = q.y - p.y
  let t0 = 0
  let t1 = 1
  // 한 축의 경계 하나로 선분을 자른다 — 완전히 바깥이면 false
  const clip = (pp: number, qq: number) => {
    if (pp === 0) return qq >= 0
    const t = qq / pp
    if (pp < 0) {
      if (t > t1) return false
      if (t > t0) t0 = t
    } else {
      if (t < t0) return false
      if (t < t1) t1 = t
    }
    return true
  }
  const inside = clip(-dx, p.x - (b.x + 0.5)) && clip(dx, b.x + b.w - 0.5 - p.x) && clip(-dy, p.y - (b.y + 0.5)) && clip(dy, b.y + b.h - 0.5 - p.y)
  return inside && t1 - t0 > 1e-6
}

/** 옆 질문 자리 후보의 장애물(WP-2184 리뷰) — 노드 상자(키 포함)·라벨 상자·그려질 선(꺾은선 점 목록, 앞서 놓은 질문의 왕복 선 포함). */
export interface SideSlotObstacles {
  nodes: (Rect & { key: string })[]
  labels: Rect[]
  routes: CurvePoint[][]
}

/**
 * 옆 질문 자리 후보의 비용 — 0 이면 빈 자리다(WP-2184 리뷰).
 * 셈: 넓힌 질문 상자와 겹치는 노드·라벨 수 + 그 상자를 지나는 선분 수 + 왕복 선(ask·돌아오기 둘 다)이 지나는 묻는 노드 밖 노드 수 + 라벨이 겹치는 노드·라벨 수.
 * 왜 돌아오는 선도 보나: 두 선은 12px 떨어져 따로 그려지므로 ask 줄만 비어 있어도 돌아오는 줄이 노드를 가로지를 수 있다.
 */
export function sideSlotCost(
  slot: { box: Rect; lines: [CurvePoint, CurvePoint][]; label: Rect | null; host: string },
  obstacles: SideSlotObstacles,
): number {
  const { box, lines, label, host } = slot
  const wide = { x: box.x - SIDE_CLEARANCE, y: box.y - SIDE_CLEARANCE, w: box.w + 2 * SIDE_CLEARANCE, h: box.h + 2 * SIDE_CLEARANCE }
  let c = 0
  for (const b of obstacles.nodes) if (rectsOverlap(wide, b)) c++
  for (const b of obstacles.labels) if (rectsOverlap(wide, b)) c++
  for (const pts of obstacles.routes) for (let i = 0; i + 1 < pts.length; i++) if (segmentEntersBox(pts[i], pts[i + 1], wide)) c++
  for (const line of lines) for (const b of obstacles.nodes) if (b.key !== host && segmentEntersBox(line[0], line[1], b)) c++
  if (label) for (const b of [...obstacles.nodes, ...obstacles.labels]) if (rectsOverlap(label, b)) c++
  return c
}

/** 두 상자가 겹치는지(맞닿기만 하면 겹치지 않는다). */
function rectsOverlap(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
}

/** 간선 라벨 상자 — 라벨 가운데 좌표 기준. */
function labelRect(label: string, at: CurvePoint): Rect {
  const w = labelWidth(label)
  return { x: at.x - w / 2, y: at.y - EDGE_LABEL_HEIGHT / 2, w, h: EDGE_LABEL_HEIGHT }
}

/**
 * 옆에 붙일 질문 노드 계획(WP-2123) — 묻는 노드 키 → 그 옆에 놓을 질문 노드 키들(입력 순서).
 * 대상: 알약 질문 노드(pills) 중 toDagre 에 없고, 들어오는 ask 선의 출발이 정확히 하나이며, 그 출발이 보이고 질문 경로 노드(questionKeys)가 아닌 것.
 * 왜: 질문 경로는 막혔을 때 쓰는 보조 흐름이라 dagre 층에 넣지 않고 배치가 끝난 뒤 묻는 노드 곁에 얹어 메인 줄을 흔들지 않는다(WP-2184).
 * 여러 노드가 같이 쓰는 질문 노드는 곁에 붙일 곳이 하나로 정해지지 않아 dagre 배치에 맡긴다.
 */
function sideQuestionPlan(
  view: VisibleGraph,
  pills: ReadonlySet<string>,
  questionKeys: ReadonlySet<string>,
  toDagre: ReadonlySet<string>,
): Map<string, string[]> {
  const plan = new Map<string, string[]>()
  const visible = new Set(view.nodes.map((n) => n.key))
  for (const n of view.nodes) {
    // 알약만 옆에 얹는다 — 도형 질문 노드와 앞 배치에서 빈 자리를 못 찾은 질문은 dagre 에 맡긴다(WP-2184 리뷰)
    if (!pills.has(n.key) || toDagre.has(n.key)) continue
    const askers = new Set(view.edges.filter((e) => e.to === n.key && e.kind === 'ask').map((e) => e.from))
    if (askers.size !== 1) continue
    const asker = [...askers][0]
    if (!visible.has(asker) || questionKeys.has(asker)) continue
    // 묻는 노드 말고 다른 노드와도 이어진 질문 노드는 dagre 에 맡긴다 — 옆에 두면 dagre 에 없는 노드로 선이 이어져 배치가 깨진다
    if (view.edges.some((e) => (e.from === n.key && e.to !== asker) || (e.to === n.key && e.from !== asker))) continue
    plan.set(asker, [...(plan.get(asker) ?? []), n.key])
  }
  return plan
}

/**
 * 알약으로 그릴 질문 노드 — 보기의 질문 경로 노드(전체 그래프 기준) 중 도형(분기·시작·종료)이 아닌 것(WP-2184 리뷰).
 * 왜 도형을 빼나: 도형 노드를 알약 크기로 재면서 배치·끝점 보정은 도형 규칙(shapeKeys)을 따라 상자와 선이 어긋났다 — 도형은 도형으로 그린다.
 */
function pillKeys(view: VisibleGraph): Set<string> {
  return new Set(view.nodes.filter((n) => view.questionKeys.has(n.key) && !isShapeNode(n)).map((n) => n.key))
}

/**
 * 배치 — 옆 질문 노드 중 빈 자리(비용 0)를 못 찾은 것이 있으면 그 질문들을 dagre 에 넣고 다시 배치한다(WP-2184 리뷰).
 * 왜: 가장 싼 자리에 억지로 얹으면 알약이 메인 노드·간선과 겹친다. 여러 노드가 같이 쓰는 질문 노드처럼 dagre 가 층에 넣어 피하게 한다.
 * 다시 돌 때마다 dagre 에 맡기는 질문이 늘기만 하므로 반드시 끝난다.
 */
function layoutUncached(view: VisibleGraph, pills: ReadonlySet<string>): GraphLayoutResult {
  let toDagre = new Set<string>()
  for (;;) {
    const pass = layoutPass(view, pills, toDagre)
    if ('result' in pass) return pass.result
    toDagre = new Set([...toDagre, ...pass.blocked])
  }
}

/**
 * 배치 한 번 — toDagre 에 든 질문 노드는 옆에 얹지 않고 dagre 에 넣는다.
 * 빈 자리를 못 찾은 옆 질문이 있으면 결과 없이 그 키들(blocked)만, 모두 놓았으면 결과(result)만 돌려준다 — 버릴 배치를 조립하지 않는다.
 * pills 는 알약으로 그릴 질문 노드(pillKeys) — 부르는 쪽이 한 번 세어 넘긴다.
 */
function layoutPass(
  view: VisibleGraph,
  pills: ReadonlySet<string>,
  toDagre: ReadonlySet<string>,
): { result: GraphLayoutResult } | { blocked: string[] } {
  const g = new dagre.graphlib.Graph()
  g.setGraph({ rankdir: 'TB', nodesep: 48, ranksep: 64, edgesep: 16, marginx: 16, marginy: 16 })
  g.setDefaultEdgeLabel(() => ({}))

  // 질문 경로 노드(선 모양·돌아오는 선 라벨 판정)와 알약(크기·옆 배치)은 전체 그래프 기준 판정을 보기에서 받는다
  const questionKeys = view.questionKeys
  const sizes = new Map<string, { width: number; height: number }>()
  for (const n of view.nodes) sizes.set(n.key, nodeSize(n, { question: pills.has(n.key) }))
  const shapeKeys = new Set(view.nodes.filter(isShapeNode).map((n) => n.key))

  // 옆 질문 노드(WP-2123·WP-2184) — dagre 에는 넣지 않고 배치가 끝난 뒤 묻는 노드 곁에 얹는다(알약만, 빈 자리를 못 찾은 것은 빼고)
  const plan = sideQuestionPlan(view, pills, questionKeys, toDagre)
  const asker = new Map<string, string>()
  for (const [host, qs] of plan) for (const q of qs) asker.set(q, host)
  // 옆 질문 노드와 묻는 노드를 잇는 선 — dagre 에 넣지 않고 아래에서 직접 그린다
  const isSideEdge = (e: { from: string; to: string }) => asker.get(e.to) === e.from || asker.get(e.from) === e.to
  // 질문 노드에서 그 노드에 물은 노드로 돌아오는 선 — 라벨(「답변 · 돌아가기」)을 그리지 않는다(WP-2184). label 문자열은 접근 이름용으로 남긴다
  const askersOf = new Map<string, Set<string>>()
  for (const e of view.edges) {
    if (e.kind !== 'ask') continue
    const set = askersOf.get(e.to)
    if (set) set.add(e.from)
    else askersOf.set(e.to, new Set([e.from]))
  }
  const isReturnEdge = (e: { from: string; to: string }) => questionKeys.has(e.from) && (askersOf.get(e.from)?.has(e.to) ?? false)

  // 양 끝 노드가 그려지지 않는 간선은 뺀다. 같은 두 끝을 잇는 선은 라벨을 합쳐(mergedEdgeLabels) 하나로 그린다
  const groups = groupByEndpoints(view.edges.filter((e) => sizes.has(e.from) && sizes.has(e.to)))
  const labels = new Map<(typeof groups)[number], string>()
  // 묶음별 줄이지 않은 합친 라벨 — 화면 라벨(labels)은 폭 상한으로 줄지만 접근 이름·마우스 올림은 전체 문구를 쓴다
  const fullLabels = new Map<(typeof groups)[number], string>()
  // 묻는 노드별 「질문」 쪽 옆 선 라벨 폭(합친 라벨 기준) — 돌아오는 선은 라벨을 그리지 않아 세지 않는다
  const askLabelWidth = new Map<string, number>()
  // (출발, 도착) → 합친 라벨 — 옆 질문 자리를 볼 때 질문마다 groups 를 훑지 않게 미리 모은다
  const labelOfPair = new Map<string, string>()
  const pairKey = (from: string, to: string) => `${from}\u0000${to}`
  for (const group of groups) {
    const { label, fullLabel } = mergedEdgeLabels(group.members.map((m) => m.label))
    labels.set(group, label)
    fullLabels.set(group, fullLabel)
    labelOfPair.set(pairKey(group.from, group.to), label)
    if (label && asker.get(group.to) === group.from) askLabelWidth.set(group.from, Math.max(askLabelWidth.get(group.from) ?? 0, labelWidth(label)))
  }

  // dagre 상자 — 카드·알약은 실제 크기, 도형은 도형 가운데를 기준으로 좌우 대칭(이름 폭만큼 왼쪽도 비운다)이라
  // dagre 가 줄을 맞추는 가운데 x 가 곧 도형 가운데 x 다(WP-2184). dagre 가 크기 객체에 x·y 를 덧씌우므로 새 객체를 넘긴다.
  const dagreKeys: string[] = []
  for (const n of view.nodes) {
    if (asker.has(n.key)) continue
    const own = sizes.get(n.key)!
    const width = shapeKeys.has(n.key) ? SHAPE_SIZE + 2 * (SHAPE_LABEL_GAP + labelWidth(n.name ?? n.key)) : own.width
    g.setNode(n.key, { width, height: own.height })
    dagreKeys.push(n.key)
  }
  for (const group of groups) {
    if (isSideEdge(group)) continue
    const label = labels.get(group)!
    // 라벨이 있는 선만 라벨 자리를 예약한다(없는 선·라벨을 그리지 않는 돌아오는 선에 자리를 잡으면 층만 벌어진다)
    const shown = label && !isReturnEdge(group)
    g.setEdge(group.from, group.to, shown ? { width: labelWidth(label), height: EDGE_LABEL_HEIGHT, labelpos: 'c' } : {})
  }
  dagre.layout(g)

  const positions = new Map<string, { x: number; y: number }>()
  const centersY: { key: string; y: number }[] = []
  for (const key of dagreKeys) {
    const p = g.node(key)
    const size = sizes.get(key)!
    // 도형은 dagre 가운데가 도형 가운데다 — 화면 자리(왼쪽 위)는 도형 왼쪽 변
    positions.set(key, { x: p.x - (shapeKeys.has(key) ? SHAPE_SIZE / 2 : size.width / 2), y: p.y - size.height / 2 })
    centersY.push({ key, y: p.y })
  }

  // 층 번호 — 결과 y 중심이 같은 노드끼리 한 층(부동소수 오차 대비 0.5px 이내를 같은 값으로 본다). 옆 질문 노드는 묻는 노드의 층
  const ys = [...new Set(centersY.map((c) => Math.round(c.y * 2) / 2))].sort((a, b) => a - b)
  const rank = new Map<string, number>()
  for (const c of centersY) rank.set(c.key, ys.indexOf(Math.round(c.y * 2) / 2))
  for (const [q, host] of asker) rank.set(q, rank.get(host) ?? 0)

  // dagre 가 그린 메인 간선(옆 질문 선이 아닌 것)
  const laidOf = new Map<(typeof groups)[number], LaidEdge>()
  for (const group of groups) {
    if (isSideEdge(group)) continue
    const label = labels.get(group)!
    const laid = g.edge(group.from, group.to)
    const points: CurvePoint[] = (laid?.points ?? []).map((pt: CurvePoint) => ({ x: pt.x, y: pt.y }))
    const hideLabel = !label || isReturnEdge(group)
    const labelPos = !hideLabel && laid?.x !== undefined && laid?.y !== undefined ? { x: laid.x as number, y: laid.y as number } : null
    laidOf.set(group, {
      id: group.members[0].id,
      from: group.from,
      to: group.to,
      label,
      fullLabel: fullLabels.get(group)!,
      back: (rank.get(group.to) ?? 0) < (rank.get(group.from) ?? 0),
      kindDashed: group.members.some((m) => DASHED_KINDS.has(m.kind)),
      question: group.members.some((m) => m.kind === 'ask') || questionKeys.has(group.from) || questionKeys.has(group.to),
      points,
      labelPos,
    })
  }

  // 옆 질문 노드 자리(WP-2184) — 후보를 차례로 보며 비용(sideSlotCost)이 0 인 첫 자리에 둔다. 없으면 얹지 않고 blocked 로 알린다(dagre 로 다시 배치).
  // 후보 순서: 묻는 노드 오른쪽 간격 뒤, 위 변 = 묻는 노드 세로 가운데(반 칸 아래)에서 8px 씩 아래로 한 층 높이까지 → 같은 규칙으로 묻는 노드 왼쪽.
  // 그래도 모두 막히면(메인 간선이 양옆으로 지나는 큰 그래프) 오른쪽·왼쪽 자리를 16px 씩 바깥으로 넓혀 다시 본다.
  // 같은 묻는 노드의 둘째 질문부터는 앞 질문 아래에서 시작한다. 놓은 질문 상자·그 ask 라벨·왕복 선 두 줄은 다음 질문의 장애물이 된다.
  const mainEdges = [...laidOf.values()]
  // 메인 간선 그릴 점 — 도형 쪽 끝을 도형 가운데 변으로 다듬은 것(그리는 선과 같은 꺾은선으로 판정한다)
  const mainRoutes = mainEdges.map((e) => routedPoints(e, { positions, sizes }, shapeKeys))
  const nodeBoxes: (Rect & { key: string })[] = [...positions].map(([key, p]) => ({ key, x: p.x, y: p.y, w: sizes.get(key)!.width, h: sizes.get(key)!.height }))
  const labelBoxes: Rect[] = mainEdges.filter((e) => e.labelPos).map((e) => labelRect(e.label, e.labelPos!))
  // 장애물 — 놓은 질문 상자·ask 라벨·왕복 선 두 줄을 차례로 더해 뒤 후보가 피하게 한다(WP-2184 리뷰)
  const obstacles: SideSlotObstacles = { nodes: nodeBoxes, labels: labelBoxes, routes: mainRoutes }
  const placedLeft = new Set<string>()
  const blocked: string[] = []
  for (const [host, qs] of plan) {
    const hp = positions.get(host)!
    const hs = sizes.get(host)!
    const gap = Math.max(SIDE_GAP_MIN, (askLabelWidth.get(host) ?? 0) + SIDE_GAP_PADDING)
    let startY = hp.y + hs.height / 2
    for (const q of qs) {
      const qz = sizes.get(q)!
      // 이 질문으로 가는 ask 선의 (합친) 라벨 — 그 라벨 상자도 다른 노드·라벨과 겹치지 않게 센다
      const ownLabel = labelOfPair.get(pairKey(host, q)) ?? ''
      /** 이 자리에 놓았을 때 왕복 선 두 줄(ask 는 가운데 위 6px, 돌아오기는 아래 6px)과 ask 라벨 상자(그리는 규칙과 같게). */
      const geometry = (x: number, y: number) => {
        const left = x < hp.x
        const hostX = left ? hp.x : hp.x + hs.width
        const qX = left ? x + qz.width : x
        const lineAt = (offset: number): [CurvePoint, CurvePoint] => [{ x: hostX, y: hp.y + hs.height / 2 + offset }, { x: qX, y: y + qz.height / 2 + offset }]
        const [a, b] = lineAt(-SIDE_LINE_OFFSET)
        const lp = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 - SIDE_LABEL_LIFT }
        return { lines: [[a, b], lineAt(SIDE_LINE_OFFSET)] as [CurvePoint, CurvePoint][], label: ownLabel ? labelRect(ownLabel, lp) : null }
      }
      let best: { x: number; y: number; c: number } | null = null
      // 바깥으로 더 비키는 몫(extra) — 기본 간격 자리에서 모든 후보가 막혔을 때만 오른쪽·왼쪽 자리를 바깥으로 넓혀 다시 본다
      for (let extra = 0; extra <= SIDE_SLOT_OUTWARD && best?.c !== 0; extra += SIDE_SLOT_OUTWARD_STEP) {
        for (const x of [hp.x + hs.width + gap + extra, hp.x - gap - qz.width - extra]) {
          for (let dy = 0; dy <= SIDE_SLOT_RANGE && best?.c !== 0; dy += SIDE_SLOT_STEP) {
            const y = startY + dy
            const { lines, label } = geometry(x, y)
            const c = sideSlotCost({ box: { x, y, w: qz.width, h: qz.height }, lines, label, host }, obstacles)
            if (!best || c < best.c) best = { x, y, c }
          }
          if (best?.c === 0) break
        }
      }
      // 빈 자리가 없으면 얹지 않는다 — 호출한 쪽이 이 질문을 dagre 에 넣고 다시 배치한다(WP-2184 리뷰)
      if (best!.c > 0) {
        blocked.push(q)
        continue
      }
      positions.set(q, { x: best!.x, y: best!.y })
      if (best!.x < hp.x) placedLeft.add(q)
      const placed = geometry(best!.x, best!.y)
      nodeBoxes.push({ key: q, x: best!.x, y: best!.y, w: qz.width, h: qz.height })
      if (placed.label) labelBoxes.push(placed.label)
      for (const line of placed.lines) mainRoutes.push(line)
      startY = best!.y + qz.height + SIDE_STACK_GAP
    }
  }

  // 빈 자리를 못 찾은 질문이 있으면 이 배치는 버린다 — 왕복 선을 그릴 자리가 없다
  if (blocked.length > 0) return { blocked }

  const edges: LaidEdge[] = groups.map((group) => {
    const main = laidOf.get(group)
    if (main) return main
    // 묻는 노드 ↔ 옆 질문 노드 왕복 — 한 쌍의 두 선이 겹치지 않게 ask 는 가운데 위 6px, 돌아오기는 아래 6px 줄에서 잇는다.
    // 질문 노드가 오른쪽이면 묻는 노드 오른쪽 변 ↔ 질문 노드 왼쪽 변, 왼쪽에 놓였으면 묻는 노드 왼쪽 변 ↔ 질문 노드 오른쪽 변(선이 묻는 노드를 가로지르지 않게)
    const label = labels.get(group)!
    const asking = asker.get(group.to) === group.from
    const q = asking ? group.to : group.from
    const host = asking ? group.from : group.to
    const hp = positions.get(host)!
    const hs = sizes.get(host)!
    const qp = positions.get(q)!
    const qz = sizes.get(q)!
    const left = placedLeft.has(q)
    const hostX = left ? hp.x : hp.x + hs.width
    const qX = left ? qp.x + qz.width : qp.x
    const sign = asking ? -1 : 1
    const hostPt = { x: hostX, y: hp.y + hs.height / 2 + sign * SIDE_LINE_OFFSET }
    const qPt = { x: qX, y: qp.y + qz.height / 2 + sign * SIDE_LINE_OFFSET }
    return {
      id: group.members[0].id,
      from: group.from,
      to: group.to,
      label,
      fullLabel: fullLabels.get(group)!,
      back: false,
      kindDashed: group.members.some((m) => DASHED_KINDS.has(m.kind)),
      question: true,
      points: asking ? [hostPt, qPt] : [qPt, hostPt],
      // 라벨은 ask 선 가운데 위에만 — 돌아오는 선은 라벨을 그리지 않는다
      labelPos: asking && label ? { x: (hostPt.x + qPt.x) / 2, y: (hostPt.y + qPt.y) / 2 - SIDE_LABEL_LIFT } : null,
      side: true,
    }
  })
  return { result: { positions, sizes, edges, rank, questionKeys: new Set([...pills].filter((k) => positions.has(k))) } }
}

/**
 * 노드가 자동 배치 자리에 그대로 있는지 — 그렇다면 간선을 dagre 꺾임점으로, 아니면(끌어 옮겼거나 저장 좌표가 다르면) 기본 경로로 그린다.
 * 저장 좌표는 반올림한 정수라 dagre 의 소수 좌표와 0.5px 까지 어긋나므로 축마다 1px 이내를 같은 자리로 본다.
 */
export function isAtLayoutPosition(
  current: { x: number; y: number } | undefined,
  laid: { x: number; y: number } | undefined,
): boolean {
  if (!current || !laid) return false
  return Math.abs(current.x - laid.x) <= 1 && Math.abs(current.y - laid.y) <= 1
}

/**
 * 노드의 손잡이 자리(노드 왼쪽 위 기준) — 위·아래·왼쪽·오른쪽 네 변마다 s-* 하나씩, 모두 4개(같은 자리에 겹친 손잡이를 두지 않는다 — 느슨한 연결 모드에서 선은 s-* 를 도착 손잡이로도 쓴다).
 * 위·아래는 가운데 x(마름모·원은 도형 가운데 x), 왼쪽·오른쪽은 도형(또는 카드)의 세로 가운데 y 에 둔다.
 * 마름모·원은 이름이 오른쪽에 붙어 상자가 넓으므로 오른쪽 손잡이는 도형 오른쪽 변(SHAPE_SIZE)에 둔다.
 * ReactFlow 에 미리 알려 두면 손잡이를 DOM 에서 재지 않고도 간선 끝점이 정확히 정해진다(측정 전·jsdom 에서도 선이 그려진다).
 * 이 id·자리는 WorkflowGraphShapes 의 Handle 과 같아야 한다.
 * s-* id 는 느슨한 연결 모드에서 출발 손잡이이자 도착 손잡이(targetHandle)로 함께 쓰인다 — 이름을 바꾸거나 t-* 를 더하지 않는다.
 * 질문 노드(opts.question, WP-2184)는 알약 크기(nodeSize 와 같은 질문 여부)의 네 변 가운데 — opts.question 은 알약으로 그리는 노드에만 준다.
 * 도형(마름모·원) 질문 노드는 알약 대상(pillKeys)에서 빠져 도형 그대로 그리므로 question 없이 불러 도형 보정을 받는다.
 */
export function flowHandles(node: GraphNode, opts?: { question?: boolean }): NodeHandle[] {
  const size = nodeSize(node, opts)
  const shape = !opts?.question && isShapeNode(node)
  const cx = shape ? SHAPE_SIZE / 2 : size.width / 2
  const right = shape ? SHAPE_SIZE : size.width
  const cy = size.height / 2
  // 손잡이는 1×1 이라 x·y 는 중심에서 0.5 뺀 값이다
  const sides: Array<[string, Position, number, number]> = [
    ['top', Position.Top, cx - 0.5, 0],
    ['bottom', Position.Bottom, cx - 0.5, size.height - 1],
    ['left', Position.Left, -0.5, cy - 0.5],
    ['right', Position.Right, right - 0.5, cy - 0.5],
  ]
  return sides.map(([name, position, x, y]) => (
    { id: `s-${name}`, type: 'source' as const, position, x, y, width: 1, height: 1 }
  ))
}

/** 노드 상자 — 왼쪽 위 좌표와 크기. */
export interface Box { x: number; y: number; width: number; height: number }

/** 상자 가운데 좌표. */
function centreOf(b: Box): { x: number; y: number } {
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
}

/**
 * 두 노드의 상대 위치로 선이 이어질 변을 고른다. 두 상자 가운데의 |dx| > |dy| 면 가로(오른쪽→왼쪽·왼쪽→오른쪽), 아니면 세로(아래→위·위→아래).
 * 저장된 좌표가 옛 좌→우 배치여도 선이 노드 옆면에서 나가 옆면으로 들어가게 하려는 것이다(손잡이가 위·아래뿐이면 선이 노드를 가로지른다).
 */
export function pickHandles(from: Box, to: Box): { sourceHandle: string; targetHandle: string } {
  const f = centreOf(from)
  const t = centreOf(to)
  const dx = t.x - f.x
  const dy = t.y - f.y
  if (Math.abs(dx) > Math.abs(dy)) {
    return dx >= 0 ? { sourceHandle: 's-right', targetHandle: 's-left' } : { sourceHandle: 's-left', targetHandle: 's-right' }
  }
  return dy >= 0 ? { sourceHandle: 's-bottom', targetHandle: 's-top' } : { sourceHandle: 's-top', targetHandle: 's-bottom' }
}

/**
 * 편집기가 지금 그리는 간선의 모양 — 되돌림 여부·점선 여부·이을 손잡이를 한 곳에서 정한다.
 * 양 끝이 배치 자리 그대로면 dagre 의 되돌림(e.back)을 믿고, 하나라도 벗어났으면(저장 좌표) 두 노드 가운데 y 를 비교해 다시 센다.
 * 질문 선(e.question)은 되돌림 색을 쓰지 않으므로 back 이 늘 false 다 — 그리는 쪽(markerEnd·RoutedEdge)은 back 만 본다.
 * 점선은 되돌림이거나 종류가 점선(오류·되돌림·질문)일 때다. 손잡이는 지금 그리는 자리·크기의 상대 위치로 고른다
 * (배치 자리 그대로면 RoutedEdge 가 dagre 점을 쓰므로 손잡이는 저장 좌표로 어긋난 선의 대체 경로에만 영향을 준다).
 */
export function drawnEdge(
  e: LaidEdge,
  positions: Map<string, { x: number; y: number }>,
  layout: Pick<GraphLayoutResult, 'positions' | 'sizes'>,
): { back: boolean; dashed: boolean; sourceHandle: string; targetHandle: string } {
  // layout.sizes 는 dagre 에 넘기지 않은 실제 크기 객체라(dagre 에는 따로 만든 상자를 넘긴다, WP-2123) x·y 가 붙지 않는다 — 자리는 지금 그리는 positions 에서 꺼낸다
  const box = (key: string): Box => {
    const { x, y } = positions.get(key) ?? { x: 0, y: 0 }
    const { width, height } = layout.sizes.get(key) ?? { width: 0, height: 0 }
    return { x, y, width, height }
  }
  const from = box(e.from)
  const to = box(e.to)
  const atLayout = isAtLayoutPosition(positions.get(e.from), layout.positions.get(e.from))
    && isAtLayoutPosition(positions.get(e.to), layout.positions.get(e.to))
  const reversed = atLayout ? e.back : centreOf(to).y < centreOf(from).y
  // 질문 선은 되돌림이 아니다(질문 노드가 묻는 노드 반 칸 아래라 돌아오는 선이 위로 가도) — 되돌림 색(back)을 여기서 한 번에 끈다.
  // 점선 여부는 예전처럼 위아래 방향(reversed)으로 센다(질문 선은 QUESTION_EDGE_STYLE 로 그려 dashed 를 쓰지 않는다)
  return { back: reversed && !e.question, dashed: reversed || e.kindDashed, ...pickHandles(from, to) }
}

/** 마름모·원 모양 노드인지 — 이름이 오른쪽에 붙어 dagre 상자 가운데가 도형 가운데가 아니다. */
export function isShapeNode(node: GraphNode): boolean {
  return node.type === 'decision' || node.type === 'start' || node.type === 'end'
}

/**
 * 간선을 그릴 점 — dagre 꺾임점을 그대로 쓰되, 마름모·원 쪽 끝점만 도형 가운데 x 의 위·아래 변으로 옮긴다.
 * 왜 dagre 끝점을 쓰나: 되돌림 선은 dagre 가 방향을 뒤집어 배치하므로 출발 노드의 위 변에서 나가 도착 노드의 아래 변으로 들어온다.
 * 손잡이(출발 아래·도착 위)로 바꿔 끼우면 그 선이 양 끝 노드를 가로지른다(WP-2089 리뷰). dagre 끝점은 노드 경계 위이고
 * 다음 점은 그 바깥이라 선이 노드 안으로 들어가지 않으며, 마지막 선분이 도착 노드 쪽을 향하므로 화살표도 노드를 가리킨다.
 * 도형 노드는 dagre 상자 가운데가 이름 위라서, 이웃 점이 노드 가운데보다 위면 위 변, 아니면 아래 변의 도형 가운데로 붙인다.
 */
export function routedPoints(
  edge: Pick<LaidEdge, 'from' | 'to' | 'points' | 'side'>,
  layout: Pick<GraphLayoutResult, 'positions' | 'sizes'>,
  shapeKeys: ReadonlySet<string>,
): { x: number; y: number }[] {
  const pts = edge.points.map((p) => ({ ...p }))
  // 옆 질문 왕복 선(WP-2123)은 묻는 노드 오른쪽 변에서 나가도록 이미 계산했다 — 도형 위·아래로 옮기면 이름 글자를 비스듬히 가로지른다
  if (pts.length < 2 || edge.side) return pts
  const snap = (key: string, end: number, neighbour: number) => {
    if (!shapeKeys.has(key)) return
    const pos = layout.positions.get(key)
    const size = layout.sizes.get(key)
    if (!pos || !size) return
    const above = pts[neighbour].y < pos.y + size.height / 2
    pts[end] = { x: pos.x + SHAPE_SIZE / 2, y: above ? pos.y : pos.y + size.height }
  }
  snap(edge.from, 0, 1)
  snap(edge.to, pts.length - 1, pts.length - 2)
  return pts
}

/**
 * 간선 곡선의 접선 방향 — 옆 질문 왕복 선은 묻는 노드 옆 변 ↔ 질문 노드 옆 변을 잇는 두 점이라 늘 가로 접선으로 그린다.
 * 왜: 자리가 막혀 질문 노드가 아래로 비키면 세로 변위가 커져 'auto' 규칙이 세로 접선을 골라, 선이 카드 테두리를 타고 내려가
 * 질문 노드 옆면에 아래로 꽂힌다(WP-2184 최종 리뷰). 나머지 선은 지금 규칙('auto') 그대로다.
 */
export function edgeTangent(edge: Pick<LaidEdge, 'side'>): CurveTangent {
  return edge.side ? 'horizontal' : 'auto'
}
