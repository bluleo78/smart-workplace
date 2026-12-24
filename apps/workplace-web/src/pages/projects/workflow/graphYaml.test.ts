import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'

import { nodeSize } from './graphLayout'
import {
  addAskPath,
  addDecisionCondition,
  addNode,
  addNodeAtFreeSpot,
  addOutput,
  addRole,
  addStartStep,
  addTrigger,
  autoLayout,
  canConnectAskOutcome,
  computeLayout,
  connectAskOutcome,
  connectFromFlow,
  connectOutcome,
  countContextRefs,
  moveDecisionCondition,
  moveManyFromDrag,
  moveNode,
  moveStartStep,
  nextOutcomeKey,
  nextTriggerKind,
  parseEditorGraph,
  parseMaxVisits,
  parseWorkflowGraph,
  parseWorkflowGraphCached,
  placeNodes,
  readDecisionConditions,
  readNodeDetail,
  readStartSteps,
  readTriggers,
  REFUSE_DECISION_DEFAULT,
  REFUSE_FROM_END,
  REFUSE_INTO_START,
  REFUSE_NO_ROLE,
  REFUSE_SELF,
  removeDecisionCondition,
  removeNode,
  removeRoleMembers,
  removeStartStep,
  removeTrigger,
  setDecisionDefaultTo,
  type TriggerKind,
  triggerSummary,
  unpadScalarSeqs,
  updateDecisionCondition,
  updateNode,
  updateStartStep,
  updateTrigger,
  updateTriggerSchedule,
  warmEditorGraph,
  type WorkflowGraph,
} from './graphYaml'
import { SPEC } from './specFixture'

/** 설계 §6 축약(정렬용 여분 공백은 yaml 직렬화가 정리하므로 처음부터 두지 않는다) — 주석·흐름 스타일·start 배열을 포함하고 layout 은 없다. */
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

const doc = (y: string) => parse(y) as Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

/** 정렬 공백 픽스처 줄 — 원문 병합에 실패해 전문 재직렬화로 떨어지면 이 줄의 공백이 지워진다(가장 싼 탐지선). */
const CANARY = '  lead:      { name: 팀장,   members: [teamleader@iacloud.kr] }'

/** 줄 단위 diff — 앞·뒤 줄 수가 같을 때 바뀐 줄 쌍만 돌려준다(이슈 완료 기준의 줄 diff). */
const lineDiff = (a: string, b: string): string[][] => {
  const bs = b.split('\n')
  return a
    .split('\n')
    .map((l, i): string[] | null => (l === bs[i] ? null : [l, bs[i]]))
    .filter((x): x is string[] => x !== null)
}

/** ③ 자리 교체의 변형(블록형 ask·ask 위 빈 줄·CRLF)을 함께 쓰는 짧은 픽스처 — roles 줄은 정렬 공백 캐니어다. */
const ASK_FIXTURE = `schema: genia/workflow@1
roles:
  lead:      { name: 팀장,   members: [teamleader@iacloud.kr] }

nodes:
  a:
    type: agent_task
    name: 작업
    role: owner
    ask: { role: owner }   # 줄임 표기
  b: { type: end }

layout:
  a: { x: 0, y: 0 }
`

