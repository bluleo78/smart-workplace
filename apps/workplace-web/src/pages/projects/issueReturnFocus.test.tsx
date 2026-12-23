// 이슈 상세를 닫고 목록으로 돌아오면 열었던 행의 제목 링크에 초점이 돌아오는지(WP-3253) — 페이지 테스트.
// 목록 → 상세 → 뒤로 가기는 라우트를 넘나들며 목록이 새로 마운트되는 흐름이라 App 전체(renderPage)를 띄운다.
// 클릭으로 처음 여는 lazy 라우트는 미리 불러 둔다(WP-1874).
import '@/pages/issues/AllIssuesPage'
import '@/pages/projects/IssueDetailPage'
import '@/pages/projects/ProjectDetailPage'
import '@/pages/projects/personal/PersonalProjectDetail'

import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { resetIssueOriginForTest } from '@/hooks/useIssueOrigin'
import { resetIssueReturnFocusForTest } from '@/pages/projects/hooks/useIssueReturnFocus'
import { stubFirstVisitSentinel } from '@/test/firstVisitSentinel'
import { goBack, settleHistory } from '@/test/history'
import { issueDetailSubHandlers } from '@/test/kits/projects/issueDetailStubs'
import { projectScreen } from '@/test/kits/projects/projectScreens'
import { gate } from '@/test/loadErrorRetry'
import { PAGE_LOAD_TIMEOUT, renderPage } from '@/test/renderPage'
import type { IssueResponse } from '@/types/issue'

import { createIssue, createIssueDetail, createIssueSearchResponse } from '../../../e2e/factories/issue.factory'
import { makeTaskType } from '../../../e2e/factories/issueType.factory'
import { createProject } from '../../../e2e/factories/project.factory'
import { statusFieldsOf } from '../../../e2e/factories/projectStatus.factory'

const WP = createProject({ id: 1, key: 'WP', name: '팀 프로젝트', type: 'TEAM' })
const PME = createProject({ id: 7, key: 'PME', name: '개인 작업', type: 'PERSONAL', isDefault: true })
const KIM = { id: 2, username: 'kim', name: '김개발', kind: 'HUMAN' as const }
const LEE = { id: 3, username: 'lee', name: '이설계', kind: 'HUMAN' as const }

const issue = (number: number, title: string, over: Partial<IssueResponse> = {}) =>
  createIssue({ id: number, number, projectKey: 'WP', title, ...over })
const FIRST = issue(1, '첫째 이슈')
const SECOND = issue(2, '둘째 이슈')
const MINE = createIssue({ id: 31, number: 1, projectKey: 'PME', title: '개인 할 일' })

/** 목록 둘(팀 프로젝트·모든 이슈)과 상세를 함께 주는 API. rows 를 바꾸면 다음 조회부터 반영되고, hold 가 있으면 응답을 붙잡는다. */
function api(initial: IssueResponse[]) {
  const db: { rows: IssueResponse[]; hold: Promise<void> | null } = { rows: initial, hold: null }
  const list = async () => {
    await db.hold
    return HttpResponse.json(createIssueSearchResponse(db.rows, null))
  }
  const details = db.rows.flatMap((it) =>
    issueDetailSubHandlers({ key: it.projectKey, number: it.number, detail: createIssueDetail({ summary: it }) }),
  )
  const handlers = [
    // 앞선 핸들러가 이긴다 — 목록 검색은 아래 projectScreen 의 것보다 먼저 둔다.
    http.get('/api/v1/projects/WP/issues', list),
    http.get('/api/v1/me/issues', list),
    ...details,
    ...projectScreen('WP', { project: WP }).handlers,
    ...projectScreen('PME', { project: PME }).handlers,
    http.get('/api/v1/projects', () =>
      HttpResponse.json({ content: [WP, PME], page: 0, size: 100, totalElements: 2, totalPages: 1 }),
    ),
    http.get('/api/v1/projects/:key/members', () => HttpResponse.json([])),
    http.get('/api/v1/me/saved-views', () => HttpResponse.json([])),
    http.get('/api/v1/me/issue-filter-options', () => HttpResponse.json({ labels: [], statuses: [], types: [], members: [] })),
    http.get('/api/v1/me/issues/group-counts', () => HttpResponse.json({ groupBy: 'project', groups: [] })),
  ]
  return { db, handlers }
}

