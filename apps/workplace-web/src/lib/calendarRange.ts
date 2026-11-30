import { type CalendarEvent } from '@/types/calendar'

import { eventsOnDay } from './calendar'

// 캘린더 위젯 조회 범위 계산 — 카탈로그 CalendarWidget 과 모바일 요약 한 줄이 같은 쿼리 키(from/to)를 쓰도록 한곳에 둔다(WP-142).
//
// from/to 범위를 ISO datetime 으로 정규화한다(#460).
// AI 가 show_calendar 에 date-only("2026-06-22") 를 줄 수 있으나, 백엔드 /calendar/events 는
// @DateTimeFormat(ISO.DATE_TIME) OffsetDateTime 을 요구하므로 date-only 를 그대로 보내면 400 이 난다.
// from = 시작일 00:00, to = 종료일 +1일 00:00(종료일 포함 = exclusive end). 미지정 시 오늘.
// from==to(단일일)·to 미지정·역전 범위 모두 최소 하루 범위로 보정해 빈 범위를 방지한다.
// params.range('today'|'week')는 홈 대시보드 카탈로그 위젯(catalogRegistry)의 "기간" 필터가 보내는 상대 범위 —
// "오늘"은 from/to 미지정과 동일 효과, "week"는 오늘부터 7일 범위. 렌더 시점 기준으로 매번 계산해 정적 옵션값이 낡지 않게 한다.
export function resolveCalendarRange(params?: Record<string, unknown> | null): { from: string; to: string } {
  // 문자열(date-only 또는 ISO)을 그 날 로컬 00:00 Date 로 파싱. 유효하지 않으면 null.
  const startOfDay = (v: unknown): Date | null => {
    if (typeof v !== 'string' || !v.trim()) return null
    const d = new Date(v)
    if (Number.isNaN(d.getTime())) return null
    d.setHours(0, 0, 0, 0)
    return d
  }
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const fromDate = startOfDay(params?.from) ?? today
  let toDay = startOfDay(params?.to) ?? fromDate
  if (params?.range === 'week' && !params?.to) {
    toDay = new Date(fromDate)
    toDay.setDate(toDay.getDate() + 6)
  }
  // 종료일을 포함하도록 +1일. 역전(to<from) 시 from 기준으로 보정.
  const toExclusive = new Date(Math.max(toDay.getTime(), fromDate.getTime()))
  toExclusive.setDate(toExclusive.getDate() + 1)
  return { from: fromDate.toISOString(), to: toExclusive.toISOString() }
}

/**
 * 오늘 00:00~내일 00:00(로컬) ISO 범위 — 오늘 일정 본문(CalendarTodayBody)·요약 위젯(SynthesisLayer·useSynthesisCounts)·
 * 모바일 오늘 일정 요약이 모두 이 범위로 캘린더를 조회한다. 쿼리 키(from/to)가 어긋나면 TanStack Query 가 요청을
 * 합치지 못하므로 복제하지 않고 인자 없는 resolveCalendarRange(=오늘 하루)에 위임해 단일 출처로 둔다(WP-142).
 */
export function todayRange(): { from: string; to: string } {
  return resolveCalendarRange()
}

/**
 * 조회 결과에서 「오늘」 일정만 남긴다 — 서버의 오늘 범위 조회는 종일 일정의 저장 표현이 두 갈래
 * (M365 동기화분은 UTC 자정, 로컬 생성분은 로컬 자정)라 어제 종일 일정을 함께 돌려줄 수 있다.
 * 그래서 홈 「오늘」 표면은 캘린더 화면과 같은 eventsOnDay(종일은 날짜 비교, 시각 일정은 겹침)로 다시 거른다(WP-2198).
 */
export function onTodayEvents(events: CalendarEvent[], now: Date = new Date()): CalendarEvent[] {
  const onDay = new Set(eventsOnDay(events, now))
  // 시작·종료 시각 중 하나라도 읽을 수 없으면(null·잘못된 문자열) 날짜 판정이 불가능해 eventsOnDay 가 버린다.
  // 홈 위젯은 이를 「미정」 으로 보여 주는 기존 규칙(bodyRules.eventTime)이 있어 서버가 돌려준 그대로 남긴다.
  const readable = (v: string | null | undefined) => !!v && !Number.isNaN(new Date(v).getTime())
  const undeterminable = (e: CalendarEvent) => !readable(e.startsAt) || !readable(e.endsAt)
  return events.filter((e) => onDay.has(e) || undeterminable(e))
}

/**
 * params 가 resolveCalendarRange 에서 「오늘 하루」로 풀리는가 — from/to 가 없고 range 가 없거나 'today'.
 * 호출부가 이 규칙을 따로 베끼지 않게 resolveCalendarRange 옆에 둔다(WP-2198).
 */
export function isTodayParams(params?: Record<string, unknown> | null): boolean {
  return params?.from == null && params?.to == null && (params?.range == null || params.range === 'today')
}
