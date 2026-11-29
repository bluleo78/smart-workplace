import { describe, expect, it } from 'vitest'

import { ancestorOutputs, compareOptions, conditionSentence, edgeLabel } from './branchConditions'
import { parseWorkflowGraph, type WorkflowGraph } from './graphYaml'

/** YAML 을 그래프로 — 파싱 오류면 테스트를 깬다. */
function graphOf(yaml: string): WorkflowGraph {
  const r = parseWorkflowGraph(yaml)
  if ('error' in r) throw new Error(r.error)
  return r.graph
}

const base = { nodeName: '분류' }

describe('conditionSentence — 접힌 줄 문장', () => {
  it('설계 예 여섯 가지', () => {
    expect(conditionSentence({ ...base, outputName: '규모', outputType: 'choice', op: 'equals', value: '큼' })).toBe('「분류」의 규모가 「큼」이면')
    expect(conditionSentence({ ...base, outputName: '예상 시간', outputType: 'number', op: 'gte', value: 8 })).toBe('「분류」의 예상 시간이 8 이상이면')
    expect(conditionSentence({ ...base, outputName: '영역', outputType: 'string', op: 'contains', value: '결제' })).toBe('「분류」의 영역에 「결제」가 들어 있으면')
    expect(conditionSentence({ nodeName: '리뷰', outputName: 'PR 주소', outputType: 'url', op: 'empty', value: false })).toBe('「리뷰」의 PR 주소가 있으면')
    expect(conditionSentence({ ...base, outputName: '기획 필요', outputType: 'boolean', op: 'equals', value: true })).toBe('「분류」의 기획 필요가 체크됨이면')
    expect(conditionSentence({ ...base, outputName: '영역', outputType: 'string', op: 'empty', value: true })).toBe('「분류」의 영역이 비어 있으면')
  })

  it('조사는 끝소리에 맞추고 한글이 아니면 둘 다 적는다', () => {
    expect(conditionSentence({ ...base, outputName: '영역', outputType: 'string', op: 'contains', value: '연동' })).toBe('「분류」의 영역에 「연동」이 들어 있으면')
    expect(conditionSentence({ ...base, outputName: 'PR', outputType: 'url', op: 'empty', value: true })).toBe('「분류」의 PR이(가) 없으면')
    expect(conditionSentence({ ...base, outputName: '영역', outputType: 'string', op: 'equals', value: '결제' })).toBe('「분류」의 영역이 「결제」와 같으면')
    expect(conditionSentence({ ...base, outputName: '영역', outputType: 'string', op: 'equals', value: '연동' })).toBe('「분류」의 영역이 「연동」과 같으면')
    expect(conditionSentence({ ...base, outputName: '영역', outputType: 'string', op: 'contains', value: 'API' })).toBe('「분류」의 영역에 「API」이(가) 들어 있으면')
  })

  it('숫자 비교·체크 안 됨·URL 없으면', () => {
    expect(conditionSentence({ ...base, outputName: '점수', outputType: 'number', op: 'lt', value: 3 })).toBe('「분류」의 점수가 3 미만이면')
    expect(conditionSentence({ ...base, outputName: '점수', outputType: 'number', op: 'equals', value: 3 })).toBe('「분류」의 점수가 3이면')
    expect(conditionSentence({ ...base, outputName: '기획 필요', outputType: 'boolean', op: 'equals', value: false })).toBe('「분류」의 기획 필요가 체크 안 됨이면')
    expect(conditionSentence({ nodeName: '리뷰', outputName: 'PR 주소', outputType: 'url', op: 'empty', value: true })).toBe('「리뷰」의 PR 주소가 없으면')
  })
})

describe('edgeLabel — 간선 라벨', () => {
  it('노드 이름 없이 짧게', () => {
    expect(edgeLabel({ ...base, outputName: '규모', outputType: 'choice', op: 'equals', value: '큼' })).toBe('규모가 큼')
    expect(edgeLabel({ ...base, outputName: '예상 시간', outputType: 'number', op: 'gte', value: 8 })).toBe('예상 시간 8 이상')
    expect(edgeLabel({ ...base, outputName: '영역', outputType: 'string', op: 'contains', value: '결제' })).toBe('영역 결제 포함')
    expect(edgeLabel({ ...base, outputName: 'PR 주소', outputType: 'url', op: 'empty', value: false })).toBe('PR 주소 있음')
    expect(edgeLabel({ ...base, outputName: '기획 필요', outputType: 'boolean', op: 'equals', value: false })).toBe('기획 필요가 체크 안 됨')
  })

  // 최종 리뷰 — 값이 빈 새 조건이면 끝·가운데 공백이 남지 않는다
  it('값이 빈 조건은 공백 없이', () => {
    expect(edgeLabel({ ...base, outputName: '규모', outputType: 'choice', op: 'equals', value: '' })).toBe('규모가')
    expect(edgeLabel({ ...base, outputName: '예상 시간', outputType: 'number', op: 'gte', value: '' })).toBe('예상 시간 이상')
  })

  // 리뷰 — 겹친 반각 공백만 줄인다: 사용자가 적은 전각 공백(U+3000)은 가운데·끝 모두 그대로 둔다
  it('전각 공백은 바꾸지 않는다', () => {
    expect(edgeLabel({ ...base, outputName: '규모', outputType: 'choice', op: 'equals', value: '큼\u3000\u3000크다' })).toBe('규모가 큼\u3000\u3000크다')
    expect(edgeLabel({ ...base, outputName: '규모', outputType: 'choice', op: 'equals', value: '큼\u3000' })).toBe('규모가 큼\u3000')
  })

  it('20자를 넘으면 19자 + 말줄임', () => {
    const label = edgeLabel({ ...base, outputName: '아주 긴 출력 이름입니다', outputType: 'choice', op: 'equals', value: '아주 긴 선택 항목' })
    expect([...label]).toHaveLength(20)
    expect(label.endsWith('…')).toBe(true)
    expect(label).toBe('아주 긴 출력 이름입니다가 아주 긴…')
  })
})

