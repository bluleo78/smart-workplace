import { getViewportForBounds, type Rect, type Viewport } from '@xyflow/react'

/*
 * 워크플로우 그래프 맞춤 시야 계산(WP-2282) — 처음 열 때의 맞춤은 배율을 80%~120% 로 묶어 글자가 읽히게 하고,
 * 「맞춤」 단추(full)는 기존처럼 전체 범위(MIN_ZOOM~MAX_ZOOM)로 그래프 전체를 담는다.
 * 맞춤 상수(배율 한계·여백·fitView 옵션)의 단일 원본은 이 모듈이다 — 편집기·읽기 전용 캔버스·테스트가 여기서 바로 import 한다.
 */

/**
 * 배율 한계 — 하한 0.2, 상한 2. 맞춤 계산과 확대·축소 한계 판단이 ReactFlow minZoom·maxZoom 과 함께 쓴다.
 * WP-2188: 하한이 0.5 면 노드가 많은 큰 그래프의 「맞춤」이 50% 에서 멈춰 다 들어오지 않았다 — 0.2 까지 내려 큰 그래프도 한눈에 맞춘다.
 * WP-2282: 처음 맞춤은 0.8~1.2(INITIAL_*), 이 한계는 손 조작·「맞춤」 단추용.
 * 작은 그래프는 getViewportForBounds 가 MAX_ZOOM 까지만 키우므로 그대로 크게 맞춰진다.
 */
export const MIN_ZOOM = 0.2
export const MAX_ZOOM = 2
/** 캔버스 왼쪽 위 도구 패널이 덮는 높이(px) — FIT_VIEW_OPTIONS.padding.top 과 같다(WP-2178) */
export const TOOLS_TOP_INSET = 64
/** 캔버스 아래 범례·배율 상자가 덮는 높이(px) — FIT_VIEW_OPTIONS.padding.bottom 과 같다 */
const BOTTOM_INSET = 72
/**
 * 처음 맞춤·「맞춤」 단추가 함께 쓰는 여백(WP-2178) — 위는 왼쪽 위 도구 줄(좁은 폭 단추 40px + 패널 위치 12px + 여유 12px)을 덮을 만큼 남겨
 * 노드가 도구 밑에 가려지지 않게 한다. 아래는 왼쪽 아래 범례(좁은 폭에서 두 줄 ≈48px + 위치 12px)와 좁은 폭 배율 상자(40px + 12px)를
 * 덮을 만큼 남긴다 — 좁은 폭 실화면에서 「끝」 노드가 범례 밑에 가려졌다(WP-2178).
 */
export const FIT_VIEW_OPTIONS = { padding: { top: `${TOOLS_TOP_INSET}px`, right: '24px', bottom: `${BOTTOM_INSET}px`, left: '24px' } } as const

/** 처음 맞춤 배율 하한·상한(WP-2282) — 큰 그래프도 80% 밑으로 줄지 않고, 작은 그래프도 120% 넘게 키우지 않는다 */
export const INITIAL_MIN_ZOOM = 0.8
export const INITIAL_MAX_ZOOM = 1.2

/** 처음 맞춤용 ReactFlow fitViewOptions — 여백은 공용, 배율만 80%~120% 로 묶는다 */
export const INITIAL_FIT_VIEW_OPTIONS = { ...FIT_VIEW_OPTIONS, minZoom: INITIAL_MIN_ZOOM, maxZoom: INITIAL_MAX_ZOOM } as const

/**
 * 화면 밖 노드를 그리지 않기 시작하는 노드 수(WP-2805) — 노드 121개 그래프를 처음 열 때 모든 노드·선을 DOM 에 올리느라 메인 스레드가 길게 멈췄다.
 * 이 수 미만의 작은 그래프는 지금처럼 전부 DOM 에 둔다(키보드 Tab·접근성·E2E 가 전부 그려진 노드를 전제로 하고, 가상화 이득도 작다).
 * 「맞춤」 단추의 애니메이션도 같은 기준으로 끈다(WP-3290).
 */
export const VIRTUALIZE_MIN_NODES = 40

/** 노드 수 기준으로 xyflow onlyRenderVisibleElements 를 켤지 — 편집기·읽기 전용 캔버스와 「맞춤」 애니메이션이 같은 기준을 쓴다 */
export function shouldVirtualize(nodeCount: number): boolean {
  return nodeCount >= VIRTUALIZE_MIN_NODES
}

/** 「맞춤」 단추의 애니메이션 시간(ms) — 큰 그래프는 프레임마다 그려지는 노드가 바뀌어 주 스레드를 붙잡으므로 바로 옮긴다(WP-3290) */
export function fitButtonDuration(nodeCount: number): number {
  return shouldVirtualize(nodeCount) ? 0 : 200
}

/** initial: 처음 열 때(80%~120%), full: 「맞춤」 단추(전체 범위) */
export type FitMode = 'initial' | 'full'

/**
 * 그래프 경계 상자를 캔버스에 맞추는 시야를 계산한다.
 * - full: getViewportForBounds 를 MIN_ZOOM~MAX_ZOOM 으로 그대로 쓴다(전체가 들어오게, 가운데 정렬).
 * - initial: 80%~120% 로 묶은 시야를 구하되, 묶인 배율에서 그래프 높이가 도구·범례 여백을 뺀 높이를 넘치면
 *   (큰 그래프가 80% 에서도 못 들어옴) 가운데 정렬 대신 그래프 윗변을 도구 줄 바로 아래에 맞춰 시작점부터 읽게 한다.
 *   가로로 넘치는 경우는 가운데 정렬 그대로 둔다 — 이슈 결정(「위 가운데 정렬」, 양동희 2026-12-02). 넘친 양옆은 끌기·미니맵으로 본다.
 */
export function fitViewportFor(bounds: Rect, width: number, height: number, mode: FitMode): Viewport {
  if (mode === 'full') {
    return getViewportForBounds(bounds, width, height, MIN_ZOOM, MAX_ZOOM, FIT_VIEW_OPTIONS.padding)
  }
  const v = getViewportForBounds(bounds, width, height, INITIAL_MIN_ZOOM, INITIAL_MAX_ZOOM, FIT_VIEW_OPTIONS.padding)
  const overflows = bounds.height * v.zoom > height - TOOLS_TOP_INSET - BOTTOM_INSET
  return overflows ? { ...v, y: TOOLS_TOP_INSET - bounds.y * v.zoom } : v
}
