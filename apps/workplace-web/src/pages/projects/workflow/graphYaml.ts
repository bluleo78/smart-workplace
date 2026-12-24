/**
 * 워크플로우 초안 YAML 을 그래프로 읽고, 그래프 편집을 YAML 에 되쓰는 순수 함수 모음.
 *
 * 왜 yaml 의 Document API 인가: 원본이 YAML 문서라 주석·키 순서·흐름 스타일을 지켜야 한다.
 * 편집은 모두 parseDocument(전·후 두 번) → 해당 노드만 고침 → mergeEditedSource 원문 병합 →
 * 병합 불가면 정규화 dump 로 대체 이고, 고치지 않은 부분은 글자 그대로 남는다(WP-2040).
 * 파싱 오류가 있는 문서는 편집 함수가 받은 문자열을 그대로 돌려준다(편집기가 망가진 글을 덮지 않게).
 */
import { Document, isMap, isScalar, isSeq, type Pair, parseDocument, Scalar, YAMLMap, type YAMLSeq } from 'yaml'

import { COMPARE_VALUE_KIND, type CompareKey, conditionLabelFor } from '@/lib/branchConditionText'
import { outcomeDisplayName } from '@/lib/workflowNames'

import { computeGraphLayout, findFreeSpot, type GraphLayoutResult, type VisibleGraph, visibleGraph } from './graphLayout'
import { mergeEditedSource, pairKeyOf as pairKey, type RenameHint, unpadScalarSeqs } from './sourcePreserve'

export type GraphNodeType = 'start' | 'agent_task' | 'human_task' | 'decision' | 'end' | string

export interface GraphNode {
  key: string
  type: GraphNodeType
  name?: string
  role?: string
  /** 담당을 노드에 직접 지정하는 노드(WP-2231) — YAML `assign: direct` 만 인식한다 */
  assign?: 'direct'
  position?: { x: number; y: number }
  /** ask 줄임 표기가 그리는 가상 노드(YAML 에는 아직 없다) */
  virtual?: boolean
  /** 가상 노드를 만든 실제 노드의 키 — 배치할 때 부모 아래로 놓는 데 쓴다 */
  virtualParent?: string
  /** decision 의 default 칸에 사람이 적은(null 이 아닌) 값이 있다 — 형식이 어긋나 선으로 그리지 못한 값(`{ to: ~ }`·`3`·`''`)도 든다 */
  hasDefault?: boolean
  /** 노드가 내놓는 값(WP-2181) — 분기 조건 후보·간선 라벨이 이름·유형을 쓴다. 값이 하나도 없으면 칸이 없다. */
  outputs?: GraphOutput[]
}

/** 그래프에 싣는 내놓을 값 하나 — name 은 표시 이름, options 는 「선택」 유형의 항목. */
export interface GraphOutput {
  key: string
  type: string
  name?: string
  options?: string[]
}

export type GraphEdgeKind = 'outcome' | 'start' | 'condition' | 'default' | 'onError' | 'returnTo' | 'ask'

export interface GraphEdge {
  id: string
  from: string
  to: string
  kind: GraphEdgeKind
  label: string
}

export interface NodeDetail {
  key: string
  type: string
  name?: string
  role?: string
  /** 직접 지정 노드(WP-2231) — YAML `assign: direct` 만 인식한다 */
  assign?: 'direct'
  requires: string[]
  instructions?: string
  use: string[]
  /** name 은 사람에게 보이는 표시 이름(WP-2158) — 없으면 key 를 보인다 */
  /** options 는 출력 유형 「선택」(choice)의 항목(WP-2181) — 칸이 있을 때만 있다 */
  outputs: { key: string; type: string; required: boolean; name?: string; options?: string[] }[]
  outcomes: { key: string; to: string; assignTo?: string; requireComment: boolean; name?: string; review?: string }[]
  maxVisits?: number
  /** 오류가 났을 때 가는 곳(WP-2091) — 서랍이 도착 노드를 고르고 assignTo 는 읽기만 한다 */
  onError?: { to: string; assignTo?: string }
}

export interface WorkflowGraph {
  nodes: GraphNode[]
  edges: GraphEdge[]
  roles: { key: string; name?: string }[]
  shared: string[]
}

export type NewNodeType = 'start' | 'agent_task' | 'human_task' | 'decision' | 'end'

export interface NodePatch {
  name?: string | null
  role?: string | null
  /** 직접 지정(WP-2231) — null 이면 assign 칸을 지운다 */
  assign?: 'direct' | null
  requires?: string[]
  instructions?: string | null
  use?: string[]
  outputs?: NodeDetail['outputs']
  outcomes?: NodeDetail['outcomes']
  maxVisits?: number | null
  /** onError 의 to 만 바꾼다(WP-2091). null 이면 onError 칸을 지운다. assignTo 등 다른 키는 보존한다. */
  onError?: string | null
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any

/** 지금 문서를 평범한 객체로 읽는다. */
function js(doc: Document): Json {
  return (doc.toJS() ?? {}) as Json
}

// 흐름 목록 공백 제거(WP-2196)는 sourcePreserve 가 구현하고, 기존 import 경로(테스트)를 위해 다시 내보낸다.
export { unpadScalarSeqs }

/**
 * 고친 문서를 문자열로 쓴다 — 모든 편집 함수가 이 하나를 거친다.
 * lineWidth: 0 이라야 80자를 넘는 긴 문자열(이름·지시)이 여러 줄로 접히지 않아, 그래프 편집 뒤 YAML diff 에
 * 손대지 않은 줄의 접힘 변화가 섞이지 않는다.
 */
function dump(doc: Document): string {
  return unpadScalarSeqs(doc.toString({ lineWidth: 0 }))
}

/**
 * 편집 함수의 공통 본체 — parseDocument → 파싱 오류면 null → fn 이 고침 → 원문 병합.
 * fn 이 false 를 돌려주면(고칠 수 없는 모양)도 null — 거절과 파싱 오류는 호출자가 같은 값으로 받는다.
 * 성공은 항상 문자열: mergeEditedSource 로 원문 위에 바뀐 자리만 교체해 손대지 않은 줄의 공백·주석을 지키고,
 * 병합이 불안하면(null) 기존처럼 정규화 dump 로 대체한다 — 병합 실패는 null 로 새지 않는다(WP-2040).
 * 두 번째 인자 hints 는 fn 이 한 패치에서 키 이름만 바뀐 항목(applyOutputs)을 남기는 자리다 — 병합 층이
 * 그 항목을 원문 자리(index)에 그대로 두고 키 글자만 바꾸게 한다(WP-2040 최종 리뷰 finding 1).
 * addNode·addAskPath 도 이 본체를 거쳐, 거절(null)만 골라 기존 실패 계약(`{ yaml, key: '' }` / `yaml`)으로 돌린다.
 */
function applyEdit(yaml: string, fn: (doc: Document, hints: RenameHint[]) => boolean | void): string | null {
  const before = parseDocument(yaml)
  if (before.errors.length > 0) return null
  const after = parseDocument(yaml)
  const hints: RenameHint[] = []
  if (fn(after, hints) === false) return null
  return mergeEditedSource(yaml, before, after, hints) ?? dump(after)
}

/**
 * 편집 함수의 공통 틀 — applyEdit 위에 다시 얹어 거절(null)이면 입력을 그대로 돌려준다
 * (편집기가 망가진 글을 덮지 않게). 쓰는 쪽은 거절을 알 필요가 없을 때 쓴다.
 */
function editDoc(yaml: string, fn: (doc: Document, hints: RenameHint[]) => boolean | void): string {
  return applyEdit(yaml, fn) ?? yaml
}

/** path 의 맵이 비어 있으면 칸째 지운다(빈 `layout: {}` 같은 찌꺼기를 남기지 않는다). */
function deleteIfEmptyMap(doc: Document, path: string[]) {
  const m = doc.getIn(path, true)
  if (isMap(m) && m.items.length === 0) doc.deleteIn(path)
}

/**
 * path 의 맵을 돌려준다 — 편집 함수가 던지지 않게 하는 공용 관문이다.
 * - 칸이 없거나 null(`layout: ~`, 값 없는 `nodes:`)이면 새 블록 맵으로 바꿔 넣는다.
 * - 맵이 아닌 다른 값(`layout: []`, 문자열 등)이면 null — 호출자는 입력을 그대로 돌려준다(사람이 쓴 값을 덮지 않는다).
 * - 비어 있는 흐름 맵(만들기 템플릿의 `nodes: {}`)은 블록 스타일로 바꾼다. 흐름 맵 안에 넣으면 새 노드가 한 줄에 몰리고
 *   여러 줄 지시가 `\n` 이스케이프로 써져 사람이 읽을 수 없기 때문이다.
 */
function mapAt(doc: Document, path: string[]): YAMLMap | null {
  if (doc.contents === null || (isScalar(doc.contents) && doc.contents.value == null)) doc.contents = blockMap(doc)
  if (!isMap(doc.contents)) return null
  let cur: YAMLMap = doc.contents
  for (const seg of path) {
    let next: unknown = cur.get(seg, true)
    if (next === undefined || next === null || (isScalar(next) && next.value == null)) {
      next = blockMap(doc)
      cur.set(seg, next)
    }
    if (!isMap(next)) return null
    if (next.flow && next.items.length === 0) next.flow = false
    cur = next
  }
  return cur
}

/** 빈 블록 맵 노드. */
function blockMap(doc: Document): YAMLMap {
  const m = doc.createNode({}) as YAMLMap
  m.flow = false
  return m
}

/** 흐름 스타일(`{ x: 1, y: 2 }`)의 작은 맵 노드를 만든다 — 좌표·결과 한 줄 표기용. */
function flowMap(doc: Document, value: Record<string, unknown>): YAMLMap {
  const n = doc.createNode(value) as YAMLMap
  n.flow = true
  return n
}

/** 문자열 칸 값 — 여러 줄이면 블록 리터럴(`|`)로 써서 사람이 읽기 쉽게 둔다. */
function textNode(doc: Document, text: string): Scalar {
  const s = doc.createNode(text) as Scalar
  if (text.includes('\n')) s.type = Scalar.BLOCK_LITERAL
  return s
}

/** 노드 이름·역할 같은 평범한 필드 읽기. */
function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined
}

/** 표시 이름이 쓸 만한 값인지(공백뿐이면 이름이 없는 것) — 값 자체는 걷지 않는다. */
function hasName(name: string | undefined): name is string {
  return name !== undefined && name.trim() !== ''
}

/** 선택 칸 하나를 쓴다 — on 이면 값을 set 하고 아니면 칸을 지운다(주석·다른 칸은 그대로). */
function setCell(map: YAMLMap, field: string, value: unknown, on: boolean) {
  if (on) map.set(field, value)
  else map.delete(field)
}

function edgeId(from: string, to: string, kind: GraphEdgeKind, label: string): string {
  return `${from}->${to}:${kind}:${label}`
}

/** 같은 id 가 이미 있으면 뒤에 #2, #3… 을 붙여 유일하게 만든다 — ReactFlow 는 id 가 겹치는 선을 하나만 그린다. */
function uniqueId(used: Map<string, number>, id: string): string {
  const n = (used.get(id) ?? 0) + 1
  used.set(id, n)
  return n === 1 ? id : `${id}#${n}`
}

/** YAML 을 그래프(노드·선·역할·공용 지시 이름)로 읽는다. 파싱 오류면 error. */
export function parseWorkflowGraph(yaml: string): { graph: WorkflowGraph } | { error: string } {
  const doc = parseDocument(yaml)
  if (doc.errors.length > 0) return { error: doc.errors[0].message }
  return { graph: readGraph(doc) }
}

/** 파싱 결과 캐시의 최대 개수 — 오래된 것부터 버린다(graphLayout 의 LAYOUT_CACHE_MAX 와 같은 크기·방식). */
const PARSE_CACHE_MAX = 8

/**
 * 원문 YAML 을 키로 한 작은 LRU 메모 — 있으면 돌려주며 맨 뒤(가장 최근)로 옮기고, 없으면 만들어 넣고 넘치면 가장 오래된 것을 버린다.
 * Map 은 삽입 순서를 지켜 맨 앞이 가장 오래 안 쓰인 항목이다. 값이 null 이어도 캐시된 값이다(미스는 undefined 로만 가른다).
 */
function lruMemo<V>(cache: Map<string, V>, yaml: string, make: () => V): V {
  const hit = cache.get(yaml)
  if (hit !== undefined) {
    cache.delete(yaml)
    cache.set(yaml, hit)
    return hit
  }
  const value = make()
  cache.set(yaml, value)
  if (cache.size > PARSE_CACHE_MAX) cache.delete(cache.keys().next().value as string)
  return value
}

/** 원문 YAML → 파싱 결과 캐시. */
const parseCache = new Map<string, { graph: WorkflowGraph } | { error: string }>()

/**
 * parseWorkflowGraph 의 읽기 전용 경로용 캐시판 — 같은 원문이면 같은 결과 객체(성공·오류 모두)를 돌려준다.
 * 실행 행을 누를 때마다 `key=runId` 로 캔버스가 다시 마운트되어 같은 게시본 YAML 을 매번 47ms 씩 다시 파싱했기 때문(WP-2810 recon).
 * 읽기 전용 경로 전용 — 결과 객체를 호출자들이 공유하므로 고치면 안 된다. 편집기는 변이하므로 parseEditorGraph 를 쓴다.
 */
export function parseWorkflowGraphCached(yaml: string): { graph: WorkflowGraph } | { error: string } {
  return lruMemo(parseCache, yaml, () => parseWorkflowGraph(yaml))
}

/** 편집기가 곧 읽을 문서를 미리 파싱해 둔 한 칸 — 읽기 전용 캐시(parseCache)를 밀어내지 않게 따로 둔다. */
let warmed: { yaml: string; result: ReturnType<typeof parseWorkflowGraph> } | null = null

/** 큰 문서를 반영하기 전에 파싱을 앞선 작업에서 해 둔다(WP-3290) — 반영(다시 그리기) 작업이 파싱까지 떠안지 않게. */
export function warmEditorGraph(yaml: string): void {
  warmed = { yaml, result: parseWorkflowGraph(yaml) }
}

/** 편집기용 파싱 — 미리 읽어 둔 문서면 그 결과의 복사본(편집기가 고쳐도 원본이 남는다), 아니면 새로 파싱한다. */
export function parseEditorGraph(yaml: string): ReturnType<typeof parseWorkflowGraph> {
  if (warmed?.yaml === yaml) return structuredClone(warmed.result)
  warmed = null
  return parseWorkflowGraph(yaml)
}

/** 원문 YAML → 평문 루트(파싱 오류면 null) 캐시. */
const rootCache = new Map<string, Json | null>()

