// 목록 행을 확인 창으로 지운 뒤 초점이 body 로 사라지지 않게 이웃 행으로 옮긴다(WP-3566).
// 이슈 목록은 묶음·창 렌더링까지 다루는 pages/projects/hooks/useDeletedRowFocus 를 쓴다 — 이쪽은 사이드바처럼 작은 목록용이다.
// 행에는 data-focus-row="<키>", 같은 묶음의 추가 단추에는 data-focus-add 를 단다(행들은 같은 부모의 자식).
// 추가 단추가 목록 밖(페이지 머리)에 있으면 begin 의 둘째 인자로 넘긴다(WP-3674).
import { useCallback, useEffect, useRef } from 'react'

import { FOCUSABLE, focusNearest, focusOpenedFrom } from '@/hooks/useDialogFocusRestore'
import { focusLostOrDetached } from '@/hooks/useRestoreFocusOnExit'

interface PendingMove {
  /** 옮길 후보 — 다음 행들, 이전 행들(가까운 순), 추가 단추, 목록 밖 후보 */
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

/** 주어진 행·단추 중 처음으로 초점을 받는 곳으로 옮긴다 — 옮겼으면 true. */
function focusAny(elements: HTMLElement[]): boolean {
  // 원래 초점이 살아 있어도 성공으로 보지 않게 「초점이 바뀌었는지」로 판정한다
  const before = document.activeElement
  const moved = () => document.activeElement !== before && !focusLostOrDetached()
  for (const el of elements) {
    if (!el.isConnected) continue
    // 행이면 ⋯ 단추, 읽기 전용 행처럼 없으면 첫 조작 대상(체크 상자), 행이 아니면(추가 단추·목록 밖 후보) 그 자신
    const target = el.matches('[data-focus-row]')
      ? (el.querySelector<HTMLElement>('[aria-haspopup="menu"]') ?? el.querySelector<HTMLElement>(FOCUSABLE))
      : el
    if (!target) continue
    focusNearest(target, false, false)
    if (moved()) return true
  }
  // 휴대폰은 ☰ 시트가 닫혀 행이 DOM 에 없다
  document.querySelector<HTMLElement>('[data-mobile-sidebar-trigger]')?.focus()
  return moved()
}

/** 후보로 옮긴다 — 함께 지우는 중인 행은 곧 사라지므로 건너뛴다. */
const focusFirst = (candidates: HTMLElement[]) => focusAny(candidates.filter((el) => !leavingRows.has(el)))

/** 행의 data-focus-row 값으로 화면의 행을 찾는다. */
const rowOf = (rowKey: string) => document.querySelector<HTMLElement>(`[data-focus-row="${rowKey}"]`)

/**
 * 초점이 지운 행에서 연 메뉴·창 안에 있을 때 — 행이 사라지고 메뉴·창도 닫힌 뒤, 초점이 갈 곳을 잃었을 때만 옮긴다.
 * 메뉴·창이 여러 부품에 흩어져 있어 닫힘 콜백 대신 DOM 변화를 본다. 사용자가 다른 곳으로 가면 그만둔다. 돌려준 함수로도 그만둔다.
 */
function moveAfterPopup(row: HTMLElement, candidates: HTMLElement[]): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined
  const listeners = new AbortController()
  const stop = () => {
    observer.disconnect()
    clearTimeout(timer)
    listeners.abort()
  }
  const leave = (e: Event) => {
    if (!row.contains(e.target as Node) && !focusOpenedFrom(row)) stop()
  }
  const observer = new MutationObserver(() => {
    // 한 틱 미룬다 — 메뉴가 닫히며 이어 여는 창이 초점을 잡을 틈을 준다
    clearTimeout(timer)
    timer = setTimeout(() => {
      if (row.isConnected || focusOpenedFrom(row)) return
      stop()
      if (focusLostOrDetached()) focusFirst(candidates)
    })
  })
  observer.observe(document.body, { childList: true, subtree: true })
  const options = { capture: true, signal: listeners.signal }
  document.addEventListener('pointerdown', leave, options)
  document.addEventListener('focusin', leave, options)
  return stop
}

/**
 * 확인 창 닫힘과 삭제 성공 중 늦은 쪽에서 한 번 옮긴다. 그때 그 행에서 연 메뉴·창이 열려 있으면 닫힌 뒤로 미룬다.
 * 창이 응답 전에 닫히는 곳(태그)과 성공 뒤에 닫히는 곳(캘린더)이 함께 쓴다.
 */
export function useNeighborFocusAfterDelete() {
  const pending = useRef<PendingMove | null>(null)
  const stopWaiting = useRef<(() => void) | null>(null)
  const left = useRef(false)

  // 화면을 떠난 뒤 온 결과나 늦게 불린 닫힘 콜백이 다른 화면의 초점을 옮기지 않게 한다
  useEffect(() => {
    left.current = false
    return () => {
      left.current = true
      pending.current = null
      stopWaiting.current?.()
    }
  }, [])

  /**
   * 삭제를 확정할 때 부른다. rowKey 는 행의 data-focus-row 값.
   * outsideFallback: 남은 행도 추가 단추도 없을 때 갈 목록 밖 단추(페이지 머리의 「+ 그룹」 등).
   */
  const begin = useCallback((rowKey: string, outsideFallback?: HTMLElement | null) => {
    stopWaiting.current?.()
    const row = rowOf(rowKey)
    const candidates = [...candidatesOf(row), ...(outsideFallback ? [outsideFallback] : [])]
    const move: PendingMove = { candidates, closed: false, deleted: false }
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
        if (row && !row.contains(document.activeElement) && focusOpenedFrom(row)) {
          stopWaiting.current = moveAfterPopup(row, move.candidates)
          return
        }
        // 사용자가 그사이 다른 곳으로 옮겼으면 빼앗지 않는다
        if (focusLostOrDetached() || row?.contains(document.activeElement)) focusFirst(move.candidates)
      },
      failed: () => {
        if (row) leavingRows.delete(row)
        if (pending.current === move) pending.current = null
      },
    }
  }, [])

  /**
   * 확인 창의 onCloseAutoFocus — 옮겼을 때만 기본 복귀를 막는다.
   * cancelRowKey: 창을 연 단추가 이미 사라져 기본 복귀가 듣지 않는 곳(편집 창에서 연 캘린더 삭제)에서, 취소하면 돌아갈 행.
   */
  const onCloseAutoFocus = useCallback((e: Event, cancelRowKey?: string) => {
    if (left.current) return
    const move = pending.current
    if (move?.deleted) {
      pending.current = null
      if (focusFirst(move.candidates)) e.preventDefault()
      return
    }
    if (move) move.closed = true
    if (cancelRowKey === undefined) return
    const row = rowOf(cancelRowKey)
    if (focusAny(row ? [row] : [])) e.preventDefault()
  }, [])

  return { begin, onCloseAutoFocus }
}
