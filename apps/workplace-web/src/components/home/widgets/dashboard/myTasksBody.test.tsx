// 홈 「내 작업」 대시보드 위젯 본문(MyTasksBody) — 화면 컴포넌트 테스트(WP-971, WP-995).
// 그룹 헤더 → 필터 조회 주소, 담당 0건일 때의 긍정적 빈 상태·구독 변동 라인·헤더 부제, 한쪽 조회 5xx → 오류+재시도,
// 로딩 스켈레톤 자리 맞춤용 inline minHeight(WP-2076 · CLS — 로딩 분기 전용, 데이터·오류·미리 보기는 자연 높이)는 브라우저 없이 판정되므로 e2e/pages/home-widget-mytasks.spec.ts 에서 옮겼다. 홈 → 위젯 → 이슈 상세 배선은 그 E2E 의 @wiring 1건이 지킨다.
// 버킷 순서·중복 제거 규칙은 lib/myTasks.test.ts(buildMyTaskRows) 몫이다.
import { cleanup, screen, waitFor, within } from '@testing-library/react'
import { delay, http, HttpResponse } from 'msw'
import { afterEach, expect, test, vi } from 'vitest'

import { renderScreen } from '@/test/renderScreen'
import type { IssueSearchResponse } from '@/types/issue'
import type { MeDaySummary } from '@/types/meOverview'

import { createIssue, createIssueSearchResponse } from '../../../../../e2e/factories/issue.factory'
import MyTasksBody from './MyTasksBody'

type Issue = ReturnType<typeof createIssue>

