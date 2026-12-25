import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { delay, http, HttpResponse, type RequestHandler } from 'msw'
import { toast } from 'sonner'
import { expect, it, onTestFinished, vi } from 'vitest'

import { DISABLED_REASON_WRAPPER_ATTR } from '@/hooks/useDialogFocusRestore'
import { clearWorkflowDraftSessions } from '@/lib/workflowDraftSessions'
import { stubChartResize } from '@/test/kits/chartResize'
import { flushAutoLayout } from '@/test/kits/projects/workflowAutoLayout'
import { mkModel } from '@/test/kits/projects/workflowRunFixtures'
import { draftTime, nextDraftTime, originalYaml, readWorkflowYaml, readWorkflowYamlCursor, renderWorkflow, typeWorkflowYaml, workflowDetail, workflowProblem, workflowYamlBox } from '@/test/kits/projects/workflowTestSupport'
import { gate } from '@/test/loadErrorRetry'
import { server } from '@/test/msw/server'

import { parseEditorGraph } from './graphYaml'

// WP-2621 — YAML 보기 키 입력이 그래프 파싱을 부르지 않는지 세기 위해 원본을 그대로 부르는 spy 로 감싼다
vi.mock('./graphYaml', async () => {
  const actual = await vi.importActual<typeof import('./graphYaml')>('./graphYaml')
  return { ...actual, parseEditorGraph: vi.fn(actual.parseEditorGraph) }
})

/** 게시본이 없는 워크플로우의 상세 응답 — renderWorkflow 의 `handlers` 로 넘겨야 기본 목에 덮이지 않는다. */
const unpublishedDetail = http.get('/api/v1/workflows/42', () => HttpResponse.json({ ...workflowDetail, activeVersion: null }))

// 변경이 없어 막힌 게시 — 공용 DisabledReasonTooltip 이 붙이는 접근 이름(`<라벨> — <사유>`)
const BLOCKED_PUBLISH = '게시 — 바꾼 내용이 없어 게시할 것이 없습니다.'
// ERROR 진단이 막힌 게시의 접근 이름 — 배지 ERROR 1건(WP-3150)
const ERROR_PUBLISH = '게시 — 검사 오류 1건이 있어 게시할 수 없습니다 — 오류를 먼저 고쳐 주세요.'

// 프로젝트 탭과 본문의 권한이 같아야 직접 주소로 들어와도 쓰기 단추가 생기지 않는다.
vi.mock('../components/IssueCreateDialog', () => ({ IssueCreateDialog: () => null }))

it('tab_visibleForManager', async () => {
  const { getSummaries } = renderWorkflow({ empty: true, enterTab: false })
  const tab = await screen.findByRole('link', { name: '워크플로우' })
  expect(tab).toHaveAttribute('href', '/projects/WP/workflow')
  fireEvent.click(tab)
  expect(await screen.findByRole('button', { name: '워크플로우 만들기' })).toBeVisible()
  expect(getSummaries).toHaveBeenCalledTimes(1)
})

/** 빈 이름 안내 테스트 공통: 대화상자를 열고 생성 요청 횟수·본문을 센다(WP-2721). */
async function openCreateDialog() {
  renderWorkflow({ empty: true })
  const bodies: unknown[] = []
  server.use(http.post('/api/v1/projects/7/workflows', async ({ request }) => {
    bodies.push(await request.json())
    return HttpResponse.json({ ...workflowDetail, id: 44, name: '탐색' })
  }))
  await userEvent.click(await screen.findByRole('button', { name: '워크플로우 만들기' }))
  return { dialog: screen.getByRole('dialog'), bodies }
}

it('이름이 공백뿐이면 요청 없이 이유를 알린다', async () => {
  const { dialog, bodies } = await openCreateDialog()
  const input = within(dialog).getByLabelText('이름')
  fireEvent.change(input, { target: { value: '   ' } })
  fireEvent.click(within(dialog).getByRole('button', { name: '만들기' }))
  const alert = await within(dialog).findByRole('alert')
  expect(alert).toHaveTextContent('이름을 입력해 주세요')
  expect(bodies).toHaveLength(0)
  expect(input).toHaveAttribute('aria-invalid', 'true')
  expect(input).toHaveAttribute('aria-describedby', alert.id)
  expect(screen.getByRole('dialog')).toBeInTheDocument()
})

it('이름을 비운 채 만들기를 누르면 브라우저 말풍선 대신 같은 앱 안내를 보이고 요청하지 않는다', async () => {
  const { dialog, bodies } = await openCreateDialog()
  const input = within(dialog).getByLabelText('이름')
  // 브라우저 기본 검증을 끄고 필수 표시는 aria-required 로만 둔다(WP-2598 관례)
  expect(input.closest('form')).toHaveAttribute('novalidate')
  expect(input).not.toHaveAttribute('required')
  expect(input).toHaveAttribute('aria-required', 'true')
  fireEvent.click(within(dialog).getByRole('button', { name: '만들기' }))
  const alert = await within(dialog).findByRole('alert')
  expect(alert).toHaveTextContent('이름을 입력해 주세요')
  expect(bodies).toHaveLength(0)
  expect(input).toHaveAttribute('aria-invalid', 'true')
  expect(input).toHaveAttribute('aria-describedby', alert.id)
  expect(input).toHaveFocus()
  // 글자를 넣으면 안내가 걷히고 그 이름으로 만든다
  fireEvent.change(input, { target: { value: '탐색' } })
  expect(within(dialog).queryByRole('alert')).toBeNull()
  fireEvent.click(within(dialog).getByRole('button', { name: '만들기' }))
  await waitFor(() => expect(bodies).toHaveLength(1))
  expect(bodies[0]).toMatchObject({ name: '탐색' })
})

it('이름이 제로폭 문자뿐이어도 같은 안내를 보이고 요청하지 않는다', async () => {
  const { dialog, bodies } = await openCreateDialog()
  fireEvent.change(within(dialog).getByLabelText('이름'), { target: { value: '\u200B' } })
  fireEvent.click(within(dialog).getByRole('button', { name: '만들기' }))
  expect(await within(dialog).findByRole('alert')).toHaveTextContent('이름을 입력해 주세요')
  expect(bodies).toHaveLength(0)
})

it('이름이 한글 채움 문자뿐이어도 같은 안내를 보이고 요청하지 않는다', async () => {
  const { dialog, bodies } = await openCreateDialog()
  fireEvent.change(within(dialog).getByLabelText('이름'), { target: { value: '\u3164' } })
  fireEvent.click(within(dialog).getByRole('button', { name: '만들기' }))
  expect(await within(dialog).findByRole('alert')).toHaveTextContent('이름을 입력해 주세요')
  expect(bodies).toHaveLength(0)
})

// WP-2723 — 이름을 고치면 서버 오류가 걷히므로 두 안내가 동시에 걸리진 않는다. 고친 뒤 빈 이름을 내면 검증 안내만 보이고 서버 오류 문구는 남지 않는다
it('생성 요청이 서버 오류로 실패한 뒤 빈 이름을 내면 검증 안내만 보이고 서버 오류 문구는 남지 않는다', async () => {
  const { dialog } = await openCreateDialog()
  server.use(http.post('/api/v1/projects/7/workflows', () => HttpResponse.json({ message: '서버가 거절했습니다' }, { status: 500 })))
  const input = within(dialog).getByLabelText('이름')
  fireEvent.change(input, { target: { value: '탐색' } })
  fireEvent.click(within(dialog).getByRole('button', { name: '만들기' }))
  await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent('서버가 거절했습니다'))
  fireEvent.change(input, { target: { value: '   ' } })
  fireEvent.click(within(dialog).getByRole('button', { name: '만들기' }))
  await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent('이름을 입력해 주세요'))
  expect(within(dialog).getByRole('alert')).not.toHaveTextContent('서버가 거절했습니다')
})

it('서버 오류 뒤 이름을 고치면 서버 오류 안내가 걷히고 입력칸 잘못됨 표시도 없어진다', async () => {
  const { dialog } = await openCreateDialog()
  server.use(http.post('/api/v1/projects/7/workflows', () => HttpResponse.json({ message: '서버가 거절했습니다' }, { status: 500 })))
  const input = within(dialog).getByLabelText('이름')
  fireEvent.change(input, { target: { value: '탐색' } })
  fireEvent.click(within(dialog).getByRole('button', { name: '만들기' }))
  await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent('서버가 거절했습니다'))
  expect(input).toHaveAttribute('aria-invalid', 'true')
  // 입력칸이 잘못됐다는 표시와 안내 문구 연결이 함께 켜진다
  expect(input).toHaveAttribute('aria-describedby', within(dialog).getByRole('alert').id)
  fireEvent.change(input, { target: { value: '탐색2' } })
  // 뮤테이션 reset 의 구독 알림은 TanStack Query 가 한 틱 미뤄 보내므로 기다린다
  await waitFor(() => expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument())
  expect(input).not.toHaveAttribute('aria-invalid')
})

it('서버 오류를 걷은 뒤 다시 제출하면 고친 이름으로 요청한다', async () => {
  const { dialog } = await openCreateDialog()
  const names: unknown[] = []
  let calls = 0
  server.use(http.post('/api/v1/projects/7/workflows', async ({ request }) => {
    names.push(((await request.json()) as { name: string }).name)
    calls += 1
    if (calls === 1) return HttpResponse.json({ message: '서버가 거절했습니다' }, { status: 500 })
    return HttpResponse.json({ ...workflowDetail, id: 44, name: '탐색2' })
  }))
  const input = within(dialog).getByLabelText('이름')
  fireEvent.change(input, { target: { value: '탐색' } })
  fireEvent.click(within(dialog).getByRole('button', { name: '만들기' }))
  await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent('서버가 거절했습니다'))
  fireEvent.change(input, { target: { value: '탐색2' } })
  await waitFor(() => expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument())
  fireEvent.click(within(dialog).getByRole('button', { name: '만들기' }))
  await waitFor(() => expect(names).toEqual(['탐색', '탐색2']))
})

it('이름 안내는 글자를 고치면 사라지고 그 이름으로 만들 수 있다', async () => {
  const { dialog, bodies } = await openCreateDialog()
  const input = within(dialog).getByLabelText('이름')
  fireEvent.change(input, { target: { value: '   ' } })
  fireEvent.click(within(dialog).getByRole('button', { name: '만들기' }))
  await within(dialog).findByRole('alert')
  fireEvent.change(input, { target: { value: '탐색' } })
  expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument()
  expect(input).not.toHaveAttribute('aria-invalid')
  fireEvent.click(within(dialog).getByRole('button', { name: '만들기' }))
  await waitFor(() => expect(bodies).toHaveLength(1))
  expect(bodies[0]).toMatchObject({ name: '탐색' })
})

it('이름 안내를 띄운 뒤 취소로 닫고 다시 열면 안내가 없다', async () => {
  const { dialog } = await openCreateDialog()
  fireEvent.change(within(dialog).getByLabelText('이름'), { target: { value: '  ' } })
  fireEvent.click(within(dialog).getByRole('button', { name: '만들기' }))
  await within(dialog).findByRole('alert')
  fireEvent.click(within(dialog).getByRole('button', { name: '취소' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  await userEvent.click(screen.getByRole('button', { name: '워크플로우 만들기' }))
  expect(within(screen.getByRole('dialog')).queryByRole('alert')).not.toBeInTheDocument()
})

/**
 * 만들기 성공 뒤 창이 닫히고 새 정의의 선택 상자에 초점이 남는지 본다(WP-3568) — 창을 연 단추는 다시 그려지며 사라진다.
 * onCreated 는 만들기 요청이 왔을 때 불린다 — 뒤이은 목록 재조회에도 새 정의가 남게 목록을 바꾼다.
 */
async function createAndExpectPickerFocus(newId: number, onCreated: () => void) {
  const created = { ...workflowDetail, id: newId, name: '탐색', activeVersion: null }
  server.use(
    http.post('/api/v1/projects/7/workflows', () => { onCreated(); return HttpResponse.json(created) }),
    http.get('/api/v1/workflows/' + newId, () => HttpResponse.json(created)),
    http.get('/api/v1/workflows/' + newId + '/versions', () => HttpResponse.json([])),
  )
  await userEvent.click(await screen.findByRole('button', { name: '워크플로우 만들기' }))
  const dialog = screen.getByRole('dialog', { name: '워크플로우 만들기' })
  fireEvent.change(within(dialog).getByLabelText('이름'), { target: { value: '탐색' } })
  fireEvent.click(within(dialog).getByRole('button', { name: '만들기' }))
  await waitFor(() => expect(screen.queryByRole('dialog', { name: '워크플로우 만들기' })).not.toBeInTheDocument())
  await waitFor(() => expect(screen.getByRole('combobox', { name: '워크플로우 선택' })).toHaveValue(String(newId)))
  await waitFor(() => expect(screen.getByRole('combobox', { name: '워크플로우 선택' })).toHaveFocus())
}

it('create_fromEmptyState_focusesNewWorkflowPicker', async () => {
  const { setSummaries } = renderWorkflow({ empty: true })
  await createAndExpectPickerFocus(44, () => setSummaries([
    { id: 44, name: '탐색', enabled: false, activeVersionNo: null, draftChanged: true },
  ]))
})

it('create_withExistingWorkflow_focusesNewWorkflowPicker', async () => {
  const { setSummaries } = renderWorkflow()
  // 상세가 그려진 뒤의 머리에서 「＋」를 누른다 — 불러오는 중의 임시 머리는 곧 갈린다
  await screen.findByRole('tab', { name: 'YAML' })
  await createAndExpectPickerFocus(44, () => setSummaries([
    { id: 42, name: '작업 정리', enabled: false, activeVersionNo: 2, draftChanged: false },
    { id: 44, name: '탐색', enabled: false, activeVersionNo: null, draftChanged: true },
  ]))
})

it('로그아웃 뒤 늦게 끝난 워크플로우 생성은 화면 캐시를 되살리지 않는다', async () => {
  const { getSummaries } = renderWorkflow({ empty: true })
  let releaseCreate!: () => void
  let signalCreateStarted!: () => void
  const createStarted = new Promise<void>((resolve) => { signalCreateStarted = resolve })
  server.use(http.post('/api/v1/projects/7/workflows', async () => {
    signalCreateStarted()
    await new Promise<void>((resolve) => { releaseCreate = resolve })
    return HttpResponse.json({ ...workflowDetail, id: 44, name: '늦은 생성' })
  }))
  await userEvent.click(await screen.findByRole('button', { name: '워크플로우 만들기' }))
  const dialog = screen.getByRole('dialog')
  fireEvent.change(within(dialog).getByLabelText('이름'), { target: { value: '늦은 생성' } })
  fireEvent.click(within(dialog).getByRole('button', { name: '만들기' }))
  await createStarted

  clearWorkflowDraftSessions()
  await act(async () => { releaseCreate() })

  await waitFor(() => expect(within(screen.getByRole('dialog')).getByRole('button', { name: '만들기' })).toBeEnabled())
  expect(getSummaries).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole('combobox', { name: '워크플로우 선택' })).not.toBeInTheDocument()
})

it('앱 안에서 다른 프로젝트 탭을 다녀와도 저장하지 않은 YAML을 복원한다', async () => {
  renderWorkflow()
  const changedYaml = 'name: 편집 중\nnodes:\n  review: {}\nnotes: 아직 저장 안 함'
  await workflowYamlBox()
  await typeWorkflowYaml(changedYaml)

  await userEvent.click(screen.getByRole('link', { name: /^개요$/ }))
  expect(await screen.findByText('개요 본문')).toBeVisible()
  await userEvent.click(screen.getByRole('link', { name: '워크플로우로 돌아가기' }))

  await waitFor(() => expect(readWorkflowYaml()).toBe(changedYaml))
})

it('sessionStorage 에 저장된 미저장 YAML도 탭 닫기 경고를 유지한다', async () => {
  renderWorkflow()
  await typeWorkflowYaml('name: 탭 닫기 경고')
  const storageKey = Object.keys(window.sessionStorage).find((key) => key.startsWith('workflow-drafts:'))!
  await waitFor(() => expect(window.sessionStorage.getItem(storageKey)).not.toBeNull())

  const event = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(event)

  expect(event.defaultPrevented).toBe(true)
})

it('탭을 떠난 사이 저장이 끝나면 세션 초안을 지우고 저장된 YAML을 보여 준다', async () => {
  renderWorkflow({ multiple: true })
  const changedYaml = 'name: 저장 완료\nnodes:\n  review: {}'
  let releaseSave!: () => void
  let signalSaveStarted!: () => void
  const saveStarted = new Promise<void>((resolve) => { signalSaveStarted = resolve })
  let latest = workflowDetail
  server.use(
    http.post('/api/v1/workflows/validate', () => HttpResponse.json({ problems: [] })),
    http.put('/api/v1/workflows/42/draft', async () => {
      signalSaveStarted()
      await new Promise<void>((resolve) => { releaseSave = resolve })
      latest = { ...workflowDetail, draftYaml: changedYaml, draftUpdatedAt: nextDraftTime }
      return HttpResponse.json({ draftUpdatedAt: nextDraftTime, problems: [] })
    }),
    http.get('/api/v1/workflows/42', () => HttpResponse.json(latest)),
  )
  await typeWorkflowYaml(changedYaml)
  const save = screen.getByRole('button', { name: '초안 저장' })
  await waitFor(() => expect(Object.keys(window.sessionStorage).some((key) => key.startsWith('workflow-drafts:'))).toBe(true))
  await waitFor(() => expect(save).toBeEnabled())
  fireEvent.click(save)
  await saveStarted
  const storageKey = Object.keys(window.sessionStorage).find((key) => key.startsWith('workflow-drafts:'))!

  await userEvent.click(screen.getByRole('link', { name: /^개요$/ }))
  expect(await screen.findByText('개요 본문')).toBeVisible()
  await userEvent.click(screen.getByRole('link', { name: '워크플로우로 돌아가기' }))
  await userEvent.selectOptions(await screen.findByRole('combobox', { name: '워크플로우 선택' }), '43')
  await userEvent.click(await screen.findByRole('tab', { name: 'YAML' }))
  const otherYaml = 'name: 별도 초안\nnodes:\n  check: {}'
  await typeWorkflowYaml(otherYaml)
  await waitFor(() => expect(window.sessionStorage.getItem(storageKey)).not.toBeNull())

  await act(async () => { releaseSave() })
  await waitFor(() => {
    const sessions = JSON.parse(window.sessionStorage.getItem(storageKey) ?? '[]') as Array<[number, unknown]>
    expect(sessions.map(([workflowId]) => workflowId)).toEqual([43])
  })
  await waitFor(() => expect(readWorkflowYaml()).toBe(otherYaml))
})

it('탭을 떠난 사이 충돌이 나면 세션 초안에 충돌 상태를 보관한다', async () => {
  renderWorkflow()
  const changedYaml = 'name: 충돌 보존\nnodes:\n  review: {}'
  let releaseSave!: () => void
  let signalSaveStarted!: () => void
  const saveStarted = new Promise<void>((resolve) => { signalSaveStarted = resolve })
  server.use(
    http.post('/api/v1/workflows/validate', () => HttpResponse.json({ problems: [] })),
    http.put('/api/v1/workflows/42/draft', async () => {
      signalSaveStarted()
      await new Promise<void>((resolve) => { releaseSave = resolve })
      return HttpResponse.json({ errors: { code: 'WORKFLOW_DRAFT_CONFLICT' } }, { status: 409 })
    }),
  )
  await typeWorkflowYaml(changedYaml)
  const save = screen.getByRole('button', { name: '초안 저장' })
  await waitFor(() => expect(save).toBeEnabled())
  fireEvent.click(save)
  await saveStarted
  const storageKey = Object.keys(window.sessionStorage).find((key) => key.startsWith('workflow-drafts:'))!

  await userEvent.click(screen.getByRole('link', { name: /^개요$/ }))
  expect(await screen.findByText('개요 본문')).toBeVisible()
  await act(async () => { releaseSave() })
  await waitFor(() => {
    const sessions = JSON.parse(window.sessionStorage.getItem(storageKey) ?? '[]') as Array<[number, { edit: { yaml: string }; conflict: boolean }]>
    expect(sessions[0]?.[1]).toEqual(expect.objectContaining({ edit: expect.objectContaining({ yaml: changedYaml }), conflict: true }))
  })

  await userEvent.click(screen.getByRole('link', { name: '워크플로우로 돌아가기' }))
  expect(await screen.findByRole('button', { name: '최신 초안 불러오기' })).toBeVisible()
  // 편집기(CodeMirror)가 늦게 붙어(WP-2548·2565) 동기로 읽으면 가끔 없다 — 붙을 때까지 기다린다(WP-2591).
  await workflowYamlBox()
  expect(readWorkflowYaml()).toBe(changedYaml)
})

it('로그아웃 뒤 늦게 도착한 충돌 응답은 세션 초안을 되살리지 않는다', async () => {
  renderWorkflow()
  const changedYaml = 'name: 로그아웃\nnodes:\n  review: {}'
  let releaseSave!: () => void
  let signalSaveStarted!: () => void
  const saveStarted = new Promise<void>((resolve) => { signalSaveStarted = resolve })
  let signalSaveFinished!: () => void
  const saveFinished = new Promise<void>((resolve) => { signalSaveFinished = resolve })
  server.use(
    http.post('/api/v1/workflows/validate', () => HttpResponse.json({ problems: [] })),
    http.put('/api/v1/workflows/42/draft', async () => {
      signalSaveStarted()
      await new Promise<void>((resolve) => { releaseSave = resolve })
      signalSaveFinished()
      return HttpResponse.json({ errors: { code: 'WORKFLOW_DRAFT_CONFLICT' } }, { status: 409 })
    }),
  )
  await typeWorkflowYaml(changedYaml)
  fireEvent.click(screen.getByRole('button', { name: '초안 저장' }))
  await saveStarted
  const storageKey = Object.keys(window.sessionStorage).find((key) => key.startsWith('workflow-drafts:'))!
  clearWorkflowDraftSessions()
  await act(async () => { releaseSave() })
  await saveFinished
  await waitFor(() => expect(window.sessionStorage.getItem(storageKey)).toBeNull())
})

it('초안 저장 중 신원이 바뀌면 늦은 응답 뒤 게시하지 않는다', async () => {
  renderWorkflow()
  const changedYaml = 'name: 다른 신원\nnodes:\n  review: {}'
  let releaseSave!: () => void
  let signalSaveStarted!: () => void
  const saveStarted = new Promise<void>((resolve) => { signalSaveStarted = resolve })
  const publishRequest = vi.fn(() => HttpResponse.json({ versionNo: 3, runningRunsOnOlderVersions: 0 }))
  server.use(
    http.post('/api/v1/workflows/validate', () => HttpResponse.json({ problems: [] })),
    http.put('/api/v1/workflows/42/draft', async () => {
      signalSaveStarted()
      await new Promise<void>((resolve) => { releaseSave = resolve })
      return HttpResponse.json({ draftUpdatedAt: nextDraftTime, problems: [] })
    }),
    http.post('/api/v1/workflows/42/publish', publishRequest),
  )
  await typeWorkflowYaml(changedYaml)
  const publish = screen.getByRole('button', { name: '게시' })
  await waitFor(() => expect(publish).toBeEnabled())
  fireEvent.click(publish)
  const dialog = screen.getByRole('dialog')
  const confirm = within(dialog).getByRole('button', { name: '게시' })
  await waitFor(() => expect(confirm).toBeEnabled())
  fireEvent.click(confirm)
  await saveStarted

  clearWorkflowDraftSessions()
  await act(async () => { releaseSave() })
  await waitFor(() => expect(publishRequest).not.toHaveBeenCalled())
})

it('탭을 떠난 사이 최신 초안 불러오기가 끝나도 성공 상태를 반영한다', async () => {
  renderWorkflow()
  const changedYaml = 'name: 로컬 충돌\nnodes:\n  review: {}'
  let signalSaveStarted!: () => void
  const saveStarted = new Promise<void>((resolve) => { signalSaveStarted = resolve })
  server.use(
    http.post('/api/v1/workflows/validate', () => HttpResponse.json({ problems: [] })),
    http.put('/api/v1/workflows/42/draft', () => {
      signalSaveStarted()
      return HttpResponse.json({ errors: { code: 'WORKFLOW_DRAFT_CONFLICT' } }, { status: 409 })
    }),
  )
  await typeWorkflowYaml(changedYaml)
  fireEvent.click(screen.getByRole('button', { name: '초안 저장' }))
  await saveStarted
  const reload = await screen.findByRole('button', { name: '최신 초안 불러오기' })

  let releaseReload!: () => void
  let signalReloadStarted!: () => void
  const reloadStarted = new Promise<void>((resolve) => { signalReloadStarted = resolve })
  const latestYaml = 'name: 최신 서버 초안\nnodes:\n  review: {}'
  const storageKey = Object.keys(window.sessionStorage).find((key) => key.startsWith('workflow-drafts:'))!
  let reloadCalls = 0
  server.use(http.get('/api/v1/workflows/42', async () => {
    reloadCalls += 1
    if (reloadCalls === 1) {
      signalReloadStarted()
      await new Promise<void>((resolve) => { releaseReload = resolve })
    }
    return HttpResponse.json({ ...workflowDetail, draftYaml: latestYaml, draftUpdatedAt: nextDraftTime })
  }))
  fireEvent.click(reload)
  await reloadStarted
  await userEvent.click(screen.getByRole('link', { name: /^개요$/ }))
  expect(await screen.findByText('개요 본문')).toBeVisible()
  await act(async () => { releaseReload() })
  await userEvent.click(screen.getByRole('link', { name: '워크플로우로 돌아가기' }))

  await waitFor(() => expect(readWorkflowYaml()).toBe(latestYaml))
  await waitFor(() => expect(window.sessionStorage.getItem(storageKey)).toBeNull())
})

it('프로젝트 재조회가 일시 실패하면 기존 세션 초안을 보존한다', async () => {
  const { refreshProject } = renderWorkflow()
  await typeWorkflowYaml('name: 보존할 초안')
  const storageKey = Object.keys(window.sessionStorage).find((key) => key.startsWith('workflow-drafts:'))!
  await waitFor(() => expect(window.sessionStorage.getItem(storageKey)).not.toBeNull())
  server.use(http.get('/api/v1/projects/WP', () => HttpResponse.json({ message: '잠시 후 다시 시도' }, { status: 500 })))

  await act(refreshProject)

  await waitFor(() => expect(window.sessionStorage.getItem(storageKey)).not.toBeNull())
})

it('워크플로우가 목록에서 사라지면 그 정의의 세션 초안을 지운다', async () => {
  const { setSummaries, refreshSummaries } = renderWorkflow()
  await typeWorkflowYaml('name: 삭제 대상')
  const storageKey = Object.keys(window.sessionStorage).find((key) => key.startsWith('workflow-drafts:'))!
  await waitFor(() => expect(window.sessionStorage.getItem(storageKey)).not.toBeNull())

  await userEvent.click(screen.getByRole('link', { name: /^개요$/ }))
  expect(await screen.findByText('개요 본문')).toBeVisible()
  setSummaries([])
  await act(refreshSummaries)
  await waitFor(() => expect(window.sessionStorage.getItem(storageKey)).toBeNull())
})

it('관리 권한이 사라지면 그 세션의 편집 초안을 지운다', async () => {
  const { setManager, refreshProject } = renderWorkflow()
  await typeWorkflowYaml('name: 권한 회수')
  const storageKey = Object.keys(window.sessionStorage).find((key) => key.startsWith('workflow-drafts:'))!
  await waitFor(() => expect(window.sessionStorage.getItem(storageKey)).not.toBeNull())

  await userEvent.click(screen.getByRole('link', { name: /^개요$/ }))
  expect(await screen.findByText('개요 본문')).toBeVisible()
  setManager(false)
  await act(refreshProject)
  await waitFor(() => expect(window.sessionStorage.getItem(storageKey)).toBeNull())
})

it('publishDialog_mentionsRunningRuns', async () => {
  renderWorkflow()
  let publishedBody: unknown
  let published = false
  server.use(
    // 초안이 게시본과 같으면 게시가 꺼지므로(WP-2043) 게시본 원문을 초안과 다르게 준다.
    http.get('/api/v1/workflows/42/versions/2', () => HttpResponse.json({ versionNo: 2, sourceYaml: 'name: 게시본과 다른 원문', model: { nodes: [] } })),
    http.get('/api/v1/workflows/42', () => HttpResponse.json({
      ...workflowDetail, activeVersion: { ...workflowDetail.activeVersion, no: published ? 3 : 2 },
    })),
    http.post('/api/v1/workflows/42/publish', async ({ request }) => {
      publishedBody = await request.json()
      published = true
      return HttpResponse.json({ versionNo: 3, runningRunsOnOlderVersions: 4 })
    }),
  )
  // 게시본 원문을 불러와 변경이 있다고 확인되면 게시가 열린다.
  const openPublish = await screen.findByRole('button', { name: '게시' })
  await waitFor(() => expect(openPublish).toBeEnabled())
  fireEvent.click(openPublish)
  const dialog = screen.getByRole('dialog')
  expect(await within(dialog).findByText('진행 중 실행 4은 시작한 버전으로 계속')).toBeVisible()
  fireEvent.click(within(dialog).getByRole('button', { name: '게시' }))
  await waitFor(() => expect(publishedBody).toEqual({ expectedDraftUpdatedAt: draftTime, expectedActiveVersionNo: 2 }))
  expect(publishedBody).toEqual({ expectedDraftUpdatedAt: draftTime, expectedActiveVersionNo: 2 })
  // 꺼진 채 게시해도 꺼진 채 — 스위치는 꺼짐, 글자는 「사용 안 함」(첫 게시가 아니므로 enable 은 보내지 않는다).
  expect(screen.getByRole('switch', { name: '워크플로우 사용' })).not.toBeChecked()
  expect(screen.getByText('사용 안 함')).toBeVisible()
})

it('게시 전 초안 저장에서 오류를 받으면 편집기로 돌아가 게시가 중단된 이유를 보여 준다', async () => {
  renderWorkflow()
  const changedYaml = 'name: 수정\nnodes:\n  review: {}'
  const publishRequest = vi.fn(() => HttpResponse.json({ versionNo: 3, runningRunsOnOlderVersions: 4 }))
  server.use(
    http.post('/api/v1/workflows/validate', () => HttpResponse.json({ problems: [] })),
    http.put('/api/v1/workflows/42/draft', () => HttpResponse.json({
      draftUpdatedAt: nextDraftTime, problems: [workflowProblem],
    })),
    http.post('/api/v1/workflows/42/publish', publishRequest),
  )
  await workflowYamlBox()
  await typeWorkflowYaml(changedYaml)
  await userEvent.click(screen.getByRole('tab', { name: '그래프' }))
  const publish = screen.getByRole('button', { name: '게시' })
  await waitFor(() => expect(publish).toBeEnabled())
  fireEvent.click(publish)
  const confirm = within(screen.getByRole('dialog')).getByRole('button', { name: '게시' })
  await waitFor(() => expect(confirm).toBeEnabled())
  fireEvent.click(confirm)

  // 그래프의 경고 줄에도 같은 문구가 잠깐 뜨므로, 편집기로 돌아간(대화상자가 닫힌) 뒤의 진단 목록을 본다.
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  expect(await screen.findByText('노드를 확인하세요.')).toBeVisible()
  // 편집기(CodeMirror)가 늦게 붙어(WP-2548·2565) 동기로 읽으면 가끔 없다 — 붙을 때까지 기다린다(WP-2591).
  await workflowYamlBox()
  expect(readWorkflowYaml()).toBe(changedYaml)
  expect(screen.getByRole('alert')).toHaveTextContent(/오류.*게시/)
  expect(publish).toBeDisabled()
  expect(publishRequest).not.toHaveBeenCalled()
})

// WP-3290 리뷰 후속 — 확인 창은 열 때의 초안을 게시한다. 그 뒤 정렬이 초안을 바꾸면 게시와 함께 지워진다
it('자동 정렬 직후 게시 확인 창을 열면 기다리던 정렬을 버리고 화면의 초안을 게시한다', async () => {
  renderWorkflow()
  const changed = 'name: 수정\nnodes:\n  review: {}'
  let saved: { yaml?: string } | undefined
  server.use(
    http.post('/api/v1/workflows/validate', () => HttpResponse.json({ problems: [] })),
    http.put('/api/v1/workflows/42/draft', async ({ request }) => {
      saved = await request.json() as { yaml?: string }
      return HttpResponse.json({ draftUpdatedAt: nextDraftTime, problems: [] })
    }),
    http.post('/api/v1/workflows/42/publish', () => HttpResponse.json({ versionNo: 3, runningRunsOnOlderVersions: 0 })),
    http.get('/api/v1/workflows/42/versions/3', () => HttpResponse.json({ versionNo: 3, sourceYaml: changed, model: { nodes: [] } })),
  )
  await workflowYamlBox()
  await typeWorkflowYaml(changed)
  await userEvent.click(screen.getByRole('tab', { name: '그래프' }))
  const autoLayoutButton = await screen.findByRole('button', { name: '자동 정렬' })
  const publish = screen.getByRole('button', { name: '게시' })
  await waitFor(() => expect(publish).toBeEnabled())
  fireEvent.click(autoLayoutButton)
  fireEvent.click(publish)
  await flushAutoLayout()
  const confirm = within(screen.getByRole('dialog')).getByRole('button', { name: '게시' })
  await waitFor(() => expect(confirm).toBeEnabled())
  // 정렬이 반영됐다면 「실행 취소」 단추가 생긴다
  expect(screen.queryByRole('button', { name: '실행 취소', hidden: true })).not.toBeInTheDocument()
  fireEvent.click(confirm)
  await waitFor(() => expect(saved?.yaml).toBe(changed))
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
})

// WP-2813 — 충돌 배너가 뜬 동안에는 저장·되돌리기·게시가 잠기므로 그래프 편집 도구도 함께 잠긴다.
it('충돌 배너가 뜬 동안 그래프 편집 도구도 잠긴다', async () => {
  renderWorkflow()
  server.use(
    http.post('/api/v1/workflows/validate', () => HttpResponse.json({ problems: [] })),
    http.put('/api/v1/workflows/42/draft', () => HttpResponse.json({ errors: { code: 'WORKFLOW_DRAFT_CONFLICT' } }, { status: 409 })),
  )
  await workflowYamlBox()
  // 대조 — 충돌 전에는 그래프의 「+ 노드」가 활성이다(없거나 처음부터 잠겨 있으면 이 테스트가 헛돈다).
  await userEvent.click(screen.getByRole('tab', { name: '그래프' }))
  expect(await screen.findByRole('button', { name: '+ 노드' })).toBeEnabled()
  await userEvent.click(screen.getByRole('tab', { name: 'YAML' }))
  await typeWorkflowYaml('name: 로컬 충돌\nnodes:\n  review: {}')
  await userEvent.click(screen.getByRole('button', { name: '초안 저장' }))
  expect(await screen.findByRole('button', { name: '최신 초안 불러오기' })).toBeVisible()
  await userEvent.click(screen.getByRole('tab', { name: '그래프' }))
  await waitFor(() => expect(screen.getByRole('button', { name: '+ 노드' })).toBeDisabled())
})

it('nonManager_readOnly', async () => {
  renderWorkflow({ manager: false })
  expect(await screen.findByRole('link', { name: '워크플로우' })).toBeVisible()
  const yaml = await workflowYamlBox()
  expect(yaml).toHaveAttribute('contenteditable', 'false')
  expect(readWorkflowYaml()).toBe('name: 정리\nnodes:\n  review: {}')
  await userEvent.click(screen.getByRole('tab', { name: '그래프' }))
  // 게시본 원문(sourceYaml)을 편집기와 같은 읽기 전용 캔버스로 그린다(WP-2237)
  expect(await screen.findByTestId('workflow-canvas')).toBeVisible()
  await waitFor(() => expect(document.querySelector('.react-flow__node[data-id="review"]')).not.toBeNull())
  await userEvent.click(screen.getByRole('tab', { name: '게시 이력' }))
  expect(await screen.findByText('실행 3개')).toBeVisible()
  for (const name of ['워크플로우 만들기', '초안 저장', '되돌리기', '게시', '초안으로 복원']) {
    expect(screen.queryByRole('button', { name })).not.toBeInTheDocument()
  }
})

// 개인 프로젝트는 워크플로우를 쓰지 않는다(WP-2638) — 워크플로우 주소는 이슈 화면으로 보낸다(projectTabs.page.test.tsx 가 본다).

it('publish_confirmationUsesOpenedDraftTimestamp', async () => {
  const { refreshWorkflow } = renderWorkflow()
  let latest = workflowDetail
  let publishBody: unknown
  server.use(
    // 초안이 게시본과 같으면 게시가 꺼지므로(WP-2043) 게시본 원문을 초안과 다르게 준다.
    http.get('/api/v1/workflows/42/versions/2', () => HttpResponse.json({ versionNo: 2, sourceYaml: 'name: 게시본과 다른 원문', model: { nodes: [] } })),
    http.get('/api/v1/workflows/42', () => HttpResponse.json(latest)),
    http.post('/api/v1/workflows/42/publish', async ({ request }) => {
      publishBody = await request.json()
      return HttpResponse.json({ errors: { code: 'WORKFLOW_DRAFT_CONFLICT' } }, { status: 409 })
    }),
  )
  // 게시본 원문을 불러와 변경이 있다고 확인되면 게시가 열린다.
  const openPublish = await screen.findByRole('button', { name: '게시' })
  await waitFor(() => expect(openPublish).toBeEnabled())
  fireEvent.click(openPublish)
  const dialog = screen.getByRole('dialog')
  expect(await within(dialog).findByText('진행 중 실행 4은 시작한 버전으로 계속')).toBeVisible()
  latest = { ...workflowDetail, draftYaml: 'name: 다른 곳에서 수정', draftUpdatedAt: nextDraftTime, enabled: true }
  expect(screen.getByText('사용 안 함')).toBeVisible()
  await act(refreshWorkflow)
  await waitFor(() => expect(screen.queryByText('사용 안 함')).not.toBeInTheDocument())
  // 게시 대화상자가 열려 있어 스위치는 접근성 트리 밖 — 글자로 확인한다.
  expect(screen.getByText('사용 중')).toBeInTheDocument()
  fireEvent.click(within(dialog).getByRole('button', { name: '게시' }))
  expect(await screen.findByRole('button', { name: '최신 초안 불러오기' })).toBeVisible()
  expect(publishBody).toEqual({ expectedDraftUpdatedAt: draftTime, expectedActiveVersionNo: 2 })
})

it('publishDialog_disablesUntilRunCountLoaded_andRetriesFailure', async () => {
  renderWorkflow()
  let attempts = 0
  server.use(
    // 초안이 게시본과 같으면 게시가 꺼지므로(WP-2043) 게시본 원문을 초안과 다르게 준다.
    http.get('/api/v1/workflows/42/versions/2', () => HttpResponse.json({ versionNo: 2, sourceYaml: 'name: 게시본과 다른 원문', model: { nodes: [] } })),
    http.get('/api/v1/workflows/42/versions', async () => {
      if (++attempts === 1) {
        await delay(250)
        return new HttpResponse(null, { status: 503 })
      }
      return HttpResponse.json([{ versionNo: 2, createdAt: draftTime, createdBy: null, activeRuns: 7 }])
    }),
  )
  // 게시본 원문을 불러와 변경이 있다고 확인되면 게시가 열린다.
  const openPublish = await screen.findByRole('button', { name: '게시' })
  await waitFor(() => expect(openPublish).toBeEnabled())
  fireEvent.click(openPublish)
  const dialog = within(screen.getByRole('dialog'))
  const confirm = dialog.getByRole('button', { name: '게시' })
  expect(confirm).toBeDisabled()
  const retry = await dialog.findByRole('button', { name: '실행 수 다시 불러오기' })
  expect(confirm).toBeDisabled()
  fireEvent.click(retry)
  expect(await dialog.findByText('진행 중 실행 7은 시작한 버전으로 계속')).toBeVisible()
  expect(confirm).toBeEnabled()
})

it('unpostedChangeCount_survivesDraftSave_andResetsAfterPublish', async () => {
  renderWorkflow()
  const base = 'name: 이전\nnotes: 고정\nowner: 이전\nroles: {}\nlast: 이전'
  const changed = 'name: 수정\nnotes: 고정\nowner: 수정\nroles: {}\nlast: 수정'
  let latest = { ...workflowDetail, draftYaml: base }
  server.use(
    http.get('/api/v1/workflows/42', () => HttpResponse.json(latest)),
    http.get('/api/v1/workflows/42/versions/2', () => HttpResponse.json({ versionNo: 2, sourceYaml: base, model: { nodes: [] } })),
    http.get('/api/v1/workflows/42/versions/3', () => HttpResponse.json({ versionNo: 3, sourceYaml: changed, model: { nodes: [] } })),
    http.post('/api/v1/workflows/validate', () => HttpResponse.json({ problems: [] })),
    http.put('/api/v1/workflows/42/draft', () => {
      latest = { ...latest, draftYaml: changed, draftUpdatedAt: nextDraftTime }
      return HttpResponse.json({ draftUpdatedAt: nextDraftTime, problems: [] })
    }),
    http.post('/api/v1/workflows/42/publish', () => {
      latest = { ...latest, activeVersion: { ...latest.activeVersion, no: 3 } }
      return HttpResponse.json({ versionNo: 3, runningRunsOnOlderVersions: 0 })
    }),
  )
  await workflowYamlBox()
  await waitFor(() => expect(screen.getByRole('button', { name: BLOCKED_PUBLISH })).toHaveAttribute('aria-disabled', 'true'))
  expect(screen.getByTestId('workflow-change-live')).not.toHaveTextContent(/게시 안 한 변경/)
  await typeWorkflowYaml(changed)
  expect(screen.getByTestId('workflow-change-live')).toHaveTextContent('게시 안 한 변경 3')
  const save = screen.getByRole('button', { name: '초안 저장' })
  fireEvent.click(save)
  const publish = screen.getByRole('button', { name: '게시' })
  await waitFor(() => expect(publish).toBeEnabled())
  // 저장되어 로컬 편집이 없으면 되돌리기·초안 저장은 그리지 않고 배지·게시만 남는다
  expect(save).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '되돌리기' })).not.toBeInTheDocument()
  expect(screen.getByTestId('workflow-change-live')).toHaveTextContent('게시 안 한 변경 3')
  fireEvent.click(publish)
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '게시' }))
  await waitFor(() => expect(screen.getByTestId('workflow-change-live')).not.toHaveTextContent(/게시 안 한 변경/))
  expect(screen.getByRole('button', { name: BLOCKED_PUBLISH })).toHaveAttribute('aria-disabled', 'true')
})

