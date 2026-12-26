// 목록(어젠다) 뷰 — 일정과 이슈 마감일을 날짜 오름차순으로 한 줄씩 나열한다.
import { format } from 'date-fns'
import { ko } from 'date-fns/locale'
import { CalendarDays, Flag, Loader2, Plus } from 'lucide-react'
import { useLayoutEffect, useRef } from 'react'

import { DeclinedTitle } from '@/components/calendar/declinedEvent'
import { EmptyState } from '@/components/layout/EmptyState'
import { Button } from '@/components/ui/button'
import { eventDisplayColor } from '@/lib/calendar'
import { agendaStartRows, eventDate, eventEndDate } from '@/lib/calendarAgenda'
import { isDeclinedByMe, showAsLabel } from '@/lib/calendarEventView'
import { resolvePalette } from '@/lib/calendarPalette'
import { formatLocalClockTime24 } from '@/lib/formatters'
import type { CalendarEvent, IssueDueMarker } from '@/types/calendar'

import type { ViewProps } from './TimeGrid'

// 통합 행 — 일정(event) 또는 이슈 마감(due)을 시작 시각(start)으로 정렬한다. end 는 끝(배타) — 기준일까지 이어지는 일정을 가린다.
type Row =
  | { kind: 'event'; start: number; end: number; event: CalendarEvent }
  | { kind: 'due'; start: number; end: number; marker: IssueDueMarker }

