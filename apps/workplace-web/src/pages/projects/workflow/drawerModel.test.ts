import { describe, expect, it, vi } from 'vitest'
import * as yamlLib from 'yaml'

import type { WorkflowProblem } from '@/lib/workflows'

import {
  addedKeys, askFixFor, askTarget, assignmentMissingRoleKeys, decisionNeedsYaml, fieldTab, formatStay, instructionPreview, nextOutcomeName, nodeProblemLevels, placeNodeProblems, problemField,
  problemsForNode, problemTargetNode, sameKeys, toggleIn, worstLevel,
} from './drawerModel'
import { parseWorkflowGraph, readNodeDetail } from './graphYaml'

// 줄 위치 판정이 YAML 을 몇 번 파싱하는지 세려고 parseDocument 를 그대로 부르는 감시자로 감싼다(리뷰 #1)
vi.mock('yaml', async (importOriginal) => {
  const actual = await importOriginal<typeof import('yaml')>()
  return { ...actual, parseDocument: vi.fn(actual.parseDocument) }
})

const YAML = `nodes:
  start: { type: start }
  draft:
    type: agent_task
    ask: { role: reviewer }
  done: { type: end }
start:
  - { to: draft }
`

/** 파싱 성공을 단언하고 그래프만 꺼낸다 */
const graphOf = (y: string) => {
  const r = parseWorkflowGraph(y)
  if ('error' in r) throw new Error(r.error)
  return r.graph
}

const problem = (severity: 'ERROR' | 'WARNING', nodeKey: string | null, code = 'X'): WorkflowProblem => ({
  severity,
  code,
  message: 'm',
  line: 1,
  column: 1,
  nodeKey,
})

/** 검사 문제가 열릴 탭 — 그래프 편집기(selectProblem)와 같이 problemField 의 칸을 fieldTab 으로 잇는다 */
const problemTab = (p: Pick<WorkflowProblem, 'code' | 'line'>, yaml?: string) => fieldTab(problemField({ ...p, nodeKey: null }, yaml).field)

