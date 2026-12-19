import { describe, expect, it } from 'vitest'

import { dayButtonLabel } from './calendarDayButtonLabel'
import { calendarDayLabel } from './calendarGridNav'

// 날짜 단추 접근 이름 — 「날짜, 오늘, 선택됨」 순서로 붙는다(WP-3075).
describe('dayButtonLabel', () => {
  const day = new Date(2026, 11, 25)
  it.each([
    [{}, '2026년 12월 25일 금요일'],
    [{ today: true }, '2026년 12월 25일 금요일, 오늘'],
    [{ selected: true }, '2026년 12월 25일 금요일, 선택됨'],
    [{ today: true, selected: true }, '2026년 12월 25일 금요일, 오늘, 선택됨'],
  ])('modifiers %j → %s', (modifiers, expected) => {
    expect(dayButtonLabel(day, modifiers)).toBe(expected)
  })

  // 공휴일 이름은 날짜 바로 뒤, 오늘·선택됨 앞 — 월 보기 calendarDayLabel 과 같은 순서(WP-3033·3075).
  it.each([
    [{ today: true }, '2026년 12월 25일 금요일 성탄절, 오늘'],
    [{ selected: true }, '2026년 12월 25일 금요일 성탄절, 선택됨'],
    [{ today: true, selected: true }, '2026년 12월 25일 금요일 성탄절, 오늘, 선택됨'],
    [{}, '2026년 12월 25일 금요일 성탄절'],
  ])('공휴일 — modifiers %j → %s', (modifiers, expected) => {
    expect(dayButtonLabel(day, modifiers, '성탄절')).toBe(expected)
  })

  // 월 보기 날짜 칸 이름(calendarDayLabel)과 형식·순서가 어긋나지 않게 묶는다 — 두 화면의 화면 읽기 이름이 같아야 한다.
  it.each([
    [false, null],
    [true, null],
    [false, '성탄절'],
    [true, '성탄절'],
  ])('선택되지 않은 날은 월 보기 이름과 같다 — 오늘 %s, 공휴일 %s', (today, holiday) => {
    expect(dayButtonLabel(day, { today }, holiday)).toBe(calendarDayLabel(day, today, holiday))
  })

  it('공휴일 이름이 없거나 null 이면 날짜 뒤에 아무것도 붙지 않는다', () => {
    expect(dayButtonLabel(day, { today: true }, null)).toBe('2026년 12월 25일 금요일, 오늘')
    expect(dayButtonLabel(day, { today: true }, '')).toBe('2026년 12월 25일 금요일, 오늘')
  })
})
