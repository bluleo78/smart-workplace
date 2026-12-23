// 내 작업(할당 표·개요 목록·내 차례)에서 이슈 상세를 닫고 돌아오면 열었던 항목에 초점이 돌아오는지(WP-3283) — 페이지 테스트.
// 목록 → 상세 → 뒤로 가기는 라우트를 넘나들며 화면이 새로 마운트되는 흐름이라 App 전체(renderPage)를 띄운다.
// 클릭으로 처음 여는 lazy 라우트는 미리 불러 둔다(WP-1874).
import '@/pages/me/MyTasksPage'
import '@/pages/projects/IssueDetailPage'

import { act, screen, waitFor, within } from '@testing-library/react'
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
import type { IssueResponse } from '@/types/issue'

import { createIssue, createIssueDetail, createIssueSearchResponse } from '../../../e2e/factories/issue.factory'
import {
  createEstimateActualItem,
  createLateItem,
  createMeOverview,
  createUpcomingItem,
} from '../../../e2e/factories/meOverview.factory'
import { createProject } from '../../../e2e/factories/project.factory'
import { createWorkProfile } from '../../../e2e/factories/workProfile.factory'

const WP = createProject({ id: 1, key: 'WP', name: '팀 프로젝트', type: 'TEAM' })
const issue = (number: number, title: string) => createIssue({ id: number, number, projectKey: 'WP', title })
const FIRST = issue(1, '첫째 이슈')
const SECOND = issue(2, '둘째 이슈')

const turn = (runId: number) => ({
  runId, issueId: runId, issueNumber: runId, issueKey: `WP-${runId}`, title: `제목 ${runId}`, projectId: 1, projectKey: 'WP', workflowId: 42,
  workflowName: '기본 흐름', versionNo: 1, nodeKey: 'review', nodeName: '검토', enteredAt: '2026-11-20T01:00:00Z', handedBy: null, question: null, asking: false,
})

/** 개요 — 첫 타일(마감 지남)과 둘째 타일(7일 안 마감)에 항목이 있고, WP-4 는 「늦게 완료」와 「추정 비교」 두 목록에 함께 보인다. */
const OVERVIEW = createMeOverview({
  upcoming: {
    openAssigned: 2,
    overdue: 1,
    dueSoon: 1,
    waiting: 0,
    other: 0,
    overdueTop: [{ ...createUpcomingItem(1, '첫째 이슈', '2026-11-05'), projectKey: 'WP' }],
    dueSoonTop: [{ ...createUpcomingItem(2, '둘째 이슈', '2026-11-13'), projectKey: 'WP' }],
    waitingTop: [],
    otherTop: [],
  },
  lateTop: [{ ...createLateItem(4, '넷째 이슈', 2), projectKey: 'WP' }],
  estimateActual: {
    count: 1,
    estimateMinutes: 60,
    spentMinutes: 90,
    top: [{ ...createEstimateActualItem(4, '넷째 이슈', 60, 90), projectKey: 'WP' }],
  },
})

/** 내 작업 화면과 상세를 함께 주는 API. db 를 바꾸면 다음 조회부터 반영되고, hold 가 있으면 할당 목록·내 차례 응답을 붙잡는다. */
function api(initial: IssueResponse[] = [FIRST, SECOND]) {
  const db = { rows: initial, turns: [turn(1), turn(2)], hold: null as Promise<void> | null }
  /** 다음 페이지(cursor=p2) 행 — 비어 있으면 한 페이지로 끝난다. */
  const nextPage: IssueResponse[] = []
  const details = [1, 2, 3, 4].flatMap((n) =>
    issueDetailSubHandlers({ key: 'WP', number: n, detail: createIssueDetail({ summary: issue(n, `${n}번 이슈`) }) }),
  )
  const handlers = [
    http.get('/api/v1/me/issues', async ({ request }) => {
      await db.hold
      if (new URL(request.url).searchParams.get('cursor')) return HttpResponse.json(createIssueSearchResponse(nextPage, null))
      return HttpResponse.json(createIssueSearchResponse(db.rows, nextPage.length ? 'p2' : null))
    }),
    http.get('/api/v1/me/workflow-turns', async () => {
      await db.hold
      return HttpResponse.json({ items: db.turns })
    }),
    http.get('/api/v1/me/overview', () => HttpResponse.json(OVERVIEW)),
    http.get('/api/v1/me/work-profile', () => HttpResponse.json(createWorkProfile())),
    http.get('/api/v1/me/reports', () => new HttpResponse(null, { status: 204 })),
    ...details,
    ...projectScreen('WP', { project: WP }).handlers,
    http.get('/api/v1/projects', () => HttpResponse.json({ content: [WP], page: 0, size: 100, totalElements: 1, totalPages: 1 })),
    http.get('/api/v1/projects/:key/members', () => HttpResponse.json([])),
    http.get('/api/v1/me/saved-views', () => HttpResponse.json([])),
    http.get('/api/v1/me/issue-filter-options', () => HttpResponse.json({ labels: [], statuses: [], types: [], members: [] })),
    http.get('/api/v1/me/issues/group-counts', () => HttpResponse.json({ groupBy: 'project', groups: [] })),
  ]
  return { db, nextPage, handlers }
}

type View = ReturnType<typeof renderPage>

/** 링크를 Enter 로 연다. */
async function openByEnter(view: View, link: HTMLElement) {
  link.focus()
  await view.user.keyboard('{Enter}')
  await settleHistory()
}

const detailShown = () => screen.findByTestId('issue-title-heading', {}, { timeout: PAGE_LOAD_TIMEOUT })

