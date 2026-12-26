import {
  addDays, addMonths, eachDayOfInterval, endOfMonth, format, isSameDay, isSameYear,
  startOfDay, startOfMonth, startOfWeek,
} from 'date-fns'

import type { Calendar, CalendarEvent, CalendarViewType, IssueDueMarker } from '../types/calendar'
import type { CalendarSettings } from '../types/calendarSettings'
import { endClock24, formatLocalClockTime24, formatLocalMonthDaySlash, isNextMidnightEnd } from './formatters'
import { type StorageOwner, userScopedKey } from './userScopedKey'

// 보기 → 사용자에게 보이는 탭 이름. 캘린더 헤더의 뷰 전환 탭과 AI 화면 컨텍스트(WP-54, '<이름> 보기')가 공유한다.
export const CALENDAR_VIEW_LABEL: Record<CalendarViewType, string> = {
  month: '월',
  workweek: '작업주',
  week: '주',
  day: '일',
  agenda: '목록',
}

// 뷰 전환 탭 목록(표시 순서 = CALENDAR_VIEW_LABEL 키 순서).
export const CALENDAR_VIEWS = (Object.keys(CALENDAR_VIEW_LABEL) as CalendarViewType[]).map((key) => ({
  key,
  label: CALENDAR_VIEW_LABEL[key],
}))

// 월 그리드: 해당 월을 포함하는 일요일 시작 6주(42칸).
export function monthMatrix(anchor: Date): Date[] {
  const first = startOfWeek(startOfMonth(anchor), { weekStartsOn: 0 })
  return Array.from({ length: 42 }, (_, i) => addDays(first, i))
}

// 해당 주(일요일 시작) 7일.
export function weekDays(anchor: Date): Date[] {
  const first = startOfWeek(anchor, { weekStartsOn: 0 })
  return eachDayOfInterval({ start: first, end: addDays(first, 6) })
}

// 작업주(월~금) 5일. 일요일 시작 주(weekDays)의 1~5번째를 그대로 써서 「주」⇄「작업주」가 같은 주를 가리키게 한다.
// 그래서 기준일이 토요일이면 직전 월~금, 일요일이면 다가오는 월~금이 된다.
export function workWeekDays(anchor: Date): Date[] {
  return weekDays(anchor).slice(1, 6)
}

// 작업주 보기의 「새 일정」 기본 시작(WP-1815 리뷰 후속). 보고 있는 주의 주말이 오늘이면 5열 격자에 안 보이므로 날짜만 가까운
// 평일(토 → 금, 일 → 월)로 옮기고 시각은 둔다. 평일이거나 다른 주를 보는 중이면 undefined(지금 시각 — 「주」 보기와 같음) —
// 다른 주의 끝 날로 옮기면 주말에 지난 주를 보다가 과거 일정을 만들게 된다.
export function workWeekNewStart(anchor: Date, now: Date): Date | undefined {
  const dow = now.getDay()
  if (dow !== 0 && dow !== 6) return undefined
  if (!weekDays(anchor).some((d) => isSameDay(d, now))) return undefined
  // 날짜는 격자가 그리는 열(workWeekDays)에서 고른다 — 열 규칙이 바뀌어도 고른 날이 격자 밖으로 나가지 않게.
  const days = workWeekDays(anchor)
  const day = dow === 6 ? days[days.length - 1] : days[0]
  const start = new Date(now)
  start.setFullYear(day.getFullYear(), day.getMonth(), day.getDate())
  return start
}

// 뷰별 서버 조회 범위(ISO). 겹침 쿼리에 사용.
export function visibleRange(view: CalendarViewType, anchor: Date): { from: string; to: string } {
  let start: Date
  let end: Date
  if (view === 'month') {
    start = startOfWeek(startOfMonth(anchor), { weekStartsOn: 0 })
    end = addDays(start, 42)
  } else if (view === 'agenda') {
    // 목록은 머리에 쓴 달의 1일 00:00 ~ 다음 달 1일 00:00(WP-3699) — 머리·범위·‹ › 가 한 단위여야 빠지는 날이 없다.
    start = startOfMonth(anchor)
    end = addMonths(start, 1)
  } else if (view === 'week' || view === 'workweek') {
    // 작업주(workweek)는 「주」와 같은 범위(일 00:00 ~ 다음 일 00:00)를 조회한다 — 일정 목록 쿼리 키가 같아 주 ⇄ 작업주 전환 때
    // 캐시를 공유해 빈 격자 깜빡임이 없다. 화면은 TimeGrid 의 days(월~금)가 잘라 보인다.
    start = startOfWeek(anchor, { weekStartsOn: 0 })
    end = addDays(start, 7)
  } else {
    start = startOfDay(anchor)
    end = addDays(start, 1)
  }
  return { from: start.toISOString(), to: end.toISOString() }
}

// ‹ › 한 번에 옮기는 단위 — 이동과 단추 이름이 함께 써 둘이 어긋나지 않게 한다. 목록은 범위가 달이라 달 단위다(WP-3699).
export function calendarStepUnit(view: CalendarViewType): 'month' | 'week' | 'day' {
  if (view === 'month' || view === 'agenda') return 'month'
  return view === 'day' ? 'day' : 'week'
}

// 사용자가 실제로 보는 기간(ISO) — 작업주는 월 00:00 ~ 토 00:00(배타), 그 외는 조회 범위와 같다.
// AI 화면 컨텍스트의 기간·일정 수를 화면과 맞추는 데 쓴다(조회 범위는 주와 공유해 일~토를 다 받아 오기 때문).
export function screenRange(view: CalendarViewType, anchor: Date): { from: string; to: string } {
  if (view !== 'workweek') return visibleRange(view, anchor)
  // 월~금 정의는 workWeekDays 한 곳에 둔다 — 화면 열과 AI 기간이 어긋나지 않게.
  const days = workWeekDays(anchor)
  return { from: days[0].toISOString(), to: addDays(days[days.length - 1], 1).toISOString() }
}

// 종일 일정의 "의도한 캘린더 날짜"를 타임존 독립적으로 복원해 로컬 자정 Date 로 반환한다.
// 종일 저장 표현이 두 갈래다: 동기화(M365)는 UTC 자정 [D 00:00Z, D+1 00:00Z), 로컬 생성은
// 현지 자정 instant(KST 는 전날 15:00Z). 둘 다 어떤 UTC 자정에서 ±12h 안에 있으므로, 백엔드
// CalendarEventService.toGraphDateTime 과 동일하게 instant 에 +12h 를 더해 가장 가까운 UTC 자정으로
// 반올림하면 의도 날짜가 복원된다. instant 비교를 쓰면 UTC 자정 종일이 KST 에서 +9h 밀려 배타적
// end(D+1 00:00Z = D+1 09:00 KST)가 다음 날 셀에 걸려 양일에 찍힌다(현충일 6/6·6/7 버그).
// 종일 일정의 날짜 표시·정렬·셀 매칭은 모두 이 헬퍼로 통일한다(MonthView·TimeGrid·AgendaView).
export function allDayLocalDate(iso: string): Date {
  const shifted = new Date(new Date(iso).getTime() + 12 * 60 * 60 * 1000)
  return new Date(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate())
}