/** 지금 그려진 목록에서 그 키 행의 제목 링크. group 을 주면 그 그룹 안에서 찾는다. */
function titleLink(issueKey: string, group?: string): HTMLElement {
  const scope: ParentNode = group ? screen.getByTestId(group) : document
  const link = scope.querySelector<HTMLElement>(`tr[data-menu-origin="${issueKey}"] a[data-row-title]`)
  if (!link) throw new Error(`행이 없다: ${issueKey}`)
  return link
}

/** 목록이 뜬 뒤 그 행의 제목 링크를 Enter 로 연다. */
async function openRow(view: ReturnType<typeof renderPage>, issueKey: string, group?: string) {
  await screen.findByTestId('issue-list-scroll', {}, { timeout: PAGE_LOAD_TIMEOUT })
  await waitFor(() => expect(titleLink(issueKey, group)).toBeInTheDocument())
  titleLink(issueKey, group).focus()
  await view.user.keyboard('{Enter}')
  await settleHistory()
}

/** 팀 이슈 풀페이지가 뜰 때까지 기다린다. */
const detailShown = () => screen.findByTestId('issue-title-heading', {}, { timeout: PAGE_LOAD_TIMEOUT })

/** 팀 이슈 풀페이지가 뜬 뒤 Esc 로 닫는다. */
async function escapeFromDetail(view: ReturnType<typeof renderPage>) {
  await detailShown()
  await view.user.keyboard('{Escape}')
  await settleHistory()
}

/**
 * 상세에 있는 동안 목록 캐시를 낡게 만들고 다음 응답을 붙잡은 채 Esc 로 닫는다 — 돌아온 목록이 옛 행을 보이며 재조회하게.
 * 그 행에 초점이 돌아온 것까지 보고, 놓으면(release) 목록이 nextRows 로 바뀐다.
 */
async function closeWithHeldRefetch(
  view: ReturnType<typeof renderPage>,
  db: ReturnType<typeof api>['db'],
  issueKey: string,
  nextRows: IssueResponse[],
) {
  await detailShown()
  const held = gate()
  db.hold = held.promise
  await view.queryClient.invalidateQueries({ refetchType: 'none' })
  db.rows = nextRows
  await escapeFromDetail(view)
  await waitFor(() => expect(document.activeElement).toBe(titleLink(issueKey)))
  return held
}

/**
 * WP-2 상세에서 상태를 바꾸고 저장 응답이 오기 전에 Esc 로 닫는다. 놓으면(release) 서버 목록이 rowsAfterSave 로 바뀌고,
 * 저장 훅의 목록 무효화가 돌아온 목록을 다시 조회시킨다.
 */
async function closeBeforeSaved(path: string, optionName: string, rowsAfterSave: IssueResponse[]) {
  const { handlers, db } = api([FIRST, SECOND])
  const held = gate()
  const patch = http.patch('/api/v1/projects/WP/issues/2', async ({ request }) => {
    const { statusId } = (await request.json()) as { statusId: number }
    await held.promise
    db.rows = rowsAfterSave
    return HttpResponse.json(createIssueDetail({ summary: { ...SECOND, ...statusFieldsOf(statusId) } }))
  })
  const view = renderPage(path, { handlers: [patch, ...handlers] })
  await openRow(view, 'WP-2')
  await detailShown()
  await view.user.click(screen.getByRole('combobox', { name: '상태' }))
  await view.user.click(await screen.findByRole('option', { name: optionName }))
  await waitFor(() => expect(screen.queryByRole('listbox')).not.toBeInTheDocument())
  await escapeFromDetail(view)
  await waitFor(() => expect(view.location()).toBe(path))
  await waitFor(() => expect(document.activeElement).toBe(titleLink('WP-2')))
  // 전제 — 목록 조회는 이미 끝났고(확정 결과) 저장만 남아 있다.
  await waitFor(() => expect(view.queryClient.isFetching()).toBe(0))
  expect(view.queryClient.isMutating()).toBe(1)
  return { held }
}

