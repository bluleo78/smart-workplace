// 프로젝트 목록·생성 다이얼로그·설정·리소스 오류 화면 — 화면 테스트(WP-971, WP-1002 에서 작업 모듈 화면만 띄우게 바꿈).
// 빈 상태·목록 오류와 다시 시도·403/404 오류 화면·생성 payload(팀/공개/개인)·key 유효성·설정 검증·삭제 뒤 이동은
// 브라우저 없이 판정되므로 e2e/pages/projects/{projects,personal-projects,open-project-create,resource-error-state}.spec.ts 에서 옮겼다.
// 프로젝트 생성 → 이슈 생성 → 상태 변경 → 코멘트로 이어지는 화면 흐름(@flow)은 projects.spec.ts 의 E2E 가 지킨다.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import type { RequestHandler } from 'msw'
import { http, HttpResponse } from 'msw'
import { Route, Routes } from 'react-router-dom'
import { describe, expect, test } from 'vitest'

import { AIAssistantProvider } from '@/components/ai/AIAssistantContext'
import { IssueModuleLayout } from '@/components/issue/IssueModuleLayout'
import IssueDetailPage from '@/pages/projects/IssueDetailPage'
import ProjectListPage from '@/pages/projects/ProjectListPage'
import ProjectSettingsPage from '@/pages/projects/ProjectSettingsPage'
import { issueDetailSubHandlers } from '@/test/kits/projects/issueDetailStubs'
import { projectFavoriteHandlers } from '@/test/kits/projects/projectFavorites'
import { API, projectScreen } from '@/test/kits/projects/projectScreens'
import { ProjectIssuesTab } from '@/test/kits/projects/projectTabs'
import { gate } from '@/test/loadErrorRetry'
import { shellHandlers } from '@/test/msw/baseHandlers'
import { settleAbsence } from '@/test/nextFrames'
import { renderScreen } from '@/test/renderScreen'
import type { ProjectResponse } from '@/types/project'

import { createMember, createProject } from '../../../e2e/factories/project.factory'

/**
 * 작업 모듈(사이드바 + 프로젝트 화면 넷)만 띄운다 — App·인증 부팅·앱 셸(레일·인박스)은 건너뛴다.
 * 목록 → 생성 → 사이드바, 설정 → 삭제 → 목록처럼 이 파일은 프로젝트 화면 사이를 오가므로 그 라우트를 App 과 같은 모양으로 둔다.
 * 앱 셸의 본문 영역(<main>)으로 감싸 「본문 안의 링크」 단언이 같은 범위를 본다. 화면들의 부가 조회는 셸 기본값이 받는다.
 */
function renderProjects(path: string, { handlers = [] }: { handlers?: RequestHandler[] } = {}) {
  return renderScreen(
    <main>
      <Routes>
        <Route element={<IssueModuleLayout />}>
          <Route path="/projects" element={<ProjectListPage />} />
          <Route path="/projects/:key" element={<ProjectIssuesTab />} />
          <Route path="/projects/:key/issues" element={<ProjectIssuesTab />} />
          <Route path="/projects/:key/settings" element={<ProjectSettingsPage />} />
          <Route
            path="/projects/:key/issues/:number"
            element={
              <AIAssistantProvider hotkeysEnabled={false}>
                <IssueDetailPage />
              </AIAssistantProvider>
            }
          />
        </Route>
      </Routes>
    </main>,
    { path, handlers: [...handlers, ...shellHandlers] },
  )
}

/** 화면을 새로 띄우지 않고 앱 안에서 주소를 옮긴다 — 설정 화면이 떠 있는 채 프로젝트만 바뀌는 경우를 본다. */
async function goTo(path: string) {
  act(() => {
    window.history.pushState(null, '', path)
    window.dispatchEvent(new PopStateEvent('popstate'))
  })
  await waitFor(() => expect(window.location.pathname).toBe(path))
}

/** 필수 칸 라벨은 뒤에 표식이 붙는다 — 앞부분으로 찾는다. */
const KEY_LABEL = /^프로젝트 키 \(예: WP\)/
const NAME_LABEL = /^이름/

/** 페이지 응답(Spring Page) — e2e 의 createPageResponse 와 같은 모양. */
const pageOf = <T,>(content: T[]) => ({ content, page: 0, size: 10, totalElements: content.length, totalPages: content.length ? 1 : 0 })

