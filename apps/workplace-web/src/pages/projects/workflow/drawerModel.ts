/**
 * 노드·워크플로우 서랍의 순수 모델(WP-2091) — 화면 상태 타입과 지시문 미리 보기, 검사 결과를 노드·탭에 잇는 판정.
 * React 를 모르는 함수만 두어 vitest 로 바로 지킨다.
 */
import { toast } from 'sonner'
import { type Document, isMap, isScalar, isSeq, LineCounter, parseDocument } from 'yaml'

import type { WorkflowProblem } from '@/lib/workflows'

import { questionNodeKeys } from './graphLayout'
import { addAskPath, canConnectAskOutcome, connectAskOutcome, type GraphNode, type NodeDetail, type NodePatch, type WorkflowGraph } from './graphYaml'
import { NODE_FIELDS } from './nodeFields'

export type NodeDrawerTab = 'settings' | 'flow' | 'runs'
/**
 * 그래프 편집기에 내려 주는 검사 결과 묶음(WP-2091) — 탭 머리 배지와 같은 값(목록·검사 중·지난 결과·실패·다시 확인)을
 * 워크플로우 서랍의 「문제」 절과 노드 배지가 함께 쓴다(WP-2180).
 */
export interface GraphProblems {
  problems: WorkflowProblem[]
  checking: boolean
  failed: boolean
  stale: boolean
  onRetry: () => void
  /** 초안을 고칠 수 없는 때(저장 중·로그아웃·충돌) — 목록의 편집 빠른 조치를 끈다. 헤더 배지와 같은 판정을 쓰게 부모가 준다 */
  readOnly?: boolean
}

/**
 * 노드 서랍의 탭 하나(설정·결과·경로)가 받는 공통 props(WP-2091) — NodeDrawer 가 같은 묶음을 두 탭에 펼쳐 준다.
 */
export interface NodeTabProps {
  yaml: string
  graph: WorkflowGraph
  nodeKey: string
  detail: NodeDetail
  readOnly: boolean
  onChange: (yaml: string) => void
  /** updateNode 로 이 노드를 고쳐 올린다 */
  patch: (p: NodePatch) => void
}

/** 노드의 화면 이름 — 이름이 없으면 키(노드 키는 캔버스에도 그렇게 보인다). 결과·시작 단계 줄의 도착 노드 이름에 쓴다 */
export const nodeLabel = (node: GraphNode | undefined, key: string) => node?.name ?? key

/**
 * 편집 결과를 올리거나, 바뀐 것이 없으면(편집 함수가 거절해 YAML 이 그대로) 이유를 토스트로 알린다(WP-2179 리뷰).
 * 아무 반응 없이 지나가면 눌린 줄 모르므로 서랍의 고치기 단추들(⋯ 출력 추가·출력 「+ 추가」·질문 경로)이 함께 쓴다.
 * 올렸으면 true — 호출자는 거절 때 펼칠 줄·탭 바꾸기 같은 뒷일을 건너뛴다.
 */
export function applyOrRefuse(yaml: string, next: string, refusal: string, onChange: (yaml: string) => void): boolean {
  if (next === yaml) {
    toast.info(refusal)
    return false
  }
  onChange(next)
  return true
}

/** 질문 경로 경고 아래 고치기 단추 — 이름과 고친 YAML 을 만드는 함수 */
export interface AskFix {
  label: string
  run: (yaml: string) => string
}

/**
 * 노드 서랍 흐름 탭의 질문 경로 고치기 단추(WP-2179 리뷰) — 결과 절 머리 아래 문제(줄 키 없는 것)에서 처음 고칠 수 있는 것을 고른다.
 * - ASK_PATH_MISSING: 그 노드에 질문 노드(human_task)·ask 결과·returnTo 를 새로 만든다(검사 결과 목록 「질문 경로 추가」와 같은 addAskPath).
 * - RETURN_TO_WITHOUT_ASK: 이 사람 노드가 돌아갈 노드(returnTo)에 이 노드로 오는 ask 가 없다는 뜻이라, 새 질문 노드를 만들지 않고
 *   돌아갈 노드의 ask 를 이 노드로 잇는다(connectAskOutcome). 바뀌는 곳이 다른 노드라 안전한 경우에만 내고 이름에 그 노드를 적는다 —
 *   문제가 이 서랍 노드의 것일 때만(숨은 질문 노드 문제가 질문을 낸 노드 서랍으로 옮겨 온 경우는 빼서 서랍 밖 노드를 몰래 고치지 않는다),
 *   그리고 편집 가드와 같은 술어(canConnectAskOutcome)가 허락할 때만.
 * 고칠 것이 없으면 null.
 */
