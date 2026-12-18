// layoutAllDayBars·barLanesOnDay 순수 함수 테스트(WP-3024) — 종일 줄 여러 날 일정 막대 배치.
import { describe, expect, it } from 'vitest'

import { calendarEvent } from '../../../../e2e/factories/calendar.factory'
import { ALL_DAY_MAX_BAR_LANES, allDayBarShapeClass, barCoversDay, barLanesOnDay, clipEventToDays, clipToDays, layoutAllDayBars, previewLayoutFor } from './allDayBars'

// 2026-06-07(일) ~ 06-13(토) 7일
const days = Array.from({ length: 7 }, (_, i) => new Date(2026, 5, 7 + i))

const pad = (n: number) => String(n).padStart(2, '0')
/** 종일 일정 — 시작일·종료일(양끝 포함)을 +09:00 자정 경계(end 배타)로 만든다. */
function allDay(id: number, from: string, to: string, extra: object = {}) {
  const [fm, fd] = from.split('-').map(Number)
  const [tm, td] = to.split('-').map(Number)
  // 배타 끝 = 끝 날짜 다음 날 자정 — 월말이면 다음 달 1일이 되도록 Date 로 계산한다.
  const end = new Date(2026, tm - 1, td + 1)
  return calendarEvent({
    id,
    allDay: true,
    startsAt: `2026-${pad(fm)}-${pad(fd)}T00:00:00+09:00`,
    endsAt: `2026-${pad(end.getMonth() + 1)}-${pad(end.getDate())}T00:00:00+09:00`,
    ...extra,
  })
}