/** 프로젝트 목록 GET(가변) + 생성 POST — POST 본문은 posts 에 쌓고, 응답 프로젝트를 목록에 더한다. */
function projectsApi(initial: ProjectResponse[] = [], created?: ProjectResponse) {
  const list = [...initial]
  const posts: Record<string, unknown>[] = []
  const handlers = [
    http.get(`${API}/projects`, () => HttpResponse.json(pageOf(list))),
    http.post(`${API}/projects`, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>
      posts.push(body)
      const project = created ?? createProject({ key: String(body.key ?? 'NEW'), name: String(body.name) })
      list.push(project)
      return HttpResponse.json(project)
    }),
  ]
  return { handlers, posts }
}

/** 목록에서 「+ 새 프로젝트」 다이얼로그를 연다. */
async function openCreateDialog(api = projectsApi([createProject()])) {
  const view = renderProjects('/projects', { handlers: api.handlers })
  await view.user.click(await screen.findByRole('button', { name: '+ 새 프로젝트' }))
  const dialog = await screen.findByRole('dialog', { name: '새 프로젝트' })
  // 양식은 첫 페인트 뒤(최대 200ms)에 붙는다(WP-2761) — 붙을 때까지 기다린 뒤 돌려준다.
  await within(dialog).findByLabelText(/^이름/)
  return { ...view, api, dialog }
}

