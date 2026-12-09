// resolveCalendarRange — CalendarWidget 에서 옮긴 범위 계산이 기존 규칙(오늘·이번 주·date-only)과 같은지 고정한다(WP-142).
// vitest 는 TZ=Asia/Seoul 고정(vitest.config.ts).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { CalendarEvent } from '@/types/calendar'

import { eventsInRange, onTodayEvents, resolveCalendarRange, todayRange } from './calendarRange'

describe('resolveCalendarRange', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-10-01T03:00:00Z')) // KST 10/01 12:00
  })
  afterEach(() => vi.useRealTimers())

  it('params 가 없으면 오늘 00:00 ~ 내일 00:00(로컬)', () => {
    expect(resolveCalendarRange()).toEqual({
      from: '2026-09-30T15:00:00.000Z',
      to: '2026-10-01T15:00:00.000Z',
    })
  })

  it('todayRange 는 기존 오늘 범위(00:00~다음날 00:00 로컬)와 같다 — 오늘 일정 본문·요약 위젯이 같은 쿼리 키를 쓴다', () => {
    expect(todayRange()).toEqual({ from: '2026-09-30T15:00:00.000Z', to: '2026-10-01T15:00:00.000Z' })
  })

  it('todayRange(dayKey) 는 그 기기 날짜 하루 — 지금 시각과 상관없이 키의 날짜로, 키가 오늘이면 인자 없는 범위와 같다(WP-2574)', () => {
    expect(todayRange('2026-10-01')).toEqual(todayRange())
    expect(todayRange('2026-09-30')).toEqual({ from: '2026-09-29T15:00:00.000Z', to: '2026-09-30T15:00:00.000Z' })
  })

  it('range=week 면 오늘부터 7일(종료 exclusive)', () => {
    expect(resolveCalendarRange({ range: 'week' }).to).toBe('2026-10-07T15:00:00.000Z')
  })

  it('date-only from/to 는 종료일을 포함하도록 +1일, 역전 범위는 from 기준 하루', () => {
    expect(resolveCalendarRange({ from: '2026-10-03', to: '2026-10-04' })).toEqual({
      from: '2026-10-02T15:00:00.000Z',
      to: '2026-10-04T15:00:00.000Z',
    })
    expect(resolveCalendarRange({ from: '2026-10-05', to: '2026-10-01' }).to).toBe('2026-10-05T15:00:00.000Z')
  })

  it('같은 날 date-only from=to 도 빈 범위가 아니라 그날 하루(ISO datetime)로 정규화한다(#460 — date-only 그대로 보내면 400)', () => {
    expect(resolveCalendarRange({ from: '2026-06-22', to: '2026-06-22' })).toEqual({
      from: '2026-06-21T15:00:00.000Z',
      to: '2026-06-22T15:00:00.000Z',
    })
  })
})

// 홈 「오늘」 표면 필터 — M365 종일(UTC 자정 저장)이 어제 일정으로 새지 않는지 고정한다(WP-2198).
describe('onTodayEvents', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-30T03:00:00Z')) // KST 11/30 12:00
  })
  afterEach(() => vi.useRealTimers())

  const ev = (id: number, allDay: boolean, startsAt: string, endsAt: string) =>
    ({ id, title: 't' + id, allDay, startsAt, endsAt }) as CalendarEvent
  const ids = (list: CalendarEvent[]) => list.map((e) => e.id)

  it('M365 종일 어제는 빼고 오늘은 남긴다', () => {
    const list = [
      ev(1, true, '2026-11-29T00:00:00Z', '2026-11-30T00:00:00Z'),
      ev(2, true, '2026-11-30T00:00:00Z', '2026-12-01T00:00:00Z'),
    ]
    expect(ids(onTodayEvents(list, '2026-11-30'))).toEqual([2])
  })

  it('로컬 종일 어제는 빼고 오늘은 남긴다', () => {
    const list = [
      ev(1, true, '2026-11-28T15:00:00Z', '2026-11-29T15:00:00Z'),
      ev(2, true, '2026-11-29T15:00:00Z', '2026-11-30T15:00:00Z'),
    ]
    expect(ids(onTodayEvents(list, '2026-11-30'))).toEqual([2])
  })

  it('시작 시각이 없는 시각 일정(미정)은 서버가 준 그대로 남긴다', () => {
    const list = [ev(1, false, null as unknown as string, null as unknown as string), ev(2, false, 'invalid', 'invalid')]
    expect(ids(onTodayEvents(list, '2026-11-30'))).toEqual([1, 2])
  })

  it('종료가 null·잘못된 시각 일정과 시작이 null 인 종일 일정도 서버가 준 그대로 남긴다', () => {
    const list = [
      ev(1, false, '2026-11-30T05:00:00Z', null as unknown as string),
      ev(2, false, '2026-11-30T05:00:00Z', 'invalid'),
      ev(3, true, null as unknown as string, '2026-12-01T00:00:00Z'),
      ev(4, true, 'invalid', 'invalid'),
    ]
    expect(ids(onTodayEvents(list, '2026-11-30'))).toEqual([1, 2, 3, 4])
  })

  it('시각 일정은 겹침으로 판정한다(끝이 오늘 00:00 인 어제 일정은 뺀다)', () => {
    const list = [
      ev(1, false, '2026-11-30T05:00:00Z', '2026-11-30T06:00:00Z'),
      ev(2, false, '2026-11-29T14:00:00Z', '2026-11-29T15:00:00Z'),
    ]
    expect(ids(onTodayEvents(list, '2026-11-30'))).toEqual([1])
  })
})