/** 브라우저 로컬 오늘 yyyy-MM-dd — 서버 「오늘」 이 로컬과 같은 환경을 기본으로 둔다(날짜가 어긋난 사례는 WP-2564 테스트가 따로 만든다). */
function localToday(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** 어제/오늘 요약(WP-1484) — 위젯 맨 위 한 줄. */
const TODAY: MeDaySummary = {
  yesterday: '2026-11-10',
  yesterdayCompleted: 5,
  yesterdayCompletedWithAi: 4,
  yesterdayCompletedOnTime: 5,
  yesterdayCreated: 2,
  today: localToday(),
  overdue: 3,
  oldestOverdueDays: 6,
  dueToday: 2,
  waiting: 4,
}

/** 담당·구독 두 조회를 준다 — 위젯은 둘 다 있어야 분류한다. 어제/오늘 요약은 기본 성공, 'fail' 이면 500. assignedDelay 는 로딩 분기 관찰용(WP-2076), count 는 항목 수별 최소 높이 검증용(WP-2076 후속). */
function renderTasks(assigned: Issue[] | 'fail', watched: Issue[], today: MeDaySummary | 'fail' = TODAY, assignedDelay = 0, count = 5) {
  return renderScreen(<MyTasksBody count={count} />, {
    path: '/',
    handlers: [
      http.get('/api/v1/me/overview/today', () => (today === 'fail' ? HttpResponse.json({}, { status: 500 }) : HttpResponse.json(today))),
      http.get('/api/v1/me/issues', async () => {
        if (assignedDelay > 0) await delay(assignedDelay)
        return assigned === 'fail' ? HttpResponse.json({}, { status: 500 }) : HttpResponse.json(createIssueSearchResponse(assigned) as IssueSearchResponse)
      }),
      http.get('/api/v1/me/watched-issues', () => HttpResponse.json(createIssueSearchResponse(watched))),
    ],
  })
}

test('진행 중 그룹 헤더를 누르면 진행 중 필터가 걸린 할당 조회로 간다', async () => {
  const { user, location } = renderTasks(
    [
      createIssue({ id: 1, number: 1, title: '진행 작업', status: 'IN_PROGRESS' }),
      createIssue({ id: 2, number: 2, title: '미시작 작업', status: 'TODO' }),
    ],
    [],
  )
  await user.click(await screen.findByRole('link', { name: '진행 중 →' }))
  expect(location()).toBe('/me/tasks/assigned?status=IN_PROGRESS')
})

test('막힘 그룹 헤더를 누르면 blocked 필터 조회로 간다', async () => {
  const { user, location } = renderTasks([createIssue({ id: 5, number: 5, title: '막힌 작업', blocked: true })], [])
  await user.click(await screen.findByRole('link', { name: '막힘 →' }))
  expect(location()).toBe('/me/tasks/assigned?blocked=true')
})

test('담당 0건 + 오늘 구독 변동 → 긍정적 빈 상태, 오늘 변동 라인, 헤더에 구독 총량', async () => {
  renderTasks(
    [],
    [createIssue({ id: 20, number: 20, updatedAt: new Date().toISOString() }), createIssue({ id: 21, number: 21, updatedAt: '2026-06-01T00:00:00Z' })],
  )
  const empty = await screen.findByTestId('dash-mytasks-empty')
  expect(empty).toHaveTextContent('지금 손댈 일이 없습니다')
  expect(empty).toHaveTextContent('구독 중 오늘 1건 변동')
  // 변동이 있으면 CTA 는 변동 링크 하나뿐 — 새 이슈 바로 가기는 없다.
  expect(within(empty).queryByRole('link', { name: /새 이슈/ })).toBeNull()
  // 헤더 부제(빈 상태 밖) — 구독 총량.
  expect(screen.getByTestId('dash-mytasks')).toHaveTextContent('구독 중 2건')
})

test('담당 0건 + 오늘 구독 변동 없음 → 빈 상태에 변동 라인이 없다', async () => {
  renderTasks([], [createIssue({ id: 30, number: 30, updatedAt: '2026-06-01T00:00:00Z' })])
  const empty = await screen.findByTestId('dash-mytasks-empty')
  expect(empty).not.toHaveTextContent('변동')
  // 변동이 없어도 빈 상태는 늘 다음 행동(새 이슈)을 보인다.
  expect(within(empty).getAllByRole('link')).toHaveLength(1)
  expect(within(empty).getByRole('link', { name: /새 이슈/ })).toHaveAttribute('href', '/projects')
})

test('담당 조회만 5xx 여도 위젯 전체를 오류+재시도로 보인다(거짓 분류 금지, #205)', async () => {
  renderTasks('fail', [])
  const error = await screen.findByTestId('dash-mytasks-error')
  expect(error).toHaveTextContent('다시 시도')
  expect(screen.queryByTestId('dash-mytasks')).not.toBeInTheDocument()
})

test('맨 위 한 줄에 어제 완료·마감 지남·답변 필요, 누르면 내 작업 개요 탭으로 간다(WP-1484)', async () => {
  const { user, location } = renderTasks([createIssue({ id: 1, number: 1, title: '진행 작업', status: 'IN_PROGRESS' })], [])
  const line = await screen.findByTestId('dash-mytasks-today')
  expect(line).toHaveTextContent('어제 완료 5 · 마감 지남 3 · 답변 필요 4')
  // 아래 줄의 「n건이 나를 기다림」과 겹치지 않게 이 줄엔 「나를 기다림」을 쓰지 않는다.
  expect(line).not.toHaveTextContent('나를 기다림')
  await user.click(line)
  expect(location()).toBe('/me/tasks/overview')
})

// WP-2926 — 헤더 부제의 보조 링크 두 갈래(비빈 「n건이 나를 기다림」·빈 상태 「구독 중 n건」)와 오늘 요약 링크가
// WCAG 2.2 최소 타깃(24×24) 박스 클래스·터치 확장 클래스를 모두 받는지 단언한다. 한 갈래만 고치면 다른 갈래가
// 결함 그대로 남으므로 두 갈래를 각각 확인한다.
test('부제 보조 링크 둘 다 24×24 타깃 클래스와 터치 확장을 받는다(WP-2926)', async () => {
  // 비빈 상태 — 「n건이 나를 기다림」 갈래
  renderTasks([createIssue({ id: 1, number: 1, title: '진행 작업', status: 'IN_PROGRESS' })], [])
  const today = await screen.findByTestId('dash-mytasks-today')
  expect(today).toHaveClass('py-1.5', 'mb-3', 'pointer-coarse:after:-inset-[5px]')
  const waiting = screen.getByRole('link', { name: /^\d+\+?건\s*이 나를 기다림$/ })
  expect(waiting).toHaveClass('min-h-7', 'inline-flex', 'pointer-coarse:after:-inset-[5px]')
  cleanup()

  // 빈 상태 — 「구독 중 n건」 갈래(같은 자리의 다른 마크업). 같은 「구독 중 …」으로 시작하는 빈 상태 안내 링크
  // (「구독 중 오늘 n건 변동 →」)와 겹치지 않게 끝까지 붙은 「n건」으로 끝나는 선택자를 쓴다.
  renderTasks([], [createIssue({ id: 20, number: 20, updatedAt: new Date().toISOString() })])
  await screen.findByTestId('dash-mytasks-today')
  const watched = screen.getByRole('link', { name: /^구독 중 \d+건$/ })
  expect(watched).toHaveClass('min-h-7', 'inline-flex', 'pointer-coarse:after:-inset-[5px]')
  // 리뷰 지적 1 회귀 — 글자가 링크 바로 아래 텍스트로 두면 inline-flex 의 익명 flex 항목이 되어 브라우저 렌더에서
  // 끝 공백(「구독 중 」)이 사라지고 화면이 「구독 중1건」으로 붙는다. 글자 전체를 감싸는 span 을 확인하려면
  // **첫 자식 span 이 글자 전부를 담는지** 봐야 한다 — Link 의 textContent 는 깨진 마크업에서도 같고,
  // element 자식 수는 텍스트 노드를 세지 않아 어느 쪽이든 1이다(jsdom 은 레이아웃이 없어 공백 차이는 못 본다).
  expect(watched.textContent).toBe('구독 중 1건')
  expect(watched.firstElementChild?.tagName).toBe('SPAN')
  expect(watched.firstElementChild?.textContent).toBe('구독 중 1건')
})

test('어제/오늘 요약만 실패하면 그 줄 자리에 실패 안내와 다시 시도를 보이고 목록은 그대로 둔다(WP-2566)', async () => {
  renderTasks([createIssue({ id: 1, number: 1, title: '진행 작업', status: 'IN_PROGRESS' })], [], 'fail')
  expect(await screen.findByRole('link', { name: '진행 중 →' })).toBeInTheDocument()
  const notice = await screen.findByTestId('dash-mytasks-today-error')
  expect(notice).toHaveTextContent('오늘 요약을 불러오지 못했습니다')
  expect(notice).toHaveTextContent('다시 시도')
  // 띠 아래 간격은 부제 링크 터치 확장(HIT_AREA_COARSE_TIGHT, 5px) 이상이어야 한다(WP-2926 리뷰 후속) — mb-1(4px) 회귀를 막는다.
  expect(notice).toHaveClass('mb-2')
  // 안내 줄의 다시 시도 단추는 작게 — 기본 크기면 줄이 커져 위젯 높이를 민다.
  expect(within(notice).getByRole('button', { name: /다시 시도/ })).toHaveClass('h-6')
  expect(screen.queryByTestId('dash-mytasks-today')).not.toBeInTheDocument()
  // 위젯 전체 오류(담당·구독 실패)와는 다르다 — 목록 본문은 남는다.
  expect(screen.queryByTestId('dash-mytasks-error')).not.toBeInTheDocument()
})

// 요약 재시도 테스트 공용 — 담당 1건·구독 0건 목록 응답(요약 핸들러만 테스트가 따로 준다).
const listHandlers = [
  http.get('/api/v1/me/issues', () => HttpResponse.json(createIssueSearchResponse([createIssue({ id: 1, number: 1, title: '진행 작업', status: 'IN_PROGRESS' })]) as IssueSearchResponse)),
  http.get('/api/v1/me/watched-issues', () => HttpResponse.json(createIssueSearchResponse([]))),
]

test('다시 시도하는 동안에도 실패 안내가 유지된다 — 안내가 번쩍 사라지지 않는다(WP-2566·WP-881)', async () => {
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  let calls = 0
  const { user } = renderScreen(<MyTasksBody count={5} />, {
    path: '/',
    handlers: [
      http.get('/api/v1/me/overview/today', async () => {
        calls += 1
        if (calls > 1) await gate
        return HttpResponse.json({}, { status: 500 })
      }),
      ...listHandlers,
    ],
  })
  await screen.findByTestId('dash-mytasks-today-error')
  await user.click(screen.getByRole('button', { name: /다시 시도/ }))
  // 다시 부르는 중(응답 대기) — 안내가 그대로 있고 버튼은 잠긴다.
  await waitFor(() => expect(calls).toBe(2))
  expect(screen.getByTestId('dash-mytasks-today-error')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: /다시 시도/ })).toHaveAttribute('aria-busy', 'true')
  release()
  // 두 번째 500 응답까지 끝난 뒤 테스트를 마친다 — 진행 중 요청이 다음 테스트로 새지 않게.
  await waitFor(() => expect(screen.getByRole('button', { name: /다시 시도/ })).not.toHaveAttribute('aria-busy', 'true'))
})

