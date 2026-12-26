import { format, startOfDay } from 'date-fns'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { memoryStorage } from '@/test/memoryStorage'

import { calendar } from '../../e2e/factories/calendar.factory'
import type { Attendee, Calendar, CalendarEvent, IssueDueMarker } from '../types/calendar'
import {
  allDayLocalDate,
  CALENDAR_VIEWS,
  type CalendarLayers,
  calendarStepUnit,
  dayKey,
  dragSlotRange,
  EDIT_HINT_ATTENDEES_TO_OUTLOOK,
  EDIT_HINT_OUTLOOK_EVENT_NO_MOVE,
  EDIT_HINT_OUTLOOK_NO_RECURRENCE,
  EDIT_HINT_OUTLOOK_TARGET_NO_RECURRENCE,
  EDIT_HINT_RECURRING_TO_OUTLOOK,
  EDIT_HINT_TAGS_TO_SHARED_OUTLOOK,
  editOutlookGuard,
  eventCalendarLabel,
  eventDayKeyRange,
  eventDisplayColor,
  eventsByDayKey,
  eventsOnDay,
  extraTagColors,
  groupCalendarsBySource,
  hasWritableOutlook,
  HOUR_SLOT_PX,
  hourOffset,
  initialGridScrollTop,
  isEventVisible,
  isLocalRangeReversed,
  isNotEventOrganizer,
  isoToLocalInput,
  layoutTimedEvents,
  loadLastView,
  markedDays,
  monthMatrix,
  nowLineTop,
  outlookPromptTarget,
  proposalTimeRange,
  providerLabel,
  recurrenceCalendarSwitch,
  saveLastView,
  screenRange,
  shouldPromptOutlookDefault,
  timedBlockDrawHeight,
  timedEventBox,
  timedEventColumnStyle,
  timedSegmentLabel,
  toggleCalendar,
  visibleRange,
  weekDays,
  WORKDAY_START_HOUR,
  worksCalendarId,
  workWeekDays,
  workWeekNewStart,
} from './calendar'

describe('isNotEventOrganizer (WP-200)', () => {
  const att = (role: Attendee['role'], userId: number | null): Attendee => ({
    userId, username: null, name: 'n', kind: userId == null ? 'EXTERNAL' : 'HUMAN', role,
    rsvpStatus: 'ACCEPTED', invitedByUserId: null, externalEmail: userId == null ? 'x@y.com' : null,
  })

  it('내 역할이 ATTENDEE 면 주최자가 아니다', () => {
    expect(isNotEventOrganizer({ myRole: 'ATTENDEE', attendees: [att('ORGANIZER', 2), att('ATTENDEE', 1)] })).toBe(true)
  })
  it('다른 내부 사용자가 주최자이고 내 행이 없으면 주최자가 아니다', () => {
    expect(isNotEventOrganizer({ myRole: null, attendees: [att('ORGANIZER', 2)] })).toBe(true)
  })
  it('외부 이메일 주최자 + 내 행 없음은 별칭으로 온 내 미팅일 수 있어 막지 않는다', () => {
    expect(isNotEventOrganizer({ myRole: null, attendees: [att('ORGANIZER', null)] })).toBe(false)
  })
  it('내가 ORGANIZER 면 주최자다', () => {
    expect(isNotEventOrganizer({ myRole: 'ORGANIZER', attendees: [att('ORGANIZER', 1)] })).toBe(false)
  })
  it('참석자 정보가 없으면(목록 응답·옛 일정) 막지 않는다', () => {
    expect(isNotEventOrganizer({ myRole: null, attendees: null })).toBe(false)
    expect(isNotEventOrganizer({ myRole: null, attendees: [] })).toBe(false)
    expect(isNotEventOrganizer(undefined)).toBe(false)
  })
})

const ev = (id: number, startsAt: string, endsAt: string, allDay = false): CalendarEvent => ({
  id, title: `e${id}`, description: null, startsAt, endsAt, allDay,
  location: null, color: null, calendarId: 1, calendarName: '기본', effectiveColor: 'blue',
  reminderMinutes: null, recurrenceRule: null, showAs: 'busy', createdAt: startsAt, updatedAt: startsAt,
})

describe('monthMatrix', () => {
  it('일요일 시작 6주(42칸) 그리드를 만든다', () => {
    const cells = monthMatrix(new Date('2026-06-15T00:00:00'))
    expect(cells).toHaveLength(42)
    expect(cells[0].getDay()).toBe(0)
  })
})

describe('weekDays', () => {
  it('해당 주의 7일을 일요일부터 반환', () => {
    const days = weekDays(new Date('2026-06-10T00:00:00'))
    expect(days).toHaveLength(7)
    expect(days[0].getDay()).toBe(0)
  })
})

describe('workWeekDays', () => {
  const fmt = (d: Date) => format(d, 'yyyy-MM-dd')

  it('수요일 기준 그 주 월~금 5일을 반환', () => {
    expect(workWeekDays(new Date('2026-11-18T00:00:00')).map(fmt)).toEqual([
      '2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19', '2026-11-20',
    ])
  })

  it('토요일 기준일은 직전 월~금', () => {
    const days = workWeekDays(new Date('2026-11-21T00:00:00')).map(fmt)
    expect(days[0]).toBe('2026-11-16')
    expect(days[4]).toBe('2026-11-20')
  })

  it('일요일 기준일은 다가오는 월~금', () => {
    const days = workWeekDays(new Date('2026-11-22T00:00:00')).map(fmt)
    expect(days[0]).toBe('2026-11-23')
    expect(days[4]).toBe('2026-11-27')
  })
})

// WP-1815 리뷰 후속 — 작업주에서 주말에 「새 일정」을 열면 보이는 월~금 안의 날짜로(시각은 지금 그대로).
describe('workWeekNewStart', () => {
  const fmt = (d: Date | undefined) => (d ? format(d, 'yyyy-MM-dd HH:mm') : d)

  it('평일이면 undefined — 다이얼로그가 지금 시각을 쓴다', () => {
    expect(workWeekNewStart(new Date('2026-11-18T00:00:00'), new Date('2026-11-18T14:30:00'))).toBeUndefined()
  })

  it('토요일 오늘 기준이면 지난 금요일 같은 시각', () => {
    const sat = new Date('2026-11-21T14:30:00')
    expect(fmt(workWeekNewStart(startOfDay(sat), sat))).toBe('2026-11-20 14:30')
  })

  it('일요일 오늘 기준이면 다가오는 월요일 같은 시각', () => {
    const sun = new Date('2026-11-22T09:15:00')
    expect(fmt(workWeekNewStart(startOfDay(sun), sun))).toBe('2026-11-23 09:15')
  })

  it('주말에 다른 주를 보는 중이면 undefined — 지난 주 끝 날로 과거 일정을 만들지 않게', () => {
    const sat = new Date('2026-11-21T10:00:00')
    // 토 11-21 의 주는 11.15~21. 다음 주(11.23~27)·지난 주(11.9~13)를 보면 옮기지 않는다.
    expect(workWeekNewStart(new Date('2026-11-25T00:00:00'), sat)).toBeUndefined()
    expect(workWeekNewStart(new Date('2026-11-11T00:00:00'), sat)).toBeUndefined()
  })

  it('토요일에 같은 주의 평일을 기준일로 보고 있어도 금요일로', () => {
    const sat = new Date('2026-11-21T10:00:00')
    expect(fmt(workWeekNewStart(new Date('2026-11-17T00:00:00'), sat))).toBe('2026-11-20 10:00')
  })
})

describe('CALENDAR_VIEWS', () => {
  it('탭 순서는 월·작업주·주·일·목록', () => {
    expect(CALENDAR_VIEWS.map((v) => v.label)).toEqual(['월', '작업주', '주', '일', '목록'])
  })
})

describe('visibleRange', () => {
  it('workweek 는 「주」와 같은 범위(캐시 공유)', () => {
    const a = new Date('2026-11-18T10:00:00')
    expect(visibleRange('workweek', a)).toEqual(visibleRange('week', a))
  })

  it('week 는 그대로 일 00:00 ~ 다음 일 00:00', () => {
    expect(visibleRange('week', new Date('2026-11-18T10:00:00'))).toEqual({
      from: new Date('2026-11-15T00:00:00').toISOString(),
      to: new Date('2026-11-22T00:00:00').toISOString(),
    })
  })

  it('month 뷰는 from<to ISO 범위', () => {
    const { from, to } = visibleRange('month', new Date('2026-06-15T00:00:00'))
    expect(new Date(from).getTime()).toBeLessThan(new Date(to).getTime())
  })
})

// 목록 보기는 머리에 쓴 달(WP-3699) — 1일 00:00 ~ 다음 달 1일 00:00.
describe('visibleRange agenda (WP-3699)', () => {
  const january = {
    from: new Date('2027-01-01T00:00:00').toISOString(),
    to: new Date('2027-02-01T00:00:00').toISOString(),
  }

  it.each(['2027-01-01T00:00:00', '2027-01-26T10:00:00', '2027-01-31T23:00:00'])('기준일 %s 는 그 달 전체', (d) => {
    expect(visibleRange('agenda', new Date(d))).toEqual(january)
  })

  it('잇단 달의 범위는 맞닿는다', () => {
    expect(visibleRange('agenda', new Date('2027-01-31T00:00:00')).to).toBe(
      visibleRange('agenda', new Date('2027-02-28T00:00:00')).from,
    )
  })
})

