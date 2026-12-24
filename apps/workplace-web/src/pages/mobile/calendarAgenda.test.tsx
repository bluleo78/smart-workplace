// 모바일 캘린더 일정 목록(WP-136) — 페이지 테스트(WP-981).
// 초대받은 일정 표기·상세 보기, 이슈 마감 행과 이동, 진행 중(여러 날) 일정 묶음·순서, 월 보기에서 옮긴 달로 목록 시작,
// 이슈 마감 조회 실패의 다시 시도 줄은 요청 범위·문구·조건부 렌더라 e2e/pages/mobile/calendar-agenda.spec.ts 에서 옮겼다.
// ☰ 시트 항목이 여는 다이얼로그(시트 닫힘·초점·화면 잠금 해제)·행 탭 → ?eventId 다이얼로그·뒤로 가기 닫힘·지금 선과 자정 재조회·
// 빈 90일 자동 멈춤(WP-2432)도 여기서 지킨다.
// 스크롤 위치로 이어 불러오기·헤더 월 따라가기·스와이프·기하는 그 E2E 가 지킨다.
// 앱 셸을 보지 않으므로 캘린더 모듈 레이아웃과 화면만 renderScreen 으로 띄운다(WP-1002).
// 오늘 = 2026-10-13(화) 08:40 KST 고정(vitest 는 TZ=Asia/Seoul). 일정 API 는 요청 범위(from/to)와 겹치는 일정만 돌려준다.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { Route, Routes } from 'react-router-dom'
import { afterAll, beforeAll, expect, onTestFinished, test, vi } from 'vitest'

import { CalendarModuleLayout } from '@/components/calendar/CalendarModuleLayout'
import { calendarKeys } from '@/hooks/queries/calendarKeys'
import { LIST_PAUSED_LABEL, NEXT_PAGE_PAUSED_LABEL } from '@/hooks/useNextPageRequest'
import { controlIntersection } from '@/test/kits/layout'
import { renderMobileScreen } from '@/test/kits/mobile/mobileScreen'
import { gate } from '@/test/loadErrorRetry'
import { controlOnline, pausedAnnounced, reachEnd } from '@/test/offline'
import { mockViewport } from '@/test/viewport'
import type { CalendarEvent } from '@/types/calendar'
import type { IssueResponse } from '@/types/issue'

import { calendar, calendarEvent } from '../../../e2e/factories/calendar.factory'
import { createIssue, createIssueSearchResponse } from '../../../e2e/factories/issue.factory'
import { CalendarPage } from '../calendar/CalendarPage'

mockViewport()

const NOW = new Date('2026-10-12T23:40:00Z') // 2026-10-13 08:40 KST
// 시계만 고정한다(타이머는 실제) — MSW·RTL 대기는 그대로 돈다.
beforeAll(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
})
afterAll(() => vi.useRealTimers())

const TEAM = 2
const kst = (date: string, hm: string) => new Date(`${date}T${hm}:00+09:00`).toISOString()

function baseEvents(): CalendarEvent[] {
  const ev = (id: number, title: string, date: string, start: string, end: string, over: Partial<CalendarEvent> = {}) =>
    calendarEvent({ id, title, startsAt: kst(date, start), endsAt: kst(date, end), ...over })
  const team = { calendarId: TEAM, calendarName: '팀 일정', effectiveColor: 'green' }
  return [
    ev(1, '아침 스탠드업', '2026-10-13', '07:00', '07:30', team),
    ev(2, '주간 스프린트 회의', '2026-10-13', '09:30', '10:30', team),
    ev(3, '고객사 데모 리허설', '2026-10-13', '14:00', '15:30', { location: '3층 회의실' }),
    calendarEvent({ id: 4, title: '모바일 에픽 마감 주간', allDay: true, startsAt: '2026-10-14T00:00:00Z', endsAt: '2026-10-15T00:00:00Z', ...team }),
    ev(5, '모바일 캘린더 시안 리뷰', '2026-10-15', '11:00', '12:00'),
    ev(301, '12월 초 점검', '2026-12-05', '10:00', '11:00'),
  ]
}

const DUE_ISSUE = createIssue({ id: 7, projectKey: 'WP', number: 136, title: 'WP-136 모바일 캘린더 일정 목록', status: 'IN_PROGRESS', dueDate: '2026-10-14' })

/** 캘린더·일정·이슈 마감 응답. requests 에 일정 목록 요청 범위를 모은다. failDues() 가 참이면 마감 조회는 500. */
function stubCalendar(opts: { events?: CalendarEvent[]; issues?: IssueResponse[]; failDues?: () => boolean } = {}) {
  const events = opts.events ?? baseEvents()
  const issues = opts.issues ?? [DUE_ISSUE]
  const requests: { from: string; to: string }[] = []
  const handlers = [
    http.get('/api/v1/calendars', () =>
      HttpResponse.json([calendar({ id: 1, name: 'Works 캘린더' }), calendar({ id: TEAM, name: '팀 일정', color: 'green', isDefault: false, position: 1 })]),
    ),
    http.get('/api/v1/calendar/events/:id', ({ params }) => HttpResponse.json(events.find((e) => e.id === Number(params.id)))),
    http.get('/api/v1/calendar/events', ({ request }) => {
      const q = new URL(request.url).searchParams
      const from = q.get('from') ?? ''
      const to = q.get('to') ?? ''
      requests.push({ from, to })
      return HttpResponse.json(events.filter((e) => e.startsAt < to && e.endsAt > from))
    }),
    http.get('/api/v1/me/issues', ({ request }) => {
      const q = new URL(request.url).searchParams
      if (opts.failDues?.()) return HttpResponse.json({ message: 'boom' }, { status: 500 })
      const dueFrom = q.get('dueFrom') ?? ''
      const dueTo = q.get('dueTo') ?? ''
      return HttpResponse.json(createIssueSearchResponse(issues.filter((i) => i.dueDate && i.dueDate >= dueFrom && i.dueDate <= dueTo)))
    }),
  ]
  return { requests, handlers }
}

/** /calendar 를 모듈 레이아웃과 함께 띄운다 — 다른 주소로 이동하면 빈 화면(이동은 location() 으로 본다). */
function openCalendar(handlers: ReturnType<typeof stubCalendar>['handlers']) {
  return renderMobileScreen(
    <Routes>
      <Route element={<CalendarModuleLayout />}>
        <Route path="/calendar" element={<CalendarPage />} />
      </Route>
      <Route path="*" element={null} />
    </Routes>,
    { path: '/calendar', handlers },
  )
}

