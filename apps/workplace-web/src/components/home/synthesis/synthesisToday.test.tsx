// 요약 위젯 「오늘」 기준일 통일(WP-2564) — 요약 「오늘 마감」과 내 작업 「마감 지남」이 같은 서버(워크스페이스) 오늘로 센다.
// 브라우저 로컬 날짜(2026-12-08)가 서버 오늘(2026-12-09)보다 하루 늦은 상황을 만들어, 같은 이슈가 두 분류에 잡히지 않는지 본다.
import { screen, waitFor, within } from '@testing-library/react'
import { delay, http, HttpResponse } from 'msw'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import MyTasksBody from '@/components/home/widgets/dashboard/MyTasksBody'
import { InboxProvider } from '@/components/layout/InboxContext'
import { renderScreen } from '@/test/renderScreen'
import type { MeDaySummary } from '@/types/meOverview'

import { createIssue, createIssueSearchResponse } from '../../../../e2e/factories/issue.factory'
import { dueQueryTo } from './synthesisDates'
import { SynthesisLayer } from './SynthesisLayer'
import { useSynthesisCounts } from './useSynthesisCounts'

/** 서버 오늘 12-09, 마감일 12-08 인 이슈 2건은 서버 기준 「마감 지남」 2. */
const TODAY: MeDaySummary = {
  yesterday: '2026-12-08',
  yesterdayCompleted: 0,
  yesterdayCompletedWithAi: 0,
  yesterdayCompletedOnTime: 0,
  yesterdayCreated: 0,
  today: '2026-12-09',
  overdue: 2,
  oldestOverdueDays: 1,
  dueToday: 1,
  waiting: 0,
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  // 브라우저 로컬 「지금」 = 2026-12-08 정오(로컬) — 서버 오늘(12-09)보다 하루 이르다.
  vi.setSystemTime(new Date(2026, 11, 8, 12, 0, 0))
})
afterEach(() => vi.useRealTimers())

/** 마감 칸(건수·오류 여부)만 그리는 프로브 — 모바일 접힘 한 줄과 같은 훅을 쓴다. */
function Probe() {
  const { cells, loading } = useSynthesisCounts()
  const due = cells.find((c) => c.key === 'due')!
  return <div data-testid="due">{loading ? 'loading' : due.error ? '–' : due.count}</div>
}

/** 마감 이슈 — 12-08 2건(서버 기준 지남) + 12-09 1건(서버 기준 오늘). */
function makeDueIssues() {
  return [
    createIssue({ id: 1, number: 1, title: '어제 마감 1', dueDate: '2026-12-08', status: 'TODO' }),
    createIssue({ id: 2, number: 2, title: '어제 마감 2', dueDate: '2026-12-08', status: 'TODO' }),
    createIssue({ id: 3, number: 3, title: '내일 배포 준비', dueDate: '2026-12-09', status: 'TODO' }),
  ]
}

/** 요약·내 작업이 부르는 API 공통 응답. 요약 마감 조회(dueTo 있음)의 상한을 dueQueries 에 모은다. */
function makeHandlers(today: MeDaySummary | 'fail', dueQueries: string[], todayDelayMs = 0, onToday?: () => number | void) {
  const dueIssues = makeDueIssues()
  return [
    http.get('/api/v1/me/overview/today', async () => {
      const extra = onToday?.() ?? todayDelayMs
      if (extra > 0) await delay(extra)
      return today === 'fail' ? HttpResponse.json({}, { status: 500 }) : HttpResponse.json(today)
    }),
    http.get('/api/v1/me/issues', ({ request }) => {
      const dueTo = new URL(request.url).searchParams.get('dueTo')
      if (dueTo) dueQueries.push(dueTo)
      return HttpResponse.json(createIssueSearchResponse(dueIssues))
    }),
    http.get('/api/v1/me/watched-issues', () => HttpResponse.json(createIssueSearchResponse([]))),
    http.get('/api/v1/me/priority-items', () => HttpResponse.json([])),
    http.get('/api/v1/me/mail-summary', () => HttpResponse.json({ unreadCount: 0, needsReplyCount: 0, classificationActive: false, recent: [] })),
    http.get('/api/v1/calendar/events', () => HttpResponse.json([])),
    http.get('/api/v1/calendars', () => HttpResponse.json([])),
    http.get('/api/v1/me/messaging-summary', () => HttpResponse.json({ replyWaitingCount: 0, attentionCount: 0, recent: [] })),
    http.get('/api/v1/notifications', () => HttpResponse.json([])),
  ]
}

function renderProbe(today: MeDaySummary | 'fail') {
  const dueQueries: string[] = []
  const utils = renderScreen(<Probe />, { path: '/', handlers: makeHandlers(today, dueQueries) })
  return { ...utils, dueQueries }
}

