import type { IApi } from '@svar-ui/react-gantt'
import { type RefObject, useEffect, useRef } from 'react'

import { isEditableTarget } from '@/lib/escapeOverlay'

import { gridKeyAction, type GridPos, isEditKey, isNoEpicRowId, parseRowId, rowIdAttr } from './timelineGridKeyboard'

type RowId = string | number

// 다시 그리기를 기다리는 상한(ms) — 가상 스크롤로 행이 붙거나, 접기 뒤 표가 다시 그려질 때까지.
const SETTLE_MS = 500
// 행 높이를 잴 셀이 하나도 없을 때의 값(timeline-gantt.css 의 40px 행).
const FALLBACK_ROW_PX = 40
// 이동한 셀이 이만큼 연속으로 포커스를 지키면 자리 잡은 것으로 본다.
const STABLE_FRAMES = 5
// 앞 이동이 끝나기 전에 온 이동은 이만큼 프레임을 흘려 SVAR 가 새 스크롤 위치로 그린 뒤 포커스한다.
const STALE_FRAMES = 2

const CELL = '[role="gridcell"][data-row-id]'
const HEADER = '[role="columnheader"][data-header-id]'

// 처리한 키는 브라우저 기본 동작과 SVAR 전파를 함께 끊는다.
function consume(event: KeyboardEvent) {
  event.preventDefault()
  event.stopPropagation()
}

// 지금 화면 순서의 행 id(접힌 하위는 빠진다).
function visibleIds(api: IApi): RowId[] {
  const state = api.getState() as { _tasks?: { id: RowId }[] }
  return (state._tasks ?? []).map((t) => t.id)
}

/**
 * 타임라인 간트 왼쪽 표의 키보드 탐색(WP-3152). SVAR 기본 키 처리보다 먼저 받으려고 간트 뿌리에 capture 로 걸고,
 * 처리한 키는 전파를 끊는다. 무엇을 할지는 gridKeyAction(순수 함수)이 정하고 여기서는 DOM·SVAR 만 다룬다.
 */
