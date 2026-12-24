// 앱 왼쪽 메뉴의 제목 줄(WP-3398) — 앱 이름과 접기·고정 버튼. <aside> 의 첫 자식으로 둔다(sidebarListClass 구조 규약).
import { PanelLeftClose, Pin } from 'lucide-react'
import { type ReactNode, useContext } from 'react'

import { sidebarTitleClass } from '../sidebar-link'
import { SidebarButton } from './SidebarButton'
import { SidebarFrameContext } from './sidebarContext'

/** 고정이면 접기, 잠깐 연 메뉴면 고정 — 아이콘·이름만 바꿔 같은 DOM 요소를 유지한다(초점 보존). 틀 밖이면 없다. */
function ToggleButton() {
  const sidebar = useContext(SidebarFrameContext)
  if (!sidebar) return null
  const { mode, appName, actions } = sidebar
  const pinned = mode === 'pinned'
  return (
    <SidebarButton
      label={`${appName} 메뉴 ${pinned ? '접기' : '고정'}`}
      icon={pinned ? PanelLeftClose : Pin}
      data-testid={pinned ? 'sidebar-collapse' : 'sidebar-pin'}
      data-sidebar-toggle
      onClick={(e) => {
        // Safari 는 누른 버튼에 초점을 주지 않는다 — 접은 뒤 초점이 여는 버튼으로 이어지게 먼저 둔다.
        e.currentTarget.focus({ preventScroll: true })
        if (pinned) actions.collapse()
        else actions.pin()
      }}
      // 줄의 오른쪽 끝(px-4 안에서 -mr-2 로 당김).
      className="-mr-2 ml-auto"
    />
  )
}

/** icon·children(앱 이름) 뒤에 버튼을 둔다. 틀 밖(모바일 목록·시트)에서는 버튼 없이 제목만 그린다. */
export function SidebarTitle({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <div className={sidebarTitleClass}>
      {icon}
      {children}
      <ToggleButton />
    </div>
  )
}
