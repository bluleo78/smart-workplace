// 메시지 목록의 roving 초점(WP-3165) — 행마다 단추·링크가 있어 Tab 으로 목록을 지나려면 수백 번 눌러야 했다.
// 목록을 Tab 정지점 하나(행 1개만 tabindex=0)로 만들고 ↑↓·Home·End 로 행을, Enter·Esc 로 행 안팎을 옮긴다.
// 행 안 요소는 팀 채팅 여러 컴포넌트에 흩어져 있어 prop 으로 내리지 않고 DOM 에서 tabindex 를 관리한다(행 memo 도 깨지 않는다).
// keydown 도 목록 DOM 의 네이티브 리스너다 — 포털(메뉴·카드·피커)의 키가 React 트리를 타고 섞이지 않는다.
import { useLayoutEffect, useState } from 'react'

import { isImeComposing } from '@/lib/imeKey'

/** 행 — 목록의 직계 자식만 본다. */
const ROW_SELECTOR = ':scope > [data-message-id]'
/** 가로 스크롤 영역(코드 블록·표) — Chromium 은 안에 초점 요소가 없는 스크롤 영역을 tabindex 없이도 Tab 정지점으로 삼는다. */
const SCROLLER_SELECTOR = '.overflow-x-auto'
const FOCUSABLE_SELECTOR = `a[href],button,input,select,textarea,[tabindex],[contenteditable="true"],summary,audio[controls],video[controls],${SCROLLER_SELECTOR}`
/** 억제하기 전 tabindex 를 보관하는 속성 — 빈 문자열은 「원래 속성 없음」. */
const SAVED_ATTR = 'data-roving-tabindex'

/** 행 안 요소를 Tab 순서에서 뺀다. 원래 값은 처음 한 번만 보관하고, 그 뒤 다시 그려져 값이 바뀌었으면 그 값을 새로 보관한다. */
function suppress(row: HTMLElement) {
  row.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR).forEach((el) => {
    const current = el.getAttribute('tabindex')
    if (el.hasAttribute(SAVED_ATTR) && current === '-1') return
    el.setAttribute(SAVED_ATTR, current ?? '')
    el.setAttribute('tabindex', '-1')
  })
}

/** 억제한 요소의 tabindex 를 되살린다. */
function restore(row: HTMLElement) {
  row.querySelectorAll<HTMLElement>(`[${SAVED_ATTR}]`).forEach((el) => {
    const saved = el.getAttribute(SAVED_ATTR)
    if (saved) el.setAttribute('tabindex', saved)
    else el.removeAttribute('tabindex')
    el.removeAttribute(SAVED_ATTR)
  })
}

/** Enter 로 들어갈 수 있는 요소(억제를 되살린 뒤에 본다) — 원래 tabindex=-1(아바타)·비활성은 제외. */
function enterable(el: HTMLElement) {
  return el.getAttribute('tabindex') !== '-1' && !el.matches(':disabled')
}

const isEditingRow = (row: HTMLElement) => row.dataset.editing === 'true'

/**
 * 돌려준 ref 를 행([data-message-id])이 직계 자식인 목록 요소에 단다.
 * resetKey(대화·스레드)가 바뀌면 마지막으로 초점 둔 행의 기억을 버린다. enabled 가 거짓(터치 셸)이면 손대지 않는다.
 */
