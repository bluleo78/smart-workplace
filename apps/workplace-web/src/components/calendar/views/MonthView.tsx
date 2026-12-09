// 월간 뷰 — 7열 × 6행(42칸) 달력 그리드.
// monthMatrix()로 일요일 시작 6주를 생성한다.
import { format, isSameMonth, isToday } from 'date-fns'
import { ko } from 'date-fns/locale'
import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { DeclinedTitle } from '@/components/calendar/declinedEvent'
import { ExtraTagDots } from '@/components/calendar/ExtraTagDots'
import { IssueDueChip } from '@/components/calendar/IssueDueChip'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/overlay/popover'
import { dayKey, eventDisplayColor, eventsByDayKey, eventsOnDay, issueDuesOnDay, monthMatrix } from '@/lib/calendar'
import { isDeclinedByMe } from '@/lib/calendarEventView'
import { calendarDayLabel, defaultMonthFocusIndex, nextMonthCellIndex } from '@/lib/calendarGridNav'
import { withRange } from '@/lib/calendarMove'
import { resolvePalette } from '@/lib/calendarPalette'
import { WEEKDAY_KO } from '@/lib/formatters'
import { getRememberedMonthRowHeight, rememberMonthRowHeight } from '@/lib/monthRowHeight'
import type { CalendarEvent, IssueDueMarker } from '@/types/calendar'

import { fitMonthCell, MONTH_MIN_ROW_H } from './monthCellFit'
import { MovePreviewChip } from './MovePreviewChip'
import type { ViewProps } from './TimeGrid'
import { isMovingEvent, useEventMoveDrag } from './useEventMoveDrag'

// 한 칸도 없는 날이 칸마다 새 빈 배열을 만들지 않게 공유한다(읽기 전용으로만 쓴다).
const NO_EVENTS: CalendarEvent[] = []