// yyyymmdd 정수 키 — 날짜 비교용(시각 시프트 차단).
export function dayKey(day: Date): number {
  return day.getFullYear() * 10000 + (day.getMonth() + 1) * 100 + day.getDate()
}

// 일정이 걸친 날짜 구간 [firstKey, lastKey](yyyymmdd 정수, 양끝 포함). 구간이 비었거나 날짜를 읽을 수 없으면 null.
// eventsOnDay 와 eventsByDayKey 가 같은 칸 판정 규칙을 쓰도록 한 곳에 둔다.
export function eventDayKeyRange(e: CalendarEvent): [number, number] | null {
  if (e.allDay) {
    // 종일은 시각이 아니라 캘린더 날짜로 half-open [start,end) 비교(배타적 end 날짜 제외).
    // 자정 경계가 아닌 시각(같은 날 10:30~11:00)으로 저장된 종일 일정은 날짜로 바꾸면 시작=종료가 되어 어느 칸에도 걸리지 않았다 —
    // 일정 창(normalizeAllDayRange)처럼 종료 ≤ 시작이면 시작 날 하루 일정으로 본다(WP-1172).
    const startKey = dayKey(allDayLocalDate(e.startsAt))
    const endKey = dayKey(allDayLocalDate(e.endsAt))
    if (endKey <= startKey) return [startKey, startKey]
    // 마지막 날은 배타 끝의 실제 전날 키 — endKey - 1 은 월 초에서 실제 날짜가 아니라(20261100) 「보이는 마지막 날 뒤로 이어지나」 판정(WP-3024)이 틀렸다.
    const end = allDayLocalDate(e.endsAt)
    return [startKey, dayKey(new Date(end.getFullYear(), end.getMonth(), end.getDate() - 1))]
  }
  // 타임드: 시작 ≤ 그날 끝 && 종료 > 그날 시작. 종료 직전(1ms 전)이 속한 날까지가 마지막 날이다.
  const firstKey = dayKey(new Date(e.startsAt))
  const lastKey = dayKey(new Date(new Date(e.endsAt).getTime() - 1))
  // NaN(잘못된 날짜)이면 비교가 false 라 함께 걸러진다.
  return firstKey <= lastKey ? [firstKey, lastKey] : null
}

// 특정 날짜와 겹치는 일정.
export function eventsOnDay(events: CalendarEvent[], day: Date): CalendarEvent[] {
  const cellKey = dayKey(day)
  return events.filter((e) => {
    const range = eventDayKeyRange(e)
    return range !== null && range[0] <= cellKey && cellKey <= range[1]
  })
}

// days(월 그리드 등) 각 칸에 걸친 일정을 날짜 키(yyyymmdd)별로 한 번에 나눈다. 월 보기가 칸마다 eventsOnDay 로
// 전체 일정의 날짜를 다시 파싱하던 것을, 일정당 한 번만 파싱(eventDayKeyRange)하고 칸마다는 정수 키만 비교하도록 줄인다.
// 칸 안 순서는 입력(events) 순서이고, 일정이 없는 칸·days 밖 날짜는 키가 없다(쓰는 쪽이 `?? []`).
export function eventsByDayKey(events: CalendarEvent[], days: Date[]): Map<number, CalendarEvent[]> {
  const result = new Map<number, CalendarEvent[]>()
  // days 가 연속이라고 가정하지 않고 실제로 주어진 칸의 키만 쓰며, 같은 날짜가 반복돼도 일정이 두 번 들어가지 않게 중복을 없앤다.
  const cellKeys = [...new Set(days.map(dayKey))]
  for (const e of events) {
    const range = eventDayKeyRange(e)
    if (!range) continue
    for (const key of cellKeys) {
      if (key < range[0] || key > range[1]) continue
      const list = result.get(key)
      if (list) list.push(e)
      else result.set(key, [e])
    }
  }
  return result
}

// 시간 그리드(주·일 보기) 한 칸 = 1시간 높이(px).
export const HOUR_SLOT_PX = 48

/** 오늘이 없는 기간(지난·다음 주 등)을 열 때 처음 보이는 시각 — 업무 시작 무렵(WP-1557). */
export const WORKDAY_START_HOUR = 8

/**
 * 그날 0시부터 지난 시간(시간 단위, 분은 소수로) — 시간 그리드 세로 축(WP-1557). 현재 시각 선(nowLineTop)과
 * 일정 블록(timedEventBox)이 같은 식을 써 선이 일정 시작 위치와 어긋나지 않게 한 곳에 둔다.
 */
export function hourOffset(date: Date): number {
  return date.getHours() + date.getMinutes() / 60
}

/** 시간 그리드에서 현재 시각 선의 top(px, 그날 0시 기준) — 시간 단위 위치에 한 칸 높이를 곱한다(WP-1557). */
export function nowLineTop(now: Date): number {
  return hourOffset(now) * HOUR_SLOT_PX
}

/**
 * 주·일 보기를 처음 열 때 시간 그리드의 scrollTop(px)(WP-1557) — 늘 0시부터 보이면 지금 시각을 찾아 내려야 했다.
 * 보이는 날 중 오늘이 있으면 현재 시각 선이 맨 위에 붙지 않게 1시간 위부터(0 아래로는 자름),
 * 오늘이 없는 기간이면 업무 시작 시각(WORKDAY_START_HOUR)부터 보인다.
 */
export function initialGridScrollTop(days: Date[], now: Date): number {
  if (days.some((d) => isSameDay(d, now))) return Math.max(0, nowLineTop(now) - HOUR_SLOT_PX)
  return WORKDAY_START_HOUR * HOUR_SLOT_PX
}

// 시간 블록 레이아웃 높이의 최소(px) — 15·20분 일정이 이보다 작게 그려지지 않는다. timedEventBox(레이아웃)와
// timedBlockDrawHeight(그리기)가 같은 수를 쓰게 한 곳에 둔다(WP-2927).
const MIN_TIMED_BLOCK_PX = 16

// 하루 전체 높이(px) — 시간 그리드 하단(24:00 줄)이 여기서 끝난다. 자정 끝 조각을 이 줄 아래로 넘기지 않게 하는 기준(WP-2947).
const DAY_END_PX = 24 * HOUR_SLOT_PX