describe('drawerModel', () => {
  it('instructionPreview_firstThreeNonEmptyLines', () => {
    expect(instructionPreview('a\n\nb\nc\nd')).toBe('a\nb\nc')
  })

  it('problemTargetNode_hiddenQuestion_returnsHost', () => {
    const graph = graphOf(YAML)
    const virtual = graph.nodes.find((n) => n.virtual)!.key
    expect(problemTargetNode(graph, virtual)).toBe('draft')
    expect(problemTargetNode(graph, 'done')).toBe('done')
    expect(problemTargetNode(graph, null)).toBeNull()
    expect(problemTargetNode(graph, 'nope')).toBeNull()
  })

  it('askTarget_followsAskEdge', () => {
    const graph = graphOf(YAML)
    expect(askTarget(graph, 'draft')?.virtual).toBe(true)
    expect(askTarget(graph, 'done')).toBeNull()
  })

  it('problemTab_mapsCodesToTabWithTheControl', () => {
    // 결과·되돌림 제한을 고치는 컨트롤은 「결과·경로」 탭에 있다
    const at = (code: string, line = 1) => ({ code, line })
    for (const c of ['TASK_OUTCOME_MISSING', 'LOOP_WITHOUT_MAX_VISITS', 'OUTCOME_NAME_MISSING']) expect(problemTab(at(c))).toBe('flow')
    // 사람에게 묻기(질문 경로 추가·묻는 곳)는 「설정」 탭에 있다 — ASK·RETURN 토큰이어도 경로 탭이 아니다
    for (const c of ['ASK_PATH_MISSING', 'RETURN_TO_WITHOUT_ASK']) expect(problemTab(at(c))).toBe('flow')
    for (const c of ['INVALID_NODE', 'NODE_FIELD_NOT_ALLOWED', 'TASK_ROLE_MISSING', 'REF_SHARED_UNKNOWN']) expect(problemTab(at(c))).toBe('settings')
  })

  // 정의 안 된 노드로 가는 to(REF_NODE_UNKNOWN·START_INCOMING) — 결과·조건·막혔을 때(onError)의 to 는 「흐름」 탭
  it('problemTab_edgeTargetCodes_splitByOnErrorLine', () => {
    const yaml = [
      'nodes:', // 1
      '  a:', // 2
      '    type: agent_task', // 3
      '    outcomes:', // 4
      '      ok:', // 5
      '        to: nowhere', // 6
      '    onError:', // 7
      '      to: gone', // 8
      '  b:', // 9
      '    onError: { to: gone }', // 10
    ].join('\n')
    for (const code of ['REF_NODE_UNKNOWN', 'START_INCOMING']) {
      expect(problemTab({ code, line: 6 }, yaml)).toBe('flow')
      expect(problemTab({ code, line: 8 }, yaml)).toBe('flow')
      expect(problemTab({ code, line: 10 }, yaml)).toBe('flow')
      // 줄을 못 읽으면 더 흔한 결과·조건 쪽
      expect(problemTab({ code, line: 99 }, yaml)).toBe('flow')
      expect(problemTab({ code, line: 8 })).toBe('flow')
    }
  })

  // 리뷰 — 「흐름」은 outcomes 의 to 만. decision 조건·default, human_task returnTo, start 의 to 는 같은 코드여도 「설정」
  it('problemTab_edgeTargetCodes_onlyOutcomeLinksGoToFlow', () => {
    const yaml = [
      'nodes:', // 1
      '  a:', // 2
      '    type: agent_task', // 3
      '    outcomes:', // 4
      '      ok:', // 5
      '        to: nowhere', // 6
      '      bad: { to: nowhere }', // 7
      '  b:', // 8
      '    type: decision', // 9
      '    conditions:', // 10
      '      - when: x', // 11
      '        to: nowhere', // 12
      '    default: nowhere', // 13
      '  c:', // 14
      '    type: human_task', // 15
      '    returnTo: nowhere', // 16
      '    outcomes: { ok: { to: nowhere } }', // 17
      'start:', // 18
      '  - to: nowhere', // 19
    ].join('\n')
    for (const code of ['REF_NODE_UNKNOWN', 'START_INCOMING']) {
      for (const line of [6, 7, 17]) expect(problemTab({ code, line }, yaml)).toBe('flow')
      for (const line of [12, 13, 16, 19]) expect(problemTab({ code, line }, yaml)).toBe('settings')
    }
  })

  it('problemTargetNode_showAsk_keepsRealQuestionNode_movesVirtualOnly', () => {
    const real = graphOf(`nodes:
  start: { type: start }
  draft:
    type: agent_task
    outcomes:
      ask: { to: answer }
  answer: { type: human_task, role: owner, returnTo: draft }
  done: { type: end }
start:
  - { to: draft }
`)
    // 접힌 보기: 숨은 질문 노드의 문제는 질문을 낸 노드로 간다
    expect(problemTargetNode(real, 'answer')).toBe('draft')
    // 펼친 보기: 질문 노드가 화면에 있으니 그 노드 자신에게 간다
    expect(problemTargetNode(real, 'answer', true)).toBe('answer')
    // 가상 질문 노드는 펼쳐도 서랍으로 열 수 없어 늘 호스트로 간다
    const graph = graphOf(YAML)
    const virtual = graph.nodes.find((n) => n.virtual)!.key
    expect(problemTargetNode(graph, virtual, true)).toBe('draft')
  })

  it('nodeProblemLevels_showAsk_levelsOnQuestionNodeItself', () => {
    const graph = graphOf(`nodes:
  start: { type: start }
  draft:
    type: agent_task
    outcomes:
      ask: { to: answer }
  answer: { type: human_task, role: owner, returnTo: draft }
  done: { type: end }
start:
  - { to: draft }
`)
    const p = problem('ERROR', 'answer')
    expect([...nodeProblemLevels(graph, [p]).keys()]).toEqual(['draft'])
    expect([...nodeProblemLevels(graph, [p], true).keys()]).toEqual(['answer'])
  })

  it('nodeProblemLevels_errorBeatsWarning', () => {
    const graph = graphOf(YAML)
    const m = nodeProblemLevels(graph, [problem('WARNING', 'done'), problem('ERROR', 'done'), problem('WARNING', 'draft'), problem('ERROR', null)])
    expect(m.get('done')).toBe('ERROR')
    expect(m.get('draft')).toBe('WARNING')
    expect(m.size).toBe(2)
  })
})

