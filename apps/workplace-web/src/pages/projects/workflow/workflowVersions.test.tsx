import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { expect, it, vi } from 'vitest'

import { draftTime, nextDraftTime, olderYaml, renderWorkflow, workflowDetail } from '@/test/kits/projects/workflowTestSupport'
import { server } from '@/test/msw/server'

vi.mock('../components/IssueCreateDialog', () => ({ IssueCreateDialog: () => null }))

it('versionsDiff_showsChangedNodes', async () => {
  renderWorkflow()
  await userEvent.click(await screen.findByRole('tab', { name: '게시 이력' }))
  expect(await screen.findByText('실행 3개')).toBeVisible()
  fireEvent.change(screen.getByRole('combobox', { name: '기준 버전' }), { target: { value: '1' } })
  fireEvent.change(screen.getByRole('combobox', { name: '비교 버전' }), { target: { value: '2' } })
  const nodes = await screen.findByRole('list', { name: '변경된 노드' })
  expect(within(nodes).getByText('check')).toBeVisible()
  expect(within(nodes).getByText('review')).toBeVisible()
  expect(screen.getByText(/- name: 초안/)).toBeVisible()
  expect(screen.getByText(/\+ name: 정리/)).toBeVisible()
})

it('restoreVersion_loadsIntoDraft_notPublished', async () => {
  renderWorkflow()
  let restoredBody: unknown
  server.use(http.post('/api/v1/workflows/42/versions/1/restore-draft', async ({ request }) => {
    restoredBody = await request.json()
    return HttpResponse.json({ ...workflowDetail, draftYaml: olderYaml, draftUpdatedAt: nextDraftTime })
  }))
  await userEvent.click(await screen.findByRole('tab', { name: '게시 이력' }))
  const oldVersion = await screen.findByRole('row', { name: /버전 1/ })
  fireEvent.click(within(oldVersion).getByRole('button', { name: '초안으로 복원' }))
  const dialog = screen.getByRole('dialog')
  fireEvent.click(within(dialog).getByRole('button', { name: '초안으로 복원' }))
  await waitFor(() => expect(screen.getByRole('textbox', { name: '워크플로우 YAML' })).toHaveValue(olderYaml))
  expect(restoredBody).toEqual({ expectedDraftUpdatedAt: draftTime })
  // 복원은 게시본을 바꾸지 않는다 — 선택기에는 버전 글자가 없다(WP-2178 v3)
  expect(screen.queryByText(/^v\d+$/)).not.toBeInTheDocument()
})

it('시작 규칙만 바뀐 경우에도 시작 노드를 변경으로 표시한다', async () => {
  renderWorkflow()
  const nodes = [{ key: 'intake', type: 'start' }, { key: 'done', type: 'end' }]
  server.use(
    http.get('/api/v1/workflows/42/versions/1', () => HttpResponse.json({
      versionNo: 1, sourceYaml: 'start: []', model: { nodes, start: [] },
    })),
    http.get('/api/v1/workflows/42/versions/2', () => HttpResponse.json({
      versionNo: 2, sourceYaml: 'start: [{ when: { assigneeRole: reviewer }, to: done }]',
      model: { nodes, start: [{ assigneeRole: 'reviewer', to: 'done' }] },
    })),
  )
  await userEvent.click(await screen.findByRole('tab', { name: '게시 이력' }))
  fireEvent.change(await screen.findByRole('combobox', { name: '기준 버전' }), { target: { value: '1' } })
  fireEvent.change(screen.getByRole('combobox', { name: '비교 버전' }), { target: { value: '2' } })
  const changed = await screen.findByRole('list', { name: '변경된 노드' })
  expect(within(changed).getByText('intake')).toBeVisible()
  expect(within(changed).queryByText('done')).not.toBeInTheDocument()
})

it('restore_confirmationUsesOpenedDraftTimestamp', async () => {
  const { refreshWorkflow } = renderWorkflow()
  let latest = workflowDetail
  let restoredBody: unknown
  server.use(
    http.get('/api/v1/workflows/42', () => HttpResponse.json(latest)),
    http.post('/api/v1/workflows/42/versions/1/restore-draft', async ({ request }) => {
      restoredBody = await request.json()
      return HttpResponse.json({ errors: { code: 'WORKFLOW_DRAFT_CONFLICT' } }, { status: 409 })
    }),
  )
  await userEvent.click(await screen.findByRole('tab', { name: '게시 이력' }))
  const row = await screen.findByRole('row', { name: /버전 1/ })
  fireEvent.click(within(row).getByRole('button', { name: '초안으로 복원' }))
  latest = { ...workflowDetail, draftYaml: 'name: 외부 변경', draftUpdatedAt: nextDraftTime, enabled: true }
  expect(screen.getByText('사용 안 함')).toBeVisible()
  await act(refreshWorkflow)
  await waitFor(() => expect(screen.queryByText('사용 안 함')).not.toBeInTheDocument())
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: '초안으로 복원' }))
  expect(await screen.findByRole('button', { name: '최신 초안 불러오기' })).toBeVisible()
  expect(restoredBody).toEqual({ expectedDraftUpdatedAt: draftTime })
})

// 게시 이력 줄의 「최신 버전으로 옮기기」(WP-2491) — 최신이 아니고 진행 중 실행이 있는 버전의 관리자 줄에만.
it('migrateButton_onlyOlderVersionWithRunsForManager', async () => {
  const { WorkflowVersions } = await import('./WorkflowVersions')
  const { renderWithProviders } = await import('@/test/renderWithProviders')
  const versions = { isPending: false, data: [
    { versionNo: 3, createdAt: draftTime, createdBy: null, activeRuns: 0 },
    { versionNo: 2, createdAt: draftTime, createdBy: null, activeRuns: 2 },
    { versionNo: 1, createdAt: draftTime, createdBy: null, activeRuns: 0 },
  ] } as never
  const onMigrate = vi.fn()
  const view = (canManage: boolean) => <WorkflowVersions id={42} versions={versions} canManage={canManage} busy={false}
    expectedDraftUpdatedAt={draftTime} activeVersionNo={3} onRestore={() => {}} onMigrate={onMigrate} />
  const { rerender } = renderWithProviders(view(true))
  const buttons = screen.getAllByRole('button', { name: '최신 버전으로 옮기기' })
  expect(buttons).toHaveLength(1)
  expect(within(screen.getByRole('row', { name: /버전 2/ })).getByRole('button', { name: '최신 버전으로 옮기기' })).toBeVisible()
  fireEvent.click(buttons[0])
  expect(onMigrate).toHaveBeenCalledWith(2)
  rerender(view(false))
  expect(screen.queryByRole('button', { name: '최신 버전으로 옮기기' })).not.toBeInTheDocument()
})
