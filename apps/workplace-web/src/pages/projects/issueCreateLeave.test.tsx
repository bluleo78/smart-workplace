// 적던 새 이슈를 두고 다른 화면으로 가는 이동(WP-3640) — 검색 결과·링크처럼 앱 안 이동은 창을 지우므로 먼저 버릴지 묻는다.
// 팔레트가 닫힌 뒤 확인 창의 초점·겹침은 실제 브라우저가 필요해 E2E(issue-create-help.spec, @input)가 본다.
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { Link, Route, Routes, useNavigate } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { SearchTrigger } from '@/components/search/SearchTrigger'
import { usePersonCardAssign } from '@/components/users/personCard/PersonCardAssignContext'
import { IssueCreateDialog } from '@/pages/projects/components/IssueCreateDialog'
import { GlobalPersonCardAssignHost } from '@/pages/projects/components/PersonCardAssignHost'
import ProjectDetailPage from '@/pages/projects/ProjectDetailPage'
import { createDialogHandlers, fillIssueDraft, renderCreateDialog } from '@/test/kits/projects/issueCreateDialogScreen'
import { projectScreen } from '@/test/kits/projects/projectScreens'
import { projectTabsRoute } from '@/test/kits/projects/projectTabs'
import { renderRoutesScreen, SCREEN_LOAD_TIMEOUT } from '@/test/kits/projects/routeScreen'
import { editorOf } from '@/test/kits/richEditor'
import { gate } from '@/test/loadErrorRetry'
import { emptySearchHandlers } from '@/test/msw/searchHandlers'
import { renderScreen } from '@/test/renderScreen'

import { createIssue } from '../../../e2e/factories/issue.factory'
import { systemTypes } from '../../../e2e/factories/issueType.factory'
import { createProject } from '../../../e2e/factories/project.factory'

const KEY = 'WP'
const API = '/api/v1'
const HERE = `/projects/${KEY}`
const THERE = '/projects/AP'

/** 만들기 창과 검색 팔레트 「전체」 탭이 부르는 조회 — 프로젝트 목록의 AP 가 검색 결과로 걸린다. */
const handlers = () => [
  http.post(`${API}/projects/${KEY}/issues`, () => HttpResponse.json(createIssue({ number: 9 }), { status: 201 })),
  http.get(`${API}/projects`, () =>
    HttpResponse.json({ content: [createProject({ key: 'AP', name: '알파 프로젝트' })], page: 0, size: 100, totalElements: 1, totalPages: 1 }),
  ),
  ...createDialogHandlers(KEY),
  ...emptySearchHandlers(),
]

/** 프로젝트를 고르는 창 — 고를 수 있는 프로젝트가 둘(AP·WP)이다. */
const twoProjectHandlers = () => [
  http.get(`${API}/projects`, () =>
    HttpResponse.json({
      content: [createProject({ id: 2, key: 'AP', name: '알파 프로젝트' }), createProject({ key: KEY, name: '원래 프로젝트' })],
      page: 0, size: 100, totalElements: 2, totalPages: 1,
    }),
  ),
  ...createDialogHandlers('AP'),
  ...handlers(),
]

/** 프로젝트 화면처럼 라우트 안에 사는 만들기 창 — 다른 화면으로 가면 창째 사라진다. */
function Host() {
  const [open, setOpen] = useState(true)
  return <IssueCreateDialog projectKey={KEY} open={open} onOpenChange={setOpen} />
}

function Shell() {
  return (
    <>
      {/* 모달의 body 차단 밖에 둔 상단 검색 단추와, AI 답변 링크 같은 창 밖 앱 안 링크. */}
      <div style={{ pointerEvents: 'auto' }}>
        <SearchTrigger />
        <Link to={THERE}>답변 링크</Link>
        <Link to={`${HERE}?preview=1#top`}>같은 화면 링크</Link>
      </div>
      <Routes>
        <Route path={HERE} element={<Host />} />
        <Route path={THERE} element={<p>다른 화면</p>} />
      </Routes>
    </>
  )
}

