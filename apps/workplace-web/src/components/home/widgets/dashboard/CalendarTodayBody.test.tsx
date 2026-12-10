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
// WP-2198: 홈 오늘 표면은 일정을 날짜로 다시 거르므로 종일 일정은 실제 오늘(로컬 자정~다음 날 자정)로 둔다.
const dayStart = new Date()
dayStart.setHours(0, 0, 0, 0)
const dayEnd = new Date(dayStart)
dayEnd.setDate(dayEnd.getDate() + 1)
const today = { allDay: true, startsAt: dayStart.toISOString(), endsAt: dayEnd.toISOString() }
const EVENTS = [
  calendarEvent({ id: 1, calendarId: 1, title: '보이는 일정', ...today }),
  calendarEvent({ id: 2, calendarId: 2, title: '끈 캘린더 일정', ...today }),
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

test('위젯 추가 미리보기(previewData)는 고정 날짜 일정도 거르지 않고 그대로 보인다', async () => {
  // WP-2198: 미리보기 픽스처는 오늘이 아닌 고정 날짜(2026-07-03)라 오늘로 거르면 빈 상태가 된다 — 서버 결과만 거른다.
  const preview = [
    calendarEvent({ id: 9, calendarId: 1, title: '미리보기 일정', allDay: false, startsAt: '2026-07-03T01:00:00Z', endsAt: '2026-07-03T02:00:00Z' }),
  ]
  renderScreen(<CalendarTodayBody previewData={preview} />, { handlers })
  expect(await screen.findByText('미리보기 일정')).toBeInTheDocument()
  expect(screen.getByText('오늘 1건')).toBeInTheDocument()
})

// 오늘 기준 offset 일 뒤의 UTC 자정 — M365 동기화 종일 일정의 저장 표현(WP-2198).
const midnightUtc = (offset: number) => {
  const n = new Date()
  return new Date(Date.UTC(n.getFullYear(), n.getMonth(), n.getDate() + offset)).toISOString()
}
const yesterdayAllDay = (id: number, title: string) =>
  calendarEvent({ id, calendarId: 1, title, allDay: true, startsAt: midnightUtc(-1), endsAt: midnightUtc(0) })

test('어제 M365 종일 일정은 빼고 오늘 일정만 「오늘 1건」으로 보인다', async () => {
  const events = [yesterdayAllDay(7, '어제 종일'), calendarEvent({ id: 8, calendarId: 1, title: '오늘 회의', ...today })]
  renderScreen(<CalendarTodayBody />, {
    handlers: [http.get('/api/v1/calendar/events', () => HttpResponse.json(events)), handlers[1]],
  })
  expect(await screen.findByText('오늘 1건')).toBeInTheDocument()
  expect(screen.queryByRole('link', { name: '일정 열기: 어제 종일' })).not.toBeInTheDocument()
  expect(screen.getByRole('link', { name: '일정 열기: 오늘 회의' })).toBeInTheDocument()
})

test('어제 종일 일정만 있으면 빈 상태를 보인다', async () => {
  renderScreen(<CalendarTodayBody />, {
    handlers: [http.get('/api/v1/calendar/events', () => HttpResponse.json([yesterdayAllDay(7, '어제 종일')])), handlers[1]],
  })
  expect(await screen.findByTestId('dash-calendar-empty')).toBeInTheDocument()
})

test('일정 열기 링크가 그 일정 상세(/calendar?eventId=)로 간다 (WP-2682)', async () => {
  const at = (h: number) => {
    const d = new Date(dayStart)
    d.setHours(h)
    return d.toISOString()
  }
  // 반복 일정은 회차가 id 를 공유한다 — 두 회차 행은 같은 일정(id 7)의 각자 그 회차(occurrence)를 연다.
  const events = [
    calendarEvent({ id: 1, calendarId: 1, title: '보이는 일정', ...today }),
    calendarEvent({ id: 7, calendarId: 1, title: '주간 점검', allDay: false, startsAt: at(9), endsAt: at(10), masterEventId: 7, occurrenceDate: at(9) }),
    calendarEvent({ id: 7, calendarId: 1, title: '주간 점검', allDay: false, startsAt: at(14), endsAt: at(15), masterEventId: 7, occurrenceDate: at(14) }),
  ]
  renderScreen(<CalendarTodayBody />, {
    handlers: [http.get('/api/v1/calendar/events', () => HttpResponse.json(events)), handlers[1]],
  })
  expect(await screen.findByRole('link', { name: '일정 열기: 보이는 일정' })).toHaveAttribute('href', '/calendar?eventId=1')
  const links = screen.getAllByRole('link', { name: '일정 열기: 주간 점검' })
  expect(links).toHaveLength(2)
  const hrefs = links.map((l) => l.getAttribute('href'))
  expect(hrefs).toEqual(
    [at(9), at(14)].map((o) => `/calendar?eventId=7&occurrence=${encodeURIComponent(o)}`),
  )
  expect(new Set(hrefs).size).toBe(2)
})