const list = () => screen.getByTestId('calendar-view-agenda')
const firstDayKey = () => list().querySelector<HTMLElement>('[data-day-key]')?.dataset.dayKey

/** 끝 센티널이 보이면 곧바로 교차했다고 알리는 IntersectionObserver — 스크롤 없이 「화면에 닿는」 연쇄 불러오기를 일으킨다. */
function intersectSentinelsAtOnce() {
  const original = globalThis.IntersectionObserver
  globalThis.IntersectionObserver = class {
    readonly root = null
    readonly rootMargin = ''
    readonly thresholds = []
    private cb: IntersectionObserverCallback
    constructor(cb: IntersectionObserverCallback) {
      this.cb = cb
    }
    observe(el: Element) {
      queueMicrotask(() => this.cb([{ target: el, isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver))
    }
    unobserve() {}
    disconnect() {}
    takeRecords() {
      return []
    }
  } as unknown as typeof IntersectionObserver
  onTestFinished(() => {
    globalThis.IntersectionObserver = original
  })
}

test('초대받은 일정 — 목록은 「초대받은 일정」, 창은 입력칸 없는 상세 보기·캘린더 칩·반복 문장(WP-604·WP-708)', async () => {
  const invited = calendarEvent({
    id: 50, title: '주간 회의', startsAt: kst('2026-10-13', '11:00'), endsAt: kst('2026-10-13', '12:00'),
    calendarId: 99, calendarName: '기본', myRole: 'ATTENDEE', recurrenceRule: 'FREQ=WEEKLY;INTERVAL=1;COUNT=5',
  })
  const cal = stubCalendar({ events: [...baseEvents(), invited] })
  const { user } = openCalendar(cal.handlers)
  const row = await screen.findByTestId('calendar-event-50')
  // 주최자 캘린더 이름(「기본」)이 아니라 사이드바 범례와 같은 「초대받은 일정」.
  expect(row).toHaveTextContent('초대받은 일정')
  expect(row).not.toHaveTextContent('기본')
  await user.click(row)
  const dialog = await screen.findByTestId('calendar-event-dialog')
  expect(within(dialog).getByRole('heading', { name: '주간 회의' })).toBeInTheDocument()
  expect(within(dialog).getByTestId('event-detail-calendar')).toHaveTextContent('초대받은 일정')
  expect(within(dialog).getByTestId('event-detail-time')).toHaveTextContent('10월 13일 (화)')
  expect(within(dialog).getByTestId('event-detail-time')).toHaveTextContent('11:00 – 12:00')
  expect(within(dialog).getByTestId('event-detail-recurrence')).toHaveTextContent('매주 화요일 · 5회')
  // 입력칸이 없으니 열자마자 숫자 칸 포커스(휴대폰 숫자 키보드)가 생길 수 없다(WP-604).
  expect(dialog.querySelectorAll('input, textarea, select')).toHaveLength(0)
})

test('거절한 일정 — 목록 행이 흐린 글자 + 「거절」 배지 + 제목 취소선, 수락한 일정은 그대로 (WP-2149)', async () => {
  const at = { startsAt: kst('2026-10-13', '16:00'), endsAt: kst('2026-10-13', '17:00'), myRole: 'ATTENDEE' as const }
  const declined = calendarEvent({ id: 60, title: '거절한 외부 미팅', myRsvpStatus: 'DECLINED', ...at })
  const accepted = calendarEvent({ id: 61, title: '수락한 외부 미팅', myRsvpStatus: 'ACCEPTED', ...at })
  const cal = stubCalendar({ events: [...baseEvents(), declined, accepted] })
  openCalendar(cal.handlers)
  const row = await screen.findByTestId('calendar-event-60')
  const badge = within(row).getByTestId('calendar-event-declined-badge')
  const title = within(row).getByText('거절한 외부 미팅')
  expect(badge).toHaveTextContent('거절')
  expect(title).toHaveClass('line-through')
  expect(title.closest('.text-muted-foreground')).not.toBeNull()
  // 배지가 제목보다 앞(긴 제목이 줄바꿈돼도 배지가 먼저 읽힌다)
  expect(badge.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  const acceptedRow = screen.getByTestId('calendar-event-61')
  expect(within(acceptedRow).queryByTestId('calendar-event-declined-badge')).toBeNull()
  expect(acceptedRow.querySelector('.line-through')).toBeNull()
})

// WP-2928 — 표시 형식: busy(기본)가 아닌 일정 행에만 이름을 보인다.
test('표시 형식 — 미정 일정 행에는 「미정」이 보이고 기본(다른 용무 중) 행에는 없다 (WP-2928)', async () => {
  const at = { startsAt: kst('2026-10-13', '16:00'), endsAt: kst('2026-10-13', '17:00') }
  const tentative = calendarEvent({ id: 70, title: '가제 미팅', showAs: 'tentative', ...at })
  const busy = calendarEvent({ id: 71, title: '보통 미팅', showAs: 'busy', ...at })
  const cal = stubCalendar({ events: [...baseEvents(), tentative, busy] })
  openCalendar(cal.handlers)
  const row = await screen.findByTestId('calendar-event-70')
  expect(within(row).getByTestId('agenda-show-as')).toHaveTextContent('미정')
  expect(within(screen.getByTestId('calendar-event-71')).queryByTestId('agenda-show-as')).toBeNull()
})

test('이슈 마감 행 — ⚑ 마감·이슈 키, 그 날 묶음 건수에 들어가고, 누르면 이슈 상세로', async () => {
  const cal = stubCalendar()
  // 이슈 상세 화면은 띄우지 않는다 — 이동 주소만 본다.
  const { user, location } = openCalendar(cal.handlers)
  const row = await screen.findByTestId('calendar-issue-due-7')
  expect(row).toHaveTextContent('마감')
  expect(row).toHaveTextContent('WP-136 모바일 캘린더 일정 목록')
  expect(row).toHaveTextContent('이슈 마감 · WP-136')
  // 마감은 그 날(10/14) 묶음 안 — 종일 일정과 함께 2건.
  expect(screen.getByTestId('calendar-agenda-day-2026-10-14')).toHaveTextContent('2건')
  await user.click(row)
  await waitFor(() => expect(location()).toBe('/projects/WP/issues/136'))
})

test('진행 중 일정 — 어제 시작한 여러 날 일정이 오늘 묶음 맨 앞에 끝 날짜와 함께, 미니 달력으로 고른 날에도 보인다', async () => {
  const ongoing = [
    calendarEvent({ id: 400, title: '추계 학회', allDay: true, startsAt: '2026-10-11T00:00:00Z', endsAt: '2026-10-17T00:00:00Z' }),
    calendarEvent({ id: 401, title: '야간 배포 점검', startsAt: kst('2026-10-12', '22:00'), endsAt: kst('2026-10-13', '09:00') }),
    calendarEvent({ id: 402, title: '어제 밤 끝난 회의', startsAt: kst('2026-10-12', '22:00'), endsAt: kst('2026-10-13', '00:00') }),
    calendarEvent({ id: 403, title: '어제 종일', allDay: true, startsAt: '2026-10-12T00:00:00Z', endsAt: '2026-10-13T00:00:00Z' }),
  ]
  const cal = stubCalendar({ events: [...baseEvents(), ...ongoing] })
  const { user } = openCalendar(cal.handlers)
  const todayHead = await screen.findByTestId('calendar-agenda-day-2026-10-13')
  // 오늘 묶음 = 이어지는 일정 2건 + 오늘 일정 3건. 끝이 정확히 오늘 자정인 일정·어제 묶음은 없다.
  await waitFor(() => expect(todayHead).toHaveTextContent('5건'))
  expect(screen.queryByTestId('calendar-event-402')).not.toBeInTheDocument()
  expect(screen.queryByTestId('calendar-event-403')).not.toBeInTheDocument()
  expect(firstDayKey()).toBe('2026-10-13')
  const today = list().querySelector<HTMLElement>('[data-day-key="2026-10-13"]')!
  const order = [...today.querySelectorAll<HTMLElement>('[data-testid^="calendar-event-"]')].map((e) => e.dataset.testid)
  expect(order).toEqual(['calendar-event-401', 'calendar-event-400', 'calendar-event-1', 'calendar-event-2', 'calendar-event-3'])
  // 시간 칸 — 종일은 「종일 / ~10/16」(마지막 날), 시간 일정은 「시작 날짜 / ~끝 시각」.
  expect(screen.getByTestId('calendar-event-400')).toHaveTextContent(/종일\s*~10\/16/)
  expect(screen.getByTestId('calendar-event-401')).toHaveTextContent(/10\/12\s*~09:00/)
  // 지금 선은 끝난 07:00 다음, 09:30 앞 — 이어지는 일정이 선을 맨 위로 끌어올리지 않는다.
  expect((screen.getByTestId('calendar-agenda-now').nextElementSibling as HTMLElement).dataset.testid).toBe('calendar-event-2')

  // 미니 달력으로 학회 기간 중 날(10/16)을 고르면 그 날 묶음 맨 앞에 학회(이미 끝난 점검은 없다).
  await user.click(screen.getByTestId('calendar-title-toggle'))
  await user.click(within(await screen.findByTestId('calendar-mobile-mini')).getByRole('button', { name: '2026년 10월 16일 금요일' }))
  await waitFor(() => expect(firstDayKey()).toBe('2026-10-16'))
  const oct16 = list().querySelector<HTMLElement>('[data-day-key="2026-10-16"]')!
  expect(oct16.querySelector('[data-testid^="calendar-event-"]')).toHaveAttribute('data-testid', 'calendar-event-400')
  expect(within(oct16).getByTestId('calendar-event-400')).toHaveTextContent('~10/16')
  expect(screen.queryByTestId('calendar-event-401')).not.toBeInTheDocument()
  expect(screen.getAllByTestId('calendar-event-400')).toHaveLength(1)
})

// WP-3075 — 헤더 미니 달력 날짜 단추 이름에 오늘·선택됨이 붙는다(순서 「날짜, 오늘, 선택됨」 고정).
test('헤더 미니 달력 날짜 단추 이름에 오늘·선택됨이 붙는다 (WP-3075)', async () => {
  const cal = stubCalendar()
  const { user } = openCalendar(cal.handlers)
  await screen.findByTestId('calendar-agenda-day-2026-10-13')
  // 처음엔 오늘(10/13)이 곧 고른 날(anchor)이다.
  await user.click(screen.getByTestId('calendar-title-toggle'))
  const mini = await screen.findByTestId('calendar-mobile-mini')
  expect(within(mini).getByRole('button', { name: '2026년 10월 13일 화요일, 오늘, 선택됨' })).toBeInTheDocument()
  // 다른 날은 날짜만.
  await user.click(within(mini).getByRole('button', { name: '2026년 10월 16일 금요일' }))
  await waitFor(() => expect(screen.queryByTestId('calendar-mobile-mini')).not.toBeInTheDocument())
  // 다시 펼치면 고른 날은 「, 선택됨」, 오늘은 「, 오늘」만 남는다.
  await user.click(screen.getByTestId('calendar-title-toggle'))
  const reopened = await screen.findByTestId('calendar-mobile-mini')
  expect(within(reopened).getByRole('button', { name: '2026년 10월 16일 금요일, 선택됨' })).toBeInTheDocument()
  expect(within(reopened).getByRole('button', { name: '2026년 10월 13일 화요일, 오늘' })).toBeInTheDocument()
})

// WP-3075 리뷰 — 헤더 미니 달력도 공휴일 이름(WP-3033)과 오늘·선택됨을 한 이름에 함께 붙인다.
test('헤더 미니 달력 — 공휴일이면서 오늘·고른 날인 날짜 단추 이름에 공휴일·오늘·선택됨이 모두 붙는다 (WP-3075)', async () => {
  const cal = stubCalendar()
  const holidayHandler = http.get('/api/v1/calendar/holidays', () =>
    HttpResponse.json([
      { date: '2026-10-13', name: '테스트공휴일', kind: 'PUBLIC' },
      { date: '2026-10-16', name: '다른공휴일', kind: 'PUBLIC' },
    ]),
  )
  const { user } = openCalendar([holidayHandler, ...cal.handlers])
  await screen.findByTestId('calendar-agenda-day-2026-10-13')
  await user.click(screen.getByTestId('calendar-title-toggle'))
  const mini = await screen.findByTestId('calendar-mobile-mini')
  expect(await within(mini).findByRole('button', { name: '2026년 10월 13일 화요일 테스트공휴일, 오늘, 선택됨' })).toBeInTheDocument()
  await user.click(within(mini).getByRole('button', { name: '2026년 10월 16일 금요일 다른공휴일' }))
  await waitFor(() => expect(screen.queryByTestId('calendar-mobile-mini')).not.toBeInTheDocument())
  await user.click(screen.getByTestId('calendar-title-toggle'))
  const reopened = await screen.findByTestId('calendar-mobile-mini')
  expect(within(reopened).getByRole('button', { name: '2026년 10월 16일 금요일 다른공휴일, 선택됨' })).toBeInTheDocument()
  expect(within(reopened).getByRole('button', { name: '2026년 10월 13일 화요일 테스트공휴일, 오늘' })).toBeInTheDocument()
})

test('월 보기에서 다른 달로 넘긴 뒤 목록으로 바꾸면 그 달 1일부터, 이번 달이면 오늘부터 보인다', async () => {
  const cal = stubCalendar()
  const { user } = openCalendar(cal.handlers)
  await screen.findByTestId('calendar-agenda-day-2026-10-13')
  const select = () => screen.getByTestId('calendar-view-select')

  // 월 보기 › › → 12월. 목록으로 → 12/1 부터 조회해 12/5 일정이 첫 묶음(12/13 부터면 숨는다).
  fireEvent.change(select(), { target: { value: 'month' } })
  await user.click(await screen.findByTestId('calendar-next'))
  await user.click(screen.getByTestId('calendar-next'))
  await waitFor(() => expect(screen.getByTestId('calendar-title')).toHaveTextContent('2026년 12월'))
  fireEvent.change(select(), { target: { value: 'agenda' } })
  await waitFor(() => expect(cal.requests).toContainEqual({ from: '2026-11-30T15:00:00.000Z', to: '2026-12-30T15:00:00.000Z' }))
  expect(await screen.findByTestId('calendar-event-301')).toHaveTextContent('12월 초 점검')
  expect(firstDayKey()).toBe('2026-12-05')
  expect(screen.getByTestId('calendar-title')).toHaveTextContent('2026년 12월')

  // 다시 월 보기에서 이번 달(10월)로 돌아와 목록 → 10/1 이 아니라 오늘부터.
  fireEvent.change(select(), { target: { value: 'month' } })
  await user.click(await screen.findByTestId('calendar-prev'))
  await user.click(screen.getByTestId('calendar-prev'))
  await waitFor(() => expect(screen.getByTestId('calendar-title')).toHaveTextContent('2026년 10월'))
  fireEvent.change(select(), { target: { value: 'agenda' } })
  await waitFor(() => expect(firstDayKey()).toBe('2026-10-13'))
  expect(screen.getByTestId('calendar-agenda-day-2026-10-13')).toHaveTextContent('오늘 · 10월 13일 (화)')
})

test('이슈 마감 조회가 실패해도 일정은 보이고, 하단 다시 시도 줄로 마감까지 되살린다', async () => {
  let failDues = true
  const cal = stubCalendar({ failDues: () => failDues })
  const { user } = openCalendar(cal.handlers)
  const retry = await screen.findByRole('button', { name: '일부 일정을 불러오지 못했습니다 — 다시 시도' })
  // 일정 행은 그대로, 마감 행만 빠져 있다.
  expect(screen.getByTestId('calendar-event-2')).toBeInTheDocument()
  expect(screen.queryByTestId('calendar-issue-due-7')).not.toBeInTheDocument()
  failDues = false
  await user.click(retry)
  expect(await screen.findByTestId('calendar-issue-due-7')).toBeInTheDocument()
  await waitFor(() => expect(screen.queryByRole('button', { name: /다시 시도$/ })).not.toBeInTheDocument())
})

test('첫 화면(목록)에서도 도구 줄 ＋ 「새 일정」으로 새 일정 창을 연다(WP-1607)', async () => {
  const cal = stubCalendar()
  const { user } = openCalendar(cal.handlers)
  await screen.findByTestId('calendar-view-agenda')
  // ☰ 시트를 열지 않아도 도구 줄에 바로 보인다 — 시트 안 [새 일정]만으로는 찾기 어려웠다.
  await user.click(within(screen.getByTestId('calendar-mobile-toolbar')).getByRole('button', { name: '새 일정' }))
  const dialog = await screen.findByTestId('calendar-event-dialog')
  expect(within(dialog).getByRole('heading', { name: '새 일정' })).toBeInTheDocument()
})

// WP-948 — E2E(다시 들어오면 마지막 보기) 의 모바일 부분: 처음엔 목록, 고른 주 보기를 다시 열면 기억한다.
test('모바일은 처음엔 목록으로 열리고, 고른 주 보기를 다시 열면 기억한다 (WP-948)', async () => {
  const cal = stubCalendar()
  const first = openCalendar(cal.handlers)
  const select = (await screen.findByTestId('calendar-view-select')) as HTMLSelectElement
  expect(select.value).toBe('agenda')
  fireEvent.change(select, { target: { value: 'week' } })
  expect(await screen.findByTestId('calendar-view-week')).toBeInTheDocument()
  first.unmount()

  openCalendar(cal.handlers)
  expect(await screen.findByTestId('calendar-view-week')).toBeInTheDocument()
  expect((screen.getByTestId('calendar-view-select') as HTMLSelectElement).value).toBe('week')
})

test('보기 선택에 작업주가 월 다음에 있고, 고르면 월~금 날짜 머리 5개 · 다시 열면 작업주로 열린다 (WP-1815)', async () => {
  const cal = stubCalendar()
  const first = openCalendar(cal.handlers)
  const select = (await screen.findByTestId('calendar-view-select')) as HTMLSelectElement
  expect([...select.options].map((o) => o.value)).toEqual(['month', 'workweek', 'week', 'day', 'agenda'])
  fireEvent.change(select, { target: { value: 'workweek' } })
  const grid = await screen.findByTestId('calendar-view-workweek')
  expect(within(grid).getAllByTestId('calendar-day-header')).toHaveLength(5)
  first.unmount()

  openCalendar(cal.handlers)
  expect(await screen.findByTestId('calendar-view-workweek')).toBeInTheDocument()
  expect((screen.getByTestId('calendar-view-select') as HTMLSelectElement).value).toBe('workweek')
})

/** ☰ 시트를 연다 — 시트 요소를 돌려준다. */
async function openSheet(user: ReturnType<typeof openCalendar>['user']) {
  await user.click(await screen.findByTestId('mobile-sidebar-trigger'))
  return screen.findByTestId('mobile-sidebar-sheet')
}

// WP-578: 시트 안 버튼·메뉴 항목은 링크가 아니라 시트가 남아 다이얼로그를 닫은 뒤에도 화면을 덮었다.
// 시트 밖 다이얼로그를 여는 동작은 누르는 즉시(메뉴 항목은 메뉴가 닫힌 뒤) 시트를 닫아야 하고, 화면 잠금이 남지 않아야 한다.
// [새 일정]도 여기서 지킨다(E2E ⑥ 는 시트의 레이아웃·캘린더 토글을 보고, 시트 닫힘·초점·화면 잠금 풀림은 이 표가 본다).
test.each([
  { name: '새 일정', steps: ['calendar-new-event'], dialog: 'calendar-event-dialog' },
  { name: '캘린더 추가', steps: ['calendar-add'], dialog: 'calendar-edit-dialog' },
  { name: '⋯ 편집', steps: ['calendar-menu-1', 'calendar-edit-1'], dialog: 'calendar-edit-dialog' },
  { name: '⋯ 모든 일정 삭제', steps: ['calendar-menu-1', 'calendar-reset-1'], dialog: 'calendar-reset-confirm' },
])('☰ 시트 [$name] — 시트가 닫히고 다이얼로그만 남으며, 닫은 뒤 화면을 계속 쓸 수 있다', async ({ steps, dialog }) => {
  const cal = stubCalendar()
  const { user } = openCalendar(cal.handlers)
  const sheet = await openSheet(user)
  // ⋯ 메뉴 항목은 포털로 시트 밖에 그려지므로 첫 단계(시트 안 버튼)만 시트에서 찾는다.
  const [first, ...rest] = steps
  await user.click(within(sheet).getByTestId(first))
  for (const id of rest) await user.click(await screen.findByTestId(id))
  const dlg = await screen.findByTestId(dialog)
  await waitFor(() => expect(screen.queryByTestId('mobile-sidebar-sheet')).not.toBeInTheDocument())
  // 닫히는 시트의 초점 복귀(☰)가 다이얼로그의 초점을 빼앗지 않아야 한다.
  await waitFor(() => expect(dlg.contains(document.activeElement)).toBe(true))
  await user.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByTestId(dialog)).not.toBeInTheDocument())
  expect(screen.queryByTestId('mobile-sidebar-sheet')).not.toBeInTheDocument()
  await waitFor(() => expect(document.body.style.pointerEvents).not.toBe('none'))
  expect(await openSheet(user)).toBeInTheDocument()
})

test('행 탭 → 일정 다이얼로그(그 일정)가 ?eventId 로 열리고, 뒤로 가면 닫혀 목록 그대로', async () => {
  const cal = stubCalendar()
  const { user, location } = openCalendar(cal.handlers)
  await user.click(await screen.findByTestId('calendar-event-2'))
  const dialog = await screen.findByTestId('calendar-event-dialog')
  expect(location()).toBe('/calendar?eventId=2')
  await waitFor(() => expect(within(dialog).getByTestId('calendar-form-title')).toHaveValue('주간 스프린트 회의'))
  act(() => window.history.back())
  await waitFor(() => expect(screen.queryByTestId('calendar-event-dialog')).not.toBeInTheDocument())
  expect(location()).toBe('/calendar')
  expect(screen.getByTestId('calendar-event-2')).toBeInTheDocument()
})

test('열어 둔 채 시간이 흐르면 지금 선이 따라가고, 자정을 넘기면 목록이 새 오늘부터 다시 시작한다', async () => {
  // 1분 타이머(useMinuteNow)만 가짜로 — 날짜와 함께 타이머를 앞으로 돌린다. 렌더 전에 바꿔야 그 타이머가 가짜로 잡힌다.
  // setTimeout 은 실제로 둬 MSW·react-query 응답은 그대로 돈다.
  vi.useRealTimers()
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
  vi.setSystemTime(NOW)
  onTestFinished(() => {
    vi.useRealTimers()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
  })
  const cal = stubCalendar()
  openCalendar(cal.handlers)
  const nextAfterNow = () => (screen.getByTestId('calendar-agenda-now').nextElementSibling as HTMLElement | null)?.dataset.testid ?? null
  const row2 = await screen.findByTestId('calendar-event-2')
  // 끝난 일정은 행 투명도 대신 제목을 흐린 글자색(text-muted-foreground)으로 — jsdom 은 계산 색을 못 재서 클래스로 본다.
  const title = () => within(screen.getByTestId('calendar-event-2')).getByText('주간 스프린트 회의')
  // 08:40 — 지금 선은 09:30 회의 앞, 그 회의는 아직 흐리지 않다.
  expect(screen.getByTestId('calendar-agenda-day-2026-10-13')).toHaveTextContent('오늘 · 10월 13일 (화)')
  expect(nextAfterNow()).toBe('calendar-event-2')
  expect(title()).not.toHaveClass('text-muted-foreground')
  expect(within(screen.getByTestId('calendar-event-1')).getByText('아침 스탠드업')).toHaveClass('text-muted-foreground')

  // 10:41 로 — 09:30~10:30 회의가 끝나 선이 14:00 앞으로 옮겨 가고, 끝난 회의 제목은 흐린 글자색. 행 투명도는 그대로.
  await act(async () => {
    vi.advanceTimersByTime(121 * 60_000)
  })
  expect(nextAfterNow()).toBe('calendar-event-3')
  expect(title()).toHaveClass('text-muted-foreground')
  expect(row2.className).not.toMatch(/opacity/)

  // 다음 날 00:01 로 — 오늘부터 보던 목록은 새 오늘(10/14)부터 다시 조회해 그 날이 '오늘' 묶음이 된다.
  await act(async () => {
    vi.advanceTimersByTime(800 * 60_000)
  })
  await waitFor(() => expect(firstDayKey()).toBe('2026-10-14'))
  expect(cal.requests).toContainEqual({ from: '2026-10-13T15:00:00.000Z', to: '2026-11-12T15:00:00.000Z' })
  expect(screen.getByTestId('calendar-agenda-day-2026-10-14')).toHaveTextContent('오늘 · 10월 14일 (수)')
  expect(screen.queryByTestId('calendar-agenda-day-2026-10-13')).not.toBeInTheDocument()
})

test('일정이 없으면 90일(빈 청크 3개)에서 자동 불러오기를 멈추고 "다음 30일 더 보기" 로 한 청크씩', async () => {
  intersectSentinelsAtOnce()
  const cal = stubCalendar({ events: [], issues: [] })
  const { user } = openCalendar(cal.handlers)
  const more = await screen.findByRole('button', { name: '다음 30일 더 보기' })
  expect(screen.getByTestId('calendar-agenda-empty')).toHaveTextContent('앞으로 90일간 일정이 없습니다')
  // 첫 조회라 캐시가 없다 — 요청 기록이 곧 청크 수. 12청크까지 이어 부르지 않고 3개에서 멈춘다.
  const CHUNK1 = { from: '2026-10-12T15:00:00.000Z', to: '2026-11-11T15:00:00.000Z' }
  const CHUNK2 = { from: '2026-11-11T15:00:00.000Z', to: '2026-12-11T15:00:00.000Z' }
  const CHUNK3 = { from: '2026-12-11T15:00:00.000Z', to: '2027-01-10T15:00:00.000Z' }
  expect(cal.requests).toEqual([CHUNK1, CHUNK2, CHUNK3])

  await user.click(more)
  await waitFor(() => expect(screen.getByTestId('calendar-agenda-empty')).toHaveTextContent('앞으로 120일간 일정이 없습니다'))
  expect(screen.getByRole('button', { name: '다음 30일 더 보기' })).toBeInTheDocument()
  expect(cal.requests).toEqual([CHUNK1, CHUNK2, CHUNK3, { from: '2027-01-10T15:00:00.000Z', to: '2027-02-09T15:00:00.000Z' }])
})

// WP-3033 — 모바일 목록은 첫 30일이 아니라 불러온 청크 전체의 공휴일을 받아 머리에 빨강+이름을 보인다.
test('공휴일 — 첫 30일 밖(셋째 청크)의 공휴일 머리도 빨강+이름이고, 조회는 시작일부터 최대 청크 끝까지 1년 안이다', async () => {
  intersectSentinelsAtOnce()
  const christmas = calendarEvent({ id: 310, title: '연말 회식', startsAt: kst('2026-12-25', '18:00'), endsAt: kst('2026-12-25', '20:00') })
  const cal = stubCalendar({ events: [...baseEvents(), christmas] })
  const holidayRequests: { from: string; to: string }[] = []
  const holidayHandler = http.get('/api/v1/calendar/holidays', ({ request }) => {
    const q = new URL(request.url).searchParams
    const from = q.get('from') ?? ''
    const to = q.get('to') ?? ''
    holidayRequests.push({ from, to })
    // 서버처럼 요청 범위(포함) 안의 공휴일만 돌려준다.
    const all = [{ date: '2026-12-25', name: '성탄절', kind: 'PUBLIC' }]
    return HttpResponse.json(all.filter((h) => h.date >= from && h.date <= to))
  })
  openCalendar([holidayHandler, ...cal.handlers])
  const head = (await screen.findByTestId('calendar-agenda-day-2026-12-25')).firstElementChild
  await waitFor(() => expect(head).toHaveTextContent('성탄절'))
  expect(head).toHaveClass('text-destructive-text')
  // 시작일(오늘 10/13)부터 12청크(360일) 끝날까지 — 한 번에 받아 키가 청크마다 바뀌지 않고, 서버 1년 제한 안이다.
  expect(holidayRequests).toContainEqual({ from: '2026-10-13', to: '2027-10-07' })
})

// ── 끊긴 채 목록 끝에 닿을 때(WP-3401) — 받을 일정이 남았는데 못 받은 목록이 다 본 목록처럼 보이지 않는지 본다.
// 끊김은 onlineManager 로 만든다 — MSW 는 끊긴 동안에도 답하므로 「요청이 늘지 않음」이 곧 TanStack 이 요청을 멈췄다는 확인이다.
const { goOffline, goOnline } = controlOnline()

/** 목록 끝 푸터와 읽기 도구 안내(status)가 함께 끊김을 알리는지. */
async function expectPausedNotice() {
  await waitFor(() => expect(screen.getByTestId('calendar-agenda-more')).toHaveTextContent(NEXT_PAGE_PAUSED_LABEL))
  expect(pausedAnnounced()).toBe(true)
}

/** 시작일(10/13)부터 n번째(0부터) 30일 청크의 조회 시작 시각. */
const chunkFrom = (i: number) => new Date(Date.parse('2026-10-12T15:00:00.000Z') + i * 30 * 86_400_000).toISOString()

test('끊긴 채 목록 끝에 닿으면 알리고, 다시 연결되면 다음 30일을 이어 받는다(WP-3401)', async () => {
  const io = controlIntersection()
  const cal = stubCalendar()
  openCalendar(cal.handlers)
  await screen.findByTestId('calendar-issue-due-7')

  goOffline()
  await reachEnd(io, 'calendar-agenda-more')
  await expectPausedNotice()
  expect(cal.requests.map((r) => r.from)).toEqual([chunkFrom(0)])

  goOnline()
  await waitFor(() => expect(screen.queryByText(NEXT_PAGE_PAUSED_LABEL)).toBeNull())
  // 둘째 청크(11/12~12/12)의 12/5 일정까지 받는다 — 청크마다 요청은 한 번.
  expect(await screen.findByTestId('calendar-event-301')).toBeInTheDocument()
  expect(cal.requests.map((r) => r.from)).toEqual([chunkFrom(0), chunkFrom(1)])
})

test('끊긴 채 「다음 30일 더 보기」를 누르면 같은 단추가 끊김을 알리고, 다시 연결되면 이어 받는다(WP-3401)', async () => {
  intersectSentinelsAtOnce()
  const cal = stubCalendar({ events: [], issues: [] })
  const { user } = openCalendar(cal.handlers)
  const more = await screen.findByRole('button', { name: '다음 30일 더 보기' })
  // 단추 곁에 빈 status 영역이 먼저 붙어 있다 — 뒤에 채워져야 읽힌다. 센티널은 없다.
  const status = within(more.parentElement!).getByRole('status')
  expect(status).toBeEmptyDOMElement()
  expect(screen.queryByTestId('calendar-agenda-more')).toBeNull()

  goOffline()
  await user.click(more)
  await waitFor(() => expect(more).toHaveTextContent(NEXT_PAGE_PAUSED_LABEL))
  expect(more).toHaveAttribute('aria-disabled', 'true')
  expect(document.activeElement).toBe(more)
  expect(status).toHaveTextContent(NEXT_PAGE_PAUSED_LABEL)
  // 같은 안내를 푸터가 겹쳐 보이지 않는다.
  expect(screen.queryByTestId('calendar-agenda-more')).toBeNull()
  await user.click(more)
  expect(cal.requests).toHaveLength(3)

  goOnline()
  await waitFor(() => expect(screen.getByTestId('calendar-agenda-empty')).toHaveTextContent('앞으로 120일간 일정이 없습니다'))
  expect(screen.queryByText(NEXT_PAGE_PAUSED_LABEL)).toBeNull()
  expect(cal.requests.map((r) => r.from)).toEqual([0, 1, 2, 3].map(chunkFrom))
  expect(screen.getByRole('button', { name: '다음 30일 더 보기' })).toBe(more)
  expect(document.activeElement).toBe(more)
})

/** 넷째 청크(누른 뒤 받는 30일)의 응답만 붙잡아 respond 로 답한다 — 앞 세 청크는 비어 있다. */
function holdFourthChunk(respond: () => Response) {
  const { promise, release } = gate()
  const cal = stubCalendar({ events: [], issues: [] })
  const events = http.get('/api/v1/calendar/events', async ({ request }) => {
    if (new URL(request.url).searchParams.get('from') !== chunkFrom(3)) return HttpResponse.json([])
    await promise
    return respond()
  })
  return { handlers: [events, ...cal.handlers], release }
}

test('「다음 30일 더 보기」는 받는 동안 같은 단추로 남고, 일정이 오면 초점이 그 일정으로 간다(WP-3401)', async () => {
  intersectSentinelsAtOnce()
  const event = calendarEvent({ id: 900, title: '1월 정기 점검', startsAt: kst('2027-01-20', '10:00'), endsAt: kst('2027-01-20', '11:00') })
  const { handlers, release } = holdFourthChunk(() => HttpResponse.json([event]))
  const { user } = openCalendar(handlers)
  const more = await screen.findByRole('button', { name: '다음 30일 더 보기' })

  await user.click(more)
  await waitFor(() => expect(more).toHaveTextContent('불러오는 중…'))
  expect(more).toBeInTheDocument()
  expect(more).toHaveAttribute('aria-disabled', 'true')
  expect(document.activeElement).toBe(more)

  release()
  const row = await screen.findByTestId('calendar-event-900')
  await waitFor(() => expect(document.activeElement).toBe(row))
  expect(screen.queryByTestId('calendar-agenda-load-next')).toBeNull()
})

test('일정이 마감보다 먼저 와도 초점이 새 일정으로 간다(WP-3401)', async () => {
  intersectSentinelsAtOnce()
  const { promise, release } = gate()
  const event = calendarEvent({ id: 900, title: '1월 정기 점검', startsAt: kst('2027-01-20', '10:00'), endsAt: kst('2027-01-20', '11:00') })
  const cal = stubCalendar({ events: [event], issues: [] })
  // 넷째 청크의 마감만 늦게 온다.
  const dues = http.get('/api/v1/me/issues', async ({ request }) => {
    if ((new URL(request.url).searchParams.get('dueFrom') ?? '') >= '2027-01-10') await promise
    return HttpResponse.json(createIssueSearchResponse([]))
  })
  const { user } = openCalendar([dues, ...cal.handlers])
  const more = await screen.findByRole('button', { name: '다음 30일 더 보기' })
  await user.click(more)
  const row = await screen.findByTestId('calendar-event-900')
  // 마감을 기다리는 동안 단추와 초점은 그대로다.
  expect(document.activeElement).toBe(more)
  release()
  await waitFor(() => expect(document.activeElement).toBe(row))
})

test('마지막 30일까지 비어 단추가 사라지면 초점이 목록에 남는다(WP-3401)', async () => {
  intersectSentinelsAtOnce()
  const cal = stubCalendar({ events: [], issues: [] })
  const { user } = openCalendar(cal.handlers)
  await screen.findByRole('button', { name: '다음 30일 더 보기' })
  for (let n = 4; n <= 12; n++) {
    await user.click(screen.getByRole('button', { name: '다음 30일 더 보기' }))
    await waitFor(() => expect(screen.getByTestId('calendar-agenda-empty')).toHaveTextContent(`${n * 30}일간`))
  }
  await waitFor(() => expect(screen.queryByTestId('calendar-agenda-load-next')).toBeNull())
  await waitFor(() => expect(document.activeElement).toBe(list()))
})

test('「다음 30일 더 보기」가 실패하면 초점이 다시 시도로 간다(WP-3401)', async () => {
  intersectSentinelsAtOnce()
  const { handlers, release } = holdFourthChunk(() => new HttpResponse(null, { status: 500 }))
  const { user } = openCalendar(handlers)
  await user.click(await screen.findByRole('button', { name: '다음 30일 더 보기' }))
  release()
  const retry = await screen.findByRole('button', { name: '일부 일정을 불러오지 못했습니다 — 다시 시도' })
  await waitFor(() => expect(document.activeElement).toBe(retry))
})

test('첫 30일을 받기 전에 끊겨 멈추면 뼈대 대신 끊김을 알리고, 다시 연결되면 받는다(WP-3401)', async () => {
  controlIntersection()
  const cal = stubCalendar()
  goOffline()
  openCalendar(cal.handlers)
  expect(await screen.findByTestId('calendar-agenda-more')).toHaveTextContent(LIST_PAUSED_LABEL)
  expect(pausedAnnounced(LIST_PAUSED_LABEL)).toBe(true)
  expect(screen.queryByTestId('calendar-agenda-loading')).toBeNull()
  // 아직 모르는 것을 「일정이 없습니다」로 말하지 않는다.
  expect(screen.queryByTestId('calendar-agenda-empty')).toBeNull()
  expect(cal.requests).toHaveLength(0)

  goOnline()
  expect(await screen.findByTestId('calendar-event-2')).toBeInTheDocument()
  expect(screen.queryByText(LIST_PAUSED_LABEL)).toBeNull()
})

test('끊긴 채 일부 일정 다시 시도를 누르면 같은 버튼이 끊김을 알리고, 다시 연결되면 되살린다(WP-3401)', async () => {
  let failDues = true
  let dueCalls = 0
  const cal = stubCalendar({
    failDues: () => {
      dueCalls++
      return failDues
    },
  })
  const { user } = openCalendar(cal.handlers)
  const retry = await screen.findByRole('button', { name: '일부 일정을 불러오지 못했습니다 — 다시 시도' })
  failDues = false

  goOffline()
  await user.click(retry)
  await expectPausedNotice()
  expect(within(screen.getByTestId('calendar-agenda-more')).getByRole('button', { name: NEXT_PAGE_PAUSED_LABEL })).toBe(retry)
  expect(retry).toHaveAttribute('aria-disabled', 'true')
  expect(document.activeElement).toBe(retry)
  // 받은 일정은 스켈레톤으로 덮이지 않는다.
  expect(screen.getByTestId('calendar-event-2')).toBeInTheDocument()
  await user.click(retry)
  expect(dueCalls).toBe(1)

  goOnline()
  expect(await screen.findByTestId('calendar-issue-due-7')).toBeInTheDocument()
  await waitFor(() => expect(screen.queryByText(NEXT_PAGE_PAUSED_LABEL)).toBeNull())
  expect(dueCalls).toBe(2)
})

test('마지막(12번째) 청크가 멈춰도 알린다(WP-3401)', async () => {
  const io = controlIntersection()
  // 청크마다 일정 하나 — 빈 청크가 이어지지 않아 자동 멈춤 단추 없이 센티널로 끝까지 간다.
  const events = Array.from({ length: 12 }, (_, i) => {
    const startsAt = new Date(Date.parse(chunkFrom(i)) + 86_400_000).toISOString()
    return calendarEvent({ id: 500 + i, title: `청크 ${i} 일정`, startsAt, endsAt: new Date(Date.parse(startsAt) + 3_600_000).toISOString() })
  })
  const cal = stubCalendar({ events, issues: [] })
  openCalendar(cal.handlers)
  await screen.findByTestId('calendar-event-500')
  for (let i = 1; i < 11; i++) {
    await reachEnd(io, 'calendar-agenda-more')
    await screen.findByTestId(`calendar-event-${500 + i}`)
    // 받는 동안의 교차는 무시되므로 끝나기를 기다린다.
    await waitFor(() => expect(screen.getByTestId('calendar-agenda-more')).not.toHaveTextContent('불러오는 중…'))
  }

  goOffline()
  await reachEnd(io, 'calendar-agenda-more')
  await expectPausedNotice()
  expect(cal.requests).toHaveLength(11)

  goOnline()
  expect(await screen.findByTestId('calendar-event-511')).toBeInTheDocument()
  await waitFor(() => expect(screen.queryByTestId('calendar-agenda-more')).toBeNull())
  expect(cal.requests.map((r) => r.from)).toEqual(Array.from({ length: 12 }, (_, i) => chunkFrom(i)))
})

test('받은 일정의 배경 재조회만 멈추면 알리지 않는다(WP-3401)', async () => {
  controlIntersection()
  const cal = stubCalendar()
  const { queryClient } = openCalendar(cal.handlers)
  await screen.findByTestId('calendar-issue-due-7')

  goOffline()
  // 끊긴 조회는 다시 연결될 때까지 끝나지 않으므로 무효화를 기다리지 않는다.
  act(() => void queryClient.invalidateQueries({ queryKey: ['calendar'] }))
  // 받아 둔 첫 청크의 일정 조회가 정말 멈췄는지 — 아니면 아래 「알림 없음」은 헛통과다.
  const firstChunk = calendarKeys.range(chunkFrom(0), chunkFrom(1))
  await waitFor(() => expect(queryClient.getQueryState(firstChunk)?.fetchStatus).toBe('paused'))
  expect(queryClient.getQueryData(firstChunk)).toBeDefined()
  expect(screen.getByTestId('calendar-agenda-more')).toBeInTheDocument()
  expect(screen.queryByText(NEXT_PAGE_PAUSED_LABEL)).toBeNull()
})

test('첫 30일을 못 받아 다시 시도하는 동안에도 같은 버튼이 남고 스켈레톤으로 덮지 않는다(WP-3401)', async () => {
  const { promise, release } = gate()
  const cal = stubCalendar()
  let calls = 0
  // 일정만 첫 요청을 실패시키고, 다시 부르는 응답은 붙잡는다.
  const events = http.get('/api/v1/calendar/events', async () => {
    calls++
    if (calls === 1) return new HttpResponse(null, { status: 500 })
    await promise
    return HttpResponse.json(baseEvents())
  })
  const { user } = openCalendar([events, ...cal.handlers])
  const retry = await screen.findByRole('button', { name: '일부 일정을 불러오지 못했습니다 — 다시 시도' })

  await user.click(retry)
  await waitFor(() => expect(calls).toBe(2))
  await waitFor(() => expect(retry).toHaveTextContent('불러오는 중…'))
  expect(within(screen.getByTestId('calendar-agenda-more')).getByRole('button')).toBe(retry)
  expect(document.activeElement).toBe(retry)
  // 받은 마감 행은 스켈레톤에 덮이지 않는다.
  expect(screen.getByTestId('calendar-issue-due-7')).toBeInTheDocument()

  release()
  expect(await screen.findByTestId('calendar-event-2')).toBeInTheDocument()
})

test('마감 조회만 멈춘 동안 마감 표시를 끄면 끊김을 알리지 않는다(WP-3401)', async () => {
  const cal = stubCalendar({ failDues: () => true })
  const { user } = openCalendar(cal.handlers)
  const retry = await screen.findByRole('button', { name: '일부 일정을 불러오지 못했습니다 — 다시 시도' })
  goOffline()
  await user.click(retry)
  await expectPausedNotice()

  await user.click(screen.getByTestId('mobile-sidebar-trigger'))
  await user.click(await screen.findByTestId('calendar-layer-issue-dues'))
  await waitFor(() => expect(screen.queryByText(NEXT_PAGE_PAUSED_LABEL)).toBeNull())
  expect(screen.getByTestId('calendar-event-2')).toBeInTheDocument()
})