// 월간 뷰 컴포넌트
export function MonthView({
  events,
  issueDues,
  anchor,
  onSelectEvent,
  onSelectIssue,
  onCreateAt,
  onMoveEvent,
  canMoveEvent,
}: ViewProps) {
  // 일정 끌어 옮기기(WP-1328) — 칸 사이로 날짜만 옮긴다(타임드 일정은 시각 유지, 종일 ↔ 타임드 바꾸지 않음).
  const move = useEventMoveDrag({ onMoveEvent, canMoveEvent })
  // 놓일 날 판정용 사본 — 옮긴 범위로 바꾼 일정이 걸친 칸마다 반투명 사본을 그린다.
  const movedEvent = move.preview?.range ? withRange(move.preview.event, move.preview.range) : null
  // anchor 기준 42칸 날짜 배열
  // anchor 는 렌더마다 새 Date 일 수 있어 시각 값(숫자)으로 묶어 42칸을 다시 만들지 않는다.
  const anchorTime = anchor.getTime()
  const cells = useMemo(() => monthMatrix(new Date(anchorTime)), [anchorTime])
  // 일정을 날짜별로 한 번만 나눠 칸마다 전체를 훑지 않는다(WP-1917).
  const byDay = useMemo(() => eventsByDayKey(events, cells), [events, cells])
  // 7칸씩 끊은 주 6개 — 주마다 role=row 로 감싼다.
  const weeks = Array.from({ length: 6 }, (_, w) => cells.slice(w * 7, w * 7 + 7))

  // 로빙 tabIndex(WP-1906) — 격자 전체에서 Tab 정지점은 초점 칸 하나. 기본은 오늘, 없으면 그달 1일.
  // 고른 칸은 그때의 달과 함께 둔다 — 달이 바뀌면 사라진 날짜를 가리키지 않게 기본값으로 읽는다(다시 set 하지 않음).
  const monthKey = format(anchor, 'yyyy-MM')
  const [focusPick, setFocusPick] = useState<{ key: string; index: number } | null>(null)
  const focusIndex = focusPick?.key === monthKey ? focusPick.index : defaultMonthFocusIndex(cells, anchor, new Date())
  const setFocusIndex = (index: number) => setFocusPick({ key: monthKey, index })
  // 칸 설명(aria-describedby) id 접두 — 날짜(yyyy-MM-dd)를 붙여 칸마다 유일하게 한다.
  const descId = useId()

  // 6행이 모두 minmax(0,1fr) 균등 높이이므로 그리드 높이/6 = 한 셀 높이.
  // ResizeObserver 로 셀 높이를 재서 셀별 칩(일정+마감 이슈) 표시 개수 계산에 사용한다.
  const gridRef = useRef<HTMLDivElement>(null)
  const [rowHeight, setRowHeight] = useState(getRememberedMonthRowHeight)
  useLayoutEffect(() => {
    const el = gridRef.current
    if (!el) return
    // 칩 높이 상수는 루트 글자 크기 16px 기준(Tailwind rem)이다. 사용자가 브라우저 글자 크기를 바꾸면
    // 칩도 같은 비율로 커지므로, 잰 높이를 16px 기준으로 환산해 개수가 어긋나지 않게 한다.
    // 글자 크기는 크기 바뀜마다 바뀌지 않으므로 처음 한 번만 읽는다(스타일 재계산 줄이기).
    const fontScale = (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16) / 16
    const update = () => {
      const h = el.clientHeight / 6 / fontScale
      // 레이아웃이 없어 0 이 잰 경우(숨김·jsdom)는 기억한 값을 덮어쓰지 않는다. 잰 값은 다음 마운트가 쓰도록 기억한다.
      if (h <= 0) return
      rememberMonthRowHeight(h)
      setRowHeight(h)
    }
    update()
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  return (
    // 스크롤 틀은 바깥 스와이프 영역의 touch-action(pan-y)을 끊으므로 모바일에서는 여기에 다시 건다 —
    // 없으면 브라우저가 가로 제스처를 가져가(pointercancel) 좌우 스와이프로 달이 바뀌지 않는다(TimeGrid 와 같음).
    <div data-testid="calendar-view-month" className="flex h-full min-h-0 scroll-pt-9 flex-col overflow-y-auto max-lg:touch-pan-y">
      {/* 머리글 행과 6개 주 행을 하나의 role=grid 안에 둔다(스크린리더가 열 머리글과 칸을 잇는다, WP-1906).
          display: contents 는 접근성 트리에서 role 이 사라지는 브라우저가 있어 쓰지 않는다. */}
      <div role="grid" aria-label={format(anchor, 'yyyy년 M월', { locale: ko })} className="flex min-h-full flex-1 flex-col">
        {/* ── 요일 헤더 ── 창이 낮아 스크롤될 때도 보이게 sticky. 끌어 옮기기 미리보기(z-10) 위(z-20). */}
        <div role="rowgroup" className="sticky top-0 z-20 shrink-0 bg-background">
          <div role="row" className="grid grid-cols-7 border-b">
            {WEEKDAY_KO.map((d) => (
              <div
                key={d}
                role="columnheader"
                aria-label={`${d}요일`}
                className="text-center text-xs font-medium py-2 text-muted-foreground"
              >
                {d}
              </div>
            ))}
          </div>
        </div>

        {/* ── 6행 × 7열 날짜 셀 ── 행 최소 높이를 보장해(minHeight) 마감 이슈가 몰려도 6주가 늘어나지 않고,
            창이 낮으면 행을 줄이는 대신 바깥 컨테이너가 세로 스크롤된다(WP-1541). 주마다 role=row 로 감싼다. */}
        <div
          ref={gridRef}
          role="rowgroup"
          className="grid flex-1"
          style={{ gridTemplateRows: 'repeat(6, minmax(0, 1fr))', minHeight: MONTH_MIN_ROW_H * 6 }}
        >
          {weeks.map((week, w) => (
            <div key={format(week[0], 'yyyy-MM-dd')} role="row" className="grid min-h-0 grid-cols-7 grid-rows-[minmax(0,1fr)]">
              {week.map((day, c) => {
                const idx = w * 7 + c
                const dateLabel = format(day, 'yyyy-MM-dd')
                const dayEvents = byDay.get(dayKey(day)) ?? NO_EVENTS
                // 해당 날 마감 이슈 마커(읽기전용 오버레이)
                const dayDues = issueDuesOnDay(issueDues, day)
                // 일정 먼저, 마감 이슈 다음 순서로 칸 높이만큼만 채우고 넘치면 「+N」(마감 이슈도 포함).
                const { visibleEvents, visibleDues, overflow } = fitMonthCell({
                  rowHeight,
                  eventCount: dayEvents.length,
                  dueCount: dayDues.length,
                })
                const visible = dayEvents.slice(0, visibleEvents)
                const visibleDueMarkers = dayDues.slice(0, visibleDues)
                const inMonth = isSameMonth(day, anchor)
                const today = isToday(day)
                // 스크린리더용 그날 요약 — 화면에 다 못 그려도 전체 개수. 둘 다 0 이면 설명을 잇지 않는다.
                const summary = [
                  dayEvents.length > 0 ? `일정 ${dayEvents.length}개` : null,
                  dayDues.length > 0 ? `마감 이슈 ${dayDues.length}개` : null,
                ]
                  .filter(Boolean)
                  .join(', ')
                const summaryId = `${descId}-${dateLabel}`

                return (
                  <div
                    key={dateLabel}
                    role="gridcell"
                    aria-label={calendarDayLabel(day, today)}
                    aria-describedby={summary ? summaryId : undefined}
                    tabIndex={idx === focusIndex ? 0 : -1}
                    onFocus={() => {
                      // click 이 오지 않는 경로(프로그램 초점·드래그 중 마우스다운)에서도 초점을 받은 칸이 로빙 초점 칸이 되게 한다 —
                      // 아니면 tabIndex=-1 칸이 초점만 가진 채 남아 로빙 표식과 실제 초점이 어긋난다(WP-1906 리뷰 후속 1).
                      // React onFocus 은 focusin 이라 칸 안 칩·「+N」 단추의 초점에도 같이 돈다 — 그때도 로빙 칸을 따라가게
                      // (onKeyDown 과 달리 타깃 가드를 두지 않은 이유).
                      if (focusIndex !== idx) setFocusIndex(idx)
                    }}
                    data-testid={`calendar-cell-${dateLabel}`}
                    data-move-day={dateLabel}
                    data-move-kind="day"
                    onClick={() => {
                      // 마우스로 눌러도 그 칸이 로빙 초점 칸이 되어 다음 Tab 진입이 그 칸으로 간다.
                      setFocusIndex(idx)
                      // 일정을 끌어 옮긴 직후 칸으로 온 click 이면 새 일정을 열지 않는다(WP-1328).
                      if (move.consumeClick()) return
                      onCreateAt(day)
                    }}
                    onKeyDown={(ev) => {
                      // 브라우저·OS 단축키(Alt+←: 뒤로 등)는 가로채지 않는다.
                      if (ev.altKey || ev.ctrlKey || ev.metaKey) return
                      // 칸 안 일정 칩·「+N」 버튼에서 올라온 키는 버튼 자체 동작에 맡긴다.
                      if (ev.target !== ev.currentTarget) return
                      const next = nextMonthCellIndex(idx, ev.key)
                      if (next !== null) {
                        // 방향키가 스크롤 틀을 움직이지 않게 막고 초점만 옮긴다(격자 끝에서는 그대로).
                        ev.preventDefault()
                        setFocusIndex(next)
                        // 옮길 칸은 날짜 표식으로 찾는다 — 칸마다 ref 콜백을 두면 다시 그릴 때마다 42개가 떼었다 붙는다.
                        const nextDay = format(cells[next], 'yyyy-MM-dd')
                        gridRef.current?.querySelector<HTMLElement>(`[data-move-day="${nextDay}"]`)?.focus()
                      } else if (ev.key === 'Enter' || ev.key === ' ') {
                        // Space 의 페이지 스크롤을 막고 클릭과 같은 경로로 새 일정을 연다. 길게 누르면(ev.repeat) 매 키마다
                        // 되풀이되므로 반복 눌림도 막고 첫 눌림만 받는다(WP-1906 리뷰 후속 3).
                        ev.preventDefault()
                        if (ev.repeat) return
                        onCreateAt(day)
                      }
                    }}
                    className={`relative border-b border-r p-1 cursor-pointer overflow-hidden select-none focus-visible:outline-2 focus-visible:outline-ring focus-visible:-outline-offset-2 ${
                      inMonth ? '' : 'bg-muted/30'
                    }`}
                  >
                    {summary && (
                      // 칸 안에서는 두 번 읽히지 않게 가린다 — 설명은 aria-describedby 가 한 번 준다(WP-1906 리뷰 후속 4).
                      // 직접 참조된 요소는 aria-hidden 이어도 접근자 설명 계산에는 포함된다(숨김은 본문 흐름에서만 적용).
                      <span id={summaryId} aria-hidden="true" className="sr-only">
                        {summary}
                      </span>
                    )}
                    {/* 날짜 숫자 — 오늘은 primary 원형 강조 */}
                    <div
                      className={`text-xs mb-1 w-6 h-6 flex items-center justify-center rounded-full ${
                        today
                          ? 'bg-primary text-primary-foreground font-bold'
                          : inMonth
                            ? ''
                            : 'text-muted-foreground'
                      }`}
                    >
                      {format(day, 'd')}
                    </div>

                    {/* 이벤트 칩 (셀 높이만큼) — 거절한 일정은 흐림·제목 취소선·「거절」 배지로 보인다 (이슈 #489, WP-2149) */}
                    {/* 끌어 옮기는 일정이 놓일 날 — 칸 전체를 덮는 반투명 테두리와 제목(WP-1328). 칸 안 칩을 밀어내지 않게 겹쳐 그린다. */}
                    {movedEvent && eventsOnDay([movedEvent], day).length > 0 && (
                      <div className="pointer-events-none absolute inset-0 z-10 flex items-end bg-primary/10 p-1 ring-2 ring-inset ring-primary">
                        <MovePreviewChip preview={move.preview} />
                      </div>
                    )}

                    {visible.map((e) => (
                      <EventChip
                        key={`${e.id}-${e.occurrenceDate ?? 'single'}`}
                        event={e}
                        testId={`calendar-event-${eventKey(e)}`}
                        dragHandlers={move.bind(e, day, 'day')}
                        moving={isMovingEvent(move.preview, e)}
                        onSelect={(picked) => {
                          // 끌어 옮긴 직후의 click 이면 일정을 열지 않는다.
                          if (move.consumeClick()) return
                          onSelectEvent(picked)
                        }}
                      />
                    ))}

                    {/* 이슈 마감일 칩 (읽기전용, 일정과 구분) — 칸에 들어가는 만큼만 */}
                    {visibleDueMarkers.map((m) => (
                      <div key={m.issueId} className="mb-0.5">
                        <IssueDueChip marker={m} onSelect={onSelectIssue} />
                      </div>
                    ))}

                    {/* +N — 일정·마감 이슈 칩 다음 맨 끝. 누르면 그날 일정과 마감 이슈 전체를 팝오버로 보인다(WP-1139, WP-1541).
                        칸의 「새 일정」으로 올라가지 않는다 */}
                    {overflow > 0 && (
                      <MoreEvents
                        day={day}
                        dateLabel={dateLabel}
                        events={dayEvents}
                        dues={dayDues}
                        overflow={overflow}
                        onSelect={onSelectEvent}
                        onSelectIssue={onSelectIssue}
                      />
                    )}
                  </div>
                )
              })}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

/** 일정 칩 test id 의 키 — 반복 일정은 회차 날짜까지 붙여 회차마다 다르게 한다. */
function eventKey(e: CalendarEvent) {
  return e.occurrenceDate ? `${e.id}-${e.occurrenceDate}` : e.id
}

/**
 * 월 보기 일정 칩 — 누르면 일정을 연다. 칸 클릭(새 일정)으로 올라가지 않게 막는다.
 * dragHandlers 를 주면 끌어 다른 날로 옮길 수 있고(WP-1328), moving 이면 옮기는 중이라 원래 자리를 흐리게 그린다.
 * 내가 거절한 일정은 흐리게(opacity-50) 하고 제목은 DeclinedTitle(「거절」 배지 + 제목 취소선)로 그린다(WP-2149).
 * +N 팝오버 안의 칩은 끌지 않는다(팝오버가 칸을 덮어 놓을 칸이 보이지 않는다).
 */
function EventChip({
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
      {...dragHandlers}
      onClick={(ev) => {
        ev.stopPropagation()
        onSelect(e)
      }}
      className={`w-full text-left text-xs px-1 py-0.5 mb-0.5 rounded ${resolvePalette(eventDisplayColor(e)).chipClass} truncate block ${declined || moving ? 'opacity-50' : ''}`}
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
function MoreEvents({
  day,
  dateLabel,
  events,
  dues,
  overflow,
  onSelect,
  onSelectIssue,
}: {
  day: Date
  dateLabel: string
  events: CalendarEvent[]
  dues: IssueDueMarker[]
  overflow: number
  onSelect: (e: CalendarEvent) => void
  onSelectIssue: (m: IssueDueMarker) => void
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
          className="w-full rounded px-1 text-left text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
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