beforeEach(() => localStorage.clear())
afterEach(() => {
  localStorage.clear()
  vi.restoreAllMocks()
})

const render = () => renderScreen(<Shell />, { path: HERE, handlers: handlers() })
const discardDialog = () => screen.queryByTestId('issue-create-discard-dialog')
const createDialog = () => screen.queryByRole('dialog', { name: '새 이슈' })
const titleInput = () => document.getElementById('issue-title') as HTMLInputElement

/** 상단 검색에서 「알파」를 찾아 결과를 고른다. */
async function pickResult(user: ReturnType<typeof renderScreen>['user']) {
  await user.click(screen.getByTestId('global-search-toggle'))
  await user.type(await screen.findByTestId('global-search-input'), '알파')
  await user.click(await screen.findByRole('option', { name: /알파 프로젝트/ }))
  await waitFor(() => expect(screen.queryByTestId('global-search')).not.toBeInTheDocument())
}

/** 화면 밖 링크 누름 — 모달 창의 가림을 거치지 않고 앱 안 이동만 낸다. */
const clickLink = (name: string) => fireEvent.click(screen.getByText(name))

describe('적던 새 이슈를 두고 다른 화면으로', () => {
  it('검색 결과를 고르면 주소를 두고 묻고, 「계속 작성」이면 창과 내용이 남는다', async () => {
    const { user, location } = render()
    const { title, body } = await fillIssueDraft()
    await pickResult(user)

    expect(await screen.findByTestId('issue-create-discard-dialog')).toBeInTheDocument()
    expect(location()).toBe(HERE)

    await user.click(screen.getByTestId('issue-create-discard-keep'))
    await waitFor(() => expect(discardDialog()).not.toBeInTheDocument())
    expect(location()).toBe(HERE)
    await waitFor(() => expect(createDialog()).toContainElement(document.activeElement as HTMLElement))
    expect(titleInput()).toBe(title)
    expect(title).toHaveValue('적던 제목')
    expect(screen.getByTestId('issue-body')).toBe(body)
    expect(editorOf(body).state.doc.textContent).toBe('적던 본문')
  })

  it('「버리기」면 창을 닫고 붙든 이동을 한 번 한다', async () => {
    const { user, location } = render()
    await fillIssueDraft()
    await pickResult(user)
    await screen.findByTestId('issue-create-discard-dialog')
    const push = vi.spyOn(window.history, 'pushState')

    await user.click(screen.getByTestId('issue-create-discard-confirm'))

    expect(await screen.findByText('다른 화면')).toBeInTheDocument()
    expect(location()).toBe(THERE)
    expect(push).toHaveBeenCalledTimes(1)
    expect(createDialog()).not.toBeInTheDocument()
  })

  it('붙든 링크를 두 번 눌러도 버린 뒤 한 번만 옮긴다', async () => {
    const { user, location } = render()
    await fillIssueDraft()
    clickLink('답변 링크')
    clickLink('답변 링크')
    await screen.findByTestId('issue-create-discard-dialog')
    expect(location()).toBe(HERE)
    const push = vi.spyOn(window.history, 'pushState')

    await user.click(screen.getByTestId('issue-create-discard-confirm'))

    await waitFor(() => expect(location()).toBe(THERE))
    expect(push).toHaveBeenCalledTimes(1)
  })

  it('「계속 작성」으로 버린 이동은 나중에 창을 닫아도 살아나지 않는다', async () => {
    const { user, location } = render()
    await fillIssueDraft()
    clickLink('답변 링크')
    await user.click(await screen.findByTestId('issue-create-discard-keep'))
    await waitFor(() => expect(discardDialog()).not.toBeInTheDocument())

    await user.click(screen.getByRole('button', { name: '취소' }))
    await user.click(await screen.findByTestId('issue-create-discard-confirm'))

    await waitFor(() => expect(createDialog()).not.toBeInTheDocument())
    expect(location()).toBe(HERE)
  })

  it('빈 창이면 묻지 않고 바로 옮긴다', async () => {
    const { user, location } = render()
    await screen.findByTestId('issue-body')
    await pickResult(user)
    expect(await screen.findByText('다른 화면')).toBeInTheDocument()
    expect(location()).toBe(THERE)
    expect(discardDialog()).not.toBeInTheDocument()
  })

  it('같은 화면 안의 이동(쿼리·해시)은 묻지 않는다', async () => {
    const { location } = render()
    await fillIssueDraft()
    clickLink('같은 화면 링크')
    await waitFor(() => expect(location()).toBe(`${HERE}?preview=1`))
    expect(discardDialog()).not.toBeInTheDocument()
    expect(titleInput()).toHaveValue('적던 제목')
  })

  it('만들기에 성공하면 묻지 않고, 그 뒤 이동도 붙들지 않는다', async () => {
    const { user, location } = render()
    await fillIssueDraft()
    await user.click(screen.getByRole('button', { name: '생성' }))
    await waitFor(() => expect(createDialog()).not.toBeInTheDocument())
    expect(discardDialog()).not.toBeInTheDocument()

    clickLink('답변 링크')
    await waitFor(() => expect(location()).toBe(THERE))
    expect(discardDialog()).not.toBeInTheDocument()
  })
})