describe('problemField(WP-2179)', () => {
  const at = (code: string, line = 1) => ({ code, line, nodeKey: 'a' })
  const YAML_F = [
    'nodes:', // 1
    '  a:', // 2
    '    type: agent_task', // 3
    '    outputs:', // 4
    '      pr:', // 5
    '        type: url', // 6
    '    outcomes:', // 7
    '      ok:', // 8
    '        to: nowhere', // 9
    '    onError:', // 10
    '      to: gone', // 11
    'start:', // 12
    '  - when: { assigneeRole: dev }', // 13
    '    to: nowhere', // 14
    '  - to: nowhere', // 15
  ].join('\n')

  it('codeTable_mapsCodesToFields', () => {
    for (const c of ['TASK_ROLE_MISSING', 'REF_ROLE_UNKNOWN', 'CAPABILITY_MISSING', 'CAPABILITY_UNKNOWN', 'ASSIGNEE_OUTSIDE_TARGET_ROLE', 'ASSIGNMENT_MISSING', 'ASSIGNMENT_NO_ACTIVE']) expect(problemField(at(c)).field).toBe('role')
    expect(problemField(at('REF_SHARED_UNKNOWN')).field).toBe('instructions')
    for (const c of ['TASK_OUTCOME_MISSING', 'NODE_DEAD_END', 'AUTO_LOOP', 'ASK_PATH_MISSING', 'RETURN_TO_WITHOUT_ASK']) expect(problemField(at(c)).field).toBe('outcomes')
    expect(problemField(at('LOOP_WITHOUT_MAX_VISITS')).field).toBe('maxVisits')
    // WP-2345: 결과 이름 없음 경고는 outcomes.<key> 줄이면 그 결과 행에 붙는다
    expect(problemField(at('OUTCOME_NAME_MISSING', 8), YAML_F)).toEqual({ field: 'outcomes', outcomeKey: 'ok' })
    for (const c of ['NODE_UNREACHABLE', 'ROLE_UNUSED', 'NODE_TYPE_UNKNOWN', 'DECISION_DEFAULT_MISSING', 'END_MISSING']) expect(problemField(at(c)).field).toBe('header')
  })

  it('refContextUnknown_instructionsLineOnly', () => {
    const y = ['nodes:', '  a:', '    type: agent_task', '    instructions: |', '      {{ctx.x}}', '  b:', '    type: decision', '    conditions:', '      - when: { context: q.x, equals: 1 }', '        to: a'].join('\n')
    expect(problemField(at('REF_CONTEXT_UNKNOWN', 5), y).field).toBe('instructions')
    // 분기 조건 줄의 참조 문제는 그 조건 줄(WP-2181 — 분기 서랍 「조건」 절)
    expect(problemField(at('REF_CONTEXT_UNKNOWN', 9), y)).toEqual({ field: 'conditions', conditionIndex: 0 })
    expect(problemField(at('REF_CONTEXT_UNKNOWN')).field).toBe('header')
  })

  it('startCodes_goToStartSteps_evenWithoutNodeKey', () => {
    for (const c of ['START_CONDITIONS_EMPTY', 'START_COUNT', 'START_CONTEXT_UNAVAILABLE']) {
      expect(problemField({ code: c, line: 1, nodeKey: null }).field).toBe('startSteps')
    }
    expect(problemField({ code: 'START_CONTEXT_UNAVAILABLE', line: 15, nodeKey: null }, YAML_F)).toEqual({ field: 'startSteps', startIndex: 1 })
  })

  it('refNodeUnknown_splitsByLine', () => {
    expect(problemField(at('REF_NODE_UNKNOWN', 9), YAML_F)).toEqual({ field: 'outcomes', outcomeKey: 'ok' })
    expect(problemField(at('REF_NODE_UNKNOWN', 11), YAML_F)).toEqual({ field: 'onError' })
    expect(problemField(at('REF_NODE_UNKNOWN', 14), YAML_F)).toEqual({ field: 'startSteps', startIndex: 0 })
    expect(problemField(at('REF_NODE_UNKNOWN', 3), YAML_F)).toEqual({ field: 'header' })
    expect(problemField(at('REF_NODE_UNKNOWN', 99), YAML_F).field).toBe('outcomes')
  })

  it('outputsLine_goesToThatOutput', () => {
    expect(problemField(at('CONTEXT_TYPE_MISMATCH', 6), YAML_F)).toEqual({ field: 'outputs', outputKey: 'pr' })
    expect(problemField(at('CONTEXT_TYPE_MISMATCH', 3), YAML_F).field).toBe('header')
  })

  it('refRoleUnknown_onStartLine_goesToStartSteps', () => {
    expect(problemField(at('REF_ROLE_UNKNOWN', 13), YAML_F)).toEqual({ field: 'startSteps', startIndex: 0 })
    expect(problemField(at('REF_ROLE_UNKNOWN', 3), YAML_F).field).toBe('role')
  })

  it('problemTab_flowFieldsOnly', () => {
    expect(problemTab({ code: 'REF_NODE_UNKNOWN', line: 11 }, YAML_F)).toBe('flow')
    expect(problemTab({ code: 'REF_NODE_UNKNOWN', line: 14 }, YAML_F)).toBe('settings')
    expect(problemTab({ code: 'START_COUNT', line: 1 })).toBe('settings')
  })

  it('problemTargetNode_nullKeyStartCode_resolvesStartNode', () => {
    const graph = graphOf(YAML)
    expect(problemTargetNode(graph, null, false, 'START_CONDITIONS_EMPTY')).toBe('start')
    expect(problemTargetNode(graph, null, false, 'END_MISSING')).toBeNull()
    expect(problemTargetNode(graph, null)).toBeNull()
  })

  it('formatStay_buckets', () => {
    expect(formatStay(30_000)).toBe('1분 미만')
    expect(formatStay(600_000)).toBe('10분')
    expect(formatStay(3_600_000)).toBe('1시간')
    expect(formatStay(90_000_000)).toBe('1일')
  })
})

