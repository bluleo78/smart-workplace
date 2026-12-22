// src/components/layout/AppRail.tsx
// 앱 런처 LNB — 명시적으로 모듈(앱)을 띄우는 레일. 기능 카탈로그가 아님.
// 정체성: Slack 워크스페이스 레일 / macOS 독. 상단의 브랜드 로고/마크가 확장 토글을 겸한다(#471).
// 모듈 내부의 텍스트 맥락(깊은 네비)은 각 모듈의 2차 사이드바가 책임진다.
// 데스크톱(lg) = 기본 56px 아이콘 레일(라벨은 Tooltip), 펼치면 152px(아이콘+라벨).
//   축소 시 상단 마크 클릭 → 펼치기, 확장 시 로고 클릭 → 접기(별도 접기 버튼 없음). localStorage 영속.
// 모바일 = 오버레이 드로어(브랜드 로고 + 아이콘+라벨).
// WP-3153: 작업 관리·대화·메일·드라이브는 다른 앱에서 레일로 돌아오면 그 앱에서 마지막으로 보던 곳을 연다(useAppLastLocation).
import { type LucideIcon, Menu } from 'lucide-react'
import { type MouseEvent, useEffect, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'

import { useAssistant } from '@/components/ai/AIAssistantContext'
import { CountBadge } from '@/components/CountBadge'
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { unreadLabel, useAppUnreadCounts } from '@/hooks/useAppUnreadCounts'
import { cn } from '@/lib/utils'

import { isRailItemActive, RAIL_FOCUS_RING, RAIL_MODULES, type RailItem } from './appRailModules'
import { AppRailUserMenu } from './AppRailUserMenu'
import { BrandLogo } from './BrandLogo'
import { BrandMark } from './BrandMark'
import { InboxPanel } from './InboxPanel'
import { useAppLastLocation } from './useAppLastLocation'
import { useRailExpanded } from './useRailExpanded'
import { WorkspaceSwitcher } from './WorkspaceSwitcher'

// 모듈 표(RAIL_MODULES)·활성 판별(isRailItemActive)은 도움말 브레드크럼과 함께 쓰려고 appRailModules.ts 로 옮겼다(WP-1505).
// 예정 모듈 — 현재 없음(노트 활성화로 비활성 앱 소진).
const SOON: { label: string; icon: LucideIcon }[] = []

// 단일 레일 링크. 데스크톱(lg)은 아이콘만 + 라벨 Tooltip(축소) 또는 아이콘+라벨(확장), 모바일 드로어는 아이콘+라벨.
function RailLink({
  item,
  active,
  expanded,
  count,
  onNavigate,
  onRestore,
}: {
  item: RailItem
  active: boolean
  expanded: boolean
  count: number
  onNavigate: () => void
  /** 마지막 위치 복원(WP-3153) — 기록한 곳이 있으면 기본 이동을 막고 확인 뒤 그곳으로 보낸다. */
  onRestore: (e: MouseEvent<HTMLAnchorElement>, item: RailItem, active: boolean) => void
}) {
  const Icon = item.icon
  // 배지가 있으면 접근성 이름·툴팁에 수를 담는다(99+ 로 캡된 배지의 정확한 수도 툴팁에서 보인다).
  const label = unreadLabel(item.label, item.badge, count)
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Link
          to={item.href}
          onClick={(e) => {
            // 드로어 닫기·AI 풀스크린 강등을 먼저 하고, 그다음 마지막 위치 복원 여부를 정한다(WP-3153).
            onNavigate()
            onRestore(e, item, active)
          }}
          data-testid={`rail-link-${item.href}`}
          // 데스크톱(lg)에선 라벨 span 이 lg:hidden 이라 accessible name 이 사라진다.
          // 모든 뷰포트에서 SR/음성제어용 이름을 보장하기 위해 항상 aria-label 부여(Tooltip 은 시각 보조).
          aria-label={label}
          aria-current={active ? 'page' : undefined}
          className={cn(
            // 모바일: px-3 기본. 데스크톱: pl-[10px] 고정으로 아이콘 위치 불변
            // (nav p-2=8px + pl-[10px] = 18px → 56px 레일 중앙 일치, 확장 시도 동일 좌표).
            // 색만 전환한다 — transition-all 이면 포커스 링(box-shadow)까지 200ms 에 걸쳐 번져 보인다(WP-2840).
            'flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors duration-200',
            'lg:pl-[10px] lg:pr-2',
            RAIL_FOCUS_RING,
            active
              // 막대는 공용 selection-bar 가 그리고, nav-active-indicator 가 레일 전용 변수(인셋·다크 그라데이션)만 바꾼다.
              ? 'bg-accent text-accent-foreground selection-bar nav-active-indicator'
              : 'text-muted-foreground hover:bg-accent/50 hover:text-accent-foreground',
          )}
        >
          {/* 배지는 인박스 벨과 같이 아이콘 우상단에 겹친다 — 축소·확장 어디서나 같은 자리라 라벨 전환에 흔들리지 않는다. */}
          <span className="relative flex h-5 w-5 shrink-0 items-center justify-center">
            <Icon className="h-5 w-5" />
            <CountBadge
              count={count}
              data-testid={`rail-badge-${item.href}`}
              className="absolute -right-1.5 -top-1.5"
            />
          </span>
          {/* 모바일: 항상 표시. 데스크톱: max-width+opacity 전환으로 아이콘 위치 유지하며 라벨만 확장. */}
          <span
            className={cn(
              'overflow-hidden whitespace-nowrap transition-[max-width,opacity] duration-200',
              expanded ? 'lg:max-w-[100px] lg:opacity-100' : 'lg:max-w-0 lg:opacity-0',
            )}
          >
            {item.label}
          </span>
        </Link>
      </TooltipTrigger>
      {/* 축소 상태에서만 hover 라벨 Tooltip. 확장 시엔 라벨이 직접 보인다. */}
      {!expanded && (
        <TooltipContent side="right" sideOffset={8} className="hidden lg:block">
          {label}
        </TooltipContent>
      )}
    </Tooltip>
  )
}

