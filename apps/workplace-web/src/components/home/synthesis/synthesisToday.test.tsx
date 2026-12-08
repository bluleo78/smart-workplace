// 요약 위젯 「오늘」 기준일 통일(WP-2564) — 요약 「오늘 마감」과 내 작업 「마감 지남」이 같은 서버(워크스페이스) 오늘로 센다.
// 브라우저 로컬 날짜(2026-12-08)가 서버 오늘(2026-12-09)보다 하루 늦은 상황을 만들어, 같은 이슈가 두 분류에 잡히지 않는지 본다.
import { screen, waitFor, within } from '@testing-library/react'
import { delay, http, HttpResponse } from 'msw'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import MyTasksBody from '@/components/home/widgets/dashboard/MyTasksBody'
import { InboxProvider } from '@/components/layout/InboxContext'
import { meOverviewKeys } from '@/hooks/queries/useMeOverview'
import { gate } from '@/test/loadErrorRetry'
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

/** 이 파일의 테스트가 만든 응답 문 — afterEach 가 남은 것을 푼다. */
const openGates: { release: () => void }[] = []

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  // 브라우저 로컬 「지금」 = 2026-12-08 정오(로컬) — 서버 오늘(12-09)보다 하루 이르다.
  vi.setSystemTime(new Date(2026, 11, 8, 12, 0, 0))
})
afterEach(() => {
  // 단언이 gate.release() 전에 실패해도 붙잡힌 요청이 다음 테스트로 새지 않게 모두 푼다.
  for (const gate of openGates.splice(0)) gate.release()
  vi.useRealTimers()
})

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
function makeHandlers(
  today: MeDaySummary | 'fail' | ((call: number) => MeDaySummary | 'fail'),
  dueQueries: string[],
  todayDelayMs = 0,
  onToday?: (call: number) => Promise<void> | void,
) {
  const dueIssues = makeDueIssues()
  let calls = 0
  return [
    http.get('/api/v1/me/overview/today', async () => {
      calls += 1
      if (todayDelayMs > 0) await delay(todayDelayMs)
      // 호출 번호별로 응답을 붙잡아 두는 자리 — 테스트가 상태를 단언한 뒤 직접 풀어 준다(실시간 지연에 기대지 않는다).
      await onToday?.(calls)
      const body = typeof today === 'function' ? today(calls) : today
      return body === 'fail' ? HttpResponse.json({}, { status: 500 }) : HttpResponse.json(body)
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

/** 로컬 시계를 12-09 00:30 으로 넘기고 탭이 다시 보였다고 알린다 — 새 날짜 키로 서버 오늘 조회가 시작된다. */
function crossMidnight() {
  vi.setSystemTime(new Date(2026, 11, 9, 0, 30, 0))
  document.dispatchEvent(new Event('visibilitychange'))
}

/** 공용 gate(손으로 풀어 주는 응답 문)를 만들어 afterEach 정리 목록에 올린다 — 풀기 전까지 응답을 붙잡아 「아직 응답 전」 상태를 시간 여유 없이 단언한다. */
function createGate() {
  const g = gate()
  openGates.push(g)
  return g
}

/** 자정 전 서버 오늘(12-08, 로컬과 같음) 응답 — 어제 완료 값은 시나리오마다 덧씌운다. */
const BEFORE_MIDNIGHT: MeDaySummary = { ...TODAY, yesterday: '2026-12-07', today: '2026-12-08', overdue: 0, dueToday: 2 }

test('자정을 넘겨 열어 둔 홈은 새 날짜 응답을 기다리는 동안 어제 서버 날짜가 아니라 로컬 날짜로 세고, 응답이 오면 새 값으로 확정한다', async () => {
  const gate = createGate()
  let calls = 0
  // 두 번째(자정 뒤) 응답은 gate 가 풀릴 때까지 붙잡아 둔다.
  const { queryClient } = renderScreen(<Probe />, {
    path: '/',
    handlers: makeHandlers((n) => (n === 1 ? BEFORE_MIDNIGHT : TODAY), [], 0, (n) => {
      calls = n
      if (n > 1) return gate.promise
    }),
  })
  // 자정 전: 서버 오늘 12-08 기준 「오늘 마감」 2건(12-08 마감 이슈).
  await waitFor(() => expect(screen.getByTestId('due').textContent).toBe('2'))
  crossMidnight()
  await waitFor(() => expect(calls).toBe(2))
  // 응답을 기다리는 동안 앞 키의 서버 날짜(어제 12-08)는 자리 데이터라 기준일로 쓰지 않는다(WP-2571) — 로컬 오늘 12-09 기준 1건.
  await waitFor(() => expect(screen.getByTestId('due').textContent).toBe('1'))
  const todayStates = () => queryClient.getQueryCache().findAll({ queryKey: meOverviewKeys.today() })
  const hasServerSummary = () => todayStates().some((q) => (q.state.data as MeDaySummary | undefined)?.yesterday === '2026-12-08')
  expect(hasServerSummary()).toBe(false)
  // 새 날짜 응답이 오면 그 값(서버 오늘 12-09)으로 확정한다 — 마감 수는 그대로 1.
  gate.release()
  await waitFor(() => expect(hasServerSummary()).toBe(true))
  expect(screen.getByTestId('due').textContent).toBe('1')
})

test('자정을 넘긴 뒤 새 날짜 조회가 실패하면 어제 서버 날짜·요약을 쓰지 않고 로컬 날짜로 확정하며 요약 줄은 숨긴다', async () => {
  let calls = 0
  renderScreen(
    <>
      <Probe />
      <MyTasksBody count={5} />
    </>,
    { path: '/', handlers: makeHandlers((n) => (n === 1 ? BEFORE_MIDNIGHT : 'fail'), [], 0, (n) => { calls = n }) },
  )
  // 자정 전: 서버 오늘 12-08 기준 「오늘 마감」 2건(12-08 마감 이슈)·내 작업 요약 줄이 보인다.
  await waitFor(() => expect(screen.getByTestId('due').textContent).toBe('2'))
  expect(await screen.findByTestId('dash-mytasks-today')).toBeInTheDocument()
  // 자정을 넘긴 뒤 새 날짜 키 조회가 500 으로 실패한다.
  crossMidnight()
  await waitFor(() => expect(calls).toBe(2))
  // 실패 뒤: 로컬 오늘 12-09 로 확정 — 12-09 마감 1건만 「오늘 마감」, 어제(12-08) 요약 줄은 사라진다.
  await waitFor(() => expect(screen.getByTestId('due').textContent).toBe('1'))
  expect(screen.queryByTestId('dash-mytasks-today')).not.toBeInTheDocument()
})

test('같은 키 재조회가 실패해도 이미 받은 서버 오늘을 기준일로 유지한다 — 로컬 날짜(12-08)로 뒤집히지 않는다', async () => {
  // 첫 응답은 서버 오늘 12-09(로컬 12-08 보다 하루 앞), 같은 키 재조회(두 번째)는 500.
  const { queryClient } = renderScreen(<Probe />, { path: '/', handlers: makeHandlers((n) => (n === 1 ? TODAY : 'fail'), []) })
  // 서버 기준 오늘 마감은 12-09 이슈 1건 — 로컬(12-08) 기준이면 2건이다.
  await waitFor(() => expect(screen.getByTestId('due').textContent).toBe('1'))
  // 같은 키 배경 재조회가 실패한다(status='error' 이면서 이전 data 는 남는다).
  await queryClient.invalidateQueries({ queryKey: meOverviewKeys.today() })
  await waitFor(() => expect(queryClient.getQueryCache().findAll({ queryKey: meOverviewKeys.today() }).map((q) => q.state.status)).toEqual(['error']))
  // 이미 받은 서버 오늘을 계속 기준일로 쓴다.
  expect(screen.getByTestId('due').textContent).toBe('1')
})

test('자정을 넘긴 뒤 새 날짜 응답을 기다리는 동안 내 작업 위젯은 어제 요약 줄만 숨기고 목록은 그대로 두며, 응답이 오면 새 요약 줄을 보인다', async () => {
  const gate = createGate()
  let calls = 0
  renderScreen(<MyTasksBody count={5} />, {
    path: '/',
    handlers: makeHandlers((n) => (n === 1 ? { ...BEFORE_MIDNIGHT, yesterdayCompleted: 7 } : { ...TODAY, yesterdayCompleted: 3 }), [], 0, (n) => {
      calls = n
      if (n > 1) return gate.promise
    }),
  })
  // 자정 전: 서버 오늘 12-08 기준 어제(12-07) 요약 줄 — 어제 완료 7.
  expect(await screen.findByTestId('dash-mytasks-today')).toHaveTextContent('어제 완료 7')
  // 자정을 넘기면 새 날짜 키 조회가 시작되고 응답은 붙잡힌다.
  crossMidnight()
  await waitFor(() => expect(calls).toBe(2))
  // 응답을 기다리는 동안 앞 키의 어제 요약(어제 완료 7)을 남기지 않는다(WP-2571) — 목록(이슈 행)은 스켈레톤 없이 그대로다.
  await waitFor(() => expect(screen.queryByTestId('dash-mytasks-today')).not.toBeInTheDocument())
  expect(screen.getAllByText('어제 마감 1').length).toBeGreaterThan(0)
  // 응답이 오면 새 요약 줄(어제 완료 3)을 보인다.
  gate.release()
  await waitFor(() => expect(screen.getByTestId('dash-mytasks-today')).toHaveTextContent('어제 완료 3'))
})