describe('만들기 응답을 기다리는 사이의 이동', () => {
  it('저장이 끝나면 두 창이 닫히고 고른 화면으로 한 번 옮긴다', async () => {
    const { promise, release } = gate()
    const { user, location } = renderScreen(<Shell />, {
      path: HERE,
      handlers: [
        http.post(`${API}/projects/${KEY}/issues`, async () => {
          await promise
          return HttpResponse.json(createIssue({ number: 9 }), { status: 201 })
        }),
        ...handlers(),
      ],
    })
    await fillIssueDraft()
    await user.click(screen.getByRole('button', { name: '생성' }))
    await pickResult(user)
    await screen.findByTestId('issue-create-discard-dialog')
    expect(location()).toBe(HERE)
    const push = vi.spyOn(window.history, 'pushState')

    release()

    await waitFor(() => expect(location()).toBe(THERE))
    expect(push).toHaveBeenCalledTimes(1)
    expect(discardDialog()).not.toBeInTheDocument()
    expect(createDialog()).not.toBeInTheDocument()
  })
})

describe('늦게 온 만들기 응답', () => {
  it('닫고 다시 연 창은 닫지 않고, 새로 적던 내용도 남는다', async () => {
    const { promise, release } = gate()
    const posts: string[] = []
    const { user } = renderCreateDialog(KEY, [
      http.post(`${API}/projects/${KEY}/issues`, async ({ request }) => {
        posts.push(((await request.json()) as { title: string }).title)
        if (posts.length === 1) await promise
        return HttpResponse.json(createIssue({ number: 9 }), { status: 201 })
      }),
    ])
    await user.click(screen.getByRole('button', { name: '+ 새 이슈' }))
    await fillIssueDraft()
    await user.click(screen.getByRole('button', { name: '생성' }))
    await waitFor(() => expect(posts).toEqual(['적던 제목']))
    await user.click(screen.getByRole('button', { name: '취소' }))
    await user.click(await screen.findByTestId('issue-create-discard-confirm'))
    await waitFor(() => expect(createDialog()).not.toBeInTheDocument())

    await user.click(screen.getByRole('button', { name: '+ 새 이슈' }))
    await screen.findByTestId('issue-body')
    fireEvent.change(titleInput(), { target: { value: '다음 이슈' } })
    // 앞 요청이 아직 안 끝났어도 새 창의 단추는 잠기지 않는다.
    expect(screen.getByRole('button', { name: '생성' })).toBeEnabled()

    release()

    expect(await screen.findByText('이슈를 생성했습니다')).toBeInTheDocument()
    expect(createDialog()).toBeInTheDocument()
    expect(titleInput()).toHaveValue('다음 이슈')

    await user.click(screen.getByRole('button', { name: '생성' }))
    await waitFor(() => expect(createDialog()).not.toBeInTheDocument())
    expect(posts).toEqual(['적던 제목', '다음 이슈'])
  })

  it('만드는 동안은 프로젝트를 바꿀 수 없고, 실패하면 다시 고를 수 있다', async () => {
    const { promise, release } = gate()
    const posts: string[] = []
    const { user } = renderScreen(<IssueCreateDialog projectKey={KEY} selectProject open onOpenChange={() => {}} />, {
      path: HERE,
      handlers: [
        http.post(`${API}/projects/:key/issues`, async ({ params }) => {
          posts.push(String(params.key))
          await promise
          return HttpResponse.json({ status: 500, message: '잠시 뒤 다시 시도해 주세요' }, { status: 500 })
        }),
        ...twoProjectHandlers(),
      ],
    })
    await fillIssueDraft()
    const project = screen.getByTestId('create-project-select')
    expect(project).not.toHaveAttribute('aria-disabled', 'true')

    await user.click(screen.getByRole('button', { name: '생성' }))
    await waitFor(() => expect(posts).toEqual([KEY]))
    expect(project).toHaveAttribute('aria-disabled', 'true')
    // 눌러도 목록이 열리지 않아 다른 프로젝트를 고를 수 없다.
    await user.click(project)
    expect(screen.queryByRole('option')).not.toBeInTheDocument()
    // 이미지 때문에 잠긴 것이 아니므로 그 안내는 보이지 않는다.
    expect(screen.queryByTestId('create-project-locked')).not.toBeInTheDocument()

    release()
    await waitFor(() => expect(project).not.toHaveAttribute('aria-disabled', 'true'))
    await user.click(project)
    expect(await screen.findByRole('option', { name: '알파 프로젝트' })).toBeInTheDocument()
    expect(titleInput()).toHaveValue('적던 제목')
  })
})