it('workflowTab_changeStatus_regionStaysMounted', async () => {
  renderWorkflow()
  server.use(http.post('/api/v1/workflows/validate', () => HttpResponse.json({ problems: [] })))
  await workflowYamlBox()
  await waitFor(() => expect(screen.getByRole('button', { name: BLOCKED_PUBLISH })).toHaveAttribute('aria-disabled', 'true'))
  // 변경 0 — 알림 영역은 이미 있고 비어 있다. 그 같은 요소가 변경 뒤 내용을 담는다(함께 마운트되면 읽히지 않을 수 있다).
  const region = screen.getByTestId('workflow-change-live')
  expect(region).toHaveAttribute('role', 'status')
  // 보이는 것은 없고 스크린리더용 「변경 없음」만 있다
  expect(region).toHaveTextContent(/^변경 없음$/)
  expect(region).toHaveClass('sr-only')
  // 보이는 변경 글자·배지는 없다(WP-2178 v3)
  expect(screen.queryByText(/게시 안 한 변경/, { ignore: '.sr-only' })).not.toBeInTheDocument()
  await typeWorkflowYaml('name: 변경 있음')
  await waitFor(() => expect(region).toHaveTextContent(/^게시 안 한 변경 \d+$/))
  expect(screen.getByTestId('workflow-change-live')).toBe(region)
  expect(screen.getAllByRole('status').filter((el) => el.dataset.testid === 'workflow-change-live')).toHaveLength(1)
  expect(screen.queryByText(/게시 안 한 변경/, { ignore: '.sr-only' })).not.toBeInTheDocument()
})

it('publish_disabledWhenNoUnpostedChanges_withReason', async () => {
  renderWorkflow()
  const changed = 'name: 변경 있음'
  const reason = '바꾼 내용이 없어 게시할 것이 없습니다.'
  server.use(http.post('/api/v1/workflows/validate', () => HttpResponse.json({ problems: [] })))
  await workflowYamlBox()
  const original = readWorkflowYaml()
  // 공용 DisabledReasonTooltip — 막히면 감싸개가 「게시 — 사유」 이름의 막힌 단추 하나로 노출되고 안의 진짜 단추는 inert 로 숨는다
  const publish = await screen.findByRole('button', { name: BLOCKED_PUBLISH })
  const inner = publish.querySelector('button') as HTMLElement
  expect(publish).toHaveAttribute('aria-disabled', 'true')
  // 변경 0 — 배지·되돌리기·초안 저장이 없고 보이는 안내 문장도 없다(사유는 툴팁 + sr-only 글자)
  expect(screen.getByTestId('workflow-change-live')).not.toHaveTextContent(/게시 안 한 변경/)
  expect(screen.queryByRole('button', { name: '되돌리기' })).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '초안 저장' })).not.toBeInTheDocument()
  expect(screen.queryByText(reason, { ignore: '.sr-only' })).not.toBeInTheDocument()
  // 감싸개가 Tab 정지라 진짜 disabled 단추와 달리 키보드 초점으로 사유가 보인다
  expect(publish).toHaveAttribute('tabindex', '0')
  // 켜진 단추처럼 보이지 않게 채운 primary 가 아니라 outline
  expect(inner).not.toHaveClass('bg-primary')
  expect(inner).toHaveClass('border')
  expect(publish).not.toHaveAttribute('title')
  act(() => publish.focus())
  expect(await screen.findByRole('tooltip')).toHaveTextContent(reason)

  await typeWorkflowYaml(changed)
  await waitFor(() => expect(screen.getByRole('button', { name: '게시' })).toBeEnabled())
  const enabled = screen.getByRole('button', { name: '게시' })
  expect(enabled).not.toHaveAttribute('aria-disabled')
  expect(enabled).toHaveClass('bg-primary')
  expect(enabled).not.toHaveAttribute('title')
  expect(screen.queryByRole('button', { name: BLOCKED_PUBLISH })).not.toBeInTheDocument()
  expect(screen.getByTestId('workflow-change-live')).toHaveTextContent(/^게시 안 한 변경 \d+$/)
  expect(screen.getByRole('button', { name: '되돌리기' })).toBeVisible()
  expect(screen.getByRole('button', { name: '초안 저장' })).toBeVisible()
  expect(screen.queryByText(reason)).not.toBeInTheDocument()

  // 원문을 다시 그대로 입력하면 편집이 지워져 되돌리기·초안 저장이 사라지고 변경 없음 사유가 돌아온다
  await typeWorkflowYaml(original)
  await waitFor(() => expect(screen.queryByRole('button', { name: '되돌리기' })).not.toBeInTheDocument())
  expect(screen.queryByRole('button', { name: '초안 저장' })).not.toBeInTheDocument()
  expect(screen.getByTestId('workflow-change-live')).not.toHaveTextContent(/게시 안 한 변경/)
  expect(await screen.findByRole('button', { name: BLOCKED_PUBLISH })).toHaveAttribute('aria-disabled', 'true')

  // 되돌리기로 지워도 같다
  await typeWorkflowYaml(changed)
  fireEvent.click(await screen.findByRole('button', { name: '되돌리기' }))
  await waitFor(() => expect(screen.queryByRole('button', { name: '되돌리기' })).not.toBeInTheDocument())
  expect(screen.queryByRole('button', { name: '초안 저장' })).not.toBeInTheDocument()
  expect(screen.getByTestId('workflow-change-live')).not.toHaveTextContent(/게시 안 한 변경/)
  expect(screen.getByRole('button', { name: BLOCKED_PUBLISH })).toHaveAttribute('aria-disabled', 'true')
})

/** jsdom 은 프로그램 초점도 :focus-visible 로 보므로 그 선택자만 고정값으로 돌려준다. */
function mockFocusVisible(value: boolean) {
  const original = Element.prototype.matches
  const spy = vi.spyOn(Element.prototype, 'matches').mockImplementation(function (this: Element, sel: string) {
    if (sel === ':focus-visible') return value
    return original.call(this, sel)
  })
  // 테스트가 끝나면 되돌린다 — 남기면 다음 테스트의 spy 가 이 spy 를 원본으로 삼아 서로 부르며 스택이 넘친다
  onTestFinished(() => spy.mockRestore())
  return spy
}

it('workflowTab_draftActions_keyboardPress_focusMovesToPublishWhenTheyVanish', async () => {
  renderWorkflow()
  server.use(
    http.post('/api/v1/workflows/validate', () => HttpResponse.json({ problems: [] })),
    http.put('/api/v1/workflows/42/draft', () => HttpResponse.json({ draftUpdatedAt: nextDraftTime, problems: [] })),
  )
  await workflowYamlBox()
  await waitFor(() => expect(screen.getByRole('button', { name: BLOCKED_PUBLISH })).toHaveAttribute('aria-disabled', 'true'))
  mockFocusVisible(true)
  // 되돌리기 — 포인터 누름 없이(키보드로) 눌렀으면 사라져도 포커스가 body 로 떨어지지 않고 막힌 게시 감싸개로 간다
  await typeWorkflowYaml('name: 변경 있음')
  const revert = await screen.findByRole('button', { name: '되돌리기' })
  act(() => revert.focus())
  fireEvent.click(revert)
  await waitFor(() => expect(screen.queryByRole('button', { name: '되돌리기' })).not.toBeInTheDocument())
  expect(screen.getByRole('button', { name: BLOCKED_PUBLISH })).toHaveFocus()
  // 초안 저장 — 저장이 끝나 편집이 지워질 때도 같다
  await typeWorkflowYaml('name: 또 변경')
  const save = await screen.findByRole('button', { name: '초안 저장' })
  act(() => save.focus())
  fireEvent.click(save)
  await waitFor(() => expect(screen.queryByRole('button', { name: '초안 저장' })).not.toBeInTheDocument())
  // 저장하면 바꾼 내용이 게시 안 한 변경으로 남아 게시가 열려 있으므로 막힌 감싸개가 아닌 게시 단추 자체로 간다
  await waitFor(() => expect(screen.getByRole('button', { name: '게시' })).toHaveFocus())
})

it('workflowTab_draftActions_mousePress_doesNotMoveFocusOrOpenTooltip', async () => {
  renderWorkflow()
  server.use(http.post('/api/v1/workflows/validate', () => HttpResponse.json({ problems: [] })))
  await workflowYamlBox()
  await waitFor(() => expect(screen.getByRole('button', { name: BLOCKED_PUBLISH })).toHaveAttribute('aria-disabled', 'true'))
  mockFocusVisible(false)
  await typeWorkflowYaml('name: 변경 있음')
  // 실제 마우스 클릭(pointerdown → click) — 포인터로 누른 것이라 초점을 옮기지 않는다
  await userEvent.click(await screen.findByRole('button', { name: '되돌리기' }))
  await waitFor(() => expect(screen.queryByRole('button', { name: '되돌리기' })).not.toBeInTheDocument())
  // 마우스였으니 감싸개로 옮기지 않아 툴팁이 저절로 뜨지 않는다
  expect(screen.getByRole('button', { name: BLOCKED_PUBLISH })).not.toHaveFocus()
  expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
})

it('workflowTab_draftActions_tabThenMouseClick_countsAsMouse', async () => {
  renderWorkflow()
  server.use(http.post('/api/v1/workflows/validate', () => HttpResponse.json({ problems: [] })))
  await workflowYamlBox()
  await waitFor(() => expect(screen.getByRole('button', { name: BLOCKED_PUBLISH })).toHaveAttribute('aria-disabled', 'true'))
  // Tab 으로 초점을 둬 :focus-visible 인 단추를 마우스로 누르면 — 키보드 초점이 남아 있어도 포인터 누름이 앞섰으니 마우스다
  mockFocusVisible(true)
  await typeWorkflowYaml('name: 변경 있음')
  const revert = await screen.findByRole('button', { name: '되돌리기' })
  act(() => revert.focus())
  await userEvent.click(revert)
  await waitFor(() => expect(screen.queryByRole('button', { name: '되돌리기' })).not.toBeInTheDocument())
  expect(screen.getByRole('button', { name: BLOCKED_PUBLISH })).not.toHaveFocus()
  expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
})

it('workflowTab_draftActions_screenReaderActivation_detailOne_movesFocus', async () => {
  renderWorkflow()
  server.use(http.post('/api/v1/workflows/validate', () => HttpResponse.json({ problems: [] })))
  await workflowYamlBox()
  await waitFor(() => expect(screen.getByRole('button', { name: BLOCKED_PUBLISH })).toHaveAttribute('aria-disabled', 'true'))
  // VoiceOver(VO+Space)는 pointerdown 없이 detail=1 인 click 을 보낸다 — 포인터 누름이 없었으니 키보드로 보고 초점을 옮긴다
  mockFocusVisible(false)
  await typeWorkflowYaml('name: 변경 있음')
  const revert = await screen.findByRole('button', { name: '되돌리기' })
  act(() => revert.focus())
  fireEvent.click(revert, { detail: 1 })
  await waitFor(() => expect(screen.queryByRole('button', { name: '되돌리기' })).not.toBeInTheDocument())
  expect(screen.getByRole('button', { name: BLOCKED_PUBLISH })).toHaveFocus()
})