describe('problem row helpers(WP-2179)', () => {
  it('sameKeys_ignoresOrderAndDuplicates_addedKeysAreNewOnly', () => {
    expect(sameKeys(new Set(['b', 'a', 'b']), new Set(['a', 'b']))).toBe(true)
    expect(sameKeys(new Set(['a']), new Set(['a', 'c']))).toBe(false)
    expect(addedKeys(new Set(['a']), new Set(['a', 'c']))).toEqual(['c'])
    expect(addedKeys(new Set(['a', 'c']), new Set(['a']))).toEqual([])
  })
  it('toggleIn_addsOrRemoves_withoutTouchingInput', () => {
    const base = new Set([1, 2])
    expect([...toggleIn(base, 3, true)]).toEqual([1, 2, 3])
    expect([...toggleIn(base, 1, false)]).toEqual([2])
    expect([...base]).toEqual([1, 2])
  })
  it('worstLevel', () => {
    expect(worstLevel([])).toBeUndefined()
    expect(worstLevel([{ severity: 'WARNING' }])).toBe('WARNING')
    expect(worstLevel([{ severity: 'WARNING' }, { severity: 'ERROR' }])).toBe('ERROR')
  })
})

describe('placeNodeProblems(WP-2179)', () => {
  const Y = [
    'nodes:', //1
    '  dev:', //2
    '    type: agent_task', //3
    '    outcomes:', //4
    '      ok: { to: qa }', //5
    '    outputs:', //6
    '      pr: { type: url }', //7
    '  human:', //8
    '    type: human_task', //9
    '    outputs:', //10
    '      memo: { type: string }', //11
    '  qa: { type: end }', //12
    '',
  ].join('\n')
  const p = (code: string, line: number): WorkflowProblem => ({ severity: 'ERROR', code, message: code, line, column: 1, nodeKey: 'dev' })
  const place = (key: string, problems: WorkflowProblem[]) => placeNodeProblems(problems, Y, readNodeDetail(Y, key)!)

  // 설계 「칸 아래 경고」 표 — 줄 키 있는 결과 문제는 그 줄, 줄 키 없는 절 단위 문제는 결과 절에 남는다
  it('outcomeProblemOnRow_andKeyless_stayInField', () => {
    const codes = ['TASK_OUTCOME_MISSING', 'NODE_DEAD_END', 'AUTO_LOOP', 'ASK_PATH_MISSING', 'RETURN_TO_WITHOUT_ASK']
    const r = place('dev', [p('REF_NODE_UNKNOWN', 5), ...codes.map((c) => p(c, 3))])
    expect(r.placed.map((x) => [x.field, x.outcomeKey])).toEqual([['outcomes', 'ok'], ...codes.map(() => ['outcomes', undefined])])
    expect(r.header).toEqual([])
  })
  // 없는 결과 키를 가리키는 문제와 결과 칸이 없는 종류(end)의 결과 문제는 머리로 올린다
  it('outcomeProblem_unknownRowOrNoOutcomesField_goesToHeader', () => {
    const noRows = placeNodeProblems([p('REF_NODE_UNKNOWN', 5)], Y, { ...readNodeDetail(Y, 'dev')!, outcomes: [] })
    expect(noRows.header.map((x) => x.code)).toEqual(['REF_NODE_UNKNOWN'])
    expect(place('qa', [p('NODE_DEAD_END', 12)]).header.map((x) => x.code)).toEqual(['NODE_DEAD_END'])
  })
  it('outputsProblem_headerWhenSectionHidden', () => {
    expect(place('dev', [p('CONTEXT_TYPE_MISMATCH', 7)]).placed.map((x) => x.field)).toEqual(['outputs'])
    expect(place('human', [p('CONTEXT_TYPE_MISMATCH', 11)]).header.map((x) => x.code)).toEqual(['CONTEXT_TYPE_MISMATCH'])
  })
  it('flowFieldProblems_headerOnNodeWithoutThoseFields', () => {
    const r = place('qa', [p('LOOP_WITHOUT_MAX_VISITS', 12)])
    expect(r.header).toHaveLength(1)
    expect(place('dev', [p('LOOP_WITHOUT_MAX_VISITS', 3)]).placed.map((x) => x.field)).toEqual(['maxVisits'])
  })
  // 시작 단계 절은 시작 노드에만 있다 — 다른 노드에 붙은 START_* 는 머리로, 시작 노드에서는 절에
  it('startStepsProblem_onlyPlacedOnStartNode', () => {
    expect(place('dev', [p('START_COUNT', 3)]).header.map((x) => x.code)).toEqual(['START_COUNT'])
    const start = placeNodeProblems([p('START_CONDITIONS_EMPTY', 1)], 'nodes:\n  s: { type: start }\n', readNodeDetail('nodes:\n  s: { type: start }\n', 's')!)
    expect(start.placed.map((x) => x.field)).toEqual(['startSteps'])
  })
  // decision 조건(when.assigneeRole)의 REF_ROLE_UNKNOWN — 담당 칸이 아니라 그 조건 줄(WP-2181 — 분기 서랍 「조건」 절, 칸 있는 종류에서는 담당 칸)
  it('roleProblem_onDecisionConditionLine_goesToThatCondition', () => {
    const D = 'nodes:\n  d:\n    type: decision\n    conditions:\n      - { when: { assigneeRole: ghost }, to: qa }\n  qa: { type: end }\n'
    const r = placeNodeProblems([p('REF_ROLE_UNKNOWN', 5)], D, readNodeDetail(D, 'd')!)
    expect(r.header).toEqual([])
    expect(r.placed.map(({ field, conditionIndex }) => ({ field, conditionIndex }))).toEqual([{ field: 'conditions', conditionIndex: 0 }])
    expect(place('dev', [p('REF_ROLE_UNKNOWN', 3)]).placed.map((x) => x.field)).toEqual(['role'])
  })

  // WP-2181 — 분기 노드의 문제는 모두 「조건」 절로: 조건 줄 안이면 그 줄(conditionIndex), 그 밖(default·노드 단위)은 절 아래(순번 없음)
  it('decisionProblems_allPlacedInConditionsSection', () => {
    const D = [
      'nodes:', // 1
      '  d:', // 2
      '    type: decision', // 3
      '    conditions:', // 4
      '      - { when: { context: a.x, equals: 1 }, to: qa }', // 5
      '      - when: { context: a.y, gte: 2 }', // 6
      '        to: ghost', // 7
      '    default: ghost', // 8
      '  qa: { type: end }', // 9
    ].join('\n')
    const r = placeNodeProblems([p('REF_NODE_UNKNOWN', 7), p('REF_NODE_UNKNOWN', 8), p('DECISION_DEFAULT_MISSING', 2), p('CONDITION_COMPARE_TYPE', 5)], D, readNodeDetail(D, 'd')!)
    expect(r.header).toEqual([])
    expect(r.placed.map(({ field, conditionIndex, problem }) => [problem.line, field, conditionIndex])).toEqual([
      [7, 'conditions', 1],
      [8, 'conditions', undefined],
      [2, 'conditions', undefined],
      [5, 'conditions', 0],
    ])
    // 조건 칸은 다른 종류에는 없다 — 분기가 아닌 노드에 붙으면 머리
    const notDecision = placeNodeProblems([p('REF_CONTEXT_UNKNOWN', 5)], D.replace('type: decision', 'type: agent_task'), readNodeDetail(D.replace('type: decision', 'type: agent_task'), 'd')!)
    expect(notDecision.header.map((x) => x.code)).toEqual(['REF_CONTEXT_UNKNOWN'])
  })

  // WP-2181 리뷰 — 분기 서랍이 고칠 수 없는 문제(조건 아닌 줄·목록 밖 순번·default 밖 노드 문제)만 YAML 단추를 부른다
  it('decisionNeedsYaml_onlyForProblemsDrawerCannotFix', () => {
    const D = [
      'nodes:', // 1
      '  d:', // 2
      '    type: decision', // 3
      '    conditions:', // 4
      '      - { when: { context: a.x, equals: 1 }, to: qa }', // 5
      '      - { when: { assigneeRole: ghost }, to: qa }', // 6
      '    default: ghost', // 7
      '  qa: { type: end }', // 8
    ].join('\n')
    const rows = [{ index: 0, kind: 'context' as const }, { index: 1, kind: 'other' as const }]
    expect(decisionNeedsYaml([{ problem: p('CONDITION_COMPARE_TYPE', 5), conditionIndex: 0 }], D, rows)).toBe(false)
    expect(decisionNeedsYaml([{ problem: p('REF_NODE_UNKNOWN', 7) }], D, rows)).toBe(false)
    expect(decisionNeedsYaml([{ problem: p('DECISION_DEFAULT_MISSING', 2) }], D, rows)).toBe(false)
    expect(decisionNeedsYaml([{ problem: p('REF_ROLE_UNKNOWN', 6), conditionIndex: 1 }], D, rows)).toBe(true)
    expect(decisionNeedsYaml([{ problem: p('REF_NODE_UNKNOWN', 5), conditionIndex: 5 }], D, rows)).toBe(true)
    expect(decisionNeedsYaml([{ problem: p('NODE_UNREACHABLE', 3) }], D, rows)).toBe(true)
  })
})

