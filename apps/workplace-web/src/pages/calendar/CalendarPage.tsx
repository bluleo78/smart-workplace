import { addDays, addMonths, format, isSameMonth, startOfDay, startOfMonth } from 'date-fns'
import { ChevronDown, Plus } from 'lucide-react'
import { startTransition, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'

import { calendarApi } from '@/api/calendar'
import { membersApi } from '@/api/members'
import { useRegisterAiScreenContext } from '@/components/ai/screen-context/useAiScreenContext'
import {
  CalendarCreateEventDialog,
  type CalendarCreateEventDialogHandle,
} from '@/components/calendar/CalendarCreateEventDialog'
import { CalendarDesktopHeader } from '@/components/calendar/CalendarDesktopHeader'
import { CalendarEditDialog } from '@/components/calendar/CalendarEditDialog'
import { CalendarSidebar } from '@/components/calendar/CalendarSidebar'
import { CalendarTagDeleteDialog } from '@/components/calendar/CalendarTagDeleteDialog'
import { CalendarTagEditDialog } from '@/components/calendar/CalendarTagEditDialog'
import { EventDialog } from '@/components/calendar/EventDialog'
import { MobileMiniCalendarPanel } from '@/components/calendar/MobileMiniCalendarPanel'
import { RecurrenceScopeDialog } from '@/components/calendar/RecurrenceScopeDialog'
import { TagFeedDialog } from '@/components/calendar/TagFeedDialog'
import { AgendaView } from '@/components/calendar/views/AgendaView'
import { eventKey } from '@/components/calendar/views/eventKey'
import { MobileAgendaView } from '@/components/calendar/views/MobileAgendaView'
import { MonthView } from '@/components/calendar/views/MonthView'
import { DayView, WeekView, WorkWeekView } from '@/components/calendar/views/WeekView'
import { Page } from '@/components/layout/Page'
import { CALENDAR_SIDEBAR_DEFAULT_WIDTH } from '@/components/layout/sidebarWidth'
import { LoadErrorState } from '@/components/LoadErrorState'
import { MobileSidebarSheet } from '@/components/mobile/MobileSidebarSheet'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { calendarQueryRanges, holidayDateKey, holidayEndDateKey, initialCalendarView } from '@/hooks/calendarInitialRange'
import { useAgendaChunks } from '@/hooks/queries/useAgendaChunks'
import { useCalendarEvent, useCalendarEvents } from '@/hooks/queries/useCalendarEvents'
import {
  useDeleteEvent,
  useUpdateEvent,
} from '@/hooks/queries/useCalendarMutations'
import { useCalendars, useCreateCalendar, useDeleteCalendar, useResetCalendarEvents, useUpdateCalendar } from '@/hooks/queries/useCalendars'
import {
  useCalendarTags,
  useCreateCalendarTag,
  useDeleteCalendarTag,
  useUpdateCalendarTag,
} from '@/hooks/queries/useCalendarTags'
import { useHolidays } from '@/hooks/queries/useHolidays'
import { useMyIssueDues } from '@/hooks/queries/useMyIssueDues'
import { useAuth } from '@/hooks/useAuth'
import { currentRestoreTarget } from '@/hooks/useDialogFocusRestore'
import { useHistoryParam } from '@/hooks/useHistoryParam'
import { useHorizontalSwipe } from '@/hooks/useHorizontalSwipe'
import { useIsMobile } from '@/hooks/useIsMobile'
import { useLastPresent } from '@/hooks/useLastPresent'
import { useLatestLayout } from '@/hooks/useLatest'
import { focusRow } from '@/hooks/useListFocusRescue'
import { useMinuteNow } from '@/hooks/useMinuteNow'
import { useNeighborFocusAfterDelete } from '@/hooks/useNeighborFocusAfterDelete'
import { useResetOnChange } from '@/hooks/useResetOnChange'
import { focusLostOrDetached } from '@/hooks/useRestoreFocusOnExit'
import { buildCalendarContext } from '@/lib/aiScreenContext/builders/calendar'
import { isNotFoundOrForbiddenError } from '@/lib/api-error'
import { busyDestructiveProps } from '@/lib/busyControl'
import {
  CALENDAR_VIEWS,
  type CalendarLayers,
  calendarStepUnit,
  eventsOnDay,
  isEventVisible,
  loadLayers,
  markedDays,
  saveLastView,
  saveLayers,
  screenRange,
  toggleCalendar,
  visibleRange,
  workWeekDays,
  workWeekNewStart,
} from '@/lib/calendar'
import { duesWithinLoaded } from '@/lib/calendarAgenda'
import { CONFIRM_DELETE_DIALOG_TESTID, keepPendingWhileFocused } from '@/lib/calendarFocusRestore'
import { canMoveEvent, type MovedRange, moveRequestBody } from '@/lib/calendarMove'
import { isOtherOccurrence } from '@/lib/calendarOccurrence'
import { eventsInRange } from '@/lib/calendarRange'
import { RECURRING_TAGS_NOTE } from '@/lib/calendarTag'
import { isEventConflict } from '@/lib/eventConflict'
import { hasAnyOpenMark, parseId, readOpenMark } from '@/lib/historyParam'
import { failedWithoutData } from '@/lib/queryFailure'
import { isSameRRule } from '@/lib/recurrence'
import { cn } from '@/lib/utils'
import type {
  Calendar,
  CalendarEvent,
  CalendarEventRequest,
  CalendarRequest,
  CalendarTag,
  CalendarTagRequest,
  CalendarViewType,
  EditScope,
  IssueDueMarker,
} from '@/types/calendar'

/** 주·작업주·일 보기의 그 날 종일 칸 — gridcell 이 아니라 role=group(data-move-kind="day")이다(WP-2669). 「+N」 팝오버와 여러 날 막대(WP-3611)가 함께 쓴다. */
function allDayCell(day: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-move-kind="day"][data-move-day="${day}"]`)
}

/**
 * 「+N」 팝오버 안 칩으로 일정 창을 열었으면 그 날의 「+N」 단추를 연 요소로 삼는다(WP-2606 리뷰 후속).
 * 팝오버는 포털이라 일정 창이 열리며 닫히면 칩이 DOM 에서 사라지고 칸(gridcell)에도 속하지 않아 초점이 갈 곳이 없다 — 단추는 칸 안에 있다.
 */
function openerOutsidePopover(el: HTMLElement | null): HTMLElement | null {
  const day = el?.closest<HTMLElement>('[data-more-popover]')?.dataset.morePopover
  if (day == null) return el
  // 단추가 없으면(그 사이 일정이 줄어 「+N」 이 사라짐) 그 날짜 칸으로 — 칩은 포털 안이라 곧 사라지고 칸에도 속하지 않는다.
  return (
    document.querySelector<HTMLElement>(`[data-more-trigger="${day}"]`) ??
    document.querySelector<HTMLElement>(`[role="gridcell"][data-move-day="${day}"]`) ??
    // 주·작업주·일 보기 종일 칸은 gridcell 이 아니라 따로 찾는다(WP-2669).
    allDayCell(day) ??
    el
  )
}

/**
 * 칩이 그 칸의 것인지 — 여러 날 종일 막대는 날짜 칸 밖 겹층에 있어, 막대가 적어 둔 날(data-opener-day)이 칸의 날과 같으면 그 칸의 칩으로 본다(WP-3611).
 * 앞 주에서 이어진 막대도 보이는 첫날을 적어 두므로, 연 칩(opener)도 이어진 막대였을 때만 받는다 — 아니면 그 주 첫날에 걸친 앞 회차로 초점이 간다.
 */
function chipBelongsToArea(chip: HTMLElement, area: HTMLElement, opener: HTMLElement | null): boolean {
  if (area.contains(chip)) return true
  const { openerDay, continuesBefore } = chip.dataset
  return openerDay != null && openerDay === area.dataset.moveDay && continuesBefore === opener?.dataset.continuesBefore
}

/**
 * 저장으로 칩이 다시 그려져 바뀐 경우(「이후 모든 일정」은 일정 id 가 새로 생긴다) 연 칸 안에서 같은 일정의 칩을 찾는다.
 * 칸 밖(날짜를 옮긴 경우)의 같은 일정 칩은 다른 회차일 수 있어 고르지 않고 칸으로 폴백한다. 칩 test id 는 일정 id 로 시작하고 반복 회차는 뒤에 날짜가 붙는다.
 * 목록 루트(data-opener-area="list" — 날짜 구분 없이 모든 회차가 든다)는 찾는 범위에서 뺀다 — 넣으면 화면 밖 다른 회차(예: 첫 회차)로 초점이 간다.
 * 목록 루트는 칩이 사라졌을 때의 초점 폴백(OPENER_AREA_SELECTOR)으로만 쓴다.
 * opener: 연 칩(DOM 에서 빠졌어도 된다) — 막대를 가릴 때 쓴다.
 * followMoved: 단일 일정이면 같은 id 의 칩이 곧 그 일정이라, 연 칸에 없으면 날짜를 옮겨 간 칸의 칩을 고른다(WP-3559).
 */
function findSameEventChip(
  eventId: number | null,
  areas: HTMLElement[],
  opener: HTMLElement | null,
  followMoved: boolean,
): HTMLElement | null {
  if (eventId == null) return null
  const scopes = areas.filter((a) => a.isConnected && a.dataset.openerArea !== 'list')
  const chips = Array.from(
    document.querySelectorAll<HTMLElement>(`[data-testid="calendar-event-${eventId}"], [data-testid^="calendar-event-${eventId}-"]`),
  )
  return chips.find((c) => scopes.some((a) => chipBelongsToArea(c, a, opener))) ?? (followMoved ? chips[0] : null) ?? null
}

/** 일정 칩이 든 칸 — 월 보기 날짜 칸(gridcell)·주간 보기 날짜 열(data-move-day)·목록(데스크톱 목록 루트·모바일 날짜 묶음의 data-opener-area). 칩이 사라져도 초점을 받을 자리(WP-2606). */
const OPENER_AREA_SELECTOR = '[role="gridcell"], [data-move-day], [data-opener-area]'

/**
 * 연 요소를 품은 칸들(안쪽부터) — 칩이 사라져도 초점을 받을 자리(WP-2606). 칩이 아직 DOM 에 있을 때 불러야 한다.
 * 딥링크로 연 일정은 연 칩이 없어 칸도 없다. 연 요소 자신이 칸일 수 있다(「+N」 단추가 없어 날짜 칸으로 폴백한 경우) — 자신부터 걷는다.
 * 여러 날 종일 막대는 날짜 칸 밖 겹층에 있어 조상에 칸이 없다 — 막대가 적어 둔 날(data-opener-day)의 종일 칸부터 걷는다(WP-3611).
 */
function openerAreas(opener: HTMLElement | null): HTMLElement[] {
  const areas: HTMLElement[] = []
  const day = opener?.dataset.openerDay
  const start = day ? allDayCell(day) : opener
  for (let a = start?.closest<HTMLElement>(OPENER_AREA_SELECTOR); a; a = a.parentElement?.closest<HTMLElement>(OPENER_AREA_SELECTOR)) {
    areas.push(a)
  }
  return areas
}

/** 딥링크 조회가 일시 오류로 실패했을 때의 토스트 id(WP-2764) — 같은 실패가 겹쳐 쌓이지 않게 한다. */
const DEEPLINK_TRANSIENT_TOAST_ID = 'calendar-deeplink-transient'

// 월·주·작업주·일 보기 컴포넌트 — 목록(agenda)은 모바일·데스크톱이 따로 그린다.
const GRID_VIEWS = { month: MonthView, workweek: WorkWeekView, week: WeekView, day: DayView }

/** 새 일정 창 열림 플래그 스토어 — 페이지 상태 대신 쓴다(바뀌어도 페이지가 다시 그려지지 않고, 구독한 CalendarAiContext 만 다시 그린다). */
function createFlagStore() {
  let value = false
  const listeners = new Set<() => void>()
  return {
    get: () => value,
    set: (next: boolean) => {
      if (value === next) return
      value = next
      listeners.forEach((l) => l())
    },
    subscribe: (l: () => void) => {
      listeners.add(l)
      return () => {
        listeners.delete(l)
      }
    },
  }
}

/**
 * WP-54: 캘린더 화면 컨텍스트 등록 — 보기·기간·일정 수 + 열린 일정(다이얼로그) + 새 일정 창 열림. 아무것도 그리지 않는다.
 * 새 일정 창 열림(creating)을 이 컴포넌트가 구독해, 열릴 때 페이지(월 보기)가 아니라 이것만 다시 그려진다(WP-2544).
 */
function CalendarAiContext({
  view,
  from,
  to,
  count,
  editing,
  creatingStore,
}: {
  view: CalendarViewType
  from: string
  to: string
  count: number | undefined
  editing: CalendarEvent | null
  creatingStore: ReturnType<typeof createFlagStore>
}) {
  const creating = useSyncExternalStore(creatingStore.subscribe, creatingStore.get)
  const screenContext = useMemo(
    () =>
      buildCalendarContext({
        view,
        from,
        to,
        count,
        creating,
        editing: editing
          ? {
              id: editing.id,
              masterEventId: editing.masterEventId ?? null,
              title: editing.title,
              startsAt: editing.startsAt,
              endsAt: editing.endsAt,
              allDay: editing.allDay,
              location: editing.location,
              calendarName: editing.calendarName,
              myRsvpStatus: editing.myRsvpStatus ?? null,
              occurrenceDate: editing.occurrenceDate ?? null,
            }
          : null,
      }),
    [view, from, to, count, creating, editing],
  )
  useRegisterAiScreenContext(screenContext)
  return null
}

/** 삭제 범위에 열린 회차(open)가 드는가(WP-3493) — 전체는 모두, 「이후 모든」은 대상 회차 시각부터, 그 밖(이 일정·단일)은 같은 회차만. */
function isDeletedBy(open: CalendarEvent, target: CalendarEvent, scope?: EditScope): boolean {
  if (scope === 'ALL') return true
  if (scope === 'THIS_AND_FOLLOWING' && open.occurrenceDate != null && target.occurrenceDate != null) {
    return new Date(open.occurrenceDate).getTime() >= new Date(target.occurrenceDate).getTime()
  }
  return eventKey(open) === eventKey(target)
}

/**
 * 늦게 성공한 저장을 지금 열린 일정(open)에 반영한 새 일정(WP-3493 리뷰 후속) — 이어 줄 수 없으면 null 이고, 그 창의 저장은 충돌(409)로 막힌다.
 * 서버가 다음 저장에서 견줄 행의 응답일 때만 이어 준다: 「이 일정만」은 응답 id 가 달라도 그 회차의 행이고, 「전체」로 시작 시각이나
 * 반복 규칙을 바꿨으면 열린 회차 자체가 낡은 것이다. 태그를 바꾼 저장도 잇지 않는다 — 여기서 만드는 일정에는 태그를 옮기지 않아,
 * 이어 주면 열린 창이 앞 저장의 태그를 모른 채 남는다. 응답의 시각은 시리즈 첫 회차의 것이라 보낸 내용(body)에서 가져온다.
 */
function withSavedEdit(
  open: CalendarEvent,
  { target, body, scope }: { target: CalendarEvent; body: CalendarEventRequest; scope?: EditScope },
  updated: CalendarEvent,
): CalendarEvent | null {
  if (body.tagIds !== undefined) return null
  const sameEvent = eventKey(open) === eventKey(target)
  if (scope === 'THIS' ? !sameEvent : updated.id !== open.id) return null
  const time = (iso: string) => new Date(iso).getTime()
  if (scope !== 'THIS') {
    if (!isSameRRule(updated.recurrenceRule, target.recurrenceRule, target.startsAt)) return null
    if (open.occurrenceDate != null && time(body.startsAt) !== time(target.startsAt)) return null
  }
  return {
    ...open,
    title: body.title,
    description: body.description,
    // 다른 회차가 열려 있으면 그 회차의 시작을 두고 바뀐 길이만 옮긴다.
    startsAt: sameEvent ? body.startsAt : open.startsAt,
    endsAt: sameEvent ? body.endsAt : new Date(time(open.startsAt) + time(body.endsAt) - time(body.startsAt)).toISOString(),
    allDay: body.allDay,
    location: body.location,
    color: body.color,
    reminderMinutes: body.reminderMinutes,
    calendarId: body.calendarId ?? open.calendarId,
    showAs: body.showAs ?? open.showAs,
    updatedAt: updated.updatedAt,
  }
}

/** 캘린더 페이지 — 뷰 전환·날짜 네비·일정 CRUD + 캘린더 컨테이너 CRUD + 필터를 통합 관리. */
export function CalendarPage() {
  const navigate = useNavigate()
  const location = useLocation()
  // 일정 상세 = URL ?eventId(상태의 단일 원천, WP-208). 일정 클릭은 push → 시스템 뒤로가기가 다이얼로그만 닫는다.
  // 알림·홈 딥링크(#659)와 같은 키 — 예전처럼 소비 후 replace 로 지우지 않는다(뒤로가기·forward 가 다이얼로그를 여닫는다).
  const [searchParams, setSearchParams] = useSearchParams()
  const eventParam = useHistoryParam('eventId', { clear: ['occurrence'] })
  const eventIdParam = parseId(eventParam.value)
  // 새 일정 딥링크(?new=true) — 홈 대시보드 "오늘 일정" 위젯 빈 상태 CTA(#653) 등에서 진입.
  const deepLinkNew = searchParams.get('new') === 'true'
  // 새 일정 딥링크가 미리 담을 참석자의 username(WP-1767) — 사람 카드의 「일정 잡기」가 넘긴다.
  const deepLinkAttendee = searchParams.get('attendee')
  // 노트 하단 연결 일정 링크(WP-1703)가 싣는 회차 시작 시각 — 있으면 마스터 대신 그 회차를 연다.
  const occurrenceParam = searchParams.get('occurrence')
  // 표시 설정·마지막 보기는 사용자·워크스페이스별 저장(WP-701). 캘린더 화면은 로그인 뒤에만 열리므로 user 가 있다.
  const { user, activeTenant } = useAuth()
  // 표시 설정 저장 주체 — 렌더마다 새 객체가 되면 이를 쓰는 사이드바 토글 핸들러의 useCallback 이 흔들려 메모가 무용지물이 되므로(WP-2799),
  // 값(user·테넌트)이 같을 때는 참조를 유지한다.
  const storageOwner = useMemo(
    () => ({ userId: user?.id ?? 0, tenantId: activeTenant?.tenantId ?? null }),
    [user?.id, activeTenant?.tenantId],
  )
  // 모바일(<lg): 오늘/‹/› 와 뷰 전환(단일 select)을 헤더 아래 도구 줄로 내린다(U2-5) — 390px 헤더에선 제목이 잘린다.
  const isMobile = useIsMobile()
  // 첫 보기 — 마지막으로 쓴 보기(WP-948), 없으면 모바일은 일정 목록(WP-136: 월 칩이 두세 글자로 잘려 읽히지 않음), 데스크톱은 월.
  // 마운트 때 한 번만 정한다. 렌더 중 판정이라 나머지 화면과 같은 스냅샷을 쓴다(WP-1966).
  const [view, setViewState] = useState<CalendarViewType>(
    () => initialCalendarView(storageOwner, isMobile),
  )
  // 사용자가 보기를 바꾸면 지금 화면 종류(데스크톱·모바일)의 마지막 보기로 기억한다(WP-948).
  const setView = (next: CalendarViewType) => {
    setViewState(next)
    saveLastView(storageOwner, isMobile, next)
  }
  // 모바일 이동 버튼 — 44×44 터치 타깃. 데스크톱은 기본 크기(sm) 그대로.
  const navBtnClass = isMobile ? 'h-11 min-w-11 px-3' : undefined
  // 데스크톱 ‹ › 는 폭이 29.6px 로 모자라 w-8(32px)로 맞춘다(WP-3142, 높이는 sm 단추의 32px 그대로).
  const arrowBtnClass = isMobile ? 'h-11 w-11 px-0 text-lg' : 'w-8 px-0'
  const [anchor, setAnchor] = useState(() => startOfDay(new Date()))
  // 사이드바 작은 달력에서 고른 날 — 지금 anchor 와 같은 객체일 때만 「사람이 고른 날」이다. 달을 넘기거나 「오늘」을 누르면 anchor 가 바뀌어 저절로 풀린다(WP-3699, changeView).
  const [pickedAnchor, setPickedAnchor] = useState<Date | null>(null)
  // 모바일 목록 보기 = 일정 목록(MobileAgendaView, 무한 불러오기). 데스크톱 목록은 기존 AgendaView 그대로.
  const mobileAgenda = isMobile && view === 'agenda'
  // 지금 시각 — 목록은 지금 선·흐림 때문에 분 단위, 다른 모바일 보기는 헤더 연도 라벨만 쓰므로 날짜 단위(새해 경계 갱신), 데스크톱은 멈춤.
  const { now, resumeCount } = useMinuteNow(mobileAgenda ? 'minute' : isMobile ? 'day' : null)
  const todayKey = startOfDay(now).getTime()
  // 월 뷰는 메모돼 있으므로 오늘 날짜가 바뀔 때만 숫자 키를 바꾼다. 데스크톱은 useMinuteNow 가 멈춰 있어
  // 부모가 먼저 다시 그려질 때 현재 날짜를 읽고, 모바일은 일 단위 hook 이 자정·앱 복귀를 따라간다(WP-2799).
  const viewTodayKey = startOfDay(isMobile ? now : new Date()).getTime()
  // 자정 따라가기(아래 렌더 중 판정) 기록 — 마지막으로 확인한 오늘·화면 복귀 횟수, 스크롤 중이라 따라가지 않고 남긴 (지난) 오늘(stale).
  const [follow, setFollow] = useState<{ todayKey: number; resumeCount: number; stale: number | null }>({
    todayKey,
    resumeCount,
    stale: null,
  })
  // 모바일 헤더 미니 달력(WP-136) — 펼침 여부와 패널이 보여 주는 달(패널 안 ‹ › 는 본문 anchor 를 움직이지 않는다).
  const [miniOpen, setMiniOpen] = useState(false)
  // 패널을 닫을 때 포커스를 돌려줄 제목 버튼 — 날짜 선택·Esc 로 패널이 사라져도 포커스가 body 로 빠지지 않게.
  const titleToggleRef = useRef<HTMLButtonElement>(null)
  // 일정 창을 연 요소(WP-2604) — EventDialog 가 최종 닫힘에서 초점을 돌려줄 대상. openEdit 에서 기억한다.
  const openerRef = useRef<HTMLElement | null>(null)
  // 두 번째 단계(범위 선택·삭제 확인)가 성공해 일정 창이 닫힌 뒤 초점을 돌려줄 대상 — 성공 순간 연 칩과 그 칩을 품은 칸들(안쪽부터)을 옮겨 담고, 돌려줬거나 사용자가 옮겼으면 비운다.
  // eventId: 저장으로 바뀐 일정의 id(삭제면 없음) — 「이후 모든 일정」처럼 id·회차가 바뀌어 연 칩이 사라져도 새 칩을 다시 찾는다.
  // followMoved: 단일 일정 저장이면 참 — 날짜를 옮겨 다른 칸에 그려진 칩도 찾는다(WP-3559).
  // given: 우리가 초점을 준 요소 — 목록이 갱신되며 그 요소가 사라질 때까지 지켜보기 위해 기억한다.
  const pendingRestore = useRef<{
    el: HTMLElement | null
    areas: HTMLElement[]
    eventId: number | null
    followMoved: boolean
    given: HTMLElement | null
  } | null>(null)
  // pendingRestore 를 거두는 함수(사용자 입력 감시 해제 포함) — 새 성공·페이지 이탈 때 부른다.
  const forgetPending = useRef<(() => void) | null>(null)
  // 새 일정 창은 CalendarCreateEventDialog 가 상태를 갖는다(WP-2544) — 페이지는 핸들만 들고, 열림은 AI 컨텍스트용 스토어로만 알린다.
  // 기존 일정은 URL 이 열림을 정한다.
  const [createHandle, setCreateHandle] = useState<CalendarCreateEventDialogHandle | null>(null)
  const [creatingStore] = useState(createFlagStore)
  // 마지막으로 연 일정 스냅숏 — 반복 회차는 마스터 id 를 공유해 URL(eventId)만으로는 회차 날짜를 알 수 없다.
  // 다이얼로그가 닫힌 뒤에도 남겨 두어 범위 선택·삭제 확인 다이얼로그가 읽는다.
  const [editing, setEditing] = useState<CalendarEvent | null>(null)
  // WP-2745: openEdit 이 다른 일정(from 주소에서 id 로)을 열었으나 주소 전이가 아직 안 닿은 사이를 가리키는 기록.
  // setEditing 은 동기로 커밋되고 ?eventId 는 라우터 전이로 나중에 커밋돼, 그 사이 한 렌더에서 editing.id !== eventIdParam 이 된다.
  // 그 렌더가 재조회(needFetch)를 켜면 캐시된 앞 일정이 editing 을 되돌려 누른 일정이 덮인다 — 이 기록이 그 첫 갈래만 막는다.
  const [pendingOpen, setPendingOpen] = useState<{ id: number; from: number | null } | null>(null)
  // 다시 연 일정(of)에 늦게 성공한 앞 저장을 반영한 것(WP-3493 리뷰 후속) — 다음 저장의 버전과, 폼에서 손대지 않은 칸의 새 값이다.
  // editing 을 바꾸지 않고 따로 둔다 — editing 이 새 객체가 되면 EventDialog 가 폼을 초기화해 쓰던 내용이 사라진다.
  const [savedEdit, setSavedEdit] = useState<{ of: CalendarEvent; saved: CalendarEvent } | null>(null)
  // 지금 열린 대상(WP-3493) — 늦게 온 응답의 처리기는 보낼 때의 렌더 값을 쥐고 있어 ref 로 최신 값을 본다.
  // close 는 삭제 성공과 삭제·범위 수정의 충돌이 쓴다 — 지워졌거나 모양이 바뀐 일정의 창은 다시 연 히스토리 항목이어도 닫아야 한다.
  const openTargetRef = useLatestLayout({ eventId: eventIdParam, editing, savedEdit, close: eventParam.close })
  // 일정 창을 몇 번째로 열었는가(WP-3493) — 같은 일정·회차를 다시 열면 주소가 그대로일 수 있어 이 값으로만 가른다.
  const openingSeqRef = useRef(0)
  // 도는 중인 일정 삭제(대상·범위별) — 같은 삭제를 두 번 보내지 않는다(WP-3493 리뷰 후속).
  const pendingDeletesRef = useRef(new Map<string, Promise<unknown>>())
  // 화면을 떠난 뒤 온 삭제 응답이 다른 화면의 히스토리를 되돌리지 않게 한다.
  const mountedRef = useRef(false)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])
  // WP-2686: 대화상자가 닫힌 뒤 남는 반복 회차 스냅숏 — ?eventId 만 있는 링크(시리즈)가 그 회차를 다시 쓰지 않게 하는 표식.
  // 「닫힘 = eventId 있음 → 없음 전이」에서 남은 스냅숏이 회차면 켜고, openEdit 으로 다시 열면 끈다. needFetch 가 이 값을 본다.
  const [staleOccurrence, setStaleOccurrence] = useState(false)
  // 마지막으로 회차를 찾으려 한 주소(` eventId : occurrence `) — 못 찾아 마스터로 연 뒤 같은 주소로 되풀이해 찾지 않게 한다.
  // 안 그러면 마스터 스냅숏 + ?occurrence 링크가 needFetch 를 영원히 켜 두어 대화상자가 뜨지 않는다(무한 재조회 방지, WP-2686).
  // 「찾은 회차」에는 기록하지 않고(리뷰 1 — 기록이 남으면 다음 같은 링크가 마스터로 열린다), 닫힘에서 지운다(리뷰 1·4).
  const [searchedOccurrence, setSearchedOccurrence] = useState<string | null>(null)
  // 전이를 가려내기 위한 직전 주소 값 — 렌더 중에 읽어 낡은 회차를 그 자리에서 막는다(WP-2686 리뷰 4 — 아래 렌더 중 조정).
  const prevEventIdRef = useRef(eventIdParam)
  // ?occurrence 소실 전이를 가려내기 위한 직전 occurrence 인자 — 같은 곳에 쓴다(WP-2686 리뷰 3).
  const prevOccurrenceRef = useRef(occurrenceParam)
  // openEdit(칩 클릭)이 남은 ?occurrence 를 지운 전이임을 표시 — 그 직후의 소실은 「낡은 회차」로 보지 않는다(칩이 그 회차라서다).
  const skipOccurrenceDropRef = useRef(false)
  // 스냅숏을 연 히스토리 항목(location.key) — 재조회를 건너뛸 수 있는 자리는 그 항목뿐이다(WP-2686 리뷰 3).
  // 열림 마크는 항목에 남아 있어도 editing 은 모든 항목이 공유한다 — 칩 A 항목에서 앱 안 링크로 회차 B 를 연 뒤
  // A 항목으로 돌아오면, 마크가 있어도 B 는 A 의 스냅숏이 아니다.
  const snapshotKeyRef = useRef<string | null>(null)
  // 그 항목의 열림 마크 idx — location.key 는 state 모드 겹침 push(AI 패널·시트)마다 새로 생겨 같은 항목도 다르게 보인다.
  // 마크 값은 겹침 push 가 state 를 이어받아 그대로라, key 대신 출처를 가리는 축으로 쓴다(WP-2686 반려 3차 지적 1).
  const snapshotMarkRef = useRef<number | null>(null)
  // 그 항목의 주소 인자(이벤트 id·occurrence) — 「같은 항목」 판정은 전이 1회뿐인 직전 key 가 아니라
  // 스냅숏이 기억한 인자와 매 렌더 비교해야 한다(같은 위치의 다음 렌더에서 판정이 반전되지 않게, WP-2686 반려 3차 리뷰 ①).
  const snapshotArgsRef = useRef<{ eventId: typeof eventIdParam; occurrence: typeof occurrenceParam } | null>(null)
  // openEdit 이 주소까지 바꾸는 열기(새 항목 push·?occurrence 삭제 replace) — 스냅숏 커밋과 주소 커밋이 따로 떨어질 수 있어
  // 스냅숏 커밋에선 확정하지 않고 주소가 바뀐 뒤(아래 location.key effect)에 항목 key 로 확정한다.
  // 주소를 안 바꾸는 열기(같은 일정이 이미 열린 상태 → planOpen none)면 아래 effect 가 그대로 확정한다.
  const pendingOpenKeyRef = useRef(false)
  useEffect(() => {
    if (!pendingOpenKeyRef.current) {
      snapshotKeyRef.current = editing ? location.key : null
      snapshotMarkRef.current = editing ? readOpenMark(location.state, 'eventId') : null
      snapshotArgsRef.current = editing ? { eventId: eventIdParam, occurrence: occurrenceParam } : null
    }
    // location.key 는 의도적으로 빼고 쓴다 — 갱신하면 지금 항목을 기억하는 일이 아니라 지금 항목으로 옮기는 일이 된다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing])
  useEffect(() => {
    // openEdit 의 주소 전이가 도착했다 — 방금 연 스냅숏의 항목으로 확정한다(위 effect 는 키를 기다리느라 건너뛴다).
    if (!pendingOpenKeyRef.current) return
    pendingOpenKeyRef.current = false
    snapshotKeyRef.current = editing ? location.key : null
    snapshotMarkRef.current = editing ? readOpenMark(location.state, 'eventId') : null
    snapshotArgsRef.current = editing ? { eventId: eventIdParam, occurrence: occurrenceParam } : null
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 주소(항목)가 바뀔 때만 확정한다
  }, [location.key])
  // 주소 전이를 렌더 중에 잡는다(WP-2686 리뷰 4) — useEffect 로 잡으면 낡은 회차 대화상자가 한 번 그려졌다 닫혀
  // 깜빡임·초점 이동·입력 손실이 생긴다. suspendedId 와 같은 렌더 중 조정이다(전이의 refs 갱신은 아래 effect 가 한다).
  /* eslint-disable react-hooks/refs -- 렌더 중 직전 주소(ref)로만 전이를 가린다: ref 는 재렌더를 못 일으키지만 전이(주소 변화)마다 어차피 다시 그려지므로, 직전 값 읽기에 쓰는 것은 안전하다. */
  // 갱신할 값과 값 비교 — 렌더 중 setState 는 값이 같아도 다시 그리므로(React 19, 렌더 단계 갱신에는 동일값 bailout 이 없다)
  // 두 전이가 같은 값을 되풀이해 set 하면 무한 렌더가 된다. 달라졌을 때만 건넨다.
  const nextStale = editing?.id === eventIdParam && editing.occurrenceDate != null
  // (1) 같은 일정을 유지한 채 ?occurrence 만 없어진 전이 — openEdit(칩 클릭)이 지운 것이면 건너뛴다(방금 누른 칩이 그 회차다).
  //     회차 대화상자를 연 채 앱 안 링크가 ?eventId 로만 바뀐 전이도 낡은 회차로 본다(리뷰 3) —
  //     eventId 가 null 을 거치지 않아 닫힘 분기에 들지 않아 여기서 따로 켠다. 그대로 두면 staleOccurrence 가 안 켜져
  //     회의록 칸까지 붙은 회차 스냅숏이 시리즈 주소에서 그대로 보인다.
  if (
    prevEventIdRef.current != null &&
    prevEventIdRef.current === eventIdParam &&
    prevOccurrenceRef.current != null &&
    occurrenceParam == null &&
    !skipOccurrenceDropRef.current &&
    nextStale !== staleOccurrence
  ) {
    setStaleOccurrence(nextStale)
  }
  // (2) 같은 주소의 새 히스토리 항목 — 칩으로 연 회차가 떠 있는 동안(주소는 ?eventId 뿐이라 소실 전이에 들지 않는다)
  //     열림 마크 없는 앱 안 링크를 받으면 시리즈 링크다(WP-2686 리뷰 2). 칩으로 연 항목은 마크가 있어 여기에 걸리지 않는다.
  //     state 모드 겹침 push(AI 패널·시트)는 표식이 하나라도 단 새 항목이라 실제 주소 이동이 아니고(WP-2686 반려 3차 지적 2),
  //     그 겹침을 지운 pop 은 스냅숏을 연 항목으로 되돌아오는 것이라 둘 다 여기에 걸리지 않는다 —
  //     안 그러면 알림 링크로 연 회차에서 AI 패널만 열었다 닫아도 staleOccurrence 가 켜져 편집 중 마스터로 갈린다.
  if (
    prevEventIdRef.current != null &&
    prevEventIdRef.current === eventIdParam &&
    prevOccurrenceRef.current == null &&
    occurrenceParam == null &&
    // 스냅숏이 아직 안 잡혔을 때(회차 상세가 처음 내려와 editing 이 바뀐 첫 렌더 등)는 비교할 항목이 없다 —
    // 그때 key 차이를 봐 버리면 마크 없는 진입이 「시리즈 링크」로 오투되어 staleOccurrence 가 켜지고,
    // 오탐 재조회 사이클과 창 깜빡임이 생긴다(WP-2686 반려 3차).
    snapshotKeyRef.current != null &&
    snapshotKeyRef.current !== location.key &&
    !hasAnyOpenMark(location.state) &&
    nextStale !== staleOccurrence
  ) {
    setStaleOccurrence(nextStale)
  }
  /* eslint-enable react-hooks/refs */
  // 스냅숏을 연 항목은 위 두 effect(스냅숏·주소 도착)가 기억한다 — 렌더 중 ref 쓰기는 두 번 그려질 때 어긋나기 때문이다.
  // 2단계 다이얼로그(삭제 확인·반복 범위 선택) 동안 EventDialog 만 숨기는 표식 — 그 일정 id.
  // 히스토리는 건드리지 않는다: 바깥(알림·홈)에서 열린 일정은 마크가 없어 닫기가 -1 로 캘린더를 떠나고,
  // 페이지가 언마운트되면 확인 다이얼로그가 뜨지 못해 삭제·수정이 유실된다. 닫기는 2단계가 성공한 뒤에만.
  const [suspendedId, setSuspendedId] = useState<number | null>(null)
  // URL 이 다른 일정·닫힘으로 바뀌면 표식을 푼다(렌더 중 조정) — forward 로 같은 일정에 돌아와도 다시 열린다.
  if (suspendedId != null && suspendedId !== eventIdParam) setSuspendedId(null)
  // 열린 회차(스냅숏)가 주소의 ?occurrence 와 다른 순간인가 — 같은 시리즈 다른 회차로 옮겨 가 다시 찾아야 하는 상태(WP-2682).
  // 반복 회차는 모두 마스터 id 를 같이 쓴다 — id 만으로는 못 가린다. needFetch·dialogOpen·두 번째 단계 취소가 같은 값을 쓴다.
  const otherOccurrence = eventIdParam != null && isOtherOccurrence(editing?.occurrenceDate, occurrenceParam)
  // 같은 주소의 키(` eventId : occurrence `) — 표식이 이 키를 기억·비교한다. 형식을 한 곳에서만 만들 때 표식이 어긋나지 않는다.
  const occurrenceKey = eventIdParam != null && occurrenceParam != null ? `${eventIdParam}:${occurrenceParam}` : null
  // 반대 방향(WP-2686): 열린 쪽이 마스터(occurrenceDate 없음)인데 주소가 ?occurrence 를 가리키면 그 회차를 다시 찾는다 —
  // isOtherOccurrence 는 마스터를 「다르지 않음」으로 보아(WP-2682 — 회차를 못 찾아 마스터로 연 뒤 무한 재조회를 막기 위함)
  // 그대로 두면 마스터 스냅숏이 남은 채 회차 링크를 받아 앞서 본 마스터를 그대로 연다.
  // 마지막으로 찾으려 한 주소와 같으면(찾았거나, 못 찾아 마스터로 연 뒤) 다시 찾지 않는다 — 무한 재조회와 창 영구 닫힘을 막는다.
  const wantsOccurrence =
    occurrenceKey != null &&
    editing != null &&
    editing.id === eventIdParam &&
    editing.occurrenceDate == null &&
    searchedOccurrence !== occurrenceKey
  // 회차를 다시 찾아야 하는 순간(위 어느 경우) — 재조회 동안 앞 스냅숏이 보였다가 결과로 갈려 바뀌지 않게 창을 닫아 둔다.
  const refetchingOccurrence = otherOccurrence || wantsOccurrence
  // WP-2686: ?eventId 진입이 재조회(needFetch)를 기다리는 동안에는 창을 닫힌 채 둔다 —
  // 재조회 중에 남은 스냅숏으로 대화상자가 열리면(응답이 와서 갈아끼워질 때까지 구 회차가 보인다)
  // 「회차 스냅숏을 쓰지 않고 시리즈를 연다」는 수용 기준을 어긴다. 결과가 온 뒤 한 번에 연다(냉 딥링크와 같은 UX).
  // dialogOpen 보다 앞에 선언해야 참조할 수 있다(선언 순서).
  // 링크가 회차 없는 시리즈(?eventId 만)면 남은 회차 스냅숏을 다시 쓰지 않고 시리즈를 다시 찾는다 —
  // 회차 칩(openEdit)은 표식을 꺼뜨리므로 여기에 걸리지 않고, 재조회 결과가 마스터면
  // ` editing?.occurrenceDate != null ` 이 거짓이 되어 이 마지막 조건이 스스로 꺼진다(무한 재조회 방지).
  // 남은 회차 스냅숏이 지금 항목의 것인가 — needFetch 의 마지막 갈래가 재조회를 켤 자리를 정한다(WP-2686 반려 3차 지적 1).
  // 「그 항목」을 key 만으로 가르면 안 된다 — state 모드 겹침 push(AI 패널·시트)는 같은 주소에 새 key 를 하나 더 쌓아
  // 저장 안 한 편집·두 번째 단계(범위 선택·삭제 확인)를 재조회로 날린다. 그래서 ① key 가 같으면(앞으로 가기 포함) 같은 항목,
  // ② 열림 마크 idx 가 같으면 같은 열림 출처(겹침 push 도 state 를 이어받아 마크가 그대로다),
  // ③ 주소 인자가 그대로이고 표식만 단 항목이면 state 모드 겹침 push — 셋 중 하나면 같은 항목으로 본다.
  // 그 밖(마크 없는 새 항목의 앱 안 링크 등)은 다른 항목이라 재조회한다(리뷰 3·2차 지적 2).
  /* eslint-disable react-hooks/refs -- 렌더 중 ref(스냅숏 출처) 비교로 재조회 여부를 정한다: ref 는 재렌더를 못 일으키지만
     전이마다 어차피 다시 그려지므로 직전·스냅숏 값 읽기에 쓰는 것은 안전하다(위 렌더 중 조정과 같다). */
  const snapshotBelongsToItem =
    snapshotKeyRef.current === location.key ||
    (snapshotMarkRef.current != null && snapshotMarkRef.current === readOpenMark(location.state, 'eventId')) ||
    (snapshotArgsRef.current != null &&
      snapshotArgsRef.current.eventId === eventIdParam &&
      snapshotArgsRef.current.occurrence === occurrenceParam &&
      hasAnyOpenMark(location.state))
  // WP-2745: 주소가 열기 전 값(from)을 벗어나면(전이가 닿았거나 다른 곳으로 갔다) 기록을 지운다(렌더 중 조정, suspendedId 와 같은 방식) —
  // 안 지우면 나중에 뒤로 가기로 from 에 돌아왔을 때 재조회가 영구히 막힌다.
  if (pendingOpen != null && eventIdParam !== pendingOpen.from) setPendingOpen(null)
  // 「열기 전이 중」 렌더(editing 은 연 일정, 주소는 아직 from) — 이때의 id 불일치는 재조회 사유가 아니다(pendingOpen 선언부 참고).
  const openInTransit = pendingOpen != null && eventIdParam === pendingOpen.from && editing?.id === pendingOpen.id
  const needFetch =
    eventIdParam != null &&
    ((editing?.id !== eventIdParam && !openInTransit) ||
      refetchingOccurrence ||
      // 남은 회차 스냅숏이 지금 항목의 것이 아닐 때만 다시 찾는다(WP-2686 리뷰 3) —
      // 칩으로 연 항목(스냅숏을 그 항목에서 연다)으로 닫고 앞으로 가면(주소는 ?eventId 뿐이라 시리즈 링크와 같은 모양)
      // 같은 항목이라 재조회하지 않고 그 회차를 다시 연다. 반대로 다른 항목(앱 안 링크)에서 온 회차는 그 항목의 것이 아니다.
      // 열림 마크는 항목에 남아 있어도 editing 은 모든 항목이 공유하므로 마크 유무로는 이걸 가를 수 없다(리뷰 3).
      (staleOccurrence && editing?.occurrenceDate != null && occurrenceParam == null && !snapshotBelongsToItem))
  /* eslint-enable react-hooks/refs */
  // 수정 창 열림 — 새 일정 창은 따로 있어 여기엔 관여하지 않는다.
  // 재조회가 끝나기 전(needFetch)에는 스냅숏이 신뢰받지 않아 열지 않는다 — 결과가 와서 editing 이 갱신되면 그제야 한 번에 연다(WP-2682·WP-2686).
  // WP-2745 리뷰 후속: 열기 전이 중 렌더(openInTransit — editing 은 연 일정, 주소는 아직 앞 일정)에서도 창을 연 채로 둔다 —
  // editing.id === eventIdParam 만 보면 이 렌더에서 창이 한 번 닫혔다 전이가 닿으면 다시 열려 폼이 다시 마운트된다(초점 이동·입력 잃음).
  const dialogOpen =
    eventIdParam != null &&
    (editing?.id === eventIdParam || openInTransit) &&
    suspendedId !== eventIdParam &&
    !needFetch
  // 주소 전이의 refs 갱신과 「닫힘 표식」 정리(WP-2686 리뷰 3·5) — 「낡은 회차」 판정은 위 렌더 중 조정이 했고,
  // 여기서는 다음 전이를 가할 기록만 바꾼다. 표식은 전이를 확정한 뒤(지금 effect)에만 거둔다 —
  // 칩 열기는 스냅숏 바꾸기(동기)와 주소 바꾸기(전이)로 두 번 그려져, 앞 렌더에서 먼저 비우면
  // 뒤 렌더의 실제 소실을 놓치고 칩으로 연 회차가 시리즈로 갈린다(리뷰 2 재발).
  // 닫힘(eventId 있음 → 없음)에는 남은 스냅숏이 「그 일정의 회차」일 때만 표식을 정한다(리뷰 5) —
  // 딥링크 404·권한 없음으로 eventId 가 지워진 자리(스냅숏이 다른 일정)에서는 건드리지 않는다.
  // 건드리지 않는 쪽이 안전하다 — 이미 켜진 표식이 꺼지면 그 뒤의 시리즈 링크가 남은 회차 스냅숏을 그대로 다시 쓴다.
  // 회차 찾기 기록(searchedOccurrence)은 어떤 닫힘에서든 지운다 — 같은 링크를 다음 방문에서 다시 찾는다(리뷰 1·4).
  // openEdit 표식(skipOccurrenceDropRef)은 닫힘·다른 일정 전이에서도 비운다(리뷰 5) —
  // 안 그러면 그 항목에 남은 표식이 다음 소실 전이를 오탐해 회차 스냅숏을 시리즈로 갈린다.
  useEffect(() => {
    const prevEventId = prevEventIdRef.current
    const prevOccurrence = prevOccurrenceRef.current
    prevEventIdRef.current = eventIdParam
    prevOccurrenceRef.current = occurrenceParam
    if (prevEventId != null && eventIdParam == null) {
      if (editing?.id === prevEventId) setStaleOccurrence(editing.occurrenceDate != null)
      setSearchedOccurrence(null)
      skipOccurrenceDropRef.current = false
      return
    }
    if (prevEventId == null || prevEventId !== eventIdParam) {
      skipOccurrenceDropRef.current = false
      return
    }
    if (prevOccurrence == null || occurrenceParam != null) return
    // 같은 일정을 유지한 채 ?occurrence 만 없어진 전이 — 낡은 회차 판정은 렌더 중 조정(1) 이 미리 했고, 표식만 거둔다.
    skipOccurrenceDropRef.current = false
  }, [eventIdParam, occurrenceParam, location.key, editing])
  // 수정 창이 열리면 새 일정 창을 닫는다(WP-2544) — 새 일정을 연 채 브라우저 앞으로 가기로 이전 일정(editing 스냅숏 잔존)이 열려도 두 창이 겹치지 않게.
  // openNew 에서 setEditing(null) 로 막으면 클릭 경로에 페이지 setState 가 들어가 월 보기가 다시 그려지므로, 열림 쪽에서 닫는다.
  useEffect(() => {
    if (dialogOpen) createHandle?.close()
  }, [dialogOpen, createHandle])
  // 반복 회차 수정/삭제 시 scope 선택 다이얼로그 모드(null=닫힘)
  const [scopeMode, setScopeMode] = useState<'edit' | 'delete' | null>(null)
  // scope 선택 전까지 보류하는 수정 body — 폼에서 태그를 바꿨으면 tagIds 도 여기 함께 실려 있다(WP-801)
  const [pendingBody, setPendingBody] = useState<CalendarEventRequest | null>(null)
  // 끌어 옮긴 반복 회차(WP-1328) — 범위를 고를 때까지 보류하는 옮길 일정·바디. 일정 창의 범위 선택(scopeMode·pendingBody)과 따로 둔다:
  // 그쪽 성공 처리는 일정 창을 닫는 히스토리 이동(closeDialog)이라, 창이 없는 끌기에 쓰면 캘린더를 떠날 수 있다.
  const [pendingMove, setPendingMove] = useState<{ event: CalendarEvent; body: CalendarEventRequest } | null>(null)
  // 단일 일정 삭제 확인 다이얼로그 표시 여부
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false)
  // 두 번째 단계(범위 선택·삭제 확인)를 거둔다.
  const closeSecondStep = () => {
    setScopeMode(null)
    setPendingBody(null)
    setConfirmDeleteOpen(false)
  }
  // 두 번째 단계(범위 선택·삭제 확인)가 떠 있는 동안 주소가 재조회(needFetch)를 기다리게 되면 그 단계를 취소한다(렌더 중 조정, WP-2682·WP-2686 리뷰 1) —
  // 남겨 두면 재조회가 editing 을 다른 회차·마스터로 바꾼 뒤 「이 일정만」 저장·삭제가 앞 회차의 내용으로 간다.
  // 회차가 바뀌는 경우(WP-2682)뿐 아니라 남은 회차 스냅숏이 시리즈 주소에 남은 경우(staleOccurrence 경로)도
  // 재조회가 editing 을 바꾸니 같은 취소를 건다 — refetchingOccurrence 만 보면 후자에서 단계가 남아 유실 위험이다(WP-2686 리뷰 1).
  if (needFetch && (suspendedId != null || scopeMode != null || pendingBody != null || confirmDeleteOpen)) {
    setSuspendedId(null)
    closeSecondStep()
  }
  // 회차가 달라 창이 숨으면 닫힘 초점 복원이 앞 회차 칩으로 가지 않게 연 요소 기억을 비운다.
  useEffect(() => {
    if (refetchingOccurrence) openerRef.current = null
  }, [refetchingOccurrence])

  // 캘린더 컨테이너 CRUD 다이얼로그 상태.
  // 편집/추가 창: open + 대상(null=추가). 열 때마다 새 객체라 객체가 곧 「한 번의 열림」이고, 닫아도 대상은 남긴다(WP-3493).
  const [calEdit, setCalEdit] = useState<{ open: boolean; calendar: Calendar | null }>({ open: false, calendar: null })

  // 사이드바 표시 레이어 토글 — localStorage 에서 초기화.
  const [layers, setLayers] = useState<CalendarLayers>(() => loadLayers(storageOwner))

  // 내 캘린더 목록.
  const calendarsQuery = useCalendars()
  const { data: calendars = [] } = calendarsQuery
  // 내 캘린더 id 집합 — filterByCalendar 에서 "내 캘린더인지" 판별.
  const myCalendarIds = useMemo(() => new Set(calendars.map((c) => c.id)), [calendars])
  // 캘린더 삭제 확인 창에 「어디로 옮겨지는지」를 이름으로 보인다.
  const defaultCalendarName = calendars.find((c) => c.isDefault)?.name

  const createCal = useCreateCalendar()
  const updateCal = useUpdateCalendar()
  const deleteCal = useDeleteCalendar()
  // 캘린더·태그를 지운 뒤 초점을 이웃 행에 남긴다(WP-3566)
  const calDeleteFocus = useNeighborFocusAfterDelete()
  // 처리 중인 삭제 — 같은 요청을 두 번 보내지 않게 한다
  const calDeleteBusy = useRef(false)
  const tagDeletes = useRef(new Set<number>())
  const tagDeleteFocus = useNeighborFocusAfterDelete()
  const resetCal = useResetCalendarEvents()
  // 리셋 확인 다이얼로그에 표시할 캘린더(null=닫힘).
  const [resettingCal, setResettingCal] = useState<Calendar | null>(null)
  // 삭제 확인을 기다리는 캘린더 — 편집 창의 「삭제」가 바로 지우지 않고 이 확인을 거친다(WP-1140).
  const [deletingCal, setDeletingCal] = useState<Calendar | null>(null)
  // 확인 창이 닫히는 동안에도 캘린더 이름이 남게 마지막 대상을 든다(WP-3479) — 글에만 쓰고, 열림·확인 처리기는 위의 살아 있는 상태를 본다.
  const shownResettingCal = useLastPresent(resettingCal)
  const shownDeletingCal = useLastPresent(deletingCal)

  // 태그 관리 다이얼로그 — 모바일 ☰ 시트 밖(이 페이지)에서 열어야 시트가 닫혀도 남는다(WP-578·714).
  const createTag = useCreateCalendarTag()
  const updateTag = useUpdateCalendarTag()
  const deleteTag = useDeleteCalendarTag()
  const { data: allTags = [] } = useCalendarTags()
  // 만들기/수정 다이얼로그: open + 수정 대상(null=만들기)
  const [tagEdit, setTagEdit] = useState<{ open: boolean; tag: CalendarTag | null }>({ open: false, tag: null })
  // 지우기 확인 대상(null=닫힘)
  const [deletingTag, setDeletingTag] = useState<CalendarTag | null>(null)
  // 구독 주소 창 대상 id — 태그 객체가 아니라 id 를 들고 목록의 최신 태그를 읽어, 발급·폐기로 hasFeed 가 바뀌면 창이 따라가게 한다
  const [feedTagId, setFeedTagId] = useState<number | null>(null)
  const feedTag = allTags.find((t) => t.id === feedTagId) ?? null

  // anchor·view 변경 시에만 from/to 재계산
  const { from, to } = useMemo(() => visibleRange(view, anchor), [view, anchor])
  // 모바일 목록은 청크 조회(useAgendaChunks)가 따로 하므로 본문 범위 조회를 끈다(달 범위를 헛되이 받지 않게).
  const eventsQuery = useCalendarEvents(from, to, { enabled: !mobileAgenda })
  const { data: events = [] } = eventsQuery
  // 내게 할당된 이슈 마감일을 같은 가시 범위로 조회해 읽기전용 오버레이.
  const issueDuesQuery = useMyIssueDues(from, to, { enabled: !mobileAgenda })
  const { data: issueDues = [] } = issueDuesQuery
  // 쉬는 날 색·공휴일 이름(WP-3033) — 보이는 범위의 공휴일. 조회 범위의 to 는 배타 끝(다음 날 00:00)이라
  // 서버의 포함 범위(yyyy-MM-dd)로 보낼 땐 하루를 빼 마지막 보이는 날로 맞춘다(holidayEndDateKey).
  // 모바일 목록은 본문 범위(달)가 아니라 청크로 이어 불러오는 범위를 쓴다 — 시작일(anchor)부터 최대 청크(12개 = 360일,
  // 서버 1년 제한 안)까지 한 번에 받아 키를 고정한다. 청크마다 범위를 늘리면 키가 바뀌어 이미 칠한 공휴일이 한 틱 비는 깜박임이 생긴다.
  // 공휴일 범위 — 첫 진입 미리 요청과 같은 함수로 정한다. 보기·기준일·폭이 같으면 다시 계산하지 않는다
  const holidayRange = useMemo(() => calendarQueryRanges(view, anchor, isMobile).holidays, [view, anchor, isMobile])
  const holidays = useHolidays(holidayRange.from, holidayRange.to)
  // 화면에 그리는 범위 조회 — 이슈 마감 레이어를 꺼 두었으면 그리지 않는 데이터라 실패를 알리지도, 받기를 기다리지도 않는다(WP-2466).
  const rangeQueries = layers.issueDues ? [eventsQuery, issueDuesQuery] : [eventsQuery]
  // 본문 범위 조회 중 첫 조회에 실패한 것(WP-865) — 일정·이슈 마감 어느 쪽이든 빠진 채 「없음」으로 보이지 않게 달력 위에 알린다.
  const failedRange = rangeQueries.filter(failedWithoutData)
  const failedRangeTitle = failedWithoutData(eventsQuery) ? '일정을 불러오지 못했습니다' : '이슈 마감을 불러오지 못했습니다'
  // 데스크톱 목록의 「0건」을 믿어도 되는지(WP-2466) — 그리는 범위 조회가 모두 이 기간 데이터를 받았을 때만 빈 상태·「새 일정」을 보인다.
  // isSuccess 가 아니라 「이 키의 데이터가 있음」으로 본다 — 받은 데이터가 있는 채 다시 조회가 실패하면 status 가 error 가 되지만
  // 그 데이터는 그대로 보여 줄 수 있다. 첫 조회 실패만 「모름」이고, 그건 위 띠(failedRange)가 알린다.
  const hasRangeData = (q: (typeof rangeQueries)[number]) => q.data !== undefined && !failedWithoutData(q)
  const rangeLoaded = rangeQueries.every(hasRangeData)

  // 캘린더 표시 토글 + 초대받은 일정 토글 존중.
  // 내 캘린더(myCalendarIds) 면 캘린더별 토글, 아니면 invited 토글.
  const filterByCalendar = useMemo(
    () => (e: CalendarEvent) => isEventVisible(layers, myCalendarIds, e),
    [myCalendarIds, layers],
  )

  const visibleEvents = useMemo(() => events.filter(filterByCalendar), [events, filterByCalendar])

  // 데스크톱 목록은 머리에 쓴 달만 보인다(WP-3699) — 조회에 딸려 온 이웃 달 일정·마감(dueTo 는 포함 범위)을 날짜로 거른다.
  // 화면과 AI 일정 수가 같은 배열을 쓰고, 다른 보기는 받은 배열을 그대로 넘긴다(참조 유지).
  const desktopAgenda = view === 'agenda' && !isMobile
  const shownEvents = useMemo(
    () => (desktopAgenda ? eventsInRange(visibleEvents, from, to) : visibleEvents),
    [desktopAgenda, visibleEvents, from, to],
  )
  const shownDues = useMemo(
    () => (desktopAgenda ? duesWithinLoaded(issueDues, to) : issueDues),
    [desktopAgenda, issueDues, to],
  )

  // 모바일 일정 목록 — anchor(기본 오늘)부터 30일 청크를 이어 조회. 목록 보기가 아니면 조회하지 않는다.
  const agenda = useAgendaChunks(anchor, {
    enabled: mobileAgenda,
    filter: filterByCalendar,
    showIssueDues: layers.issueDues,
  })
  // 모바일 헤더에 보일 달 — 목록 보기에선 맨 위 묶음의 날(새 목록이 알려 오기 전엔 anchor), 그 밖엔 anchor.
  const headerMonth = (mobileAgenda && agenda.topDay) || anchor

  // 패널 달 — 펼칠 때 헤더에 보이는 달부터, 펼친 채 anchor 가 바뀌면(스와이프·딥링크) 그 달로 따라간다.
  // anchor 가 바뀐 렌더에선 맨 위 날짜가 null 로 돌아가 headerMonth 가 곧 anchor 다.
  const [panelMonth, setPanelMonth] = useResetOnChange(`${anchor.getTime()}:${miniOpen}`, headerMonth)
  // 미니 캘린더는 한 달(6주 그리드)을 보여주므로, 본문 범위와 별개로 그 그리드 범위의 일정/마감을 조회한다(월 보기에선 본문과 같아 자동 dedup).
  // 데스크톱 사이드바는 anchor 의 달, 모바일 헤더 패널은 패널이 보여 주는 달 — 모바일은 패널이 펼쳐졌을 때만 조회한다(☰ 시트엔 미니 달력이 없다).
  const miniMonth = isMobile ? panelMonth : anchor
  const miniRange = useMemo(() => visibleRange('month', miniMonth), [miniMonth])
  const miniEnabled = !isMobile || miniOpen
  // 작은 달력 6주 그리드 범위의 공휴일(WP-3033) — 본문 범위와 같으면 react-query 가 합친다.
  // 일정 조회와 같은 조건(miniEnabled)으로 건다 — 모바일에서 패널이 닫혀 있으면 쓰지 않는 달 범위를 받지 않는다.
  const miniHolidays = useHolidays(holidayDateKey(miniRange.from), holidayEndDateKey(miniRange.to), { enabled: miniEnabled })
  const { data: miniEvents = [] } = useCalendarEvents(miniRange.from, miniRange.to, { enabled: miniEnabled })
  const { data: miniDues = [] } = useMyIssueDues(miniRange.from, miniRange.to, { enabled: miniEnabled })

  // 자정 따라가기 — 목록 보기에서 오늘이 바뀌었거나 화면에 돌아왔을 때, (지난) 오늘부터 보던 목록이면 새 오늘로 옮긴다.
  // 첫 묶음 아래로 스크롤해 읽는 중이면 맨 위로 튀지 않게 그 날을 stale 로 남겼다가 화면 복귀 때 따라간다. 직접 고른 다른 날은 두고,
  // 목록 밖(월·주·일)에선 판정하지 않는다(목록에 들어올 때 판정). "맨 위가 첫 묶음" 으로 보는 이유: 지난 오늘에 일정이 없으면
  // 첫 묶음이 뒤 날짜라 "맨 위 = 지난 오늘" 로는 판정할 수 없다.
  if (mobileAgenda && (follow.todayKey !== todayKey || follow.resumeCount !== resumeCount)) {
    const anchorKey = anchor.getTime()
    const following = anchorKey !== todayKey && (anchorKey === follow.todayKey || anchorKey === follow.stale)
    const top = agenda.topDay
    const atListStart = top == null || agenda.days.length === 0 || top.getTime() === agenda.days[0].day.getTime()
    const move = following && (atListStart || follow.resumeCount !== resumeCount)
    if (move) setAnchor(new Date(todayKey))
    setFollow({ todayKey, resumeCount, stale: move ? null : following ? anchorKey : follow.stale })
  }

  // WP-54: 캘린더 화면 컨텍스트 — 보기·기간·일정 수 + 열린 일정(다이얼로그).
  // 일정 수는 조회 성공 후에만 싣는다(로딩 중 0건으로 오인 방지). 다이얼로그가 닫히면 editing 이 남아 있어도 focus 를 뺀다.
  const openEditing = dialogOpen ? editing : null
  // 컨텍스트 등록은 CalendarAiContext(아래 JSX)가 한다 — creating 을 페이지 상태로 두면 「새 일정」을 열 때마다 월 보기가 다시 그려진다(WP-2544).
  // 모바일 목록 보기는 실제로 불러온 범위(첫 청크 시작 ~ 마지막 청크 끝)와 그 범위의 일정 수를 싣는다.
  // loadedRange 는 렌더마다 새 객체라 원시값으로 풀어 memo 의존성에 넣는다(안 그러면 매 렌더 컨텍스트를 다시 등록).
  // 작업주는 조회 범위가 주와 같아(일~토) 토·일 일정도 받아 오므로, 컨텍스트 기간은 화면(월~금)에 맞추고 일정 수도 그 날들에 걸친 것만 센다.
  // 그 외 보기는 screenRange === visibleRange 이고 화면에 그리는 일정(shownEvents) 수를 그대로 싣는다.
  const screenSpan = screenRange(view, anchor)
  const ctxFrom = mobileAgenda ? agenda.loadedRange.from : screenSpan.from
  const ctxTo = mobileAgenda ? agenda.loadedRange.to : screenSpan.to
  // 작업주 일정 수는 렌더마다 다시 세지 않게 일정·보기·기준일이 바뀔 때만 센다. 월~금 날짜는 한 번만 만든다.
  const screenCount = useMemo(() => {
    if (view !== 'workweek') return shownEvents.length
    // 날마다 eventsOnDay 로 모은 뒤 Set 으로 겹친 일정(여러 날 걸친 일정)을 한 번만 센다.
    return new Set(workWeekDays(anchor).flatMap((d) => eventsOnDay(shownEvents, d))).size
  }, [view, anchor, shownEvents])
  const ctxCount = mobileAgenda ? agenda.count : hasRangeData(eventsQuery) ? screenCount : undefined

  // 점 찍을 날 — 미니 캘린더가 보여 주는 달 기준, 표시 토글을 존중.
  const markedDates = useMemo(
    () => markedDays(miniMonth, miniEvents, miniDues, layers.issueDues, filterByCalendar),
    [miniMonth, layers.issueDues, miniEvents, miniDues, filterByCalendar],
  )

  const update = useUpdateEvent()
  // 끌어 옮기기는 따로 둔다(WP-3493 리뷰 후속) — 같은 mutation 으로 이어 보내면 앞 저장의 처리기가 불리지 않아 숨긴 창이 돌아오지 않는다.
  const move = useUpdateEvent()
  const remove = useDeleteEvent()

  // issueDues / invited 토글(keyof Pick 으로 타입 안전) — 사이드바 prop 이므로 렌더마다 새 함수가 되지 않게 참조를 고정한다(WP-2799).
  // deps 에 setState 가 들어가는 건 린트(react-hooks/preserve-manual-memoization)가 요구해서다 — setState 는 참조가 고정이라 동작 영향은 없다.
  const toggleLayer = useCallback(
    (key: keyof Pick<CalendarLayers, 'issueDues' | 'invited'>, value: boolean) => {
      const next = { ...layers, [key]: value }
      saveLayers(storageOwner, next)
      setLayers(next)
    },
    [layers, storageOwner, setLayers],
  )

  // 캘린더 컨테이너 표시 토글 — 위와 같은 이유로 참조를 고정한다(WP-2799).
  const onToggleCalendar = useCallback(
    (id: number) => {
      const next = toggleCalendar(layers, id)
      saveLayers(storageOwner, next)
      setLayers(next)
    },
    [layers, storageOwner, setLayers],
  )

  // 방향(dir)과 현재 뷰에 따라 anchor 이동
  const stepUnit = calendarStepUnit(view)
  const step = (dir: 1 | -1) =>
    setAnchor((a) => {
      // 목록은 기준일 행부터 보인다 — 넘긴 달은 1일로 두어 처음부터 보이게 한다(WP-3699).
      if (view === 'agenda') return startOfMonth(addMonths(a, dir))
      return stepUnit === 'month' ? addMonths(a, dir) : addDays(a, stepUnit === 'day' ? dir : 7 * dir)
    })

  // 모바일 월·주·작업주·일 본문 좌우 스와이프(WP-136) — 왼쪽으로 밀면 다음 기간, 오른쪽이면 이전 기간. 목록 보기에는 걸지 않는다(무한 스크롤).
  const swipe = useHorizontalSwipe((dir) => step(dir === 'next' ? 1 : -1))

  // 모바일 목록을 첫 청크·맨 위로 되돌린다(anchor 가 같으면 훅이 스스로 되돌리지 않는다) — [오늘]·보기 전환·미니 달력 날짜 선택.
  // 남겨 둔 stale 도 지운다 — 직접 고른 날(지난 오늘을 다시 골라도)을 화면 복귀 때 덮지 않게.
  const resetAgenda = () => {
    agenda.reset()
    setFollow((f) => ({ ...f, stale: null }))
  }

  // [오늘] — anchor 를 오늘로. 모바일 목록은 이미 오늘부터 보고 있었어도 첫 청크·맨 위로.
  const goToday = () => {
    setAnchor(startOfDay(new Date()))
    if (mobileAgenda) resetAgenda()
  }

  // 보기 전환. 모바일은 목록으로 들어오면 청크를 1개로 되돌린다(불러 둔 뒤 청크를 다시 받지 않게).
  // 월 보기에서 들어오면 그 달 기준(이번 달이면 오늘, 아니면 1일 — anchor 그대로면 그 달 앞부분이 숨는다), 주·일에선 anchor 그대로.
  // 사이드바 작은 달력에서 고른 날은 월 보기에서 들어와도 지킨다(WP-3699).
  const changeView = (next: CalendarViewType) => {
    setView(next)
    // 목록에서 나갈 땐 헤더가 보여 주던 날(맨 위 묶음) 기준 — 목록 시작을 쓰면 헤더 「12월」인데 월 보기가 10월로 뜬다.
    if (mobileAgenda && next !== 'agenda') setAnchor(startOfDay(headerMonth))
    if (view === 'month' && next === 'agenda' && pickedAnchor !== anchor) {
      const today = startOfDay(new Date())
      setAnchor(isSameMonth(anchor, today) ? today : startOfMonth(anchor))
    }
    if (isMobile && next === 'agenda') resetAgenda()
  }

  // 헤더 미니 달력 펼침/접힘(펼칠 때의 달은 panelMonth 가 맞춘다).
  const toggleMini = () => setMiniOpen((o) => !o)

  // 패널 접기(날짜 선택·Esc) — 포커스를 제목 버튼으로 돌려준다.
  const closeMini = () => {
    setMiniOpen(false)
    titleToggleRef.current?.focus()
  }

  // 미니 달력에서 날짜 선택 — 그 날로 이동하고 접는다. 목록은 그 날부터 다시(같은 날이어도 맨 위로), 월·주·일은 그 날이 든 기간으로.
  const pickMiniDate = (d: Date) => {
    setAnchor(startOfDay(d))
    closeMini()
    if (mobileAgenda) resetAgenda()
  }

  // 사이드바 미니 달력에서 날짜 선택 — 본문 anchor 만 옮긴다(시트 접기 없음). 사이드바 prop 이라 참조를 고정한다(WP-2799).
  const selectSidebarDate = useCallback((d: Date) => {
    const day = startOfDay(d)
    setAnchor(day)
    setPickedAnchor(day)
  }, [])
  // 사이드바 미니 달력의 ‹ › — 달만 넘긴 것이라 고른 날로 적지 않는다.
  const changeSidebarMonth = useCallback((d: Date) => setAnchor(startOfDay(d)), [])

  // 새 일정 시작 시각 기본값 — 작업주에서 주말이면 보이는 평일로 연다(workWeekNewStart, WP-1815).
  const newStartDefault = useCallback(
    (start?: Date) => start ?? (view === 'workweek' ? workWeekNewStart(anchor, new Date()) : undefined),
    [view, anchor],
  )

  // 새 일정 창 열기 (시작·종료 시각 선택 시 전달) — 페이지 상태를 바꾸지 않고 창 컴포넌트에 맡긴다(WP-2544).
  // 사이드바 [새 일정] 단추 prop 이므로 참조를 고정한다(WP-2799) — 핸들·보기·anchor 가 바뀔 때만 새로 만든다.
  const openNew = useCallback(
    (start?: Date, end?: Date) => {
      createHandle?.open(newStartDefault(start), end)
    },
    [createHandle, newStartDefault],
  )
  // 사이드바 단추용 — onClick 이 MouseEvent 를 첫 인자로 넘기므로 openNew 에 그대로 대면 start 가 이벤트가 된다(원래 인라인 화살표가 막던 일).
  // 인자는 받지 않는 고정 함수로 따로 둔다(WP-2799).
  const openNewEvent = useCallback(() => openNew(), [openNew])

  // 주소에서 일정이 빠지면(최종 닫힘) 연 요소 기억을 비운다 — 기억은 한 열림 동안만 쓴다. 비워 두지 않으면 뒤로·앞으로 가기로
  // 같은 일정을 다시 열 때(openEdit 을 거치지 않음) 예전 칩으로 초점이 간다. EventDialog 가 닫히는 순간 값을 이미 잡아 둔다.
  // 두 번째 단계(삭제 확인·범위 선택)가 성공해 닫힐 때의 초점 복귀는 여기서 하지 않는다 — 그 경로는 EventDialog 가 이미 숨어 있어 페이지가 직접 돌려준다(restorePending, WP-2606).
  // 단일 일정 저장도 연 칩이 바뀌거나 다른 칸으로 옮겨 가 페이지가 돌려준다(WP-3559).
  useEffect(() => {
    if (eventIdParam == null) openerRef.current = null
  }, [eventIdParam])

  // 기존 일정 열기 — 스냅숏을 남기고 ?eventId 를 push(이미 열린 상태면 replace).
  // WP-2799: 스냅숏 상태 갱신(setEditing 등)과 주소 전이를 한 startTransition 안에 넣어 한 번만 다시 그린다 —
  // setEditing 은 동기 커밋이라(주소 전이는 라우터가 startTransition 으로 따로 감싼다) 각각 전체 페이지를 그려
  // 칩 열기마다 월 보기가 두 번(「두 번 그려진다」) 그려지던 것을 같은 전이 레인에 실려 한 커밋으로 합친다.
  // pendingOpen·skipOccurrenceDropRef·staleOccurrence 흐름은 그대로다 — pendingOpen 은 합쳐진 첫 렌더의
  // 「주소가 이미 도착」 판정(openInTransit 선언부)으로 바로 정리된다.
  // eventParam 은 렌더마다 새 리터럴이라 deps 에 그 자체를 두면 openEdit 이 매 렌더 새로 만들어진다 —
  // 안에서 부르는 open(참조 고정 useCallback)만 끊어 쓴다. exhaustive-deps 가 메서드 호출 dep 는 뿌리 식별자를 요구한다(WP-2799).
  const openParam = eventParam.open
  const openEditRef = useRef<(event: CalendarEvent) => void>(() => {})
  // 달력 뷰에 건네는 핸들러는 주소가 바뀌어도 같은 참조로 둔다 — 날짜 칩의 포커스 로빙 갱신과
  // 주소 전이 렌더가 겹칠 때 뷰 props 변경으로 그리드를 다시 그리지 않게 한다(WP-2799 리뷰).
  const openEdit = useCallback((event: CalendarEvent) => openEditRef.current(event), [])
  // 전이로 연 일정 id — 주소 전이가 아직 커밋되지 않은 동안(한두 프레임) 다른 칩을 또 누르면 앞 렌더의 낡은
  // dialogOpen·eventIdParam 으로 판정해 히스토리를 한 번 더 push 하고 처음 연 요소를 덮는다(코드 리뷰). 그 사이의 두 번째 열기는
  // 무시하고, 주소가 바뀌면(eventIdParam 변경) 푼다.
  const openingRef = useRef<CalendarEvent['id'] | null>(null)
  useEffect(() => {
    openingRef.current = null
  }, [eventIdParam])
  const handleOpenEdit = useCallback(
    (e: CalendarEvent) => {
      if (openingRef.current != null) return
      openingSeqRef.current += 1
      // 연 요소(칩)를 기억한다(WP-2604) — 삭제 확인·범위 선택을 거쳐 일정 창이 다시 마운트돼도 최종 닫힘에서 초점을 돌려주려고.
      // 창이 열려 있거나 삭제 확인 등으로 잠시 숨은 동안 다른 일정으로 바꿀 땐(replace) 처음 연 요소를 그대로 둔다.
      // 딥링크 일정을 불러오는 중처럼 주소만 있고 창이 아직 안 열렸을 땐(dialogOpen 거짓·숨김 아님) 눌린 칩을 기억한다.
      if (!dialogOpen && suspendedId == null) {
        openerRef.current = openerOutsidePopover(currentRestoreTarget())
        pendingRestore.current = null
        forgetPending.current?.()
      }
      createHandle?.close()
      startTransition(() => {
        // WP-2686: 칩·직접 열기로 다시 열면(회차든 마스터든) 그 순간의 스냅숏이 정상 — 이전 닫힘의 「낡은 회차」 표식과
        // 회차 찾기 기록을 함께 끈다(리뷰 1 — editing 이 그 회차가 아닌 것으로 바뀌면 기록을 지운다).
        setStaleOccurrence(false)
        setSearchedOccurrence(null)
        setEditing(e)
        // 앞 요청 중에 같은 시리즈 회차를 열면 주소(eventId)가 그대로라 숨김 표식이 안 풀려 여기서 푼다(WP-3493).
        setSuspendedId(null)
        if (eventIdParam === e.id && searchParams.has('occurrence')) {
          // 같은 시리즈 회차는 id 가 같아 eventParam.open 이 아무것도 안 한다 — 남은 ?occurrence(다시 찾는 중인 회차)를 지워야
          // 진행 중인 재조회가 방금 누른 회차를 덮지 않는다(effect 의존성 occurrenceParam 이 바뀌어 cancelled 된다, WP-2682).
          // 이 지움은 「?occurrence 소실 → 낡은 회차」 전이로 오인되지 않게 표시를 남긴다(WP-2686 리뷰 3 — 칩이 그 회차다).
          skipOccurrenceDropRef.current = true
          // 주소가 바뀐다(occurrence 삭제 replace) — 새(바뀐) 항목의 key 로 스냅숏 항목을 확정한다.
          pendingOpenKeyRef.current = true
          setSearchParams(
            (prev) => {
              const next = new URLSearchParams(prev)
              next.delete('occurrence')
              return next
            },
            { replace: true, state: location.state },
          )
        } else {
          // WP-2745: open 이 주소 전이를 일으켰을 때만 대기 기록을 남긴다 — 낡은 위치라 무동작이거나 계획이 none(같은 일정)이면 기다릴 전이·location.key 가 없다.
          // 그때 남기면 pendingOpenKeyRef 는 다음 열기·닫기의 스냅숏 확정을 건너뛰게 하고, pendingOpen 은 주소가 앞 일정(from)에 머문 채 재조회를 영구히 꺼 창이 닫혀 있게 한다.
          // - pendingOpenKeyRef: 다른 일정으로 여는 전이(닫힘 push·다른 일정 replace)가 닿을 때까지 스냅숏 확정을 미룬다.
          // - pendingOpen: 창이 열린 채(eventIdParam 있음) 다른 일정을 열 때만 — 재조회 억제 사유는 선언부 주석 참고. 창이 안 열린 상태는 불일치 렌더가 없다.
          const navigated = openParam(String(e.id))
          if (navigated && eventIdParam !== e.id) {
            openingRef.current = e.id
            pendingOpenKeyRef.current = true
            if (eventIdParam != null) setPendingOpen({ id: e.id, from: eventIdParam })
          }
        }
      })
    },
    [
      dialogOpen,
      suspendedId,
      createHandle,
      eventIdParam,
      searchParams,
      setSearchParams,
      location.state,
      openParam,
      setEditing,
      setStaleOccurrence,
      setSearchedOccurrence,
      setPendingOpen,
      setSuspendedId,
    ],
  )
  useLayoutEffect(() => {
    openEditRef.current = handleOpenEdit
  }, [handleOpenEdit])

  // 수정 다이얼로그 닫기 — ‹·ESC·바깥 클릭·취소·저장 완료 공통. 연 히스토리 항목을 되돌린다(새 일정 창은 자기가 닫는다).
  const closeDialog = () => {
    eventParam.close()
  }

  // 두 번째 단계 성공 뒤 초점 복귀(WP-2606) — 성공하면 일정 창은 이미 숨은 채라 닫힘 초점 복원(EventDialog)이 다시 돌지 않고,
  // 확인창·범위 선택창은 성공 전에 이미 닫혀 자기 복원 대상도 없어 초점이 body 로 떨어졌다. 그래서 페이지가 직접 돌려준다.
  // 연 칩이 아직 있으면 칩으로, 칩이 다시 그려져 바뀌었으면 같은 일정의 새 칩으로, 사라졌으면(삭제 포함) 그 칩이 있던 칸으로 — 키보드 사용자가 자리를 잃지 않게.
  // 초점이 이미 어딘가(사용자가 옮긴 곳)에 있으면 빼앗지 않고 비운다. 목록이 다시 그려지는 동안 칩이 아직 없을 수 있어 목록이 바뀔 때마다 다시 시도한다.
  // 초점을 줘도 기억을 비우지 않는다(given) — 칩은 목록이 갱신되며 바뀌거나 사라지고(모바일 날짜 묶음도 사라질 수 있다) 그때 초점이 다시 빠지므로, 그 뒤 다음 자리로 옮기려고.
  // 돌려주는 값: 이번에 초점을 줬는지(받은 요소가 지금 초점을 쥐었는지) — 삭제 확인창 닫힘이 Radix 기본 복귀를 막을지 정한다(WP-2874).
  const restorePending = (immediate = false): boolean => {
    const pending = pendingRestore.current
    if (!pending) return false
    if (!focusLostOrDetached()) {
      // 초점이 이미 있다 — 방금 우리가 준 곳이면 목록이 갱신돼 그 요소가 사라질 때까지 지켜보고(회차 시각이 바뀌는 수정은 목록이 늦게 와 옛 칩이 먼저 초점을 받는다),
      // 아니면(사용자가 옮김·칩이 남음) 빼앗지 않고 끝낸다. 지켜보는 동안에도 사용자 입력이 오면 forget 이 거둔다.
      // 성공 직후(immediate)에는 아직 일정 창·팝오버가 초점을 쥐고 있을 수 있어 비우지 않는다 — 그 뒤 초점이 빠지면 그때 돌려준다.
      // 초점이 일정 삭제 확인창·일정 창 안이면 비우지 않는다 — 재조회가 퇴장 애니메이션 중에 와도 창이 사라진 뒤 돌려줘야 한다(WP-2874·WP-3559).
      if (!immediate && !keepPendingWhileFocused(document.activeElement, pending.given)) pendingRestore.current = null
      return false
    }
    // 칩 → 같은 일정의 새 칩 → 칸 → 바깥 칸 순으로 아직 DOM 에 남은 첫 곳(모바일 목록은 그날 마지막 일정을 지우면 날짜 묶음도 사라져 목록 루트까지 올라간다).
    const chip = pending.el?.isConnected ? pending.el : findSameEventChip(pending.eventId, pending.areas, pending.el, pending.followMoved)
    const area = pending.areas.find((a) => a.isConnected)
    if (chip) {
      chip.focus({ preventScroll: true })
      // 옮겨 간 칩은 보던 자리 밖(다른 시각·먼 날짜)일 수 있다 — 초점이 화면 밖에 숨지 않게 안 보일 때만 스크롤한다(WP-3559).
      if (chip !== pending.el && !pending.areas.some((a) => chipBelongsToArea(chip, a, pending.el))) chip.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      pending.given = chip
    } else if (area) {
      // 칸·목록처럼 탭 순서에 없는 컨테이너는 그 순간만 tabindex 를 달아 받는다.
      focusRow(area)
      if (document.activeElement === area) pending.given = area
    }
    return pending.given != null && document.activeElement === pending.given
  }
  useEffect(() => () => forgetPending.current?.(), [])
  // 목록이 새로 오면(저장·삭제 뒤 다시 그려짐) 한 번 더 — 칩이 다시 그려지거나 사라진 뒤의 자리로 돌려준다.
  useEffect(() => {
    restorePending()
  }, [events, agenda.days])

  // 요청을 보낼 때 부르고, 응답이 오면 돌려받은 함수로 「그때 그 창이 아직 열려 있는가」를 묻는다(WP-3493).
  // 반복 회차는 마스터 id 를 공유해 회차까지 보고, 같은 회차를 다시 연 창도 다른 창으로 본다 — 거짓이면 늦은 응답은
  // 화면(닫기·초점·숨김 해제)을 건드리지 않는다. 지금 열린 창에 쓰던 내용을 지킨다.
  const watchOpen = (target: CalendarEvent) => {
    const opening = openingSeqRef.current
    return (): boolean => {
      const { eventId, editing: open } = openTargetRef.current
      return opening === openingSeqRef.current && eventId === target.id && open != null && eventKey(open) === eventKey(target)
    }
  }
  // 열린 창의 일정이 이 삭제로 지워졌는가(WP-3493) — 몇 번째로 열었는지와 무관하고, 범위에 따라 다른 회차도 해당한다.
  const isOpenDeleted = (target: CalendarEvent, scope?: EditScope): boolean => {
    const { eventId, editing: open } = openTargetRef.current
    return eventId === target.id && open?.id === target.id && isDeletedBy(open, target, scope)
  }

  /** 앞 저장이 반영된 일정 — 저장할 때 보낼 버전은 여기서 읽는다. 없으면 연 때 그대로다. */
  const latestOf = (event: CalendarEvent, edit = savedEdit) => (edit?.of === event ? edit.saved : event)
  /**
   * 늦게 성공한 저장을 다시 연 창에 이어 준다 — 버전만 올리면 저장 전 값이 남은 칸이 앞 저장을 되돌리므로 내용도 함께 넘긴다.
   * 그 창이 저장 전과 같은 버전을 쥐고 있을 때만이다. 다르면 그사이 새로 받은 일정이라 건드리지 않는다(남이 고친 충돌은 그대로 막힌다).
   */
  const adoptSavedEdit = (
    updated: CalendarEvent | undefined,
    sent: { target: CalendarEvent; version: string; body: CalendarEventRequest; scope?: EditScope },
  ) => {
    const { eventId, editing: open, savedEdit: edit } = openTargetRef.current
    if (!updated?.updatedAt || open == null || eventId !== open.id) return
    const latest = latestOf(open, edit)
    if (latest.updatedAt !== sent.version) return
    const saved = withSavedEdit(latest, sent, updated)
    if (saved) setSavedEdit({ of: open, saved })
  }

  // 새 일정 딥링크(?new=true) 처리 — 진입 시 1회 창을 열고 쿼리파라미터 정리(replace).
  // 핸들은 창 컴포넌트가 마운트된 뒤에야 오므로(첫 렌더엔 null) 핸들이 생길 때까지 미룬다 — 쿼리를 지우면 deepLinkNew 가 꺼져 한 번만 돈다(WP-2544).
  useEffect(() => {
    if (!deepLinkNew || !createHandle) return
    const token = createHandle.open(newStartDefault())
    const attendee = deepLinkAttendee
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev)
        next.delete('new')
        next.delete('attendee')
        return next
      },
      { replace: true },
    )
    if (!attendee) return
    // 참석자는 창이 먼저 뜬 뒤 비동기로 채운다 — username 이 정확히 같고 내가 아닌 구성원만. 못 찾거나 실패하면 빈 참석자로 둔다.
    // 결과가 오기 전에 창을 닫았거나 새 일정을 다시 열었으면(핸들의 차례표가 바뀜) 창이 버린다 — 다른 창에 참석자가 붙지 않게(WP-1767).
    // 한 쪽 100명 — 접두가 같은 사람이 많아도 정확히 같은 username 이 첫 쪽에 들게.
    membersApi
      .getMembers({ search: attendee, size: 100 })
      .then((res) => {
        const found = res.data.content.find((m) => m.username === attendee && m.userId !== user?.id)
        if (found) createHandle.addAttendee(token, { id: found.userId, name: found.name, kind: found.kind }) // AI 는 빈 시간 계산에서 빠지게 kind 를 함께 넘긴다
      })
      .catch(() => {})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deepLinkNew, createHandle])

  // URL 이 가리키는 일정이 스냅숏과 다르면(알림·홈 딥링크·새로고침) 단건 조회로 채운다 — 성공 시 그 날짜로 이동.
  // (반복 회차를 가리켜도 GET /events/{id} 는 마스터를 반환 — ?occurrence 가 없으면 회차 특정 없이 마스터로 연다, #659 지침 4항.
  //  ?occurrence 가 있으면(WP-1703) 그 시각부터 24시간 목록에서 같은 마스터·같은 시각의 회차를 찾아 그 회차로 연다. 못 찾으면 마스터.)
  // 삭제됐거나 권한이 없으면(404/403) 토스트로 안내하고 eventId(와 occurrence)만 replace 로 지운다(다른 쿼리·router state 유지).
  // 토스트가 곧 '없음' 상태라 닫을 다이얼로그가 없다 — 스펙 §6 '조용한 replace 금지'의 허용 예외(WP-208).
  // 남겨 두면 다음 일정 탭이 push 가 아닌 replace 가 되어(이미 열린 값으로 판정) 그 다이얼로그를 닫을 때 -1 로 캘린더를 떠난다.
  // needFetch 는 dialogOpen 위에 선언해 두었다(WP-2686) — 재조회가 끝나기 전엔 창을 닫아 스냅숏을 쓰지 않기 때문이다.
  // 거기 적힌 조건이 곧 이 조회의 조건이다 — 반복 회차는 모두 마스터 id 를 같이 쓰므로(WP-2682) id 만, 또는 회차·마스터 스냅숏과
  // 주소의 ?occurrence·없음이 어긋나면(WP-2686) 다시 찾는다.
  // isFetching — 같은 주소로 다시 들어오면 캐시된 오류가 첫 렌더에 isError 로 남아 있을 수 있어, 재조회 중에는 실패 분기를 타지 않는다(WP-2764).
  const { data: deepLinkEvent, isError: deepLinkIsError, isFetching: deepLinkFetching, error: deepLinkError } = useCalendarEvent(needFetch ? eventIdParam : null)
  // 「재조회 중이 아닌 실패」 하나로 합쳐 effect 의존성에 둔다 — isFetching 을 따로 넣으면 성공한 일정의 백그라운드 재조회(창 포커스 등)마다
  // effect 가 다시 돌아 진행 중이던 회차 찾기가 취소되고 창을 다시 연다(WP-2764 리뷰 후속). 합친 값은 재조회가 오가도 거짓 그대로다.
  const deepLinkFailed = deepLinkIsError && !deepLinkFetching
  // 「이 딥링크의 첫 재조회가 끝났다」는 표시(WP-2788) — 캐시된 옛 일정이 남아 있으면 재조회가 끝나기 전에 그 캐시로 창을 열어 버려,
  // 재조회가 404·403 으로 끝나도 실패 안내를 못 탄다(창이 열리면 needFetch 가 꺼져 조회 결과를 더는 보지 않는다).
  // isFetching 을 그대로 effect 의존성에 넣을 수 없다(위 이유 — 백그라운드 재조회마다 회차 찾기가 취소된다). 그래서 이 id 로 처음
  // 「재조회 중이 아님」이 관찰된 때 한 번 켜고 주소가 바뀌거나 조회가 끝날 때(needFetch 꺼짐)까지
  // 그대로 둔다 — 그 뒤의 백그라운드 재조회에는 바뀌지 않고, 응답이 같은 내용이라 deepLinkEvent 참조가 그대로여도 이 값이 켜지며 effect 가 다시 돈다.
  const [readyFor, setReadyFor] = useState<number | null>(null)
  if (needFetch && eventIdParam != null && !deepLinkFetching && readyFor !== eventIdParam) setReadyFor(eventIdParam)
  else if (!needFetch && readyFor !== null) setReadyFor(null)
  const deepLinkReady = eventIdParam != null && readyFor === eventIdParam
  useEffect(() => {
    if (!needFetch) return
    let cancelled = false
    // WP-2788: 같은 주소로 다시 들어오면 캐시된 옛 일정이 남아 있다. 캐시만 보고 열면 재조회가 끝나기 전에 옛 일정으로 창을 열어 버리고,
    // 재조회가 404·403 으로 끝나도 실패 분기에 닿지 못한다(data 가 있어 else if 에서 가려진다). 그래서
    // (1) 첫 재조회가 끝나기 전(deepLinkReady 전)에는 아직 열지 않고 기다리고, (2) 끝났을 때 404·403 이면 캐시를 쓰지 않고 「없음」 안내를 탄다.
    // 5xx·네트워크 같은 일시 오류는 일정이 있는데 잠시 못 가져온 것이라 캐시로 연다(열어도 틀리지 않는다).
    // 한계: 오프라인이라 재조회가 멈추면(paused) 재조회 없이 캐시로 연다.
    const hasEvent = deepLinkEvent != null && deepLinkEvent.id === eventIdParam
    const gone = deepLinkFailed && isNotFoundOrForbiddenError(deepLinkError)
    if (hasEvent && deepLinkReady && !gone) {
      // 그 일정(마스터 또는 찾은 회차)의 날짜로 이동해 상세를 연다.
      // searched — 회차 찾기의 기록: 「찾은 회차」는 null(지운다), 「회차 없음·조회 실패」는 그 주소의 키(닫힘에서 지워진다).
      const openEvent = (ev: CalendarEvent, searched: string | null = null) => {
        // 딥링크로 열면 연 칩이 없다 — 이전에 기억한 요소가 남아 엉뚱한 곳으로 초점이 가지 않게 비운다(WP-2604).
        openerRef.current = null
        setAnchor(startOfDay(new Date(ev.startsAt)))
        createHandle?.close()
        setEditing(ev)
        // WP-2686: 재조회 결과로 다시 열면 「낡은 회차」 표식을 끈다 — 서버가 회차형 응답(계약 이탈)이어도
        // needFetch 가 두 번째 조건에 영구 켜져 대화상자가 영원히 안 열리는 경로를 막는다.
        setStaleOccurrence(false)
        setSearchedOccurrence(searched)
      }
      const target = occurrenceParam ? new Date(occurrenceParam).getTime() : Number.NaN
      // 회차를 찾지 못한 경우의 마무리 — 「찾았을 때」는 기록하지 않고(리뷰 1 — 기록이 남으면 다음 같은 링크가 마스터로
      // 열린다), 「회차 없음·인자가 날짜가 아님·목록 조회 일시 실패」만 기록한다(리뷰 4). 기록은 닫힘에서 지워져(리뷰 1·4)
      // 다음 방문에서는 다시 찾는다 — 새로고침 전까지 같은 링크가 늘 마스터로만 열리지 않는다.
      const settle = (occ: CalendarEvent | undefined) => {
        if (cancelled) return
        // 못 찾았어도 빈 화면·오류 없이 마스터로 연다(기존 동작).
        if (occ) openEvent(occ, null)
        else openEvent(deepLinkEvent, occurrenceKey)
      }
      if (Number.isNaN(target)) {
        settle(undefined)
      } else {
        // 회차 시각은 문자열이 아니라 순간(getTime)으로 비교한다 — 목록 API 는 0초를 줄여 '…T01:00Z' 로 쓸 수 있어 링크의 '…T01:00:00Z' 와 글자가 다르다.
        calendarApi
          .list(new Date(target).toISOString(), new Date(target + 24 * 60 * 60 * 1000).toISOString())
          .then((r) => r.data.find((e) => e.masterEventId === eventIdParam && e.occurrenceDate != null && new Date(e.occurrenceDate).getTime() === target))
          .then(settle, () => settle(undefined))
      }
    } else if (deepLinkFailed && (!hasEvent || gone)) {
      // 404·403 은 삭제됐거나 권한이 없어 다시 시도해도 같다. 그 밖(5xx·네트워크·408·429 등)은 일정이 있는데 잠시 못 가져온 것이다(WP-2764) —
      // 「없음」으로 안내하면 틀리므로 일시 오류로 안내하고 「다시 시도」를 둔다.
      // 어느 쪽이든 주소의 eventId(와 occurrence)는 지운다 — 남기면 창이 닫힌 채 eventId 만 있어 다음 일정 탭이 push 가 아닌 replace 가 되고
      // (이미 열린 값으로 판정) 그 창을 닫을 때 -1 로 캘린더를 떠난다. 다시 시도는 토스트 단추가 같은 주소를 다시 걸어 한다(주소 밖 상태).
      // 열려 있던 스냅숏(editing)은 건드리지 않는다 — 닫힘 처리(위 effect)가 그 일정의 회차일 때만 표식을 정한다.
      const failedEventId = eventIdParam
      const failedOccurrence = occurrenceParam
      if (isNotFoundOrForbiddenError(deepLinkError)) {
        toast.error('일정을 찾을 수 없거나 접근 권한이 없습니다', { id: 'calendar-deeplink-not-found' })
      } else {
        toast.error('일정을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요', {
          id: DEEPLINK_TRANSIENT_TOAST_ID,
          // 단추를 누를 시간을 준다(기본 길이는 짧다).
          duration: 10_000,
          action: {
            label: '다시 시도',
            onClick: (event) => {
              // 새 일정 만들기 창이 열려 있으면 열지 않는다 — 딥링크 창이 열리면 만들기 창이 닫혀 쓰던 폼을 잃는다. 토스트는 남겨 닫은 뒤 다시 누르게 한다.
              if (creatingStore.get()) {
                event.preventDefault()
                return
              }
              // 그사이 다른 일정을 열었거나 다른 화면으로 갔으면 건드리지 않는다 — 낡은 토스트 단추가 지금 주소를 덮어쓰면 열어 둔 일정을 잃는다.
              if (window.location.pathname !== '/calendar' || new URLSearchParams(window.location.search).has('eventId')) return
              // 새 딥링크로 들어온 것과 같다 — 지금 주소(다른 쿼리 유지)에 eventId·occurrence 를 다시 건다. 이 조회가 다시 실패하면 같은 안내가 다시 뜬다.
              const next = new URLSearchParams(window.location.search)
              if (failedEventId != null) next.set('eventId', String(failedEventId))
              if (failedOccurrence != null) next.set('occurrence', failedOccurrence)
              setSearchParams(next, { replace: true })
            },
          },
        })
      }
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev)
          next.delete('eventId')
          // 회차 인자(WP-1703)는 eventId 없이는 뜻이 없다 — 남기면 다음에 붙는 다른 eventId 에 잘못 붙는다.
          next.delete('occurrence')
          return next
        },
        { replace: true, state: location.state },
      )
    }
    return () => {
      cancelled = true
    }
    // location.state 는 실패 시점 값만 필요 — 의존성에 넣으면 무관한 state 변경마다 재평가된다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needFetch, deepLinkEvent, deepLinkFailed, deepLinkReady, deepLinkError, eventIdParam, occurrenceParam])

  // WP-2764: 일시 오류 토스트는 일정 창이 열리면(다시 시도 성공·다른 일정 열기) 낡았다 — 거둔다. 화면을 떠날 때도 거둔다.
  // 실패 effect 의 정리 함수나 eventId 바뀜에 묶지 않는다 — 실패 때마다 eventId 를 지우므로 방금 띄운 토스트까지 sonner 의 지연된 dismiss 가 지운다.
  useEffect(() => {
    if (dialogOpen) toast.dismiss(DEEPLINK_TRANSIENT_TOAST_ID)
  }, [dialogOpen])
  useEffect(() => () => void toast.dismiss(DEEPLINK_TRANSIENT_TOAST_ID), [])

  // 수정 submit 핸들러 — 폼에서 바꾼 태그는 body.tagIds 로 일정 저장과 한 요청에 실린다(WP-801).
  // 한 요청이라 서버가 반복 범위에 맞는 시리즈(「이후 모든 일정」이면 새로 나뉜 시리즈)에 붙이고, 실패하면 일정과 함께 실패해 폼이 남는다.
  // 새 일정 저장은 CalendarCreateEventDialog 가 한다(WP-2544).
  const submit = (body: CalendarEventRequest) => {
    if (!editing) return
    if (editing.occurrenceDate != null) {
      // 범위 선택으로 넘어간다 — URL(?eventId)은 그대로, EventDialog 만 숨긴다.
      setPendingBody(body)
      setSuspendedId(editing.id)
      setScopeMode('edit')
      return
    }
    const stillOpen = watchOpen(editing)
    const { updatedAt: version, startsAt: openedStartsAt } = latestOf(editing)
    // 단일 일정을 반복으로 바꾸거나 날짜를 옮기면 저장 응답이 캐시에 합쳐지며 성공 시점엔 연 칩이 이미 없다 — 칸은 보낼 때 구해 둔다(WP-3559).
    // 연 칩이 없으면(딥링크로 염) 돌려줄 자리도 없어 전처럼 닫기만 한다.
    const singleAreas = openerRef.current && !editing.recurrenceRule ? openerAreas(openerRef.current) : null
    update.mutate(
      { id: editing.id, body, expectedUpdatedAt: version, openedStartsAt },
      // 다른 사람이 먼저 고친 충돌이면 옛 내용 폼을 닫는다 — 안내 토스트·목록 갱신은 훅이 한다(WP-1920).
      {
        onSuccess: (updated) => {
          if (!stillOpen()) adoptSavedEdit(updated, { target: editing, version, body })
          // 반복이 된 일정은 다른 칸의 칩이 다른 회차라 따라가지 않는다.
          else if (singleAreas) closeAndRestoreFocus(false, updated.id, closeDialog, singleAreas, !body.recurrenceRule)
          else closeDialog()
        },
        onError: (e) => {
          if (isEventConflict(e) && stillOpen()) closeDialog()
        },
      },
    )
  }

  // 삭제 → 2단계(반복=범위 선택, 단일=삭제 확인). URL 은 그대로 두고 EventDialog 만 숨긴다.
  const onDelete = () => {
    if (!editing) return
    setSuspendedId(editing.id)
    if (editing.occurrenceDate != null) {
      setScopeMode('delete')
      return
    }
    setConfirmDeleteOpen(true)
  }

  // 2단계가 끝난 뒤(성공, 삭제·범위 수정의 충돌 — WP-3558)나 단일 일정 저장(WP-3559) 성공 뒤 닫기 — 일정 상세를 일반 닫기 규칙으로 닫고 초점을 돌려줄 자리를 기억한다(WP-2606).
  // deleted: 삭제 성공이면 연 칩은 곧 사라지므로 칩에 먼저 초점을 주지 않고 바로 칸으로 보낸다. eventId: 저장 성공이면 저장된 일정 id.
  // close: 일정 창을 닫는 함수 — 삭제 응답과 충돌은 그때의 최신 것을 넘긴다(WP-3493).
  // areas: 연 칩을 품은 칸들. 2단계는 응답 순간에도 칩이 DOM 에 있어(목록 무효화를 기다리지 않는다) 여기서 구하고, 단일 일정 저장은 보낼 때 구해 넘긴다.
  // followMoved: 연 칸에 없으면 옮겨 간 칸의 칩을 찾는다 — 단일 일정으로 남는 저장만 참이다.
  const closeAndRestoreFocus = (
    deleted: boolean,
    eventId: number | null,
    close: () => void = closeDialog,
    areas: HTMLElement[] = openerAreas(openerRef.current),
    followMoved = false,
  ) => {
    const opener = openerRef.current
    const pending = { el: deleted ? null : opener, areas, eventId, followMoved, given: null as HTMLElement | null }
    pendingRestore.current = pending
    close()
    restorePending(true)
    // 사용자가 다른 곳을 누르거나 키를 누르면 기억을 비운다 — 뒤늦게 초점을 빼앗지 않게. 시간으로는 비우지 않는다: 목록 갱신이 얼마나
    // 걸릴지 몰라 타이머가 먼저 비우면 갱신 뒤 초점이 body 로 남는다(복원했거나 사용자가 옮길 때까지 유지).
    // 앞 성공의 대기가 남았으면 먼저 거두고, 페이지를 떠날 때도 거둔다(위 효과).
    forgetPending.current?.()
    const forget = () => {
      document.removeEventListener('pointerdown', forget, true)
      document.removeEventListener('keydown', forget, true)
      if (pendingRestore.current === pending) pendingRestore.current = null
      if (forgetPending.current === forget) forgetPending.current = null
    }
    document.addEventListener('pointerdown', forget, true)
    document.addEventListener('keydown', forget, true)
    forgetPending.current = forget
  }
  // 2단계 결과 — 성공이면 일반 닫기 규칙으로 일정 상세를 닫고, 실패면 EventDialog 로 돌아간다.
  // 다만 충돌(그사이 반복 설정이 바뀜, WP-3558)은 옛 모양의 창으로 돌아가지 않고 닫는다.
  // 열린 창이 보낸 대상과 무관하면 아무것도 하지 않는다(WP-3493). 아래 범위 수정도 같다.
  const deleteCallbacks = (target: CalendarEvent, stillOpen: () => boolean, scope?: EditScope) => ({
    onSuccess: () => {
      if (!isOpenDeleted(target, scope)) return
      // 다시 열어 띄운 삭제 확인·범위 선택도 거둔다 — 남으면 지워진 일정에 요청을 또 보낼 수 있다(WP-3493).
      closeSecondStep()
      closeAndRestoreFocus(true, null, openTargetRef.current.close)
    },
    onError: (e: unknown) => {
      if (!stillOpen()) return
      // 일정 창이 이미 숨어 있어 성공 때와 같은 길로 닫는다 — 초점을 연 칩에 돌려주고, 닫기는 응답 때의 최신 것을 쓴다.
      if (isEventConflict(e)) closeAndRestoreFocus(false, target.id, openTargetRef.current.close)
      else setSuspendedId(null)
    },
  })

  // 삭제를 보낸다 — mutate 의 처리기는 뒤에 보낸 삭제가 있으면 불리지 않아, 요청마다 끝을 직접 받는다(WP-3493 리뷰 후속).
  // 같은 삭제가 도는 중이면 새로 보내지 않고 그 요청의 끝을 함께 기다린다 — 둘째가 404 로 실패해 지워진 일정의 창을 되살리지 않게.
  // 성공 처리는 먼저 보낸 쪽이 한 번만 한다(몇 번째로 연 창이든 닫는다). 오류 안내는 훅이 한다.
  const sendDelete = (
    vars: Parameters<typeof remove.mutateAsync>[0],
    { onSuccess, onError }: ReturnType<typeof deleteCallbacks>,
  ) => {
    const pending = pendingDeletesRef.current
    const key = [vars.id, vars.scope, vars.occurrenceDate].join('|')
    const running = pending.get(key)
    const request = running ?? remove.mutateAsync(vars).finally(() => pending.delete(key))
    if (!running) pending.set(key, request)
    request.then(
      () => {
        if (!running && mountedRef.current) onSuccess()
      },
      (e: unknown) => {
        if (mountedRef.current) onError(e)
      },
    )
  }

  // 범위 선택 뒤 수정 — 충돌(다른 사람이 먼저 고침)이면 옛 내용으로 돌아가지 않고 닫는다. 안내 토스트·목록 갱신은 훅이 한다(WP-1920).
  const updateScopeCallbacks = (stillOpen: () => boolean, sent: Parameters<typeof adoptSavedEdit>[1]) => ({
    onSuccess: (updated: CalendarEvent | undefined) => {
      if (stillOpen()) closeAndRestoreFocus(false, updated?.id ?? null)
      else adoptSavedEdit(updated, sent)
    },
    onError: (e: unknown) => {
      if (!stillOpen()) return
      // 삭제 충돌과 같은 길로 닫아 초점을 연 칩에 돌려준다(WP-3558).
      if (isEventConflict(e)) closeAndRestoreFocus(false, sent.target.id, openTargetRef.current.close)
      else setSuspendedId(null)
    },
  })

  // 삭제 확인 — AlertDialogAction 의 자동 닫기(onOpenChange(false))를 막아 '취소'와 구분한다.
  const confirmDelete = (e: React.MouseEvent) => {
    e.preventDefault()
    // 취소한 뒤 닫히는 창의 「삭제」는 아무것도 하지 않는다(WP-3479) — editing 은 일정 창이 남아 있어 그대로다.
    if (!confirmDeleteOpen || !editing) return
    setConfirmDeleteOpen(false)
    // 반복이 아닌 것으로 본 일정은 「이 일정만」으로 보낸다(WP-3558) — 범위가 없으면 서버는 시리즈 전체를 지우므로,
    // 그사이 반복이 된 일정인지 서버가 가려 막을 수 있게 한다. 규칙이 있는 일정(주소로 연 시리즈)은 범위 없이 지운다.
    const vars = editing.recurrenceRule ? { id: editing.id } : { id: editing.id, scope: 'THIS' as const }
    sendDelete(vars, deleteCallbacks(editing, watchOpen(editing)))
  }

  // 삭제 확인창이 완전히 닫힌 뒤 초점(WP-2874) — 재조회가 확인창 퇴장 애니메이션보다 먼저 와 목록 effect 가 이미 돈 뒤라,
  // 확인창 언마운트가 초점을 돌려줄 마지막 계기다. 기억이 없으면(취소·Esc·실패) 기본 복귀(일정 창)에 맡기고,
  // 있으면 지금 돌려주고 초점이 우리가 준 곳에 닿았을 때만 Radix 의 기본 복귀(body·트리거)를 막는다.
  const onConfirmDeleteCloseAutoFocus = (e: Event) => {
    if (restorePending(true)) e.preventDefault()
  }
  // 삭제 확인 닫힘(취소·ESC·바깥) — EventDialog 로 돌아간다.
  const onConfirmDeleteOpenChange = (o: boolean) => {
    setConfirmDeleteOpen(o)
    if (!o) setSuspendedId(null)
  }

  const onPickScope = (scope: EditScope) => {
    if (!editing) return
    const id = editing.masterEventId ?? editing.id
    const occurrenceDate = editing.occurrenceDate
    if (scopeMode === 'edit' && pendingBody) {
      const { updatedAt: version, startsAt: openedStartsAt } = latestOf(editing)
      update.mutate(
        { id, body: pendingBody, scope, occurrenceDate, expectedUpdatedAt: version, openedStartsAt },
        updateScopeCallbacks(watchOpen(editing), { target: editing, version, body: pendingBody, scope }),
      )
    } else if (scopeMode === 'delete') {
      sendDelete({ id, scope, occurrenceDate }, deleteCallbacks(editing, watchOpen(editing), scope))
    }
    setScopeMode(null)
    setPendingBody(null)
  }

  // 범위 선택 취소 — EventDialog 로 돌아간다(URL 그대로).
  const cancelScope = () => {
    setScopeMode(null)
    setPendingBody(null)
    setSuspendedId(null)
  }

  // 이슈 마감 칩 클릭 → 해당 이슈 상세로 이동(읽기전용 오버레이) — viewProps 참조를 고정하기 위한 useCallback(WP-2799).
  const openIssue = useCallback(
    (m: IssueDueMarker) => navigate(`/projects/${m.projectKey}/issues/${m.number}`),
    [navigate],
  )

  // 캘린더 컨테이너 추가/수정 핸들러 — 사이드바 prop 이라 참조를 고정한다(WP-2799, setState 만 쓰므로 대상 없음).
  const openAddCalendar = useCallback(() => setCalEdit({ open: true, calendar: null }), [setCalEdit])
  const openEditCalendar = useCallback((c: Calendar) => setCalEdit({ open: true, calendar: c }), [setCalEdit])
  // 닫을 때 대상은 비우지 않는다 — 닫히는 창의 제목·단추가 「새 캘린더」로 바뀌지 않게(WP-3493).
  const closeCalEdit = () => setCalEdit((cur) => ({ ...cur, open: false }))
  // 추가·저장 — 끝을 기다릴 수 있게 Promise 를 돌려준다(창이 같은 제출을 두 번 보내지 않도록 막고 실패 때만 푼다, WP-1623).
  // 성공하면 제출한 그 창만 닫고(WP-3493), 실패는 훅이 토스트로 알린 뒤 거절로 돌려준다.
  const submitCalendar = async (body: CalendarRequest) => {
    // 취소한 뒤 닫히는 창의 저장은 보내지 않는다(WP-3493).
    if (!calEdit.open) return
    const session = calEdit
    if (session.calendar) {
      await updateCal.mutateAsync({ id: session.calendar.id, body })
    } else {
      await createCal.mutateAsync(body)
    }
    // 그사이 다른 편집·추가 창을 열었으면 닫지 않는다(WP-3493).
    setCalEdit((cur) => (cur === session ? { ...cur, open: false } : cur))
  }
  // 편집 창 「삭제」 → 편집 창을 닫고 확인 창을 연다. 소속 일정이 기본 캘린더로 옮겨지는 것을 먼저 알린다(WP-1140).
  const deleteCalendar = () => {
    if (!calEdit.open || !calEdit.calendar) return
    closeCalEdit()
    setDeletingCal(calEdit.calendar)
  }
  // 확인 → 삭제. 실패하면 확인 창을 남겨 다시 시도하거나 취소할 수 있게 한다(오류는 훅이 토스트로 알린다).
  const confirmDeleteCalendar = (e: React.MouseEvent) => {
    e.preventDefault()
    // 단추를 disabled 로 끄지 않으므로 처리 중의 누름은 여기서 무시한다
    if (!deletingCal || calDeleteBusy.current) return
    calDeleteBusy.current = true
    const { id } = deletingCal
    // 그사이 다른 캘린더의 확인 창을 열었으면 그 창은 닫지 않는다(WP-3479). 아래 모든 일정 삭제·태그 지우기도 같다.
    const focus = calDeleteFocus.begin(`calendar-${id}`)
    void deleteCal
      .mutateAsync(id)
      .then(() => {
        setDeletingCal((cur) => (cur?.id === id ? null : cur))
        focus.succeeded()
      }, focus.failed)
      .finally(() => {
        calDeleteBusy.current = false
      })
  }

  // 케밥 "모든 일정 삭제" → 확인 다이얼로그 오픈 — 사이드바 prop 참조 고정(WP-2799).
  const openResetCalendar = useCallback((c: Calendar) => setResettingCal(c), [setResettingCal])
  // 확인 → 리셋 실행 후 다이얼로그 닫기.
  const confirmResetCalendar = () => {
    if (!resettingCal) return
    const { id } = resettingCal
    resetCal.mutate(id, { onSuccess: () => setResettingCal((cur) => (cur?.id === id ? null : cur)) })
  }

  // 태그 만들기/수정 저장 — 수정은 이름·색을 PATCH, 만들기는 POST(같은 이름이면 서버 409 → 토스트)
  const submitTag = (body: CalendarTagRequest) => {
    // 취소한 뒤 닫히는 창의 저장은 보내지 않는다. 성공하면 제출한 그 창만 닫는다(WP-3493).
    if (!tagEdit.open) return
    const session = tagEdit
    const done = { onSuccess: () => setTagEdit((cur) => (cur === session ? { ...cur, open: false } : cur)) }
    if (tagEdit.tag) updateTag.mutate({ id: tagEdit.tag.id, body }, done)
    else createTag.mutate(body, done)
  }
  const confirmDeleteTag = () => {
    if (!deletingTag) return
    const { id } = deletingTag
    // 응답 전에 창을 다시 열어 또 확인하면 보내지 않는다 — 없는 태그를 지우다 실패하고 앞 삭제의 초점 기억도 덮는다
    if (tagDeletes.current.has(id)) return
    tagDeletes.current.add(id)
    const focus = tagDeleteFocus.begin(`tag-${id}`)
    // mutate 에 넘긴 콜백은 뒤에 보낸 삭제가 있으면 불리지 않는다 — 잇달아 지워도 요청마다 끝을 받는다
    void deleteTag
      .mutateAsync(id)
      .then(() => {
        setDeletingTag((cur) => (cur?.id === id ? null : cur))
        focus.succeeded()
      }, focus.failed)
      .finally(() => tagDeletes.current.delete(id))
  }

  // 사이드바 태그 행이 여는 창들 — 인라인 화살표 대신 참조를 고정한 함수(WP-2799, setState 만 쓴다).
  const openAddTag = useCallback(() => setTagEdit({ open: true, tag: null }), [setTagEdit])
  const openEditTag = useCallback((tag: CalendarTag) => setTagEdit({ open: true, tag }), [setTagEdit])
  const openTagFeed = useCallback((tag: CalendarTag) => setFeedTagId(tag.id), [setFeedTagId])

  // 일정을 끌어 다른 날짜·시간에 놓았다(WP-1328) — 목록 일정의 필드로 수정 바디를 만들어 시각만 바꿔 저장한다.
  // 화면을 먼저 옮기지 않는다(낙관적 갱신 없음): 실패하면 훅이 오류 토스트를 띄우고 일정은 원래 자리에 남으며, 성공하면 목록을 다시 받는다.
  // 반복 회차는 일정 창 수정처럼 범위(이 일정만·이후·전체)를 고른 뒤 회차 날짜와 함께 보낸다. 범위 창을 취소하면 옮기지 않는다.
  // mutation 결과(move)는 렌더마다 새 객체라 deps 에 그 자체를 두면 moveEvent 가 매 렌더 새로 만들어진다 —
  // 참조가 고정인 mutate 만 끊어 쓴다(OutlookDefaultPrompt 와 같은 방식, exhaustive-deps 가 메서드 호출 dep 는 뿌리 식별자를 요구, WP-2799).
  const moveMutate = move.mutate
  const moveEvent = useCallback(
    (e: CalendarEvent, range: MovedRange) => {
      const body = moveRequestBody(e, range)
      if (e.occurrenceDate != null) {
        setPendingMove({ event: e, body })
        return
      }
      moveMutate({ id: e.id, body, expectedUpdatedAt: e.updatedAt, openedStartsAt: e.startsAt })
    },
    // mutate 는 참조가 고정이라 viewProps 메모이제이션이 매 렌더 무너지지 않는다(WP-2799).
    [setPendingMove, moveMutate],
  )
  const pickMoveScope = (scope: EditScope) => {
    if (!pendingMove) return
    const { event: e, body } = pendingMove
    move.mutate({
      id: e.masterEventId ?? e.id,
      body,
      scope,
      occurrenceDate: e.occurrenceDate,
      expectedUpdatedAt: e.updatedAt,
      openedStartsAt: e.startsAt,
    })
    setPendingMove(null)
  }

  // 격자·목록 뷰 공통 props — 리터럴(매 렌더 새 객체) 대신 메모이제이션해 참조를 고정한다(WP-2799).
  // deps 는 안에 참조되는 값 그대로다 — openNew·openEdit·openIssue·moveEvent 는 모두 useCallback 으로 참조가 고정돼 있어
  // 이 메모는 값(anchor·events 등)이 바뀔 때만 다시 만든다(Task 2·3).
  const viewProps = useMemo(
    () => ({
      events: shownEvents,
      issueDues: layers.issueDues ? shownDues : [],
      anchor,
      holidays,
      todayKey: viewTodayKey,
      onSelectEvent: openEdit,
      onSelectIssue: openIssue,
      onCreateAt: openNew,
      // 끌어 옮기기는 데스크톱(마우스·펜)만 — 모바일 보기는 스와이프와 겹쳐 켜지 않는다(뷰도 터치 포인터는 끌지 않는다).
      onMoveEvent: isMobile ? undefined : moveEvent,
      canMoveEvent: (e: CalendarEvent) => canMoveEvent(e, calendars),
    }),
    [shownEvents, layers.issueDues, shownDues, anchor, holidays, viewTodayKey, openEdit, openIssue, openNew, isMobile, moveEvent, calendars],
  )

  // 오늘/이전/다음 — 데스크톱은 CalendarDesktopHeader 가 헤더 제목 앞(icon 슬롯)에, 아주 좁으면 헤더 아래 줄에 둔다(WP-3582). 모바일은 헤더 아래 도구 줄 왼쪽.
  // WP-3539: 머리 줄이 680px 이하면 여기와 보기 전환 단추(CalendarDesktopHeader)의 간격·좌우 여백을 줄여 연월 자리를 만든다.
  // 옆 패널을 열면 머리 줄이 604~624px, 사이드바를 숨긴 1024px 창은 608px 에 여는 단추(40px)까지 들어 가장 빠듯하다.
  // 기준이 680px 인 이유: 여는 단추까지 들면 넓은 간격으로는 연월이 다 보이는 데 약 668px 이 필요하다(여유를 둔 값).
  // 컨테이너는 데스크톱 머리 줄에만 있어 모바일 도구 줄·데스크톱 아래 줄에는 이 변형이 걸리지 않는다.
  const navControls = (
    <div className="flex items-center gap-1 @max-[680px]/calendar-header:gap-0">
      <Button
        variant="outline"
        size="sm"
        data-testid="calendar-today"
        className={cn(navBtnClass, '@max-[680px]/calendar-header:px-2')}
        onClick={goToday}
      >
        오늘
      </Button>
      {/* ‹ › — 모바일 목록 보기에선 숨긴다(아래로 스크롤하면 이어서 불러온다). 모바일 도구 줄에선 [오늘]과 같은 테두리 버튼(U3-R10). */}
      {!mobileAgenda &&
        ([-1, 1] as const).map((dir) => (
          <Button
            key={dir}
            variant={isMobile ? 'outline' : 'ghost'}
            size="sm"
            data-testid={dir < 0 ? 'calendar-prev' : 'calendar-next'}
            className={arrowBtnClass}
            // 글리프만으로는 이름이 무의미해 뷰별 단위를 붙인다(#818) — step() 과 같은 calendarStepUnit 을 쓴다(월·목록=한 달, 일=하루, 주·작업주=7일).
            aria-label={`${dir < 0 ? '이전' : '다음'} ${stepUnit === 'month' ? '달' : stepUnit === 'day' ? '날' : '주'}`}
            onClick={() => step(dir)}
          >
            {dir < 0 ? '‹' : '›'}
          </Button>
        ))}
    </div>
  )

  // 모바일·데스크톱 제목은 같은 `yyyy년 M월` — 좁은 폭에서도 보는 해가 드러난다(WP-3068). 「2026년 10월 ▾」 버튼으로 미니 달력을
  // 펼치고, ▾ 는 aria-hidden 아이콘이라 제목 텍스트·h1 이름은 보이는 달 그대로이며 동작은 aria-expanded·헤더 밖 숨긴
  // 설명(aria-describedby)으로 알린다.
  const headerLabel = format(headerMonth, 'yyyy년 M월')
  const title = isMobile ? (
    <button
      ref={titleToggleRef}
      type="button"
      data-testid="calendar-title-toggle"
      aria-expanded={miniOpen}
      aria-controls={miniOpen ? 'calendar-mobile-mini' : undefined}
      aria-describedby="calendar-title-hint"
      onClick={toggleMini}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && miniOpen) closeMini()
      }}
      // 터치 높이 44px(헤더 56px 안) — 모바일 핵심 진입점. 좌우 -mx-1·px-1 로 글자 시작 위치는 그대로 두고 눌림 배경만 준다.
      className="-mx-1 inline-flex min-h-11 max-w-full items-center gap-1 rounded-md px-1 active:bg-accent"
    >
      <span data-testid="calendar-title" className="truncate">{headerLabel}</span>
      <ChevronDown
        aria-hidden="true"
        className={cn('size-5 shrink-0 text-muted-foreground', miniOpen && 'rotate-180 text-primary')}
      />
    </button>
  ) : (
    <span data-testid="calendar-title">{format(anchor, 'yyyy년 M월')}</span>
  )

  // 월·주·작업주·일 본문 컴포넌트(목록이면 없음).
  const GridView = view === 'agenda' ? null : GRID_VIEWS[view]

  return (
    <>
      {/* 모바일: 사이드바는 바텀시트(☰), 데스크톱: 기존 가로 배치 */}
      <MobileSidebarSheet
        title="캘린더"
        widthKey="calendar"
        // WP-3142: 미니 달력 날짜 칸 폭(사이드바 폭/7)이 32px 이상이 되도록 캘린더 사이드바 기본 폭을 240 으로(저장 폭이 있으면 그 값).
        defaultWidth={CALENDAR_SIDEBAR_DEFAULT_WIDTH}
        sidebar={
          <CalendarSidebar
            onNew={openNewEvent}
            anchor={anchor}
            onSelectDate={selectSidebarDate}
            onMonthChange={changeSidebarMonth}
            layers={layers}
            onToggleLayer={toggleLayer}
            calendars={calendars}
            onToggleCalendar={onToggleCalendar}
            onAddCalendar={openAddCalendar}
            onEditCalendar={openEditCalendar}
            onResetCalendar={openResetCalendar}
            onAddTag={openAddTag}
            onEditTag={openEditTag}
            onDeleteTag={setDeletingTag}
            onOpenTagFeed={openTagFeed}
            markedDates={markedDates}
            holidays={miniHolidays}
            hideMiniCalendar={isMobile}
          />
        }
      >
        {/* 데스크톱은 사이드바 옆 나머지 폭(flex-1)을 차지하는 Page 틀. */}
        <Page className="min-w-0 flex-1">
          {/* 상단 네비게이션 바 — 오늘/이전/다음 + 뷰 전환. 모바일은 헤더에 제목만, 이동·뷰 전환은 아래 도구 줄(U2-5). */}
          {isMobile ? (
            <Page.Header title={title} />
          ) : (
            // 데스크톱은 머리 줄 폭에 따라 보기 전환의 모양·자리가 바뀐다(WP-3582).
            <CalendarDesktopHeader title={title} nav={navControls} view={view} onViewChange={changeView} />
          )}
          {isMobile && (
            // 제목 버튼 설명(aria-describedby 대상) — h1 밖에 두어 제목 텍스트·이름에 섞이지 않게 한다. 화면엔 보이지 않는다.
            <span id="calendar-title-hint" hidden>
              날짜를 골라 이동하는 달력
            </span>
          )}
          {isMobile && miniOpen && (
            <MobileMiniCalendarPanel
              id="calendar-mobile-mini"
              selected={anchor}
              month={panelMonth}
              onMonthChange={setPanelMonth}
              onSelect={pickMiniDate}
              onEscape={closeMini}
              markedDates={markedDates}
              holidays={miniHolidays}
            />
          )}
          {/* 미니 달력을 펼친 동안엔 도구 줄을 숨겨 패널 바로 아래 목록이 이어지게 한다(시안 ③) — 펼친 동안 [오늘]은 날짜 탭으로,
              보기 전환은 패널과 무관해 잃는 기능이 없고, 열린 상태는 헤더 ▲ 가 알린다. */}
          {isMobile && !miniOpen && (
            <div data-testid="calendar-mobile-toolbar" className="flex h-12 shrink-0 items-center gap-1 border-b px-2">
              {navControls}
              <div className="flex-1" />
              {/* 네이티브 select — OS 피커(iOS 휠)로 열리고 현재 뷰를 한 칸에 보여준다. 데스크톱 뷰 버튼 testid 는 그대로. */}
              <select
                data-testid="calendar-view-select"
                aria-label="보기 전환"
                value={view}
                onChange={(e) => changeView(e.target.value as CalendarViewType)}
                className="h-11 shrink-0 rounded-md border bg-background px-2 text-sm"
              >
                {CALENDAR_VIEWS.map((v) => (
                  <option key={v.key} value={v.key}>{v.label}</option>
                ))}
              </select>
              {/* 새 일정 — 첫 화면(목록)에도 만드는 입구가 보이게 도구 줄 끝에 둔다(WP-1607). ☰ 시트 안 [새 일정]만으로는 찾기 어려웠다.
                  헤더에 두면 ＋ 만큼 제목 폭이 줄어 '2026년 12월' 같은 긴 제목이 잘린다. */}
              <Button
                size="icon"
                aria-label="새 일정"
                title="새 일정"
                data-testid="calendar-mobile-new-event"
                className="h-11 w-11 shrink-0"
                onClick={() => openNew()}
              >
                <Plus />
              </Button>
            </div>
          )}

          {/* 뷰 렌더링 — 월/주/일 그리드가 자체 스크롤·여백을 가져 padded=false(세로 쌓기). */}
          <Page.Body padded={false} className="flex-col">
            {/* 범위 일정·이슈 마감 첫 조회 실패(WP-865) — 달력은 그대로 두되(이동·남은 쪽은 쓸 수 있다) 위에 알려, 「없음」으로 오해하지 않게.
                모바일 목록 보기는 자체 실패 안내가 있다(useAgendaChunks). */}
            {failedRange.length > 0 && (
              <LoadErrorState
                variant="banner"
                title={failedRangeTitle}
                queries={failedRange}
                testId="calendar-events-error"
              />
            )}
            {/* 모바일 월·주·일은 좌우 스와이프 영역으로 감싼다(pan-y: 세로 스크롤은 브라우저, 스와이프 뒤 click 은 훅이 한 번 막는다).
                WP-1472: 감싸는 div 는 데스크톱에도 늘 둔다 — 모바일에만 두면 lg 경계를 넘을 때 GridView 가 다시 마운트돼 스크롤 위치 등이 사라진다.
                데스크톱은 display: contents(배치에 끼지 않음)에 스와이프 핸들러·testid 없이 둬 예전 배치·동작 그대로다. */}
            {GridView && (
              <div
                data-testid={isMobile ? 'calendar-swipe-area' : undefined}
                className={isMobile ? 'flex min-h-0 flex-1 touch-pan-y flex-col' : 'contents'}
                {...(isMobile ? swipe : {})}
              >
                <GridView {...viewProps} />
              </div>
            )}
            {mobileAgenda && <MobileAgendaView agenda={agenda} now={now} holidays={holidays} onSelectEvent={openEdit} onSelectIssue={openIssue} />}
            {view === 'agenda' && !isMobile && <AgendaView {...viewProps} onCreate={() => openNew()} loaded={rangeLoaded} loading={!rangeLoaded && failedRange.length === 0} complete={rangeLoaded && calendarsQuery.data !== undefined} />}
          </Page.Body>
        </Page>
      </MobileSidebarSheet>

      {/* 기존 일정 수정 전용 다이얼로그 — 새 일정은 아래 CalendarCreateEventDialog 가 따로 맡는다(WP-2544) */}
      <EventDialog
        open={dialogOpen}
        onOpenChange={(o) => {
          if (!o) closeDialog()
        }}
        event={editing ?? undefined}
        onSubmit={submit}
        onDelete={onDelete}
        // 끌어 옮기는 중에도 저장을 막는다 — 두 요청이 같은 버전으로 겨루면 하나가 자기 변경과 충돌한다.
        isPending={update.isPending || move.isPending}
        restoreFocusTo={openerRef}
        restoreFocus={() => restorePending(true)}
        suspended={suspendedId != null && suspendedId === eventIdParam}
        openingRef={openingSeqRef}
        savedEvent={savedEdit?.of === editing ? savedEdit?.saved : undefined}
      />
      {/* 새 일정 창 — 상태·저장을 따로 갖는다. 열림은 AI 컨텍스트 쪽 스토어로만 알린다(WP-2544) */}
      <CalendarCreateEventDialog ref={setCreateHandle} onOpenChange={creatingStore.set} />
      <CalendarAiContext view={view} from={ctxFrom} to={ctxTo} count={ctxCount} editing={openEditing} creatingStore={creatingStore} />

      {/* 캘린더 컨테이너 추가/편집 다이얼로그 */}
      <CalendarEditDialog
        open={calEdit.open}
        onOpenChange={(o) => !o && closeCalEdit()}
        calendar={calEdit.calendar}
        onSubmit={submitCalendar}
        onDelete={deleteCalendar}
        isPending={createCal.isPending || updateCal.isPending}
      />

      {/* 태그 만들기/이름·색 바꾸기 · 지우기 확인 · 구독 주소 창 (WP-714·715) */}
      <CalendarTagEditDialog
        open={tagEdit.open}
        onOpenChange={(o) => !o && setTagEdit((cur) => ({ ...cur, open: false }))}
        tag={tagEdit.tag}
        onSubmit={submitTag}
        isPending={createTag.isPending || updateTag.isPending}
      />
      <CalendarTagDeleteDialog
        tag={deletingTag}
        onCancel={() => setDeletingTag(null)}
        onConfirm={confirmDeleteTag}
        onCloseAutoFocus={tagDeleteFocus.onCloseAutoFocus}
        hasLinkedAccount={calendars.some((c) => !!c.accountEmail)}
      />
      <TagFeedDialog tag={feedTag} onOpenChange={(o) => !o && setFeedTagId(null)} />

      {/* 반복 회차 수정/삭제 시 적용 범위 선택 */}
      {scopeMode && (
        <RecurrenceScopeDialog
          open={!!scopeMode}
          mode={scopeMode}
          onPick={onPickScope}
          onCancel={cancelScope}
          // 태그를 바꾼 수정이면 범위와 상관없이 시리즈에 붙는다는 걸 미리 알린다(WP-801 — 태그는 시리즈 단위)
          note={scopeMode === 'edit' && pendingBody?.tagIds !== undefined ? RECURRING_TAGS_NOTE : null}
        />
      )}

      {/* 끌어 옮긴 반복 회차의 적용 범위 선택(WP-1328) — 취소하면 옮기지 않는다 */}
      {pendingMove && (
        <RecurrenceScopeDialog open mode="edit" onPick={pickMoveScope} onCancel={() => setPendingMove(null)} />
      )}

      {/* 캘린더 삭제 확인 다이얼로그 — 소속 일정이 어디로 가는지 알린다(WP-1140) */}
      <AlertDialog open={deletingCal != null} onOpenChange={(o) => !o && setDeletingCal(null)}>
        <AlertDialogContent
          data-testid="calendar-delete-confirm"
          onCloseAutoFocus={(e) => calDeleteFocus.onCloseAutoFocus(e, `calendar-${shownDeletingCal?.id}`)}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>캘린더 삭제</AlertDialogTitle>
            <AlertDialogDescription>
              「{shownDeletingCal?.name}」 캘린더를 삭제할까요? 이 캘린더의 일정은 기본 캘린더
              {defaultCalendarName ? `(${defaultCalendarName})` : ''}로 옮겨집니다.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction
              data-testid="calendar-delete-confirm-submit"
              variant="destructive"
              {...busyDestructiveProps(deleteCal.isPending)}
              onClick={confirmDeleteCalendar}
            >
              삭제
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* 캘린더 강제 리셋(모든 일정 삭제) 확인 다이얼로그 */}
      <AlertDialog open={resettingCal != null} onOpenChange={(o) => !o && setResettingCal(null)}>
        <AlertDialogContent data-testid="calendar-reset-confirm">
          <AlertDialogHeader>
            <AlertDialogTitle>모든 일정 삭제</AlertDialogTitle>
            <AlertDialogDescription>
              {shownResettingCal?.name}의 모든 일정을 영구 삭제합니다. 되돌릴 수 없습니다.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction
              data-testid="calendar-reset-confirm-submit"
              variant="destructive"
              onClick={confirmResetCalendar}
            >
              삭제
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* 단일 일정 삭제 확인 다이얼로그 */}
      <AlertDialog open={confirmDeleteOpen} onOpenChange={onConfirmDeleteOpenChange}>
        <AlertDialogContent data-testid={CONFIRM_DELETE_DIALOG_TESTID} onCloseAutoFocus={onConfirmDeleteCloseAutoFocus}>
          <AlertDialogHeader>
            <AlertDialogTitle>일정 삭제</AlertDialogTitle>
            <AlertDialogDescription>
              정말 삭제하시겠습니까? 되돌릴 수 없습니다.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="calendar-confirm-delete-cancel">취소</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              data-testid="calendar-confirm-delete-confirm"
              onClick={confirmDelete}
            >
              삭제
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
