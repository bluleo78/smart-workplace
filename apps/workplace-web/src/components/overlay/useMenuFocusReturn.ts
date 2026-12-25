// 포털 메뉴(DropdownMenu)를 닫을 때 초점을 연 요소로 돌려주는 훅 (WP-1778).
//
// 왜 필요한가: 이슈 행·카드 메뉴와 줄 링크 메뉴는 Radix 트리거가 보이지 않는 0 크기 앵커라
// Radix 기본 복귀(트리거로 초점)를 쓸 수 없다 — 앵커로 초점을 보내면 행 자리로 화면이 튄다. 그래서
// onCloseAutoFocus 를 막아 왔고, 그 결과 Esc·바깥 클릭으로 닫으면 초점이 body 로 사라졌다(WCAG 2.4.3).
// 또 메뉴 항목이 연 입력기·대화상자의 초점을 빼앗아서도 안 되므로, "닫힌 뒤 아무도 초점을 가져가지 않았을 때만" 돌려준다
// (다른 메뉴 훅이 돌려준 자리에 초점이 그대로 있으면 이어서 돌려준다 — returnedTo, WP-3475).
// 우클릭(누른 자리의 초점 받는 요소로 옮긴다 — 행 안 링크면 링크, 아니면 행. 그런 요소가 없으면 안 움직임)·Safari(단추 클릭이 초점을 안 줌)에서는 열 때의 activeElement 가 검색 입력 같은 엉뚱한 요소일 수 있어,
// 메뉴를 연 행·단추(origin) 안의 요소일 때만 그대로 돌려주고 아니면 origin 의 ⋯ 단추(없으면 origin)로 보낸다.
// 진짜 트리거가 있는 메뉴(보드 컬럼 ⋯ 등)는 이 훅이 필요 없다 — onCloseAutoFocus 를 막지 않으면 Radix 가 트리거로 돌려준다.
import { useState } from 'react'

import { FOCUSABLE } from '@/hooks/useDialogFocusRestore'
import { focusLostOrDetached } from '@/hooks/useRestoreFocusOnExit'

/**
 * 메뉴를 연 행·카드가 리마운트돼도 같은 요소를 다시 찾기 위한 키 속성(WP-2844).
 * 카드·행 루트에 이슈 키 등을 달아 두면, 상태 변경으로 카드가 다른 컬럼에 새로 그려져도 같은 키의 새 요소로 초점을 돌려준다.
 */
export const MENU_ORIGIN_ATTR = 'data-menu-origin'

/** 끊긴 origin 을 같은 키로 다시 찾는 최대 시도 횟수(닫힘 뒤 첫 프레임 + 다음 프레임 한 번). */
const MAX_RELOCATE_ATTEMPTS = 2

/**
 * 메뉴 훅이 「열 때 기억한 요소」로 초점을 돌려준 뒤 그 초점이 아직 그대로인 요소(WP-3475). 초점이 떠나면 비운다.
 * 메뉴와 그 메뉴가 연 창은 서로 다른 훅이라 모듈에 둔다 — 창이 메뉴의 복귀보다 먼저 닫혔을 때, 창의 훅이
 * 「메뉴 훅이 둔 초점」(이어서 ⋯ 로 보낸다)과 「사용자가 옮긴 초점」(그대로 둔다)을 이것으로 가른다.
 */
let returnedTo: HTMLElement | null = null

/** 돌려준 요소를 적어 두고, 초점이 떠나면 지운다 — 사용자가 나중에 스스로 돌아온 초점을 훅이 둔 것으로 보지 않게. */
function markReturned(el: HTMLElement) {
  returnedTo = el
  el.addEventListener('blur', clearReturned, { once: true })
}

/** 고정 함수라 같은 요소에 여러 번 적어도 리스너가 쌓이지 않는다. */
function clearReturned() {
  returnedTo = null
}

