// src/components/layout/inboxFocus.ts
// 알림 목록의 포커스 이동 도우미 — 버튼이 비활성화되는 동작(모두 읽음) 뒤 포커스가 BODY 로 떨어지지 않게 한다(WP-1845).
// 알림 켜기 배너가 사라질 때의 도착지(선택된 인박스 탭)도 여기서 찾는다(WP-3279).

/** 알림 목록 스크롤 영역(tabpanel)의 testid — 포커스 대상 탐색과 영역 속성에 같이 쓴다. */
export const INBOX_SCROLL_TESTID = 'inbox-scroll-area'

/** 초점 링을 강제로 그리는 표지 속성 — focusInboxList·focusInboxArea({ ring: true }) 가 달고 blur 때 뗀다(WP-2876). */
export const INBOX_FOCUS_RING_ATTR = 'data-focus-ring'

/**
 * 목록 영역의 초점 링 클래스(WP-2876). 안쪽 outline 이라 overflow 스크롤 영역에 잘리지 않는다(MonthView 선례).
 * outline-none/outline-hidden 을 넣지 않는다 — Tailwind 4 에서 --tw-outline-style 을 none 으로 덮어 아래 링이 그려지지 않는다.
 * 키보드 Tab 도착은 focus-visible, 복구로 프로그램 이동한 경우는 data-focus-ring 표지로 그린다. 색은 시맨틱 토큰만 쓴다.
 */
export const INBOX_SCROLL_FOCUS_RING_CLASS =
  'focus-visible:outline-2 focus-visible:outline-ring focus-visible:-outline-offset-2 data-[focus-ring]:outline-2 data-[focus-ring]:outline-ring data-[focus-ring]:-outline-offset-2'

/**
 * 선택된 인박스 탭(「알림」·「보관함」)을 찾는다(WP-3279). 알림 켜기 배너가 켜기 성공·닫기로 사라진 뒤 초점의 도착지다.
 * 문서에서 찾는 까닭: 모바일은 탭(InboxViewTabs)이 InboxList 트리 밖 화면 머리에 있어 배너가 ref 를 받을 수 없다.
 */
export function selectedInboxTab(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[role="tab"][aria-selected="true"][data-testid^="inbox-tab-"]')
}

/**
 * 목록 스크롤 영역에 포커스를 둔다. 영역이 없으면 아무것도 하지 않는다.
 * 옮길 곳이 없을 때(모두 읽음 뒤 버튼이 비활성)의 안전한 도착지다.
 * 문서에서 찾는 까닭: 모바일 머리의 「모두 읽음」(MarkAllReadButton)은 InboxList 트리 밖이라 영역 ref 를 받을 수 없다.
 * 영역은 tabpanel 이라 늘 tabIndex(불러오는 중이면 0, 그 밖에는 -1 — WP-1843)를 가지므로 임시 tabindex 없이 바로 focus() 한다
 * — 여기서 tabindex 를 달고 떼면 패널의 Tab 정지점 규칙을 덮어쓴다.
 */
export function focusInboxList(opts: { ring?: boolean } = {}): void {
  const el = document.querySelector<HTMLElement>(`[data-testid="${INBOX_SCROLL_TESTID}"]`)
  if (!el) return
  focusInboxArea(el, opts)
}

/**
 * 이미 손에 쥔 목록 영역에 초점을 두고, 필요하면 초점 링 표지를 단다(WP-2878).
 * 왜 따로 뺐나: 보관함 「되돌리기」 복구는 InboxList 가 영역 요소를 직접 갖고 있어 문서 탐색 없이 같은 규칙(초점 + 표지 + blur 때 해제)을 써야 한다.
 * focusInboxList 는 문서에서 영역을 찾아 이 함수를 부른다 — 규칙은 그대로다.
 */
export function focusInboxArea(el: HTMLElement, opts: { ring?: boolean } = {}): void {
  el.focus({ preventScroll: true })
  // 키보드로 옮겨 온 초점이면 링 표지를 단다(WP-2876) — 브라우저는 마지막 입력이 키보드면 프로그램 focus() 도 :focus-visible 로 치지만(WP-2878 실측:
  // Chromium·Firefox·WebKit), 마우스로 초점을 둔 단추를 Enter 로 누른 경우처럼 키보드로 치지 않는 때가 있어 표지로 확실히 그린다.
  // 초점이 실제로 옮겨졌을 때만 단다 — 숨은 영역처럼 focus() 가 먹지 않으면 blur 도 오지 않아 초점 없는 영역에 링이 남는다.
  // 이미 표지가 있으면 리스너를 다시 달지 않는다(앞서 단 리스너가 blur 때 뗀다).
  if (!opts.ring || document.activeElement !== el || el.hasAttribute(INBOX_FOCUS_RING_ATTR)) return
  el.setAttribute(INBOX_FOCUS_RING_ATTR, '')
  const clear = () => {
    // 창·탭을 떠난 blur 는 돌아오면 같은 영역에 초점이 돌아온다(그때 :focus-visible 이 아니라 링이 안 그려진다) — 표지를 두고 다시 기다린다.
    if (!document.hasFocus()) {
      el.addEventListener('blur', clear, { once: true })
      return
    }
    el.removeAttribute(INBOX_FOCUS_RING_ATTR)
  }
  el.addEventListener('blur', clear, { once: true })
}