export function askFixFor(problems: WorkflowProblem[], graph: WorkflowGraph, yaml: string, nodeKey: string): AskFix | null {
  for (const problem of problems) {
    const key = problem.nodeKey ?? nodeKey
    if (problem.code === 'ASK_PATH_MISSING') return { label: '질문 경로 추가', run: (y) => addAskPath(y, key) }
    if (problem.code === 'RETURN_TO_WITHOUT_ASK' && key === nodeKey) {
      const back = graph.edges.find((e) => e.kind === 'returnTo' && e.from === nodeKey)?.to
      if (!back || !canConnectAskOutcome(yaml, back, nodeKey)) continue
      const target = graph.nodes.find((n) => n.key === back)
      return { label: `「${nodeLabel(target, back)}」에서 여기로 질문 경로 잇기`, run: (y) => connectAskOutcome(y, back, nodeKey) }
    }
  }
  return null
}

/**
 * 이 노드의 결과 「다음」·「조치 필요 시」 도착 후보 — 자기 자신·가상(질문 경로 줄임) 노드는 YAML 에 없는 키라 뺀다.
 * 시작 노드도 뺀다 — 실행의 입구일 뿐 일을 받지 않아 보낼 곳이 아니다. 결과·경로 탭과 설정 탭이 같은 후보를 쓴다.
 */
export function moveTargets(graph: WorkflowGraph, nodeKey: string): GraphNode[] {
  return graph.nodes.filter((n) => !n.virtual && n.key !== nodeKey && n.type !== 'start')
}

/**
 * 노드 서랍을 열 때 펼칠 칸(WP-2179) — 검사 결과를 골라 열거나 ⋯ 「출력 추가」 뒤에 그 줄을 연다. problemField 의 결과와 같은 모양.
 */
export interface DrawerFocus {
  field: ProblemField
  outputKey?: string
  outcomeKey?: string
  startIndex?: number
  /** 시작 노드 「트리거」 절의 줄 순번(WP-2182) — 문제가 그 트리거 항목(triggers[i]) 안일 때만 */
  triggerIndex?: number
  /** 분기 노드 「조건」 절의 줄 순번(WP-2181) — 문제가 그 조건 항목(nodes.<k>.conditions[i]) 안일 때만 */
  conditionIndex?: number
  /**
   * 고를 때마다 커지는 번호 — 같은 문제를 다시 골라도 값이 달라 칸들이 「새로 골랐다」를 알고 접은 줄을 다시 펼친다(WP-2179 리뷰).
   * problemField 가 돌려주는 값에는 없고, 서랍을 여는 곳이 붙인다 — 검사 결과로 열기(openNode)는 그래프 편집기의 양수 번호,
   * ⋯ 「출력 추가」는 노드 서랍의 음수 번호라 둘이 겹치지 않는다.
   */
  nonce?: number
}

/** 서랍이 닫혀 있으면 null. 노드 서랍의 focus 는 열 때 한 번 쓰는 값이라 탭을 바꾸면 빠진다 */
export type DrawerState = { kind: 'node'; key: string; tab: NodeDrawerTab; focus?: DrawerFocus } | { kind: 'overview' } | null

/** 지시문 미리 보기 — 빈 줄을 빼고 앞 3줄. */
export function instructionPreview(text: string): string {
  return text
    .split('\n')
    .filter((l) => l.trim() !== '')
    .slice(0, 3)
    .join('\n')
}

/**
 * 검사 결과가 가리키는 노드를 서랍이 열 수 있는 노드로 바꾼다 — 숨은 질문 노드는 그 질문을 낸 노드로.
 * showAsk(질문 경로 펼침)면 화면에 보이는 질문 노드는 그대로 두고 가상 노드만 옮긴다.
 * null·그래프에 없는 키는 null.
 */
export function problemTargetNode(graph: WorkflowGraph, nodeKey: string | null, showAsk = false, code?: string, at?: { yaml: string; line: number }): string | null {
  return targetResolver(graph, showAsk, at?.yaml)(nodeKey, code, at?.line)
}