describe('compareOptions — 출력 유형별 비교', () => {
  it('유형별 라벨', () => {
    expect(compareOptions('number').map((o) => o.label)).toEqual(['같으면', '이상', '이하', '초과', '미만'])
    expect(compareOptions('string').map((o) => o.label)).toEqual(['와(과) 같으면', '이(가) 들어 있으면', '비어 있으면'])
    expect(compareOptions('url').map((o) => o.label)).toEqual(['있으면', '없으면'])
    expect(compareOptions('boolean').map((o) => o.label)).toEqual(['체크됨', '체크 안 됨'])
    expect(compareOptions('choice')).toHaveLength(1)
  })

  it('고정 값이 있는 비교는 키와 값을 함께 준다', () => {
    expect(compareOptions('boolean')).toEqual([
      { key: 'equals', value: true, label: '체크됨' },
      { key: 'equals', value: false, label: '체크 안 됨' },
    ])
    expect(compareOptions('url')).toEqual([
      { key: 'empty', value: false, label: '있으면' },
      { key: 'empty', value: true, label: '없으면' },
    ])
    expect(compareOptions('string')[2]).toEqual({ key: 'empty', value: true, label: '비어 있으면' })
    expect(compareOptions('number').map((o) => o.key)).toEqual(['equals', 'gte', 'lte', 'gt', 'lt'])
  })
})

describe('ancestorOutputs — 조건 첫 칸 후보', () => {
  const Y = [
    'nodes:',
    '  start: { type: start }',
    '  classify:',
    '    type: agent_task',
    '    name: 분류',
    '    outputs:',
    '      size: { type: choice, name: 규모, options: [큼, 작음] }',
    '      hours: { type: number }',
    '    outcomes:',
    '      done: { to: pick }',
    '  pick:',
    '    type: decision',
    '    name: 분기',
    '    conditions:',
    '      - { when: { context: classify.size, equals: 큼 }, to: plan }',
    '    default: end',
    '  plan:',
    '    type: agent_task',
    '    name: 기획',
    '    outputs:',
    '      doc: { type: url, name: 문서 }',
    '    outcomes:',
    '      done: { to: end }',
    '  end: { type: end }',
    'start:',
    '  - { when: { assigneeRole: ai }, to: classify }',
    '',
  ].join('\n')

  it('분기 앞 노드의 출력만 — 분기 뒤 노드·분기 자신은 없다', () => {
    expect(ancestorOutputs(graphOf(Y), 'pick')).toEqual([
      { context: 'classify.size', nodeKey: 'classify', nodeName: '분류', outputKey: 'size', outputName: '규모', type: 'choice', options: ['큼', '작음'] },
      { context: 'classify.hours', nodeKey: 'classify', nodeName: '분류', outputKey: 'hours', outputName: 'hours', type: 'number' },
    ])
  })

  it('되돌림 루프로 닿는 뒤 노드의 출력도 넣는다', () => {
    const loop = Y.replace("      done: { to: end }\n  end", "      done: { to: end }\n      again: { to: classify }\n  end")
    expect(ancestorOutputs(graphOf(loop), 'pick').map((o) => o.context)).toEqual(['classify.size', 'classify.hours', 'plan.doc'])
  })

  it('분기 자신에게 출력이 있어도 넣지 않는다', () => {
    const self = Y.replace('    name: 분기\n', '    name: 분기\n    outputs:\n      x: { type: string }\n').replace('      done: { to: pick }', '      done: { to: pick }\n      back: { to: classify }')
    const withSelfLoop = self.replace('    default: end', '    default: pick_back\n  pick_back:\n    type: agent_task\n    outcomes:\n      done: { to: pick }')
    expect(ancestorOutputs(graphOf(withSelfLoop), 'pick').map((o) => o.nodeKey)).not.toContain('pick')
  })
})