describe('layoutAllDayBars', () => {
  it('한 주 안 3일 일정은 start 2·span 3·lane 0·이어짐 없음', () => {
    const { bars, overflow } = layoutAllDayBars([allDay(1, '06-09', '06-11')], days)
    expect(overflow).toEqual([])
    expect(bars).toHaveLength(1)
    expect(bars[0]).toMatchObject({ start: 2, span: 3, lane: 0, continuesBefore: false, continuesAfter: false })
  })

  it('하루짜리 종일·시간 일정은 막대가 아니다', () => {
    const timed = calendarEvent({ id: 3, allDay: false, startsAt: '2026-06-09T10:00:00+09:00', endsAt: '2026-06-10T10:00:00+09:00' })
    const { bars, overflow } = layoutAllDayBars([allDay(2, '06-09', '06-09'), timed], days)
    expect(bars).toEqual([])
    expect(overflow).toEqual([])
  })

  it('앞 주에서 시작해 화요일에 끝나면 start 0·span 3·continuesBefore', () => {
    const { bars } = layoutAllDayBars([allDay(1, '06-04', '06-09')], days)
    expect(bars[0]).toMatchObject({ start: 0, span: 3, continuesBefore: true, continuesAfter: false })
  })

  it('보이는 범위 양쪽을 넘으면 start 0·span 7·양쪽 이어짐', () => {
    const { bars } = layoutAllDayBars([allDay(1, '06-01', '06-20')], days)
    expect(bars[0]).toMatchObject({ start: 0, span: 7, continuesBefore: true, continuesAfter: true })
  })

  it('다음 주로 이어지면 continuesAfter', () => {
    const { bars } = layoutAllDayBars([allDay(1, '06-12', '06-16')], days)
    expect(bars[0]).toMatchObject({ start: 5, span: 2, continuesBefore: false, continuesAfter: true })
  })

  it('보이는 범위와 겹치지 않는 일정은 버린다', () => {
    const { bars, overflow } = layoutAllDayBars([allDay(1, '06-20', '06-22')], days)
    expect(bars).toEqual([])
    expect(overflow).toEqual([])
  })

  it('겹치는 3개는 앞 2개가 lane 0·1, 셋째는 overflow', () => {
    const { bars, overflow } = layoutAllDayBars(
      [allDay(1, '06-08', '06-10'), allDay(2, '06-09', '06-11'), allDay(3, '06-09', '06-12')],
      days,
    )
    expect(bars.map((b) => [b.event.id, b.lane])).toEqual([
      [1, 0],
      [3, 1],
    ])
    expect(overflow.map((e) => e.id)).toEqual([2])
    expect(ALL_DAY_MAX_BAR_LANES).toBe(2)
  })

  it('겹치지 않는 2개는 둘 다 lane 0', () => {
    const { bars } = layoutAllDayBars([allDay(1, '06-07', '06-08'), allDay(2, '06-10', '06-11')], days)
    expect(bars.map((b) => b.lane)).toEqual([0, 0])
  })

  it('먼저 시작한 것이, 시작이 같으면 긴 것이 낮은 줄', () => {
    const { bars, overflow } = layoutAllDayBars(
      [allDay(1, '06-09', '06-10'), allDay(2, '06-09', '06-12'), allDay(3, '06-08', '06-09')],
      days,
    )
    const laneOf = (id: number) => bars.find((b) => b.event.id === id)?.lane
    expect(laneOf(3)).toBe(0)
    expect(laneOf(2)).toBe(1)
    expect(overflow.map((e) => e.id)).toEqual([1])
    const same = layoutAllDayBars([allDay(1, '06-09', '06-10'), allDay(2, '06-09', '06-12')], days)
    expect(same.bars.find((b) => b.event.id === 2)?.lane).toBe(0)
    expect(same.bars.find((b) => b.event.id === 1)?.lane).toBe(1)
  })

  it('maxLanes 인자로 줄 상한을 바꾼다', () => {
    const { bars, overflow } = layoutAllDayBars([allDay(1, '06-08', '06-10'), allDay(2, '06-08', '06-10')], days, 1)
    expect(bars).toHaveLength(1)
    expect(overflow).toHaveLength(1)
  })

  it('반복 회차 2개(같은 id, 다른 occurrenceDate)는 각각 막대', () => {
    const a = allDay(7, '06-07', '06-08', { occurrenceDate: '2026-06-07T00:00:00+09:00' })
    const b = allDay(7, '06-11', '06-12', { occurrenceDate: '2026-06-11T00:00:00+09:00' })
    const { bars } = layoutAllDayBars([a, b], days)
    expect(bars.map((x) => x.event.occurrenceDate)).toEqual([a.occurrenceDate, b.occurrenceDate])
  })

  it('일 보기(days 1개)에서 여러 날 일정은 span 1·이어짐 표시', () => {
    const { bars } = layoutAllDayBars([allDay(1, '06-08', '06-11')], [new Date(2026, 5, 9)])
    expect(bars[0]).toMatchObject({ start: 0, span: 1, continuesBefore: true, continuesAfter: true })
  })

  it('보이는 마지막 날이 월말이고 그날 끝나는 일정은 뒤로 이어지지 않는다(끝 키가 실제 날짜가 아니어도)', () => {
    // 2026-10-25(일) ~ 10-31(토) 주 — 10-29 ~ 10-31 일정(배타 끝 11-01)
    const octWeek = Array.from({ length: 7 }, (_, i) => new Date(2026, 9, 25 + i))
    const e = calendarEvent({ id: 9, allDay: true, startsAt: '2026-10-29T00:00:00+09:00', endsAt: '2026-11-01T00:00:00+09:00' })
    const { bars } = layoutAllDayBars([e], octWeek)
    expect(bars[0]).toMatchObject({ start: 4, span: 3, continuesBefore: false, continuesAfter: false })
    // 다음 달로 하루 더 이어지면(배타 끝 11-02) 뒤로 이어진다.
    const longer = calendarEvent({ id: 10, allDay: true, startsAt: '2026-10-29T00:00:00+09:00', endsAt: '2026-11-02T00:00:00+09:00' })
    expect(layoutAllDayBars([longer], octWeek).bars[0]).toMatchObject({ continuesAfter: true })
  })
})

describe('allDay 테스트 도우미', () => {
  it('월말(10-31) 끝을 11-01 배타 끝으로 만든다', () => {
    expect(allDay(1, '10-29', '10-31').endsAt).toBe('2026-11-01T00:00:00+09:00')
  })
})

describe('barLanesOnDay', () => {
  it('lane 1 막대만 덮는 날은 [1], 둘 다 덮으면 [0,1], 없으면 []', () => {
    const { bars } = layoutAllDayBars([allDay(1, '06-07', '06-09'), allDay(2, '06-08', '06-13')], days)
    expect(barLanesOnDay(bars, 4)).toEqual([1])
    expect(barLanesOnDay(bars, 1)).toEqual([0, 1])
    expect(barLanesOnDay(bars, 0)).toEqual([0])
    expect(barLanesOnDay([], 3)).toEqual([])
  })
})