describe('프로젝트 목록', () => {
  // 프로젝트가 하나도 없을 때 제목·설명·CTA 가 보이고, CTA 가 생성 다이얼로그를 연다(#296).
  test('프로젝트가 없으면 빈 상태와 「새 프로젝트 만들기」 CTA 가 보이고 누르면 생성 다이얼로그가 열린다', async () => {
    const { user } = renderProjects('/projects', { handlers: projectsApi([]).handlers })
    const empty = await screen.findByTestId('projects-empty')
    expect(within(empty).getByText('아직 프로젝트가 없습니다')).toBeInTheDocument()
    // WP-1939: 제목은 빈 상태 규격(font-medium), 옛 font-semibold 아님
    expect(within(empty).getByText('아직 프로젝트가 없습니다')).toHaveClass('font-medium')
    expect(within(empty).getByText('아직 프로젝트가 없습니다')).not.toHaveClass('font-semibold')
    expect(within(empty).getByText('팀원과 함께 작업할 프로젝트를 만들어 보세요.')).toBeInTheDocument()
    await user.click(within(empty).getByRole('button', { name: '새 프로젝트 만들기' }))
    expect(await screen.findByRole('dialog')).toBeInTheDocument()
  })

  // 목록 API 실패 → 오류 문구와 「다시 시도」, 다시 시도가 성공하면 목록이 보인다(#189).
  test('목록 API 가 500 이면 오류와 「다시 시도」가 보이고, 다시 시도가 성공하면 목록이 보인다', async () => {
    let attempt = 0
    const { user } = renderProjects('/projects', {
      handlers: [
        http.get(`${API}/projects`, () => {
          attempt++
          return attempt === 1
            ? HttpResponse.json({ message: 'Internal Server Error' }, { status: 500 })
            : HttpResponse.json(pageOf([createProject({ name: 'Workplace' })]))
        }),
      ],
    })
    expect(await screen.findByText('프로젝트 목록을 불러오지 못했습니다.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '다시 시도' }))
    await waitFor(() => expect(screen.queryByText('프로젝트 목록을 불러오지 못했습니다.')).not.toBeInTheDocument())
    expect(within(screen.getByRole('main')).getAllByRole('link', { name: /Workplace/ })[0]).toBeInTheDocument()
  })
})

describe('프로젝트 생성 다이얼로그', () => {
  // 기본 유형은 팀 — 「프로젝트 유형」 묶음의 눌림 토글로 알리고(탭이 아님, WP-855), 공개를 고르면 key 칸이 그대로 있다.
  test('유형 토글: 기본 팀이 눌려 있고 공개로 바꿔도 key 칸이 보인다, 개인이면 key 칸이 사라진다', async () => {
    const { user, dialog } = await openCreateDialog()
    const typeGroup = within(dialog).getByRole('group', { name: '프로젝트 유형' })
    expect(within(typeGroup).getByRole('button', { name: '팀' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.queryAllByRole('tab')).toHaveLength(0)
    expect(within(dialog).getByLabelText(KEY_LABEL)).toBeInTheDocument()

    await user.click(within(typeGroup).getByRole('button', { name: '공개' }))
    expect(within(typeGroup).getByRole('button', { name: '공개' })).toHaveAttribute('aria-pressed', 'true')
    expect(within(typeGroup).getByRole('button', { name: '팀' })).toHaveAttribute('aria-pressed', 'false')
    expect(within(dialog).getByLabelText(KEY_LABEL)).toBeInTheDocument()

    await user.click(within(typeGroup).getByRole('button', { name: '개인' }))
    expect(within(dialog).queryByLabelText(KEY_LABEL)).not.toBeInTheDocument()
  })

  // 공개 프로젝트 생성 payload 에 type=OPEN + key + name 이 실린다.
  test('공개 프로젝트를 만들면 POST 에 type=OPEN·key·name 이 실린다', async () => {
    const api = projectsApi([createProject()], createProject({ key: 'OPNQA', name: '공개 접수함', type: 'OPEN' }))
    const { user, dialog } = await openCreateDialog(api)
    await user.click(within(dialog).getByRole('button', { name: '공개' }))
    await user.type(within(dialog).getByLabelText(KEY_LABEL), 'OPNQA')
    await user.type(within(dialog).getByLabelText(NAME_LABEL), '공개 접수함')
    await user.click(within(dialog).getByRole('button', { name: '생성' }))
    await waitFor(() => expect(api.posts).toHaveLength(1))
    expect(api.posts[0]).toMatchObject({ type: 'OPEN', key: 'OPNQA', name: '공개 접수함' })
  })

  // 개인 프로젝트: key 는 보내지 않고(서버 자동) type=PERSONAL, 만든 뒤 목록 무효화로 사이드바 개인 섹션에 나타난다.
  test('개인 프로젝트를 만들면 key 없이 type=PERSONAL 로 보내고 사이드바 개인 섹션에 나타난다', async () => {
    const personal = createProject({ id: 7, key: 'PABC', name: '개인 작업', type: 'PERSONAL', isDefault: true })
    const api = projectsApi([], personal)
    const { user, dialog } = await openCreateDialog(api)
    await user.click(screen.getByTestId('project-type-PERSONAL'))
    expect(within(dialog).queryByLabelText(KEY_LABEL)).not.toBeInTheDocument()
    await user.type(within(dialog).getByLabelText(NAME_LABEL), '개인 작업')
    await user.click(within(dialog).getByRole('button', { name: '생성' }))

    expect(await within(screen.getByTestId('sidebar-personal-projects')).findByText('개인 작업')).toBeInTheDocument()
    expect(screen.getByTestId('personal-project-PABC')).toBeInTheDocument()
    expect(api.posts).toHaveLength(1)
    expect(api.posts[0]).toMatchObject({ name: '개인 작업', type: 'PERSONAL' })
    expect(api.posts[0]).not.toHaveProperty('key')
  })

  // 팀 프로젝트 key 가 규칙(대문자/숫자 2~10자)에 어긋나면 zod 오류가 보이고 POST 는 나가지 않는다(deferred U5).
  test('팀 프로젝트 key 가 소문자면 유효성 오류를 보이고 생성 요청을 보내지 않는다', async () => {
    const api = projectsApi([])
    const { user, dialog } = await openCreateDialog(api)
    await user.type(within(dialog).getByLabelText(KEY_LABEL), 'abc')
    await user.type(within(dialog).getByLabelText(NAME_LABEL), '팀 프로젝트')
    await user.click(within(dialog).getByRole('button', { name: '생성' }))
    expect(await screen.findByText('대문자/숫자 2~10자, 첫 글자는 대문자여야 합니다')).toBeInTheDocument()
    expect(api.posts).toHaveLength(0)
    expect(screen.getByRole('dialog', { name: '새 프로젝트' })).toBeInTheDocument()
  })
})

describe('프로젝트 설정', () => {
  const settingsHandlers = (project: ProjectResponse) => [
    http.get(`${API}/projects/${project.key}`, () => HttpResponse.json(project)),
    http.get(`${API}/projects/${project.key}/members`, () => HttpResponse.json([createMember({ userId: 1 })])),
    // 팀 프로젝트 멤버 섹션의 조직도 부서(WP-1057) — 없음.
    http.get(`${API}/projects/${project.key}/member-groups`, () => HttpResponse.json([])),
    ...projectScreen(project.key, { project }).handlers,
  ]

  // 개인 프로젝트 설정에는 멤버 관리 섹션이 없다.
  test('개인 프로젝트 설정에는 「멤버」 섹션이 없다', async () => {
    const personal = createProject({ id: 7, key: 'PABC', name: '개인 작업', type: 'PERSONAL', isDefault: true })
    renderProjects('/projects/PABC/settings', { handlers: settingsHandlers(personal) })
    expect(await screen.findByRole('heading', { name: '프로젝트 설정' })).toBeInTheDocument()
    // 프로젝트 정보가 들어온 뒤에 본다 — 헤더만 뜬 시점에는 팀 프로젝트여도 멤버 섹션이 아직 없어 판정이 비어 버린다.
    expect(await screen.findByDisplayValue('개인 작업')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '멤버' })).not.toBeInTheDocument()
  })

  // WP-929: 설명 2000자 초과 저장 — 칸 아래 오류(aria 연결)를 그리고 PATCH 는 보내지 않는다.
  test('설명이 2000자를 넘으면 오류 문구가 칸에 연결되어 보이고 저장 요청은 나가지 않는다', async () => {
    let patches = 0
    const project = createProject()
    const { user } = renderProjects('/projects/WP/settings', {
      handlers: [
        ...settingsHandlers(project),
        http.patch(`${API}/projects/WP`, () => {
          patches++
          return HttpResponse.json(project)
        }),
      ],
    })
    await screen.findByRole('heading', { name: '프로젝트 설정' })
    const desc = await waitFor(() => {
      const el = document.querySelector<HTMLTextAreaElement>('#settings-desc')
      expect(el).not.toBeNull()
      return el!
    })
    await user.clear(desc)
    await user.click(desc)
    await user.paste('가'.repeat(2001))
    // 기본 정보 폼의 저장 — 연결된 저장소 섹션(WP-1011)에도 저장 버튼이 있다.
    await user.click(within(desc.closest('form')!).getByRole('button', { name: '저장' }))
    await waitFor(() => expect(document.querySelector('#settings-desc-error')).toHaveTextContent('설명은 2000자 이하여야 합니다'))
    expect(desc).toHaveAttribute('aria-invalid', 'true')
    expect(desc).toHaveAttribute('aria-describedby', 'settings-desc-error')
    expect(patches).toBe(0)
  })

  // WP-1011: 연결된 저장소를 저장해 프로젝트를 다시 받아도, 이름·설명이 그대로면 기본 정보에 쓰던 입력은 남는다.
  test('기본 정보를 고치던 중 연결된 저장소를 저장해도 고치던 이름이 지워지지 않는다', async () => {
    let project = createProject({ name: '원래 이름' })
    let refetched = false
    const { user } = renderProjects('/projects/WP/settings', {
      handlers: [
        http.get(`${API}/projects/WP`, () => {
          if (project.repositoryUrl) refetched = true
          return HttpResponse.json(project)
        }),
        http.patch(`${API}/projects/WP`, async ({ request }) => {
          project = { ...project, ...((await request.json()) as Partial<ProjectResponse>) }
          return HttpResponse.json(project)
        }),
        ...settingsHandlers(project),
      ],
    })
    const name = await screen.findByDisplayValue('원래 이름')
    await user.clear(name)
    await user.type(name, '고치는 중')

    const repo = screen.getByTestId('project-repository')
    await user.type(within(repo).getByLabelText('저장소 주소'), 'https://github.com/acme/app.git')
    await user.click(within(repo).getByRole('button', { name: '저장' }))
    expect(await screen.findByText('연결된 저장소를 저장했습니다')).toBeInTheDocument()

    // 다시 받은 프로젝트(저장소 주소가 든)가 화면에 들어온 뒤에도 이름 칸은 쓰던 값이다.
    // 저장소 폼은 저장 응답으로 바로 맞춰지므로(WP-3590) 단추 상태만으로는 다시 받았는지 알 수 없다.
    await waitFor(() => {
      const save = within(repo).getByRole('button', { name: '저장' })
      expect(save).toHaveAttribute('aria-disabled', 'true')
      expect(save).not.toHaveAttribute('aria-busy')
      expect(refetched).toBe(true)
    })
    await settleAbsence(50)
    expect(name).toHaveValue('고치는 중')
  })

  // WP-1011: 설정 화면은 프로젝트를 옮겨도 그대로 떠 있다 — 한 번 본(캐시에 있는) 프로젝트로 돌아가면 데이터가 바로 들어와,
  // 이름·설명·저장소가 같으면 폼을 다시 맞추지 않아 쓰던 입력이 그 프로젝트로 넘어갔다.
  test('이미 본 다른 프로젝트 설정으로 옮기면 저장하지 않은 이름·저장소 입력이 그 프로젝트로 넘어가지 않는다', async () => {
    const a = createProject({ id: 1, key: 'WP', name: '같은 이름', description: '같은 설명' })
    const b = createProject({ id: 2, key: 'HR', name: '같은 이름', description: '같은 설명' })
    const { user } = renderProjects('/projects/HR/settings', {
      handlers: [...settingsHandlers(a), ...settingsHandlers(b)],
    })
    await screen.findByDisplayValue('같은 이름')
    await goTo('/projects/WP/settings')
    await screen.findByDisplayValue('같은 설명')

    const name = await screen.findByDisplayValue('같은 이름')
    await user.clear(name)
    await user.type(name, 'WP 에서 고치는 중')
    await user.type(within(screen.getByTestId('project-repository')).getByLabelText('저장소 주소'), 'https://github.com/acme/a.git')

    await goTo('/projects/HR/settings')
    await waitFor(() => expect(screen.getByDisplayValue('같은 이름')).toBeInTheDocument())
    expect(screen.queryByDisplayValue('WP 에서 고치는 중')).not.toBeInTheDocument()
    const repo = screen.getByTestId('project-repository')
    expect(within(repo).getByLabelText('저장소 주소')).toHaveValue('')
    expect(within(repo).getByRole('button', { name: '저장' })).toHaveAttribute('aria-disabled', 'true')
  })

  // WP-3590: 저장이 끝나기 전에 옮긴 프로젝트의 칸·단추는 앞 프로젝트의 저장에 잠기지 않고, 늦게 끝난 저장이 덮지도 않는다.
  test('기본 정보를 저장하는 동안 다른 프로젝트 설정으로 옮기면 그 프로젝트의 칸은 잠기지 않는다', async () => {
    const a = createProject({ id: 1, key: 'WP', name: 'A 이름' })
    const b = createProject({ id: 2, key: 'HR', name: 'B 이름' })
    const held = gate()
    const { user } = renderProjects('/projects/WP/settings', {
      handlers: [
        http.patch(`${API}/projects/WP`, async () => {
          await held.promise
          return HttpResponse.json({ ...a, name: 'A 새 이름' })
        }),
        ...settingsHandlers(a),
        ...settingsHandlers(b),
      ],
    })
    const nameA = await screen.findByDisplayValue('A 이름')
    await waitFor(() => expect(nameA).toBeEnabled())
    fireEvent.change(nameA, { target: { value: 'A 새 이름' } })
    await user.click(within(nameA.closest('form')!).getByRole('button', { name: '저장' }))
    await waitFor(() => expect(nameA).toHaveAttribute('readonly'))

    await goTo('/projects/HR/settings')
    const nameB = await screen.findByDisplayValue('B 이름')
    await waitFor(() => expect(nameB).toBeEnabled())
    expect(nameB).not.toHaveAttribute('readonly')
    expect(within(nameB.closest('form')!).getByRole('button', { name: '저장' })).not.toHaveAttribute('aria-busy')
    fireEvent.change(nameB, { target: { value: 'B 고치는 중' } })

    held.release()
    expect(await screen.findByText('프로젝트 정보를 저장했습니다')).toBeInTheDocument()
    expect(nameB).toHaveValue('B 고치는 중')
  })

  // WP-3590: 라벨·이슈 유형·프로젝트 필드를 추가하는 동안 옮기면, 앞 프로젝트에 보낸 이름이 추가 칸에 남지 않고 앞 프로젝트의 목록을 다시 받는다.
  test.each([
    { path: 'labels', form: 'label-create-form' },
    { path: 'types', form: 'issue-type-create-form' },
    { path: 'fields', form: 'custom-field-create-form' },
  ])('$path 추가 중 다른 프로젝트 설정으로 옮기면 보낸 이름이 남지 않고 앞 프로젝트의 목록이 갱신된다', async ({ path, form }) => {
    const a = createProject({ id: 1, key: 'WP', name: 'A 이름' })
    const b = createProject({ id: 2, key: 'HR', name: 'B 이름' })
    const held = gate()
    const lists = { WP: 0, HR: 0 }
    const { user } = renderProjects('/projects/HR/settings', {
      handlers: [
        http.get(`${API}/projects/:key/${path}`, ({ params }) => {
          lists[params.key as 'WP' | 'HR'] += 1
          return HttpResponse.json([])
        }),
        http.post(`${API}/projects/WP/${path}`, async () => {
          await held.promise
          return HttpResponse.json({})
        }),
        ...settingsHandlers(a),
        ...settingsHandlers(b),
      ],
    })
    // 두 프로젝트를 모두 받아 둔다 — 처음 여는 프로젝트는 로딩 화면이 폼을 새로 띄워 문제가 드러나지 않는다.
    await screen.findByDisplayValue('B 이름')
    await screen.findByTestId(form)
    await goTo('/projects/WP/settings')
    await screen.findByDisplayValue('A 이름')
    const view = within(await screen.findByTestId(form))
    fireEvent.change(view.getByLabelText('이름'), { target: { value: 'WP 에 보낸 이름' } })
    await user.click(view.getByRole('button', { name: /추가$/ }))
    await waitFor(() => expect(view.getByLabelText('이름')).toHaveAttribute('readonly'))

    await goTo('/projects/HR/settings')
    await screen.findByDisplayValue('B 이름')
    const nameB = within(screen.getByTestId(form)).getByLabelText('이름')
    expect(nameB).toHaveValue('')
    expect(nameB).not.toHaveAttribute('readonly')
    fireEvent.change(nameB, { target: { value: 'HR 에서 쓰는 중' } })

    await waitFor(() => expect(lists.WP).toBeGreaterThan(0))
    held.release()
    // 화면에 없는 목록은 낡음 표시만 하므로, 돌아갔을 때 다시 받는지로 본다.
    await screen.findByText(/(생성|추가)했습니다$/)
    expect(nameB).toHaveValue('HR 에서 쓰는 중')
    const before = lists.WP
    await goTo('/projects/WP/settings')
    await waitFor(() => expect(lists.WP).toBeGreaterThan(before))
  })

  // 삭제 확인 → DELETE → 토스트(받침 없는 이름은 「가」, WP-647) → /projects 로 이동해 빈 상태가 보인다.
  test('프로젝트를 삭제하면 이름이 든 토스트가 뜨고 목록으로 돌아가 빈 상태가 보인다', async () => {
    let deleted = false
    const project = createProject({ name: '결제 테스트 프로젝트' })
    const { user, location } = renderProjects('/projects/WP/settings', {
      handlers: [
        ...settingsHandlers(project),
        http.get(`${API}/projects`, () => HttpResponse.json(pageOf(deleted ? [] : [project]))),
        http.delete(`${API}/projects/WP`, () => {
          deleted = true
          return new HttpResponse(null, { status: 204 })
        }),
      ],
    })
    await user.click(await screen.findByTestId('project-delete'))
    const dialog = await screen.findByRole('alertdialog')
    await user.click(within(dialog).getByRole('button', { name: '삭제' }))
    expect(await screen.findByText('프로젝트 "결제 테스트 프로젝트"가 삭제되었습니다')).toBeInTheDocument()
    await waitFor(() => expect(location()).toBe('/projects'))
    expect(await screen.findByTestId('projects-empty')).toHaveTextContent('아직 프로젝트가 없습니다')
  })
})

describe('리소스 로드 실패 화면 (#787)', () => {
  const notFound = (key: string) =>
    http.get(`${API}/projects/${key}`, () => HttpResponse.json({ message: '프로젝트를 찾을 수 없습니다' }, { status: 404 }))

  // 404 프로젝트 — 아이콘(FolderX)·제목·설명·액션 버튼, 누르면 /projects 로 간다.
  test('없는 프로젝트는 아이콘·제목·설명·「프로젝트 목록으로」를 보이고 누르면 목록으로 간다', async () => {
    const { user, location, container } = renderProjects('/projects/NOPROJECT999', { handlers: [notFound('NOPROJECT999')] })
    expect(await screen.findByRole('heading', { level: 1, name: '프로젝트를 불러올 수 없습니다' })).toBeInTheDocument()
    expect(screen.getByText('요청한 프로젝트가 존재하지 않거나 접근 권한이 없습니다.')).toBeInTheDocument()
    expect(container.querySelector('svg.lucide-folder-x')).not.toBeNull()
    await user.click(screen.getByRole('button', { name: '프로젝트 목록으로' }))
    await waitFor(() => expect(location()).toBe('/projects'))
  })

  // 프로젝트 자체 접근 불가인 이슈 경로 — 같은 패턴(아이콘은 FileQuestionMark).
  test('접근할 수 없는 프로젝트의 이슈 경로도 같은 오류 화면을 보이고 목록으로 돌아갈 수 있다', async () => {
    const { user, location, container } = renderProjects('/projects/NOPROJECT999/issues/1', {
      handlers: [notFound('NOPROJECT999'), ...issueDetailSubHandlers({ key: 'NOPROJECT999', number: 1 })],
    })
    expect(await screen.findByRole('heading', { level: 1, name: '프로젝트를 불러올 수 없습니다' })).toBeInTheDocument()
    expect(screen.getByText('요청한 프로젝트가 존재하지 않거나 접근 권한이 없습니다.')).toBeInTheDocument()
    expect(container.querySelector('svg.lucide-file-question-mark')).not.toBeNull()
    await user.click(screen.getByRole('button', { name: '프로젝트 목록으로' }))
    await waitFor(() => expect(location()).toBe('/projects'))
  })

  // 비멤버 403 도 같은 오류 제목을 보인다.
  test('비멤버 프로젝트(403)는 「프로젝트를 불러올 수 없습니다」를 보인다', async () => {
    renderProjects('/projects/SECRET', {
      handlers: [http.get(`${API}/projects/SECRET`, () => HttpResponse.json({ status: 403, message: '프로젝트 멤버가 아닙니다' }, { status: 403 }))],
    })
    expect(await screen.findByRole('heading', { level: 1, name: '프로젝트를 불러올 수 없습니다' })).toBeInTheDocument()
    expect(screen.getByText('요청한 프로젝트가 존재하지 않거나 접근 권한이 없습니다.')).toBeInTheDocument()
  })

  // WP-925: 이슈 번호가 숫자가 아니면 조회 없이 「이슈를 찾을 수 없습니다」 — 소용없는 「다시 시도」는 없다.
  test('이슈 번호가 숫자가 아니면 이슈 없음 화면이고 「다시 시도」가 없으며, 프로젝트로 돌아갈 수 있다', async () => {
    const { user, location } = renderProjects('/projects/WP/issues/abc', {
      handlers: projectScreen('WP').handlers,
    })
    expect(await screen.findByText('이슈를 찾을 수 없습니다')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '프로젝트로 돌아가기' }))
    await waitFor(() => expect(location()).toBe('/projects/WP/issues'))
  })
})

