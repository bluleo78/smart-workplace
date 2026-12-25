// 프로젝트 설정 「리포트」(WP-1479) — 「상태 요약 간격」을 고르면 PATCH { statusSummaryInterval }, 소유자·관리자가 아니면 바꿀 수 없음,
// 개인 프로젝트 설정에는 섹션이 없음. 간격·기본 정보 「저장」의 저장 중 잠금(WP-3552 — 꺼지지 않고, 두 번 보내지 않음)도 여기서 본다.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import type { UserEvent } from '@testing-library/user-event'
import type { RequestHandler } from 'msw'
import { http, HttpResponse } from 'msw'
import { Route, Routes } from 'react-router-dom'
import { expect, test } from 'vitest'

import { StatusSummarySettings } from '@/pages/projects/components/StatusSummarySettings'
import ProjectSettingsPage from '@/pages/projects/ProjectSettingsPage'
import { gate } from '@/test/loadErrorRetry'
import { shellHandlers } from '@/test/msw/baseHandlers'
import { settleAbsence } from '@/test/nextFrames'
import { renderScreen } from '@/test/renderScreen'
import type { ProjectResponse } from '@/types/project'

import { createMember, createProject } from '../../../../e2e/factories/project.factory'

const KEY = 'WP'

/** 섹션을 띄운다 — PATCH 본문을 모아 돌려준다. */
function open(project: ProjectResponse, canManage = true) {
  const bodies: unknown[] = []
  const view = renderScreen(<StatusSummarySettings project={project} canManage={canManage} />, {
    path: `/projects/${KEY}/settings`,
    handlers: [
      http.patch(`/api/v1/projects/${KEY}`, async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>
        bodies.push(body)
        return HttpResponse.json({ ...project, ...body })
      }),
      http.get(`/api/v1/projects/${KEY}`, () => HttpResponse.json(project)),
    ],
  })
  return { ...view, bodies }
}

const combo = () => screen.getByRole('combobox', { name: '상태 요약 간격' })

/** 선택 상자를 열어 보기 이름을 읽는다. */
async function optionNames(user: UserEvent) {
  combo().focus()
  await user.keyboard('{Enter}')
  return (await screen.findAllByRole('option')).map((o) => o.textContent)
}

test('지금 간격(기본 2시간)을 보이고, 4시간을 고르면 statusSummaryInterval H4 를 PATCH 한다', async () => {
  const { user, bodies } = open(createProject({ statusSummaryInterval: 'H2' }))
  expect(screen.getByText('리포트')).toBeInTheDocument()
  expect(combo()).toHaveTextContent('2시간')
  expect(await optionNames(user)).toEqual(['1시간', '2시간', '4시간', '하루 한 번'])
  const h4 = screen.getByRole('option', { name: '4시간' })
  h4.focus()
  await user.keyboard('{Enter}')

  await waitFor(() => expect(bodies).toEqual([{ statusSummaryInterval: 'H4' }]))
  expect(await screen.findByText('상태 요약 간격을 4시간으로 바꿨어요')).toBeInTheDocument()
  expect(combo()).toHaveTextContent('4시간')
})

test('값이 없는 응답(구버전 서버)은 기본 2시간으로 보인다', () => {
  open(createProject({ statusSummaryInterval: undefined }))
  expect(combo()).toHaveTextContent('2시간')
})

test('소유자·관리자가 아니면 선택 상자가 비활성이고 요청이 없다', async () => {
  const { user, bodies } = open(createProject({ statusSummaryInterval: 'DAILY' }), false)
  expect(combo()).toBeDisabled()
  expect(combo()).toHaveTextContent('하루 한 번')
  await user.click(combo())
  expect(screen.queryByRole('option')).not.toBeInTheDocument()
  expect(bodies).toEqual([])
})

