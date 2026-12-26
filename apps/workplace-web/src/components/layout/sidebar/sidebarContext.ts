// 앱 왼쪽 메뉴 숨기기(WP-3398)의 문맥과 공용 판정 — 컴포넌트 파일과 나눠 둔다(react-refresh 규칙).
import { createContext, type RefObject, useContext, useEffect } from 'react'

/** pinned: 본문 옆에 고정. hidden: 완전히 숨김. peek: 숨긴 메뉴를 본문 위에 잠깐 겹쳐 엶(저장하지 않음). */
export type SidebarMode = 'pinned' | 'hidden' | 'peek'

/** 메뉴를 여닫는 행동 — 값이 바뀌지 않아, 이것만 구독하는 메뉴는 접고 열 때 다시 렌더되지 않는다. */
export interface SidebarActions {
  /** 메뉴 틀 — 잠깐 열 때 초점을 받고, 초점이 메뉴 안인지 판정하는 기준. */
  frameRef: RefObject<HTMLDivElement | null>
  /** 지금 mode — 이벤트 처리기에서 읽는다(렌더에 쓰면 바뀌어도 다시 그려지지 않는다). */
  getMode: () => SidebarMode
  /** pinned → hidden. 저장한다. */
  collapse: () => void
  /** hidden → peek. 저장하지 않는다. */
  peek: () => void
  /** peek → hidden. 초점은 여는 버튼으로. */
  closePeek: () => void
  /** → pinned. 저장값(접힘)을 지운다. */
  pin: () => void
  /** 여는 버튼을 등록한다. fallback 은 안전망 줄의 버튼 — 본문이 그린 것으로 세지 않는다. 반환값은 해제 함수. */
  registerOpener: (el: HTMLButtonElement, fallback?: boolean) => () => void
  setAttention: (on: boolean) => void
}

export interface SidebarState {
  mode: SidebarMode
  /** 버튼 이름에 넣는 앱 이름 — 「메일 메뉴 접기」. */
  appName: string
  /** 메뉴에 새 항목이 있는지 — 여는 버튼의 점. */
  attention: boolean
  /** 본문이 여는 버튼을 그렸는지 — 하나도 없으면 레이아웃이 안전망 줄을 그린다. */
  hasOpener: boolean
  actions: SidebarActions
}

/** 본문이 읽는 문맥(여는 버튼). 모바일이거나 메뉴 자체를 숨긴 화면(메일 크게 보기)이면 null. */
export const SidebarContext = createContext<SidebarState | null>(null)

/**
 * 메뉴 제목 줄의 접기·고정 버튼이 읽는 문맥. ResizableSidebar 가 자기 자식에게만 내린다 —
 * 프로젝트 노트 탭의 WikiSidebar 처럼 본문 안에 든 다른 메뉴가 앱 메뉴의 버튼을 그리지 않게 SidebarContext 와 나눈다.
 */
export const SidebarFrameContext = createContext<SidebarState | null>(null)

/** 메뉴가 쓰는 행동 — SidebarFrameContext 와 같은 자리에서 내리되 상태를 빼, 메뉴 본체가 접고 열 때마다 다시 렌더되지 않게 한다. */
export const SidebarActionsContext = createContext<SidebarActions | null>(null)

/** 본문 헤더에 사이드바 여는 버튼이 보이는지 — 메뉴가 고정돼 있거나 문맥이 없으면 없다. 버튼과 헤더 폭 판정이 함께 쓴다. */
export function useSidebarOpenerShown(): boolean {
  const sidebar = useContext(SidebarContext)
  return sidebar != null && sidebar.mode !== 'pinned'
}

/** 메뉴가 새 항목이 있는지 알린다 — 숨긴 동안 여는 버튼에 점이 뜬다. 틀 밖(모바일·탭 안)에서는 아무 일도 하지 않는다. */
export function useSidebarAttention(on: boolean): void {
  const setAttention = useContext(SidebarActionsContext)?.setAttention
  useEffect(() => {
    if (!setAttention) return
    setAttention(on)
    return () => setAttention(false)
  }, [setAttention, on])
}

/**
 * 메뉴에서 항목을 고른 순간 잠깐 연 메뉴를 닫는 함수 — 이미 보고 있는 항목을 다시 고르면 주소가 그대로라 이동으로는 닫히지 않는다.
 * 고정한 메뉴와 틀 밖(모바일·탭 안)에서는 아무 일도 하지 않는다.
 */
export function useCloseSidebarPeek(): () => void {
  const actions = useContext(SidebarActionsContext)
  return () => {
    if (actions?.getMode() === 'peek') actions.closePeek()
  }
}

/**
 * 메뉴 안에서 누르면 메뉴를 닫을 항목인지 — 링크, 또는 data-sheet-dismiss 를 단 버튼.
 * 모바일 시트(MobileSidebarSheet)와 데스크톱 잠깐 열기가 같은 규칙을 쓴다(WP-578).
 */
export function isMenuDismissTarget(target: EventTarget): boolean {
  return target instanceof Element && target.closest('a,[data-sheet-dismiss]') != null
}

/**
 * 메뉴 안에서 일어난 누르기와 초점 이동 — 틀의 onPointerDownCapture·onFocusCapture 가 적고 SidebarProvider 가 읽는다.
 * React 트리로 판정해야 메뉴가 연 포털(⋯ 메뉴·대화상자)도 안쪽으로 본다. DOM 포함 여부로는 바깥이 된다.
 */
export const menuEvents = new WeakSet<Event>()

/** 잠깐 연 메뉴를 닫지 않는 이동 표시 — navigate(to, { state: { keepSidebarPeek: true } }). */
export function keepsSidebarPeek(state: unknown): boolean {
  return (state as { keepSidebarPeek?: boolean } | null)?.keepSidebarPeek === true
}
