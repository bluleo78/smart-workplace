// 홈 위젯 격자의 열 수(WP-3647) — 도움말·AI 패널로 본문이 좁아지면 열을 줄이고, 넓어지면 되돌린다.
import { useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'

import { focusLostOrDetached } from '@/hooks/useRestoreFocusOnExit'

import { HOME_COLUMN_COUNT, homeColumnCount } from './columnLayout'

// 카드 안에서 초점을 받을 수 있는 요소 — 순번만 맞추면 되므로, 스크립트로만 초점을 받는 tabindex=-1 도 넣는다(공용 FOCUSABLE 은 뺀다).
const FOCUSABLE = 'a[href], button, input, select, textarea, [tabindex]'

/**
 * 카드 안에 있던 초점이 카드가 다른 열로 옮겨 가며 사라졌을 때 같은 카드의 같은 자리로 되돌리는 함수를 돌려준다.
 * 열 수를 바꾸기 전에 부르고, 돌려받은 함수는 바꾼 뒤에 부른다. 초점이 카드 밖이면 아무 일도 하지 않는다.
 */
function captureCardFocus(grid: HTMLElement): () => void {
  const active = document.activeElement
  const card = active?.closest<HTMLElement>('[data-widget-id]')
  if (!card || !grid.contains(card)) return () => {}
  // 카드의 앞뒤 모양은 같으므로 「카드 자신, 이어서 카드 안 요소들」의 순번이 같은 자리다.
  const spots = (root: HTMLElement) => [root, ...root.querySelectorAll<HTMLElement>(FOCUSABLE)]
  const index = spots(card).findIndex((el) => el === active)
  const id = card.dataset.widgetId
  return () => {
    if (!focusLostOrDetached()) return
    const next = [...grid.querySelectorAll<HTMLElement>('[data-widget-id]')].find((el) => el.dataset.widgetId === id)
    if (next) spots(next)[index]?.focus({ preventScroll: true })
  }
}

/**
 * 위젯 격자의 폭으로 열 수를 정하고, 그 격자에 걸 ref 를 함께 준다. 재기 전이면 HOME_COLUMN_COUNT.
 * 폭 픽셀이 아니라 열 수만 상태로 들어 기준을 넘을 때만 다시 그린다.
 * 폭은 ResizeObserver 알림으로만 읽는다 — 레이아웃을 직접 읽지 않는다. 알림은 그리기 직전에 오므로
 * 그 자리에서 바로 반영한다(flushSync) — 미루면 좁은 세 열이 한 프레임 보인다.
 * @param hold 참이면 열 수를 붙잡아 둔다(위젯을 끄는 중 — 카드와 놓을 자리가 도중에 바뀌면 엉뚱한 자리에 놓인다. 위젯 설정 창이 떠 있는 중 — 적던 값이 사라진다).
 *   풀리면 다시 관찰하며 오는 첫 알림으로 그사이 바뀐 폭을 반영한다.
 */
export function useHomeColumnCount(hold: boolean): { columnCount: number; gridRef: (el: HTMLElement | null) => void } {
  // 격자 요소는 상태로 든다 — 보기·빈 상태·모바일이 바뀌며 요소가 바뀌면 다시 관찰해야 한다.
  const [grid, gridRef] = useState<HTMLElement | null>(null)
  const [columnCount, setColumnCount] = useState(HOME_COLUMN_COUNT)
  // 마지막으로 반영한 열 수 — 옆 패널을 끄는 동안 프레임마다 오는 알림에서 같은 값이면 아무 일도 하지 않는다.
  const applied = useRef(HOME_COLUMN_COUNT)
  useLayoutEffect(() => {
    if (!grid || hold) return
    const observer = new ResizeObserver(([entry]) => {
      const next = homeColumnCount(entry.contentRect.width)
      if (next === applied.current) return
      applied.current = next
      const restoreFocus = captureCardFocus(grid)
      flushSync(() => setColumnCount(next))
      restoreFocus()
    })
    observer.observe(grid)
    return () => observer.disconnect()
  }, [grid, hold])
  return { columnCount, gridRef }
}