describe('graphYaml', () => {
  it('graphYaml_roundTrip_preservesUntouchedComments', () => {
    const out = updateNode(FIXTURE, 'dev', { instructions: '새 지시' })
    expect(out).toContain('# 분류 노드')
    const block = (s: string) => s.slice(s.indexOf('  triage:'), s.indexOf('  # 개발'))
    expect(block(out)).toBe(block(FIXTURE))
    expect(doc(out).nodes.dev.instructions.trim()).toBe('새 지시')
  })

  it('updateNode_onFlowStyleNode_keepsOtherComments', () => {
    const out = updateNode(FIXTURE, 'done', { name: '끝' })
    expect(doc(out).nodes.done.name).toBe('끝')
    expect(out).toContain('# 개발')
  })

  it('addNode_writesYamlNode', () => {
    const r = addNode(FIXTURE, 'agent_task', { x: 10, y: 20 })
    expect(r.key).toBe('task_1')
    const d = doc(r.yaml)
    expect(d.nodes.task_1).toEqual({ type: 'agent_task', name: '새 AI 작업' })
    expect(d.layout.task_1).toEqual({ x: 10, y: 20 })
  })

  // 좌표가 일부 노드에만 저장된 초안 — 저장 안 된 노드는 자동 배치 자리를 쓴다. 새 노드는 어느 노드와도 겹치면 안 된다
  it('addNodeAtFreeSpot_partialSavedLayout_noOverlapWithAnyNode', () => {
    const partial = FIXTURE + 'layout:\n  start: { x: 500, y: 10 }\n  dev: { x: 20, y: 300 }\n'
    for (const type of ['agent_task', 'decision', 'end'] as const) {
      const r = addNodeAtFreeSpot(partial, type)
      expect(r.key).not.toBe('')
      const g = (parseWorkflowGraph(r.yaml) as { graph: WorkflowGraph }).graph
      const { positions, view } = placeNodes(g)
      const rect = (key: string) => {
        const n = view.nodes.find((v) => v.key === key)!
        const { width, height } = nodeSize(n)
        const p = positions.get(key)!
        return { x1: p.x, y1: p.y, x2: p.x + width, y2: p.y + height }
      }
      const added = rect(r.key)
      for (const n of view.nodes.filter((v) => v.key !== r.key)) {
        const o = rect(n.key)
        const overlap = added.x1 < o.x2 && o.x1 < added.x2 && added.y1 < o.y2 && o.y1 < added.y2
        expect(overlap, `${type} 가 ${n.key} 와 겹침`).toBe(false)
      }
    }
  })

  it('addNode_picksFreeKey', () => {
    const a = addNode(FIXTURE, 'agent_task')
    const b = addNode(a.yaml, 'agent_task')
    expect([a.key, b.key]).toEqual(['task_1', 'task_2'])
  })

  it('connectOutcome_writesOutcomeTo', () => {
    const d = doc(connectOutcome(FIXTURE, 'triage', 'ready', 'dev'))
    expect(d.nodes.triage.outcomes.ready.to).toBe('dev')
    const d2 = doc(connectOutcome(FIXTURE, 'triage', 'ready', 'done'))
    expect(d2.nodes.triage.outcomes.ready).toEqual({ to: 'done', assignTo: 'developer' })
    const d3 = doc(connectOutcome(FIXTURE, 'triage', 'fresh', 'done'))
    expect(d3.nodes.triage.outcomes.fresh.to).toBe('done')
  })

  const flowGraph = (y: string) => {
    const r = parseWorkflowGraph(y)
    if (!('graph' in r)) throw new Error('parse')
    return r.graph
  }

  it('connectFromFlow_humanTask_writesDefaultOutcomeName(WP-2345)', () => {
    // 사람 노드에서 선을 그으면 새 결과에 「결과 N」 이름이 함께 써진다 — 없으면 단추에 키가 그대로 보인다
    const res = connectFromFlow(FIXTURE, flowGraph(FIXTURE), { source: 'plan_ok', target: 'done' })
    const outs = doc(res.yaml).nodes.plan_ok.outcomes as Record<string, { name?: string; to: string }>
    const added = Object.values(outs).filter((o) => o.name?.startsWith('결과 '))
    expect(added.length).toBe(1)
    expect(added[0].name).toBe('결과 1')
  })

  it('connectFromFlow_agentTask_keepsNamelessOutcome', () => {
    // 에이전트 노드 결과는 단추가 아니라 이름을 쓰지 않는다(기존 동작 유지)
    const res = connectFromFlow(FIXTURE, flowGraph(FIXTURE), { source: 'dev', target: 'done' })
    const outs = doc(res.yaml).nodes.dev.outcomes as Record<string, { name?: string }>
    expect(Object.values(outs).every((o) => !o.name?.startsWith('결과 '))).toBe(true)
  })

  it('nextOutcomeKey', () => {
    expect(nextOutcomeKey(FIXTURE, 'triage')).toBe('done')
    expect(nextOutcomeKey(FIXTURE, 'dev')).toBe('done')
    const y = connectOutcome(FIXTURE, 'triage', 'done', 'done')
    expect(nextOutcomeKey(y, 'triage')).toBe('done_2')
  })

  it('addAskPath_createsHumanNodeAndReturnTo', () => {
    const d = doc(addAskPath(FIXTURE, 'dev'))
    expect(d.nodes.dev_ask).toEqual({
      type: 'human_task',
      name: '개발 질문 답변',
      role: 'owner',
      returnTo: 'dev',
      outcomes: { answered: { to: 'dev', assignTo: 'keep', requireComment: true } },
    })
    expect(d.nodes.dev.outcomes.ask).toEqual({ to: 'dev_ask', assignTo: 'owner', requireComment: true })
  })

  it('addAskPath_expandsShorthandAndAvoidsKeyClash', () => {
    const y = FIXTURE.replace('    role: lead\n    outcomes:', '    role: lead\n    ask: { role: owner }\n    outcomes:')
    const d = doc(addAskPath(y, 'triage'))
    expect(d.nodes.triage.ask).toBeUndefined()
    expect(d.nodes.triage_ask.returnTo).toBe('triage')
    // 키 충돌 — dev_ask 가 다른 노드로 이미 있으면 dev_ask_2 를 쓴다
    const clash = FIXTURE.replace('nodes:\n', 'nodes:\n  dev_ask: { type: end }\n')
    expect(doc(addAskPath(clash, 'dev')).nodes.dev_ask_2.returnTo).toBe('dev')
  })

  it('addAskPath_keepsYamlWhenAskExists', () => {
    const once = addAskPath(FIXTURE, 'dev')
    expect(addAskPath(once, 'dev')).toBe(once)
  })

  // 서버 checkAskPath 와 같은 규칙 — ask.to 가 있는 human_task 를 가리킬 때만 그대로 두고, 깨진 ask 는 다시 채운다
  it.each([
    ['ask.to 가 null', '{ to: null }'],
    ['없는 노드를 가리킴', '{ to: missing_node }'],
    ['human_task 가 아닌 노드를 가리킴', '{ to: triage }'],
  ])('addAskPath_repairsBrokenAsk_%s', (_name, ask) => {
    const y = FIXTURE.replace('      submitted: { to: plan_ok, assignTo: owner }\n', `      submitted: { to: plan_ok, assignTo: owner }\n      ask: ${ask}\n`)
    expect(y).not.toBe(FIXTURE)
    const d = doc(addAskPath(y, 'dev'))
    expect(d.nodes.dev_ask.type).toBe('human_task')
    expect(d.nodes.dev.outcomes.ask.to).toBe('dev_ask')
  })

  it('movingNode_updatesLayoutOnly', () => {
    const out = moveNode(FIXTURE, 'dev', 300, 40)
    expect(doc(out).layout.dev).toEqual({ x: 300, y: 40 })
    const head = (s: string) => s.slice(0, s.indexOf('start:\n  - {'))
    expect(head(out)).toBe(head(FIXTURE))
  })

  it('parse_invalidYaml_returnsError', () => {
    const r = parseWorkflowGraph('nodes: [\n')
    expect('error' in r).toBe(true)
    expect(moveNode('nodes: [\n', 'a', 1, 2)).toBe('nodes: [\n')
  })

  it('parse_edges', () => {
    const r = parseWorkflowGraph(FIXTURE)
    if (!('graph' in r)) throw new Error(r.error)
    const { edges } = r.graph
    expect(edges.find((e) => e.kind === 'start' && e.to === 'triage')?.label).toBe('담당=lead')
    expect(edges.find((e) => e.from === 'plan_ok' && e.label === 'revise')?.to).toBe('triage')
    expect(r.graph.roles.map((x) => x.key)).toEqual(['lead', 'planner', 'owner'])

    const small = `nodes:
  start: { type: start }
  a:
    type: agent_task
    name: 작업
    role: x
    ask: { role: owner }
`
    const g = parseWorkflowGraph(small)
    if (!('graph' in g)) throw new Error(g.error)
    const v = g.graph.nodes.find((n) => n.key === 'a_ask')
    expect(v).toMatchObject({ virtual: true, type: 'human_task', name: '작업 질문 답변', role: 'owner' })
    expect(g.graph.edges.some((e) => e.from === 'a' && e.to === 'a_ask' && e.kind === 'ask')).toBe(true)
    expect(g.graph.edges.some((e) => e.from === 'a_ask' && e.to === 'a' && e.kind === 'returnTo')).toBe(true)
  })

  it('readNodeDetail', () => {
    const n = readNodeDetail(FIXTURE, 'plan_ok')
    expect(n?.outcomes.find((o) => o.key === 'revise')).toEqual({ key: 'revise', to: 'triage', assignTo: 'planner', requireComment: true })
    expect(readNodeDetail(FIXTURE, 'nope')).toBeNull()
  })

  it('removeNode', () => {
    const y = removeNode(moveNode(FIXTURE, 'dev', 1, 2), 'dev')
    const d = doc(y)
    expect(d.nodes.dev).toBeUndefined()
    expect(d.layout).toBeUndefined() // 비게 된 layout 칸은 통째로 지운다
    expect(JSON.stringify(d.nodes)).not.toContain('"to":"dev"')
  })

  it('removeNode_withoutLayout_prunesStartAndConditions', () => {
    const y = `nodes:
  start: { type: start }
  a: { type: agent_task }
  d:
    type: decision
    conditions:
      - { when: { assigneeRole: x }, to: a }
      - { when: { assigneeRole: y }, to: end }
    default: a
  end: { type: end }
start:
  - { when: { assigneeRole: x }, to: a }
  - { when: { assigneeRole: y }, to: end }
`
    const out = removeNode(y, 'a')
    const d = doc(out)
    expect(d.nodes.a).toBeUndefined()
    expect(d.start).toEqual([{ when: { assigneeRole: 'y' }, to: 'end' }])
    expect(d.nodes.d.conditions).toEqual([{ when: { assigneeRole: 'y' }, to: 'end' }])
    expect(d.nodes.d.default).toBeUndefined()
    expect(out).not.toContain('layout')
    const f = doc(removeNode(FIXTURE, 'dev'))
    expect(f.nodes.dev).toBeUndefined()
    expect(f.layout).toBeUndefined()
    expect(f.start).toEqual([{ when: { assigneeRole: 'lead' }, to: 'triage' }])
  })

  it('autoLayout', () => {
    const d = doc(autoLayout(FIXTURE))
    const real = Object.keys(doc(FIXTURE).nodes)
    for (const k of real) expect(d.layout[k]).toBeDefined()
    // 위→아래 — 시작이 분류보다 위
    expect(d.layout.start.y).toBeLessThan(d.layout.triage.y)
    expect(Object.keys(d.layout).some((k) => k.endsWith('_ask'))).toBe(false)
  })

  // 최종 리뷰 3 — 만들기 템플릿의 빈 흐름 맵에 더해도 블록 스타일·블록 리터럴로 쓴다
  it('addNode_intoEmptyFlowMap_switchesToBlockStyle', () => {
    const template = 'schema: genia/workflow@1\nname: "x"\nroles: {}\nnodes: {}\nstart: []\n'
    const a = addNode(template, 'agent_task', { x: 0, y: 0 })
    const b = addNode(a.yaml, 'end', { x: 240, y: 0 })
    const c = connectOutcome(b.yaml, a.key, 'done', b.key)
    const out = updateNode(c, a.key, { instructions: '첫 줄\n둘째 줄' })
    expect(out).toContain('nodes:\n  task_1:\n    type: agent_task')
    expect(out).toContain('    instructions: |-\n      첫 줄\n      둘째 줄')
    expect(out).not.toContain('\\n')
    expect(out).toContain('layout:\n  task_1: { x: 0, y: 0 }')
    expect(doc(out).nodes.task_1.outcomes.done.to).toBe('end_1')
  })

  // 최종 리뷰 4 — 80자를 넘는 따옴표 문자열이 다른 편집 뒤에도 접히지 않는다
  it('moveNode_keepsLongQuotedStringUnfolded', () => {
    const long = '아주 긴 이름 '.repeat(12).trim()
    const y = FIXTURE.replace('    name: 분류\n', `    name: "${long}"\n`)
    const out = moveNode(y, 'dev', 1, 2)
    expect(out).toContain(`    name: "${long}"\n`)
  })

  // 최종 리뷰 5 — 편집 함수는 null·엉뚱한 종류의 칸에서도 던지지 않는다
  it.each(['layout: ~', 'layout:'])('moveNode_nullLayout_%s_writesBlockMap', (line) => {
    const out = moveNode(`${FIXTURE}${line}\n`, 'dev', 5, 6)
    expect(doc(out).layout).toEqual({ dev: { x: 5, y: 6 } })
  })

  it('moveNode_sequenceLayout_returnsInput', () => {
    const y = `${FIXTURE}layout: []\n`
    expect(moveNode(y, 'dev', 5, 6)).toBe(y)
  })

  it('addNode_bareNodes_writesBlockMap', () => {
    const r = addNode('schema: genia/workflow@1\nnodes:\n', 'human_task')
    expect(r.key).toBe('human_1')
    expect(doc(r.yaml).nodes.human_1.type).toBe('human_task')
  })

  it('addNode_sequenceNodes_returnsInput', () => {
    const y = 'nodes: []\n'
    expect(addNode(y, 'agent_task')).toEqual({ yaml: y, key: '' })
  })

  it('connectOutcome_nullOutcomes_writesOutcome', () => {
    const y = 'nodes:\n  a:\n    type: agent_task\n    outcomes:\n  b: { type: end }\n'
    expect(doc(connectOutcome(y, 'a', 'done', 'b')).nodes.a.outcomes).toEqual({ done: { to: 'b' } })
  })

  it('updateNode_표시이름_공백뿐이면_칸을_지우고_앞뒤공백은_입력_그대로_쓴다', () => {
    const y = 'nodes:\n  a:\n    type: agent_task\n    outputs:\n      r: { type: string, name: 옛 }\n    outcomes:\n      ok: { to: b, name: 옛 }\n  b: { type: end }\n'
    const blank = updateNode(y, 'a', {
      outputs: [{ key: 'r', type: 'string', required: false, name: '  ' }],
      outcomes: [{ key: 'ok', to: 'b', requireComment: false, name: '  ' }],
    })
    expect(doc(blank).nodes.a.outcomes.ok).toEqual({ to: 'b' })
    expect(doc(blank).nodes.a.outputs.r).toEqual({ type: 'string' })
    const padded = updateNode(y, 'a', {
      outputs: [{ key: 'r', type: 'string', required: false, name: ' 결과 ' }],
      outcomes: [{ key: 'ok', to: 'b', requireComment: false, name: ' 승인 ' }],
    })
    expect(doc(padded).nodes.a.outcomes.ok).toEqual({ to: 'b', name: ' 승인 ' })
    expect(doc(padded).nodes.a.outputs.r).toEqual({ type: 'string', name: ' 결과 ' })
  })

  it('updateNode_nullOutcomes_writesOutcomes', () => {
    const y = 'nodes:\n  a:\n    type: agent_task\n    outcomes:\n  b: { type: end }\n'
    const out = updateNode(y, 'a', { outcomes: [{ key: 'ok', to: 'b', requireComment: false }] })
    expect(doc(out).nodes.a.outcomes).toEqual({ ok: { to: 'b' } })
  })

  it('updateNode_sequenceOutcomes_returnsInput', () => {
    const y = 'nodes:\n  a:\n    type: agent_task\n    outcomes: []\n'
    expect(updateNode(y, 'a', { outcomes: [{ key: 'ok', to: 'a', requireComment: false }] })).toBe(y)
  })

  it('removeNode_nullNodes_returnsInput', () => {
    expect(removeNode('nodes:\n', 'a')).toBe('nodes:\n')
  })

  // 최종 리뷰 9 — ask 줄임 표기의 역할이 먼저다
  it('addAskPath_prefersShorthandRole', () => {
    const y = FIXTURE.replace('    role: lead\n    outcomes:', '    role: lead\n    ask: { role: planner }\n    outcomes:')
    const d = doc(addAskPath(y, 'triage'))
    expect(d.nodes.triage_ask.role).toBe('planner')
    expect(d.nodes.triage.outcomes.ask.assignTo).toBe('planner')
  })

  // 최종 리뷰 10 — 시작 노드로 들어가는 선·자기 자신으로 가는 선은 받지 않는다
  it.each(['start', 'dev'])('connectFromFlow_refusesTarget_%s', (target) => {
    const r = parseWorkflowGraph(FIXTURE)
    if (!('graph' in r)) throw new Error('parse')
    expect(connectFromFlow(FIXTURE, r.graph, { source: 'dev', target }).yaml).toBe(FIXTURE)
  })

  // 최종 리뷰 11 — 같은 출발·도착·종류·이름의 선이 둘이어도 id 가 겹치지 않는다
  it('parse_duplicateEdges_haveUniqueIds', () => {
    const r = parseWorkflowGraph('nodes:\n  start: { type: start }\n  b: { type: end }\nstart:\n  - { when: { assigneeRole: x }, to: b }\n  - { when: { assigneeRole: x }, to: b }\n')
    if (!('graph' in r)) throw new Error('parse')
    const ids = r.graph.edges.map((edge) => edge.id)
    expect(ids).toHaveLength(2)
    expect(new Set(ids).size).toBe(2)
  })

  // 최종 리뷰 12 — outputs 를 제자리 갱신해 안쪽 주석과 순서를 지킨다
  it('updateNode_outputs_keepsCommentsAndRenamesInPlace', () => {
    const y = FIXTURE.replace('    instructions: |\n', '    outputs:\n      # 문서 주소\n      planDoc: { type: url, required: true }\n      # 메모\n      memo: { type: string }\n    instructions: |\n')
    const out = updateNode(y, 'dev', { outputs: [
      { key: 'planUrl', type: 'url', required: true },
      { key: 'memo', type: 'string', required: false },
      { key: 'extra', type: 'number', required: false },
    ] })
    expect(out).toContain('      # 문서 주소\n      planUrl:')
    expect(out).toContain('      # 메모\n      memo:')
    expect(Object.keys(doc(out).nodes.dev.outputs)).toEqual(['planUrl', 'memo', 'extra'])
    expect(doc(out).nodes.dev.outputs.extra).toEqual({ type: 'number' })
  })

  // 최종 리뷰 8 — 모든 노드에 좌표가 있으면 있는 좌표를 쓰고, 없는 노드만 자동 정렬 좌표를 받는다
  it('placeNodes_keepsSavedPositionsAndAutoPlacesRest', () => {
    const graphOf = (y: string) => {
      const r = parseWorkflowGraph(y)
      if (!('graph' in r)) throw new Error('parse')
      return r.graph
    }
    const laid = autoLayout(FIXTURE)
    // 좌표를 바꿔 둔 노드는 자동 배치 값이 아니라 쓰여 있는 값을 그대로 쓴다
    const moved = moveNode(laid, 'triage', 7, 9)
    expect(placeNodes(graphOf(moved)).positions.get('triage')).toEqual({ x: 7, y: 9 })
    // 좌표가 없는 노드는 computeLayout 과 같은 자리를 받는다
    const partial = laid.replace(/ {2}triage: \{[^}]*\}\n/, '')
    const g = graphOf(partial)
    expect(placeNodes(g).positions.get('triage')).toEqual(computeLayout(g).get('triage'))
  })

  it('placeNodes_virtualNodesOnlyWhenShowAsk', () => {
    const r = parseWorkflowGraph(`nodes:\n  a: { type: human_task, ask: { role: x } }\nlayout:\n  a: { x: 10, y: 20 }\n`)
    if (!('graph' in r)) throw new Error('parse')
    expect(r.graph.nodes.find((n) => n.virtual)?.virtualParent).toBe('a')
    expect(placeNodes(r.graph, { showAsk: false }).positions.has('a_ask')).toBe(false)
    const { layout } = placeNodes(r.graph, { showAsk: true })
    const a = layout.positions.get('a')
    const ask = layout.positions.get('a_ask')
    const sa = layout.sizes.get('a')
    const sk = layout.sizes.get('a_ask')
    if (!a || !ask || !sa || !sk) throw new Error('missing')
    const overlap = a.x < ask.x + sk.width && ask.x < a.x + sa.width && a.y < ask.y + sk.height && ask.y < a.y + sa.height
    expect(overlap).toBe(false)
  })

  // 숨는 실제 질문 노드는 저장하지 않는다 — 펼친 보기는 저장 좌표를 쓰지 않으므로 접힘 배치에 있는 노드만 담는다
  it('computeLayout_realQuestionNodeOnlyViaAsk_notStored', () => {
    const r = parseWorkflowGraph(
      `nodes:\n  start: { type: start }\n  a:\n    type: agent_task\n    outcomes:\n      ask: { to: q }\n      done: { to: end }\n  q: { type: human_task, returnTo: a }\n  end: { type: end }\nstart:\n  - { to: a }\n`,
    )
    if (!('graph' in r)) throw new Error('parse')
    expect(placeNodes(r.graph, { showAsk: false }).positions.has('q')).toBe(false)
    const pos = computeLayout(r.graph)
    expect(pos.has('q')).toBe(false)
    expect(Number.isInteger(pos.get('a')!.x)).toBe(true)
  })

  it('autoLayout_doesNotStoreHiddenQuestionNodes', () => {
    const out = doc(autoLayout(addAskPath(FIXTURE, 'dev')))
    expect(out.layout.dev_ask).toBeUndefined()
    for (const k of Object.keys(out.nodes).filter((k) => k !== 'dev_ask')) expect(out.layout[k]).toBeDefined()
  })

  it('moveManyFromDrag_createsLayoutWhenMissing', () => {
    const y = FIXTURE
    expect(y).not.toContain('layout:')
    const out = moveManyFromDrag(y, [{ id: 'triage', position: { x: 10.4, y: 20.6 } }])
    expect(doc(out).layout.triage).toEqual({ x: 10, y: 21 })
    const r = parseWorkflowGraph(out)
    if (!('graph' in r)) throw new Error('parse')
    expect(placeNodes(r.graph).positions.get('triage')).toEqual({ x: 10, y: 21 })
  })

  // 최종 리뷰 13 — 되돌림 횟수는 1 이상 정수만, 빈칸은 지우기
  it.each([
    ['', null], ['3', 3], [' 2 ', 2], ['0', undefined], ['-1', undefined], ['1.5', undefined], ['abc', undefined],
  ])('parseMaxVisits(%j) → %j', (input, expected) => {
    expect(parseMaxVisits(input)).toBe(expected)
  })

  // 최종 리뷰 15 — 시작 노드도 더할 수 있다(키는 start, 겹치면 start_<n>)
  it('addNode_start_picksStartKey', () => {
    const r = addNode('nodes:\n  a: { type: end }\n', 'start')
    expect(r.key).toBe('start')
    expect(doc(r.yaml).nodes.start).toEqual({ type: 'start' })
    expect(addNode(FIXTURE, 'start').key).toBe('start_1')
  })

  // WP-2040 — 원문 병합을 거치면 좌표 한 줄만 바뀐다(정규화 dump 는 정렬 공백을 지워 여러 줄이 흔들린다)
  it('graphYaml_moveNode_layout한줄만바뀐다', () => {
    const out = moveNode(SPEC, 'triage', 260, 40)
    const a = SPEC.split('\n')
    const b = out.split('\n')
    expect(b.length).toBe(a.length)
    const diff = a.map((line, i) => (line === b[i] ? null : [line, b[i]])).filter(Boolean)
    expect(diff).toEqual([['layout: { triage: { x: 200, y: 0 } }      # 그래프 편집기 좌표(선택)',
      'layout: { triage: { x: 260, y: 40 } }      # 그래프 편집기 좌표(선택)']])
    expect(out).toContain('  lead:      { name: 팀장,   members: [teamleader@iacloud.kr] }')
  })

  // WP-2040 — 항목 추가: 기존 노드 블록은 글자 그대로, 추가한 항목만 자리에 끼운다
  it('graphYaml_addNode_기존줄은그대로', () => {
    const r = addNode(SPEC, 'agent_task', { x: 10, y: 20 })
    expect(r.key).toBe('task_1')
    // 기존 노드 블록이 통째로 살아 있다
    expect(r.yaml).toContain('  triage:\n    type: agent_task\n    name: 분류')
    expect(r.yaml).toContain('  lead:      { name: 팀장,')
    // 흐름 맵(layout) 안에 새 좌표가 쉼표로 이어 붙고, 줄 끝 주석까지 원문 그대로다
    expect(r.yaml).toContain('layout: { triage: { x: 200, y: 0 }, task_1: { x: 10, y: 20 } }      # 그래프 편집기 좌표(선택)')
    // 줄은 노드 블록 3줄(key·type·name)만 늘고, layout 은 흐름 한 줄 안의 항목이라 줄 수는 그대로다
    expect(r.yaml.split('\n').length).toBe(SPEC.split('\n').length + 3)
  })

  // WP-2040 — 항목 삭제: 지운 항목 블록만 빠지고, 손대지 않은 칸의 주석·정렬은 남는다
  it('graphYaml_removeNode_지운블록만빠진다', () => {
    const out = removeNode(SPEC, 'plan_ok')
    expect(out).not.toContain('  plan_ok:')
    expect(out).toContain('start:                       # start 노드에서 나가는 자동 연결') // 지우지 않은 칸의 주석 줄은 남는다
    expect(out).toContain('  lead:      { name: 팀장,')
    expect(out).toContain('  dev_ask:                                                 # 질문 경로 — 그래프에 그대로 보인다')
    expect(out).not.toContain('to: plan_ok')
  })

  // WP-2040 — 블록 목록(start) 항목 추가: 이웃 들여쓰기 `- ` 한 줄만 늘고 기존 정렬 줄은 글자 그대로다
  it('graphYaml_start목록에한줄만더해진다', () => {
    const graph = parseWorkflowGraph(SPEC)
    if ('error' in graph) throw new Error(graph.error)
    const out = connectFromFlow(SPEC, graph.graph, { source: 'start', target: 'plan_ok' }).yaml
    const added = out.split('\n').filter((l) => !SPEC.split('\n').includes(l))
    expect(added).toEqual(['  - { when: { assigneeRole: owner }, to: plan_ok }'])
    expect(out).toContain('  - { when: { assigneeRole: lead },      to: triage }') // 기존 줄 정렬 유지
  })

  // WP-2040 — 리터럴 블록 지시 값 교체: 지시자 줄은 원문 자리에 남고 내용 줄만 새 값으로 바뀐다
  it('graphYaml_instructions리터럴블록을바꿔도들여쓰기가산다', () => {
    const out = updateNode(SPEC, 'triage', { instructions: '새 지시\n두째 줄' })
    // 실행 결과 확인: 새 값에 끝 개행이 없어 병합은 `|-` 로 쓰고 파싱 값도 끝 개행 없이 돌아온다
    expect(parse(out).nodes.triage.instructions).toBe('새 지시\n두째 줄')
    expect(out).toContain('    instructions: |') // 원문 들여쓰기 자리 유지(값이 바뀌었으니 내용 줄만 바뀐다)
    expect(out).toContain('  lead:      { name: 팀장,')
  })

  // WP-2040 — 블록 목록 가운데 항목 삭제: 지운 항목의 줄만 빠지고 남는 항목의 줄은 글자 그대로다
  it('graphYaml_removeNode_목록가운데항목은그줄만빠진다', () => {
    const out = removeNode(SPEC, 'plan')
    expect(out).toContain('  - { when: { assigneeRole: developer }, to: dev }') // 남는 항목의 줄 원문 그대로
    expect(out).not.toContain('to: plan ')
    expect(out).toContain('  lead:      { name: 팀장,') // 병합 성공(정규화 대체 아님)
    expect(out).toContain('start:                       # start 노드에서 나가는 자동 연결')
  })

  // WP-2040 — 블록 목록 첫 항목 삭제: 남는 항목의 줄은 제자리에서 고치지 않는다
  it('graphYaml_removeNode_목록첫항목을지워도남는줄은원문그대로', () => {
    const out = removeNode(SPEC, 'triage')
    expect(out).toContain('  - { when: { assigneeRole: planner },   to: plan }')
    expect(out).toContain('  - { when: { assigneeRole: developer }, to: dev }')
    expect(out).not.toContain('to: triage')
    expect(out).toContain('  lead:      { name: 팀장,')
  })

  // WP-2040 fix round 1 — 블록 목록 첫 항목의 위 주석은 그 항목과 함께 빠지고,
  // 남는 항목의 위 주석·키 줄의 같은 줄 주석은 살아남는다(주석의 소유 판정)
  it('graphYaml_removeNode_목록첫항목위주석은함께빠지고사이주석은남는다', () => {
    const y = `nodes:
  start: { type: start }
  d:
    type: decision
    conditions:   # 분기 조건
      # 첫 조건 주석
      - { when: { assigneeRole: x }, to: a }
      # 둘 조건 주석
      - { when: { assigneeRole: y },   to: b }
    default: b
  a: { type: end }
  b: { type: end }
`
    const out = removeNode(y, 'a')
    // 첫 항목의 줄과 그 위 주석은 둘 다 빠진다
    expect(out).not.toContain('# 첫 조건 주석')
    expect(out).not.toContain('- { when: { assigneeRole: x }, to: a }')
    // 남는(비첫) 항목의 위 주석과 키 줄 같은 줄 주석은 남는다
    expect(out).toContain('# 둘 조건 주석')
    expect(out).toContain('    conditions:   # 분기 조건')
    // 남는 항목의 줄은 공백까지 원문 그대로(정규화 대체가 아님)
    expect(out).toContain('      - { when: { assigneeRole: y },   to: b }')
    // 파싱 결과도 정확하다
    expect(parse(out).nodes.d.conditions).toEqual([{ when: { assigneeRole: 'y' }, to: 'b' }])
    expect(parse(out).nodes.a).toBeUndefined()
    expect(parse(out).nodes.d.default).toBe('b')
  })

  // WP-2040 — 항목 위 주석 줄: 지운 노드의 것은 그 노드와 함께 빠지고, 남는 노드의 것은 그대로다
  it('graphYaml_removeNode_위주석은함께빠지고남는주석은남는다', () => {
    // C-before 에 항목 위 주석 줄이 없어, 두 경우를 겨우려 주석을 넣어 돌린다
    const y = SPEC.replace('  triage:', '  # 분류 노드\n  triage:').replace('  plan_ok:', '  # 기획 확정\n  plan_ok:')
    const out = removeNode(y, 'plan_ok')
    expect(out).toContain('# 분류 노드')
    expect(out).not.toContain('# 기획 확정')
    expect(out).toContain('  triage:\n    type: agent_task\n    name: 분류')
    expect(out).toContain('  lead:      { name: 팀장,')
  })

  // WP-2040 리뷰 반려 5 — 마지막 노드를 지우면 그 앞 빈 줄이 함께 빠져, 다음 키와의 사이가 빈 줄 하나여야 한다
  // (앞 항목 꼬리에 남으면 앞 빈 줄 + 뒤 빈 줄이 겹쳐 빈 줄 둘이 생긴다)
  it('graphYaml_removeNode_마지막노드를지워도빈줄이하나만남는다', () => {
    const out = removeNode(SPEC, 'done')
    expect(out).toContain('      rework: { to: dev, assignTo: keep, requireComment: true }\n\nstart:')
    expect(out).not.toContain('requireComment: true }\n\n\nstart:')
    expect(parse(out).nodes.done).toBeUndefined()
    expect(parse(out).start.length).toBe(3)
  })

  // WP-2040 Task 5 — 기존 계약: 파싱 오류·fn 거절은 입력을 덮지 않는다
  it('graphYaml_fn이거절하면입력그대로', () => {
    expect(updateNode('a: [', 'x', { name: 'y' })).toBe('a: [') // 파싱 오류 입력
    expect(updateNode(FIXTURE, 'nope', { name: 'y' })).toBe(FIXTURE) // 없는 노드라 fn 이 거절
    // 파싱 오류지만 루트는 맵이라 fn 이 고칠 수도 있는 입력 — 그래도 게이트가 입력을 지킨다
    expect(moveNode('layout: { a: 1', 'triage', 1, 2)).toBe('layout: { a: 1')
    expect(addNode('a: [', 'agent_task')).toEqual({ yaml: 'a: [', key: '' }) // addNode 의 실패 계약도 그대로
  })

  // WP-2040 Task 5 — 병합 불가(null) → 정규화 dump 대체: 빈 문서에는 병합 범위가 없지만 편집 의도는 그대로다
  it('graphYaml_빈문서에편집해도유효하다', () => {
    const out = moveNode('', 'triage', 1, 2)
    expect(parse(out).layout).toEqual({ triage: { x: 1, y: 2 } })
  })

  // WP-2040 Task 5 — 빈 흐름 컨테이너: 좌표·노드를 넣어도 유효한 YAML, 파싱 값도 의도와 같다
  it('graphYaml_빈흐름맵에좌표를넣어도유효하다', () => {
    const out = moveNode('layout: {}\n', 'triage', 1, 2)
    expect(parse(out).layout).toEqual({ triage: { x: 1, y: 2 } })
  })

  it('graphYaml_빈흐름맵에노드를더해도유효하다', () => {
    const r = addNode('nodes: {}\n', 'agent_task', { x: 1, y: 2 })
    const d = parse(r.yaml)
    expect(d.nodes[r.key]).toEqual({ type: 'agent_task', name: '새 AI 작업' })
    expect(d.layout[r.key]).toEqual({ x: 1, y: 2 })
  })

  // WP-2040 Task 5 — 리뷰 포커스 1: 병합 검증이 실패하는 자리에서도 편집 의도와 같은 출력이 나온다
  // (유일한 노드 삭제는 원문 병합이 값을 잃혀 `nodes:`(null)로 만들 수 있다 — editDoc 은 dump 로 대체)
  it('graphYaml_병합검증실패시에도편집의도와같은출력', () => {
    const out = removeNode('nodes:\n  a: { type: end }\n', 'a')
    expect(parse(out)).toEqual({ nodes: {} })
  })

  // WP-2040 Task 6 — 질문 경로 만들기도 원문 병합을 거쳐, 손대지 않은 기존 블록의 정렬·주석이 그대로다
  it('graphYaml_addAskPath_기존블록은원문그대로', () => {
    const out = addAskPath(SPEC, 'dev')
    expect(out).toContain('  lead:      { name: 팀장,   members: [teamleader@iacloud.kr] }')
    expect(out).toContain('  need_plan: { to: plan,  assignTo: planner }    # 넘길 때 담당을 그 역할로 바꿈')
  })

  // WP-2040 Task 6 — 이슈 재현: 노드 하나를 옮기면 diff 는 layout 한 줄뿐이다(줄 단위, 이슈 완료 기준)
  it('graphYaml_이슈재현_노드하나옮기면diff는layout뿐', () => {
    const out = moveNode(SPEC, 'triage', 260, 40)
    expect(out.split('\n').filter((l, i) => l !== SPEC.split('\n')[i])).toHaveLength(1)
  })
})

