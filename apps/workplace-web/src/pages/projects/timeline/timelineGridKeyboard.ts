import { groupKeyFromTaskId, isGroupTaskId, NO_EPIC_KEY } from './timelineData'

/** 그리드 위 위치 — row -1 은 열 이름 줄. */
export interface GridPos {
  row: number
  col: number
}

export type GridAction =
  | { type: 'move'; to: GridPos }
  | { type: 'activate' }
  | { type: 'toggle' }
  | { type: 'block' } // 삼키기만
  | { type: 'native' } // SVAR 에만 숨기고 브라우저 기본 동작은 남긴다
  | { type: 'leave' } // Tab — 표 본문 셀 밖으로
  | null // 손대지 않음(기본 동작·SVAR)

interface GridKey {
  key: string
  code?: string
  ctrlKey: boolean
  metaKey: boolean
  altKey: boolean
  shiftKey: boolean
}

const BLOCK: GridAction = { type: 'block' }
const NATIVE: GridAction = { type: 'native' }
// SVAR 간트가 복제·잘라내기·붙여넣기로 쓰는 Ctrl/⌘ 조합 글자.
const EDIT_SHORTCUTS = new Set(['d', 'x', 'v'])
// SVAR 는 물리 키(e.code)로 맞춘다 — 러시아어·드보락 자판에서는 key 만 보면 Ctrl+D(작업 삭제)가 새어 나간다.
const EDIT_CODES = new Set(['KeyD', 'KeyX', 'KeyV'])

/**
 * SVAR 가 작업을 지우거나 고치는 키인가 — 셀·열 이름·표 뿌리 어디서든 삼킨다. SVAR 는 등록되지 않은 조합을 맨 키로
 * 다시 찾으므로 Backspace 는 어떤 수식 키가 붙어도 삭제가 된다. 그 밖의 Alt 조합은 브라우저 몫.
 */
export function isEditKey(e: GridKey): boolean {
  if (e.key === 'Backspace') return true
  if (e.altKey) return false
  if ((e.ctrlKey || e.metaKey) && (EDIT_SHORTCUTS.has(e.key.toLowerCase()) || EDIT_CODES.has(e.code ?? ''))) return true
  return !e.metaKey && e.key === 'Delete'
}

/** 타임라인 왼쪽 표에서 누른 키가 할 일을 정한다(WP-3152) — DOM 을 보지 않는 순수 판정. */
export function gridKeyAction(e: GridKey, pos: GridPos, size: { rows: number; cols: number }): GridAction {
  const { key } = e
  const { row, col } = pos
  const onCell = row >= 0
  const to = (nextRow: number, nextCol: number): GridAction => ({ type: 'move', to: { row: nextRow, col: nextCol } })
  // 열 이동 — 셀과 열 이름이 같은 규칙(끝에서는 삼킨다).
  const toCol = (nextCol: number): GridAction => (nextCol < 0 || nextCol >= size.cols ? BLOCK : to(row, nextCol))

  // 수식 키 우선순위: 삭제·편집 단축키는 차단 → 수식 키+방향키 → 그 밖의 Alt·⌘ 는 브라우저 몫.
  if (isEditKey(e)) return BLOCK
  // SVAR 는 수식 키가 붙은 방향키도 맨 방향키로 받는다 — ↑↓ 는 작업 선택(상세 이동)이라 삼키고,
  // ←→ 는 브라우저의 뒤로·앞으로를 남긴 채 SVAR 에만 숨긴다.
  const browserMod = e.altKey || e.metaKey || e.ctrlKey
  if ((browserMod || e.shiftKey) && (key === 'ArrowUp' || key === 'ArrowDown')) return BLOCK
  if (browserMod && (key === 'ArrowLeft' || key === 'ArrowRight')) return NATIVE
  // 수식 키+Enter 도 SVAR 는 맨 Enter(행 접기·펼치기)로 받는다.
  if (onCell && key === 'Enter' && (browserMod || e.shiftKey)) return BLOCK
  if (e.altKey || e.metaKey) return null
  if (e.shiftKey && key.startsWith('Arrow')) return BLOCK // SVAR 선택 이동 방지

  if (e.ctrlKey) {
    if (!onCell) return null
    if (key === 'Home') return to(0, col)
    if (key === 'End') return to(size.rows - 1, col)
    return null
  }

  // 열 이름의 Tab 은 브라우저 기본 그대로, 셀에서는 다른 셀에 걸리지 않고 벗어난다.
  if (key === 'Tab') return onCell ? { type: 'leave' } : null
  if (key === 'ArrowLeft') return toCol(col - 1)
  if (key === 'ArrowRight') return toCol(col + 1)
  if (key === 'ArrowDown') return row + 1 < size.rows ? to(row + 1, col) : BLOCK
  if (key === 'ArrowUp') return onCell ? to(row - 1, col) : BLOCK
  // 열 이름의 Enter·Space 는 SVAR 정렬을 그대로 둔다.
  if (!onCell) return null

  switch (key) {
    case 'Home':
      return to(row, 0)
    case 'End':
      return to(row, size.cols - 1)
    case 'Enter':
      return { type: 'activate' }
    case ' ':
      return e.shiftKey ? BLOCK : { type: 'toggle' } // Shift+Space 도 페이지 스크롤은 막는다
    default:
      return null
  }
}

/** SVAR 의 data-row-id·data-col-id 값 → 원래 id. 문자열 id 는 ':' 접두가 붙고 숫자는 그대로다. */
export function parseRowId(attr: string): string | number {
  return attr.startsWith(':') ? attr.slice(1) : Number(attr)
}

/** parseRowId 의 반대 — 원래 id → DOM 속성 값. */
export function rowIdAttr(id: string | number): string {
  return typeof id === 'string' ? `:${id}` : String(id)
}

/** 에픽 없음 가상 그룹 행인가 — 열 상세가 없어 Enter 가 접기·펼치기가 된다. 막대 없는 요약은 '-nobar' 접미사. */
export function isNoEpicRowId(id: string | number): boolean {
  return isGroupTaskId(id) && groupKeyFromTaskId(id) === NO_EPIC_KEY
}
