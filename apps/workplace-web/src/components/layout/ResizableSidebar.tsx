// 왼쪽 목록(앱 2차 사이드바, 프로젝트 화면의 에픽 패널 — WP-1343)을 감싸 오른쪽 경계선을 끌어 폭을 바꾸게 하는 틀(WP-878). 데스크톱 전용.
// 사이드바 컴포넌트는 손대지 않고 래퍼 CSS 로 <aside> 의 고정 폭(w-56)을 틀 폭에 맞춘다(sidebarListClass 와 같은 방식).
import { ChevronsLeft, ChevronsRight } from 'lucide-react'
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react'

import { resizeHandleClass, useResizeHandle } from '@/hooks/useResizeHandle'
import { clampWidth } from '@/lib/clampWidth'
import { isMacLike } from '@/lib/platform'
import { cn } from '@/lib/utils'

import {
  readSidebarCollapsed,
  readSidebarWidth,
  SIDEBAR_COLLAPSED_WIDTH,
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  sidebarMaxFor,
  writeSidebarCollapsed,
  writeSidebarWidth,
} from './sidebarWidth'

/**
 * widthKey 별로 폭을 기억한다(앱마다 따로). 끌기·키보드·두 번 누르기는 공용 손잡이 훅(hooks/useResizeHandle)이 맡고,
 * 여기선 폭 상태와 앱별 저장만 다룬다.
 * testIdPrefix·label 은 한 화면에 틀이 둘 이상 겹칠 때(앱 목록 + 프로젝트 에픽 패널, WP-1343) testid·접근성 이름을 구분하려는 선택 값 —
 * 기본값이 기존 출력(sidebar-frame / sidebar-resize-handle / '목록 폭 조절')이라 기존 호출부는 그대로다.
 * 접기(WP-2270): 단추 또는 Ctrl/Cmd+\ 로 12px 띠만 남기고, 접힘은 widthKey 별로 기억한다(저장 폭은 그대로라 펼치면 이전 폭).
 * 접힌 동안에도 자식은 DOM 에 남기고 CSS 로만 숨겨 안쪽 상태(스크롤·입력)를 잃지 않는다. 한 화면에 틀이 둘 이상이면 shortcut={false} 로 단축키 중복을 피한다.
 * 좁은 영역에선 CSS 상한(틀의 부모 폭의 40% — 앱 목록은 앱 영역, 에픽 패널은 태스크 section)이 저장 폭보다 먼저 걸려 본문 자리를 남긴다 — 저장값은 그대로 두고 표시만 줄이며,
 * 새로 끌거나 키보드로 바꾼 폭은 그 상한 안에서만 저장한다.
 */