// ───────────────────────────────────────────────────────────────────────────
// 정렬 순서 회귀 고정(WP-2761) — 원래 projectSortOrder.test.tsx 였고 「파일을 잘게 나누지 않는다」에 따라 여기로 합쳤다.
// 이름순 비교기를 한 번 만든 Collator 로, 최근순을 시각을 한 번씩만 읽는 방식으로, 목록 순서를 늦춰 그리는 값으로 바꿔도
// 동률은 받은 순서·즐겨찾기 핀 우선·토글 왕복 복원이 그대로임을 지킨다. 지연 값이라 눌러 곧바로 단언하지 않고 최종 순서를 기다려 본다.
// ───────────────────────────────────────────────────────────────────────────

type SortProject = ReturnType<typeof createProject>

/** 목록 화면을 띄운다 — 프로젝트는 주어진 순서(= 서버가 준 순서)대로 받는다. */
function openSortList(projects: SortProject[], favorites: string[] = []) {
  const fav = projectFavoriteHandlers(favorites)
  return renderScreen(
    <main>
      <Routes>
        <Route path="/projects" element={<ProjectListPage />} />
      </Routes>
    </main>,
    {
      path: '/projects',
      handlers: [
        http.get(`${API}/projects`, () =>
          HttpResponse.json({ content: projects, page: 0, size: 10, totalElements: projects.length, totalPages: 1 }),
        ),
        ...fav.handlers,
        ...shellHandlers,
      ],
    },
  )
}

