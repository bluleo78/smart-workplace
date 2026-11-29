import { describe, expect, it } from 'vitest'

import { labelWidth } from './labelWidth'
import { fullEdgeLabel, groupByEndpoints, JOIN_EDGE_LABEL_MAX_WIDTH, joinEdgeLabels } from './parallelEdges'

describe('groupByEndpoints', () => {
  it('같은 출발·도착 간선을 처음 나온 순서로 묶고 반대 방향은 따로 둔다', () => {
    const groups = groupByEndpoints([
      { from: 'a', to: 'b', label: 'answered' },
      { from: 'b', to: 'a', label: '돌아가기' },
      { from: 'a', to: 'b', label: '오류' },
    ])
    expect(groups.map((g) => [g.from, g.to, joinEdgeLabels(g.members.map((m) => m.label))])).toEqual([
      ['a', 'b', 'answered · 오류'],
      ['b', 'a', '돌아가기'],
    ])
  })
})

describe('joinEdgeLabels', () => {
  it('상한 안에 드는 라벨은 이어 붙인 그대로 둔다', () => {
    expect(joinEdgeLabels(['규모가 큼', '영역 결제 포함'])).toBe('규모가 큼 · 영역 결제 포함')
    // 23자(labelWidth 225px) — 상한(240px) 안. 여기가 잘리면 상한이 상시 걸린다
    expect(joinEdgeLabels(['조건 1', '조건 2', '조건 3', '기본'])).toBe('조건 1 · 조건 2 · 조건 3 · 기본')
  })

  it('상한을 넘으면 완결된 라벨까지만 채우고 「…」로 표시한다', () => {
    const joined = joinEdgeLabels(['규모가 큼', '예상 시간 0.05 이상', '영역 결제 포함', '기획 필요가 체크됨'])
    expect(labelWidth(joined)).toBeLessThanOrEqual(JOIN_EDGE_LABEL_MAX_WIDTH)
    expect(joined).toBe('규모가 큼 · 예상 시간 0.05 이상…')
  })

  it('라벨 가운데에서 자르지 않는다 — 잘린 라벨 대신 통째로 뺀다', () => {
    const joined = joinEdgeLabels(['a'.repeat(40), 'b'.repeat(10)])
    expect(labelWidth(joined)).toBeLessThanOrEqual(JOIN_EDGE_LABEL_MAX_WIDTH)
    expect(joined).toBe(`${'a'.repeat(29)}…`)
    expect(joined.includes('b')).toBe(false)
    expect(joined.endsWith(' ·…')).toBe(false)
  })

  it('첫 라벨 하나도 상한에 안 들면 글자 단위로 잘라 「…」를 붙인다', () => {
    const joined = joinEdgeLabels(['ㄱ'.repeat(40), '짧음'])
    expect(labelWidth(joined)).toBeLessThanOrEqual(JOIN_EDGE_LABEL_MAX_WIDTH)
    expect(joined).toBe(`${'ㄱ'.repeat(17)}…`)
  })

  it('한 글자 라벨을 여럿 이어 붙여도 상한을 넘지 않는다', () => {
    const joined = joinEdgeLabels(['가', '나', '다', '라', '마', '바', '사', '아', '자', '차'])
    expect(labelWidth(joined)).toBeLessThanOrEqual(JOIN_EDGE_LABEL_MAX_WIDTH)
  })

  it('합친 폭이 상한과 정확히 같으면 자르지 않는다', () => {
    expect(labelWidth('가나다라 · ' + 'x'.repeat(21))).toBe(JOIN_EDGE_LABEL_MAX_WIDTH)
    expect(joinEdgeLabels(['가나다라', 'x'.repeat(21)])).toBe('가나다라 · ' + 'x'.repeat(21))
  })

  it('앞 라벨이 상한에 안 들면 뒤의 짧은 라벨을 끼워 넣지 않는다', () => {
    // 첫 라벨 + 「…」 는 상한 안(211px)이고 둘째까지 합치면 428px — 셋째는 상한 안이어도 뒤로 미루지 않는다
    expect(joinEdgeLabels(['ㄱ'.repeat(15), 'ㄱ'.repeat(15), '가'])).toBe('ㄱ'.repeat(15) + '…')
  })
})

describe('fullEdgeLabel', () => {
  it('상한을 넘어도 자르지 않고 같은 구분자로 잇는다 — 줄인 라벨의 전체 문구(WP-2195 리뷰 후속)', () => {
    const labels = ['규모가 큼', '예상 시간 0.05 이상', '영역 결제 포함', '기획 필요가 체크됨']
    expect(fullEdgeLabel(labels)).toBe('규모가 큼 · 예상 시간 0.05 이상 · 영역 결제 포함 · 기획 필요가 체크됨')
    expect(joinEdgeLabels(labels)).not.toBe(fullEdgeLabel(labels))
    expect(fullEdgeLabel(['하나'])).toBe('하나')
  })
})