/**
 * problemTargetNode 의 본체 — 노드 맵·숨은 질문 노드 집합·「질문 받는 노드 → 질문 낸 노드」 맵을 한 번만 만들어 두고
 * 키마다 O(1) 로 푼다. 문제가 많을 때 단건 함수를 반복 호출하면 그래프를 문제 수만큼 다시 훑으므로(nodeProblemLevels) 나눴다.
 */
function targetResolver(graph: WorkflowGraph, showAsk: boolean, yaml?: string): (nodeKey: string | null, code?: string, line?: number) => string | null {
  const nodes = new Map(graph.nodes.map((n) => [n.key, n]))
  const questionKeys = showAsk ? null : questionNodeKeys(graph)
  // 같은 도착을 가리키는 ask 간선이 여럿이면 먼저 나온 것을 쓴다(기존 find 와 같다)
  const askerOf = new Map<string, string>()
  for (const e of graph.edges) if (e.kind === 'ask' && !askerOf.has(e.to)) askerOf.set(e.to, e.from)
  // nodeKey 가 없는 START_*(START_COUNT·START_CONDITIONS_EMPTY 등 최상위 start 문제)는 시작 노드의 서랍이 맡는다
  const startKey = graph.nodes.find((n) => n.type === 'start')?.key ?? null
  return (nodeKey, code, line) => {
    if (nodeKey === null && code?.startsWith('START_')) return startKey
    // 서버는 start 항목의 역할·도착 문제(REF_ROLE_UNKNOWN·REF_NODE_UNKNOWN)도 nodeKey 없이 낸다 — yaml 을 주면 줄이 start 안인지로 시작 노드에 잇는다
    if (nodeKey === null && yaml !== undefined && line !== undefined && ['start', 'triggers'].includes(areaOfLine(yaml, line)?.area ?? '')) return startKey
    const node = nodeKey === null ? undefined : nodes.get(nodeKey)
    if (nodeKey === null || !node) return null
    // 실제로 숨은 노드만 옮긴다 — 접힘이면 질문 노드 전부, 펼침이면 서랍으로 열 수 없는 가상(줄임) 질문 노드만
    const hidden = questionKeys === null ? node.virtual === true : questionKeys.has(nodeKey)
    return (hidden ? askerOf.get(nodeKey) : undefined) ?? nodeKey
  }
}

/** 서랍에서 문제 경고가 붙을 칸 — 머리(칸 없는 노드 단위)·담당·지시·출력 줄·결과 줄·조치 필요 시·반복 알림·시작 단계 줄·분기 조건 줄. */
export type ProblemField = 'header' | 'role' | 'instructions' | 'outputs' | 'outcomes' | 'onError' | 'maxVisits' | 'startSteps' | 'triggers' | 'conditions'

/** 담당 칸에서 고치는 코드 */
const ROLE_CODES: ReadonlySet<string> = new Set([
  'TASK_ROLE_MISSING', 'REF_ROLE_UNKNOWN', 'CAPABILITY_MISSING', 'CAPABILITY_UNKNOWN', 'ASSIGNEE_OUTSIDE_TARGET_ROLE',
  'ASSIGNMENT_MISSING', 'ASSIGNMENT_NO_ACTIVE',
])
/** 지시·안내 칸에서 고치는 코드(공유 글·context 참조) */
const INSTRUCTION_CODES: ReadonlySet<string> = new Set(['REF_SHARED_UNKNOWN'])
/** 결과 섹션 아래에 붙는 코드 — 결과 없음·막다른 길·자동 되돌기·질문 경로·결과 이름 없음(WP-2345) */
const OUTCOME_SECTION_CODES: ReadonlySet<string> = new Set([
  'TASK_OUTCOME_MISSING', 'NODE_DEAD_END', 'AUTO_LOOP', 'ASK_PATH_MISSING', 'RETURN_TO_WITHOUT_ASK',
  'OUTCOME_NAME_MISSING',
])
/**
 * 도착 노드(to) 검사 코드 — WorkflowValidator.checkEdges 가 모든 선(outcomes·conditions·onError·start)에 같은 코드로 낸다.
 * 문제에 경로가 없어 어느 선인지는 줄(line)의 YAML 위치로 가른다.
 */
const EDGE_TARGET_CODES: ReadonlySet<string> = new Set(['REF_NODE_UNKNOWN', 'START_INCOMING'])

