// 게시본 그래프 예열(WP-2810) — 실행 목록이 열려 있는 한가한 때 dagre 배치(layoutCache)를 미리 채운다.
// 왜: 행을 누르면 읽기 전용 캔버스가 마운트되며 placeNodes → dagre 가 123ms 걸려 클릭 직후 화면이 멈췄다. 그 비용을 한가한 때로 옮긴다.
import { parseWorkflowGraphCached, placeNodes } from './graphYaml'

/** requestIdleCallback 이 없는 환경(Safari 등)의 지연(ms) — 첫 그림·입력 처리 뒤로 밀린다. */
const FALLBACK_DELAY_MS = 200

/**
 * 게시본 원문을 읽어 읽기 전용 캔버스가 쓸 배치를 한가한 때 계산해 둔다. 예외는 삼킨다(화면에 영향 없음).
 * 캔버스(useFlowElements 기본값)와 같은 `showAsk: false` 로 불러야 layoutCache 키가 맞아 클릭 경로에서 적중한다.
 * 같은 원문을 다시 불러도 파싱·배치 캐시가 적중해 값이 싸다 — 별도 중복 방지 표를 두지 않는다.
 * @returns 예약을 취소하는 함수 — 목록을 떠난 뒤 쓸모없는 계산이 돌지 않게 효과 정리에서 부른다.
 */
export function warmWorkflowGraph(yaml: string): () => void {
  const run = () => {
    try {
      const parsed = parseWorkflowGraphCached(yaml)
      // 깨진 원문은 캔버스도 오류 안내만 보이므로 배치할 것이 없다
      if ('graph' in parsed) placeNodes(parsed.graph, { showAsk: false })
    } catch {
      // 예열은 최적화일 뿐이다 — 실패해도 클릭 경로가 그때 직접 계산한다
    }
  }
  if (typeof requestIdleCallback === 'function') {
    const id = requestIdleCallback(run, { timeout: 2000 })
    return () => {
      if (typeof cancelIdleCallback === 'function') cancelIdleCallback(id)
    }
  }
  const id = setTimeout(run, FALLBACK_DELAY_MS)
  return () => clearTimeout(id)
}
