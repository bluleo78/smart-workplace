import { type CalendarEvent } from '@/types/calendar'

import { dayKey, eventDayKeyRange } from './calendar'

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
 * dayKey — 「오늘」로 쓸 기기 날짜 키(WP-2574). 홈의 오늘 일정 표면(요약 SynthesisLayer·모바일 한 줄 useSynthesisCounts·CalendarTodayBody)은
 * 모두 useLocalDateKey 날짜를 넘기고 거르기(onTodayEvents)도 같은 날짜로 한다 — 렌더 시각으로 재면 자정 직후 날짜 확인(최대 60초) 전에
 * 다시 그려질 때 표면마다 쿼리 키·날짜가 갈린다. 평소에는 인자 없는 호출과 같은 범위(같은 쿼리 키)다.
 */
export function todayRange(dayKey?: string): { from: string; to: string } {
  if (!dayKey) return resolveCalendarRange()
  // 기기 날짜 키(yyyy-MM-dd)의 로컬 00:00 — 'yyyy-MM-dd' 를 new Date 로 바로 읽으면 UTC 자정이라 서쪽 기기에서 하루 앞이 된다.
  const [y, m, d] = dayKey.split('-').map(Number)
  return resolveCalendarRange({ from: new Date(y, m - 1, d).toISOString() })
}

// 시작한 날 하루 구간 [키, 키] — eventDayKeyRange 가 null 인 일정의 대체 구간(WP-2200).
function startDayRange(e: CalendarEvent): [number, number] {
  const key = dayKey(new Date(e.startsAt))
  return [key, key]
}

/**
 * 조회 범위 [from, to)(resolveCalendarRange 결과, to 배타적)와 날짜로 겹치는 일정만 남긴다(입력 순서 유지).
 * 서버는 종일 일정의 저장 표현이 두 갈래(M365 동기화분은 UTC 자정, 로컬 생성분은 로컬 자정)라
 * 조회 범위 밖 종일 일정(어제·범위 다음 날)을 함께 돌려줄 수 있다. 캘린더 화면과 같은 칸 판정(eventDayKeyRange —
 * 종일은 날짜 비교, 시각 일정은 겹침)으로 범위의 첫 날~마지막 날 키와 겹치는지 다시 거른다(WP-2198, WP-2200).
 */
export function eventsInRange(events: CalendarEvent[], from: string, to: string): CalendarEvent[] {
  const fromKey = dayKey(new Date(from))
  // to 는 배타적이므로 1ms 전이 속한 날이 범위의 마지막 날이다.
  const toKey = dayKey(new Date(Date.parse(to) - 1))
  // 시작·종료 시각 중 하나라도 읽을 수 없으면(null·잘못된 문자열) 날짜 판정이 불가능하다.
  // 홈 위젯은 이를 「미정」 으로 보여 주는 기존 규칙(bodyRules.eventTime)이 있어 서버가 돌려준 그대로 남긴다.
  const readable = (v: string | null | undefined) => !!v && !Number.isNaN(new Date(v).getTime())
  return events.filter((e) => {
    if (!readable(e.startsAt) || !readable(e.endsAt)) return true
    // 길이 0 인 자정 일정·끝이 시작보다 앞선 시각 일정은 eventDayKeyRange 가 null 이다 — 서버가 범위 안이라 돌려준
    // 일정이 사라지지 않게 시작한 날 하루로 본다(WP-2200 코드 리뷰).
    const [first, last] = eventDayKeyRange(e) ?? startDayRange(e)
    return first <= toKey && last >= fromKey
  })
}

/**
 * 조회 결과에서 「오늘」 일정만 남긴다 — dayKey(기기 날짜 yyyy-MM-dd)의 로컬 하루 범위(todayRange)로 eventsInRange 에 위임한다(WP-2198).
 * 날짜를 꼭 받는다(WP-2574 리뷰 후속) — 조회 범위(todayRange(dayKey))와 같은 키를 넘겨야 자정 직후에도 범위와 거르기가 같은 날이다.
 */
export function onTodayEvents(events: CalendarEvent[], dayKey: string): CalendarEvent[] {
  const { from, to } = todayRange(dayKey)
  return eventsInRange(events, from, to)
}