/** 메뉴를 열 때 붙잡아 두는 값 — 닫힘 재렌더에서는 호출부 상태(예: 메뉴 대상)가 비어 origin prop 이 사라질 수 있다. */
interface OpenedAt {
  /** 열 때 초점이 있던 요소 */
  remembered: HTMLElement | null
  /** 메뉴를 연 행·카드·줄 또는 ⋯ 단추 */
  origin: HTMLElement | null
  /** 열 때 origin(또는 그 조상)에서 읽은 MENU_ORIGIN_ATTR 값 — origin 이 끊겼을 때 같은 요소를 다시 찾는 키 */
  originKey: string | null
}

/**
 * 메뉴가 열릴 때 초점이 있던 요소를 기억했다가, 닫힌 뒤 초점이 비어 있거나 다른 메뉴 훅이 origin 안에 돌려준 그대로면 돌려준다(후보 순서는 focusCandidates).
 * DropdownMenuContent 의 onCloseAutoFocus 에 반환값을 그대로 넘긴다.
 *
 * @param open 메뉴가 열려 있는지(열린 동안만 그리는 메뉴는 true)
 * @param origin 메뉴를 연 요소(행·카드·줄 또는 ⋯ 단추). 열 때의 값을 쓴다.
 */
export function useMenuFocusReturn(open: boolean, origin?: HTMLElement | null): { onCloseAutoFocus: (e: Event) => void } {
  // 직전 렌더의 open — 첫 렌더가 이미 open 이어도 "열림 전환"으로 보도록 false 로 시작한다.
  const [prevOpen, setPrevOpen] = useState(false)
  const [openedAt, setOpenedAt] = useState<OpenedAt>({ remembered: null, origin: null, originKey: null })

  // 렌더 중에 전환을 감지한다(「이전 prop 저장」 패턴). effect 는 Radix 가 초점을 메뉴 안으로 옮긴 뒤에
  // 돌 수 있어 그때는 이미 늦기 때문이다. 열린 동안의 재렌더는 prevOpen 이 true 라 덮어쓰지 않는다.
  if (prevOpen !== open) {
    setPrevOpen(open)
    if (open) {
      const active = document.activeElement
      setOpenedAt({
        remembered: active instanceof HTMLElement && active !== document.body ? active : null,
        origin: origin ?? null,
        originKey: origin?.closest(`[${MENU_ORIGIN_ATTR}]`)?.getAttribute(MENU_ORIGIN_ATTR) ?? null,
      })
    }
  }

  const onCloseAutoFocus = (e: Event) => {
    // Radix 기본 복귀(0 크기 앵커로 초점)는 막는다.
    e.preventDefault()
    // 항목이 연 입력기·대화상자는 다음 프레임 안에 초점을 가져가므로 한 프레임 기다린 뒤 본다.
    const attempt = (n: number) => {
      requestAnimationFrame(() => {
        const { remembered, origin, originKey } = openedAt
        // 끊긴 요소가 아직 activeElement 로 남는 프레임도 「잃음」으로 본다(WP-2055 와 같은 판정).
        // 다른 훅이 돌려준 초점도 「잃음」처럼 다룬다(WP-3475). 우클릭은 누른 행이나 그 안의 링크에 초점을 주므로 메뉴 훅은 그리로,
        // 그 메뉴가 연 창의 훅은 ⋯ 로 돌려준다. 창이 메뉴의 복귀보다 먼저 닫히면 메뉴 훅이 둔 초점이 행·링크에 있어, 이어서 ⋯ 로 보낸다.
        const handedOver = document.activeElement === returnedTo && origin?.contains(returnedTo)
        if (!focusLostOrDetached() && !handedOver) return
        // 상태 변경으로 카드가 리마운트되면 열 때의 origin 이 끊긴다 — 같은 키의 새 요소를 먼저 찾는다.
        // 먼저 찾는 까닭: 우클릭으로 열었으면 기억한 요소가 카드 밖(검색 칸 등)일 수 있어, 예전 후보 순서대로면 그리로 간다.
        if (originKey !== null && (origin === null || !origin.isConnected)) {
          if (tryRelocated(originKey)) return
          // 새 요소가 아직 안 그려졌을 수 있어 한 번만 더 본다(그때도 초점 잃음으로 확인한다).
          if (n < MAX_RELOCATE_ATTEMPTS) {
            attempt(n + 1)
            return
          }
        }
        tryFocus(focusCandidates(remembered, origin))
        // 기억한 요소로 돌려줬을 때만 적는다 — ⋯ 로 보낸 창 훅의 복귀까지 적으면, 늦게 도는 메뉴 훅이 ⋯ 에서 행·링크로 도로 가져간다.
        if (remembered !== null && document.activeElement === remembered) markReturned(remembered)
      })
    }
    attempt(1)
  }

  return { onCloseAutoFocus }
}

