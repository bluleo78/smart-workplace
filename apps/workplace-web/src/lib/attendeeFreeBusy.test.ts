import { addDays } from 'date-fns'
import { describe, expect, it } from 'vitest'

import {
  canStartAt,
  dayCells,
  freeBusyTargets,
  freeBusyWindowEnd,
  overlapKind,
  type PersonBusy,
  suggestStarts,
  summarizeAvailability,
} from './attendeeFreeBusy'

// 로컬 시각 Date 를 짧게 만든다(월 1-12). 2026-12-21 은 월요일.
const at = (y: number, mo: number, da: number, h: number, mi = 0) => new Date(y, mo - 1, da, h, mi)
const iso = (dt: Date) => dt.toISOString()
const slot = (s: Date, e: Date, kind: 'BUSY' | 'TENTATIVE' = 'BUSY') => ({ start: iso(s), end: iso(e), kind })

const person = (userId: number, name: string, busy: PersonBusy['busy'] = []): PersonBusy => ({ userId, name, busy })

describe('freeBusyTargets', () => {
  it('나·AGENT·EXTERNAL·userId 없음은 제외하고 같은 userId 는 하나만 남긴다', () => {
    const r = freeBusyTargets({
      selected: [],
      meId: 1,
      attendees: [
        { userId: 1, name: '나', kind: 'HUMAN' },
        { userId: 2, name: '이서연', kind: 'HUMAN' },
        { userId: 2, name: '이서연(중복)', kind: 'HUMAN' },
        { userId: 3, name: '봇', kind: 'AGENT' },
        { userId: 4, name: '외부', kind: 'EXTERNAL' },
        { userId: null, name: '미가입', kind: 'HUMAN' },
        { userId: 5, name: '박민', kind: 'HUMAN' },
      ],
    })
    expect(r).toEqual([
      { userId: 2, name: '이서연' },
      { userId: 5, name: '박민' },
    ])
  })

  it('생성 모드 SelectedMember 는 사람으로 보되 나는 제외한다', () => {
    const r = freeBusyTargets({
      selected: [
        { id: 1, name: '나' },
        { id: 7, name: '최하' },
      ],
      meId: 1,
    })
    expect(r).toEqual([{ userId: 7, name: '최하' }])
  })
})

describe('freeBusyTargets 제외 규칙', () => {
  it('freeBusyTargets 는 AI 로 고른 사람과 거절한 참석자를 뺀다', () => {
    const r = freeBusyTargets({
      selected: [
        { id: 7, name: '최하' },
        { id: 8, name: '봇', kind: 'AGENT' },
        { id: 9, name: '사람', kind: 'HUMAN' },
      ],
      meId: 1,
      attendees: [
        { userId: 2, name: '이서연', kind: 'HUMAN', rsvpStatus: 'DECLINED' },
        { userId: 5, name: '박민', kind: 'HUMAN', rsvpStatus: 'ACCEPTED' },
      ],
    })
    expect(r).toEqual([
      { userId: 7, name: '최하' },
      { userId: 9, name: '사람' },
      { userId: 5, name: '박민' },
    ])
  })
})

describe('overlapKind', () => {
  it('BUSY 가 TENTATIVE 보다 강하고 겹침 없으면 null', () => {
    const busy = [slot(at(2026, 12, 21, 10), at(2026, 12, 21, 11), 'TENTATIVE'), slot(at(2026, 12, 21, 10, 30), at(2026, 12, 21, 11, 30))]
    expect(overlapKind(busy, at(2026, 12, 21, 10), at(2026, 12, 21, 12))).toBe('BUSY')
    expect(overlapKind(busy, at(2026, 12, 21, 10), at(2026, 12, 21, 10, 30))).toBe('TENTATIVE')
    expect(overlapKind(busy, at(2026, 12, 21, 12), at(2026, 12, 21, 13))).toBeNull()
  })
})