/**
 * 읽기 전용 경로가 같은 원문을 반복 파싱하던 비용을 없앤다 — 개요 서랍 마운트마다 3~4회 다시 파싱했다(WP-2812 recon).
 * 파싱 오류면 null, 아니면 `js(parseDocument(yaml))` 평문 루트를 돌려준다. 결과를 호출자들이 공유하므로 고치면 안 된다
 * (readRoles·roleUsages 는 읽기만 하고 결과는 매번 새로 만든다).
 */
function readRootCached(yaml: string): Json | null {
  return lruMemo(rootCache, yaml, () => {
    const doc = parseDocument(yaml)
    return doc.errors.length > 0 ? null : js(doc)
  })
}

/** 이미 파싱한 문서에서 그래프를 읽는다 — 문서를 또 파싱하지 않으려고 편집 함수도 이걸 쓴다. */
function readGraph(doc: Document): WorkflowGraph {
  const root = js(doc)
  const rawNodes: Record<string, Json> = isPlain(root.nodes) ? root.nodes : {}
  const layout: Record<string, Json> = isPlain(root.layout) ? root.layout : {}

  const nodes: GraphNode[] = []
  const edges: GraphEdge[] = []
  const used = new Map<string, number>()
  // idLabel: 간선 id 에 쓰는 키 기반 라벨(이름을 바꿔도 id 가 흔들리지 않게). label 은 화면에 보이는 값
  const add = (from: string, to: unknown, kind: GraphEdgeKind, label: string, idLabel: string = label) => {
    if (typeof to === 'string' && to) edges.push({ id: uniqueId(used, edgeId(from, to, kind, idLabel)), from, to, kind, label })
  }

  // 노드별 출력은 한 번만 읽는다 — 노드 칸과 분기 간선 라벨(뒤에 선언된 노드를 가리킬 수도 있다)이 함께 쓴다
  const outputsByNode = new Map<string, GraphOutput[]>()
  for (const [key, raw] of Object.entries(rawNodes)) outputsByNode.set(key, graphOutputs(doc, key, isPlain(raw) ? raw : {}))

  for (const [key, raw] of Object.entries(rawNodes)) {
    const n: Json = isPlain(raw) ? raw : {}
    const pos = layout[key]
    const outputs = outputsByNode.get(key) ?? []
    nodes.push({
      key,
      type: str(n.type) ?? '',
      name: str(n.name),
      role: str(n.role),
      ...(n.assign === 'direct' ? { assign: 'direct' as const } : {}),
      ...(isPlain(pos) && typeof pos.x === 'number' && typeof pos.y === 'number'
        ? { position: { x: pos.x, y: pos.y } }
        : {}),
      // 별칭은 js() 가 풀어 둔다 — 별칭이 null 이면 `default: ~` 처럼 빈 것이다
      ...(n.default != null ? { hasDefault: true } : {}),
      ...(outputs.length > 0 ? { outputs } : {}),
    })
    // 선택 이동 — 결과 키가 ask 면 질문 경로 선
    if (isPlain(n.outcomes)) {
      for (const [ok, o] of Object.entries(n.outcomes as Record<string, Json>)) {
        add(key, isPlain(o) ? o.to : undefined, ok === 'ask' ? 'ask' : 'outcome', outcomeDisplayName(ok, isPlain(o) ? str(o.name) : undefined), ok)
      }
    }
    // decision 의 자동 이동
    // 라벨은 조건 요약(WP-2181), 간선 id 는 키 기반 옛 라벨(「조건 N」「기본」)을 그대로 써 라벨이 바뀌어도 흔들리지 않게 한다
    if (Array.isArray(n.conditions)) {
      n.conditions.forEach((c: Json, i: number) => {
        const idLabel = `조건 ${i + 1}`
        add(key, isPlain(c) ? c.to : undefined, 'condition', conditionEdgeLabel(outputsByNode, c) ?? idLabel, idLabel)
      })
    }
    add(key, typeof n.default === 'string' ? n.default : isPlain(n.default) ? n.default.to : undefined, 'default', '그 밖이면', '기본')
    if (isPlain(n.onError)) add(key, n.onError.to, 'onError', '오류')
    add(key, n.returnTo, 'returnTo', '돌아가기')
    // ask 줄임 표기 — 펼친 형태가 될 가상 노드와 두 선을 그려 준다
    // 같은 키의 실제 노드가 이미 있으면 가상 노드·선을 만들지 않는다(키가 겹쳐 실제 노드가 가려진다)
    if (isPlain(n.ask) && !(isPlain(n.outcomes) && 'ask' in n.outcomes) && !(`${key}_ask` in rawNodes)) {
      const vKey = `${key}_ask`
      nodes.push({
        key: vKey,
        type: 'human_task',
        name: `${str(n.name) ?? key} 질문 답변`,
        role: str(n.ask.role),
        virtual: true,
        virtualParent: key,
      })
      add(key, vKey, 'ask', outcomeDisplayName('ask'), 'ask')
      add(vKey, key, 'returnTo', '돌아가기')
    }
  }

  // 최상위 start 목록은 start 노드에서 나가는 선
  const startKey = nodes.find((n) => n.type === 'start')?.key ?? 'start'
  if (Array.isArray(root.start)) {
    root.start.forEach((c: Json, i: number) => {
      const role = isPlain(c) && isPlain(c.when) ? str(c.when.assigneeRole) : undefined
      add(startKey, isPlain(c) ? c.to : undefined, 'start', role ? `담당=${role}` : `조건 ${i + 1}`)
    })
  }

  const roles = isPlain(root.roles)
    ? Object.entries(root.roles as Record<string, Json>).map(([key, r]) => ({ key, name: isPlain(r) ? str(r.name) : undefined }))
    : []
  const shared = isPlain(root.shared) ? Object.keys(root.shared) : []
  return { nodes, edges, roles, shared }
}

/** 노드의 outputs 를 문서 쌍 순서대로 그래프용으로 읽는다(정수 꼴 키가 앞으로 당겨지지 않게 — readNodeDetail 과 같은 까닭). */
function graphOutputs(doc: Document, key: string, n: Json): GraphOutput[] {
  const m = doc.getIn(['nodes', key, 'outputs'], true)
  if (!isMap(m) || !isPlain(n.outputs)) return []
  return (m.items as Pair[]).map((p) => {
    const k = pairKey(p)
    const o = n.outputs[k]
    const name = isPlain(o) ? str(o.name) : undefined
    const options = isPlain(o) && isMap(p.value) ? choiceOptions(p.value.get('options', true)) : undefined
    // 공백뿐인 이름은 이름이 없는 것(hasName) — 조건 첫 칸 후보·간선 라벨에 빈 이름이 나오지 않게 키로 보이게 한다
    return { key: k, type: isPlain(o) ? (str(o.type) ?? 'string') : 'string', ...(hasName(name) ? { name } : {}), ...(options ? { options } : {}) }
  })
}

/**
 * 선택 항목 목록(YAML 노드에서) — 목록이 아니면 없음(칸 없음과 같다).
 * 스칼라 항목은 원문 글로 읽는다 — `[1, 2, 3]` 같은 수 꼴 항목도 서버처럼 글 「1」「2」「3」으로 보이게 하고
 * (값으로 읽으면 수라 걸러져 사라졌다), `2.50` 이 「2.5」로 바뀌지 않게 한다. null·맵·목록 항목은 뺀다.
 */
function choiceOptions(node: unknown): string[] | undefined {
  if (!isSeq(node)) return undefined
  const out: string[] = []
  for (const item of node.items) {
    if (!isScalar(item) || item.value === null || item.value === undefined) continue
    out.push(typeof item.value === 'string' ? item.value : (item.source ?? String(item.value)))
  }
  return out
}

/**
 * 선택 항목 목록에 빈 항목(null·~·값 없는 「- 」)이 있는가 — choiceOptions 가 이 항목을 빼고 읽으므로, 그대로 두면
 * 서버의 「빈 항목」 오류를 서랍에서 고칠 길이 없다. 있으면 항목이 같아 보여도 options 를 다시 써(빈 항목을 빼고) 고친다(WP-2181 리뷰).
 */
function hasNullOption(node: unknown): boolean {
  return isSeq(node) && node.items.some((item) => isScalar(item) ? item.value === null || item.value === undefined : item === null)
}

/** 두 선택 항목 목록이 같은가 — 바뀌지 않은 편집에서 options 원문을 다시 쓰지 않으려고 본다. */
function sameOptions(a: string[] | undefined, b: string[] | undefined): boolean {
  if (a === undefined || b === undefined) return a === b
  return a.length === b.length && a.every((x, i) => x === b[i])
}

/**
 * 분기 조건 간선의 라벨 — context 조건이면 conditionLabelFor(출력 이름은 문서의 name, 없으면 키), 아니면 undefined(부르는 쪽이 「조건 N」).
 * 출력은 readGraph 가 한 번 읽어 둔 노드별 출력에서 찾고, 없는 노드·출력이면 유형을 모르는 것으로(같으면 꼴) 둔다.
 */
function conditionEdgeLabel(outputsByNode: ReadonlyMap<string, GraphOutput[]>, c: Json): string | undefined {
  const cond = conditionOf(c)
  if (!cond || cond.kind !== 'context' || !cond.op) return undefined
  return conditionLabelFor(cond.context, cond.op, cond.value, (nodeKey, outputKey) => outputsByNode.get(nodeKey)?.find((o) => o.key === outputKey))
}

function isPlain(v: unknown): v is Record<string, Json> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/** 한 노드의 편집 폼용 상세. 없는 노드면 null. */
export function readNodeDetail(yaml: string, key: string): NodeDetail | null {
  const doc = parseDocument(yaml)
  if (doc.errors.length > 0) return null
  const n = js(doc).nodes?.[key]
  if (!isPlain(n)) return null
  const strs = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
  // 내놓을 값·결과는 문서의 쌍 순서대로 읽는다 — Object.entries 는 `1:` 같은 정수 꼴 키를 앞으로 당겨,
  // 패널의 줄 순서와 문서 순서가 어긋나면 자리로 이름 바뀜을 가리는 applyOutputs 가 엉뚱한 값을 고친다
  const ordered = (field: 'outputs' | 'outcomes'): [string, Json][] => {
    const m = doc.getIn(['nodes', key, field], true)
    const values: Record<string, Json> = isPlain(n[field]) ? n[field] : {}
    return isMap(m) ? (m.items as Pair[]).map((p) => [pairKey(p), values[pairKey(p)]]) : []
  }
  // 출력 쌍을 키로 한 번 모은다 — 출력마다 문서를 다시 훑지 않고 options YAML 노드를 찾는다(정수 꼴 키 `1:` 도 쌍 키로 찾는다)
  const outputPairs = new Map<string, Pair>()
  const outputsMap = doc.getIn(['nodes', key, 'outputs'], true)
  if (isMap(outputsMap)) for (const p of outputsMap.items as Pair[]) if (!outputPairs.has(pairKey(p))) outputPairs.set(pairKey(p), p)
  return {
    key,
    type: str(n.type) ?? '',
    name: str(n.name),
    role: str(n.role),
    ...(n.assign === 'direct' ? { assign: 'direct' as const } : {}),
    requires: strs(n.requires),
    instructions: str(n.instructions),
    use: strs(n.use),
    outputs: ordered('outputs').map(([k, o]) => {
      const name = isPlain(o) ? str(o.name) : undefined
      const pairValue = outputPairs.get(k)?.value
      const options = isPlain(o) ? choiceOptions(isMap(pairValue) ? pairValue.get('options', true) : undefined) : undefined
      return {
        key: k,
        type: isPlain(o) ? (str(o.type) ?? 'string') : 'string',
        required: isPlain(o) ? o.required === true : false,
        ...(name ? { name } : {}),
        ...(options ? { options } : {}),
      }
    }),
    outcomes: ordered('outcomes').map(([k, o]) => {
      const name = isPlain(o) ? str(o.name) : undefined
      // review(WP-2364) — 이 결과로 옮길 때 AI 작업을 REVIEW 로 남기는 안내 문구. 편집 UI 는 없고 저장 때 지우지 않게만 읽어 둔다
      const review = isPlain(o) ? str(o.review) : undefined
      return {
        key: k,
        to: isPlain(o) ? (str(o.to) ?? '') : '',
        ...(isPlain(o) && str(o.assignTo) ? { assignTo: str(o.assignTo) } : {}),
        requireComment: isPlain(o) && o.requireComment === true,
        ...(name ? { name } : {}),
        ...(review ? { review } : {}),
      }
    }),
    maxVisits: typeof n.maxVisits === 'number' ? n.maxVisits : undefined,
    ...(isPlain(n.onError) && str(n.onError.to)
      ? { onError: { to: str(n.onError.to) as string, ...(str(n.onError.assignTo) ? { assignTo: str(n.onError.assignTo) as string } : {}) } }
      : {}),
  }
}

/** 새 노드 키 — 접두 + _n, n 은 1 부터 비어 있는 첫 값. */
function freeKey(existing: Set<string>, prefix: string): string {
  let n = 1
  while (existing.has(`${prefix}_${n}`)) n++
  return `${prefix}_${n}`
}

const NEW_NODE: Record<NewNodeType, { prefix: string; name?: string }> = {
  start: { prefix: 'start' },
  agent_task: { prefix: 'task', name: '새 AI 작업' },
  human_task: { prefix: 'human', name: '새 사람 차례' },
  decision: { prefix: 'decision', name: '분기' },
  end: { prefix: 'end' },
}

/** 노드를 하나 더한다. at 이 있으면 layout 에 좌표도 쓴다. */
export function addNode(yaml: string, type: NewNodeType, at?: { x: number; y: number }): { yaml: string; key: string } {
  let key = ''
  // 자리 검사·키 계산까지 편집 틀 안에서 한 번만 — 밖에서 미리 파싱해 두면 같은 검사를 두 번 하게 된다
  const out = applyEdit(yaml, (d) => {
    const nodes = mapAt(d, ['nodes'])
    if (!nodes) return false
    const spec = NEW_NODE[type]
    const keys = new Set(nodes.items.map(pairKey))
    // 시작 노드는 관례대로 'start' 를 먼저 쓰고, 이미 있으면 start_<n>
    key = type === 'start' && !keys.has('start') ? 'start' : freeKey(keys, spec.prefix)
    if (at) {
      // 좌표를 쓸 자리가 맵이 아니면(사람이 쓴 값) 기존처럼 거절한다
      const layout = mapAt(d, ['layout'])
      if (!layout) return false
      layout.set(key, flowMap(d, { x: at.x, y: at.y }))
    }
    nodes.set(key, d.createNode(spec.name ? { type, name: spec.name } : { type }))
  })
  // 거절(null)뿐 아니라 원문이 그대로 나온 무변경도 키를 쓰지 않는다 — 없는 키를 부르면 패널이 빈 노드를 그린다
  if (out === null || out === yaml) return { yaml, key: '' }
  return { yaml: out, key }
}

