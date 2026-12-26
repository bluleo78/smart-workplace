// 요약 위젯 「오늘」 기준일 통일(WP-2564) — 요약 「오늘 마감」과 내 작업 「마감 지남」이 같은 서버(워크스페이스) 오늘로 센다.
// 브라우저 로컬 날짜(2026-12-08)가 서버 오늘(2026-12-09)보다 하루 늦은 상황을 만들어, 같은 이슈가 두 분류에 잡히지 않는지 본다.
import { act, screen, waitFor, within } from '@testing-library/react'
import { delay, http, HttpResponse } from 'msw'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import CalendarTodayBody from '@/components/home/widgets/dashboard/CalendarTodayBody'
import MyTasksBody from '@/components/home/widgets/dashboard/MyTasksBody'
import { InboxProvider } from '@/components/layout/InboxContext'
import { useMailSummary } from '@/hooks/queries/useMailSummary'
import { meOverviewKeys } from '@/hooks/queries/useMeOverview'
import { gate } from '@/test/loadErrorRetry'
import { renderScreen } from '@/test/renderScreen'
import type { MeDaySummary } from '@/types/meOverview'

import { calendarEvent } from '../../../../e2e/factories/calendar.factory'
import { createIssue, createIssueSearchResponse } from '../../../../e2e/factories/issue.factory'
import { basisDateLabel, dueQueryTo } from './synthesisDates'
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