describe('canStartAt', () => {
  const now = at(2026, 12, 21, 8)
  const people = [person(1, '가', [slot(at(2026, 12, 21, 10), at(2026, 12, 21, 11)), slot(at(2026, 12, 21, 14), at(2026, 12, 21, 15), 'TENTATIVE')])]
  it('길이 전체가 비면 true, 끝에 닿기만 해도 true', () => {
    expect(canStartAt(people, at(2026, 12, 21, 9), 60, now)).toBe(true)
    expect(canStartAt(people, at(2026, 12, 21, 11), 60, now)).toBe(true)
  })
  it('길이가 바쁨·미정과 겹치면 false', () => {
    expect(canStartAt(people, at(2026, 12, 21, 9, 30), 60, now)).toBe(false)
    expect(canStartAt(people, at(2026, 12, 21, 13, 30), 60, now)).toBe(false)
  })
  it('지금 이전이면 false, 지금 정각은 true', () => {
    expect(canStartAt(people, at(2026, 12, 21, 9), 60, at(2026, 12, 21, 9, 1))).toBe(false)
    expect(canStartAt(people, at(2026, 12, 21, 9), 60, at(2026, 12, 21, 9))).toBe(true)
  })
  it('끝이 18시를 넘으면 false, 정확히 18시는 true', () => {
    expect(canStartAt(people, at(2026, 12, 21, 17), 90, now)).toBe(false)
    expect(canStartAt(people, at(2026, 12, 21, 17), 60, now)).toBe(true)
  })
  it('길이가 0 이하면 false', () => {
    expect(canStartAt(people, at(2026, 12, 21, 9), 0, now)).toBe(false)
  })
})

describe('summarizeAvailability', () => {
  const s = at(2026, 12, 21, 11)
  const e = at(2026, 12, 21, 12)
  const lee = (kind: 'BUSY' | 'TENTATIVE' = 'BUSY') => person(1, '이서연', [slot(at(2026, 12, 21, 11), at(2026, 12, 21, 12), kind)])

  it('바쁨이 없으면 모두 가능', () => {
    expect(summarizeAvailability([person(1, '이서연'), person(2, '박민')], s, e)).toBe('모두 가능')
  })

  it('한 명이 BUSY 면 이름과 가능 인원', () => {
    expect(summarizeAvailability([lee(), person(2, '박민'), person(3, '최하')], s, e)).toBe('이서연 바쁨 · 2/3명 가능')
  })

  it('둘이 BUSY 면 외 n명', () => {
    const park = person(2, '박민', [slot(at(2026, 12, 21, 11), at(2026, 12, 21, 12))])
    expect(summarizeAvailability([lee(), park, person(3, '최하')], s, e)).toBe('이서연 외 1명 바쁨 · 1/3명 가능')
  })

  it('TENTATIVE 만 있으면 미정', () => {
    const park = person(2, '박민', [slot(at(2026, 12, 21, 11), at(2026, 12, 21, 12), 'TENTATIVE')])
    expect(summarizeAvailability([person(1, '이서연'), park, person(3, '최하')], s, e)).toBe('박민 미정 · 2/3명 가능')
  })

  it('BUSY 가 있으면 미정 사람은 이름에 쓰지 않는다', () => {
    const park = person(2, '박민', [slot(at(2026, 12, 21, 11), at(2026, 12, 21, 12), 'TENTATIVE')])
    expect(summarizeAvailability([park, lee()], s, e)).toBe('이서연 바쁨 · 0/2명 가능')
  })

  it('구간 끝에 닿기만 하는 바쁨은 겹침이 아니다', () => {
    const p = person(1, '이서연', [slot(at(2026, 12, 21, 10), at(2026, 12, 21, 11))])
    expect(summarizeAvailability([p], s, e)).toBe('모두 가능')
  })

  it('자정을 넘는 선택 구간의 다음날 바쁨도 겹침으로 본다', () => {
    const p = person(1, '이서연', [slot(at(2026, 12, 22, 0, 30), at(2026, 12, 22, 0, 45))])
    expect(summarizeAvailability([p], at(2026, 12, 21, 23), at(2026, 12, 22, 1))).toBe('이서연 바쁨 · 0/1명 가능')
  })
})

