import { EditorView } from '@codemirror/view'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { expect, it, vi } from 'vitest'

import { hasUnsavedInput } from '@/lib/unsavedInput'
import { draftTime, nextDraftTime, readWorkflowYaml, renderWorkflow, typeWorkflowYaml, workflowDetail, workflowProblem, workflowYamlBox } from '@/test/kits/projects/workflowTestSupport'
import { server } from '@/test/msw/server'

vi.mock('../components/IssueCreateDialog', () => ({ IssueCreateDialog: () => null }))

it('yamlEdit_debouncedValidate_showsProblemsWithLines', async () => {
  renderWorkflow()
  const requests: unknown[] = []
  server.use(http.post('/api/v1/workflows/validate', async ({ request }) => {
    requests.push(await request.json())
    return HttpResponse.json({ problems: [workflowProblem] })
  }))
  await workflowYamlBox()
  await typeWorkflowYaml('name: 바꿈')
  await typeWorkflowYaml('name: 바꿈\nnodes:\n  review:')
  expect(requests).toEqual([])
  expect(await screen.findByRole('button', { name: /3행 3열.*노드를 확인하세요/ })).toBeVisible()
  expect(requests).toEqual([{ projectId: 7, workflowId: 42, yaml: 'name: 바꿈\nnodes:\n  review:' }])
  // 3행 글자에 오류 물결 밑줄 층이 붙는다(CodeMirror 장식)
  expect(document.querySelector('.cm-line .workflow-yaml-underline-error')).not.toBeNull()
})

it('clickProblem_movesCursorToLine', async () => {
  renderWorkflow()
  server.use(http.get('/api/v1/workflows/42', () => HttpResponse.json({
    ...workflowDetail, draftProblems: [workflowProblem],
  })))
  const box = await workflowYamlBox()
  fireEvent.click(screen.getByRole('button', { name: /3행 3열/ }))
  expect(box).toHaveFocus()
  const selection = EditorView.findFromDOM(box)!.state.selection.main
  expect(selection.head).toBe('name: 정리\nnodes:\n  '.length)
  expect(selection.empty).toBe(true)
})

it('publish_disabledWhenErrors_enabledWithWarnings', async () => {
  renderWorkflow()
  server.use(
    http.get('/api/v1/workflows/42', () => HttpResponse.json({
      ...workflowDetail, draftProblems: [workflowProblem],
    })),
    http.post('/api/v1/workflows/validate', () => HttpResponse.json({
      problems: [{ ...workflowProblem, severity: 'WARNING' }],
    })),
  )
  await workflowYamlBox()
  expect(screen.getByRole('button', { name: '게시' })).toBeDisabled()
  await typeWorkflowYaml('name: 고침')
  expect(await screen.findByText('경고')).toBeVisible()
  // 게시본 원문(versions/2) 조회가 끝나 변경 수를 안 뒤에 켜지므로 기다려 단언한다
  await waitFor(() => expect(screen.getByRole('button', { name: '게시' })).toBeEnabled())
})

it.each(['검증 응답', '저장된 초안'])('그래프에서 %s의 오류를 확인하고 YAML 진단으로 돌아갈 수 있다', async (source) => {
  // 노드를 가리키지 않는 오류 — 서랍의 문제 줄이 노드 서랍 대신 YAML 보기로 넘긴다(WP-2180)
  const yamlProblem = { ...workflowProblem, nodeKey: null }
  renderWorkflow()
  server.use(
    http.get('/api/v1/workflows/42', () => HttpResponse.json({
      ...workflowDetail, draftProblems: source === '저장된 초안' ? [yamlProblem] : [],
    })),
    http.post('/api/v1/workflows/validate', () => HttpResponse.json({ problems: [yamlProblem] })),
  )
  await workflowYamlBox()
  if (source === '검증 응답') {
    await typeWorkflowYaml('name: 검증할 초안\nnodes:\n  review:')
    expect(screen.getAllByText('검증 중…')[0]).toBeVisible()
  }
  await userEvent.click(screen.getByRole('tab', { name: '그래프' }))

  // 머리의 검사 배지가 오류를 알리고, 누르면 서랍의 문제 줄에서 YAML 진단으로 돌아간다.
  await userEvent.click(await screen.findByRole('button', { name: '검사 결과 오류 1' }))
  expect(screen.getByRole('button', { name: '게시' })).toBeDisabled()
  screen.getByRole('button', { name: /노드를 확인하세요/ }).focus()
  await userEvent.keyboard('{Enter}')
  expect(await workflowYamlBox()).toHaveFocus()
  expect(screen.getByRole('button', { name: /3행 3열.*노드를 확인하세요/ })).toBeVisible()
})

