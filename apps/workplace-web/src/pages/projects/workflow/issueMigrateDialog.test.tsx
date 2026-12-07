// 이슈 카드의 「최신 게시 버전으로 옮기기」 한 건 창(WP-2491) — 검사(dryRun) 결과별 화면·요청 본문·STALE·오류 분기.
import { screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { toast } from 'sonner'
import { describe, expect, onTestFinished, test, vi } from 'vitest'

import { renderScreen } from '@/test/renderScreen'

import { IssueMigrateDialog } from './IssueMigrateDialog'

const API = '/api/v1'
const view = { runId: 5, status: 'WAITING', revision: 5, workflowId: 3, versionNo: 3, currentNode: null, outcomes: [], path: [], remainingNodeKeys: [], context: {} }
const okBody = (dryRun: boolean) => ({ fromVersionNo: 2, toVersionNo: 3, dryRun, migrated: !dryRun, workflow: view })

type Reply = { status: number; body: object }
function setup(replies: Reply[], reload: () => Promise<number | undefined> = async () => 6, toVersionNo = 3) {
  const posts: Record<string, unknown>[] = []
  const onDone = vi.fn()
  const onReload = vi.fn(reload)
  let i = 0
  const r = renderScreen(
    <IssueMigrateDialog open onOpenChange={() => {}} issueId={7} projectKey="WP" revision={5} toVersionNo={toVersionNo} currentNodeName="작업" onDone={onDone} onReload={onReload} />,
    {
      handlers: [
        http.post(`${API}/issues/7/workflow/migrate`, async ({ request }) => {
          posts.push((await request.json()) as Record<string, unknown>)
          const rep = replies[Math.min(i++, replies.length - 1)]
          return HttpResponse.json(rep.body, { status: rep.status })
        }),
        http.get(`${API}/issues/7/workflow`, () => HttpResponse.json(view)),
      ],
    },
  )
  return { ...r, posts, onDone, onReload }
}
const stale = { status: 409, body: { errors: { code: 'WORKFLOW_STALE' }, message: '바뀜' } }

describe('이슈 옮기기 창', () => {
  test('pass_showsCurrentStepAndMigrates', async () => {
    const { user, posts, onDone } = setup([{ status: 200, body: okBody(true) }, { status: 200, body: okBody(false) }])
    expect(await screen.findByText('지금 단계 「작업」')).toBeInTheDocument()
    expect(screen.getByText('지금 단계는 그대로 두고, 지시·결과는 버전 3을 따릅니다.')).toBeInTheDocument()
    expect(screen.getByText('바뀌는 것: 지시·결과·다음 담당이 버전 3을 따릅니다')).toBeInTheDocument()
    expect(posts).toEqual([{ expectedRevision: 5, dryRun: true }])
    await user.click(screen.getByRole('button', { name: '옮기기' }))
    await waitFor(() => expect(posts).toEqual([{ expectedRevision: 5, dryRun: true }, { expectedRevision: 5, dryRun: false }]))
    await waitFor(() => expect(onDone).toHaveBeenCalled())
  })

  test('incompatible_showsReasonsAndOnlyClose', async () => {
    setup([{ status: 422, body: { errors: { code: 'WORKFLOW_MIGRATE_INCOMPATIBLE', reasons: [{ code: 'NODE_REMOVED', nodeKey: 'x', label: 'x', message: '지금 단계가 새 버전에 없습니다' }] }, message: 'm' } }])
    expect(await screen.findByText('지금 단계가 새 버전에 없습니다')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '옮기기' })).not.toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: '닫기' }).length).toBeGreaterThan(0)
  })

  test('staleOnDryRun_showsReloadNotice_thenRechecksWithNewRevision', async () => {
    const { user, posts, onReload } = setup([stale, { status: 200, body: okBody(true) }])
    expect(await screen.findByText('실행이 바뀌었습니다 — 다시 불러오기')).toBeInTheDocument()
    expect(screen.queryByText('지금 단계가 새 버전에 없습니다')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '다시 불러오기' }))
    await waitFor(() => expect(onReload).toHaveBeenCalled())
    expect(await screen.findByText('지금 단계 「작업」')).toBeInTheDocument()
    expect(posts).toEqual([{ expectedRevision: 5, dryRun: true }, { expectedRevision: 6, dryRun: true }])
  })

  test('reload_showsStepNameFromSecondDryRunResponse', async () => {
    const withNode = { ...view, currentNode: { key: 'review', name: '검토', type: 'TASK', roleKey: null, assignees: [], enteredAt: null, nodeRunStatus: 'ACTIVE', instructions: null } }
    const { user } = setup([stale, { status: 200, body: { ...okBody(true), workflow: withNode } }])
    await user.click(await screen.findByRole('button', { name: '다시 불러오기' }))
    expect(await screen.findByText('지금 단계 「검토」')).toBeInTheDocument()
    expect(screen.queryByText('지금 단계 「작업」')).not.toBeInTheDocument()
  })

  test('responseToVersionNo_overridesProp_inTitleDescriptionAndToast', async () => {
    const success = vi.spyOn(toast, 'success').mockImplementation(() => 1)
    onTestFinished(() => { success.mockRestore() })
    const body = (dryRun: boolean) => ({ ...okBody(dryRun), toVersionNo: 4 })
    const { user } = setup([{ status: 200, body: body(true) }, { status: 200, body: body(false) }], async () => 6, 3)
    expect(await screen.findByText('지금 단계는 그대로 두고, 지시·결과는 버전 4를 따릅니다.')).toBeInTheDocument()
    expect(screen.getByText('버전 4로 옮기기')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '옮기기' }))
    await waitFor(() => expect(success).toHaveBeenCalledWith('버전 4로 옮겼습니다'))
  })

  test('staleOnConfirm_showsReloadNotice', async () => {
    const { user, posts } = setup([{ status: 200, body: okBody(true) }, stale, { status: 200, body: okBody(true) }])
    await user.click(await screen.findByRole('button', { name: '옮기기' }))
    expect(await screen.findByText('실행이 바뀌었습니다 — 다시 불러오기')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '다시 불러오기' }))
    expect(await screen.findByText('지금 단계 「작업」')).toBeInTheDocument()
    expect(posts).toEqual([{ expectedRevision: 5, dryRun: true }, { expectedRevision: 5, dryRun: false }, { expectedRevision: 6, dryRun: true }])
  })

  test('alreadyLatest_showsMessage', async () => {
    const { onDone } = setup([{ status: 409, body: { errors: { code: 'WORKFLOW_ALREADY_LATEST' }, message: 'm' } }])
    expect(await screen.findByText('이미 최신 버전입니다')).toBeInTheDocument()
    expect(onDone).toHaveBeenCalled()
  })

  test('alreadyLatestOnConfirm_showsMessageAndOnDone', async () => {
    const { user, onDone } = setup([{ status: 200, body: okBody(true) }, { status: 409, body: { errors: { code: 'WORKFLOW_ALREADY_LATEST' }, message: 'm' } }])
    await user.click(await screen.findByRole('button', { name: '옮기기' }))
    expect(await screen.findByText('이미 최신 버전입니다')).toBeInTheDocument()
    expect(onDone).toHaveBeenCalled()
  })

  test('confirmGeneralError_showsOwnMessage', async () => {
    const { user } = setup([{ status: 200, body: okBody(true) }, { status: 500, body: { message: 'x' } }])
    await user.click(await screen.findByRole('button', { name: '옮기기' }))
    expect(await screen.findByText('옮기지 못했습니다')).toBeInTheDocument()
  })

  test('reloadFailsOrSameRevision_showsReloadErrorWithRetry', async () => {
    const { user, posts, onReload } = setup([stale], async () => undefined)
    await user.click(await screen.findByRole('button', { name: '다시 불러오기' }))
    expect(await screen.findByText('다시 불러오지 못했습니다')).toBeInTheDocument()
    expect(posts).toHaveLength(1) // 다시 검사하지 않는다
    await user.click(screen.getByRole('button', { name: '다시 시도' }))
    await waitFor(() => expect(onReload).toHaveBeenCalledTimes(2))
  })

  test('reloadRejectsOrSameRevision_showsReloadError', async () => {
    const { user } = setup([stale], async () => 5)
    await user.click(await screen.findByRole('button', { name: '다시 불러오기' }))
    expect(await screen.findByText('다시 불러오지 못했습니다')).toBeInTheDocument()
  })

  test('notActive_showsMessage', async () => {
    const { onDone } = setup([{ status: 409, body: { errors: { code: 'WORKFLOW_NOT_ACTIVE' }, message: 'm' } }])
    expect(await screen.findByText('진행 중인 실행이 아닙니다')).toBeInTheDocument()
    // 카드의 낡은 버전 줄이 사라지게 새로 읽게 한다.
    expect(onDone).toHaveBeenCalled()
  })

  test('forbidden_showsManagerOnly', async () => {
    setup([{ status: 403, body: { message: 'x' } }])
    expect(await screen.findByText('관리자만 옮길 수 있습니다')).toBeInTheDocument()
  })

  test('otherError_showsRetry', async () => {
    const { user, posts } = setup([{ status: 500, body: { message: '서버 오류' } }, { status: 200, body: okBody(true) }])
    await user.click(await screen.findByRole('button', { name: '다시 시도' }))
    expect(await screen.findByText('지금 단계 「작업」')).toBeInTheDocument()
    expect(posts).toHaveLength(2)
  })
})
