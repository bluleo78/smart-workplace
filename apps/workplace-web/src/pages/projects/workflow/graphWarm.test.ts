// 게시본 그래프 예열(WP-2810) — 실행 목록이 열려 있는 동안 dagre 배치 캐시를 데워 행 클릭 경로에서 배치를 뺀다.
import dagre from '@dagrejs/dagre'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { warmWorkflowGraph } from './graphWarm'
import * as graphYaml from './graphYaml'

// placeNodes 는 실제 구현을 그대로 부르되 호출 횟수를 볼 수 있게 spy 로 감싼다(graphWarm 이 import 한 모듈 인스턴스와 같은 경로).
vi.mock('./graphYaml', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./graphYaml')>()
  return { ...actual, placeNodes: vi.fn(actual.placeNodes) }
})

/** 테스트마다 다른 구조(노드 키)의 원문 — 배치 캐시 키는 이름이 아니라 구조라서, 키가 달라야 캐시가 테스트 사이에 겹치지 않는다. */
function yamlOf(tag: string): string {
  return `schema: genia/workflow@1
roles: {}
nodes:
  start: { type: start }
  ${tag}:
    type: agent_task
    name: 작성
    outcomes:
      done: { to: end }
  end: { type: end }
start:
  - { when: { label: go }, to: ${tag} }
`
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.mocked(graphYaml.placeNodes).mockClear()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('warmWorkflowGraph', () => {
  it('warm_뒤_placeNodes_가_한번_불린다', () => {
    const yaml = yamlOf('n1')
    warmWorkflowGraph(yaml)
    // 한가한 때까지 미룬다 — 부른 순간에는 아직 계산하지 않는다
    expect(graphYaml.placeNodes).not.toHaveBeenCalled()
    vi.runAllTimers()
    expect(graphYaml.placeNodes).toHaveBeenCalledTimes(1)
    // 읽기 전용 캔버스(useFlowElements 기본 showAsk=false)와 같은 키로 데운다
    expect(vi.mocked(graphYaml.placeNodes).mock.calls[0][1]).toEqual({ showAsk: false })
  })

  it('취소하면_계산하지_않는다', () => {
    const cancel = warmWorkflowGraph(yamlOf('n2'))
    cancel()
    vi.runAllTimers()
    expect(graphYaml.placeNodes).not.toHaveBeenCalled()
  })

  it('깨진_yaml_이면_placeNodes_안_부르고_예외도_없다', () => {
    expect(() => {
      warmWorkflowGraph('nodes: [unclosed\n  : :')
      vi.runAllTimers()
    }).not.toThrow()
    expect(graphYaml.placeNodes).not.toHaveBeenCalled()
  })

  it('placeNodes_가_던져도_삼킨다', () => {
    vi.mocked(graphYaml.placeNodes).mockImplementationOnce(() => { throw new Error('boom') })
    warmWorkflowGraph(yamlOf('n4'))
    expect(() => vi.runAllTimers()).not.toThrow()
  })

  it('requestIdleCallback_없으면_setTimeout_로', () => {
    vi.stubGlobal('requestIdleCallback', undefined)
    warmWorkflowGraph(yamlOf('n5'))
    vi.advanceTimersByTime(199)
    expect(graphYaml.placeNodes).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(graphYaml.placeNodes).toHaveBeenCalledTimes(1)
  })

  it('requestIdleCallback_있으면_그것으로', () => {
    const idle = vi.fn((cb: () => void) => { cb(); return 1 })
    vi.stubGlobal('requestIdleCallback', idle)
    warmWorkflowGraph(yamlOf('n6'))
    expect(idle).toHaveBeenCalledTimes(1)
    expect(graphYaml.placeNodes).toHaveBeenCalledTimes(1)
  })

  // 핵심: 데운 뒤 캔버스가 같은 그래프로 placeNodes(showAsk:false) 를 불러도 dagre 를 다시 돌리지 않는다(layoutCache 적중).
  it('warm_뒤_같은_그래프_placeNodes_는_dagre_를_다시_안_돈다', () => {
    const yaml = yamlOf('n7')
    const layoutSpy = vi.spyOn(dagre, 'layout')
    warmWorkflowGraph(yaml)
    vi.runAllTimers()
    const afterWarm = layoutSpy.mock.calls.length
    expect(afterWarm).toBeGreaterThan(0)

    const parsed = graphYaml.parseWorkflowGraphCached(yaml)
    if (!('graph' in parsed)) throw new Error('fixture 가 깨졌다')
    graphYaml.placeNodes(parsed.graph, { showAsk: false })
    expect(layoutSpy.mock.calls.length).toBe(afterWarm)
  })
})