it('workflowTab_conflictReload_keyboard_focusMovesToPublish', async () => {
  renderWorkflow()
  server.use(
    http.post('/api/v1/workflows/validate', () => HttpResponse.json({ problems: [] })),
    http.put('/api/v1/workflows/42/draft', () => HttpResponse.json({ errors: { code: 'WORKFLOW_DRAFT_CONFLICT' } }, { status: 409 })),
  )
  await typeWorkflowYaml('name: 로컬 충돌')
  // 마우스로 저장 — 충돌로 실패해 편집이 남는다
  await userEvent.click(screen.getByRole('button', { name: '초안 저장' }))
  const reload = await screen.findByRole('button', { name: '최신 초안 불러오기' })
  // 충돌 배너의 「최신 초안 불러오기」를 키보드로 누르면 배너가 사라져도 초점이 body 로 떨어지지 않고 게시(감싸개)로 간다
  act(() => reload.focus())
  fireEvent.click(reload)
  await waitFor(() => expect(screen.queryByRole('button', { name: '최신 초안 불러오기' })).not.toBeInTheDocument())
  await waitFor(() => expect(screen.getByRole('button', { name: BLOCKED_PUBLISH })).toHaveFocus())
})

it('workflowTab_draftActions_transientCheckingChanges_stillLandsOnPublish', async () => {
  const hold = gate()
  onTestFinished(() => hold.release())
  renderWorkflow()
  server.use(
    http.post('/api/v1/workflows/validate', () => HttpResponse.json({ problems: [] })),
    // 게시본 원문을 늦게 줘 변경 수를 확인하는 동안 게시가 잠시 진짜 disabled 다
    http.get('/api/v1/workflows/42/versions/2', async () => {
      await hold.promise
      return HttpResponse.json({ versionNo: 2, sourceYaml: workflowDetail.draftYaml, model: { nodes: [] } })
    }),
  )
  await workflowYamlBox()
  expect(await screen.findByText('변경 확인 중')).toBeVisible()
  await typeWorkflowYaml('name: 변경 있음')
  const revert = await screen.findByRole('button', { name: '되돌리기' })
  act(() => revert.focus())
  fireEvent.click(revert)
  await waitFor(() => expect(screen.queryByRole('button', { name: '되돌리기' })).not.toBeInTheDocument())
  // 잠깐의 막힘(확인 중)으로 사용 스위치에 가지 않고, 막힘이 풀린 뒤 게시로 간다
  expect(screen.getByRole('switch', { name: '워크플로우 사용' })).not.toHaveFocus()
  hold.release()
  await waitFor(() => expect(screen.getByRole('button', { name: BLOCKED_PUBLISH })).toHaveFocus())
})

it('workflowTab_draftActions_failedSave_clearsRestoreFlag', async () => {
  renderWorkflow()
  server.use(
    http.post('/api/v1/workflows/validate', () => HttpResponse.json({ problems: [] })),
    http.put('/api/v1/workflows/42/draft', () => new HttpResponse(null, { status: 500 })),
  )
  await workflowYamlBox()
  await waitFor(() => expect(screen.getByRole('button', { name: BLOCKED_PUBLISH })).toHaveAttribute('aria-disabled', 'true'))
  await typeWorkflowYaml('name: 변경 있음')
  const save = await screen.findByRole('button', { name: '초안 저장' })
  act(() => save.focus())
  fireEvent.click(save)
  // 저장이 실패해 편집이 남으면 표지를 거둔다
  expect(await screen.findByText('워크플로우 작업을 완료하지 못했습니다.')).toBeVisible()
  expect(screen.getByRole('button', { name: '초안 저장' })).toBeInTheDocument()
  // 나중에 다른 경로(원문으로 되돌려 입력)로 편집이 사라져도 복원이 돌지 않는다
  await typeWorkflowYaml(workflowDetail.draftYaml)
  await waitFor(() => expect(screen.queryByRole('button', { name: '초안 저장' })).not.toBeInTheDocument())
  expect(document.body).toHaveFocus()
})

it('workflowTab_draftActions_publishAndSwitchBlocked_focusGoesToBlockedPublish', async () => {
  renderWorkflow()
  server.use(
    // 게시본이 없고 꺼져 있으면 사용 스위치가 잠긴다(locked, WP-3044)
    unpublishedDetail,
    http.post('/api/v1/workflows/validate', () => HttpResponse.json({ problems: [] })),
    http.put('/api/v1/workflows/42/draft', () => HttpResponse.json({ draftUpdatedAt: nextDraftTime, problems: [{ ...workflowProblem, severity: 'ERROR' }] })),
  )
  await workflowYamlBox()
  await waitFor(() => expect(screen.getByRole('switch', { name: '워크플로우 사용' })).toHaveAttribute('aria-disabled', 'true'))
  await typeWorkflowYaml('name: 변경 있음')
  const save = await screen.findByRole('button', { name: '초안 저장' })
  act(() => save.focus())
  fireEvent.click(save)
  await waitFor(() => expect(screen.queryByRole('button', { name: '초안 저장' })).not.toBeInTheDocument())
  // ERROR 진단이 게시를 막으면 게시본이 없어 스위치가 잠긴 시점에도 사유를 읽을 수 있는 게시 감싸개로 간다(WP-3150)
  const publish = await screen.findByRole('button', { name: ERROR_PUBLISH })
  // 잠긴 스위치 대신 감싸개가 초점을 받고, 키보드로 사유를 들으려면 감싸개가 Tab 정지여야 한다
  await waitFor(() => expect(publish).toHaveFocus())
  expect(publish).toHaveAttribute('tabindex', '0')
})

it('workflowTab_draftActions_publishBlockedByOtherReason_focusGoesToBlockedPublish', async () => {
  renderWorkflow()
  server.use(
    http.post('/api/v1/workflows/validate', () => HttpResponse.json({ problems: [] })),
    http.put('/api/v1/workflows/42/draft', () => HttpResponse.json({ draftUpdatedAt: nextDraftTime, problems: [{ ...workflowProblem, severity: 'ERROR' }] })),
  )
  await workflowYamlBox()
  await waitFor(() => expect(screen.getByRole('button', { name: BLOCKED_PUBLISH })).toHaveAttribute('aria-disabled', 'true'))
  mockFocusVisible(true)
  // 초안 저장 뒤 서버 초안의 ERROR 진단이 게시를 막으면 사유를 읽을 수 있는 게시 감싸개로 간다(WP-3150)
  await typeWorkflowYaml('name: 변경 있음')
  const save = await screen.findByRole('button', { name: '초안 저장' })
  act(() => save.focus())
  fireEvent.click(save)
  await waitFor(() => expect(screen.queryByRole('button', { name: '초안 저장' })).not.toBeInTheDocument())
  // 감싸개는 안의 단추 대신 막힌 버튼(aria-disabled) 하나로 노출되고, 초점도 그 감싸개가 받는다
  const publish = await screen.findByRole('button', { name: ERROR_PUBLISH })
  expect(publish).toHaveAttribute('aria-disabled', 'true')
  await waitFor(() => expect(publish).toHaveFocus())
})

it('workflowTab_editClearedWithoutDraftAction_doesNotStealFocus', async () => {
  renderWorkflow()
  server.use(http.post('/api/v1/workflows/validate', () => HttpResponse.json({ problems: [] })))
  await workflowYamlBox()
  await waitFor(() => expect(screen.getByRole('button', { name: BLOCKED_PUBLISH })).toHaveAttribute('aria-disabled', 'true'))
  mockFocusVisible(true)
  await typeWorkflowYaml('name: 변경 있음')
  await screen.findByRole('button', { name: '되돌리기' })
  // 되돌리기·초안 저장을 누르지 않고 편집이 사라지면(다른 경로) 복원이 돌지 않는다
  await typeWorkflowYaml(workflowDetail.draftYaml)
  await waitFor(() => expect(screen.queryByRole('button', { name: '되돌리기' })).not.toBeInTheDocument())
  expect(document.body).toHaveFocus()
})

it('workflowTab_publishBlockedNoChanges_keyboardFocus_describedByReasonTooltip', async () => {
  renderWorkflow()
  server.use(http.post('/api/v1/workflows/validate', () => HttpResponse.json({ problems: [] })))
  await workflowYamlBox()
  const publish = await screen.findByRole('button', { name: BLOCKED_PUBLISH })
  act(() => publish.focus())
  const tooltip = await screen.findByRole('tooltip')
  // Radix 툴팁이 열리며 트리거에 aria-describedby 를 붙여 사유 문장을 가리킨다
  const describedBy = publish.getAttribute('aria-describedby')
  expect(describedBy).toBeTruthy()
  expect(document.getElementById(describedBy as string)).toHaveTextContent('바꾼 내용이 없어 게시할 것이 없습니다.')
  expect(tooltip).toHaveTextContent('바꾼 내용이 없어 게시할 것이 없습니다.')
})

it('workflowTab_publishBlockedByErrors_keyboardFocus_describedByReasonTooltip', async () => {
  renderWorkflow()
  server.use(
    http.post('/api/v1/workflows/validate', () => HttpResponse.json({ problems: [] })),
    http.put('/api/v1/workflows/42/draft', () => HttpResponse.json({ draftUpdatedAt: nextDraftTime, problems: [{ ...workflowProblem, severity: 'ERROR' }] })),
  )
  await workflowYamlBox()
  await typeWorkflowYaml('name: 변경 있음')
  await userEvent.click(screen.getByRole('button', { name: '초안 저장' }))
  // 사유 있는 감싸개: 「게시 — 검사 오류 …」 이름의 막힌 버튼
  const publish = await screen.findByRole('button', { name: /게시 — 검사 오류 \d+건이 있어 게시할 수 없습니다/ })
  expect(publish).toHaveAttribute('aria-disabled', 'true')
  act(() => publish.focus())
  const tooltip = await screen.findByRole('tooltip')
  expect(tooltip).toHaveTextContent('오류를 먼저 고쳐 주세요')
})

it('workflowTab_publishBlockedByTwoErrors_countsMatchesBadge', async () => {
  // ERROR 2건이면 사유 문구의 건수도 2건이어야 한다 — 배지「오류 2」와 어긋나면 틀린 사유를 읽힌다(WP-3150)
  renderWorkflow()
  server.use(
    http.post('/api/v1/workflows/validate', () => HttpResponse.json({ problems: [] })),
    http.put('/api/v1/workflows/42/draft', () => HttpResponse.json({
      draftUpdatedAt: nextDraftTime,
      problems: [{ ...workflowProblem, severity: 'ERROR' }, { ...workflowProblem, message: 'YAML 오류 2', severity: 'ERROR' }],
    })),
  )
  await workflowYamlBox()
  await typeWorkflowYaml('name: 변경 있음')
  await userEvent.click(screen.getByRole('button', { name: '초안 저장' }))
  const publish = await screen.findByRole('button', { name: '게시 — 검사 오류 2건이 있어 게시할 수 없습니다 — 오류를 먼저 고쳐 주세요.' })
  expect(publish).toHaveAttribute('aria-disabled', 'true')
})

it('workflowTab_publishBlockedByValidateFailure_exposesReasonName', async () => {
  // validate 요청이 500 → 검사 실패로 게시가 막히고 사유 이름이 드러난다(WP-3150)
  // 검증은 편집이 있을 때만(debounce) 걸리므로 타이핑을 한 번 해야 실패가 난다 — VALIDATION_DELAY(350ms) 여유를 명시해 부하 시 흔들림을 막는다
  renderWorkflow()
  server.use(http.post('/api/v1/workflows/validate', () => new HttpResponse(null, { status: 500 })))
  await workflowYamlBox()
  await typeWorkflowYaml('name: 변경 있음')
  const publish = await screen.findByRole('button', { name: /게시 — 검사에 실패해 게시할 수 없습니다/ }, { timeout: 3000 })
  // 이름만 읽히고 비활성 표시가 없으면 누를 수 있는 단추로 오인한다
  expect(publish).toHaveAttribute('aria-disabled', 'true')
})

it('workflowTab_changeStatus_threeStatesAreExclusive', async () => {
  const hold = gate()
  renderWorkflow()
  server.use(http.get('/api/v1/workflows/42/versions/2', async () => {
    await hold.promise
    return new HttpResponse(null, { status: 500 })
  }))
  const region = await screen.findByTestId('workflow-change-live')
  // 확인 중 — 그 글자만
  expect(await within(region).findByText('변경 확인 중')).toBeVisible()
  expect(within(region).queryByText(/^게시 안 한 변경 \d+$/)).not.toBeInTheDocument()
  expect(within(region).queryByText('변경 수 불러오기 실패')).not.toBeInTheDocument()
  // 실패 — 그 글자만(배지·확인 중이 함께 남지 않는다)
  hold.release()
  expect(await within(region).findByText('변경 수 불러오기 실패')).toBeVisible()
  expect(within(region).queryByText(/^게시 안 한 변경 \d+$/)).not.toBeInTheDocument()
  expect(within(region).queryByText('변경 확인 중')).not.toBeInTheDocument()
})

it('publish_noChanges_ariaDisabledDoesNotOpenConfirm', async () => {
  renderWorkflow()
  server.use(http.post('/api/v1/workflows/validate', () => HttpResponse.json({ problems: [] })))
  await workflowYamlBox()
  const publish = await screen.findByRole('button', { name: BLOCKED_PUBLISH })
  expect(publish).toHaveAttribute('aria-disabled', 'true')
  fireEvent.click(publish)
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

it('publish_enabledForFirstPublish_whenNoActiveVersion', async () => {
  renderWorkflow({ multiple: true, search: '?workflow=43&view=yaml' })
  server.use(http.post('/api/v1/workflows/validate', () => HttpResponse.json({ problems: [] })))
  await workflowYamlBox()
  await waitFor(() => expect(screen.getByRole('button', { name: '게시' })).toBeEnabled())
  expect(screen.getByRole('button', { name: '게시' })).not.toHaveAttribute('title')
})

it('publish_notBlockedWhenPublishedSourceFails', async () => {
  renderWorkflow()
  server.use(
    http.get('/api/v1/workflows/42/versions/2', () => new HttpResponse(null, { status: 500 })),
    http.post('/api/v1/workflows/validate', () => HttpResponse.json({ problems: [] })),
  )
  expect(await screen.findByText('변경 수 불러오기 실패')).toBeVisible()
  await waitFor(() => expect(screen.getByRole('button', { name: '게시' })).toBeEnabled())
})

it('tab_viewParamOpensRunsPanel', async () => {
  server.use(
    http.get('/api/v1/workflows/42/runs', () => HttpResponse.json({ items: [], nextCursor: null })),
  )
  renderWorkflow({ search: '?view=runs' })
  expect(await screen.findByRole('tab', { name: /^실행/, selected: true })).toBeVisible()
  // WP-3114: 실행 수가 0이면(기본 counts 도 전부 0) 글자 탭이 「진행 중」이어도 「아직 실행이 없습니다」 — 필터 결과 0건과 갈라 둔다.
  expect(await screen.findByText('아직 실행이 없습니다')).toBeVisible()
  // 문구는 글자 탭으로 대체(WP-2157) — 목록 머리에 탭이 보인다.
  expect(await screen.findByRole('button', { name: /^진행 중/ })).toBeVisible()
})

// 이슈 카드의 「자세히 ›」가 싣는 ?workflow= 로 그 정의의 목록이 열린다(없으면 첫 정의), 정의를 바꾸면 run 이 지워진다.
it('tab_workflowParamOpensThatDefinition_changeClearsRun', async () => {
  server.use(
    http.get('/api/v1/workflows/:id/runs', () => HttpResponse.json({ items: [], nextCursor: null })),
    http.get('/api/v1/workflow-runs/7', () => HttpResponse.json({ code: 'NOT_FOUND', message: 'x' }, { status: 404 })),
  )
  renderWorkflow({ multiple: true, search: '?view=runs&workflow=43&run=7' })
  const select = await screen.findByRole('combobox', { name: '워크플로우 선택' })
  await waitFor(() => expect(select).toHaveValue('43'))
  expect(await screen.findByText('실행을 찾을 수 없습니다')).toBeVisible()
  // 정의 상세가 도착하면 머리가 SelectedWorkflow 안에서 다시 그려지므로 선택 상자를 다시 찾는다.
  await userEvent.selectOptions(screen.getByRole('combobox', { name: '워크플로우 선택' }), '42')
  await waitFor(() => expect(screen.getByRole('combobox', { name: '워크플로우 선택' })).toHaveValue('42'))
  // 정의를 바꾸면 하위 보기(view)도 지워져 편집기가 열린다 — 실행 탭이 남지 않는다.
  expect(await screen.findByRole('tab', { name: /^실행/, selected: false })).toBeVisible()
  expect(screen.queryByText('실행을 고르면 여기에 상세가 보입니다.')).not.toBeInTheDocument()
  expect(screen.queryByText('실행을 찾을 수 없습니다')).not.toBeInTheDocument()
})

it('tab_unknownWorkflowParam_fallsBackToFirst', async () => {
  server.use(
    http.get('/api/v1/workflows/42/runs', () => HttpResponse.json({ items: [], nextCursor: null })),
  )
  renderWorkflow({ multiple: true, search: '?view=runs&workflow=999' })
  expect(await screen.findByRole('combobox', { name: '워크플로우 선택' })).toHaveValue('42')
})

it('tab_runsPanel_versionsFailure_offersRetry', async () => {
  renderWorkflow({ search: '?view=runs' })
  // renderWorkflow 가 깐 핸들러보다 뒤에 둬야 이긴다.
  server.use(
    http.get('/api/v1/workflows/42/versions', () => new HttpResponse(null, { status: 500 })),
    http.get('/api/v1/workflows/42/runs', () => HttpResponse.json({ items: [], nextCursor: null })),
  )
  expect(await screen.findByText(/실행 수를 불러오지 못했습니다/)).toBeVisible()
  expect(screen.getByRole('button', { name: '다시 불러오기' })).toBeVisible()
})

// 실행 상세에서 조치(실행 취소)를 마치면 버전 요약(activeRuns)을 다시 읽어 「진행 중인 실행 N개」가 바뀐다.
it('tab_runsPanel_recover_refreshesActiveRunCount', async () => {
  let versionsCalls = 0
  const run = {
    runId: 7, workflowId: 42, versionNo: 2, issueId: 70, issueNumber: 70, issueKey: 'WP-70', title: '로그인 개선', status: 'SUSPENDED', revision: 3, currentNode: 'b',
    startedBy: null, startedAt: '2026-11-20T00:00:00Z', endedAt: null, context: {},
  }
  renderWorkflow({ search: '?view=runs&run=7' })
  // renderWorkflow 가 깐 핸들러보다 뒤에 둬야 이긴다.
  server.use(
    http.get('/api/v1/workflows/42/versions', () => {
      versionsCalls += 1
      return HttpResponse.json([{ versionNo: 2, createdAt: draftTime, createdBy: null, activeRuns: versionsCalls === 1 ? 3 : 2 }])
    }),
    http.get('/api/v1/workflows/42/runs', () => HttpResponse.json({ items: [], nextCursor: null })),
    http.get('/api/v1/workflow-runs/7', () => HttpResponse.json({ run, nodeRuns: [], events: [], model: mkModel() })),
    http.get('/api/v1/issues/70/workflow', () => HttpResponse.json({ runId: 7, status: 'SUSPENDED', revision: 3, workflowId: 42, versionNo: 2, currentNode: null, outcomes: [], path: [], remainingNodeKeys: [], context: {} })),
    http.post('/api/v1/issues/70/workflow/recover', () => HttpResponse.json({ runId: 7, status: 'CANCELLED', revision: 4, workflowId: 42, versionNo: 2, currentNode: null, outcomes: [], path: [], remainingNodeKeys: [], context: {} })),
  )
  await waitFor(() => expect(versionsCalls).toBe(1))
  await userEvent.click(await screen.findByRole('button', { name: '조치 고르기' }))
  await userEvent.click(screen.getByRole('radio', { name: '실행 취소' }))
  await userEvent.click(screen.getByRole('button', { name: '확인' }))
  // 문구는 탭 숫자로 바뀌었다(WP-2157) — 조치 뒤 버전 요약을 다시 읽는지(alert·게시 확인 수의 출처)만 본다.
  await waitFor(() => expect(versionsCalls).toBeGreaterThan(1))
})

it('workflowTab_managerGraphEditsDraft', async () => {
  renderWorkflow({ search: '?workflow=42' })
  let saved: { yaml?: string } = {}
  server.use(
    http.post('/api/v1/workflows/validate', () => HttpResponse.json({ problems: [] })),
    http.put('/api/v1/workflows/42/draft', async ({ request }) => {
      saved = (await request.json()) as { yaml?: string }
      return HttpResponse.json({ draftUpdatedAt: nextDraftTime, problems: [] })
    }),
  )
  await userEvent.click(await screen.findByRole('button', { name: '+ 노드' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: 'AI 작업' }))
  const save = screen.getByRole('button', { name: '초안 저장' })
  await waitFor(() => expect(save).toBeEnabled())
  fireEvent.click(save)
  await waitFor(() => expect(saved.yaml).toContain('task_1:'))
})

/** 문서의 제목 순서에서 앞 제목보다 두 단계 이상 깊어진 [앞, 뒤] 쌍 — 비어 있어야 제목 단계 건너뜀이 없다(WP-2054, WCAG 1.3.1) */
function headingSkips() {
  const levels = screen.getAllByRole('heading').map((h) => Number(h.tagName[1]))
  return levels.flatMap((l, i) => (i > 0 && l > levels[i - 1] + 1 ? [[levels[i - 1], l]] : []))
}

it('tab_graphNodeDrawer_noHeadingLevelSkip', async () => {
  renderWorkflow({ search: '?workflow=42' })
  server.use(http.post('/api/v1/workflows/validate', () => HttpResponse.json({ problems: [] })))
  // 노드를 더하면 그 노드가 선택되어 노드 서랍이 열린다 — 서랍 제목(h3)·절 제목(h4)이 h2 아래에서 단계를 건너뛰지 않아야 한다(WP-2054, WP-2091)
  await userEvent.click(await screen.findByRole('button', { name: '+ 노드' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: 'AI 작업' }))
  const drawer = await screen.findByRole('complementary', { name: '노드 설정' })
  expect(headingSkips()).toEqual([])
  expect(within(drawer).getByRole('heading', { level: 3, name: '새 AI 작업' })).toBeInTheDocument()
  expect(within(drawer).getAllByRole('heading', { level: 4 }).length).toBeGreaterThan(0)
})

it('workflowTab_viewerSeesReadOnlyGraph', async () => {
  renderWorkflow({ manager: false, search: '?workflow=42' })
  // 비관리자 그래프 탭은 게시본 원문을 읽기 전용 캔버스로 — 편집 도구는 없고 보기 도구(질문 경로)만 있다(WP-2237)
  const canvas = await screen.findByTestId('workflow-canvas')
  expect(within(canvas).getByRole('button', { name: '질문 경로' })).toBeVisible()
  expect(canvas.closest('.min-h-\\[24rem\\]')).not.toBeNull()
  await waitFor(() => expect(canvas.querySelector('.react-flow__node[data-id="review"]')).not.toBeNull())
  expect(screen.queryByRole('button', { name: '+ 노드' })).not.toBeInTheDocument()
})

it('publish_disabledWhileCheckingChangeCount_withoutReason', async () => {
  renderWorkflow()
  // 게시본 원문 요청이 끝나지 않는 동안에는 변경 수를 모르므로 게시를 막되 사유 글자는 띄우지 않는다.
  // 응답은 이 테스트가 끝날 때 푼다 — 끝나지 않는 Promise 로 두면 핸들러가 테스트 뒤까지 열려 남는다
  const hold = gate()
  onTestFinished(() => hold.release())
  server.use(
    http.get('/api/v1/workflows/42/versions/2', async () => {
      await hold.promise
      return HttpResponse.json({})
    }),
    http.post('/api/v1/workflows/validate', () => HttpResponse.json({ problems: [] })),
  )
  await workflowYamlBox()
  expect(await screen.findByText('변경 확인 중')).toBeVisible()
  const publish = screen.getByRole('button', { name: '게시' })
  expect(publish).toBeDisabled()
  expect(publish).not.toHaveAttribute('aria-describedby')
  expect(screen.queryByText('바꾼 내용이 없어 게시할 것이 없습니다.')).not.toBeInTheDocument()
})

it('publish_noReasonForFirstPublish_withEmptyDraft', async () => {
  renderWorkflow({ multiple: true, search: '?workflow=43&view=yaml' })
  server.use(http.post('/api/v1/workflows/validate', () => HttpResponse.json({ problems: [] })))
  await workflowYamlBox()
  await typeWorkflowYaml('')
  await waitFor(() => expect(readWorkflowYaml()).toBe(''))
  // 첫 게시는 비교할 게시본이 없어 빈 초안이어도 「변경 없음」 안내를 띄우지 않는다(검증 때문에 꺼질 수는 있다).
  expect(screen.queryByText('바꾼 내용이 없어 게시할 것이 없습니다.')).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: '게시' })).not.toHaveAttribute('aria-describedby')
})

it('tab_panelsStartWithH2_noHeadingLevelSkip', async () => {
  renderWorkflow()
  server.use(
    http.get('/api/v1/workflows/42/runs', () => HttpResponse.json({ items: [], nextCursor: null })),
  )
  // 탭 패널 제목 — 페이지 h1 다음 h3 로 건너뛰지 않게 패널마다 h2 가 먼저 온다(WP-2054)
  await screen.findByRole('tab', { name: '그래프' })
  for (const name of ['그래프', 'YAML', '실행', '게시 이력']) {
    await userEvent.click(screen.getByRole('tab', { name: new RegExp('^' + name) }))
    const first = within(screen.getByRole('tabpanel')).getAllByRole('heading')[0]
    expect(first.tagName).toBe('H2')
    expect(first).toHaveTextContent(name)
    expect(headingSkips()).toEqual([])
  }
  await userEvent.click(screen.getByRole('tab', { name: 'YAML' }))
  expect(await screen.findByRole('heading', { level: 3, name: '문제' })).toBeInTheDocument()
  expect(headingSkips()).toEqual([])
})

