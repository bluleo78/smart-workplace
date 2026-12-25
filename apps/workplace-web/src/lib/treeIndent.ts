// 사이드바 트리(메일함·연락처 그룹·노트) 공용 들여쓰기 규칙(WP-3541) — 깊게 겹쳐도 이름 칸이 남도록 상한을 한 곳에 둔다.

/** 들여쓰기 상한(최상위 = 0) — 이 깊이부터는 더 들이지 않는다. 넘는 단계는 눈으로 구분되지 않으니 쓰는 쪽이 aria-level 등으로 따로 알린다. */
export const MAX_INDENT_DEPTH = 4

/** 한 단계마다 들이는 기본 폭(px). */
const INDENT_STEP_PX = 12

/** 깊이 → 왼쪽 여백(px). `basePx` 는 트리마다 다른 바탕 여백, `stepPx` 는 한 단계 폭(터치 시트·노트 트리처럼 기본 폭과 다를 때만 준다), 상한 이후는 같은 여백. */
export function treeIndentPx(depth: number, basePx: number, stepPx = INDENT_STEP_PX): number {
  return basePx + Math.min(depth, MAX_INDENT_DEPTH) * stepPx
}