// 시간 그리드에서 타임드 일정 블록의 top·height(px) — 그 날에 걸친 구간만 그린다(WP-539). 자정을 넘기는 일정은 시작한 날엔
// 시작~24시, 이어지는 날엔 0시~종료로 잘린다. 시·분만 보면 두 날 모두 시작 시각 위치의 최소 높이 조각이 됐다.
// dayEnd 는 조각이 그날 24시까지 그려질 때(끝이 다음 날 0시 이상이라 그날 안으로 잘린 때) true — 아래에 그릴 날 칸이 없어
// 그리기 틈을 두지 않는 조각 판정에 쓴다(WP-2927 리뷰 후속).
export interface TimedEventBox {
  top: number
  height: number
  dayEnd: boolean
}

export function timedEventBox(event: CalendarEvent, day: Date): TimedEventBox {
  const dayStart = startOfDay(day)
  const nextDay = addDays(dayStart, 1)
  const start = new Date(event.startsAt)
  const end = new Date(event.endsAt)
  // 그날 안으로 자른 시작·종료의 「시각(시간 단위)」 — 하루를 넘어가면 0시·24시로.
  const startHour = start <= dayStart ? 0 : hourOffset(start)
  const dayEnd = end >= nextDay
  const endHour = dayEnd ? 24 : hourOffset(end)
  // 자정 직전에 시작하는 짧은 조각이 24:00 줄 아래로 넘치지 않게(WP-2947) — 높이는 최소 16px 를 그대로 지키고(잘려 0~4px
  // 로 사라지거나 누를 수 없던 것을 막는다), 그 대신 top 을 올려 블록이 24:00 줄에서 끝나게 한다. 시작이 23:40 이후일 때만
  // 올라가고(그 전은 원래 자리에서 16px 가 24:00 안에 든다). 겹침 판정은 같은 top 을 쓰고, 늘리기 손잡이는 블록에 그대로
  // 붙는다 — 다만 올라간 조각의 위쪽 손잡이는 실제 시작 시각과 최대 20분 어긋날 수 있다(최소 높이를 택한 대가).
  const top = Math.min(startHour * HOUR_SLOT_PX, DAY_END_PX - MIN_TIMED_BLOCK_PX)
  const height = Math.max((endHour - startHour) * HOUR_SLOT_PX, MIN_TIMED_BLOCK_PX)
  return { top, height, dayEnd }
}

// 맞닿은 일정 사이에 배경이 보이는 세로 틈 크기(px) — 가로 틈(timedEventColumnStyle)과 같게 2px(WP-2927).
export const TIMED_BLOCK_GAP_PX = 2

/**
 * 시간 블록의 그리기 높이(px) — 레이아웃 높이는 그대로 두고(겹침 판정·시작 위치 유지, WP-1154 재발 방지) 그리기에서만
 * 아래쪽을 2px 줄여 맞닿은 일정 사이에 2px 틈을 만든다(WP-2927). 위쪽을 줄이면 시각 줄·NowLine·초점 칸과 시작 위치가 어긋난다.
 * 최소 16px — 15·20분 일정(레이아웃 최소 16px)이 틈 때문에 더 작게 그려지지 않게 한다. 레이아웃이 늘 16px 이상이라
 * 그리기 높이가 레이아웃을 넘지 않는다(WP-2947 — 자정 직전 조각은 top 을 올려 24:00 줄에서 끝낸다).
 * atDayEnd(그날 24시까지 그려지는 조각)는 틈을 두지 않는다 — 아래에 맞닿을 일정이 없고(날 칸이 끝난 자리) 이어지는 날로
 * 이어짐을 보여야 해서 레이아웃 높이를 그대로 그린다(WP-2927 리뷰 후속).
 */
export function timedBlockDrawHeight(height: number, atDayEnd = false): number {
  if (atDayEnd) return height
  return Math.max(MIN_TIMED_BLOCK_PX, height - TIMED_BLOCK_GAP_PX)
}

/**
 * 여러 날에 걸친 타임드 일정의 날별 조각에 붙일 라벨(WP-1910). 조각마다 같은 시작 시각을 쓰면 이어지는 날에도 「오전 09:00」이
 * 떠서 그날 일정이 언제 끝나는지·언제부터 이어지는지 알 수 없었다. 그래서 조각의 자리에 따라 다르게 보인다.
 * - 시작한 날: 시작 시각(「09:00」 — 캘린더 시각은 24시간 표기, WP-1909)
 * - 마지막 날(끝이 그날 안): 「~」와 끝 시각(「~18:00」)
 * - 가운데 날(하루 전체를 덮는 날): 시작 날짜부터(「12/2부터」, 해가 다르면 「2026/12/30부터」) — 어느 날부터 이어지는지 알려준다.
 * 끝이 정확히 다음 날 0시이면 그 날이 실제 마지막 날이다(eventsOnDay 는 end > dayStart 로 판정해 다음 날엔 조각을 그리지 않는다).
 * 이때 「~00:00」은 그날 0시에 끝나는 것처럼 읽히므로 목록 보기(agendaTimeLabels)와 같이 「~24:00」으로 보인다.
 * 끝이 다음 날 0시보다 뒤일 때만 가운데 날로 본다.
 */
export function timedSegmentLabel(event: CalendarEvent, day: Date): string {
  const dayStart = startOfDay(day)
  const nextDay = addDays(dayStart, 1)
  const start = new Date(event.startsAt)
  const end = new Date(event.endsAt)
  // 시작이 그날 0시 이후면 시작한 날 조각 — 시작 시각을 그대로 보인다.
  if (start >= dayStart) return formatLocalClockTime24(event.startsAt)
  // 끝이 다음 날 0시까지면 마지막 날 조각 — 끝 시각을 「~」와 함께 보인다. 자정 종료의 「24:00」은 목록과 같은
  // endClock24(isNextMidnightEnd) 한 규칙으로 정한다(WP-1909 리뷰 후속 — 판정이 두 곳이면 초가 붙은 끝에서 어긋났다).
  if (end <= nextDay) return `~${endClock24(start, end)}`
  // 그 밖은 하루 전체를 덮는 가운데 날 — 시작 날짜부터 이어진다고 보인다(해가 다르면 연도 포함).
  return `${formatLocalMonthDaySlash(event.startsAt, day)}부터`
}

/**
 * 시간 그리드 블록 배치 — 그날 위치·높이(정수 px)에 더해, 겹치는 일정끼리 나눈 열 번호(lane)·그 묶음의 열 수(lanes)·오른쪽으로 넓혀
 * 차지하는 열 수(span).
 */
