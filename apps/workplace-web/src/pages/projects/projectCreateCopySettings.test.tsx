// 새 프로젝트 창의 「설정 가져오기」(WP-2976) — 원본 칸·체크 목록·payload·서버 오류를 판정한다.
// 창 하나만 띄우는 화면 테스트라 목록 화면(ProjectListPage)에서 창을 연다 — projectListPage.test.tsx 와 같은 방식.
import { render, screen, waitFor, within } from '@testing-library/react'
import type { RequestHandler } from 'msw'
import { http, HttpResponse } from 'msw'
import { Route, Routes } from 'react-router-dom'
import { describe, expect, test } from 'vitest'

import { IssueModuleLayout } from '@/components/issue/IssueModuleLayout'
import { ProjectCreateCopySettings } from '@/pages/projects/components/ProjectCreateCopySettings'
import ProjectListPage from '@/pages/projects/ProjectListPage'
import { API } from '@/test/kits/projects/projectScreens'
import { shellHandlers } from '@/test/msw/baseHandlers'
import { renderScreen } from '@/test/renderScreen'
import type { ProjectResponse } from '@/types/project'

import { createProject } from '../../../e2e/factories/project.factory'

const ALL_ITEMS = ['STATUSES', 'ISSUE_TYPES', 'LABELS', 'COMPONENTS', 'FIELDS', 'TEMPLATES', 'MEMBERS', 'WORKFLOWS']

const SRC = createProject({ id: 11, key: 'SRC', name: '원본', type: 'TEAM' })
const SRC2 = createProject({ id: 12, key: 'SRB', name: '다른 원본', type: 'TEAM' })
const PERSONAL = createProject({ id: 13, key: 'PMY', name: '내 개인', type: 'PERSONAL', isDefault: true })

const pageOf = <T,>(content: T[]) => ({ content, page: 0, size: 100, totalElements: content.length, totalPages: content.length ? 1 : 0 })

/** GET /projects(고정 목록) + POST /projects(본문 캡처). postStatus 가 있으면 그 오류로 답한다. */
function api(projects: ProjectResponse[], reply?: () => Response) {
  const posts: Record<string, unknown>[] = []
  const handlers: RequestHandler[] = [
    http.get(`${API}/projects`, () => HttpResponse.json(pageOf(projects))),
    http.post(`${API}/projects`, async ({ request }) => {
      posts.push((await request.json()) as Record<string, unknown>)
      return reply ? reply() : HttpResponse.json(createProject({ key: 'NEW', name: '새것' }))
    }),
  ]
  return { handlers, posts }
}

/** 목록 화면에서 「+ 새 프로젝트」 창을 연다. */
async function openDialog(a: ReturnType<typeof api>) {
  const view = renderScreen(
    <main>
      <Routes>
        <Route element={<IssueModuleLayout />}>
          <Route path="/projects" element={<ProjectListPage />} />
        </Route>
      </Routes>
    </main>,
    { path: '/projects', handlers: [...a.handlers, ...shellHandlers] },
  )
  await view.user.click(await screen.findByRole('button', { name: '+ 새 프로젝트' }))
  const dialog = await screen.findByRole('dialog', { name: '새 프로젝트' })
  await within(dialog).findByLabelText(/^이름/)
  return { ...view, dialog }
}

/** 원본 칸을 열어 이름으로 고른다. */
async function pickSource(user: Awaited<ReturnType<typeof openDialog>>['user'], name: string) {
  await user.click(await screen.findByTestId('project-copy-source'))
  await user.click(await screen.findByRole('option', { name }))
}

/** 키·이름을 채운다. */
async function fill(user: Awaited<ReturnType<typeof openDialog>>['user'], dialog: HTMLElement) {
  await user.type(within(dialog).getByLabelText(/^프로젝트 키 \(예: WP\)/), 'NEWP')
  await user.type(within(dialog).getByLabelText(/^이름/), '새것')
}

const checkboxes = () => ALL_ITEMS.map((v) => screen.getByTestId(`project-copy-item-${v}`))