test('목록과 요약이 함께 실패하면 위젯의 다시 시도가 요약도 다시 받는다(WP-2566 리뷰 후속)', async () => {
  let todayCalls = 0
  const { user } = renderScreen(<MyTasksBody count={5} />, {
    path: '/',
    handlers: [
      http.get('/api/v1/me/overview/today', () => {
        todayCalls += 1
        return HttpResponse.json({}, { status: 500 })
      }),
      http.get('/api/v1/me/issues', () => HttpResponse.json({}, { status: 500 })),
      http.get('/api/v1/me/watched-issues', () => HttpResponse.json(createIssueSearchResponse([]))),
    ],
  })
  await screen.findByTestId('dash-mytasks-error')
  const before = todayCalls
  await user.click(screen.getByRole('button', { name: /다시 시도/ }))
  await waitFor(() => expect(todayCalls).toBeGreaterThan(before))
})

test('요약 실패 뒤 다시 시도가 성공하면 안내가 사라지고 요약 줄이 나타난다(WP-2566)', async () => {
  let fail = true
  const { user } = renderScreen(<MyTasksBody count={5} />, {
    path: '/',
    handlers: [
      http.get('/api/v1/me/overview/today', () => (fail ? HttpResponse.json({}, { status: 500 }) : HttpResponse.json(TODAY))),
      ...listHandlers,
    ],
  })
  await screen.findByTestId('dash-mytasks-today-error')
  fail = false
  await user.click(screen.getByRole('button', { name: /다시 시도/ }))
  expect(await screen.findByTestId('dash-mytasks-today')).toHaveTextContent('마감 지남 3')
  expect(screen.queryByTestId('dash-mytasks-today-error')).not.toBeInTheDocument()
})

