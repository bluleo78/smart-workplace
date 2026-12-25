// 목록 행을 확인 창으로 지운 뒤 초점이 body 로 사라지지 않게 이웃 행으로 옮긴다(WP-3566).
// 이슈 목록은 묶음·창 렌더링까지 다루는 pages/projects/hooks/useDeletedRowFocus 를 쓴다 — 이쪽은 사이드바처럼 작은 목록용이다.
// 행에는 data-focus-row="<키>", 같은 묶음의 추가 단추에는 data-focus-add 를 단다(행들은 같은 부모의 자식).
import { useCallback, useRef } from 'react'

import { FOCUSABLE, focusNearest } from '@/hooks/useDialogFocusRestore'
import { focusLostOrDetached } from '@/hooks/useRestoreFocusOnExit'

interface PendingMove {
  row: HTMLElement | null
  /** 옮길 후보 — 다음 행들, 이전 행들(가까운 순), 추가 단추 */
  candidates: HTMLElement[]
  closed: boolean
  deleted: boolean
}

/** 지우기 전에 후보를 기억한다 — 삭제 뒤에는 행의 자리를 알 수 없다. */
function candidatesOf(row: HTMLElement | null): HTMLElement[] {
  const list = row?.parentElement
  if (!row || !list) return []
  const rows = [...list.querySelectorAll<HTMLElement>('[data-focus-row]')]
  const at = rows.indexOf(row)
  const add = list.querySelector<HTMLElement>('[data-focus-add]')
  return [...rows.slice(at + 1), ...rows.slice(0, at).reverse(), ...(add ? [add] : [])]
}

/** 지우는 중인 행 — 잇달아 지울 때 곧 사라질 행으로 옮기지 않게 후보에서 뺀다. */
const leavingRows = new WeakSet<HTMLElement>()

/** 후보 중 처음으로 초점을 받는 곳으로 옮긴다 — 옮겼으면 true. */
function focusFirst(candidates: HTMLElement[]): boolean {
  // 원래 초점이 살아 있어도 성공으로 보지 않게 「초점이 바뀌었는지」로 판정한다
  const before = document.activeElement
  const moved = () => document.activeElement !== before && !focusLostOrDetached()
  for (const el of candidates) {
    if (!el.isConnected || leavingRows.has(el)) continue
    // 행이면 ⋯ 단추, 읽기 전용 행처럼 없으면 첫 조작 대상(체크 상자), 추가 단추면 그 자신
    const target = el.matches('[data-focus-add]')
      ? el
      : (el.querySelector<HTMLElement>('[aria-haspopup="menu"]') ?? el.querySelector<HTMLElement>(FOCUSABLE))
    if (!target) continue
    focusNearest(target, false, false)
    if (moved()) return true
  }
  // 휴대폰은 ☰ 시트가 닫혀 행이 DOM 에 없다
  document.querySelector<HTMLElement>('[data-mobile-sidebar-trigger]')?.focus()
  return moved()
}

/**
 * 확인 창 닫힘과 삭제 성공 중 늦은 쪽에서 한 번 옮긴다.
 * 창이 응답 전에 닫히는 곳(태그)과 성공 뒤에 닫히는 곳(캘린더)이 함께 쓴다.
 */
export function useNeighborFocusAfterDelete() {
  const pending = useRef<PendingMove | null>(null)

  /** 삭제를 확정할 때 부른다. rowKey 는 행의 data-focus-row 값 */
  const begin = useCallback((rowKey: string) => {
    const row = document.querySelector<HTMLElement>(`[data-focus-row="${rowKey}"]`)
    const move: PendingMove = { row, candidates: candidatesOf(row), closed: false, deleted: false }
    pending.current = move
    if (row) leavingRows.add(row)
    return {
      succeeded: () => {
        if (pending.current !== move) return
        if (!move.closed) {
          move.deleted = true
          return
        }
        pending.current = null
        // 사용자가 그사이 다른 곳으로 옮겼으면 빼앗지 않는다
        if (focusLostOrDetached() || move.row?.contains(document.activeElement)) focusFirst(move.candidates)
      },
      failed: () => {
        if (row) leavingRows.delete(row)
        if (pending.current === move) pending.current = null
      },
    }
  }, [])

  /** 확인 창의 onCloseAutoFocus — 옮겼을 때만 기본 복귀를 막는다. */
  const onCloseAutoFocus = useCallback((e: Event) => {
    const move = pending.current
    if (!move) return
    if (!move.deleted) {
      move.closed = true
      return
    }
    pending.current = null
    if (focusFirst(move.candidates)) e.preventDefault()
  }, [])

  return { begin, onCloseAutoFocus }
}