describe('calendarStepUnit (WP-3699)', () => {
  it.each([
    ['month', 'month'],
    ['agenda', 'month'],
    ['week', 'week'],
    ['workweek', 'week'],
    ['day', 'day'],
  ] as const)('%s 보기의 이동 단위는 %s', (view, unit) => {
    expect(calendarStepUnit(view)).toBe(unit)
  })
})

describe('screenRange', () => {
  it('workweek 는 그 주 월요일 00:00 ~ 토요일 00:00', () => {
    expect(screenRange('workweek', new Date('2026-11-18T10:00:00'))).toEqual({
      from: new Date('2026-11-16T00:00:00').toISOString(),
      to: new Date('2026-11-21T00:00:00').toISOString(),
    })
  })

  it('workweek 는 월 경계를 걸쳐도 월~금', () => {
    expect(screenRange('workweek', new Date('2026-12-02T10:00:00'))).toEqual({
      from: new Date('2026-11-30T00:00:00').toISOString(),
      to: new Date('2026-12-05T00:00:00').toISOString(),
    })
  })

  it('그 외 보기는 visibleRange 와 같다', () => {
    const a = new Date('2026-11-18T10:00:00')
    expect(screenRange('week', a)).toEqual(visibleRange('week', a))
  })
})

describe('allDayLocalDate', () => {
  // 종일 두 저장 규약 모두 의도한 캘린더 날짜(로컬 자정)로 복원 — TimeGrid/AgendaView 표시·정렬 공통.
  it('UTC 자정(동기화)과 KST 자정 instant(로컬) 모두 의도 날짜로 복원', () => {
    const synced = allDayLocalDate('2026-06-06T00:00:00Z') // 동기화
    expect([synced.getFullYear(), synced.getMonth() + 1, synced.getDate()]).toEqual([2026, 6, 6])
    const local = allDayLocalDate('2026-07-09T15:00:00Z') // 로컬 KST 7/10
    expect([local.getFullYear(), local.getMonth() + 1, local.getDate()]).toEqual([2026, 7, 10])
  })
})

describe('eventsOnDay', () => {
  it('해당 날짜와 겹치는 일정만 반환', () => {
    const list = [ev(1, '2026-06-10T09:00:00Z', '2026-06-10T10:00:00Z'),
                  ev(2, '2026-06-11T09:00:00Z', '2026-06-11T10:00:00Z')]
    const got = eventsOnDay(list, new Date('2026-06-10T00:00:00'))
    expect(got.map((e) => e.id)).toEqual([1])
  })

  // 종일 일정은 instant 가 아니라 캘린더 날짜로 비교해야 한다. M365 동기화 종일은 UTC 자정
  // [D 00:00Z, D+1 00:00Z) 로 저장되는데, KST 에서 instant 겹침으로 보면 배타적 end(D+1 00:00Z=
  // D+1 09:00 KST)가 D+1 셀에 걸려 양일에 찍힌다(현충일 6/6·6/7 버그).
  it('UTC 자정 종일(동기화)은 시작일에만 찍히고 다음 날엔 안 찍힌다', () => {
    const holiday = ev(1, '2026-06-06T00:00:00Z', '2026-06-07T00:00:00Z', true)
    expect(eventsOnDay([holiday], new Date('2026-06-06T00:00:00')).map((e) => e.id)).toEqual([1])
    expect(eventsOnDay([holiday], new Date('2026-06-07T00:00:00')).map((e) => e.id)).toEqual([])
  })

  // 로컬 생성 종일은 KST 자정 instant(전날 15:00Z)로 저장된다 — 동일하게 해당 날짜에만.
  it('KST 자정 instant 종일(로컬 생성)은 해당 날짜에만 찍힌다', () => {
    const local = ev(2, '2026-07-09T15:00:00Z', '2026-07-10T15:00:00Z', true) // KST 7/10
    expect(eventsOnDay([local], new Date('2026-07-09T00:00:00')).map((e) => e.id)).toEqual([])
    expect(eventsOnDay([local], new Date('2026-07-10T00:00:00')).map((e) => e.id)).toEqual([2])
    expect(eventsOnDay([local], new Date('2026-07-11T00:00:00')).map((e) => e.id)).toEqual([])
  })

  // 다중일 종일은 half-open [start,end) — 마지막 배타적 end 날짜엔 안 찍힌다.
  it('다중일 종일은 half-open 으로 마지막 날 제외', () => {
    const span = ev(3, '2026-06-06T00:00:00Z', '2026-06-08T00:00:00Z', true)
    expect(eventsOnDay([span], new Date('2026-06-06T00:00:00')).map((e) => e.id)).toEqual([3])
    expect(eventsOnDay([span], new Date('2026-06-07T00:00:00')).map((e) => e.id)).toEqual([3])
    expect(eventsOnDay([span], new Date('2026-06-08T00:00:00')).map((e) => e.id)).toEqual([])
  })

  // WP-1172: API·AI 제안으로 자정이 아닌 시각(KST 11/6 10:30~11:00)에 저장된 종일은 날짜로 바꾸면 시작=종료라 어느 칸에도 없었다 —
  // 월·주 보기 종일 줄·미니 달력이 모두 이 함수를 쓴다. 시작 날 하루 일정으로 보인다.
  it('자정이 아닌 같은 날 시각으로 저장된 종일은 시작 날에만 찍힌다', () => {
    const midday = ev(4, '2026-11-06T01:30:00Z', '2026-11-06T02:00:00Z', true)
    expect(eventsOnDay([midday], new Date('2026-11-05T00:00:00')).map((e) => e.id)).toEqual([])
    expect(eventsOnDay([midday], new Date('2026-11-06T00:00:00')).map((e) => e.id)).toEqual([4])
    expect(eventsOnDay([midday], new Date('2026-11-07T00:00:00')).map((e) => e.id)).toEqual([])
  })

  it('길이 0 으로 저장된 종일(종료 = 시작)도 그날에 찍힌다', () => {
    const zero = ev(5, '2026-11-05T15:00:00Z', '2026-11-05T15:00:00Z', true) // KST 11/6 자정
    expect(eventsOnDay([zero], new Date('2026-11-06T00:00:00')).map((e) => e.id)).toEqual([5])
    expect(eventsOnDay([zero], new Date('2026-11-07T00:00:00')).map((e) => e.id)).toEqual([])
  })
})

// 로컬 시각 문자열 → ISO(instant). 타임드 일정을 타임존과 무관하게 같은 로컬 날짜로 만드는 헬퍼.
const L = (s: string) => new Date(s).toISOString()
// 종일 일정의 동기화 표현(UTC 자정). m 은 1~12.
const allDayIso = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d)).toISOString()
// eventsByDayKey 가 모든 칸에서 eventsOnDay 와 같은 결과를 내는지 확인한다.
function expectMatchesEventsOnDay(events: CalendarEvent[], days: Date[]) {
  const map = eventsByDayKey(events, days)
  for (const day of days) expect(map.get(dayKey(day)) ?? []).toEqual(eventsOnDay(events, day))
}

describe('eventsByDayKey', () => {
  it('칸마다 eventsOnDay 와 같은 결과', () => {
    const days = monthMatrix(new Date(2026, 10, 15))
    const events = [
      ev(1, L('2026-11-12T09:00:00'), L('2026-11-12T10:00:00')),
      ev(2, L('2026-11-03T22:00:00'), L('2026-11-05T01:00:00')),
      ev(3, allDayIso(2026, 11, 8), allDayIso(2026, 11, 9), true),
      ev(4, allDayIso(2026, 11, 17), allDayIso(2026, 11, 20), true),
      ev(5, L('2026-11-10T10:30:00'), L('2026-11-10T11:00:00'), true),
      ev(6, L('2026-10-20T09:00:00'), L('2026-11-02T10:00:00')),
      ev(7, allDayIso(2026, 12, 5), allDayIso(2026, 12, 21), true),
      ev(8, L('2026-01-01T09:00:00'), L('2026-01-01T10:00:00')),
    ]
    expectMatchesEventsOnDay(events, days)
  })

  it('종료가 정확히 로컬 00:00 인 타임드 일정은 종료일 칸에 없다', () => {
    const days = monthMatrix(new Date(2026, 10, 15))
    const events = [ev(1, L('2026-11-12T22:00:00'), L('2026-11-13T00:00:00'))]
    const map = eventsByDayKey(events, days)
    expect(map.get(dayKey(new Date(2026, 10, 12)))?.map((e) => e.id)).toEqual([1])
    expect(map.get(dayKey(new Date(2026, 10, 13)))).toBeUndefined()
    expectMatchesEventsOnDay(events, days)
  })

  it('미국 DST 전환일(2026-03-08)을 걸친 여러 날 타임드 일정도 칸마다 eventsOnDay 와 같다', () => {
    const days = monthMatrix(new Date(2026, 2, 15))
    const events = [
      ev(1, L('2026-03-07T20:00:00'), L('2026-03-09T03:00:00')),
      ev(2, L('2026-03-08T00:00:00'), L('2026-03-09T00:00:00')),
    ]
    expectMatchesEventsOnDay(events, days)
  })

  it('days 에 같은 날짜가 반복돼도 일정을 두 번 넣지 않는다', () => {
    const d = new Date(2026, 10, 12)
    const events = [ev(1, L('2026-11-12T09:00:00'), L('2026-11-12T10:00:00'))]
    const map = eventsByDayKey(events, [d, new Date(2026, 10, 12, 15), d])
    expect(map.get(dayKey(d))?.map((e) => e.id)).toEqual([1])
  })

  it('한 칸 안 순서는 입력 순서', () => {
    const days = monthMatrix(new Date(2026, 10, 15))
    const events = [
      ev(3, L('2026-11-12T15:00:00'), L('2026-11-12T16:00:00')),
      ev(1, L('2026-11-12T09:00:00'), L('2026-11-12T10:00:00')),
      ev(2, L('2026-11-12T11:00:00'), L('2026-11-12T12:00:00')),
    ]
    const map = eventsByDayKey(events, days)
    expect((map.get(dayKey(new Date(2026, 10, 12))) ?? []).map((e) => e.id)).toEqual([3, 1, 2])
  })

  it('범위 밖 일정은 어떤 키에도 없다', () => {
    const days = monthMatrix(new Date(2026, 10, 15))
    const events = [ev(8, L('2026-01-01T09:00:00'), L('2026-01-01T10:00:00'))]
    const map = eventsByDayKey(events, days)
    for (const list of map.values()) expect(list.some((e) => e.id === 8)).toBe(false)
  })
})