// WP-2565 — 네 보기 패널은 늘 마운트하고(Radix Presence 의 강제 스타일 계산 회피) 고른 보기만 내용을 그린다. 숨은 패널은 hidden 이라 접근성 트리에서 빠진다.
function expectOnlyViewPanelActive(activeLabel: string) {
  const panels = [...document.querySelectorAll<HTMLElement>('[role="tabpanel"]')]
  expect(panels).toHaveLength(4)
  const shown = panels.filter((panel) => !panel.hidden)
  expect(shown).toHaveLength(1)
  expect(shown[0]).toHaveAttribute('data-state', 'active')
  expect(shown[0]).toHaveTextContent(activeLabel)
  for (const panel of panels.filter((item) => item.hidden)) expect(panel.childElementCount).toBe(0)
  expect(screen.getAllByRole('tabpanel')).toHaveLength(1)
}

it('workflowTab_viewPanels_onlySelectedHasContent_othersHiddenAndEmpty', async () => {
  // Radix Presence 는 패널 노드를 받을 때 getComputedStyle(패널) 을 잡아 두고 보임이 바뀔 때마다 .animationName 을 읽어 문서 전체 스타일을 강제 계산한다.
  // 렌더 전에 getComputedStyle 을 감싸 패널의 animationName 읽기를 센다 — 늘 마운트하면 보기를 바꿔도 읽지 않는다.
  let animationNameReads = 0
  const realGetComputedStyle = window.getComputedStyle.bind(window)
  const styleSpy = vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) => {
    const style = realGetComputedStyle(element, pseudo)
    if (element.getAttribute('role') !== 'tabpanel') return style
    return new Proxy(style, {
      get(target, prop) {
        if (prop === 'animationName') animationNameReads += 1
        const value = Reflect.get(target, prop)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
  })
  onTestFinished(() => styleSpy.mockRestore())

  renderWorkflow({ search: '?workflow=42&view=graph' })
  expect(await screen.findByRole('button', { name: '+ 노드' })).toBeVisible()
  expectOnlyViewPanelActive('그래프')
  expect(screen.queryByRole('textbox', { name: '워크플로우 YAML' })).not.toBeInTheDocument()

  animationNameReads = 0
  await userEvent.click(screen.getByRole('tab', { name: 'YAML' }))
  expect(await screen.findByRole('textbox', { name: '워크플로우 YAML' })).toBeVisible()
  expect(animationNameReads).toBe(0)
  expectOnlyViewPanelActive('YAML')
  expect(screen.queryByRole('button', { name: '+ 노드' })).not.toBeInTheDocument()
})

it('workflowTab_graphDrawer_survivesViewSwitch', async () => {
  renderWorkflow({ search: '?workflow=42' })
  server.use(http.post('/api/v1/workflows/validate', () => HttpResponse.json({ problems: [] })))
  await userEvent.click(await screen.findByRole('button', { name: '+ 노드' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: 'AI 작업' }))
  const drawer = await screen.findByRole('complementary', { name: '노드 설정' })
  const title = within(drawer).getByRole('heading', { level: 3 }).textContent ?? ''

  await userEvent.click(screen.getByRole('tab', { name: 'YAML' }))
  await screen.findByRole('textbox', { name: '워크플로우 YAML' })
  await userEvent.click(screen.getByRole('tab', { name: '그래프' }))
  const back = await screen.findByRole('complementary', { name: '노드 설정' })
  expect(within(back).getByRole('heading', { level: 3, name: title })).toBeInTheDocument()
})

it('view_defaultsToGraph_andSwitchWritesUrl', async () => {
  const { search } = renderWorkflow({ search: '?workflow=42' })
  expect(await screen.findByRole('tab', { name: '그래프', selected: true })).toBeVisible()
  server.use(
    http.get('/api/v1/workflows/42/runs', () => HttpResponse.json({ items: [], nextCursor: null })),
  )
  await userEvent.click(screen.getByRole('tab', { name: 'YAML' }))
  expect(search()).toContain('view=yaml')
  expect(await workflowYamlBox()).toBeVisible()
  await userEvent.click(screen.getByRole('tab', { name: '게시 이력' }))
  expect(search()).toContain('view=versions')
  await userEvent.click(screen.getByRole('tab', { name: /^실행/ }))
  expect(search()).toContain('view=runs')
})

it('legacyEditorView_opensGraph', async () => {
  renderWorkflow({ search: '?view=editor' })
  expect(await screen.findByRole('tab', { name: '그래프', selected: true })).toBeVisible()
})

it('header_tabsAreOneLevel', async () => {
  renderWorkflow()
  const list = await screen.findByRole('tablist', { name: '워크플로우 보기' })
  const tabs = within(list).getAllByRole('tab')
  expect(tabs).toHaveLength(4)
  expect(tabs.map((tab) => tab.textContent?.replace(/ \d+$/, ''))).toEqual(['그래프', 'YAML', '실행', '게시 이력'])
  expect(screen.queryByRole('group', { name: '워크플로우 표시 방식' })).not.toBeInTheDocument()
  expect(screen.queryByRole('tab', { name: '편집' })).not.toBeInTheDocument()
})

/** 정의 43·44 의 상세 응답을 붙잡는다 — release 를 부를 때까지 임시 머리(「불러오는 중」)에 머문다(WP-3568 리뷰 후속). */
function holdOtherDetails() {
  const hold = gate()
  server.use(
    ...[43, 44].flatMap((id) => [
      http.get('/api/v1/workflows/' + id, async () => {
        await hold.promise
        return HttpResponse.json({ ...workflowDetail, id, name: '정의 ' + id, activeVersion: null })
      }),
      http.get('/api/v1/workflows/' + id + '/versions', () => HttpResponse.json([])),
    ]),
  )
  return hold
}
const threeSummaries = [42, 43, 44].map((id) => ({ id, name: '정의 ' + id, enabled: false, activeVersionNo: id === 42 ? 2 : null, draftChanged: false }))

const picker = () => screen.getByRole('combobox', { name: '워크플로우 선택' })

/** 42 를 띄운 뒤 선택 상자에서 43 을 골라 임시 머리(「불러오는 중」)에서 멈춘다. */
async function pickWhileDetailHeld() {
  renderWorkflow({ multiple: true })
  const hold = holdOtherDetails()
  await screen.findByRole('tab', { name: 'YAML' })
  act(() => picker().focus())
  await userEvent.selectOptions(picker(), '43')
  await screen.findByText('워크플로우를 불러오는 중…')
  return hold
}

it('pickWorkflow_whileDetailLoads_keepsFocusOnPicker', async () => {
  const hold = await pickWhileDetailHeld()
  // 불러오는 동안에도 초점이 본문으로 빠지지 않는다 — Tab 이 화면 처음부터 시작하지 않게
  expect(picker()).toHaveFocus()
  hold.release()
  await screen.findByRole('tab', { name: 'YAML' })
  expect(picker()).toHaveValue('43')
  expect(picker()).toHaveFocus()
})

it('detailLoaded_whileFocusOnCreate_keepsFocusOnCreate', async () => {
  const hold = await pickWhileDetailHeld()
  // 불러오는 사이 Tab 으로 옆의 「＋」에 가 있으면, 머리가 갈려도 새 「＋」에 남는다
  await userEvent.tab()
  expect(screen.getByRole('button', { name: '워크플로우 만들기' })).toHaveFocus()
  hold.release()
  await screen.findByRole('tab', { name: 'YAML' })
  expect(screen.getByRole('button', { name: '워크플로우 만들기' })).toHaveFocus()
})

// 상세를 기다리는 사이 초점을 다른 곳으로 옮겼으면, 다 불러와도 선택 상자가 빼앗지 않는다
it.each([
  { how: '한 번 고른 뒤', ids: ['43'], removed: false },
  { how: '불러오는 중에 또 고른 뒤', ids: ['43', '44'], removed: false },
  { how: '보던 워크플로우를 다른 사람이 지워 다음 것으로 넘어간 뒤', ids: [], removed: true },
])('detailLoaded_afterUserMovedFocus_doesNotStealFocus — $how', async ({ ids, removed }) => {
  const { setSummaries, refreshSummaries } = renderWorkflow({
    handlers: removed ? [] : [http.get('/api/v1/projects/7/workflows', () => HttpResponse.json(threeSummaries))],
  })
  const hold = holdOtherDetails()
  await screen.findByRole('tab', { name: 'YAML' })
  act(() => picker().focus())
  for (const id of ids) await userEvent.selectOptions(picker(), id)
  if (removed) {
    setSummaries(threeSummaries.slice(1))
    await act(refreshSummaries)
  }
  await screen.findByText('워크플로우를 불러오는 중…')
  const elsewhere = screen.getByRole('link', { name: '워크플로우' })
  act(() => elsewhere.focus())
  hold.release()
  await screen.findByRole('tab', { name: 'YAML' })
  expect(elsewhere).toHaveFocus()
})

it('problemsBadge_hiddenAtZero_showsCounts', async () => {
  // 검사 결과가 없으면 배지가 없다
  renderWorkflow({ search: '?workflow=42' })
  expect(await screen.findByRole('tab', { name: '그래프' })).toBeVisible()
  expect(screen.queryByRole('button', { name: /검사 결과/ })).not.toBeInTheDocument()
})

it('problemsBadge_showsCounts_andOpensYamlDiagnostics', async () => {
  renderWorkflow({ search: '?workflow=42' })
  server.use(http.get('/api/v1/workflows/42', () => HttpResponse.json({
    ...workflowDetail,
    draftProblems: [{ ...workflowProblem, nodeKey: null }, { ...workflowProblem, severity: 'WARNING', code: 'W', message: '주의' }],
  })))
  await userEvent.click(await screen.findByRole('button', { name: '검사 결과 오류 1 · 경고 1' }))
  // 그래프 보기라 서랍의 문제 줄이 열린다 — 노드가 없는 줄은 YAML 보기로 넘긴다
  await userEvent.click(await screen.findByRole('button', { name: /노드를 확인하세요\./ }))
  const yaml = await workflowYamlBox()
  await waitFor(() => expect(yaml).toHaveFocus())
})

// WP-2091·2180 — 그래프 보기의 검사 배지는 팝오버 대신 워크플로우 서랍(문제 절)을 연다
it('tab_graphBadge_opensOverviewProblems', async () => {
  renderWorkflow({ search: '?view=graph' })
  server.use(http.get('/api/v1/workflows/42', () => HttpResponse.json({ ...workflowDetail, draftProblems: [workflowProblem] })))
  await userEvent.click(await screen.findByRole('button', { name: '검사 결과 오류 1' }))
  const drawer = await screen.findByRole('complementary', { name: '워크플로우 개요' })
  expect(within(drawer).getByRole('heading', { name: '문제' })).toBeInTheDocument()
  expect(within(drawer).queryByRole('tab')).not.toBeInTheDocument()
  expect(within(drawer).getByRole('button', { name: /노드를 확인하세요\./ })).toBeInTheDocument()
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  // 행을 누르면 그 노드의 서랍으로 바뀐다
  fireEvent.click(within(drawer).getByRole('button', { name: /노드를 확인하세요\./ }))
  expect(await screen.findByRole('complementary', { name: '노드 설정' })).toBeInTheDocument()
})

/** 그래프 보기에서 빈 캔버스를 눌러 워크플로우 서랍을 연다 */
async function openWorkflowDrawer() {
  const pane = await waitFor(() => {
    const el = document.querySelector('.react-flow__pane')
    if (!el) throw new Error('캔버스 대기')
    return el as HTMLElement
  })
  fireEvent.click(pane)
  return screen.findByRole('complementary', { name: '워크플로우 개요' })
}

/** 진행 중 실행이 없다고 답하는 게시 버전 목록 — 거절 창 대신 확인 창이 뜨게 한다(WP-3326) */
function noActiveRuns() {
  return http.get('/api/v1/workflows/42/versions', () => HttpResponse.json([{ versionNo: 2, createdAt: draftTime, createdBy: null, activeRuns: 0 }]))
}

/** 서랍 ⋯ → 「워크플로우 삭제」 → 확인 창 */
async function openDeleteConfirm(drawer: HTMLElement) {
  await userEvent.click(within(drawer).getByRole('button', { name: '워크플로우 메뉴' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: '워크플로우 삭제' }))
  return screen.findByRole('alertdialog')
}

// WP-2180 — 서랍 머리에서 이름을 바꾸면 PATCH { name } 만 나가고 초안·변경 수는 그대로, 선택기 이름이 갱신된다
it('drawerRename_patchesNameOnly_keepsDraftAndSelector', async () => {
  const { setSummaries } = renderWorkflow({ search: '?view=graph' })
  let patched: unknown = null
  let draftPuts = 0
  let currentName = '작업 정리'
  // 게시본(originalYaml)과 다른 초안 — 게시 안 한 변경 수가 0 이 아니어야 이름 바꾸기가 그 수를 건드리지 않는지 볼 수 있다
  const changedDraft = `${originalYaml}\n  check: {}`
  server.use(
    http.patch('/api/v1/workflows/42', async ({ request }) => {
      patched = await request.json()
      currentName = (patched as { name: string }).name
      setSummaries([{ id: 42, name: currentName, enabled: false, activeVersionNo: 2, draftChanged: false }])
      return HttpResponse.json({ ...workflowDetail, name: currentName, draftYaml: changedDraft })
    }),
    http.get('/api/v1/workflows/42', () => HttpResponse.json({ ...workflowDetail, name: currentName, draftYaml: changedDraft })),
    http.put('/api/v1/workflows/42/draft', () => { draftPuts += 1; return HttpResponse.json({ draftUpdatedAt: nextDraftTime, problems: [] }) }),
  )
  const drawer = await openWorkflowDrawer()
  expect(within(drawer).getByRole('heading', { level: 3, name: '작업 정리' })).toBeInTheDocument()
  const publishBefore = screen.queryByRole('button', { name: BLOCKED_PUBLISH }) !== null
  const changeLive = screen.getByTestId('workflow-change-live')
  await waitFor(() => expect(changeLive).toHaveTextContent(/게시 안 한 변경 [1-9]/))
  const changesBefore = changeLive.textContent
  await userEvent.click(within(drawer).getByRole('button', { name: '이름 바꾸기' }))
  const input = within(drawer).getByRole('textbox', { name: '워크플로우 이름' })
  await userEvent.clear(input)
  await userEvent.type(input, '새 이름')
  await userEvent.click(within(drawer).getByRole('button', { name: '저장' }))
  await waitFor(() => expect(patched).toEqual({ name: '새 이름' }))
  expect(await within(drawer).findByRole('heading', { level: 3, name: '새 이름' })).toBeInTheDocument()
  expect(await screen.findByRole('option', { name: '새 이름' })).toBeInTheDocument()
  expect(draftPuts).toBe(0)
  expect(screen.queryByRole('button', { name: BLOCKED_PUBLISH }) !== null).toBe(publishBefore)
  // 이름은 초안이 아니므로 게시 안 한 변경 수는 그대로다
  expect(screen.getByTestId('workflow-change-live').textContent).toBe(changesBefore)
})

// WP-2180 — 겹치는 이름 등 서버 거절은 서버 문구를 입력 아래에 보이고 편집 상태를 유지한다
it('drawerRename_serverRejects_showsMessageAndKeepsEditing', async () => {
  renderWorkflow({ search: '?view=graph' })
  server.use(http.patch('/api/v1/workflows/42', () => HttpResponse.json({ message: '이미 있는 이름입니다' }, { status: 409 })))
  const drawer = await openWorkflowDrawer()
  await userEvent.click(within(drawer).getByRole('button', { name: '이름 바꾸기' }))
  const input = within(drawer).getByRole('textbox', { name: '워크플로우 이름' })
  await userEvent.clear(input)
  await userEvent.type(input, '겹침')
  await userEvent.click(within(drawer).getByRole('button', { name: '저장' }))
  expect(await within(drawer).findByRole('alert')).toHaveTextContent('이미 있는 이름입니다')
  expect(within(drawer).getByRole('textbox', { name: '워크플로우 이름' })).toBeInTheDocument()
})

// WP-2180 — 삭제: 확인 창에 이름 → 「삭제」 → DELETE, 목록의 다른 워크플로우로 넘어가고 서랍이 닫힌다
it('drawerDelete_confirm_deletesAndSelectsOther', async () => {
  const { setSummaries } = renderWorkflow({ multiple: true, search: '?workflow=42&view=graph', handlers: [noActiveRuns()] })
  let deleted = 0
  server.use(http.delete('/api/v1/workflows/42', () => {
    deleted += 1
    setSummaries([{ id: 43, name: '다른 워크플로우', enabled: false, activeVersionNo: null, draftChanged: false }])
    return new HttpResponse(null, { status: 204 })
  }))
  const drawer = await openWorkflowDrawer()
  const dialog = await openDeleteConfirm(drawer)
  expect(within(dialog).getByText(/작업 정리/)).toBeInTheDocument()
  await userEvent.click(within(dialog).getByRole('button', { name: '삭제' }))
  await waitFor(() => expect(deleted).toBe(1))
  await waitFor(() => expect(screen.getByRole('combobox', { name: '워크플로우 선택' })).toHaveValue('43'))
  expect(screen.queryByRole('complementary', { name: '워크플로우 개요' })).not.toBeInTheDocument()
  // WP-2593 — 다른 워크플로우가 남으면 새로 고른 워크플로우의 선택 상자로 초점이 간다(body 로 떨어지지 않게)
  await waitFor(() => expect(screen.getByRole('combobox', { name: '워크플로우 선택' })).toHaveFocus())
})

// WP-2593 리뷰 — 지운 뒤 남은 워크플로우의 상세가 실패해도 초점은 오류 머리의 선택 상자로 간다(body 로 떨어지지 않음)
it('drawerDelete_nextDetailFails_focusesPickerInErrorHeader', async () => {
  const { setSummaries } = renderWorkflow({ multiple: true, search: '?workflow=42&view=graph', handlers: [noActiveRuns()] })
  server.use(
    http.delete('/api/v1/workflows/42', () => {
      setSummaries([{ id: 43, name: '다른 워크플로우', enabled: false, activeVersionNo: null, draftChanged: false }])
      return new HttpResponse(null, { status: 204 })
    }),
    http.get('/api/v1/workflows/43', () => HttpResponse.json({ message: '서버 오류' }, { status: 500 })),
  )
  const drawer = await openWorkflowDrawer()
  const dialog = await openDeleteConfirm(drawer)
  await userEvent.click(within(dialog).getByRole('button', { name: '삭제' }))
  expect(await screen.findByText(/워크플로우를 불러오지 못했습니다/)).toBeInTheDocument()
  await waitFor(() => expect(screen.getByRole('combobox', { name: '워크플로우 선택' })).toHaveFocus())
})

// WP-2180 — 하나뿐인 워크플로우를 지우면 기존 빈 화면
it('drawerDelete_lastWorkflow_showsEmptyState', async () => {
  const { setSummaries } = renderWorkflow({ search: '?workflow=42&view=graph', handlers: [noActiveRuns()] })
  server.use(http.delete('/api/v1/workflows/42', () => {
    setSummaries([])
    return new HttpResponse(null, { status: 204 })
  }))
  const drawer = await openWorkflowDrawer()
  const dialog = await openDeleteConfirm(drawer)
  await userEvent.click(within(dialog).getByRole('button', { name: '삭제' }))
  expect(await screen.findByText('아직 등록된 워크플로우가 없습니다')).toBeInTheDocument()
  // WP-2593 — 마지막 워크플로우를 지우면 빈 상태의 「워크플로우 만들기」 단추로 초점이 간다
  await waitFor(() => expect(screen.getByRole('button', { name: '워크플로우 만들기' })).toHaveFocus())
})

// WP-2593 — 마지막 워크플로우가 이미 지워진(404) 갈래도 같은 경로라 빈 상태 단추로 초점이 간다
it('drawerDelete_lastWorkflowNotFound404_focusesCreate', async () => {
  const { setSummaries } = renderWorkflow({ search: '?workflow=42&view=graph', handlers: [noActiveRuns()] })
  server.use(http.delete('/api/v1/workflows/42', () => {
    setSummaries([])
    return HttpResponse.json(
      { message: '워크플로우를 찾을 수 없거나 볼 수 없습니다.', errors: { code: 'WORKFLOW_NOT_FOUND' } }, { status: 404 },
    )
  }))
  const toastError = vi.spyOn(toast, 'error').mockImplementation(() => 1)
  onTestFinished(() => { toastError.mockRestore() })
  const drawer = await openWorkflowDrawer()
  const dialog = await openDeleteConfirm(drawer)
  await userEvent.click(within(dialog).getByRole('button', { name: '삭제' }))
  await waitFor(() => expect(toastError).toHaveBeenCalledTimes(1))
  await waitFor(() => expect(screen.getByRole('button', { name: '워크플로우 만들기' })).toHaveFocus())
})

// WP-2589 — 워크플로우가 없으면 머리 줄 대신 본문 빈 상태와 라벨 단추
it('empty_manager_showsBodyEmptyStateWithLabeledCreate', async () => {
  renderWorkflow({ empty: true })
  const empty = await screen.findByTestId('workflow-empty')
  expect(within(empty).getByText('아직 등록된 워크플로우가 없습니다')).toBeVisible()
  expect(within(empty).getByText('워크플로우를 만들면 이슈가 정한 단계를 따라 진행됩니다.')).toBeVisible()
  const create = within(empty).getByRole('button', { name: '워크플로우 만들기' })
  expect(create).toHaveTextContent('워크플로우 만들기') // 아이콘만이 아니라 글자 라벨
  expect(screen.getAllByRole('button', { name: '워크플로우 만들기' })).toHaveLength(1)
  expect(screen.queryByRole('combobox', { name: '워크플로우 선택' })).not.toBeInTheDocument()
  expect(document.querySelector('[data-workflow-chrome]')).toBeNull()
  // WP-2593 — 삭제 뒤가 아니라 처음 들어온 빈 상태에서는 단추가 초점을 가로채지 않는다
  expect(create).not.toHaveFocus()
  await userEvent.click(create)
  expect(await screen.findByRole('dialog', { name: '워크플로우 만들기' })).toBeVisible()
})

// WP-3114 — 게시 이력 0건: 안내 한 줄이 아니라 공용 EmptyState 4요소(아이콘·제목·설명·묶음)로 그린다.
it('versions_emptyState_showsSharedFourElements', async () => {
  renderWorkflow({
    search: '?view=versions',
    handlers: [http.get('/api/v1/workflows/42/versions', () => HttpResponse.json([]))],
  })
  const empty = await screen.findByTestId('versions-empty')
  const title = within(empty).getByText('아직 게시한 버전이 없습니다')
  const description = within(empty).getByText('워크플로우를 게시하면 여기에 버전이 쌓입니다.')
  expect(title).toBeVisible()
  expect(description).toBeVisible()
  // 아이콘(제목·설명만 한 줄로 나오던 옛 <p> 와의 차이)
  expect(empty.querySelector('svg')).not.toBeNull()
  // 제목·설명이 각자 흩어진 <p> 가 아니라 space-y 묶음 안에 있는 4요소다.
  expect(title.parentElement).toHaveClass('space-y-1')
  expect(title.parentElement).toContainElement(description)
})

// WP-3114 — 게시 버전이 없는 읽기 전용 그래프/YAML 자리도 같은 제목의 공용 4요소.
it('publishedEmpty_showsSharedEmptyState', async () => {
  renderWorkflow({
    manager: false,
    handlers: [unpublishedDetail],
  })
  const empty = await screen.findByTestId('published-empty')
  expect(within(empty).getByText('아직 게시한 버전이 없습니다')).toBeVisible()
  expect(within(empty).getByText('게시 버전이 생기면 그래프와 YAML 이 여기에 보입니다.')).toBeVisible()
})

// WP-2180 — 진행 중 실행이 있으면 409 — 토스트로 알리고 「실행 보기」로 실행 보기로 넘어간다. 워크플로우는 그대로
it('drawerDelete_activeRuns409_toastsWithRunsAction', async () => {
  // 실행 보기가 차트를 그려 크기 관측을 가짜로 둔다
  stubChartResize(900, 800)
  onTestFinished(() => { vi.unstubAllGlobals() })
  const { search } = renderWorkflow({ search: '?workflow=42&view=graph', handlers: [noActiveRuns()] })
  server.use(
    http.get('/api/v1/workflows/42/runs', () => HttpResponse.json({ items: [], nextCursor: null })),
    http.delete('/api/v1/workflows/42', () => HttpResponse.json(
    { message: '진행 중인 실행이 있어 삭제할 수 없습니다', errors: { code: 'WORKFLOW_HAS_ACTIVE_RUNS' } }, { status: 409 },
    )),
  )
  const toastError = vi.spyOn(toast, 'error').mockImplementation(() => 1)
  onTestFinished(() => { toastError.mockRestore() })
  const drawer = await openWorkflowDrawer()
  const dialog = await openDeleteConfirm(drawer)
  await userEvent.click(within(dialog).getByRole('button', { name: '삭제' }))
  await waitFor(() => expect(toastError).toHaveBeenCalledTimes(1))
  const [message, options] = toastError.mock.calls[0]
  expect(message).toBe('진행 중인 실행이 있어 삭제할 수 없습니다')
  const action = (options as { action: { label: string; onClick: () => void } }).action
  expect(action.label).toBe('실행 보기')
  expect(screen.getByRole('combobox', { name: '워크플로우 선택' })).toHaveValue('42')
  act(() => action.onClick())
  await waitFor(() => expect(search()).toContain('view=runs'))
})

// WP-2180 리뷰 후속 — 이미 지워진 워크플로우(404)는 오류 토스트로 알리고(성공 토스트 없음), 없는 워크플로우에 머물지 않게 목록·선택을 정리한다
it('drawerDelete_notFound404_toastsErrorAndLeavesDeleted', async () => {
  const { setSummaries } = renderWorkflow({ multiple: true, search: '?workflow=42&view=graph', handlers: [noActiveRuns()] })
  server.use(http.delete('/api/v1/workflows/42', () => {
    // 다른 곳에서 이미 지워져 목록에서도 빠진 상태
    setSummaries([{ id: 43, name: '다른 워크플로우', enabled: false, activeVersionNo: null, draftChanged: false }])
    return HttpResponse.json(
      { message: '워크플로우를 찾을 수 없거나 볼 수 없습니다.', errors: { code: 'WORKFLOW_NOT_FOUND' } }, { status: 404 },
    )
  }))
  const toastError = vi.spyOn(toast, 'error').mockImplementation(() => 1)
  const toastSuccess = vi.spyOn(toast, 'success').mockImplementation(() => 1)
  onTestFinished(() => { toastError.mockRestore(); toastSuccess.mockRestore() })
  const drawer = await openWorkflowDrawer()
  const dialog = await openDeleteConfirm(drawer)
  await userEvent.click(within(dialog).getByRole('button', { name: '삭제' }))
  await waitFor(() => expect(toastError).toHaveBeenCalledTimes(1))
  expect(toastError.mock.calls[0][0]).toBe('워크플로우를 찾을 수 없거나 볼 수 없습니다.')
  expect(toastSuccess).not.toHaveBeenCalled()
  await waitFor(() => expect(screen.getByRole('combobox', { name: '워크플로우 선택' })).toHaveValue('43'))
  expect(screen.queryByRole('complementary', { name: '워크플로우 개요' })).not.toBeInTheDocument()
})

// WP-2091 리뷰 — 초안 YAML 이 파싱되지 않으면 그래프 보기에는 서랍이 없으니 배지는 예전 팝오버(「YAML 오류 확인」)를 연다
it('tab_graphBadge_unparsableYaml_keepsPopover', async () => {
  renderWorkflow({ search: '?view=graph' })
  server.use(http.get('/api/v1/workflows/42', () => HttpResponse.json({ ...workflowDetail, draftYaml: 'nodes: [', draftProblems: [workflowProblem] })))
  await userEvent.click(await screen.findByRole('button', { name: '검사 결과 오류 1' }))
  expect(await screen.findByRole('dialog', { name: '검사 결과 오류 1' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'YAML 오류 확인' })).toBeInTheDocument()
  expect(screen.queryByRole('complementary', { name: '워크플로우 개요' })).not.toBeInTheDocument()
})

// WP-2621 — 그래프 파싱 결과는 그래프 보기에서만 쓰이므로, YAML 보기에서 글자를 칠 때마다 전문을 다시 파싱하지 않는다
it('workflowTab_yamlView_typingDoesNotParseGraph', async () => {
  renderWorkflow()
  await workflowYamlBox()
  vi.mocked(parseEditorGraph).mockClear()
  for (const text of ['name: 가', 'name: 가나', 'name: 가나다']) await typeWorkflowYaml(text)
  // 입력이 실제로 편집기·초안에 반영돼 다시 그리기 경로가 돌았는데도 파싱이 없었음을 보인다(입력이 안 먹어 호출이 없는 것과 구별)
  expect(readWorkflowYaml()).toBe('name: 가나다')
  expect(parseEditorGraph).not.toHaveBeenCalled()
})

// WP-2621 — YAML 보기에서 고친 문서는 그래프 탭으로 가는 순간 그 문서로 파싱해 그린다
it('workflowTab_yamlEditThenGraphView_readsEditedYaml', async () => {
  renderWorkflow()
  const edited = 'name: 정리\nnodes:\n  review: { type: human_task, name: 바뀐이름 }'
  await workflowYamlBox()
  vi.mocked(parseEditorGraph).mockClear()
  await typeWorkflowYaml(edited)
  await userEvent.click(screen.getByRole('tab', { name: '그래프' }))
  expect(await screen.findByText('바뀐이름')).toBeVisible()
  expect(parseEditorGraph).toHaveBeenCalledWith(edited)
})

// WP-2621 — 파싱 안 되는 문서도 그래프 탭에서 기존 문법 오류 안내를 보인다
it('workflowTab_yamlInvalidThenGraphView_showsParseError', async () => {
  renderWorkflow()
  await workflowYamlBox()
  await typeWorkflowYaml('nodes: [')
  await userEvent.click(screen.getByRole('tab', { name: '그래프' }))
  expect(await screen.findByText('YAML 에 문법 오류가 있어 그래프로 볼 수 없습니다.')).toBeVisible()
})

// WP-2565 — YAML 편집기는 탭 전환 렌더와 한 작업이 되지 않게 첫 페인트 뒤에 붙는다: 클릭 직후엔 자리 표시만, 곧 편집기로 바뀐다
it('workflowTab_yamlEditor_mountsAfterPaint_placeholderFirst', async () => {
  renderWorkflow({ search: '?view=graph' })
  const tab = await screen.findByRole('tab', { name: 'YAML' })
  // Radix 탭은 mousedown 으로 바뀐다 — act 안에서 눌러 그 렌더 직후(첫 페인트 전)를 본다
  act(() => { fireEvent.mouseDown(tab, { button: 0, ctrlKey: false }) })
  expect(screen.getByTestId('workflow-yaml-editor-placeholder')).toBeInTheDocument()
  expect(screen.queryByRole('textbox', { name: '워크플로우 YAML' })).not.toBeInTheDocument()
  // 문제 패널은 편집기를 기다리지 않고 바로 있다
  expect(screen.getByRole('region', { name: '문제' })).toBeInTheDocument()
  expect(await screen.findByRole('textbox', { name: '워크플로우 YAML' })).toBeInTheDocument()
  expect(screen.queryByTestId('workflow-yaml-editor-placeholder')).not.toBeInTheDocument()
})

// WP-2565 — 편집기가 늦게 붙어도 「YAML 오류 확인」이 연 YAML 보기는 편집기가 생기는 순간 초점을 받는다
it('workflowTab_openYamlDiagnostics_focusesLateEditor', async () => {
  renderWorkflow({ search: '?view=graph' })
  server.use(http.get('/api/v1/workflows/42', () => HttpResponse.json({ ...workflowDetail, draftYaml: 'nodes: [', draftProblems: [workflowProblem] })))
  await userEvent.click(await screen.findByRole('button', { name: '검사 결과 오류 1' }))
  await userEvent.click(await screen.findByRole('button', { name: 'YAML 오류 확인' }))
  const yaml = await screen.findByRole('textbox', { name: '워크플로우 YAML' })
  await waitFor(() => expect(yaml).toHaveFocus())
})

// WP-2565 — 편집기가 붙기 전에 문제 패널의 줄을 눌러도 버려지지 않고, 편집기가 붙는 순간 그 줄로 커서가 간다
it('workflowTab_problemClickBeforeEditor_appliesWhenEditorMounts', async () => {
  renderWorkflow({ search: '?view=graph' })
  server.use(http.get('/api/v1/workflows/42', () => HttpResponse.json({ ...workflowDetail, draftProblems: [workflowProblem] })))
  const tab = await screen.findByRole('tab', { name: 'YAML' })
  await screen.findByRole('button', { name: '검사 결과 오류 1' })
  act(() => { fireEvent.mouseDown(tab, { button: 0, ctrlKey: false }) })
  expect(screen.getByTestId('workflow-yaml-editor-placeholder')).toBeInTheDocument()
  fireEvent.click(within(screen.getByRole('region', { name: '문제' })).getByRole('button', { name: /3행 3열/ }))
  const yaml = await workflowYamlBox()
  await waitFor(() => expect(yaml).toHaveFocus())
  expect(readWorkflowYamlCursor()).toBe('name: 정리\nnodes:\n  '.length)
})

// WP-2565 리뷰 후속 — 편집기가 붙기 전에 문제 줄을 누르고 곧바로 그래프로 떠나면 맡긴 초점 이동은 버려진다:
// 나중에 YAML 탭을 다시 열어도 편집기가 초점을 빼앗거나 옛 문제 줄로 커서를 옮기지 않는다
it('workflowTab_problemClickBeforeEditor_leaveYaml_dropsPendingFocus', async () => {
  renderWorkflow({ search: '?view=graph' })
  server.use(http.get('/api/v1/workflows/42', () => HttpResponse.json({ ...workflowDetail, draftProblems: [workflowProblem] })))
  const yamlTab = await screen.findByRole('tab', { name: 'YAML' })
  const graphTab = screen.getByRole('tab', { name: '그래프' })
  await screen.findByRole('button', { name: '검사 결과 오류 1' })
  act(() => { fireEvent.mouseDown(yamlTab, { button: 0, ctrlKey: false }) })
  expect(screen.getByTestId('workflow-yaml-editor-placeholder')).toBeInTheDocument()
  fireEvent.click(within(screen.getByRole('region', { name: '문제' })).getByRole('button', { name: /3행 3열/ }))
  // 편집기가 붙기 전에 그래프로 돌아간다
  act(() => { fireEvent.mouseDown(graphTab, { button: 0, ctrlKey: false }) })
  await waitFor(() => expect(graphTab).toHaveAttribute('aria-selected', 'true'))
  await userEvent.click(yamlTab)
  const yaml = await workflowYamlBox()
  // 편집기가 붙은 뒤 한 틱 더 기다려도 초점은 탭에 남고 커서는 옛 문제 줄로 가지 않는다 — 맡긴 동작이 다음 틱으로 밀려도
  // 거짓 통과하지 않게 부재 확인을 위해 짧게 기다린다(jsdom 의 "일어나지 않음" 확인)
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(yaml).not.toHaveFocus()
  expect(readWorkflowYamlCursor()).toBe(0)
})

// WP-2091 — YAML 보기에서는 배지가 그대로 팝오버로 목록을 보인다
it('tab_yamlBadge_keepsPopover', async () => {
  renderWorkflow({ search: '?view=yaml' })
  server.use(http.get('/api/v1/workflows/42', () => HttpResponse.json({ ...workflowDetail, draftProblems: [workflowProblem] })))
  await userEvent.click(await screen.findByRole('button', { name: '검사 결과 오류 1' }))
  expect(await screen.findByRole('dialog', { name: '검사 결과 오류 1' })).toBeInTheDocument()
  expect(screen.queryByRole('complementary', { name: '워크플로우 개요' })).not.toBeInTheDocument()
})

it('readOnlyHeader_hasNoSaveButtons', async () => {
  renderWorkflow({ manager: false, search: '?workflow=42' })
  const list = await screen.findByRole('tablist', { name: '워크플로우 보기' })
  expect(within(list).getAllByRole('tab')).toHaveLength(4)
  for (const name of ['초안 저장', '게시', '되돌리기']) {
    expect(screen.queryByRole('button', { name })).not.toBeInTheDocument()
  }
  expect(screen.queryByRole('button', { name: /검사 결과/ })).not.toBeInTheDocument()
})

// WP-2178 — 머리 줄: 상태 알약·변경 수 글자를 없애고 만들기는 「+」 아이콘 단추, 보기 전환은 세그먼트 탭, 선택기는 폭을 묶는다.
it('header_hasNoStatusPills', async () => {
  const { setSummaries } = renderWorkflow()
  server.use(http.post('/api/v1/workflows/validate', () => HttpResponse.json({ problems: [] })))
  setSummaries([{ id: 42, name: '작업 정리', enabled: false, activeVersionNo: 2, draftChanged: true }])
  await workflowYamlBox()
  await typeWorkflowYaml('name: 변경 있음\nnodes:\n  a: {}\n  b: {}')
  await waitFor(() => expect(screen.getByRole('button', { name: '게시' })).toBeEnabled())
  expect(screen.queryByText(/게시 버전/)).not.toBeInTheDocument()
  for (const text of ['게시 전', '초안 있음']) {
    expect(screen.queryByText(text)).not.toBeInTheDocument()
  }
  expect(screen.getByTestId('workflow-change-live')).toHaveTextContent(/^게시 안 한 변경 \d+$/)
})

it('header_createIsIconButton', async () => {
  renderWorkflow()
  // 상세가 뜨며 머리가 다시 그려지므로 그 뒤의 단추를 잡는다
  await workflowYamlBox()
  const create = screen.getByRole('button', { name: '워크플로우 만들기' })
  expect(create).toHaveTextContent('')
  expect(create.querySelector('svg')).not.toBeNull()
  await userEvent.click(create)
  expect(await screen.findByRole('dialog', { name: '워크플로우 만들기' })).toBeVisible()
})

it('header_runsTabCountOnlyWhenRunning', async () => {
  renderWorkflow()
  // 탭 숫자는 run-counts 의 활성 합계(WP-2238)
  server.use(http.get('/api/v1/workflows/:id/run-counts', () => HttpResponse.json({ counts: {}, byStatus: { RUNNING: 4, WAITING: 0, SUSPENDED: 0, COMPLETED: 0, CANCELED: 0 } })))
  expect(await screen.findByRole('tab', { name: '실행 4' })).toBeVisible()
  cleanup()
  // 다시 그리면 기본 목(모두 0)이 앞의 4 를 덮는다
  renderWorkflow()
  expect(await screen.findByRole('tab', { name: '실행' })).toBeVisible()
})

it('header_tabsAreSegment', async () => {
  renderWorkflow()
  const list = await screen.findByRole('tablist', { name: '워크플로우 보기' })
  expect(list).toHaveAttribute('data-variant', 'default')
  expect(list).toHaveClass('bg-muted')
})

it('header_pickerTruncatesLongName', async () => {
  const longName = '아주 긴 워크플로우 이름 '.repeat(4).slice(0, 40)
  const { setSummaries } = renderWorkflow()
  setSummaries([{ id: 42, name: longName, enabled: false, activeVersionNo: 2, draftChanged: false }])
  const select = await screen.findByRole('combobox', { name: '워크플로우 선택' })
  await waitFor(() => expect(select).toHaveAttribute('title', longName))
  // 폭은 공용 WorkflowSelect 의 감싸개가 정하고 select 는 그 폭을 채우며 말줄임한다(WP-2978·WP-2987)
  // 줄바꿈 판정은 160px, 남으면 내용 폭까지 — 내용 폭의 상한(320px)은 select 가 정한다(실측은 E2E)
  expect(select.parentElement).toHaveClass('basis-40', 'grow', 'min-w-[160px]', 'max-w-max')
  expect(select).toHaveClass('max-w-[320px]', 'truncate')
})

// WP-2178 v3 — 선택기에는 게시 버전(vN)을 보이지 않고 접근 이름만 둔다
it('header_pickerHasNoVersion', async () => {
  renderWorkflow({ multiple: true })
  const select = await screen.findByRole('combobox', { name: '워크플로우 선택' })
  expect(select.tagName).toBe('SELECT')
  expect(select).not.toHaveAttribute('aria-describedby')
  expect(screen.queryByText(/^v\d+$/)).not.toBeInTheDocument()
})

// 검사 배지가 지난 결과·서버 초안 진단으로 낡은 목록을 보이거나 그 목록으로 고치지 않게 한다(WP-2090 반려 고침)
const askWarning = { ...workflowProblem, severity: 'WARNING' as const, code: 'ASK_PATH_MISSING', message: '질문 경로 없음', nodeKey: 'review' }

it('검사 중에는 지난 결과로 질문 경로를 더할 수 없다', async () => {
  renderWorkflow({ search: '?workflow=42' })
  const hold = gate()
  let calls = 0
  server.use(http.post('/api/v1/workflows/validate', async () => {
    calls += 1
    if (calls > 1) await hold.promise
    return HttpResponse.json({ problems: [askWarning] })
  }))
  await userEvent.click(await screen.findByRole('tab', { name: 'YAML' }))
  await workflowYamlBox()
  await typeWorkflowYaml('name: 첫 고침\nnodes:\n  review: {}')
  expect(await screen.findByRole('button', { name: '검사 결과 경고 1' })).toBeVisible()
  await waitFor(() => expect(screen.queryAllByText('검증 중…')).toHaveLength(0))
  await typeWorkflowYaml('name: 둘째 고침\nnodes:\n  review: {}')
  expect((await screen.findAllByText('검증 중…')).length).toBeGreaterThan(0)
  await userEvent.click(screen.getByRole('button', { name: '검사 결과 경고 1 (지난 결과)' }))
  expect(screen.getByRole('button', { name: '질문 경로 추가' })).toBeDisabled()
  hold.release()
})

it('검사 실패·다시 확인 뒤에도 배지는 마지막 성공 결과다', async () => {
  renderWorkflow({ search: '?workflow=42' })
  const hold = gate()
  let calls = 0
  server.use(
    http.get('/api/v1/workflows/42', () => HttpResponse.json({ ...workflowDetail, draftProblems: [workflowProblem, { ...workflowProblem }] })),
    http.post('/api/v1/workflows/validate', async () => {
      calls += 1
      if (calls === 1) return HttpResponse.json({ problems: [askWarning] })
      if (calls === 2) return HttpResponse.json({ message: 'x' }, { status: 500 })
      await hold.promise
      return HttpResponse.json({ problems: [askWarning] })
    }),
  )
  await userEvent.click(await screen.findByRole('tab', { name: 'YAML' }))
  await workflowYamlBox()
  await typeWorkflowYaml('name: 하나\nnodes:\n  review: {}')
  expect(await screen.findByRole('button', { name: '검사 결과 경고 1' })).toBeVisible()
  await typeWorkflowYaml('name: 둘\nnodes:\n  review: {}')
  await userEvent.click((await screen.findAllByRole('button', { name: '다시 확인' }))[0])
  expect((await screen.findAllByText('검증 중…')).length).toBeGreaterThan(0)
  expect(screen.getByRole('button', { name: '검사 결과 경고 1 (지난 결과)' })).toBeVisible()
  expect(screen.queryByRole('button', { name: /오류 2/ })).not.toBeInTheDocument()
  hold.release()
  await waitFor(() => expect(screen.queryAllByText('검증 중…')).toHaveLength(0))
})

it('이 세션 성공 결과가 없으면 검사 중 배지는 서버 초안 진단을 지난 결과로 둔다', async () => {
  renderWorkflow({ search: '?workflow=42' })
  const hold = gate()
  server.use(
    http.get('/api/v1/workflows/42', () => HttpResponse.json({ ...workflowDetail, draftProblems: [workflowProblem, { ...workflowProblem }] })),
    http.post('/api/v1/workflows/validate', async () => {
      await hold.promise
      return HttpResponse.json({ problems: [] })
    }),
  )
  expect(await screen.findByRole('button', { name: '검사 결과 오류 2' })).toBeVisible()
  await userEvent.click(await screen.findByRole('tab', { name: 'YAML' }))
  await typeWorkflowYaml('name: 고침\nnodes:\n  review: {}')
  expect((await screen.findAllByText('검증 중…')).length).toBeGreaterThan(0)
  // 첫 검사가 끝나기 전에도 서버 초안의 오류가 사라졌다 돌아오지 않는다(지난 결과 표시)
  expect(screen.getByRole('button', { name: '검사 결과 오류 2 (지난 결과)' })).toBeVisible()
  hold.release()
  await waitFor(() => expect(screen.queryAllByText('검증 중…')).toHaveLength(0))
})

it('되돌린 뒤 다시 편집하면 검사 중 배지가 버린 편집의 결과를 보이지 않는다', async () => {
  renderWorkflow({ search: '?workflow=42&view=yaml' })
  server.use(http.post('/api/v1/workflows/validate', () => HttpResponse.json({ problems: [workflowProblem] })))
  await workflowYamlBox()
  await typeWorkflowYaml('name: 하나\nnodes:\n  review: {}')
  expect(await screen.findByRole('button', { name: '검사 결과 오류 1' })).toBeVisible()
  await userEvent.click(screen.getByRole('button', { name: '되돌리기' }))
  const hold = gate()
  server.use(http.post('/api/v1/workflows/validate', async () => {
    await hold.promise
    return HttpResponse.json({ problems: [] })
  }))
  await typeWorkflowYaml('name: 둘\nnodes:\n  review: {}')
  expect((await screen.findAllByText('검증 중…')).length).toBeGreaterThan(0)
  expect(screen.queryByRole('button', { name: /오류 1/ })).not.toBeInTheDocument()
  hold.release()
  await waitFor(() => expect(screen.queryAllByText('검증 중…')).toHaveLength(0))
})

// 선택 지적 ③⑤⑥ — 검증 안내 중복·그래프 보기 스크린리더 알림·선택 상자 초점 복귀 범위(WP-2090 반려 고침)
it('YAML 보기에서 검증 중 안내는 하나만 알린다', async () => {
  renderWorkflow({ search: '?workflow=42&view=yaml' })
  const hold = gate()
  server.use(http.post('/api/v1/workflows/validate', async () => {
    await hold.promise
    return HttpResponse.json({ problems: [] })
  }))
  await workflowYamlBox()
  await typeWorkflowYaml('name: 고침\nnodes:\n  review: {}')
  await screen.findAllByText('검증 중…')
  expect(screen.getAllByRole('status').filter((el) => el.textContent?.includes('검증 중'))).toHaveLength(1)
  hold.release()
})

it('그래프 보기는 새 오류 수를 숨긴 상태 영역으로 알린다', async () => {
  renderWorkflow({ search: '?workflow=42&view=graph' })
  server.use(http.post('/api/v1/workflows/validate', () => HttpResponse.json({ problems: [workflowProblem] })))
  await userEvent.click(await screen.findByRole('tab', { name: 'YAML' }))
  await typeWorkflowYaml('name: 고침\nnodes:\n  review: {}')
  await userEvent.click(screen.getByRole('tab', { name: '그래프' }))
  const live = await waitFor(() => {
    const found = screen.getAllByRole('status').find((el) => el.textContent === '오류 1')
    expect(found).toBeDefined()
    return found!
  })
  expect(live).toHaveClass('sr-only')
})

it('상세 불러오기 실패 뒤 워크플로우를 만들어도 새 정의의 드롭다운에 초점이 간다', async () => {
  renderWorkflow({ multiple: true, search: '?workflow=42' })
  server.use(
    http.get('/api/v1/workflows/43', () => HttpResponse.json({ message: 'x' }, { status: 500 })),
    http.get('/api/v1/projects/7/workflows', () => HttpResponse.json([
      { id: 42, name: '작업 정리', enabled: false, activeVersionNo: 2, draftChanged: false },
      { id: 43, name: '다른 워크플로우', enabled: false, activeVersionNo: null, draftChanged: false },
      { id: 44, name: '새 정의', enabled: false, activeVersionNo: null, draftChanged: true },
    ])),
    http.post('/api/v1/projects/7/workflows', () => HttpResponse.json({ ...workflowDetail, id: 44, name: '새 정의' })),
    http.get('/api/v1/workflows/44', () => HttpResponse.json({ ...workflowDetail, id: 44, name: '새 정의' })),
    http.get('/api/v1/workflows/44/versions', () => HttpResponse.json([{ versionNo: 2, createdAt: draftTime, createdBy: null, activeRuns: 0 }])),
    http.get('/api/v1/workflows/44/versions/2', () => HttpResponse.json({ versionNo: 2, sourceYaml: 'name: 새 정의', model: { nodes: [] } })),
  )
  const select = await screen.findByRole('combobox', { name: '워크플로우 선택' })
  fireEvent.change(select, { target: { value: '43' } })
  // 43 상세가 실제로 실패한 뒤(재시도 끝)에 만든다 — 로딩·재시도 중 요청이 테스트 끝에 남아 워커가 죽지 않게
  await screen.findByRole('button', { name: '다시 불러오기' }, { timeout: 15000 })
  await userEvent.click(await screen.findByRole('button', { name: '워크플로우 만들기' }))
  const dialog = await screen.findByRole('dialog')
  fireEvent.change(within(dialog).getByLabelText('이름'), { target: { value: '새 정의' } })
  fireEvent.click(within(dialog).getByRole('button', { name: '만들기' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  await waitFor(() => expect(screen.getByRole('combobox', { name: '워크플로우 선택' })).toHaveValue('44'))
  await waitFor(() => expect(screen.getByRole('combobox', { name: '워크플로우 선택' })).toHaveFocus())
  // 만들기 뒤 새 정의 상세 재조회가 그려질 때까지 기다린다 — 열린 요청을 남기지 않는다
  await screen.findByRole('tab', { name: 'YAML' })
})

it('선택 상자에 초점이 있을 때 목록이 비었다가 다시 생겨도 새 선택 상자로 초점을 끌어오지 않는다', async () => {
  const { setSummaries, refreshSummaries } = renderWorkflow()
  await screen.findByRole('tab', { name: 'YAML' })
  act(() => screen.getByRole('combobox', { name: '워크플로우 선택' }).focus())
  // 다른 곳에서 모두 지워져 목록이 빈 채로 다시 온다 — 이어받을 선택 상자가 없다
  setSummaries([])
  await act(refreshSummaries)
  await screen.findByTestId('workflow-empty')
  setSummaries([{ id: 42, name: '작업 정리', enabled: false, activeVersionNo: 2, draftChanged: false }])
  await act(refreshSummaries)
  await screen.findByRole('tab', { name: 'YAML' })
  expect(screen.getByRole('combobox', { name: '워크플로우 선택' })).not.toHaveFocus()
})

it('실패한 상세를 다시 불러오는 동안 선택 상자를 떠났으면 다 불러와도 초점을 끌어오지 않는다', async () => {
  renderWorkflow({ multiple: true, search: '?workflow=42' })
  server.use(http.get('/api/v1/workflows/43', () => HttpResponse.json({ message: 'x' }, { status: 500 })))
  fireEvent.change(await screen.findByRole('combobox', { name: '워크플로우 선택' }), { target: { value: '43' } })
  const retry = await screen.findByRole('button', { name: '다시 불러오기' }, { timeout: 15000 })
  expect(screen.getByRole('combobox', { name: '워크플로우 선택' })).toHaveFocus()
  const hold = gate()
  server.use(
    http.get('/api/v1/workflows/43', async () => {
      await hold.promise
      return HttpResponse.json({ ...workflowDetail, id: 43, name: '다른 워크플로우' })
    }),
    http.get('/api/v1/workflows/43/versions', () => HttpResponse.json([{ versionNo: 2, createdAt: draftTime, createdBy: null, activeRuns: 0 }])),
    http.get('/api/v1/workflows/43/versions/2', () => HttpResponse.json({ versionNo: 2, sourceYaml: 'name: 다른 워크플로우', model: { nodes: [] } })),
  )
  // 초점을 선택 상자에 둔 채 다시 불러온다 — fireEvent 는 초점을 옮기지 않는다
  fireEvent.click(retry)
  await screen.findByText('워크플로우를 불러오는 중…')
  act(() => screen.getByRole('button', { name: '워크플로우 만들기' }).focus())
  hold.release()
  await screen.findByRole('tab', { name: 'YAML' })
  expect(screen.getByRole('combobox', { name: '워크플로우 선택' })).not.toHaveFocus()
})

it('상세 불러오기 실패 뒤 다시 불러와 선택 화면이 그려져도 드롭다운으로 초점을 옮기지 않는다', async () => {
  renderWorkflow({ multiple: true, search: '?workflow=42' })
  server.use(http.get('/api/v1/workflows/43', () => HttpResponse.json({ message: 'x' }, { status: 500 })))
  fireEvent.change(await screen.findByRole('combobox', { name: '워크플로우 선택' }), { target: { value: '43' } })
  const retry = await screen.findByRole('button', { name: '다시 불러오기' }, { timeout: 15000 })
  server.use(http.get('/api/v1/workflows/43', () => HttpResponse.json({ ...workflowDetail, id: 43, name: '다른 워크플로우', activeVersion: null, draftYaml: 'name: 다른 초안' })))
  await userEvent.click(retry)
  await screen.findByRole('tab', { name: 'YAML' })
  expect(document.activeElement).not.toBe(screen.getByRole('combobox', { name: '워크플로우 선택' }))
})

// ---- WP-2119 사용 스위치·첫 게시 바로 사용·끄기 확인 ----

/** 켜진 워크플로우로 상세를 덮고 PATCH 본문을 모은다. */
function enabledWorkflow(patch: (body: unknown) => Response | Promise<Response> = () => HttpResponse.json({ ...workflowDetail, enabled: true })) {
  const bodies: unknown[] = []
  let current: boolean = true
  server.use(
    http.get('/api/v1/workflows/42', () => HttpResponse.json({ ...workflowDetail, enabled: current })),
    http.patch('/api/v1/workflows/42', async ({ request }) => {
      const body = await request.json() as { enabled: boolean }
      bodies.push(body)
      const res = await patch(body)
      if (res.ok) current = body.enabled
      return res
    }),
  )
  return bodies
}

it('enableSwitch_manager_on_showsInUseAndConfirmsBeforeTurningOffWithRuns', async () => {
  renderWorkflow()
  const bodies = enabledWorkflow(() => HttpResponse.json({ ...workflowDetail, enabled: false }))
  const toggle = await screen.findByRole('switch', { name: '워크플로우 사용' })
  await waitFor(() => expect(toggle).toBeChecked())
  expect(screen.getByText('사용 중')).toBeVisible()
  // 게시 버전 목록의 진행 중 실행 합(기본 목 응답 3+1)을 안내한다.
  await userEvent.click(toggle)
  const dialog = await screen.findByRole('dialog')
  expect(await within(dialog).findByText('진행 중 실행 4 건은 계속됩니다. 새로 시작만 막습니다')).toBeVisible()
  expect(bodies).toEqual([])
  await userEvent.click(within(dialog).getByRole('button', { name: '끄기' }))
  await waitFor(() => expect(bodies).toEqual([{ enabled: false }]))
  await waitFor(() => expect(screen.getByRole('switch', { name: '워크플로우 사용' })).not.toBeChecked())
  expect(screen.getByText('사용 안 함')).toBeVisible()
})

it('enableSwitch_sitsNextToPublishButtonInRightGroup', async () => {
  renderWorkflow()
  enabledWorkflow()
  const toggle = await screen.findByRole('switch', { name: '워크플로우 사용' })
  // 시안: 스위치는 머리 오른쪽 묶음(검사·초안 저장·게시)의 게시 단추 옆이다.
  const publish = screen.getByRole('button', { name: '게시' })
  // 게시 단추(막히면 감싸개)와 사용 스위치가 같은 머리 묶음의 바로 아래 자식이고 게시가 앞이다
  const group = publish.closest(`[${DISABLED_REASON_WRAPPER_ATTR}]`)?.parentElement as HTMLElement
  const publishSlot = Array.from(group.children).find((child) => child.contains(publish)) as HTMLElement
  const toggleSlot = Array.from(group.children).find((child) => child.contains(toggle)) as HTMLElement
  expect(publishSlot).toBeDefined()
  expect(toggleSlot).toBeDefined()
  // 사이에 다른 요소 없이 바로 다음 형제다
  expect(publishSlot.nextElementSibling).toBe(toggleSlot)
})

it('enableSwitch_cancelDialog_sendsNothing', async () => {
  renderWorkflow()
  const bodies = enabledWorkflow()
  const toggle = await screen.findByRole('switch', { name: '워크플로우 사용' })
  await waitFor(() => expect(toggle).toBeChecked())
  await userEvent.click(toggle)
  const dialog = await screen.findByRole('dialog')
  await userEvent.click(within(dialog).getByRole('button', { name: '취소' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  expect(bodies).toEqual([])
  expect(screen.getByRole('switch', { name: '워크플로우 사용' })).toBeChecked()
})

it('enableSwitch_runCountLoadFails_dialogStillAllowsTurningOff', async () => {
  renderWorkflow()
  const bodies = enabledWorkflow(() => HttpResponse.json({ ...workflowDetail, enabled: false }))
  server.use(http.get('/api/v1/workflows/42/versions', () => new HttpResponse(null, { status: 500 })))
  const toggle = await screen.findByRole('switch', { name: '워크플로우 사용' })
  await waitFor(() => expect(toggle).toBeChecked())
  await userEvent.click(toggle)
  const dialog = await screen.findByRole('dialog')
  expect(await within(dialog).findByText('진행 중 실행 수를 불러오지 못했습니다.')).toBeVisible()
  expect(within(dialog).getByRole('button', { name: '실행 수 다시 불러오기' })).toBeVisible()
  await userEvent.click(within(dialog).getByRole('button', { name: '끄기' }))
  await waitFor(() => expect(bodies).toEqual([{ enabled: false }]))
})

// 반려 고침 ②(WP-2119 리뷰 후속) — 끄기 확인 창을 연 채 실행 수를 다시 불러오는 중에도 지난 수를 두고 「끄기」를 잠그지 않는다.
it('enableSwitch_dialogOpen_versionsRefetching_keepsCountAndTurnOff', async () => {
  const view = renderWorkflow()
  const bodies = enabledWorkflow(() => HttpResponse.json({ ...workflowDetail, enabled: false }))
  let calls = 0
  let release!: () => void
  const refetchStarted = new Promise<void>((resolve) => {
    server.use(http.get('/api/v1/workflows/42/versions', async () => {
      if (++calls > 1) {
        resolve()
        await new Promise<void>((done) => { release = done })
      }
      return HttpResponse.json([{ versionNo: 2, createdAt: draftTime, createdBy: null, activeRuns: 4 }])
    }))
  })
  onTestFinished(() => release?.())
  const toggle = await screen.findByRole('switch', { name: '워크플로우 사용' })
  await waitFor(() => expect(toggle).toBeChecked())
  await userEvent.click(toggle)
  const dialog = await screen.findByRole('dialog')
  expect(await within(dialog).findByText('진행 중 실행 4 건은 계속됩니다. 새로 시작만 막습니다')).toBeVisible()
  void view.refreshVersions()
  await refetchStarted
  // 다시 불러오는 동안에도 지난 수를 보이고 「끄기」는 열려 있다.
  expect(within(dialog).getByText('진행 중 실행 4 건은 계속됩니다. 새로 시작만 막습니다')).toBeVisible()
  const turnOff = within(dialog).getByRole('button', { name: '끄기' })
  expect(turnOff).toBeEnabled()
  await userEvent.click(turnOff)
  await waitFor(() => expect(bodies).toEqual([{ enabled: false }]))
})

// 리뷰 후속 ① — 실행 수를 받은 뒤 다시 불러오기가 실패하면 낡은 수 대신 실패와 다시 불러오기를 보인다(끄기는 막지 않는다).
it('enableSwitch_versionsRefetchFails_dialogShowsLoadErrorInsteadOfStaleCount', async () => {
  const view = renderWorkflow()
  server.use(http.get('/api/v1/workflows/:id/run-counts', () => HttpResponse.json({ counts: {}, byStatus: { RUNNING: 4, WAITING: 0, SUSPENDED: 0, COMPLETED: 0, CANCELED: 0 } })))
  const bodies = enabledWorkflow(() => HttpResponse.json({ ...workflowDetail, enabled: false }))
  let fail = false
  server.use(http.get('/api/v1/workflows/42/versions', () => fail
    ? new HttpResponse(null, { status: 500 })
    : HttpResponse.json([{ versionNo: 2, createdAt: draftTime, createdBy: null, activeRuns: 4 }])))
  const toggle = await screen.findByRole('switch', { name: '워크플로우 사용' })
  await waitFor(() => expect(toggle).toBeChecked())
  await waitFor(() => expect(screen.getByRole('tab', { name: '실행 4' })).toBeVisible())
  fail = true
  await act(async () => { await view.refreshVersions() })
  await userEvent.click(toggle)
  const dialog = await screen.findByRole('dialog')
  expect(await within(dialog).findByText('진행 중 실행 수를 불러오지 못했습니다.')).toBeVisible()
  expect(within(dialog).queryByText(/진행 중 실행 4 건/)).not.toBeInTheDocument()
  expect(within(dialog).getByRole('button', { name: '실행 수 다시 불러오기' })).toBeVisible()
  await userEvent.click(within(dialog).getByRole('button', { name: '끄기' }))
  await waitFor(() => expect(bodies).toEqual([{ enabled: false }]))
})

// 반려 고침 ③(WP-2119 리뷰 후속) — 켜고 끄기는 초안과 따로라 초안 충돌 배너 중에도 스위치를 잠그지 않는다.
it('enableSwitch_notLockedDuringDraftConflict', async () => {
  renderWorkflow()
  const bodies = enabledWorkflow(() => HttpResponse.json({ ...workflowDetail, enabled: false }))
  server.use(
    http.post('/api/v1/workflows/validate', () => HttpResponse.json({ problems: [] })),
    http.put('/api/v1/workflows/42/draft', () => HttpResponse.json({ errors: { code: 'WORKFLOW_DRAFT_CONFLICT' } }, { status: 409 })),
    http.get('/api/v1/workflows/42/versions', () => HttpResponse.json([{ versionNo: 2, createdAt: draftTime, createdBy: null, activeRuns: 0 }])),
  )
  await userEvent.click(await screen.findByRole('tab', { name: 'YAML' }))
  await typeWorkflowYaml('name: 충돌\nnodes:\n  review: {}')
  const save = screen.getByRole('button', { name: '초안 저장' })
  await waitFor(() => expect(save).toBeEnabled())
  fireEvent.click(save)
  expect(await screen.findByRole('button', { name: '최신 초안 불러오기' })).toBeVisible()
  // 충돌 중 초안 쓰기 단추는 잠기지만 사용 스위치는 그대로 쓸 수 있다.
  expect(screen.getByRole('button', { name: '초안 저장' })).toBeDisabled()
  const toggle = screen.getByRole('switch', { name: '워크플로우 사용' })
  expect(toggle).toBeEnabled()
  await waitFor(() => expect(screen.getByRole('tab', { name: '실행' })).toBeVisible())
  await userEvent.click(toggle)
  await waitFor(() => expect(bodies).toEqual([{ enabled: false }]))
})

it('enableSwitch_noActiveRuns_turnsOffWithoutDialog', async () => {
  renderWorkflow()
  const bodies = enabledWorkflow(() => HttpResponse.json({ ...workflowDetail, enabled: false }))
  server.use(http.get('/api/v1/workflows/42/versions', () => HttpResponse.json([
    { versionNo: 2, createdAt: draftTime, createdBy: null, activeRuns: 0 },
  ])))
  const toggle = await screen.findByRole('switch', { name: '워크플로우 사용' })
  await waitFor(() => expect(toggle).toBeChecked())
  await waitFor(() => expect(screen.getByRole('tab', { name: '실행' })).toBeVisible())
  await userEvent.click(toggle)
  await waitFor(() => expect(bodies).toEqual([{ enabled: false }]))
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

it('enableSwitch_off_turnsOnAndShowsOverlapMessageKeepingSwitchOff', async () => {
  renderWorkflow()
  const bodies: unknown[] = []
  server.use(http.patch('/api/v1/workflows/42', async ({ request }) => {
    bodies.push(await request.json())
    return HttpResponse.json({
      message: "시작 조건이 '다른 흐름' 과 겹쳐 켤 수 없습니다.", errors: { code: 'WORKFLOW_START_CONDITION_OVERLAP' },
    }, { status: 409 })
  }))
  const toggle = await screen.findByRole('switch', { name: '워크플로우 사용' })
  expect(toggle).not.toBeChecked()
  await userEvent.click(toggle)
  expect(await screen.findByRole('alert')).toHaveTextContent("시작 조건이 '다른 흐름' 과 겹쳐 켤 수 없습니다.")
  expect(bodies).toEqual([{ enabled: true }])
  expect(screen.getByRole('switch', { name: '워크플로우 사용' })).not.toBeChecked()
  // 초안 충돌 배너로 오인하지 않는다.
  expect(screen.queryByRole('button', { name: '최신 초안 불러오기' })).not.toBeInTheDocument()
})

it('enableSwitch_noPublishedVersion_lockedWithHint', async () => {
  // WP-3044: 켤 수 없는 스위치는 네이티브 disabled 가 아니라 locked(aria-disabled) — Tab 초점을 받아 이유가 읽힌다.
  // 43 번의 PATCH 를 모아 잠긴 스위치를 눌러도 요청이 안 나가는지 본다.
  const bodies: unknown[] = []
  server.use(http.patch('/api/v1/workflows/43', async ({ request }) => {
    bodies.push(await request.json())
    return HttpResponse.json({ ...workflowDetail, id: 43, enabled: true })
  }))
  renderWorkflow({ multiple: true, search: '?workflow=43&view=yaml' })
  const toggle = await screen.findByRole('switch', { name: '워크플로우 사용' })
  expect(toggle).toHaveAttribute('aria-disabled', 'true')
  expect(toggle).toBeEnabled()
  expect(toggle).not.toBeChecked()
  expect(screen.getByText('게시하면 켤 수 있습니다')).toBeVisible()
  // WP-3044: 이유 글이 스위치 설명으로 이어져 보조기기가 비활성 이유를 읽는다.
  expect(toggle).toHaveAccessibleDescription('게시하면 켤 수 있습니다')
  // 초점을 받아도 설명이 그대로다.
  act(() => toggle.focus())
  expect(toggle).toHaveFocus()
  expect(toggle).toHaveAccessibleDescription('게시하면 켤 수 있습니다')
  // 눌러도 켜지지 않고 요청·대화상자도 없다.
  await userEvent.click(toggle)
  expect(bodies).toEqual([])
  expect(toggle).not.toBeChecked()
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
})

it('enableSwitch_published_noHintDescription', async () => {
  // WP-3044: 게시 버전이 있으면 이유 글도 설명 연결도 없다.
  renderWorkflow()
  const toggle = await screen.findByRole('switch', { name: '워크플로우 사용' })
  expect(toggle).not.toHaveAttribute('aria-describedby')
  expect(screen.queryByText('게시하면 켤 수 있습니다')).not.toBeInTheDocument()
})

it('enableSwitch_nonManager_readOnlyBadgeWithoutSwitch', async () => {
  renderWorkflow({ manager: false })
  expect(await screen.findByText('사용 안 함')).toBeVisible()
  expect(screen.queryByRole('switch')).not.toBeInTheDocument()
})

it('enableSwitch_nonManager_enabledShowsInUse', async () => {
  renderWorkflow({ manager: false })
  server.use(http.get('/api/v1/workflows/42', () => HttpResponse.json({ ...workflowDetail, enabled: true })))
  expect(await screen.findByText('사용 중')).toBeVisible()
  expect(screen.queryByRole('switch')).not.toBeInTheDocument()
})

/** 첫 게시 — 게시 버전 없는 43 번을 열고 게시 대화상자까지 간다. 게시 뒤 다시 읽는 버전 조회도 목으로 준다. */
async function openFirstPublishDialog() {
  renderWorkflow({ multiple: true, search: '?workflow=43&view=yaml' })
  server.use(
    http.post('/api/v1/workflows/validate', () => HttpResponse.json({ problems: [] })),
    http.get('/api/v1/workflows/43/versions', () => HttpResponse.json([])),
    http.get('/api/v1/workflows/43/versions/1', () => HttpResponse.json({ versionNo: 1, sourceYaml: 'name: 다른 초안', model: { nodes: [] } })),
  )
  await workflowYamlBox()
  const open = screen.getByRole('button', { name: '게시' })
  await waitFor(() => expect(open).toBeEnabled())
  fireEvent.click(open)
  return screen.getByRole('dialog')
}

it('publishDialog_firstPublish_checkboxDefaultsOnAndSendsEnableTrue', async () => {
  const bodies: unknown[] = []
  server.use(http.post('/api/v1/workflows/43/publish', async ({ request }) => {
    bodies.push(await request.json())
    return HttpResponse.json({ versionNo: 1, runningRunsOnOlderVersions: 0 })
  }))
  const dialog = await openFirstPublishDialog()
  expect(within(dialog).getByRole('checkbox', { name: '게시하고 바로 사용' })).toBeChecked()
  fireEvent.click(within(dialog).getByRole('button', { name: '게시' }))
  await waitFor(() => expect(bodies).toEqual([{ expectedDraftUpdatedAt: draftTime, enable: true, expectedActiveVersionNo: 0 }]))
})

it('publishDialog_firstPublish_uncheckedDoesNotEnable', async () => {
  const bodies: unknown[] = []
  server.use(http.post('/api/v1/workflows/43/publish', async ({ request }) => {
    bodies.push(await request.json())
    return HttpResponse.json({ versionNo: 1, runningRunsOnOlderVersions: 0 })
  }))
  const dialog = await openFirstPublishDialog()
  fireEvent.click(within(dialog).getByRole('checkbox', { name: '게시하고 바로 사용' }))
  fireEvent.click(within(dialog).getByRole('button', { name: '게시' }))
  await waitFor(() => expect(bodies).toHaveLength(1))
  // 체크를 풀면 enable:false 를 명시해 보낸다(첫 게시의 선택을 서버에 그대로 전한다).
  expect(bodies).toEqual([{ expectedDraftUpdatedAt: draftTime, enable: false, expectedActiveVersionNo: 0 }])
})

it('publishDialog_firstPublish_overlapShowsMessageNotDraftConflict', async () => {
  server.use(http.post('/api/v1/workflows/43/publish', () => HttpResponse.json({
    message: "시작 조건이 '다른 흐름' 과 겹칩니다.", errors: { code: 'WORKFLOW_START_CONDITION_OVERLAP' },
  }, { status: 409 })))
  const dialog = await openFirstPublishDialog()
  fireEvent.click(within(dialog).getByRole('button', { name: '게시' }))
  expect(await screen.findByText("시작 조건이 '다른 흐름' 과 겹칩니다.")).toBeVisible()
  expect(screen.queryByRole('button', { name: '최신 초안 불러오기' })).not.toBeInTheDocument()
})

// WP-3071 — 게시 충돌 409 는 초안 충돌 배너가 아니라 서버 안내로 보인다
it('publishDialog_publishConflict_showsServerMessageNotDraftConflict', async () => {
  const message = '그사이 다른 게시가 먼저 끝났습니다. 새로 불러온 뒤 다시 확인해 주세요.'
  server.use(http.post('/api/v1/workflows/43/publish', () => HttpResponse.json({
    message, errors: { code: 'WORKFLOW_PUBLISH_CONFLICT' },
  }, { status: 409 })))
  const dialog = await openFirstPublishDialog()
  fireEvent.click(within(dialog).getByRole('button', { name: '게시' }))
  expect(await screen.findByText(message)).toBeVisible()
  expect(screen.queryByText(/다른 곳에서 초안이 바뀌었습니다/)).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '최신 초안 불러오기' })).not.toBeInTheDocument()
})

it('publishDialog_withPublishedVersion_noCheckboxAndNoEnableInBody', async () => {
  renderWorkflow()
  const bodies: unknown[] = []
  server.use(
    http.get('/api/v1/workflows/42/versions/2', () => HttpResponse.json({ versionNo: 2, sourceYaml: 'name: 게시본과 다른 원문', model: { nodes: [] } })),
    http.post('/api/v1/workflows/42/publish', async ({ request }) => {
      bodies.push(await request.json())
      return HttpResponse.json({ versionNo: 3, runningRunsOnOlderVersions: 0 })
    }),
  )
  const open = await screen.findByRole('button', { name: '게시' })
  await waitFor(() => expect(open).toBeEnabled())
  fireEvent.click(open)
  const dialog = screen.getByRole('dialog')
  expect(within(dialog).queryByRole('checkbox')).not.toBeInTheDocument()
  await waitFor(() => expect(within(dialog).getByRole('button', { name: '게시' })).toBeEnabled())
  fireEvent.click(within(dialog).getByRole('button', { name: '게시' }))
  await waitFor(() => expect(bodies).toEqual([{ expectedDraftUpdatedAt: draftTime, expectedActiveVersionNo: 2 }]))
})

// WP-3071 — 게시 응답을 기다리는 동안 게시 단추를 연타해도 요청은 한 번만 가고, 단추는 잠긴다
it('publishDialog_doubleClick_sendsSinglePublishRequest', async () => {
  const publishRequest = vi.fn()
  server.use(http.post('/api/v1/workflows/43/publish', async () => {
    publishRequest()
    await delay(200)
    return HttpResponse.json({ versionNo: 1, runningRunsOnOlderVersions: 0 })
  }))
  const dialog = await openFirstPublishDialog()
  const button = within(dialog).getByRole('button', { name: '게시' })
  // 같은 틱의 두 번 클릭 — fireEvent 는 매번 다시 그려 두 번째가 disabled 에 막히므로 한 act 안에서 보낸다
  act(() => {
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
  await waitFor(() => expect(within(dialog).getByRole('button', { name: '게시 중…' })).toBeDisabled())
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  expect(publishRequest).toHaveBeenCalledTimes(1)
})

// WP-3071 — 확인 창을 열 때 본 활성 버전 번호를 함께 보낸다(없으면 0)
it('publish_sendsSeenActiveVersionNo', async () => {
  renderWorkflow()
  const bodies: unknown[] = []
  server.use(
    http.get('/api/v1/workflows/42/versions/2', () => HttpResponse.json({ versionNo: 2, sourceYaml: 'name: 게시본과 다른 원문', model: { nodes: [] } })),
    http.post('/api/v1/workflows/42/publish', async ({ request }) => {
      bodies.push(await request.json())
      return HttpResponse.json({ versionNo: 3, runningRunsOnOlderVersions: 0 })
    }),
  )
  const open = await screen.findByRole('button', { name: '게시' })
  await waitFor(() => expect(open).toBeEnabled())
  fireEvent.click(open)
  const dialog = screen.getByRole('dialog')
  await waitFor(() => expect(within(dialog).getByRole('button', { name: '게시' })).toBeEnabled())
  fireEvent.click(within(dialog).getByRole('button', { name: '게시' }))
  await waitFor(() => expect(bodies).toHaveLength(1))
  expect((bodies[0] as { expectedActiveVersionNo: number }).expectedActiveVersionNo).toBe(2)
})

// WP-2133 리뷰 후속 — 변경 없음 상태에서 사용 스위치를 켜고 끄는(busy) 동안에도 게시 사유 감싸개(역할·Tab 정지·이름)가 그대로 남는다
it('publish_noChanges_reasonStaysWhileEnableToggleBusy', async () => {
  renderWorkflow()
  const pending = gate()
  const bodies = enabledWorkflow(async () => {
    await pending.promise
    return HttpResponse.json({ ...workflowDetail, enabled: false })
  })
  server.use(http.post('/api/v1/workflows/validate', () => HttpResponse.json({ problems: [] })))
  const toggle = await screen.findByRole('switch', { name: '워크플로우 사용' })
  await waitFor(() => expect(toggle).toBeChecked())
  await waitFor(() => expect(screen.getByRole('button', { name: BLOCKED_PUBLISH })).toHaveAttribute('aria-disabled', 'true'))
  await userEvent.click(toggle)
  const dialog = await screen.findByRole('dialog')
  await userEvent.click(within(dialog).getByRole('button', { name: '끄기' }))
  // 쓰기 응답을 붙잡아 둔 동안(busy) — 스위치는 잠기지만 게시 감싸개는 사유를 그대로 둔다
  await waitFor(() => expect(bodies).toEqual([{ enabled: false }]))
  await waitFor(() => expect(screen.getByRole('switch', { name: '워크플로우 사용' })).toHaveAttribute('aria-busy', 'true'))
  const wrapper = screen.getByRole('button', { name: BLOCKED_PUBLISH })
  expect(wrapper).toHaveAttribute('aria-disabled', 'true')
  expect(wrapper).toHaveAttribute('tabindex', '0')
  expect(wrapper).toHaveAttribute('aria-label', BLOCKED_PUBLISH)
  pending.release()
  await waitFor(() => expect(screen.getByRole('switch', { name: '워크플로우 사용' })).not.toBeChecked())
  expect(screen.getByRole('button', { name: BLOCKED_PUBLISH })).toHaveAttribute('tabindex', '0')
})

// WP-2133 리뷰 후속 — 검사 중 배지가 지난 결과의 ERROR 를 보이는 동안에는 변경 없음 사유를 달지 않는다(오류 배지 옆에 「바꾼 내용이 없다」가 함께 뜨지 않게)
it('publish_noChanges_staleErrorBadgeWhileChecking_hidesReason', async () => {
  renderWorkflow()
  const hold = gate()
  onTestFinished(() => hold.release())
  // 서버 초안은 게시본과 다르고 ERROR 진단을 가진다 — 편집기에 게시본 원문을 다시 넣으면 변경은 0 이지만 검사 응답 전까지 배지는 초안 진단(ERROR)이다
  server.use(
    http.get('/api/v1/workflows/42', () => HttpResponse.json({ ...workflowDetail, draftYaml: 'name: 초안 오류', draftProblems: [workflowProblem] })),
    http.post('/api/v1/workflows/validate', async () => {
      await hold.promise
      return HttpResponse.json({ problems: [] })
    }),
  )
  await workflowYamlBox()
  await waitFor(() => expect(readWorkflowYaml()).toBe('name: 초안 오류'))
  await typeWorkflowYaml(originalYaml)
  // 검사 중 — 게시는 막히지만 오류 배지와 어긋나는 변경 없음 사유(감싸개)는 없다
  await waitFor(() => expect(screen.getByRole('button', { name: '게시' })).toBeDisabled())
  expect(screen.queryByRole('button', { name: BLOCKED_PUBLISH })).not.toBeInTheDocument()
  // 검사가 오류 없이 끝나면 변경 없음 사유가 돌아온다
  hold.release()
  expect(await screen.findByRole('button', { name: BLOCKED_PUBLISH })).toHaveAttribute('aria-disabled', 'true')
})

// WP-2178 리뷰 — 처음 열 때 폭을 처음 재며 좁은 배치가 되는 것은 머리 기준 폭을 넘나든 것이 아니다. 사용자가 아무것도 안 했는데 보기 탭으로 포커스를 가져가지 않는다.
it('narrow_firstMeasure_doesNotMoveFocus', async () => {
  stubChartResize(390, 800)
  onTestFinished(() => { vi.unstubAllGlobals() })
  renderWorkflow()
  await screen.findByTestId('workflow-header-main')
  await workflowYamlBox()
  expect(screen.getByRole('tab', { name: 'YAML' })).not.toHaveFocus()
  expect(document.body).toHaveFocus()
})

/**
 * 폭을 테스트 중에 바꿀 수 있는 가짜 ResizeObserver(WP-2178 리뷰) — observe 때 지금 폭을 알리고, 돌려준 resizeTo 로 바꾼 폭을
 * 지켜보는 모든 대상에 다시 알린다(머리 기준 폭을 넘나드는 창 줄이기를 흉내 낸다).
 */
function stubResizableWidth(initialWidth: number, height = 800) {
  let width = initialWidth
  const observers = new Set<{ cb: ResizeObserverCallback; targets: Element[]; self: ResizeObserver }>()
  vi.stubGlobal(
    'ResizeObserver',
    class {
      private entry: { cb: ResizeObserverCallback; targets: Element[]; self: ResizeObserver }
      constructor(cb: ResizeObserverCallback) {
        this.entry = { cb, targets: [], self: this as unknown as ResizeObserver }
        observers.add(this.entry)
      }
      observe(target: Element) {
        this.entry.targets.push(target)
        this.entry.cb([{ target, contentRect: { width, height } } as unknown as ResizeObserverEntry], this.entry.self)
      }
      unobserve() {}
      disconnect() {
        observers.delete(this.entry)
      }
    },
  )
  onTestFinished(() => { vi.unstubAllGlobals() })
  return (next: number) => {
    width = next
    act(() => {
      observers.forEach((o) => o.targets.forEach((target) => o.cb([{ target, contentRect: { width, height } } as unknown as ResizeObserverEntry], o.self)))
    })
  }
}

// WP-2178 리뷰 — 넘나들기 전부터 포커스가 body 였으면(아무것도 안 누름·캔버스 빈 곳 클릭) 창 폭만 바꿔도 보기 탭이 포커스를 가져가지 않는다.
it('narrowCrossing_bodyFocus_doesNotMoveFocus', async () => {
  const resizeTo = stubResizableWidth(1200)
  renderWorkflow()
  await workflowYamlBox()
  expect(screen.queryByTestId('workflow-header-main')).not.toBeInTheDocument()
  expect(document.body).toHaveFocus()
  resizeTo(900)
  await screen.findByTestId('workflow-header-main')
  expect(screen.getByRole('tab', { name: 'YAML' })).not.toHaveFocus()
  expect(document.body).toHaveFocus()
})

// WP-3568 — 「＋」에 있던 초점은 새 머리의 「＋」가 이어받는다(다른 단추는 아래처럼 보기 탭으로 간다).
it('narrowCrossing_focusOnCreate_staysOnCreate', async () => {
  const resizeTo = stubResizableWidth(1200)
  renderWorkflow()
  await workflowYamlBox()
  act(() => { screen.getByRole('button', { name: '워크플로우 만들기' }).focus() })
  resizeTo(900)
  await screen.findByTestId('workflow-header-main')
  expect(screen.getByRole('button', { name: '워크플로우 만들기' })).toHaveFocus()
})

// WP-3326 — 「⋯」에 있던 초점도 머리가 다시 그려지며 떨어지므로 선택된 보기 탭으로 옮긴다.
it('narrowCrossing_focusOnMenu_movesFocusToActiveTab', async () => {
  const resizeTo = stubResizableWidth(1200)
  renderWorkflow()
  await workflowYamlBox()
  act(() => { screen.getByRole('button', { name: '워크플로우 메뉴' }).focus() })
  resizeTo(900)
  await screen.findByTestId('workflow-header-main')
  await waitFor(() => expect(screen.getByRole('tab', { name: 'YAML' })).toHaveFocus())
})

// WP-2178·WP-3326 — 좁은 폭(탭 루트 폭 < 1000): 머리 세 줄·바닥 저장 줄. 가짜 ResizeObserver 로 폭을 390 으로 알린다.
it('narrow_headerThreeRows', async () => {
  stubChartResize(390, 800)
  onTestFinished(() => { vi.unstubAllGlobals() })
  renderWorkflow()
  const main = await screen.findByTestId('workflow-header-main')
  const status = screen.getByTestId('workflow-header-status')
  const views = screen.getByTestId('workflow-header-views')
  expect(within(main).getByRole('combobox', { name: '워크플로우 선택' })).toBeInTheDocument()
  expect(within(main).getByRole('button', { name: '워크플로우 만들기' })).toBeInTheDocument()
  expect(within(main).getByRole('button', { name: '워크플로우 메뉴' })).toBeInTheDocument()
  expect(within(main).queryByRole('switch')).not.toBeInTheDocument()
  expect(within(status).getByRole('switch', { name: '워크플로우 사용' })).toBeInTheDocument()
  expect(within(views).getByRole('tablist', { name: '워크플로우 보기' })).toBeInTheDocument()
  expect(within(main).queryByRole('tablist')).not.toBeInTheDocument()
  // 트리거 높이는 40px(h-10)을 직접 준다 — 목록 h-10 만으로는 트리거가 h-full 로 34px 이라(WP-3124) 40px 목표에 못 미친다
  const triggers = within(views).getAllByRole('tab')
  expect(triggers).toHaveLength(4)
  triggers.forEach((tab) => {
    expect(tab).toHaveClass('h-10', 'flex-1')
    expect(tab).not.toHaveClass('h-[calc(100%-1px)]')
  })
})

// 머리 줄 기준은 1000 — 게시본이 있는 가장 긴 한 줄 머리가 약 986px 를 필요로 한다(WP-3326).
it('narrow_headerSwitchesToThreeRowsBelow1000', async () => {
  stubChartResize(999, 800)
  onTestFinished(() => { vi.unstubAllGlobals() })
  renderWorkflow()
  expect(await screen.findByTestId('workflow-header-main')).toBeInTheDocument()
})

it('wide_headerOneLineAt1000', async () => {
  stubChartResize(1000, 800)
  onTestFinished(() => { vi.unstubAllGlobals() })
  renderWorkflow()
  await screen.findByRole('tablist', { name: '워크플로우 보기' })
  expect(screen.queryByTestId('workflow-header-main')).not.toBeInTheDocument()
})

it('narrow_bottomBarOnlyWhenPublishable', async () => {
  stubChartResize(390, 800)
  onTestFinished(() => { vi.unstubAllGlobals() })
  renderWorkflow()
  await screen.findByTestId('workflow-header-main')
  // 게시본이 있고 고친 것이 없다 — 바닥 줄 없음
  // (게시본 원문을 불러오는 동안은 변경 수를 몰라 바닥 줄이 잠깐 있을 수 있다 — 확인이 끝나면 사라진다)
  await waitFor(() => expect(screen.queryByTestId('workflow-bottom-bar')).not.toBeInTheDocument())
  await workflowYamlBox()
  // 고치면 바닥 줄에 되돌리기·초안 저장·게시와 변경 상태가 선다(상태 span 은 한 곳에만)
  await typeWorkflowYaml('name: 정리\nnodes:\n  review: {}\n  extra: {}')
  const bar = await screen.findByTestId('workflow-bottom-bar')
  expect(within(bar).getByRole('button', { name: '되돌리기' })).toBeInTheDocument()
  expect(within(bar).getByRole('button', { name: '초안 저장' })).toBeInTheDocument()
  expect(within(bar).getByRole('button', { name: '게시' })).toBeInTheDocument()
  // 변경 알림은 머리의 sr-only 하나뿐 — 바닥 줄에는 상태 글자가 없다
  expect(screen.getAllByTestId('workflow-change-live')).toHaveLength(1)
  expect(within(bar).queryByTestId('workflow-change-live')).not.toBeInTheDocument()
  expect(within(bar).queryByText(/게시 안 한 변경/)).not.toBeInTheDocument()
})

// WP-2178 — 좁은 폭의 바닥 줄은 게시본과 같아지면 사라진다. 키보드로 되돌리면 포커스가 body 로 떨어지지 않고 다음 대상(사용 스위치)으로 간다(WP-2133).
it('narrow_keyboardRevert_barVanishes_focusMovesToSwitch', async () => {
  stubChartResize(390, 800)
  onTestFinished(() => { vi.unstubAllGlobals() })
  renderWorkflow()
  server.use(http.post('/api/v1/workflows/validate', () => HttpResponse.json({ problems: [] })))
  await workflowYamlBox()
  await waitFor(() => expect(screen.queryByTestId('workflow-bottom-bar')).not.toBeInTheDocument())
  mockFocusVisible(true)
  await typeWorkflowYaml('name: 변경 있음')
  const revert = await screen.findByRole('button', { name: '되돌리기' })
  act(() => revert.focus())
  fireEvent.click(revert)
  await waitFor(() => expect(screen.queryByTestId('workflow-bottom-bar')).not.toBeInTheDocument())
  expect(screen.getByRole('switch', { name: '워크플로우 사용' })).toHaveFocus()
})

// WP-2178 코드 리뷰 후속 — 좁은 폭에서 게시가 끝나면 바닥 줄(과 게시 단추)이 사라지므로 포커스가 body 로 떨어지지 않고 사용 스위치로 간다.
it('narrow_publishDone_barVanishes_focusMovesToSwitch', async () => {
  stubChartResize(390, 800)
  onTestFinished(() => { vi.unstubAllGlobals() })
  renderWorkflow()
  let latest: typeof workflowDetail = workflowDetail
  server.use(
    http.post('/api/v1/workflows/validate', () => HttpResponse.json({ problems: [] })),
    http.put('/api/v1/workflows/42/draft', () => {
      latest = { ...workflowDetail, draftYaml: 'name: 변경 있음', draftUpdatedAt: nextDraftTime }
      return HttpResponse.json({ draftUpdatedAt: nextDraftTime, problems: [] })
    }),
    http.get('/api/v1/workflows/42', () => HttpResponse.json(latest)),
    http.post('/api/v1/workflows/42/publish', () => {
      latest = { ...latest, activeVersion: { no: 3, createdAt: nextDraftTime, createdBy: null } }
      return HttpResponse.json({ versionNo: 3, runningRunsOnOlderVersions: 0 })
    }),
    http.get('/api/v1/workflows/42/versions/3', () => HttpResponse.json({ versionNo: 3, sourceYaml: 'name: 변경 있음', model: { nodes: [] } })),
  )
  await workflowYamlBox()
  await waitFor(() => expect(screen.queryByTestId('workflow-bottom-bar')).not.toBeInTheDocument())
  mockFocusVisible(true)
  await typeWorkflowYaml('name: 변경 있음')
  const bar = await screen.findByTestId('workflow-bottom-bar')
  const publish = await within(bar).findByRole('button', { name: '게시' })
  await waitFor(() => expect(publish).toBeEnabled())
  act(() => publish.focus())
  fireEvent.click(publish)
  const dialog = await screen.findByRole('dialog')
  await waitFor(() => expect(within(dialog).getByRole('button', { name: '게시' })).toBeEnabled())
  fireEvent.click(within(dialog).getByRole('button', { name: '게시' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  await waitFor(() => expect(screen.queryByTestId('workflow-bottom-bar')).not.toBeInTheDocument())
  await waitFor(() => expect(screen.getByRole('switch', { name: '워크플로우 사용' })).toHaveFocus())
})

// WP-2178 — 좁은 폭에서도 role="status" 라이브 영역이 늘 마운트돼 있고(하나만), 변경 0→N 을 같은 요소가 알린다.
it('narrow_liveStatus_alwaysMounted_updatesWithChanges', async () => {
  stubChartResize(390, 800)
  onTestFinished(() => { vi.unstubAllGlobals() })
  renderWorkflow()
  await workflowYamlBox()
  await waitFor(() => expect(screen.queryByTestId('workflow-bottom-bar')).not.toBeInTheDocument())
  const status = screen.getByTestId('workflow-change-live')
  expect(status).toHaveAttribute('role', 'status')
  await waitFor(() => expect(status).toHaveTextContent('변경 없음'))
  await typeWorkflowYaml('name: 정리\nnodes:\n  review: {}\n  extra: {}')
  await screen.findByTestId('workflow-bottom-bar')
  // 바닥 줄이 생겨도 같은 요소가 남아 갱신된다
  expect(screen.getByTestId('workflow-change-live')).toBe(status)
  // 바닥 줄의 보이는 상태는 role=status 가 아니다(같은 말을 두 번 읽지 않게)
  expect(within(screen.getByTestId('workflow-bottom-bar')).queryByRole('status')).not.toBeInTheDocument()
  await waitFor(() => expect(status).toHaveTextContent(/^게시 안 한 변경 \d+$/))
})

it('narrow_unpublishedWorkflow_bottomBarHasPublish', async () => {
  stubChartResize(390, 800)
  onTestFinished(() => { vi.unstubAllGlobals() })
  renderWorkflow({ handlers: [unpublishedDetail] })
  // 변경 수가 정해진 뒤에 본다 — 「변경 확인 중」에는 게시본이 있어도 바닥 줄이 잠깐 뜬다
  await waitFor(() => expect(screen.getByTestId('workflow-change-live')).toHaveTextContent(/^게시 안 한 변경 \d+$/))
  expect(within(await screen.findByTestId('workflow-bottom-bar')).getByRole('button', { name: '게시' })).toBeInTheDocument()
})

it('narrow_readOnly_noBottomBar', async () => {
  stubChartResize(390, 800)
  onTestFinished(() => { vi.unstubAllGlobals() })
  renderWorkflow({ manager: false, handlers: [unpublishedDetail] })
  // 게시본 없음이 화면에 닿은 뒤에 본다 — 불러오는 중에는 바닥 줄이 늘 없다
  await screen.findByText('아직 게시한 버전이 없습니다')
  // 좁은 배치로 바뀐 뒤에 본다 — 폭은 첫 그리기 뒤에 정해지고, 넓은 배치에는 바닥 줄이 원래 없다
  await screen.findByTestId('workflow-header-main')
  expect(screen.queryByTestId('workflow-bottom-bar')).not.toBeInTheDocument()
})

it('wide_noBottomBar_singleRowHeader', async () => {
  renderWorkflow()
  await screen.findByRole('tab', { name: '그래프' })
  expect(screen.queryByTestId('workflow-bottom-bar')).not.toBeInTheDocument()
  expect(screen.queryByTestId('workflow-header-views')).not.toBeInTheDocument()
  expect(screen.getAllByTestId('workflow-change-live')).toHaveLength(1)
})

it('WP-2238: run-counts 를 못 읽으면 보기 탭 「실행 N」은 버전 요약 합계(4)로 대신 보인다', async () => {
  renderWorkflow({})
  server.use(http.get('/api/v1/workflows/:id/run-counts', () => new HttpResponse(null, { status: 500 })))
  expect(await screen.findByRole('tab', { name: '실행 4' })).toBeVisible()
})

it('WP-2238: 보기 탭 「실행 N」은 버전별 합계(4)가 아니라 실행 목록 머리와 같은 run-counts 활성 합계(3)를 보인다', async () => {
  // 버전 요약(activeRuns 합 4)과 run-counts(RUNNING 2 + WAITING 1)가 어긋난 상황 — 탭은 run-counts 를 따라야 한다.
  renderWorkflow({})
  server.use(http.get('/api/v1/workflows/:id/run-counts', () => HttpResponse.json({
    counts: {}, byStatus: { RUNNING: 2, WAITING: 1, SUSPENDED: 0, COMPLETED: 5, CANCELED: 0 },
  })))
  expect(await screen.findByRole('tab', { name: '실행 3' })).toBeVisible()
  expect(screen.queryByRole('tab', { name: '실행 4' })).not.toBeInTheDocument()
})

// WP-2473 — 역할 구성원 지정·해제(별도 PUT /assignments)는 서버의 「담당 지정 없음」 검사 결과를 바꾼다. 저장 뒤 검사 결과를 다시 받아야 한다.
const ROLE_YAML = 'schema: genia/workflow@1\nname: 정리\nroles:\n  tester: { name: 테스터 }\nnodes:\n  review: { type: agent_task, name: 살펴보기, role: tester }'
const MISSING_MESSAGE = "역할 'tester' 은(는) 노드가 쓰는데 담당 지정이 한 명도 없습니다"
const assignmentMissing = { severity: 'ERROR' as const, code: 'ASSIGNMENT_MISSING', message: MISSING_MESSAGE, line: 1, column: 1, nodeKey: null }
const tester = { id: 3, username: 'lee', name: '이기획', active: true }
const emptyRole = { key: 'tester', name: '테스터', users: [] as typeof tester[], unused: false }
const filledRole = { ...emptyRole, users: [tester] }
type WorkflowProblemList = (typeof assignmentMissing)[]

/**
 * 상세·지정표·구성원 응답을 돌려 가며 지정 저장 흐름을 만든다 — detail 은 호출 순서대로 응답 목록을 쓰고 마지막 것을 반복한다.
 * 핸들러는 renderWorkflow({ handlers }) 로 그리기 전에 등록한다 — 첫 GET 이 기본 목으로 가지 않게(호출 수 단언이 순서에 기대지 않게).
 */
function assignmentFlow({ details, assigned = false, putStatus }: { details: WorkflowProblemList[]; assigned?: boolean; putStatus?: number }) {
  const calls = { detail: 0, validate: 0, assignments: 0 }
  let current = assigned
  const handlers: RequestHandler[] = [
    http.get('/api/v1/workflows/42', () => {
      const problems = details[Math.min(calls.detail, details.length - 1)]
      calls.detail += 1
      return HttpResponse.json({ ...workflowDetail, draftYaml: ROLE_YAML, draftProblems: problems })
    }),
    http.get('/api/v1/projects/WP/members', () => HttpResponse.json([
      { userId: 3, username: 'lee', name: '이기획', kind: 'HUMAN', role: 'MEMBER', createdAt: null },
    ])),
    http.get('/api/v1/workflows/42/assignments', () => {
      calls.assignments += 1
      return HttpResponse.json({ roles: [current ? filledRole : emptyRole], nodes: [], warnings: [] })
    }),
    http.put('/api/v1/workflows/42/assignments', () => {
      if (putStatus) return HttpResponse.json({ code: 'X', message: '실패' }, { status: putStatus })
      current = !current
      return HttpResponse.json({ roles: [current ? filledRole : emptyRole], nodes: [], warnings: [] })
    }),
  ]
  return { calls, handlers }
}

/** 그래프 보기에서 워크플로우 서랍을 열고 「테스터」 역할을 펼친다. */
async function openTesterRole() {
  const drawer = await openWorkflowDrawer()
  const head = (await within(drawer).findAllByRole('button', { name: /테스터/ })).find((b) => b.hasAttribute('aria-expanded'))!
  await userEvent.click(head)
  return drawer
}

it('편집 없이 역할 구성원을 지정하면 상세를 다시 받아 문제 목록이 바뀐다', async () => {
  const { calls, handlers } = assignmentFlow({ details: [[assignmentMissing], []] })
  renderWorkflow({ search: '?view=graph', handlers })
  const drawer = await openTesterRole()
  expect(await within(drawer).findByText(MISSING_MESSAGE)).toBeVisible()
  expect(calls.detail).toBe(1)

  await userEvent.click(within(drawer).getByRole('button', { name: '+ 구성원' }))
  await userEvent.click(within(screen.getByRole('listbox')).getByText('이기획'))

  await waitFor(() => expect(screen.queryByText(MISSING_MESSAGE)).not.toBeInTheDocument())
  expect(calls.detail).toBeGreaterThanOrEqual(2)
})

it('역할 구성원을 빼면 상세를 다시 받아 오류가 다시 생긴다', async () => {
  const { calls, handlers } = assignmentFlow({ details: [[], [assignmentMissing]], assigned: true })
  renderWorkflow({ search: '?view=graph', handlers })
  const drawer = await openTesterRole()
  await userEvent.click(await within(drawer).findByRole('button', { name: '이기획 빼기' }))

  expect(await screen.findByText(MISSING_MESSAGE)).toBeVisible()
  expect(calls.detail).toBeGreaterThanOrEqual(2)
  // 오류 문제가 보이는 동안에는 게시할 수 없다.
  expect(screen.getByRole('button', { name: '게시' })).toBeDisabled()
})

it('지정 저장이 실패하면 상세를 다시 받지 않는다', async () => {
  const { calls, handlers } = assignmentFlow({ details: [[assignmentMissing], []], putStatus: 500 })
  renderWorkflow({ search: '?view=graph', handlers })
  const drawer = await openTesterRole()
  await userEvent.click(within(drawer).getByRole('button', { name: '+ 구성원' }))
  const before = calls.assignments
  await userEvent.click(within(screen.getByRole('listbox')).getByText('이기획'))
  // 실패 처리(onError 의 지정표 다시 읽기)까지 끝난 뒤에 센다 — PUT 응답 전에 단언이 지나가 회귀를 놓치지 않게
  await waitFor(() => expect(calls.assignments).toBeGreaterThan(before))

  expect(calls.detail).toBe(1)
  expect(screen.getByText(MISSING_MESSAGE)).toBeVisible()
})

it('편집 중 역할 구성원을 지정하면 검증을 다시 불러 새 문제 목록을 보인다', async () => {
  const { calls, handlers } = assignmentFlow({ details: [[]] })
  const hold = gate()
  renderWorkflow({ search: '?view=graph', handlers: [...handlers, http.post('/api/v1/workflows/validate', async () => {
    calls.validate += 1
    if (calls.validate === 1) return HttpResponse.json({ problems: [assignmentMissing] })
    await hold.promise
    return HttpResponse.json({ problems: [] })
  })] })
  // 서랍의 「+ 역할」로 YAML 을 바꿔 편집(edit)을 만든다 — 이후 문제 목록은 검증 응답에서 온다.
  const drawer = await openTesterRole()
  await userEvent.click(within(drawer).getByRole('button', { name: '+ 역할' }))
  expect(await screen.findByText(MISSING_MESSAGE)).toBeVisible()
  expect(calls.validate).toBe(1)

  // 새로 더한 역할도 펼쳐져 「+ 구성원」이 둘이다 — 첫째가 「테스터」(YAML 순서)
  await userEvent.click(within(drawer).getAllByRole('button', { name: '+ 구성원' })[0])
  await userEvent.click(within(screen.getByRole('listbox')).getByText('이기획'))

  await waitFor(() => expect(calls.validate).toBeGreaterThanOrEqual(2))
  // 응답 전에는 지난 결과가 목록에 그대로 보이되 「지난 결과」로 표시돼 고치기 단추가 꺼진다(이미 고친 문제를 다시 누르지 않게)
  expect(screen.getByText(MISSING_MESSAGE)).toBeVisible()
  expect(screen.getByRole('button', { name: /검사 결과 .*\(지난 결과\)/ })).toBeInTheDocument()
  hold.release()
  await waitFor(() => expect(screen.queryByText(MISSING_MESSAGE)).not.toBeInTheDocument())
})

it('편집 중 지정 변경 전 검증이 실패했으면 다시 검증하는 동안 실패 안내를 함께 보이지 않는다', async () => {
  const { calls, handlers } = assignmentFlow({ details: [[]] })
  const hold = gate()
  renderWorkflow({ search: '?view=graph', handlers: [...handlers, http.post('/api/v1/workflows/validate', async () => {
    calls.validate += 1
    if (calls.validate === 1) return HttpResponse.json({ message: 'x' }, { status: 500 })
    await hold.promise
    return HttpResponse.json({ problems: [] })
  })] })
  const drawer = await openTesterRole()
  await userEvent.click(within(drawer).getByRole('button', { name: '+ 역할' }))
  expect((await screen.findAllByText('검증 결과를 불러오지 못했습니다.')).length).toBeGreaterThan(0)

  await userEvent.click(within(drawer).getAllByRole('button', { name: '+ 구성원' })[0])
  await userEvent.click(within(screen.getByRole('listbox')).getByText('이기획'))

  // 지정이 바뀐 뒤의 옛 실패는 지난 결과다 — 「검사 중」과 실패 안내가 함께 보이지 않는다
  await waitFor(() => expect(calls.validate).toBeGreaterThanOrEqual(2))
  expect(screen.queryByText('검증 결과를 불러오지 못했습니다.')).not.toBeInTheDocument()
  expect(screen.getAllByText('검증 중…').length).toBeGreaterThan(0)
  hold.release()
  // 새 응답(문제 없음)이 오면 검사 중이 끝나고 실패 안내도 돌아오지 않는다
  await waitFor(() => expect(screen.queryAllByText('검증 중…')).toHaveLength(0))
  expect(screen.queryByText('검증 결과를 불러오지 못했습니다.')).not.toBeInTheDocument()
})

it('지정표 첫 조회가 한 번 실패하면 재시도를 기다리지 않고 검증한다', async () => {
  let validates = 0
  renderWorkflow({ handlers: [
    http.get('/api/v1/workflows/42/assignments', () => HttpResponse.json({ message: 'x' }, { status: 500 })),
    http.post('/api/v1/workflows/validate', () => {
      validates += 1
      return HttpResponse.json({ problems: [askWarning] })
    }),
  ] })
  await typeWorkflowYaml('name: 하나\nnodes:\n  review: {}')
  expect(await screen.findByRole('button', { name: '검사 결과 경고 1' })).toBeVisible()
  expect(validates).toBe(1)
})

it('지정표를 받기 전에 편집을 시작하면 지정표가 온 뒤 한 번만 검증한다', async () => {
  const assignmentsGate = gate()
  let validates = 0
  renderWorkflow({ handlers: [
    http.get('/api/v1/workflows/42/assignments', async () => {
      await assignmentsGate.promise
      return HttpResponse.json({ roles: [], nodes: [], warnings: [] })
    }),
    http.post('/api/v1/workflows/validate', () => {
      validates += 1
      return HttpResponse.json({ problems: [askWarning] })
    }),
  ] })
  await typeWorkflowYaml('name: 하나\nnodes:\n  review: {}')
  // 부재 확인이라 고정 대기가 불가피하다 — 지연 검증(350ms)이 지나도 지정표 응답 전에는 검증을 부르지 않는다
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 500)) })
  expect(validates).toBe(0)

  assignmentsGate.release()
  expect(await screen.findByRole('button', { name: '검사 결과 경고 1' })).toBeVisible()
  expect(validates).toBe(1)
})

// 게시 토스트(WP-2491) — 이전 버전에 진행 중 실행이 있으면 「옮기기」 단추를 달고, 없으면 기존 문구.
async function publishWithRuns(runningRunsOnOlderVersions: number) {
  renderWorkflow()
  const toastSuccess = vi.spyOn(toast, 'success').mockImplementation(() => 1)
  onTestFinished(() => { toastSuccess.mockRestore() })
  server.use(
    http.get('/api/v1/workflows/42/versions/2', () => HttpResponse.json({ versionNo: 2, sourceYaml: 'name: 게시본과 다른 원문', model: { nodes: [] } })),
    http.post('/api/v1/workflows/42/publish', () => HttpResponse.json({ versionNo: 3, runningRunsOnOlderVersions })),
  )
  const openPublish = await screen.findByRole('button', { name: '게시' })
  await waitFor(() => expect(openPublish).toBeEnabled())
  fireEvent.click(openPublish)
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '게시' }))
  await waitFor(() => expect(toastSuccess).toHaveBeenCalled())
  return toastSuccess
}

it('publishToast_withOlderRuns_hasMigrateAction', async () => {
  const toastSuccess = await publishWithRuns(2)
  const [message, options] = toastSuccess.mock.calls[0]
  expect(message).toBe('버전 3 게시 완료 · 실행 2건이 이전 버전에서 진행 중')
  expect((options as { action: { label: string } }).action.label).toBe('옮기기')
})

it('publishToast_noOlderRuns_keepsPlainMessage', async () => {
  const toastSuccess = await publishWithRuns(0)
  expect(toastSuccess.mock.calls[0][0]).toBe('버전 3을 게시했습니다.')
})

it('publishToast_migrateAction_opensDialog', async () => {
  const toastSuccess = await publishWithRuns(2)
  server.use(http.post('/api/v1/workflows/42/runs/migrate', () => HttpResponse.json({ toVersionNo: 3, dryRun: true, migrated: [], rejected: [], remaining: 0 })))
  const action = (toastSuccess.mock.calls[0][1] as unknown as { action: { onClick: () => void } }).action
  act(() => action.onClick())
  expect(await screen.findByText('이전 버전 실행 옮기기')).toBeVisible()
  expect(screen.getByText(/버전 3을 따릅니다/)).toBeVisible()
})

it('publishToast_unmount_dismissesMigrateToast', async () => {
  await publishWithRuns(2)
  const dismiss = vi.spyOn(toast, 'dismiss').mockImplementation(() => 1)
  onTestFinished(() => { dismiss.mockRestore() })
  // 토스트를 띄운 컴포넌트가 사라지면 그 토스트(id 1)를 닫아 죽은 「옮기기」 단추를 남기지 않는다
  cleanup()
  expect(dismiss).toHaveBeenCalledWith(1)
})

it('publishToast_resolvesAfterUnmount_hasNoMigrateAction', async () => {
  renderWorkflow()
  const toastSuccess = vi.spyOn(toast, 'success').mockImplementation(() => 1)
  const dismiss = vi.spyOn(toast, 'dismiss').mockImplementation(() => 1)
  onTestFinished(() => { toastSuccess.mockRestore(); dismiss.mockRestore() })
  // 게시 응답을 붙잡아 두었다가 화면이 사라진 뒤에 돌려준다
  let release: () => void = () => {}
  const held = new Promise<void>((resolve) => { release = resolve })
  server.use(
    http.get('/api/v1/workflows/42/versions/2', () => HttpResponse.json({ versionNo: 2, sourceYaml: 'name: 게시본과 다른 원문', model: { nodes: [] } })),
    http.post('/api/v1/workflows/42/publish', async () => {
      await held
      return HttpResponse.json({ versionNo: 3, runningRunsOnOlderVersions: 2 })
    }),
  )
  const openPublish = await screen.findByRole('button', { name: '게시' })
  await waitFor(() => expect(openPublish).toBeEnabled())
  fireEvent.click(openPublish)
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '게시' }))
  cleanup()
  release()
  // 언마운트 뒤 도착한 게시 결과는 안내만 하고 누를 수 없는 「옮기기」 단추를 달지 않는다
  await waitFor(() => expect(toastSuccess).toHaveBeenCalled())
  expect(toastSuccess.mock.calls[0]).toEqual(['버전 3 게시 완료 · 실행 2건이 이전 버전에서 진행 중'])
})

// WP-3326 — 선택 상자·「+」 옆 「⋯」 메뉴, 이름 바꾸기 창, 진행 중 실행 삭제 거절 창

/** 머리(선택 상자·「+」 옆)의 「⋯」 단추 — 서랍 머리의 같은 이름 단추와 구별하려고 「+」의 다음 형제로 집는다 */
async function headerMenuButton() {
  // 상세를 읽기 전 임시 머리의 「+」는 버려지므로 매번 다시 집는다
  return waitFor(() => {
    const next = screen.getByRole('button', { name: '워크플로우 만들기' }).nextElementSibling
    expect(next).toHaveAccessibleName('워크플로우 메뉴')
    return next as HTMLElement
  })
}

/** 머리 「⋯」를 열어 항목을 고른다 — 연 「⋯」 단추를 돌려준다 */
async function chooseHeaderMenu(item: '이름 바꾸기' | '워크플로우 삭제') {
  const button = await headerMenuButton()
  await userEvent.click(button)
  await userEvent.click(await screen.findByRole('menuitem', { name: item }))
  return button
}

/** 이름 바꾸기 창을 열고 창·입력·저장 단추를 돌려준다 */
async function openRenameDialog() {
  const menu = await chooseHeaderMenu('이름 바꾸기')
  const dialog = await screen.findByRole('dialog', { name: '워크플로우 이름 바꾸기' })
  return {
    menu, dialog,
    input: within(dialog).getByRole('textbox', { name: '이름' }) as HTMLInputElement,
    save: within(dialog).getByRole('button', { name: '저장' }),
  }
}

/** 게시 이력 보기에 버전 행이 그려질 때까지 — 진행 중 실행 수(버전 목록)를 읽은 뒤에 삭제를 누르게 한다 */
async function versionsLoaded() {
  await screen.findAllByRole('button', { name: /초안으로 복원/ })
}

/** 버전별 진행 중 실행 수를 돌려주는 목록 응답 */
function versionRuns(...activeRuns: number[]) {
  return HttpResponse.json(activeRuns.map((runs, index) => ({
    versionNo: activeRuns.length - index, createdAt: draftTime, createdBy: null, activeRuns: runs,
  })))
}

it.each(['graph', 'yaml', 'runs', 'versions'])('workflowMenu_%s_sitsNextToCreate_withRenameThenDelete', async (view) => {
  stubChartResize(900, 800)
  onTestFinished(() => { vi.unstubAllGlobals() })
  renderWorkflow({ search: '?view=' + view, handlers: [http.get('/api/v1/workflows/42/runs', () => HttpResponse.json({ items: [], nextCursor: null }))] })
  await userEvent.click(await headerMenuButton())
  const items = await screen.findAllByRole('menuitem')
  expect(items.map((item) => item.textContent)).toEqual(['이름 바꾸기', '워크플로우 삭제'])
})

it('workflowMenu_unparsableDraftInGraphView_stillOpens', async () => {
  renderWorkflow({
    search: '?view=graph',
    handlers: [http.get('/api/v1/workflows/42', () => HttpResponse.json({ ...workflowDetail, draftYaml: 'nodes: [' }))],
  })
  await userEvent.click(await headerMenuButton())
  expect(await screen.findAllByRole('menuitem')).toHaveLength(2)
})

it('workflowMenu_nonManager_hidden', async () => {
  renderWorkflow({ manager: false })
  await screen.findByRole('tab', { name: 'YAML' })
  expect(screen.queryByRole('button', { name: '워크플로우 메뉴' })).not.toBeInTheDocument()
})

it('workflowMenu_detailLoadingAndFailed_hidden', async () => {
  const hold = gate()
  renderWorkflow({
    handlers: [http.get('/api/v1/workflows/42', async () => {
      await hold.promise
      return HttpResponse.json({ message: '서버 오류' }, { status: 500 })
    })],
  })
  expect(await screen.findByRole('combobox', { name: '워크플로우 선택' })).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '워크플로우 메뉴' })).not.toBeInTheDocument()
  hold.release()
  expect(await screen.findByText(/워크플로우를 불러오지 못했습니다/)).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '워크플로우 메뉴' })).not.toBeInTheDocument()
})