test('데스크톱 요약 + 내 작업이 한 서버 응답을 공유 — 12-08 이슈 2건은 요약 「오늘 마감」 1(12-09 이슈만)·지금 신경 쓸 일 지남, 내 작업 마감 지남 2로 어긋나지 않는다', async () => {
  const dueQueries: string[] = []
  renderScreen(
    <InboxProvider>
      <SynthesisLayer />
      <MyTasksBody count={5} />
    </InboxProvider>,
    { path: '/', handlers: makeHandlers(TODAY, dueQueries) },
  )
  // 서버 기준 오늘 마감은 12-09 이슈 1건뿐 — 로컬(12-08) 기준이면 2건으로 잘못 센다.
  const dueCell = await screen.findByRole('link', { name: /오늘 마감/ })
  await waitFor(() => expect(dueCell).toHaveTextContent('1'))
  expect(dueCell).not.toHaveTextContent('2')
  // 지금 신경 쓸 일 — 서버 기준 12-08 은 마감 지남, 12-09 는 오늘 마감.
  const attention = screen.getByTestId('dashboard-attention')
  await waitFor(() => expect(within(attention).getAllByText('마감 지남')).toHaveLength(2))
  expect(within(attention).getAllByText('오늘 마감')).toHaveLength(1)
  // 같은 서버 응답으로 내 작업의 「마감 지남」도 2 — 한 화면 수치가 서로 어긋나지 않는다.
  const myTasks = await screen.findByTestId('dash-mytasks-today')
  expect(myTasks).toHaveTextContent('마감 지남 2')
  // 서버 오늘 마감 이슈가 조회 범위 밖으로 밀리지 않게 상한(dueTo)이 서버 오늘 다음 날 12-10 이다.
  expect(dueQueries.at(-1)).toBe('2026-12-10')
})

test('서버 오늘(12-09)이 로컬(12-08)보다 앞서면 오늘 마감은 12-09 이슈 1건만 센다(12-08 은 마감 지남이라 제외)', async () => {
  const { dueQueries } = renderProbe(TODAY)
  await waitFor(() => expect(screen.getByTestId('due').textContent).toBe('1'))
  // 상한(dueTo)은 서버 오늘 다음 날 12-10 이다.
  expect(dueQueries.at(-1)).toBe('2026-12-10')
})

test('서버 오늘 조회가 실패하면 로컬 날짜(12-08)로 폴백해 12-08 이슈 2건을 오늘 마감으로 센다', async () => {
  renderProbe('fail')
  await waitFor(() => expect(screen.getByTestId('due').textContent).toBe('2'))
})

test('dueQueryTo — 기준일 다음 날이 로컬 상한보다 늦을 때만 늘리고, 아니면 로컬 상한 그대로', () => {
  const localTo = new Date(2026, 11, 9).toISOString() // 로컬 12-09 00:00 = 로컬 오늘(12-08)의 끝
  expect(dueQueryTo('2026-12-08', localTo)).toBe(localTo)
  expect(dueQueryTo('2026-12-09', localTo)).toBe(new Date(2026, 11, 10).toISOString())
})

test('「오늘 마감」 링크는 서버 오늘(12-09)을 dueFrom=dueTo 로 실어 보낸다(로컬 12-08 로 풀리지 않는다)', async () => {
  const { user, location } = renderScreen(
    <InboxProvider>
      <SynthesisLayer />
    </InboxProvider>,
    { path: '/', handlers: makeHandlers(TODAY, []) },
  )
  const dueCell = await screen.findByRole('link', { name: /오늘 마감/ })
  await waitFor(() => expect(dueCell).toHaveAttribute('href', '/me/tasks/assigned?dueFrom=2026-12-09&dueTo=2026-12-09'))
  await user.click(dueCell)
  expect(location()).toBe('/me/tasks/assigned?dueFrom=2026-12-09&dueTo=2026-12-09')
})

test('서버 오늘 응답 전에는 마감 조회·수를 보류하고 로딩으로 둔다 — 로컬 날짜로 센 값이 바뀌는 점프가 없다', async () => {
  const dueQueries: string[] = []
  renderScreen(<Probe />, { path: '/', handlers: makeHandlers(TODAY, dueQueries, 300) })
  expect(screen.getByTestId('due').textContent).toBe('loading')
  // 응답 전에는 마감 조회가 나가지 않고(로컬 기준 상한 없음), 도착 뒤에야 서버 오늘 기준으로 한 번만 센다.
  await new Promise((r) => setTimeout(r, 100))
  expect(dueQueries).toEqual([])
  expect(screen.getByTestId('due').textContent).toBe('loading')
  await waitFor(() => expect(screen.getByTestId('due').textContent).toBe('1'))
  expect(dueQueries.every((q) => q === '2026-12-10')).toBe(true)
})

test('서버 오늘 조회가 실패하면 로딩을 끝내고 로컬 날짜로 확정한다', async () => {
  renderProbe('fail')
  await waitFor(() => expect(screen.getByTestId('due').textContent).toBe('2'))
})

test('자정을 넘겨 열어 둔 홈은 탭이 다시 보일 때 서버 오늘을 다시 받고, 그동안 로딩으로 깜빡이지 않는다', async () => {
  let calls = 0
  renderScreen(<Probe />, { path: '/', handlers: makeHandlers(TODAY, [], 0, () => {
      calls += 1
      // 두 번째(자정 뒤) 응답은 늦게 — 그동안 앞 값이 유지돼야 한다.
      return calls > 1 ? 400 : 0
    }) })
  await waitFor(() => expect(screen.getByTestId('due').textContent).toBe('1'))
  expect(calls).toBe(1)
  // 로컬 시계가 12-09 00:30 으로 넘어간 뒤 탭이 다시 보인다.
  vi.setSystemTime(new Date(2026, 11, 9, 0, 30, 0))
  document.dispatchEvent(new Event('visibilitychange'))
  await waitFor(() => expect(calls).toBe(2))
  // 새 조회 키의 응답을 기다리는 동안에도 앞 값을 유지해 스켈레톤으로 돌아가지 않는다.
  await new Promise((r) => setTimeout(r, 100))
  expect(screen.getByTestId('due').textContent).toBe('1')
})
