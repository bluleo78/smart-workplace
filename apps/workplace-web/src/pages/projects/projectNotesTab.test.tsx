// 프로젝트 「노트」 탭(WP-1481) — 페이지 테스트. renderPage 로 실제 라우트 트리를 띄운다.
// 탭 보이기(공간 200/404/500), 탭 클릭 → 첫 최상위 페이지로 replace, 트리·삭제 뒤 주소가 탭 안에 머무름,
// 다른 공간 백링크는 노트 앱 주소로, 잘못된 페이지 주소 안내를 본다.
// 노트 탭은 App 에서 lazy 라 탭을 누르는 순간 처음 불러오면 부하 속에서 이동 대기(5초)를 넘겼다(WP-1874).
// 미리 불러 두면 lazy 는 한 틱 뒤 바로 풀려, 첫 화면 대기(45초) 뒤 이동은 기본 대기로 충분하다 — 두 45초를 잇지 않는다.
import '@/pages/projects/tabs/ProjectNotesTab'

import { act, screen, waitFor, within } from '@testing-library/react'
import { delay, http, HttpResponse, type RequestHandler } from 'msw'
import { describe, expect, test, vi } from 'vitest'

import { HTML_EDIT_HEARTBEAT_MS, HTML_EDIT_IDLE_MS } from '@/components/wiki/html-document/useHtmlEditSession'
import { projectKeys } from '@/hooks/queries/useProjects'
import { wikiKeys } from '@/hooks/queries/wikiKeys'
import { handleWikiEvent } from '@/hooks/useWikiStream'
import { projectScreen } from '@/test/kits/projects/projectScreens'
import { editHtmlSource, htmlEditHandlers, myHtmlLock } from '@/test/kits/wiki/htmlEditHandlers'
import { attachSilentCollab, editorSideHandlers } from '@/test/kits/wiki/testkit-b3-msw'
import { rememberProjectTab } from '@/test/projectTabMemory'
import { PAGE_LOAD_TIMEOUT, renderPage } from '@/test/renderPage'
import type { WikiPageDetail, WikiPageSummary } from '@/types/wiki'

import { createProject } from '../../../e2e/factories/project.factory'
import { createProjectOverview } from '../../../e2e/factories/projectOverview.factory'
import { wikiHtmlLock, wikiPageDetail, wikiPageSummary, wikiSpace } from '../../../e2e/factories/wiki.factory'

const KEY = 'WP'
const SPACE_ID = 9
const SPACE_API = `/api/v1/wiki/project-spaces/${KEY}`
const TREE: WikiPageSummary[] = [
  wikiPageSummary({ id: 22, parentId: null, position: 1, title: '두번째' }),
  wikiPageSummary({ id: 21, parentId: null, position: 0, title: '첫번째' }),
  wikiPageSummary({ id: 23, parentId: 21, position: 0, title: '하위' }),
]
const detail = (id: number): WikiPageDetail =>
  wikiPageDetail({ id, spaceId: SPACE_ID, title: TREE.find((p) => p.id === id)?.title ?? '?', body: '' })

/** 프로젝트·노트 공간(space 응답을 고른다) 핸들러 묶음. */
function open(path: string, space: () => Response, extra: RequestHandler[] = []) {
  attachSilentCollab()
  return renderPage(path, {
    handlers: [
      ...extra,
      // 기억한 노트 탭을 못 쓰면 기본 탭(개요)으로 내려앉는다(WP-1478) — 그때 개요가 부르는 조회.
      http.get(`/api/v1/projects/${KEY}/overview`, () => HttpResponse.json(createProjectOverview())),
      // 개요 리포트 줄(WP-1483) — 리포트 없음.
      http.get(`/api/v1/projects/${KEY}/reports`, () =>
        HttpResponse.json({ latest: null, past: [], reportsPageId: null, cadenceLabel: null }),
      ),
      ...projectScreen(KEY, { project: createProject({ key: KEY, name: '워크플레이스' }) }).handlers,
      ...editorSideHandlers,
      http.get(SPACE_API, () => space()),
      http.get('/api/v1/wiki/spaces', () => HttpResponse.json([wikiSpace({ id: SPACE_ID, name: '워크플레이스', role: 'OWNER', projectKey: KEY })])),
      http.get('/api/v1/wiki/spaces/:id/pages', () => HttpResponse.json(TREE)),
      http.get('/api/v1/wiki/spaces/:id/members', () => HttpResponse.json([])),
      http.get('/api/v1/wiki/pages/:id', ({ params }) => HttpResponse.json(detail(Number(params.id)))),
      http.get('/api/v1/wiki/pages/:id/summary', () =>
        HttpResponse.json({ summary: null, status: 'TOO_SHORT', summaryVersion: null, pageVersion: 1, summarizedAt: null }),
      ),
    ],
  })
}

