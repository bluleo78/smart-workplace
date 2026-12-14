// @vitest-environment jsdom
// 캘린더 사이드바(WP-2799) — CalendarPage 가 다시 그려져도 사이드바(미니 달력 포함)는 다시 그려지지 않아야 한다.
// (a)(b) 새 일정 창 열기·입력은 WP-2544 로 페이지 재렌더가 없어진 흐름(회귀 가드)이고,
// (c) 기존 일정 칩 열기가 페이지가 두 번 다시 그려지는 진짜 흐름이다(디자인 doc: 열기마다 2회 렌더 ≈180회 — 미니 달력 DayPicker 비용).
import { screen } from '@testing-library/react'
import { afterEach, describe, expect, test, vi } from 'vitest'

import { fixClock, renderCalendar } from '@/test/kits/calendar/calendarPageKit'

import { calendarEvent } from '../../../e2e/factories/calendar.factory'

fixClock()

// 미니 달력 DayPicker 렌더 횟수 — 데스크톱 사이드바 안의 Calendar 만 그리므로 사이드바 렌더의 대리 지표다.
// 사이드바 모듈 자체를 모킹하면 컴포넌트 안의 React.memo 경계가 가려져 카운트가 페이지 렌더 수가 되어,
// props 안정화가 됐는지 판별하지 못한다(내부 DayPicker 를 세면 사이드바가 그려질 때만 늘어난다).
const miniRenders = vi.hoisted(() => ({ count: 0 }))
vi.mock('@/components/ui/calendar', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/ui/calendar')>()
  return {
    ...actual,
    Calendar: (props: Parameters<typeof actual.Calendar>[0]) => {
      miniRenders.count++
      return actual.Calendar(props)
    },
  }
})

afterEach(() => {
  miniRenders.count = 0
})

describe('캘린더 사이드바 — 페이지 재렌더에 미니 달력이 다시 그려지지 않는다', () => {
  test('「새 일정」 창 열기와 글자 입력에도 미니 달력이 다시 그려지지 않는다(회귀 가드)', async () => {
    const { user } = await renderCalendar({ events: [calendarEvent({ id: 1, title: '팀 회의' })] })
    await screen.findByTestId('calendar-event-1')
    const base = miniRenders.count
    // 모킹이 실제로 설치됐는지 — 카운터가 0 이면 단언이 헛으로 통과한다
    expect(base).toBeGreaterThan(0)

    // (a) 새 일정 창 열기
    await user.click(screen.getByTestId('calendar-new-event'))
    await screen.findByTestId('calendar-event-dialog')
    expect(miniRenders.count - base).toBe(0)

    // (b) 창에 글자 입력
    await user.click(screen.getByTestId('calendar-form-title'))
    await user.paste('점심 약속')
    expect(screen.getByTestId('calendar-form-title')).toHaveValue('점심 약속')
    expect(miniRenders.count - base).toBe(0)
  })

  test('기존 일정 칩을 열어 페이지가 다시 그려져도 미니 달력은 다시 그려지지 않는다', async () => {
    const { user } = await renderCalendar({ events: [calendarEvent({ id: 1, title: '팀 회의' })] })
    await screen.findByTestId('calendar-event-1')
    const base = miniRenders.count
    expect(base).toBeGreaterThan(0)

    // (c) 기존 일정 칩 열기 — 주소 전이 + editing 설정으로 페이지가 두 번 다시 그려진다(사이드바 prop 은 그대로여야 한다)
    await user.click((await screen.findAllByTestId('calendar-event-1'))[0])
    await screen.findByTestId('calendar-event-dialog')
    expect(miniRenders.count - base).toBe(0)
  })
})