export interface TimedEventLayout {
  event: CalendarEvent
  top: number
  height: number
  /** 조각이 그날 24시까지 그려지는지 — 그리기 틈을 두지 않는 판정(WP-2927 리뷰 후속), timedEventBox 의 값을 그대로 넘긴다. */
  dayEnd: boolean
  lane: number
  lanes: number
  span: number
}

/**
 * 그날의 타임드 일정을 겹치는 묶음마다 열로 나눈다(WP-1138). 모든 블록을 같은 자리·폭으로 그리면 뒤 일정이 앞 일정을 덮어
 * 제목도 안 보이고 누를 수도 없었다. 그려지는 세로 구간(최소 높이 16px 포함)이 이어지는 일정들을 한 묶음으로 보고, 시작이 이른 순(같으면 긴
 * 것 먼저)으로 비어 있는 가장 왼쪽 열에 넣는다. 겹치지 않는 일정은 한 열(전체 폭) 그대로다.
 * 묶음 열 수로 폭을 똑같이 나누면 오른쪽 열이 그 시간에 비어 있어도 짧은 일정이 좁게 그려졌다(WP-1154) — 오른쪽 열들이 그 일정의 세로
 * 구간에서 비어 있는 만큼 넓혀(span) 그린다.
 */
export function layoutTimedEvents(events: CalendarEvent[], day: Date): TimedEventLayout[] {
  // 위치·높이는 정수 px 로 맞춘다 — 분 단위 px 는 소수라(01:10 = 56.000…01px) 맞닿은 일정이 겹친 것으로 갈렸고, 겹침 판정만
  // 반올림하고 그리기는 소수로 하면 「겹치지 않는다」고 본 두 블록이 1px 미만 포개져 그려졌다(WP-1154). 판정과 그리기가 같은 값을 쓴다.
  const boxes = events
    .map((event) => {
      const box = timedEventBox(event, day)
      const top = Math.round(box.top)
      return { event, top, height: Math.round(box.top + box.height) - top, dayEnd: box.dayEnd, lane: 0, lanes: 1, span: 1 }
    })
    .sort((a, b) => a.top - b.top || b.height - a.height)
  let cluster: TimedEventLayout[] = []
  let laneEnds: number[] = []
  let clusterEnd = -Infinity
  const closeCluster = () => {
    const lanes = laneEnds.length
    // 열별 블록 — 넓히기 판정에서 그 열의 블록만 본다(span 은 1 에서 시작).
    const byLane: TimedEventLayout[][] = Array.from({ length: lanes }, () => [])
    for (const b of cluster) byLane[b.lane].push(b)
    for (const b of cluster) {
      b.lanes = lanes
      // 오른쪽 열마다 그 일정의 세로 구간과 겹치는 블록이 없으면 넓힌다 — 처음 막히는 열에서 멈춘다.
      const bottom = b.top + b.height
      while (b.lane + b.span < lanes && !byLane[b.lane + b.span].some((c) => c.top < bottom && b.top < c.top + c.height)) b.span++
    }
    cluster = []
    laneEnds = []
  }
  for (const box of boxes) {
    const bottom = box.top + box.height
    // 지금 묶음의 가장 아래보다 아래에서 시작하면 겹치지 않는다 — 묶음을 닫고 새로 시작한다.
    if (box.top >= clusterEnd) closeCluster()
    const free = laneEnds.findIndex((end) => end <= box.top)
    box.lane = free === -1 ? laneEnds.length : free
    laneEnds[box.lane] = bottom
    cluster.push(box)
    clusterEnd = Math.max(clusterEnd, bottom)
  }
  closeCluster()
  return boxes
}

/**
 * 블록의 가로 위치·폭(CSS) — 날짜 칸 양옆 2px 안쪽을 묶음 열 수로 나눠, lane 열부터 span 열만큼 차지한다(WP-1154).
 * 예전에는 폭에 최소 4px 를 두고 left 는 열 비율 그대로라, 좁은 모바일 칸에 10개쯤 겹치면 마지막 블록이 옆 날짜로 넘쳤다. 이제 폭은 늘 자기
 * 열 몫 안이라 칸을 넘지 않는다. 옆 블록과의 2px 틈은 열 몫이 넉넉할 때만 두고, 좁으면 틈을 줄여 블록이 사라지지 않게 한다.
 * 맨 오른쪽 열에 닿는 블록은 틈을 두지 않는다(칸 오른쪽 2px 여백이 이미 있다). 안쪽 여백도 열 몫에 맞춰 줄인다.
 */
export function timedEventColumnStyle(
  lane: number,
  span: number,
  lanes: number,
): { left: string; width: string; paddingInline: string } {
  const inner = '(100% - 4px)'
  // 이 블록이 차지하는 열 몫(span 열).
  const share = `calc(${inner} * ${span / lanes})`
  return {
    left: `calc(2px + ${inner} * ${lane / lanes})`,
    // 좁으면 틈을 줄여 최소 4px(열 몫이 그보다 작으면 열 몫 전부)을 지킨다 — 예전 최소 4px 처럼 보이되 칸 밖으로는 넘지 않는다.
    width: lane + span >= lanes ? share : `max(calc(${share} - 2px), min(4px, ${share}))`,
    // 좌우 안쪽 여백도 열 몫에 맞춰 줄인다 — 고정 4px 이면 border-box 폭이 여백 합(8px)보다 작아지지 못해 좁은 칸에서 다시 넘쳤다.
    paddingInline: `min(4px, calc(${share} / 4))`,
  }
}

// 해당 날짜(yyyy-MM-dd)에 마감인 이슈 마커. dueDate 는 날짜 단위라 시각 비교 없이 키 매칭.
export function issueDuesOnDay(dues: IssueDueMarker[], day: Date): IssueDueMarker[] {
  const key = format(day, 'yyyy-MM-dd')
  return dues.filter((d) => d.dueDate.slice(0, 10) === key)
}

// 시간 그리드 드래그로 고르는 단위(WP-949) — 30분. 한 시간 칸(HOUR_SLOT_PX)의 절반 높이다.
export const DRAG_SLOT_MINUTES = 30
/** 30분 칸 한 칸의 높이(px) — 만들기 끌기와 옮기기 끌기(calendarMove)가 함께 쓴다. */
export const DRAG_SLOT_PX = (HOUR_SLOT_PX * DRAG_SLOT_MINUTES) / 60
/** 끌기로 보는 최소 이동(px) — 이보다 덜 움직이고 놓으면 클릭으로 둔다. 만들기 끌기(TimeGrid)와 옮기기 끌기(useEventMoveDrag)가 함께 쓴다. */
export const DRAG_THRESHOLD_PX = 4