it('yamlTab_leaveAndReturn_recreatesEditor_andDiagnosticsFocusStillWorks', async () => {
  // 그래프로 나가면 편집기(CodeMirror 뷰)가 사라지고, 검사 배지로 돌아오면 새로 만들어져도 초점과 직전 초안이 이어진다(WP-2548)
  const yamlProblem = { ...workflowProblem, nodeKey: null }
  const draft = 'name: 다시 만들 초안\nnodes:\n  review:'
  renderWorkflow()
  server.use(
    http.get('/api/v1/workflows/42', () => HttpResponse.json({ ...workflowDetail, draftProblems: [yamlProblem] })),
    http.post('/api/v1/workflows/validate', () => HttpResponse.json({ problems: [yamlProblem] })),
  )
  const before = await workflowYamlBox()
  await typeWorkflowYaml(draft)
  await userEvent.click(screen.getByRole('tab', { name: '그래프' }))
  await waitFor(() => expect(before).not.toBeInTheDocument())

  await userEvent.click(await screen.findByRole('button', { name: '검사 결과 오류 1' }))
  screen.getByRole('button', { name: /노드를 확인하세요/ }).focus()
  await userEvent.keyboard('{Enter}')
  const after = await workflowYamlBox()
  expect(after).not.toBe(before)
  expect(after).toHaveFocus()
  expect(readWorkflowYaml()).toBe(draft)
})

it('draftConflict_showsReloadPrompt', async () => {
  renderWorkflow()
  let latest = workflowDetail
  let saveBody: unknown
  server.use(
    http.get('/api/v1/workflows/42', () => HttpResponse.json(latest)),
    http.post('/api/v1/workflows/validate', () => HttpResponse.json({ problems: [] })),
    http.put('/api/v1/workflows/42/draft', async ({ request }) => {
      saveBody = await request.json()
      latest = { ...workflowDetail, draftYaml: 'name: 서버에서 수정', draftUpdatedAt: nextDraftTime }
      return HttpResponse.json({ errors: { code: 'WORKFLOW_DRAFT_CONFLICT' } }, { status: 409 })
    }),
  )
  await workflowYamlBox()
  await typeWorkflowYaml('name: 내가 수정')
  fireEvent.click(screen.getByRole('button', { name: '초안 저장' }))
  const reload = await screen.findByRole('button', { name: '최신 초안 불러오기' })
  expect(saveBody).toEqual({ yaml: 'name: 내가 수정', expectedDraftUpdatedAt: draftTime })
  expect(readWorkflowYaml()).toBe('name: 내가 수정')
  // WP-2813 — 충돌 배너가 떠 있는 동안 YAML 편집기는 읽기 전용이라 더 입력해도 내용이 그대로다.
  expect(await workflowYamlBox()).toHaveAttribute('aria-readonly', 'true')
  await typeWorkflowYaml('name: 충돌 뒤 입력')
  expect(readWorkflowYaml()).toBe('name: 내가 수정')
  fireEvent.click(reload)
  await waitFor(() => expect(readWorkflowYaml()).toBe('name: 서버에서 수정'))
  // 최신 초안을 불러와 충돌이 풀리면 편집기도 다시 편집할 수 있다.
  await waitFor(async () => expect(await workflowYamlBox()).not.toHaveAttribute('aria-readonly'))
})

