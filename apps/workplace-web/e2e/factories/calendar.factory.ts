// 캘린더 E2E 팩토리 — 일정·캘린더 컨테이너 응답 모킹용.
import type { Attendee, Calendar, CalendarEvent, EventNoteRef } from '../../src/types/calendar'
import type { WikiSearchResult } from '../../src/types/wiki'
import { wikiSearchResult } from './wiki.factory'

/** 참석자 행 팩토리 — userId 가 null 이면 외부 이메일 참석자. */
export function attendee(
  role: Attendee['role'],
  userId: number | null,
  over: Partial<Attendee> = {},
): Attendee {
  return {
    userId,
    username: userId == null ? null : `u${userId}`,
    name: userId == null ? 'Boss' : `사용자${userId}`,
    kind: userId == null ? 'EXTERNAL' : 'HUMAN',
    role,
    rsvpStatus: 'ACCEPTED',
    invitedByUserId: null,
    externalEmail: userId == null ? 'boss@partner.com' : null,
    ...over,
  }
}

export function calendarEvent(over: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    id: 1,
    title: '팀 회의',
    description: null,
    startsAt: '2026-06-10T01:00:00Z',
    endsAt: '2026-06-10T02:00:00Z',
    allDay: false,
    location: null,
    color: null,
    // 개인 캘린더 컨테이너 필드 — Task 8 이후 필수.
    calendarId: 1,
    calendarName: 'Works 캘린더',
    effectiveColor: 'blue',
    reminderMinutes: null,
    recurrenceRule: null,
    // 표시 형식(WP-2928) — 서버가 늘 주는 값, 기본 busy
    showAs: 'busy',
    createdAt: '2026-06-10T01:00:00Z',
    updatedAt: '2026-06-10T01:00:00Z',
    ...over,
  }
}

/** 개인 캘린더(컨테이너) 팩토리 */
export function calendar(over: Partial<Calendar> = {}): Calendar {
  return {
    id: 1,
    name: 'Works 캘린더',
    color: 'blue',
    isDefault: true,
    position: 0,
    // 기본값 false — 로컬 캘린더. M365 동기화 캘린더는 true 로 오버라이드. (이슈 #501)
    isReadOnly: false,
    // 로컬 캘린더 기본값 — 연동 캘린더는 accountEmail/provider 를 오버라이드. (이슈 #534)
    accountEmail: null,
    provider: null,
    ...over,
  }
}

// 반복 일정의 가상 occurrence 목록을 만든다 (이슈 #111, Task 9 E2E 용).
// occurrenceDates 각 항목마다 한 건씩: id/masterEventId 는 masterId 공통,
// startsAt·occurrenceDate 는 해당 날짜, endsAt 는 시작 +1시간.
// 가상 회차는 백엔드 계약상 id == masterEventId == master id (회차는 occurrenceDate 로 식별).
export function recurringCalendarEvent(
  masterId: number,
  occurrenceDates: string[],
  over: Partial<CalendarEvent> = {},
): CalendarEvent[] {
  const rule = over.recurrenceRule ?? 'FREQ=WEEKLY'
  return occurrenceDates.map((date) =>
    calendarEvent({
      id: masterId,
      masterEventId: masterId,
      recurrenceRule: rule,
      startsAt: date,
      occurrenceDate: date,
      // 시작 +1시간 종료
      endsAt: new Date(new Date(date).getTime() + 60 * 60 * 1000).toISOString(),
      ...over,
    }),
  )
}

/** 일정에 이은 노트 카드(WP-1701) — 기본은 읽을 수 있는 노트. restricted 카드는 eventNoteRestricted. */
export function eventNote(over: Partial<EventNoteRef> = {}): EventNoteRef {
  return {
    restricted: false,
    pageId: 11,
    title: '주간 회의록',
    spaceId: 3,
    spaceName: '기획팀 공간',
    updatedByName: '양동희',
    updatedAt: '2026-06-10T02:50:00Z',
    ...over,
  }
}

/** 볼 수 없는 노트 카드 — 서버는 restricted 만 싣는다. */
export function eventNoteRestricted(): EventNoteRef {
  return { restricted: true }
}

/** 노트 연결 창 검색 결과 한 건(WP-1701) — 필드는 위키 팩토리가 채우고 노트 연결 창에 맞는 기본값만 덮는다. */
export function noteSearchResult(over: Partial<WikiSearchResult> = {}): WikiSearchResult {
  return wikiSearchResult({
    id: 11,
    spaceId: 3,
    spaceName: '기획팀 공간',
    title: '주간 회의록',
    snippet: '',
    updatedAt: '2026-06-10T02:50:00Z',
    updatedByName: '양동희',
    ...over,
  })
}
