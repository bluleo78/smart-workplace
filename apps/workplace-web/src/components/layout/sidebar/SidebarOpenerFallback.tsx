// 여는 버튼의 안전망(WP-3398) — 화면마다 헤더를 빠뜨려도 숨긴 메뉴를 열 수 있게 한다.
// SidebarOpenButton 과 파일을 나눈 까닭: Page 가 그 파일을 쓰고 여기서는 Page 의 여백을 쓰므로 한 파일이면 순환 참조가 된다.
import { useContext } from 'react'

import { pageGutterClass } from '@/components/layout/Page'
import { cn } from '@/lib/utils'

import { SidebarContext } from './sidebarContext'
import { OpenButton } from './SidebarOpenButton'

/** 본문이 여는 버튼을 하나도 그리지 않을 때(불러오는 중·오류·없음 화면) 레이아웃이 본문 위에 그리는 줄 — Page.Header 와 높이·여백이 같다. */
export function SidebarOpenerFallback() {
  const sidebar = useContext(SidebarContext)
  if (!sidebar || sidebar.mode === 'pinned' || sidebar.hasOpener) return null
  return (
    <div data-testid="sidebar-open-fallback" className={cn('flex h-14 shrink-0 items-center border-b bg-background', pageGutterClass)}>
      <OpenButton sidebar={sidebar} fallback />
    </div>
  )
}