// 코드 리뷰 지적 회귀
describe('graphYaml 코드 리뷰 지적', () => {
  const graphOf = (y: string) => {
    const r = parseWorkflowGraph(y)
    if (!('graph' in r)) throw new Error('parse')
    return r.graph
  }

  // 1 — start 에서 끌면 start 목록에 when 이 있는 항목을 더한다(스키마상 when 필수, 역할은 도착 노드 role)
  it('connectFromFlow_fromStart_appendsStartEntryWithRole', () => {
    const res = connectFromFlow(FIXTURE, graphOf(FIXTURE), { source: 'start', target: 'plan_ok' })
    expect(res.refused).toBeUndefined()
    const out = res.yaml
    expect(doc(out).start.at(-1)).toEqual({ when: { assigneeRole: 'owner' }, to: 'plan_ok' })
    expect(doc(out).start).toHaveLength(3)
  })

  it('connectFromFlow_fromStart_noRole_usesFirstRoleKey_andCreatesMissingList', () => {
    const y = FIXTURE.replace(/start:\n {2}- .*\n {2}- .*\n/, 'start: []\n')
    const out = connectFromFlow(y, graphOf(y), { source: 'start', target: 'done' }).yaml
    expect(doc(out).start).toEqual([{ when: { assigneeRole: 'lead' }, to: 'done' }])
  })

  it('connectFromFlow_fromDecision_setsDefaultOnlyWhenMissing', () => {
    const y = FIXTURE.replace('  done: { type: end }', '  done: { type: end }\n  pick: { type: decision }')
    const res = connectFromFlow(y, graphOf(y), { source: 'pick', target: 'dev' })
    const out = res.yaml
    expect(res.refused).toBeUndefined()
    expect(doc(out).nodes.pick.default).toBe('dev')
    expect(connectFromFlow(out, graphOf(out), { source: 'pick', target: 'triage' })).toEqual({ yaml: out, refused: REFUSE_DECISION_DEFAULT })
    expect(connectFromFlow(y, graphOf(y), { source: 'pick', target: 'start' }).yaml).toBe(y)
    expect(connectFromFlow(y, graphOf(y), { source: 'pick', target: 'pick' }).yaml).toBe(y)
  })

  // WP-2038 — 받을 수 없는 선은 이유를 함께 돌려준다
  describe('connectFromFlow refusal', () => {
    it('refuses_startWithoutRoles', () => {
      const y = 'schema: genia/workflow@1\nname: x\nroles: {}\nnodes:\n  start: { type: start }\n  a: { type: agent_task }\nstart: []\n'
      expect(connectFromFlow(y, graphOf(y), { source: 'start', target: 'a' })).toEqual({ yaml: y, refused: REFUSE_NO_ROLE })
    })
    it('refuses_decisionWithDefault', () => {
      const y = FIXTURE.replace('  done: { type: end }', '  done: { type: end }\n  pick: { type: decision }')
      const out = connectFromFlow(y, graphOf(y), { source: 'pick', target: 'dev' }).yaml
      expect(connectFromFlow(out, graphOf(out), { source: 'pick', target: 'triage' })).toEqual({ yaml: out, refused: REFUSE_DECISION_DEFAULT })
      // 이미 기본 도착지인 노드로 다시 끈 선은 바뀔 것이 없어 이유 없이 그대로 둔다
      expect(connectFromFlow(out, graphOf(out), { source: 'pick', target: 'dev' })).toEqual({ yaml: out })
    })
    it('decision_emptyDefault_isTreatedAsMissing', () => {
      const y = FIXTURE.replace('  done: { type: end }', '  done: { type: end }\n  pick: { type: decision, default: ~ }')
      const r = connectFromFlow(y, graphOf(y), { source: 'pick', target: 'dev' })
      expect(r.refused).toBeUndefined()
      expect(doc(r.yaml).nodes.pick.default).toBe('dev')
    })
    // 그래프에 선이 없는 형식이 어긋난 default(맵·숫자·빈 글자)도 사람이 적은 값이라 끈 선이 조용히 덮지 않는다(null·없음만 빈 것)
    it('refuses_decisionWithMalformedDefault', () => {
      for (const value of ['{ to: ~ }', '3', "''"]) {
        const y = FIXTURE.replace('  done: { type: end }', `  done: { type: end }\n  pick: { type: decision, default: ${value} }`)
        expect(connectFromFlow(y, graphOf(y), { source: 'pick', target: 'dev' })).toEqual({ yaml: y, refused: REFUSE_DECISION_DEFAULT })
      }
    })
    // 별칭이 null 을 가리키면 `default: ~` 처럼 빈 것이라 끈 선으로 채운다
    it('connects_decisionWithAliasToNullDefault', () => {
      const y = 'x: &none ~\n' + FIXTURE.replace('  done: { type: end }', '  done: { type: end }\n  pick: { type: decision, default: *none }')
      const r = connectFromFlow(y, graphOf(y), { source: 'pick', target: 'dev' })
      expect(r.refused).toBeUndefined()
      expect(doc(r.yaml).nodes.pick.default).toBe('dev')
    })
    it('refuses_intoStart', () => {
      expect(connectFromFlow(FIXTURE, graphOf(FIXTURE), { source: 'dev', target: 'start' })).toEqual({ yaml: FIXTURE, refused: REFUSE_INTO_START })
    })
    it('refuses_self', () => {
      expect(connectFromFlow(FIXTURE, graphOf(FIXTURE), { source: 'dev', target: 'dev' })).toEqual({ yaml: FIXTURE, refused: REFUSE_SELF })
    })
    it('refuses_fromEnd', () => {
      expect(connectFromFlow(FIXTURE, graphOf(FIXTURE), { source: 'done', target: 'dev' })).toEqual({ yaml: FIXTURE, refused: REFUSE_FROM_END })
    })
    // 상수를 불러 쓰는 테스트가 문구 변경을 못 잡으므로 글자 그대로 고정한다
    it('refuseMessages_areExact', () => {
      expect(REFUSE_NO_ROLE).toBe('담당 역할이 없어 조건을 더할 수 없습니다 — 워크플로우 서랍의 역할에서 역할을 먼저 더해 주세요')
      expect(REFUSE_DECISION_DEFAULT).toBe('이 분기에는 이미 기본 도착지가 있습니다 — 바꾸거나 다른 조건을 더하려면 YAML 에서 고쳐 주세요')
      expect(REFUSE_INTO_START).toBe('시작 노드로 들어가는 선은 만들 수 없습니다')
      expect(REFUSE_SELF).toBe('노드를 자기 자신에 이을 수 없습니다')
      expect(REFUSE_FROM_END).toBe('종료 노드에서는 선을 이을 수 없습니다')
    })
    it('unknownNodes_noReason', () => {
      expect(connectFromFlow(FIXTURE, graphOf(FIXTURE), { source: 'nope', target: 'dev' })).toEqual({ yaml: FIXTURE })
    })
  })

  // 3 — 여러 노드를 한 번에 layout 에 쓴다
  it('moveManyFromDrag_writesEveryNode', () => {
    const out = moveManyFromDrag(FIXTURE, [
      { id: 'dev', position: { x: 1.4, y: 2.6 } },
      { id: 'triage', position: { x: 10, y: 20 } },
    ])
    expect(doc(out).layout).toEqual({ dev: { x: 1, y: 3 }, triage: { x: 10, y: 20 } })
  })

  // 5 — 같은 키의 실제 노드가 있으면 가상 ask 노드를 만들지 않는다
  it('parse_realAskKey_skipsVirtualNode', () => {
    const y = 'nodes:\n  a:\n    type: agent_task\n    ask: { role: r }\n  a_ask: { type: human_task, returnTo: a }\n'
    const g = graphOf(y)
    expect(g.nodes.filter((n) => n.key === 'a_ask')).toHaveLength(1)
    expect(g.nodes.some((n) => n.virtual)).toBe(false)
    expect(g.edges.some((e) => e.kind === 'ask')).toBe(false)
  })

  // 6 — 질문 노드와 출력 조건도 함께 지운다
  it('removeNode_alsoRemovesAskNodeAndContextConditions', () => {
    const y = addAskPath(FIXTURE, 'dev')
    expect(doc(y).nodes.dev_ask).toBeDefined()
    const out = removeNode(y, 'dev')
    expect(doc(out).nodes.dev_ask).toBeUndefined()
    expect(JSON.stringify(doc(out))).not.toContain('dev_ask')
    const c = 'nodes:\n  a: { type: agent_task }\n  d:\n    type: decision\n    conditions:\n      - { when: { context: a.out, equals: x }, to: b }\n      - { when: { context: z.out, equals: x }, to: b }\n  b: { type: end }\n'
    expect(doc(removeNode(c, 'a')).nodes.d.conditions).toEqual([{ when: { context: 'z.out', equals: 'x' }, to: 'b' }])
  })

  // 7 — required 는 true 일 때만 쓴다
  it('updateNode_outputs_writesRequiredOnlyWhenTrue', () => {
    const out = updateNode(FIXTURE, 'dev', { outputs: [{ key: 'a', type: 'string', required: false }, { key: 'b', type: 'string', required: true }] })
    expect(doc(out).nodes.dev.outputs).toEqual({ a: { type: 'string' }, b: { type: 'string', required: true } })
    const out2 = updateNode(out, 'dev', { outputs: [{ key: 'a', type: 'string', required: false }, { key: 'b', type: 'string', required: false }] })
    expect(doc(out2).nodes.dev.outputs.b).toEqual({ type: 'string' })
  })

  // 리뷰 후속 ① — 시작 노드에서 끌 때 도착 노드의 역할이 roles 에 없으면 첫 역할로 적는다(서버가 없는 역할을 거절한다)
  it('connectFromFlow_start_undeclaredRole_fallsBackToFirstRole', () => {
    // dev 의 role 은 developer 인데 roles 에는 없다
    const out = connectFromFlow(FIXTURE, graphOf(FIXTURE), { source: 'start', target: 'dev' }).yaml
    expect(doc(out).start.at(-1)).toEqual({ when: { assigneeRole: 'lead' }, to: 'dev' })
    // 선언된 역할이면 그 역할을 쓴다
    const out2 = connectFromFlow(FIXTURE, graphOf(FIXTURE), { source: 'start', target: 'plan_ok' }).yaml
    expect(doc(out2).start.at(-1)).toEqual({ when: { assigneeRole: 'owner' }, to: 'plan_ok' })
  })

  // 리뷰 후속 ② — 문자열이 아닌 결과 키(1:·true:)도 그 쌍을 찾아 고친다(지우거나 겹쳐 붙이지 않는다)
  it('updateNode_outcomes_nonStringKeys_editInPlace', () => {
    const y = 'nodes:\n  a:\n    type: human_task\n    outcomes:\n      1: { to: b, assignTo: r }\n      true: { to: b }\n  b: { type: end }\n  c: { type: end }\n'
    const detail = readNodeDetail(y, 'a')!
    expect(detail.outcomes.map((o) => o.key)).toEqual(['1', 'true'])
    const out = updateNode(y, 'a', { outcomes: detail.outcomes.map((o) => (o.key === '1' ? { ...o, to: 'c' } : o)) })
    expect(out).toContain('1: { to: c, assignTo: r }')
    expect(out.match(/^ {6}1:/gm)).toHaveLength(1)
    expect(out).toContain('true: { to: b }')
    // 하나를 빼면 그 쌍만 지운다
    const out2 = updateNode(y, 'a', { outcomes: detail.outcomes.filter((o) => o.key !== 'true') })
    expect(Object.keys(doc(out2).nodes.a.outcomes)).toEqual(['1'])
  })

  // 리뷰 후속 ③ — 내놓을 값 이름을 바꾸면 분기 조건의 context 를 따라 고치고, 지우면 그 조건을 지운다
  it('updateNode_outputs_renameOrRemove_syncsContextRefs', () => {
    const y = 'nodes:\n  a:\n    type: agent_task\n    outputs:\n      ok: { type: boolean }\n      url: { type: url }\n  d:\n    type: decision\n    conditions:\n      # 통과 여부\n      - { when: { context: a.ok, equals: true }, to: b }\n      - { when: { context: a.url, equals: x }, to: b }\n      - { when: { context: z.ok, equals: true }, to: b }\n    default: b\n  b: { type: end }\n'
    const renamed = updateNode(y, 'a', { outputs: [{ key: 'passed', type: 'boolean', required: false }, { key: 'url', type: 'url', required: false }] })
    expect(doc(renamed).nodes.d.conditions.map((c: { when: { context: string } }) => c.when.context)).toEqual(['a.passed', 'a.url', 'z.ok'])
    expect(renamed).toContain('# 통과 여부')
    const removed = updateNode(y, 'a', { outputs: [{ key: 'ok', type: 'boolean', required: false }] })
    expect(doc(removed).nodes.d.conditions.map((c: { when: { context: string } }) => c.when.context)).toEqual(['a.ok', 'z.ok'])
    const cleared = updateNode(y, 'a', { outputs: [] })
    expect(doc(cleared).nodes.d.conditions.map((c: { when: { context: string } }) => c.when.context)).toEqual(['z.ok'])
    expect(countContextRefs(y, 'a', 'ok')).toBe(1)
    expect(countContextRefs(y, 'a', 'none')).toBe(0)
  })

  // 조건이 모두 빠지면 빈 conditions: [] 를 남기지 않는다
  it('updateNode_outputs_removeLastRef_dropsEmptyConditions', () => {
    const y = 'nodes:\n  a:\n    type: agent_task\n    outputs:\n      ok: { type: boolean }\n  d:\n    type: decision\n    conditions:\n      - { when: { context: a.ok, equals: true }, to: b }\n    default: b\n  b: { type: end }\n'
    const out = updateNode(y, 'a', { outputs: [] })
    expect(doc(out).nodes.d).toEqual({ type: 'decision', default: 'b' })
  })

  // 리뷰 후속 — 정수 꼴 키가 있어도 패널 줄은 문서 순서라, 자리로 가리는 이름 바뀜이 엉뚱한 값을 고치지 않는다
  it('readNodeDetail_outputs_documentOrder_renameHitsRightPair', () => {
    const y = 'nodes:\n  a:\n    type: agent_task\n    outputs:\n      ok: { type: boolean }\n      1: { type: string }\n  d:\n    type: decision\n    conditions:\n      - { when: { context: a.ok, equals: true }, to: b }\n  b: { type: end }\n'
    const detail = readNodeDetail(y, 'a')!
    expect(detail.outputs.map((o) => o.key)).toEqual(['ok', '1'])
    const out = updateNode(y, 'a', { outputs: detail.outputs.map((o) => (o.key === '1' ? { ...o, key: 'x' } : o)) })
    expect(Object.keys(doc(out).nodes.a.outputs)).toEqual(['ok', 'x'])
    expect(doc(out).nodes.d.conditions[0].when.context).toBe('a.ok')
  })
})