/** YAML 줄이 놓인 칸 — 모르는 자리는 other. key 는 outcomes·outputs 의 항목 키, index 는 start·분기 conditions 목록 순번. */
type LineArea = { area: 'start' | 'conditions' | 'triggers'; index?: number } | { area: 'outcomes' | 'outputs'; key?: string } | { area: 'instructions' } | { area: 'onError' | 'default' | 'other' }

/** 마지막으로 줄 위치를 본 YAML 의 파싱 결과 — 문제마다 같은 YAML 을 다시 파싱하지 않게 한 칸만 기억한다(WP-2179 리뷰) */
let lastParsed: { yaml: string; doc: Document; lc: LineCounter; lineCount: number } | null = null

/**
 * 줄 위치 판정용 파싱 — 같은 YAML 이면 앞서 파싱한 문서를 다시 쓴다. 검사 문제 수십 개를 한 렌더에서 칸·노드로 나눌 때
 * (placeNodeProblems·nodeProblemLevels·서랍 문제 거르기) 문제마다 문서 전체를 파싱하던 것을 YAML 당 한 번으로 줄인다.
 * 문서 트리는 읽기만 하므로 함께 써도 안전하다.
 */
function parsedForLines(yaml: string): { doc: Document; lc: LineCounter; lineCount: number } {
  if (lastParsed?.yaml !== yaml) {
    const lc = new LineCounter()
    lastParsed = { yaml, doc: parseDocument(yaml, { lineCounter: lc }), lc, lineCount: yaml.split('\n').length }
  }
  return lastParsed
}

/**
 * 서버가 「지정된 사람이 없어 게시를 막는다」(ASSIGNMENT_MISSING)고 낸 역할 키들(WP-2572 리뷰 후속) — 서버는 그 문제를 roles.<키> 자리(줄·칸)에 단다.
 * 역할 절은 이 집합으로 「지정된 사람이 없습니다」를 오류 색으로 칠한다 — 어떤 쓰임이 게시를 막는지 화면이 따로 셈하지 않고 서버 판정을 따른다.
 * 흐름 표기(`roles: { dev: …, asker: … }`)는 한 줄에 역할이 여럿이라 줄만으로는 못 가른다 — 그 줄의 역할 키 중 문제 칸에서
 * 가장 가까운 앞쪽 키(칸이 키 시작과 같으면 그 키)를 고른다.
 */
export function assignmentMissingRoleKeys(problems: readonly WorkflowProblem[], yaml: string): Set<string> {
  const keys = new Set<string>()
  const missing = problems.filter((p) => p.code === 'ASSIGNMENT_MISSING')
  if (missing.length === 0) return keys
  const { doc, lc } = parsedForLines(yaml)
  const roles = doc.get('roles', true)
  if (!isMap(roles)) return keys
  // 역할 키마다 키가 시작하는 줄·칸(1부터)
  const at = roles.items.flatMap(({ key }) => (isScalar(key) && key.range ? [{ key: String(key.value), ...lc.linePos(key.range[0]) }] : []))
  for (const p of missing) {
    const onLine = at.filter((r) => r.line === p.line)
    const hit = onLine.filter((r) => r.col <= p.column).at(-1) ?? onLine[0]
    if (hit) keys.add(hit.key)
  }
  return keys
}

/**
 * 줄 번호가 YAML 의 어느 칸(start 항목·노드의 outcomes/outputs/onError)에 드는지 — 문서 트리에서 그 줄을 덮는 가장 깊은 경로로 본다.
 * 흐름 표기(`outcomes: { ok: { to: x } }`)도 같은 줄이라 잡힌다. 줄 번호가 문서 밖이면 undefined(호출자가 기본값을 정한다).
 */