it('workflowMenu_disabledWhileSavingDraft_andOnConflict', async () => {
  const hold = gate()
  onTestFinished(() => hold.release())
  renderWorkflow({
    handlers: [http.put('/api/v1/workflows/42/draft', async () => {
      await hold.promise
      return HttpResponse.json({ errors: { code: 'WORKFLOW_DRAFT_CONFLICT' } }, { status: 409 })
    })],
  })
  const menu = await headerMenuButton()
  await typeWorkflowYaml('name: 바꿈')
  expect(menu).toBeEnabled()
  fireEvent.click(screen.getByRole('button', { name: '초안 저장' }))
  await waitFor(() => expect(menu).toBeDisabled())
  hold.release()
  expect(await screen.findByRole('button', { name: '최신 초안 불러오기' })).toBeInTheDocument()
  expect(menu).toBeDisabled()
})

it('rename_savesTrimmedName_updatesPickerBeforeListRefetch_returnsFocus', async () => {
  const hold = gate()
  onTestFinished(() => hold.release())
  renderWorkflow()
  const bodies: unknown[] = []
  let renamed = false
  server.use(
    http.patch('/api/v1/workflows/42', async ({ request }) => {
      bodies.push(await request.json())
      renamed = true
      return HttpResponse.json({ ...workflowDetail, name: '새 이름' })
    }),
    http.get('/api/v1/workflows/42', () => HttpResponse.json({ ...workflowDetail, name: renamed ? '새 이름' : '작업 정리' })),
    // 이름을 바꾼 뒤의 목록 재조회는 붙잡는다 — 선택 상자의 새 이름은 캐시를 고친 것이어야 한다
    http.get('/api/v1/projects/7/workflows', async () => {
      if (renamed) await hold.promise
      return HttpResponse.json([{ id: 42, name: renamed ? '새 이름' : '작업 정리', enabled: false, activeVersionNo: 2, draftChanged: false }])
    }),
  )
  const { menu, input, save } = await openRenameDialog()
  expect(input).toHaveValue('작업 정리')
  expect(input).toHaveAttribute('maxlength', '100')
  await waitFor(() => expect(input).toHaveFocus())
  expect([input.selectionStart, input.selectionEnd]).toEqual([0, '작업 정리'.length])
  // 그대로·빈칸·보이지 않는 글자만이면 저장할 것이 없다
  expect(save).toBeDisabled()
  for (const value of ['   ', '\u200B', ' 작업 정리 ']) {
    fireEvent.change(input, { target: { value } })
    expect(save).toBeDisabled()
  }
  fireEvent.change(input, { target: { value: ' 새 이름 ' } })
  await userEvent.click(save)
  expect(await screen.findByRole('option', { name: '새 이름' })).toBeInTheDocument()
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  await waitFor(() => expect(menu).toHaveFocus())
  expect(bodies).toEqual([{ name: '새 이름' }])
})

