// 프로젝트 화면 탭(WP-1477) — 머리줄·탭 줄, 탭 길(기존 주소 호환), 마지막 탭 기억·되돌리기 페이지 테스트.
// App 라우트 배선(첫 진입 → 개요 탭, 탭 이동, 기존 주소, 이슈 상세는 탭 밖)은 renderPage 로 실제 라우트 트리를 띄워 보고,
// 되돌리기 규칙(PUSH·첫 진입만, POP·REPLACE·이슈 탭 클릭·쿼리는 되돌리지 않음, 되돌리는 렌더에서 쓰지 않음, 개인·없는 프로젝트는
// 읽지도 쓰지도 않음)은 레이아웃 + 탭 자리 표시 본문을 renderRoutesScreen 으로 띄워 이동 종류를 직접 만들어 본다.
import { act, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { Route, useNavigate } from 'react-router-dom'
import { describe, expect, test, vi } from 'vitest'

import { projectKeys } from '@/hooks/queries/useProjects'
import { workflowDraftStorageKey, writeWorkflowDraftSessions } from '@/lib/workflowDraftSessions'
import { PROJECT_TABS, type ProjectTabId } from '@/pages/projects/tabs/projectTabs'
import { ProjectTabsLayout } from '@/pages/projects/tabs/ProjectTabsLayout'
import { issueDetailSubHandlers, recordRequests } from '@/test/kits/projects/issueDetailStubs'
import { projectScreen } from '@/test/kits/projects/projectScreens'
import { renderRoutesScreen, SCREEN_LOAD_TIMEOUT } from '@/test/kits/projects/routeScreen'
import { draftTime, readWorkflowYaml, workflowDetail, workflowYamlBox } from '@/test/kits/projects/workflowTestSupport'
import { clickRetryAndExpectErrorKept, gate } from '@/test/loadErrorRetry'
import { rememberProjectTab } from '@/test/projectTabMemory'
import { PAGE_LOAD_TIMEOUT, renderPage, settleHistory } from '@/test/renderPage'
import type { ProjectResponse } from '@/types/project'

import { createIssue, createIssueDetail } from '../../../e2e/factories/issue.factory'
import { createProject } from '../../../e2e/factories/project.factory'
import { createProjectOverview } from '../../../e2e/factories/projectOverview.factory'

// 개인 프로젝트의 이슈 길은 레이아웃이 개인 전용 화면을 바로 그린다 — 여기선 레이아웃의 분기만 보므로 그 화면을 자리 표시로 바꾼다
// (개인 화면 자체는 personalProjectDetail.test.tsx·mobile/personalProject.test.tsx 가 본다).
vi.mock('@/pages/projects/personal/PersonalProjectDetail', () => ({
  PersonalProjectDetail: () => <p>개인 이슈 화면</p>,
}))

const KEY = 'WP'
/** 기본 로그인 사용자(id 1, 워크스페이스 없음)의 탭 기억 키 — useRememberedProjectTab 과 같은 규칙. */
const STORE_KEY = `project-tab:${KEY}:1:-`
const stored = () => window.localStorage.getItem(STORE_KEY)
/**
 * 저장소 쓰기 감시 — 이 테스트가 쓴 호출만 남도록 기록을 비우고 돌려준다. Node 25+ 에선 setup 의 인메모리 저장소가 파일 내내 같은
 * 객체라, vi.spyOn 이 앞 테스트가 걸어 둔 감시를 그대로 돌려줘 앞 테스트의 쓰기까지 기록에 남았다(Node 24 의 happy-dom 저장소에선 안 그렇다).
 */
const spySetItem = () => vi.spyOn(window.localStorage, 'setItem').mockClear()
/** 렌더 도우미가 기본으로 심는 탭 기억(WP → 이슈)을 끈다 — 이 파일은 기억이 없을 때의 기본 탭(개요)과 기억·되돌리기 규칙 자체를 본다. */
const NO_MEMORY = {}

/** 탭 줄(nav「프로젝트 탭」) — 페이지 이동 링크 묶음이라 tablist 가 아니라 navigation 이다. */
const tabNav = () => screen.getByRole('navigation', { name: '프로젝트 탭' })
const queryTabNav = () => screen.queryByRole('navigation', { name: '프로젝트 탭' })
/** 탭 줄의 탭 하나 — 이름(라벨)으로 찾은 링크. */
const tab = (id: ProjectTabId) =>
  within(tabNav()).getByRole('link', { name: PROJECT_TABS.find((t) => t.id === id)!.label })

// ── App 라우트 배선(renderPage) ─────────────────────────────────────────────

/** 팀 프로젝트 WP — 이슈 목록·보드 기본 조회 + 사이드바 즐겨찾기(사이드바의 WP 링크로 PUSH 진입을 만든다). */
function appHandlers(project: ProjectResponse = createProject({ key: KEY, name: '워크플레이스' })) {
  return [
    ...projectScreen(KEY, { project }).handlers,
    http.get('/api/v1/projects', () =>
      HttpResponse.json({ content: [project], page: 0, size: 20, totalElements: 1, totalPages: 1 }),
    ),
    http.get('/api/v1/me/project-favorites', () => HttpResponse.json({ projectKeys: [KEY] })),
    http.get(`/api/v1/projects/${KEY}/overview`, () => HttpResponse.json(createProjectOverview())),
    // 개요 리포트 줄(WP-1483) — 리포트 없음.
    http.get(`/api/v1/projects/${KEY}/reports`, () =>
      HttpResponse.json({ latest: null, past: [], reportsPageId: null, cadenceLabel: null }),
    ),
  ]
}

const workflowSummaries = [{ id: 42, name: '작업 정리', enabled: false, activeVersionNo: 2, draftChanged: true }]
const publishedYaml = 'name: 게시 워크플로우'

/** 조회자가 초안과 다른 게시 원문을 읽는지 확인할 수 있게 두 응답을 구분한다. */
function publishedWorkflowHandlers() {
  return [
    http.get('/api/v1/workflows/42', () => HttpResponse.json(workflowDetail)),
    // WP-2238: 보기 탭 「실행 N」이 run-counts 활성 합계를 읽는다 — 핸들러가 없으면 MSW 누락으로 테스트가 실패한다.
    http.get('/api/v1/workflows/42/run-counts', () =>
      HttpResponse.json({ counts: {}, byStatus: { RUNNING: 0, WAITING: 0, SUSPENDED: 0, COMPLETED: 0, CANCELED: 0 } }),
    ),
    http.get('/api/v1/workflows/42/versions', () =>
      HttpResponse.json([{ versionNo: 2, createdAt: draftTime, createdBy: null, activeRuns: 0 }]),
    ),
    http.get('/api/v1/workflows/42/versions/2', () => HttpResponse.json({
      versionNo: 2,
      sourceYaml: publishedYaml,
      model: { schema: 'genia/workflow@1', roles: [], shared: [], nodes: [], start: [], layout: [] },
    })),
  ]
}

describe('프로젝트 탭 — 앱 라우트', () => {
  test('워크플로우가 없는 프로젝트의 일반 멤버가 워크플로우 주소를 열면 프로젝트 기본 경로로 이동한다', async () => {
    const project = createProject({ key: KEY, ownerId: 2, viewerRole: 'MEMBER' })
    const { location } = renderPage(`/projects/${KEY}/workflow`, {
      projectTabs: NO_MEMORY,
      handlers: appHandlers(project),
    })

    await waitFor(() => expect(location()).toBe(`/projects/${KEY}/issues`), { timeout: PAGE_LOAD_TIMEOUT })
  })

  // WP-2638: 개인 프로젝트에는 워크플로우가 없다 — 소유자든 조회자든 워크플로우 주소는 이슈 화면으로 보내고 목록도 묻지 않는다.
  test.each([
    ['소유자', 1],
    ['조회자', 2],
  ])('개인 프로젝트 %s 가 워크플로우 주소를 열면 이슈 화면으로 보내고 워크플로우 목록을 묻지 않는다', async (_who, ownerId) => {
    const project = createProject({ key: KEY, id: workflowDetail.projectId, ownerId, type: 'PERSONAL' })
    // 이 변경 전에 남은 워크플로우 초안 — 개인 프로젝트는 목록을 받지 않아도 소유자의 초안까지 지워야 한다.
    const draftKey = workflowDraftStorageKey(1, undefined, project.id)
    writeWorkflowDraftSessions(draftKey, new Map([[workflowDetail.id, { edit: { yaml: 'a', baseYaml: 'a', expectedDraftUpdatedAt: draftTime }, conflict: false }]]))
    expect(window.sessionStorage.getItem(draftKey!)).not.toBeNull()
    let listRequests = 0
    const { location } = renderPage(`/projects/${KEY}/workflow`, {
      projectTabs: NO_MEMORY,
      handlers: [
        ...appHandlers(project),
        http.get(`/api/v1/projects/${project.id}/workflows`, () => {
          listRequests += 1
          return HttpResponse.json(workflowSummaries)
        }),
      ],
    })

    await waitFor(() => expect(location()).toBe(`/projects/${KEY}/issues`), { timeout: PAGE_LOAD_TIMEOUT })
    expect(await screen.findByText('개인 이슈 화면')).toBeInTheDocument()
    expect(screen.queryByText('워크플로우를 불러오는 중…')).not.toBeInTheDocument()
    expect(listRequests).toBe(0)
    await waitFor(() => expect(window.sessionStorage.getItem(draftKey!)).toBeNull())
  })

  test('워크플로우 목록 조회에 실패하면 같은 주소에서 다시 불러와 게시 YAML을 읽는다', async () => {
    const project = createProject({ key: KEY, id: workflowDetail.projectId, ownerId: 2, viewerRole: 'MEMBER' })
    const getWorkflows = vi.fn((): Response => HttpResponse.json(workflowSummaries))
      .mockReturnValueOnce(HttpResponse.json({ message: '일시적인 오류' }, { status: 500 }))
    const path = `/projects/${KEY}/workflow`
    const { user, location } = renderPage(path, {
      projectTabs: NO_MEMORY,
      handlers: [
        ...appHandlers(project),
        http.get(`/api/v1/projects/${project.id}/workflows`, getWorkflows),
        ...publishedWorkflowHandlers(),
      ],
    })

    await waitFor(() => {
      expect(location()).toBe(path)
      expect(screen.getByRole('alert')).toHaveTextContent('워크플로우를 불러오지 못했습니다.')
    }, { timeout: PAGE_LOAD_TIMEOUT })
    await user.click(within(screen.getByRole('alert')).getByRole('button', { name: '다시 불러오기' }))

    // 처음 열면 그래프 보기라(WP-2090) YAML 보기로 바꿔 게시 YAML 을 읽는다.
    await user.click(await screen.findByRole('tab', { name: 'YAML' }))
    const yaml = await workflowYamlBox()
    expect(readWorkflowYaml()).toBe(publishedYaml)
    expect(yaml).toHaveAttribute('contenteditable', 'false')
    // 보기 전환은 주소의 view 로 남는다 — 워크플로우 주소에서 벗어나지 않았다.
    expect(location()).toBe(`${path}?view=yaml`)
    expect(getWorkflows).toHaveBeenCalledTimes(2)
  })

  test('기억한 워크플로우 목록을 불러올 수 없으면 프로젝트 개요를 연다', async () => {
    rememberProjectTab(KEY, 'workflow')
    const project = createProject({ key: KEY, ownerId: 2, viewerRole: 'MEMBER' })
    const { location } = renderPage(`/projects/${KEY}`, {
      projectTabs: NO_MEMORY,
      handlers: [
        ...appHandlers(project),
        http.get(`/api/v1/projects/${project.id}/workflows`, () =>
          HttpResponse.json({ message: '일시적인 오류' }, { status: 500 }),
        ),
      ],
    })

    expect(await screen.findByTestId('project-overview-widgets', {}, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument()
    expect(location()).toBe(`/projects/${KEY}/overview`)
  })

  test('처음 /projects/WP 에 들어오면(기억 없음) 개요 탭으로 열리고, 머리줄은 설정·+ 새 이슈만 둔다 — 이슈 탭을 누르면 이슈 목록이 열리고 기억된다', async () => {
    const setItem = spySetItem()
    const { user, location } = renderPage(`/projects/${KEY}`, { handlers: appHandlers(), projectTabs: NO_MEMORY })
    // 기본 탭은 개요(DEFAULT_PROJECT_TAB, WP-1478) — 처음 들어오는 사람은 개요부터. 이슈 목록은 그리지 않는다.
    expect(await screen.findByTestId('project-overview-widgets', {}, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument()
    expect(location()).toBe(`/projects/${KEY}/overview`)
    expect(tab('overview')).toHaveAttribute('aria-current', 'page')
    expect(tab('issues')).not.toHaveAttribute('aria-current')
    expect(screen.queryByRole('region', { name: '이슈' })).not.toBeInTheDocument()
    // 되돌리는 렌더는 이슈 탭을 기억에 쓰지 않고, 도착한 개요를 기억한다.
    await waitFor(() => expect(stored()).toBe('overview'))
    expect(setItem.mock.calls.filter(([k, v]) => k === STORE_KEY && v === 'issues')).toEqual([])

    // 탭 다섯 — 순서대로, 노트는 숨김.
    const tabs = within(tabNav()).getAllByRole('link')
    expect(tabs.map((t) => t.textContent)).toEqual(['개요', '이슈', '타임라인', '사이클', '버전'])
    expect(within(tabNav()).queryByRole('link', { name: '노트' })).not.toBeInTheDocument()
    // 탭 패턴(tablist·tab·aria-selected)이 아니다 — 패널·화살표 키 이동이 없는 페이지 이동 링크라 그 계약을 걸지 않는다.
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument()
    expect(screen.queryByRole('tab')).not.toBeInTheDocument()
    // 이슈 탭 링크는 고정 주소 /projects/WP/issues(WP-2085) — 홈(/projects/WP)은 마지막 탭 복원이 걸려 이슈 목록이 안 열릴 수 있다.
    expect(tab('issues')).toHaveAttribute('href', `/projects/${KEY}/issues`)
    expect(tab('cycles')).toHaveAttribute('href', `/projects/${KEY}/cycles`)

    // 머리줄 — 이름·키, 설정·+ 새 이슈. 예전 사이클·버전·타임라인 단추는 없다.
    const header = screen.getByTestId('page-header')
    expect(within(header).getByRole('heading', { name: '워크플레이스' })).toBeInTheDocument()
    expect(header).toHaveTextContent(KEY)
    expect(within(header).getByRole('link', { name: '설정' })).toHaveAttribute('href', `/projects/${KEY}/settings`)
    expect(within(header).getByRole('button', { name: '+ 새 이슈' })).toBeInTheDocument()
    for (const name of ['사이클', '버전', '타임라인']) {
      expect(within(header).queryByRole('link', { name })).not.toBeInTheDocument()
    }

    // 이슈 탭 클릭 — 이슈 목록이 열리고(되돌리지 않음), 이슈 탭을 기억한다.
    await user.click(tab('issues'))
    expect(await screen.findByRole('region', { name: '이슈' })).toBeInTheDocument()
    expect(location()).toBe(`/projects/${KEY}/issues`)
    expect(tab('issues')).toHaveAttribute('aria-current', 'page')
    await waitFor(() => expect(stored()).toBe('issues'))
  })

  test('사이클 탭을 연 뒤 링크로 /projects/WP 에 다시 들어오면 사이클로, 이슈 탭을 연 뒤면 이슈 탭으로 열린다', async () => {
    const { user, location } = renderPage(`/projects/${KEY}/cycles`, { handlers: appHandlers(), projectTabs: NO_MEMORY })
    expect(await screen.findByText('아직 사이클이 없습니다.', {}, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument()
    expect(tab('cycles')).toHaveAttribute('aria-current', 'page')

    // 개요 → 사이클 탭 클릭.
    await user.click(tab('overview'))
    await waitFor(() => expect(location()).toBe(`/projects/${KEY}/overview`))
    await user.click(tab('cycles'))
    await waitFor(() => expect(location()).toBe(`/projects/${KEY}/cycles`))

    // 사이드바의 프로젝트 링크(PUSH, 쿼리 없음) — 기억한 사이클로 바꿔 보낸다.
    await user.click(await screen.findByTestId(`team-project-${KEY}`))
    await waitFor(() => expect(location()).toBe(`/projects/${KEY}/cycles`))
    expect(screen.getByText('아직 사이클이 없습니다.')).toBeInTheDocument()

    // 이슈 탭 클릭 — 정식 주소 /projects/WP/issues 로 간다(되돌리지 않음).
    await user.click(tab('issues'))
    await waitFor(() => expect(location()).toBe(`/projects/${KEY}/issues`))
    expect(tab('issues')).toHaveAttribute('aria-current', 'page')
    expect(await screen.findByRole('region', { name: '이슈' })).toBeInTheDocument()
    await waitFor(() => expect(stored()).toBe('issues'))

    // 다시 사이드바 링크 — 기억이 이슈라 이슈 탭 그대로.
    await user.click(screen.getByTestId(`team-project-${KEY}`))
    await settleHistory()
    expect(location()).toBe(`/projects/${KEY}/issues`)
    expect(tab('issues')).toHaveAttribute('aria-current', 'page')
  })

  test('기억이 개요여도 /projects/WP/issues 로 직접 들어오면 이슈 목록에 머문다 — 홈(/projects/WP)만 기억한 탭으로 보낸다(WP-2085)', async () => {
    rememberProjectTab(KEY, 'overview')
    const { location } = renderPage(`/projects/${KEY}/issues`, { handlers: appHandlers(), projectTabs: NO_MEMORY })
    expect(await screen.findByRole('region', { name: '이슈' }, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument()
    await settleHistory()
    expect(location()).toBe(`/projects/${KEY}/issues`)
    expect(tab('issues')).toHaveAttribute('aria-current', 'page')
    expect(screen.queryByTestId('project-overview-widgets')).not.toBeInTheDocument()
  })

  test('기억이 이슈일 때 첫 진입 /projects/WP 는 정식 주소 /projects/WP/issues 로 바꿔 보낸다(WP-2085)', async () => {
    rememberProjectTab(KEY, 'issues')
    const { location } = renderPage(`/projects/${KEY}`, { handlers: appHandlers(), projectTabs: NO_MEMORY })
    expect(await screen.findByRole('region', { name: '이슈' }, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument()
    await settleHistory()
    expect(location()).toBe(`/projects/${KEY}/issues`)
  })

  test('기억이 개요일 때 조건 없는 /projects/WP 는 여전히 개요로 보낸다(WP-2085)', async () => {
    rememberProjectTab(KEY, 'overview')
    const { location } = renderPage(`/projects/${KEY}`, { handlers: appHandlers(), projectTabs: NO_MEMORY })
    expect(await screen.findByTestId('project-overview-widgets', {}, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument()
    expect(location()).toBe(`/projects/${KEY}/overview`)
  })

  test('쿼리가 있는 기존 주소(/projects/WP?view=board)는 기억과 상관없이 이슈 탭 보드를 그대로 연다', async () => {
    rememberProjectTab(KEY, 'cycles')
    const { location } = renderPage(`/projects/${KEY}?view=board`, { handlers: appHandlers(), projectTabs: NO_MEMORY })
    expect(await screen.findByTestId('board-scroll', {}, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument()
    expect(location()).toBe(`/projects/${KEY}?view=board`)
    expect(tab('issues')).toHaveAttribute('aria-current', 'page')
  })

  test('기존 버전 주소(/projects/WP/versions)는 버전 탭, 이슈 상세(/projects/WP/issues/1)는 탭 줄 없는 상세 화면이다', async () => {
    const { location } = renderPage(`/projects/${KEY}/versions`, {
      projectTabs: NO_MEMORY,
      handlers: [
        ...appHandlers(),
        ...issueDetailSubHandlers({ key: KEY, number: 1, detail: createIssueDetail({ summary: createIssue({ id: 1, number: 1, title: '상세 이슈' }) }) }),
      ],
    })
    expect(await screen.findByTestId('version-empty', {}, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument()
    expect(tab('versions')).toHaveAttribute('aria-current', 'page')
    expect(location()).toBe(`/projects/${KEY}/versions`)

    // 이슈 상세는 탭 레이아웃 밖 — 탭 줄이 없다. 목록 화면 링크를 거치지 않고 주소로 연다.
    await act(async () => {
      window.history.pushState(null, '', `/projects/${KEY}/issues/1`)
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    const heading = await screen.findByTestId('issue-title-heading', {}, { timeout: PAGE_LOAD_TIMEOUT })
    expect(heading).toHaveTextContent('상세 이슈')
    expect(queryTabNav()).not.toBeInTheDocument()
  })
})

// ── 되돌리기 규칙(레이아웃 + 자리 표시 본문) ─────────────────────────────────

/** 탭 본문 자리 — 이 탭이 그려졌음을 보이고, 이동 종류(PUSH·REPLACE·쿼리 PUSH)를 직접 만든다. */
function Body({ name }: { name: string }) {
  const navigate = useNavigate()
  return (
    <div>
      <p>{name} 본문</p>
      <button type="button" onClick={() => navigate(`/projects/${KEY}`)}>PUSH 진입</button>
      <button type="button" onClick={() => navigate(`/projects/${KEY}`, { replace: true })}>REPLACE 진입</button>
      <button type="button" onClick={() => navigate(`/projects/${KEY}?view=board`)}>쿼리 진입</button>
      <button type="button" onClick={() => navigate(`/projects/${KEY}/timeline`)}>타임라인 PUSH</button>
    </div>
  )
}

/** 레이아웃 아래 이슈(index)·개요·타임라인·사이클·버전 자리 표시 본문. */
const tabRoutes = (
  <Route path="/projects/:key" element={<ProjectTabsLayout />}>
    <Route index element={<Body name="이슈" />} />
    <Route path="issues" element={<Body name="이슈" />} />
    <Route path="overview" element={<Body name="개요" />} />
    <Route path="timeline" element={<Body name="타임라인" />} />
    <Route path="cycles" element={<Body name="사이클" />} />
    <Route path="versions" element={<Body name="버전" />} />
  </Route>
)

/** 레이아웃을 path 에서 띄운다 — 프로젝트 응답만 준다(404 면 status). */
function openLayout(path: string, project: ProjectResponse | 404 = createProject({ key: KEY })) {
  return renderRoutesScreen(tabRoutes, path, {
    projectTabs: NO_MEMORY,
    handlers: [
      http.get(`/api/v1/projects/${KEY}`, () =>
        project === 404
          ? HttpResponse.json({ status: 404, message: '프로젝트를 찾을 수 없습니다' }, { status: 404 })
          : HttpResponse.json(project),
      ),
    ],
  })
}

describe('프로젝트 탭 — 마지막 탭으로 되돌리기', () => {
  test('첫 진입(주소 입력·새로고침)은 기억한 탭으로 바꿔 보내고, 되돌리는 렌더에서 이슈 탭을 기억에 쓰지 않는다', async () => {
    rememberProjectTab(KEY, 'cycles')
    const setItem = spySetItem()
    const { location } = openLayout(`/projects/${KEY}`)
    expect(await screen.findByText('사이클 본문', {}, { timeout: SCREEN_LOAD_TIMEOUT })).toBeInTheDocument()
    expect(location()).toBe(`/projects/${KEY}/cycles`)
    // 이슈 본문은 한 번도 그리지 않았고, 이슈 탭을 쓰지 않았다.
    expect(setItem.mock.calls.filter(([k, v]) => k === STORE_KEY && v === 'issues')).toEqual([])
    expect(stored()).toBe('cycles')
  })

  test('앱 안 링크(PUSH)로 조건 없이 들어오면 기억한 탭으로 — 이슈 본문을 그리지 않는다', async () => {
    const setItem = spySetItem()
    const { user, location } = openLayout(`/projects/${KEY}/cycles`)
    await screen.findByText('사이클 본문', {}, { timeout: SCREEN_LOAD_TIMEOUT })
    await waitFor(() => expect(stored()).toBe('cycles'))
    await user.click(screen.getByRole('button', { name: 'PUSH 진입' }))
    await waitFor(() => expect(location()).toBe(`/projects/${KEY}/cycles`))
    expect(screen.queryByText('이슈 본문')).not.toBeInTheDocument()
    expect(setItem.mock.calls.filter(([k, v]) => k === STORE_KEY && v === 'issues')).toEqual([])
  })

  test('REPLACE 로 조건 없는 주소가 되면(화면 안에서 필터를 모두 지움) 이슈 탭에 머문다', async () => {
    const { user, location } = openLayout(`/projects/${KEY}/cycles`)
    await screen.findByText('사이클 본문', {}, { timeout: SCREEN_LOAD_TIMEOUT })
    await user.click(screen.getByRole('button', { name: 'REPLACE 진입' }))
    expect(await screen.findByText('이슈 본문')).toBeInTheDocument()
    expect(location()).toBe(`/projects/${KEY}`)
    await waitFor(() => expect(stored()).toBe('issues'))
  })

  test('뒤로 가기(POP)로 조건 없는 /projects/WP 에 돌아오면 다른 탭으로 튕기지 않고, 이슈 탭으로 기억을 덮어쓰지 않는다', async () => {
    const setItem = spySetItem()
    const { user, location } = openLayout(`/projects/${KEY}/cycles`)
    await screen.findByText('사이클 본문', {}, { timeout: SCREEN_LOAD_TIMEOUT })
    // 상태 없이 /projects/WP 기록을 만든다(REPLACE) → 타임라인으로 PUSH(기억 = 타임라인) → 뒤로 가기.
    await user.click(screen.getByRole('button', { name: 'REPLACE 진입' }))
    await screen.findByText('이슈 본문')
    await user.click(screen.getByRole('button', { name: '타임라인 PUSH' }))
    await screen.findByText('타임라인 본문')
    await waitFor(() => expect(stored()).toBe('timeline'))
    setItem.mockClear()
    await act(async () => {
      window.history.back()
      await settleHistory()
    })
    expect(await screen.findByText('이슈 본문')).toBeInTheDocument()
    await settleHistory()
    expect(location()).toBe(`/projects/${KEY}`)
    // POP 도착은 사용자가 고른 탭이 아니다 — 기억은 타임라인 그대로(다음 링크 진입이 타임라인으로 열린다).
    expect(setItem.mock.calls.filter(([k]) => k === STORE_KEY)).toEqual([])
    expect(stored()).toBe('timeline')
  })

  test('탭을 눌러 옮겨 다녀도 방문 기록이 쌓이지 않는다(replace) — 모바일 ‹ 가 탭을 하나씩 거슬러 가지 않는다', async () => {
    const { user, location } = openLayout(`/projects/${KEY}/cycles`)
    await screen.findByText('사이클 본문', {}, { timeout: SCREEN_LOAD_TIMEOUT })
    const before = window.history.length
    await user.click(tab('overview'))
    await screen.findByText('개요 본문')
    await user.click(tab('timeline'))
    await screen.findByText('타임라인 본문')
    await user.click(tab('issues'))
    expect(await screen.findByText('이슈 본문')).toBeInTheDocument()
    expect(location()).toBe(`/projects/${KEY}/issues`)
    expect(window.history.length).toBe(before)
    // 이슈 탭 클릭(REPLACE)도 고른 탭이라 기억한다.
    await waitFor(() => expect(stored()).toBe('issues'))
  })

  test('이슈 탭을 눌러 온 이동과 쿼리가 있는 주소는 되돌리지 않는다', async () => {
    const { user, location } = openLayout(`/projects/${KEY}/cycles`)
    await screen.findByText('사이클 본문', {}, { timeout: SCREEN_LOAD_TIMEOUT })
    await user.click(tab('issues'))
    expect(await screen.findByText('이슈 본문')).toBeInTheDocument()
    expect(location()).toBe(`/projects/${KEY}/issues`)

    // 기억을 사이클로 돌려 두고 쿼리가 있는 주소로 PUSH — 이슈 탭 그대로.
    await user.click(tab('cycles'))
    await screen.findByText('사이클 본문')
    await waitFor(() => expect(stored()).toBe('cycles'))
    await user.click(screen.getByRole('button', { name: '쿼리 진입' }))
    expect(await screen.findByText('이슈 본문')).toBeInTheDocument()
    expect(location()).toBe(`/projects/${KEY}?view=board`)
  })

  test.each(['notes', 'foo'])('기억한 값이 %s(숨긴 탭·모르는 값)면 기억 없음과 같이 기본 탭(개요)으로 연다', async (value) => {
    window.localStorage.setItem(STORE_KEY, value)
    const { location } = openLayout(`/projects/${KEY}`)
    expect(await screen.findByText('개요 본문', {}, { timeout: SCREEN_LOAD_TIMEOUT })).toBeInTheDocument()
    await settleHistory()
    expect(location()).toBe(`/projects/${KEY}/overview`)
    expect(screen.queryByText('이슈 본문')).not.toBeInTheDocument()
  })

  test('개인 프로젝트는 탭 줄·팀 머리줄 없이 개인 이슈 화면만 — 주소 그대로, 기억을 읽지도 쓰지도 않는다', async () => {
    rememberProjectTab(KEY, 'cycles')
    const getItem = vi.spyOn(window.localStorage, 'getItem')
    const setItem = spySetItem()
    const { location } = openLayout(`/projects/${KEY}`, createProject({ key: KEY, type: 'PERSONAL' }))
    expect(await screen.findByText('개인 이슈 화면', {}, { timeout: SCREEN_LOAD_TIMEOUT })).toBeInTheDocument()
    // 팀 이슈 탭(index 본문)은 그리지 않는다 — 개인/팀 판단은 레이아웃 한 곳.
    expect(screen.queryByText('이슈 본문')).not.toBeInTheDocument()
    await settleHistory()
    expect(location()).toBe(`/projects/${KEY}`)
    expect(queryTabNav()).not.toBeInTheDocument()
    expect(screen.queryByTestId('page-header')).not.toBeInTheDocument()
    expect(getItem.mock.calls.filter(([k]) => k === STORE_KEY)).toEqual([])
    expect(setItem.mock.calls.filter(([k]) => k === STORE_KEY)).toEqual([])
  })

  test('개인 프로젝트의 /projects/WP/issues 는 개인 이슈 화면을 그대로 연다 — 주소 유지, 탭 줄 없음(WP-2085)', async () => {
    const { location } = openLayout(`/projects/${KEY}/issues`, createProject({ key: KEY, type: 'PERSONAL' }))
    expect(await screen.findByText('개인 이슈 화면', {}, { timeout: SCREEN_LOAD_TIMEOUT })).toBeInTheDocument()
    await settleHistory()
    expect(location()).toBe(`/projects/${KEY}/issues`)
    expect(queryTabNav()).not.toBeInTheDocument()
  })

  test('개인 프로젝트로 개요 탭 주소를 열면 이슈 화면(/projects/ME/issues)으로 보낸다 — 크래시·탭 줄 없음', async () => {
    const { location } = openLayout(`/projects/${KEY}/overview`, createProject({ key: KEY, type: 'PERSONAL' }))
    expect(await screen.findByText('개인 이슈 화면', {}, { timeout: SCREEN_LOAD_TIMEOUT })).toBeInTheDocument()
    await settleHistory()
    expect(location()).toBe(`/projects/${KEY}/issues`)
    expect(screen.queryByText('개요 본문')).not.toBeInTheDocument()
    expect(queryTabNav()).not.toBeInTheDocument()
    expect(screen.queryByTestId('page-header')).not.toBeInTheDocument()
  })

  test.each([
    ['cycles', '사이클'],
    ['timeline', '타임라인'],
    ['versions', '버전'],
  ])('개인 프로젝트의 %s 주소는 main 처럼 화면 이름 머리줄·← 돌아가기와 Page 틀 안에서 연다 — 탭 줄 없음', async (path, title) => {
    const { user, location } = openLayout(`/projects/${KEY}/${path}`, createProject({ key: KEY, type: 'PERSONAL' }))
    const body = await screen.findByText(`${title} 본문`, {}, { timeout: SCREEN_LOAD_TIMEOUT })
    await settleHistory()
    expect(location()).toBe(`/projects/${KEY}/${path}`)
    expect(queryTabNav()).not.toBeInTheDocument()
    // 본문은 Page(세로 flex 전체 높이 틀) 안 — 스크롤·타임라인 고정 높이가 이 부모에 기댄다.
    expect(screen.getByTestId('project-personal-page')).toContainElement(body)
    const header = screen.getByTestId('page-header')
    expect(within(header).getByRole('heading', { name: title })).toBeInTheDocument()
    expect(header).toHaveTextContent(KEY)
    // 팀 머리줄 단추(설정·+ 새 이슈)는 없다 — 개인 프로젝트 화면 머리줄은 main 과 같다.
    expect(within(header).queryByRole('button', { name: '+ 새 이슈' })).not.toBeInTheDocument()
    await user.click(within(header).getByRole('button', { name: '프로젝트로 돌아가기' }))
    expect(await screen.findByText('개인 이슈 화면')).toBeInTheDocument()
    expect(location()).toBe(`/projects/${KEY}/issues`)
  })

  test('없는 프로젝트(404)는 「프로젝트를 불러올 수 없습니다」 — 기억을 읽지도 쓰지도 않는다', async () => {
    const getItem = vi.spyOn(window.localStorage, 'getItem')
    const { location } = openLayout(`/projects/${KEY}`, 404)
    expect(await screen.findByRole('heading', { name: '프로젝트를 불러올 수 없습니다' }, { timeout: SCREEN_LOAD_TIMEOUT })).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('프로젝트를 불러올 수 없습니다')
    expect(location()).toBe(`/projects/${KEY}`)
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument()
    expect(getItem.mock.calls.filter(([k]) => k === STORE_KEY)).toEqual([])
    expect(stored()).toBeNull()
  })

  // WP-3049 — 5xx 는 없음·권한 없음이 아니라 일시 장애다. 안내를 가르고, 다시 부르는 동안에도 안내를 지킨다.
  test('프로젝트 조회가 500 이면 「불러오지 못했습니다」+ 다시 시도 — 다시 부르는 동안 안내가 남고, 성공하면 탭 줄이 뜬다', async () => {
    const release = gate()
    let calls = 0
    const { user } = renderRoutesScreen(tabRoutes, `/projects/${KEY}`, {
      projectTabs: NO_MEMORY,
      handlers: [
        http.get(`/api/v1/projects/${KEY}`, async () => {
          calls += 1
          if (calls === 1) return HttpResponse.json({ status: 500, message: '서버 오류' }, { status: 500 })
          await release.promise
          return HttpResponse.json(createProject({ key: KEY }))
        }),
      ],
    })
    expect(await screen.findByText('프로젝트를 불러오지 못했습니다', {}, { timeout: SCREEN_LOAD_TIMEOUT })).toBeInTheDocument()
    expect(screen.queryByText('요청한 프로젝트가 존재하지 않거나 접근 권한이 없습니다.')).not.toBeInTheDocument()
    await clickRetryAndExpectErrorKept(user, 'project-load-error', () => calls)
    release.release()
    expect(await screen.findByRole('navigation', { name: '프로젝트 탭' }, { timeout: SCREEN_LOAD_TIMEOUT })).toBeInTheDocument()
    expect(screen.queryByTestId('project-load-error')).not.toBeInTheDocument()
  })

  // WP-3057 — 데이터를 받은 뒤 배경 재조회가 5xx 로 실패하면 탭 줄·본문을 지우지 않고, 403·404(권한 잃음·삭제)면 전체 안내로 바꾼다.
  test.each([
    { status: 500, keeps: true },
    { status: 403, keeps: false },
    { status: 404, keeps: false },
  ])('데이터를 받은 뒤 프로젝트 재조회가 $status 이면 탭을 유지하는가: $keeps (WP-3057)', async ({ status, keeps }) => {
    // 첫 조회는 200, fail 을 켠 뒤의 재조회는 status
    let fail = false
    const { queryClient } = renderRoutesScreen(tabRoutes, `/projects/${KEY}`, {
      projectTabs: NO_MEMORY,
      handlers: [
        http.get(`/api/v1/projects/${KEY}`, () =>
          fail ? HttpResponse.json({ status, message: '실패' }, { status }) : HttpResponse.json(createProject({ key: KEY })),
        ),
      ],
    })
    expect(await screen.findByRole('navigation', { name: '프로젝트 탭' }, { timeout: SCREEN_LOAD_TIMEOUT })).toBeInTheDocument()

    // 프로젝트 쿼리만 다시 불러 실패로 끝나게 한다 — refetchQueries 는 요청이 끝난 뒤 풀린다
    fail = true
    await queryClient.refetchQueries({ queryKey: projectKeys.detail(KEY) })
    expect(queryClient.getQueryState(projectKeys.detail(KEY))?.status).toBe('error')

    if (keeps) {
      expect(screen.queryByTestId('project-load-error')).not.toBeInTheDocument()
      expect(screen.getByRole('navigation', { name: '프로젝트 탭' })).toBeInTheDocument()
    } else {
      expect(await screen.findByRole('heading', { name: '프로젝트를 불러올 수 없습니다' })).toBeInTheDocument()
      expect(screen.queryByRole('navigation', { name: '프로젝트 탭' })).not.toBeInTheDocument()
    }
  })
})

// ── 사이클 미리 받기(WP-1929 리뷰 항목 4) ───────────────────────────────────
// 이슈 탭의 그룹 판정(기본이 사이클 그룹이면)이 본문 청크 로딩에 묶이지 않도록 레이아웃이 사이클을 앞에서 받는다.
// 붙는 범위를 고정한다 — 이슈 탭이면 1건(레이아웃 한 번), 기본 경로에서 다른 탭으로 보내는 중(redirect)과
// 다른 탭 주소에서는 0건(그 탭에서 쓰이지 않을 요청이 붙지 않는다).
describe('프로젝트 탭 — 사이클 미리 받기(WP-1929)', () => {
  const CYCLES = `/api/v1/projects/${KEY}/cycles`

  test('이슈 탭에서만 사이클을 1건 받는다 — 레이아웃 미리 받기', async () => {
    rememberProjectTab(KEY, 'issues')
    const requests = recordRequests()
    openLayout(`/projects/${KEY}`)
    await screen.findByText('이슈 본문', {}, { timeout: SCREEN_LOAD_TIMEOUT })
    await waitFor(() => expect(requests.count('GET', CYCLES)).toBe(1))
    expect(requests.count('GET', CYCLES)).toBe(1)
  })

  test('기본 경로에서 기본 탭(개요)으로 보내는 동안에는 사이클을 요청하지 않는다 — redirect 가 끝난 뒤에도 0건', async () => {
    const requests = recordRequests()
    const { location } = openLayout(`/projects/${KEY}`)
    await screen.findByText('개요 본문', {}, { timeout: SCREEN_LOAD_TIMEOUT })
    await settleHistory()
    expect(location()).toBe(`/projects/${KEY}/overview`)
    // 이슈 본문은 그리지 않았고, 쓰지도 않을 사이클도 부르지 않았다.
    expect(screen.queryByText('이슈 본문')).not.toBeInTheDocument()
    expect(requests.count('GET', CYCLES)).toBe(0)
  })

  test('다른 탭 주소로 열면 사이클을 요청하지 않는다', async () => {
    const requests = recordRequests()
    openLayout(`/projects/${KEY}/cycles`)
    await screen.findByText('사이클 본문', {}, { timeout: SCREEN_LOAD_TIMEOUT })
    expect(requests.count('GET', CYCLES)).toBe(0)
  })
})