/** 프로젝트 탭 틀처럼 일부 화면(TAB) 사이에서만 남는 만들기 창 — 틀은 어느 주소에서든 그려 둔다. */
const TAB = '/projects/WP/cycles'
function TabsShell() {
  const [open, setOpen] = useState(true)
  const navigate = useNavigate()
  return (
    <>
      <div style={{ pointerEvents: 'auto' }}>
        <button type="button" onClick={() => navigate(HERE, { replace: true })}>주소 정리</button>
        <button type="button" onClick={() => setOpen((v) => !v)}>품은 쪽 여닫기</button>
        <Link to={HERE}>홈 링크</Link>
        <Link to={TAB}>탭 링크</Link>
        <Link to={THERE}>답변 링크</Link>
      </div>
      <IssueCreateDialog projectKey={KEY} open={open} onOpenChange={setOpen} outlivesRoute={(to) => to.pathname === TAB} />
    </>
  )
}

describe('탭 사이에서 남는 새 이슈 창', () => {
  it('남는 주소로 가면 묻지 않고 내용이 남으며, 벗어나는 주소면 묻는다', async () => {
    const { location } = renderScreen(<TabsShell />, { path: HERE, handlers: handlers() })
    const { title } = await fillIssueDraft()

    clickLink('탭 링크')
    await waitFor(() => expect(location()).toBe(TAB))
    expect(discardDialog()).not.toBeInTheDocument()
    expect(titleInput()).toBe(title)
    expect(title).toHaveValue('적던 제목')

    clickLink('답변 링크')
    expect(await screen.findByTestId('issue-create-discard-dialog')).toBeInTheDocument()
    expect(location()).toBe(TAB)
  })

  it('품은 쪽이 확인 창째 닫으면, 다시 연 빈 창은 버릴지 묻지 않고 옛 이동도 살아나지 않는다', async () => {
    const { location } = renderScreen(<TabsShell />, { path: HERE, handlers: handlers() })
    await fillIssueDraft()
    clickLink('답변 링크')
    await screen.findByTestId('issue-create-discard-dialog')

    clickLink('품은 쪽 여닫기')
    await waitFor(() => expect(createDialog()).not.toBeInTheDocument())
    clickLink('품은 쪽 여닫기')

    await screen.findByTestId('issue-body')
    expect(discardDialog()).not.toBeInTheDocument()
    expect(location()).toBe(HERE)
  })

  it('빈 창은 pathname 이 같아도 틀이 남지 않는 주소로 들어가면 닫는다', async () => {
    const { location } = renderScreen(<TabsShell />, { path: `${HERE}?view=board`, handlers: handlers() })
    await screen.findByTestId('issue-body')
    clickLink('홈 링크')
    await waitFor(() => expect(location()).toBe(HERE))
    await waitFor(() => expect(createDialog()).not.toBeInTheDocument())
  })

  it('빈 창은 남는 주소로 가도 닫는다 — 옮겨 간 화면을 덮지 않게', async () => {
    const { location } = renderScreen(<TabsShell />, { path: HERE, handlers: handlers() })
    await screen.findByTestId('issue-body')
    clickLink('탭 링크')
    await waitFor(() => expect(location()).toBe(TAB))
    await waitFor(() => expect(createDialog()).not.toBeInTheDocument())
    expect(discardDialog()).not.toBeInTheDocument()
  })
})