const ok = () => HttpResponse.json({ id: SPACE_ID, name: '워크플레이스', projectKey: KEY })
const notFound = () => HttpResponse.json({ message: '없음' }, { status: 404 })
const serverError = () => HttpResponse.json({ message: '오류' }, { status: 500 })
const storedTab = () => window.localStorage.getItem(`project-tab:${KEY}:1:-`)
const tabNav = () => screen.getByRole('navigation', { name: '프로젝트 탭' })
const OVERVIEW_PATH = `/projects/${KEY}/overview`

describe('프로젝트 노트 탭', () => {
  test('공간이 있으면 탭 줄에 「노트」가 보이고, 누르면 첫 최상위 페이지(position 순)로 replace 이동한다', async () => {
    const { user, location } = open(`/projects/${KEY}`, ok)
    const link = await within(await screen.findByRole('navigation', { name: '프로젝트 탭' }, { timeout: PAGE_LOAD_TIMEOUT })).findByRole('link', { name: '노트' })
    await user.click(link)
    await waitFor(() => expect(location()).toBe(`/projects/${KEY}/notes/21`))
    expect(await screen.findByTestId('wiki-tree-row-21')).toBeInTheDocument()
    expect(within(tabNav()).getByRole('link', { name: '노트' })).toHaveAttribute('aria-current', 'page')
  })

  test('트리 행을 누르면 탭 주소로 가고, 페이지를 지우면 탭 안에 머문다', async () => {
    // 삭제 뒤 트리 응답에서는 22 가 빠진다(서버가 하는 일을 흉내).
    let deleted = false
    const { user, location } = open(`/projects/${KEY}/notes/21`, ok, [
      http.delete('/api/v1/wiki/pages/:id', () => {
        deleted = true
        return new HttpResponse(null, { status: 204 })
      }),
      http.get('/api/v1/wiki/spaces/:id/pages', () => HttpResponse.json(deleted ? TREE.filter((p) => p.id !== 22) : TREE)),
    ])
    await user.click(within(await screen.findByTestId('wiki-tree-row-22', {}, { timeout: PAGE_LOAD_TIMEOUT })).getByText('두번째'))
    await waitFor(() => expect(location()).toBe(`/projects/${KEY}/notes/22`))
    await user.click(await screen.findByRole('button', { name: '페이지 메뉴' }))
    await user.click(await screen.findByRole('menuitem', { name: '페이지 삭제' }))
    await user.click(within(await screen.findByTestId('wiki-delete-dialog')).getByRole('button', { name: '삭제' }))
    // 삭제 → 공간 주소 → 첫 최상위 페이지(21) — /wiki 가 아니라 탭 안의 정확한 주소여야 한다.
    await waitFor(() => expect(location()).toBe(`/projects/${KEY}/notes/21`))
    expect(await screen.findByTestId('wiki-tree-row-21')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByTestId('wiki-tree-row-22')).not.toBeInTheDocument())
  })

  test('다른 공간을 가리키는 백링크는 노트 앱 주소로 간다', async () => {
    open(`/projects/${KEY}/notes/21`, ok, [
      http.get('/api/v1/wiki/pages/21/backlinks', () =>
        HttpResponse.json({ items: [{ pageId: 501, spaceId: 2, spaceName: '다른', title: '참조', updatedAt: '2026-06-10T00:00:00Z' }] }),
      ),
    ])
    const link = await screen.findByTestId('wiki-backlink-501', {}, { timeout: PAGE_LOAD_TIMEOUT })
    expect(link.closest('a') ?? link).toHaveAttribute('href', '/wiki/spaces/2/pages/501')
  })

  test('공간이 없으면(404) 탭 줄에 「노트」가 없고, 주소로 직접 들어오면 프로젝트 이슈 탭으로 간다', async () => {
    const { location } = open(`/projects/${KEY}/notes`, notFound)
    await screen.findByRole('navigation', { name: '프로젝트 탭' }, { timeout: PAGE_LOAD_TIMEOUT })
    await waitFor(() => expect(location()).toBe(`/projects/${KEY}/issues`))
    expect(within(tabNav()).queryByRole('link', { name: '노트' })).not.toBeInTheDocument()
  })

  test('공간 조회가 500 이면 탭은 숨기고 오류 안내를 보이며 주소는 그대로다', async () => {
    const { location } = open(`/projects/${KEY}/notes`, serverError)
    expect(await screen.findByTestId('project-notes-error', {}, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument()
    expect(within(tabNav()).queryByRole('link', { name: '노트' })).not.toBeInTheDocument()
    expect(location()).toBe(`/projects/${KEY}/notes`)
  })

  // 데스크톱 /notes 는 첫 페이지(21)를 바로 연다 — 「노트 목록으로」가 실패한 그 페이지로 되돌아오는 헛단추가 되지 않게 두지 않는다(WP-3050).
  test('첫 페이지 조회가 500 이면 실패 안내·다시 시도만 보이고 「노트 목록으로」는 없다', async () => {
    open(`/projects/${KEY}/notes/21`, ok, [http.get('/api/v1/wiki/pages/21', serverError)])
    const error = await screen.findByTestId('wiki-page-load-error', {}, { timeout: PAGE_LOAD_TIMEOUT })
    expect(within(error).getByRole('button', { name: /다시 시도/ })).toBeInTheDocument()
    expect(within(error).queryByRole('button', { name: '노트 목록으로' })).not.toBeInTheDocument()
  })

  test('페이지 주소가 숫자가 아니면 페이지 없음 안내를 보인다', async () => {
    open(`/projects/${KEY}/notes/abc`, ok)
    expect(await screen.findByTestId('wiki-page-unavailable', {}, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument()
  })

  test('기억한 탭이 노트면 /projects/WP 에서 공간 응답을 기다린 뒤 첫 노트 페이지로 열고, 기억은 지켜진다', async () => {
    rememberProjectTab(KEY, 'notes')
    const { location } = open(`/projects/${KEY}`, ok, [
      // 공간 응답을 늦춰 판정 대기 구간을 만든다(그동안 이슈 목록을 그리지 않는다).
      http.get(SPACE_API, async () => {
        await delay(150)
        return ok()
      }),
    ])
    expect(await screen.findByText('로딩 중…')).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: '이슈' })).not.toBeInTheDocument()
    // 기다리는 동안 기억을 이슈로 덮어쓰지 않는다.
    expect(storedTab()).toBe('notes')
    await waitFor(() => expect(location()).toBe(`/projects/${KEY}/notes/21`), { timeout: PAGE_LOAD_TIMEOUT })
    expect(await screen.findByTestId('wiki-tree-row-21')).toBeInTheDocument()
    expect(storedTab()).toBe('notes')
  })

  test('기억한 탭이 노트여도 공간이 404 면 기본 탭(개요)으로 간다', async () => {
    rememberProjectTab(KEY, 'notes')
    const { location } = open(`/projects/${KEY}`, notFound)
    await waitFor(() => expect(location()).toBe(OVERVIEW_PATH), { timeout: PAGE_LOAD_TIMEOUT })
    expect(await screen.findByTestId('project-tab-overview')).toHaveAttribute('aria-current', 'page')
    expect(within(tabNav()).queryByRole('link', { name: '노트' })).not.toBeInTheDocument()
  })
  test('공간을 한 번 받은 뒤 재조회가 500 이어도 페이지·노트 탭이 그대로 보이고 주소도 그대로다', async () => {
    let fail = false
    const { location, queryClient } = open(`/projects/${KEY}/notes/21`, () => (fail ? serverError() : ok()))
    expect(await screen.findByTestId('wiki-tree-row-21', {}, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument()
    // 백그라운드 재조회를 500 으로 실패시킨다 — 캐시 데이터는 남고 isError 만 켜진다.
    fail = true
    await queryClient.invalidateQueries({ queryKey: wikiKeys.projectSpace(KEY) })
    await waitFor(() => expect(queryClient.getQueryState(wikiKeys.projectSpace(KEY))?.status).toBe('error'))
    expect(screen.queryByTestId('project-notes-error')).not.toBeInTheDocument()
    expect(screen.getByTestId('wiki-tree-row-21')).toBeInTheDocument()
    expect(within(tabNav()).getByRole('link', { name: '노트' })).toBeInTheDocument()
    expect(location()).toBe(`/projects/${KEY}/notes/21`)
  })

  test('공간 재조회가 404 로 실패해도 이미 받은 노트 화면에서 이슈 탭으로 튕기지 않는다', async () => {
    let status: 'ok' | 'gone' = 'ok'
    const { location, queryClient } = open(`/projects/${KEY}/notes/21`, () => (status === 'ok' ? ok() : notFound()))
    expect(await screen.findByTestId('wiki-tree-row-21', {}, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument()
    status = 'gone'
    await queryClient.invalidateQueries({ queryKey: wikiKeys.projectSpace(KEY) })
    await waitFor(() => expect(queryClient.getQueryState(wikiKeys.projectSpace(KEY))?.status).toBe('error'))
    expect(screen.getByTestId('wiki-tree-row-21')).toBeInTheDocument()
    expect(location()).toBe(`/projects/${KEY}/notes/21`)
  })

  test('기억한 탭이 노트이고 공간 첫 조회가 500 이면 기본 탭(개요)에 내려앉고, 재조회가 성공해도 노트로 끌려가지 않는다', async () => {
    rememberProjectTab(KEY, 'notes')
    let fail = true
    const { location, queryClient } = open(`/projects/${KEY}`, () => (fail ? serverError() : ok()))
    await waitFor(() => expect(location()).toBe(OVERVIEW_PATH), { timeout: PAGE_LOAD_TIMEOUT })
    fail = false
    await queryClient.invalidateQueries({ queryKey: wikiKeys.projectSpace(KEY) })
    // 노트 탭이 나타날 만큼 성공했음을 확인한 뒤에도 주소는 그대로.
    expect(await within(tabNav()).findByRole('link', { name: '노트' })).toBeInTheDocument()
    await new Promise((r) => setTimeout(r, 200))
    expect(location()).toBe(OVERVIEW_PATH)
    expect(screen.getByTestId('project-tab-overview')).toHaveAttribute('aria-current', 'page')
  })

  test('트리 조회가 500 이면 /notes 에서 빈 상태(새 페이지 만들기) 대신 다시 시도할 수 있는 오류를 보인다', async () => {
    open(`/projects/${KEY}/notes`, ok, [http.get('/api/v1/wiki/spaces/:id/pages', () => serverError())])
    expect(await screen.findByTestId('project-notes-tree-error', {}, { timeout: PAGE_LOAD_TIMEOUT })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /새 페이지 만들기/ })).not.toBeInTheDocument()
  })

  test('빈 공간에서 「새 페이지」로 첫 페이지를 만들어도 사이드바가 내려가지 않아 초점이 단추에 남는다(WP-3556)', async () => {
    // 만들기 뒤 트리 재조회에는 새 페이지가 담긴다 — 생성이 끝나기 전에 「첫 페이지」가 생기는 순서를 그대로 흉내 낸다.
    let created = false
    const newPage = wikiPageSummary({ id: 31, parentId: null, position: 0, title: '새로 만든 페이지' })
    const { user, location } = open(`/projects/${KEY}/notes`, ok, [
      http.get('/api/v1/wiki/spaces/:id/pages', () => HttpResponse.json(created ? [newPage] : [])),
      http.post('/api/v1/wiki/spaces/:id/pages', () => {
        created = true
        return HttpResponse.json(wikiPageDetail({ id: 31, spaceId: SPACE_ID, title: '' }), { status: 201 })
      }),
      http.get('/api/v1/wiki/pages/31', () =>
        HttpResponse.json(wikiPageDetail({ id: 31, spaceId: SPACE_ID, title: newPage.title, body: '' })),
      ),
    ])
    // 트리가 비었음을 확인한 뒤(빈 상태) 누른다.
    await screen.findByRole('button', { name: /새 페이지 만들기/ }, { timeout: PAGE_LOAD_TIMEOUT })
    const button = screen.getByRole('button', { name: '새 페이지' })
    button.focus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(location()).toBe(`/projects/${KEY}/notes/31`))
    expect(await screen.findByTestId('wiki-tree-row-31')).toBeInTheDocument()
    await waitFor(() => expect(button).not.toHaveAttribute('aria-busy'))
    expect(button).toBeInTheDocument()
    expect(button).toHaveFocus()
  })

  // 만든 페이지에서 시작할 자리로 초점이 가는지 본다. 첫 페이지로 옮기는 이동이 만들기의 이동을 덮는 순서는 jsdom 에서 나타나지 않아
  // E2E(e2e/pages/projects/project-notes-tab.spec.ts)가 지킨다(WP-3607).
  test.each([
    { name: '새 페이지 만들기', target: '페이지 제목' },
    { name: 'AI 초안으로 시작', target: '초안 주제' },
  ])('빈 공간의 「$name」로 첫 페이지를 만들면 초점이 「$target」으로 간다(WP-3607)', async ({ name, target }) => {
    let created = false
    const { user, location } = open(`/projects/${KEY}/notes`, ok, [
      http.get('/api/v1/wiki/spaces/:id/pages', () =>
        HttpResponse.json(created ? [wikiPageSummary({ id: 31, parentId: null, position: 0, title: '' })] : []),
      ),
      http.post('/api/v1/wiki/spaces/:id/pages', () => {
        created = true
        return HttpResponse.json(wikiPageDetail({ id: 31, spaceId: SPACE_ID, title: '' }), { status: 201 })
      }),
      http.get('/api/v1/wiki/pages/31', () => HttpResponse.json(wikiPageDetail({ id: 31, spaceId: SPACE_ID, title: '', body: '' }))),
    ])
    const button = await screen.findByRole('button', { name }, { timeout: PAGE_LOAD_TIMEOUT })
    button.focus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(location()).toBe(`/projects/${KEY}/notes/31`))
    const input = await screen.findByRole('textbox', { name: target }, { timeout: PAGE_LOAD_TIMEOUT })
    await waitFor(() => expect(input).toHaveFocus())
    if (target !== '초안 주제') return
    // 연 단추가 빈 화면과 함께 사라졌으므로, 초안 창을 취소하면 초점은 제목으로 간다.
    await user.click(screen.getByRole('button', { name: '취소' }))
    await waitFor(() => expect(screen.getByRole('textbox', { name: '페이지 제목' })).toHaveFocus())
  })
})