// WP-2040 최종 리뷰 finding 회귀 — 원문 병합 층(sourcePreserve)의 결함마다 한 건
describe('graphYaml 최종 리뷰(앞 라운드) finding', () => {
  // finding 1 — 블록 맵 첫 키를 지워도 남는 줄의 들여쓰기는 제자리다(접두에 실린 첫 줄 들여쓰기 + 항목 들여쓰기 이중 붙음 방지)
  it('graphYaml_updateNode_결과맵첫항목을지워도남는줄은제자리다', () => {
    const detail = readNodeDetail(SPEC, 'triage')!
    const out = updateNode(SPEC, 'triage', { outcomes: detail.outcomes.filter((o) => o.key !== 'need_plan') })
    expect(out).toContain(CANARY)
    expect(out).not.toContain('need_plan')
    const ready = out.split('\n').find((l) => l.includes('ready:'))
    expect(ready).toBe('      ready:     { to: dev,   assignTo: developer }') // 들여쓰기 6칸·정렬 공백까지 원문 그대로
    expect(parse(out).nodes.triage.outcomes).toEqual({ ready: { to: 'dev', assignTo: 'developer' } })
  })

  // finding 1 — nodes 맵 첫 노드(멀티라인 블록 생존자가 뒤에)를 지워도 전체 dump 로 떨어지지 않는다
  it('graphYaml_removeNode_노드맵첫항목을지워도남는블록은원문그대로', () => {
    const out = removeNode(SPEC, 'start')
    expect(out).toContain(CANARY) // dump 대체면 정렬 공백이 지워진다
    expect(out).toContain('  triage:\n    type: agent_task\n    name: 분류')
    expect(out).not.toContain('  start:   { type: start }')
    expect(parse(out).nodes.start).toBeUndefined()
  })

  // finding 2 — 흐름 목록에서 항목을 빼거나 다른 목록으로 바꿔도 원문 병합이 null 로 떨어지지 않는다(전문 재직렬화 아님)
  it('graphYaml_updateNode_requires흐름목록은그줄만바뀐다', () => {
    const y = SPEC.replace('    role: lead\n', '    role: lead\n    requires: [one, two]\n')
    const del = updateNode(y, 'triage', { requires: ['one'] }) // 항목 하나 제거
    expect(del).toContain(CANARY)
    expect(lineDiff(y, del)).toEqual([['    requires: [one, two]', '    requires: [one]']])
    const set = updateNode(y, 'triage', { requires: ['one', 'three'] }) // 다른 목록으로 교체
    expect(set).toContain(CANARY)
    expect(lineDiff(y, set)).toEqual([['    requires: [one, two]', '    requires: [one, three]']])
    expect(parse(del).nodes.triage.requires).toEqual(['one'])
    expect(parse(set).nodes.triage.requires).toEqual(['one', 'three'])
  })

  // finding 3 — 새로 끼운 항목도 흐름 표기 그대로 한 줄이다(블록 여러 줄로 흩어지지 않는다)
  it('graphYaml_새로끼운결과와requires는흐름한줄이다', () => {
    const out = connectOutcome(SPEC, 'triage', 'fresh', 'done')
    expect(out).toContain('      fresh: { to: done }') // 이웃 결과(`ready:     { … }`)와 같은 한 줄 표기
    expect(out).toContain(CANARY)
    expect(parse(out).nodes.triage.outcomes.fresh).toEqual({ to: 'done' })
    const r = updateNode(SPEC, 'triage', { requires: ['one'] })
    expect(r).toContain('    requires: [one]')
    expect(r).toContain(CANARY)
    expect(parse(r).nodes.triage.requires).toEqual(['one'])
  })
})

// WP-2040 최종 리뷰(마지막 라운드) finding 1~6 — 위 describe 는 앞 라운드 finding 번호를 쓰므로 새로 나눈다
describe('graphYaml 최종 리뷰(마지막 라운드) finding 1~6', () => {
  /** flow 한 줄 outputs 를 항목 위 주석이 달린 블록 맵으로 바꾼 SPEC — 이름 바뀜·추가 시 주석 보존을 겨운다. */
  const SPEC_BLOCK_OUTPUTS = SPEC.replace(
    '    outputs: { planDoc: { type: url, required: true } }   # 나갈 때 꼭 내놓을 값(검증기)',
    '    outputs:\n      # 문서 주소\n      planDoc: { type: url, required: true }\n      # 메모\n      memo: { type: string }',
  )

  // finding 1 — 결과 키 이름만 바꾸면 원문 자리에 키만 바뀐다(정렬 공백 픽스처라 전문 dump 면 canary 가 지워진다)
  it('graphYaml_updateNode_결과키이름만바꿔도정렬공백은남는다', () => {
    const out = updateNode(SPEC, 'plan', { outputs: [{ key: 'planDoc2', type: 'url', required: true }] })
    expect(out).toContain(CANARY)
    const a = SPEC.split('\n')
    const b = out.split('\n')
    expect(b).toHaveLength(a.length)
    const changed = b.filter((l, i) => l !== a[i])
    expect(changed).toHaveLength(1) // diff 는 outputs 줄 하나뿐이다(이슈 완료 기준)
    expect(changed[0]).toContain('outputs: { planDoc2: { type: url, required: true } }')
    expect(changed[0]).toContain('# 나갈 때 꼭 내놓을 값(검증기)') // 줄 끝 주석 간격까지 원문 자리
    expect(parse(out).nodes.plan.outputs).toEqual({ planDoc2: { type: 'url', required: true } })
  })

  // finding 2 — 같은 rename 시나리오를 정렬 공백 픽스처(SPEC)로도 돈다(이전엔 FIXTURE 만 써 dump 경로로도 통과했다)
  it('graphYaml_updateNode_블록형결과맵에서이름바꾸기도원문병합이된다', () => {
    const out = updateNode(SPEC_BLOCK_OUTPUTS, 'plan', { outputs: [
      { key: 'planDoc2', type: 'url', required: true },
      { key: 'memo', type: 'string', required: false },
    ] })
    expect(out).toContain(CANARY)
    expect(out).toContain('      # 문서 주소\n      planDoc2:') // 항목 위 주석은 그 자리에
    expect(out).toContain('      # 메모\n      memo:')
    expect(out).not.toContain('extra')
    expect(parse(out).nodes.plan.outputs).toEqual({
      planDoc2: { type: 'url', required: true },
      memo: { type: 'string' },
    })
  })

  // finding 3 — 이슈 재현 진입점: 여러 노드를 한 번에 끌어도 diff 는 layout 줄 하나뿐이다
  it('graphYaml_이슈재현_여러노드를끌어도diff는layout뿐', () => {
    const out = moveManyFromDrag(SPEC, [
      { id: 'triage', position: { x: 120.4, y: 30.6 } },
      { id: 'plan', position: { x: 400, y: 10 } },
    ])
    expect(out).toContain(CANARY)
    const a = SPEC.split('\n')
    expect(out.split('\n')).toHaveLength(a.length)
    expect(out.split('\n').filter((l, i) => l !== a[i])).toHaveLength(1)
    expect(parse(out).layout).toEqual({ triage: { x: 120, y: 31 }, plan: { x: 400, y: 10 } })
  })

  // finding 3 — 자동 정렬도 layout 줄 하나만 바꾸고 나머지는 원문이다
  it('graphYaml_이슈재현_자동정렬도diff는layout뿐', () => {
    const out = autoLayout(SPEC)
    expect(out).toContain(CANARY)
    const a = SPEC.split('\n')
    expect(out.split('\n')).toHaveLength(a.length)
    expect(out.split('\n').filter((l, i) => l !== a[i])).toHaveLength(1)
    // 좌표 값은 배치 알고리즘(graphLayout)에 따라 바뀌므로 숫자 좌표인지만 본다 — 이 테스트의 요점은 위의 줄 diff 하나다
    expect(parse(out).layout.triage).toEqual({ x: expect.any(Number), y: expect.any(Number) })
    expect(parse(out).layout.plan).toBeDefined() // 모든 노드 좌표가 한 줄 안에 들어간다
  })

  // finding 4 — 같은 편집에서 새로 만든 컨테이너는 자식 flow 표기 그대로 두 줄로 받친다(블록 여러 줄로 흩어지지 않는다)
  it('graphYaml_새로만든결과맵은흐름표기그대로두줄이다', () => {
    const y = SPEC.replace('    outcomes:\n      done: { to: plan_ok, assignTo: owner }\n', '')
    const g = parseWorkflowGraph(y)
    if ('error' in g) throw new Error(g.error)
    const out = connectFromFlow(y, g.graph, { source: 'plan', target: 'dev' }).yaml
    expect(out).toContain(CANARY)
    expect(out).toContain('    outcomes:\n      done: { to: dev }') // 3~4 줄로 흩어지지 않는다
    expect(parse(out).nodes.plan.outcomes).toEqual({ done: { to: 'dev' } })
    // ask 도 결과 칸을 새로 만들 때 한 줄로 남는다
    const ask = addAskPath(y, 'plan')
    expect(ask).toContain(CANARY)
    expect(ask).toContain('    outcomes:\n      ask: { to: plan_ask')
    expect(parse(ask).nodes.plan.outcomes.ask.to).toBe('plan_ask')
  })

  // finding 5 — 한 패치에 "키 이름 바꾸기 + 추가" 가 같이 와도 항목 위 주석이 유실되지 않는다
  it('graphYaml_updateNode_이름바꾸기와추가를한번에해도위주석이남는다', () => {
    const out = updateNode(SPEC_BLOCK_OUTPUTS, 'plan', { outputs: [
      { key: 'planDoc2', type: 'url', required: true },
      { key: 'memo', type: 'string', required: false },
      { key: 'extra', type: 'number', required: false },
    ] })
    expect(out).toContain(CANARY)
    expect(out).toContain('      # 문서 주소\n      planDoc2:')
    expect(out).toContain('      # 메모\n      memo:')
    expect(out).toContain('      extra: { type: number }') // 추가 항목은 이웃 6칸에 끼워진다
    expect(parse(out).nodes.plan.outputs).toEqual({
      planDoc2: { type: 'url', required: true },
      memo: { type: 'string' },
      extra: { type: 'number' },
    })
  })
})

// WP-2040 6번 코드 리뷰 — 위 describe 들은 앞 라운드 finding 번호를 쓰므로 새로 나눈다.
// 완료 기준: 그래프 편집 후 layout 관련 줄만 바뀌고 손대지 않은 줄은 글자 그대로다(줄 diff 로 고정).
describe('graphYaml 결과·출력 표시 이름(WP-2158)', () => {
  const Y = [
    'nodes:',
    '  a:',
    '    type: human_task',
    '    outcomes:',
    '      approve: { to: b, name: 승인 }  # 승인 주석',
    '      go: { to: b }',
    '    outputs:',
    '      url: { type: url, name: 주소 }',
    '  b:',
    '    type: end',
    '',
  ].join('\n')
  const detailOf = (y: string) => readNodeDetail(y, 'a')!
  it('parseWorkflowGraph_outcomeEdgeLabel_usesName_keepsKeyBasedId', () => {
    const g = (parseWorkflowGraph(Y) as { graph: WorkflowGraph }).graph
    const e = g.edges.filter((x) => x.from === 'a')
    expect(e.map((x) => x.label)).toEqual(['승인', 'go'])
    expect(e[0].id).toContain('approve')
  })
  it('readNodeDetail_readsNames', () => {
    expect(detailOf(Y).outcomes[0].name).toBe('승인')
    expect(detailOf(Y).outcomes[1].name).toBeUndefined()
    expect(detailOf(Y).outputs[0].name).toBe('주소')
  })
  it('updateNode_outcomeName_writesAndRemoves', () => {
    const d = detailOf(Y)
    const w1 = updateNode(Y, 'a', { outcomes: d.outcomes.map((o) => (o.key === 'approve' ? { ...o, name: '반려' } : o)) })
    expect(doc(w1).nodes.a.outcomes.approve.name).toBe('반려')
    expect(w1).toContain('# 승인 주석')
    const w2 = updateNode(Y, 'a', { outcomes: d.outcomes.map((o) => (o.key === 'approve' ? { ...o, name: '' } : o)) })
    expect(doc(w2).nodes.a.outcomes.approve).toEqual({ to: 'b' })
    expect(w2).toContain('# 승인 주석')
    const w3 = updateNode(Y, 'a', { outcomes: d.outcomes.map((o) => (o.key === 'go' ? { ...o, name: '이동' } : o)) })
    expect(doc(w3).nodes.a.outcomes.go.name).toBe('이동')
  })
  it('updateNode_outputName_writesAndRemoves', () => {
    const d = detailOf(Y)
    const w1 = updateNode(Y, 'a', { outputs: d.outputs.map((o) => ({ ...o, name: '링크' })) })
    expect(doc(w1).nodes.a.outputs.url).toEqual({ type: 'url', name: '링크' })
    const w2 = updateNode(Y, 'a', { outputs: d.outputs.map((o) => ({ ...o, name: '' })) })
    expect(doc(w2).nodes.a.outputs.url).toEqual({ type: 'url' })
  })
})