describe('eventDayKeyRange', () => {
  it('종일: 시작 날부터 배타적 종료 전날까지', () => {
    const r = eventDayKeyRange(ev(1, allDayIso(2026, 11, 17), allDayIso(2026, 11, 20), true))
    expect(r).not.toBeNull()
    expect(r![0]).toBe(20261117)
    expect(r![1]).toBe(20261119)
  })

  it('종일: 종료 ≤ 시작이면 시작 날 하루', () => {
    expect(eventDayKeyRange(ev(1, allDayIso(2026, 11, 17), allDayIso(2026, 11, 17), true))).toEqual([20261117, 20261117])
    expect(eventDayKeyRange(ev(2, allDayIso(2026, 11, 17), allDayIso(2026, 11, 15), true))).toEqual([20261117, 20261117])
  })

  it('타임드: 종료가 정확히 자정이면 마지막 날은 전날', () => {
    expect(eventDayKeyRange(ev(1, L('2026-11-12T22:00:00'), L('2026-11-13T00:00:00')))).toEqual([20261112, 20261112])
  })

  it('타임드: 종료가 시작보다 앞서면 null', () => {
    expect(eventDayKeyRange(ev(1, L('2026-11-12T10:00:00'), L('2026-11-10T10:00:00')))).toBeNull()
  })
})

// ── 사이드바 표시 토글 → 그리드·미니 캘린더 점 (WP-412: 이전 E2E calendar-containers·calendar-sidebar 일부를 대체) ──
describe('isEventVisible', () => {
  const mine = new Set([1])
  const layers: CalendarLayers = { hiddenCalendarIds: [], issueDues: true, invited: true }

  it('내 캘린더 일정은 캘린더별 토글을 따른다', () => {
    expect(isEventVisible(layers, mine, { calendarId: 1 })).toBe(true)
    expect(isEventVisible(toggleCalendar(layers, 1), mine, { calendarId: 1 })).toBe(false)
    // 다시 켜면 복귀
    expect(isEventVisible(toggleCalendar(toggleCalendar(layers, 1), 1), mine, { calendarId: 1 })).toBe(true)
  })

  it('내 캘린더가 아닌(초대받은) 일정은 "초대받은 일정" 토글만 따른다', () => {
    const off = { ...layers, invited: false }
    expect(isEventVisible(layers, mine, { calendarId: 99 })).toBe(true)
    expect(isEventVisible(off, mine, { calendarId: 99 })).toBe(false)
    // 초대 토글을 꺼도 내 일정은 유지
    expect(isEventVisible(off, mine, { calendarId: 1 })).toBe(true)
  })
})

describe('markedDays', () => {
  const june = new Date('2026-06-10T00:00:00')
  const due: IssueDueMarker = { issueId: 7, projectKey: 'P', number: 7, title: 'd', dueDate: '2026-06-11' }
  const meeting = ev(1, '2026-06-11T01:00:00Z', '2026-06-11T02:00:00Z')
  const keys = (days: Date[]) => days.map((d) => `${d.getMonth() + 1}/${d.getDate()}`)

  it('일정·마감이 있는 날에만 점', () => {
    expect(keys(markedDays(june, [meeting], [], true, () => true))).toEqual(['6/11'])
    expect(keys(markedDays(june, [], [due], true, () => true))).toEqual(['6/11'])
  })

  it('표시 토글로 숨긴 캘린더의 일정은 점에서도 빠진다', () => {
    expect(markedDays(june, [meeting], [], true, () => false)).toEqual([])
  })

  it('이슈 마감일 레이어를 끄면 마감 점도 사라진다', () => {
    expect(markedDays(june, [], [due], false, () => true)).toEqual([])
  })
})

describe('providerLabel / groupCalendarsBySource', () => {
  const cal = (id: number, over: Partial<Calendar> = {}): Calendar => ({
    id, name: `c${id}`, color: 'blue', isDefault: false, position: id, isReadOnly: false, ...over,
  })

  it('공급자 raw 문자열을 pill 라벨로(모르는 값은 그대로, 없으면 빈 문자열)', () => {
    expect(providerLabel('M365_GRAPH')).toBe('M365')
    expect(providerLabel('IMAP')).toBe('IMAP')
    expect(providerLabel('GOOGLE')).toBe('GOOGLE')
    expect(providerLabel(null)).toBe('')
  })

  it('로컬과 연동 캘린더를 나누고 계정별로 첫 등장 순서대로 묶는다', () => {
    const acct = { accountEmail: 'a@x.kr', provider: 'M365_GRAPH' }
    const g = groupCalendarsBySource([
      cal(1, { isDefault: true }),
      cal(10, acct),
      cal(2),
      cal(11, { ...acct, isReadOnly: true }),
      cal(20, { accountEmail: 'b@x.kr', provider: 'M365_GRAPH' }),
    ])
    expect(g.local.map((c) => c.id)).toEqual([1, 2])
    expect(g.accounts.map((a) => [a.email, a.provider, a.calendars.map((c) => c.id)])).toEqual([
      ['a@x.kr', 'M365_GRAPH', [10, 11]],
      ['b@x.kr', 'M365_GRAPH', [20]],
    ])
  })
})

describe('isoToLocalInput / proposalTimeRange (KST)', () => {
  it('UTC instant 를 로컬(KST) datetime-local 로 — 오프셋 무시 slice(06시 버그) 금지', () => {
    expect(isoToLocalInput('2026-07-05T06:00:00Z')).toBe('2026-07-05T15:00')
    expect(isoToLocalInput('2026-07-05T06:00:00+00:00')).toBe('2026-07-05T15:00')
    expect(isoToLocalInput(null)).toBe('')
    expect(isoToLocalInput('잘못된값')).toBe('')
  })

  it('제안 카드 읽기전용 시간은 KST 날짜·시각 ~ 종료 시각', () => {
    expect(proposalTimeRange('2026-07-05T06:00:00Z', '2026-07-05T07:00:00Z')).toBe('2026-07-05 15:00 ~ 16:00')
    expect(proposalTimeRange('2026-07-05T06:00:00Z', null)).toBe('2026-07-05 15:00')
  })

  // WP-1120: 끝나는 날이 다르면 종료 시각만 붙여 이틀 일정이 두 시간짜리로 보였다.
  it('끝나는 날이 다르면 종료에 날짜를 붙이고, 해가 다르면 해까지 붙인다', () => {
    expect(proposalTimeRange('2026-11-06T01:00:00Z', '2026-11-07T03:00:00Z')).toBe('2026-11-06 10:00 ~ 11-07 12:00')
    expect(proposalTimeRange('2026-11-05T16:00:00Z', '2026-11-05T17:00:00Z')).toBe('2026-11-06 01:00 ~ 02:00')
    expect(proposalTimeRange('2026-12-31T14:00:00Z', '2027-01-01T01:00:00Z')).toBe('2026-12-31 23:00 ~ 2027-01-01 10:00')
  })

  it('끝은 배타적 — 다음 날 0시에 끝나면 같은 날 24:00', () => {
    expect(proposalTimeRange('2026-11-06T06:00:00Z', '2026-11-06T15:00:00Z')).toBe('2026-11-06 15:00 ~ 24:00')
  })

  it('읽을 수 없는 시작은 빈 문자열, 읽을 수 없는 종료는 없는 것으로 — 던지지 않는다', () => {
    expect(proposalTimeRange('잘못된값', '2026-11-06T15:00:00Z')).toBe('')
    expect(proposalTimeRange('잘못된값', '2026-11-06T15:00:00Z', true)).toBe('')
    expect(proposalTimeRange('2026-11-06T01:00:00Z', '잘못된값')).toBe('2026-11-06 10:00')
    expect(proposalTimeRange('2026-11-04T00:00:00Z', '잘못된값', true)).toBe('2026-11-04 (종일)')
  })

  // WP-1120: 종일 일정이 「00:00 ~ 00:00」(KST 는 09:00 ~ 09:00)으로 길이 0 인 일정처럼 보였다.
  it('종일은 시각 없이 날짜와 (종일) — 종료는 배타적이라 하루를 빼고, UTC·현지 자정 저장 모두 같은 날짜', () => {
    expect(proposalTimeRange('2026-11-04T00:00:00Z', '2026-11-05T00:00:00Z', true)).toBe('2026-11-04 (종일)')
    expect(proposalTimeRange('2026-11-03T15:00:00Z', '2026-11-04T15:00:00Z', true)).toBe('2026-11-04 (종일)')
    expect(proposalTimeRange('2026-11-04T00:00:00Z', null, true)).toBe('2026-11-04 (종일)')
    expect(proposalTimeRange('2026-11-04T00:00:00Z', '2026-11-06T00:00:00Z', true)).toBe('2026-11-04 ~ 11-05 (종일)')
    expect(proposalTimeRange('2026-12-31T00:00:00Z', '2027-01-02T00:00:00Z', true)).toBe('2026-12-31 ~ 2027-01-01 (종일)')
  })
})