/**
 * 초점을 돌려줄 후보를 우선순위대로 낸다(뒤 후보의 DOM 조회는 앞 후보가 실패할 때만 한다).
 * origin 이 없으면 기억한 요소만. 있으면: 기억한 요소(origin 안일 때) → origin 의 ⋯ 단추 → origin → origin 안 첫 초점 가능 요소
 * → origin 밖의 기억한 요소(예전 동작 — origin 에 초점 받을 곳이 전혀 없을 때만).
 */
export function* focusCandidates(remembered: HTMLElement | null, origin: HTMLElement | null): Generator<HTMLElement> {
  if (!origin) {
    if (remembered) yield remembered
    return
  }
  const inside = remembered !== null && origin.contains(remembered)
  if (inside) yield remembered
  const more = origin.querySelector<HTMLElement>('[aria-haspopup="menu"]')
  if (more) yield more
  yield origin
  const first = origin.querySelector<HTMLElement>(FOCUSABLE)
  if (first) yield first
  if (remembered && !inside) yield remembered
}

/**
 * 후보를 차례로 시도해 초점을 줬으면 true.
 * tabindex 없는 div 같은 요소는 건너뛴다 — 브라우저는 focus() 를 무시하지만 jsdom 은 초점을 줘 버려
 * 테스트에서 실제 동작과 어긋나므로, 브라우저가 초점을 주는 요소인지 먼저 본다.
 */
export function tryFocus(candidates: Iterable<HTMLElement>): boolean {
  for (const el of candidates) {
    if (!el.isConnected || !(el.hasAttribute('tabindex') || el.matches(FOCUSABLE))) continue
    // 화면이 행으로 튀지 않게 스크롤 없이. 숨은 ⋯ 처럼 그래도 초점을 못 받으면 다음 후보로 넘어간다.
    el.focus({ preventScroll: true })
    if (document.activeElement === el) return true
  }
  return false
}

/**
 * 같은 키(MENU_ORIGIN_ATTR)를 가진 문서 안의 요소로 초점을 돌려줬으면 true.
 * 키를 선택자에 끼우지 않고 속성값을 직접 비교한다 — 따옴표 등이 든 키도 안전하고, 테스트 DOM(happy-dom)이
 * CSS.escape 가 만든 \" 를 못 읽는 경우도 피한다.
 * 같은 이슈가 여러 번 그려질 수 있어(담당자로 묶은 보드 등) 문서 순서대로 시도하고, 접힌 묶음처럼 초점을 못 받으면 다음 것으로 넘어간다.
 */
function tryRelocated(key: string): boolean {
  return tryFocusByAttr(MENU_ORIGIN_ATTR, key)
}

/**
 * 속성(attr) 값이 key 인 문서 안의 요소로 초점을 줬으면 true — 속성값을 직접 비교하고(CSS.escape 선택자 대신) 초점을 못 받는 요소는 건너뛴다.
 * prefer 를 주면 그 점수가 높은 요소를 먼저 시도한다(같은 키가 여러 조각으로 그려질 때 원하는 조각 우선, 동점은 문서 순서). 캘린더 일정 초점 복원도 쓴다.
 */
export function tryFocusByAttr(attr: string, key: string, prefer?: (el: HTMLElement) => number): boolean {
  const matches = [...document.querySelectorAll<HTMLElement>(`[${attr}]`)].filter((el) => el.getAttribute(attr) === key)
  if (prefer) matches.sort((a, b) => prefer(b) - prefer(a))
  for (const el of matches) {
    if (tryFocus(focusCandidates(null, el))) return true
  }
  return false
}