describe('graphYaml 6번 코드 리뷰', () => {
  // Important 1 — 빈 흐름 맵(layout: {})에 항목을 넣어도 전문 재직렬화로 떨어지지 않는다.
  // (허용 쪽: 원문이 흐름 자리면 추가 결과도 흐름 한 줄 — 계획 Task 5 Step 3 약속.
  //  위 '빈흐름맵에좌표를넣어도유효하다' 단언은 유효성만 봐 이 약속의 공백을 가렸다.)
  it('graphYaml_빈흐름맵layout에좌표넣어도나머지줄은원문이다', () => {
    const y = SPEC.replace('layout: { triage: { x: 200, y: 0 } }      # 그래프 편집기 좌표(선택)',
      'layout: {}      # 그래프 편집기 좌표(선택)')
    const out = moveNode(y, 'triage', 260, 40)
    expect(out).toContain(CANARY) // 정렬 공백 픽스처가 살아있다(전문 dump 면 지워진다)
    const diff = lineDiff(y, out)
    expect(diff).toHaveLength(1) // 바뀐 줄은 layout 하나뿐이다
    expect(diff[0][0]).toBe('layout: {}      # 그래프 편집기 좌표(선택)')
    expect(diff[0][1]).toBe('layout: { triage: { x: 260, y: 40 } }      # 그래프 편집기 좌표(선택)') // 줄 끝 주석 간격까지 원문 자리
    expect(parse(out).layout).toEqual({ triage: { x: 260, y: 40 } })
  })

  // Important 1 — 같은 약속을 outputs: {} 에 값 추가로도 고정한다(리뷰 실측 68 줄 재작성 자리)
  it('graphYaml_빈흐름맵outputs에값더해도나머지줄은원문이다', () => {
    const y = SPEC.replace('    outputs: { planDoc: { type: url, required: true } }   # 나갈 때 꼭 내놓을 값(검증기)',
      '    outputs: {}   # 나갈 때 꼭 내놓을 값(검증기)')
    const out = updateNode(y, 'plan', { outputs: [{ key: 'planDoc', type: 'url', required: true }] })
    expect(out).toContain(CANARY)
    const diff = lineDiff(y, out)
    expect(diff).toHaveLength(1)
    expect(diff[0][0]).toBe('    outputs: {}   # 나갈 때 꼭 내놓을 값(검증기)')
    expect(diff[0][1]).toBe('    outputs: { planDoc: { type: url, required: true } }   # 나갈 때 꼭 내놓을 값(검증기)')
    expect(parse(out).nodes.plan.outputs).toEqual({ planDoc: { type: 'url', required: true } })
  })

  // 재반려 finding 3 — removeNode 가 start 목록을 비게 하면 필수 키 start 를 통째로 지우지 않고
  // `start: []` 로 남긴다(키가 없으면 발행 검증이 거부된다). 나머지 줄은 글자 그대로여야 한다(공백까지 비교)
  it('graphYaml_removeNode_start목록이비면빈목록으로남고나머지줄은원문이다', () => {
    const y = `schema: genia/workflow@1
roles:
  lead:      { name: 팀장,   members: [teamleader@iacloud.kr] }
nodes:
  start:   { type: start }
  a:       { type: end }
  b:       { type: agent_task, name: 남는 노드 }
start:                       # start 노드에서 나가는 자동 연결
  - { when: { assigneeRole: lead },   to: a }
  - { when: { assigneeRole: owner },  to: a }
layout: { b: { x: 3, y: 4 } }      # 그래프 편집기 좌표(선택)
`
    const out = removeNode(y, 'a')
    // 기대값 = 원문에서 항목 두 줄만 빈 목록(`[]`)으로 바꾼 것 — 나머지는 글자 그대로여야 한다
    const expected = y
      .replace('  a:       { type: end }\n', '')
      .replace(
        'start:                       # start 노드에서 나가는 자동 연결\n  - { when: { assigneeRole: lead },   to: a }\n  - { when: { assigneeRole: owner },  to: a }\n',
        'start:                       # start 노드에서 나가는 자동 연결\n  []\n',
      )
    expect(out).toBe(expected)
    expect(out).toContain(CANARY)
    expect(out).toContain('layout: { b: { x: 3, y: 4 } }      # 그래프 편집기 좌표(선택)')
    const d = parse(out)
    expect(d.start).toEqual([]) // 필수 키라 비어도(`start: []`) 칸째 지우지 않는다
    expect(d.nodes.a).toBeUndefined()
    expect(d.nodes.b).toBeDefined()
    expect(d.layout).toEqual({ b: { x: 3, y: 4 } })
  })

  // Minor 3 — CRLF 원문에 새 항목을 넣어도 개행이 섞이지 않는다(bare LF 한 줄이면 편집기·diff 가 갈라 읽는다)
  it('graphYaml_CRLF원문에새줄을넣어도개행이섞이지않는다', () => {
    const y = SPEC.replace(/\n/g, '\r\n')
    const out = updateNode(y, 'triage', { requires: ['one'] })
    expect(out).toContain(CANARY)
    expect(/\n/.test(out.replace(/\r\n/g, ''))).toBe(false) // CRLF 말고 다른 개행이 하나도 없다
    expect(parse(out).nodes.triage.requires).toEqual(['one'])
    // 삽입한 줄 하나만 늘고 나머지는 원문 그대로다(줄 수 비교는 개행이 달라 길이 비교로만)
    expect(out.split('\r\n')).toHaveLength(y.split('\r\n').length + 1)
    expect(out).toContain('    requires: [one]\r\n')
  })

  // 재반려 finding 6 — 빈 `nodes: {}` 템플릿에 노드를 넣으면 한 줄에 못 끼우는 블록 값 때문에
  // 병합이 거부돼 전문 정규화 dump 로 떨어졌다(머리 주석·정렬 공백까지 바뀐다)
  it('graphYaml_addNode_빈nodes플로우맵에도노드블록을세우고원문줄은남는다', () => {
    const y = 'schema: genia/workflow@1   # 머리 주석\nnodes: {}   # 비어 있는 노드 맵\n'
    const r = addNode(y, 'agent_task', { x: 0, y: 0 })
    expect(r.key).not.toBe('')
    // 손대지 않은 머리 줄은 글자 그대로, `nodes` 키 줄의 주석은 키 줄에 남고 값은 아래 블록으로 세워진다
    expect(r.yaml).toBe(
      `schema: genia/workflow@1   # 머리 주석\nnodes:   # 비어 있는 노드 맵\n  ${r.key}:\n    type: agent_task\n    name: 새 AI 작업\nlayout:\n  ${r.key}: { x: 0, y: 0 }\n`,
    )
    const d = parse(r.yaml)
    expect(d.nodes[r.key]).toEqual({ type: 'agent_task', name: '새 AI 작업' })
    expect(d.layout).toEqual({ [r.key]: { x: 0, y: 0 } })
  })

  // 재반려 — 같이 고칠 것: 빈 `outcomes: {}` 에 결과를 이어도 한 줄로 남아 dump 로 떨어지지 않는다
  it('graphYaml_updateNode_빈outcomes에결과를이으면흐름으로남는다', () => {
    const y = 'schema: genia/workflow@1\nnodes:\n  a:\n    type: decision\n    outcomes: {}\n  b: { type: end }\n'
    const out = updateNode(y, 'a', {
      outcomes: [{ key: 'done', to: 'b', requireComment: false }],
    })
    expect(out).toContain('    outcomes: { done: { to: b } }') // 한 줄 흐름으로 이어 붙는다(전문 재직렬화 아님)
    expect(out).toContain('  b: { type: end }') // 손대지 않은 줄은 글자 그대로
    expect(parse(out).nodes.a.outcomes).toEqual({ done: { to: 'b' } })
  })

  // WP-2091 — 서랍이 읽고 쓰는 onError·shared
  const ON_ERROR = `nodes:
  a:
    type: agent_task
    onError:
      to: fix   # 오류 처리
      assignTo: lead
  fix: { type: end }
  b: { type: end }
`

  it('readNodeDetail_readsOnError', () => {
    expect(readNodeDetail(ON_ERROR, 'a')?.onError).toEqual({ to: 'fix', assignTo: 'lead' })
  })

  it('updateNode_onError_changesToKeepsAssignTo', () => {
    const out = updateNode(ON_ERROR, 'a', { onError: 'b' })
    expect(out).toContain('      to: b   # 오류 처리')
    expect(out).toContain('      assignTo: lead')
    expect(parse(out).nodes.a.onError).toEqual({ to: 'b', assignTo: 'lead' })
  })

  it('updateNode_onErrorNull_removes', () => {
    const out = updateNode(ON_ERROR, 'a', { onError: null })
    expect(parse(out).nodes.a.onError).toBeUndefined()
  })

  it('updateNode_onError_createsWhenMissing', () => {
    const out = updateNode(ON_ERROR, 'b', { onError: 'fix' })
    expect(parse(out).nodes.b.onError).toEqual({ to: 'fix' })
  })

  it('updateNode_onError_nonMap_returnsInput', () => {
    const y = 'nodes:\n  a: { type: agent_task, onError: fix }\n  fix: { type: end }\n'
    expect(updateNode(y, 'a', { onError: 'fix' })).toBe(y)
  })

  it('updateNode_onErrorNull_withoutOnError_returnsInput', () => {
    expect(updateNode(ON_ERROR, 'b', { onError: null })).toBe(ON_ERROR)
  })

  // 리뷰 후속 ① — 표시자 뒤에 단 줄 끝 주석(`instructions: |   # 설명`)이 값만 바꾸면 함께 사라졌다
  it('graphYaml_updateNode_블록스칼라머리줄주석은값을바꿔도남는다', () => {
    const y =
      'schema: genia/workflow@1\nnodes:\n  a:\n    type: agent_task\n    name: 작업\n    instructions: |   # 설명\n      원래 줄\n    outcomes:\n      done: { to: b }\n  b: { type: end }\n'
    const out = updateNode(y, 'a', { instructions: '바뀐 줄\n' })
    expect(out).toContain('instructions: |   # 설명') // 머리 줄 표시자 뒤 주석이 그대로다
    expect(out).not.toContain('원래 줄')
    expect(lineDiff(y, out)).toEqual([['      원래 줄', '      바뀐 줄']]) // 바뀐 값 줄 하나뿐이다
    expect(doc(out).nodes.a.instructions).toBe('바뀐 줄\n')
    // 표시자가 사라지는 자리(한 줄짜리 값)에서도 주석은 잃지 않는다
    const one = updateNode(y, 'a', { instructions: '한 줄' })
    expect(one).toContain('instructions: 한 줄   # 설명')
    expect(doc(one).nodes.a.instructions).toBe('한 줄')
  })

  // 리뷰 후속 ② — 결과 하나의 키만 바꾸면 자리 대응이 없어(설명 안 된 추가·삭제 1:1) 병합이 거부되고
  // 전문 정규화 dump 로 떨어져 손대지 않은 줄의 정렬 공백까지 다시 써졌다
  it('graphYaml_updateNode_결과키를바꾸면바꾼줄하나만바뀐다', () => {
    const out = updateNode(SPEC, 'plan', { outcomes: [{ key: 'done2', to: 'plan_ok', assignTo: 'owner', requireComment: false }] })
    expect(lineDiff(SPEC, out)).toEqual([['      done: { to: plan_ok, assignTo: owner }', '      done2: { to: plan_ok, assignTo: owner }']])
    expect(out).toContain(CANARY) // dump 대체면 정렬 공백이 지워진다
    expect(out.split('\n')).toHaveLength(SPEC.split('\n').length)
    expect(doc(out).nodes.plan.outcomes).toEqual({ done2: { to: 'plan_ok', assignTo: 'owner' } })
  })

  // 리뷰 후속 ③ — outcomes 없는 노드의 `ask:` 줄임 표기에 질문 경로를 더하면 노드 맵에서 키 하나가
  // 없어지고 하나가 생겨 같은 이유로 전문 dump 로 떨어졌다 — ask 자리에 outcomes 를 갈아 끼운다
  it('graphYaml_addAskPath_outcomes없는줄임표기ask는자리에서outcomes로바뀐다', () => {
    const y = `schema: genia/workflow@1
roles:
  lead:      { name: 팀장,   members: [teamleader@iacloud.kr] }

nodes:
  a:
    type: agent_task
    name: 작업
    role: owner
    ask: { role: owner }   # 줄임 표기
  b: { type: end }

layout:
  a: { x: 0, y: 0 }
`
    const out = addAskPath(y, 'a')
    expect(out).toContain(CANARY) // 손대지 않은 roles 줄의 정렬 공백이 그대로다
    expect(out).toContain('      ask: { to: a_ask, assignTo: owner, requireComment: true }   # 줄임 표기')
    expect(out).not.toContain('    ask: { role: owner }')
    const d = doc(out)
    expect(d.nodes.a.ask).toBeUndefined()
    expect(d.nodes.a.outcomes.ask).toEqual({ to: 'a_ask', assignTo: 'owner', requireComment: true })
    expect(d.nodes.a_ask).toEqual({
      type: 'human_task',
      name: '작업 질문 답변',
      role: 'owner',
      returnTo: 'a',
      outcomes: { answered: { to: 'a', assignTo: 'keep', requireComment: true } },
    })
  })

  // 리뷰 후속 ③-2 — 위 자리 교체가 개행·들여쓰기 구조를 따라야 한다:
  // CRLF 원문에 끼우는 줄이 bare LF 면 편집기·diff 가 갈라 읽고, ask 자리 위 빈 줄·주석 줄을
  // 들여쓰기 기준으로 삼으면 본문이 0칸에 서 깨진다. 둘 다 전문 dump 로 떨어졌었다.
  it('graphYaml_addAskPath_CRLF원문에서ask를펼쳐도개행이섞이지않는다', () => {
    const y = ASK_FIXTURE.replace(/\n/g, '\r\n')
    const out = addAskPath(y, 'a')
    const bare = out.replace(/\r\n/g, '') // CRLF 를 빼고 남는 개행 = 섞인 개행
    expect(bare).not.toContain('\n')
    expect(bare).not.toContain('\r')
    expect(out).toContain(CANARY)
    expect(doc(out).nodes.a.outcomes.ask).toEqual({ to: 'a_ask', assignTo: 'owner', requireComment: true })
  })

  it('graphYaml_addAskPath_블록형ask와_ask위빈줄도자리에서만바뀐다', () => {
    // 블록 값 range 는 개행까지 삼킨다 — 새 항목이 줄 끝으로 마감하지 않으면 `}  b:` 가 한 줄로 붙는다
    const block = ASK_FIXTURE.replace('    ask: { role: owner }   # 줄임 표기', '    ask:\n      role: owner')
    const blockOut = addAskPath(block, 'a')
    expect(blockOut).toContain(CANARY)
    expect(blockOut).toContain('    outcomes:\n      ask: { to: a_ask, assignTo: owner, requireComment: true }\n  b: { type: end }')
    expect(doc(blockOut).nodes.a.outcomes.ask).toEqual({ to: 'a_ask', assignTo: 'owner', requireComment: true })

    // ask 줄 위 빈 줄은 항목 구역에 딸리고, 본문은 키가 선 칸 아래로만 받는다
    const blank = ASK_FIXTURE.replace('    ask:', '\n    ask:')
    const blankOut = addAskPath(blank, 'a')
    expect(blankOut).toContain(CANARY)
    expect(blankOut).toContain('    role: owner\n\n    outcomes:\n      ask: { to: a_ask')
    expect(blankOut).not.toContain('\n\n  b: { type: end }')
    expect(doc(blankOut).nodes.a.outcomes.ask).toEqual({ to: 'a_ask', assignTo: 'owner', requireComment: true })
  })
})

describe('graphYaml 시작 단계 편집(WP-2179)', () => {
  const FLOW = [
    'nodes:',
    '  start: { type: start }',
    '  plan: { type: agent_task }',
    '  develop: { type: agent_task }',
    'start:',
    '  - { when: { assigneeRole: dev }, to: develop } # 개발자',
    '  - { when: { assigneeRole: pm }, to: plan }',
    '  - { when: { assigneeRole: qa }, to: plan }',
    '',
  ].join('\n')
  const WITH_CONTEXT = FLOW.replace('  - { when: { assigneeRole: qa }, to: plan }', '  - { when: { context: x, equals: y }, to: plan, note: keep }')

  it('readStartSteps_readsRoleAndTo', () => {
    expect(readStartSteps(FLOW)).toEqual([
      { index: 0, role: 'dev', to: 'develop', kind: 'role' },
      { index: 1, role: 'pm', to: 'plan', kind: 'role' },
      { index: 2, role: 'qa', to: 'plan', kind: 'role' },
    ])
    expect(readStartSteps('nodes: {}')).toEqual([])
  })

  it('readStartSteps_contextEntryIsOther', () => {
    expect(readStartSteps(WITH_CONTEXT)[2]).toEqual({ index: 2, to: 'plan', kind: 'other' })
  })

  it('라벨 조건을 목록의 순서대로 읽으며 YAML에 적힌 값을 보존한다', () => {
    const yaml = FLOW.replace('{ assigneeRole: pm }', '{ issueLabel: "  Old Label  " }')
    expect(readStartSteps(yaml)).toEqual([
      { index: 0, role: 'dev', to: 'develop', kind: 'role' },
      { index: 1, issueLabel: '  Old Label  ', to: 'plan', kind: 'label' },
      { index: 2, role: 'qa', to: 'plan', kind: 'role' },
    ])
  })

  it.each(['2026', 'true', '1.50'])('따옴표 없는 라벨 %s의 원문을 읽는다', (name) => {
    const yaml = FLOW.replace('{ assigneeRole: pm }', `{ issueLabel: ${name} }`)

    expect(readStartSteps(yaml)[1]).toEqual({ index: 1, issueLabel: name, to: 'plan', kind: 'label' })
  })

  it.each(['2026', 'true', '1.50'])('따옴표 없는 라벨 %s를 다른 라벨로 바꾼다', (name) => {
    const yaml = FLOW.replace('{ assigneeRole: pm }', `{ issueLabel: ${name}, note: keep }`)

    const updated = updateStartStep(yaml, 1, { issueLabel: '새 라벨' })

    expect(parse(updated).start[1]).toEqual({ when: { issueLabel: '새 라벨', note: 'keep' }, to: 'plan' })
  })

  it('도착 노드를 바꿀 때 따옴표 없이 적은 숫자 라벨의 원문을 유지한다', () => {
    const yaml = FLOW.replace('{ assigneeRole: pm }', '{ issueLabel: +0012 }')

    const updated = updateStartStep(yaml, 1, { to: 'develop' })

    expect(readStartSteps(updated)[1]).toEqual({ index: 1, issueLabel: '+0012', to: 'develop', kind: 'label' })
  })

  it('새 라벨 조건을 기존 시작 단계 끝에 추가한다', () => {
    const next = addStartStep(FLOW, { issueLabel: 'AI 개발팀' }, 'plan')
    expect(parse(next).start).toEqual([
      { when: { assigneeRole: 'dev' }, to: 'develop' },
      { when: { assigneeRole: 'pm' }, to: 'plan' },
      { when: { assigneeRole: 'qa' }, to: 'plan' },
      { when: { issueLabel: 'AI 개발팀' }, to: 'plan' },
    ])
  })

  it('조건 종류를 바꿀 때 이전 조건 키를 지우고 모르는 키는 보존한다', () => {
    const yaml = FLOW.replace('{ assigneeRole: pm }', '{ assigneeRole: pm, note: keep }')
    const labeled = updateStartStep(yaml, 1, { issueLabel: 'AI 개발팀' })
    expect(parse(labeled).start[1]).toEqual({ when: { issueLabel: 'AI 개발팀', note: 'keep' }, to: 'plan' })
    const typed = updateStartStep(labeled, 1, { issueType: '버그' })
    expect(parse(typed).start[1]).toEqual({ when: { issueType: '버그', note: 'keep' }, to: 'plan' })
  })

  it('알 수 없는 라벨 조건의 도착 노드를 바꿔도 라벨 값이 유지된다', () => {
    const yaml = FLOW.replace('{ assigneeRole: pm }', '{ issueLabel: "  Old Label  " }')
    const next = updateStartStep(yaml, 1, { to: 'develop' })
    expect(readStartSteps(next)[1]).toEqual({ index: 1, issueLabel: '  Old Label  ', to: 'develop', kind: 'label' })
    expect(parse(next).start[1]).toEqual({ when: { issueLabel: '  Old Label  ' }, to: 'develop' })
  })

  it('updateStartStep_changesToKeepingOthersAndComment', () => {
    const next = updateStartStep(FLOW, 1, { to: 'develop' })
    expect(readStartSteps(next).map((s) => s.to)).toEqual(['develop', 'develop', 'plan'])
    expect(next).toContain('# 개발자')
  })

  it('updateStartStep_roleOnOtherIsIgnored_andKeepsExtraKeys', () => {
    expect(updateStartStep(WITH_CONTEXT, 2, { role: 'dev' })).toBe(WITH_CONTEXT)
    expect(updateStartStep(WITH_CONTEXT, 2, { issueLabel: 'AI 개발팀' })).toBe(WITH_CONTEXT)
    const next = updateStartStep(WITH_CONTEXT, 2, { to: 'develop' })
    expect(next).toContain('note: keep')
    expect(next).toContain('context: x')
    expect(readStartSteps(next)[2]).toMatchObject({ kind: 'other', to: 'develop' })
  })

  it('updateStartStep_changesRole', () => {
    expect(readStartSteps(updateStartStep(FLOW, 0, { role: 'qa' }))[0]).toMatchObject({ role: 'qa', to: 'develop' })
  })

  it('moveStartStep_edgesStayAndSwapWorks', () => {
    expect(moveStartStep(FLOW, 0, -1)).toBe(FLOW)
    expect(moveStartStep(FLOW, 2, 1)).toBe(FLOW)
    expect(readStartSteps(moveStartStep(FLOW, 0, 1)).map((s) => s.role)).toEqual(['pm', 'dev', 'qa'])
  })

  it('removeStartStep_removesOneAndLastKeepsEmptyList', () => {
    expect(readStartSteps(removeStartStep(FLOW, 1)).map((s) => s.role)).toEqual(['dev', 'qa'])
    let y = FLOW
    for (let i = 0; i < 3; i += 1) y = removeStartStep(y, 0)
    expect(parse(y).start).toEqual([]) // 키는 남고 빈 목록
    expect(readStartSteps(y)).toEqual([])
  })

  it('contextEntry_survivesAddUpdateMove', () => {
    let y = addStartStep(WITH_CONTEXT, 'qa', 'plan')
    y = updateStartStep(y, 0, { to: 'plan' })
    y = moveStartStep(y, 2, -1)
    const steps = readStartSteps(y)
    expect(steps).toHaveLength(4)
    expect(steps.filter((s) => s.kind === 'other')).toHaveLength(1)
    expect(y).toContain('note: keep')
  })
})