export function useTimelineGridKeyboard(
  containerRef: RefObject<HTMLDivElement | null>,
  apiRef: RefObject<IApi | null>,
  onActivate: (id: RowId) => void,
): void {
  // 리스너는 한 번만 걸고 콜백은 최신 것을 읽는다.
  const activateRef = useRef(onActivate)
  useEffect(() => {
    activateRef.current = onActivate
  }, [onActivate])

  useEffect(() => {
    const root = containerRef.current
    if (!root) return
    // 아직 DOM 에 없는 행으로 가는 중인 대상 — 연타한 키는 여기를 기준으로 다음 위치를 잡는다.
    let pending: { id: RowId; col: string } | null = null
    let frame = 0

    const cancel = () => {
      cancelAnimationFrame(frame)
      pending = null
    }
    const columns = () => Array.from(root.querySelectorAll<HTMLElement>(HEADER), (h) => h.dataset.headerId ?? '')
    const findCell = (id: RowId, col: string) =>
      root.querySelector<HTMLElement>(`${CELL}[data-row-id="${CSS.escape(rowIdAttr(id))}"][data-col-id="${CSS.escape(col)}"]`)

    // 열 이름 줄 아래 ~ 스크롤 영역 바닥 사이에 셀이 온전히 보이게 옮긴다(고정 헤더에 가려지지 않게).
    const reveal = (cell: HTMLElement) => {
      const scroller = root.querySelector<HTMLElement>('.wx-gantt')
      const header = root.querySelector<HTMLElement>(HEADER)
      if (!scroller || !header) return
      const top = header.getBoundingClientRect().bottom
      const bottom = scroller.getBoundingClientRect().top + scroller.clientHeight
      const rect = cell.getBoundingClientRect()
      if (rect.top < top) scroller.scrollTop -= top - rect.top
      else if (rect.bottom > bottom) scroller.scrollTop += rect.bottom - bottom
    }

    // SVAR 가 기억한 focusCell(클릭·선택)을 지운다 — 남아 있으면 그 행이 다시 붙을 때 포커스를 빼앗고,
    // 열 이름의 Enter 가 그 행까지 접거나 편다.
    const clearSvarFocusCell = () => {
      const table = apiRef.current?.getTable(false) as IApi | undefined
      if ((table?.getState() as { focusCell?: unknown } | undefined)?.focusCell) {
        table?.exec('focus-cell' as never, { eventSource: 'key' } as never)
      }
    }

    const focusCell = (cell: HTMLElement) => {
      clearSvarFocusCell()
      cell.focus({ preventScroll: true })
      cell.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      reveal(cell)
    }

    // 대상 행이 그려지도록 세로 스크롤만 먼저 옮긴다(가상 스크롤이라 DOM 에 없을 수 있다).
    const scrollToRow = (row: number) => {
      const scroller = root.querySelector<HTMLElement>('.wx-gantt')
      if (!scroller) return
      const rowHeight = root.querySelector<HTMLElement>(CELL)?.offsetHeight || FALLBACK_ROW_PX
      const view = scroller.clientHeight - (root.querySelector<HTMLElement>(HEADER)?.offsetHeight ?? 0)
      const rowTop = row * rowHeight
      if (rowTop < scroller.scrollTop) scroller.scrollTop = rowTop
      else if (rowTop + rowHeight > scroller.scrollTop + view) scroller.scrollTop = rowTop + rowHeight - view
    }
    // 스크롤하면 지금 셀이 DOM 에서 빠져 포커스가 body 로 가고 다음 키를 놓친다 — 표 뿌리에 잠시 맡긴다.
    const park = () => root.querySelector<HTMLElement>('.wx-layout')?.focus({ preventScroll: true })

    /**
     * 대상 셀에 포커스가 자리 잡을 때까지 프레임마다 지켜본다. SVAR 는 스크롤·접기 뒤 몇 프레임 늦게 다시 그려, 방금
     * 포커스한 셀이 사라질 수 있다. 포커스가 body·표 뿌리로 빠졌을 때만 되돌리고, 사용자가 옮겨 갔으면 그만둔다.
     * need 프레임 연속으로 자리를 지키면 끝낸다(SETTLE_MS 가 상한). wait 프레임 전에는 낡은 DOM 이라 포커스하지 않는다.
     */
    const watch = (api: IApi, id: RowId, col: string, need: number, wait: number) => {
      pending = { id, col }
      const deadline = performance.now() + SETTLE_MS
      let count = 0
      let stable = 0
      const tick = () => {
        const active = document.activeElement as HTMLElement | null
        const lost = !active || active === document.body || active.classList.contains('wx-layout')
        const cell = findCell(id, col)
        if (!lost && active !== cell) {
          pending = null
          return
        }
        stable = !lost ? stable + 1 : 0
        // 자리를 지키는 동안은 스크롤을 건드리지 않는다 — 다시 포커스할 때만 focusCell 이 보이게 옮긴다.
        if (!cell) {
          const row = visibleIds(api).indexOf(id)
          if (row >= 0) {
            park()
            scrollToRow(row)
          }
        } else if (lost && ++count > wait) focusCell(cell)
        if (stable < need && performance.now() < deadline) frame = requestAnimationFrame(tick)
        else pending = null
      }
      frame = requestAnimationFrame(tick)
    }

    const moveToCell = (api: IApi, ids: RowId[], row: number, col: string) => {
      // 앞 이동이 끝나기 전에 멀리 뛰면 DOM 이 낡아 있을 수 있다 — 곧 사라질 셀에 바로 포커스하지 않고 다시 그려진 뒤에
      // 한다. 이웃 행으로의 연타(키를 누른 채)는 overscan 안이라 바로 옮긴다.
      const busy = pending !== null && Math.abs(row - ids.indexOf(pending.id)) > 1
      cancel()
      const id = ids[row]
      const ready = busy ? null : findCell(id, col)
      if (ready) focusCell(ready)
      else {
        park()
        scrollToRow(row)
      }
      watch(api, id, col, STABLE_FRAMES, busy ? STALE_FRAMES : 0)
    }

    // 접기·펼치기 — 표는 몇 프레임 뒤에 다시 그려질 수 있어 상한까지 내내 지켜본다.
    const toggle = (api: IApi, id: RowId, col: string, expanded: boolean) => {
      cancel()
      api.exec('open-task', { id, mode: !expanded })
      watch(api, id, col, Number.POSITIVE_INFINITY, 0)
    }

    // SVAR 는 마지막으로 고른 셀 하나를 tabindex=0 으로 남겨, Tab 이 그 셀에 걸린다. 브라우저가 옮겨 가는 동안만 뺀다.
    // 키는 SVAR 에 숨긴다 — SVAR 의 Tab 처리가 먼저 다시 그리면 다른 셀이 tabindex=0 이 될 수 있다.
    const leaveCells = () => {
      cancel()
      const stops = Array.from(root.querySelectorAll<HTMLElement>(`${CELL}[tabindex="0"]`))
      for (const stop of stops) stop.tabIndex = -1
      setTimeout(() => {
        for (const stop of stops) stop.tabIndex = 0
        clearSvarFocusCell()
      }, 0)
    }

    // 셀도 열 이름도 아닌 대상(표 상자·표 뿌리·차트) — SVAR 의 삭제·편집·작업 선택 단축키를 막는다.
    const onOutsideKey = (api: IApi, event: KeyboardEvent, ids: RowId[], cols: string[]) => {
      const { key } = event
      const browserMod = event.altKey || event.ctrlKey || event.metaKey
      if (browserMod && (key === 'ArrowLeft' || key === 'ArrowRight')) {
        event.stopPropagation()
        return
      }
      const vertical = key === 'ArrowUp' || key === 'ArrowDown'
      if (!vertical && !isEditKey(event)) return
      consume(event)
      // 표 쪽의 맨 ↑↓ 는 첫 행 첫 열(이슈)로 들어간다. 차트에서는 삼키기만 한다.
      const enters = vertical && !browserMod && !event.shiftKey && !(event.target as HTMLElement).closest('.wx-chart')
      if (enters && ids.length > 0 && cols.length > 0) moveToCell(api, ids, 0, cols[0])
    }

    const onKeyDown = (event: KeyboardEvent) => {
      const api = apiRef.current
      const target = event.target as HTMLElement
      if (!api) return
      const header = target.closest<HTMLElement>(HEADER)
      // 접기 아이콘이 대상이어도 그 아이콘이 든 셀이 기준이다.
      const cell = target.closest<HTMLElement>(CELL)
      // SVAR 는 표와 차트를 함께 감싸는 wx-layout 에 단축키를 건다 — 그 바깥과 입력 칸은 그대로 둔다.
      if (!header && !cell && (isEditableTarget(target) || !target.closest('.wx-layout'))) return

      const cols = columns()
      const ids = visibleIds(api)
      let pos: GridPos
      if (header) {
        clearSvarFocusCell()
        pos = { row: -1, col: cols.indexOf(header.dataset.headerId ?? '') }
      } else if (cell) {
        pos = { row: ids.indexOf(parseRowId(cell.dataset.rowId ?? '')), col: cols.indexOf(cell.dataset.colId ?? '') }
        if (pos.row < 0) return
      } else {
        // 이동 중에는 포커스를 표 뿌리에 맡겨 두므로 가던 셀을 기준으로 삼는다.
        const moving = target.classList.contains('wx-layout') ? pending : null
        const row = moving ? ids.indexOf(moving.id) : -1
        if (moving && row >= 0) pos = { row, col: cols.indexOf(moving.col) }
        else {
          onOutsideKey(api, event, ids, cols)
          return
        }
      }
      if (pos.col < 0) return

      const onIcon = !!target.closest('.wx-toggle-icon')
      const action =
        onIcon && (event.key === 'Enter' || event.key === ' ')
          ? ({ type: 'toggle' } as const)
          : gridKeyAction(event, pos, { rows: ids.length, cols: cols.length })
      if (!action) return
      if (action.type === 'native' || action.type === 'leave') {
        event.stopPropagation()
        if (action.type === 'leave') leaveCells()
        return
      }
      consume(event)
      if (action.type === 'block') return

      if (action.type === 'move') {
        const { row, col } = action.to
        if (row >= 0) moveToCell(api, ids, row, cols[col])
        else {
          cancel()
          clearSvarFocusCell()
          root.querySelector<HTMLElement>(`${HEADER}[data-header-id="${CSS.escape(cols[col])}"]`)?.focus()
        }
        return
      }

      // 키를 누른 채 반복되는 Enter·Space 는 삼키기만 — 상세를 거듭 열거나 접힘이 깜빡이지 않게.
      if (event.repeat) return

      const id = ids[pos.row]
      if (action.type === 'activate' && !isNoEpicRowId(id)) {
        cancel()
        activateRef.current(id)
        return
      }
      // 자식이 있는 행만 aria-expanded 를 갖는다(셀이 아니라 행에 붙는다).
      // 이동 중(포커스가 표 뿌리)에 온 Space 도 놓치지 않게 대상 셀을 id 로 찾는다.
      const rowEl = (cell ?? findCell(id, cols[pos.col]))?.closest('[role="row"]')
      const expanded = rowEl?.getAttribute('aria-expanded')
      if (expanded != null) toggle(api, id, cols[pos.col], expanded === 'true')
    }

    root.addEventListener('keydown', onKeyDown, true)
    // 마우스를 누르거나 휠을 굴리면 가던 이동·되돌리기를 그만둔다(사용자 스크롤을 끌어당기지 않게).
    document.addEventListener('pointerdown', cancel, true)
    document.addEventListener('wheel', cancel, { capture: true, passive: true })
    return () => {
      cancel()
      root.removeEventListener('keydown', onKeyDown, true)
      document.removeEventListener('pointerdown', cancel, true)
      document.removeEventListener('wheel', cancel, true)
    }
  }, [containerRef, apiRef])
}