/**
 * 「+ 노드」 — 겹치지 않는 빈 자리에 노드를 더한다. 좌표가 일부 노드에만 저장된 초안은 나머지가 자동 배치 자리를 쓰는데,
 * 새 노드가 더해지면 자동 배치(dagre)가 다시 계산되어 저장 안 된 노드의 자리가 달라질 수 있다. 그래서 더한 뒤의 자리까지 합쳐 다시 고른다.
 * 질문 경로 보기의 좌표는 보기 전용이라 늘 접은 배치로 정한다.
 */
export function addNodeAtFreeSpot(yaml: string, type: NewNodeType): { yaml: string; key: string } {
  const parsed = parseWorkflowGraph(yaml)
  if ('error' in parsed) return { yaml, key: '' }
  const before = [...placeNodes(parsed.graph).positions.values()]
  const first = addNode(yaml, type, findFreeSpot(before))
  if (!first.key) return first
  const after = parseWorkflowGraph(first.yaml)
  if ('error' in after) return first
  // 새 노드를 뺀 나머지의 더한 뒤 자리 + 더하기 전 자리를 모두 피한다
  const others = [...placeNodes(after.graph).positions].filter(([k]) => k !== first.key).map(([, p]) => p)
  const at = findFreeSpot([...before, ...others])
  return at.x === findFreeSpot(before).x && at.y === findFreeSpot(before).y ? first : addNode(yaml, type, at)
}

/**
 * 새 결과의 기본 이름 「결과 N」 — 다른 결과가 이미 쓰는 「결과 N」을 피한 가장 작은 N(1부터).
 * 결과 수 + 1 로 정하면 줄을 지운 뒤 더할 때 남은 줄과 이름이 겹친다(WP-2179 리뷰).
 * 서랍의 「결과 추가」(drawerModel 이 다시 내보냄)와 캔버스 선 긋기(connectFromFlow)가 같은 규칙을 쓴다.
 */
export function nextOutcomeName(outcomes: { name?: string }[]): string {
  const used = new Set(outcomes.map((o) => o.name?.trim()))
  let n = 1
  while (used.has(`결과 ${n}`)) n += 1
  return `결과 ${n}`
}

/** 노드가 이미 가진 결과들의 이름(없으면 빈 칸) — 새 결과의 기본 이름을 정할 때 쓴다. 읽을 수 없는 모양이면 빈 목록. */
function outcomeNamesOf(yaml: string, nodeKey: string): { name?: string }[] {
  const root: unknown = parseDocument(yaml).toJS()
  const node = isPlain(root) && isPlain(root.nodes) ? root.nodes[nodeKey] : undefined
  const js = isPlain(node) ? node.outcomes : undefined
  if (!isPlain(js)) return []
  return Object.values(js).map((o) => ({ name: isPlain(o) ? str(o.name) : undefined }))
}

/**
 * 결과를 to 로 잇는다. 이미 있는 결과면 to 만 바꿔 assignTo·name 등은 둔다.
 * newName 은 새로 만드는 결과에만 쓴다 — 사람 노드의 결과 이름은 화면 단추 글자라 비우면 키가 그대로 보인다(WP-2345).
 */
export function connectOutcome(yaml: string, from: string, outcomeKey: string, to: string, newName?: string): string {
  return editDoc(yaml, (doc) => {
    if (!doc.hasIn(['nodes', from])) return false
    const outcomes = mapAt(doc, ['nodes', from, 'outcomes'])
    if (!outcomes) return false
    const cur = outcomes.get(outcomeKey, true)
    if (isMap(cur)) cur.set('to', to)
    else outcomes.set(outcomeKey, flowMap(doc, newName ? { name: newName, to } : { to }))
  })
}

/** 노드의 ask 결과가 실제 human_task 노드를 가리키는지 — 서버 WorkflowValidator.checkAskPath 와 같은 규칙(줄임 표기는 결과가 아니라 보지 않는다) */
function hasHumanAsk(nodes: Record<string, Json>, node: Record<string, Json>): boolean {
  const ask = isPlain(node.outcomes) ? node.outcomes.ask : undefined
  const to = isPlain(ask) ? ask.to : undefined
  return typeof to === 'string' && isPlain(nodes[to]) && nodes[to].type === 'human_task'
}

/** ask 줄임 표기(`ask: { role }`)에 적힌 역할 — 펼칠 때 assignTo 로 옮긴다 */
function shorthandAskRole(node: Record<string, Json>): string | undefined {
  return isPlain(node.ask) ? str(node.ask.role) : undefined
}

/**
 * 노드의 ask 를 펼친 결과(outcomes.ask)로 쓴다 — addAskPath·connectAskOutcome 의 공통 단계.
 * write 가 outcomes 맵에 ask 결과를 쓰고, 그 뒤 줄임 표기는 지운다(서버는 줄임과 outcomes.ask 가 같이 있으면 ASK_CONFLICT).
 * outcomes 칸이 없던 노드면 mapAt 이 새로 만들어 노드 맵에 추가·삭제가 하나씩 생기고, 병합 층은 설명 안 된 키 차이로 보고
 * 전문 정규화 출력으로 넘긴다(손대지 않은 줄이 통째로 다시 써진다 — WP-2040 리뷰 후속 ③). 그 자리를 힌트로 남겨 갈아 끼우게 한다.
 * 힌트는 노드 맵 편집을 다 마친 뒤에 — 병합 층은 after 자리(index)로 힌트를 맞춘다. 고칠 수 없는 모양이면 false.
 */
function writeAskOutcome(doc: Document, nodeKey: string, hints: RenameHint[], write: (outcomes: YAMLMap) => void): boolean {
  const nodeMap = mapAt(doc, ['nodes', nodeKey])
  if (!nodeMap) return false
  const hadOutcomes = nodeMap.has('outcomes')
  const hadAskIdx = nodeMap.items.findIndex((p) => pairKey(p) === 'ask')
  const outcomes = mapAt(doc, ['nodes', nodeKey, 'outcomes'])
  if (!outcomes) return false
  write(outcomes)
  nodeMap.delete('ask')
  if (hadAskIdx >= 0 && !hadOutcomes) {
    const idx = nodeMap.items.findIndex((p) => pairKey(p) === 'outcomes')
    if (idx >= 0) hints.push({ path: ['nodes', nodeKey], index: idx, from: 'ask', to: 'outcomes' })
  }
  return true
}

/**
 * connectAskOutcome 이 고쳐도 되는 경우인지(파싱한 nodes 기준) — 단추 보이기(canConnectAskOutcome)와 편집 가드가 함께 쓴다:
 * - from 은 결과를 가질 수 있는 agent_task·human_task(decision·start·end 에 outcomes.ask 를 쓰면 다른 오류가 된다)
 * - to 는 human_task
 * - from 에 이미 human_task 로 가는 유효한 ask 결과가 없을 때(있으면 그 질문 노드의 경로를 뺏어 그쪽이 깨진다 — 줄임 표기·깨진 ask 는 고쳐도 된다)
 */
function askConnectable(nodes: Record<string, Json>, from: string, to: string): boolean {
  const node = nodes[from]
  const target = nodes[to]
  if (!isPlain(node) || !isPlain(target) || target.type !== 'human_task') return false
  if (node.type !== 'agent_task' && node.type !== 'human_task') return false
  return !hasHumanAsk(nodes, node)
}

/** from 의 ask 를 to 로 잇는 고침(connectAskOutcome)이 안전한지 — 서랍이 단추를 보일지 정할 때 쓴다. 파싱 오류면 false. */
export function canConnectAskOutcome(yaml: string, from: string, to: string): boolean {
  const doc = parseDocument(yaml)
  return doc.errors.length === 0 && askConnectable(js(doc).nodes ?? {}, from, to)
}

/**
 * 질문 결과(ask)를 이미 있는 사람 노드로 잇는다(WP-2179 리뷰) — RETURN_TO_WITHOUT_ASK(돌아갈 노드에 이 노드로 오는 ask 가 없음)를 고친다.
 * 안전한 경우(askConnectable)에만 고치고 나머지는 거절(입력 그대로)한다.
 * 고칠 때는 addAskPath 와 같은 모양 `{ to, assignTo, requireComment: true }` 로 쓴다 — assignTo 는 ask 줄임의 역할,
 * 없으면 질문 받는 노드의 역할. 깨진 ask 결과(to 가 없거나 사람 노드가 아님)는 다른 칸을 두고 to·requireComment 만 고친다.
 */
export function connectAskOutcome(yaml: string, from: string, to: string): string {
  return editDoc(yaml, (doc, hints) => {
    const nodes: Record<string, Json> = js(doc).nodes ?? {}
    if (!askConnectable(nodes, from, to)) return false
    const role = shorthandAskRole(nodes[from]) ?? str(nodes[to].role)
    return writeAskOutcome(doc, from, hints, (outcomes) => {
      const cur = outcomes.get('ask', true)
      if (isMap(cur)) {
        cur.set('to', to)
        cur.set('requireComment', true)
      } else {
        outcomes.set('ask', flowMap(doc, { to, ...(role ? { assignTo: role } : {}), requireComment: true }))
      }
    })
  })
}

/** 다음 새 결과 키 — 'done', 겹치면 'done_2'… */
export function nextOutcomeKey(yaml: string, from: string): string {
  const doc = parseDocument(yaml)
  const o = doc.errors.length > 0 ? undefined : js(doc).nodes?.[from]?.outcomes
  const used = new Set(isPlain(o) ? Object.keys(o) : [])
  if (!used.has('done')) return 'done'
  let n = 2
  while (used.has(`done_${n}`)) n++
  return `done_${n}`
}

/** 질문 경로 추가 — 사람이 답하는 human_task 와 ask 결과·returnTo 를 펼친 형태로 만든다. */
export function addAskPath(yaml: string, nodeKey: string): string {
  // 역할·새 키를 읽는 단계도 편집 틀 안에서 — 밖에서 미리 파싱하면 같은 문서를 두 번 읽는다.
  // 거절(노드 없음·맵이 아닌 자리)·파싱 오류는 null 이라 입력을 그대로 둔다.
  const out = applyEdit(yaml, (d, hints) => {
    const nodes: Record<string, Json> = js(d).nodes ?? {}
    const node = nodes[nodeKey]
    if (!isPlain(node)) return false
    // 이미 human_task 로 가는 ask 결과가 있으면 또 더하지 않는다(낡은 배지로 두 번 눌러도 노드가 늘지 않게).
    // 깨진 ask(to 없음·없는 노드·human_task 아님)는 아래에서 다시 채운다
    if (hasHumanAsk(nodes, node)) return false
    if (!mapAt(d, ['nodes', nodeKey])) return false
    const human = Object.values(nodes).find((n) => isPlain(n) && n.type === 'human_task' && str(n.role))
    // ask 줄임 표기에 역할이 적혀 있으면 사람이 정한 그 역할이 먼저다
    const role = shorthandAskRole(node) ?? (human ? str(human.role) : undefined) ?? str(node.role)
    let newKey = `${nodeKey}_ask`
    for (let i = 2; newKey in nodes; i++) newKey = `${nodeKey}_ask_${i}`
    d.setIn(
      ['nodes', newKey],
      d.createNode({
        type: 'human_task',
        name: `${str(node.name) ?? nodeKey} 질문 답변`,
        ...(role ? { role } : {}),
        returnTo: nodeKey,
        outcomes: { answered: { to: nodeKey, assignTo: 'keep', requireComment: true } },
      }),
    )
    // 깨진 ask 도 통째로 새로 쓴다(to·assignTo·requireComment)
    const wrote = writeAskOutcome(d, nodeKey, hints, (outcomes) => {
      outcomes.set('ask', flowMap(d, { to: newKey, ...(role ? { assignTo: role } : {}), requireComment: true }))
    })
    if (!wrote) return false
    const layout = d.getIn(['layout'], true)
    const pos = js(d).layout?.[nodeKey]
    if (isMap(layout) && isPlain(pos) && typeof pos.x === 'number' && typeof pos.y === 'number') {
      layout.set(newKey, flowMap(d, { x: pos.x, y: pos.y + 140 }))
    }
  })
  return out ?? yaml
}

/** layout 의 좌표만 바꾼다. */
export function moveNode(yaml: string, key: string, x: number, y: number): string {
  return editDoc(yaml, (doc) => {
    const layout = mapAt(doc, ['layout'])
    if (!layout) return false
    layout.set(key, flowMap(doc, { x, y }))
  })
}

/** 값이 비었으면 칸을 지우고, 아니면 쓴다. */
function setOrDelete(doc: Document, path: string[], value: unknown, empty: boolean, make?: () => unknown) {
  if (empty) doc.deleteIn(path)
  else doc.setIn(path, make ? make() : value)
}

/** 노드의 칸을 patch 로 고친다. null·빈 배열은 그 칸을 지운다. 손대지 않은 칸·노드는 그대로. */
export function updateNode(yaml: string, key: string, patch: NodePatch): string {
  return editDoc(yaml, (doc, hints) => applyPatch(doc, key, patch, hints))
}

/**
 * 노드에 새 출력 하나를 끝에 더한다(WP-2179) — 이름 「값 N」·키 value_N — 같은 N(value_N 키가 겹치지 않는 가장 작은 수), 유형 string, 필수 아님.
 * 서랍 ⋯ 「출력 추가」와 출력 섹션 「+ 추가」가 같이 쓴다. 노드가 없거나 고칠 수 없는 모양이면 yaml 을 그대로 돌려준다(key 는 그래도 정해 준다).
 */
export function addOutput(yaml: string, nodeKey: string): { yaml: string; key: string } {
  const outputs = readNodeDetail(yaml, nodeKey)?.outputs ?? []
  const taken = new Set(outputs.map((o) => o.key))
  let n = 1
  while (taken.has('value_' + n)) n++
  const key = 'value_' + n
  const next = updateNode(yaml, nodeKey, { outputs: [...outputs, { key, type: 'string', required: false, name: `값 ${n}` }] })
  return { yaml: next, key }
}