function areaOfLine(yaml: string, line: number): LineArea | undefined {
  const { doc, lc, lineCount } = parsedForLines(yaml)
  if (line < 1 || line > lineCount) return undefined
  const lineOf = (offset: number) => lc.linePos(offset).line
  // [시작, 끝] 오프셋이 줄을 덮는지 — 끝은 배타라 한 글자 앞으로 본다
  const covers = (start: number, end: number) => line >= lineOf(start) && line <= lineOf(Math.max(start, end - 1))
  const walk = (node: unknown, path: (string | number)[]): (string | number)[] => {
    if (isMap(node)) {
      for (const pair of node.items) {
        const k = pair.key as { range?: [number, number, number]; value?: unknown } | null
        const v = pair.value as { range?: [number, number, number] } | null
        if (!k?.range) continue
        if (covers(k.range[0], v?.range ? v.range[1] : k.range[1])) return walk(v, [...path, String(k.value ?? '')])
      }
    } else if (isSeq(node)) {
      for (let i = 0; i < node.items.length; i += 1) {
        const r = (node.items[i] as { range?: [number, number, number] } | null)?.range
        if (r && covers(r[0], r[1])) return walk(node.items[i], [...path, i])
      }
    }
    return path
  }
  const path = walk(doc.contents, [])
  if (path[0] === 'start') return { area: 'start', index: typeof path[1] === 'number' ? path[1] : undefined }
  if (path[0] === 'triggers') return { area: 'triggers', index: typeof path[1] === 'number' ? path[1] : undefined }
  if (path[0] === 'nodes' && path.length >= 3) {
    const key = typeof path[3] === 'string' ? path[3] : undefined
    if (path[2] === 'outcomes') return { area: 'outcomes', key }
    if (path[2] === 'outputs') return { area: 'outputs', key }
    if (path[2] === 'onError') return { area: 'onError' }
    if (path[2] === 'instructions') return { area: 'instructions' }
    if (path[2] === 'conditions') return { area: 'conditions', index: typeof path[3] === 'number' ? path[3] : undefined }
    // 분기 노드의 그 밖이면(default) — 서랍 「그 밖이면」 줄이 고칠 수 있는 자리인지 가른다(decisionNeedsYaml)
    if (path[2] === 'default') return { area: 'default' }
  }
  return { area: 'other' }
}

/**
 * 검사 문제가 붙을 서랍 칸을 고른다(설계 「칸 아래 경고」 표) — 코드로 칸을 정하고, 도착 노드 코드(REF_NODE_UNKNOWN·START_INCOMING)와
 * 출력 줄 문제는 줄의 YAML 위치로 가른다. 표에 없는 코드는 머리(노드 단위 한 줄).
 * outcomeKey·outputKey·startIndex·conditionIndex 는 줄이 그 항목 안일 때만 채운다(펼칠 줄을 고르는 데 쓴다).
 * 분기 조건 항목(nodes.<k>.conditions[i]) 안의 문제(도착·역할·참조·비교 문제)는 그 조건 줄(conditions)로 간다(WP-2181).
 * yaml 을 안 주거나 줄이 문서 밖이면 도착 노드 코드는 더 흔한 쪽인 결과 줄로 본다.
 */
export function problemField(
  problem: Pick<WorkflowProblem, 'code' | 'line' | 'nodeKey'>,
  yaml?: string,
): DrawerFocus {
  const { code } = problem
  // 줄 위치는 그것을 읽는 코드에서만 처음 한 번 구한다 — 담당·지시·반복 알림 코드는 문서 트리를 훑지 않는다(WP-2179 리뷰)
  let area: LineArea | undefined
  let areaRead = false
  const lineArea = (): LineArea | undefined => {
    if (!areaRead) {
      areaRead = true
      area = yaml === undefined ? undefined : areaOfLine(yaml, problem.line)
    }
    return area
  }
  // 분기 조건 줄(nodes.<k>.conditions[i]) 안이면 그 조건 줄 칸 — 여러 코드가 같은 자리 판정을 쓴다
  const conditionAt = (where: LineArea | undefined): DrawerFocus | undefined =>
    where?.area === 'conditions' ? { field: 'conditions', conditionIndex: where.index } : undefined
  if (EDGE_TARGET_CODES.has(code)) {
    const where = lineArea()
    if (where === undefined) return { field: 'outcomes' }
    if (where.area === 'outcomes') return { field: 'outcomes', outcomeKey: where.key }
    if (where.area === 'onError') return { field: 'onError' }
    if (where.area === 'start') return { field: 'startSteps', startIndex: where.index }
    return conditionAt(where) ?? { field: 'header' }
  }
  // 트리거 문제(START_TRIGGER*·START_TRIGGERS_EMPTY, WP-2182)와 일정 트리거 문제(SCHEDULE_*, WP-2185)는 「트리거」 절로 — 줄이 triggers[i] 안이면 그 줄
  if (code.startsWith('START_TRIGGER') || code.startsWith('SCHEDULE_')) {
    const where = lineArea()
    return { field: 'triggers', triggerIndex: where?.area === 'triggers' ? where.index : undefined }
  }
  if (code.startsWith('START_')) {
    const where = lineArea()
    return { field: 'startSteps', startIndex: where?.area === 'start' ? where.index : undefined }
  }
  if (code === 'REF_ROLE_UNKNOWN') {
    const where = lineArea()
    if (where?.area === 'start') return { field: 'startSteps', startIndex: where.index }
    const inCondition = conditionAt(where)
    if (inCondition) return inCondition
  }
  if (ROLE_CODES.has(code)) return { field: 'role' }
  if (INSTRUCTION_CODES.has(code)) return { field: 'instructions' }
  // REF_CONTEXT_UNKNOWN 은 지시 안 참조면 지시 칸, decision 조건(conditions.when.context) 안이면 그 조건 줄, 그 밖은 머리
  if (code === 'REF_CONTEXT_UNKNOWN') {
    const where = lineArea()
    return conditionAt(where) ?? { field: where?.area === 'instructions' ? 'instructions' : 'header' }
  }
  if (OUTCOME_SECTION_CODES.has(code)) {
    const where = lineArea()
    return { field: 'outcomes', outcomeKey: where?.area === 'outcomes' ? where.key : undefined }
  }
  if (code === 'LOOP_WITHOUT_MAX_VISITS') return { field: 'maxVisits' }
  const where = lineArea()
  if (where?.area === 'outputs') return { field: 'outputs', outputKey: where.key }
  return conditionAt(where) ?? { field: 'header' }
}

