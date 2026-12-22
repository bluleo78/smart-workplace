// 알림 인박스 패널 오픈 컨텍스트 — AppRail 의 InboxPanel(Popover)을 앱 어디서든 열 수 있게 한다.
// 합성 레이어(홈 대시보드)의 '멘션' 셀처럼 패널과 형제 위치인 컴포넌트에서 패널을 트리거하기 위함.
//
// WP-3221: 컨텍스트를 「동작(setOpen·openInbox, 참조 고정)」과 「상태(open)」 둘로 나눴다.
// 값 하나에 open 이 들어 있으면 openInbox 만 쓰는 홈 대시보드 컴포넌트까지 패널을 열고 닫을 때마다
// 다시 그려져 토글 클릭 INP 가 Poor 였다. 동작만 쓰는 곳은 useInboxActions 를 쓴다.

import type { ReactNode } from 'react'
import { createContext, useContext, useMemo, useState } from 'react'

/** 열림 여부와 무관하게 늘 같은 참조인 동작 모음. */
interface InboxActions {
  /** Popover onOpenChange 핸들러(직접 트리거/외부 닫기 모두 처리). */
  setOpen: (open: boolean) => void
  /** 인박스 패널 열기(외부 트리거용 편의 함수). */
  openInbox: () => void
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

  // setState 는 참조가 고정이라 의존성이 비어도 안전하다 — open 이 바뀌어도 같은 객체.
  const actions = useMemo<InboxActions>(
    () => ({ setOpen, openInbox: () => setOpen(true) }),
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