/** updateNode 의 본체 — 문서를 제자리에서 고치고, 고칠 수 없는 모양이면 false. hints 는 이름 바뀜을 병합 층에 넘긴다. */
function applyPatch(doc: Document, key: string, patch: NodePatch, hints: RenameHint[]): boolean {
  if (!doc.hasIn(['nodes', key])) return false
  // 노드 자리가 맵이 아니면(목록·문자열) 고치지 않는다 — null 이면 빈 맵으로 채운다
  if (!mapAt(doc, ['nodes', key])) return false
  const p = (f: string) => ['nodes', key, f]
  const text = (f: 'name' | 'role' | 'instructions') => {
    const v = patch[f]
    if (v === undefined) return
    setOrDelete(doc, p(f), v, v === null || v === '', () => (f === 'instructions' ? textNode(doc, v as string) : v))
  }
  text('name')
  text('role')
  // 직접 지정은 role 과 같은 방식 — null 이면 칸을 지운다(WP-2231)
  if (patch.assign !== undefined) setOrDelete(doc, p('assign'), patch.assign, patch.assign === null)
  text('instructions')
  for (const f of ['requires', 'use'] as const) {
    const v = patch[f]
    if (v !== undefined) setOrDelete(doc, p(f), v, v.length === 0, () => flowSeq(doc, v))
  }
  if (patch.maxVisits !== undefined) setOrDelete(doc, p('maxVisits'), patch.maxVisits, patch.maxVisits === null)
  if (patch.onError !== undefined && !applyOnError(doc, key, patch.onError)) return false
  if (patch.outputs !== undefined && !applyOutputs(doc, key, patch.outputs, hints)) return false
  if (patch.outcomes !== undefined && !applyOutcomes(doc, key, patch.outcomes, hints)) return false
  return true
}

/**
 * onError 의 to 만 갱신한다(WP-2091) — 이미 맵이면 to 만 set 해 assignTo·주석·서식을 그대로 두고(원문 병합 경로),
 * 없으면 { to } 를 새로 만든다. null 이면 칸째 지운다. onError 가 맵이 아닌 값이면 사람이 쓴 값을 덮지 않고 false.
 */
function applyOnError(doc: Document, key: string, to: string | null): boolean {
  const path = ['nodes', key, 'onError']
  if (to === null) {
    doc.deleteIn(path)
    return true
  }
  const cur = doc.getIn(path, true)
  if (isMap(cur)) {
    cur.set('to', to)
    return true
  }
  if (cur !== undefined && cur !== null && !(isScalar(cur) && cur.value == null)) return false
  doc.setIn(path, flowMap(doc, { to }))
  return true
}

function flowSeq(doc: Document, items: string[]) {
  const s = doc.createNode(items) as { flow?: boolean }
  s.flow = true
  return s
}

/**
 * outputs 를 제자리 갱신 — applyOutcomes 와 같은 원칙으로 있던 값의 쌍(과 그 주석)을 그대로 쓴다.
 * 패치 순서를 따르고, 같은 자리의 값이 패치에 없는 키면 이름이 바뀐 것으로 보고 키만 고친다(자리·주석 유지).
 * 이름이 바뀐 자리는 hints 로 병합 층에 남긴다 — 그래야 원문 병합이 그 자리를 index 로 대응해
 * 키 글자만 바꿔 쓰고(정렬 공백·주석 유지), 전문 정규화 dump 로 떨어지지 않는다(WP-2040 최종 리뷰 finding 1).
 * 맵이 아닌 outputs 면 false.
 */
function applyOutputs(doc: Document, key: string, outputs: NodeDetail['outputs'], hints: RenameHint[]): boolean {
  const path = ['nodes', key, 'outputs']
  const existing = doc.getIn(path, true)
  const oldKeys = isMap(existing) ? (existing.items as Pair[]).map(pairKey) : []
  if (outputs.length === 0) {
    doc.deleteIn(path)
    syncContextRefs(doc, key, new Map(), oldKeys)
    return true
  }
  const m = mapAt(doc, path)
  if (!m) return false
  const wanted = new Set(outputs.map((o) => o.key))
  const old = [...m.items] as Pair[]
  // 이름이 바뀐 값(옛 키 → 새 키) — 분기 조건의 when.context 를 따라 고친다
  const renames = new Map<string, string>()
  m.items = outputs.map((o, i) => {
    let pair = old.find((x) => pairKey(x) === o.key)
    const renamed = old[i]
    if (!pair && renamed && !wanted.has(pairKey(renamed))) {
      const from = pairKey(renamed)
      pair = renamed
      renames.set(from, o.key)
      // 병합 층에 자리 대응 힌트를 남긴다 — i 는 after(outputs 패치 순서) 자리라 emitMap 이 같은 자리로 찾는다
      hints.push({ path, index: i, from, to: o.key })
      if (isScalar(pair.key)) pair.key.value = o.key
      else pair.key = doc.createNode(o.key)
    }
    // required 는 true 일 때만 쓰고 false 면 칸을 지운다(required: false 를 새로 만들지 않는다)
    // 표시 이름은 입력한 그대로 쓴다(타이핑 중 공백이 지워지지 않게) — 공백뿐이면 이름이 없는 것(칸을 쓰지 않는다)
    const nm = hasName(o.name) ? o.name : undefined
    // 선택 항목(options)은 패치에 있을 때만 흐름 목록 한 줄로 쓰고, 없으면 칸을 지운다(선택이 아닌 유형으로 바뀐 경우)
    const spec = { type: o.type, ...(o.required ? { required: true } : {}), ...(nm ? { name: nm } : {}), ...(o.options ? { options: o.options } : {}) }
    if (!pair) return doc.createPair(o.key, flowMap(doc, spec))
    if (isMap(pair.value)) {
      pair.value.set('type', o.type)
      setCell(pair.value, 'required', true, o.required)
      setCell(pair.value, 'name', nm, nm !== undefined)
      // 항목이 그대로면 options 칸을 건드리지 않는다 — 수 꼴 항목([1, 2, 3])·따옴표·주석 원문을 지킨다.
      // 단 빈 항목(null)이 있으면 읽은 목록엔 없어 같아 보여도 다시 써서 뺀다(서버 「빈 항목」 오류를 서랍 편집으로 고치게)
      const optionsNode = pair.value.get('options', true)
      if (hasNullOption(optionsNode) || !sameOptions(choiceOptions(optionsNode), o.options)) {
        setCell(pair.value, 'options', o.options ? flowSeq(doc, o.options) : undefined, o.options !== undefined)
      }
    } else pair.value = flowMap(doc, spec)
    return pair
  })
  syncContextRefs(doc, key, renames, oldKeys.filter((k) => !wanted.has(k) && !renames.has(k)))
  return true
}

/**
 * 내놓을 값의 이름을 바꾸거나 지웠을 때 분기 조건(`nodes.*.conditions[].when.context`)의 참조를 맞춘다.
 * 참조는 `<노드>.<값>` 꼴이라 그대로 두면 서버가 REF_CONTEXT_UNKNOWN 으로 거절하고, 실행 때는 조건이 조용히 default 로 빠진다.
 * - 이름 바뀜: 참조를 새 이름으로 고친다(조건·주석·자리는 그대로).
 * - 지움: 그 값을 보던 조건을 지운다 — removeNode 가 노드를 지울 때 그 노드 출력을 보던 조건을 지우는 것과 같은 규칙이다.
 *   조건이 모두 빠지면 conditions 칸째 지운다. 몇 개를 지우는지는 패널이 countContextRefs 로 미리 세어 알린다.
 */
function syncContextRefs(doc: Document, nodeKey: string, renames: Map<string, string>, removed: string[]) {
  if (renames.size === 0 && removed.length === 0) return
  const gone = new Set(removed)
  forEachContextRef(doc, nodeKey, (output, item, conditions, i) => {
    if (gone.has(output)) conditions.delete(i)
    else if (renames.has(output)) item.setIn(['when', 'context'], contextRef(nodeKey, renames.get(output)!))
  })
}

/** 분기 조건이 노드의 값을 가리키는 꼴 `<노드>.<값>` — 서버 checkContext 와 같은 표기. */
function contextRef(nodeKey: string, output: string): string {
  return `${nodeKey}.${output}`
}

/**
 * 모든 분기 조건 중 nodeKey 의 값을 보는 것(`when.context` 가 `<nodeKey>.<값>`)마다 fn(값 이름, 조건, 조건 목록, 자리)을 부른다.
 * 뒤에서부터 돌아 fn 이 그 조건을 지워도 된다. 조건이 모두 빠진 목록은 칸째 지워 빈 `conditions: []` 를 남기지 않는다
 * (분기는 default 로만 간다). 노드 키에는 점이 없어 첫 점 뒤가 값 이름이다.
 */
function forEachContextRef(doc: Document, nodeKey: string, fn: (output: string, item: YAMLMap, conditions: YAMLSeq, index: number) => void) {
  const nodes = doc.getIn(['nodes'], true)
  if (!isMap(nodes)) return
  const prefix = contextRef(nodeKey, '')
  for (const pair of nodes.items as Pair[]) {
    if (!isMap(pair.value)) continue
    const conditions = pair.value.get('conditions', true)
    if (!isSeq(conditions)) continue
    const before = conditions.items.length
    for (let i = conditions.items.length - 1; i >= 0; i--) {
      const item = conditions.items[i]
      if (!isMap(item)) continue
      const ctx = item.getIn(['when', 'context'])
      if (typeof ctx === 'string' && ctx.startsWith(prefix)) fn(ctx.slice(prefix.length), item, conditions, i)
    }
    if (before > 0 && conditions.items.length === 0) pair.value.delete('conditions')
  }
}

/** 노드의 내놓을 값 하나를 보는 분기 조건 수 — 값을 지우기 전에 함께 지워질 조건을 알리는 데 쓴다. */
export function countContextRefs(yaml: string, nodeKey: string, outputKey: string): number {
  const doc = parseDocument(yaml)
  if (doc.errors.length > 0) return 0
  let n = 0
  forEachContextRef(doc, nodeKey, (output) => {
    if (output === outputKey) n++
  })
  return n
}

/**
 * outcomes 를 제자리 갱신 — 있던 결과는 순서·주석을 두고 필드만, 빠진 결과는 지우고, 새 결과는 뒤에 붙인다.
 * outcomes 가 맵이 아니면(목록 등) false — 호출자가 입력을 그대로 돌려준다.
 * 이름만 바뀐 결과는 짝 항목을 그대로 두고 키만 고친다(applyOutputs 와 같은 자리 대응) —
 * 지우고 새로 더하면 병합 층이 설명 안 된 키 차이로 보아 병합을 포기하고 전문 정규화 출력으로
 * 넘겨, 손대지 않은 줄의 정렬 공백까지 다시 써진다(WP-2040 리뷰 후속 ②). 그 자리를 hints 로 남긴다.
 * 결과 키는 짝(Pair)으로 찾는다 — `1:`·`true:` 처럼 문자열이 아닌 키는 `cur.get('1')` 로 찾을 수 없어
 * 문자열로 찾으면 있던 결과를 지우거나 같은 키를 하나 더 붙이게 된다(readNodeDetail 은 키를 문자열로 넘긴다).
 */
function applyOutcomes(doc: Document, key: string, outcomes: NodeDetail['outcomes'], hints: RenameHint[]): boolean {
  const base = ['nodes', key, 'outcomes']
  if (outcomes.length === 0) {
    doc.deleteIn(base)
    return true
  }
  const cur = mapAt(doc, base)
  if (!cur) return false
  const old = [...cur.items] as Pair[]
  const wanted = new Set(outcomes.map((o) => o.key))
  // review 칸은 agent_task 결과에만 둘 수 있다(WP-2364 리뷰 후속) — 다른 종류 노드면 저장할 때 칸을 뺀다(남기면 게시가 OUTCOME_REVIEW_NOT_ALLOWED 로 막힌다)
  const allowReview = doc.getIn(['nodes', key, 'type']) === 'agent_task'
  cur.items = outcomes.map((o, i) => {
    let pair = old.find((x) => pairKey(x) === o.key)
    // 자리에 있던 결과가 이름만 바뀐 것 — 키 글자만 갈아 끼우고 병합 측에 자리 대응 힌트를 남긴다
    const renamed = old[i]
    if (!pair && renamed && !wanted.has(pairKey(renamed))) {
      const from = pairKey(renamed)
      pair = renamed
      hints.push({ path: base, index: i, from, to: o.key })
      if (isScalar(pair.key)) pair.key.value = o.key
      else pair.key = doc.createNode(o.key)
    }
    // 맵이 아닌 값(`done: ~` 등)이 있던 결과는 그 쌍의 값만 바꿔 자리·키를 지킨다
    if (!pair) return doc.createPair(o.key, outcomeValue(doc, o, allowReview))
    if (!isMap(pair.value)) {
      pair.value = outcomeValue(doc, o, allowReview)
      return pair
    }
    const existing = pair.value
    existing.set('to', o.to)
    setCell(existing, 'assignTo', o.assignTo, !!o.assignTo)
    // 표시 이름은 입력 그대로 쓰고 공백뿐이면 칸을 지운다(주석·다른 칸은 그대로)
    setCell(existing, 'name', o.name, hasName(o.name))
    setCell(existing, 'requireComment', true, o.requireComment)
    // review(WP-2364)는 모델이 값을 실어 올 때만 쓴다 — 없으면 yaml 의 기존 칸을 건드리지 않는다
    if (!allowReview) existing.delete('review')
    else if (o.review) existing.set('review', o.review)
    return pair
  })
  return true
}

/** 결과 하나의 값 한 줄(흐름 표기) — 새로 만드는 자리·값이 맵이 아닌 자리를 갈아 끼운다. */
function outcomeValue(doc: Document, o: NodeDetail['outcomes'][number], allowReview: boolean): YAMLMap {
  return flowMap(doc, {
    to: o.to,
    ...(o.assignTo ? { assignTo: o.assignTo } : {}),
    ...(o.requireComment ? { requireComment: true } : {}),
    ...(hasName(o.name) ? { name: o.name } : {}),
    // review 는 있을 때만 쓴다(WP-2364) — 읽은 결과를 새 쌍·맵이 아닌 값 자리에 다시 쓸 때도 잃지 않게
    ...(allowReview && o.review ? { review: o.review } : {}),
  })
}

/**
 * 노드와 그 layout, 그 노드로 가는 연결(outcomes·onError·returnTo·start·conditions)을 지운다.
 * addAskPath 가 만든 `<키>_ask` 질문 노드(returnTo 가 지운 노드)와 분기 조건 중 `<키>.` 출력을 보는 것도 함께 지운다.
 */
export function removeNode(yaml: string, key: string): string {
  return editDoc(yaml, (doc) => {
    // 지울 노드가 없으면(nodes 가 null·목록인 경우 포함) 그대로 — deleteIn 은 맵이 아닌 칸을 지나가면 던진다
    if (!doc.hasIn(['nodes', key])) return false
    removeFromDoc(doc, key)
  })
}