it('검증 중 그래프로 바꿔도 실패를 확인하고 다시 검증한 뒤 게시할 수 있다', async () => {
  renderWorkflow()
  const updatedYaml = 'name: 게시할 수정'
  let validationCalls = 0
  let savedBody: unknown
  let publishedBody: unknown
  server.use(
    http.post('/api/v1/workflows/validate', () => {
      if (++validationCalls === 1) return new HttpResponse(null, { status: 503 })
      return HttpResponse.json({ problems: [] })
    }),
    http.put('/api/v1/workflows/42/draft', async ({ request }) => {
      savedBody = await request.json()
      return HttpResponse.json({ draftUpdatedAt: nextDraftTime, problems: [] })
    }),
    http.post('/api/v1/workflows/42/publish', async ({ request }) => {
      publishedBody = await request.json()
      return HttpResponse.json({ versionNo: 3, runningRunsOnOlderVersions: 4 })
    }),
    http.get('/api/v1/workflows/42/versions/3', () => HttpResponse.json({
      versionNo: 3, sourceYaml: updatedYaml,
      model: { nodes: [{ key: 'review', type: 'human_task', name: '게시한 단계' }] },
    })),
  )
  await workflowYamlBox()
  await typeWorkflowYaml(updatedYaml)
  expect(screen.getAllByText('검증 중…')[0]).toBeVisible()
  await userEvent.click(screen.getByRole('tab', { name: '그래프' }))
  expect(screen.getByText('검증 중…')).toBeVisible()
  expect(await screen.findByText('검증 결과를 불러오지 못했습니다.')).toBeVisible()
  const retry = await screen.findByRole('button', { name: '다시 확인' })
  const publish = screen.getByRole('button', { name: '게시' })
  // 범례의 「오류」(선 모양 뜻, WP-2184)는 검사 결과가 아니므로 빼고 본다
  expect(screen.queryAllByText('오류').filter((el) => !el.closest('[data-testid="workflow-graph-legend"]'))).toEqual([])
  expect(publish).toBeDisabled()
  fireEvent.click(retry)
  expect(publish).toBeDisabled()
  await waitFor(() => expect(publish).toBeEnabled())
  expect(screen.queryByRole('button', { name: '다시 확인' })).not.toBeInTheDocument()
  fireEvent.click(publish)
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '게시' }))
  // 게시가 끝난 뒤에도 선택기에는 버전 글자가 없다(WP-2178 v3)
  await waitFor(() => expect(publishedBody).toBeDefined())
  await waitFor(() => expect(screen.getByRole('button', { name: '+ 노드' })).toBeVisible())
  expect(screen.queryByText(/^v\d+$/)).not.toBeInTheDocument()
  // 관리자의 그래프는 게시본이 아니라 초안 편집기다(WP-1995) — 게시 뒤에도 편집기가 그대로 보인다.
  expect(screen.getByRole('button', { name: '+ 노드' })).toBeVisible()
  expect(savedBody).toEqual({ yaml: updatedYaml, expectedDraftUpdatedAt: draftTime })
  expect(publishedBody).toEqual({ expectedDraftUpdatedAt: nextDraftTime, expectedActiveVersionNo: 2 })
})

it('워크플로우를 바꿨다가 돌아와도 저장 충돌이 난 YAML과 복구 안내가 남는다', async () => {
  renderWorkflow({ multiple: true })
  server.use(
    http.post('/api/v1/workflows/validate', () => HttpResponse.json({ problems: [] })),
    http.put('/api/v1/workflows/42/draft', () => HttpResponse.json({ errors: { code: 'WORKFLOW_DRAFT_CONFLICT' } }, { status: 409 })),
  )
  await workflowYamlBox()
  await typeWorkflowYaml('name: 보존할 수정')
  fireEvent.click(screen.getByRole('button', { name: '초안 저장' }))
  expect(await screen.findByRole('button', { name: '최신 초안 불러오기' })).toBeVisible()

  fireEvent.change(screen.getByRole('combobox', { name: '워크플로우 선택' }), { target: { value: '43' } })
  await userEvent.click(await screen.findByRole('tab', { name: 'YAML' }))
  await waitFor(() => expect(readWorkflowYaml()).toBe('name: 다른 초안'))
  expect(screen.queryByRole('button', { name: '최신 초안 불러오기' })).not.toBeInTheDocument()
  fireEvent.change(screen.getByRole('combobox', { name: '워크플로우 선택' }), { target: { value: '42' } })
  await waitFor(async () => {
    await userEvent.click(screen.getByRole('tab', { name: 'YAML' }))
    expect(readWorkflowYaml()).toBe('name: 보존할 수정')
  })
  expect(screen.getByRole('button', { name: '최신 초안 불러오기' })).toBeVisible()
})