// WP-539: 시간 그리드 블록은 그날에 걸친 구간만 그린다(슬롯 1시간 = 48px). 시·분만 보면 자정을 넘기는 일정이 두 날 모두 시작 시각
// 위치의 최소 높이 조각으로 그려졌다(11/12 23:00–11/13 01:30 이 12·13일 모두 23시에 16px).
describe('timedEventBox', () => {
  const night = ev(1, '2026-11-12T23:00:00+09:00', '2026-11-13T01:30:00+09:00')
  it('시작한 날은 시작 시각부터 자정까지 — 그날 24시까지 그리므로 dayEnd', () => {
    expect(timedEventBox(night, new Date('2026-11-12T00:00:00'))).toEqual({ top: 23 * 48, height: 48, dayEnd: true })
  })
  it('이어지는 날은 0시부터 종료 시각까지 — 날 안에서 끝나므로 dayEnd 아님', () => {
    expect(timedEventBox(night, new Date('2026-11-13T00:00:00'))).toEqual({ top: 0, height: 1.5 * 48, dayEnd: false })
  })
  it('하루를 통째로 덮는 날은 0시부터 24시까지 — dayEnd', () => {
    const long = ev(2, '2026-11-12T22:00:00+09:00', '2026-11-14T02:00:00+09:00')
    expect(timedEventBox(long, new Date('2026-11-13T00:00:00'))).toEqual({ top: 0, height: 24 * 48, dayEnd: true })
  })
  it('같은 날 일정은 시작·종료 그대로(dayEnd 없음), 아주 짧으면 최소 16px', () => {
    expect(timedEventBox(ev(3, '2026-11-12T10:00:00+09:00', '2026-11-12T11:30:00+09:00'), new Date('2026-11-12T00:00:00')))
      .toEqual({ top: 10 * 48, height: 1.5 * 48, dayEnd: false })
    expect(timedEventBox(ev(4, '2026-11-12T10:00:00+09:00', '2026-11-12T10:05:00+09:00'), new Date('2026-11-12T00:00:00')).height)
      .toBe(16)
  })
  it('끝이 정확히 다음 날 0시인 조각도 그날 끝까지 그려지므로 dayEnd(WP-2927 리뷰 후속)', () => {
    const toMidnight = ev(5, '2026-11-12T22:00:00+09:00', '2026-11-13T00:00:00+09:00')
    expect(timedEventBox(toMidnight, new Date('2026-11-12T00:00:00')).dayEnd).toBe(true)
    // 마지막 날 조각(그날 안에서 끝남)은 dayEnd 아니다 — 그 아래에 또 그날 일정이 올 수 있다.
    const long = ev(6, '2026-11-12T22:00:00+09:00', '2026-11-14T02:00:00+09:00')
    expect(timedEventBox(long, new Date('2026-11-14T00:00:00')).dayEnd).toBe(false)
  })
  it('자정 직전 짧은 조각은 최소 16px 를 지키고 top 을 올려 24:00 줄에서 끝난다(WP-2947)', () => {
    const day = new Date('2026-11-12T00:00:00')
    // 23:50~24:00 은 8px — 16px 를 그리려면 23:40 줄(1136px)부터 시작해야 24:00 안에 든다.
    const box = timedEventBox(ev(7, '2026-11-12T23:50:00+09:00', '2026-11-13T00:00:00+09:00'), day)
    expect(box).toEqual({ top: 24 * 48 - 16, height: 16, dayEnd: true })
    expect(box.top + box.height).toBe(24 * 48)
  })
  it('자정을 넘기는 조각도 최소 높이로 24:00 줄에서 끝난다(WP-2947)', () => {
    const day = new Date('2026-11-12T00:00:00')
    const box = timedEventBox(ev(8, '2026-11-12T23:55:00+09:00', '2026-11-13T00:30:00+09:00'), day)
    expect(box).toEqual({ top: 24 * 48 - 16, height: 16, dayEnd: true })
    expect(box.top + box.height).toBe(24 * 48)
  })
  it('그날 안에서 끝나는 자정 직전 짧은 일정도 16px 를 유지해 눌릴 수 있다(WP-2947)', () => {
    const day = new Date('2026-11-12T00:00:00')
    const box = timedEventBox(ev(9, '2026-11-12T23:55:00+09:00', '2026-11-12T23:57:00+09:00'), day)
    expect(box.height).toBe(16) // 남은 공간(1.6px)으로 잘려 0~4px 로 사라지지 않는다
    expect(box.top + box.height).toBeLessThanOrEqual(24 * 48)
    expect(box.dayEnd).toBe(false)
  })
  it('23:58~다음 날 00:10 조각도 24:00 줄을 넘지 않는다(WP-2947)', () => {
    const day = new Date('2026-11-12T00:00:00')
    const box = timedEventBox(ev(10, '2026-11-12T23:58:00+09:00', '2026-11-13T00:10:00+09:00'), day)
    expect(box.top + box.height).toBe(24 * 48)
    expect(box.height).toBe(16)
  })
  it('23:40 이전 시작은 top 을 올리지 않는다(WP-2947)', () => {
    const day = new Date('2026-11-12T00:00:00')
    const box = timedEventBox(ev(11, '2026-11-12T23:30:00+09:00', '2026-11-13T00:00:00+09:00'), day)
    expect(box).toEqual({ top: 23.5 * 48, height: 0.5 * 48, dayEnd: true })
  })
})

// WP-2927: 맞닿은 일정 사이 2px 틈 — 레이아웃 높이는 그대로 두고 그리기 높이만 아래쪽으로 줄인다.
describe('timedBlockDrawHeight', () => {
  it('18px 이상은 2px 짧게 그린다', () => {
    expect(timedBlockDrawHeight(72)).toBe(70)   // 90분
    expect(timedBlockDrawHeight(48)).toBe(46)   // 1시간
    expect(timedBlockDrawHeight(18)).toBe(16)
  })
  it('16px 미만으로 내려가지 않는다(최소값 경계)', () => {
    expect(timedBlockDrawHeight(17)).toBe(16)   // 덜 줄인다
    expect(timedBlockDrawHeight(16)).toBe(16)   // 15·20분 일정(최소 16px)
    expect(timedBlockDrawHeight(15)).toBe(16)   // 방어 — 레이아웃은 늘 16px 이상이라(WP-2947) 실제로는 오지 않는다
    expect(timedBlockDrawHeight(0)).toBe(16)
  })
  it('그날 24시까지 이어지는 조각은 틈을 두지 않고 레이아웃 높이를 그대로 그린다(WP-2927 리뷰 후속)', () => {
    expect(timedBlockDrawHeight(1152, true)).toBe(1152)  // 0시~24시 조각
    expect(timedBlockDrawHeight(48, true)).toBe(48)      // 23시~24시 조각
    expect(timedBlockDrawHeight(16, true)).toBe(16)      // 최소 높이 조각
    // dayEnd 가 아니면 기본(2px 틈)과 같은 값 — 예외는 그날 끝에서만 적용된다.
    expect(timedBlockDrawHeight(72, false)).toBe(70)
  })
})

describe('timedSegmentLabel (WP-1910)', () => {
  const trip = ev(1, '2026-12-02T09:00:00+09:00', '2026-12-04T18:00:00+09:00')
  it('시작한 날 조각은 시작 시각', () => {
    expect(timedSegmentLabel(trip, new Date('2026-12-02T00:00:00'))).toBe('09:00')
  })
  it('하루를 통째로 덮는 이어지는 날은 시작 날짜부터', () => {
    expect(timedSegmentLabel(trip, new Date('2026-12-03T00:00:00'))).toBe('12/2부터')
  })
  it('마지막 날 조각은 ~끝 시각', () => {
    expect(timedSegmentLabel(trip, new Date('2026-12-04T00:00:00'))).toBe('~18:00')
  })
  it('(a) 끝이 다음 날 0시인 여러 날 일정의 마지막 날은 「~24:00」(12/3이 마지막 날)', () => {
    const toMidnight = ev(2, '2026-12-02T09:00:00+09:00', '2026-12-04T00:00:00+09:00')
    expect(timedSegmentLabel(toMidnight, new Date('2026-12-03T00:00:00'))).toBe('~24:00')
  })
  it('(b) 이틀짜리 자정 종료 일정의 마지막 날도 「~24:00」', () => {
    const twoDay = ev(5, '2026-12-02T22:00:00+09:00', '2026-12-04T00:00:00+09:00')
    expect(timedSegmentLabel(twoDay, new Date('2026-12-03T00:00:00'))).toBe('~24:00')
  })
  it('(b2) 끝이 0시를 몇 초 넘기면 24:00 이 아니라 다음 날 조각 「~00:00」 — 목록(timedLastDay)과 같은 판정(WP-1909 리뷰 후속)', () => {
    const imported = ev(7, '2026-12-02T22:00:00+09:00', '2026-12-03T00:00:30+09:00')
    expect(timedSegmentLabel(imported, new Date('2026-12-03T00:00:00'))).toBe('~00:00')
  })
  it('(c) 해가 바뀌면 시작 날짜에 연도를 붙인다', () => {
    const years = ev(6, '2026-12-30T10:00:00+09:00', '2027-01-03T18:00:00+09:00')
    expect(timedSegmentLabel(years, new Date('2027-01-01T00:00:00'))).toBe('2026/12/30부터')
    expect(timedSegmentLabel(years, new Date('2026-12-31T00:00:00'))).toBe('12/30부터')
  })
  it('하루짜리·0시 시작 일정은 시작 시각 그대로', () => {
    expect(timedSegmentLabel(ev(3, '2026-12-02T10:00:00+09:00', '2026-12-02T11:00:00+09:00'), new Date('2026-12-02T00:00:00'))).toBe('10:00')
    expect(timedSegmentLabel(ev(4, '2026-12-03T00:00:00+09:00', '2026-12-03T02:00:00+09:00'), new Date('2026-12-03T00:00:00'))).toBe('00:00')
  })
})

