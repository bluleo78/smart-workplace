import { useCallback, useMemo, useState } from 'react'
import { Outlet, useLocation } from 'react-router-dom'

import { MobileBackBar } from '@/components/mobile/MobileBackBar'
import { MobileDetailCtx } from '@/components/mobile/MobileDetailContext'
import { MobilePageHeadingContext } from '@/components/mobile/MobilePageHeadingContext'
import { MobileSidebarSheet } from '@/components/mobile/MobileSidebarSheet'
import { useIsMobile } from '@/hooks/useIsMobile'
import { isTabRoot } from '@/lib/mobile/routes'

import { ApprovalSidebar } from './ApprovalSidebar'

/**
 * 결재 모듈 레이아웃(WP-3194) — 좌측 결재 사이드바(모바일은 ☰ 바텀시트) + Outlet. 게시판 앱과 같은 틀.
 * 문서는 별도 주소라 모바일에서 탭바가 없다 — 페이지 머리말이 ‹ 를 품는 상세 헤더가 되게 문맥을 준다
 * (ResponsiveModuleLayout 의 상세 분기와 같은 규칙, 머리말이 없는 화면은 뒤로가기 바를 직접 둔다).
 */
export function ApprovalModuleLayout() {
  const isMobile = useIsMobile()
  const { pathname } = useLocation()
  const pushed = isMobile && !isTabRoot(pathname)
  const [headerCount, setHeaderCount] = useState(0)
  const register = useCallback(() => {
    setHeaderCount((n) => n + 1)
    return () => setHeaderCount((n) => n - 1)
  }, [])
  // 본문이 화면 제목 h1 을 가지면 상세 바 제목은 span 이 된다.
  const [headingCount, setHeadingCount] = useState(0)
  const registerHeading = useCallback(() => {
    setHeadingCount((n) => n + 1)
    return () => setHeadingCount((n) => n - 1)
  }, [])
  const detail = useMemo(() => ({ title: '결재', register }), [register])
  const heading = useMemo(() => ({ hasPageHeading: headingCount > 0, register: registerHeading }), [headingCount, registerHeading])

  return (
    <div className="flex h-full min-h-0 flex-1">
      <MobileSidebarSheet title="결재" sidebar={<ApprovalSidebar />} widthKey="approval">
        <MobilePageHeadingContext.Provider value={pushed ? heading : null}>
          <MobileDetailCtx.Provider value={pushed ? detail : null}>
            <div className="flex min-h-0 min-w-0 flex-1 flex-col">
              {pushed && headerCount === 0 && <MobileBackBar title="결재" />}
              <div className="min-h-0 flex-1 overflow-y-auto">
                <Outlet />
              </div>
            </div>
          </MobileDetailCtx.Provider>
        </MobilePageHeadingContext.Provider>
      </MobileSidebarSheet>
    </div>
  )
}
