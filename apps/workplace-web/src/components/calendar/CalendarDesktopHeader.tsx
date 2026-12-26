// 데스크톱 캘린더 머리 줄(WP-3582) — 머리 줄이 좁아져도 연월이 다 보이게 폭에 따라 보기 전환의 모양과 자리를 바꾼다.
import { type ReactNode, type RefObject, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'

import { type CalendarHeaderLayout, calendarHeaderLayout } from '@/components/calendar/calendarHeaderLayout'
import { useActiveDensityHeader } from '@/components/layout/HeaderDensityContext'
import { Page, pageGutterClass } from '@/components/layout/Page'
import { useSidebarOpenerShown } from '@/components/layout/sidebar/sidebarContext'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/overlay/select'
import { Button } from '@/components/ui/button'
import { CALENDAR_VIEWS } from '@/lib/calendar'
import { cn } from '@/lib/utils'
import type { CalendarViewType } from '@/types/calendar'

type SlotRef = RefObject<HTMLDivElement | null>

/**
 * 이동 단추나 보기 전환에 있던 초점이 배치가 바뀌며 사라졌을 때 새 배치의 같은 자리로 옮기는 함수를 돌려준다.
 * 배치를 바꾸기 전에 부르고, 돌려받은 함수는 바꾼 뒤에 부른다.
 */
function captureControlFocus(nav: SlotRef, view: SlotRef): () => void {
  const active = document.activeElement
  const navButtons = () => [...(nav.current?.querySelectorAll('button') ?? [])]
  const navIndex = navButtons().findIndex((button) => button === active)
  // 선택 상자를 펼친 동안의 초점은 머리 줄 밖(포털)의 목록에 있어 펼침 여부로 본다.
  const inView = !!view.current?.contains(active) || !!view.current?.querySelector('[aria-expanded="true"]')
  return () => {
    // 초점 있던 요소가 그대로면 배치가 바뀌지 않은 것이다.
    if (active?.isConnected) return
    const target = navIndex >= 0
      ? navButtons()[navIndex]
      : inView ? view.current?.querySelector<HTMLElement>('[role="combobox"], [aria-pressed="true"]') : null
    target?.focus({ preventScroll: true })
  }
}

/**
 * 등록된 머리 줄의 폭으로 배치를 고르고, 이동 단추와 보기 전환을 감쌀 틀의 ref 를 함께 준다(배치가 바뀔 때 초점을 옮긴다).
 * 폭 픽셀이 아니라 배치 이름만 상태로 들어 기준을 넘을 때만 다시 그린다.
 * 폭은 ResizeObserver 알림으로만 읽는다 — 레이아웃을 직접 읽지 않는다(WP-2078). 재기 전이면 'buttons'.
 * 알림은 그리기 직전에 오므로 그 자리에서 바로 반영한다(flushSync) — 미루면 옛 배치와 잘린 연월이 한 프레임 보인다.
 */
function useCalendarHeaderLayout(): { layout: CalendarHeaderLayout; navRef: SlotRef; viewRef: SlotRef } {
  const navRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<HTMLDivElement>(null)
  const header = useActiveDensityHeader()
  // 여는 버튼이 보이면 제목 자리가 줄어 기준 폭이 달라진다.
  const openerShown = useSidebarOpenerShown()
  const [layout, setLayout] = useState<CalendarHeaderLayout>('buttons')
  useLayoutEffect(() => {
    if (!header) return
    let applied: CalendarHeaderLayout | undefined
    const observer = new ResizeObserver(([entry]) => {
      // 옆 패널을 끄는 동안 프레임마다 온다 — 기준을 넘을 때만 일한다.
      const next = calendarHeaderLayout(entry.contentRect.width, openerShown)
      if (next === applied) return
      applied = next
      const restoreFocus = captureControlFocus(navRef, viewRef)
      flushSync(() => setLayout(next))
      restoreFocus()
    })
    observer.observe(header)
    return () => observer.disconnect()
  }, [header, openerShown])
  return { layout, navRef, viewRef }
}

interface CalendarDesktopHeaderProps {
  /** 연월 제목. */
  title: ReactNode
  /** 「오늘 ‹ ›」 — 한 벌만 받아 배치에 따라 머리 줄 또는 아래 줄에 둔다. */
  nav: ReactNode
  view: CalendarViewType
  onViewChange: (next: CalendarViewType) => void
}

/** 머리 줄(제목·이동·보기 전환)과, 아주 좁을 때의 아래 줄을 그린다. 배치 상태를 여기서만 들어 캘린더 본문은 다시 그려지지 않는다. */
export function CalendarDesktopHeader({ title, nav, view, onViewChange }: CalendarDesktopHeaderProps) {
  const { layout, navRef, viewRef } = useCalendarHeaderLayout()
  const stacked = layout === 'stacked'

  // 틀(contents)은 상자를 만들지 않아 배치에 끼어들지 않는다.
  const navSlot = <div ref={navRef} className="contents">{nav}</div>
  const viewControl =
    layout === 'buttons' ? (
      // 머리 줄이 좁으면 간격·여백을 줄인다(WP-3539, 기준 폭의 근거는 CalendarPage 의 navControls). 여백을 줄여도 단추는 32px 이상이다(min-w-8, WP-3142).
      <div className="flex items-center gap-2 @max-[680px]/calendar-header:gap-0.5">
        {CALENDAR_VIEWS.map((v) => (
          <Button
            key={v.key}
            size="sm"
            variant={view === v.key ? 'default' : 'ghost'}
            className="min-w-8 @max-[680px]/calendar-header:px-2"
            // 시각적으로만(배경색) 표현되던 선택 상태를 프로그램적으로도 노출 (#818).
            aria-pressed={view === v.key}
            data-testid={`calendar-view-${v.key}-btn`}
            onClick={() => onViewChange(v.key)}
          >
            {v.label}
          </Button>
        ))}
      </div>
    ) : (
      <Select value={view} onValueChange={(next) => onViewChange(next as CalendarViewType)}>
        <SelectTrigger size="sm" className="min-w-0" aria-label="보기 전환" data-testid="calendar-header-view-select">
          <SelectValue />
        </SelectTrigger>
        {/* 트리거 아래로, 오른쪽 끝을 맞춰 펼친다(WP-3582 확정 시안). */}
        <SelectContent position="popper" align="end">
          {CALENDAR_VIEWS.map((v) => (
            <SelectItem key={v.key} value={v.key}>
              {v.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    )

  const viewSlot = <div ref={viewRef} className="contents">{viewControl}</div>

  return (
    <>
      <Page.Header
        // 아래 줄로 내릴 때는 icon·actions 를 아예 넘기지 않는다 — 빈 칸이 남으면 연월이 8px 밀린다.
        icon={stacked ? undefined : navSlot}
        title={title}
        // 보기 전환 단추를 머리 줄 폭에 맞춰 좁히기 위한 컨테이너(WP-3539) — 옆 패널이 열리면 뷰포트가 아니라 머리 줄 폭이 준다.
        className="@container/calendar-header"
        actions={stacked ? undefined : viewSlot}
      />
      {stacked && (
        // 옆 패널을 끝까지 넓혀 자리가 모자라면 이동 단추는 두고 선택 상자가 줄어든다(min-w-0).
        <div data-testid="calendar-header-toolbar" className={cn('flex h-12 shrink-0 items-center justify-between gap-2 border-b', pageGutterClass)}>
          {navSlot}
          {viewSlot}
        </div>
      )}
    </>
  )
}
