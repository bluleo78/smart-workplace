import { describe, expect, it } from 'vitest'

import { mkAskModel, mkModel } from '@/test/kits/projects/workflowRunFixtures'

import { curvedPath, pathEntersBox } from './graphCurves'
import { compactEdgeCurves, type CompactRunGraph, layoutCompactRunGraph, layoutWorkflowGraph, outgoingEdges } from './workflowGraphLayout'
import type { WorkflowModel, WorkflowModelNode } from './workflows'

describe('outgoingEdges 결과 표시 이름', () => {
  it('outgoingEdges_outcomeLabel_usesNameThenDefaultThenKey', () => {
    const node = {
      key: 'x', type: 'human_task', use: [], requires: [], outputs: [], conditions: [],
      outcomes: [
        { key: 'approve', name: '승인', to: 'x', requireComment: false },
        { key: 'ask', to: 'y', requireComment: false },
        { key: 'go', to: 'z', requireComment: false },
      ],
    } as unknown as WorkflowModelNode
    expect(outgoingEdges(node, mkModel()).map((e) => e.label)).toEqual(['승인', '질문', 'go'])
  })

  // WP-2181 리뷰 — 게시 모델·실행 보기 그래프도 편집기처럼 분기 조건을 요약하고 default 는 「그 밖이면」
  it('outgoingEdges_decisionConditions_summarizedLikeEditor', () => {
    const model = mkModel()
    model.nodes.push({
      key: 'cls', type: 'agent_task', use: [], requires: [], conditions: [], outcomes: [],
      outputs: [
        { key: 'size', type: 'choice', required: true, name: '규모', options: ['큼', '작음'] },
        { key: 'hours', type: 'number', required: false, name: '예상 시간' },
      ],
    } as unknown as WorkflowModelNode)
    const decision = {
      key: 'd', type: 'decision', use: [], requires: [], outputs: [], outcomes: [], defaultTo: 'b',
      conditions: [
        { contextKey: 'cls.size', op: 'EQUALS', equalsValue: '큼', to: 'a' },
        { contextKey: 'cls.hours', op: 'GTE', equalsValue: 8, to: 'a' },
        // 옛 꼴(op 없음) — 같으면, 모델에 없는 출력이면 출력 키로
        { contextKey: 'cls.area', equalsValue: '결제', to: 'b' },
        { assigneeRole: 'lead', to: 'b' },
      ],
    } as unknown as WorkflowModelNode
    expect(outgoingEdges(decision, model).map((e) => e.label)).toEqual(['규모가 큼', '예상 시간 8 이상', 'area이(가) 결제', '조건 4', '그 밖이면'])
  })
})

describe('layoutWorkflowGraph', () => {
  it('layout_placesEveryNodeAndEdge', () => {
    const g = layoutWorkflowGraph(mkModel())
    expect(g.nodes).toHaveLength(4)
    for (const n of g.nodes) {
      expect(Number.isFinite(n.x)).toBe(true)
      expect(Number.isFinite(n.y)).toBe(true)
    }
    // start→a, a→b, b→end, b.onError→a. 없는 노드(ghost)로 가는 outcome 은 뺀다.
    expect(g.edges).toHaveLength(4)
    expect(g.edges.map((e) => e.label)).toContain('오류')
    expect(g.edges.some((e) => e.to === 'ghost')).toBe(false)
  })
  it('layout_mergesParallelEdgesIntoOneLabel', () => {
    const g = layoutWorkflowGraph(mkAskModel())
    const back = g.edges.filter((e) => e.from === 'work_ask' && e.to === 'work')
    expect(back).toHaveLength(1)
    expect(back[0].label).toBe('답변 · 돌아가기')
    expect(back[0].points.length).toBeGreaterThanOrEqual(2)
  })
  it('layout_mergesThreeParallelEdges', () => {
    const m = mkAskModel()
    const ask = m.nodes.find((n) => n.key === 'work_ask')!
    ask.defaultTo = 'work'
    const back = layoutWorkflowGraph(m).edges.filter((e) => e.from === 'work_ask' && e.to === 'work')
    expect(back.map((e) => e.label)).toEqual(['답변 · 그 밖이면 · 돌아가기'])
  })
  it('layout_keepsOppositeDirectionEdgesSeparate', () => {
    const g = layoutWorkflowGraph(mkModel())
    expect(g.edges.filter((e) => e.from === 'a' && e.to === 'b')).toHaveLength(1)
    expect(g.edges.filter((e) => e.from === 'b' && e.to === 'a').map((e) => e.label)).toEqual(['오류'])
  })
  it('layout_oppositeAskEdgesPlaceLabelsApart', () => {
    // 질문 경로의 갈 때(ask)·돌아올 때(answered · 돌아가기) 선은 방향이 달라 합치지 않는다 — 라벨 자리(중간 꺾임점)도 겹치면 안 된다.
    const g = layoutWorkflowGraph(mkAskModel())
    const mid = (from: string, to: string) => {
      const pts = g.edges.find((e) => e.from === from && e.to === to)!.points
      return pts[Math.floor(pts.length / 2)]
    }
    const go = mid('work', 'work_ask')
    const back = mid('work_ask', 'work')
    expect(Math.hypot(go.x - back.x, go.y - back.y)).toBeGreaterThan(10)
  })
})

