// src/components/layout/InboxPanel.tsx
// 인박스 — AppRail 하단 종 아이콘 + 안읽음 배지 + Popover 평면 목록.
// 행 클릭 → 이슈 상세 이동 + 읽음 처리. 헤더 "모두 읽음". 무한스크롤(#610)로 20건 상한 해소.
import { Bell } from 'lucide-react'
import { useState } from 'react'

import { CountBadge } from '@/components/CountBadge'
import { useInboxPanel } from '@/components/layout/InboxContext'
import { InboxList, type InboxView } from '@/components/layout/InboxList'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/overlay/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useUnreadCount } from '@/hooks/queries/useUnreadCount'
import { unreadLabel } from '@/hooks/useAppUnreadCounts'
import { cn } from '@/lib/utils'

import { RAIL_FOCUS_RING } from './appRailModules'

/**
 * 팝오버 본문 — 보기(알림|보관함) 상태를 들고 InboxList 에 내려준다(WP-1690).
 * PopoverContent 가 닫히면 언마운트되므로 다시 열면 늘 '알림' 에서 시작한다(기존 동작 유지).
 */
function InboxPopoverBody({ open, onNavigate }: { open: boolean; onNavigate: () => void }) {
  const [view, setView] = useState<InboxView>('inbox')
  return <InboxList enabled={open} onNavigate={onNavigate} view={view} onViewChange={setView} />
}

export function InboxPanel({ expanded = false }: { expanded?: boolean }) {
  // 오픈 상태는 컨텍스트 공유 — 합성 레이어 '멘션' 셀 등 외부에서도 패널을 열 수 있다.
  const { open, setOpen } = useInboxPanel()
  const { data: unread = 0 } = useUnreadCount()

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <button
              type="button"
              // 스크린리더가 미읽음 수를 듣도록 접근 이름에 수를 담는다(WP-2607). 0 이면 unreadLabel 이 「알림」 그대로 돌려준다.
              aria-label={unreadLabel('알림', undefined, unread)}
              data-testid="inbox-trigger"
              className={cn(
                // 데스크톱: pl-[10px] 고정으로 아이콘 위치 불변(NavLink와 동일 좌표). 모바일: px-3 py-2.
                'relative flex w-full items-center gap-3 rounded-md px-3 py-2 text-muted-foreground transition-colors duration-200 hover:bg-accent/50 hover:text-accent-foreground',
                'lg:pl-[10px] lg:pr-2',
                RAIL_FOCUS_RING,
              )}
            >
              <span className="relative flex h-5 w-5 shrink-0 items-center justify-center">
                <Bell className="h-5 w-5" />
                <CountBadge
                  count={unread}
                  data-testid="inbox-badge"
                  className="absolute -right-1.5 -top-1.5"
                />
              </span>
              <span
                className={cn(
                  'overflow-hidden whitespace-nowrap text-sm font-medium transition-[max-width,opacity] duration-200',
                  expanded ? 'lg:max-w-[100px] lg:opacity-100' : 'lg:max-w-0 lg:opacity-0',
                )}
              >
                알림
              </span>
            </button>
          </PopoverTrigger>
        </TooltipTrigger>
        {/* 축소 시에만 hover 툴팁(확장 시엔 라벨이 직접 보임). */}
        {!expanded && (
          <TooltipContent side="right" sideOffset={8} className="hidden lg:block">
            알림
          </TooltipContent>
        )}
      </Tooltip>
      {/* Radix PopoverContent는 role=dialog를 부여하지만 accessible name은 직접 지정해야 함(#698). */}
      <PopoverContent side="right" align="end" className="w-80 p-0" data-testid="inbox-panel" aria-label="알림">
        {/* 목록부는 모바일 /notifications 와 공유(InboxList) — open 일 때만 조회. */}
        <InboxPopoverBody open={open} onNavigate={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  )
}