describe('프로젝트 생성 — 설정 가져오기', () => {
  test('팀 기본: 원본 칸이 「가져오지 않음」이고 체크 목록은 없다', async () => {
    await openDialog(api([SRC, PERSONAL]))
    expect(await screen.findByTestId('project-copy-source')).toHaveTextContent('가져오지 않음')
    expect(screen.queryByTestId('project-copy-items')).toBeNull()
  })

  test('개인을 누르면 원본 칸이 사라진다', async () => {
    const { user } = await openDialog(api([SRC]))
    await screen.findByTestId('project-copy-source')
    await user.click(screen.getByTestId('project-type-PERSONAL'))
    expect(screen.queryByTestId('project-copy-source')).toBeNull()
  })

  test('원본을 고르면 8개가 모두 체크되고 제외 안내가 보인다', async () => {
    const { user } = await openDialog(api([SRC]))
    await pickSource(user, '원본')
    for (const box of checkboxes()) expect(box).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByTestId('project-copy-excluded')).toHaveTextContent('이슈·사이클·마일스톤·버전·저장소 연결·노트 제외')
    expect(screen.getByTestId('project-copy-items')).toHaveClass('grid-cols-2')
    // 체크 목록에 보이는 제목이 있고 묶음의 이름이 된다.
    expect(screen.getByText('가져올 설정')).toBeVisible()
    expect(screen.getByRole('group', { name: '가져올 설정' })).toBe(screen.getByTestId('project-copy-items'))
  })

  test('원본 칸은 설명 칸 아래, 버튼 위에 있다', async () => {
    const { dialog } = await openDialog(api([SRC]))
    const source = await screen.findByTestId('project-copy-source')
    const desc = within(dialog).getByLabelText('설명')
    const create = within(dialog).getByRole('button', { name: '생성' })
    expect(desc.compareDocumentPosition(source) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(source.compareDocumentPosition(create) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  test('체크 하나를 끄고 생성하면 payload 에 sourceKey 와 나머지 7개가 실린다', async () => {
    const a = api([SRC])
    const { user, dialog } = await openDialog(a)
    await pickSource(user, '원본')
    await user.click(screen.getByTestId('project-copy-item-LABELS'))
    await fill(user, dialog)
    await user.click(within(dialog).getByRole('button', { name: '생성' }))
    await waitFor(() => expect(a.posts).toHaveLength(1))
    expect(a.posts[0]).toMatchObject({ type: 'TEAM', key: 'NEWP', name: '새것', sourceKey: 'SRC' })
    const items = a.posts[0].copyItems as string[]
    expect(items).not.toContain('LABELS')
    expect(items).toHaveLength(7)
    expect([...items].sort()).toEqual(ALL_ITEMS.filter((v) => v !== 'LABELS').sort())
  })

  test('원본 없이 생성하면 payload 에 sourceKey·copyItems 키가 없다', async () => {
    const a = api([SRC])
    const { user, dialog } = await openDialog(a)
    await screen.findByTestId('project-copy-source')
    await fill(user, dialog)
    await user.click(within(dialog).getByRole('button', { name: '생성' }))
    await waitFor(() => expect(a.posts).toHaveLength(1))
    expect(a.posts[0]).not.toHaveProperty('sourceKey')
    expect(a.posts[0]).not.toHaveProperty('copyItems')
  })

  test('모두 끄고 생성하면 요청 없이 오류 문구가 보인다', async () => {
    const a = api([SRC])
    const { user, dialog } = await openDialog(a)
    await pickSource(user, '원본')
    for (const v of ALL_ITEMS) await user.click(screen.getByTestId(`project-copy-item-${v}`))
    await fill(user, dialog)
    await user.click(within(dialog).getByRole('button', { name: '생성' }))
    const itemsAlert = await within(dialog).findByText('가져올 설정을 하나 이상 고르세요')
    expect(a.posts).toHaveLength(0)
    // 체크 칸마다 오류 상태(aria-invalid)와 오류 문구 연결(aria-describedby)이 함께 걸린다 — 원본 칸과 같은 규칙.
    for (const v of ALL_ITEMS) {
      const box = screen.getByTestId(`project-copy-item-${v}`)
      expect(box).toHaveAttribute('aria-invalid', 'true')
      expect(box).toHaveAttribute('aria-describedby', itemsAlert.id)
    }
    // 오류가 나면 체크 목록 첫 칸으로 포커스가 간다.
    await waitFor(() => expect(screen.getByTestId('project-copy-item-STATUSES')).toHaveFocus())
  })

  test.each([404, 403])('서버가 원본을 거절(%i)하면 원본 칸 아래에 문구를 보이고 포커스가 칸으로 가며 창은 열려 있다', async (status) => {
    const body = { message: '원본 프로젝트를 찾을 수 없습니다', errors: { sourceKey: '원본 프로젝트를 찾을 수 없습니다' } }
    const a = api([SRC], () => HttpResponse.json(body, { status }) as unknown as Response)
    const { user, dialog } = await openDialog(a)
    await pickSource(user, '원본')
    await fill(user, dialog)
    await user.click(within(dialog).getByRole('button', { name: '생성' }))
    const alert = await within(dialog).findByText('원본 프로젝트를 찾을 수 없습니다')
    expect(alert).toHaveAttribute('role', 'alert')
    const trigger = screen.getByTestId('project-copy-source')
    expect(trigger).toHaveAttribute('aria-invalid', 'true')
    expect(trigger).toHaveAttribute('aria-describedby', alert.id)
    await waitFor(() => expect(trigger).toHaveFocus())
    expect(screen.getByRole('dialog', { name: '새 프로젝트' })).toBeInTheDocument()
  })

  test('키 중복 409 는 기존대로 키 칸 아래에 보인다', async () => {
    const a = api([SRC], () => HttpResponse.json({ message: '이미 사용 중인 프로젝트 키입니다' }, { status: 409 }) as unknown as Response)
    const { user, dialog } = await openDialog(a)
    await pickSource(user, '원본')
    await fill(user, dialog)
    await user.click(within(dialog).getByRole('button', { name: '생성' }))
    const msg = await within(dialog).findByText('이미 사용 중인 프로젝트 키입니다')
    expect(msg.id).toBe('project-key-error')
    expect(screen.getByRole('dialog', { name: '새 프로젝트' })).toBeInTheDocument()
  })

  test('원본을 고른 뒤 개인으로 바꿔 생성하면 원본을 보내지 않는다', async () => {
    const a = api([SRC])
    const { user, dialog } = await openDialog(a)
    await pickSource(user, '원본')
    await user.click(screen.getByTestId('project-type-PERSONAL'))
    await user.type(within(dialog).getByLabelText(/^이름/), '내 작업')
    await user.click(within(dialog).getByRole('button', { name: '생성' }))
    await waitFor(() => expect(a.posts).toHaveLength(1))
    expect(a.posts[0]).toMatchObject({ type: 'PERSONAL', name: '내 작업' })
    expect(a.posts[0]).not.toHaveProperty('sourceKey')
    expect(a.posts[0]).not.toHaveProperty('copyItems')
  })

  test('원본을 고른 뒤 개인 → 팀으로 돌아오면 원본이 비어 있다', async () => {
    const { user } = await openDialog(api([SRC]))
    await pickSource(user, '원본')
    await user.click(screen.getByTestId('project-type-PERSONAL'))
    await user.click(screen.getByTestId('project-type-TEAM'))
    expect(await screen.findByTestId('project-copy-source')).toHaveTextContent('가져오지 않음')
    expect(screen.queryByTestId('project-copy-items')).toBeNull()
  })

  test('원본을 바꾸면 항목이 다시 모두 체크된다', async () => {
    const { user } = await openDialog(api([SRC, SRC2]))
    await pickSource(user, '원본')
    await user.click(screen.getByTestId('project-copy-item-MEMBERS'))
    expect(screen.getByTestId('project-copy-item-MEMBERS')).toHaveAttribute('aria-checked', 'false')
    await pickSource(user, '다른 원본')
    for (const box of checkboxes()) expect(box).toHaveAttribute('aria-checked', 'true')
  })

  test('「가져오지 않음」으로 되돌리면 체크 목록이 사라진다', async () => {
    const { user } = await openDialog(api([SRC]))
    await pickSource(user, '원본')
    await pickSource(user, '가져오지 않음')
    expect(screen.queryByTestId('project-copy-items')).toBeNull()
  })

  test('창을 닫았다 다시 열면 원본이 초기화된다', async () => {
    const { user, dialog } = await openDialog(api([SRC]))
    await pickSource(user, '원본')
    await user.click(within(dialog).getByRole('button', { name: '취소' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '새 프로젝트' })).toBeNull())
    await user.click(screen.getByRole('button', { name: '+ 새 프로젝트' }))
    await screen.findByRole('dialog', { name: '새 프로젝트' })
    expect(await screen.findByTestId('project-copy-source')).toHaveTextContent('가져오지 않음')
    expect(screen.queryByTestId('project-copy-items')).toBeNull()
  })

  test('원본 후보가 없으면(개인만 있으면) 칸이 없다', async () => {
    await openDialog(api([PERSONAL]))
    expect(screen.queryByTestId('project-copy-source')).toBeNull()
  })

  test('고른 원본이 새로 온 목록에서 빠져도 칸에 그 원본이 남고 오류를 보일 자리가 있다', () => {
    // 다른 창에서 원본을 지워 목록이 새로 오면 원본이 후보에서 빠진다 — 보낼 값이 화면에서 사라지지 않아야 서버 404 를 이 칸 아래에 보인다.
    render(
      <ProjectCreateCopySettings
        sources={[]}
        sourceKey="SRC"
        onSourceChange={() => {}}
        copyItems={[...ALL_ITEMS] as never}
        onCopyItemsChange={() => {}}
        sourceError="원본 프로젝트를 찾을 수 없습니다"
      />,
    )
    expect(screen.getByTestId('project-copy-source')).toHaveTextContent('SRC')
    expect(screen.getByRole('alert')).toHaveTextContent('원본 프로젝트를 찾을 수 없습니다')
  })
})