describe('previewLayoutFor', () => {
  const laneOf = (layout: ReturnType<typeof previewLayoutFor>, id: number) => layout!.bars.find((x) => x.event.id === id)!.lane

  it('A(월~화) lane0·B(월~화) lane1 에서 B 를 수~토로 끌면 사본 줄은 0 — 원래 줄 1 이 아니라 놓은 뒤 배치와 같다', () => {
    const a = allDay(1, '06-08', '06-09')
    const b = allDay(2, '06-08', '06-09')
    expect(layoutAllDayBars([a, b], days).bars.find((x) => x.event.id === 2)!.lane).toBe(1)
    const moved = { ...b, startsAt: '2026-06-10T00:00:00+09:00', endsAt: '2026-06-14T00:00:00+09:00' }
    const layout = previewLayoutFor([a, b], days, moved)
    expect(layout!.bars.find((x) => x.event.id === 2)).toMatchObject({ start: 3, span: 4, lane: 0 })
    expect(laneOf(layout, 1)).toBe(0)
  })

  it('옮긴 사본이 다른 막대와 겹치면 먼저 시작하는 쪽이 윗줄이고 다른 막대가 아래로 비켜난다', () => {
    const a = allDay(1, '06-07', '06-10')
    const b = allDay(2, '06-09', '06-12')
    // a 를 b 와 겹치게 늦춰도 b 가 먼저 시작하면 b 가 0, a 사본이 1
    const moved = { ...a, startsAt: '2026-06-10T00:00:00+09:00', endsAt: '2026-06-13T00:00:00+09:00' }
    const layout = previewLayoutFor([a, b], days, moved)
    expect(laneOf(layout, 2)).toBe(0)
    expect(laneOf(layout, 1)).toBe(1)
  })

  it('사본이 줄 넘침이면 null', () => {
    const a = allDay(1, '06-07', '06-09')
    const b = allDay(2, '06-07', '06-09')
    expect(previewLayoutFor([a, b], days, b, 1)).toBeNull()
  })
})

describe('allDayBarShapeClass', () => {
  it('이어지는 쪽은 각진 모서리·여백 없음, 아닌 쪽은 둥근 모서리·작은 여백', () => {
    expect(allDayBarShapeClass({ continuesBefore: true, continuesAfter: false })).toContain('rounded-l-none')
    expect(allDayBarShapeClass({ continuesBefore: true, continuesAfter: false })).toContain('mr-0.5 rounded-r')
    expect(allDayBarShapeClass({ continuesBefore: false, continuesAfter: true })).toContain('ml-0.5 rounded-l')
    expect(allDayBarShapeClass({ continuesBefore: false, continuesAfter: true })).toContain('rounded-r-none')
  })
})

describe('clipToDays', () => {
  const keys = [10, 11, 12, 13]
  it('안쪽 범위는 이어짐 없이, 양쪽을 넘으면 양쪽 이어짐', () => {
    expect(clipToDays(11, 12, keys)).toEqual({ start: 1, span: 2, continuesBefore: false, continuesAfter: false })
    expect(clipToDays(5, 20, keys)).toEqual({ start: 0, span: 4, continuesBefore: true, continuesAfter: true })
  })
  it('겹치지 않으면 null', () => {
    expect(clipToDays(20, 22, keys)).toBeNull()
  })
})

describe('clipEventToDays', () => {
  it('여러 날 종일은 자르고, 하루짜리·시간 일정은 null', () => {
    expect(clipEventToDays(allDay(1, '06-09', '06-11'), days)).toEqual({ start: 2, span: 3, continuesBefore: false, continuesAfter: false })
    expect(clipEventToDays(allDay(2, '06-09', '06-09'), days)).toBeNull()
    expect(clipEventToDays(calendarEvent({ id: 3, allDay: false, startsAt: '2026-06-09T10:00:00+09:00', endsAt: '2026-06-10T10:00:00+09:00' }), days)).toBeNull()
  })
})

describe('barCoversDay', () => {
  it('start..start+span-1 만 덮는다', () => {
    expect(barCoversDay({ start: 2, span: 3 }, 1)).toBe(false)
    expect(barCoversDay({ start: 2, span: 3 }, 2)).toBe(true)
    expect(barCoversDay({ start: 2, span: 3 }, 4)).toBe(true)
    expect(barCoversDay({ start: 2, span: 3 }, 5)).toBe(false)
  })
})