/** removeNode 의 본체 — 질문 노드를 재귀로 지우려고 문서를 받아 제자리에서 고친다. */
function removeFromDoc(doc: Document, key: string) {
  // 지우기 전에 이 노드의 질문 노드(addAskPath 가 만든 것)를 찾아 둔다
  const before: Record<string, Json> = js(doc).nodes ?? {}
  const askKey = `${key}_ask`
  const ask = before[askKey]
  const removeAsk = isPlain(ask) && ask.type === 'human_task' && ask.returnTo === key
  doc.deleteIn(['nodes', key])
  // layout 이 없거나 맵이 아니면 건드리지 않고, 비게 되면 빈 `layout: {}` 을 남기지 않고 칸째 지운다
  const layout = doc.getIn(['layout'], true)
  if (isMap(layout)) {
    layout.delete(key)
    deleteIfEmptyMap(doc, ['layout'])
  }
  const nodes: Record<string, Json> = js(doc).nodes ?? {}
  for (const [nk, n] of Object.entries(nodes)) {
    if (!isPlain(n)) continue
    if (isPlain(n.outcomes)) {
      for (const [ok, o] of Object.entries(n.outcomes as Record<string, Json>)) {
        if (isPlain(o) && o.to === key) doc.deleteIn(['nodes', nk, 'outcomes', ok])
      }
      deleteIfEmptyMap(doc, ['nodes', nk, 'outcomes'])
    }
    if (isPlain(n.onError) && n.onError.to === key) doc.deleteIn(['nodes', nk, 'onError'])
    if (n.returnTo === key) doc.deleteIn(['nodes', nk, 'returnTo'])
    if (n.default === key || (isPlain(n.default) && n.default.to === key)) doc.deleteIn(['nodes', nk, 'default'])
    pruneList(doc, ['nodes', nk, 'conditions'], key, true)
  }
  pruneList(doc, ['start'], key, false, true) // start 는 스키마 필수 키 — 비어도(`start: []`) 칸은 남긴다
  if (removeAsk && doc.hasIn(['nodes', askKey])) removeFromDoc(doc, askKey)
}

/** {when, to} 목록(YAMLSeq)에서 to 가 key 인 항목을 뒤에서부터 지운다. byContext 면 when.context 가 `<key>.` 로 시작하는 항목도 지운다. */
function pruneList(doc: Document, path: string[], key: string, byContext = false, keepEmpty = false) {
  const seq = doc.getIn(path, true)
  if (!isSeq(seq)) return
  const before = seq.items.length
  for (let i = seq.items.length - 1; i >= 0; i--) {
    const item = seq.items[i]
    if (!isMap(item)) continue
    const ctx = byContext ? (item.getIn(['when', 'context']) as unknown) : undefined
    if (item.get('to') === key || (typeof ctx === 'string' && ctx.startsWith(`${key}.`))) seq.delete(i)
  }
  // 비게 된 칸은 칸째 지운다 — 조건(conditions) 칸도 비면 지우는 것과 같은 규칙(분기 조건이
  // 없다는 것은 애초에 없음과 같은 뜻이라 값이 아니다). 다만 keepEmpty(스키마 필수 키 start)는
  // `start: []` 로 남긴다 — 키를 통째로 지우면 필수 키가 없어 발행 검증이 거부되고(WP-2040 재반려
  // finding 3), 원문 병합 층이 빈 목록을 `[]` 한 줄로 남겨 그 자리의 정렬·줄 끝 주석을 지킨다.
  // 원래부터 비어 있던 목록(before === 0)은 사람이 쓴 자리라 건드리지 않는다.
  if (before > 0 && seq.items.length === 0 && !keepEmpty) doc.deleteIn(path)
}

/**
 * 접힘 상태 배치(dagre 위→아래)를 정수 좌표로 돌려준다 — YAML layout 에 저장되는 기준이다.
 * 실제(가상 아님) 노드 중 접힘 배치에 있는 노드만 담는다. 숨은 질문 노드는 저장하지 않는다 — 펼친 보기는 저장 좌표를 쓰지 않는다.
 * 이미 읽은 그래프만 보는 순수 계산이라 문서를 파싱·직렬화하지 않는다.
 */
export function computeLayout(graph: WorkflowGraph): Map<string, { x: number; y: number }> {
  const collapsed = computeGraphLayout(visibleGraph(graph, { showAsk: false })).positions
  const out = new Map<string, { x: number; y: number }>()
  for (const n of graph.nodes) {
    if (n.virtual) continue
    const p = collapsed.get(n.key)
    if (p) out.set(n.key, { x: Math.round(p.x), y: Math.round(p.y) })
  }
  return out
}

/** computeLayout 결과로 layout 을 통째로 다시 쓴다. 문서는 한 번만 파싱한다. */
export function autoLayout(yaml: string): string {
  return editDoc(yaml, (doc) => {
    // 최상위가 맵이 아니면 layout 을 쓸 자리가 없다
    if (!isMap(doc.contents)) return false
    const positions = computeLayout(readGraph(doc))
    doc.deleteIn(['layout'])
    for (const [k, p] of positions) doc.setIn(['layout', k], flowMap(doc, p))
  })
}

/** 선 끌기 결과 — yaml 은 (바뀌었든 아니든) 다음 문서, refused 는 받지 못한 이유(사용자에게 보일 문구)다. */
export interface ConnectResult {
  yaml: string
  refused?: string
}

/** 거절 이유 문구 — 편집기가 토스트로 보여 준다. */
export const REFUSE_NO_ROLE = '담당 역할이 없어 조건을 더할 수 없습니다 — 워크플로우 서랍의 역할에서 역할을 먼저 더해 주세요'
/**
 * 시작 단계 「+ 조건」을 막는 이유 — 역할도 프로젝트 라벨도 없을 때. 시작 단계는 라벨 조건으로도 새 줄을 만들 수 있어 역할만 말하면 틀린다(WP-2186).
 * 캔버스에서 시작 노드를 잇는 것은 역할 조건만 만들므로 그쪽은 REFUSE_NO_ROLE 을 그대로 쓴다.
 */
export const REFUSE_NO_ROLE_OR_LABEL = '담당 역할이나 프로젝트 라벨이 없어 조건을 더할 수 없습니다 — 역할 또는 라벨을 먼저 더해 주세요'
/** 시작 단계 「+ 조건」을 막는 이유 — 역할이 없고 프로젝트 라벨 목록을 아직 읽는 중일 때(라벨이 없다고 단정하지 않게). */
export const REFUSE_LABELS_LOADING = '프로젝트 라벨을 읽는 중입니다 — 잠시 뒤 다시 시도해 주세요'
/** 시작 단계 「+ 조건」을 막는 이유 — 시작 노드 말고 이어 갈 노드가 하나도 없을 때(WP-2179). */
export const REFUSE_NO_TARGET = '이어 갈 노드가 없어 조건을 더할 수 없습니다'
/** 분기 「+ 조건」이 막힌 이유(WP-2181) — 조건 첫 칸에 고를 앞 노드 출력이 하나도 없을 때 */
export const REFUSE_NO_ANCESTOR_OUTPUT = '앞 노드에 출력이 없습니다'
export const REFUSE_DECISION_DEFAULT = '이 분기에는 이미 기본 도착지가 있습니다 — 바꾸거나 다른 조건을 더하려면 YAML 에서 고쳐 주세요'
export const REFUSE_INTO_START = '시작 노드로 들어가는 선은 만들 수 없습니다'
export const REFUSE_SELF = '노드를 자기 자신에 이을 수 없습니다'
export const REFUSE_FROM_END = '종료 노드에서는 선을 이을 수 없습니다'
/** 질문 경로 단추를 눌러도 YAML 이 그대로일 때(이미 경로가 있거나 고칠 수 없는 모양)의 안내(WP-2179 리뷰) */
export const REFUSE_ASK_PATH = '질문 경로를 바꾸지 못했습니다 — 이미 있거나 YAML 모양을 고칠 수 없습니다'
/** ⋯ 「출력 추가」가 YAML 을 고치지 못했을 때(outputs 가 맵이 아닌 모양 등) 알리는 글 */
export const REFUSE_ADD_OUTPUT = '출력을 더하지 못했습니다 — YAML 에서 이 노드의 outputs 모양을 확인해 주세요'

/**
 * 선 끌기 결과를 YAML 로 옮긴다. 받을 수 없는 선이면 yaml 은 그대로 두고, 사용자가 알 만한 이유가 있으면 refused 에 담는다
 * (노드가 없거나 가상 노드·이을 수 없는 종류처럼 사용자가 의도했다고 보기 어려운 경우는 이유 없이 그대로 돌려준다).
 * - agent_task/human_task: 새 결과를 잇는다.
 * - start: 최상위 start 목록에 { when: { assigneeRole }, to } 를 덧붙인다(스키마상 start 항목의 when 은 필수라
 *   when 없이 쓸 수 없다 — 역할은 도착 노드의 role 이 roles 에 선언돼 있으면 그것, 아니면(없거나 선언 안 된 역할) 첫 역할 키.
 *   역할이 하나도 없으면 NO_ROLE 로 거절한다).
 * - decision: default 가 없을 때만 default 를 정한다(있으면 DECISION_DEFAULT 로 거절 — 사람이 정한 값을 지킨다).
 */
export function connectFromFlow(yaml: string, graph: WorkflowGraph, c: { source: string | null; target: string | null }): ConnectResult {
  const from = graph.nodes.find((n) => n.key === c.source)
  if (!from || from.virtual) return { yaml }
  if (from.type === 'end') return { yaml, refused: REFUSE_FROM_END }
  if (!['agent_task', 'human_task', 'start', 'decision'].includes(from.type)) return { yaml }
  // 도착은 YAML 에 있는 노드여야 하고, 시작 노드로 들어가는 선·자기 자신으로 가는 선은 받지 않는다
  const to = graph.nodes.find((n) => n.key === c.target)
  if (!to || to.virtual) return { yaml }
  if (to.type === 'start') return { yaml, refused: REFUSE_INTO_START }
  if (to.key === from.key) return { yaml, refused: REFUSE_SELF }
  if (from.type === 'start') {
    // 도착 노드의 역할이 roles 에 선언된 것일 때만 쓴다 — 없는 역할을 적으면 서버가 시작 조건을 거절한다(REF_ROLE_UNKNOWN)
    const role = to.role && graph.roles.some((r) => r.key === to.role) ? to.role : graph.roles[0]?.key
    return role ? { yaml: addStartStep(yaml, role, to.key) } : { yaml, refused: REFUSE_NO_ROLE }
  }
  if (from.type === 'decision') {
    // 이미 정한 기본 도착지가 있으면 거절한다 — 단 같은 도착지로 다시 끈 선은 바랄 것이 이미 있는 상태라 조용히 둔다.
    // 판정은 읽은 그래프로 한다(편집 결과가 같은지로 보면 다른 실패도 「이미 있음」으로 오인한다).
    // 선으로 그리지 못한 형식이 어긋난 default 도 사람이 적은 값이라 hasDefault 로 함께 거절한다 — 비었다고 보는 것은 칸이 없거나 null 일 때뿐이다
    const current = graph.edges.find((e) => e.from === from.key && e.kind === 'default')
    if (current?.to === to.key) return { yaml }
    if (from.hasDefault) return { yaml, refused: REFUSE_DECISION_DEFAULT }
    return { yaml: setDecisionDefaultTo(yaml, from.key, to.key) }
  }
  // 사람 노드의 새 결과는 이름도 함께 쓴다(서랍 「결과 추가」와 같은 「결과 N」) — 없으면 OUTCOME_NAME_MISSING 경고가 바로 뜨고 단추에 키가 보인다
  const newName = from.type === 'human_task' ? nextOutcomeName(outcomeNamesOf(yaml, from.key)) : undefined
  return { yaml: connectOutcome(yaml, from.key, nextOutcomeKey(yaml, from.key), to.key, newName) }
}

/** 최상위 start 목록 끝에 조건과 도착 노드를 더한다. 드래그로 선을 잇는 쪽은 기존처럼 역할 키를 넘긴다. */
export function addStartStep(yaml: string, condition: string | { assigneeRole: string } | { issueType: string } | { issueLabel: string }, to: string): string {
  return editDoc(yaml, (doc) => {
    if (!isMap(doc.contents)) return false
    const when = typeof condition === 'string' ? { assigneeRole: condition } : condition
    const entry = doc.createNode({ when, to }) as YAMLMap
    entry.flow = true
    const cur = doc.contents.get('start', true)
    if (isSeq(cur) && cur.items.length > 0) {
      cur.add(entry)
      return
    }
    // 목록이 아닌 값은 사람이 쓴 것이라 덮지 않는다(없음·null·빈 목록만 새로 만든다)
    if (cur != null && !isSeq(cur) && !(isScalar(cur) && cur.value == null)) return false
    const seq = doc.createNode([]) as YAMLSeq
    seq.flow = false
    seq.add(entry)
    doc.set('start', seq)
  })
}

/** 시작 단계 한 줄 — YAML 최상위 `start` 의 index 번째 항목. */
export interface StartStep {
  index: number
  /** kind 가 role 일 때만 있다 — `when.assigneeRole` */
  role?: string
  /** kind 가 type 일 때만 있다 — `when.issueType`(프로젝트 이슈 유형 이름) */
  issueType?: string
  /** kind 가 label 일 때만 있다 — `when.issueLabel`(YAML에 적힌 프로젝트 라벨 이름) */
  issueLabel?: string
  /** 도착 노드 키(없으면 빈 문자열) */
  to: string
  /** other는 서랍에서 지원하지 않는 조건(예: context)으로, YAML의 조건 값은 보존한다. */
  kind: 'role' | 'type' | 'label' | 'other'
}

/** 최상위 start 가 목록이면 그 시퀀스, 아니면 null. */
function startSeq(doc: Document): YAMLSeq | null {
  if (!isMap(doc.contents)) return null
  const cur = doc.contents.get('start', true)
  return isSeq(cur) ? cur : null
}

/**
 * 최상위 `start` 목록을 읽어 시작 단계 줄로 돌려준다 — 파싱 오류·목록 아님 → [].
 * 서버는 적힌 순서대로 담당 역할·이슈 유형·라벨을 확인해 처음 맞는 항목의 `to`로 시작한다.
 * 편집기는 아직 목록에서 찾을 수 없는 이름도 고칠 수 있도록 YAML에 적힌 값을 그대로 읽는다.
 */
export function readStartSteps(yaml: string): StartStep[] {
  const doc = parseDocument(yaml)
  if (doc.errors.length > 0) return []
  const seq = startSeq(doc)
  if (!seq) return []
  return seq.items.map((item, index) => {
    if (!isMap(item)) return { index, to: '', kind: 'other' as const }
    const value = item.get('when', true)
    const when = isMap(value) ? value : undefined
    const role = str(when?.get('assigneeRole'))
    const issueType = str(when?.get('issueType'))
    const issueLabel = scalarText(when?.get('issueLabel', true))
    const to = str(item.get('to')) ?? ''
    if (role !== undefined) return { index, role, to, kind: 'role' as const }
    if (issueType !== undefined) return { index, issueType, to, kind: 'type' as const }
    if (issueLabel !== undefined) return { index, issueLabel, to, kind: 'label' as const }
    return { index, to, kind: 'other' as const }
  })
}

