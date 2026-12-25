// 타임라인 화면 — 페이지 테스트(WP-971, WP-980).
// 진입 이동·일정 미정 배치 payload·줌 토글·필터(아바타 스택·facet → URL·검색 쿼리)·상태 목록 관문(로딩·실패·다시 시도)은
// 브라우저 없이 판정되므로 e2e/pages/projects/timeline.spec.ts·timeline-avatar-filter.spec.ts 에서 옮겼다.
// 간트 막대 기하·끌기·스크롤·오늘선 위치는 E2E(@layout·@input)에 남는다.
// 타임라인 화면(TimelinePage)만 renderScreen 으로 띄운다 — 앱 셸·인증 부팅은 건너뛴다(WP-1002).
// 프로젝트 홈 헤더 링크로 타임라인 화면에 들어가는 1건만 라우트 트리가 필요해 renderPage 로 남긴다.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { delay, http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from 'vitest'

import TimelinePage from '@/pages/projects/timeline/TimelinePage'
import { atRoute } from '@/test/kits/projects/atRoute'
import { expectToggleLook } from '@/test/kits/projects/listBoard'
import { InProjectTabs } from '@/test/kits/projects/projectTabs'
import { API, cycle, holdGanttResize, KEY, milestone, resizeGantt, stubCanvas, timelineApi } from '@/test/kits/projects/timeline'
import { shellHandlers } from '@/test/msw/baseHandlers'
import { nextFrames } from '@/test/nextFrames'
import { PAGE_LOAD_TIMEOUT, renderPage } from '@/test/renderPage'
import { renderScreen } from '@/test/renderScreen'

import { createIssue } from '../../../e2e/factories/issue.factory'
import { createMember } from '../../../e2e/factories/project.factory'
import { inServerOrder, withCustomStatuses } from '../../../e2e/factories/projectStatus.factory'

stubCanvas()

const MEMBERS = [
  createMember({ userId: 2, name: '김개발', username: 'kim@example.com' }),
  createMember({ userId: 3, name: '이테스트', username: 'lee@example.com', role: 'MEMBER' }),
]
// 기본 기간(활성 사이클 7)은 사이클 소속으로 거르므로(WP-1330) 기본 이슈는 사이클 7 에 든다.
const IN_CYCLE_7 = [{ id: 7, name: '사이클 7', status: 'ACTIVE' }]
const ISSUES = [
  createIssue({ number: 1, title: '기간 이슈', startDate: '2026-07-01', dueDate: '2026-07-05', cycles: IN_CYCLE_7 }),
  createIssue({ number: 2, title: '마감일만 이슈', dueDate: '2026-07-10', cycles: IN_CYCLE_7 }),
]
/** E2E setupTimelineStubs 와 같은 기본 화면 — 활성 사이클 1개·마일스톤 1개·멤버 2명. */
function defaultApi(over: Parameters<typeof timelineApi>[0] = {}) {
  return timelineApi({ issues: ISSUES, members: MEMBERS, cycles: [cycle({})], milestones: [milestone({})], ...over })
}

/** 타임라인 화면만 띄운다 — 화면이 부르는 부가 조회는 shellHandlers 의 빈 기본값이 받는다. */
function renderTimeline(path: string, handlers: NonNullable<Parameters<typeof renderScreen>[1]>['handlers'] = []) {
  return renderScreen(atRoute('/projects/:key/timeline', <InProjectTabs><TimelinePage /></InProjectTabs>), { path, handlers: [...handlers, ...shellHandlers] })
}

/** 간트가 그려질 때까지 기다린다. */
async function openTimeline(path = `/projects/${KEY}/timeline`, api = defaultApi(), extra: { handlers?: Parameters<typeof renderTimeline>[1] } = {}) {
  const view = renderTimeline(path, [...(extra.handlers ?? []), ...api.handlers])
  await screen.findByTestId('timeline-gantt')
  return { ...view, api }
}

/** 켜진 토글 모양(TOGGLE_ON) — aria-pressed 와 primary 테두리·글자·배경 클래스를 함께 본다(E2E expectToggle 과 같은 기준). */
function expectToggle(el: HTMLElement, on: boolean) {
  expect(el).toHaveAttribute('aria-pressed', String(on))
  for (const cls of ['text-primary', 'border-primary/50', 'bg-primary/10']) {
    if (on) expect(el).toHaveClass(cls)
    else expect(el).not.toHaveClass(cls)
  }
}

