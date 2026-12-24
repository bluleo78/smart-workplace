// 왼쪽 목록(앱 2차 사이드바, 프로젝트 화면의 에픽 패널 — WP-1343)을 감싸 오른쪽 경계선을 끌어 폭을 바꾸게 하는 틀(WP-878). 데스크톱 전용.
// 사이드바 컴포넌트는 손대지 않고 래퍼 CSS 로 <aside> 의 고정 폭(w-56)을 틀 폭에 맞춘다(sidebarListClass 와 같은 방식).
import { type CSSProperties, type ReactNode, useContext, useEffect, useRef, useState } from 'react'

import { resizeHandleClass, useResizeHandle } from '@/hooks/useResizeHandle'
import { clampWidth } from '@/lib/clampWidth'
import { cn } from '@/lib/utils'

import { isMenuDismissTarget, menuEvents, SidebarActionsContext, SidebarContext, SidebarFrameContext } from './sidebar/sidebarContext'
import {
  readSidebarWidth,
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  sidebarMaxFor,
  writeSidebarWidth,
} from './sidebarWidth'

/**
 * widthKey 별로 폭을 기억한다(앱마다 따로). 끌기·키보드·두 번 누르기는 공용 손잡이 훅(hooks/useResizeHandle)이 맡고,
 * 여기선 폭 상태와 앱별 저장만 다룬다.
 * testIdPrefix·label 은 한 화면에 틀이 둘 이상 겹칠 때(앱 목록 + 프로젝트 에픽 패널, WP-1343) testid·접근성 이름을 구분하려는 선택 값 —
 * 기본값이 기존 출력(sidebar-frame / sidebar-resize-handle / '목록 폭 조절')이라 기존 호출부는 그대로다.
 * 숨기기(WP-3398): 상태는 바깥 SidebarProvider 가 갖고 여기선 같은 메뉴 DOM 을 CSS 로만 숨기거나 겹친다(안쪽 스크롤·입력을 잃지 않는다).
 * 숨기면 틀 폭 0·<aside> 는 display:none, 잠깐 열면 틀 폭은 0 그대로 두고 <aside> 를 본문 위에 겹쳐 본문 폭·위치가 바뀌지 않는다.
 * 좁은 영역에선 CSS 상한(틀의 부모 폭의 40% — 앱 목록은 앱 영역, 에픽 패널은 태스크 section)이 저장 폭보다 먼저 걸려 본문 자리를 남긴다 — 저장값은 그대로 두고 표시만 줄이며,
 * 새로 끌거나 키보드로 바꾼 폭은 그 상한 안에서만 저장한다.
 */