// WP-2179 — nodeKey 없는 start 항목의 역할·도착 문제는 yaml 줄 위치로 시작 노드에 잇는다(yaml 을 안 주면 예전처럼 null)
describe('problemTargetNode start line(WP-2179)', () => {
  const Y = 'roles:\n  lead: {}\nnodes:\n  s: { type: start }\n  a: { type: agent_task, role: lead }\nstart:\n  - { when: { assigneeRole: ghost }, to: a }\n'
  it('nullKeyProblemOnStartLine_goesToStartNode', () => {
    const graph = graphOf(Y)
    expect(problemTargetNode(graph, null, false, 'REF_ROLE_UNKNOWN', { yaml: Y, line: 7 })).toBe('s')
    expect(problemTargetNode(graph, null, false, 'REF_ROLE_UNKNOWN')).toBeNull()
    expect(problemTargetNode(graph, null, false, 'REF_ROLE_UNKNOWN', { yaml: Y, line: 2 })).toBeNull()
    expect(nodeProblemLevels(graph, [{ severity: 'ERROR', code: 'REF_ROLE_UNKNOWN', message: '', line: 7, column: 1, nodeKey: null }], false, Y).get('s')).toBe('ERROR')
  })
})

// 리뷰 #1 — 문제가 많아도 같은 YAML 은 한 번만 파싱하고, 서랍 문제 거르기는 판정기 하나로 problemTargetNode 와 같은 답을 낸다
describe('line area parse cache(WP-2179 리뷰)', () => {
  const Y = 'roles:\n  lead: {}\nnodes:\n  s: { type: start }\n  a: { type: agent_task, role: lead }\nstart:\n  - { when: { assigneeRole: ghost }, to: a }\n  - { when: { assigneeRole: lead }, to: zz }\n'
  const many: WorkflowProblem[] = Array.from({ length: 30 }, (_, i) => ({
    severity: 'WARNING', code: i % 2 ? 'REF_ROLE_UNKNOWN' : 'REF_NODE_UNKNOWN', message: '', line: 7 + (i % 2), column: 1, nodeKey: null,
  }))

  it('manyProblems_parseYamlOnce', () => {
    const graph = graphOf(Y)
    const parse = vi.mocked(yamlLib.parseDocument)
    parse.mockClear()
    nodeProblemLevels(graph, many, false, Y)
    problemsForNode(graph, many, 's', false, Y)
    const detail = readNodeDetail(Y, 's')!
    const before = parse.mock.calls.filter((c) => c[0] === Y).length
    placeNodeProblems(many, Y, detail)
    // readNodeDetail 은 자기 파싱을 하므로 그 몫을 빼고 줄 위치 판정 몫만 센다 — 30 문제 × 세 함수에도 한 번
    expect(before).toBeLessThanOrEqual(2)
    expect(parse.mock.calls.filter((c) => c[0] === Y).length).toBe(before)
  })

  it('problemsForNode_matchesProblemTargetNode', () => {
    const graph = graphOf(Y)
    const mixed = [...many, problem('ERROR', 'a'), problem('ERROR', 'ghost')]
    for (const key of ['s', 'a']) {
      expect(problemsForNode(graph, mixed, key, false, Y)).toEqual(
        mixed.filter((p) => problemTargetNode(graph, p.nodeKey, false, p.code, { yaml: Y, line: p.line }) === key),
      )
    }
    expect(problemsForNode(graph, mixed, 's', false, Y)).toHaveLength(30)
  })
})