/**
 * 시간 그리드에서 끈 구간(열 맨 위 기준 y px 두 점) → 그날의 시작·종료 시각(WP-949). 위아래 어느 쪽으로 끌어도 되고,
 * 두 점이 든 30분 칸을 모두 덮도록 시작은 내림·종료는 올림한다. 열 밖으로 끌면 그날 0시~24시 안으로 자른다 — 날짜를 넘기는
 * 드래그는 다루지 않는다(시작한 열의 날만).
 */
export function dragSlotRange(day: Date, y1: number, y2: number): { start: Date; end: Date } {
  const slots = (24 * 60) / DRAG_SLOT_MINUTES
  const clampSlot = (y: number) => Math.min(Math.max(Math.floor(y / DRAG_SLOT_PX), 0), slots - 1)
  const from = clampSlot(Math.min(y1, y2))
  const to = clampSlot(Math.max(y1, y2)) + 1
  // 벽시계 기준으로 더한다(setMinutes) — 밀리초로 더하면 서머타임 바뀌는 날 한 시간 어긋난다.
  const at = (slot: number) => {
    const d = startOfDay(day)
    d.setMinutes(slot * DRAG_SLOT_MINUTES)
    return d
  }
  return { start: at(from), end: at(to) }
}

// 시간축(0~23시) 슬롯.
export const HOURS = Array.from({ length: 24 }, (_, h) => h)

// ISO instant(UTC 'Z' 또는 오프셋 포함) → datetime-local 표시 문자열 'YYYY-MM-DDTHH:mm'.
// 반드시 브라우저 로컬 타임존으로 변환한다 — 오프셋을 무시하고 iso.slice(0,16) 하면
// 백엔드가 UTC('06:00Z')로 저장한 시각이 KST 사용자에게 9시간 이른 시각으로 표시된다(일정 카드 06시 버그).
// EventDialog 의 ISO↔datetime-local 변환과 동일 로직. null/빈/파싱불가 입력은 '' 반환.
export function isoToLocalInput(iso: string | null | undefined): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}

/**
 * datetime-local 두 값의 순서가 뒤집혔는지(WP-727) — 둘 다 있고 종료가 시작과 같거나 앞서면 true. 같은 형식(YYYY-MM-DDTHH:mm)이라 문자열 비교가
 * 시각 순서와 같다. 일정 제안 카드가 승인 전에 막는 데 쓴다(서버도 「종료 시각은 시작 시각보다 뒤여야 합니다」로 거절한다).
 */
export function isLocalRangeReversed(startsAt: string, endsAt: string): boolean {
  return !!startsAt && !!endsAt && endsAt <= startsAt
}

/**
 * 일정 제안 카드의 읽기전용 시간 표시 — 'YYYY-MM-DD HH:mm ~ HH:mm'(종료 없으면 시작만).
 * UTC 로 저장된 제안 시각을 브라우저 로컬(KST)로 바꿔 보여 준다 — 확인 대기·확정 블록이 같은 규칙을 쓴다.
 * 끝나는 날이 다르면 종료에 날짜(MM-DD, 해가 다르면 YYYY-MM-DD)를 붙인다 — 시각만 붙이면 이틀 일정이 두 시간짜리로 보였다(WP-1120).
 * 끝은 배타적이라 정확히 다음 날 0시에 끝나면 같은 날 '~ 24:00' 이다(캘린더 일정 상세의 eventTimeLines 와 같은 규칙).
 * 종일이면 시각 없이 'YYYY-MM-DD (종일)', 여러 날이면 'YYYY-MM-DD ~ MM-DD (종일)'. 날짜는 캘린더 화면과 같은
 * {@link allDayLocalDate} 로 복원하고 종료는 배타적(다음 날 자정)이라 하루를 뺀다 — instant 로 보면 '00:00 ~ 00:00' 이었다.
 * 읽을 수 없는 시작은 빈 문자열, 읽을 수 없는 종료는 없는 것으로 본다 — 렌더 중 format 이 던지지 않게.
 */
export function proposalTimeRange(
  startsAt: string,
  endsAt: string | null | undefined,
  allDay?: boolean | null,
): string {
  const start = new Date(startsAt)
  if (Number.isNaN(start.getTime())) return ''
  const parsedEnd = endsAt ? new Date(endsAt) : null
  const end = parsedEnd && !Number.isNaN(parsedEnd.getTime()) ? parsedEnd : null
  if (allDay) {
    const first = allDayLocalDate(startsAt)
    const last = end ? addDays(allDayLocalDate(end.toISOString()), -1) : first
    const from = format(first, 'yyyy-MM-dd')
    if (last <= first) return `${from} (종일)`
    return `${from} ~ ${format(last, isSameYear(first, last) ? 'MM-dd' : 'yyyy-MM-dd')} (종일)`
  }
  const from = format(start, 'yyyy-MM-dd HH:mm')
  if (!end) return from
  if (isSameDay(start, end)) return `${from} ~ ${format(end, 'HH:mm')}`
  // 배타적 끝 — 1ms 앞이 시작과 같은 날이면 자정에 끝나는 일정이다.
  if (isNextMidnightEnd(start, end) && isSameDay(start, new Date(end.getTime() - 1))) return `${from} ~ ${endClock24(start, end)}`
  return `${from} ~ ${format(end, isSameYear(start, end) ? 'MM-dd HH:mm' : 'yyyy-MM-dd HH:mm')}`
}

export { addDays, endOfMonth, startOfMonth }

// 사이드바 표시 토글 상태.
// hiddenCalendarIds: 명시적으로 숨긴 캘린더(목록에 없으면 표시 = 신규 캘린더 자동 표시).
// invited: 내 캘린더가 아닌 '초대받은 일정' 표시 여부. issueDues: 이슈 마감 오버레이.
export interface CalendarLayers {
  hiddenCalendarIds: number[]
  issueDues: boolean
  invited: boolean
}

// 표시 설정은 사용자·워크스페이스별로 저장한다(WP-701) — 같은 브라우저의 다음 사용자에게 앞 사용자의 숨김 설정이 남지 않게.
const LAYERS_BASE = 'calendar.layers'
const DEFAULT_LAYERS: CalendarLayers = { hiddenCalendarIds: [], issueDues: true, invited: true }

export function loadLayers(owner: StorageOwner): CalendarLayers {
  try {
    const raw = localStorage.getItem(userScopedKey(LAYERS_BASE, owner))
    if (!raw) return { ...DEFAULT_LAYERS, hiddenCalendarIds: [] }
    const p = JSON.parse(raw) as Partial<CalendarLayers>
    return {
      hiddenCalendarIds: Array.isArray(p.hiddenCalendarIds) ? p.hiddenCalendarIds : [],
      issueDues: p.issueDues ?? DEFAULT_LAYERS.issueDues,
      invited: p.invited ?? DEFAULT_LAYERS.invited,
    }
  } catch {
    return { ...DEFAULT_LAYERS, hiddenCalendarIds: [] }
  }
}