test('행 링크는 이름은 제목만, 설명에 이슈 키와 마감을 담는다(WP-1899)', async () => {
  const d = new Date()
  d.setDate(d.getDate() - 1)
  const yesterday = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  renderTasks([createIssue({ id: 7, number: 7, title: '마감 작업', dueDate: yesterday })], [])
  const link = await screen.findByRole('link', { name: '이슈 열기: 마감 작업' })
  expect(link).toHaveAccessibleDescription(/^WP-7 .*지남/)
})

test('meta 가 없는 행은 이슈 키만 설명한다(WP-1899)', async () => {
  renderTasks([createIssue({ id: 8, number: 8, title: '진행 작업', status: 'IN_PROGRESS', dueDate: null })], [])
  const link = await screen.findByRole('link', { name: '이슈 열기: 진행 작업' })
  expect(link).toHaveAccessibleDescription('WP-8')
})

test('구독 행 링크는 설명에 이슈 키와 변동 상대 시각을 담는다(WP-1899)', async () => {
  // 담당 0건이면 빈 상태라 구독 행이 안 그려진다 — 담당 1건을 함께 둔다.
  const threeHoursAgo = new Date(Date.now() - 3 * 3600_000).toISOString()
  renderTasks(
    [createIssue({ id: 1, number: 1, title: '담당 작업', status: 'IN_PROGRESS' })],
    [createIssue({ id: 9, number: 9, title: '구독 작업', updatedAt: threeHoursAgo })],
  )
  const link = await screen.findByRole('link', { name: '이슈 열기: 구독 작업' })
  expect(link).toHaveAccessibleDescription(/^WP-9 .+/)
  expect(link.getAttribute('aria-describedby')?.split(' ')).toHaveLength(2)
})