export function ResizableSidebar({
  widthKey,
  children,
  testIdPrefix = 'sidebar',
  label = '목록 폭 조절',
  collapsible = true,
  hidden = false,
  defaultWidth = SIDEBAR_DEFAULT_WIDTH,
}: {
  widthKey: string
  children: ReactNode
  testIdPrefix?: string
  label?: string
  /** 숨기기를 지원할지 — 기본 true. false 면 바깥 앱 메뉴의 상태를 따르지 않는다(손잡이·폭은 그대로). 이미 자체 열기/닫기가 있는 패널용. */
  collapsible?: boolean
  /** 틀 전체를 CSS 로 숨긴다(언마운트 없음 — 안쪽 상태 유지, 메일 크게 보기 WP-2277). 래퍼를 끼우면 틀의 parentElement 기준 상한 계산이 어긋나 틀 자체에 건다. */
  hidden?: boolean
  /** 저장된 폭이 없을 때의 기본 폭(WP-3142) — 캘린더 미니 달력 칸이 32px 이상이 되도록 240 을 넘긴다. 생략하면 SIDEBAR_DEFAULT_WIDTH(다른 앱은 그대로). */
  defaultWidth?: number
}) {
  const [width, setWidth] = useState(() => readSidebarWidth(widthKey, defaultWidth))
  const appSidebar = useContext(SidebarContext)
  // 공급자 밖이거나 collapsible=false(작업 앱 본문 안의 에픽 패널)면 늘 고정이다.
  const sidebar = collapsible ? appSidebar : null
  const mode = sidebar?.mode ?? 'pinned'
  const ownFrameRef = useRef<HTMLDivElement>(null)
  const frameRef = sidebar?.actions.frameRef ?? ownFrameRef
  // 지금 화면의 상한(틀의 부모 폭 기준 — 앱 목록은 앱 영역, 에픽 패널은 태스크 section). 끌기·키보드는 틀의 보이는 폭에서 시작해 이 상한 안에서 바꾼다.
  const maxNow = () => {
    const container = frameRef.current?.parentElement?.clientWidth
    return container ? sidebarMaxFor(container) : SIDEBAR_MAX_WIDTH
  }

  // 그 화면의 상한을 상태로도 따라간다 — 손잡이의 aria-valuemax·aria-valuenow 가 저장값(480 등)이 아니라
  // 보이는 폭·닿을 수 있는 최대를 알리게(WP-897). 틀의 부모 폭이 바뀔 때(창 크기·AI 패널 열고 닫기)마다 다시 잰다.
  const [limit, setLimit] = useState(SIDEBAR_MAX_WIDTH)
  useEffect(() => {
    const container = frameRef.current?.parentElement
    if (!container) return
    // 첫 알림과 이후 크기 변경의 측정값(contentRect)을 재사용해 동기 레이아웃 조회(clientWidth)를 피한다(WP-2793·WP-2794).
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setLimit(sidebarMaxFor(entry.contentRect.width))
    })
    observer.observe(container)
    return () => observer.disconnect()
  }, [frameRef])

  const handleProps = useResizeHandle({
    edge: 'right',
    width,
    min: SIDEBAR_MIN_WIDTH,
    max: SIDEBAR_MAX_WIDTH,
    cap: maxNow,
    defaultWidth,
    onPreview: setWidth,
    // 확정 폭 저장 — writeSidebarWidth 는 기본 폭이면 키를 지운다.
    onCommit: (next) => {
      setWidth(next)
      writeSidebarWidth(widthKey, next, defaultWidth)
    },
    label,
  })

  // 이 화면에서 실제로 보이는 폭 — 저장 폭을 화면 상한으로 줄인 값.
  const visibleWidth = clampWidth(width, SIDEBAR_MIN_WIDTH, limit)

  return (
    <div
      ref={frameRef}
      data-testid={`${testIdPrefix}-frame`}
      data-mode={mode}
      // 숨은 메뉴 안으로 돌아올 초점(⋯ 에서 연 대화상자가 닫힐 때)은 여는 버튼이 받는다(useDialogFocusRestore).
      data-focus-fallback={mode === 'hidden' ? '[data-sidebar-open]' : undefined}
      // 잠깐 열 때 초점을 받는다(SidebarProvider) — 화면 낭독기가 어디로 왔는지 읽도록 그동안 이름을 준다.
      tabIndex={sidebar ? -1 : undefined}
      role={mode === 'peek' ? 'group' : undefined}
      aria-label={mode === 'peek' ? `${sidebar?.appName} 메뉴` : undefined}
      style={mode === 'pinned' ? { width } : ({ width: 0, '--sidebar-peek-width': `${visibleWidth}px` } as CSSProperties)}
      // 안쪽의 누르기와 초점 이동을 적는다 — React 트리 기준이라 메뉴가 연 포털(⋯ 메뉴·대화상자)도 든다.
      onPointerDownCapture={sidebar ? (e) => menuEvents.add(e.nativeEvent) : undefined}
      onFocusCapture={sidebar ? (e) => menuEvents.add(e.nativeEvent) : undefined}
      onClick={
        mode === 'peek'
          ? (e) => {
              // 새 탭으로 여는 클릭은 보던 화면이 그대로라 메뉴도 둔다. 버튼의 onClick 이 먼저 돌고 여기로 올라온다.
              if (e.ctrlKey || e.metaKey || e.shiftKey) return
              if (isMenuDismissTarget(e.target)) sidebar?.actions.closePeek()
            }
          : undefined
      }
      // [&>aside]: 사이드바 루트 <aside> 의 w-56 을 틀 폭으로 덮는다(자식 선택자라 .w-56 보다 우선).
      // 고정일 때 틀에는 z-index 를 두지 않는다 — stacking context 를 만들면 본문의 오버레이가 사이드바 아래로 가려진다.
      // 잠깐 열면 z-46 — 페이지 헤더(45)보다 위, 대화상자·팝오버(50)보다 아래. 메뉴 배경(bg-sidebar/40)은 본문이 비치므로 불투명으로 덮는다.
      // 초점 표시는 틀(폭 0) 대신 보이는 <aside> 에 그린다.
      // max-w-[40%]: 틀의 부모(부모 flex 줄 — 앱 목록은 앱 영역, 에픽 패널은 태스크 section)의 40% — SIDEBAR_MAX_RATIO 와 같은 값.
      className={cn(
        'relative flex max-w-[40%] shrink-0 outline-none [&>aside]:w-full [&>aside]:min-w-0',
        mode === 'hidden' && '[&>aside]:hidden',
        mode === 'peek' &&
          'z-[46] [&>aside]:absolute [&>aside]:inset-y-0 [&>aside]:left-0 [&>aside]:w-(--sidebar-peek-width) [&>aside]:bg-sidebar [&>aside]:shadow-lg [&:focus-visible>aside]:outline-2 [&:focus-visible>aside]:-outline-offset-2 [&:focus-visible>aside]:outline-ring',
        hidden && 'hidden',
      )}
    >
      <SidebarFrameContext.Provider value={sidebar}>
        <SidebarActionsContext.Provider value={sidebar?.actions ?? null}>{children}</SidebarActionsContext.Provider>
      </SidebarFrameContext.Provider>
      {/* 경계선 손잡이 — 경계선(border-r) 위에 걸쳐 좌우로 잡기 쉽게 둔다(AI 사이드 패널 손잡이와 같은 훅·모양). 고정일 때만. */}
      {/* aria-valuemax·valuenow 는 훅 기본값(고정 최대·저장 폭) 대신 이 화면의 상한·보이는 폭으로 덮는다(WP-897). */}
      {mode === 'pinned' && (
        <div
          data-testid={`${testIdPrefix}-resize-handle`}
          {...handleProps}
          aria-valuemax={Math.max(SIDEBAR_MIN_WIDTH, limit)}
          aria-valuenow={visibleWidth}
          className={`${resizeHandleClass} -right-0.5`}
        />
      )}
    </div>
  )
}
