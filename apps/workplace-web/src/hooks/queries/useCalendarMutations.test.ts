// applySavedEvent(WP-1920·WP-3511) — 수정 응답의 내용과 새 버전을 캐시된 일정에 합치는 규칙을 실제 QueryClient 로 확인한다.
import { QueryClient } from '@tanstack/react-query'
import { describe, expect, it } from 'vitest'

import type { CalendarEvent, CalendarEventRequest } from '../../types/calendar'
import { calendarKeys } from './calendarKeys'
import { applySavedEvent, type UpdateEventVars } from './useCalendarMutations'

const V0 = '2026-11-20T00:00:00Z'
const V1 = '2026-11-20T01:00:00Z'
const RULE = 'FREQ=DAILY'
const S1 = '2026-11-21T01:00:00Z'
const S2 = '2026-11-22T01:00:00Z'
const KEY = calendarKeys.range('2026-11-19', '2026-11-25')
const DETAIL = [...calendarKeys.eventDetails, 1]

// 필요한 필드만 채운 일정 — 나머지는 이 함수가 보지 않는다.
function ev(id: number, extra: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    id,
    title: '옛 제목',
    location: null,
    startsAt: S1,
    endsAt: '2026-11-21T02:00:00Z',
    recurrenceRule: null,
    updatedAt: V0,
    ...extra,
  } as CalendarEvent
}

// 반복 회차 — id 는 마스터 id 와 같고 시작·회차 날짜·노트는 회차 것이다.
function occ(startsAt: string, extra: Partial<CalendarEvent> = {}): CalendarEvent {
  return ev(1, {
    startsAt,
    endsAt: new Date(new Date(startsAt).getTime() + 3_600_000).toISOString(),
    recurrenceRule: RULE,
    masterEventId: 1,
    occurrenceDate: startsAt,
    note: { pageId: startsAt } as unknown as CalendarEvent['note'],
    ...extra,
  })
}

// 「전체」 저장의 응답 — 시각은 첫 회차의 것이고 길이는 90분이다.
const savedMaster = (extra: Partial<CalendarEvent> = {}) =>
  ev(1, {
    title: '새 제목',
    startsAt: S1,
    endsAt: '2026-11-21T02:30:00Z',
    recurrenceRule: RULE,
    masterEventId: null,
    occurrenceDate: null,
    updatedAt: V1,
    ...extra,
  })

function sent(startsAt: string, extra: Partial<UpdateEventVars> = {}): UpdateEventVars {
  return { id: 1, body: { startsAt } as CalendarEventRequest, expectedUpdatedAt: V0, openedStartsAt: S1, ...extra }
}

function seed(data: CalendarEvent[]) {
  const qc = new QueryClient()
  qc.setQueryData(KEY, data)
  return qc
}

const list = (qc: QueryClient) => qc.getQueryData<CalendarEvent[]>(KEY)!

