// 모듈 레이아웃 목록↔상세 전환(WP-124).
// 데스크톱: "사이드바 + Outlet" 가로 배치. 사이드바는 폭 조절 틀(ResizableSidebar, WP-878)로 감싼다.
// 모바일(list-detail): 모듈 루트면 사이드바를 전체폭 목록(탭 첫 화면)으로, 그 외 경로면 뒤로가기 바 + Outlet 만.
// 사이드바 컴포넌트는 손대지 않고 래퍼 CSS 로 폭(w-56→전체)·테두리·자체 제목 헤더를 정리한다
// (8개 사이드바 모두 <aside> 첫 자식이 sidebarTitleClass 제목 헤더라는 구조 규약에 기대어 숨김).
import { type ReactNode, Suspense, useCallback, useMemo, useRef, useState } from 'react'
import { Outlet, useLocation } from 'react-router-dom'

import { NodeSlot, PageHost } from '@/components/layout/NodeSlot'
import { PageLoader } from '@/components/layout/PageLoader'
import { ResizableSidebar } from '@/components/layout/ResizableSidebar'
import { SidebarOpenerFallback } from '@/components/layout/sidebar/SidebarOpenerFallback'
import { SidebarProvider } from '@/components/layout/sidebar/SidebarProvider'
import { useNodeBridge } from '@/components/layout/useNodeBridge'
import { useIsMobile } from '@/hooks/useIsMobile'
import { isTabRoot, norm } from '@/lib/mobile/routes'
import { cn } from '@/lib/utils'

import { MobileBackBar } from './MobileBackBar'
import { MobileDetailCtx } from './MobileDetailContext'
import { MobileListHeader } from './MobileListHeader'
import { MobilePageHeadingContext } from './MobilePageHeadingContext'
import { mobileSidebarListClass } from './sidebarListClass'
import { useListScrollRestore } from './useListScrollRestore'

