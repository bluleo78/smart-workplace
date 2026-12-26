// 숨긴 앱 메뉴를 여는 버튼(WP-3398). Page.Header 가 제목 앞에 그리고, 헤더가 없는 화면은 SidebarOpenerFallback 이 대신 그린다.
import { PanelLeftOpen } from 'lucide-react'
import { type ReactNode, useContext, useLayoutEffect, useRef } from 'react'

import { SidebarButton } from './SidebarButton'
import { SidebarContext, type SidebarState, useSidebarOpenerShown } from './sidebarContext'

/** 여는 버튼 본체 — 떠 있는 동안 자신을 등록한다. 잠깐 연 동안에도 메뉴 뒤에 남아 닫힐 때 초점을 받는다. */
export function OpenButton({ sidebar, fallback = false }: { sidebar: SidebarState; fallback?: boolean }) {
  const { mode, appName, attention, actions } = sidebar
  const { peek, closePeek, registerOpener } = actions
  const ref = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => (ref.current ? registerOpener(ref.current, fallback) : undefined), [registerOpener, fallback])
  const open = mode === 'peek'
  return (
    <SidebarButton
      ref={ref}
      label={`${appName} 메뉴 열기${attention ? ', 새 항목 있음' : ''}`}
      icon={PanelLeftOpen}
      data-testid="sidebar-open"
      data-sidebar-open
      aria-expanded={open}
      onClick={open ? closePeek : peek}
      className="relative"
    >
      {attention && (
        // 새 항목 점 — 버튼 오른쪽 위 모서리. 뜻은 버튼 이름이 전한다.
        <span data-testid="sidebar-open-dot" aria-hidden="true" className="absolute top-0.5 right-0.5 size-2 rounded-full bg-primary" />
      )}
    </SidebarButton>
  )
}

/** 본문 헤더의 여는 버튼 — 메뉴가 고정돼 있거나, 모바일·메일 크게 보기·SidebarOpenerScope 안이면 없다. */
export function SidebarOpenButton() {
  const sidebar = useContext(SidebarContext)
  const shown = useSidebarOpenerShown()
  return sidebar && shown ? <OpenButton sidebar={sidebar} /> : null
}

/** 한 화면에 헤더가 둘일 때 안쪽 헤더(프로젝트 노트 탭·파일 서랍)가 여는 버튼을 또 그리지 않게 문맥을 끊는다. */
export function SidebarOpenerScope({ children }: { children: ReactNode }) {
  return <SidebarContext.Provider value={null}>{children}</SidebarContext.Provider>
}