const START_WHEN_KEYS = ['assigneeRole', 'issueType', 'issueLabel'] as const

/** 편집기가 아는 조건을 전환할 때 이전 조건 키만 지운다. 사람이 적은 그 밖의 키와 조건은 보존한다. */
function setStartWhen(item: YAMLMap, key: typeof START_WHEN_KEYS[number], value: string) {
  const when = item.get('when', true)
  if (!isMap(when)) return
  if (str(when.get('assigneeRole')) === undefined
      && str(when.get('issueType')) === undefined
      && scalarText(when.get('issueLabel', true)) === undefined) return
  for (const candidate of START_WHEN_KEYS) {
    if (candidate !== key) when.delete(candidate)
  }
  when.set(key, value)
}

/** 시작 단계의 조건 값이나 도착 노드를 고른 결과. 명시한 필드만 편집한다. */
export interface StartStepPatch {
  role?: string
  issueType?: string
  issueLabel?: string
  to?: string
}

/**
 * start의 index 번째 항목에서 담당 역할·유형·라벨 조건이나 도착 노드를 고친다.
 * 서랍이 모르는 조건에는 도착 노드만 고칠 수 있다. `when`의 다른 키와 항목의 주석은 YAML에 남긴다.
 */
export function updateStartStep(yaml: string, index: number, patch: StartStepPatch): string {
  return editDoc(yaml, (doc) => {
    const item = startSeq(doc)?.items[index]
    if (!isMap(item)) return false
    if (patch.to !== undefined) item.set('to', patch.to)
    if (patch.role !== undefined) setStartWhen(item, 'assigneeRole', patch.role)
    if (patch.issueType !== undefined) setStartWhen(item, 'issueType', patch.issueType)
    if (patch.issueLabel !== undefined) setStartWhen(item, 'issueLabel', patch.issueLabel)
  })
}

/**
 * 시퀀스(seqOf 가 문서에서 찾은 목록)의 index 번째 항목을 지운다 — 목록이 없거나 범위 밖이면 그대로(false).
 * 지운 뒤 할 일(빈 목록이면 칸째 지우기 등)은 afterRemove 로 부르는 쪽이 정한다. 시작 단계·분기 조건이 함께 쓴다.
 */
function removeSeqItem(yaml: string, seqOf: (doc: Document) => YAMLSeq | null, index: number, afterRemove?: (doc: Document, seq: YAMLSeq) => void): string {
  return editDoc(yaml, (doc) => {
    const seq = seqOf(doc)
    if (!seq || index < 0 || index >= seq.items.length) return false
    seq.items.splice(index, 1)
    afterRemove?.(doc, seq)
  })
}

/** 시퀀스의 index 번째 항목을 dir(-1 위·1 아래) 칸 옮긴다 — 범위 밖이면 그대로. 시작 단계·분기 조건이 함께 쓴다. */
function moveSeqItem(yaml: string, seqOf: (doc: Document) => YAMLSeq | null, index: number, dir: -1 | 1): string {
  return editDoc(yaml, (doc) => {
    const seq = seqOf(doc)
    const target = index + dir
    if (!seq || index < 0 || index >= seq.items.length || target < 0 || target >= seq.items.length) return false
    const [item] = seq.items.splice(index, 1)
    seq.items.splice(target, 0, item)
  })
}

/** start 의 index 번째 항목을 지운다. 마지막 항목이어도 빈 목록(`start:` 아래 `[]`)으로 칸을 남긴다 — start 는 스키마상 필수 키라 지우면 SCHEMA_REQUIRED 가 되고, 비어 있으면 START_CONDITIONS_EMPTY 로 안내된다. */
export function removeStartStep(yaml: string, index: number): string {
  return removeSeqItem(yaml, startSeq, index)
}

/** start 의 index 번째 항목을 dir(-1 위·1 아래) 칸 옮긴다 — 범위 밖이면 그대로. 평가 순서가 바뀐다. */
export function moveStartStep(yaml: string, index: number, dir: -1 | 1): string {
  return moveSeqItem(yaml, startSeq, index, dir)
}

// ───── 트리거(WP-2182) ─────

/** 워크플로우를 시작하는 사건 종류 — 서버 triggers[].on 값과 같다. schedule 은 정한 KST 시각에 이슈를 만들어 시작한다(WP-2185). */
export type TriggerKind = 'manual' | 'assigned' | 'issueCreated' | 'labelAdded' | 'statusChanged' | 'schedule'

/** 일정 주기 — 서버 schedule.frequency 값(매일·매주). */
export type ScheduleFrequency = 'daily' | 'weekly'

/** ISO 요일 — 서버 schedule.daysOfWeek 값. 순서는 화면·YAML 에 적는 차례(월→일)다. */
export const WEEKDAYS = ['MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY', 'SUNDAY'] as const
export type Weekday = (typeof WEEKDAYS)[number]

/** 요일 한 글자 이름 — 요일 단추와 접힌 줄 요약(「매주 월·금」)이 같이 쓴다. */
export const WEEKDAY_LABEL: Record<Weekday, string> = {
  MONDAY: '월', TUESDAY: '화', WEDNESDAY: '수', THURSDAY: '목', FRIDAY: '금', SATURDAY: '토', SUNDAY: '일',
}

/** 이전 실행이 남아 있을 때의 동작 — 서버 schedule.overlap 값(WP-3364). allow 는 키를 적지 않은 것과 같다. */
export type ScheduleOverlap = 'allow' | 'skip' | 'replace'

/**
 * 일정 트리거의 설정(WP-2185) — YAML `schedule` 맵을 그대로 옮긴 값. 키 이름은 서버 계약(Task 1)과 같다.
 * 적힌 값을 그대로 담아(모르는 주기·요일 글자도) 화면이 지금 값을 보이고, 검사는 서버가 한다.
 */
export interface TriggerSchedule {
  frequency?: string
  /** KST 시각 HH:mm */
  time?: string
  /** 매주 일정의 요일(매일이면 빈 목록) */
  daysOfWeek: string[]
  /** 겹침 설정(WP-3364) — 적힌 글 그대로(모르는 값 포함). 키가 없으면 속성도 없다(함께 시작) */
  overlap?: string
  /** 만들 이슈의 양식 — 제목 틀(#번호·(날짜) 치환)·유형 이름은 필수, 상위 이슈 키·담당자 username 은 선택 */
  issueTemplate: { title?: string; type?: string; parentIssueKey?: string; assigneeUsername?: string }
}

/** 트리거 한 줄 — YAML 최상위 `triggers` 의 index 번째 항목(implicit 이면 기본 둘의 자리 번호). */
export interface WorkflowTrigger {
  index: number
  kind: TriggerKind
  role?: string
  type?: string
  label?: string
  status?: string
  /** 일정 트리거의 설정(on: schedule 일 때만, WP-2185) */
  schedule?: TriggerSchedule
}

const TRIGGER_KINDS: readonly TriggerKind[] = ['manual', 'assigned', 'issueCreated', 'labelAdded', 'statusChanged', 'schedule']
/** + 트리거 가 차례로 고르는 종류 — 일정은 이슈 양식을 채워야 해 자동으로 고르지 않고 종류 칸에서 고른다. */
const AUTO_TRIGGER_KINDS: readonly TriggerKind[] = ['manual', 'assigned', 'issueCreated', 'labelAdded', 'statusChanged']
/** 종류별로 쓸 수 있는 거르기 키 — 종류를 바꿀 때 여기에 없는 키는 지운다. */
const TRIGGER_FILTER_KEYS: Record<TriggerKind, readonly string[]> = {
  manual: [],
  assigned: ['role'],
  issueCreated: ['type', 'label'],
  labelAdded: ['label'],
  statusChanged: ['status'],
  schedule: [],
}
const ALL_FILTER_KEYS = ['role', 'type', 'label', 'status'] as const
/** triggers 키가 없을 때 서버가 쓰는 기본 — 수동 시작 + 담당 지정. */
const DEFAULT_TRIGGERS: readonly TriggerKind[] = ['manual', 'assigned']

function isTriggerKind(v: unknown): v is TriggerKind {
  return typeof v === 'string' && (TRIGGER_KINDS as readonly string[]).includes(v)
}

/** 최상위 triggers 가 목록이면 그 시퀀스, 아니면 null. */
function triggerSeq(doc: Document): YAMLSeq | null {
  if (!isMap(doc.contents)) return null
  const cur = doc.contents.get('triggers', true)
  return isSeq(cur) ? cur : null
}

/** 한 줄(flow) 맵 항목을 만든다 — 기존 start 항목과 같은 스타일. */
function triggerEntry(doc: Document, value: Record<string, string>): YAMLMap {
  const entry = doc.createNode(value) as YAMLMap
  entry.flow = true
  return entry
}

/**
 * 트리거 거르기·시작 라벨 스칼라를 글로 읽는다 — 서버(WorkflowModelBuilder.str)처럼 YAML 이 숫자·불리언으로 읽는 값(`label: 2026`)도 적힌 글 그대로
 * ("2026") 받는다. null·맵·목록이면 undefined.
 */
function scalarText(node: unknown): string | undefined {
  if (!isScalar(node) || node.value === null || node.value === undefined) return undefined
  if (typeof node.value === 'string') return node.value
  // 적힌 원문(source)이 있으면 그것 — 1.50 이 1.5 로 바뀌지 않게. 없으면(코드로 만든 값) 값의 글.
  return typeof node.source === 'string' ? node.source : String(node.value)
}

/** 트리거 항목(맵)에서 값을 읽는다 — 글이 아니거나 빈 값이면 undefined(숫자·불리언 스칼라는 적힌 글로). */
function triggerFrom(item: unknown, index: number): WorkflowTrigger | null {
  if (!isMap(item)) return null
  const on = scalarText(item.get('on', true))
  if (!isTriggerKind(on)) return null
  const t: WorkflowTrigger = { index, kind: on }
  for (const k of ALL_FILTER_KEYS) {
    const s = scalarText(item.get(k, true))
    if (s !== undefined && s !== '') t[k] = s
  }
  if (on === 'schedule') t.schedule = scheduleFrom(item.get('schedule', true))
  return t
}

/** 일정 설정 맵을 읽는다 — 맵이 아니면(없음 포함) 빈 설정. 글이 아닌 값은 건너뛴다(서버 검사가 알린다). */
function scheduleFrom(node: unknown): TriggerSchedule {
  const s: TriggerSchedule = { daysOfWeek: [], issueTemplate: {} }
  if (!isMap(node)) return s
  const frequency = scalarText(node.get('frequency', true))
  if (frequency !== undefined) s.frequency = frequency
  const time = scalarText(node.get('time', true))
  if (time !== undefined) s.time = time
  const days = node.get('daysOfWeek', true)
  if (isSeq(days)) s.daysOfWeek = days.items.map(scalarText).filter((d): d is string => d !== undefined)
  const overlap = scalarText(node.get('overlap', true))
  if (overlap !== undefined) s.overlap = overlap
  const tpl = node.get('issueTemplate', true)
  if (isMap(tpl)) {
    for (const k of ['title', 'type', 'parentIssueKey', 'assigneeUsername'] as const) {
      const v = scalarText(tpl.get(k, true))
      if (v !== undefined) s.issueTemplate[k] = v
    }
  }
  return s
}

/**
 * 최상위 `triggers` 를 읽는다. 키가 없으면 서버 기본대로 [manual, assigned] 이고 implicit true(YAML 에는 아직 안 적힘).
 * `triggers: []` 는 트리거 없음. 알 수 없는 `on` 항목은 건너뛰되 index 는 YAML 위치를 유지한다.
 */
export function readTriggers(yaml: string): { triggers: WorkflowTrigger[]; implicit: boolean } {
  const doc = parseDocument(yaml)
  const defaults = { triggers: DEFAULT_TRIGGERS.map((kind, index) => ({ index, kind })), implicit: true }
  if (doc.errors.length > 0 || !isMap(doc.contents)) return defaults
  // 키가 없거나 목록이 아니면(null 포함) 서버(WorkflowModelBuilder.triggers)와 같이 기본으로 읽는다
  const seq = triggerSeq(doc)
  if (!seq) return defaults
  const triggers: WorkflowTrigger[] = []
  seq.items.forEach((item, index) => {
    const t = triggerFrom(item, index)
    if (t) triggers.push(t)
  })
  return { triggers, implicit: false }
}

/**
 * 트리거 목록을 편집할 수 있게 돌려준다 — 목록이 없거나(키 없음·null·목록 아닌 값) 서버가 기본으로 읽는 상태면
 * 기본 둘을 먼저 적어 넣는다(조용히 사라지지 않게). 새 키는 start 바로 앞에 둔다(시작 조건 위에 트리거가 오는 것이 읽기 자연스럽다).
 */
function ensureTriggerSeq(doc: Document): YAMLSeq | null {
  if (!isMap(doc.contents)) return null
  const cur = doc.contents.get('triggers', true)
  if (isSeq(cur)) return cur
  const seq = doc.createNode([]) as YAMLSeq
  seq.flow = false
  for (const kind of DEFAULT_TRIGGERS) seq.add(triggerEntry(doc, { on: kind }))
  if (doc.contents.has('triggers')) {
    doc.set('triggers', seq)
  } else {
    const at = doc.contents.items.findIndex((p) => isScalar(p.key) && p.key.value === 'start')
    const pair = doc.createPair('triggers', seq)
    if (at >= 0) doc.contents.items.splice(at, 0, pair)
    else doc.contents.items.push(pair)
  }
  return seq
}

/** 트리거를 끝에 더한다 — implicit 이면 기본 둘 뒤에 붙는다. */
export function addTrigger(yaml: string, kind: TriggerKind): string {
  return editDoc(yaml, (doc) => {
    const seq = ensureTriggerSeq(doc)
    if (!seq) return false
    seq.add(triggerEntry(doc, { on: kind }))
  })
}

/**
 * index 번째 트리거를 고친다 — 항목 안의 주석·모르는 키는 그대로.
 * kind 를 바꾸면 새 종류에 없는 거르기 키를 지운다. 거르기 값은 null 이면 키 삭제(= 「전체」).
 * implicit 이면 기본 둘을 먼저 적은 뒤 고친다.
 */
