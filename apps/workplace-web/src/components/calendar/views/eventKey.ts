// 월 보기 일정 칩·「+N」 팝오버가 함께 쓰는 test id 키.
import type { CalendarEvent } from '@/types/calendar'

/** 일정 칩 test id 의 키 — 반복 일정은 회차 날짜까지 붙여 회차마다 다르게 한다. */
export function eventKey(e: CalendarEvent) {
  return e.occurrenceDate ? `${e.id}-${e.occurrenceDate}` : e.id
}