// 전체 선택은 창이 열릴 때 한 번만 — 다른 곳에 갔다 돌아와도 커서 자리를 잃지 않는다
it('rename_selectsNameOnOpenOnly', async () => {
  renderWorkflow()
  const { dialog, input } = await openRenameDialog()
  await waitFor(() => expect(input).toHaveFocus())
  expect([input.selectionStart, input.selectionEnd]).toEqual([0, input.value.length])
  input.setSelectionRange(2, 2)
  act(() => {
    within(dialog).getByRole('button', { name: '취소' }).focus()
    input.focus()
  })
  expect([input.selectionStart, input.selectionEnd]).toEqual([2, 2])
})

it('rename_keepsUnsavedYaml', async () => {
  renderWorkflow({ handlers: [http.patch('/api/v1/workflows/42', () => HttpResponse.json({ ...workflowDetail, name: '새 이름' }))] })
  await typeWorkflowYaml('name: 저장 안 한 글')
  const { input, save } = await openRenameDialog()
  fireEvent.change(input, { target: { value: '새 이름' } })
  await userEvent.click(save)
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  expect(readWorkflowYaml()).toBe('name: 저장 안 한 글')
})

it('rename_nameTaken_keepsDialogWithReason_clearedOnEdit', async () => {
  const message = '이 프로젝트에 같은 이름의 워크플로우가 이미 있습니다.'
  renderWorkflow({
    handlers: [http.patch('/api/v1/workflows/42', () => HttpResponse.json(
      { message, errors: { code: 'WORKFLOW_NAME_TAKEN' } }, { status: 400 },
    ))],
  })
  const { dialog, input, save } = await openRenameDialog()
  fireEvent.change(input, { target: { value: '겹침' } })
  await userEvent.click(save)
  const alert = await within(dialog).findByRole('alert')
  expect(alert).toHaveTextContent(message)
  expect(input).toHaveAttribute('aria-invalid', 'true')
  expect(input).toHaveAttribute('aria-describedby', alert.id)
  await waitFor(() => expect(input).toHaveFocus())
  fireEvent.change(input, { target: { value: '겹침2' } })
  expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument()
  expect(input).not.toHaveAttribute('aria-invalid')
})