// ---- compact 실행 그래프(WP-2157) ----
const mkNode = (key: string, type: string, extra: Partial<WorkflowModelNode> = {}): WorkflowModelNode => ({
  key, type, use: [], requires: [], outputs: [], outcomes: [], conditions: [], ...extra,
})
const oc = (key: string, to: string) => ({ key, to, requireComment: false })

/** DFB 데모 모델: start→dev(done→review, ask→dev_ask), review(merged→end, rework→dev, ask→review_ask). */
function dfbModel(): WorkflowModel {
  return {
    nodes: [
      mkNode('start', 'start', { outcomes: [oc('go', 'dev')] }),
      mkNode('dev', 'human_task', { name: '개발', outcomes: [oc('done', 'review'), oc('ask', 'dev_ask')] }),
      mkNode('dev_ask', 'human_task', { returnTo: 'dev', outcomes: [oc('answered', 'dev')] }),
      mkNode('review', 'human_task', { name: '리뷰', outcomes: [oc('merged', 'end'), oc('rework', 'dev'), oc('ask', 'review_ask')] }),
      mkNode('review_ask', 'human_task', { returnTo: 'review', outcomes: [oc('answered', 'review')] }),
      mkNode('end', 'end'),
    ],
  } as unknown as WorkflowModel
}

type Box = { x: number; y: number; width: number; height: number }
const overlap = (a: Box, b: Box) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height

