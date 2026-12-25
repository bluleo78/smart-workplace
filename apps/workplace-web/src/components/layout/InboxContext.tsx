// 알림 인박스 패널 오픈 컨텍스트 — AppRail 의 InboxPanel(Popover)을 앱 어디서든 열 수 있게 한다.
// 합성 레이어(홈 대시보드)의 '멘션' 셀처럼 패널과 형제 위치인 컴포넌트에서 패널을 트리거하기 위함.
//
// WP-3221: 컨텍스트를 「동작(setOpen·openInbox, 참조 고정)」과 「상태(open)」 둘로 나눴다.
// 값 하나에 open 이 들어 있으면 openInbox 만 쓰는 홈 대시보드 컴포넌트까지 패널을 열고 닫을 때마다
// 다시 그려져 토글 클릭 INP 가 Poor 였다. 동작만 쓰는 곳은 useInboxActions 를 쓴다.

import type { ReactNode, RefObject } from 'react'
import { createContext, useContext, useMemo, useRef, useState } from 'react'

/** 열림 여부와 무관하게 늘 같은 참조인 동작 모음. */
interface InboxActions {
  /** Popover onOpenChange 핸들러(직접 트리거/외부 닫기 모두 처리). 이쪽으로 열면 연 단추는 종으로 본다. */
  setOpen: (open: boolean) => void
  /** 인박스 패널 열기(외부 트리거용 편의 함수). opener 는 누른 단추 — Esc 로 닫으면 그 단추로 초점을 돌려준다(WP-3550). */
  openInbox: (opener?: HTMLElement) => void
  /**
   * 이번에 패널을 연, 종이 아닌 단추(종으로 열었으면 null) — 열 때마다 새로 적는다(WP-3550).
   * 열릴 때의 초점으로 짐작하지 않는 이유: Safari 는 마우스로 누른 단추에 초점을 주지 않고, 닫히는 도중 다시 열면 열림 초점 이벤트가 오지 않는다.
   */
  openerRef: RefObject<HTMLElement | null>
}

interface InboxContextValue extends InboxActions {
  /** Popover 오픈 상태(InboxPanel 의 Popover open 에 바인딩). */
  open: boolean
}

const InboxContext = createContext<InboxContextValue | null>(null)
const InboxActionsContext = createContext<InboxActions | null>(null)

/** 인박스 오픈 상태 provider. AppLayout 이 AppRail·본문을 함께 감싼다. */
export function InboxProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const openerRef = useRef<HTMLElement | null>(null)

  // setState·ref 는 참조가 고정이라 의존성이 비어도 안전하다 — open 이 바뀌어도 같은 객체.
  const actions = useMemo<InboxActions>(
    () => ({
      setOpen: (next) => {
        // 닫을 때는 두어야 닫힘 초점 처리(InboxPanel)가 읽는다.
        if (next) openerRef.current = null
        setOpen(next)
      },
      openInbox: (opener) => {
        openerRef.current = opener ?? null
        setOpen(true)
      },
      openerRef,
    }),
    [],
  )
  const value = useMemo(() => ({ open, ...actions }), [open, actions])

  return (
    <InboxActionsContext.Provider value={actions}>
      <InboxContext.Provider value={value}>{children}</InboxContext.Provider>
    </InboxActionsContext.Provider>
  )
}

/** 인박스 패널 컨트롤 훅(open 포함 — 열림 상태가 바뀌면 다시 그려진다). */
// eslint-disable-next-line react-refresh/only-export-components
export function useInboxPanel() {
  const ctx = useContext(InboxContext)
  if (!ctx) throw new Error('useInboxPanel must be used within InboxProvider')
  return ctx
}

/** 동작만 쓰는 훅(열림이 바뀌어도 다시 그려지지 않는다). */
// eslint-disable-next-line react-refresh/only-export-components
export function useInboxActions() {
  const ctx = useContext(InboxActionsContext)
  if (!ctx) throw new Error('useInboxActions must be used within InboxProvider')
  return ctx
}
