// 「최신 버전으로 옮기기」 일괄 창(WP-2491) — 열 때 검사(dryRun)로 목록을 보이고, 확인하면 실제로 옮긴다.
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { toast } from 'sonner'
import { expect, it, onTestFinished, vi } from 'vitest'

import { server } from '@/test/msw/server'
import { renderWithProviders } from '@/test/renderWithProviders'

import { MigrateRunsDialog } from './MigrateRunsDialog'

const item = (runId: number, reasons: { code: string; nodeKey: string | null; label: string | null; message: string }[] = []) => ({
  runId, issueKey: `WP-${runId}`, title: `이슈 ${runId}`, currentNode: 'work', currentNodeName: '작업', fromVersionNo: 2, toVersionNo: 3, reasons,
})
const reason = { code: 'NODE_MISSING', nodeKey: 'work', label: '작업', message: '지금 단계 「작업」가 버전 3에 없음' }

/** 요청 body 를 모으며 dryRun 여부별 응답을 돌려주는 핸들러. */
function mockMigrate(dry: object | (() => Response), real?: object) {
  const bodies: Record<string, unknown>[] = []
  server.use(http.post('/api/v1/workflows/42/runs/migrate', async ({ request }) => {
    const body = await request.json() as Record<string, unknown>
    bodies.push(body)
    if (body.dryRun) return typeof dry === 'function' ? dry() : HttpResponse.json(dry)
    return HttpResponse.json(real ?? dry)
  }))
  return bodies
}
const okRes = (extra: object = {}) => ({ toVersionNo: 3, dryRun: true, migrated: [item(1), item(2)], rejected: [item(3, [reason])], remaining: 0, ...extra })

function renderDialog(props: Partial<React.ComponentProps<typeof MigrateRunsDialog>> = {}) {
  const onOpenChange = vi.fn()
  renderWithProviders(<MigrateRunsDialog open onOpenChange={onOpenChange} workflowId={42} fromVersionNo={2} toVersionNo={3} {...props} />)
  return onOpenChange
}

it('opensAndRunsDryRun_showsOkAndRejectedLists', async () => {
  const bodies = mockMigrate(okRes())
  renderDialog()
  expect(await screen.findByText('옮길 수 있음 2건')).toBeVisible()
  expect(screen.getByText('옮길 수 없음 1건')).toBeVisible()
  expect(screen.getByText('지금 단계 「작업」가 버전 3에 없음')).toBeVisible()
  expect(screen.getByRole('button', { name: '2건 옮기기' })).toBeEnabled()
  expect(bodies[0]).toEqual({ fromVersionNo: 2, dryRun: true })
  expect(screen.getByText('지금 단계는 그대로 두고, 지시·결과는 버전 3을 따릅니다.')).toBeVisible()
  expect(within(screen.getByTestId('migrate-ok-list')).getByTestId('migrate-row-1')).toHaveTextContent('WP-1')
  expect(within(screen.getByTestId('migrate-rejected-list')).getByTestId('migrate-row-3')).toHaveTextContent('작업')
})

it('confirm_postsDryRunFalse_toastsAndCloses', async () => {
  const bodies = mockMigrate(okRes(), okRes({ dryRun: false }))
  const success = vi.spyOn(toast, 'success').mockImplementation(() => 1)
  onTestFinished(() => { success.mockRestore() })
  const onOpenChange = renderDialog()
  fireEvent.click(await screen.findByRole('button', { name: '2건 옮기기' }))
  await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
  expect(bodies[1]).toEqual({ fromVersionNo: 2, dryRun: false })
  expect(success).toHaveBeenCalledWith('실행 2건을 버전 3으로 옮겼습니다 · 1건은 옮기지 못했습니다')
})

it('noMovable_disablesConfirm', async () => {
  mockMigrate(okRes({ migrated: [] }))
  renderDialog()
  expect(await screen.findByRole('button', { name: '0건 옮기기' })).toBeDisabled()
})

it('noPublishedVersion_showsMessage', async () => {
  const bodies = mockMigrate(okRes())
  renderDialog({ toVersionNo: 0 })
  expect(await screen.findByText('옮길 게시 버전이 없습니다')).toBeVisible()
  expect(screen.getByRole('button', { name: /옮기기/ })).toBeDisabled()
  expect(bodies).toHaveLength(0)
})

it('responseVersionZero_overridesProp_showsNoVersionAndDisablesConfirm', async () => {
  mockMigrate(okRes({ toVersionNo: 0 }))
  renderDialog({ toVersionNo: 3 })
  expect(await screen.findByText('옮길 게시 버전이 없습니다')).toBeVisible()
  expect(screen.getByRole('button', { name: /옮기기/ })).toBeDisabled()
})

it('confirmAllRejected_warnsInsteadOfSuccess', async () => {
  mockMigrate(okRes(), okRes({ dryRun: false, migrated: [], rejected: [item(3, [reason]), item(4)] }))
  const success = vi.spyOn(toast, 'success').mockImplementation(() => 1)
  const warning = vi.spyOn(toast, 'warning').mockImplementation(() => 1)
  onTestFinished(() => { success.mockRestore(); warning.mockRestore() })
  renderDialog()
  fireEvent.click(await screen.findByRole('button', { name: '2건 옮기기' }))
  await waitFor(() => expect(warning).toHaveBeenCalledWith('옮긴 실행이 없습니다 · 2건은 옮기지 못했습니다'))
  expect(success).not.toHaveBeenCalled()
})