describe('dayCells', () => {
  it('9–18 시 18칸이고 10–11 시 BUSY 면 2·3 번 칸이 바쁨', () => {
    const p = person(1, '이서연', [slot(at(2026, 12, 21, 10), at(2026, 12, 21, 11))])
    const cells = dayCells([p, person(2, '박민')], at(2026, 12, 21, 15))
    expect(cells).toHaveLength(18)
    expect(cells[0].start).toEqual(at(2026, 12, 21, 9))
    expect(cells[17].start).toEqual(at(2026, 12, 21, 17, 30))
    expect(cells[17].end).toEqual(at(2026, 12, 21, 18))
    expect(cells[2].perPerson).toEqual(['BUSY', null])
    expect(cells[3].perPerson).toEqual(['BUSY', null])
    expect(cells[2].allFree).toBe(false)
    expect(cells[1].allFree).toBe(true)
    expect(cells[4].allFree).toBe(true)
  })
})

describe('self 바쁨(나)', () => {
  it('dayCells 는 나만 바쁜 칸의 allFree 가 거짓이고 perPerson 은 남만', () => {
    const me = [slot(at(2026, 12, 21, 10), at(2026, 12, 21, 10, 30))]
    const cells = dayCells([person(2, '박민')], at(2026, 12, 21, 15), me)
    expect(cells[2].perPerson).toEqual([null])
    expect(cells[2].allFree).toBe(false)
    expect(cells[1].allFree).toBe(true)
  })

  it('canStartAt 은 내 바쁨과 겹치면 거짓', () => {
    const me = [slot(at(2026, 12, 21, 9), at(2026, 12, 21, 10))]
    const now = at(2026, 12, 21, 8)
    expect(canStartAt([], at(2026, 12, 21, 9, 30), 60, now, me)).toBe(false)
    expect(canStartAt([], at(2026, 12, 21, 10), 60, now, me)).toBe(true)
  })

  it('suggestStarts 는 내 바쁨과 겹치는 시작을 건너뛴다', () => {
    const me = [slot(at(2026, 12, 21, 9), at(2026, 12, 21, 10))]
    const r = suggestStarts([], { restDays: new Set<string>(), durationMinutes: 60, day: at(2026, 12, 21, 9), now: at(2026, 12, 21, 8), currentStart: at(2026, 12, 21, 12), self: me })
    expect(r[0]).toEqual(at(2026, 12, 21, 10))
  })
})