// 앱 런처 레일. 데스크톱은 상주 아이콘 레일, 모바일은 오버레이 드로어.
export function AppRail() {
  const location = useLocation()
  const [mobileOpen, setMobileOpen] = useState(false)
  // AI 어시스턴트 표시 모드 — 앱 전환 시 풀스크린을 side 로 강등(#454).
  const { mode, dismiss: dismissAssistant } = useAssistant()
  // 앱 레일 확장(아이콘+라벨) 토글 — localStorage 영속(#471).
  const { expanded, toggle } = useRailExpanded()
  const unread = useAppUnreadCounts()
  // 앱별 마지막 위치 기록·레일 클릭 복원(WP-3153).
  const restore = useAppLastLocation()

  // 모바일 드로어 닫기(백드롭/Escape 용) — AI 모드는 건드리지 않는다.
  const closeMobile = () => setMobileOpen(false)

  // 레일에서 앱으로 네비게이션할 때 공통 처리:
  // - 모바일 드로어 닫기
  // - AI 가 풀스크린이면 side 패널로 강등(#454) — 풀스크린이 콘텐츠를 덮어 전환된 앱이
  //   가려지므로, 새 앱 화면과 AI 가 함께 보이도록 내린다. side/closed 면 그대로 둔다.
  const onNavigate = () => {
    setMobileOpen(false)
    // 레일 Link 이동과 같은 틱이라 history.go(-1)(비동기)을 쓰면 이동이 되돌려진다 — 히스토리 없이 side 로 강등(WP-209).
    if (mode === 'fullscreen') dismissAssistant('side')
  }

  // 모바일 오버레이가 열려 있을 때 Escape 로 닫을 수 있게 한다(키보드 접근성).
  useEffect(() => {
    if (!mobileOpen) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileOpen(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [mobileOpen])

  const items = RAIL_MODULES

  return (
    <TooltipProvider>
      {/* 모바일 햄버거 */}
      <button
        type="button"
        aria-label="메뉴 열기"
        data-testid="rail-mobile-toggle"
        // 햄버거는 레일 밖 bg-background 위에 떠 있어 배경 토큰과 짝인 본문 링 토큰(ring-ring)을 쓴다(지금 값은 --sidebar-ring 과 같지만 토큰 짝을 맞춘다). 고정 위치라 스크롤 여유(scroll-my-1)는 두지 않는다 (WP-2840)
        className="fixed left-3 top-3 z-30 rounded-md border bg-background p-2 lg:hidden focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onClick={() => setMobileOpen(true)}
      >
        <Menu className="h-5 w-5" />
      </button>

      {/* 모바일 오버레이 */}
      {mobileOpen && (
        <div className="fixed inset-0 z-40 bg-black/50 lg:hidden" onClick={closeMobile} />
      )}

      <aside
        aria-label="앱 메뉴"
        data-testid="app-rail"
        // 포커스 틈 색이 레일 색(bg-sidebar)을 따르게 표면을 알린다(WP-3228 리뷰 후속, lib/focusRing).
        data-surface="sidebar"
        className={cn(
          'fixed inset-y-0 left-0 z-50 flex w-60 flex-col border-r bg-sidebar transition-[transform,width] duration-200',
          'lg:static lg:translate-x-0',
          expanded ? 'lg:w-[152px]' : 'lg:w-[56px]',
          mobileOpen ? 'translate-x-0' : '-translate-x-full',
        )}
      >
        {/* 상단 — 브랜드 로고/마크 클릭이 확장 토글을 겸한다(fire-hub식, 별도 접기 버튼 없음).
            · 데스크톱 축소: 마크 자체가 펼치기 토글 버튼(로고는 lg:hidden 으로 숨김)
            · 데스크톱 확장: 로고 클릭이 접기 토글
            · 모바일 드로어: 로고 표시(토글은 데스크톱 폭 개념이라 화면엔 영향 없음) */}
        <div
          className={cn(
            'flex h-14 shrink-0 items-center border-b px-2 lg:px-1',
            'lg:justify-center',
          )}
        >
          {/* 데스크톱 축소 전용 — 마크 = 펼치기 토글. */}
          {!expanded && (
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  onClick={toggle}
                  aria-label="메뉴 펼치기"
                  aria-expanded={false}
                  data-testid="rail-toggle"
                  className={cn('hidden shrink-0 rounded-md transition-opacity hover:opacity-80 lg:flex', RAIL_FOCUS_RING)}
                >
                  <BrandMark />
                </button>
              </TooltipTrigger>
              <TooltipContent side="right" sideOffset={8} className="hidden lg:block">
                펼치기
              </TooltipContent>
            </Tooltip>
          )}

          {/* 로고 — 모바일 항상, 데스크톱은 확장일 때만. 클릭하면 접힌다(별도 접기 버튼 없음). */}
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                onClick={toggle}
                aria-label="메뉴 접기"
                aria-expanded
                data-testid="rail-collapse"
                className={cn(
                  'shrink-0 rounded-md transition-opacity hover:opacity-80',
                  RAIL_FOCUS_RING,
                  expanded ? 'flex' : 'flex lg:hidden',
                )}
              >
                <BrandLogo expanded={expanded} />
              </button>
            </TooltipTrigger>
            {expanded && (
              <TooltipContent side="right" sideOffset={8} className="hidden lg:block">
                접기
              </TooltipContent>
            )}
          </Tooltip>
        </div>

        {/* 모듈 런처 */}
        <nav aria-label="주 내비게이션" className="flex-1 space-y-1 overflow-y-auto p-2">
          {items.map((item) => (
            <RailLink
              key={item.href}
              item={item}
              active={isRailItemActive(location.pathname, item)}
              expanded={expanded}
              count={item.badge ? unread[item.badge] : 0}
              onNavigate={onNavigate}
              onRestore={restore}
            />
          ))}

          {/* 예정 모듈 — 흐림/비활성, 클릭 불가 */}
          <div className="mt-4 space-y-1">
            {SOON.map((s) => {
              const Icon = s.icon
              return (
                <Tooltip key={s.label}>
                  <TooltipTrigger asChild>
                    <div
                      aria-disabled="true"
                      className={cn(
                        'flex cursor-default items-center gap-3 rounded-md px-3 py-2 text-sm text-muted-foreground/50',
                        'lg:justify-center lg:gap-0 lg:px-2 lg:py-2.5',
                      )}
                    >
                      <Icon className="h-5 w-5 shrink-0" />
                      <span className="lg:hidden">
                        {s.label} <span className="text-xs">(예정)</span>
                      </span>
                    </div>
                  </TooltipTrigger>
                  <TooltipContent side="right" sideOffset={8} className="hidden lg:block">
                    {s.label} (예정)
                  </TooltipContent>
                </Tooltip>
              )
            })}
          </div>

        </nav>

        {/* 하단: 워크스페이스 스위처 + 알림 인박스 + 유저 메뉴 (내 컨텍스트 묶음) */}
        <div className="shrink-0 space-y-1 border-t p-2">
          <WorkspaceSwitcher expanded={expanded} />
          <InboxPanel expanded={expanded} />
          <AppRailUserMenu expanded={expanded} />
        </div>
      </aside>
    </TooltipProvider>
  )
}