/** 설정 화면(ProjectSettingsPage) 전체 — 섹션을 그릴지(개인 프로젝트 제외)는 화면이 정한다. */
function renderSettings(project: ProjectResponse, extra: RequestHandler[] = []) {
  const base = `/api/v1/projects/${project.key}`
  const handlers: RequestHandler[] = [
    ...extra,
    http.get(base, () => HttpResponse.json(project)),
    http.get(`${base}/members`, () => HttpResponse.json([createMember({ userId: 1 })])),
    http.get(`${base}/member-groups`, () => HttpResponse.json([])),
    http.get(`${base}/fields`, () => HttpResponse.json([])),
    http.get(`${base}/issues/group-counts`, () => HttpResponse.json({ groupBy: 'statusId', groups: [] })),
    http.get('/api/v1/shared-ai-memories/spaces', () => HttpResponse.json({ items: [] })),
    ...shellHandlers,
  ]
  return renderScreen(
    <Routes>
      <Route path="/projects/:key/settings" element={<ProjectSettingsPage />} />
    </Routes>,
    { path: `/projects/${project.key}/settings`, handlers },
  )
}

test('팀 프로젝트 설정에는 「리포트」 섹션이 있고, 개인 프로젝트에는 없다', async () => {
  const team = renderSettings(createProject({ type: 'TEAM' }))
  expect(await screen.findByRole('combobox', { name: '상태 요약 간격' })).toBeInTheDocument()
  // 정기 리포트 줄(WP-1483)은 같은 「리포트」 섹션 안, 상태 요약 줄 아래에 있고 상태 요약은 리포트와 별개라고 알린다.
  const section = screen.getByTestId('project-report-settings')
  expect(within(section).getByText(/리포트와 별개, 개요 카드 전용/)).toBeInTheDocument()
  expect(await within(section).findByRole('switch', { name: '정기 리포트' })).toBeInTheDocument()
  expect(within(section).getByText('개요 맨 위 AI 상태 요약과, AI가 노트에 쓰는 정기 리포트를 언제 쓸지 정합니다.')).toBeInTheDocument()
  team.unmount()

  renderSettings(createProject({ type: 'PERSONAL' }))
  expect(await screen.findByRole('heading', { name: '프로젝트 설정' })).toBeInTheDocument()
  expect(await screen.findByText('연결된 저장소')).toBeInTheDocument()
  expect(screen.queryByRole('combobox', { name: '상태 요약 간격' })).not.toBeInTheDocument()
  expect(screen.queryByText('리포트')).not.toBeInTheDocument()
})

/**
 * PATCH 응답을 붙잡아 두는 목(WP-3552) — 저장 중 상태를 본다. release(status) 로 가장 먼저 온 요청부터 놓는다.
 */
function holdPatch(project: ProjectResponse) {
  const bodies: unknown[] = []
  const waiting: ((status: number) => void)[] = []
  const handler = http.patch(`/api/v1/projects/${project.key}`, async ({ request }) => {
    const body = (await request.json()) as Record<string, unknown>
    bodies.push(body)
    const status = await new Promise<number>((resolve) => waiting.push(resolve))
    return status === 200
      ? HttpResponse.json({ ...project, ...body })
      : HttpResponse.json({ status, message: '서버가 저장하지 못했습니다' }, { status })
  })
  return { handler, bodies, release: (status = 200) => waiting.shift()!(status) }
}

/** 설정 화면을 띄우고 기본 정보 폼의 이름 칸과 저장 단추를 돌려준다. */
async function openBasicForm() {
  const project = createProject({ type: 'TEAM' })
  const patch = holdPatch(project)
  const view = renderSettings(project, [patch.handler])
  // 같은 화면의 다른 구역에도 입력칸이 있어 id 로 집는다.
  await waitFor(() => expect(document.getElementById('settings-name')).toHaveValue('Workplace'), { timeout: 5000 })
  const name = document.getElementById('settings-name')!
  const form = name.closest('form')!
  const save = await within(form).findByRole('button', { name: '저장' })
  return { ...view, patch, name, save }
}