it('rename_whileSaving_staysOpen_sendsOneRequest', async () => {
  const hold = gate()
  onTestFinished(() => hold.release())
  let requests = 0
  renderWorkflow({
    handlers: [http.patch('/api/v1/workflows/42', async () => {
      requests += 1
      await hold.promise
      return HttpResponse.json({ ...workflowDetail, name: '새 이름' })
    })],
  })
  const { dialog, input, save } = await openRenameDialog()
  fireEvent.change(input, { target: { value: '새 이름' } })
  // 다시 그리기 전에 두 번 제출해도 요청은 하나다
  act(() => {
    input.form!.requestSubmit()
    input.form!.requestSubmit()
  })
  await waitFor(() => expect(input).toBeDisabled())
  expect(save).toBeDisabled()
  expect(within(dialog).getByRole('button', { name: '취소' })).toBeDisabled()
  await userEvent.keyboard('{Escape}{Enter}{Enter}')
  fireEvent.click(within(dialog).getByRole('button', { name: '닫기' }))
  expect(screen.getByRole('dialog')).toBeInTheDocument()
  expect(requests).toBe(1)
  hold.release()
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
})

it('rename_composingEnter_doesNotSubmit', async () => {
  let requests = 0
  renderWorkflow({
    handlers: [http.patch('/api/v1/workflows/42', () => { requests += 1; return HttpResponse.json({ ...workflowDetail, name: '새 이름' }) })],
  })
  const { input } = await openRenameDialog()
  fireEvent.change(input, { target: { value: '새 이름' } })
  // 조합 중 Enter 는 기본 동작(form 암묵 제출)까지 막는다 — fireEvent 는 막혔으면 false 를 돌려준다
  expect(fireEvent.keyDown(input, { key: 'Enter', isComposing: true })).toBe(false)
  expect(fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 })).toBe(false)
  expect(requests).toBe(0)
  await userEvent.type(input, '{Enter}')
  await waitFor(() => expect(requests).toBe(1))
})

