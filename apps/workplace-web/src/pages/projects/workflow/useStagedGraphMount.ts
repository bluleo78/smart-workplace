// 큰 워크플로우 그래프 첫 진입을 여러 task 로 나누는 신호(WP-2815).
// 왜: 노드 40개 이상(shouldVirtualize)인 그래프 보기를 처음 열면 탭 렌더·YAML 파싱·dagre 배치·편집기 마운트가 한 덩어리 long task(약 250ms)로
//     이어져 화면이 멈춘다. 파싱(탭 렌더) → 배치 예열(layoutCache 채움) → 편집기 마운트(캐시 적중)를 서로 다른 task 로 쪼갠다.
//     useDeferredMount(transition)와 달리 setTimeout 을 써서 브라우저가 중간에 그리기·입력 처리를 끼워 넣을 틈을 확실히 만든다.
import { useEffect, useState } from 'react'

import { placeNodes, type WorkflowGraph } from './graphYaml'
import { shouldVirtualize } from './WorkflowCanvas'

/** parseWorkflowGraph 결과 모양 — 오류면 배치할 것이 없다 */
export type ParsedGraph = { graph: WorkflowGraph } | { error: string }

/** 큰 그래프(가상화 대상)인지 — 편집기·캔버스와 같은 기준(shouldVirtualize)을 쓴다 */
function isLargeGraph(parsed: ParsedGraph): parsed is { graph: WorkflowGraph } {
  return 'graph' in parsed && shouldVirtualize(parsed.graph.nodes.length)
}

/**
 * 그래프 편집기를 마운트해도 되는지.
 * - 큰 그래프가 아니거나 파싱 오류면 처음부터 true — 쪼갤 게 없으니 쓸데없는 재렌더·빈 화면을 만들지 않는다.
 * - 큰 그래프면 첫 렌더는 false, 스켈레톤이 그려진 뒤(rAF → setTimeout 0)의 task 에서 dagre 배치를 한 번 계산해 layoutCache 를 채운 뒤 true.
 *   setTimeout 0 만 쓰면 브라우저가 스켈레톤을 그리기 전에 돌 수 있어(WP-2815 리뷰), 다음 프레임 직전에 한 번 양보한다.
 *   편집기는 같은 입력(showAsk:false)으로 placeNodes 를 부르므로 마운트 때 캐시가 적중한다.
 * 마운트 때의 판정만 본다(useDeferredMount 와 같은 규칙) — 한 번 true 면 되돌아가지 않아, 편집으로 노드 수가 40 을 넘나들어도
 * 편집기가 언마운트되어 상태를 잃지 않는다.
 */
export function useStagedGraphMount(parsed: ParsedGraph): boolean {
  const [ready, setReady] = useState(() => !isLargeGraph(parsed))
  useEffect(() => {
    if (ready) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const frame = requestAnimationFrame(() => {
      timer = setTimeout(() => {
        try {
          // 마운트 전에 입력이 오류로 바뀌었으면 배치할 것이 없다
          if ('graph' in parsed) placeNodes(parsed.graph, { showAsk: false })
        } catch {
          // 예열은 최적화일 뿐이다 — 실패해도 편집기가 마운트 때 직접 계산한다
        }
        setReady(true)
      }, 0)
    })
    // 입력이 바뀌거나 떠나면 예약을 취소해 쓸모없는 계산이 돌지 않게 한다
    return () => {
      cancelAnimationFrame(frame)
      clearTimeout(timer)
    }
  }, [ready, parsed])
  return ready
}