// 리뷰 #9 — 새 결과 이름은 다른 결과가 쓰지 않은 가장 작은 「결과 N」
describe('nextOutcomeName(WP-2179 리뷰)', () => {
  it('smallestUnusedN', () => {
    expect(nextOutcomeName([])).toBe('결과 1')
    expect(nextOutcomeName([{ name: '제출' }, {}])).toBe('결과 1')
    expect(nextOutcomeName([{ name: '결과 1' }, { name: '결과 3' }])).toBe('결과 2')
    expect(nextOutcomeName([{ name: '결과 1' }, { name: ' 결과 2 ' }])).toBe('결과 3')
  })
})

// WP-2179 리뷰(/simplify) — 질문 경로 고치기 판단은 askFixFor 한 곳. 단추 보이기 조건을 순수 함수로 지킨다
describe('askFixFor', () => {
  const Y = `nodes:
  work: { type: agent_task, name: 작업, role: dev, outcomes: { done: { to: end } } }
  asked: { type: agent_task, name: 묻는 작업, role: dev, outcomes: { ask: { to: other } } }
  other: { type: human_task, name: 다른 답변, role: owner, returnTo: asked, outcomes: { answered: { to: asked } } }
  pick: { type: decision, name: 고르기, default: end }
  help: { type: human_task, name: 도움, role: owner, returnTo: work }
  help2: { type: human_task, name: 도움2, role: owner, returnTo: asked }
  help3: { type: human_task, name: 도움3, role: owner, returnTo: pick }
  end: { type: end }
`
  const parsed = parseWorkflowGraph(Y)
  if (!('graph' in parsed)) throw new Error('fixture')
  const graph = parsed.graph
  const p = (code: string, nodeKey: string): WorkflowProblem => ({ severity: 'ERROR', code, message: 'm', line: 1, column: 1, nodeKey })

  it('askPathMissing_addsAskPath', () => {
    const fix = askFixFor([p('ASK_PATH_MISSING', 'work')], graph, Y, 'work')
    expect(fix?.label).toBe('질문 경로 추가')
    expect(yamlLib.parse(fix!.run(Y)).nodes.work.outcomes.ask.to).toBe('work_ask')
  })
  it('returnToWithoutAsk_ownDrawer_namesTarget', () => {
    const fix = askFixFor([p('RETURN_TO_WITHOUT_ASK', 'help')], graph, Y, 'help')
    expect(fix?.label).toBe('「작업」에서 여기로 질문 경로 잇기')
    expect(yamlLib.parse(fix!.run(Y)).nodes.work.outcomes.ask).toEqual({ to: 'help', assignTo: 'owner', requireComment: true })
  })
  it('returnToWithoutAsk_unsafe_null', () => {
    // 옮겨 온 서랍(문제 노드 ≠ 서랍 노드)·돌아갈 노드가 이미 다른 사람 노드로 물음·분기 노드
    expect(askFixFor([p('RETURN_TO_WITHOUT_ASK', 'help')], graph, Y, 'work')).toBeNull()
    expect(askFixFor([p('RETURN_TO_WITHOUT_ASK', 'help2')], graph, Y, 'help2')).toBeNull()
    expect(askFixFor([p('RETURN_TO_WITHOUT_ASK', 'help3')], graph, Y, 'help3')).toBeNull()
  })
  it('noAskProblem_null', () => {
    expect(askFixFor([p('NODE_DEAD_END', 'work')], graph, Y, 'work')).toBeNull()
  })
})