test('저장 중에도 단추는 꺼지지 않고, 다시 누르거나 Enter 를 눌러도 한 번만 보낸다', async () => {
  const { user, patch, name, save } = await openBasicForm()
  // 같은 틱의 두 번 — 다시 그리기 전이라 isPending 이 아직 false 인 사이의 두 번째 제출.
  act(() => {
    save.click()
    save.click()
  })

  await waitFor(() => expect(save).toHaveTextContent('저장 중…'))
  expect(save).toBeEnabled()
  expect(save).toHaveAttribute('aria-disabled', 'true')
  expect(save).toHaveAttribute('aria-busy', 'true')
  await user.click(save)
  await user.type(name, '{Enter}')
  expect(name).toHaveFocus()
  expect(patch.bodies).toHaveLength(1)

  patch.release()
  await waitFor(() => expect(save).toHaveTextContent(/^저장$/))
  expect(save).not.toHaveAttribute('aria-disabled')
  expect(save).not.toHaveAttribute('aria-busy')
  expect(patch.bodies).toEqual([{ name: 'Workplace', description: 'v1' }])
})

test('저장이 실패하면 알리고, 다시 누르면 다시 보낸다', async () => {
  const { user, patch, name, save } = await openBasicForm()
  fireEvent.change(name, { target: { value: '고친 이름' } })
  await user.click(save)
  await waitFor(() => expect(patch.bodies).toHaveLength(1))
  patch.release(500)
  expect(await screen.findByText('서버가 저장하지 못했습니다')).toBeInTheDocument()
  await waitFor(() => expect(save).toHaveTextContent(/^저장$/))
  // 실패하면 칸의 잠금이 풀리고 쓰던 글이 남는다(WP-3590).
  expect(name).not.toHaveAttribute('readonly')
  expect(name).toHaveValue('고친 이름')

  await user.click(save)
  await waitFor(() => expect(patch.bodies).toHaveLength(2))
  patch.release()
  expect(await screen.findByText('프로젝트 정보를 저장했습니다')).toBeInTheDocument()
})

test('이름을 비워 검증에 걸린 뒤 다시 쓰고 저장하면 보낸다(막기가 풀린다)', async () => {
  const { user, patch, name, save } = await openBasicForm()
  await user.clear(name)
  await user.click(save)
  await waitFor(() => expect(name).toHaveAccessibleDescription('이름은 필수입니다'))
  expect(patch.bodies).toEqual([])

  fireEvent.change(name, { target: { value: '새 이름' } })
  await user.click(save)
  await waitFor(() => expect(patch.bodies).toEqual([{ name: '새 이름', description: 'v1' }]))
  patch.release()
  expect(await screen.findByText('프로젝트 정보를 저장했습니다')).toBeInTheDocument()
})

test('저장하는 동안 이름·설명을 잠그고, 저장 직후 쓴 글은 프로젝트를 다시 받아도 남는다', async () => {
  const project = createProject({ type: 'TEAM' })
  const patch = holdPatch(project)
  let current = project
  const refetch = { wait: undefined as Promise<void> | undefined, count: 0 }
  const { user } = renderSettings(project, [
    patch.handler,
    // 저장 뒤의 다시 받기를 붙잡아, 응답이 오기 전에 글을 더 쓴다.
    http.get(`/api/v1/projects/${project.key}`, async () => {
      const { wait } = refetch
      await wait
      if (wait) refetch.count += 1
      return HttpResponse.json(current)
    }),
  ])
  await waitFor(() => expect(document.getElementById('settings-name')).toHaveValue('Workplace'), { timeout: 5000 })
  const name = document.getElementById('settings-name')!
  const description = document.getElementById('settings-desc')!
  const save = await within(name.closest('form')!).findByRole('button', { name: '저장' })
  fireEvent.change(name, { target: { value: '새 이름' } })
  const heldGet = gate()
  refetch.wait = heldGet.promise
  current = { ...project, name: '새 이름' }
  await user.click(save)

  await waitFor(() => expect(name).toHaveAttribute('readonly'))
  expect(description).toHaveAttribute('readonly')
  patch.release()
  await waitFor(() => expect(name).not.toHaveAttribute('readonly'))
  await user.click(name)
  await user.paste(' 더 쓴 글')
  heldGet.release()
  // 응답이 화면에 반영될 틈을 준 뒤에도 쓴 글이 남아야 한다.
  await waitFor(() => expect(refetch.count).toBeGreaterThan(0))
  await settleAbsence(50)
  expect(name).toHaveValue('새 이름 더 쓴 글')
  // 저장을 마쳤으니 새로 고치는 동안에는 다시 제출할 때까지 필수 오류를 보이지 않는다.
  fireEvent.change(name, { target: { value: '' } })
  await settleAbsence(50)
  expect(name).not.toHaveAttribute('aria-invalid')
})