// 목록 뷰 컴포넌트 — onCreate 는 빈 상태의 「새 일정」 단추용(WP-2466). 없으면 단추를 그리지 않는다.
// loaded 는 「0건」을 믿어도 되는지 — 불러오는 중·실패에 빈 상태와 「새 일정」을 보이면 일정이 없다고 잘못 알린다(WP-2466). 기본 true.
// loading 은 아직 받는 중인지 — 0건을 믿을 수 없는 동안 빈 칸 대신 스피너를 보인다(‹ › 로 새 기간을 열 때). 첫 조회 실패면 false(띠가 알린다).
// complete 는 행이 더 늘지 않는지(일정·마감·캘린더 목록을 모두 받음) — 그 전에는 행이 늘 때마다 기준일 자리를 다시 맞춘다(WP-3699). 기본 true.
export function AgendaView({
  anchor,
  events,
  issueDues,
  onSelectEvent,
  onSelectIssue,
  onCreate,
  loaded = true,
  loading = false,
  complete = true,
}: ViewProps & { onCreate?: () => void; loaded?: boolean; loading?: boolean; complete?: boolean }) {
  // 일정은 startsAt(종일은 복원 날짜), 마감은 dueDate(자정) 기준으로 한데 모아 오름차순 정렬.
  const rows: Row[] = [
    ...events.map<Row>((e) => ({ kind: 'event', start: eventDate(e).getTime(), end: eventEndDate(e).getTime(), event: e })),
    ...issueDues.map<Row>((m) => {
      const day = new Date(`${m.dueDate.slice(0, 10)}T00:00:00`).getTime()
      return { kind: 'due', start: day, end: day, marker: m }
    }),
  ].sort((a, b) => a.start - b.start)

  // 기준일이 바뀔 때마다 그 날 행을 맨 위로 옮긴다(WP-3699). 같은 날을 다시 골라도(「오늘」) anchor 는 새 객체라 다시 옮긴다.
  // 일정·마감·캘린더 목록은 따로 오고 일부는 실패할 수도 있어, 행이 갖춰질 때까지는(실패한 조회를 다시 받아 늦게 채워질 때도) 다시 맞춘다.
  // 다 갖춰졌거나 그사이 사람이 스크롤했으면 끝 — 그 뒤로 다시 받거나 일정이 바뀌어도 읽던 자리를 그대로 둔다.
  const rootRef = useRef<HTMLDivElement>(null)
  // top 은 우리가 맞춰 둔 스크롤 위치 — 스크롤 이벤트 때 이 값과 다르면 사람이 움직인 것이다.
  const placed = useRef<{ anchor: Date | null; top: number; done: boolean }>({ anchor: null, top: 0, done: false })
  useLayoutEffect(() => {
    const root = rootRef.current
    if (!root) return
    if (placed.current.anchor === anchor && placed.current.done) return
    const spot = agendaStartRows(rows, anchor)
    if (spot) {
      const rect = (i: number) => root.children[i].getBoundingClientRect()
      const lastBottom = rect(spot.last).bottom
      const start = spot.starts.find((i) => lastBottom - rect(i).top <= root.clientHeight) ?? spot.starts[spot.starts.length - 1]
      root.scrollTop += rect(start).top - root.getBoundingClientRect().top
    }
    placed.current = { anchor, top: root.scrollTop, done: complete && rows.length > 0 }
  })
  const onScroll = () => {
    const root = rootRef.current
    if (root && Math.abs(root.scrollTop - placed.current.top) > 1) placed.current.done = true
  }

  return (
    // 루트가 스스로 세로 스크롤한다(WP-1662) — 부모(페이지 본문)가 고정 높이에 overflow-hidden 으로 잘라 내므로,
    // 높이 제한 없이 행 전체만큼 늘어나면 화면 아래 일정에 닿을 수 없다. 모바일 목록(MobileAgendaView) 루트와 같은 방식 —
    // flex-1 로 남은 높이만 차지해(오류 띠가 위에 떠도) min-h-0 로 줄어들 수 있게 하고 넘치는 만큼 스스로 스크롤한다.
    <div ref={rootRef} onScroll={onScroll} data-testid="calendar-view-agenda" data-opener-area="list" className="flex min-h-0 flex-1 flex-col divide-y overflow-y-auto">
      {rows.length === 0 && !loaded && loading ? (
        // 아직 받는 중 — 빈 칸으로 두면 일정이 없는지 오는 중인지 알 수 없다(06 §A 위젯 스피너)
        <div data-testid="calendar-agenda-loading" role="status" aria-busy="true" className="flex flex-1 items-center justify-center py-16">
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" aria-hidden />
          <span className="sr-only">불러오는 중…</span>
        </div>
      ) : rows.length === 0 ? (
        // 0건을 믿을 수 없는데 받는 중도 아니면(첫 조회 실패) 아무것도 그리지 않는다 — 실패는 페이지가 달력 위 띠로 알린다
        loaded && (
          // 빈 상태 — 맨 텍스트 한 줄이면 이유·다음 행동이 없어 공용 EmptyState(아이콘·제목·설명·새 일정)로 보인다(WP-2466)
          <EmptyState
            icon={CalendarDays}
            title="일정이 없습니다"
            description="이 기간에 표시할 일정이 없습니다."
            grouped
            className="justify-center gap-3 py-16"
            testId="calendar-agenda-empty"
            action={
              onCreate ? (
                <Button size="sm" data-testid="calendar-agenda-empty-new" onClick={onCreate}>
                  <Plus /> 새 일정
                </Button>
              ) : undefined
            }
          />
        )
      ) : (
        rows.map((row) =>
          row.kind === 'event' ? (
            <button
              key={`e-${row.event.id}-${row.event.occurrenceDate ?? 'single'}`}
              data-testid={`calendar-event-${row.event.occurrenceDate ? `${row.event.id}-${row.event.occurrenceDate}` : row.event.id}`}
              onClick={() => onSelectEvent(row.event)}
              className="flex gap-4 px-4 py-3 text-left hover:bg-muted/50 w-full"
            >
              {/* 날짜 */}
              <span className="text-sm text-muted-foreground w-28 shrink-0">
                {format(eventDate(row.event), 'M.d (EEE)', { locale: ko })}
              </span>
              {/* 시간 + 표시 형식 — 종일 이벤트는 '종일' 표시. 캘린더 안 시각은 24시간 HH:mm 하나로(WP-1909) */}
              <EventTimeCell event={row.event} />
              {/* 색 점 — effectiveColor 기반. 거절한 일정(WP-2149)은 점을 흐리게 */}
              <span
                className={`size-2 rounded-full shrink-0 self-center ${resolvePalette(eventDisplayColor(row.event)).dotClass} ${isDeclinedByMe(row.event) ? 'opacity-50' : ''}`}
                aria-hidden="true"
              />
              {/* 제목 — 거절한 일정(WP-2149)은 흐린 글자색 + 「거절」 배지 + 제목 취소선(모바일 목록과 같은 규칙) */}
              <span className={`min-w-0 flex-1 break-words text-sm font-medium ${isDeclinedByMe(row.event) ? 'text-muted-foreground' : ''}`}>
                <DeclinedTitle declined={isDeclinedByMe(row.event)} variant="plain">
                  {row.event.title}
                </DeclinedTitle>
              </span>
            </button>
          ) : (
            <button
              key={`d-${row.marker.issueId}`}
              data-testid={`calendar-issue-due-${row.marker.issueId}`}
              onClick={() => onSelectIssue(row.marker)}
              className="flex gap-4 px-4 py-3 text-left hover:bg-muted/50 w-full"
            >
              {/* 날짜 */}
              <span className="text-sm text-muted-foreground w-28 shrink-0">
                {format(new Date(`${row.marker.dueDate.slice(0, 10)}T00:00:00`), 'M.d (EEE)', { locale: ko })}
              </span>
              {/* 이슈 마감 표식 — 일정과 구분 */}
              <span className="text-sm text-muted-foreground w-16 shrink-0">마감</span>
              {/* 깃발 아이콘 + 제목 — 띄어쓰기 없는 긴 제목도 칸 안에서 줄바꿈한다(WP-3540). flex 안의 맨 글은 최소 폭이 줄지 않아 span 으로 감싼다. */}
              <span className="flex min-w-0 flex-1 items-center gap-1 text-sm font-medium">
                <Flag className="size-3 shrink-0 text-primary" aria-hidden="true" />
                <span className="min-w-0 break-words">
                  {row.marker.projectKey}-{row.marker.number} {row.marker.title}
                </span>
              </span>
            </button>
          ),
        )
      )}
    </div>
  )
}

/**
 * 시간 칸 — 시각 아래에 표시 형식 이름을 작은 둘째 줄로 붙인다(WP-2928).
 * 기본(다른 용무 중)이면 이름이 없어 한 줄이고, 칸 폭(w-16)은 그대로라 색 점·제목 열이 모든 행에서 같은 자리에 선다.
 */
function EventTimeCell({ event }: { event: CalendarEvent }) {
  const showAs = showAsLabel(event.showAs)
  return (
    <span className="text-sm text-muted-foreground w-16 shrink-0">
      {event.allDay ? '종일' : formatLocalClockTime24(event.startsAt)}
      {showAs && (
        <span data-testid="agenda-show-as" className="block text-xs leading-snug break-keep">
          {showAs}
        </span>
      )}
    </span>
  )
}