test('데스크톱 요약 + 내 작업이 한 서버 응답을 공유 — 12-08 이슈 2건은 요약 「오늘 마감」 1(12-09 이슈만)·먼저 볼 일 지남, 내 작업 마감 지남 2로 어긋나지 않는다', async () => {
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
  // 먼저 볼 일 — 서버 기준 12-08 은 마감 지남, 12-09 는 오늘 마감.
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

test('서버 오늘 응답이 2초를 넘게 느리면 기준은 로컬로 고정하되, 조회는 끝까지 기다려 내 작업 요약 줄을 채운다', async () => {
  renderScreen(
    <>
      <Probe />
      <MyTasksBody count={5} />
    </>,
    { path: '/', handlers: makeHandlers(TODAY, [], 2600) },
  )
  expect(screen.getByTestId('due').textContent).toBe('loading')
  // 대기 상한 뒤 로컬(12-08) 기준 — 12-08 이슈 2건이 오늘 마감.
  await waitFor(() => expect(screen.getByTestId('due').textContent).toBe('2'), { timeout: 4000 })
  // 응답이 늦게 도착하면(2.6초) 요약 줄은 채워지지만 기준은 그 자리에서 서버(1건)로 바뀌지 않는다.
  expect(await screen.findByTestId('dash-mytasks-today', {}, { timeout: 4000 })).toHaveTextContent('마감 지남 2')
  expect(screen.getByTestId('due').textContent).toBe('2')
})

test('첫 조회가 실패해 로컬로 고정된 뒤에도 포커스 재조회는 계속 돌아 요약 줄이 돌아오고 기준은 로컬로 유지된다', async () => {
  let calls = 0
  renderScreen(
    <>
      <Probe />
      <MyTasksBody count={5} />
    </>,
    {
      path: '/',
      handlers: [
        http.get('/api/v1/me/overview/today', () => {
          calls += 1
          return calls === 1 ? HttpResponse.json({}, { status: 500 }) : HttpResponse.json(TODAY)
        }),
        ...makeHandlers(TODAY, []),
      ],
    },
  )
  await waitFor(() => expect(screen.getByTestId('due').textContent).toBe('2'))
  window.dispatchEvent(new Event('visibilitychange'))
  await waitFor(() => expect(calls).toBe(2))
  // 재조회가 성공해 요약 줄이 돌아오지만 기준일은 그 로컬 날짜 동안 로컬로 고정이다.
  expect(await screen.findByTestId('dash-mytasks-today')).toHaveTextContent('마감 지남 2')
  expect(screen.getByTestId('due').textContent).toBe('2')
})

test('서버 날짜가 로컬 자정과 다른 시각에 넘어가도 탭이 다시 보일 때 서버 오늘을 다시 받아 센다', async () => {
  let calls = 0
  renderScreen(<Probe />, {
    path: '/',
    handlers: [
      http.get('/api/v1/me/overview/today', () => {
        calls += 1
        // 첫 응답은 12-09, 서버 날짜가 넘어간 뒤 응답은 12-10 — 로컬 날짜는 그대로 12-08.
        return HttpResponse.json(calls === 1 ? TODAY : { ...TODAY, yesterday: '2026-12-09', today: '2026-12-10' })
      }),
      ...makeHandlers(TODAY, []),
    ],
  })
  await waitFor(() => expect(screen.getByTestId('due').textContent).toBe('1'))
  // react-query 의 포커스 관리자는 window 의 visibilitychange 를 듣는다.
  window.dispatchEvent(new Event('visibilitychange'))
  // 서버 오늘 12-10 기준 오늘 마감(12-10)은 0건 — 12-09 이슈는 마감 지남.
  await waitFor(() => expect(screen.getByTestId('due').textContent).toBe('0'))
  expect(calls).toBe(2)
})

test('기준일 확정 전에는 메일·멘션 행도 먼저 보이지 않고 목록 전체가 로딩이다(마감 행이 뒤에 끼어들지 않는다)', async () => {
  renderScreen(
    <InboxProvider>
      <SynthesisLayer />
    </InboxProvider>,
    {
      path: '/',
      handlers: [
        http.get('/api/v1/me/messaging-summary', () =>
          HttpResponse.json({
            replyWaitingCount: 1,
            // 받은 대화는 1건이지만 전체는 9건 — 문구 조건만으로는 뜰 수 있는 자료여야 확정 전 가림을 확인한다(WP-3642).
            attentionCount: 9,
            recent: [
              {
                kind: 'CHANNEL',
                conversationId: 12,
                label: '#dev',
                lastAuthorName: '박서연',
                lastMessagePreview: '배포 여부 확인',
                lastMessageAt: '2026-12-08T00:05:00Z',
                unreadCount: 1,
                mentioned: true,
                needsReply: false,
                newThreadReplyCount: 0,
                aiReason: null,
              },
            ],
          }),
        ),
        ...makeHandlers(TODAY, [], 400),
      ],
    },
  )
  // 메시징은 바로 응답하지만 서버 오늘(400ms 지연) 전에는 스켈레톤만 — 멘션 행이 먼저 그려지지 않는다.
  expect(await screen.findByTestId('dashboard-attention-skeleton')).toBeInTheDocument()
  await new Promise((r) => setTimeout(r, 150))
  expect(screen.queryByText('#dev')).toBeNull()
  // 확정 전에는 건수·「급한 5건만 표시」도 먼저 보이지 않는다(WP-3642).
  expect(screen.queryByText(/먼저 볼 일 \(/)).toBeNull()
  expect(screen.queryByText(/건만 표시/)).toBeNull()
  expect(screen.getByTestId('dashboard-attention-skeleton')).toBeInTheDocument()
  // 확정 뒤에는 마감 지남 행과 함께 한 번에 보인다.
  await waitFor(() => expect(within(screen.getByTestId('dashboard-attention')).getAllByText('마감 지남')).toHaveLength(2))
})

// ── WP-2574 기준일 한 줄 ─────────────────────────────────────────────

const BASIS_TEXT = '기준일 · 마감 12월 9일(한국 시간) · 일정 12월 8일(이 기기 시간)'

test('basisDateLabel — 서버 키와 기기 키가 다르면 두 기준을 풀어 쓴 문구, 같거나 서버 값이 아니면 null', () => {
  expect(basisDateLabel('2026-12-09', '2026-12-08')).toBe(BASIS_TEXT)
  expect(basisDateLabel('2026-12-08', '2026-12-09')).toBe('기준일 · 마감 12월 8일(한국 시간) · 일정 12월 9일(이 기기 시간)')
  expect(basisDateLabel('2026-12-09', '2026-12-09')).toBeNull()
  expect(basisDateLabel(null, '2026-12-08')).toBeNull()
})

test('basisDateLabel — 해를 넘기면 기기 날짜의 해가 「올해」라 다른 해(한국 날짜) 쪽에만 연도가 붙는다', () => {
  // 한국보다 서쪽 기기의 연말 — 기기 12-31, 한국 01-01. 한국 날짜로 올해를 정하면 연도가 반대쪽(기기 날짜)에 붙는다.
  expect(basisDateLabel('2027-01-01', '2026-12-31')).toBe('기준일 · 마감 2027년 1월 1일(한국 시간) · 일정 12월 31일(이 기기 시간)')
  // 한국보다 동쪽 기기의 새해 — 기기 01-01, 한국 12-31.
  expect(basisDateLabel('2026-12-31', '2027-01-01')).toBe('기준일 · 마감 2026년 12월 31일(한국 시간) · 일정 1월 1일(이 기기 시간)')
})

function renderLayer(today: MeDaySummary | 'fail', delayMs = 0) {
  return renderScreen(
    <InboxProvider>
      <SynthesisLayer />
    </InboxProvider>,
    { path: '/', handlers: makeHandlers(today, [], delayMs) },
  )
}

test('날짜가 넘어간 뒤 새 오늘 조회가 끝나기 전에는 이전 서버 날짜로 기준일 줄이 보이지 않는다', async () => {
  const gate = createGate()
  let calls = 0
  renderScreen(
    <InboxProvider>
      <SynthesisLayer />
    </InboxProvider>,
    {
      path: '/',
      // 두 번째(자정 뒤) 응답은 gate 가 풀릴 때까지 붙잡는다 — 그동안 앞 값(자리 데이터)이 남는다. 서버는 이제 12-10 을 돌려준다.
      handlers: makeHandlers((n) => (n > 1 ? { ...TODAY, today: '2026-12-10' } : TODAY), [], 0, (n) => {
        calls = n
        if (n > 1) return gate.promise
      }),
    },
  )
  expect(await screen.findByTestId('dashboard-basis-date')).toBeInTheDocument()
  // 로컬 시계가 12-10 00:30 으로 넘어간 뒤 탭이 다시 보인다.
  vi.setSystemTime(new Date(2026, 11, 10, 0, 30, 0))
  document.dispatchEvent(new Event('visibilitychange'))
  await waitFor(() => expect(calls).toBe(2))
  // 응답 전: 앞 서버 값(12-09, 자리 데이터)을 새 로컬 날짜(12-10)와 비교해 잘못된 줄을 그리면 안 된다.
  expect(screen.queryByTestId('dashboard-basis-date')).toBeNull()
  // 응답(12-10)이 오면 서버·기기 날짜가 같아 줄은 계속 없다.
  gate.release()
  await waitFor(() => expect(screen.getByRole('link', { name: /오늘 마감/ })).toHaveAttribute('href', expect.stringContaining('dueTo=2026-12-10')))
  expect(screen.queryByTestId('dashboard-basis-date')).toBeNull()
})

test('자정 직후 날짜 확인(최대 60초) 전에 다른 데이터로 다시 그려져도 앞 날짜 서버 값과 새 기기 날짜를 비교하지 않고, 일정 범위도 같은 날짜로 둔다', async () => {
  // 한국 시간 기기처럼 서버·기기 날짜가 같다(12-08) — 줄이 없어야 한다. 오늘 일정 조회의 from 을 모은다.
  const eventFroms: string[] = []
  const { queryClient } = renderScreen(
    <InboxProvider>
      <SynthesisLayer />
    </InboxProvider>,
    {
      path: '/',
      handlers: [
        http.get('/api/v1/calendar/events', ({ request }) => {
          eventFroms.push(new URL(request.url).searchParams.get('from') ?? '')
          return HttpResponse.json([])
        }),
        ...makeHandlers({ ...TODAY, today: '2026-12-08' }, []),
      ],
    },
  )
  const dueCell = await screen.findByRole('link', { name: /오늘 마감/ })
  await waitFor(() => expect(dueCell).toHaveAttribute('href', '/me/tasks/assigned?dueFrom=2026-12-08&dueTo=2026-12-08'))
  // 기기 시계만 12-09 00:00:10 으로 넘어가고(날짜 확인 이벤트 없음) 메일 요약이 바뀌어 요약이 다시 그려진다.
  vi.setSystemTime(new Date(2026, 11, 9, 0, 0, 10))
  act(() => {
    queryClient.setQueryData(['mail-summary'], { unreadCount: 3, needsReplyCount: 0, classificationActive: false, recent: [] })
  })
  await waitFor(() => expect(screen.getByRole('link', { name: /안 읽음 3건/ })).toBeInTheDocument())
  // 조회 키의 기기 날짜(12-08)와 비교하므로 「마감 12월 8일 · 일정 12월 9일」 같은 틀린 줄이 생기지 않는다.
  expect(screen.queryByTestId('dashboard-basis-date')).toBeNull()
  // 오늘 일정 범위도 그 날짜(12-08) 하루 그대로다 — 렌더 시각(12-09)으로 다시 재면 줄의 일정 날짜와 목록이 어긋난다.
  expect(eventFroms.length).toBeGreaterThan(0)
  expect(new Set(eventFroms)).toEqual(new Set([new Date(2026, 11, 8).toISOString()]))
})

/** 메일 요약이 바뀌면 자식 위젯을 모두 다시 그리는 부모 — 날짜 확인 이벤트 없이 다른 까닭으로 다시 그려지는 자리를 만든다. */
function RerenderOnMail({ children }: { children: React.ReactNode }) {
  useMailSummary()
  return <>{children}</>
}

/** 모바일 접힘 한 줄(useSynthesisCounts)의 일정 칸 수 — 다른 칸(마감 조회 키는 렌더 시각 기준)의 로딩과 상관없이 일정 수만 본다. */
function EventProbe() {
  const { cells } = useSynthesisCounts()
  const event = cells.find((c) => c.key === 'event')!
  return <div data-testid="event-count">{event.count}</div>
}

test('자정 직후 날짜 확인 전에 다시 그려져도 요약·모바일 한 줄·오늘 일정 위젯이 같은 날짜로 일정을 거르고 같은 범위로 한 번만 조회한다', async () => {
  // 기기 12-08 정오 — 그 날 10:00~11:00 일정 하나. 오늘 일정 조회의 from 을 모은다.
  const eventFroms: string[] = []
  const event = calendarEvent({
    id: 1,
    calendarId: 1,
    title: '아침 회의',
    allDay: false,
    startsAt: new Date(2026, 11, 8, 10).toISOString(),
    endsAt: new Date(2026, 11, 8, 11).toISOString(),
  })
  const { queryClient } = renderScreen(
    <InboxProvider>
      <RerenderOnMail>
        <SynthesisLayer />
        <EventProbe />
        <CalendarTodayBody />
      </RerenderOnMail>
    </InboxProvider>,
    {
      path: '/',
      handlers: [
        http.get('/api/v1/calendar/events', ({ request }) => {
          eventFroms.push(new URL(request.url).searchParams.get('from') ?? '')
          return HttpResponse.json([event])
        }),
        ...makeHandlers({ ...TODAY, today: '2026-12-08' }, []),
      ],
    },
  )
  expect(await screen.findByRole('link', { name: '오늘 일정 1건' })).toBeInTheDocument()
  await waitFor(() => expect(screen.getByTestId('event-count')).toHaveTextContent('1'))
  expect(await screen.findByText('오늘 1건')).toBeInTheDocument()
  // 기기 시계만 12-09 00:00:10 으로 넘어가고(날짜 확인 이벤트 없음) 메일 요약이 바뀌어 셋이 다시 그려진다.
  vi.setSystemTime(new Date(2026, 11, 9, 0, 0, 10))
  act(() => {
    queryClient.setQueryData(['mail-summary'], { unreadCount: 3, needsReplyCount: 0, classificationActive: false, recent: [] })
  })
  await waitFor(() => expect(screen.getByRole('link', { name: /안 읽음 3건/ })).toBeInTheDocument())
  // 조회 범위(12-08)와 같은 날짜로 거르므로 렌더 시각(12-09)으로 다시 재어 0건이 되지 않는다.
  expect(screen.getByRole('link', { name: '오늘 일정 1건' })).toBeInTheDocument()
  expect(screen.getByTestId('event-count')).toHaveTextContent('1')
  expect(screen.getByText('오늘 1건')).toBeInTheDocument()
  // 세 표면이 같은 쿼리 키(12-08 하루)를 써 범위가 갈리지 않는다.
  expect(new Set(eventFroms)).toEqual(new Set([new Date(2026, 11, 8).toISOString()]))
})

test('서버·기기 날짜가 다르면 카운트 스트립 뒤·먼저 볼 일 앞에 기준일 한 줄을 그린다', async () => {
  renderLayer(TODAY)
  const line = await screen.findByTestId('dashboard-basis-date')
  expect(line).toHaveTextContent(BASIS_TEXT)
  const counts = screen.getByTestId('dashboard-counts')
  const attention = screen.getByTestId('dashboard-attention')
  expect(counts.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(line.compareDocumentPosition(attention) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
})

test('서버·기기 날짜가 같으면 기준일 줄이 없다', async () => {
  renderLayer({ ...TODAY, today: '2026-12-08' })
  const dueCell = await screen.findByRole('link', { name: /오늘 마감/ })
  await waitFor(() => expect(dueCell).toHaveAttribute('href', '/me/tasks/assigned?dueFrom=2026-12-08&dueTo=2026-12-08'))
  expect(screen.queryByTestId('dashboard-basis-date')).toBeNull()
})

test('서버 오늘 조회가 실패해 기기 날짜로 확정되면 기준일 줄이 없다', async () => {
  renderLayer('fail')
  const dueCell = await screen.findByRole('link', { name: /오늘 마감/ })
  await waitFor(() => expect(dueCell).toHaveTextContent('2'))
  expect(screen.queryByTestId('dashboard-basis-date')).toBeNull()
})

test('서버 응답 전에는 기준일 줄이 없다가 도착 뒤에 나타난다', async () => {
  renderLayer(TODAY, 300)
  expect(screen.queryByTestId('dashboard-basis-date')).toBeNull()
  await new Promise((r) => setTimeout(r, 100))
  expect(screen.queryByTestId('dashboard-basis-date')).toBeNull()
  expect(await screen.findByTestId('dashboard-basis-date')).toHaveTextContent(BASIS_TEXT)
})

test('카탈로그 미리보기(previewData)는 서버 오늘을 묻지 않고 기준일 줄도 없다', async () => {
  let calls = 0
  renderScreen(
    <InboxProvider>
      <SynthesisLayer
        previewData={{
          dues: [],
          notifications: [],
          mail: { unreadCount: 0, needsReplyCount: 0, classificationActive: false, recent: [] },
          events: [],
          messaging: { unreadConversationCount: 0, needsReplyCount: 0, aiAttentionCount: 0, attentionCount: 0, recent: [] },
          priorityItems: [],
        }}
      />
    </InboxProvider>,
    {
      path: '/',
      handlers: [
        http.get('/api/v1/me/overview/today', () => {
          calls += 1
          return HttpResponse.json(TODAY)
        }),
      ],
    },
  )
  await screen.findByTestId('dashboard-counts')
  await new Promise((r) => setTimeout(r, 100))
  expect(screen.queryByTestId('dashboard-basis-date')).toBeNull()
  expect(calls).toBe(0)
})

// ── WP-3573 마감 이슈 100건 상한 ──────────────────────────────────────

/** 마감 조회(dueFrom 이 있는 요청)만 100건씩 세 쪽(오늘 200건 + 지난 100건)으로 답하고 받은 파라미터를 모은다. failSecond 면 둘째 쪽이 500. */
function pagedDueHandler(requests: URLSearchParams[], failSecond = false) {
  const issues = Array.from({ length: 300 }, (_, i) =>
    createIssue({ id: i + 1, number: i + 1, dueDate: i < 200 ? '2026-12-09' : '2026-12-08', status: 'TODO' }),
  )
  return http.get('/api/v1/me/issues', ({ request }) => {
    const params = new URL(request.url).searchParams
    // 마감 조회가 아니면 뒤의 공통 핸들러에 넘긴다.
    if (!params.get('dueFrom')) return undefined
    requests.push(params)
    const index = Number(params.get('cursor')?.slice(1) ?? 0)
    if (failSecond && index === 1) return new HttpResponse(null, { status: 500 })
    const next = index < 2 ? `c${index + 1}` : null
    return HttpResponse.json(createIssueSearchResponse(issues.slice(index * 100, (index + 1) * 100), next))
  })
}

test('마감 이슈가 100건을 넘어도 요약과 모바일 한 줄이 모두 센다', async () => {
  const requests: URLSearchParams[] = []
  renderScreen(
    <InboxProvider>
      <SynthesisLayer />
      <Probe />
    </InboxProvider>,
    { path: '/', handlers: [pagedDueHandler(requests), ...makeHandlers(TODAY, [])] },
  )
  expect(await screen.findByRole('link', { name: '오늘 마감 200건' })).toBeInTheDocument()
  await waitFor(() => expect(screen.getByTestId('due').textContent).toBe('200'))
  // 열린 이슈만 요청하고, 두 화면이 요청을 합쳐 세 쪽을 한 번씩만 받는다.
  expect(requests.map((p) => p.get('status'))).toEqual(Array(3).fill('TODO,IN_PROGRESS'))
  expect(requests.map((p) => p.get('cursor'))).toEqual([null, 'c1', 'c2'])
})

test('마감 조회가 중간에 실패하면 일부만 센 수 대신 실패로 보인다', async () => {
  const requests: URLSearchParams[] = []
  renderScreen(
    <InboxProvider>
      <SynthesisLayer />
    </InboxProvider>,
    { path: '/', handlers: [pagedDueHandler(requests, true), ...makeHandlers(TODAY, [])] },
  )
  expect(await screen.findByRole('link', { name: '오늘 마감 불러오기 실패' })).toBeInTheDocument()
})
