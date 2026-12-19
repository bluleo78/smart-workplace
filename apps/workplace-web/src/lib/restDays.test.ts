import { describe, expect, it } from 'vitest'

import { EMPTY_HOLIDAYS, holidayName, holidaysByDate, restDayTextClass, restDayTone } from './restDays'

const map = holidaysByDate([
  { date: '2026-12-25', name: '성탄절', kind: 'PUBLIC' },
  { date: '2026-10-03', name: '개천절', kind: 'PUBLIC' },
  { date: '2026-05-05', name: '어린이날', kind: 'PUBLIC' },
  { date: '2026-05-05', name: '부처님오신날', kind: 'PUBLIC' },
])

describe('restDayTone', () => {
  it('공휴일(금)은 holiday·빨강', () => {
    const t = restDayTone(new Date(2026, 11, 25), map)
    expect(t).toBe('holiday')
    expect(restDayTextClass(t)).toBe('text-destructive-text')
  })
  it('토요일은 saturday·파랑', () => {
    const t = restDayTone(new Date(2026, 11, 26), map)
    expect(t).toBe('saturday')
    expect(restDayTextClass(t)).toBe('text-info-text')
  })
  it('일요일은 sunday·빨강', () => {
    const t = restDayTone(new Date(2026, 11, 27), map)
    expect(t).toBe('sunday')
    expect(restDayTextClass(t)).toBe('text-destructive-text')
  })
  it('평일은 null·빈 클래스', () => {
    const t = restDayTone(new Date(2026, 11, 24), map)
    expect(t).toBeNull()
    expect(restDayTextClass(t)).toBe('')
  })
  it('공휴일인 토요일은 holiday(빨강)', () => {
    expect(new Date(2026, 9, 3).getDay()).toBe(6)
    expect(restDayTone(new Date(2026, 9, 3), map)).toBe('holiday')
  })
  it('빈 맵이면 토·일 색은 그대로', () => {
    expect(restDayTone(new Date(2026, 11, 26), EMPTY_HOLIDAYS)).toBe('saturday')
    expect(restDayTone(new Date(2026, 11, 25), EMPTY_HOLIDAYS)).toBeNull()
  })
})

describe('holidayName', () => {
  it('같은 날 둘이면 「·」로 잇는다', () => {
    expect(holidayName(new Date(2026, 4, 5), map)).toBe('어린이날·부처님오신날')
  })
  it('공휴일이 아니면 null', () => {
    expect(holidayName(new Date(2026, 11, 24), map)).toBeNull()
  })
})