it('delete_activeRuns_showsBlockedDialog_andOpensRuns', async () => {
  stubChartResize(900, 800)
  onTestFinished(() => { vi.unstubAllGlobals() })
  let deletes = 0
  const { search } = renderWorkflow({
    search: '?view=versions',
    handlers: [
      http.get('/api/v1/workflows/42/versions', () => versionRuns(1, 1)),
      http.get('/api/v1/workflows/42/runs', () => HttpResponse.json({ items: [], nextCursor: null })),
      http.delete('/api/v1/workflows/42', () => { deletes += 1; return new HttpResponse(null, { status: 204 }) }),
    ],
  })
  await versionsLoaded()
  const menu = await chooseHeaderMenu('워크플로우 삭제')
  const dialog = await screen.findByRole('alertdialog', { name: '워크플로우를 삭제할 수 없습니다' })
  expect(dialog).toHaveTextContent('"작업 정리" 워크플로우에 진행 중인 실행이 2건 있어 삭제할 수 없습니다. 실행이 끝나거나 취소된 뒤 삭제해 주세요.')
  await userEvent.click(within(dialog).getByRole('button', { name: '실행 보기' }))
  await waitFor(() => expect(search()).toContain('view=runs'))
  await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument())
  await waitFor(() => expect(menu).toHaveFocus())
  expect(deletes).toBe(0)
})

it('delete_fromDrawer_activeRuns_showsSameBlockedDialog', async () => {
  renderWorkflow({ search: '?view=graph', handlers: [http.get('/api/v1/workflows/42/versions', () => versionRuns(1, 1))] })
  const drawer = await openWorkflowDrawer()
  const trigger = within(drawer).getByRole('button', { name: '워크플로우 메뉴' })
  await userEvent.click(trigger)
  await userEvent.click(await screen.findByRole('menuitem', { name: '워크플로우 삭제' }))
  const dialog = await screen.findByRole('alertdialog', { name: '워크플로우를 삭제할 수 없습니다' })
  expect(dialog).toHaveTextContent('진행 중인 실행이 2건 있어 삭제할 수 없습니다')
  await userEvent.click(within(dialog).getByRole('button', { name: '닫기' }))
  await waitFor(() => expect(trigger).toHaveFocus())
})

it.each([
  ['noActiveRuns', 2],
  ['neverPublished', null],
])('delete_%s_confirmsThenDeletesAndSelectsNext', async (_label, activeVersionNo) => {
  const { setSummaries } = renderWorkflow({ multiple: true, search: '?workflow=42&view=yaml' })
  let deletes = 0
  server.use(
    http.get('/api/v1/workflows/42', () => HttpResponse.json(activeVersionNo === null ? { ...workflowDetail, activeVersion: null } : workflowDetail)),
    http.get('/api/v1/workflows/42/versions', () => versionRuns(0, 0)),
    http.delete('/api/v1/workflows/42', () => {
      deletes += 1
      setSummaries([{ id: 43, name: '다른 워크플로우', enabled: false, activeVersionNo: null, draftChanged: false }])
      return new HttpResponse(null, { status: 204 })
    }),
  )
  await chooseHeaderMenu('워크플로우 삭제')
  const dialog = await screen.findByRole('alertdialog', { name: '워크플로우 삭제' })
  await userEvent.click(within(dialog).getByRole('button', { name: '삭제' }))
  await waitFor(() => expect(screen.getByRole('combobox', { name: '워크플로우 선택' })).toHaveValue('43'))
  await waitFor(() => expect(screen.getByRole('combobox', { name: '워크플로우 선택' })).toHaveFocus())
  expect(deletes).toBe(1)
})

it('delete_runCountUnknown_confirmsThenServerRejectsWithToast', async () => {
  const toastError = vi.spyOn(toast, 'error').mockImplementation(() => 1)
  onTestFinished(() => { toastError.mockRestore() })
  renderWorkflow({
    handlers: [
      http.get('/api/v1/workflows/42/versions', () => HttpResponse.json({ message: '서버 오류' }, { status: 500 })),
      http.delete('/api/v1/workflows/42', () => HttpResponse.json({ errors: { code: 'WORKFLOW_HAS_ACTIVE_RUNS' } }, { status: 409 })),
    ],
  })
  const menu = await chooseHeaderMenu('워크플로우 삭제')
  const dialog = await screen.findByRole('alertdialog', { name: '워크플로우 삭제' })
  await userEvent.click(within(dialog).getByRole('button', { name: '삭제' }))
  await waitFor(() => expect(toastError).toHaveBeenCalledWith(
    '진행 중인 실행이 있어 삭제할 수 없습니다', expect.objectContaining({ action: expect.objectContaining({ label: '실행 보기' }) }),
  ))
  await waitFor(() => expect(menu).toHaveFocus())
})

// 거절 창이 열린 동안 주기적으로 다시 읽어 글이 바뀐다. 건수가 0 이 되어도 확인 창으로 바뀌지 않는다 — 「실행 보기」를 누르려던 클릭이 「삭제」가 되지 않게(WP-3326)
it('delete_blocked_pollsWhileOpen_changesTextOnly_reopenShowsConfirm', async () => {
  // 주기 재조회(setInterval)만 가짜 시계로 돌린다 — 나머지 대기는 실제 시간
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  onTestFinished(() => { vi.useRealTimers() })
  let runs = 1
  let calls = 0
  renderWorkflow({
    search: '?view=versions',
    handlers: [http.get('/api/v1/workflows/42/versions', () => { calls += 1; return versionRuns(runs) })],
  })
  await versionsLoaded()
  // 창이 열리기 전에는 주기적으로 읽지 않는다
  const before = calls
  act(() => { vi.advanceTimersByTime(60_000) })
  expect(calls).toBe(before)
  const menu = await chooseHeaderMenu('워크플로우 삭제')
  const dialog = await screen.findByRole('alertdialog', { name: '워크플로우를 삭제할 수 없습니다' })
  const close = within(dialog).getByRole('button', { name: '닫기' })
  const showRuns = within(dialog).getByRole('button', { name: '실행 보기' })
  runs = 0
  act(() => { vi.advanceTimersByTime(30_000) })
  expect(await screen.findByRole('alertdialog', { name: '진행 중인 실행이 끝났습니다' })).toBe(dialog)
  expect(dialog).toHaveTextContent('"작업 정리" 워크플로우를 이제 삭제할 수 있습니다. 창을 닫고 「워크플로우 삭제」를 다시 눌러 주세요.')
  expect(dialog).not.toHaveTextContent('0건')
  // 단추는 같은 것이 같은 자리에 남고 「삭제」는 생기지 않는다
  expect(within(dialog).getAllByRole('button')).toEqual([close, showRuns])
  vi.useRealTimers()
  await userEvent.click(close)
  await waitFor(() => expect(menu).toHaveFocus())
  await chooseHeaderMenu('워크플로우 삭제')
  const confirm = await screen.findByRole('alertdialog', { name: '워크플로우 삭제' })
  await userEvent.click(within(confirm).getByRole('button', { name: '취소' }))
  await waitFor(() => expect(menu).toHaveFocus())
})

// 읽어 둔 건수가 낡았어도 다시 읽은 건수로 창을 정한다 — 읽는 동안에는 「삭제」가 잠긴 확인 창이 보인다(WP-3326 리뷰 후속)
it.each([
  ['finishedSince', 1, 0, '워크플로우 삭제'],
  ['startedSince', 0, 1, '워크플로우를 삭제할 수 없습니다'],
])('delete_%s_opensDialogByRecount', async (_label, stale, fresh, name) => {
  const hold = gate()
  onTestFinished(() => hold.release())
  let calls = 0
  renderWorkflow({
    search: '?view=versions',
    handlers: [http.get('/api/v1/workflows/42/versions', async () => {
      calls += 1
      if (calls === 1) return versionRuns(stale)
      await hold.promise
      return versionRuns(fresh)
    })],
  })
  await versionsLoaded()
  const menu = await chooseHeaderMenu('워크플로우 삭제')
  const checking = await screen.findByRole('alertdialog')
  expect(checking).toHaveAccessibleName('워크플로우 삭제')
  expect(within(checking).getByRole('button', { name: '삭제' })).toBeDisabled()
  hold.release()
  const dialog = await screen.findByRole('alertdialog', { name })
  if (fresh === 0) await waitFor(() => expect(within(dialog).getByRole('button', { name: '삭제' })).toBeEnabled())
  await userEvent.click(within(dialog).getByRole('button', { name: /닫기|취소/ }))
  await waitFor(() => expect(menu).toHaveFocus())
})

// 다시 읽기가 실패하면 지난 건수가 있어도 「모름」으로 보고 확인 창을 연다
it('delete_recountFails_opensConfirm', async () => {
  let calls = 0
  renderWorkflow({
    search: '?view=versions',
    handlers: [http.get('/api/v1/workflows/42/versions', () => {
      calls += 1
      return calls === 1 ? versionRuns(1) : HttpResponse.json({ message: '서버 오류' }, { status: 500 })
    })],
  })
  await versionsLoaded()
  await chooseHeaderMenu('워크플로우 삭제')
  const dialog = await screen.findByRole('alertdialog', { name: '워크플로우 삭제' })
  await waitFor(() => expect(within(dialog).getByRole('button', { name: '삭제' })).toBeEnabled())
})

// 확인하는 사이 닫으면 늦게 온 답이 창을 다시 열지 않는다
it('delete_closedWhileChecking_staysClosed', async () => {
  const hold = gate()
  onTestFinished(() => hold.release())
  let calls = 0
  let answered = 0
  renderWorkflow({
    search: '?view=versions',
    handlers: [http.get('/api/v1/workflows/42/versions', async () => {
      calls += 1
      if (calls > 1) await hold.promise
      answered += 1
      return versionRuns(1)
    })],
  })
  await versionsLoaded()
  const menu = await chooseHeaderMenu('워크플로우 삭제')
  const dialog = await screen.findByRole('alertdialog', { name: '워크플로우 삭제' })
  await userEvent.click(within(dialog).getByRole('button', { name: '취소' }))
  await waitFor(() => expect(menu).toHaveFocus())
  hold.release()
  await waitFor(() => expect(answered).toBe(2))
  await act(() => delay(50))
  expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument()
})

// 다시 읽기가 끝나지 않으면(오프라인 등) 3초 뒤 잠금을 푼다 — 판정은 서버에 맡긴다
it('delete_recountHangs_unlocksConfirmAfterWait', async () => {
  const hold = gate()
  onTestFinished(() => hold.release())
  let calls = 0
  renderWorkflow({
    search: '?view=versions',
    handlers: [http.get('/api/v1/workflows/42/versions', async () => {
      calls += 1
      if (calls > 1) await hold.promise
      return versionRuns(1)
    })],
  })
  await versionsLoaded()
  await chooseHeaderMenu('워크플로우 삭제')
  const dialog = await screen.findByRole('alertdialog', { name: '워크플로우 삭제' })
  expect(within(dialog).getByRole('button', { name: '삭제' })).toBeDisabled()
  await waitFor(() => expect(within(dialog).getByRole('button', { name: '삭제' })).toBeEnabled(), { timeout: 5_000 })
})

// 이름 바꾸기 창을 연 채 폭이 기준을 넘나들면 「⋯」가 새로 그려진다 — 닫을 때 선택된 보기 탭이 초점을 받는다(WP-3326 리뷰 후속)
it('rename_narrowCrossingWhileOpen_closeFocusesActiveTab', async () => {
  const resizeTo = stubResizableWidth(1200)
  renderWorkflow()
  await workflowYamlBox()
  const { menu, dialog } = await openRenameDialog()
  resizeTo(900)
  await waitFor(() => expect(menu).not.toBeInTheDocument())
  await userEvent.click(within(dialog).getByRole('button', { name: '취소' }))
  await waitFor(() => expect(screen.getByRole('tab', { name: 'YAML' })).toHaveFocus())
})

// 서랍에서 연 거절 창은 「실행 보기」로 옮기면 연 단추가 사라진다 — 선택된 보기 탭이 초점을 받는다
it('delete_fromDrawer_showRuns_focusesSelectedViewTab', async () => {
  stubChartResize(900, 800)
  onTestFinished(() => { vi.unstubAllGlobals() })
  renderWorkflow({
    search: '?view=graph',
    handlers: [
      http.get('/api/v1/workflows/42/versions', () => versionRuns(1, 1)),
      http.get('/api/v1/workflows/42/runs', () => HttpResponse.json({ items: [], nextCursor: null })),
    ],
  })
  const drawer = await openWorkflowDrawer()
  await userEvent.click(within(drawer).getByRole('button', { name: '워크플로우 메뉴' }))
  await userEvent.click(await screen.findByRole('menuitem', { name: '워크플로우 삭제' }))
  const dialog = await screen.findByRole('alertdialog', { name: '워크플로우를 삭제할 수 없습니다' })
  await userEvent.click(within(dialog).getByRole('button', { name: '실행 보기' }))
  await waitFor(() => expect(screen.getByRole('tab', { name: /^실행/ })).toHaveFocus())
})