describe('트리거 문제 칸(WP-2182)', () => {
  const Y = ['schema: genia/workflow@1', 'triggers:', '  - { on: manual }', '  - { on: labelAdded }', 'start: []'].join('\n')
  it('triggerCodes_goToTriggersField_withRowFromLine', () => {
    expect(problemField({ code: 'START_TRIGGERS_EMPTY', line: 1, nodeKey: null }, Y)).toEqual({ field: 'triggers', triggerIndex: undefined })
    expect(problemField({ code: 'START_TRIGGER_VALUE_REQUIRED', line: 4, nodeKey: null }, Y)).toEqual({ field: 'triggers', triggerIndex: 1 })
    expect(problemField({ code: 'START_TRIGGER_DUPLICATE', line: 3, nodeKey: null }, Y)).toEqual({ field: 'triggers', triggerIndex: 0 })
  })
  // 트리거 라벨 경고(이름 바뀜·여러 라벨과 맞음, WP-2225 리뷰 후속)도 머리 줄이 아니라 그 트리거 줄 아래에 뜬다.
  it('triggerLabelWarnings_goToTriggerRow', () => {
    expect(problemField({ code: 'START_TRIGGER_LABEL_RENAMED', line: 4, nodeKey: null }, Y)).toEqual({ field: 'triggers', triggerIndex: 1 })
    expect(problemField({ code: 'START_TRIGGER_LABEL_AMBIGUOUS', line: 4, nodeKey: null }, Y)).toEqual({ field: 'triggers', triggerIndex: 1 })
  })
  it('otherStartCodes_stayOnStartSteps', () => {
    expect(problemField({ code: 'START_ISSUE_TYPE_UNKNOWN', line: 5, nodeKey: null }, Y).field).toBe('startSteps')
  })
})