export function useRovingMessageRows({ enabled, resetKey }: { enabled: boolean; resetKey: number }) {
  const [list, setList] = useState<HTMLElement | null>(null)

  // 레이아웃 효과 — 대화가 바뀐 커밋에서 MutationObserver(마이크로태스크)보다 먼저 옛 기억을 버려야 한다.
  useLayoutEffect(() => {
    if (!list || !enabled) return

    const rowsOf = () => Array.from(list.querySelectorAll<HTMLElement>(ROW_SELECTOR))
    // 정지점 행과 그 자리 — 행이 사라지면(삭제·낙관 id 교체) 같은 자리의 행으로 잇는다.
    let stopRow: HTMLElement | null = null
    let stopIndex = 0
    // 초점 둔 적이 없으면 정지점은 늘 마지막(최신) 행이다.
    let remembered = false
    // 마우스를 누르는 동안 — 본문 클릭이 행에 초점을 주지 않게 정지점을 되살리지 않는다.
    let pressTimer: ReturnType<typeof setTimeout> | undefined
    // Enter 로 들어간 요소 — 키를 누른 채면 자동 반복 keydown 이 이 요소에 온다.
    let entered: EventTarget | null = null

    /** 목록 전체를 규칙에 맞춘다(몇 번 불러도 같다). active 는 초점이 있거나 곧 갈 요소. */
    const sync = (active: EventTarget | null) => {
      const rows = rowsOf()
      if (rows.length === 0) return
      const node = active instanceof Node ? active : null
      let stop = rows.find((row) => row.contains(node))
      if (!stop) {
        if (!remembered) stop = rows[rows.length - 1]
        else if (stopRow && rows.includes(stopRow)) stop = stopRow
        else stop = rows[Math.min(stopIndex, rows.length - 1)]
      }
      stopRow = stop
      stopIndex = rows.indexOf(stop)
      for (const row of rows) {
        // 누르는 동안이라도 초점이 행 안에 있으면 되살린다 — 누름의 초점 이동은 끝났고, 빠른 입력에서는 타이머가 늦게 돈다.
        if (row === stop && (pressTimer === undefined || row.contains(node))) row.setAttribute('tabindex', '0')
        else row.removeAttribute('tabindex')
        // 접힌 행(WP-3282)은 안이 비어 맞출 요소가 없다 — 긴 목록은 대부분 접힌 행이고 접고 펼칠 때마다 여기가 돈다.
        if (row.childElementCount === 0) continue
        // 초점이 행 안에 있는 행과 수정 중 행만 안쪽 요소를 Tab 순서에 둔다.
        if (isEditingRow(row) || (row !== node && row.contains(node))) restore(row)
        else suppress(row)
      }
    }

    /** 행으로 초점을 옮긴다 — 옮기는 중의 focusout 동기화가 대상을 되돌리지 않게 정지점부터 바꾼다. */
    const moveTo = (row: HTMLElement) => {
      stopRow = row
      remembered = true
      row.setAttribute('tabindex', '0')
      // 스크롤이 먼저다 — 행의 onFocus(툴바 뒤집기)가 옮겨진 위치를 잰다.
      row.scrollIntoView({ block: 'nearest' })
      row.focus({ preventScroll: true })
    }

    // Enter 를 누른 채면 반복 keydown 이 들어간 요소에 온다. 편집기처럼 요소가 직접 듣는 keydown(저장)보다 먼저 막아야 해 캡처로 받는다.
    const onRepeatedEnter = (e: KeyboardEvent) => {
      if (e.key !== 'Enter') return
      // 새로 누른 Enter 부터는 그대로 동작한다.
      if (!e.repeat) entered = null
      else if (e.target === entered) {
        e.preventDefault()
        e.stopPropagation()
      }
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isImeComposing(e)) return
      if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return
      const rows = rowsOf()
      const target = e.target as HTMLElement
      const index = rows.findIndex((row) => row.contains(target))
      if (index < 0) return
      const row = rows[index]

      if (target !== row) {
        // 행 안에서는 Esc 만 — 수정 중 행의 Esc 는 편집기 몫이다.
        if (e.key !== 'Escape' || isEditingRow(row)) return
        e.preventDefault()
        e.stopPropagation()
        moveTo(row)
        return
      }

      const next = {
        ArrowUp: Math.max(index - 1, 0),
        ArrowDown: Math.min(index + 1, rows.length - 1),
        Home: 0,
        End: rows.length - 1,
      }[e.key]
      if (next !== undefined) {
        e.preventDefault()
        moveTo(rows[next])
      } else if (e.key === 'Enter') {
        // 초점만 옮긴다 — 막지 않으면 초점을 받은 단추·링크가 같은 Enter 로 눌린다.
        e.preventDefault()
        restore(row)
        const candidates = Array.from(row.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(enterable)
        for (const el of candidates) {
          el.focus()
          if (document.activeElement === el) {
            entered = el
            return
          }
        }
        sync(document.activeElement)
      }
    }

    const onFocusIn = (e: FocusEvent) => {
      if (rowsOf().some((row) => row.contains(e.target as Node))) remembered = true
      sync(e.target)
    }
    // 떠나는 중에는 activeElement 가 아직 body 라 가는 곳(relatedTarget)으로 맞춘다. 모든 focusout 에서 다시 맞추는 까닭 —
    // 지운 메시지 초점 복구(focusRow)가 행에 단 tabindex 를 blur 뒤에 떼어(값이 -1 그대로일 때) 정지점이 사라질 수 있다.
    // 목록 안에서 옮기는 것은 뒤따르는 focusin 이 맞추므로 건너뛴다.
    const onFocusOut = (e: FocusEvent) => {
      if (!(e.relatedTarget instanceof Node && list.contains(e.relatedTarget))) sync(e.relatedTarget)
    }

    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Element
      // 억제한 스크롤 영역은 tabindex=-1 때문에 클릭이 초점을 준다 — 누르는 동안만 뗀다(원래 tabindex 가 없는 것만).
      const scroller = target.closest(`${SCROLLER_SELECTOR}[${SAVED_ATTR}=""]`)
      const onStop = !!stopRow?.contains(target) && document.activeElement !== stopRow
      if (!scroller && !onStop) return
      clearTimeout(pressTimer)
      // 기본 동작(초점 이동)은 리스너 뒤에 일어난다 — 그때 행이 초점 대상이 아니게 떼었다가 바로 되돌린다.
      pressTimer = setTimeout(() => {
        pressTimer = undefined
        sync(document.activeElement)
      }, 0)
      scroller?.removeAttribute('tabindex')
      if (onStop) stopRow?.removeAttribute('tabindex')
    }

    sync(document.activeElement)
    // 새 행·늦게 온 행 안 요소는 childList 로 잡는다. 속성은 보지 않는다(mousedown 에서 뗀 tabindex 를 바로 되살리게 된다).
    const observer = new MutationObserver(() => sync(document.activeElement))
    observer.observe(list, { childList: true, subtree: true })
    list.addEventListener('keydown', onRepeatedEnter, true)
    list.addEventListener('keydown', onKeyDown)
    list.addEventListener('focusin', onFocusIn)
    list.addEventListener('focusout', onFocusOut)
    list.addEventListener('mousedown', onMouseDown)
    return () => {
      clearTimeout(pressTimer)
      observer.disconnect()
      list.removeEventListener('keydown', onRepeatedEnter, true)
      list.removeEventListener('keydown', onKeyDown)
      list.removeEventListener('focusin', onFocusIn)
      list.removeEventListener('focusout', onFocusOut)
      list.removeEventListener('mousedown', onMouseDown)
      for (const row of rowsOf()) {
        row.removeAttribute('tabindex')
        restore(row)
      }
    }
  }, [list, enabled, resetKey])

  return setList
}