/**
 * 서랍 칸을 실제로 고칠 컨트롤이 있는 탭으로 잇는다 — 흐름 칸(결과·조치 필요 시·반복 알림)이면 「흐름」, 아니면 「설정」.
 * 검사 결과에서 노드를 열 때 problemField 로 구한 칸에 그대로 쓴다.
 */
export function fieldTab(field: ProblemField): NodeDrawerTab {
  return field === 'outcomes' || field === 'onError' || field === 'maxVisits' ? 'flow' : 'settings'
}

/** 칸을 정한 문제 하나 — problemField 결과에 문제를 붙인 모양 */
export type PlacedProblem = DrawerFocus & { problem: WorkflowProblem }

/**
 * 노드 서랍의 검사 문제를 그릴 자리로 나눈다(WP-2179) — 서랍 머리 줄(header)과 칸별 목록(placed).
 * 그 칸이 화면에 없으면 문제가 사라지지 않게 머리로 올린다:
 * - 출력 문제: 출력 절은 agent_task 이고 출력이 하나 이상일 때만 보인다(없으면 ⋯ 「출력 추가」).
 * - 결과 문제: 줄 키가 YAML 결과와 맞으면 그 줄 안, 줄 키가 없는 절 단위 문제(결과 없음·막다른 길 등)는 결과 절 머리 아래(설계 「칸 아래 경고」 표).
 *   없는 결과 키를 가리키거나 결과 칸이 없는 종류면 머리.
 * - 조치 필요 시·반복 알림 문제: 그 종류에 그 칸(NODE_FIELDS)이 없으면 머리.
 * - 담당·지시 문제: 그 종류에 그 칸이 없으면 머리(칸이 없어 사라지지 않게).
 * - 시작 단계 문제: 시작 노드에만 그 절이 있어 다른 노드에 붙으면 머리.
 * - 분기 노드(WP-2181): 서랍이 「조건」 절 하나라 문제를 모두 그 절로 보낸다 — 조건 줄 안이면 그 줄(conditionIndex),
 *   그 밖(default·노드 단위 문제)은 절 아래(순번 없음). 분기 서랍에는 YAML 로 갈 단추가 없어 머리에 두면 고칠 길을 잃는다.
 *   조건 칸(conditions)은 분기에만 있어 다른 종류에 붙으면 머리.
 * NodeDrawer(머리)와 설정·흐름 탭(칸)이 이 한 판정을 함께 써서 문제가 두 번 보이거나 빠지지 않게 한다.
 */