/** 화면에 그려진 순서대로 「★ 즐겨찾기」 머리글(`fav-group`)과 행의 프로젝트 키를 읽는다. */
async function projectLayout() {
  await screen.findAllByTestId(/^project-row-/)
  const nodes = document.querySelectorAll('[data-testid="fav-group"], [data-testid^="project-row-"]')
  return Array.from(nodes).map((n) => {
    const id = n.getAttribute('data-testid')!
    return id === 'fav-group' ? id : id.replace('project-row-', '')
  })
}

/** 화면 순서가 기대와 같아질 때까지 기다린다(늦춰 그리는 값이라 토글 글자보다 한 박자 늦다). */
async function expectProjectLayout(expected: string[]) {
  await waitFor(async () => expect(await projectLayout()).toEqual(expected))
}

describe('프로젝트 목록 정렬 순서(WP-2761)', () => {
  test('이름순에서 같은 이름은 받은 순서를 유지한다', async () => {
    const { user } = openSortList([
      createProject({ id: 1, key: 'DDD', name: '다', updatedAt: '2026-01-04T00:00:00Z' }),
      createProject({ id: 2, key: 'GA1', name: '가', updatedAt: '2026-01-03T00:00:00Z' }),
      createProject({ id: 3, key: 'NNN', name: '나', updatedAt: '2026-01-02T00:00:00Z' }),
      createProject({ id: 4, key: 'GA2', name: '가', updatedAt: '2026-01-01T00:00:00Z' }),
    ])
    expect(await projectLayout()).toEqual(['DDD', 'GA1', 'NNN', 'GA2'])

    await user.click(screen.getByTestId('project-sort-toggle'))

    // 같은 이름 「가」 두 건은 받은 순서(GA1 → GA2)대로 붙는다.
    await expectProjectLayout(['GA1', 'GA2', 'NNN', 'DDD'])
  })

  test('최근 활동순에서 갱신 시각이 같은 두 건은 받은 순서를 유지한다', async () => {
    openSortList([
      createProject({ id: 1, key: 'OLD', name: '가', updatedAt: '2026-01-01T00:00:00Z' }),
      createProject({ id: 2, key: 'TIE1', name: '나', updatedAt: '2026-01-02T00:00:00Z' }),
      createProject({ id: 3, key: 'NEW', name: '다', updatedAt: '2026-01-03T00:00:00Z' }),
      createProject({ id: 4, key: 'TIE2', name: '라', updatedAt: '2026-01-02T00:00:00Z' }),
    ])

    // 최신 → 오래된 순, 같은 시각(TIE1·TIE2)은 받은 순서.
    expect(await projectLayout()).toEqual(['NEW', 'TIE1', 'TIE2', 'OLD'])
  })

  test('정렬을 바꿔도 즐겨찾기 핀이 위에 있고 핀 안·나머지 안에서 각각 정렬된다', async () => {
    const { user } = openSortList(
      [
        createProject({ id: 1, key: 'DDD', name: '다', updatedAt: '2026-01-01T00:00:00Z' }),
        createProject({ id: 2, key: 'GA1', name: '가', updatedAt: '2026-01-02T00:00:00Z' }),
        createProject({ id: 3, key: 'NNN', name: '나', updatedAt: '2026-01-03T00:00:00Z' }),
        createProject({ id: 4, key: 'RRR', name: '라', updatedAt: '2026-01-04T00:00:00Z' }),
      ],
      ['DDD', 'NNN'],
    )
    // 최근순 — 핀(NNN·DDD) 안에서 최신 순, 나머지(RRR·GA1) 안에서 최신 순.
    await expectProjectLayout(['fav-group', 'NNN', 'DDD', 'RRR', 'GA1'])

    await user.click(screen.getByTestId('project-sort-toggle'))

    // 이름순 — 핀은 여전히 머리글 아래만, 핀 안(나·다)·나머지 안(가·라)이 각각 이름순.
    await expectProjectLayout(['fav-group', 'NNN', 'DDD', 'GA1', 'RRR'])
  })

  test('토글을 두 번 눌러 최근 활동순으로 돌아오면 처음 순서와 글자로 돌아온다', async () => {
    const { user } = openSortList([
      createProject({ id: 1, key: 'AAA', name: '가', updatedAt: '2026-01-01T00:00:00Z' }),
      createProject({ id: 2, key: 'BBB', name: '다', updatedAt: '2026-01-02T00:00:00Z' }),
      createProject({ id: 3, key: 'CCC', name: '나', updatedAt: '2026-01-03T00:00:00Z' }),
    ])
    const initial = await projectLayout()
    expect(initial).toEqual(['CCC', 'BBB', 'AAA'])
    const toggle = screen.getByTestId('project-sort-toggle')
    expect(toggle).toHaveTextContent('정렬: 최근 활동순')

    await user.click(toggle)
    expect(toggle).toHaveTextContent('정렬: 이름순')
    await expectProjectLayout(['AAA', 'CCC', 'BBB'])

    await user.click(toggle)
    await expectProjectLayout(initial)
    expect(toggle).toHaveTextContent('정렬: 최근 활동순')
  })
})
