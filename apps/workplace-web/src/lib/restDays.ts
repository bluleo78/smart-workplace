import { format } from 'date-fns'

import type { Holiday } from '@/api/holidays'

/** 날짜(yyyy-MM-dd) → 그날 공휴일 이름들. 같은 날 둘 이상이면 여러 개. */
export type HolidayMap = ReadonlyMap<string, readonly string[]>

/** 쉬는 날 종류 — 공휴일 > 일요일 > 토요일 순으로 우선한다. 평일이면 null. */
export type RestDayTone = 'holiday' | 'sunday' | 'saturday' | null

/** 공휴일 정보가 없을 때(로딩·실패) 쓰는 빈 맵 — 토·일 색은 유지되고 이름만 빠진다. 참조가 늘 같아 메모에 안전하다. */
export const EMPTY_HOLIDAYS: HolidayMap = new Map()

/** 서버 목록을 날짜별 이름 맵으로 바꾼다. 같은 날 여러 건이면 이름을 모두 모은다. */
export function holidaysByDate(list: Holiday[]): HolidayMap {
  const map = new Map<string, string[]>()
  for (const h of list) {
    const names = map.get(h.date)
    if (names) names.push(h.name)
    else map.set(h.date, [h.name])
  }
  return map
}

/** 그날의 쉬는 날 종류. 공휴일이면 토요일이어도 빨강(holiday)이다. */
export function restDayTone(day: Date, holidays: HolidayMap): RestDayTone {
  if (holidays.has(format(day, 'yyyy-MM-dd'))) return 'holiday'
  const dow = day.getDay()
  if (dow === 0) return 'sunday'
  if (dow === 6) return 'saturday'
  return null
}

/** 종류별 글자색 클래스 — 새 색을 만들지 않고 시맨틱 토큰만 쓴다. 평일은 빈 문자열. */
export function restDayTextClass(tone: RestDayTone): string {
  if (tone === 'saturday') return 'text-info-text'
  if (tone === 'holiday' || tone === 'sunday') return 'text-destructive-text'
  return ''
}

/** 그날 공휴일 이름(여럿이면 「·」로 이음). 공휴일이 아니면 null. */
export function holidayName(day: Date, holidays: HolidayMap): string | null {
  const names = holidays.get(format(day, 'yyyy-MM-dd'))
  return names && names.length > 0 ? names.join('·') : null
}