// 역할 절이 오류 색을 칠할 역할 — 서버가 roles.<키> 자리에 낸 ASSIGNMENT_MISSING 만 고른다(WP-2572 리뷰 후속)
describe('assignmentMissingRoleKeys', () => {
  const Y = `schema: genia/workflow@1
name: 흐름
roles:
  dev: { name: 개발자 }
  asker:
    name: 질문자
nodes:
  build: { type: agent_task, name: 개발, role: dev }
`
  const p = (code: string, line: number, column = 3): WorkflowProblem => ({ severity: 'ERROR', code, message: '', line, column, nodeKey: 'build' })
  it('roleKeyPosition_givesRoleKey', () => {
    expect([...assignmentMissingRoleKeys([p('ASSIGNMENT_MISSING', 4), p('ASSIGNMENT_MISSING', 5)], Y)]).toEqual(['dev', 'asker'])
  })
  it('otherCodesAndNonRoleLines_ignored', () => {
    expect(assignmentMissingRoleKeys([p('ASSIGNMENT_NO_ACTIVE', 4), p('ASSIGNMENT_MISSING', 8), p('ASSIGNMENT_MISSING', 99)], Y).size).toBe(0)
  })
  it('flowStyleRoles_pickKeyByColumn', () => {
    const flow = 'schema: genia/workflow@1\nroles: { dev: { name: 개발 }, asker: { name: 질문 } }\n'
    // 문제 칸이 asker 키 시작이면 asker, dev 키 자리면 dev
    expect([...assignmentMissingRoleKeys([p('ASSIGNMENT_MISSING', 2, flow.split('\n')[1].indexOf('asker') + 1)], flow)]).toEqual(['asker'])
    expect([...assignmentMissingRoleKeys([p('ASSIGNMENT_MISSING', 2, 10)], flow)]).toEqual(['dev'])
  })
})
