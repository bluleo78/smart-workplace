// 워크플로우 조치 필요 배너(WP-2362) — 멈춘(SUSPENDED) 실행에만 빨간 배너, 멈춘 까닭, 「조치」 단추와 조치 창.
// 사람 차례 배너(WAITING)와 상태가 배타인지, 권한·닫힌 이슈에서 단추가 빠지고 안내만 남는지, 카드의 아이콘 단추가 그대로인지 본다.
import { screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'

import { renderScreen } from '@/test/renderScreen'

import { IssueWorkflowBanner } from './IssueWorkflowBanner'
import { IssueWorkflowSuspendedBanner } from './IssueWorkflowSuspendedBanner'

const API = '/api/v1'
const me = { id: 1, username: 'me', name: '나', kind: 'HUMAN' as const }

const suspended = {
  runId: 5,
  status: 'SUSPENDED',
  revision: 4,
  workflowId: 3,
  versionNo: 2,
  currentNode: {
    key: 'dev', name: '개발', type: 'task', roleKey: null, assignees: [me], enteredAt: new Date(Date.now() - 40 * 60000).toISOString(),
    nodeRunStatus: 'BLOCKED', instructions: null, suspendReason: { rule: 'UNRESPONSIVE', message: '30분 동안 작업을 시작하지 않았습니다' },
  },
  outcomes: [],
  path: [],
  remainingNodeKeys: [],
  context: {},
}
const version = {
  versionNo: 2, sourceYaml: '',
  model: { schema: 's', roles: [], shared: [], layout: [], start: [{ to: 'dev' }], nodes: [{ key: 'dev', name: '개발', type: 'task', use: [], requires: [], outputs: [], outcomes: [], conditions: [] }] },
}
const noRun = { ...suspended, runId: null, status: null, workflowId: null, versionNo: null, currentNode: null }

function banner(props: { canEdit?: boolean; isManager?: boolean; closed?: boolean } = {}) {
  return (
    <IssueWorkflowSuspendedBanner issueId={7} projectKey="WP" canEdit={props.canEdit ?? true} isManager={props.isManager ?? false} closed={props.closed ?? false} />
  )
}
const handlers = (view: object) => [
  http.get(`${API}/issues/7/workflow`, () => HttpResponse.json(view)),
  http.get(`${API}/workflows/3/versions/2`, () => HttpResponse.json(version)),
]

describe('워크플로우 조치 필요 배너', () => {
  test('suspended_showsTitleReasonAndRecoverButton', async () => {
    renderScreen(banner(), { handlers: handlers(suspended) })
    const box = await screen.findByTestId('issue-workflow-suspended-banner')
    expect(screen.getByTestId('issue-workflow-suspended-title')).toHaveTextContent('개발 — 조치 필요')
    expect(screen.getByTestId('issue-workflow-suspended-title')).toHaveTextContent('단계 진입 40분 전')
    expect(screen.getByTestId('issue-workflow-suspended-reason')).toHaveTextContent('담당 AI 반응 없음 — 30분 동안 작업을 시작하지 않았습니다')
    expect(box).toHaveClass('border-destructive/40')
    expect(screen.getByRole('button', { name: '조치' })).toBeInTheDocument()
    expect(screen.queryByTestId('issue-workflow-suspended-guide')).not.toBeInTheDocument()
  })

  test('recoverButton_opensRecoverDialog', async () => {
    const { user } = renderScreen(banner(), { handlers: handlers(suspended) })
    await user.click(await screen.findByRole('button', { name: '조치' }))
    expect(await screen.findByText('조치 고르기')).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: '다시 시도' })).toBeInTheDocument()
  })

  test('recoverDialog_sendsRetryWithRevision', async () => {
    const recovers: unknown[] = []
    const { user } = renderScreen(banner(), {
      handlers: [
        ...handlers(suspended),
        http.post(`${API}/issues/7/workflow/recover`, async ({ request }) => {
          recovers.push(await request.json())
          return HttpResponse.json(suspended)
        }),
      ],
    })
    await user.click(await screen.findByRole('button', { name: '조치' }))
    await user.click(await screen.findByRole('radio', { name: '다시 시도' }))
    await user.click(screen.getByRole('button', { name: '확인' }))
    await waitFor(() => expect(recovers).toEqual([{ action: 'RETRY', expectedRevision: 4 }]))
  })

  test.each([
    ['RUNNING', { ...suspended, status: 'RUNNING' }],
    ['WAITING', { ...suspended, status: 'WAITING' }],
    ['COMPLETED', { ...suspended, status: 'COMPLETED' }],
    ['실행 없음', noRun],
  ])('notSuspended_%s_rendersNothing', async (_name, view) => {
    let gets = 0
    renderScreen(banner(), {
      handlers: [http.get(`${API}/issues/7/workflow`, () => { gets++; return HttpResponse.json(view) }), http.get(`${API}/workflows/3/versions/2`, () => HttpResponse.json(version))],
    })
    await waitFor(() => expect(gets).toBeGreaterThan(0))
    await new Promise((r) => setTimeout(r, 50))
    expect(screen.queryByTestId('issue-workflow-suspended-banner')).not.toBeInTheDocument()
    // WP-2437: 멈추지 않은 실행에도 RecoverActions 가 붙어 있으므로 「조치」 단추가 없는지 함께 본다.
    expect(screen.queryByRole('button', { name: '조치' })).not.toBeInTheDocument()
  })

  // WP-2437: 조치 요청 중 다시 읽기가 RUNNING 이 되면 배너 틀은 내려가도 창은 남고, 실패하면 창 안에 오류가 보인다.
  test('banner_recover_runBecameRunningDuringRequest_keepsDialogShowsError', async () => {
    let view: object = suspended
    let release = () => {}
    const hold = new Promise<void>((r) => { release = r })
    const { user, queryClient } = renderScreen(banner(), {
      handlers: [
        http.get(`${API}/issues/7/workflow`, () => HttpResponse.json(view)),
        http.get(`${API}/workflows/3/versions/2`, () => HttpResponse.json(version)),
        http.post(`${API}/issues/7/workflow/recover`, async () => {
          await hold
          return HttpResponse.json({ code: 'INTERNAL', message: '조치에 실패했습니다' }, { status: 500 })
        }),
      ],
    })
    await user.click(await screen.findByRole('button', { name: '조치' }))
    await user.click(await screen.findByRole('radio', { name: '다시 시도' }))
    await user.click(screen.getByRole('button', { name: '확인' }))
    view = { ...suspended, status: 'RUNNING' }
    await queryClient.invalidateQueries()
    await waitFor(() => expect(screen.queryByTestId('issue-workflow-suspended-banner')).not.toBeInTheDocument())
    expect(screen.getByRole('dialog')).toBeVisible()
    release()
    expect(await screen.findByRole('alert')).toHaveTextContent('조치에 실패했습니다')
    expect(screen.getByRole('dialog')).toBeVisible()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(screen.queryByRole('button', { name: '조치' })).not.toBeInTheDocument()
  })

  // WP-2437: 같은 이슈의 RecoverActions 가 둘 떠 있어도(배너 둘) 창을 연 쪽만 창을 붙잡는다.
  test('twoInstances_onlyOpenedOneHoldsDialog', async () => {
    let view: object = suspended
    let release = () => {}
    const hold = new Promise<void>((r) => { release = r })
    const { user, queryClient } = renderScreen(<>{banner()}{banner()}</>, {
      handlers: [
        http.get(`${API}/issues/7/workflow`, () => HttpResponse.json(view)),
        http.get(`${API}/workflows/3/versions/2`, () => HttpResponse.json(version)),
        http.post(`${API}/issues/7/workflow/recover`, async () => {
          await hold
          return HttpResponse.json({ code: 'INTERNAL', message: '조치에 실패했습니다' }, { status: 500 })
        }),
      ],
    })
    const buttons = await screen.findAllByRole('button', { name: '조치' })
    await user.click(buttons[0])
    await user.click(await screen.findByRole('radio', { name: '다시 시도' }))
    await user.click(screen.getByRole('button', { name: '확인' }))
    view = { ...suspended, status: 'RUNNING' }
    await queryClient.invalidateQueries()
    await waitFor(() => expect(screen.queryByTestId('issue-workflow-suspended-banner')).not.toBeInTheDocument())
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    release()
    expect(await screen.findByRole('alert')).toHaveTextContent('조치에 실패했습니다')
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
  })

  test('noEditPermission_guideOnly_noButton', async () => {
    renderScreen(banner({ canEdit: false }), { handlers: handlers(suspended) })
    expect(await screen.findByTestId('issue-workflow-suspended-title')).toBeInTheDocument()
    expect(screen.getByTestId('issue-workflow-suspended-guide')).toHaveTextContent('프로젝트 관리자·담당자에게 조치를 요청하세요')
    expect(screen.getByTestId('issue-workflow-suspended-reason')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '조치' })).not.toBeInTheDocument()
  })

  test('closedIssue_guideOnly_noButton', async () => {
    renderScreen(banner({ closed: true }), { handlers: handlers(suspended) })
    expect(await screen.findByTestId('issue-workflow-suspended-guide')).toHaveTextContent('닫힌 이슈')
    expect(screen.queryByRole('button', { name: '조치' })).not.toBeInTheDocument()
  })

  // 두 배너는 상태(WAITING / SUSPENDED)로 배타 — 같은 이슈에서 동시에 뜨지 않는다.
  test('humanTurnBanner_andSuspendedBanner_neverBothShown', async () => {
    const waiting = { ...suspended, status: 'WAITING', currentNode: { ...suspended.currentNode, type: 'human_task', suspendReason: null, nodeRunStatus: 'ACTIVE' }, outcomes: [{ key: 'ok', name: 'ok', toNode: 'end', requiredOutputs: [], requireComment: false, assignTo: null, candidateAssignees: [], assigneeRequired: null }] }
    const both = (view: object) => renderScreen(<><IssueWorkflowBanner issueId={7} projectKey="WP" meId={1} />{banner()}</>, { handlers: handlers(view) })
    const first = both(waiting)
    expect(await screen.findByTestId('issue-workflow-banner')).toBeInTheDocument()
    expect(screen.queryByTestId('issue-workflow-suspended-banner')).not.toBeInTheDocument()
    first.unmount()
    both(suspended)
    expect(await screen.findByTestId('issue-workflow-suspended-banner')).toBeInTheDocument()
    expect(screen.queryByTestId('issue-workflow-banner')).not.toBeInTheDocument()
  })
})
