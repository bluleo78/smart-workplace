import type { KeyboardEvent } from 'react'

/** ReactFlow 가 캔버스 조작에 쓰는 키 — 패널·범례 단추에서 눌러도 이동·삭제로 읽히지 않게 막는다(그 밖의 키는 앱 전역 단축키로 올려 보낸다) */
const FLOW_KEYS = new Set([' ', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Delete', 'Backspace'])

/** onKeyDown 에 걸어 ReactFlow 키만 위로 올리지 않는다 — 에디터 도구 패널과 범례 단추가 함께 쓴다(WP-2190) */
export function stopFlowKeys(event: KeyboardEvent<HTMLElement>) {
  if (FLOW_KEYS.has(event.key)) event.stopPropagation()
}