describe('타임라인 — 진입 (라우트 트리)', () => {
  // 프로젝트 화면의 「타임라인」 탭이 타임라인 라우트로 이어지는지(WP-1477 — 머리 링크가 탭으로 바뀌었다).
  test('프로젝트 화면의 타임라인 탭으로 들어간다', async () => {
    const api = defaultApi()
    const { user, location } = renderPage(`/projects/${KEY}`, {
      handlers: [...api.handlers, http.get(`${API}/views`, () => HttpResponse.json([]))],
    })
    // 탭 줄은 nav「프로젝트 탭」 안 페이지 이동 링크(ARIA 탭 패턴 아님, WP-1477).
    const nav = await screen.findByRole('navigation', { name: '프로젝트 탭' }, { timeout: PAGE_LOAD_TIMEOUT })
    const tab = within(nav).getByRole('link', { name: '타임라인' })
    // 머리의 보조 링크는 Button asChild 로 링크 하나다 — 링크 안에 버튼을 중첩하지 않는다(WP-1415·WP-1435 회귀 방지).
    const header = screen.getByTestId('page-header')
    expect(within(header).getByRole('link', { name: '설정' })).toHaveAttribute('href', `/projects/${KEY}/settings`)
    expect(within(header).queryByRole('button', { name: '설정' })).not.toBeInTheDocument()
    expect(tab).toHaveAttribute('href', `/projects/${KEY}/timeline`)
    await user.click(tab)
    expect(await screen.findByTestId('timeline-page', {}, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument()
    expect(location()).toMatch(new RegExp(`^/projects/${KEY}/timeline`))
  })
})

describe('타임라인 — 줌', () => {
  // 줌 버튼은 켜진 것 하나만 TOGGLE_ON(WP-368) — 기본 「주」, 「월」을 누르면 표시가 옮겨 간다.
  test('주/월 줌 토글 — 켜진 버튼만 눌림 표시', async () => {
    const { user } = await openTimeline()
    const week = screen.getByRole('button', { name: '주' })
    const month = screen.getByRole('button', { name: '월' })
    expectToggle(week, true)
    expectToggle(month, false)
    await user.click(month)
    expectToggle(month, true)
    expectToggle(week, false)
  })

  // 고른 보기 단위는 사용자·워크스페이스별 localStorage(timeline.zoom:…)에 담기고(WP-889), 다시 열면 그 보기로 시작한다 —
  // E2E 는 reload 로 보던 것을 페이지 테스트가 저장값 단언과 다시 띄우기로 지킨다.
  test('고른 보기 단위는 저장되고 다시 열면 그 보기로 시작한다', async () => {
    const { user, unmount } = await openTimeline()
    const zoomKey = () => Object.keys(window.localStorage).find((k) => k.startsWith('timeline.zoom:'))
    expect(zoomKey()).toBeUndefined()
    await user.click(screen.getByRole('button', { name: '일' }))
    expectToggle(screen.getByRole('button', { name: '일' }), true)
    expect(window.localStorage.getItem(zoomKey()!)).toBe('day')

    unmount()
    await openTimeline()
    expectToggle(screen.getByRole('button', { name: '일' }), true)
    expectToggle(screen.getByRole('button', { name: '주' }), false)
  })
})

describe('타임라인 — 사이클 칸 (WP-1642)', () => {
  // 사이클 띠는 간트 위 「사이클」 칸에 그린다 — 사이클이 없으면 칸 자체를 그리지 않는다(빈 칸이 간트 세로 공간을 먹지 않게).
  test('사이클이 없으면 사이클 칸이 없다', async () => {
    await openTimeline(`/projects/${KEY}/timeline?period=all`, defaultApi({ cycles: [] }))
    expect(screen.queryByTestId('cycle-lane')).not.toBeInTheDocument()
    expect(screen.queryByTestId('timeline-cycle-band')).not.toBeInTheDocument()
  })

  test('사이클이 있으면 사이클 칸에 「사이클」 라벨·구분선과 사이클 띠가 들어 있다', async () => {
    await openTimeline(`/projects/${KEY}/timeline?period=all`)
    const lane = screen.getByTestId('cycle-lane')
    expect(within(lane).getByText('사이클')).toBeInTheDocument()
    expect(within(lane).getByTestId('cycle-lane-divider')).toBeInTheDocument()
    expect(within(lane).getByTestId('timeline-cycle-band')).toHaveTextContent('사이클 7')
  })
})

describe('타임라인 — 첫 진입 스크롤 (WP-3452)', () => {
  // 일정(7월 초)이 짧고 오늘(12월)이 축 밖인 조건 — 폭을 재기 전에 스크롤을 걸면 축 밖에 남아 눈금·화살표가 비었다.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-24T03:00:00Z') })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  const root = () => screen.getByTestId('timeline-gantt').querySelector<HTMLElement>('.timeline-gantt-root')!

  test('차트 폭을 늦게 재도 눈금이 그려진다', async () => {
    const release = holdGanttResize()
    onTestFinished(release)
    await openTimeline(`/projects/${KEY}/timeline?period=all`)
    await nextFrames()
    expect(root()).not.toHaveAttribute('data-scroll-seq')

    release()
    await waitFor(() => expect(root()).toHaveAttribute('data-scroll-seq'))
    expect(root().querySelectorAll('.wx-scale .wx-cell').length).toBeGreaterThan(0)
  })

  // 간트 칸이 좁으면 SVAR 가 목록만 띄워 차트 폭을 0 으로 잰다 — 이때 걸면 실제 폭이 재져도 축 밖에 남을 수 있다.
  test('좁아서 차트가 숨어 있으면 기다렸다가 차트가 펴질 때 스크롤한다', async () => {
    onTestFinished(() => resizeGantt(null))
    resizeGantt(600)
    await openTimeline(`/projects/${KEY}/timeline?period=all`)
    await nextFrames()
    expect(root()).not.toHaveAttribute('data-scroll-seq')

    act(() => resizeGantt(1200))
    await waitFor(() => expect(root()).toHaveAttribute('data-scroll-seq'))
  })

  test('폭이 다시 재져도 걸 날짜가 없으면 다시 스크롤하지 않는다', async () => {
    onTestFinished(() => resizeGantt(null))
    await openTimeline(`/projects/${KEY}/timeline?period=all`)
    await waitFor(() => expect(root()).toHaveAttribute('data-scroll-seq'))
    const seq = root().getAttribute('data-scroll-seq')

    act(() => resizeGantt(900))
    await nextFrames()
    expect(root()).toHaveAttribute('data-scroll-seq', seq)
  })
})

describe('타임라인 — 일정 미정 섹션', () => {
  // 마감일 없는 이슈는 접힌 「일정 미정」에 모이고, 배치하면 오늘~+7일(시작일이 있으면 마감만 시작일+7일)을 PATCH 한다(WP-483).
  test('접이식 목록 — 배치하면 7일 기간을, 시작일만 있으면 마감일만 보낸다', async () => {
    const patches: { n: string; body: unknown }[] = []
    const api = defaultApi({
      issues: [
        ISSUES[0],
        createIssue({ number: 5, title: '미정 이슈A' }),
        createIssue({ number: 6, title: '미정 이슈B', startDate: '2026-07-20' }),
      ],
    })
    // 기간은 「전체」 — 기본(활성 사이클)은 사이클 소속으로 걸러 사이클 없는 미정 이슈가 숨는다(WP-1330). 이 테스트는 배치 동작만 본다.
    const { user } = await openTimeline(`/projects/${KEY}/timeline?period=all`, api, {
      handlers: [
        http.patch(`${API}/issues/:n`, async ({ request, params }) => {
          patches.push({ n: String(params.n), body: await request.json() })
          return HttpResponse.json(createIssue({ number: Number(params.n) }))
        }),
      ],
    })
    const section = screen.getByTestId('unscheduled-section')
    expect(within(section).getByText('일정 미정 (2)')).toBeInTheDocument()
    // 접힘 — 행이 보이지 않는다.
    expect(screen.getByTestId('unscheduled-row-5')).not.toBeVisible()
    await user.click(section.querySelector('summary')!)
    expect(screen.getByTestId('unscheduled-row-5')).toBeVisible()
    expect(screen.getByTestId('unscheduled-row-6')).toBeVisible()

    await user.click(screen.getByTestId('unscheduled-schedule-5'))
    await waitFor(() => expect(patches).toHaveLength(1))
    const body = patches[0].body as { startDate: string; dueDate: string }
    expect(patches[0].n).toBe('5')
    expect(body.startDate).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect((new Date(body.dueDate).getTime() - new Date(body.startDate).getTime()) / 86_400_000).toBe(7)

    await user.click(screen.getByTestId('unscheduled-schedule-6'))
    await waitFor(() => expect(patches[1]).toEqual({ n: '6', body: { dueDate: '2026-07-27' } }))
  })
})

describe('타임라인 — 사이클 소속 거름 (WP-1330)', () => {
  // 사이클 선택지는 날짜 겹침이 아니라 소속으로 거른다 — 날짜는 사이클 7 기간 안이어도 사이클 8·미배정 이슈는 숨는다.
  // 「사이클 없음」은 사이클이 없는 이슈만, 기간 제한 없이. 날짜 없는 이슈는 「일정 미정」 행(unscheduled-row-N)으로 확인한다.
  const inCycle = (id: number) => [{ id, name: `사이클 ${id}`, status: 'ACTIVE' }]
  const CYCLE_ISSUES = [
    createIssue({ number: 11, title: '사이클7 막대', startDate: '2026-07-02', dueDate: '2026-07-04', cycles: inCycle(7) }),
    createIssue({ number: 12, title: '사이클8 막대', startDate: '2026-07-02', dueDate: '2026-07-04', cycles: inCycle(8) }),
    createIssue({ number: 13, title: '미배정 막대', startDate: '2026-07-02', dueDate: '2026-07-04' }),
    createIssue({ number: 21, title: '사이클7 미정', cycles: inCycle(7) }),
    createIssue({ number: 22, title: '사이클8 미정', cycles: inCycle(8) }),
    createIssue({ number: 23, title: '미배정 미정' }),
  ]
  const cycleApi = () =>
    defaultApi({
      issues: CYCLE_ISSUES,
      cycles: [cycle({}), cycle({ id: 8, name: '사이클 8', status: 'COMPLETED', startDate: '2026-06-01', endDate: '2026-06-14' })],
    })
  const gantt = () => screen.getByTestId('timeline-gantt')
  // 「에픽 없음」 묶음은 접혀 시작한다 — 하위 막대 제목이 그리드에 보이게 펼친 상태로 연다.
  beforeEach(() => window.localStorage.setItem(`timeline-expanded:${KEY}`, JSON.stringify(['no-epic'])))
  const unscheduledRows = () =>
    [...document.querySelectorAll('[data-testid^="unscheduled-row-"]')].map((el) => el.getAttribute('data-testid'))

  test('사이클을 고르면 다른 사이클·미배정 이슈가 숨고, 「사이클 없음」은 미배정만 남는다', async () => {
    const { user, location } = await openTimeline(`/projects/${KEY}/timeline?period=all`, cycleApi())
    await waitFor(() => expect(gantt()).toHaveTextContent('사이클8 막대'))
    expect(unscheduledRows()).toHaveLength(3)

    await user.click(screen.getByTestId('timeline-period-trigger'))
    await user.click(await screen.findByTestId('timeline-period-option-cycle-7'))
    await waitFor(() => expect(location()).toMatch(/period=cycle-7/))
    await waitFor(() => expect(gantt()).not.toHaveTextContent('사이클8 막대'))
    expect(gantt()).toHaveTextContent('사이클7 막대')
    expect(gantt()).not.toHaveTextContent('미배정 막대')
    expect(unscheduledRows()).toEqual(['unscheduled-row-21'])

    await user.click(screen.getByTestId('timeline-period-trigger'))
    const noCycle = await screen.findByTestId('timeline-period-option-no-cycle')
    expect(noCycle).toHaveTextContent('사이클 없음')
    await user.click(noCycle)
    await waitFor(() => expect(location()).toMatch(/period=no-cycle/))
    await waitFor(() => expect(gantt()).toHaveTextContent('미배정 막대'))
    expect(gantt()).not.toHaveTextContent('사이클7 막대')
    expect(gantt()).not.toHaveTextContent('사이클8 막대')
    expect(unscheduledRows()).toEqual(['unscheduled-row-23'])
    expect(screen.getByTestId('timeline-period-trigger')).toHaveTextContent('사이클 없음')
  })

  // 빈 상태(WP-1330 리뷰) — 사이클 선택지는 사이클 문구, 날짜 없는 소속 이슈가 「일정 미정」에 있으면 빈 상태를 띄우지 않는다.
  test('사이클에 속한 이슈가 없으면 사이클 문구의 빈 상태, 「사이클 없음」도 그 문구', async () => {
    const api = defaultApi({
      issues: [createIssue({ number: 11, title: '사이클7 막대', startDate: '2026-07-02', dueDate: '2026-07-04', cycles: inCycle(7) })],
      cycles: [cycle({}), cycle({ id: 9, name: '빈 사이클', status: 'PLANNED', startDate: '2026-08-01', endDate: '2026-08-14' })],
    })
    const { user } = await openTimeline(`/projects/${KEY}/timeline?period=cycle-9`, api)
    const empty = await screen.findByTestId('timeline-period-empty')
    expect(empty).toHaveTextContent('이 사이클에 속한 이슈가 없습니다')
    expect(empty).toHaveTextContent('다른 사이클이나 「전체」를 골라 보세요')
    await user.click(screen.getByTestId('timeline-period-trigger'))
    await user.click(await screen.findByTestId('timeline-period-option-no-cycle'))
    await waitFor(() => expect(screen.getByTestId('timeline-period-empty')).toHaveTextContent('사이클에 속하지 않은 이슈가 없습니다'))
  })

  test('사이클 이슈가 날짜 없이 「일정 미정」에만 있으면 빈 상태를 띄우지 않는다', async () => {
    const api = defaultApi({
      issues: [
        createIssue({ number: 21, title: '사이클7 미정', cycles: inCycle(7) }),
        createIssue({ number: 13, title: '미배정 막대', startDate: '2026-07-02', dueDate: '2026-07-04', cycles: [] }),
      ],
    })
    await openTimeline(`/projects/${KEY}/timeline?period=cycle-7`, api)
    await screen.findByTestId('unscheduled-row-21')
    expect(screen.queryByTestId('timeline-period-empty')).not.toBeInTheDocument()
  })

  test('기본(활성 사이클)도 소속으로 거른다', async () => {
    await openTimeline(`/projects/${KEY}/timeline`, cycleApi())
    await waitFor(() => expect(gantt()).toHaveTextContent('사이클7 막대'))
    expect(gantt()).not.toHaveTextContent('사이클8 막대')
    expect(gantt()).not.toHaveTextContent('미배정 막대')
    expect(unscheduledRows()).toEqual(['unscheduled-row-21'])
  })
})

describe('타임라인 — 조회 기간 (WP-247)', () => {
  // 「이번 분기」는 오늘 날짜로 정해지므로 오늘을 사이클 7 기간(7/1~7/14) 안으로 고정한다. 타이머는 건드리지 않고 Date 만 가짜로 한다.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-07-08T03:00:00Z') })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  const PAST = [{ id: 6, name: '사이클 6', status: 'COMPLETED' }]
  const periodIssues = () => [
    createIssue({ number: 40, title: '이번 막대', startDate: '2026-07-02', dueDate: '2026-07-06', cycles: IN_CYCLE_7 }),
    createIssue({ number: 50, title: '지난 막대', startDate: '2026-06-02', dueDate: '2026-06-09', cycles: PAST }),
  ]
  const periodCycles = () => [
    cycle({ id: 6, name: '사이클 6', status: 'COMPLETED', startDate: '2026-06-01', endDate: '2026-06-14' }),
    cycle({}),
  ]
  const gantt = () => screen.getByTestId('timeline-gantt')
  const trigger = () => screen.getByTestId('timeline-period-trigger')
  // 「에픽 없음」 묶음은 접혀 시작하므로 펼친 채 열어 막대 제목이 그리드에 보이게 한다.
  beforeEach(() => window.localStorage.setItem(`timeline-expanded:${KEY}`, JSON.stringify(['no-epic'])))

  // 사이클 응답 전에는 기간을 모르므로 거르지 않은 목록을 비추지 않는다 — 로딩 표시만 보이고 간트는 그리지 않는다.
  test('사이클 응답 전에는 로딩만 보이고 간트(거르지 않은 목록)를 그리지 않는다', async () => {
    const api = defaultApi({ issues: periodIssues(), cycles: periodCycles() })
    const slowCycles = http.get(`${API}/cycles`, async () => {
      await delay(300)
      return HttpResponse.json(periodCycles())
    })
    renderTimeline(`/projects/${KEY}/timeline`, [slowCycles, ...api.handlers])
    expect(await screen.findByTestId('timeline-period-loading')).toBeInTheDocument()
    expect(screen.queryByTestId('timeline-gantt')).not.toBeInTheDocument()
    await screen.findByTestId('timeline-gantt')
    expect(screen.queryByTestId('timeline-period-loading')).not.toBeInTheDocument()
    await waitFor(() => expect(gantt()).toHaveTextContent('이번 막대'))
    expect(gantt()).not.toHaveTextContent('지난 막대')
  })

  // 드롭다운 — 트리거 라벨·켜짐 모양, 선택지의 완료됨 표기·선택 행 표시(클래스), 사이클·이번 분기·전체·기본 되돌리기가 주소·목록·라벨에 반영된다.
  // 선택 행의 계산된 배경색(popover 위 구분)은 jsdom 이 못 풀어 E2E(timeline-period.spec.ts @layout)에 남는다.
  test('드롭다운 — 라벨이 늘 보이고, 사이클·이번 분기·전체·기본 되돌리기가 주소·목록·라벨을 바꾼다', async () => {
    const { user, location } = await openTimeline(`/projects/${KEY}/timeline`, defaultApi({ issues: periodIssues(), cycles: periodCycles() }))
    expect(trigger()).toHaveTextContent('사이클 7 · 7/1–7/14')
    // WP-368 — 조회 기간 트리거는 항상 켜진 필터라 TOGGLE_ON 모양(aria-pressed 없음).
    expectToggleLook(trigger(), true)
    await waitFor(() => expect(gantt()).toHaveTextContent('이번 막대'))
    expect(gantt()).not.toHaveTextContent('지난 막대')

    await user.click(trigger())
    const pop = await screen.findByTestId('timeline-period-popover')
    const active = within(pop).getByTestId('timeline-period-option-active')
    const done = within(pop).getByTestId('timeline-period-option-cycle-6')
    expect(active).toHaveAttribute('aria-pressed', 'true')
    expect(done).toHaveAttribute('aria-pressed', 'false')
    expect(done).toHaveTextContent('완료됨')
    // WP-368 — 현재 기간 행만 선택 전용 표시(막대 + bg-selected).
    expect(active).toHaveClass('bg-selected', 'selection-bar')
    expect(done).not.toHaveClass('bg-selected')
    expect(done).not.toHaveClass('selection-bar')
    await user.click(done)
    await waitFor(() => expect(location()).toMatch(/period=cycle-6/))
    await waitFor(() => expect(gantt()).toHaveTextContent('지난 막대'))
    expect(gantt()).not.toHaveTextContent('이번 막대')
    expect(trigger()).toHaveTextContent('사이클 6')

    // 이번 분기(오늘 7/8 → 3분기) — 6월 막대는 빠지고 7월 막대는 보인다.
    await user.click(trigger())
    await user.click(await screen.findByTestId('timeline-period-option-quarter'))
    await waitFor(() => expect(location()).toMatch(/period=quarter/))
    await waitFor(() => expect(trigger()).toHaveTextContent('이번 분기 · 7/1–9/30'))
    await waitFor(() => expect(gantt()).toHaveTextContent('이번 막대'))
    expect(gantt()).not.toHaveTextContent('지난 막대')

    await user.click(trigger())
    await user.click(await screen.findByTestId('timeline-period-option-all'))
    await waitFor(() => expect(location()).toMatch(/period=all/))
    await waitFor(() => expect(gantt()).toHaveTextContent('지난 막대'))
    expect(gantt()).toHaveTextContent('이번 막대')
    expect(trigger()).toHaveTextContent('전체')

    // 「활성 사이클」을 다시 고르면 기본 기간이라 period 가 주소에서 빠진다.
    await user.click(trigger())
    await user.click(await screen.findByTestId('timeline-period-option-active'))
    await waitFor(() => expect(location()).not.toMatch(/period=/))
    await waitFor(() => expect(gantt()).not.toHaveTextContent('지난 막대'))
    expect(trigger()).toHaveTextContent('사이클 7')
  })

  // 직접 지정 — 시작 > 종료면 오류와 비활성, 고치면 오류가 비고 적용하면 period=range:… 로 저장된다.
  test('직접 지정 — 시작 > 종료면 적용할 수 없고, 적용하면 range 로 저장된다', async () => {
    const { user, location } = await openTimeline(`/projects/${KEY}/timeline`, defaultApi({ issues: periodIssues(), cycles: periodCycles() }))
    await user.click(trigger())
    fireEvent.change(await screen.findByTestId('period-range-from'), { target: { value: '2026-06-01' } })
    fireEvent.change(screen.getByTestId('period-range-to'), { target: { value: '2026-05-20' } })
    expect(screen.getByTestId('period-range-apply')).toBeDisabled()
    expect(screen.getByTestId('period-range-error')).toHaveTextContent('시작일이 종료일보다 늦어요')
    fireEvent.change(screen.getByTestId('period-range-to'), { target: { value: '2026-06-30' } })
    // 안내 리전은 polite 안내가 읽히도록 늘 두고 글자만 비운다(WP-1934).
    expect(screen.getByTestId('period-range-error')).toBeEmptyDOMElement()
    expect(screen.getByTestId('period-range-apply')).toBeEnabled()
    await user.click(screen.getByTestId('period-range-apply'))
    await waitFor(() => expect(decodeURIComponent(location())).toMatch(/period=range:2026-06-01~2026-06-30/))
    expect(trigger()).toHaveTextContent('6/1–6/30')
    await waitFor(() => expect(gantt()).toHaveTextContent('지난 막대'))
    expect(gantt()).not.toHaveTextContent('이번 막대')
  })

  // 활성 사이클이 없으면 가장 가까운 예정 사이클로 보고, 이유를 트리거 title·팝오버 맨 위에 알린다.
  test('활성 사이클이 없으면 대체 기간 라벨과 안내 툴팁', async () => {
    const note = '활성 사이클이 없어 가장 가까운 예정 사이클로 봅니다'
    const api = defaultApi({ cycles: [cycle({ id: 3, name: '사이클 3', status: 'PLANNED', startDate: '2026-07-15', endDate: '2026-07-28' })] })
    const { user } = await openTimeline(`/projects/${KEY}/timeline`, api)
    expect(trigger()).toHaveTextContent('사이클 3 (예정)')
    expect(trigger()).toHaveAttribute('title', `${trigger().textContent}\n${note}`)
    await user.click(trigger())
    expect(await screen.findByTestId('timeline-period-fallback-note')).toHaveTextContent(note)
    expect(screen.getByTestId('timeline-period-option-cycle-3')).toHaveTextContent('사이클 3 (예정)')
  })

  // 긴 사이클 이름은 이름 칸만 따로 줄일 수 있게 나누되, 단추 글자와 title 은 라벨 전체다(WP-3533). 실제 말줄임 폭은 E2E 가 잰다.
  test('긴 사이클 이름 — 이름 칸이 따로 있고 단추 글자·title 은 라벨 전체다', async () => {
    const name = '2027년 상반기 전사 고객 지원 체계 개편 및 업무 시스템 통합 1차 스프린트'
    await openTimeline(`/projects/${KEY}/timeline`, defaultApi({ cycles: [cycle({ name })] }))
    expect(screen.getByTestId('timeline-period-name').textContent).toBe(name)
    expect(trigger().textContent).toBe(`${name} · 7/1–7/14`)
    expect(trigger()).toHaveAttribute('title', `${name} · 7/1–7/14`)
  })

  // 응답이 0건이면(필터·새 프로젝트) 기간이 원인이 아니므로 기본 기간이어도 기간 빈 상태를 띄우지 않는다.
  test('응답이 0건이면 기본 기간이어도 기간 빈 상태를 띄우지 않는다', async () => {
    await openTimeline(`/projects/${KEY}/timeline`, defaultApi({ issues: [] }))
    expect(trigger()).toHaveTextContent('사이클 7')
    expect(screen.queryByTestId('timeline-period-empty')).not.toBeInTheDocument()
  })

  // 기간에 걸친 이슈가 없으면 빈 상태 문구, 「전체 기간 보기」는 period=all 로 바꿔 이슈를 다시 보인다.
  test('기간에 걸친 이슈가 없으면 빈 상태 문구, 「전체 기간 보기」는 period=all', async () => {
    const { user, location } = await openTimeline(`/projects/${KEY}/timeline?period=range:2025-01-01~2025-01-31`, defaultApi({ issues: periodIssues(), cycles: periodCycles() }))
    const empty = await screen.findByTestId('timeline-period-empty')
    expect(empty).toHaveTextContent('이 기간에 걸친 이슈가 없습니다')
    expect(empty).toHaveTextContent('기간을 「전체」로 바꿔 보세요')
    await user.click(screen.getByTestId('timeline-period-show-all'))
    await waitFor(() => expect(location()).toMatch(/period=all/))
    await waitFor(() => expect(screen.queryByTestId('timeline-period-empty')).not.toBeInTheDocument())
    await waitFor(() => expect(gantt()).toHaveTextContent('이번 막대'))
  })
})

describe('타임라인 — 필터', () => {
  // 담당자는 아바타 스택으로 대체돼 facet 목록에 없고(#647), 라벨·마일스톤은 facet 으로 남는다(#638).
  test('담당자는 아바타 스택, 라벨·마일스톤은 facet', async () => {
    const { user } = await openTimeline()
    expect(await screen.findByTestId('assignee-avatar-2')).toBeInTheDocument()
    await user.click(screen.getByTestId('add-filter-trigger'))
    expect(await screen.findByTestId('add-filter-facet-label')).toBeInTheDocument()
    expect(screen.getByTestId('add-filter-facet-milestone')).toBeInTheDocument()
    expect(screen.queryByTestId('add-filter-facet-assignee')).not.toBeInTheDocument()
  })

  // 마일스톤 facet 값을 고르면 URL milestone= 으로 직렬화된다(#638).
  test('마일스톤 facet 선택이 URL 에 반영된다', async () => {
    const { user, location } = await openTimeline()
    await user.click(screen.getByTestId('add-filter-trigger'))
    await user.click(await screen.findByTestId('add-filter-facet-milestone'))
    const option = await screen.findByTestId('facet-value-milestone-1')
    expect(option).toHaveTextContent('v1 출시')
    await user.click(option)
    await waitFor(() => expect(location()).toMatch(/milestone=1/))
  })

  // 아바타 스택은 최대 5명 + 나머지는 +N(#647).
  test('아바타 스택 — 5명까지 보이고 나머지는 +N', async () => {
    const six = ['김개발', '이테스트', '박세번', '최네번', '정다섯', '한여섯'].map((name, i) =>
      createMember({ userId: i + 2, name, username: `u${i + 2}@example.com`, role: i === 0 ? 'OWNER' : 'MEMBER' }),
    )
    await openTimeline(`/projects/${KEY}/timeline?period=all`, defaultApi({ members: six }))
    const stack = await screen.findByTestId('assignee-avatar-stack')
    const avatars = [...stack.querySelectorAll('[data-testid^="assignee-avatar-"]')].filter(
      // 멤버 아바타만 센다 — +N 과 「미지정」 원(WP-2376)은 제외.
      (el) => !['assignee-avatar-overflow', 'assignee-avatar-unassigned'].includes(el.getAttribute('data-testid') ?? ''),
    )
    expect(avatars).toHaveLength(5)
    expect(screen.getByTestId('assignee-avatar-overflow')).toHaveTextContent('+1')
  })

  // 아바타 클릭 = 담당자 토글 — URL assignee 와 이슈 검색 쿼리에 실리고, 다시 누르면 풀린다.
  test('아바타 클릭은 담당자 필터를 토글해 URL·검색 쿼리에 싣는다', async () => {
    const six = ['김개발', '이테스트', '박세번', '최네번', '정다섯', '한여섯'].map((name, i) =>
      createMember({ userId: i + 2, name, username: `u${i + 2}@example.com` }),
    )
    const api = defaultApi({ members: six })
    const { user, location } = await openTimeline(`/projects/${KEY}/timeline?period=cycle-7`, api)
    await user.click(await screen.findByTestId('assignee-avatar-2'))
    await waitFor(() => expect(location()).toMatch(/assignee/))
    // 필터를 바꿔도 조회 기간(period)은 주소에 남는다 — 쓰기 경로(useTimelineFilterControls.write)가 period 를 지우지 않는다.
    // 기본값(all)이 아닌 사이클 기간으로 열어야 「지워졌다가 기본값으로 돌아온」 경우와 구별된다.
    expect(location()).toMatch(/period=cycle-7/)
    await waitFor(() => expect(api.searches.some((u) => /assignee[^&]*=2/.test(decodeURIComponent(u.search)))).toBe(true))
    expect(screen.getByTestId('assignee-avatar-2')).toHaveAttribute('aria-pressed', 'true')
    await user.click(screen.getByTestId('assignee-avatar-2'))
    await waitFor(() => expect(screen.getByTestId('assignee-avatar-2')).toHaveAttribute('aria-pressed', 'false'))
    expect(location()).not.toMatch(/assignee/)
  })

  // WP-2376 — 주소의 assignee=null 이 미지정 원을 켜고, 원 클릭이 주소에 null 토큰을 싣거나 뺀다.
  test('미지정 원 — 주소의 assignee=null 로 켜지고 클릭으로 풀리며, 담당자와 함께 켠다', async () => {
    const { user, location } = await openTimeline(`/projects/${KEY}/timeline?period=all&assignee=null`)
    const circle = await screen.findByTestId('assignee-avatar-unassigned')
    expect(circle).toHaveAttribute('aria-pressed', 'true')
    await user.click(circle)
    await waitFor(() => expect(screen.getByTestId('assignee-avatar-unassigned')).toHaveAttribute('aria-pressed', 'false'))
    expect(location()).not.toMatch(/assignee/)
    // 담당자를 먼저 고른 뒤 미지정을 더하면 둘 다 주소에 실린다.
    await user.click(screen.getByTestId('assignee-avatar-2'))
    await user.click(screen.getByTestId('assignee-avatar-unassigned'))
    await waitFor(() => expect(decodeURIComponent(location())).toMatch(/assignee=2,null/))
    expect(screen.getByTestId('assignee-avatar-unassigned')).toHaveAttribute('aria-pressed', 'true')
  })

  // WP-2403 — 프로젝트를 나간 구성원의 담당자 id(stray)가 주소에 남으면 데스크톱도 「담당자: (알 수 없음)」 칩으로 보이고 ×로 풀린다.
  test('주소의 구성원 아닌 담당자 id 는 「알 수 없음」 칩으로 보이고 ×로 풀린다', async () => {
    const { user, location } = await openTimeline(`/projects/${KEY}/timeline?period=all&assignee=99`)
    const chip = await screen.findByTestId('filter-chip-assignee')
    expect(chip).toHaveTextContent('담당자:')
    expect(chip).toHaveTextContent('알 수 없음')
    await user.click(screen.getByTestId('filter-chip-assignee-remove'))
    await waitFor(() => expect(location()).not.toMatch(/assignee/))
    expect(screen.queryByTestId('filter-chip-assignee')).not.toBeInTheDocument()
  })

  test('구성원 id 와 stray id 가 섞이면 칩 × 는 stray 만 지우고 구성원 선택은 남긴다', async () => {
    const { user, location } = await openTimeline(`/projects/${KEY}/timeline?period=all&assignee=2,99`)
    expect(await screen.findByTestId('filter-chip-assignee')).toBeInTheDocument()
    expect(screen.getByTestId('assignee-avatar-2')).toHaveAttribute('aria-pressed', 'true')
    await user.click(screen.getByTestId('filter-chip-assignee-remove'))
    await waitFor(() => expect(decodeURIComponent(location())).toMatch(/assignee=2(&|$)/))
    expect(location()).not.toMatch(/99/)
    expect(screen.queryByTestId('filter-chip-assignee')).not.toBeInTheDocument()
  })

  test('구성원 id 만 걸리면 담당자 칩이 없다', async () => {
    await openTimeline(`/projects/${KEY}/timeline?period=all&assignee=2`)
    expect(await screen.findByTestId('assignee-avatar-2')).toHaveAttribute('aria-pressed', 'true')
    expect(screen.queryByTestId('filter-chip-assignee')).not.toBeInTheDocument()
  })

  test('조건이 없으면 담당자 칩이 없다', async () => {
    await openTimeline(`/projects/${KEY}/timeline?period=all`)
    expect(await screen.findByTestId('assignee-avatar-2')).toBeInTheDocument()
    expect(screen.queryByTestId('filter-chip-assignee')).not.toBeInTheDocument()
  })

  test('stray 가 걸린 채 구성원 아바타를 누르면 stray 가 빠지고 그 구성원만 남는다', async () => {
    const { user, location } = await openTimeline(`/projects/${KEY}/timeline?period=all&assignee=99`)
    await screen.findByTestId('filter-chip-assignee')
    await user.click(screen.getByTestId('assignee-avatar-2'))
    await waitFor(() => expect(decodeURIComponent(location())).toMatch(/assignee=2(&|$)/))
    expect(location()).not.toMatch(/99/)
    expect(screen.queryByTestId('filter-chip-assignee')).not.toBeInTheDocument()
  })

  test('stray 가 걸린 채 「미지정」을 누르면 stray 가 빠지고 미지정이 켜진다', async () => {
    const { user, location } = await openTimeline(`/projects/${KEY}/timeline?period=all&assignee=99`)
    await screen.findByTestId('filter-chip-assignee')
    await user.click(screen.getByTestId('assignee-avatar-unassigned'))
    await waitFor(() => expect(screen.getByTestId('assignee-avatar-unassigned')).toHaveAttribute('aria-pressed', 'true'))
    expect(location()).not.toMatch(/99/)
    expect(screen.queryByTestId('filter-chip-assignee')).not.toBeInTheDocument()
  })

  test('칩 × 는 미지정(assignee=…,null)·period 를 유지하고 stray 만 뺀다', async () => {
    const { user, location } = await openTimeline(`/projects/${KEY}/timeline?assignee=99,null&period=all`)
    await screen.findByTestId('filter-chip-assignee')
    await user.click(screen.getByTestId('filter-chip-assignee-remove'))
    await waitFor(() => expect(location()).not.toMatch(/99/))
    expect(location()).toMatch(/period=all/)
    expect(screen.getByTestId('assignee-avatar-unassigned')).toHaveAttribute('aria-pressed', 'true')
    expect(screen.queryByTestId('filter-chip-assignee')).not.toBeInTheDocument()
  })

  // 구성원 조회가 끝나기 전에는 모든 id 가 「구성원 아님」으로 보이므로 칩을 내지 않고 주소도 건드리지 않는다.
  test('구성원 조회 중에는 칩이 없고 주소의 담당자 id 는 그대로다', async () => {
    const hang = http.get(`${API}/members`, () => new Promise(() => {}))
    const { location } = await openTimeline(`/projects/${KEY}/timeline?period=all&assignee=99`, defaultApi(), { handlers: [hang] })
    await screen.findByTestId('assignee-avatar-stack-loading')
    expect(screen.queryByTestId('filter-chip-assignee')).not.toBeInTheDocument()
    expect(location()).toMatch(/assignee=99/)
  })

  // 조회 실패 시 칩 숨김은 의도다 — 구성원을 모르면 stray 판정을 못 하므로 조건은 주소에 둔 채 건드리지 않는다.
  test('구성원 조회가 실패하면 칩이 없고 주소는 그대로다', async () => {
    const fail = http.get(`${API}/members`, () => HttpResponse.json({ message: 'boom' }, { status: 500 }))
    const { location } = await openTimeline(`/projects/${KEY}/timeline?period=all&assignee=99`, defaultApi(), { handlers: [fail] })
    await waitFor(() => expect(screen.queryByTestId('assignee-avatar-stack-loading')).not.toBeInTheDocument())
    expect(screen.queryByTestId('filter-chip-assignee')).not.toBeInTheDocument()
    expect(location()).toMatch(/assignee=99/)
  })

  // WP-2320 리뷰 후속 — 이슈 목록 주소에서 걸려 온 보고자 조건이 타임라인에도 칩으로 보이고, 칩 ×로 풀린다.
  test('주소의 보고자 조건은 칩으로 보이고 ×로 풀린다', async () => {
    const api = defaultApi()
    // 보고자 후보는 서버(이슈 보고자 목록)가 준다(WP-2493).
    const reporters = http.get(`${API}/issues/reporters`, () =>
      HttpResponse.json([{ userId: 2, username: 'kim@example.com', name: '김개발', kind: 'HUMAN' }]),
    )
    const { user, location } = await openTimeline(`/projects/${KEY}/timeline?period=all&reporter=2`, api, { handlers: [reporters] })
    // 후보 응답이 오기 전엔 「(알 수 없음)」 이다가 이름으로 바뀐다.
    await waitFor(() => expect(screen.getByTestId('filter-chip-reporter')).toHaveTextContent('김개발'))
    await waitFor(() => expect(api.searches.some((u) => /reporter=2/.test(decodeURIComponent(u.search)))).toBe(true))
    await user.click(screen.getByTestId('filter-chip-reporter-remove'))
    await waitFor(() => expect(location()).not.toMatch(/reporter/))
    expect(screen.queryByTestId('filter-chip-reporter')).not.toBeInTheDocument()
  })

  // 보고자 조건이 없으면 타임라인 필터 추가 목록에 보고자를 두지 않는다(목록 주소에서 걸려 올 때만 보인다).
  test('보고자 조건이 없으면 보고자 facet 이 없다', async () => {
    const { user } = await openTimeline()
    await user.click(screen.getByTestId('add-filter-trigger'))
    expect(await screen.findByTestId('add-filter-facet-label')).toBeInTheDocument()
    expect(screen.queryByTestId('add-filter-facet-reporter')).not.toBeInTheDocument()
  })

  // WP-2342 — 이슈 목록 주소에서 걸려 온 MR 상태 조건이 타임라인에도 칩으로 보이고, 칩 ×로 풀린다.
  test('주소의 MR 상태 조건은 칩으로 보이고 ×로 풀린다', async () => {
    const api = defaultApi()
    const { user, location } = await openTimeline(`/projects/${KEY}/timeline?period=all&mrState=MERGED`, api)
    expect(await screen.findByTestId('filter-chip-mrState')).toHaveTextContent('머지됨')
    await waitFor(() => expect(api.searches.some((u) => /mrState=MERGED/.test(decodeURIComponent(u.search)))).toBe(true))
    await user.click(screen.getByTestId('filter-chip-mrState-remove'))
    await waitFor(() => expect(location()).not.toMatch(/mrState/))
    expect(screen.queryByTestId('filter-chip-mrState')).not.toBeInTheDocument()
  })

  // +N 팝오버의 나머지 멤버도 같은 필터로 토글된다.
  test('+N 팝오버에서 나머지 멤버를 고른다', async () => {
    const six = ['김개발', '이테스트', '박세번', '최네번', '정다섯', '한여섯'].map((name, i) =>
      createMember({ userId: i + 2, name, username: `u${i + 2}@example.com` }),
    )
    const { user, location } = await openTimeline(`/projects/${KEY}/timeline?period=all`, defaultApi({ members: six }))
    await user.click(await screen.findByTestId('assignee-avatar-overflow'))
    // WP-2067 — +N 팝오버는 「담당자 선택」 대화상자로 읽힌다.
    expect(await screen.findByRole('dialog', { name: '담당자 선택' })).toBeInTheDocument()
    await user.click(await screen.findByRole('button', { name: /한여섯/ }))
    await waitFor(() => expect(location()).toMatch(/assignee[^&]*=7/))
  })

  // WP-2166 — +N 팝오버 행도 켜짐을 토글 켜짐 모양(aria-pressed + primary 클래스)으로 표시한다.
  test('+N 팝오버 행은 선택에 따라 토글 켜짐 모양이 바뀐다', async () => {
    const six = ['김개발', '이테스트', '박세번', '최네번', '정다섯', '한여섯'].map((name, i) =>
      createMember({ userId: i + 2, name, username: `u${i + 2}@example.com` }),
    )
    const { user } = await openTimeline(`/projects/${KEY}/timeline?period=all`, defaultApi({ members: six }))
    // 팝오버가 닫혔으면 다시 열어 행 단추를 새로 찾는다.
    const row = async () => {
      if (!screen.queryByRole('dialog', { name: '담당자 선택' })) await user.click(await screen.findByTestId('assignee-avatar-overflow'))
      return within(await screen.findByRole('dialog', { name: '담당자 선택' })).findByRole('button', { name: /한여섯/ })
    }
    let btn = await row()
    expect(btn).toHaveAttribute('aria-pressed', 'false')
    expectToggleLook(btn, false)
    await user.click(btn)
    btn = await row()
    await waitFor(() => expect(btn).toHaveAttribute('aria-pressed', 'true'))
    expectToggleLook(btn, true)
    await user.click(btn)
    btn = await row()
    await waitFor(() => expect(btn).toHaveAttribute('aria-pressed', 'false'))
    expectToggleLook(btn, false)
  })
})

describe('타임라인 — 상태 목록 관문 (WP-938)', () => {
  // 상태 목록을 받기 전엔 본문(간트·필터 바)을 그리지 않고, 받은 뒤 「상태」 facet 이 프로젝트 상태 이름으로 채워진다.
  test('받기 전엔 로딩만, 받은 뒤 간트와 프로젝트 상태 facet', async () => {
    let release!: () => void
    const held = new Promise<void>((r) => (release = r))
    const api = defaultApi()
    const { user } = renderTimeline(`/projects/${KEY}/timeline`, [
      http.get(`${API}/statuses`, async () => {
        await held
        return HttpResponse.json(inServerOrder(withCustomStatuses('설계')))
      }),
      ...api.handlers,
    ])
    // 머리줄은 탭 레이아웃 몫(WP-1477) — 타임라인 화면은 도구 줄(줌)이 관문 밖에서 먼저 보인다.
    expect(await screen.findByRole('group', { name: '줌 전환' })).toBeInTheDocument()
    expect(await screen.findByText('로딩 중…')).toBeInTheDocument()
    expect(screen.queryByTestId('add-filter-trigger')).not.toBeInTheDocument()
    expect(screen.queryByTestId('timeline-gantt')).not.toBeInTheDocument()

    release()
    expect(await screen.findByTestId('timeline-gantt')).toBeInTheDocument()
    await user.click(screen.getByTestId('add-filter-trigger'))
    await user.click(await screen.findByTestId('add-filter-facet-statusId'))
    await waitFor(() =>
      expect([...document.querySelectorAll('[data-testid^="facet-value-statusId-"]')].map((e) => e.textContent?.trim())).toEqual([
        '할 일',
        '진행 중',
        '설계',
        '완료',
        '취소',
      ]),
    )
  })

  // 상태 목록이 실패하면 다시 시도를 보이고, 성공하면 간트가 그려진다.
  test('상태 목록 실패 → 다시 시도 → 간트', async () => {
    let fail = true
    const api = defaultApi()
    const { user } = renderTimeline(`/projects/${KEY}/timeline`, [
      http.get(`${API}/statuses`, () =>
        fail ? HttpResponse.json({ status: 500, message: '서버 오류' }, { status: 500 }) : HttpResponse.json(inServerOrder(withCustomStatuses())),
      ),
      ...api.handlers,
    ])
    const error = await screen.findByTestId('project-statuses-error')
    expect(error).toHaveTextContent('상태 목록을 불러오지 못했습니다')
    expect(error).toHaveTextContent('타임라인을 그릴 수 없습니다')
    expect(screen.queryByTestId('timeline-gantt')).not.toBeInTheDocument()
    fail = false
    await user.click(within(error).getByRole('button', { name: '다시 시도' }))
    expect(await screen.findByTestId('timeline-gantt')).toBeInTheDocument()
    expect(screen.queryByTestId('project-statuses-error')).not.toBeInTheDocument()
  })
})