it('confirmNothingMigratedNoRejected_warnsWithoutSuccess', async () => {
  mockMigrate(okRes(), okRes({ dryRun: false, migrated: [], rejected: [] }))
  const success = vi.spyOn(toast, 'success').mockImplementation(() => 1)
  const warning = vi.spyOn(toast, 'warning').mockImplementation(() => 1)
  onTestFinished(() => { success.mockRestore(); warning.mockRestore() })
  renderDialog()
  fireEvent.click(await screen.findByRole('button', { name: '2건 옮기기' }))
  await waitFor(() => expect(warning).toHaveBeenCalledWith('옮긴 실행이 없습니다'))
  expect(success).not.toHaveBeenCalled()
})

it('confirmNothingMigratedOneRejected_warningMentionsRejected', async () => {
  mockMigrate(okRes(), okRes({ dryRun: false, migrated: [], rejected: [item(3, [reason])] }))
  const success = vi.spyOn(toast, 'success').mockImplementation(() => 1)
  const warning = vi.spyOn(toast, 'warning').mockImplementation(() => 1)
  onTestFinished(() => { success.mockRestore(); warning.mockRestore() })
  renderDialog()
  fireEvent.click(await screen.findByRole('button', { name: '2건 옮기기' }))
  await waitFor(() => expect(warning).toHaveBeenCalledWith(expect.stringContaining('1건은 옮기지 못했습니다')))
  expect(success).not.toHaveBeenCalled()
})

it('remaining_showsNotice', async () => {
  mockMigrate(okRes({ remaining: 5 }))
  renderDialog()
  expect(await screen.findByText(/남은 5건/)).toBeVisible()
})

it('remainingWithNoMovable_showsCannotContinueNotice', async () => {
  mockMigrate(okRes({ migrated: [], remaining: 5 }))
  renderDialog()
  expect(await screen.findByText('앞의 200건이 모두 옮길 수 없는 실행이라 남은 5건은 여기서 옮길 수 없습니다')).toBeVisible()
  expect(screen.queryByText(/이어서 다시 옮겨/)).not.toBeInTheDocument()
})

it('dryRunForbidden_showsAdminOnlyWithoutRetry', async () => {
  mockMigrate(() => new HttpResponse(null, { status: 403 }))
  renderDialog()
  expect(await screen.findByText('관리자만 옮길 수 있습니다')).toBeVisible()
  expect(screen.queryByRole('button', { name: '다시 시도' })).not.toBeInTheDocument()
})

it('dryRunError_showsRetry', async () => {
  let calls = 0
  mockMigrate(() => { calls += 1; return calls === 1 ? new HttpResponse(null, { status: 500 }) : HttpResponse.json(okRes()) })
  renderDialog()
  fireEvent.click(await screen.findByRole('button', { name: '다시 시도' }))
  expect(await screen.findByText('옮길 수 있음 2건')).toBeVisible()
  expect(calls).toBe(2)
})

it('allPrevious_titleAndBody', async () => {
  const bodies = mockMigrate(okRes())
  renderDialog({ fromVersionNo: null })
  expect(await screen.findByText('이전 버전 실행 옮기기')).toBeVisible()
  await screen.findByText('옮길 수 있음 2건')
  expect(bodies[0].fromVersionNo ?? null).toBeNull()
  expect(bodies[0].dryRun).toBe(true)
})

it('forbidden403_toastsAdminOnly', async () => {
  mockMigrate(okRes(), undefined)
  server.use(http.post('/api/v1/workflows/42/runs/migrate', async ({ request }) => {
    const body = await request.json() as { dryRun: boolean }
    return body.dryRun ? HttpResponse.json(okRes()) : new HttpResponse(null, { status: 403 })
  }))
  const error = vi.spyOn(toast, 'error').mockImplementation(() => 1)
  onTestFinished(() => { error.mockRestore() })
  const onOpenChange = renderDialog()
  fireEvent.click(await screen.findByRole('button', { name: '2건 옮기기' }))
  await waitFor(() => expect(error).toHaveBeenCalledWith('관리자만 옮길 수 있습니다'))
  expect(onOpenChange).not.toHaveBeenCalledWith(false)
})

it('reopen_refetchesAndDisablesConfirmUntilResponse', async () => {
  let calls = 0
  let release!: () => void
  server.use(http.post('/api/v1/workflows/42/runs/migrate', async () => {
    calls += 1
    if (calls === 2) await new Promise<void>((resolve) => { release = resolve })
    return HttpResponse.json(okRes())
  }))
  const props = { workflowId: 42, fromVersionNo: null, toVersionNo: 3, onOpenChange: () => {} }
  const { rerender } = renderWithProviders(<MigrateRunsDialog open {...props} />)
  expect(await screen.findByRole('button', { name: '2건 옮기기' })).toBeEnabled()
  rerender(<MigrateRunsDialog open={false} {...props} />)
  rerender(<MigrateRunsDialog open {...props} />)
  await waitFor(() => expect(calls).toBe(2))
  // 두 번째 검사 응답 전에는 지난 결과로 옮길 수 없다.
  expect(screen.getByRole('button', { name: '0건 옮기기' })).toBeDisabled()
  release()
  expect(await screen.findByRole('button', { name: '2건 옮기기' })).toBeEnabled()
})