describe('graphYaml 출력 추가(WP-2179)', () => {
  it('addOutput_emptyNode_addsValue1NamedValue1', () => {
    const yaml = 'nodes:\n  dev: { type: agent_task } # 개발\n'
    const { yaml: next, key } = addOutput(yaml, 'dev')
    expect(key).toBe('value_1')
    expect(parse(next).nodes.dev.outputs).toEqual({ value_1: { type: 'string', name: '값 1' } })
    // 다른 칸·주석은 그대로
    expect(next).toContain('# 개발')
  })

  it('addOutput_takenKey_usesFirstFreeNumberForKeyAndName', () => {
    const yaml = 'nodes:\n  dev:\n    type: agent_task\n    outputs:\n      value_1: { type: url, required: true }\n'
    const { yaml: next, key } = addOutput(yaml, 'dev')
    expect(key).toBe('value_2')
    expect(parse(next).nodes.dev.outputs).toEqual({
      value_1: { type: 'url', required: true },
      value_2: { type: 'string', name: '값 2' },
    })
  })

  it('addOutput_keyGapAndOtherKeys_nameAndKeyShareFirstFreeNumber', () => {
    const yaml = 'nodes:\n  dev:\n    type: agent_task\n    outputs:\n      prUrl: { type: url }\n      value_1: { type: string }\n'
    const { yaml: next, key } = addOutput(yaml, 'dev')
    expect(key).toBe('value_2')
    expect(parse(next).nodes.dev.outputs.value_2).toEqual({ type: 'string', name: '값 2' })
  })

  it('addOutput_missingNode_keepsYaml', () => {
    const yaml = 'nodes:\n  dev: { type: agent_task }\n'
    expect(addOutput(yaml, 'nope').yaml).toBe(yaml)
  })
})

// WP-2179 리뷰 — 질문 결과를 있는 사람 노드로 잇는다(안전한 경우만). 줄임 표기는 역할을 assignTo 로 옮기고 그 자리에 outcomes 가 생기며 다른 줄은 그대로다
describe('connectAskOutcome', () => {
  const src = `nodes:
  work:
    type: agent_task
    ask: { role: owner }
  # 손대지 않는 주석
  help: { type: human_task, role: dev, returnTo: work }
  other: { type: human_task, role: owner, returnTo: work }
  pick: { type: decision, default: help }
`
  it('replacesShorthandWithOutcome_carriesRole_keepsOtherLines', () => {
    const out = connectAskOutcome(src, 'work', 'help')
    const d = parse(out)
    expect(d.nodes.work.outcomes.ask).toEqual({ to: 'help', assignTo: 'owner', requireComment: true })
    expect(d.nodes.work.ask).toBeUndefined()
    expect(out).toContain('  # 손대지 않는 주석\n  help: { type: human_task, role: dev, returnTo: work }\n')
  })
  it('noAsk_usesTargetRole', () => {
    const y = src.replace('    ask: { role: owner }\n', '')
    expect(parse(connectAskOutcome(y, 'work', 'help')).nodes.work.outcomes.ask).toEqual({ to: 'help', assignTo: 'dev', requireComment: true })
  })
  it('validAskToAnotherHuman_refuses', () => {
    const y = connectAskOutcome(src, 'work', 'other')
    expect(connectAskOutcome(y, 'work', 'help')).toBe(y)
  })
  it('brokenAsk_fixesToAndKeepsOtherFields', () => {
    const y = src.replace('    ask: { role: owner }\n', '    outcomes: { ask: { to: gone, assignTo: lead } }\n')
    expect(parse(connectAskOutcome(y, 'work', 'help')).nodes.work.outcomes.ask).toEqual({ to: 'help', assignTo: 'lead', requireComment: true })
  })
  // 단추 보이기와 편집 가드가 같은 술어를 쓴다 — 술어가 허락할 때만 고치고, 막을 때는 입력 그대로
  it('canConnectAskOutcome_matchesEditGuard', () => {
    for (const [from, to] of [['work', 'help'], ['pick', 'help'], ['nope', 'help'], ['work', 'pick']]) {
      expect(canConnectAskOutcome(src, from, to)).toBe(connectAskOutcome(src, from, to) !== src)
    }
    expect(canConnectAskOutcome(src, 'work', 'help')).toBe(true)
    expect(canConnectAskOutcome('nodes: [', 'work', 'help')).toBe(false)
  })
  it('decisionOrMissingNode_refuses', () => {
    expect(connectAskOutcome(src, 'pick', 'help')).toBe(src)
    expect(connectAskOutcome(src, 'nope', 'help')).toBe(src)
  })
})

describe('graphYaml 분기 조건 편집(WP-2181)', () => {
  /** 분류(출력 둘) → 분기(조건 둘·기본) — 주석과 모르는 키를 섞어 원문 보존을 겨눈다. */
  const Y = [
    'nodes:',
    '  classify:',
    '    type: agent_task',
    '    name: 분류',
    '    outputs:',
    '      size: { type: choice, name: 규모, options: [큼, 작음] }',
    '      hours: { type: number, name: 예상 시간 }',
    '    outcomes:',
    '      done: { to: pick }',
    '  pick:',
    '    type: decision',
    '    name: 분기',
    '    conditions:   # 분기 조건',
    '      # 큰 일',
    '      - { when: { context: classify.size, equals: 큼 }, to: plan }',
    '      - { when: { context: classify.hours, gte: 8 }, to: plan, note: keep }',
    '    default: end',
    '  plan: { type: agent_task, name: 기획 }',
    '  end: { type: end }',
    '',
  ].join('\n')
  const graph = (y: string) => {
    const r = parseWorkflowGraph(y)
    if ('error' in r) throw new Error(r.error)
    return r.graph
  }
  const changedLines = (a: string, b: string) => {
    const x = a.split('\n')
    const y = b.split('\n')
    return y.filter((l, i) => l !== x[i])
  }

  it('readDecisionConditions_옛equals와비교키를읽는다', () => {
    expect(readDecisionConditions(Y, 'pick')).toEqual([
      { index: 0, context: 'classify.size', op: 'equals', value: '큼', to: 'plan', kind: 'context' },
      { index: 1, context: 'classify.hours', op: 'gte', value: 8, to: 'plan', kind: 'context' },
    ])
  })

  it('readDecisionConditions_context가아닌항목은other', () => {
    const y = 'nodes:\n  d:\n    type: decision\n    conditions:\n      - { when: { assigneeRole: x }, to: b }\n      - { to: b }\n  b: { type: end }\n'
    expect(readDecisionConditions(y, 'd')).toEqual([
      { index: 0, to: 'b', kind: 'other' },
      { index: 1, to: 'b', kind: 'other' },
    ])
    expect(readDecisionConditions(y, 'nope')).toEqual([])
    expect(readDecisionConditions('nodes: [', 'd')).toEqual([])
  })

  it('addDecisionCondition_목록끝에더하고default는그대로', () => {
    const out = addDecisionCondition(Y, 'pick', { context: 'classify.size', op: 'equals', value: '작음', to: 'end' })
    expect(doc(out).nodes.pick.conditions[2]).toEqual({ when: { context: 'classify.size', equals: '작음' }, to: 'end' })
    expect(doc(out).nodes.pick.default).toBe('end')
    expect(out).toContain('      - { when: { context: classify.size, equals: 작음 }, to: end }')
    // 그 앞 줄은 원문 그대로
    expect(out.startsWith(Y.split('    default: end')[0])).toBe(true)
  })

  it('addDecisionCondition_조건칸이없으면default위에만든다', () => {
    const y = 'nodes:\n  d:\n    type: decision\n    default: b\n  b: { type: end }\n'
    const out = addDecisionCondition(y, 'd', { context: 'a.n', op: 'gte', value: 3, to: 'b' })
    expect(Object.keys(doc(out).nodes.d)).toEqual(['type', 'conditions', 'default'])
    expect(doc(out).nodes.d.conditions).toEqual([{ when: { context: 'a.n', gte: 3 }, to: 'b' }])
  })

  it('addDecisionCondition_비어있음비교는불리언값', () => {
    const out = addDecisionCondition(Y, 'pick', { context: 'classify.size', op: 'empty', to: 'end' })
    expect(doc(out).nodes.pick.conditions[2].when).toEqual({ context: 'classify.size', empty: true })
    expect(addDecisionCondition(Y, 'nope', { context: 'a.b', op: 'equals', value: 'x', to: 'end' })).toBe(Y)
  })

  it('updateDecisionCondition_비교를바꾸면이전키를지우고새키로', () => {
    const out = updateDecisionCondition(Y, 'pick', 0, { op: 'gte', value: 8 })
    expect(doc(out).nodes.pick.conditions[0]).toEqual({ when: { context: 'classify.size', gte: 8 }, to: 'plan' })
    // 값을 주지 않으면 있던 값을 새 키로 옮긴다
    const kept = updateDecisionCondition(Y, 'pick', 1, { op: 'lt' })
    expect(doc(kept).nodes.pick.conditions[1].when).toEqual({ context: 'classify.hours', lt: 8 })
    // empty 는 늘 불리언, null 값은 빈 글로 비운다
    expect(doc(updateDecisionCondition(Y, 'pick', 1, { op: 'empty', value: false })).nodes.pick.conditions[1].when).toEqual({ context: 'classify.hours', empty: false })
    expect(doc(updateDecisionCondition(Y, 'pick', 1, { op: 'empty' })).nodes.pick.conditions[1].when).toEqual({ context: 'classify.hours', empty: true })
    expect(doc(updateDecisionCondition(Y, 'pick', 0, { value: null })).nodes.pick.conditions[0].when).toEqual({ context: 'classify.size', equals: '' })
  })

  it('updateDecisionCondition_context·to·값만바꾸고다른키와주석은그대로', () => {
    const out = updateDecisionCondition(Y, 'pick', 1, { context: 'classify.size', to: 'end', value: 4 })
    expect(changedLines(Y, out)).toEqual(['      - { when: { context: classify.size, gte: 4 }, to: end, note: keep }'])
    // 범위 밖·other 항목의 비교 패치는 그대로
    expect(updateDecisionCondition(Y, 'pick', 5, { to: 'end' })).toBe(Y)
    const other = 'nodes:\n  d:\n    type: decision\n    conditions:\n      - { when: { assigneeRole: x }, to: b }\n  b: { type: end }\n'
    expect(updateDecisionCondition(other, 'd', 0, { op: 'gte', value: 1, context: 'a.b' })).toBe(other)
    expect(doc(updateDecisionCondition(other, 'd', 0, { to: 'c' })).nodes.d.conditions[0]).toEqual({ when: { assigneeRole: 'x' }, to: 'c' })
  })

  it('moveDecisionCondition_위아래·범위밖은그대로', () => {
    const down = moveDecisionCondition(Y, 'pick', 0, 1)
    expect(readDecisionConditions(down, 'pick').map((c) => (c.kind === 'context' ? c.context : undefined))).toEqual(['classify.hours', 'classify.size'])
    const up = moveDecisionCondition(down, 'pick', 1, -1)
    expect(readDecisionConditions(up, 'pick').map((c) => (c.kind === 'context' ? c.context : undefined))).toEqual(['classify.size', 'classify.hours'])
    expect(moveDecisionCondition(Y, 'pick', 0, -1)).toBe(Y)
    expect(moveDecisionCondition(Y, 'pick', 1, 1)).toBe(Y)
  })

  it('removeDecisionCondition_마지막이면conditions칸째지운다', () => {
    const one = removeDecisionCondition(Y, 'pick', 0)
    expect(readDecisionConditions(one, 'pick').map((c) => (c.kind === 'context' ? c.context : undefined))).toEqual(['classify.hours'])
    expect(one).toContain('    conditions:   # 분기 조건')
    const none = removeDecisionCondition(one, 'pick', 0)
    expect(doc(none).nodes.pick).not.toHaveProperty('conditions')
    expect(doc(none).nodes.pick.default).toBe('end')
    expect(removeDecisionCondition(Y, 'pick', 9)).toBe(Y)
  })

  it('setDecisionDefaultTo_기본도착을바꾼다', () => {
    const out = setDecisionDefaultTo(Y, 'pick', 'plan')
    expect(changedLines(Y, out)).toEqual(['    default: plan'])
  })

  it('출력이름바꾸기가gte조건context도고친다', () => {
    const d = readNodeDetail(Y, 'classify')!
    const out = updateNode(Y, 'classify', { outputs: d.outputs.map((o) => (o.key === 'hours' ? { ...o, key: 'eta' } : o)) })
    expect(readDecisionConditions(out, 'pick')[1]).toMatchObject({ context: 'classify.eta', op: 'gte', value: 8 })
  })

  it('선택출력options읽기쓰기왕복', () => {
    const d = readNodeDetail(Y, 'classify')!
    expect(d.outputs[0]).toEqual({ key: 'size', type: 'choice', required: false, name: '규모', options: ['큼', '작음'] })
    expect(d.outputs[1]).not.toHaveProperty('options')
    expect(updateNode(Y, 'classify', { outputs: d.outputs })).toBe(Y)
    const more = updateNode(Y, 'classify', { outputs: d.outputs.map((o) => (o.key === 'size' ? { ...o, options: ['큼', '작음', '중간'] } : o)) })
    expect(doc(more).nodes.classify.outputs.size).toEqual({ type: 'choice', name: '규모', options: ['큼', '작음', '중간'] })
    const plain = updateNode(Y, 'classify', { outputs: d.outputs.map((o) => (o.key === 'size' ? { key: 'size', type: 'string', required: false, name: '규모' } : o)) })
    expect(doc(plain).nodes.classify.outputs.size).toEqual({ type: 'string', name: '규모' })
  })

  // 최종 리뷰 — 수 꼴 선택 항목은 원문 글로 읽고, 항목이 그대로인 편집은 options 원문을 다시 쓰지 않는다
  it('선택출력_수꼴항목은원문글로읽고_바뀌지않으면원문보존', () => {
    const num = Y.replace('options: [큼, 작음]', 'options: [1, 2.50, "3"]')
    const d = readNodeDetail(num, 'classify')!
    expect(d.outputs[0].options).toEqual(['1', '2.50', '3'])
    expect(graph(num).nodes.find((n) => n.key === 'classify')?.outputs?.[0].options).toEqual(['1', '2.50', '3'])
    // 「필수」만 바꾼다 — options 원문 그대로
    const req = updateNode(num, 'classify', { outputs: d.outputs.map((o) => (o.key === 'size' ? { ...o, required: true } : o)) })
    expect(req).toContain('options: [1, 2.50, "3"]')
    expect(doc(req).nodes.classify.outputs.size.required).toBe(true)
  })

  // 리뷰 — 빈 항목(null·~)은 읽을 때 빠지므로, 항목이 같아 보여도 편집하면 options 를 다시 써 빈 항목을 뺀다(서버 「빈 항목」 오류를 서랍에서 고친다)
  it('선택출력_빈항목이있으면편집때빼고다시쓴다', () => {
    const withNull = Y.replace('options: [큼, 작음]', 'options: [큼, null, 작음, ~]')
    const d = readNodeDetail(withNull, 'classify')!
    expect(d.outputs[0].options).toEqual(['큼', '작음'])
    const req = updateNode(withNull, 'classify', { outputs: d.outputs.map((o) => (o.key === 'size' ? { ...o, required: true } : o)) })
    expect(doc(req).nodes.classify.outputs.size.options).toEqual(['큼', '작음'])
    expect(req).not.toContain('null')
  })

  it('간선라벨_조건은요약·기본은그밖이면', () => {
    const g = graph(Y)
    const fromPick = g.edges.filter((e) => e.from === 'pick')
    expect(fromPick.map((e) => [e.kind, e.label])).toEqual([
      ['condition', '규모가 큼'],
      ['condition', '예상 시간 8 이상'],
      ['default', '그 밖이면'],
    ])
    // 이름이 없으면 키, 모르는 출력이면 키로
    const bare = Y.replace(', name: 규모', '').replace('classify.hours, gte', 'other.x, gte')
    expect(graph(bare).edges.filter((e) => e.kind === 'condition').map((e) => e.label)).toEqual(['size이(가) 큼', 'x 8 이상'])
    // context 조건이 아니면 옛 라벨
    const role = 'nodes:\n  d:\n    type: decision\n    conditions:\n      - { when: { assigneeRole: x }, to: b }\n  b: { type: end }\n'
    expect(graph(role).edges[0].label).toBe('조건 1')
  })

  it('그래프노드에출력을싣는다', () => {
    expect(graph(Y).nodes.find((n) => n.key === 'classify')?.outputs).toEqual([
      { key: 'size', type: 'choice', name: '규모', options: ['큼', '작음'] },
      { key: 'hours', type: 'number', name: '예상 시간' },
    ])
    expect(graph(Y).nodes.find((n) => n.key === 'end')).not.toHaveProperty('outputs')
  })

  // Task 4 리뷰 — 비교만 바꿀 때 새 비교 형에 맞지 않는 옛 값은 옮기지 않는다(수 비교는 수만, empty 는 불리언, contains 는 글만)
  it('updateDecisionCondition_새비교형에맞지않는옛값은옮기지않는다', () => {
    // 글 「큼」 → 이상: 수가 아니라 빈 글
    expect(doc(updateDecisionCondition(Y, 'pick', 0, { op: 'gte' })).nodes.pick.conditions[0].when).toEqual({ context: 'classify.size', gte: '' })
    // 글 → 들어 있으면: 글이라 옮긴다
    expect(doc(updateDecisionCondition(Y, 'pick', 0, { op: 'contains' })).nodes.pick.conditions[0].when).toEqual({ context: 'classify.size', contains: '큼' })
    // 수 8 → 들어 있으면: 글이 아니라 빈 글
    expect(doc(updateDecisionCondition(Y, 'pick', 1, { op: 'contains' })).nodes.pick.conditions[1].when).toEqual({ context: 'classify.hours', contains: '' })
    // 불리언 → 이상: 수가 아니라 빈 글, empty(false) → equals 는 무엇이든 옮긴다
    const bool = updateDecisionCondition(Y, 'pick', 1, { op: 'empty', value: false })
    expect(doc(updateDecisionCondition(bool, 'pick', 1, { op: 'gte' })).nodes.pick.conditions[1].when).toEqual({ context: 'classify.hours', gte: '' })
    expect(doc(updateDecisionCondition(bool, 'pick', 1, { op: 'equals' })).nodes.pick.conditions[1].when).toEqual({ context: 'classify.hours', equals: false })
  })

  // Task 4 리뷰 — 공백뿐인 출력 이름은 이름이 없는 것(조건 첫 칸 후보에 빈 이름이 나오지 않게)
  it('그래프출력_공백뿐인이름은싣지않는다', () => {
    const y = Y.replace('name: 예상 시간', "name: '  '")
    expect(graph(y).nodes.find((n) => n.key === 'classify')?.outputs?.[1]).toEqual({ key: 'hours', type: 'number' })
  })
})