describe('eventCalendarLabel (WP-604)', () => {
  const mine = new Set([1, 2])
  it('내 캘린더 일정은 그 캘린더 이름', () => {
    expect(eventCalendarLabel({ calendarId: 2, calendarName: '팀 일정' }, mine)).toBe('팀 일정')
  })
  it('다른 사람 캘린더(초대받은) 일정은 주최자 캘린더 이름 대신 「초대받은 일정」', () => {
    expect(eventCalendarLabel({ calendarId: 99, calendarName: '기본' }, mine)).toBe('초대받은 일정')
  })
  it('내 캘린더 목록을 아직 못 받았으면 이름을 비운다(주최자 캘린더 이름이 잠깐 비치지 않게)', () => {
    expect(eventCalendarLabel({ calendarId: 99, calendarName: '기본' }, null)).toBeNull()
  })
  it('내 캘린더가 하나도 없으면 보이는 일정은 모두 초대받은 일정', () => {
    expect(eventCalendarLabel({ calendarId: 99, calendarName: '기본' }, new Set())).toBe('초대받은 일정')
  })
})

describe('isLocalRangeReversed (WP-727)', () => {
  it('종료가 시작보다 앞서거나 같으면 true', () => {
    expect(isLocalRangeReversed('2026-07-05T15:00', '2026-07-05T14:30')).toBe(true)
    expect(isLocalRangeReversed('2026-07-05T15:00', '2026-07-05T15:00')).toBe(true)
    expect(isLocalRangeReversed('2026-07-05T23:00', '2026-07-04T23:30')).toBe(true)
  })
  it('종료가 뒤이거나 한쪽이 비면 false', () => {
    expect(isLocalRangeReversed('2026-07-05T15:00', '2026-07-05T16:00')).toBe(false)
    expect(isLocalRangeReversed('', '2026-07-05T16:00')).toBe(false)
    expect(isLocalRangeReversed('2026-07-05T15:00', '')).toBe(false)
  })
})

describe('dragSlotRange — 시간 그리드 끌기 구간(WP-949)', () => {
  const day = new Date(2026, 5, 10)
  const at = (h: number, m: number) => new Date(2026, 5, 10, h, m).getTime()
  // 한 시간 = 48px, 30분 칸 = 24px
  it('두 점이 든 30분 칸을 모두 덮는다(시작 내림·종료 올림)', () => {
    const r = dragSlotRange(day, 10 * 48 + 4, 11 * 48 + 20)
    expect([r.start.getTime(), r.end.getTime()]).toEqual([at(10, 0), at(11, 30)])
  })
  it('위로 끌어도 같은 구간이다', () => {
    const r = dragSlotRange(day, 11 * 48 + 20, 10 * 48 + 4)
    expect([r.start.getTime(), r.end.getTime()]).toEqual([at(10, 0), at(11, 30)])
  })
  it('같은 칸 안이면 30분 한 칸', () => {
    const r = dragSlotRange(day, 9 * 48 + 25, 9 * 48 + 40)
    expect([r.start.getTime(), r.end.getTime()]).toEqual([at(9, 30), at(10, 0)])
  })
  it('열 밖으로 끌면 그날 0시~24시 안으로 자른다', () => {
    const r = dragSlotRange(day, -50, 30 * 48)
    expect(r.start.getTime()).toBe(at(0, 0))
    expect(r.end.getTime()).toBe(new Date(2026, 5, 11).getTime())
  })
})

describe('eventDisplayColor·extraTagColors — 태그 색으로 일정 칠하기(WP-952)', () => {
  const tag = (id: number, color: string) => ({ id, name: `t${id}`, color })
  it('직접 고른 색이 있으면 그 색(서버 effectiveColor), 태그보다 먼저', () => {
    expect(eventDisplayColor({ color: 'red', effectiveColor: 'red', tags: [tag(1, 'amber')] })).toBe('red')
  })
  it('직접 고른 색이 없으면 첫 태그 색', () => {
    expect(eventDisplayColor({ color: null, effectiveColor: 'blue', tags: [tag(1, 'amber'), tag(2, 'violet')] })).toBe('amber')
  })
  it('태그도 없으면 캘린더 색(effectiveColor)', () => {
    expect(eventDisplayColor({ color: null, effectiveColor: 'green', tags: [] })).toBe('green')
    expect(eventDisplayColor({ color: null, effectiveColor: 'green' })).toBe('green')
  })
  it('남은 태그 색은 블록 색과 겹치지 않게 한 번씩', () => {
    expect(
      extraTagColors({ color: null, effectiveColor: 'blue', tags: [tag(1, 'amber'), tag(2, 'violet'), tag(3, 'amber'), tag(4, 'violet')] }),
    ).toEqual(['violet'])
    expect(extraTagColors({ color: null, effectiveColor: 'blue', tags: [tag(1, 'amber')] })).toEqual([])
  })
})

// 캘린더 마지막 보기 기억(WP-948) — 다시 들어오면 마지막으로 쓴 보기로 연다. 사용자·워크스페이스·화면 종류별로 따로 둔다.
const lastViewOwner = { userId: 1, tenantId: 10 }

describe('loadLastView / saveLastView', () => {
  beforeEach(() => vi.stubGlobal('localStorage', memoryStorage()))
  afterEach(() => vi.unstubAllGlobals())

  it('저장한 적이 없으면 null(기본 보기를 쓴다)', () => {
    expect(loadLastView(lastViewOwner, false)).toBeNull()
  })

  it('저장한 보기를 그대로 돌려준다', () => {
    saveLastView(lastViewOwner, false, 'week')
    expect(loadLastView(lastViewOwner, false)).toBe('week')
    saveLastView(lastViewOwner, false, 'day')
    expect(loadLastView(lastViewOwner, false)).toBe('day')
    saveLastView(lastViewOwner, false, 'workweek')
    expect(loadLastView(lastViewOwner, false)).toBe('workweek')
  })

  it('데스크톱과 모바일은 따로 기억한다', () => {
    saveLastView(lastViewOwner, true, 'agenda')
    expect(loadLastView(lastViewOwner, false)).toBeNull()
    saveLastView(lastViewOwner, false, 'week')
    expect(loadLastView(lastViewOwner, true)).toBe('agenda')
  })

  it('다른 사용자·워크스페이스에는 보이지 않는다', () => {
    saveLastView(lastViewOwner, false, 'week')
    expect(loadLastView({ userId: 2, tenantId: 10 }, false)).toBeNull()
    expect(loadLastView({ userId: 1, tenantId: 11 }, false)).toBeNull()
  })

  it('알 수 없는 값은 무시한다', () => {
    localStorage.setItem('calendar.lastView.desktop:1:10', 'year')
    expect(loadLastView(lastViewOwner, false)).toBeNull()
    localStorage.setItem('calendar.lastView.desktop:1:10', 'toString')
    expect(loadLastView(lastViewOwner, false)).toBeNull()
  })

  it('저장소에 접근할 수 없어도 던지지 않는다', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => { throw new Error('blocked') },
      setItem: () => { throw new Error('blocked') },
    })
    expect(() => saveLastView(lastViewOwner, false, 'week')).not.toThrow()
    expect(loadLastView(lastViewOwner, false)).toBeNull()
  })
})