/** 팀 이슈 풀페이지가 뜬 뒤 Esc 로 닫는다. */
async function escapeFromDetail(view: View) {
  await detailShown()
  await view.user.keyboard('{Escape}')
  await settleHistory()
}

/** 할당 표의 그 이슈 제목 링크. */
function assignedLink(issueKey: string): HTMLElement {
  const link = document.querySelector<HTMLElement>(`tr[data-menu-origin="${issueKey}"] a[data-row-title]`)
  if (!link) throw new Error(`행이 없다: ${issueKey}`)
  return link
}

const findRow = (testId: string) => screen.findByTestId(testId, {}, { timeout: PAGE_LOAD_TIMEOUT })

beforeEach(() => {
  resetIssueReturnFocusForTest()
  resetIssueOriginForTest()
  localStorage.clear()
})
afterEach(() => {
  vi.unstubAllGlobals()
})

describe('내 작업 — 상세를 닫은 뒤 초점 복귀', () => {
  test('할당 탭에서 Enter 로 연 이슈를 Esc 로 닫으면 그 제목 링크에 초점이 돌아온다', async () => {
    const { handlers } = api()
    const view = renderPage('/me/tasks/assigned', { handlers })
    await findRow('assigned-row-2')
    await openByEnter(view, assignedLink('WP-2'))
    await escapeFromDetail(view)
    await waitFor(() => expect(document.activeElement).toBe(assignedLink('WP-2')))
  })

  test('돌아온 뒤 그 이슈가 목록에서 빠지면 목록 영역에 초점이 간다', async () => {
    const { handlers, db } = api([SECOND])
    const view = renderPage('/me/tasks/assigned', { handlers })
    await findRow('assigned-row-2')
    await openByEnter(view, assignedLink('WP-2'))
    await detailShown()
    // 돌아온 화면이 옛 행을 보이며 재조회하게 — 캐시를 낡게 만들고 응답을 붙잡는다.
    const held = gate()
    db.hold = held.promise
    await view.queryClient.invalidateQueries({ refetchType: 'none' })
    db.rows = []
    await escapeFromDetail(view)
    await waitFor(() => expect(document.activeElement).toBe(assignedLink('WP-2')))
    await act(async () => held.release())
    const empty = await screen.findByTestId('assigned-row-empty')
    await waitFor(() => expect(document.activeElement).toContainElement(empty))
    expect(document.activeElement).not.toBe(document.body)
  })

  test('캐시가 비어 첫 페이지만 돌아오면 이어 받아 2페이지 행에 초점이 돌아온다', async () => {
    const stopScrolling = stubFirstVisitSentinel()
    const { handlers, nextPage } = api([FIRST])
    nextPage.push(SECOND)
    const view = renderPage('/me/tasks/assigned', { handlers })
    await findRow('assigned-row-2')
    stopScrolling()
    await openByEnter(view, assignedLink('WP-2'))
    await detailShown()
    view.queryClient.removeQueries({ queryKey: ['me-issues'] })
    await escapeFromDetail(view)
    await waitFor(() => expect(document.activeElement).toBe(assignedLink('WP-2')))
  })

  test('개요의 맡은 이슈에서 처음 타일이 아닌 타일의 이슈를 열어도 그 타일과 항목으로 돌아온다', async () => {
    const { handlers } = api()
    const view = renderPage('/me/tasks/overview', { handlers })
    await view.user.click(await findRow('upcoming-tile-dueSoon'))
    const link = () => within(screen.getByTestId('overview-upcoming-list')).getByRole('link', { name: /둘째 이슈/ })
    await openByEnter(view, link())
    await escapeFromDetail(view)
    await waitFor(() => expect(document.activeElement).toBe(link()))
    expect(screen.getByTestId('upcoming-tile-dueSoon')).toHaveAttribute('aria-pressed', 'true')
  })

  test('개요에서 같은 이슈가 두 목록에 보이면 열었던 목록의 링크로 돌아온다', async () => {
    const { handlers } = api()
    const view = renderPage('/me/tasks/overview', { handlers })
    const link = () => within(screen.getByTestId('overview-estimate-actual-list')).getByRole('link', { name: /넷째 이슈/ })
    await findRow('overview-estimate-actual-list')
    await openByEnter(view, link())
    await escapeFromDetail(view)
    await waitFor(() => expect(document.activeElement).toBe(link()))
  })

  test('내 차례 탭의 「열기」로 연 이슈는 그 줄의 「열기」로 돌아온다', async () => {
    const { handlers } = api()
    const view = renderPage('/me/tasks/turns', { handlers })
    const link = () => within(screen.getByTestId('my-turn-row-2')).getByRole('link', { name: '열기' })
    await findRow('my-turn-row-2')
    await openByEnter(view, link())
    await escapeFromDetail(view)
    await waitFor(() => expect(document.activeElement).toBe(link()))
  })

  test('내 차례에서 돌아온 뒤 목록이 비면 빈 상태에 초점이 간다', async () => {
    const { handlers, db } = api()
    db.turns = [turn(2)]
    const view = renderPage('/me/tasks/turns', { handlers })
    const link = () => within(screen.getByTestId('my-turn-row-2')).getByRole('link', { name: '열기' })
    await findRow('my-turn-row-2')
    await openByEnter(view, link())
    await detailShown()
    const held = gate()
    db.hold = held.promise
    db.turns = []
    await escapeFromDetail(view)
    await waitFor(() => expect(document.activeElement).toBe(link()))
    await act(async () => held.release())
    const empty = await screen.findByText('지금 내 차례인 일이 없습니다')
    await waitFor(() => expect(document.activeElement).toContainElement(empty))
    expect(document.activeElement).not.toBe(document.body)
  })
})