describe('applySavedEvent', () => {
  it('단일 일정은 목록·상세 모두 저장된 내용과 새 버전으로 바뀐다', () => {
    const other = ev(2)
    const qc = seed([ev(1), other])
    qc.setQueryData(DETAIL, ev(1))
    const updated = ev(1, { title: '새 제목', location: '회의실', startsAt: S2, updatedAt: V1 })

    applySavedEvent(qc, updated, sent(S2))

    const want = { title: '새 제목', location: '회의실', startsAt: S2, updatedAt: V1 }
    // 시작이 뒤로 가 목록에서도 뒤로 간다.
    expect(list(qc)[0]).toEqual(other)
    expect(list(qc)[1]).toMatchObject(want)
    expect(qc.getQueryData(DETAIL)).toMatchObject(want)
  })

  it('단일 일정을 반복으로 바꾸면 목록은 서버의 첫 회차 모양이 되고 상세는 마스터로 남는다', () => {
    const qc = seed([ev(1)])
    qc.setQueryData(DETAIL, ev(1))

    applySavedEvent(qc, savedMaster(), sent(S1))

    // 서버의 회차 날짜는 0초를 생략한다.
    expect(list(qc)[0]).toMatchObject({ recurrenceRule: RULE, masterEventId: 1, occurrenceDate: '2026-11-21T01:00Z', startsAt: S1 })
    expect(qc.getQueryData(DETAIL)).toMatchObject({ recurrenceRule: RULE, masterEventId: null, occurrenceDate: null })
  })

  it('시작을 옮긴 저장은 목록을 시작 순으로 다시 세우고, 같은 시각끼리는 차례를 둔다', () => {
    const qc = seed([ev(1), ev(2), ev(3), ev(4, { startsAt: S2 })])

    applySavedEvent(qc, ev(1, { startsAt: '2026-11-21T05:00:00Z', updatedAt: V1 }), sent('2026-11-21T05:00:00Z'))

    expect(list(qc).map((e) => e.id)).toEqual([2, 3, 1, 4])
  })

  it('반복으로 바뀐 일정은 같은 시각의 단일 일정 뒤에 선다', () => {
    const qc = seed([ev(1), ev(2)])

    applySavedEvent(qc, savedMaster(), sent(S1))

    expect(list(qc).map((e) => e.id)).toEqual([2, 1])
  })

  it('전체 저장은 다른 회차의 시작·회차 날짜·노트를 두고 내용과 길이만 바꾼다', () => {
    const data = [occ(S1), occ(S2)]
    const qc = seed(data)

    applySavedEvent(qc, savedMaster(), sent(S1, { scope: 'ALL', occurrenceDate: S1 }))

    list(qc).forEach((e, i) => {
      expect(e).toMatchObject({
        title: '새 제목',
        updatedAt: V1,
        startsAt: data[i].startsAt,
        occurrenceDate: data[i].occurrenceDate,
        masterEventId: 1,
        note: data[i].note,
      })
      expect(new Date(e.endsAt).getTime()).toBe(new Date(data[i].startsAt).getTime() + 90 * 60_000)
    })
  })

  it.each([
    ['시작을 옮긴 전체 저장', savedMaster(), sent(S2, { scope: 'ALL', occurrenceDate: S1 })],
    ['반복 규칙이 바뀐 전체 저장', savedMaster({ recurrenceRule: 'FREQ=WEEKLY' }), sent(S1, { scope: 'ALL', occurrenceDate: S1 })],
    ['시작을 옮긴 마스터 저장', savedMaster(), sent(S2)],
  ] as const)('%s는 회차를 버전까지 그대로 둔다', (_, updated, vars) => {
    const data = [occ(S1), occ(S2)]
    const qc = seed(data)

    applySavedEvent(qc, updated, vars)

    expect(list(qc)).toBe(data)
  })

  it('시작을 옮기지 않은 마스터 저장(occurrenceDate 없음)은 회차에도 합친다', () => {
    const qc = seed([occ(S2)])

    // 보낸 시작은 초 없는 표기 — 순간으로 비교해야 「옮기지 않았다」가 된다.
    applySavedEvent(qc, savedMaster(), sent('2026-11-21T01:00Z'))

    expect(list(qc)[0]).toMatchObject({ title: '새 제목', updatedAt: V1, startsAt: S2, occurrenceDate: S2 })
  })

  it('앞 저장이 시각을 옮겨 건너뛴 회차는 그다음 저장이 새 버전으로 올리지 않는다', () => {
    const data = [occ(S1), occ(S2)]
    const qc = seed(data)

    // 앞 저장이 시작을 옮겨 회차는 V0 에 남았고, 다음 저장은 V1 을 딛고 제목만 바꾼다.
    applySavedEvent(qc, savedMaster({ startsAt: S2 }), sent(S2))
    const next = savedMaster({ startsAt: S2, updatedAt: '2026-11-20T02:00:00Z' })
    applySavedEvent(qc, next, sent(S2, { expectedUpdatedAt: V1, openedStartsAt: S2 }))

    expect(list(qc)).toBe(data)
  })

  it('전체 저장이 규칙의 표기만 바꿨으면 회차에도 합친다', () => {
    // 캐시는 「이후 모든 일정」 분할이 남긴 UNTIL(다음 회차 1초 전), 응답은 폼이 다시 쓴 그날 끝 UNTIL — 뜻이 같다.
    const qc = seed([occ(S2, { recurrenceRule: 'FREQ=DAILY;UNTIL=20261123T005959Z' })])
    const rewritten = 'FREQ=DAILY;UNTIL=20261122T145959Z'

    applySavedEvent(qc, savedMaster({ recurrenceRule: rewritten }), sent(S1, { scope: 'ALL', occurrenceDate: S1 }))

    expect(list(qc)[0]).toMatchObject({ title: '새 제목', updatedAt: V1, startsAt: S2, recurrenceRule: rewritten })
  })

  it('이 일정만 저장으로 바꾼 태그는 다른 회차와 상세의 마스터에도 옮기고 버전은 그대로 둔다', () => {
    const tags = [{ id: 7 }] as CalendarEvent['tags']
    const other = occ(S2, { tags: [] })
    const master = ev(1, { recurrenceRule: RULE, tags: [] })
    const qc = seed([occ(S1, { tags: [] }), other])
    qc.setQueryData(DETAIL, master)
    const updated = ev(99, { title: '새 제목', tags, updatedAt: V1 })
    const body = { startsAt: S1, tagIds: [7] } as unknown as CalendarEventRequest

    applySavedEvent(qc, updated, sent(S1, { body, scope: 'THIS', occurrenceDate: S1 }))

    expect(list(qc)[0]).toEqual(updated)
    expect(list(qc)[1]).toEqual({ ...other, tags })
    expect(qc.getQueryData(DETAIL)).toEqual({ ...master, tags })
  })

  it('이 일정만 저장은 그 회차를 떼어 낸 일정으로 바꾸고 다른 회차는 그대로 둔다', () => {
    const data = [occ(S1, { occurrenceDate: '2026-11-21T01:00Z' }), occ(S2)]
    const qc = seed(data)
    const updated = ev(99, { title: '새 제목', masterEventId: null, occurrenceDate: null, updatedAt: V1 })

    applySavedEvent(qc, updated, sent(S1, { scope: 'THIS', occurrenceDate: S1 }))

    expect(list(qc)[0]).toEqual(updated)
    expect(list(qc)[1]).toBe(data[1])
  })

  it('이후 모든 일정의 응답(새 시리즈)은 아무 항목도 바꾸지 않는다', () => {
    const data = [occ(S1), occ(S2)]
    const qc = seed(data)

    applySavedEvent(qc, savedMaster({ id: 99 }), sent(S2, { scope: 'THIS_AND_FOLLOWING', occurrenceDate: S2 }))

    expect(list(qc)).toBe(data)
  })

  it.each([
    ['새', '2026-11-20T02:00:00Z'],
    ['같은', V1],
  ])('캐시가 응답보다 %s 버전이면 그대로 둔다', (_, updatedAt) => {
    const data = [ev(1, { updatedAt }), ev(2)]
    const qc = seed(data)

    applySavedEvent(qc, ev(1, { title: '새 제목', updatedAt: V1 }), sent(S1))

    expect(list(qc)).toBe(data)
  })
})
