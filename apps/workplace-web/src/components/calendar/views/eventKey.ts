// 월 보기 일정 칩·「+N」 팝오버가 함께 쓰는 test id 키.
import type { CalendarEvent } from '@/types/calendar'

/** 일정 칩 test id 의 키 — 반복 일정은 회차 날짜까지 붙여 회차마다 다르게 한다. */
export function eventKey(e: CalendarEvent) {
  return e.occurrenceDate ? `${e.id}-${e.occurrenceDate}` : e.id
}

/** 일정 요소에 다는 키 속성 이름 — 끌어 옮긴 뒤 다시 그려진 요소를 이 값으로 다시 찾아 초점을 돌려준다. */
export const EVENT_KEY_ATTR = 'data-event-key'

/** 일정 요소(칩·막대·시간 블록)에 펼쳐 넣을 키 속성 — bind() 와 TimeGrid 막대가 함께 쓴다. */
export function eventKeyAttr(e: CalendarEvent) {
  return { [EVENT_KEY_ATTR]: String(eventKey(e)) }
}