// WP-2196 — 서랍 편집이 손대지 않은 흐름 목록 표기를 `[ a, b ]` 로 바꾸지 않는다
describe('graphYaml_흐름배열표기보존', () => {
  it('이름만 고치면 name 줄만 바뀐다', () => {
    const y = SPEC.replace('    role: lead\n', '    role: lead\n    requires: [one, two]\n')
    const out = updateNode(y, 'triage', { name: '분류B' })
    expect(lineDiff(y, out)).toHaveLength(1)
    expect(out).toContain('    requires: [one, two]')
    expect(out).toContain(CANARY)
  })

  it('새 requires 값은 공백 없는 [q, z] 이고 기존 흐름 맵 표기는 유지된다', () => {
    const out = updateNode(SPEC, 'dev', { requires: ['q', 'z'] })
    expect(out).toContain('    requires: [q, z]')
    expect(out).not.toContain('[ q')
    expect(out).toContain('submitted: { to: review, assignTo: lead }')
    expect(out).toContain(CANARY)
    expect(parse(out).nodes.dev.requires).toEqual(['q', 'z'])
  })
})

describe('graphYaml_흐름배열표기보존 — 기존 표기·dump 대체 경로(WP-2196)', () => {
  it('손대지 않은 use·options·흐름 맵 줄은 requires 편집에도 그대로다', () => {
    const y = SPEC.replace('    role: lead\n', '    role: lead\n    use: [s]\n    options: [큼, 작음]\n')
    const out = updateNode(y, 'triage', { requires: ['q', 'z'] })
    expect(out).toContain('    use: [s]')
    expect(out).toContain('    options: [큼, 작음]')
    expect(out).toContain('    requires: [q, z]')
    expect(out).toContain('  done: { type: end }')
    expect(out).toContain(CANARY)
  })

  it('unpadScalarSeqs — 스칼라 목록만 공백을 뺀다(객체 배열·괄호 든 글자는 그대로)', () => {
    expect(unpadScalarSeqs('a: [ x, y ]')).toBe('a: [x, y]')
    expect(unpadScalarSeqs('  - k: [ 큼 ]')).toBe('  - k: [큼]')
    expect(unpadScalarSeqs('a: [ { a: 1 } ]')).toBe('a: [ { a: 1 } ]')
    expect(unpadScalarSeqs('a: [ "x]y", z ]')).toBe('a: [ "x]y", z ]')
    expect(unpadScalarSeqs('a: [ [ 1 ], 2 ]')).toBe('a: [ [ 1 ], 2 ]')
  })

  it('unpadScalarSeqs — 블록 스칼라 본문은 글자 그대로 둔다', () => {
    const y = ['n:', '  instructions: |', '    예시 note: [ a, b ]', '', '    note: [ c ]', '  tags: [ d ]', '  folded: >-  # 주석', '    k: [ e ]', ''].join('\n')
    const out = unpadScalarSeqs(y)
    expect(out).toContain('    예시 note: [ a, b ]')
    expect(out).toContain('    note: [ c ]')
    expect(out).toContain('    k: [ e ]')
    expect(out).toContain('  tags: [d]') // 블록이 끝난 뒤 줄은 처리한다
  })
})

describe('unpadScalarSeqs 후속 보강(WP-2196)', () => {
  it('따옴표가 든 줄은 건드리지 않는다', () => {
    expect(unpadScalarSeqs('a: [ "x ]y", z ]')).toBe('a: [ "x ]y", z ]')
    expect(unpadScalarSeqs('k: [ a, " ]" ]')).toBe('k: [ a, " ]" ]')
  })

  it('- key: | 블록은 키 열을 기준으로 끝난다', () => {
    const out = unpadScalarSeqs('  - instructions: |\n      body: [ x ]\n    tags: [ a ]')
    expect(out).toBe('  - instructions: |\n      body: [ x ]\n    tags: [a]')
  })

  it('표시자가 아닌 끝 | 는 블록을 시작하지 않는다', () => {
    expect(unpadScalarSeqs('name: a |\n  x: [ b ]')).toBe('name: a |\n  x: [b]')
    expect(unpadScalarSeqs('outcomes:  # 갈래 |\n  x: [ b ]')).toBe('outcomes:  # 갈래 |\n  x: [b]')
  })
})

describe('unpadScalarSeqs 반려 수정(WP-2196)', () => {
  it('여러 줄 큰따옴표 문자열의 이어지는 줄은 그대로다', () => {
    const y = 'n:\n  instructions: "첫 줄\n    예: [ a, b ] 를 그대로"\n  tags: [ d ]'
    expect(unpadScalarSeqs(y)).toBe('n:\n  instructions: "첫 줄\n    예: [ a, b ] 를 그대로"\n  tags: [d]')
  })

  it('작은따옴표 여러 줄도 그대로다', () => {
    const y = "n:\n  note: 'a\n    k: [ x ]'\n  tags: [ d ]"
    expect(unpadScalarSeqs(y)).toBe("n:\n  note: 'a\n    k: [ x ]'\n  tags: [d]")
  })

  it('흐름 맵 안 스칼라 목록도 공백을 뺀다', () => {
    expect(unpadScalarSeqs('  o: { to: review, use: [ s ] }')).toBe('  o: { to: review, use: [s] }')
  })
})

describe('graphYaml 트리거 편집(WP-2182)', () => {
  const base = 'name: x\nstart:\n  - when: { assigneeRole: a }\n    to: n\n'
  it('키가 없으면 기본 둘(implicit)로 읽는다', () => {
    expect(readTriggers(base)).toEqual({ triggers: [{ index: 0, kind: 'manual' }, { index: 1, kind: 'assigned' }], implicit: true })
  })
  it('다섯 종류와 거르기 값을 flow·block 모두 읽고 빈 목록은 트리거 없음', () => {
    const y = 'triggers:\n  - { on: manual }\n  - on: assigned\n    role: a\n  - { on: issueCreated, type: 버그, label: AI }\n  - { on: labelAdded, label: AI }\n  - { on: statusChanged, status: 진행 중 }\n' + base
    const r = readTriggers(y)
    expect(r.implicit).toBe(false)
    expect(r.triggers.map((t) => t.kind)).toEqual(['manual', 'assigned', 'issueCreated', 'labelAdded', 'statusChanged'])
    expect(r.triggers[1].role).toBe('a')
    expect(r.triggers[2]).toMatchObject({ type: '버그', label: 'AI' })
    expect(r.triggers[4].status).toBe('진행 중')
    expect(readTriggers('triggers: []\n' + base)).toEqual({ triggers: [], implicit: false })
  })
  // 최종 리뷰 M4 — 서버(WorkflowModelBuilder.str)처럼 숫자·불리언 스칼라도 적힌 글 그대로 읽는다
  it('숫자·불리언 거르기 값은 적힌 글로 읽는다', () => {
    const y = 'triggers:\n  - { on: labelAdded, label: 2026 }\n  - { on: statusChanged, status: true }\n  - { on: issueCreated, label: 1.50 }\n  - { on: labelAdded, label: null }\n' + base
    const r = readTriggers(y)
    expect(r.triggers[0]).toEqual({ index: 0, kind: 'labelAdded', label: '2026' })
    expect(r.triggers[1]).toEqual({ index: 1, kind: 'statusChanged', status: 'true' })
    expect(r.triggers[2]).toEqual({ index: 2, kind: 'issueCreated', label: '1.50' })
    expect(r.triggers[3]).toEqual({ index: 3, kind: 'labelAdded' })
  })
  it('implicit 에서 더하면 기본 둘 + 새 줄 3줄이 적힌다', () => {
    const out = addTrigger(base, 'issueCreated')
    expect(readTriggers(out)).toEqual({
      triggers: [{ index: 0, kind: 'manual' }, { index: 1, kind: 'assigned' }, { index: 2, kind: 'issueCreated' }],
      implicit: false,
    })
    expect(out).toContain('- { on: issueCreated }')
    expect(parse(out).start).toHaveLength(1)
  })
  it('triggers 가 null 이거나 목록이 아니면 서버처럼 기본(implicit)으로 읽고 첫 편집이 기본 둘을 적는다', () => {
    const y = 'triggers:\nstart:\n  - when: { assigneeRole: a }\n    to: n\n'
    expect(readTriggers(y)).toEqual({ triggers: [{ index: 0, kind: 'manual' }, { index: 1, kind: 'assigned' }], implicit: true })
    expect(readTriggers('triggers: abc\n' + base).implicit).toBe(true)
    const out = addTrigger(y, 'labelAdded')
    expect(readTriggers(out)).toEqual({
      triggers: [{ index: 0, kind: 'manual' }, { index: 1, kind: 'assigned' }, { index: 2, kind: 'labelAdded' }],
      implicit: false,
    })
  })
  it('implicit 을 처음 고치면 기본 둘이 적힌 뒤 고쳐진다', () => {
    const out = updateTrigger(base, 1, { role: 'a' })
    expect(readTriggers(out).triggers).toEqual([{ index: 0, kind: 'manual' }, { index: 1, kind: 'assigned', role: 'a' }])
  })
  it('종류를 바꾸면 그 종류에 없는 거르기 키가 지워지고 null 은 키 삭제', () => {
    const y = 'triggers:\n  - { on: issueCreated, type: 버그, label: AI }\n' + base
    const a = updateTrigger(y, 0, { kind: 'labelAdded' })
    expect(readTriggers(a).triggers[0]).toEqual({ index: 0, kind: 'labelAdded', label: 'AI' })
    const b = updateTrigger(y, 0, { type: null })
    expect(readTriggers(b).triggers[0]).toEqual({ index: 0, kind: 'issueCreated', label: 'AI' })
    const c = updateTrigger(y, 0, { kind: 'manual' })
    expect(readTriggers(c).triggers[0]).toEqual({ index: 0, kind: 'manual' })
  })
  it('지우기 — 마지막도 지우면 triggers: [], implicit 에서 지우면 남은 하나가 적힌다', () => {
    const one = 'triggers:\n  - { on: manual }\n' + base
    expect(parse(removeTrigger(one, 0)).triggers).toEqual([])
    expect(readTriggers(removeTrigger(one, 0))).toEqual({ triggers: [], implicit: false })
    const out = removeTrigger(base, 0)
    expect(readTriggers(out)).toEqual({ triggers: [{ index: 0, kind: 'assigned' }], implicit: false })
  })
  it('주석·모르는 키를 보존한다', () => {
    const y = '# 머리\ntriggers:\n  # 수동\n  - on: manual\n    memo: 남김\n  - { on: assigned }\n' + base
    const out = updateTrigger(y, 0, { kind: 'manual' })
    expect(out).toContain('# 머리')
    expect(out).toContain('# 수동')
    expect(out).toContain('memo: 남김')
    expect(addTrigger(y, 'labelAdded')).toContain('# 수동')
  })
  it('triggerSummary 문구 표', () => {
    expect(triggerSummary({ index: 0, kind: 'manual' })).toBe('수동 시작')
    expect(triggerSummary({ index: 0, kind: 'assigned' })).toBe('담당 지정')
    expect(triggerSummary({ index: 0, kind: 'assigned', role: 'a' }, () => '개발자')).toBe('담당 지정 · 개발자')
    expect(triggerSummary({ index: 0, kind: 'assigned', role: 'a' })).toBe('담당 지정 · a')
    expect(triggerSummary({ index: 0, kind: 'issueCreated' })).toBe('이슈 생성')
    expect(triggerSummary({ index: 0, kind: 'issueCreated', type: '버그' })).toBe('이슈 생성 · 버그')
    expect(triggerSummary({ index: 0, kind: 'issueCreated', type: '버그', label: 'AI' })).toBe('이슈 생성 · 버그 · AI')
    expect(triggerSummary({ index: 0, kind: 'labelAdded', label: 'AI' })).toBe('라벨 추가 · AI')
    expect(triggerSummary({ index: 0, kind: 'statusChanged', status: '진행 중' })).toBe('상태 변경 · 진행 중')
  })
  it('nextTriggerKind — 없는 첫 종류, 모두 있으면 issueCreated', () => {
    expect(nextTriggerKind([{ index: 0, kind: 'manual' }])).toBe('assigned')
    expect(nextTriggerKind([])).toBe('manual')
    expect(nextTriggerKind(['manual', 'assigned', 'issueCreated', 'labelAdded', 'statusChanged'].map((kind, index) => ({ index, kind: kind as TriggerKind })))).toBe('issueCreated')
  })
  it('시작 단계 유형 줄을 읽고 역할과 서로 전환한다', () => {
    const y = 'start:\n  - when: { issueType: 버그 }\n    to: n\n  - when: { assigneeRole: a }\n    to: m\n'
    expect(readStartSteps(y)).toEqual([{ index: 0, issueType: '버그', to: 'n', kind: 'type' }, { index: 1, role: 'a', to: 'm', kind: 'role' }])
    const t = parse(updateStartStep(y, 1, { issueType: '작업' })).start[1]
    expect(t).toEqual({ when: { issueType: '작업' }, to: 'm' })
    const r = parse(updateStartStep(y, 0, { role: 'a' })).start[0]
    expect(r).toEqual({ when: { assigneeRole: 'a' }, to: 'n' })
  })
})