// 조회 범위 날짜 겹침 — 범위 밖 종일 일정이 새지 않는지 고정한다(WP-2200).
describe('eventsInRange', () => {
  const ev = (id: number, allDay: boolean, startsAt: string, endsAt: string) =>
    ({ id, title: 't' + id, allDay, startsAt, endsAt }) as CalendarEvent
  const ids = (list: CalendarEvent[]) => list.map((e) => e.id)
  const run = (list: CalendarEvent[], params: Record<string, unknown>) => {
    const { from, to } = resolveCalendarRange(params)
    return ids(eventsInRange(list, from, to))
  }
  const today = { from: '2026-11-30' }
  const week = { from: '2026-11-30', range: 'week' }

  it('오늘 범위: 어제 M365 종일은 빼고 오늘 종일·오늘 시각 일정은 남긴다', () => {
    const list = [
      ev(1, true, '2026-11-29T00:00:00Z', '2026-11-30T00:00:00Z'),
      ev(2, true, '2026-11-30T00:00:00Z', '2026-12-01T00:00:00Z'),
      ev(3, false, '2026-11-30T05:00:00Z', '2026-11-30T06:00:00Z'),
    ]
    expect(run(list, today)).toEqual([2, 3])
  })

  it('주 범위: 범위 앞뒤 종일은 빼고 마지막 날·걸친 종일은 남긴다', () => {
    const list = [
      ev(1, true, '2026-11-29T00:00:00Z', '2026-11-30T00:00:00Z'),
      ev(2, true, '2026-12-06T00:00:00Z', '2026-12-07T00:00:00Z'),
      ev(3, true, '2026-12-07T00:00:00Z', '2026-12-08T00:00:00Z'),
      ev(4, true, '2026-11-28T00:00:00Z', '2026-12-01T00:00:00Z'),
    ]
    expect(run(list, week)).toEqual([2, 4])
  })

  it('로컬 자정 종일: 오늘은 남기고 어제는 뺀다', () => {
    const list = [
      ev(1, true, '2026-11-29T15:00:00Z', '2026-11-30T15:00:00Z'),
      ev(2, true, '2026-11-28T15:00:00Z', '2026-11-29T15:00:00Z'),
    ]
    expect(run(list, today)).toEqual([1])
  })

  it('자정에 걸친 시각 일정은 남기고 어제 안에 끝나는 것은 뺀다', () => {
    const list = [
      ev(1, false, '2026-11-29T14:00:00Z', '2026-11-29T16:00:00Z'),
      ev(2, false, '2026-11-29T13:00:00Z', '2026-11-29T14:00:00Z'),
    ]
    expect(run(list, today)).toEqual([1])
  })

  it('시작·종료가 null 이거나 잘못된 일정은 남긴다', () => {
    const list = [
      ev(1, false, null as unknown as string, '2026-11-30T05:00:00Z'),
      ev(2, true, '2026-11-30T00:00:00Z', 'bad'),
    ]
    expect(run(list, today)).toEqual([1, 2])
  })

  it('길이 0 인 자정 일정·끝이 시작보다 앞선 시각 일정은 시작한 날로 본다', () => {
    const list = [
      ev(1, false, '2026-11-29T15:00:00Z', '2026-11-29T15:00:00Z'),
      ev(2, false, '2026-11-30T05:00:00Z', '2026-11-30T04:00:00Z'),
      ev(3, false, '2026-11-28T15:00:00Z', '2026-11-28T15:00:00Z'),
    ]
    expect(run(list, today)).toEqual([1, 2])
  })

  it('입력 순서를 유지한다', () => {
    const list = [
      ev(3, false, '2026-11-30T07:00:00Z', '2026-11-30T08:00:00Z'),
      ev(1, false, '2026-11-30T05:00:00Z', '2026-11-30T06:00:00Z'),
      ev(2, true, '2026-11-30T00:00:00Z', '2026-12-01T00:00:00Z'),
    ]
    expect(run(list, today)).toEqual([3, 1, 2])
  })
})
