import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { Calendar } from '@/components/ui/calendar'

// 공용 달력의 날짜 단추 이름 — labels.labelDayButton 은 타입으로 막고 넘겨도 오늘·선택됨이 사라지지 않으며,
// 공휴일 이름은 dayHoliday 로 받아 「날짜 공휴일, 오늘, 선택됨」 순서로 붙는다(WP-3075 리뷰).
describe('Calendar 날짜 단추 이름', () => {
  const today = new Date(2026, 11, 25)

  it('dayHoliday 를 주면 공휴일 이름이 날짜 뒤, 오늘·선택됨 앞에 붙는다', () => {
    render(
      <Calendar
        mode="single"
        selected={today}
        today={today}
        defaultMonth={today}
        dayHoliday={(d) => (d.getDate() === 25 ? '성탄절' : null)}
      />,
    )
    expect(screen.getByRole('button', { name: '2026년 12월 25일 금요일 성탄절, 오늘, 선택됨' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '2026년 12월 24일 목요일' })).toBeInTheDocument()
  })

  it('labels.labelDayButton 은 타입 오류이고, 넘겨도 오늘·선택됨을 잃지 않는다', () => {
    render(
      <Calendar
        mode="single"
        selected={today}
        today={today}
        defaultMonth={today}
        // @ts-expect-error labelDayButton 은 Calendar 가 늘 정하므로 labels 타입이 받지 않는다(WP-3075 리뷰 2차).
        labels={{ labelDayButton: () => '덮어쓴 이름' }}
      />,
    )
    expect(screen.getByRole('button', { name: '2026년 12월 25일 금요일, 오늘, 선택됨' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '덮어쓴 이름' })).not.toBeInTheDocument()
  })
})