// WP-1138: 겹치는 일정이 같은 자리·폭으로 포개져 뒤 일정이 앞 일정을 덮었다 — 겹침 묶음마다 열을 나눈다.
describe('layoutTimedEvents', () => {
  const day = new Date('2026-10-29T00:00:00')
  const at = (id: number, s: string, e: string) => ev(id, `2026-10-29T${s}:00+09:00`, `2026-10-29T${e}:00+09:00`)
  const lanesOf = (events: CalendarEvent[]) =>
    Object.fromEntries(layoutTimedEvents(events, day).map((l) => [l.event.id, [l.lane, l.lanes]]))

  it('서로 겹치는 세 일정은 세 열로 나뉜다(이슈 재현: 01:00–02:00, 01:15–03:00, 01:30–02:30)', () => {
    expect(lanesOf([at(5, '01:00', '02:00'), at(7, '01:15', '03:00'), at(6, '01:30', '02:30')])).toEqual({
      5: [0, 3],
      7: [1, 3],
      6: [2, 3],
    })
  })

  it('겹치지 않는 일정은 각자 전체 폭(한 열)이다', () => {
    expect(lanesOf([at(1, '09:00', '10:00'), at(2, '10:00', '11:00')])).toEqual({ 1: [0, 1], 2: [0, 1] })
  })

  it('먼저 끝난 열은 다시 쓴다 — A·B 가 겹치고 C 는 A 가 끝난 뒤 B 와만 겹치면 두 열', () => {
    expect(lanesOf([at(1, '09:00', '10:00'), at(2, '09:30', '11:00'), at(3, '10:00', '10:30')])).toEqual({
      1: [0, 2],
      2: [1, 2],
      3: [0, 2],
    })
  })

  it('같은 시각에 시작하면 긴 일정이 왼쪽 열이다', () => {
    expect(lanesOf([at(1, '09:00', '09:30'), at(2, '09:00', '11:00')])).toEqual({ 1: [1, 2], 2: [0, 2] })
  })

  it('묶음마다 열 수를 따로 센다 — 오전의 세 겹침이 오후 단독 일정의 폭을 줄이지 않는다', () => {
    const layout = lanesOf([at(1, '09:00', '10:00'), at(2, '09:00', '10:00'), at(3, '09:00', '10:00'), at(4, '15:00', '16:00')])
    expect(layout[4]).toEqual([0, 1])
    expect(layout[1][1]).toBe(3)
  })

  it('분 단위 경계에서 맞닿은 일정은 겹치지 않는다(01:10 의 px 가 소수여도)', () => {
    expect(lanesOf([at(1, '00:05', '01:10'), at(2, '01:10', '02:00')])).toEqual({ 1: [0, 1], 2: [0, 1] })
    // 끝난 열도 같은 기준으로 다시 쓴다 — 셋째 열을 만들지 않는다.
    expect(lanesOf([at(1, '08:05', '09:10'), at(2, '08:30', '10:00'), at(3, '09:10', '09:40')])).toEqual({
      1: [0, 2],
      2: [1, 2],
      3: [0, 2],
    })
  })

  it('아주 짧은 일정은 그려지는 최소 높이(16px)로 겹침을 본다', () => {
    // 09:00–09:05 는 16px(20분 높이)로 그려져 09:10 에 시작하는 일정과 화면에서 겹친다.
    expect(lanesOf([at(1, '09:00', '09:05'), at(2, '09:10', '10:00')])).toEqual({ 1: [0, 2], 2: [1, 2] })
  })

  it('위치·높이는 timedEventBox 와 같다', () => {
    const e = at(1, '10:00', '11:30')
    const [l] = layoutTimedEvents([e], day)
    expect({ top: l.top, height: l.height, dayEnd: l.dayEnd }).toEqual(timedEventBox(e, day))
  })

  it('그날 24시까지 이어지는 조각의 dayEnd 를 넘긴다(WP-2927 리뷰 후속)', () => {
    const cross = ev(9, '2026-10-29T23:00:00+09:00', '2026-10-30T01:00:00+09:00')
    expect(layoutTimedEvents([cross], day)[0].dayEnd).toBe(true)
    expect(layoutTimedEvents([at(1, '10:00', '11:30')], day)[0].dayEnd).toBe(false)
  })

  it('위치·높이는 겹침 판정과 같은 정수 px 다 — 겹치지 않는다고 본 두 블록이 1px 미만 포개지지 않는다(WP-1154)', () => {
    const [a, b] = layoutTimedEvents([at(1, '00:05', '01:10'), at(2, '01:10', '02:00')], day)
    for (const l of [a, b]) {
      expect(Number.isInteger(l.top)).toBe(true)
      expect(Number.isInteger(l.height)).toBe(true)
    }
    expect(a.top + a.height).toBeLessThanOrEqual(b.top)
  })

  const spansOf = (events: CalendarEvent[]) =>
    Object.fromEntries(layoutTimedEvents(events, day).map((l) => [l.event.id, l.span]))

  it('오른쪽 열들이 그 시간에 비어 있으면 짧은 일정을 넓힌다 — 셋이 겹친 뒤 하나만 남은 시간의 일정은 두 열(WP-1154)', () => {
    // 1: 09–12(0열), 2·3: 09–10(1·2열), 4: 11–12 는 1열에 들어가고 2열도 그 시간에 비어 있다.
    const events = [at(1, '09:00', '12:00'), at(2, '09:00', '10:00'), at(3, '09:00', '10:00'), at(4, '11:00', '12:00')]
    expect(lanesOf(events)[4]).toEqual([1, 3])
    expect(spansOf(events)).toEqual({ 1: 1, 2: 1, 3: 1, 4: 2 })
  })

  it('오른쪽에서 처음 막히는 열에서 멈춘다 — 그 너머 빈 열까지 건너 넓히지 않는다', () => {
    // 1: 08:00–10(0열), 2: 08:30–12(1열), 3: 08:45–10(2열), 4: 10–11 은 0열에 들어가 바로 오른쪽 1열(2번)에 막힌다 — 2열은 비어도 넓히지 않는다.
    const events = [at(1, '08:00', '10:00'), at(2, '08:30', '12:00'), at(3, '08:45', '10:00'), at(4, '10:00', '11:00')]
    expect(lanesOf(events)[4]).toEqual([0, 3])
    expect(spansOf(events)[4]).toBe(1)
  })

  it('겹치지 않는 일정과 나란한 일정은 한 열만 차지한다', () => {
    expect(spansOf([at(1, '09:00', '10:00')])).toEqual({ 1: 1 })
    expect(spansOf([at(1, '09:00', '10:00'), at(2, '09:30', '10:30')])).toEqual({ 1: 1, 2: 1 })
  })

  it('자정 끝 조각은 정수 반올림 뒤에도 24:00 줄 아래로 넘치지 않는다(WP-2947)', () => {
    // 23:55~다음 날 00:30 — 최소 16px 를 그리려면 23:40 줄(1136px)부터 시작해 24:00 줄(1152px)에서 끝난다.
    const crossing = ev(90, '2026-10-29T23:55:00+09:00', '2026-10-30T00:30:00+09:00')
    const [b1] = layoutTimedEvents([crossing], new Date('2026-10-29T00:00:00'))
    expect({ top: b1.top, height: b1.height }).toEqual({ top: 1136, height: 16 })
    expect(b1.top + b1.height).toBeLessThanOrEqual(24 * 48)
    // 23:58~다음 날 00:10 — 시작 위치는 1150.4 가 아니라 clamp 된 1136 이라 이미 정수고, 정수 단언이 이를 확인한다.
    const late = ev(91, '2026-10-29T23:58:00+09:00', '2026-10-30T00:10:00+09:00')
    const [b2] = layoutTimedEvents([late], new Date('2026-10-29T00:00:00'))
    expect(b2.top + b2.height).toBeLessThanOrEqual(24 * 48)
    expect(Number.isInteger(b2.top)).toBe(true)
    expect(Number.isInteger(b2.height)).toBe(true)
    // 겹침 판정도 같은 정수 top·height 를 쓴다 — 올라간 조각은 앞 일정과 겹친 것으로 갈려 열을 나눠도(같은 열이면 포개진다)
    // 그리는 값과 어긋나지 않는다.
    const before = ev(92, '2026-10-29T23:00:00+09:00', '2026-10-29T23:50:00+09:00')
    const [b, l] = layoutTimedEvents([before, late], new Date('2026-10-29T00:00:00'))
    expect({ top: b.top, height: b.height }).toEqual({ top: 1104, height: 40 })
    expect({ top: l.top, height: l.height }).toEqual({ top: 1136, height: 16 })
    expect(new Set([b.lane, l.lane]).size).toBe(2)
  })
})

