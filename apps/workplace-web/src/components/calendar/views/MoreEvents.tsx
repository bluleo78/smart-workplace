// 월 보기 일정 칩(EventChip)과 「+N」 팝오버(MoreEvents) — MonthView 와 종일 줄이 함께 쓴다.
import { format } from 'date-fns'
import { useState } from 'react'

import { DeclinedTitle } from '@/components/calendar/declinedEvent'
import { ExtraTagDots } from '@/components/calendar/ExtraTagDots'
import { IssueDueChip } from '@/components/calendar/IssueDueChip'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/overlay/popover'
import { eventDisplayColor } from '@/lib/calendar'
import { isDeclinedByMe } from '@/lib/calendarEventView'
import { resolvePalette } from '@/lib/calendarPalette'
import type { CalendarEvent, IssueDueMarker } from '@/types/calendar'

import { eventKey } from './eventKey'
import type { useEventMoveDrag } from './useEventMoveDrag'

/**
 * 월 보기 일정 칩 — 누르면 일정을 연다. 칸 클릭(새 일정)으로 올라가지 않게 막는다.
 * dragHandlers 를 주면 끌어 다른 날로 옮길 수 있고(WP-1328), moving 이면 옮기는 중이라 원래 자리를 흐리게 그린다.
 * 내가 거절한 일정은 흐리게(opacity-50) 하고 제목은 DeclinedTitle(「거절」 배지 + 제목 취소선)로 그린다(WP-2149).
 * +N 팝오버 안의 칩은 끌지 않는다(팝오버가 칸을 덮어 놓을 칸이 보이지 않는다).
 */
export function EventChip({
  event: e,
  testId,
  onSelect,
  dragHandlers,
  moving = false,
}: {
  event: CalendarEvent
  testId: string
  onSelect: (e: CalendarEvent) => void
  dragHandlers?: ReturnType<ReturnType<typeof useEventMoveDrag>['bind']>
  moving?: boolean
}) {
  const declined = isDeclinedByMe(e)
  return (
    <button
      type="button"
      data-testid={testId}
      // 말줄임으로 잘린 긴 제목을 호버로 끝까지 읽게 한다(WP-2744). 거절 배지는 칩에 이미 보이니 제목만.
      title={e.title}
      {...dragHandlers}
      onClick={(ev) => {
        ev.stopPropagation()
        onSelect(e)
      }}
      className={`box-border h-6 w-full text-left text-xs leading-6 px-1 py-0 mb-0.5 rounded ${resolvePalette(eventDisplayColor(e)).chipClass} truncate block ${declined || moving ? 'opacity-50' : ''}`}
    >
      <ExtraTagDots event={e} />
      <DeclinedTitle declined={declined}>{e.title}</DeclinedTitle>
    </button>
  )
}

/**
 * 칸에 다 못 그린 일정·마감 이슈 「+N」 — 버튼이라 키보드·스크린리더로도 닿고, 누르면 그날 일정과 마감 이슈 전체를 팝오버로 보인다(WP-1139, WP-1541).
 * 팝오버에서 일정·마감 이슈를 고르면 닫고 그 항목을 연다. 팝오버는 포털로 그려지지만 React 이벤트는 칸까지 올라가므로
 * 팝오버 안의 클릭도 막아야 칸의 「새 일정」이 열리지 않는다.
 */
export function MoreEvents({
  day,
  dateLabel,
  events,
  dues,
  overflow,
  onSelect,
  onSelectIssue,
  compact = false,
}: {
  day: Date
  dateLabel: string
  events: CalendarEvent[]
  dues: IssueDueMarker[]
  overflow: number
  onSelect: (e: CalendarEvent) => void
  onSelectIssue: (m: IssueDueMarker) => void
  /** 종일 칸의 줄(1.5rem, WP-3177)에 맞추는 모양 — 단추 높이를 h-6 으로 고정한다(줄 높이가 정해져 있어 키울 수 없다).
   * 월 보기는 기본 모양 — 클릭 타겟 32px 로 h-8(WP-3142). 칸 칩 수 산정(monthCellFit)의 MONTH_OVERFLOW_H 와 같은 값. */
  compact?: boolean
}) {
  const [open, setOpen] = useState(false)
  // 접근 이름·머리말 — 마감 이슈가 없는 날은 기존 문구 그대로, 있으면 「일정·마감 이슈」 로 부른다.
  const dayLabel = format(day, 'M월 d일')
  // 트리거와 팝오버(role=dialog) 이름이 같은 말을 쓰게 한 곳에서 정한다 — 마감 이슈가 든 날은 「일정·마감 이슈」(WP-2067 리뷰).
  const kind = dues.length > 0 ? '일정·마감 이슈' : '일정'
  const moreLabel = `${dayLabel} ${kind} ${overflow}개 더 보기`
  const popoverLabel = `${dayLabel} ${kind} 목록`
  const headerLabel = [
    events.length > 0 ? `일정 ${events.length}개` : null,
    dues.length > 0 ? `마감 이슈 ${dues.length}개` : null,
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid={`calendar-more-${dateLabel}`}
          data-more-trigger={dateLabel}
          aria-label={moreLabel}
          onClick={(ev) => ev.stopPropagation()}
          className={`w-full rounded px-1 text-left text-xs text-muted-foreground hover:bg-accent hover:text-foreground ${compact ? 'box-border h-6 py-0' : 'h-8'}`}
        >
          +{overflow}
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label={popoverLabel}
        collisionPadding={16}
        className="w-64 max-w-[calc(100vw-2rem)] p-2"
        data-testid={`calendar-more-popover-${dateLabel}`}
        data-more-popover={dateLabel}
        onClick={(ev) => ev.stopPropagation()}
      >
        <p className="mb-2 px-1 text-xs font-medium text-muted-foreground">{dayLabel} {headerLabel}</p>
        <div className="max-h-72 overflow-y-auto">
          {events.map((e) => (
            <EventChip
              key={`${e.id}-${e.occurrenceDate ?? 'single'}`}
              event={e}
              testId={`calendar-more-event-${eventKey(e)}`}
              onSelect={(picked) => {
                setOpen(false)
                onSelect(picked)
              }}
            />
          ))}
          {dues.map((m) => (
            <div key={m.issueId} className="mb-0.5">
              <IssueDueChip
                marker={m}
                onSelect={(picked) => {
                  setOpen(false)
                  onSelectIssue(picked)
                }}
              />
            </div>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  )
}