describe('layoutCompactRunGraph', () => {
  it('compactGraph_dropsAskNodesFromMainFlow', () => {
    const g = layoutCompactRunGraph(dfbModel(), 'dev')
    expect(g.nodes.map((n) => n.key)).toEqual(['start', 'dev', 'review', 'end'])
    expect(new Set(g.nodes.map((n) => n.x)).size).toBe(1)
  })
  it('compactGraph_askMarkerBesideOwner', () => {
    const g = layoutCompactRunGraph(dfbModel(), 'dev')
    expect(g.askMarkers).toHaveLength(2)
    expect(g.askCurrent).toBeNull()
    for (const m of g.askMarkers) {
      expect(m.text).toBe('질문 → 사람 차례')
      const owner = g.nodes.find((n) => n.key === m.owner)!
      expect(m.x).toBeGreaterThanOrEqual(owner.x + owner.width)
    }
    expect(g.askMarkers.map((m) => m.owner).sort()).toEqual(['dev', 'review'])
  })
  it('compactGraph_currentAskShowsSideNode', () => {
    const g = layoutCompactRunGraph(dfbModel(), 'dev_ask')
    expect(g.askCurrent).toMatchObject({ owner: 'dev', askKey: 'dev_ask', outcome: '질문' })
    expect(g.askMarkers.map((m) => m.owner)).toEqual(['review'])
  })
  it('compactGraph_questionWaitingDropsEmptyMargin', () => {
    // WP-2157 I1: 대칭 예약이 남기는 빈 여백을 버려 1280 그래프 칸(약 404px)에 들어가야 한다.
    const g = layoutCompactRunGraph(dfbModel(), 'dev_ask')
    expect(g.width).toBeLessThanOrEqual(404)
    const boxes = [...g.nodes, ...g.backLabels, ...g.askMarkers, ...(g.askCurrent ? [g.askCurrent] : [])]
    for (const b of boxes) {
      expect(b.x).toBeGreaterThanOrEqual(0)
      expect(b.y).toBeGreaterThanOrEqual(0)
      expect(b.x + b.width).toBeLessThanOrEqual(g.width)
      expect(b.y + b.height).toBeLessThanOrEqual(g.height)
    }
  })
  it('compactGraph_onlyBackEdgeLabeled', () => {
    const g = layoutCompactRunGraph(dfbModel(), null)
    expect(g.backLabels).toHaveLength(1)
    expect(g.backLabels[0].text).toBe('rework → 개발 ↺')
    const backs = g.edges.filter((e) => e.back)
    expect(backs.map((e) => `${e.from}>${e.to}`)).toEqual(['review>dev'])
  })
  it('compactGraph_allBoxesInsideAndNoOverlap', () => {
    for (const cur of [null, 'dev', 'dev_ask']) {
      const g = layoutCompactRunGraph(dfbModel(), cur)
      const boxes: Box[] = [...g.nodes, ...g.backLabels, ...g.askMarkers, ...(g.askCurrent ? [g.askCurrent] : [])]
      for (const b of boxes) {
        expect(b.x).toBeGreaterThanOrEqual(0)
        expect(b.y).toBeGreaterThanOrEqual(0)
        expect(b.x + b.width).toBeLessThanOrEqual(g.width)
        expect(b.y + b.height).toBeLessThanOrEqual(g.height)
      }
      for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) expect(overlap(boxes[i], boxes[j])).toBe(false)
    }
  })
  it('nonStandardAskNodeStaysInMainFlow', () => {
    const m = dfbModel()
    m.nodes.find((n) => n.key === 'dev_ask')!.outcomes.push(oc('skip', 'end'))
    const g = layoutCompactRunGraph(m, null)
    expect(g.nodes.map((n) => n.key)).toContain('dev_ask')
  })
  it('noBackEdgesNoMarkers_minimalGutters', () => {
    const m = { nodes: [mkNode('start', 'start', { outcomes: [oc('go', 'a')] }), mkNode('a', 'human_task', { outcomes: [oc('done', 'end')] }), mkNode('end', 'end')] } as unknown as WorkflowModel
    const g = layoutCompactRunGraph(m, null)
    expect(g.backLabels).toEqual([])
    expect(g.askMarkers).toEqual([])
    expect(g.nodes[0].x).toBe(16)
  })
  const inBoundsNoOverlap = (g: ReturnType<typeof layoutCompactRunGraph>) => {
    const boxes: Box[] = [...g.nodes, ...g.backLabels, ...g.askMarkers, ...(g.askCurrent ? [g.askCurrent] : [])]
    for (const b of boxes) {
      expect(b.x).toBeGreaterThanOrEqual(0)
      expect(b.y).toBeGreaterThanOrEqual(0)
      expect(b.x + b.width).toBeLessThanOrEqual(g.width)
      expect(b.y + b.height).toBeLessThanOrEqual(g.height)
    }
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) expect(overlap(boxes[i], boxes[j])).toBe(false)
  }
  it('compactGraph_branchingSiblingDoesNotOverlapMarker', () => {
    const m = {
      nodes: [
        mkNode('start', 'start', { outcomes: [oc('go', 'sel')] }),
        mkNode('sel', 'agent', { outcomes: [oc('left', 'l'), oc('right', 'r')] }),
        mkNode('l', 'human_task', { outcomes: [oc('done', 'end'), oc('ask', 'l_ask')] }),
        mkNode('l_ask', 'human_task', { returnTo: 'l', outcomes: [oc('answered', 'l')] }),
        mkNode('r', 'human_task', { outcomes: [oc('done', 'end')] }),
        mkNode('end', 'end'),
      ],
    } as unknown as WorkflowModel
    for (const cur of ['l', 'l_ask']) inBoundsNoOverlap(layoutCompactRunGraph(m, cur))
  })
  it('compactGraph_multiRankBackEdgeLabelClear', () => {
    const m = {
      nodes: [
        mkNode('a', 'human_task', { name: '가', outcomes: [oc('next', 'b')] }),
        mkNode('b', 'human_task', { outcomes: [oc('next', 'c')] }),
        mkNode('c', 'human_task', { outcomes: [oc('next', 'd')] }),
        mkNode('d', 'human_task', { outcomes: [oc('rework', 'a')] }),
      ],
    } as unknown as WorkflowModel
    const g = layoutCompactRunGraph(m, null)
    expect(g.backLabels).toHaveLength(1)
    inBoundsNoOverlap(g)
  })
  // WP-2157 리뷰: 같은 원래 노드에 질문 결과가 둘이고 하나가 지금이면, 다른 표식은 곁 노드 아래부터 쌓여 겹치지 않는다.
  it('compactGraph_currentSideNodeAndOtherMarkerDoNotOverlap', () => {
    const m = {
      nodes: [
        mkNode('start', 'start', { outcomes: [oc('go', 'w')] }),
        mkNode('w', 'human_task', { outcomes: [oc('done', 'end'), oc('ask', 'a_ask'), oc('clarify', 'a_clarify')] }),
        mkNode('a_ask', 'human_task', { returnTo: 'w', outcomes: [oc('answered', 'w')] }),
        mkNode('a_clarify', 'human_task', { returnTo: 'w', outcomes: [oc('answered', 'w')] }),
        mkNode('end', 'end'),
      ],
    } as unknown as WorkflowModel
    const g = layoutCompactRunGraph(m, 'a_ask')
    expect(g.askCurrent).not.toBeNull()
    expect(g.askMarkers).toHaveLength(1)
    expect(g.askMarkers[0].y).toBeGreaterThanOrEqual(g.askCurrent!.y + g.askCurrent!.height)
    inBoundsNoOverlap(g)
  })
  // WP-2157 리뷰: 질문 모양이어도 returnTo 가 다른 질문 노드면 곁에 붙일 곳이 없어 본 흐름에 남는다(사라지지 않는다).
  it('compactGraph_askNodeReturningToAskNodeStaysInMainFlow', () => {
    const m = {
      nodes: [
        mkNode('start', 'start', { outcomes: [oc('go', 'w')] }),
        mkNode('w', 'human_task', { outcomes: [oc('done', 'end'), oc('ask', 'q1')] }),
        mkNode('q1', 'human_task', { returnTo: 'w', outcomes: [oc('answered', 'w'), ] }),
        mkNode('q2', 'human_task', { returnTo: 'q1', outcomes: [oc('answered', 'q1')] }),
        mkNode('end', 'end'),
      ],
    } as unknown as WorkflowModel
    const g = layoutCompactRunGraph(m, 'q2')
    expect(g.nodes.map((n) => n.key)).toContain('q2')
    expect(g.nodes.map((n) => n.key)).not.toContain('q1')
  })
})