export function saveLayers(owner: StorageOwner, layers: CalendarLayers): void {
  try {
    localStorage.setItem(userScopedKey(LAYERS_BASE, owner), JSON.stringify(layers))
  } catch {
    // 저장 불가 — 무시.
  }
}

// 마지막으로 쓴 보기(WP-948) — 다시 들어오면 그 보기로 연다. 표시 설정처럼 사용자·워크스페이스별 localStorage 에 둔다.
// 데스크톱과 모바일은 기본 보기(월·목록)도 화면 폭도 달라 따로 기억한다 — 모바일에서 고른 목록이 데스크톱을 목록으로 열지 않게.
/** 마지막 보기 키 — `calendar.lastView.<desktop|mobile>` + 주인(사용자·워크스페이스). 읽기·쓰기가 같은 키를 쓰게 한 곳에서 만든다. */
function lastViewKey(owner: StorageOwner, mobile: boolean): string {
  return userScopedKey(`calendar.lastView.${mobile ? 'mobile' : 'desktop'}`, owner)
}

/** 저장된 마지막 보기. 없거나 알 수 없는 값이거나 저장소를 못 읽으면 null(호출자가 기본 보기를 쓴다). */
export function loadLastView(owner: StorageOwner, mobile: boolean): CalendarViewType | null {
  try {
    const raw = localStorage.getItem(lastViewKey(owner, mobile))
    return raw && Object.hasOwn(CALENDAR_VIEW_LABEL, raw) ? (raw as CalendarViewType) : null
  } catch {
    return null
  }
}

/** 사용자가 고른 보기를 마지막 보기로 저장한다. 저장소를 못 쓰면 조용히 넘어간다(다음에 기본 보기로 열린다). */
export function saveLastView(owner: StorageOwner, mobile: boolean, view: CalendarViewType): void {
  try {
    localStorage.setItem(lastViewKey(owner, mobile), view)
  } catch {
    // 저장 불가 — 무시.
  }
}

// 캘린더 표시 여부 — hiddenCalendarIds 에 없으면 표시(기본 표시).
export function isCalendarVisible(layers: CalendarLayers, calendarId: number): boolean {
  return !layers.hiddenCalendarIds.includes(calendarId)
}

// 캘린더 표시 토글 — 새 layers 반환.
export function toggleCalendar(layers: CalendarLayers, calendarId: number): CalendarLayers {
  const hidden = isCalendarVisible(layers, calendarId)
  return {
    ...layers,
    hiddenCalendarIds: hidden
      ? [...layers.hiddenCalendarIds, calendarId]
      : layers.hiddenCalendarIds.filter((id) => id !== calendarId),
  }
}

/**
 * 일정 표시 여부 — 사이드바 표시 토글을 존중한다.
 * 내 캘린더의 일정이면 캘린더별 토글을, 아니면(초대받아 보이는 다른 사람 캘린더 일정) '초대받은 일정' 토글을 따른다.
 */
export function isEventVisible(
  layers: CalendarLayers,
  myCalendarIds: ReadonlySet<number>,
  event: Pick<CalendarEvent, 'calendarId'>,
): boolean {
  return myCalendarIds.has(event.calendarId) ? isCalendarVisible(layers, event.calendarId) : layers.invited
}

/** 내 캘린더가 아닌(초대받아 보이는) 일정의 캘린더 라벨 — 사이드바 범례 「초대받은 일정」과 같은 말. */
export const INVITED_CALENDAR_LABEL = '초대받은 일정'

/**
 * 일정에 붙일 캘린더 이름(WP-604). 내 캘린더 일정이면 그 캘린더 이름, 초대받아 보이는 다른 사람 캘린더 일정이면 「초대받은 일정」 —
 * 주최자 캘린더 이름(「기본」 등)이 그대로 나오면 내 캘린더처럼 보였다. 내 캘린더 목록을 아직 못 받았으면(null) 판정할 수 없어 이름을 비운다 —
 * 일정의 이름을 먼저 보였다가 바꾸면 초대 일정에 주최자 캘린더 이름이 잠깐 비친다.
 */
export function eventCalendarLabel(
  event: Pick<CalendarEvent, 'calendarId' | 'calendarName'>,
  myCalendarIds: ReadonlySet<number> | null,
): string | null {
  if (myCalendarIds == null) return null
  return myCalendarIds.has(event.calendarId) ? event.calendarName : INVITED_CALENDAR_LABEL
}

/**
 * 미니 캘린더에 점을 찍을 날 — month 의 6주 그리드 중 보이는 일정이 있거나, 마감 레이어가 켜져 있고 마감 이슈가 있는 날.
 * 표시 토글을 끈 캘린더·레이어는 점에서도 빠져야 그리드와 어긋나지 않는다.
 */
export function markedDays(
  month: Date,
  events: CalendarEvent[],
  dues: IssueDueMarker[],
  showIssueDues: boolean,
  isVisible: (e: CalendarEvent) => boolean,
): Date[] {
  const visible = events.filter(isVisible)
  return monthMatrix(month).filter(
    (day) => eventsOnDay(visible, day).length > 0 || (showIssueDues && issueDuesOnDay(dues, day).length > 0),
  )
}

// 내가 이 일정의 주최자가 아닌지(WP-200) — 상세(GET /events/{id}) 응답 기준. 백엔드 수정·삭제 가드(requireOrganizer)와 같은 규칙:
// 내 역할이 ATTENDEE 이거나, 주최자가 나 아닌 다른 내부 사용자면 true. 외부 이메일 주최자 + 내 행 없음은 별칭으로 온 내 미팅일 수 있어 false.
// 목록 응답(attendees 없음)이나 참석자 행이 없는 옛 일정도 false.
export function isNotEventOrganizer(
  event: Pick<CalendarEvent, 'myRole' | 'attendees'> | null | undefined,
): boolean {
  if (!event) return false
  if (event.myRole === 'ATTENDEE') return true
  return event.myRole !== 'ORGANIZER' &&
    (event.attendees?.some((a) => a.role === 'ORGANIZER' && a.userId != null) ?? false)
}

// Outlook(M365 Graph) 연동 캘린더인가 — 캘린더 선택 항목에 「· Outlook」 표시를 붙일지 정한다.
export function isOutlookCalendar(c: { provider?: string | null }): boolean {
  return c.provider === 'M365_GRAPH'
}