describe('suggestStarts', () => {
  const base = { restDays: new Set<string>(), durationMinutes: 60 }

  it('월요일 바쁨 없음이면 현재 시작을 빼고 이른 순 4개', () => {
    const r = suggestStarts([person(1, 'a')], { ...base, day: at(2026, 12, 21, 9), now: at(2026, 12, 21, 8), currentStart: at(2026, 12, 21, 9) })
    expect(r).toEqual([at(2026, 12, 21, 9, 30), at(2026, 12, 21, 10), at(2026, 12, 21, 10, 30), at(2026, 12, 21, 11)])
  })

  it('주말과 휴일은 건너뛰고 다음 월요일로 넘어간다', () => {
    const busyAll = person(1, 'a', [slot(at(2026, 12, 25, 0), at(2026, 12, 25, 23))])
    const r = suggestStarts([busyAll], { ...base, day: at(2026, 12, 25, 9), now: at(2026, 12, 24, 8), currentStart: at(2026, 12, 25, 9) })
    expect(r[0]).toEqual(at(2026, 12, 28, 9))
    // 금요일은 종일 바쁨이라 토·일(주말)과 휴일 월요일(28일)을 건너뛰어 화요일(29일)에 도착해야 한다
    const rest = suggestStarts([busyAll], { ...base, restDays: new Set(['2026-12-28']), day: at(2026, 12, 25, 9), now: at(2026, 12, 24, 8), currentStart: at(2026, 12, 24, 9) })
    expect(rest).toEqual([at(2026, 12, 29, 9), at(2026, 12, 29, 9, 30), at(2026, 12, 29, 10), at(2026, 12, 29, 10, 30)])
  })

  it('지금이 17:00 이면 그날은 17:00 시작만 가능', () => {
    const r = suggestStarts([], { ...base, day: at(2026, 12, 21, 9), now: at(2026, 12, 21, 17), currentStart: at(2026, 12, 21, 9) })
    expect(r.filter((x) => x.getDate() === 21)).toEqual([at(2026, 12, 21, 17)])
  })

  it('길이가 9시간을 넘으면 추천이 없다', () => {
    expect(suggestStarts([], { ...base, durationMinutes: 600, day: at(2026, 12, 21, 9), now: at(2026, 12, 21, 8), currentStart: at(2026, 12, 21, 9) })).toEqual([])
  })

  it('달력 5일 범위 밖은 나오지 않는다', () => {
    // 월요일 하루만 빼고 모두 휴일 -> 월요일 칸만, 4개 한도 전에 끝난다
    const rest = new Set(['2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25'])
    const r = suggestStarts([person(1, 'a', [slot(at(2026, 12, 21, 9, 30), at(2026, 12, 21, 18))])], { ...base, restDays: rest, day: at(2026, 12, 21, 9), now: at(2026, 12, 21, 8), currentStart: at(2026, 12, 21, 12) })
    expect(r).toEqual([])
  })

  it('수요일 기준 5일(수~일) 창은 다음 월요일을 포함하지 않는다', () => {
    // 수·목·금 종일 바쁨, 토·일은 주말 -> 창 안에 가능한 날이 없고 28일(월)은 창 밖이라 나오면 안 된다
    const busy = person(1, 'a', [slot(at(2026, 12, 23, 0), at(2026, 12, 25, 23))])
    const r = suggestStarts([busy], { ...base, day: at(2026, 12, 23, 9), now: at(2026, 12, 23, 8), currentStart: at(2026, 12, 23, 9) })
    expect(r).toEqual([])
  })

  it('15분 일정은 9:15 부터 바쁜 사람이 있어도 9:00(15분)을 추천한다', () => {
    const busy = person(1, 'a', [slot(at(2026, 12, 21, 9, 15), at(2026, 12, 21, 10))])
    const r = suggestStarts([busy], { ...base, durationMinutes: 15, day: at(2026, 12, 21, 9), now: at(2026, 12, 21, 8), currentStart: at(2026, 12, 21, 12) })
    expect(r.map((s) => s.getTime())).toContain(at(2026, 12, 21, 9).getTime())
  })
})

describe('freeBusyWindowEnd', () => {
  // 테스트 시간대는 Asia/Seoul 고정(서머타임 없음)이라, 상한은 시간대와 무관한 ms 차로 확인한다
  const DAY_MS = 86_400_000
  const from = new Date(2026, 9, 20)

  it('끝이 없으면 달력 5일 뒤(addDays)를 낸다', () => {
    expect(freeBusyWindowEnd(from, undefined, 5, 31)).toEqual(addDays(from, 5))
  })

  it('끝이 최소 창보다 늦지 않은 10일 뒤면 끝을 그대로 쓴다', () => {
    const end = addDays(from, 10)
    expect(freeBusyWindowEnd(from, end, 5, 31)).toEqual(end)
  })

  it('끝이 31일을 넘으면 from 에서 정확히 31×86_400_000ms 에서 자른다', () => {
    const end = addDays(from, 40)
    const to = freeBusyWindowEnd(from, end, 5, 31)
    expect(to.getTime() - from.getTime()).toBe(31 * DAY_MS)
  })

  it('끝이 잘못된 날짜면 최소 창(달력 5일)을 쓴다', () => {
    expect(freeBusyWindowEnd(from, new Date(Number.NaN), 5, 31)).toEqual(addDays(from, 5))
  })
})