// WP-2184 리뷰 후속 — compact 그래프 곡선은 노드뿐 아니라 질문 표식·곁 노드·다른 선의 되돌림 라벨도 피한다(자기 라벨은 빼고).
// 곡선이 상자에 들어가면 dagre 점을 잇는 꺾은선으로 돌아간다 — 배치가 표식·라벨을 꺾은선 밖에 두므로 꺾은선은 상자를 지나지 않는다.
describe('compactEdgeCurves', () => {
  // a → b 두 점 곡선은 세로 접선이라 (59,78) 근처로 휘지만, 곧은 선은 같은 높이에서 x≈73 을 지난다 — 그 사이에 상자를 둔다
  const points = [{ x: 50, y: 40 }, { x: 150, y: 200 }]
  const spot = { x: 42, y: 70, width: 20, height: 16 }
  const base = (over: Partial<CompactRunGraph>): CompactRunGraph => ({
    nodes: [{ key: 'a', x: 0, y: 0, width: 100, height: 40 }, { key: 'b', x: 100, y: 200, width: 100, height: 40 }],
    edges: [{ from: 'a', to: 'b', back: false, points }],
    backLabels: [], askMarkers: [], askCurrent: null, width: 300, height: 300, ...over,
  })
  const curved = curvedPath(points).d
  const avoided = curvedPath(points, { obstacles: [spot] })

  it('compactEdgeCurves_fixture_curveEntersSpot_lineDoesNot', () => {
    // 픽스처 자체 확인 — 곡선은 상자에 들어가고, 돌아간 꺾은선은 들어가지 않는다
    expect(pathEntersBox(curvedPath(points).samples, spot)).toBe(true)
    expect(avoided.curved).toBe(false)
    expect(pathEntersBox(avoided.samples, spot)).toBe(false)
  })

  it('compactEdgeCurves_noBoxes_staysCurve', () => {
    expect(curved).toContain('C')
    expect(compactEdgeCurves(base({})).map((c) => c.d)).toEqual([curved])
  })

  it('compactEdgeCurves_avoidsAskMarker', () => {
    expect(compactEdgeCurves(base({ askMarkers: [{ owner: 'x', askKey: 'x_ask', text: '질문', outcome: '질문', ...spot }] })).map((c) => c.d)).toEqual([avoided.d])
  })

  it('compactEdgeCurves_avoidsAskCurrent', () => {
    expect(compactEdgeCurves(base({ askCurrent: { owner: 'x', askKey: 'x_ask', outcome: 'ask', ...spot } })).map((c) => c.d)).toEqual([avoided.d])
  })

  it('compactEdgeCurves_avoidsOtherBackLabel_butNotOwn', () => {
    expect(compactEdgeCurves(base({ backLabels: [{ from: 'x', to: 'y', text: '반려', fullText: '반려', ...spot }] })).map((c) => c.d)).toEqual([avoided.d])
    expect(compactEdgeCurves(base({ backLabels: [{ from: 'a', to: 'b', text: '반려', fullText: '반려', ...spot }] })).map((c) => c.d)).toEqual([curved])
  })

  it('compactEdgeCurves_shortEdge_empty', () => {
    expect(compactEdgeCurves(base({ edges: [{ from: 'a', to: 'b', back: false, points: [points[0]] }] })).map((c) => c.d)).toEqual([''])
  })

  // 실제 배치에서 — 그려지는 선(곡선 또는 돌아간 꺾은선)이 질문 표식·곁 노드·다른 선의 라벨을 지나지 않는다
  it('compactEdgeCurves_realLayouts_drawnLineClearOfMarkersAndLabels', () => {
    for (const cur of [null, 'dev', 'dev_ask', 'review', 'review_ask']) {
      const g = layoutCompactRunGraph(dfbModel(), cur)
      const curves = compactEdgeCurves(g)
      g.edges.forEach((e, i) => {
        const others: Box[] = [
          ...g.askMarkers, ...(g.askCurrent ? [g.askCurrent] : []),
          ...g.backLabels.filter((l) => !(l.from === e.from && l.to === e.to)),
        ]
        for (const b of others) expect(pathEntersBox(curves[i].samples, b)).toBe(false)
      })
    }
  })
})