// ── WP-2076 · 리뷰 후속 — 「내 작업」 본문 최소 높이는 로딩 스켈레톤에만 쓴다 ──────────
// 로딩 스켈레톤은 격리 스택 실측 표(3→220·5→260·10→470px)로 자리를 맞추고, 데이터·오류·미리 보기 분기는
// 자연 높이를 그대로 둔다 — count 표를 데이터 도착 뒤에도 남기면 count 10 에 항목이 적을 때 ~250px 의
// 빈 자리가 늘 남기 때문이다(리뷰 후속 ①·미리 보기는 ②).
test('최소 높이는 로딩 스켈레톤에만 걸리고 데이터·오류·미리 보기는 자연 높이를 쓴다 (WP-2076 · CLS)', async () => {
  const one = [createIssue({ id: 1, number: 1, title: '진행 작업', status: 'IN_PROGRESS' })]
  // 1) count=5 기본 — 로딩 260, 데이터는 minHeight 없음
  renderTasks(one, [], TODAY, 1500)
  const loading = await screen.findByLabelText('불러오는 중')
  // role="status" — role 없는 div 의 aria-label 은 AT 가 무시할 수 있어 라이브 리전임을 role 로 밝힌다(WP-2076 리뷰).
  // 로딩 div 와 데이터 div 는 같은 host 노드를 React 가 속성만 갈아끼우므로 데이터 도착 전에 단언한다.
  expect(loading).toHaveAttribute('role', 'status')
  expect((loading as HTMLElement).style.minHeight).toBe('260px')
  const data = await screen.findByTestId('dash-mytasks')
  expect((data as HTMLElement).style.minHeight).toBe('')
  // Ruling: brief 테스트는 렌더 사이 정리를 가정했지만 RTL cleanup 은 afterEach 에서만 돈다 —
  // 한 테스트 안 멀티 렌더는 repo 패턴대로 사이에 cleanup 을 명시한다(잔재 컨테이너가 뒤 step 매칭을 흐리지 않게).
  cleanup()
  // 2) count=3 — 로딩 220 (3행 실측 200 보다 큰 빈 상태 220 하한), 데이터는 자연 높이
  renderTasks(one, [], TODAY, 1500, 3)
  expect((await screen.findByLabelText('불러오는 중') as HTMLElement).style.minHeight).toBe('220px')
  expect((await screen.findByTestId('dash-mytasks') as HTMLElement).style.minHeight).toBe('')
  // 렌더 사이마다 정리(위 ruling) — 다음 단계가 이전 컨테이너를 다시 잡지 않게.
  cleanup()
  // 3) count=10 — 로딩 스켈레톤만 470 으로 크고, 데이터는 실제 행 수만큼만 차지한다(빈 자리 없음)
  renderTasks(one, [], TODAY, 1500, 10)
  expect((await screen.findByLabelText('불러오는 중') as HTMLElement).style.minHeight).toBe('470px')
  expect((await screen.findByTestId('dash-mytasks') as HTMLElement).style.minHeight).toBe('')
  cleanup()
  // 4) count=4 — 표 밖(설정 화이트리스트 밖) 값은 기본값 5(260) 로 폴백한다
  renderTasks(one, [], TODAY, 1500, 4)
  expect((await screen.findByLabelText('불러오는 중') as HTMLElement).style.minHeight).toBe('260px')
  cleanup()
  // 5) 오류 분기 — minHeight 없음(오류도 로딩이 끝난 뒤의 분기라 자연 높이)
  renderTasks('fail', [])
  const errorWrap = await screen.findByTestId('dash-mytasks-body')
  expect(errorWrap.style.minHeight).toBe('')
  expect(within(errorWrap).getByTestId('dash-mytasks-error')).toBeInTheDocument()
  cleanup()
  // 6) 미리 보기(위젯 추가 모달) — previewData 면 로딩이 없어 최소 높이가 아예 들어가지 않는다(리뷰 후속 ②)
  renderScreen(<MyTasksBody count={10} previewData={{ assigned: createIssueSearchResponse(one) as IssueSearchResponse, watched: createIssueSearchResponse([]) }} />, {
    path: '/',
    handlers: [],
  })
  expect((await screen.findByTestId('dash-mytasks') as HTMLElement).style.minHeight).toBe('')
})

// WP-2564 — 요약의 「오늘 마감」과 같은 서버(워크스페이스) 「오늘」 로 분류한다. 로컬 12-08 정오·서버 오늘 12-09.
afterEach(() => vi.useRealTimers())