describe('graphYaml 일정 트리거(WP-2185)', () => {
  const base = 'name: x\nstart:\n  - when: { assigneeRole: a }\n    to: n\n'
  // Task 1 계약(API YAML) 그대로의 예 — 키 이름·자리가 이 꼴로 저장·복구돼야 한다
  const contract = `triggers:
  - on: manual
  - on: schedule
    schedule:
      frequency: weekly
      time: '08:05'
      daysOfWeek: [MONDAY, FRIDAY]
      issueTemplate:
        title: '주간 점검 #번호 (날짜)'
        type: 태스크
        parentIssueKey: WP-10
        assigneeUsername: owner
` + base

  it('계약 YAML 의 일정 트리거를 읽는다 — 매주 요일·시각·이슈 양식', () => {
    const { triggers } = readTriggers(contract)
    expect(triggers).toEqual([
      { index: 0, kind: 'manual' },
      {
        index: 1,
        kind: 'schedule',
        schedule: {
          frequency: 'weekly',
          time: '08:05',
          daysOfWeek: ['MONDAY', 'FRIDAY'],
          issueTemplate: { title: '주간 점검 #번호 (날짜)', type: '태스크', parentIssueKey: 'WP-10', assigneeUsername: 'owner' },
        },
      },
    ])
  })

  it('매일 일정은 요일 없이 읽고, schedule 이 없으면 빈 설정으로 읽는다', () => {
    const y = "triggers:\n  - on: schedule\n    schedule: { frequency: daily, time: '01:00', issueTemplate: { title: 점검, type: 버그 } }\n  - { on: schedule }\n" + base
    const { triggers } = readTriggers(y)
    expect(triggers[0].schedule).toEqual({ frequency: 'daily', time: '01:00', daysOfWeek: [], issueTemplate: { title: '점검', type: '버그' } })
    expect(triggers[1]).toEqual({ index: 1, kind: 'schedule', schedule: { daysOfWeek: [], issueTemplate: {} } })
  })

  it('종류를 일정으로 바꾸면 기본 일정(매일 09:00·제목 틀)을 블록으로 적고, 다른 종류로 바꾸면 schedule 을 지운다', () => {
    const y = 'triggers:\n  - { on: manual }\n  - { on: labelAdded, label: AI }\n' + base
    const out = updateTrigger(y, 0, { kind: 'schedule' })
    expect(parse(out).triggers).toEqual([
      { on: 'schedule', schedule: { frequency: 'daily', time: '09:00', issueTemplate: { title: '정기 작업 (날짜)' } } },
      { on: 'labelAdded', label: 'AI' },
    ])
    // 시각은 따옴표로 — YAML 1.1 파서가 10:30 같은 값을 60진수 숫자로 읽지 않게
    expect(out).toContain("time: '09:00'")
    // 한 줄 흐름 항목은 블록으로 다시 세우고, 손대지 않은 다른 줄은 원문 글자 그대로다
    expect(out).toContain("  - on: schedule\n    schedule:\n      frequency: daily\n      time: '09:00'\n")
    expect(out).toContain('  - { on: labelAdded, label: AI }\n')
    const back = updateTrigger(out, 0, { kind: 'manual' })
    expect(parse(back).triggers[0]).toEqual({ on: 'manual' })
  })

  it('updateTriggerSchedule — 주기·요일·시각·양식을 API 키로 적고 다른 트리거는 그대로 둔다', () => {
    const y = '# 머리\ntriggers:\n  # 수동\n  - { on: manual }\n  - on: schedule\n    schedule:\n      frequency: daily\n      time: \'09:00\'\n      issueTemplate: { title: 점검 }\n  - { on: statusChanged, status: 진행 중 }\n' + base
    let out = updateTriggerSchedule(y, 1, { frequency: 'weekly' })
    // 매주로 바꾸면 요일 하나(월)를 채워 검사 오류 없이 시작한다
    expect(parse(out).triggers[1].schedule.daysOfWeek).toEqual(['MONDAY'])
    // 요일은 계약 예처럼 시각 바로 뒤에 적는다
    expect(out).toContain("      time: '09:00'\n      daysOfWeek: [MONDAY]\n")
    out = updateTriggerSchedule(out, 1, { daysOfWeek: ['FRIDAY', 'MONDAY'] })
    expect(parse(out).triggers[1].schedule.daysOfWeek).toEqual(['MONDAY', 'FRIDAY'])
    out = updateTriggerSchedule(out, 1, { time: '10:30' })
    expect(out).toContain("time: '10:30'")
    out = updateTriggerSchedule(out, 1, { title: '주간 점검 #번호 (날짜)', type: '태스크', parentIssueKey: 'WP-10', assigneeUsername: 'owner' })
    const doc = parse(out)
    expect(doc.triggers).toEqual([
      { on: 'manual' },
      {
        on: 'schedule',
        schedule: {
          frequency: 'weekly',
          time: '10:30',
          daysOfWeek: ['MONDAY', 'FRIDAY'],
          issueTemplate: { title: '주간 점검 #번호 (날짜)', type: '태스크', parentIssueKey: 'WP-10', assigneeUsername: 'owner' },
        },
      },
      { on: 'statusChanged', status: '진행 중' },
    ])
    expect(doc.start).toEqual([{ when: { assigneeRole: 'a' }, to: 'n' }])
    expect(out).toContain('# 머리')
    expect(out).toContain('# 수동')
    // 선택 칸을 비우면 키를 지우고, 매일로 돌리면 요일 목록을 지운다
    out = updateTriggerSchedule(out, 1, { parentIssueKey: null, assigneeUsername: '', frequency: 'daily' })
    expect(parse(out).triggers[1].schedule).toEqual({ frequency: 'daily', time: '10:30', issueTemplate: { title: '주간 점검 #번호 (날짜)', type: '태스크' } })
  })

  it('updateTriggerSchedule — 일정이 아닌 줄이나 없는 줄은 바꾸지 않는다', () => {
    const y = 'triggers:\n  - { on: manual }\n' + base
    expect(updateTriggerSchedule(y, 0, { time: '10:00' })).toBe(y)
    expect(updateTriggerSchedule(y, 3, { time: '10:00' })).toBe(y)
  })

  // ───── 겹침 설정 schedule.overlap (WP-3364) ─────
  const overlapYaml = (line: string) =>
    "triggers:\n  - on: schedule\n    schedule:\n      frequency: daily\n      time: '09:00' # 아침\n" + line + '      issueTemplate:\n        title: 점검\n      custom: keep\n' + base

  it('overlap 을 적힌 글 그대로 읽고, 키가 없으면 속성을 두지 않는다', () => {
    expect(readTriggers(overlapYaml('      overlap: replace\n')).triggers[0].schedule?.overlap).toBe('replace')
    expect(readTriggers(overlapYaml('')).triggers[0].schedule).not.toHaveProperty('overlap')
  })

  it('overlap 을 고치면 issueTemplate 앞에 적고, allow 면 키를 지운다 — 주석과 다른 키는 그대로', () => {
    const y = overlapYaml('')
    const out = updateTriggerSchedule(y, 0, { overlap: 'skip' })
    expect(parse(out).triggers[0].schedule.overlap).toBe('skip')
    expect(out.indexOf('overlap:')).toBeGreaterThan(-1)
    expect(out.indexOf('overlap:')).toBeLessThan(out.indexOf('issueTemplate:'))
    expect(out).toContain('# 아침')
    expect(out).toContain('custom: keep')
    const back = updateTriggerSchedule(out, 0, { overlap: 'allow' })
    expect(parse(back).triggers[0].schedule).not.toHaveProperty('overlap')
    expect(back).toBe(y)
  })

  it('issueTemplate 이 없으면 overlap 을 끝에 적는다', () => {
    const y = 'triggers:\n  - on: schedule\n    schedule:\n      frequency: daily\n' + base
    expect(updateTriggerSchedule(y, 0, { overlap: 'replace' })).toContain('      frequency: daily\n      overlap: replace\n')
  })

  it('모르는 overlap 값은 다른 칸을 고쳐도 남는다', () => {
    const out = updateTriggerSchedule(overlapYaml('      overlap: queue\n'), 0, { time: '10:00' })
    expect(parse(out).triggers[0].schedule.overlap).toBe('queue')
  })

  it('triggerSummary — 일정 · 매일 01:00 / 일정 · 매주 월·금 08:05', () => {
    expect(triggerSummary({ index: 0, kind: 'schedule', schedule: { frequency: 'daily', time: '01:00', daysOfWeek: [], issueTemplate: {} } })).toBe('일정 · 매일 01:00')
    expect(triggerSummary({ index: 0, kind: 'schedule', schedule: { frequency: 'weekly', time: '08:05', daysOfWeek: ['MONDAY', 'FRIDAY'], issueTemplate: {} } })).toBe('일정 · 매주 월·금 08:05')
    expect(triggerSummary({ index: 0, kind: 'schedule' })).toBe('일정')
  })

  it('nextTriggerKind 는 일정을 고르지 않는다 — 일정은 양식이 필요해 종류 칸에서 고른다', () => {
    expect(nextTriggerKind(['manual', 'assigned', 'issueCreated', 'labelAdded', 'statusChanged'].map((kind, index) => ({ index, kind: kind as TriggerKind })))).toBe('issueCreated')
  })
})

describe('graphYaml 직접 지정·역할 구성원 칸(WP-2231)', () => {
  const Y = 'roles:\n  a: { name: 팀장, members: [x@a.kr] } # 주석\n  b: { name: 개발, members: [y@a.kr, z@a.kr] }\nnodes:\n  n1:\n    type: human_task\n    role: a\n  n2:\n    type: human_task\n    assign: direct\n  n3:\n    type: human_task\n    assign: other\n'

  it('readNodeDetail·parseWorkflowGraph 가 assign: direct 만 읽는다', () => {
    expect(readNodeDetail(Y, 'n2')?.assign).toBe('direct')
    expect(readNodeDetail(Y, 'n3')?.assign).toBeUndefined()
    const g = parseWorkflowGraph(Y)
    if (!('graph' in g)) throw new Error(g.error)
    expect(g.graph.nodes.find((n) => n.key === 'n2')?.assign).toBe('direct')
    expect(g.graph.nodes.find((n) => n.key === 'n1')?.assign).toBeUndefined()
  })

  it('updateNode 가 assign 을 쓰고 지운다', () => {
    const direct = updateNode(Y, 'n1', { role: null, assign: 'direct' })
    expect(direct).toContain('assign: direct')
    expect(readNodeDetail(direct, 'n1')?.role).toBeUndefined()
    const role = updateNode(Y, 'n2', { role: 'a', assign: null })
    expect(role).not.toContain('assign: direct')
    expect(readNodeDetail(role, 'n2')?.role).toBe('a')
  })

  it('removeRoleMembers 는 members 만 지우고 name·주석을 남긴다', () => {
    const out = removeRoleMembers(Y)
    expect(out).not.toContain('members')
    expect(out).toContain('name: 팀장')
    expect(out).toContain('# 주석')
    const some = removeRoleMembers(Y, ['a'])
    expect(some).not.toContain('x@a.kr')
    expect(some).toContain('y@a.kr')
  })

  it('addRole 은 members 를 만들지 않는다', () => {
    const r = addRole(Y)
    expect(r.yaml).toContain('role_1: { name: 새 역할 }')
    expect(r.yaml).not.toContain('role_1: { name: 새 역할, members')
  })
})

// WP-2364 — review 칸(결과로 이동할 때 AI 작업을 REVIEW 로 남기는 안내 문구)은 웹 편집기가 지우지 않는다
describe('review 칸 보존(WP-2364)', () => {
  const WITH_REVIEW = FIXTURE.replace(
    '      revise: { to: triage, assignTo: planner, requireComment: true }',
    '      revise: { to: triage, assignTo: planner, requireComment: true }\n      merged: { to: done, review: 머지됨 }',
  )
    // review 칸은 agent_task 결과에만 둘 수 있다 — plan_ok 를 에이전트 노드로 바꿔 쓴다(사람 노드 경우는 따로 시험)
    .replace('  plan_ok:\n    type: human_task', '  plan_ok:\n    type: agent_task')

  it('readNodeDetail_readsReview', () => {
    const o = readNodeDetail(WITH_REVIEW, 'plan_ok')!.outcomes.find((x) => x.key === 'merged')
    expect(o?.review).toBe('머지됨')
  })

  it('updateNode_roundTripOutcomes_keepsReview', () => {
    const detail = readNodeDetail(WITH_REVIEW, 'plan_ok')!
    const out = updateNode(WITH_REVIEW, 'plan_ok', { outcomes: detail.outcomes })
    expect(doc(out).nodes.plan_ok.outcomes.merged.review).toBe('머지됨')
  })

  it('updateNode_editOtherCells_keepsReview', () => {
    const detail = readNodeDetail(WITH_REVIEW, 'plan_ok')!
    const outcomes = detail.outcomes.map((o) =>
      o.key === 'merged' ? { ...o, assignTo: 'owner', requireComment: true, name: '머지' } : { ...o, requireComment: !o.requireComment },
    )
    const out = doc(updateNode(WITH_REVIEW, 'plan_ok', { outcomes })).nodes.plan_ok.outcomes
    expect(out.merged.review).toBe('머지됨')
    expect(out.merged.requireComment).toBe(true)
  })

  it('updateNode_renameAndReorderAndAdd_keepsReview', () => {
    const detail = readNodeDetail(WITH_REVIEW, 'plan_ok')!
    const extra = { key: 'extra', to: 'done', requireComment: false }
    // 자리에서 키만 바꾸고(이름 바꾸기) 새 결과를 뒤에 붙인다
    const renamed = detail.outcomes.map((o) => (o.key === 'merged' ? { ...o, key: 'merged2' } : o))
    const out = doc(updateNode(WITH_REVIEW, 'plan_ok', { outcomes: [...renamed, extra] })).nodes.plan_ok.outcomes
    expect(out.merged2.review).toBe('머지됨')
    expect(out.extra.review).toBeUndefined()
    // 순서만 바꿔도(키는 그대로) 남는다
    const reordered = doc(updateNode(WITH_REVIEW, 'plan_ok', { outcomes: [...detail.outcomes].reverse() })).nodes.plan_ok.outcomes
    expect(Object.keys(reordered)[0]).toBe('merged')
    expect(reordered.merged.review).toBe('머지됨')
  })

  it('updateNode_newOutcomeWithReview_writesReview', () => {
    const out = doc(
      updateNode(FIXTURE, 'triage', { outcomes: [{ key: 'r', to: 'done', requireComment: false, review: '검토' }] }),
    ).nodes.triage.outcomes
    expect(out.r.review).toBe('검토')
  })

  it('connectOutcome_existingOutcome_keepsReview', () => {
    const out = connectOutcome(WITH_REVIEW, 'plan_ok', 'merged', 'dev')
    expect(doc(out).nodes.plan_ok.outcomes.merged).toEqual({ to: 'dev', review: '머지됨' })
  })

  it('updateNode_nonAgentNode_dropsReview(리뷰 후속)', () => {
    // 사람 노드(human_task)에는 review 칸을 둘 수 없다 — 게시가 OUTCOME_REVIEW_NOT_ALLOWED 로 막히니 저장할 때 뺀다
    const withHumanReview = WITH_REVIEW.replace('  plan_ok:\n    type: agent_task', '  plan_ok:\n    type: human_task')
    expect(doc(withHumanReview).nodes.plan_ok.type).toBe('human_task')
    const detail = readNodeDetail(withHumanReview, 'plan_ok')!
    expect(detail.outcomes.find((o) => o.key === 'merged')?.review).toBe('머지됨')
    const out = doc(updateNode(withHumanReview, 'plan_ok', { outcomes: detail.outcomes })).nodes.plan_ok.outcomes
    expect(out.merged.review).toBeUndefined()
    expect(out.merged.to).toBe('done')
    // 새 결과에 review 가 실려 와도 사람 노드면 쓰지 않는다
    const added = doc(
      updateNode(withHumanReview, 'plan_ok', { outcomes: [...detail.outcomes, { key: 'n', to: 'done', requireComment: false, review: '검토' }] }),
    ).nodes.plan_ok.outcomes
    expect(added.n.review).toBeUndefined()
  })

  it('updateNode_otherOutcomeRemoved_keepsReview', () => {
    const detail = readNodeDetail(WITH_REVIEW, 'plan_ok')!
    const outcomes = detail.outcomes.filter((o) => o.key !== 'approve')
    const out = doc(updateNode(WITH_REVIEW, 'plan_ok', { outcomes })).nodes.plan_ok.outcomes
    expect(out.merged.review).toBe('머지됨')
    expect(out.approve).toBeUndefined()
  })
})

describe('parseWorkflowGraphCached (WP-2810 읽기 전용 경로 파싱 캐시)', () => {
  it('parseWorkflowGraphCached_같은_문자열이면_같은_객체', () => {
    const a = parseWorkflowGraphCached(FIXTURE)
    const b = parseWorkflowGraphCached(FIXTURE)
    expect('graph' in a).toBe(true)
    expect(a).toBe(b)
  })

  it('parseWorkflowGraphCached_다른_문자열은_다른_결과', () => {
    const a = parseWorkflowGraphCached(FIXTURE)
    const b = parseWorkflowGraphCached(`${FIXTURE}# 다른 원문\n`)
    expect(a).not.toBe(b)
  })

  it('parseWorkflowGraphCached_오류_yaml도_같은_결과', () => {
    const a = parseWorkflowGraphCached('nodes: [\n')
    const b = parseWorkflowGraphCached('nodes: [\n')
    expect('error' in a).toBe(true)
    expect(a).toBe(b)
  })

  it('parseWorkflowGraphCached_캐시_상한_넘으면_오래된_것부터_밀려난다', () => {
    const first = parseWorkflowGraphCached(`${FIXTURE}# lru-0\n`)
    for (let i = 1; i <= 8; i++) parseWorkflowGraphCached(`${FIXTURE}# lru-${i}\n`)
    // 9개를 넣었으니 가장 오래된 첫 yaml 은 밀려나 새로 파싱한다
    expect(parseWorkflowGraphCached(`${FIXTURE}# lru-0\n`)).not.toBe(first)
  })

  it('parseWorkflowGraphCached_다시_읽은_항목은_밀려나지_않는다', () => {
    const first = parseWorkflowGraphCached(`${FIXTURE}# touch-0\n`)
    for (let i = 1; i <= 7; i++) parseWorkflowGraphCached(`${FIXTURE}# touch-${i}\n`)
    // 첫 항목을 다시 읽어 최근으로 올린 뒤 한 개 더 넣어도 첫 항목은 남고 touch-1 이 밀려난다
    expect(parseWorkflowGraphCached(`${FIXTURE}# touch-0\n`)).toBe(first)
    parseWorkflowGraphCached(`${FIXTURE}# touch-8\n`)
    expect(parseWorkflowGraphCached(`${FIXTURE}# touch-0\n`)).toBe(first)
  })

  it('parseWorkflowGraph_는_매번_새_객체', () => {
    // 편집기는 결과를 변이·재파싱하므로 원래 함수는 캐시하지 않는다
    expect(parseWorkflowGraph(FIXTURE)).not.toBe(parseWorkflowGraph(FIXTURE))
  })
})

// WP-3290 — 미리 읽어 둔 결과는 같은 원문에만, 고쳐도 원본이 남는 복사본으로 준다
it('parseEditorGraph_warmedYaml_returnsCopyOfSameGraph', () => {
  const yaml = 'nodes:\n  start:\n    type: start\n    next: done\n  done:\n    type: end\n'
  warmEditorGraph(yaml)
  const first = parseEditorGraph(yaml)
  expect(first).toEqual(parseWorkflowGraph(yaml))
  if ('graph' in first) first.graph.nodes.length = 0
  expect(parseEditorGraph(yaml)).toEqual(parseWorkflowGraph(yaml))
  expect(parseEditorGraph('nodes: {}\n')).toEqual(parseWorkflowGraph('nodes: {}\n'))
})