export function placeNodeProblems(problems: WorkflowProblem[], yaml: string, detail: NodeDetail): { header: WorkflowProblem[]; placed: PlacedProblem[] } {
  const fields = NODE_FIELDS[detail.type] ?? new Set<string>()
  const showOutputs = detail.type === 'agent_task' && fields.has('outputs') && detail.outputs.length > 0
  const outcomeKeys = new Set(detail.outcomes.map((o) => o.key))
  const isDecision = detail.type === 'decision'
  const header: WorkflowProblem[] = []
  const placed: PlacedProblem[] = []
  for (const problem of problems) {
    // 분기 노드는 모든 문제를 「조건」 절로 — 조건 칸은 분기에만 있어 아래 conditions 판정 하나가 두 경우를 다 가른다
    const at: DrawerFocus = isDecision ? { ...problemField(problem, yaml), field: 'conditions' } : problemField(problem, yaml)
    const shown = at.field === 'outputs' ? showOutputs
      : at.field === 'outcomes' ? fields.has('outcomes') && (at.outcomeKey === undefined || outcomeKeys.has(at.outcomeKey))
        : at.field === 'onError' || at.field === 'maxVisits' ? fields.has(at.field)
          : at.field === 'startSteps' || at.field === 'triggers' ? detail.type === 'start'
            : at.field === 'conditions' ? isDecision
            // 담당(role)·지시(instructions) — 그 종류에 그 칸이 있을 때만. header 는 어느 종류의 칸도 아니라 늘 머리로 간다.
            : (fields as ReadonlySet<string>).has(at.field)
    if (shown) placed.push({ ...at, problem })
    else header.push(problem)
  }
  return { header, placed }
}

/**
 * 분기 서랍이 고칠 수 없는 문제가 있는지(WP-2181 리뷰) — 있으면 「조건」 절에 「YAML 에서 고치기」를 보인다(평소엔 없다).
 * 서랍이 고칠 수 있는 것: context 조건 줄(kind context) 안의 문제, 그 밖이면(default) 줄의 문제·default 없음.
 * 고칠 수 없는 것: 조건 아닌 줄(kind other — 예 assigneeRole 조건의 REF_ROLE_UNKNOWN), 조건 목록 밖 순번,
 * conditions·default 밖의 노드 단위 문제나 형태가 깨진 문제(예 conditions 가 목록이 아님).
 */
export function decisionNeedsYaml(
  problems: { problem: Pick<WorkflowProblem, 'code' | 'line'>; conditionIndex?: number }[],
  yaml: string,
  conditions: { index: number; kind: 'context' | 'other' }[],
): boolean {
  return problems.some(({ problem, conditionIndex }) => {
    if (conditionIndex !== undefined) {
      const row = conditions.find((c) => c.index === conditionIndex)
      return row === undefined || row.kind !== 'context'
    }
    if (problem.code === 'DECISION_DEFAULT_MISSING') return false
    return areaOfLine(yaml, problem.line)?.area !== 'default'
  })
}

/** 문제 목록의 가장 센 등급 — 없으면 undefined(펼침 줄 머리 아이콘) */
export function worstLevel(problems: Pick<WorkflowProblem, 'severity'>[]): 'ERROR' | 'WARNING' | undefined {
  if (problems.length === 0) return undefined
  return problems.some((p) => p.severity === 'ERROR') ? 'ERROR' : 'WARNING'
}

/** 두 키 묶음의 내용이 같은지 — 펼침 줄이 「문제 키가 바뀌었나」를 렌더마다 새로 만든 묶음끼리 비교할 때 쓴다 */
export function sameKeys<T>(a: ReadonlySet<T>, b: ReadonlySet<T>): boolean {
  if (a.size !== b.size) return false
  for (const k of a) if (!b.has(k)) return false
  return true
}

/** 이전 묶음에 없던 키 — 새로 문제가 생긴 줄. 이 줄을 펼쳐 접힌 줄에 문제가 숨지 않게 한다. */
export function addedKeys<T>(prev: ReadonlySet<T>, next: ReadonlySet<T>): T[] {
  return [...next].filter((k) => !prev.has(k))
}

/** 펼침 묶음에 key 를 넣거나(open) 뺀 새 묶음 */
export function toggleIn<T>(set: ReadonlySet<T>, key: T, open: boolean): Set<T> {
  const next = new Set(set)
  if (open) next.add(key)
  else next.delete(key)
  return next
}

/** 열린 줄 순번 묶음에서 index 를 지운 뒤 그보다 뒤의 순번을 한 칸씩 당긴다 — 지운 줄 아래 줄의 펼침이 제자리를 따라가게(시작 단계·분기 조건 줄) */
export function shiftAfterRemove(open: ReadonlySet<number>, index: number): Set<number> {
  const next = new Set<number>()
  for (const i of open) if (i < index) next.add(i)
    else if (i > index) next.add(i - 1)
  return next
}