export function updateTrigger(
  yaml: string,
  index: number,
  patch: { kind?: TriggerKind; role?: string | null; type?: string | null; label?: string | null; status?: string | null },
): string {
  return editDoc(yaml, (doc) => {
    const seq = ensureTriggerSeq(doc)
    const item = seq?.items[index]
    if (!isMap(item)) return false
    if (patch.kind !== undefined) {
      item.set('on', patch.kind)
      for (const k of ALL_FILTER_KEYS) if (!TRIGGER_FILTER_KEYS[patch.kind].includes(k)) item.delete(k)
      // 일정으로 바꾸면 기본 일정을 적고(설정 없는 일정은 서버 검사 오류), 다른 종류로 바꾸면 일정 설정을 지운다(SCHEDULE_UNEXPECTED)
      if (patch.kind === 'schedule') {
        if (!isMap(item.get('schedule', true))) {
          // 중첩 맵이 한 줄(`{ on: schedule, schedule: { … } }`)에 몰리지 않게 항목을 새 블록 맵으로 갈아 끼운다 —
          // 원문 병합은 원래 흐름 항목의 자리를 흐름으로 다시 쓰므로 플래그만 바꿔서는 블록이 되지 않는다
          const block = blockMapNode(doc)
          for (const pair of item.items) block.items.push(pair)
          block.set('schedule', defaultSchedule(doc))
          seq!.items[index] = block
        }
      } else {
        item.delete('schedule')
      }
    }
    for (const k of ALL_FILTER_KEYS) {
      const v = patch[k]
      if (v === undefined) continue
      if (v === null || v === '') item.delete(k)
      else item.set(k, v)
    }
  })
}

/** index 번째 트리거를 지운다 — 마지막이어도 `triggers: []`(트리거 없음)로 남긴다. implicit 이면 기본 둘을 적은 뒤 지운다. */
export function removeTrigger(yaml: string, index: number): string {
  return editDoc(yaml, (doc) => {
    const seq = ensureTriggerSeq(doc)
    if (!seq || index < 0 || index >= seq.items.length) return false
    seq.items.splice(index, 1)
    // 비면 흐름 목록 `[]` 로 둔다(시작 단계 removeStartStep 과 같이 `triggers:` 아래 `[]` 로 써질 수 있다 — 뜻은 같다)
    if (seq.items.length === 0) seq.flow = true
  })
}

/** 아직 목록에 없는 첫 종류(manual→assigned→issueCreated→labelAdded→statusChanged), 모두 있으면 issueCreated. 일정은 고르지 않는다. */
export function nextTriggerKind(triggers: readonly WorkflowTrigger[]): TriggerKind {
  return AUTO_TRIGGER_KINDS.find((k) => !triggers.some((t) => t.kind === k)) ?? 'issueCreated'
}

/** 일정으로 바꿀 때 적는 기본 일정 — 매일 09:00, 날짜가 붙는 제목 틀. 유형은 프로젝트마다 달라 부르는 쪽이 채운다. */
const DEFAULT_SCHEDULE_TIME = '09:00'
const DEFAULT_SCHEDULE_TITLE = '정기 작업 (날짜)'

/**
 * 시각 스칼라 — 늘 작은따옴표로 적는다. 따옴표 없는 `10:30` 은 YAML 1.1 파서가 60진수 숫자(630)로 읽을 수 있어
 * 서버·다른 도구가 다르게 읽지 않게 글로 못박는다(계약 예도 `time: '08:05'`).
 */
function timeScalar(time: string): Scalar {
  const s = new Scalar(time)
  s.type = Scalar.QUOTE_SINGLE
  return s
}

function blockMapNode(doc: Document): YAMLMap {
  const m = doc.createNode({}) as YAMLMap
  m.flow = false
  return m
}

function defaultSchedule(doc: Document): YAMLMap {
  const m = blockMapNode(doc)
  m.set('frequency', 'daily')
  m.set('time', timeScalar(DEFAULT_SCHEDULE_TIME))
  const tpl = blockMapNode(doc)
  tpl.set('title', DEFAULT_SCHEDULE_TITLE)
  m.set('issueTemplate', tpl)
  return m
}

/** 일정 칸 고치기(WP-2185) — 선택 칸(상위 이슈·담당자)은 null·'' 이면 키를 지운다. */
export interface SchedulePatch {
  frequency?: ScheduleFrequency
  time?: string
  daysOfWeek?: readonly string[]
  /** 겹침 설정(WP-3364) — allow 면 키를 지운다 */
  overlap?: ScheduleOverlap
  title?: string
  type?: string
  parentIssueKey?: string | null
  assigneeUsername?: string | null
}

/** 요일을 월→일 차례로 맞추고 겹친 값을 뺀다(모르는 글자는 뒤에 그대로 둔다). */
function orderedDays(days: readonly string[]): string[] {
  const uniq = [...new Set(days)]
  const rank = (d: string) => {
    const i = (WEEKDAYS as readonly string[]).indexOf(d)
    return i < 0 ? WEEKDAYS.length : i
  }
  return uniq.sort((a, b) => rank(a) - rank(b))
}

/**
 * index 번째 일정 트리거의 설정을 고친다(WP-2185) — 키는 서버 계약 그대로(schedule.frequency·time·daysOfWeek·issueTemplate.*).
 * 일정이 아닌 줄·없는 줄이면 그대로 돌려준다. 매주로 바꿨는데 요일이 없으면 월요일을 채우고, 매일로 바꾸면 요일 목록을 지운다
 * (서버 검사: 매주는 요일 하나 이상, 매일은 요일 없음). 항목의 주석·모르는 키는 그대로 둔다.
 */
export function updateTriggerSchedule(yaml: string, index: number, patch: SchedulePatch): string {
  return editDoc(yaml, (doc) => {
    const item = triggerSeq(doc)?.items[index]
    if (!isMap(item) || scalarText(item.get('on', true)) !== 'schedule') return false
    const found: unknown = item.get('schedule', true)
    let s: YAMLMap
    if (isMap(found)) {
      s = found
    } else {
      item.flow = false
      s = blockMapNode(doc)
      item.set('schedule', s)
    }
    const setDays = (days: readonly string[]) => {
      const seq = doc.createNode(orderedDays(days)) as YAMLSeq
      seq.flow = true
      if (s.has('daysOfWeek')) {
        s.set('daysOfWeek', seq)
        return
      }
      // 새로 적을 때는 계약 예처럼 시각 바로 뒤에 둔다(주기·시각·요일·양식 차례로 읽히게)
      const at = s.items.findIndex((p) => isScalar(p.key) && p.key.value === 'time')
      const pair = doc.createPair('daysOfWeek', seq)
      if (at >= 0) s.items.splice(at + 1, 0, pair)
      else s.items.push(pair)
    }
    if (patch.frequency !== undefined) {
      s.set('frequency', patch.frequency)
      if (patch.frequency === 'daily') s.delete('daysOfWeek')
      else if (patch.daysOfWeek === undefined) {
        const cur: unknown = s.get('daysOfWeek', true)
        if (!isSeq(cur) || cur.items.length === 0) setDays(['MONDAY'])
      }
    }
    if (patch.daysOfWeek !== undefined) setDays(patch.daysOfWeek)
    // 겹침 설정(WP-3364) — 함께 시작은 기본이라 키를 지우고, 새로 적을 때는 만들 이슈 양식 바로 앞(없으면 끝)에 둔다
    if (patch.overlap === 'allow') s.delete('overlap')
    else if (patch.overlap !== undefined) {
      const at = s.items.findIndex((p) => isScalar(p.key) && p.key.value === 'issueTemplate')
      if (s.has('overlap') || at < 0) s.set('overlap', patch.overlap)
      else s.items.splice(at, 0, doc.createPair('overlap', patch.overlap))
    }
    if (patch.time !== undefined) s.set('time', timeScalar(patch.time))
    const tplKeys = ['title', 'type', 'parentIssueKey', 'assigneeUsername'] as const
    if (tplKeys.some((k) => patch[k] !== undefined)) {
      const foundTpl: unknown = s.get('issueTemplate', true)
      let t: YAMLMap
      if (isMap(foundTpl)) {
        t = foundTpl
      } else {
        t = blockMapNode(doc)
        s.set('issueTemplate', t)
      }
      // 제목·유형은 필수 키라 빈 값도 그대로 적는다(지우면 스키마 오류가 칸 밖에 뜬다 — 비운 칸은 서버 검사가 그 줄에 알린다)
      if (patch.title !== undefined) t.set('title', patch.title)
      if (patch.type !== undefined) t.set('type', patch.type)
      for (const k of ['parentIssueKey', 'assigneeUsername'] as const) {
        const v = patch[k]
        if (v === undefined) continue
        if (v === null || v.trim() === '') t.delete(k)
        else t.set(k, v.trim())
      }
    }
  })
}

/** 일정 요약 「매일 01:00」·「매주 월·금 08:05」 — 모르는 주기는 시각만, 시각이 없으면 주기만. */
function scheduleSummary(s: TriggerSchedule): string {
  const when = s.frequency === 'daily' ? '매일'
    : s.frequency === 'weekly' ? ['매주', s.daysOfWeek.map((d) => WEEKDAY_LABEL[d as Weekday] ?? d).join('·')].filter(Boolean).join(' ')
    : ''
  return [when, s.time ?? ''].filter(Boolean).join(' ')
}

const TRIGGER_KIND_LABEL: Record<TriggerKind, string> = {
  manual: '수동 시작',
  assigned: '담당 지정',
  issueCreated: '이슈 생성',
  labelAdded: '라벨 추가',
  statusChanged: '상태 변경',
  schedule: '일정',
}

/** 접힌 줄 문구 「종류 · 값」 — 거르기 값이 없으면 종류만. roleName 으로 역할 키를 이름으로 바꿔 보인다. */
export function triggerSummary(t: WorkflowTrigger, roleName?: (key: string) => string): string {
  const parts: string[] = [TRIGGER_KIND_LABEL[t.kind]]
  if (t.kind === 'assigned' && t.role) parts.push(roleName?.(t.role) ?? t.role)
  if (t.kind === 'issueCreated') parts.push(...[t.type, t.label].filter((x): x is string => !!x))
  if (t.kind === 'labelAdded' && t.label) parts.push(t.label)
  if (t.kind === 'statusChanged' && t.status) parts.push(t.status)
  if (t.kind === 'schedule' && t.schedule) {
    const when = scheduleSummary(t.schedule)
    if (when) parts.push(when)
  }
  return parts.join(' · ')
}

/**
 * decision 노드에 default(「그 밖이면」) 도착지를 정한다(덮어쓴다 — 선 끌기에서 이미 정한 값이 있는지는 connectFromFlow 가 먼저 본다).
 * 분기 서랍의 「그 밖이면 → [노드]」도 이걸로 고친다(WP-2181).
 */
export function setDecisionDefaultTo(yaml: string, key: string, to: string): string {
  return editDoc(yaml, (doc) => {
    if (!doc.hasIn(['nodes', key])) return false
    const node = mapAt(doc, ['nodes', key])
    // 이미 있는 default 의 판정·거절은 부르는 쪽(connectFromFlow)이 읽은 그래프(default 선·hasDefault)로 한다 — 같은 판정을 두 곳에 두지 않는다
    if (!node) return false
    node.set('default', to)
  })
}

/** 분기 조건의 비교 키(WP-2181) — 정의는 문장·라벨과 함께 @/lib/branchConditionText 에 있다. */
export type { CompareKey }

/** 비교 키 전부 — 읽을 때 이 순서로 처음 찾은 키를 그 조건의 비교로 본다. */
const COMPARE_KEYS: readonly CompareKey[] = ['equals', 'contains', 'gte', 'lte', 'gt', 'lt', 'empty']

/**
 * 분기 조건 한 줄의 내용(순번 제외) — kind 로 가른다.
 * context: `when.context` 가 있는 항목(context 는 `<노드키>.<출력키>`, op 는 찾은 비교 키 — 없으면 비교를 아직 안 적은 것),
 * other: 그 밖(예: assigneeRole — 지우지도 바꾸지도 않는다). to 는 도착 노드 키(없으면 빈 문자열).
 */
export type BranchConditionBody =
  | { kind: 'context'; context: string; op?: CompareKey; value?: string | number | boolean; to: string }
  | { kind: 'other'; to: string }

/** 분기 조건 한 줄 — decision 노드 `conditions` 의 index 번째 항목. */
export type BranchCondition = BranchConditionBody & { index: number }

/** context 조건 줄만 — 서랍의 문장 칸이 받는다. */
export type ContextBranchCondition = Extract<BranchConditionBody, { kind: 'context' }> & { index: number }

/** 평범한 객체로 읽은 조건 항목 하나를 BranchConditionBody 로 — 간선 라벨과 서랍이 같은 판정을 쓴다. */
function conditionOf(c: Json): BranchConditionBody | null {
  if (!isPlain(c)) return null
  const to = str(c.to) ?? ''
  const when = isPlain(c.when) ? c.when : undefined
  const context = when ? str(when.context) : undefined
  if (context === undefined) return { to, kind: 'other' }
  const op = COMPARE_KEYS.find((k) => k in when!)
  const v: unknown = op ? when![op] : undefined
  const value = typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? v : undefined
  return { context, ...(op ? { op } : {}), ...(value !== undefined ? { value } : {}), to, kind: 'context' }
}

/** decision 노드의 conditions 가 목록이면 그 시퀀스, 아니면 null. */
function conditionSeq(doc: Document, nodeKey: string): YAMLSeq | null {
  const cur = doc.getIn(['nodes', nodeKey, 'conditions'], true)
  return isSeq(cur) ? cur : null
}

/**
 * 분기 노드의 조건 목록을 읽는다 — 파싱 오류·없는 노드·목록 아님 → [].
 * 서버(WorkflowRouting)는 적힌 순서대로 보고 처음 맞는 조건의 to 로 가며, 아무것도 맞지 않으면 default(그 밖이면)로 간다.
 */
export function readDecisionConditions(yaml: string, nodeKey: string): BranchCondition[] {
  const doc = parseDocument(yaml)
  if (doc.errors.length > 0) return []
  const seq = conditionSeq(doc, nodeKey)
  if (!seq) return []
  return seq.items.map((item, index) => ({ index, ...(conditionOf(isMap(item) ? item.toJSON() : null) ?? { to: '', kind: 'other' as const }) }))
}

/** 비교 키에 쓸 값 — 불리언 비교(empty)는 늘 불리언(주지 않으면 true = 비어 있으면/없으면), 그 밖은 값이 없으면 빈 글. */
function compareValue(op: CompareKey, value: string | number | boolean | null | undefined): string | number | boolean {
  if (COMPARE_VALUE_KIND[op] === 'boolean') return typeof value === 'boolean' ? value : true
  return value ?? ''
}