describe('같은 주소로 바꾸는 이동(replace)', () => {
  it('홈에서 AI 채팅을 열며 쿼리를 걷는 것처럼 화면이 그대로면 묻지 않는다', async () => {
    const { location } = renderScreen(<TabsShell />, { path: `${HERE}?aiChat=5`, handlers: handlers() })
    await fillIssueDraft()

    clickLink('주소 정리')

    await waitFor(() => expect(location()).toBe(HERE))
    expect(discardDialog()).not.toBeInTheDocument()
    expect(titleInput()).toHaveValue('적던 제목')
  })

  it('새로 들어가는 이동(push)은 같은 pathname 이어도 틀이 남지 않는 주소면 묻는다', async () => {
    const { location } = renderScreen(<TabsShell />, { path: `${HERE}?aiChat=5`, handlers: handlers() })
    await fillIssueDraft()

    clickLink('홈 링크')

    expect(await screen.findByTestId('issue-create-discard-dialog')).toBeInTheDocument()
    expect(location()).toBe(`${HERE}?aiChat=5`)
  })
})

/** 실제 프로젝트 화면(탭 레이아웃·이슈 본문)을 path 로 띄운다 — links 는 화면 밖 앱 안 링크(이름 = 주소). */
function renderProject(path: string, type: 'TEAM' | 'PERSONAL', links: string[]) {
  const api = projectScreen(KEY, { project: createProject({ key: KEY, type }), search: () => [] })
  return renderRoutesScreen(projectTabsRoute(<ProjectDetailPage />), path, {
    extra: <div style={{ pointerEvents: 'auto' }}>{links.map((to) => <Link key={to} to={to}>{to}</Link>)}</div>,
    handlers: [http.get(`${API}/projects/${KEY}/types`, () => HttpResponse.json(systemTypes())), ...api.handlers],
  })
}