describe('이슈 상세를 닫으면 열었던 목록 행으로 초점 복귀 (WP-3253)', () => {
  beforeEach(() => {
    resetIssueReturnFocusForTest()
    resetIssueOriginForTest()
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  test('개인 프로젝트 이슈를 Enter 로 열고 Esc 로 닫으면 /issues 의 그 행 링크에 초점이 돌아온다', async () => {
    const { handlers } = api([MINE, FIRST])
    const view = renderPage('/issues', { handlers })
    await openRow(view, 'PME-1')
    await screen.findByRole('dialog', {}, { timeout: PAGE_LOAD_TIMEOUT })
    expect(view.location()).toBe('/projects/PME/issues?task=1')

    await view.user.keyboard('{Escape}')
    await settleHistory()
    await waitFor(() => expect(view.location()).toBe('/issues'))
    await waitFor(() => expect(document.activeElement).toBe(titleLink('PME-1')))
  })

  test('팀 이슈 풀페이지를 Esc 로 닫으면 그 행 링크에 초점이 돌아온다', async () => {
    const { handlers } = api([FIRST, SECOND])
    const view = renderPage('/projects/WP/issues', { handlers })
    await openRow(view, 'WP-2')
    await escapeFromDetail(view)

    await waitFor(() => expect(view.location()).toBe('/projects/WP/issues'))
    await waitFor(() => expect(document.activeElement).toBe(titleLink('WP-2')))
  })

  test('돌아온 뒤 재조회로 행이 빠지면 목록 스크롤 영역에 초점이 간다', async () => {
    const { handlers, db } = api([FIRST, SECOND])
    const view = renderPage('/projects/WP/issues', { handlers })
    await openRow(view, 'WP-2')
    const held = await closeWithHeldRefetch(view, db, 'WP-2', [FIRST])

    held.release()
    await waitFor(() => expect(screen.queryByTestId('issue-row-2')).not.toBeInTheDocument())
    await waitFor(() => expect(screen.getByTestId('issue-list-scroll')).toHaveFocus())
  })

  // 열었던 이슈가 유일한 행이면 재조회 뒤 표 대신 빈 상태가 그려져 스크롤 영역이 없다 — 빈 상태(필터 유무 둘)가 초점을 받는다.
  test.each([
    ['필터 없는 목록', '/projects/WP/issues', () => screen.getByTestId('empty-no-issues')],
    ['필터를 건 목록', '/projects/WP/issues?priority=HIGH', () => screen.getByTestId('empty-filter').parentElement!],
  ])('%s의 하나뿐인 행이 재조회로 빠지면 빈 상태에 초점이 간다', async (_name, path, emptyTarget) => {
    const { handlers, db } = api([FIRST])
    const view = renderPage(path, { handlers })
    await openRow(view, 'WP-1')
    const held = await closeWithHeldRefetch(view, db, 'WP-1', [])

    held.release()
    await waitFor(() => expect(screen.queryByTestId('issue-row-1')).not.toBeInTheDocument())
    await waitFor(() => expect(emptyTarget()).toHaveFocus())
    expect(document.body).not.toHaveFocus()
  })

  test('담당자 그룹 둘에 같은 이슈가 있으면 열었던 그룹의 행으로 돌아온다', async () => {
    const { handlers } = api([issue(1, '함께 맡은 이슈', { assignees: [KIM, LEE] })])
    const view = renderPage('/projects/WP/issues?group=assignee', { handlers })
    await screen.findByTestId('issue-list-scroll', {}, { timeout: PAGE_LOAD_TIMEOUT })
    const groups = await waitFor(() => {
      const found = Array.from(document.querySelectorAll('tbody[data-testid^="list-group-"]'))
      expect(found).toHaveLength(2)
      return found.map((el) => el.getAttribute('data-testid')!)
    })
    // 첫 행이 아닌 둘째 그룹에서 연다 — 「없으면 첫 행」 폴백으로는 통과하지 못하게.
    await openRow(view, 'WP-1', groups[1])
    await escapeFromDetail(view)

    await waitFor(() => expect(document.activeElement).toBe(titleLink('WP-1', groups[1])))
  })

  test('다른 행의 부모 칩이 같은 이슈를 가리켜도 그 이슈의 행으로 돌아온다', async () => {
    const child = issue(2, '하위 이슈', { parent: { number: 1, title: '첫째 이슈', type: makeTaskType() } })
    const { handlers } = api([child, FIRST])
    const view = renderPage('/projects/WP/issues', { handlers })
    await openRow(view, 'WP-1')
    await escapeFromDetail(view)

    await waitFor(() => expect(document.activeElement).toBe(titleLink('WP-1')))
    // 부모 칩이 실제로 같은 주소의 링크로 앞 행에 그려져 있었는지 — 전제가 빠지면 이 테스트는 무의미하다.
    expect(within(screen.getByTestId('issue-row-2')).getAllByRole('link').map((a) => a.getAttribute('href'))).toContain(
      '/projects/WP/issues/1',
    )
  })

  test('돌아온 뒤 사용자가 옮긴 초점은 재조회가 끝나도 빼앗지 않는다', async () => {
    const { handlers, db } = api([FIRST, SECOND])
    const view = renderPage('/projects/WP/issues', { handlers })
    await openRow(view, 'WP-2')
    // 열었던 행이 빠지는 응답 — 규칙이 없으면 스크롤 영역으로 초점을 가져간다.
    const held = await closeWithHeldRefetch(view, db, 'WP-2', [FIRST])

    const search = screen.getByLabelText('이슈 필터: 제목·키')
    search.focus()
    held.release()
    await waitFor(() => expect(screen.queryByTestId('issue-row-2')).not.toBeInTheDocument())
    expect(search).toHaveFocus()
  })

  test('저장이 끝나기 전에 닫아도, 뒤늦은 재조회로 행이 빠지면 목록 스크롤 영역에 초점이 간다', async () => {
    const { held } = await closeBeforeSaved('/projects/WP/issues', '완료', [FIRST])

    held.release()
    await waitFor(() => expect(screen.queryByTestId('issue-row-2')).not.toBeInTheDocument())
    await waitFor(() => expect(screen.getByTestId('issue-list-scroll')).toHaveFocus())
  })

  test('상태 그룹에서 뒤늦은 재조회로 행이 다른 그룹으로 옮겨가면 옮겨간 행 링크에 초점이 간다', async () => {
    const moved = { ...SECOND, ...statusFieldsOf(2) }
    const { held } = await closeBeforeSaved('/projects/WP/issues?group=status', '진행 중', [FIRST, moved])
    const openedGroup = () => titleLink('WP-2').closest('tbody')?.getAttribute('data-testid')
    const before = openedGroup()
    const oldLink = titleLink('WP-2')

    held.release()
    await waitFor(() => expect(openedGroup()).not.toBe(before))
    expect(oldLink).not.toBeInTheDocument()
    await waitFor(() => expect(document.activeElement).toBe(titleLink('WP-2')))
  })

  test('재조회 전에 빈 곳을 누르면 초점을 다시 가져오지 않는다', async () => {
    const { handlers, db } = api([FIRST, SECOND])
    const view = renderPage('/projects/WP/issues', { handlers })
    await openRow(view, 'WP-2')
    // 열었던 행이 빠지는 응답 — 규칙이 없으면 스크롤 영역으로 초점을 가져간다.
    const held = await closeWithHeldRefetch(view, db, 'WP-2', [FIRST])

    await view.user.click(document.body)
    expect(document.activeElement).toBe(document.body)
    held.release()
    await waitFor(() => expect(screen.queryByTestId('issue-row-2')).not.toBeInTheDocument())
    await waitFor(() => expect(view.queryClient.isFetching()).toBe(0))
    expect(document.activeElement).toBe(document.body)
  })

  test('메뉴로 새로 들어온 목록은 초점을 건드리지 않는다', async () => {
    const { handlers } = api([FIRST, SECOND])
    const view = renderPage('/issues', { handlers })
    await openRow(view, 'WP-2')
    await detailShown()
    // 뒤로 가기가 아니라 사이드바 링크(PUSH)로 다시 들어간다. user.click 은 링크에 초점을 남겨 「사용자가 옮긴 초점」 규칙이
    // 대신 막아 주므로, 초점을 주지 않는 fireEvent.click 을 쓴다.
    fireEvent.click(screen.getByRole('link', { name: '모든 이슈' }))
    await settleHistory()
    await waitFor(() => expect(titleLink('WP-2')).toBeInTheDocument())
    expect(view.location()).toBe('/issues')
    expect(document.activeElement).toBe(document.body)
  })

  test('체크박스만 누르고 다른 화면에 갔다 오면 초점을 건드리지 않는다', async () => {
    const { handlers } = api([FIRST, SECOND])
    const view = renderPage('/projects/WP/issues', { handlers })
    await screen.findByTestId('select-issue-2', {}, { timeout: PAGE_LOAD_TIMEOUT })
    await view.user.click(screen.getByTestId('select-issue-2'))
    // 초점이 남아 있으면 「사용자가 옮긴 초점」 규칙이 대신 막아 주므로 떼고, 초점을 주지 않는 클릭으로 이동한다.
    ;(document.activeElement as HTMLElement).blur()
    fireEvent.click(screen.getByRole('link', { name: '모든 이슈' }))
    await settleHistory()
    await screen.findByTestId('list-group-WP', {}, { timeout: PAGE_LOAD_TIMEOUT })

    await goBack()
    await waitFor(() => expect(view.location()).toBe('/projects/WP/issues'))
    await screen.findByTestId('select-issue-2')
    expect(document.activeElement).toBe(document.body)
  })

  test('체크박스만 누르고 행이 아닌 경로로 다른 이슈 상세에 갔다 오면 초점을 건드리지 않는다', async () => {
    const { handlers } = api([FIRST, SECOND])
    const view = renderPage('/projects/WP/issues', { handlers })
    await screen.findByTestId('select-issue-2', {}, { timeout: PAGE_LOAD_TIMEOUT })
    await view.user.click(screen.getByTestId('select-issue-2'))
    ;(document.activeElement as HTMLElement).blur()
    // 통합 검색·알림처럼 목록 행을 거치지 않는 이동 — 행 기록은 WP-2 인데 상세는 WP-1 이다.
    act(() => {
      window.history.pushState({ idx: 1, key: 'outside-row' }, '', '/projects/WP/issues/1')
      window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }))
    })
    await detailShown()
    await goBack()

    await waitFor(() => expect(view.location()).toBe('/projects/WP/issues'))
    await screen.findByTestId('select-issue-2')
    expect(document.activeElement).toBe(document.body)
  })

  test('행 여백을 Cmd+클릭해 같은 탭에서 열어도 그 행으로 돌아온다', async () => {
    const { handlers } = api([FIRST, SECOND])
    const view = renderPage('/projects/WP/issues', { handlers })
    await screen.findByTestId('issue-row-2', {}, { timeout: PAGE_LOAD_TIMEOUT })
    fireEvent.click(screen.getByTestId('issue-row-2-title-cell'), { metaKey: true })
    await escapeFromDetail(view)

    await waitFor(() => expect(document.activeElement).toBe(titleLink('WP-2')))
  })

  test('캐시가 비어 첫 페이지만 돌아오면 이어 받아 2페이지 행에 초점이 돌아온다', async () => {
    const stopScrolling = stubFirstVisitSentinel()
    const { handlers } = api([FIRST, SECOND])
    // 앞선 핸들러가 이긴다 — 첫 페이지는 첫째, 다음 페이지(cursor)는 둘째.
    const paged = http.get('/api/v1/projects/WP/issues', ({ request }) =>
      new URL(request.url).searchParams.get('cursor')
        ? HttpResponse.json(createIssueSearchResponse([SECOND], null))
        : HttpResponse.json(createIssueSearchResponse([FIRST], 'p2')),
    )
    const view = renderPage('/projects/WP/issues', { handlers: [paged, ...handlers] })
    await screen.findByTestId('issue-row-2', {}, { timeout: PAGE_LOAD_TIMEOUT })
    stopScrolling()
    await openRow(view, 'WP-2')
    await detailShown()
    view.queryClient.removeQueries({ queryKey: ['issues', 'search'] })
    await escapeFromDetail(view)

    await waitFor(() => expect(document.activeElement).toBe(titleLink('WP-2')))
  })
})
