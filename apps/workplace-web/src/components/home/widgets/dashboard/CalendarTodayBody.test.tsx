// 홈 오늘 일정이 캘린더 화면의 표시 설정을 따르는지 본다(WP-2199) — 오늘 일정 본문의 건수·행·빈 상태와 다음 일정 훅.
// 일정·내 캘린더 목록은 MSW 로, 표시 설정은 saveLayers 로 localStorage 에 심어 네트워크·저장소 계층에서 판정한다.
// 시각 의존을 없애려고 일정은 모두 종일로 둔다(오늘 일정 정렬·다음 일정 선택이 시계에 흔들리지 않는다).
import { screen } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { beforeEach, expect, test } from 'vitest'

import { useNextCalendarEvent } from '@/components/home/widgets/mobile/summaries/summarize'
import { saveLayers } from '@/lib/calendar'
import { renderScreen } from '@/test/renderScreen'

import { calendar, calendarEvent } from '../../../../../e2e/factories/calendar.factory'
import CalendarTodayBody from './CalendarTodayBody'

const OWNER = { userId: 1, tenantId: 1 }
const EVENTS = [
  calendarEvent({ id: 1, calendarId: 1, title: '보이는 일정', allDay: true }),
  calendarEvent({ id: 2, calendarId: 2, title: '끈 캘린더 일정', allDay: true }),
]
const CALENDARS = [calendar({ id: 1 }), calendar({ id: 2, isDefault: false })]

const handlers = [
  http.get('/api/v1/calendar/events', () => HttpResponse.json(EVENTS)),
  http.get('/api/v1/calendars', () => HttpResponse.json(CALENDARS)),
]

beforeEach(() => localStorage.clear())

/** useNextCalendarEvent 결과의 다음 일정 제목을 그리는 프로브. */
function NextProbe() {
  const { next, query } = useNextCalendarEvent()
  if (query.isLoading) return <p>loading</p>
  return <p data-testid="next">{next?.title ?? 'none'}</p>
}

test('끈 캘린더의 일정은 행에서 빠지고 건수는 거른 개수다', async () => {
  saveLayers(OWNER, { hiddenCalendarIds: [2], issueDues: true, invited: true })
  renderScreen(<CalendarTodayBody />, { handlers })
  expect(await screen.findByText('오늘 1건')).toBeInTheDocument()
  expect(screen.getByText('보이는 일정')).toBeInTheDocument()
  expect(screen.queryByText('끈 캘린더 일정')).not.toBeInTheDocument()
})

test('전부 숨기면 빈 상태가 보인다', async () => {
  saveLayers(OWNER, { hiddenCalendarIds: [1, 2], issueDues: true, invited: true })
  renderScreen(<CalendarTodayBody />, { handlers })
  expect(await screen.findByTestId('dash-calendar-empty')).toBeInTheDocument()
})

test('다음 일정에는 끈 캘린더의 일정이 뽑히지 않는다', async () => {
  saveLayers(OWNER, { hiddenCalendarIds: [1], issueDues: true, invited: true })
  renderScreen(<NextProbe />, { handlers })
  // 1번 캘린더를 껐으므로 종일 일정 중 2번만 남는다 — 안 거르면 첫 종일 일정인 1번이 뽑힌다.
  expect(await screen.findByTestId('next')).toHaveTextContent('끈 캘린더 일정')
})