/** 두 순번의 펼침 상태를 맞바꾼다 — 위로·아래로로 옮긴 줄의 펼침이 줄을 따라가게(시작 단계·분기 조건 줄) */
export function swapOpen(open: ReadonlySet<number>, a: number, b: number): Set<number> {
  const next = new Set(open)
  const aOpen = open.has(a)
  const bOpen = open.has(b)
  next.delete(a)
  next.delete(b)
  if (aOpen) next.add(b)
  if (bOpen) next.add(a)
  return next
}

// 새 결과의 기본 이름 「결과 N」 — 캔버스 선 긋기와 같은 규칙을 쓰려고 graphYaml 에 있다(WP-2345)
export { nextOutcomeName } from './graphYaml'

/** 머문 시간(ms)을 「1분 미만」·「N분」·「N시간」·「N일」로 쓴다 — 분·시간·일은 내림. */
export function formatStay(ms: number): string {
  const minutes = Math.floor(ms / 60_000)
  if (minutes < 1) return '1분 미만'
  if (minutes < 60) return `${minutes}분`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}시간`
  return `${Math.floor(hours / 24)}일`
}

/**
 * 검사 문제를 그것이 붙을 노드 키별로 모은다(WP-2179) — problemTargetNode 와 같은 판정이지만 판정기(노드 맵·질문 노드 맵)를 한 번만 만들어
 * 문제마다 그래프를 다시 훑지 않는다. 숨은 질문 노드의 문제는 질문을 낸 노드로 모으고, 노드를 못 찾는 문제는 담지 않는다.
 * 노드 배지(levelsByNode)와 노드 서랍의 문제 목록이 이 한 번의 판정을 함께 쓴다.
 */
export function problemsByNode(graph: WorkflowGraph, problems: WorkflowProblem[], showAsk = false, yaml?: string): Map<string, WorkflowProblem[]> {
  const byNode = new Map<string, WorkflowProblem[]>()
  const resolve = targetResolver(graph, showAsk, yaml)
  for (const p of problems) {
    const key = resolve(p.nodeKey, p.code, p.line)
    if (key === null) continue
    const list = byNode.get(key)
    if (list) list.push(p)
    else byNode.set(key, [p])
  }
  return byNode
}

/** 노드 키별 가장 센 검사 등급(ERROR > WARNING) — problemsByNode 결과에서 구한다. */
export function levelsByNode(byNode: ReadonlyMap<string, WorkflowProblem[]>): Map<string, 'ERROR' | 'WARNING'> {
  const levels = new Map<string, 'ERROR' | 'WARNING'>()
  for (const [key, list] of byNode) levels.set(key, worstLevel(list)!)
  return levels
}

/** 노드 키별 가장 센 검사 등급(ERROR > WARNING). 노드를 못 찾는 문제는 담지 않는다. */
export function nodeProblemLevels(graph: WorkflowGraph, problems: WorkflowProblem[], showAsk = false, yaml?: string): Map<string, 'ERROR' | 'WARNING'> {
  return levelsByNode(problemsByNode(graph, problems, showAsk, yaml))
}

/** 노드 서랍에 보일 그 노드의 검사 문제(WP-2179) — problemsByNode 에서 그 노드 몫. */
export function problemsForNode(graph: WorkflowGraph, problems: WorkflowProblem[], nodeKey: string, showAsk = false, yaml?: string): WorkflowProblem[] {
  return problemsByNode(graph, problems, showAsk, yaml).get(nodeKey) ?? []
}

/**
 * 이 결과가 질문 결과인지(WP-3073 리뷰 후속) — 도착 노드의 returnTo 가 이 노드면 질문이다. 서버 OutputRules.isQuestion 과 같은 기준이다.
 * 질문 결과는 정의의 requireComment 와 상관없이 서버가 늘 의견을 요구하므로, 편집기는 「의견 필수」를 끌 수 없게 보인다.
 */
export function isQuestionOutcome(graph: WorkflowGraph, nodeKey: string, to: string | undefined): boolean {
  if (!to) return false
  return graph.edges.some((e) => e.kind === 'returnTo' && e.from === to && e.to === nodeKey)
}

/** key 에서 나가는 ask 간선의 도착 노드 — 없으면 null. */
export function askTarget(graph: WorkflowGraph, key: string): GraphNode | null {
  const edge = graph.edges.find((e) => e.kind === 'ask' && e.from === key)
  return (edge && graph.nodes.find((n) => n.key === edge.to)) || null
}