export function ResizableSidebar({
  widthKey,
  children,
  testIdPrefix = 'sidebar',
  label = '목록 폭 조절',
  shortcut = true,
  collapsible = true,
  hidden = false,
  defaultWidth = SIDEBAR_DEFAULT_WIDTH,
}: {
  widthKey: string
  children: ReactNode
  testIdPrefix?: string
  label?: string
  /** Ctrl/Cmd+\\ 접기 단축키를 이 틀이 받을지 — 기본 true. 한 화면에 틀이 둘이면 한쪽만 받게 다른 쪽은 false. */
  shortcut?: boolean
  /** 접기를 지원할지 — 기본 true. false 면 접기 단추·단축키·접힘 상태가 없다(손잡이·폭은 그대로). 이미 자체 열기/닫기가 있는 패널용. */
  collapsible?: boolean
  /** 틀 전체를 CSS 로 숨긴다(언마운트 없음 — 안쪽 상태 유지, 메일 크게 보기 WP-2277). 래퍼를 끼우면 틀의 parentElement 기준 상한 계산이 어긋나 틀 자체에 건다. */
  hidden?: boolean
  /** 저장된 폭이 없을 때의 기본 폭(WP-3142) — 캘린더 미니 달력 칸이 32px 이상이 되도록 240 을 넘긴다. 생략하면 SIDEBAR_DEFAULT_WIDTH(다른 앱은 그대로). */
  defaultWidth?: number
}) {
  const [width, setWidth] = useState(() => readSidebarWidth(widthKey, defaultWidth))
  const [collapsed, setCollapsed] = useState(() => collapsible && readSidebarCollapsed(widthKey))
  const frameRef = useRef<HTMLDivElement>(null)
  // 접기·펼치기 단추 — 접힘 여부와 무관하게 같은 DOM 요소를 유지해(아래 단추 하나) 키보드 포커스가 사라지지 않게 한다.
  const toggleButtonRef = useRef<HTMLButtonElement>(null)

  // 접힘 토글. 접을 때 포커스가 틀 안(사이드바 안 입력 등)에 있으면 곧 숨겨져 포커스를 잃으므로 단추로 옮겨 둔다(M3).
  // 앱별 저장은 사용자가 바꾼 이 순간에만 쓴다(폭 저장과 같은 방식 — 마운트만으로 저장소를 건드리지 않는다). 펼침이면 키 삭제.
  const toggleCollapsed = useCallback(() => {
    if (!collapsed && frameRef.current?.contains(document.activeElement)) toggleButtonRef.current?.focus()
    setCollapsed(!collapsed)
    writeSidebarCollapsed(widthKey, !collapsed)
  }, [collapsed, widthKey])

  // Ctrl/Cmd+\ 단축키 — 입력창 포커스 중에도 동작(수정키가 있어 글자 입력과 겹치지 않는다).
  // e.repeat(키를 누르고 있는 자동 반복)은 무시해 접힘이 깜빡이지 않게 한다. 키는 e.key 기본, 배열에 따라 key 가 달라지는 경우를 위해 e.code 도 허용.
  useEffect(() => {
    // hidden(보이지 않는 틀)일 때는 달지 않는다 — 안 보이는 접기를 바꿔 저장하지 않게.
    if (!shortcut || !collapsible || hidden) return
    const onKeyDown = (e: KeyboardEvent) => {
      // 다른 곳에서 이미 처리한 키, 또는 모달이 열린 동안(뒤 패널이 접혀 저장되는 것)은 건너뛴다.
      if (e.defaultPrevented || document.querySelector('[role=dialog][aria-modal=true], [role=alertdialog][aria-modal=true]')) return
      // AltGr 로 \ 를 치는 배열(독일·프랑스 Windows 등)은 ctrlKey+altKey 로 와 문자 입력이다 — altKey 면 건너뛴다(lib/platform.ts isAiToggleKey 와 같은 방침).
      // e.code 는 e.key 가 글자가 아닐 때만 대체로 본다(키 배열이 달라 key 가 \ 가 아닌 경우).
      if (e.altKey) return
      const isBackslash = e.key === '\\' || (e.code === 'Backslash' && !/^\p{L}$/u.test(e.key))
      if (isBackslash && (e.ctrlKey || e.metaKey)) {
        e.preventDefault()
        if (!e.repeat) toggleCollapsed()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [shortcut, collapsible, hidden, toggleCollapsed])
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
  }, [])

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

  return (
    <div
      ref={frameRef}
      data-testid={`${testIdPrefix}-frame`}
      style={{
        width: collapsible && collapsed ? SIDEBAR_COLLAPSED_WIDTH : width,
      }}
      // [&>aside]: 사이드바 루트 <aside> 의 w-56 을 틀 폭으로 덮는다(자식 선택자라 .w-56 보다 우선).
      // 단추 위치 top-15(원형 top-16): 앱 상단 헤더(h-14, z-[45], 전체 폭)가 y 0~56 을 덮어 그보다 위의 단추는 클릭이 가로채인다 — 헤더 아래에 둔다.
      // 틀에는 z-index 를 두지 않는다 — stacking context 를 만들면 본문의 오버레이가 사이드바 아래로 가려진다. 대신 접기 단추에만 z-10(WP-2270).
      // 접힌 12px 띠는 aside 가 숨겨져 페이지와 구별되지 않으므로 border-r·bg-sidebar/40(다른 사이드바와 같은 토큰)을 준다(WP-2270).
      // max-w-[40%]: 틀의 부모(부모 flex 줄 — 앱 목록은 앱 영역, 에픽 패널은 태스크 section)의 40% — SIDEBAR_MAX_RATIO 와 같은 값.
      className={cn('relative flex max-w-[40%] shrink-0 [&>aside]:w-full [&>aside]:min-w-0', collapsible && collapsed && 'border-r bg-sidebar/40 [&>aside]:hidden', hidden && 'hidden')}
    >
      {children}
      {/* 경계선 손잡이 — 경계선(border-r) 위에 걸쳐 좌우로 잡기 쉽게 둔다(AI 사이드 패널 손잡이와 같은 훅·모양). */}
      {/* aria-valuemax·valuenow 는 훅 기본값(고정 최대·저장 폭) 대신 이 화면의 상한·보이는 폭으로 덮는다(WP-897). */}
      {/* 손잡이는 펼친 때만 — 접힌 띠는 끌지 않는다. */}
      {!(collapsible && collapsed) && (
        <div
          data-testid={`${testIdPrefix}-resize-handle`}
          {...handleProps}
          aria-valuemax={Math.max(SIDEBAR_MIN_WIDTH, limit)}
          aria-valuenow={clampWidth(width, SIDEBAR_MIN_WIDTH, limit)}
          className={`${resizeHandleClass} -right-0.5`}
        />
      )}
      {/* 접기/펼치기 단추 하나 — 상태에 따라 아이콘·이름·위치만 바꿔 같은 요소를 유지한다(포커스 보존). */}
      {/* 펼침: 오른쪽 경계에 걸친 24px 원형(WCAG 2.2 SC 2.5.8, WP-2766). 접힘: 12px 띠 가운데(absolute 라 레이아웃을 밀지 않는다).
          WP-3144 <button> 자체를 32×32(size-8) 투명 히트 영역으로 두고 내부 <span>으로 24×24(size-6) 원형을 그려 getBoundingClientRect() 기준 32×32를 확보한다.
          펼침은 top-15 -right-3.5 justify-start 로 두어 안쪽 24×24 원형이 기존(-right-1.5, top-16)과 일치하고 추가 8px 투명 영역은 바깥(본문) 쪽으로만 배치해 사이드바 첫 줄(계정 고르기 ▾·스레드 배지)을 덮지 않는다.
          접힘은 left-1/2 -translate-x-1/2 justify-center 로 32×32 단추 중앙에 24×24 원형을 배치한다. */}
      {collapsible && (
        <button
          ref={toggleButtonRef}
          type="button"
          data-testid={`${testIdPrefix}-${collapsed ? 'expand' : 'collapse'}`}
          aria-expanded={!collapsed}
          aria-label={collapsed ? '보조 패널 펼치기' : '보조 패널 접기'}
          title={`${collapsed ? '보조 패널 펼치기' : '보조 패널 접기'} (${isMacLike() ? '⌘' : 'Ctrl'}+\\)`}
          onClick={toggleCollapsed}
          className={cn(
            'group absolute top-15 z-10 flex size-8 items-center rounded-full focus-visible:outline-none',
            collapsed ? 'left-1/2 -translate-x-1/2 justify-center' : '-right-3.5 justify-start',
          )}
        >
          <span className="flex size-6 shrink-0 items-center justify-center rounded-full border bg-background text-muted-foreground shadow-sm group-hover:text-foreground group-focus-visible:ring-2 group-focus-visible:ring-ring">
            {collapsed ? <ChevronsRight className="size-3" aria-hidden /> : <ChevronsLeft className="size-3" aria-hidden />}
          </span>
        </button>
      )}
    </div>
  )
}