describe('timedEventColumnStyle', () => {
  // CSS calc 를 칸 폭(px)으로 풀어 블록의 왼쪽·오른쪽 끝을 구한다 — 넘침 판정을 숫자로 본다.
  const resolve = (expr: string, column: number) =>
    Function(
      'return ' +
        expr
          .replace(/calc|max|min/g, (m) => (m === 'calc' ? '' : `Math.${m}`))
          .replace(/100%/g, String(column))
          .replace(/px/g, ''),
    )() as number
  const edges = (lane: number, span: number, lanes: number, column: number) => {
    const { left, width } = timedEventColumnStyle(lane, span, lanes)
    const l = resolve(left, column)
    return { left: l, right: l + resolve(width, column), width: resolve(width, column) }
  }

  it('한 열이면 칸 양옆 2px 안쪽 전체 폭이다', () => {
    expect(edges(0, 1, 1, 200)).toEqual({ left: 2, right: 198, width: 196 })
  })

  it('좁은 칸(44px)에 10개가 겹쳐도 마지막 블록이 칸 밖으로 넘치지 않고 폭도 0 이 되지 않는다(WP-1154)', () => {
    for (let lane = 0; lane < 10; lane++) {
      const e = edges(lane, 1, 10, 44)
      expect(e.right).toBeLessThanOrEqual(44 - 2)
      expect(e.width).toBeGreaterThan(0)
    }
  })

  it('좁은 칸에서도 블록 폭은 최소 4px(열 몫이 더 작으면 열 몫 전부)이고, 안쪽 여백이 폭을 넘지 않는다', () => {
    // 44px 칸 12열 → 열 몫 40/12 ≈ 3.33px: 틈 없이 열 몫 전부. 200px 칸 12열 → 열 몫 16.3px: 2px 틈.
    expect(edges(0, 1, 12, 44).width).toBeCloseTo(40 / 12)
    expect(edges(0, 1, 12, 200).width).toBeCloseTo(196 / 12 - 2)
    expect(edges(0, 1, 40, 200).width).toBe(4) // 열 몫 4.9px — 틈 2px 를 빼면 2.9px 라 4px 로 올린다
    for (const [lanes, column] of [[12, 44], [3, 200], [1, 200]]) {
      const { paddingInline } = timedEventColumnStyle(0, 1, lanes)
      const pad = resolve(paddingInline, column)
      expect(pad).toBeLessThanOrEqual(4)
      expect(pad * 2).toBeLessThanOrEqual(edges(0, 1, lanes, column).width + 1e-9)
    }
  })

  it('나란한 블록은 서로 겹치지 않는다 — 앞 블록의 오른쪽 끝이 다음 블록의 왼쪽 끝을 넘지 않는다', () => {
    for (const column of [44, 200]) {
      for (let lane = 0; lane < 9; lane++) {
        expect(edges(lane, 1, 10, column).right).toBeLessThanOrEqual(edges(lane + 1, 1, 10, column).left + 1e-9)
      }
    }
  })

  it('span 만큼 열을 차지한다 — 1열부터 두 열이면 오른쪽 끝까지', () => {
    const e = edges(1, 2, 3, 302)
    expect(e.left).toBeCloseTo(2 + 298 / 3)
    expect(e.right).toBeCloseTo(300)
  })
})

// 주·일 보기 현재 시각 선 위치와 처음 스크롤 위치(WP-1557).
describe('hourOffset·nowLineTop·initialGridScrollTop — 현재 시각 선과 처음 스크롤(WP-1557)', () => {
  // 2026-06-10(수) 이 든 주 — 로컬 시각 기준으로 만든다.
  const week = weekDays(new Date(2026, 5, 10))

  it('hourOffset 은 그날 0시부터 지난 시간을 분까지 소수로 돌려준다(초는 버린다)', () => {
    expect(hourOffset(new Date(2026, 5, 10, 0, 0))).toBe(0)
    expect(hourOffset(new Date(2026, 5, 10, 9, 15, 59))).toBe(9.25)
    expect(hourOffset(new Date(2026, 5, 10, 23, 30))).toBe(23.5)
  })

  it('현재 시각 선은 시·분을 시간 단위로 바꿔 한 칸 높이를 곱한 위치다', () => {
    expect(nowLineTop(new Date(2026, 5, 10, 14, 30))).toBe(14.5 * HOUR_SLOT_PX)
    expect(nowLineTop(new Date(2026, 5, 10, 0, 0))).toBe(0)
  })

  it('오늘이 든 주는 지금보다 1시간 위부터 보인다', () => {
    expect(initialGridScrollTop(week, new Date(2026, 5, 10, 14, 30))).toBe(13.5 * HOUR_SLOT_PX)
  })

  it('0시 30분이면 1시간 위가 음수라 0으로 자른다', () => {
    expect(initialGridScrollTop(week, new Date(2026, 5, 10, 0, 30))).toBe(0)
  })

  it('오늘이 없는 주는 업무 시작 시각(8시)부터 보인다', () => {
    expect(WORKDAY_START_HOUR).toBe(8)
    expect(initialGridScrollTop(week, new Date(2026, 5, 20, 14, 30))).toBe(8 * HOUR_SLOT_PX)
  })

  it('일 보기(하루)도 그날이 오늘인지로 정한다', () => {
    const now = new Date(2026, 5, 10, 9, 0)
    expect(initialGridScrollTop([new Date(2026, 5, 10)], now)).toBe(8 * HOUR_SLOT_PX)
    expect(initialGridScrollTop([new Date(2026, 5, 11)], now)).toBe(8 * HOUR_SLOT_PX)
    expect(initialGridScrollTop([new Date(2026, 5, 10)], new Date(2026, 5, 10, 18, 0))).toBe(17 * HOUR_SLOT_PX)
  })
})

describe('worksCalendarId / hasWritableOutlook (WP-2170)', () => {
  it('기본·쓰기 가능·비Outlook 캘린더 id 를 돌려준다', () => {
    expect(worksCalendarId([{ id: 1, isDefault: true }, { id: 3, provider: 'M365_GRAPH' }])).toBe(1)
  })
  it('기본 캘린더가 읽기 전용이면 다음 쓰기 가능 비Outlook 을 고른다', () => {
    expect(worksCalendarId([
      { id: 1, isDefault: true, isReadOnly: true },
      { id: 2, provider: 'M365_GRAPH' },
      { id: 4 },
    ])).toBe(4)
  })
  it('모두 Outlook 이면 null', () => {
    expect(worksCalendarId([{ id: 3, provider: 'M365_GRAPH', isDefault: true }])).toBeNull()
  })
  it('hasWritableOutlook — 읽기 전용 Outlook 만 있으면 false, 쓰기 가능이면 true', () => {
    expect(hasWritableOutlook([{ id: 1 }, { id: 3, provider: 'M365_GRAPH', isReadOnly: true }])).toBe(false)
    expect(hasWritableOutlook([{ id: 3, provider: 'M365_GRAPH' }])).toBe(true)
  })
})

describe('recurrenceCalendarSwitch (WP-2170)', () => {
  const cals = [{ id: 1, isDefault: true }, { id: 3, provider: 'M365_GRAPH' }, { id: 5 }]
  const base = { isEdit: false, prevFreq: 'NONE', nextFreq: 'NONE', calendarId: 3 as number | undefined, switchedFromId: null as number | null, calendars: cals }

  it('반복을 켜면 Outlook 선택을 Works 로 바꾸고 원래 id 를 기억한다', () => {
    expect(recurrenceCalendarSwitch({ ...base, nextFreq: 'WEEKLY' })).toEqual({ calendarId: 1, switchedFromId: 3 })
  })
  it('반복을 끄면 자동 전환했던 원래 캘린더로 되돌린다', () => {
    expect(recurrenceCalendarSwitch({ ...base, prevFreq: 'WEEKLY', calendarId: 1, switchedFromId: 3 }))
      .toEqual({ calendarId: 3, switchedFromId: null })
  })
  it('원래 캘린더가 목록에서 사라졌거나 읽기 전용이 되면 되돌리지 않고 지금 캘린더를 둔다', () => {
    const gone = [{ id: 1, isDefault: true }, { id: 5 }]
    expect(recurrenceCalendarSwitch({ ...base, calendars: gone, prevFreq: 'WEEKLY', calendarId: 1, switchedFromId: 3 }))
      .toEqual({ calendarId: 1, switchedFromId: null })
    const readOnly = [{ id: 1, isDefault: true }, { id: 3, provider: 'M365_GRAPH', isReadOnly: true }]
    expect(recurrenceCalendarSwitch({ ...base, calendars: readOnly, prevFreq: 'WEEKLY', calendarId: 1, switchedFromId: 3 }))
      .toEqual({ calendarId: 1, switchedFromId: null })
  })
  it('직접 고른 캘린더는 끄더라도 그대로', () => {
    expect(recurrenceCalendarSwitch({ ...base, prevFreq: 'WEEKLY', calendarId: 5 }))
      .toEqual({ calendarId: 5, switchedFromId: null })
  })
  it('Works 캘린더 선택 중 켜면 그대로', () => {
    expect(recurrenceCalendarSwitch({ ...base, nextFreq: 'WEEKLY', calendarId: 5 }))
      .toEqual({ calendarId: 5, switchedFromId: null })
  })
  it('편집이면 Outlook 이어도 그대로', () => {
    expect(recurrenceCalendarSwitch({ ...base, isEdit: true, nextFreq: 'WEEKLY' }))
      .toEqual({ calendarId: 3, switchedFromId: null })
  })
  it('Works 캘린더가 없으면 그대로', () => {
    expect(recurrenceCalendarSwitch({ ...base, nextFreq: 'WEEKLY', calendars: [{ id: 3, provider: 'M365_GRAPH' }] }))
      .toEqual({ calendarId: 3, switchedFromId: null })
  })
  it('켜짐 → 다른 켜짐 값은 그대로', () => {
    expect(recurrenceCalendarSwitch({ ...base, prevFreq: 'WEEKLY', nextFreq: 'DAILY', calendarId: 1, switchedFromId: 3 }))
      .toEqual({ calendarId: 1, switchedFromId: 3 })
  })
})