/**
 * 비교를 바꿀 때 옛 값을 새 비교로 옮겨도 되는지 — 수 비교(이상·이하·초과·미만)는 수만, 들어 있으면은 글만, 비어 있으면은 불리언만.
 * 맞지 않는 값을 옮기면(예: 같으면 「큼」 → 이상 「큼」) 뜻 없는 조건이 남아 검사기 오류가 되므로 기본값으로 비운다. 같으면은 무엇이든 받는다.
 */
function fitsCompare(op: CompareKey, value: string | number | boolean): boolean {
  const kind = COMPARE_VALUE_KIND[op]
  return kind === 'any' || typeof value === kind
}

/**
 * 분기 조건을 목록 끝(= 화면의 「그 밖이면」 바로 위)에 더한다 — 한 줄 흐름 맵 `{ when: { context, <op>: value }, to }`.
 * conditions 칸이 없거나 비었으면 블록 목록으로 새로 만들고, default 가 있으면 그 앞에 둔다(읽는 순서 = 평가 순서).
 * 없는 노드·목록이 아닌 conditions 는 그대로 둔다.
 */
export function addDecisionCondition(
  yaml: string,
  nodeKey: string,
  c: { context: string; op: CompareKey; value?: string | number | boolean; to: string },
): string {
  return editDoc(yaml, (doc) => {
    const node = doc.getIn(['nodes', nodeKey], true)
    if (!isMap(node)) return false
    const entry = doc.createNode({ when: { context: c.context, [c.op]: compareValue(c.op, c.value) }, to: c.to }) as YAMLMap
    entry.flow = true
    const cur = node.get('conditions', true)
    if (isSeq(cur) && cur.items.length > 0) {
      cur.add(entry)
      return
    }
    // 목록이 아닌 값은 사람이 쓴 것이라 덮지 않는다(없음·null·빈 목록만 새로 만든다)
    if (cur != null && !isSeq(cur) && !(isScalar(cur) && cur.value == null)) return false
    const seq = doc.createNode([]) as YAMLSeq
    seq.flow = false
    seq.add(entry)
    const pairs = node.items as Pair[]
    const at = pairs.findIndex((p) => pairKey(p) === 'conditions')
    if (at >= 0) pairs[at].value = seq
    else {
      const def = pairs.findIndex((p) => pairKey(p) === 'default')
      const pair = doc.createPair('conditions', seq)
      if (def >= 0) pairs.splice(def, 0, pair)
      else pairs.push(pair)
    }
  })
}

/**
 * 분기 조건의 index 번째 항목을 고친다 — 항목 안의 나머지 키·주석은 그대로.
 * - op 를 바꾸면 이전 비교 키를 지우고 새 키로 쓴다(값을 주지 않으면 있던 값이 새 비교 형에 맞을 때만 옮긴다 — fitsCompare). empty 는 늘 불리언.
 * - value 가 null 이면 비교 키의 값을 빈 글로 비운다(empty 면 true).
 * - context·op·value 는 context 조건(kind context)에만 쓴다 — other 항목은 to 만 바꾼다(조건을 새로 만들어 뜻을 바꾸지 않는다).
 */
export function updateDecisionCondition(
  yaml: string,
  nodeKey: string,
  index: number,
  patch: { context?: string; op?: CompareKey; value?: string | number | boolean | null; to?: string },
): string {
  return editDoc(yaml, (doc) => {
    const item = conditionSeq(doc, nodeKey)?.items[index]
    if (!isMap(item)) return false
    if (patch.to !== undefined) item.set('to', patch.to)
    const when = item.get('when', true)
    const touchesWhen = patch.context !== undefined || patch.op !== undefined || patch.value !== undefined
    if (!touchesWhen) return
    if (!isMap(when) || typeof when.get('context') !== 'string') return patch.to !== undefined ? undefined : false
    if (patch.context !== undefined) when.set('context', patch.context)
    const oldOp = COMPARE_KEYS.find((k) => when.has(k))
    const op = patch.op ?? oldOp
    if (!op || (patch.op === undefined && patch.value === undefined)) return
    const oldValue = oldOp ? when.get(oldOp) : undefined
    const kept = (typeof oldValue === 'string' || typeof oldValue === 'number' || typeof oldValue === 'boolean') && fitsCompare(op, oldValue) ? oldValue : undefined
    const value = compareValue(op, patch.value === undefined ? kept : patch.value)
    if (oldOp === op) {
      when.set(op, value)
      return
    }
    // 비교가 바뀌면 이전 키 자리에 새 키를 둔다(줄 안 순서 유지) — 이전 키가 없으면 끝에 붙인다
    for (const k of COMPARE_KEYS) if (k !== oldOp) when.delete(k)
    const pairs = when.items as Pair[]
    const at = oldOp ? pairs.findIndex((p) => pairKey(p) === oldOp) : -1
    const pair = doc.createPair(op, value)
    if (at >= 0) pairs[at] = pair
    else pairs.push(pair)
  })
}

/** 분기 조건의 index 번째 항목을 지운다. 마지막 항목이면 conditions 칸째 지운다(빈 목록은 조건이 없는 것과 같다 — 분기는 default 로만 간다). */
export function removeDecisionCondition(yaml: string, nodeKey: string, index: number): string {
  return removeSeqItem(yaml, (doc) => conditionSeq(doc, nodeKey), index, (doc, seq) => {
    if (seq.items.length === 0) doc.deleteIn(['nodes', nodeKey, 'conditions'])
  })
}

/** 분기 조건의 index 번째 항목을 dir(-1 위·1 아래) 칸 옮긴다 — 범위 밖이면 그대로. 평가 순서가 바뀐다. */
export function moveDecisionCondition(yaml: string, nodeKey: string, index: number, dir: -1 | 1): string {
  return moveSeqItem(yaml, (doc) => conditionSeq(doc, nodeKey), index, dir)
}

/** 드래그가 끝난 여러 노드의 자리를 한 번에 정수 좌표로 layout 에 쓴다. */
export function moveManyFromDrag(yaml: string, nodes: { id: string; position: { x: number; y: number } }[]): string {
  return editDoc(yaml, (doc) => {
    const layout = mapAt(doc, ['layout'])
    if (!layout) return false
    for (const n of nodes) layout.set(n.id, flowMap(doc, { x: Math.round(n.position.x), y: Math.round(n.position.y) }))
  })
}

/**
 * 그래프 편집기가 그릴 좌표와 배치 결과 — 저장된 layout 이 있는 실제 노드는 그 자리를, 없는 노드와 가상 노드는 새 배치 자리를 쓴다(질문 경로를 펼친 보기는 모두 새 배치 자리).
 * 문서는 바꾸지 않는다. view·layout 은 간선 그리기가 같은 배치를 쓰도록 함께 돌려준다.
 */
export function placeNodes(
  graph: WorkflowGraph,
  opts: { showAsk?: boolean } = {},
): { positions: Map<string, { x: number; y: number }>; layout: GraphLayoutResult; view: VisibleGraph } {
  const view = visibleGraph(graph, { showAsk: opts.showAsk ?? false })
  const layout = computeGraphLayout(view)
  const positions = new Map<string, { x: number; y: number }>()
  for (const n of view.nodes) {
    // 질문 경로를 펼친 보기는 보기 전용 배치다 — 저장 좌표는 접힘 배치 기준이라 펼친 질문 노드와 겹치므로 모든 노드에 펼침 배치 자리를 쓴다
    const saved = n.virtual || opts.showAsk ? undefined : n.position
    positions.set(n.key, saved ?? layout.positions.get(n.key) ?? { x: 0, y: 0 })
  }
  return { positions, layout, view }
}

/** 되돌림 횟수 입력 → 패치 값. 빈칸은 지우기(null), 1 이상 정수만 받고 그 밖은 무시(undefined). */
export function parseMaxVisits(input: string): number | null | undefined {
  if (input.trim() === '') return null
  if (!/^\d+$/.test(input.trim())) return undefined
  const n = Number(input.trim())
  return n >= 1 ? n : undefined
}

// ── 역할(roles) 편집 (WP-2180) ──

/** 서랍의 역할 편집용 한 줄 — 이름이 없으면 key 를 이름으로 쓰고, 구성원은 문자열만 걸러 읽는다. */
export interface RoleEntry {
  key: string
  name: string
  members: string[]
}

/**
 * 역할 하나를 쓰는 곳 — nodes 는 `role` 로 쓰는 노드의 표시 이름(없으면 key), other 는 시작 단계·분기 조건·assignTo·ask.role 등
 * 그 밖의 참조 수. ask 는 other 중 질문 역할(`ask.role`)로 쓴 수다 — 삭제 막힘 안내가 실제 쓰임을 말하게 가른다(WP-2180 리뷰 후속).
 * 질문 역할로 쓰지 않으면 칸이 없다.
 */
export interface RoleUsage {
  nodes: string[]
  other: number
  ask?: number
}

/** 새로 만드는 역할의 기본 이름. */
const NEW_ROLE_NAME = '새 역할'

/** roles 맵을 문서 순서대로 읽는다 — 파싱 오류·roles 없음·맵이 아님이면 빈 목록. */
export function readRoles(yaml: string): RoleEntry[] {
  const root = readRootCached(yaml)
  if (!root) return []
  const roles = root.roles
  if (!isPlain(roles)) return []
  return Object.entries(roles).map(([key, r]) => {
    const name = isPlain(r) ? str(r.name) : undefined
    const members = isPlain(r) && Array.isArray(r.members) ? r.members.filter((m): m is string => typeof m === 'string') : []
    return { key, name: hasName(name) ? name : key, members }
  })
}

/**
 * 모든 역할 key 의 사용처를 한 번에 센다 — 지우기 전에 막을지 판단하는 근거다. YAML 을 한 번만 파싱한다.
 * 노드 `role`(+ask 줄임의 role)은 노드 이름으로, 시작 단계·분기 조건의 `when.assigneeRole`,
 * outcome·onError 의 `assignTo`(문자열)는 other 개수로 센다. 쓰이지 않는 역할은 맵에 없다. 파싱 오류면 빈 맵.
 */
export function roleUsages(yaml: string): Map<string, RoleUsage> {
  const usages = new Map<string, RoleUsage>()
  const root = readRootCached(yaml)
  if (!root) return usages
  // key 가 문자열일 때만 그 역할의 집계를 만들어 돌려준다
  const of = (key: unknown): RoleUsage | null => {
    if (typeof key !== 'string') return null
    let usage = usages.get(key)
    if (!usage) {
      usage = { nodes: [], other: 0 }
      usages.set(key, usage)
    }
    return usage
  }
  const countOther = (key: unknown) => {
    const usage = of(key)
    if (usage) usage.other++
  }
  if (Array.isArray(root.start)) {
    for (const c of root.start) if (isPlain(c) && isPlain(c.when)) countOther(str(c.when.assigneeRole))
  }
  if (!isPlain(root.nodes)) return usages
  for (const [nk, n] of Object.entries(root.nodes as Record<string, Json>)) {
    if (!isPlain(n)) continue
    of(str(n.role))?.nodes.push(hasName(str(n.name)) ? (str(n.name) as string) : nk)
    if (isPlain(n.ask)) {
      const askRole = str(n.ask.role)
      countOther(askRole)
      // other 에 더한 것 중 질문 역할 몫을 따로 센다
      const usage = typeof askRole === 'string' ? usages.get(askRole) : undefined
      if (usage) usage.ask = (usage.ask ?? 0) + 1
    }
    if (Array.isArray(n.conditions)) {
      for (const c of n.conditions) if (isPlain(c) && isPlain(c.when)) countOther(str(c.when.assigneeRole))
    }
    if (isPlain(n.outcomes)) {
      for (const o of Object.values(n.outcomes as Record<string, Json>)) if (isPlain(o)) countOther(str(o.assignTo))
    }
    if (isPlain(n.onError)) countOther(str(n.onError.assignTo))
  }
  return usages
}

/** 역할 key 하나의 사용처 — roleUsages 에서 꺼낸다. 쓰는 곳이 없으면 빈 사용. */
export function roleUsage(yaml: string, key: string): RoleUsage {
  return roleUsages(yaml).get(key) ?? { nodes: [], other: 0 }
}

/** 새 역할을 끝에 더한다 — key 는 `role_N`(비어 있는 첫 번호), 값은 `{ name: 새 역할 }`(members 는 만들지 않는다 — 담당은 지정표가 맡는다). roles 가 없으면 만든다. */
export function addRole(yaml: string): { yaml: string; key: string } {
  let key = ''
  const out = applyEdit(yaml, (doc) => {
    const roles = mapAt(doc, ['roles'])
    if (!roles) return false
    let n = 1
    while (roles.has(`role_${n}`)) n++
    key = `role_${n}`
    const entry = doc.createNode({ name: NEW_ROLE_NAME }) as YAMLMap
    entry.flow = true
    roles.set(key, entry)
  })
  return out === null ? { yaml, key: '' } : { yaml: out, key }
}

/**
 * 역할의 이름·구성원을 고친다 — patch 에 준 칸만 바꾸고 나머지·주석·서식은 그대로 둔다.
 * 역할이 없거나 맵이 아니면 입력 그대로. 구성원은 흐름 목록 `[a, b]` 로 쓴다.
 */
export function updateRole(yaml: string, key: string, patch: { name?: string; members?: string[] }): string {
  return editDoc(yaml, (doc) => {
    const role = doc.getIn(['roles', key], true)
    if (!isMap(role)) return false
    if (patch.name !== undefined) role.set('name', patch.name)
    if (patch.members !== undefined) {
      const seq = doc.createNode(patch.members) as YAMLSeq
      seq.flow = true
      role.set('members', seq)
    }
  })
}

/** 역할을 roles 에서 지운다(쓰는 곳 검사는 호출자 몫 — roleUsage). `roles` 는 스키마 필수 칸이라 마지막 역할을 지워도 칸은 남긴다. */
export function removeRole(yaml: string, key: string): string {
  return editDoc(yaml, (doc) => {
    if (!isMap(doc.getIn(['roles'], true)) || !doc.hasIn(['roles', key])) return false
    doc.deleteIn(['roles', key])
  })
}

/**
 * 역할의 `members` 칸을 지운다(WP-2231) — 「지정으로 옮기기」 뒤 YAML 에서 구성원 이름을 걷어 낼 때 쓴다.
 * keys 를 주면 그 역할만, 없으면 모든 역할. 다른 칸·주석은 그대로 두고, 고칠 것이 없으면 입력 그대로.
 */
export function removeRoleMembers(yaml: string, keys?: string[]): string {
  return editDoc(yaml, (doc) => {
    const roles = doc.getIn(['roles'], true)
    if (!isMap(roles)) return false
    for (const p of roles.items as Pair[]) {
      const k = pairKey(p)
      if (keys && !keys.includes(k)) continue
      if (isMap(p.value)) p.value.delete('members')
    }
  })
}