it('unsavedWorkflowDraft_preventsPwaReload_evenWhenAnotherWorkflowSelected', async () => {
  renderWorkflow({ multiple: true })
  server.use(
    http.post('/api/v1/workflows/validate', () => HttpResponse.json({ problems: [] })),
    http.put('/api/v1/workflows/42/draft', () => HttpResponse.json({ draftUpdatedAt: nextDraftTime, problems: [] })),
  )
  await workflowYamlBox()
  expect(hasUnsavedInput()).toBe(false)
  await typeWorkflowYaml('name: 나중에 저장')
  expect(hasUnsavedInput()).toBe(true)
  fireEvent.change(screen.getByRole('combobox', { name: '워크플로우 선택' }), { target: { value: '43' } })
  await userEvent.click(await screen.findByRole('tab', { name: 'YAML' }))
  await typeWorkflowYaml('name: 버릴 변경')
  fireEvent.click(screen.getByRole('button', { name: '되돌리기' }))
  expect(hasUnsavedInput()).toBe(true)
  fireEvent.change(screen.getByRole('combobox', { name: '워크플로우 선택' }), { target: { value: '42' } })
  await waitFor(async () => {
    await userEvent.click(screen.getByRole('tab', { name: 'YAML' }))
    expect(readWorkflowYaml()).toBe('name: 나중에 저장')
  })
  fireEvent.click(screen.getByRole('button', { name: '초안 저장' }))
  await waitFor(() => expect(hasUnsavedInput()).toBe(false))
})

it('askFix_passesLatestYamlAndDiagnostics', async () => {
  renderWorkflow()
  const latestYaml = 'name: 최신 입력\nnodes:\n  review:'
  const diagnostics = [workflowProblem, { ...workflowProblem, severity: 'WARNING', line: 1, column: 2, code: 'NAME_HINT', nodeKey: null, message: '이름을 확인하세요.' }]
  server.use(http.post('/api/v1/workflows/validate', () => HttpResponse.json({ problems: diagnostics })))
  await workflowYamlBox()
  await typeWorkflowYaml('name: 첫 입력')
  await typeWorkflowYaml(latestYaml)
  await screen.findByText('이름을 확인하세요.')
  fireEvent.click(screen.getByRole('button', { name: 'AI에게 고치기 부탁' }))
  const prompt = screen.getByTestId('assistant-prompt').textContent ?? ''
  expect(prompt).toContain(latestYaml)
  expect(prompt).not.toContain('첫 입력')
  expect(prompt).toContain(JSON.stringify(diagnostics, null, 2))
})

it('publishSaveThenConflict_keepsSavedDraftClean', async () => {
  const { refreshWorkflow } = renderWorkflow()
  let latest = workflowDetail
  let publishBody: unknown
  const savedYaml = 'name: 저장된 수정'
  server.use(
    http.get('/api/v1/workflows/42', () => HttpResponse.json(latest)),
    http.post('/api/v1/workflows/validate', () => HttpResponse.json({ problems: [] })),
    http.put('/api/v1/workflows/42/draft', () => HttpResponse.json({ draftUpdatedAt: nextDraftTime, problems: [] })),
    http.post('/api/v1/workflows/42/publish', async ({ request }) => {
      publishBody = await request.json()
      return HttpResponse.json({ errors: { code: 'WORKFLOW_DRAFT_CONFLICT' } }, { status: 409 })
    }),
  )
  await workflowYamlBox()
  await typeWorkflowYaml(savedYaml)
  const publish = screen.getByRole('button', { name: '게시' })
  await waitFor(() => expect(publish).toBeEnabled())
  fireEvent.click(publish)
  const dialog = within(screen.getByRole('dialog'))
  await dialog.findByText('진행 중 실행 4은 시작한 버전으로 계속')
  fireEvent.click(dialog.getByRole('button', { name: '게시' }))
  expect(await screen.findByRole('button', { name: '최신 초안 불러오기' })).toBeVisible()
  expect(publishBody).toEqual({ expectedDraftUpdatedAt: nextDraftTime, expectedActiveVersionNo: 2 })
  expect(readWorkflowYaml()).toBe(savedYaml)
  expect(hasUnsavedInput()).toBe(false)
  latest = { ...workflowDetail, draftYaml: 'name: 이후 외부 변경', draftUpdatedAt: '2026-11-22T10:00:03Z' }
  await act(refreshWorkflow)
  await waitFor(() => expect(readWorkflowYaml()).toBe('name: 이후 외부 변경'))
})