describe('Outlook 기본 캘린더 확인 판정(WP-2171)', () => {
  const works = calendar({ id: 1, isDefault: true })
  const team = calendar({ id: 2, isDefault: false })
  const ro = calendar({ id: 10, isReadOnly: true, provider: 'M365_GRAPH' })
  const ol1 = calendar({ id: 3, isDefault: false, provider: 'M365_GRAPH' })
  const ol2 = calendar({ id: 4, isDefault: false, provider: 'M365_GRAPH' })
  const asked = { defaultCalendarId: 1, outlookPrompted: false }

  it('권할 캘린더는 읽기 전용이 아닌 Outlook 중 목록 순서 첫째이고, 없으면 null 이다', () => {
    expect(outlookPromptTarget([works, ro, ol2, ol1])?.id).toBe(4)
    expect(outlookPromptTarget([works, team, ro])).toBeNull()
    expect(outlookPromptTarget([])).toBeNull()
  })

  it('위임·공유받은 Outlook(tagsWritable false)은 권하지 않고 내 Outlook 을 고른다', () => {
    const shared = calendar({ id: 5, isDefault: false, provider: 'M365_GRAPH', tagsWritable: false })
    expect(outlookPromptTarget([works, shared, ol1])?.id).toBe(3)
    expect(outlookPromptTarget([works, shared])).toBeNull()
    // 필드가 없는 옛 응답은 지금처럼 쓸 수 있는 것으로 본다
    expect(outlookPromptTarget([works, ol2])?.id).toBe(4)
  })

  it('비활성이면 none', () => {
    expect(shouldPromptOutlookDefault({ settings: asked, calendars: [works, ol1], active: false })).toBe('none')
  })

  it('설정을 모르거나 이미 물었으면(true·필드 없음) none', () => {
    expect(shouldPromptOutlookDefault({ calendars: [works, ol1], active: true })).toBe('none')
    expect(shouldPromptOutlookDefault({ settings: { defaultCalendarId: 1, outlookPrompted: true }, calendars: [works, ol1], active: true })).toBe('none')
    expect(shouldPromptOutlookDefault({ settings: { defaultCalendarId: 1 }, calendars: [works, ol1], active: true })).toBe('none')
  })

  it('권할 Outlook 캘린더가 없으면 none', () => {
    expect(shouldPromptOutlookDefault({ settings: asked, calendars: [works, ro], active: true })).toBe('none')
  })

  it('기본이 이미 Outlook 이면 mark, 그 밖이면 show', () => {
    expect(shouldPromptOutlookDefault({ settings: { defaultCalendarId: 3, outlookPrompted: false }, calendars: [works, ol1], active: true })).toBe('mark')
    expect(shouldPromptOutlookDefault({ settings: asked, calendars: [works, ol1], active: true })).toBe('show')
    expect(shouldPromptOutlookDefault({ settings: { defaultCalendarId: null, outlookPrompted: false }, calendars: [works, ol1], active: true })).toBe('show')
  })

  it('기본이 Works 도 Outlook 도 아닌 캘린더(팀 등)면 묻지 않고 기록만 한다(mark)', () => {
    expect(shouldPromptOutlookDefault({ settings: { defaultCalendarId: 2, outlookPrompted: false }, calendars: [works, team, ol1], active: true })).toBe('mark')
  })
})

describe('editOutlookGuard (WP-2176)', () => {
  const calendars = [
    { id: 1, provider: null },
    { id: 3, provider: 'M365_GRAPH', tagsWritable: true },
    { id: 4, provider: 'M365_GRAPH', tagsWritable: false },
    { id: 10, provider: 'M365_GRAPH', isReadOnly: true },
  ]
  const local = { calendarId: 1, recurrenceRule: null }
  const base = { calendars, selectedCalendarId: 1 as number | undefined, recurring: false, hasTags: false, hasAttendees: false }

  it('안내 문구가 정해진 값이다', () => {
    expect(EDIT_HINT_OUTLOOK_NO_RECURRENCE).toBe('Outlook 일정은 반복할 수 없습니다')
    expect(EDIT_HINT_RECURRING_TO_OUTLOOK).toBe('반복 일정은 Outlook 캘린더로 옮길 수 없습니다')
    expect(EDIT_HINT_TAGS_TO_SHARED_OUTLOOK).toBe('태그가 있는 일정은 공유·위임받은 Outlook 캘린더로 옮길 수 없습니다')
    expect(EDIT_HINT_OUTLOOK_EVENT_NO_MOVE).toBe('Outlook 일정은 다른 캘린더로 옮길 수 없습니다')
    expect(EDIT_HINT_ATTENDEES_TO_OUTLOOK).toBe('참석자가 있는 일정은 Outlook 캘린더로 옮길 수 없습니다')
    expect(EDIT_HINT_OUTLOOK_TARGET_NO_RECURRENCE).toBe('Outlook 캘린더로 옮기는 일정은 반복할 수 없습니다')
  })
  it('외부 일정은 규칙이 없으면 반복을 잠근다', () => {
    const g = editOutlookGuard({ ...base, event: { calendarId: 3, external: true, recurrenceRule: null }, selectedCalendarId: 3 })
    expect(g.recurrenceLocked).toBe(true)
    expect(g.recurrenceHint).toBe(EDIT_HINT_OUTLOOK_NO_RECURRENCE)
    expect(g.disabledCalendarIds.has(3)).toBe(false)
    expect(g.tagsLocked).toBe(false)
  })
  it('외부 일정은 지금 캘린더 외 모든 캘린더를 비활성하고 옮길 수 없다는 안내를 낸다', () => {
    const g = editOutlookGuard({ ...base, event: { calendarId: 3, external: true, recurrenceRule: null }, selectedCalendarId: 3 })
    expect([...g.disabledCalendarIds].sort((a, b) => a - b)).toEqual([1, 4])
    expect(g.calendarHint).toBe(EDIT_HINT_OUTLOOK_EVENT_NO_MOVE)
  })
  it('참석자가 있는 로컬 일정은 다른 쓰기 가능 Outlook 을 비활성', () => {
    const g = editOutlookGuard({ ...base, event: local, hasAttendees: true })
    expect([...g.disabledCalendarIds].sort()).toEqual([3, 4])
    expect(g.calendarHint).toBe(EDIT_HINT_ATTENDEES_TO_OUTLOOK)
  })
  it('참석자·반복·태그가 함께면 안내를 중복 없이 잇는다', () => {
    const g = editOutlookGuard({ ...base, event: local, hasAttendees: true, recurring: true, hasTags: true })
    expect(g.calendarHint).toBe([EDIT_HINT_RECURRING_TO_OUTLOOK, EDIT_HINT_TAGS_TO_SHARED_OUTLOOK, EDIT_HINT_ATTENDEES_TO_OUTLOOK].join(' · '))
  })
  it('외부 일정은 읽기 전용 캘린더를 비활성에 넣지 않고, 옮길 곳이 없으면 안내도 내지 않는다', () => {
    const onlyReadOnly = [{ id: 3, provider: 'M365_GRAPH' }, { id: 10, provider: 'M365_GRAPH', isReadOnly: true }]
    const g = editOutlookGuard({ ...base, calendars: onlyReadOnly, event: { calendarId: 3, external: true, recurrenceRule: null }, selectedCalendarId: 3 })
    expect([...g.disabledCalendarIds]).toEqual([])
    expect(g.calendarHint).toBeNull()
  })
  it('외부 일정이 반복 규칙을 가지면 잠그지 않는다', () => {
    const g = editOutlookGuard({ ...base, event: { calendarId: 3, external: true, recurrenceRule: 'FREQ=WEEKLY' }, selectedCalendarId: 3 })
    expect(g.recurrenceLocked).toBe(false)
    expect(g.recurrenceHint).toBeNull()
  })
  it('로컬 반복 일정은 Outlook 캘린더를 비활성(읽기 전용 제외)', () => {
    const g = editOutlookGuard({ ...base, event: local, recurring: true })
    expect([...g.disabledCalendarIds].sort()).toEqual([3, 4])
    expect(g.calendarHint).toBe(EDIT_HINT_RECURRING_TO_OUTLOOK)
    expect(g.recurrenceLocked).toBe(false)
  })
  it('로컬 태그 일정은 공유 Outlook 만 비활성', () => {
    const g = editOutlookGuard({ ...base, event: local, hasTags: true })
    expect([...g.disabledCalendarIds]).toEqual([4])
    expect(g.calendarHint).toBe(EDIT_HINT_TAGS_TO_SHARED_OUTLOOK)
  })
  it('태그와 반복이 함께면 두 안내를 잇는다', () => {
    const g = editOutlookGuard({ ...base, event: local, hasTags: true, recurring: true })
    expect([...g.disabledCalendarIds].sort()).toEqual([3, 4])
    expect(g.calendarHint).toBe(`${EDIT_HINT_RECURRING_TO_OUTLOOK} · ${EDIT_HINT_TAGS_TO_SHARED_OUTLOOK}`)
  })
  it('Outlook 을 고르면 반복을 잠근다', () => {
    const g = editOutlookGuard({ ...base, event: local, selectedCalendarId: 3 })
    expect(g.recurrenceLocked).toBe(true)
    expect(g.recurrenceHint).toBe(EDIT_HINT_OUTLOOK_TARGET_NO_RECURRENCE)
    expect(g.tagsLocked).toBe(false)
  })
  it('공유 Outlook 을 고르면 태그도 잠근다', () => {
    const g = editOutlookGuard({ ...base, event: local, selectedCalendarId: 4 })
    expect(g.recurrenceLocked).toBe(true)
    expect(g.tagsLocked).toBe(true)
  })
  it('지금 캘린더가 Outlook 인 로컬 일정은 지금 캘린더를 막지 않는다', () => {
    const g = editOutlookGuard({ ...base, event: { calendarId: 3, recurrenceRule: null }, selectedCalendarId: 3, recurring: true })
    expect([...g.disabledCalendarIds]).toEqual([4])
    expect(g.recurrenceLocked).toBe(false)
  })
})