test('이름 칸에서 누르고 있는 Enter 의 반복 입력은 막는다', async () => {
  const { name } = await openBasicForm()
  expect(fireEvent.keyDown(name, { key: 'Enter' })).toBe(true)
  expect(fireEvent.keyDown(name, { key: 'Enter', repeat: true })).toBe(false)
})

test('간격 저장이 실패한 뒤 다른 값을 고르면 다시 보낸다', async () => {
  const project = createProject({ statusSummaryInterval: 'H2' })
  const patch = holdPatch(project)
  const { user } = renderScreen(<StatusSummarySettings project={project} canManage />, {
    path: `/projects/${KEY}/settings`,
    handlers: [patch.handler, http.get(`/api/v1/projects/${KEY}`, () => HttpResponse.json(project))],
  })
  await optionNames(user)
  screen.getByRole('option', { name: '4시간' }).focus()
  await user.keyboard('{Enter}')
  await waitFor(() => expect(patch.bodies).toHaveLength(1))
  patch.release(500)
  expect(await screen.findByText('서버가 저장하지 못했습니다')).toBeInTheDocument()
  await waitFor(() => expect(combo()).not.toHaveAttribute('aria-disabled'))
  expect(combo()).toHaveTextContent('2시간')

  await optionNames(user)
  screen.getByRole('option', { name: '1시간' }).focus()
  await user.keyboard('{Enter}')
  await waitFor(() =>
    expect(patch.bodies).toEqual([{ statusSummaryInterval: 'H4' }, { statusSummaryInterval: 'H1' }]),
  )
  patch.release()
  expect(await screen.findByText('상태 요약 간격을 1시간으로 바꿨어요')).toBeInTheDocument()
})

test('간격을 저장하는 동안 선택 상자는 꺼지지 않고 잠기며, 끝나면 다시 고를 수 있다', async () => {
  const project = createProject({ statusSummaryInterval: 'H2' })
  const patch = holdPatch(project)
  const { user } = renderScreen(<StatusSummarySettings project={project} canManage />, {
    path: `/projects/${KEY}/settings`,
    handlers: [patch.handler, http.get(`/api/v1/projects/${KEY}`, () => HttpResponse.json(project))],
  })
  await optionNames(user)
  screen.getByRole('option', { name: '4시간' }).focus()
  await user.keyboard('{Enter}')

  await waitFor(() => expect(combo()).toHaveAttribute('aria-disabled', 'true'))
  expect(combo()).toBeEnabled()
  combo().focus()
  await user.keyboard('{Enter}')
  expect(screen.queryByRole('option')).not.toBeInTheDocument()
  // 닫힌 칸에서 글자를 치면 Radix 가 값을 바꾸려 한다 — 저장 중에는 무시한다.
  await user.keyboard('하')
  expect(combo()).toHaveTextContent('4시간')
  expect(patch.bodies).toEqual([{ statusSummaryInterval: 'H4' }])

  patch.release()
  await waitFor(() => expect(combo()).not.toHaveAttribute('aria-disabled'))
  expect(await optionNames(user)).toHaveLength(4)
})