// 편집 중 프로젝트에서 빠지면 저장 안 한 입력이 있는 동안에는 화면을 지키고 알린다(WP-3477).
describe('편집 중 프로젝트 권한을 잃음 (WP-3477)', () => {
  const NOTICE = '이 프로젝트를 더 볼 수 없습니다. 고치던 내용은 저장되지 않으니 떠나기 전에 복사해 두세요.'
  const UNAVAILABLE = '프로젝트를 불러올 수 없습니다'

  /** HTML 노트(21)를 열고, 프로젝트 조회 결과를 바꿔 다시 받게 하는 함수를 함께 돌려준다. */
  async function openHtmlNote(extra: RequestHandler[] = []) {
    let status = 200
    const view = open(`/projects/${KEY}/notes/21`, ok, [
      ...extra,
      ...htmlEditHandlers(21, SPACE_ID, '첫번째'),
      http.get(`/api/v1/projects/${KEY}`, () =>
        status === 200
          ? HttpResponse.json(createProject({ key: KEY, name: '워크플레이스' }))
          : HttpResponse.json({ message: '볼 수 없음' }, { status }),
      ),
    ])
    const refetchProject = async (next: number) => {
      status = next
      await view.queryClient.invalidateQueries({ queryKey: projectKeys.detail(KEY) })
    }
    await screen.findByTestId('wiki-html-mode-edit', {}, { timeout: PAGE_LOAD_TIMEOUT })
    return { ...view, refetchProject }
  }

  const unavailableTitle = () => screen.queryByRole('heading', { name: UNAVAILABLE })

  test.each([403, 404])('고친 내용이 있으면 %i 이 와도 소스가 남고 안내한다', async (status) => {
    const { user, refetchProject } = await openHtmlNote()
    const source = await editHtmlSource(user)

    await refetchProject(status)

    const notice = await screen.findByTestId('project-access-lost-notice')
    expect(notice).toHaveTextContent(NOTICE)
    expect(notice).toHaveAttribute('role', 'alert')
    // 같은 DOM 노드여야 한다 — 다시 마운트되면 편집 상태가 사라진다.
    expect(screen.getByTestId('wiki-html-source')).toBe(source)
    expect(source.value).toContain('<p>고친 글</p>')
    expect(unavailableTitle()).not.toBeInTheDocument()
  })

  test('권한을 잃은 뒤 취소하면 볼 수 없음 화면으로 바뀐다', async () => {
    const { user, refetchProject } = await openHtmlNote()
    await editHtmlSource(user)
    await refetchProject(403)
    await screen.findByTestId('project-access-lost-notice')

    await user.click(screen.getByRole('button', { name: '취소' }))

    expect(await screen.findByRole('heading', { name: UNAVAILABLE })).toBeInTheDocument()
    expect(screen.queryByTestId('project-access-lost-notice')).not.toBeInTheDocument()
  })

  test('권한을 잃은 뒤 다른 탭으로 가면 볼 수 없음 화면이다', async () => {
    const { user, refetchProject } = await openHtmlNote()
    await editHtmlSource(user)
    await refetchProject(403)
    await screen.findByTestId('project-access-lost-notice')

    await user.click(within(tabNav()).getByRole('link', { name: '개요' }))

    expect(await screen.findByRole('heading', { name: UNAVAILABLE })).toBeInTheDocument()
    expect(screen.queryByTestId('project-access-lost-notice')).not.toBeInTheDocument()
  })

  test('권한을 잃은 뒤 다른 노트로 가면 볼 수 없음 화면이다', async () => {
    const { user, refetchProject } = await openHtmlNote()
    await editHtmlSource(user)
    await refetchProject(403)
    await screen.findByTestId('project-access-lost-notice')

    await user.click(within(screen.getByTestId('wiki-tree-row-22')).getByText('두번째'))

    expect(await screen.findByRole('heading', { name: UNAVAILABLE })).toBeInTheDocument()
  })

  test('다시 볼 수 있게 되면 띠가 사라지고 고치던 내용은 그대로다', async () => {
    const { user, refetchProject } = await openHtmlNote()
    const source = await editHtmlSource(user)
    await refetchProject(403)
    await screen.findByTestId('project-access-lost-notice')

    await refetchProject(200)

    await waitFor(() => expect(screen.queryByTestId('project-access-lost-notice')).not.toBeInTheDocument())
    expect(screen.getByTestId('wiki-html-source')).toBe(source)
    expect(source.value).toContain('<p>고친 글</p>')
  })

  // 잃은 동안 잠금이 만료되거나 넘어갔을 수 있다 — 신호를 다시 보내면 mine=false 를 받아 편집이 끝나며 글이 사라진다.
  test.each([
    ['다시 볼 수 있게 돼도', 200],
    ['재조회가 일시 실패해도', 503],
  ])('권한을 잃은 뒤 %s 편집을 저절로 끝내지 않고, 「저장」은 고치던 소스를 보낸다', async (_, next) => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      let beats = 0
      const saved: { html: string }[] = []
      const { user, refetchProject } = await openHtmlNote([
        http.put('/api/v1/wiki/pages/21/html-lock', () => {
          beats++
          return HttpResponse.json(wikiHtmlLock())
        }),
        http.put('/api/v1/wiki/pages/21/html', async ({ request }) => {
          saved.push((await request.json()) as { html: string })
          return HttpResponse.json({ code: 'CONFLICT', message: '충돌' }, { status: 409 })
        }),
      ])
      const source = await editHtmlSource(user)
      await refetchProject(403)
      await screen.findByTestId('wiki-html-access-lost')
      await user.click(source)
      await user.paste('<p>잃은 동안 친 글</p>')

      await refetchProject(next)
      await waitFor(() => expect(screen.queryByTestId('project-access-lost-notice')).not.toBeInTheDocument())
      await act(() => vi.advanceTimersByTimeAsync(HTML_EDIT_IDLE_MS + HTML_EDIT_HEARTBEAT_MS))

      expect(beats).toBe(0)
      expect(screen.getByTestId('wiki-html-source')).toBe(source)
      expect(source.value).toContain('<p>잃은 동안 친 글</p>')
      expect(screen.getByTestId('wiki-html-access-lost-copy')).toBeInTheDocument()

      await user.click(screen.getByTestId('wiki-html-source-save'))
      await waitFor(() => expect(saved.map((s) => s.html)).toEqual([source.value]))
    } finally {
      vi.useRealTimers()
    }
  })

  // 잠금 상실 띠가 뜬 뒤 접근까지 잃으면 「저장」할 수 있다는 안내가 남지 않아야 한다(WP-3476).
  test('잠금을 잃은 뒤 프로젝트 권한까지 잃으면 잠금 상실 띠가 권한 상실 띠로 바뀐다', async () => {
    const { user, queryClient, refetchProject } = await openHtmlNote([
      http.put('/api/v1/wiki/pages/21/html-lock', () =>
        HttpResponse.json(wikiHtmlLock()),
      ),
    ])
    const source = await editHtmlSource(user)
    act(() => handleWikiEvent(queryClient, 'wiki.page.lock', { spaceId: SPACE_ID, pageId: 21, locked: false, holderId: null }))
    await screen.findByTestId('wiki-html-lock-lost')

    await refetchProject(403)

    expect(await screen.findByTestId('wiki-html-access-lost')).toBeInTheDocument()
    expect(screen.queryByTestId('wiki-html-lock-lost')).not.toBeInTheDocument()
    expect(screen.getByTestId('wiki-html-source')).toBe(source)
    expect(source.value).toContain('<p>고친 글</p>')
  })

  // 모두 임시 저장본으로 보낸 뒤에는 거절될 신호가 없다 — 프로젝트 권한 상실만으로 편집이 저절로 끝나지 않아야 한다.
  test('임시 저장본을 다 보낸 뒤 권한을 잃으면 10분이 지나도 소스가 남고 「소스 복사」가 보인다', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      let beats = 0
      const { user, refetchProject } = await openHtmlNote([
        http.put('/api/v1/wiki/pages/21/html-lock', () => {
          beats++
          return HttpResponse.json(myHtmlLock)
        }),
      ])
      const source = await editHtmlSource(user)
      const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
      await advance(HTML_EDIT_HEARTBEAT_MS)
      await waitFor(() => expect(beats).toBe(1))

      await refetchProject(403)
      await screen.findByTestId('project-access-lost-notice')
      await advance(HTML_EDIT_IDLE_MS)

      expect(screen.getByTestId('wiki-html-source')).toBe(source)
      expect(source.value).toContain('<p>고친 글</p>')
      expect(screen.getByTestId('wiki-html-access-lost-copy')).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  // 실제로 빠지면 노트 조회도 함께 거절된다 — 그때도 편집 화면이 남아야 한다.
  test('노트 상세·잠금·공간 조회까지 모두 403 이 돼도 소스가 남고 안내한다', async () => {
    let lost = false
    const denied = () => (lost ? HttpResponse.json({ message: '볼 수 없음' }, { status: 403 }) : undefined)
    const { user, queryClient, refetchProject } = await openHtmlNote(
      [
        '/api/v1/wiki/pages/21',
        '/api/v1/wiki/pages/21/html-lock',
        `/api/v1/wiki/project-spaces/${KEY}`,
        '/api/v1/wiki/spaces',
        '/api/v1/wiki/spaces/:id/pages',
      ].map((path) => http.get(path, denied)),
    )
    const source = await editHtmlSource(user)

    lost = true
    await refetchProject(403)
    await queryClient.invalidateQueries()
    await waitFor(() => expect(queryClient.getQueryState(wikiKeys.page(21))?.status).toBe('error'))

    expect(await screen.findByTestId('project-access-lost-notice')).toBeInTheDocument()
    expect(screen.getByTestId('wiki-html-source')).toBe(source)
    expect(source.value).toContain('<p>고친 글</p>')
  })

  test('고친 것이 없으면(편집을 시작만 해도) 지금처럼 볼 수 없음 화면이다', async () => {
    const { user, refetchProject } = await openHtmlNote()
    await user.click(screen.getByTestId('wiki-html-mode-edit'))
    await screen.findByTestId('wiki-html-visual-frame')

    await refetchProject(403)

    expect(await screen.findByRole('heading', { name: UNAVAILABLE })).toBeInTheDocument()
    expect(screen.queryByTestId('project-access-lost-notice')).not.toBeInTheDocument()
  })
})