// 반복 전환 판정에 필요한 캘린더 최소 필드 — Calendar 가 그대로 들어맞는다.
export type CalendarLike = { id: number; isDefault?: boolean; isReadOnly?: boolean; provider?: string | null }

/**
 * 반복 일정을 만들 Works 캘린더 id.
 * 서버가 외부(Outlook) 캘린더의 반복 일정을 422 로 거절하므로(WP-2170) 대신 쓸 곳을 찾는다.
 * 기본 + 쓰기 가능 + 비Outlook 을 우선하고, 없으면 비Outlook·쓰기 가능 첫 캘린더, 그것도 없으면 null.
 */
export function worksCalendarId(calendars: CalendarLike[]): number | null {
  const writable = calendars.filter((c) => !c.isReadOnly && !isOutlookCalendar(c))
  return (writable.find((c) => c.isDefault) ?? writable[0])?.id ?? null
}

// 쓰기 가능한 Outlook 캘린더인가 — 반복 불가 안내·수정 창 이동 막음(WP-2176)이 같은 판정을 쓴다.
export function isWritableOutlook(c: CalendarLike): boolean {
  return isOutlookCalendar(c) && !c.isReadOnly
}

// 쓰기 가능한 Outlook 캘린더가 있는가 — 있어야 「Outlook 캘린더는 반복 불가」 안내가 의미 있다.
export function hasWritableOutlook(calendars: CalendarLike[]): boolean {
  return calendars.some(isWritableOutlook)
}

/**
 * 반복 빈도 변경에 따른 캘린더 자동 전환·복원 (WP-2170).
 * 새 일정에서 반복을 켰는데 Outlook 이 선택돼 있으면 Works 캘린더로 옮기고 원래 id 를 기억하며,
 * 반복을 다시 끄면 그때만(자동 전환한 경우) 원래 캘린더로 되돌린다. 편집·그 밖의 변화는 건드리지 않는다.
 */
export function recurrenceCalendarSwitch(args: {
  isEdit: boolean
  prevFreq: string
  nextFreq: string
  calendarId: number | undefined
  switchedFromId: number | null
  calendars: CalendarLike[]
}): { calendarId: number | undefined; switchedFromId: number | null } {
  const { isEdit, prevFreq, nextFreq, calendarId, switchedFromId, calendars } = args
  const unchanged = { calendarId, switchedFromId }
  if (isEdit) return unchanged
  if (prevFreq === 'NONE' && nextFreq !== 'NONE') {
    const selected = calendars.find((c) => c.id === calendarId)
    const works = worksCalendarId(calendars)
    if (selected && isOutlookCalendar(selected) && works != null) {
      return { calendarId: works, switchedFromId: calendarId ?? null }
    }
    return unchanged
  }
  if (prevFreq !== 'NONE' && nextFreq === 'NONE' && switchedFromId != null) {
    // 창을 연 사이 M365 연결을 끊었거나 읽기 전용이 되어 원래 캘린더를 쓸 수 없으면 되돌리지 않고 지금 캘린더를 둔다
    // — 목록에 없는 id 로 저장하면 404/409 가 난다.
    const original = calendars.find((c) => c.id === switchedFromId)
    if (!original || original.isReadOnly) return { calendarId, switchedFromId: null }
    return { calendarId: switchedFromId, switchedFromId: null }
  }
  return unchanged
}

/**
 * 「새 일정 기본 캘린더」 확인 창이 권할 캘린더(WP-2171) — 쓸 수 있는(읽기 전용 아닌) 내 Outlook 캘린더 중 목록 순서 첫째. 없으면 null.
 * 위임·공유받은 Outlook 캘린더(tagsWritable false — WP-2172)는 권하지 않는다: 기본으로 두면 태그 일정이 Works 로 바뀌어 저장돼 「Outlook 에 만든다」는 뜻과 어긋난다.
 */
export function outlookPromptTarget(calendars: Calendar[]): Calendar | null {
  return calendars.find((c) => isOutlookCalendar(c) && !c.isReadOnly && c.tagsWritable !== false) ?? null
}

/**
 * Outlook 기본 캘린더 확인 창 판정(WP-2171).
 * - 'show': 창을 띄운다 — 아직 안 물었고(outlookPrompted === false), 권할 Outlook 캘린더가 있고, 지금 기본이 Works 캘린더다.
 * - 'mark': 창 없이 물었음만 기록한다 — 기본이 이미 Outlook 이거나 사용자가 고른 다른 캘린더(팀 등)라 물을 필요가 없다(다른 기기에서도 다시 안 묻게).
 * - 'none': 아무것도 하지 않는다 — 비활성(캘린더 화면·연결 직후 아님), 설정을 아직 모름, 이미 물었음, 권할 캘린더 없음.
 */
export function shouldPromptOutlookDefault(args: {
  settings?: CalendarSettings
  calendars: Calendar[]
  active: boolean
}): 'show' | 'mark' | 'none' {
  const { settings, calendars, active } = args
  if (!active || !settings || settings.outlookPrompted !== false) return 'none'
  if (!outlookPromptTarget(calendars)) return 'none'
  const current = calendars.find((c) => c.id === settings.defaultCalendarId)
  // 지정이 없거나(Works 로 폴백) 지금 기본이 Works 캘린더일 때만 묻는다 — Outlook·팀 캘린더 등 사용자가 이미 고른 기본은 건드리지 않고 기록만 한다
  if (!current || current.isDefault) return 'show'
  return 'mark'
}

export const EDIT_HINT_OUTLOOK_NO_RECURRENCE = 'Outlook 일정은 반복할 수 없습니다'
export const EDIT_HINT_RECURRING_TO_OUTLOOK = '반복 일정은 Outlook 캘린더로 옮길 수 없습니다'
export const EDIT_HINT_OUTLOOK_TARGET_NO_RECURRENCE = 'Outlook 캘린더로 옮기는 일정은 반복할 수 없습니다'
export const EDIT_HINT_TAGS_TO_SHARED_OUTLOOK = '태그가 있는 일정은 공유·위임받은 Outlook 캘린더로 옮길 수 없습니다'
export const EDIT_HINT_ATTENDEES_TO_OUTLOOK = '참석자가 있는 일정은 Outlook 캘린더로 옮길 수 없습니다'
export const EDIT_HINT_OUTLOOK_EVENT_NO_MOVE = 'Outlook 일정은 다른 캘린더로 옮길 수 없습니다'

export type EditOutlookGuard = {
  recurrenceLocked: boolean
  recurrenceHint: string | null
  disabledCalendarIds: ReadonlySet<number>
  calendarHint: string | null
  tagsLocked: boolean
}