// 조건 없는 주소로 옮기면 기억한 필터를 되살리는 동안 본문이 한 번 사라진다 — 창이 그 안에 있으면 내용이 함께 지워졌다.
describe('필터가 걸린 채 적다가 같은 화면의 조건 없는 주소로', () => {
  it('개인 프로젝트 — 묻지 않고 적던 내용이 남는다', async () => {
    const { user, location } = renderProject(`${HERE}?view=board`, 'PERSONAL', [HERE])
    await user.click(await screen.findByRole('button', { name: /빠른 추가/ }, { timeout: SCREEN_LOAD_TIMEOUT }))
    const { title, body } = await fillIssueDraft()

    clickLink(HERE)

    // 되살리기가 끝나 필터가 돌아온 뒤에도 같은 창이다.
    await waitFor(() => expect(location()).toBe(`${HERE}?view=board`))
    expect(await screen.findByTestId('personal-project-detail')).toBeInTheDocument()
    expect(discardDialog()).not.toBeInTheDocument()
    expect(titleInput()).toBe(title)
    expect(title).toHaveValue('적던 제목')
    expect(editorOf(body).state.doc.textContent).toBe('적던 본문')
  })

  it('팀 프로젝트의 「에픽 만들기」 — 이슈 탭 주소면 내용이 남고, 탭을 되돌리는 홈이면 먼저 묻는다', async () => {
    const tab = `${HERE}/issues`
    const { user, location } = renderProject(`${tab}?view=board`, 'TEAM', [tab, HERE])
    await user.click(await screen.findByTestId('epic-panel-toggle', {}, { timeout: SCREEN_LOAD_TIMEOUT }))
    await user.click(await screen.findByTestId('epic-create-button'))
    const { title } = await fillIssueDraft()
    expect(screen.getByTestId('create-type-select')).toHaveTextContent('에픽')

    clickLink(tab)

    await waitFor(() => expect(location()).toBe(`${tab}?view=board`))
    expect(await screen.findByTestId('epic-side-panel')).toBeInTheDocument()
    expect(discardDialog()).not.toBeInTheDocument()
    expect(titleInput()).toBe(title)
    expect(title).toHaveValue('적던 제목')
    expect(screen.getByTestId('create-type-select')).toHaveTextContent('에픽')

    clickLink(HERE)
    expect(await screen.findByTestId('issue-create-discard-dialog')).toBeInTheDocument()
    expect(titleInput()).toHaveValue('적던 제목')
  })
})

/** 「일 맡기기」 처리기를 부르는 단추 — AI 사람 카드 자리. */
function AssignButton() {
  const assign = usePersonCardAssign()
  return <button type="button" onClick={() => assign?.(7)}>일 맡기기</button>
}

describe('앱 전역에서 연 새 이슈 창', () => {
  it('화면이 바뀌어도 남으므로 이동을 붙들지 않는다', async () => {
    const { user, location } = renderScreen(
      <GlobalPersonCardAssignHost>
        <AssignButton />
        <div style={{ pointerEvents: 'auto' }}>
          <Link to={THERE}>답변 링크</Link>
        </div>
        <Routes>
          <Route path={HERE} element={<p>이 화면</p>} />
          <Route path={THERE} element={<p>다른 화면</p>} />
        </Routes>
      </GlobalPersonCardAssignHost>,
      {
        path: HERE,
        handlers: twoProjectHandlers(),
      },
    )
    await user.click(screen.getByRole('button', { name: '일 맡기기' }))
    const { title, body } = await fillIssueDraft()

    clickLink('답변 링크')

    await waitFor(() => expect(location()).toBe(THERE))
    expect(screen.getByText('다른 화면')).toBeInTheDocument()
    expect(discardDialog()).not.toBeInTheDocument()
    // 옮겨 간 화면의 프로젝트로 슬쩍 바뀌지 않는다 — 적던 창은 연 때의 프로젝트에 만든다.
    expect(screen.getByTestId('create-project-select')).toHaveTextContent('원래 프로젝트')
    expect(titleInput()).toBe(title)
    expect(title).toHaveValue('적던 제목')
    expect(screen.getByTestId('issue-body')).toBe(body)
    expect(editorOf(body).state.doc.textContent).toBe('적던 본문')
  })
})
