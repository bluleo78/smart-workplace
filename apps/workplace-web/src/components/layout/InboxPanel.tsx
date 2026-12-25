// src/components/layout/InboxPanel.tsx
// 인박스 — AppRail 하단 종 아이콘 + 안읽음 배지 + Popover 평면 목록.
// 행 클릭 → 이슈 상세 이동 + 읽음 처리. 헤더 "모두 읽음". 무한스크롤(#610)로 20건 상한 해소.
import { Bell } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { CountBadge } from '@/components/CountBadge'
import { useInboxPanel } from '@/components/layout/InboxContext'
import { InboxList, type InboxView } from '@/components/layout/InboxList'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/overlay/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useUnreadCount } from '@/hooks/queries/useUnreadCount'
import { unreadLabel } from '@/hooks/useAppUnreadCounts'
import { focusNearest } from '@/hooks/useDialogFocusRestore'
import { focusLostOrDetached } from '@/hooks/useRestoreFocusOnExit'
import { isToastUi } from '@/lib/browserExtensionUi'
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
  const { open, setOpen, openerRef } = useInboxPanel()
  const { data: unread = 0 } = useUnreadCount()
  // 종이 아닌 단추(홈 「멘션」 칸·알림 위젯 머리말)로 연 창을 Esc 로 닫으면 연 단추로 초점을 돌려준다(WP-3550).
  // Esc 만인 이유 — 행을 눌러 이동하거나 바깥을 눌러 닫는 것은 사용자가 다른 곳을 고른 것이라 끌어오지 않는다.
  // inToast 는 Esc 를 누른 순간 초점이 토스트에 있었는지 — 닫히는 사이 사용자가 토스트로 옮긴 초점과 가린다.
  const escapeRef = useRef<{ inToast: boolean } | null>(null)
  const bellRef = useRef<HTMLButtonElement>(null)
  // 열림 초점 이벤트가 아니라 open 으로 초기화한다 — 퇴장 애니메이션 중 다시 열면 콘텐츠가 남아 있어 그 이벤트가 오지 않는다.
  useEffect(() => {
    if (open) escapeRef.current = null
  }, [open])

  /** 창이 사라질 때 초점을 둘 곳을 정한다. preventDefault 하지 않으면 Radix 기본 동작(종으로)이 돈다. */
  function restoreFocus(event: Event) {
    const escape = escapeRef.current
    // 여기서 비우지 않는다 — 닫히자마자 다시 열면 앞 창의 이 처리가 늦게 돌아, 방금 적은 단추를 지운다.
    const opener = openerRef.current
    // 토스트(「보관했습니다」)에 있는 초점은 토스트와 함께 사라지므로, Esc 로 닫았으면 잃은 것으로 본다.
    const inToast = escape?.inToast && isToastUi(document.activeElement)
    if (!focusLostOrDetached() && !inToast) {
      // 퇴장 애니메이션 동안 사용자가 다른 입력 칸이나 여는 단추를 눌렀다 — 빼앗지 않는다.
      event.preventDefault()
      return
    }
    if (!escape) return
    // 종도 직접 가리킨다 — 창이 떠 있는 동안 종을 누르면 Radix 는 바깥을 누른 것으로 보고 종으로 돌려주지 않는다.
    const target = opener?.isConnected ? opener : bellRef.current
    if (!target) return
    event.preventDefault()
    // Esc 로 닫았으니 키보드 사용자다.
    focusNearest(target, true, false)
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <button
              ref={bellRef}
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
      <PopoverContent
        side="right"
        align="end"
        className="w-80 p-0"
        data-testid="inbox-panel"
        aria-label="알림"
        onCloseAutoFocus={restoreFocus}
        onEscapeKeyDown={() => {
          // 바깥을 눌러 이미 닫히는 중에 온 Esc 는 「Esc 로 닫힘」이 아니다.
          if (open) escapeRef.current = { inToast: isToastUi(document.activeElement) }
        }}
      >
        {/* 목록부는 모바일 /notifications 와 공유(InboxList) — open 일 때만 조회. */}
        <InboxPopoverBody open={open} onNavigate={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  )
}
