/**
 * WP-3147: 캔버스 크기가 바뀔 때 그래프 시야를 어떻게 할지 정하는 순수 판정 함수.
 *
 * 왜: 노드 서랍이 열린 채 창 폭이 줄면 고른 노드가 서랍 밑으로 숨었다.
 * 만지지 않은 시야는 줄어든 캔버스에 다시 맞추고, 사용자가 옮긴 시야는
 * 고른 노드가 잘렸을 때만 최소 이동해 노드를 드러낸다.
 */

export type ResizeRefitInput = {
  /** 서랍(노드·개요)이 열려 있는지 */
  drawerOpen: boolean
  /** 서랍에서 고른 노드 키. 개요 서랍이면 null */
  selectedKey: string | null
  /** 좁은 폭의 시트가 열려 있는지. 시트가 열리면 노드가 시트 밑에 숨으므로 별도 규칙을 쓴다 */
  sheetOpen: boolean
  /** 사용자가 끌기·휠로 시야를 직접 옮겼는지 */
  viewTouched: boolean
  /** 서랍을 연 직후 드러내기 마감(800ms) 안에 있는 노드 키. 없으면 null */
  lateKey: string | null
}

export type ResizeRefitAction =
  | { kind: 'none' }
  | { kind: 'fit' } // 서랍 닫힘·만지지 않음 — 처음 맞춤
  | { kind: 'fitReveal'; key: string } // 노드 서랍(aside)·만지지 않음 — 맞춘 시야 기준으로 key 드러내기
  | { kind: 'reveal'; key: string; animate: boolean } // 최소 이동 드러내기 — animate: 서랍을 연 직후(마감 안) 한 번 일어나는 이동이면 부드럽게, 연달아 바뀌는 크기 변화면 즉시

/**
 * 크기 변화 때 할 일을 판정한다.
 *
 * 순서가 중요하다.
 * 1. 시트가 열린 좁은 폭: 크기 변화로 시야를 맞추지 않는다. 마감 안의 lateKey 만 드러낸다.
 * 2. 노드 서랍이 열림: 만지지 않았으면 맞춘 뒤 노드를 드러내고, 만졌으면 노드만 최소 이동한다.
 * 3. 개요 서랍이 열림: 고른 노드가 없으니 시야를 건드리지 않는다.
 * 4. 서랍이 닫힘: 만지지 않았을 때만 처음 맞춤을 다시 한다.
 */
export function resizeRefitAction(input: ResizeRefitInput): ResizeRefitAction {
  const { drawerOpen, selectedKey, sheetOpen, viewTouched, lateKey } = input

  if (sheetOpen) return lateKey ? { kind: 'reveal', key: lateKey, animate: true } : { kind: 'none' }
  if (drawerOpen) {
    if (!selectedKey) return { kind: 'none' }
    return viewTouched ? { kind: 'reveal', key: selectedKey, animate: selectedKey === lateKey } : { kind: 'fitReveal', key: selectedKey }
  }
  return viewTouched ? { kind: 'none' } : { kind: 'fit' }
}