/**
 * 일정 수정 창의 Outlook 제약 판정 (WP-2176).
 * 서버가 저장 때 막는 조합 — 외부 일정의 반복 규칙(422), 반복 일정의 Outlook 이동(422),
 * 태그 일정의 공유·위임 Outlook 이동(409) — 을 창에서 미리 막기 위해 비활성 대상과 안내 문구를 순수 함수로 정한다.
 * 지금 캘린더는 비활성에 넣지 않는다: 옮기지 않는 저장은 서버가 허용하므로(이미 Outlook 에 있는 고아 일정은 로컬 수정으로 둔다).
 */
export function editOutlookGuard(args: {
  event: { calendarId: number; external?: boolean; recurrenceRule: string | null }
  calendars: Array<CalendarLike & { tagsWritable?: boolean }>
  selectedCalendarId: number | undefined
  recurring: boolean
  hasTags: boolean
  /** 주최자 외 참석자가 있는가 — 서버가 참석자 있는 로컬 일정의 Outlook 이동을 422 로 거절한다 */
  hasAttendees: boolean
}): EditOutlookGuard {
  const { event, calendars, selectedCalendarId, recurring, hasTags, hasAttendees } = args
  // 외부(Outlook 원본) 일정: 반복 규칙이 없으면 반복을 새로 만들 수 없고, 다른 캘린더로 옮기는 것도 서버가 422 로 거절한다.
  // 그래서 지금 캘린더를 뺀 모든 캘린더를 비활성한다. (동기화된 Outlook 일정은 펼친 회차로 저장돼 반복 규칙을 갖지 않는다)
  // 읽기 전용 캘린더는 캘린더 목록에 없으니 세지 않는다 — 옮길 곳이 없으면 안내도 내지 않는다.
  if (event.external) {
    const disabledAll = new Set(calendars.filter((c) => c.id !== event.calendarId && !c.isReadOnly).map((c) => c.id))
    return {
      recurrenceLocked: !event.recurrenceRule,
      recurrenceHint: event.recurrenceRule ? null : EDIT_HINT_OUTLOOK_NO_RECURRENCE,
      disabledCalendarIds: disabledAll,
      calendarHint: disabledAll.size > 0 ? EDIT_HINT_OUTLOOK_EVENT_NO_MOVE : null,
      tagsLocked: false,
    }
  }
  // 로컬 일정이 옮겨 갈 수 있는 Outlook 후보 — 읽기 전용·지금 캘린더는 제외
  // (새 일정의 같은 제약은 EventDialog 의 recurringCreate·tagsWritable 규칙이 맡는다)
  const others = calendars.filter((c) => c.id !== event.calendarId && isWritableOutlook(c))
  const shared = others.filter((c) => c.tagsWritable === false)
  // 반복·참석자는 모든 Outlook 후보를, 태그는 공유·위임 Outlook 후보만 막는다
  const hints = [
    ...(recurring && others.length > 0 ? [EDIT_HINT_RECURRING_TO_OUTLOOK] : []),
    ...(hasTags && shared.length > 0 ? [EDIT_HINT_TAGS_TO_SHARED_OUTLOOK] : []),
    ...(hasAttendees && others.length > 0 ? [EDIT_HINT_ATTENDEES_TO_OUTLOOK] : []),
  ]
  const blockAll = (recurring || hasAttendees) && others.length > 0
  const disabled = new Set((blockAll ? others : hasTags ? shared : []).map((c) => c.id))
  const target = others.find((c) => c.id === selectedCalendarId)
  return {
    recurrenceLocked: !!target,
    recurrenceHint: target ? EDIT_HINT_OUTLOOK_TARGET_NO_RECURRENCE : null,
    disabledCalendarIds: disabled,
    calendarHint: hints.length > 0 ? hints.join(' · ') : null,
    tagsLocked: target?.tagsWritable === false,
  }
}

// 공급자 raw 문자열 → 사이드바 pill 라벨. IMAP 은 일정 동기화를 안 하므로 현재는 M365 만 실제 등장.
export function providerLabel(provider: string | null | undefined): string {
  switch (provider) {
    case 'M365_GRAPH':
      return 'M365'
    case 'IMAP':
      return 'IMAP'
    default:
      return provider ?? ''
  }
}

// 사이드바 섹션 그룹핑 결과. accounts 는 계정 첫 등장 순서를 유지한다.
export interface CalendarSourceGroups {
  local: Calendar[]
  accounts: { email: string; provider: string | null; calendars: Calendar[] }[]
}

// accountEmail 기준으로 로컬/연동 캘린더를 분리·그룹핑. 입력 정렬(position,id)은 백엔드가 보장.
export function groupCalendarsBySource(calendars: Calendar[]): CalendarSourceGroups {
  const local: Calendar[] = []
  const accounts: CalendarSourceGroups['accounts'] = []
  const byEmail = new Map<string, CalendarSourceGroups['accounts'][number]>()
  for (const c of calendars) {
    if (!c.accountEmail) {
      local.push(c)
      continue
    }
    let group = byEmail.get(c.accountEmail)
    if (!group) {
      group = { email: c.accountEmail, provider: c.provider ?? null, calendars: [] }
      byEmail.set(c.accountEmail, group)
      accounts.push(group)
    }
    group.calendars.push(c)
  }
  return { local, accounts }
}

/**
 * 캘린더 화면에서 일정을 칠할 색 키(WP-952) — 일정에 직접 고른 색 › 첫 번째 태그 색 › 캘린더 색. 서버 effectiveColor 는
 * 「직접 고른 색 › 캘린더 색」이라, 직접 고른 색(color)이 없을 때만 첫 태그 색을 끼워 넣는다. 태그는 칩과 같은 순서(이름순)라
 * 「첫 태그」는 일정에 처음 보이는 태그다. 태그는 사람마다 따로라 같은 일정도 보는 사람에 따라 색이 다를 수 있다.
 */
export function eventDisplayColor(e: Pick<CalendarEvent, 'color' | 'tags' | 'effectiveColor'>): string {
  if (e.color) return e.effectiveColor
  return e.tags?.[0]?.color ?? e.effectiveColor
}

/** 첫 태그 말고 남은 태그 색(겹치지 않게, 블록 색과 같은 색은 뺀다) — 일정 블록 옆 작은 점으로 보인다(WP-952). */
export function extraTagColors(e: Pick<CalendarEvent, 'color' | 'tags' | 'effectiveColor'>): string[] {
  const main = eventDisplayColor(e)
  const out: string[] = []
  for (const t of e.tags?.slice(1) ?? []) {
    if (t.color && t.color !== main && !out.includes(t.color)) out.push(t.color)
  }
  return out
}