/** 로컬은 12-08, 서버 오늘은 12-09 — 12-08 마감 이슈는 서버 기준 「지남」이다. todayDelay 는 서버 오늘 응답 지연(ms). */
function renderSkewed(todayDelay = 0, watchedItems: ReturnType<typeof createIssue>[] = [], assignedItems?: ReturnType<typeof createIssue>[]) {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 11, 8, 12, 0, 0))
  return renderScreen(<MyTasksBody count={5} />, {
    path: '/',
    handlers: [
      http.get('/api/v1/me/overview/today', async () => {
        if (todayDelay > 0) await delay(todayDelay)
        return HttpResponse.json({ ...TODAY, yesterday: '2026-12-08', today: '2026-12-09' })
      }),
      http.get('/api/v1/me/issues', () => HttpResponse.json(createIssueSearchResponse(assignedItems ?? [createIssue({ id: 1, number: 1, title: '어제 마감', dueDate: '2026-12-08', status: 'TODO' })]))),
      http.get('/api/v1/me/watched-issues', () => HttpResponse.json(createIssueSearchResponse(watchedItems))),
    ],
  })
}

test('서버 오늘(12-09)이 로컬(12-08)보다 앞서면 12-08 마감 행은 「지남」이고 마감 그룹 링크 상한은 서버 오늘+1 이다', async () => {
  const { user, location } = renderSkewed()
  const link = await screen.findByRole('link', { name: '이슈 열기: 어제 마감' })
  // 로컬 기준이면 「오늘」 — 요약 주의 행의 「마감 지남」과 같은 분류여야 한다.
  expect(link).toHaveAccessibleDescription(/지남/)
  await user.click(screen.getByRole('link', { name: '마감 임박 →' }))
  expect(location()).toBe('/me/tasks/assigned?dueTo=2026-12-10')
})

test('서버 오늘이 로컬보다 앞서도 구독 이슈의 「오늘 변동」은 로컬 오늘(12-08) 갱신분으로 센다', async () => {
  // 담당 0건 → 빈 상태 CTA 가 「구독 중 오늘 N건 변동」이어야 한다(서버 기준일 12-09 와 섞어 비교하면 0건이 돼 「새 이슈」가 된다).
  renderSkewed(0, [createIssue({ id: 7, number: 7, title: '구독 이슈', status: 'IN_PROGRESS', updatedAt: new Date(2026, 11, 8, 9, 0, 0).toISOString() })], [])
  expect(await screen.findByRole('link', { name: /구독 중 오늘 1건 변동/ })).toBeInTheDocument()
})

test('서버 오늘 응답 전에는 로컬 날짜로 행을 먼저 그리지 않고 로딩을 보인다(값 점프 없음)', async () => {
  renderSkewed(300)
  expect(await screen.findByRole('status', { name: '불러오는 중' })).toBeInTheDocument()
  // 이슈 응답은 이미 왔어도 서버 오늘이 올 때까지 행(로컬 기준 「오늘」)이 보이지 않는다.
  await new Promise((r) => setTimeout(r, 100))
  expect(screen.queryByRole('link', { name: '이슈 열기: 어제 마감' })).toBeNull()
  const link = await screen.findByRole('link', { name: '이슈 열기: 어제 마감' })
  expect(link).toHaveAccessibleDescription(/지남/)
})

// WP-2930: 부제 「n건이 나를 기다림」은 담당 목록 한 페이지(50)가 아니라 서버 총수를 보인다.
function fiftyAssigned(): Issue[] {
  return Array.from({ length: 50 }, (_, i) => createIssue({ id: i + 1, number: i + 1, title: `담당 ${i + 1}`, status: 'IN_PROGRESS' }))
}

function renderPagedTasks(today: MeDaySummary) {
  return renderScreen(<MyTasksBody count={5} />, {
    path: '/',
    handlers: [
      http.get('/api/v1/me/overview/today', () => HttpResponse.json(today)),
      http.get('/api/v1/me/issues', () => HttpResponse.json(createIssueSearchResponse(fiftyAssigned(), 'next-cursor'))),
      http.get('/api/v1/me/watched-issues', () => HttpResponse.json(createIssueSearchResponse([]))),
    ],
  })
}

test('담당이 한 페이지(50)보다 많으면 서버 총수 202 를 부제에 보인다(WP-2930)', async () => {
  renderPagedTasks({ ...TODAY, assignedOpen: 202 })
  await waitFor(() => expect(screen.getByTestId('dash-mytasks')).toHaveTextContent('202건이 나를 기다림'))
})

test('서버 총수가 없으면(옛 서버) 목록 길이에 + 를 붙여 「50+건」 으로 보인다(WP-2930)', async () => {
  renderPagedTasks(TODAY)
  await waitFor(() => expect(screen.getByTestId('dash-mytasks')).toHaveTextContent('50+건이 나를 기다림'))
})