export function ResponsiveModuleLayout({
  sidebar,
  widthKey,
  rootPath,
  title,
  scroll = 'auto',
  listClassName,
  listContext,
}: {
  sidebar: ReactNode
  /** 데스크톱 목록 폭·숨김을 기억하는 앱 이름(localStorage sidebar-width:<widthKey>, WP-878·3398). */
  widthKey: string
  rootPath: string
  /** 앱 이름 — 모바일 제목과 데스크톱 메뉴 버튼 이름(「작업 메뉴 접기」)에 쓴다. */
  title: string
  /** 데스크톱 Outlet 래퍼 overflow — 모듈별 기존 값 보존(auto=overflow-y-auto, none=없음). */
  scroll?: 'auto' | 'none'
  /** 모바일 목록 모드 래퍼에 덧붙일 모듈 전용 클래스(설정 행 › 셰브런 등). 데스크톱엔 쓰이지 않는다. */
  listClassName?: string
  /**
   * WP-191: 모바일 목록 모드에서만 마운트할 화면 컨텍스트 등록기 요소(데스크톱은 같은 사이드바 옆 페이지가 각자 등록).
   * 데이터 훅을 등록기 안에 두어, 데스크톱·모바일 상세에선 쿼리 구독 자체가 일어나지 않게 한다.
   */
  listContext?: ReactNode
}) {
  const isMobile = useIsMobile()
  const { pathname } = useLocation()
  const outletClass = cn('min-h-0 min-w-0 flex-1', scroll === 'auto' && 'overflow-y-auto')
  // 상세 분기: 페이지 헤더 등록 수 — 1 이상이면 페이지 헤더가 ‹·✦ 를 품으므로 뒤로가기 바를 그리지 않는다(헤더는 하나, U1-1).
  // 훅 규칙상 분기 전에 선언한다(데스크톱·목록 분기에선 쓰이지 않음).
  const [headerCount, setHeaderCount] = useState(0)
  const register = useCallback(() => {
    setHeaderCount((n) => n + 1)
    return () => setHeaderCount((n) => n - 1)
  }, [])
  // 본문(오류든 정상 화면이든)이 화면 제목 h1 을 맡는 동안만 모바일 모듈명의 h1 의미를 내려 중복 제목을 막는다.
  const [pageHeadingCount, setPageHeadingCount] = useState(0)
  const registerPageHeading = useCallback(() => {
    setPageHeadingCount((n) => n + 1)
    return () => setPageHeadingCount((n) => n - 1)
  }, [])
  const pageHeadingCtx = useMemo(() => ({ hasPageHeading: pageHeadingCount > 0, register: registerPageHeading }), [pageHeadingCount, registerPageHeading])
  const detailCtx = useMemo(() => ({ title, register }), [title, register])
  // 목록 분기 여부 — 목록 = 모듈 루트 또는 경로 표가 탭 루트로 정한 하위 목록(노트 공간 /wiki/spaces/:id 처럼 2단 목록, WP-178).
  const isList = isMobile && (norm(pathname) === rootPath || isTabRoot(pathname))
  // WP-1463: 상세로 가면 목록 DOM 이 언마운트돼 돌아오면 맨 위였다 — 목록 래퍼에서 스크롤을 기록해 다시 마운트될 때 복원한다.
  // 훅 규칙상 분기 전에 선언하고, 목록 분기가 아닐 때(데스크톱·상세)는 키를 null 로 넘겨 리스너를 걸지 않는다.
  const listRef = useRef<HTMLDivElement>(null)
  useListScrollRestore(listRef, isList ? norm(pathname) : null)

  // WP-1468: 본문은 분기 뒤에 PageHost 로 한 번 렌더하고 분기마다 NodeSlot 에 붙인다(NodeSlot.tsx) — lg 경계를 넘어도 다시 마운트되지 않는다.
  // 모바일 목록엔 본문이 없어 PageHost 를 내린다. 공급자도 분기 바깥에 둬야 PageHost 위치가 같다(값 null = 공급자 없음).
  const pageBridge = useNodeBridge()

  let branch: ReactNode
  if (!isMobile) {
    branch = (
      <div className="flex h-full min-h-0 flex-1">
        {/* 데스크톱만 경계선을 끌어 목록 폭 조절 — 모바일 목록 래퍼는 [&>aside] 직계 선택자에 기대므로 감싸지 않는다. */}
        <ResizableSidebar widthKey={widthKey}>{sidebar}</ResizableSidebar>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <SidebarOpenerFallback />
          <div className={outletClass}>
            <NodeSlot bridge={pageBridge} />
          </div>
        </div>
      </div>
    )
  } else if (isList) {
    branch = (
      <div className="flex h-full min-h-0 flex-1 flex-col">
        {/* 탭 루트(/chat 등)는 탭바가 보이므로 큰 제목 헤더. 탭 루트가 아닌 모듈 목록(/settings — 앱 목록에서 진입)은
            탭바가 숨으므로 막다른 길이 되지 않게 뒤로가기 바(→ /apps, ✦ 포함)를 대신 둔다. */}
        {isTabRoot(rootPath) ? <MobileListHeader title={title} /> : <MobileBackBar title={title} />}
        {listContext}
        <div ref={listRef} data-testid="mobile-module-list" className={cn(mobileSidebarListClass, listClassName)}>{sidebar}</div>
      </div>
    )
  } else {
    branch = (
      <div className="flex h-full min-h-0 flex-1 flex-col">
        {headerCount === 0 && <MobileBackBar title={title} />}
        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto">
          <NodeSlot bridge={pageBridge} />
        </div>
      </div>
    )
  }

  return (
    // 메뉴(branch)와 본문(PageHost)을 함께 감싼다 — 본문의 React 부모는 분기가 아니라 PageHost 라, 안쪽에 두면 여는 버튼에 문맥이 닿지 않는다.
    <SidebarProvider widthKey={widthKey} appName={title}>
      <MobilePageHeadingContext.Provider value={isMobile ? pageHeadingCtx : null}>
        <MobileDetailCtx.Provider value={isMobile && !isList ? detailCtx : null}>
          {branch}
          {!isList && (
            // WP-2021: 본문 청크(lazy)만 이 경계에서 기다린다. 경계가 없으면 청크가 걸린 동안 위의 모듈 사이드바까지 커밋되지 못해
            // 사이드바의 조회(projects·pinned-views 등)가 본문 청크 뒤로 밀린다. 청크 로드 실패는 바깥 PageErrorBoundary 가 잡는다.
            <PageHost bridge={pageBridge}>
              <Suspense fallback={<PageLoader />}>
                <Outlet />
              </Suspense>
            </PageHost>
          )}
        </MobileDetailCtx.Provider>
      </MobilePageHeadingContext.Provider>
    </SidebarProvider>
  )
}
