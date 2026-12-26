// 이슈 상세를 닫으면 사이클 구간 목록·보드에서도 열었던 행·카드로 초점이 돌아오는지(WP-3283) — 페이지 테스트.
// 평면 목록은 issueReturnFocus.test.tsx 가 본다. 목록 → 상세 → 뒤로 가기가 라우트를 넘나들어 App 전체(renderPage)를 띄운다.
// 클릭으로 처음 여는 lazy 라우트는 미리 불러 둔다(WP-1874).
import '@/pages/projects/IssueDetailPage'
import '@/pages/projects/ProjectDetailPage'

import { screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { resetIssueOriginForTest } from '@/hooks/useIssueOrigin'
import { resetIssueReturnFocusForTest } from '@/pages/projects/hooks/useIssueReturnFocus'
import { stubFirstVisitSentinel } from '@/test/firstVisitSentinel'
import { settleHistory } from '@/test/history'
import { issueDetailSubHandlers } from '@/test/kits/projects/issueDetailStubs'
import { projectScreen } from '@/test/kits/projects/projectScreens'
import { gate } from '@/test/loadErrorRetry'
import { PAGE_LOAD_TIMEOUT, renderPage } from '@/test/renderPage'
import type { CycleResponse } from '@/types/cycle'
import type { IssueResponse } from '@/types/issue'

import { createCycle } from '../../../e2e/factories/cycle.factory'
import { createIssue, createIssueDetail, createIssueSearchResponse } from '../../../e2e/factories/issue.factory'
import { createProject } from '../../../e2e/factories/project.factory'

const WP = createProject({ id: 1, key: 'WP', name: '팀 프로젝트', type: 'TEAM' })
const PATH = '/projects/WP/issues?group=cycle'

const cycle = (id: number, name: string, status: CycleResponse['status']) => createCycle({ id, name, status })
// 진행 중 둘(기본 펼침)과 예정 하나(기본 접힘).
const CYCLES = [cycle(1, '스프린트 12', 'ACTIVE'), cycle(2, '핫픽스 주간', 'ACTIVE'), cycle(3, '스프린트 13', 'PLANNED')]

const issue = (number: number, title: string) => createIssue({ id: number, number, projectKey: 'WP', title })
const SHARED = issue(11, '두 사이클에 속한 이슈')
const ONLY_HOTFIX = issue(21, '핫픽스 이슈')
const PLANNED = issue(31, '다음 스프린트 이슈')
const BACKLOG = issue(41, '백로그 이슈')

/** 구간별 이슈(키 = cycle 파라미터)와 상세를 함께 주는 API. rows 를 바꾸면 다음 조회부터 반영되고, hold 에 넣은 구간은 응답을 붙잡고, fail 에 넣은 구간은 500 이다. */
function api() {
  const db = {
    rows: { '1': [SHARED], '2': [ONLY_HOTFIX, SHARED], '3': [PLANNED], null: [BACKLOG] } as Record<string, IssueResponse[]>,
    hold: {} as Record<string, Promise<void>>,
    fail: new Set<string>(),
    cycles: CYCLES,
  }
  const handlers = [
    // 앞선 핸들러가 이긴다 — 목록 검색·사이클은 아래 projectScreen 의 것보다 먼저 둔다.
    http.get('/api/v1/projects/WP/issues', async ({ request }) => {
      const key = new URL(request.url).searchParams.get('cycle') ?? 'flat'
      await db.hold[key]
      if (db.fail.has(key)) return new HttpResponse(null, { status: 500 })
      return HttpResponse.json(createIssueSearchResponse(db.rows[key] ?? [], null))
    }),
    http.get('/api/v1/projects/WP/cycles', () => HttpResponse.json(db.cycles)),
    http.get('/api/v1/projects/WP/cycles/progress', () => HttpResponse.json([])),
    ...[SHARED, ONLY_HOTFIX, PLANNED, BACKLOG].flatMap((it) =>
      issueDetailSubHandlers({ key: 'WP', number: it.number, detail: createIssueDetail({ summary: it }) }),
    ),
    ...projectScreen('WP', { project: WP }).handlers,
    http.get('/api/v1/projects/:key/members', () => HttpResponse.json([])),
    http.get('/api/v1/me/saved-views', () => HttpResponse.json([])),
  ]
  return { db, handlers }
}

const section = (key: string) => screen.getByTestId(`list-cycle-section-${key}`)
const rowIn = (key: string, number: number) => within(section(key)).queryByTestId(`issue-row-${number}`)

/** 그 구간 안 그 이슈 행의 제목 링크. */
function titleLink(key: string, number: number): HTMLElement {
  const link = section(key).querySelector<HTMLElement>(`[data-menu-origin="WP-${number}"] a[data-row-title]`)
  if (!link) throw new Error(`행이 없다: ${key} WP-${number}`)
  return link
}

function open() {
  const { handlers, db } = api()
  const view = renderPage(PATH, { handlers })
  return { view, db }
}

/** 구간에 행이 그려진 뒤 제목 링크를 Enter 로 열고 상세가 뜰 때까지 기다린다. */
async function openRow(view: ReturnType<typeof renderPage>, key: string, number: number) {
  await openLink(view, () => titleLink(key, number))
}

/** 링크가 그려진 뒤 Enter 로 열고 상세가 뜰 때까지 기다린다. */
async function openLink(view: ReturnType<typeof renderPage>, link: () => HTMLElement) {
  await waitFor(() => expect(link()).toBeInTheDocument(), { timeout: PAGE_LOAD_TIMEOUT })
  link().focus()
  await view.user.keyboard('{Enter}')
  await settleHistory()
  await screen.findByTestId('issue-title-heading', {}, { timeout: PAGE_LOAD_TIMEOUT })
}

async function escape(view: ReturnType<typeof renderPage>, path = PATH) {
  await view.user.keyboard('{Escape}')
  await settleHistory()
  await waitFor(() => expect(view.location()).toBe(path))
}

const focused = (key: string, number: number) => waitFor(() => expect(document.activeElement).toBe(titleLink(key, number)))

describe('이슈 상세를 닫으면 열었던 사이클 구간 행으로 초점 복귀 (WP-3283)', () => {
  beforeEach(() => {
    resetIssueReturnFocusForTest()
    resetIssueOriginForTest()
  })

  test('사이클 구간 행을 Enter 로 열고 Esc 로 닫으면 그 행 링크에 초점이 돌아온다', async () => {
    const { view } = open()
    await openRow(view, 'cycle-2', 21)
    await escape(view)

    await focused('cycle-2', 21)
  })

  test('접혀 있던 예정 사이클 구간을 펼쳐 연 이슈도 돌아오면 구간이 펼쳐진 채 그 행에 초점이 간다', async () => {
    const { view } = open()
    await view.user.click(await screen.findByTestId('list-cycle-toggle-cycle-3', {}, { timeout: PAGE_LOAD_TIMEOUT }))
    await openRow(view, 'cycle-3', 31)
    await escape(view)

    await focused('cycle-3', 31)
    expect(section('cycle-3')).toHaveAttribute('data-expanded', 'true')
  })

  test('두 구간에 보이는 이슈는 열었던 구간의 행으로 돌아온다', async () => {
    const { view } = open()
    await openRow(view, 'cycle-2', 11)
    await escape(view)

    await focused('cycle-2', 11)
  })

  test('돌아온 뒤 그 이슈가 빠지면 목록 영역에 초점이 간다', async () => {
    const { view, db } = open()
    await openRow(view, 'cycle-2', 21)
    // 옛 행을 보이며 재조회하게 — 캐시를 낡게 만들고 그 구간 응답을 붙잡는다.
    const held = gate()
    db.hold['2'] = held.promise
    await view.queryClient.invalidateQueries({ queryKey: ['issues', 'search'], refetchType: 'none' })
    db.rows['2'] = [SHARED]
    await escape(view)
    await focused('cycle-2', 21)

    held.release()
    await waitFor(() => expect(rowIn('cycle-2', 21)).not.toBeInTheDocument())
    await waitFor(() => expect(screen.getByTestId('issue-cycle-grouped-list')).toHaveFocus())
  })

  test('돌아왔을 때 한 구간의 첫 조회가 실패해도 연 이슈가 빠졌으면 목록 영역에 초점이 간다', async () => {
    const { view, db } = open()
    await openRow(view, 'cycle-2', 21)
    db.fail.add('1')
    db.rows['2'] = [SHARED]
    view.queryClient.removeQueries({ queryKey: ['issues', 'search'] })
    await escape(view)

    await waitFor(() => expect(screen.getByTestId('list-cycle-error-cycle-1')).toBeInTheDocument())
    await waitFor(() => expect(screen.getByTestId('issue-cycle-grouped-list')).toHaveFocus())
  })

  // 첫째는 열었던 구간에만 있는 이슈, 둘째는 먼저 그려지는 구간에도 있는 이슈 — 어느 쪽도 열었던 구간을 기다린다.
  test.each([
    ['다른 구간이 먼저 끝나도 열었던 구간을 받는 동안 목록 영역에 초점을 주지 않는다', 21],
    ['두 구간에 보이는 이슈는 캐시가 비어 첫 구간이 먼저 그려져도 열었던 두 번째 구간의 행으로 돌아온다', 11],
  ])('%s', async (_name, number) => {
    const { view, db } = open()
    await openRow(view, 'cycle-2', number)
    const held = gate()
    db.hold['2'] = held.promise
    view.queryClient.removeQueries({ queryKey: ['issues', 'search'] })
    await escape(view)
    await waitFor(() => expect(rowIn('cycle-1', 11)).toBeInTheDocument())
    await waitFor(() => expect(rowIn('backlog', 41)).toBeInTheDocument())
    expect(rowIn('cycle-2', number)).not.toBeInTheDocument()
    expect(document.body).toHaveFocus()

    held.release()
    await waitFor(() => expect(rowIn('cycle-2', number)).toBeInTheDocument())
    await focused('cycle-2', number)
  })

  test('구간에서 연 뒤 열린 사이클이 모두 끝나 평면 목록으로 돌아오면 그 이슈의 행에 초점이 간다', async () => {
    // 주소에 group 이 없으면 열린 사이클이 있을 때만 구간 목록이다 — 같은 주소가 다른 모양으로 돌아온다(WP-3345).
    const path = '/projects/WP/issues'
    const { handlers, db } = api()
    db.rows.flat = [SHARED, ONLY_HOTFIX]
    const view = renderPage(path, { handlers })
    await openRow(view, 'cycle-2', 21)
    db.cycles = CYCLES.map((c) => ({ ...c, status: 'COMPLETED' }))
    view.queryClient.removeQueries({ queryKey: ['cycles'] })
    await escape(view, path)

    const link = () => screen.getByTestId('issue-list-scroll').querySelector('[data-menu-origin="WP-21"] a[data-row-title]')
    await waitFor(() => expect(link()).toHaveFocus())
  })

  test('캐시가 비어 구간의 첫 페이지만 돌아오면 이어 받아 2페이지 행에 초점이 돌아온다', async () => {
    // 하위 태스크 묶기를 꺼 구간이 스스로 전부 받지 않게 한다. 마지막이 아닌 구간이라 자동 로드도 없이 「더 보기」로만 받는다.
    const path = `${PATH}&subtasks=off`
    const { handlers } = api()
    const paged = http.get('/api/v1/projects/WP/issues', ({ request }) => {
      const params = new URL(request.url).searchParams
      // 그 밖의 구간은 뒤의 기본 핸들러가 답한다.
      if (params.get('cycle') !== '2') return
      return params.get('cursor')
        ? HttpResponse.json(createIssueSearchResponse([SHARED], null))
        : HttpResponse.json(createIssueSearchResponse([ONLY_HOTFIX], 'p2'))
    })
    // 「더 보기」 옆의 총건수 조회.
    const counts = http.get('/api/v1/projects/WP/issues/group-counts', () =>
      HttpResponse.json({ groupBy: 'priority', groups: [{ key: 'MEDIUM', count: 2 }] }),
    )
    const view = renderPage(path, { handlers: [paged, counts, ...handlers] })
    await view.user.click(await screen.findByRole('button', { name: '이 구간 이슈 더 보기' }, { timeout: PAGE_LOAD_TIMEOUT }))
    await openRow(view, 'cycle-2', 11)
    view.queryClient.removeQueries({ queryKey: ['issues', 'search'] })
    await escape(view, path)

    await focused('cycle-2', 11)
  })
})

const BOARD = '/projects/WP/issues?view=board'
const LANES = '/projects/WP/issues?view=board&group=assignee'
// 상태 id 는 팩토리의 기본 시드 상태(할 일 1·진행 중 2·완료 3).
const card = (number: number, title: string, status: IssueResponse['status']) =>
  createIssue({ id: number, number, projectKey: 'WP', title, status })
const TODO_CARD = card(51, '할 일 카드', 'TODO')
const WORKING_CARD = card(52, '진행 중 카드', 'IN_PROGRESS')
const PAIR_CARD = createIssue({
  id: 53,
  number: 53,
  projectKey: 'WP',
  title: '담당자가 둘인 카드',
  status: 'TODO',
  assignees: [
    { id: 1, username: 'ga', name: '가담당', kind: 'HUMAN' },
    { id: 2, username: 'na', name: '나담당', kind: 'HUMAN' },
  ],
})

/** 보드 API — 컬럼 조회(statusId)는 그 상태만, 그룹 조회는 전부 준다. rows 를 바꾸면 다음 조회부터 반영되고, fail 에 넣은 상태 컬럼은 500 이다. */
function boardApi(rows: IssueResponse[]) {
  const db = { rows, fail: new Set<string>() }
  const handlers = [
    http.get('/api/v1/projects/WP/issues', ({ request }) => {
      const statusId = new URL(request.url).searchParams.get('statusId')
      if (statusId && db.fail.has(statusId)) return new HttpResponse(null, { status: 500 })
      const items = statusId ? db.rows.filter((i) => String(i.statusId) === statusId) : db.rows
      return HttpResponse.json(createIssueSearchResponse(items, null))
    }),
    ...rows.flatMap((it) =>
      issueDetailSubHandlers({ key: 'WP', number: it.number, detail: createIssueDetail({ summary: it }) }),
    ),
    ...projectScreen('WP', { project: WP }).handlers,
    http.get('/api/v1/projects/:key/members', () => HttpResponse.json([])),
    http.get('/api/v1/me/saved-views', () => HttpResponse.json([])),
  ]
  return { db, handlers }
}

function openBoard(path: string, rows: IssueResponse[]) {
  const { handlers, db } = boardApi(rows)
  const view = renderPage(path, { handlers })
  return { view, db }
}

/** 그 영역(컬럼·레인) 안 그 이슈 카드의 상세 링크. */
function cardLink(testId: string, number: number): HTMLElement {
  const link = screen.getByTestId(testId).querySelector<HTMLElement>(`[data-menu-origin="WP-${number}"] a[data-row-title]`)
  if (!link) throw new Error(`카드가 없다: ${testId} WP-${number}`)
  return link
}

const cardFocused = (testId: string, number: number) =>
  waitFor(() => expect(document.activeElement).toBe(cardLink(testId, number)))

/** 상세에 있는 동안 서버가 바뀐 상황 — 보던 카드를 둔 채 돌아와서 다시 조회하게 캐시를 낡게만 만든다. */
const staleSearch = (view: ReturnType<typeof renderPage>) =>
  view.queryClient.invalidateQueries({ queryKey: ['issues', 'search'], refetchType: 'none' })

describe('이슈 상세를 닫으면 열었던 보드 카드로 초점 복귀 (WP-3283)', () => {
  beforeEach(() => {
    resetIssueReturnFocusForTest()
    resetIssueOriginForTest()
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  test('보드 카드를 Enter 로 열고 Esc 로 닫으면 그 카드 링크에 초점이 돌아온다', async () => {
    const { view } = openBoard(BOARD, [TODO_CARD, WORKING_CARD])
    await openLink(view, () => cardLink('board-col-2', 52))
    await escape(view, BOARD)

    await cardFocused('board-col-2', 52)
  })

  test('상세에서 상태가 바뀌어 다른 열로 옮겨 간 카드로 초점이 간다', async () => {
    const { view, db } = openBoard(BOARD, [TODO_CARD, WORKING_CARD])
    await openLink(view, () => cardLink('board-col-2', 52))
    await staleSearch(view)
    db.rows = [TODO_CARD, card(52, '진행 중 카드', 'DONE')]
    await escape(view, BOARD)

    await cardFocused('board-col-3', 52)
  })

  test('돌아온 뒤 카드가 빠지면 보드 영역에 초점이 간다', async () => {
    const { view, db } = openBoard(BOARD, [TODO_CARD, WORKING_CARD])
    await openLink(view, () => cardLink('board-col-2', 52))
    await staleSearch(view)
    db.rows = [TODO_CARD]
    await escape(view, BOARD)

    await waitFor(() => expect(screen.getByTestId('board-scroll')).toHaveFocus())
  })

  test('한 컬럼의 재조회가 500 이어도 연 카드가 빠졌으면 보드 영역에 초점이 간다', async () => {
    const { view, db } = openBoard(BOARD, [TODO_CARD, WORKING_CARD])
    await openLink(view, () => cardLink('board-col-2', 52))
    await staleSearch(view)
    db.rows = [TODO_CARD]
    db.fail.add('1')
    await escape(view, BOARD)

    await waitFor(() => expect(screen.getByTestId('board-scroll')).toHaveFocus())
  })

  test('캐시가 비어 열의 첫 페이지만 돌아오면 이어 받아 2페이지 카드에 초점이 돌아온다', async () => {
    const stopScrolling = stubFirstVisitSentinel()
    const second = card(54, '2페이지 카드', 'IN_PROGRESS')
    const { handlers } = boardApi([TODO_CARD, WORKING_CARD, second])
    const paged = http.get('/api/v1/projects/WP/issues', ({ request }) => {
      const params = new URL(request.url).searchParams
      // 다른 열은 뒤의 기본 핸들러가 답한다.
      if (params.get('statusId') !== '2') return
      return params.get('cursor')
        ? HttpResponse.json(createIssueSearchResponse([second], null))
        : HttpResponse.json(createIssueSearchResponse([WORKING_CARD], 'p2'))
    })
    const view = renderPage(BOARD, { handlers: [paged, ...handlers] })
    await waitFor(() => expect(cardLink('board-col-2', 54)).toBeInTheDocument(), { timeout: PAGE_LOAD_TIMEOUT })
    stopScrolling()
    await openLink(view, () => cardLink('board-col-2', 54))
    view.queryClient.removeQueries({ queryKey: ['issues', 'search'] })
    await escape(view, BOARD)

    await cardFocused('board-col-2', 54)
  })

  test('담당자 레인 둘에 보이는 카드는 열었던 레인의 카드로 돌아온다', async () => {
    const { view } = openBoard(LANES, [PAIR_CARD])
    const lanes = () => screen.getAllByTestId(/^board-lane-toggle-/).map((b) => b.closest('section')!.dataset.testid!)
    await waitFor(() => expect(lanes()).toHaveLength(2), { timeout: PAGE_LOAD_TIMEOUT })
    const second = lanes()[1]
    await openLink(view, () => cardLink(second, 53))
    await escape(view, LANES)

    await cardFocused(second, 53)
  })
})

// WP-3663 — 사이클 묶음 보기는 전체선택이 없어, 일괄 바가 사라지면 골랐던 행 체크박스로 간다.
test('사이클 묶음 보기에서 키보드로 「선택 해제」를 누르면 골랐던 행 체크박스로 간다(WP-3663)', async () => {
  const { view } = open()
  const checkbox = () => within(section('cycle-2')).getByTestId('select-issue-21')
  await waitFor(() => expect(checkbox()).toBeInTheDocument(), { timeout: PAGE_LOAD_TIMEOUT })
  await view.user.click(checkbox())
  const clear = await screen.findByTestId('bulk-clear')
  clear.focus()
  await view.user.keyboard('{Enter}')
  await waitFor(() => expect(document.activeElement).toBe(checkbox()))
})