// ---- 줄인 합친 라벨의 전체 문구(WP-2195 리뷰 후속) ----
const LONG_REWORK = ['규모가 큼 반려', '예상 시간 초과로 반려', '영역 결제 포함으로 반려', '기획 필요가 체크되어 반려']
const LONG_ASK = ['추가 확인이 필요함', '기획 결정이 필요함', '디자인 시안 검토가 필요함']
/** review 에서 dev 로 되돌아가는 결과 넷(합치면 폭 상한을 넘는다)과 review_ask 로 가는 질문 결과 셋. */
function longLabelModel(): WorkflowModel {
  return {
    nodes: [
      mkNode('start', 'start', { outcomes: [oc('go', 'dev')] }),
      mkNode('dev', 'human_task', { name: '개발', outcomes: [oc('done', 'review')] }),
      mkNode('review', 'human_task', {
        name: '리뷰',
        outcomes: [
          oc('merged', 'end'),
          ...LONG_REWORK.map((name, i) => ({ ...oc(`rework${i}`, 'dev'), name })),
          ...LONG_ASK.map((name, i) => ({ ...oc(`ask${i}`, 'review_ask'), name })),
        ],
      }),
      mkNode('review_ask', 'human_task', { returnTo: 'review', outcomes: [oc('answered', 'review')] }),
      mkNode('end', 'end'),
    ],
  } as unknown as WorkflowModel
}

describe('합친 라벨 전체 문구', () => {
  it('fullGraph_truncatedLabel_keepsFullLabel', () => {
    const e = layoutWorkflowGraph(longLabelModel()).edges.find((x) => x.from === 'review' && x.to === 'dev')!
    expect(e.label.endsWith('…')).toBe(true)
    expect(e.fullLabel).toBe(LONG_REWORK.join(' · '))
  })
  it('compactGraph_backLabel_keepsFullText', () => {
    const g = layoutCompactRunGraph(longLabelModel(), null)
    expect(g.backLabels).toHaveLength(1)
    expect(g.backLabels[0].text).toContain('…')
    expect(g.backLabels[0].fullText).toBe(`${LONG_REWORK.join(' · ')} → 개발 ↺`)
  })
  it('compactGraph_askMarker_outcomeNotTruncated', () => {
    // 질문 표식 결과를 「…」로 줄이면 어느 결과가 질문 경로인지 숨는다 — 자르지 않는다
    const g = layoutCompactRunGraph(longLabelModel(), null)
    const m = g.askMarkers.find((x) => x.askKey === 'review_ask')!
    expect(m.text).toBe(`${LONG_ASK.join(' · ')} → 사람 차례`)
    expect(m.outcome).toBe(LONG_ASK.join(' · '))
    // 표식 폭은 곁 노드 폭(144)에 묶인다 — 결과가 길어도 원래 노드 양옆 예약이 넓어져 좁은 폭에서 그래프가 잘리지 않게(코드 리뷰)
    expect(m.width).toBeLessThanOrEqual(144)
    const cur = layoutCompactRunGraph(longLabelModel(), 'review_ask').askCurrent!
    expect(cur.outcome).toBe(LONG_ASK.join(' · '))
  })
})
