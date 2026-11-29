/**
 * 분기 노드 조건(WP-2181)의 화면 모델 — 조건 첫 칸 후보(조상 노드 출력).
 * 비교 목록·문장·간선 라벨은 게시 모델 그래프도 쓰므로 @/lib/branchConditionText 에 두고 여기서 다시 내보낸다.
 * YAML 을 읽고 쓰는 일은 graphYaml 이 하고, 여기는 문서를 건드리지 않는 순수 계산만 둔다.
 */
import type { WorkflowGraph } from './graphYaml'

export {
  type CompareKey, type CompareOption, compareOptions, conditionSentence, type ConditionText, edgeLabel,
} from '@/lib/branchConditionText'

/** 조건 첫 칸 후보 하나 — context 는 YAML 에 쓰는 `<노드키>.<출력키>`. */
export interface AncestorOutput {
  context: string
  nodeKey: string
  nodeName: string
  outputKey: string
  outputName: string
  type: string
  options?: string[]
}

/**
 * 분기 노드보다 앞에서 지나올 수 있는 노드(간선을 거꾸로 따라 닿는 노드)의 출력 — 노드 선언 순서, 출력은 문서 순서.
 * 되돌림 루프로 닿는 뒤 노드도 실행 중 앞서 지나올 수 있어 넣는다. 분기 자신·가상(질문 줄임) 노드는 뺀다.
 */
export function ancestorOutputs(graph: WorkflowGraph, nodeKey: string): AncestorOutput[] {
  // 도착 → 출발 역인접 맵을 한 번 만들고 인덱스 큐로 넓이 우선 — 간선·노드 수에 비례(O(V+E))
  const incoming = new Map<string, string[]>()
  for (const e of graph.edges) {
    const list = incoming.get(e.to)
    if (list) list.push(e.from)
    else incoming.set(e.to, [e.from])
  }
  const reached = new Set<string>()
  const queue = [nodeKey]
  for (let head = 0; head < queue.length; head++) {
    for (const from of incoming.get(queue[head]) ?? []) {
      if (reached.has(from)) continue
      reached.add(from)
      queue.push(from)
    }
  }
  const out: AncestorOutput[] = []
  for (const n of graph.nodes) {
    if (n.key === nodeKey || n.virtual || !reached.has(n.key)) continue
    for (const o of n.outputs ?? []) {
      out.push({
        context: `${n.key}.${o.key}`,
        nodeKey: n.key,
        nodeName: n.name || n.key,
        outputKey: o.key,
        outputName: o.name || o.key,
        type: o.type,
        ...(o.options ? { options: o.options } : {}),
      })
    }
  }
  return out
}
