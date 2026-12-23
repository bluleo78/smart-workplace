// 워크플로우 조치 필요 배너(WP-2362) — 멈춘(SUSPENDED) 실행에만 빨간 배너, 멈춘 까닭, 「조치」 단추와 조치 창.
// 사람 차례 배너(WAITING)와 상태가 배타인지, 권한·닫힌 이슈에서 단추가 빠지고 안내만 남는지, 카드의 아이콘 단추가 그대로인지 본다.
import { act, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { afterEach, describe, expect, test, vi } from 'vitest'

import { client } from '@/api/client'
import { server } from '@/test/msw/server'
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
/**
 * closed 를 밖에서 바꿀 수 있는 배너 틀(WP-2439) — renderScreen 의 rerender 는 공급자(QueryClient 등)까지 걷어 내므로,
 * 상태를 가진 감싸개를 그려 setClosed 로 prop 만 바꾼다.
 */
function closableBanner() {
  const control: { setClosed: (c: boolean) => void } = { setClosed: () => {} }
  function Harness() {
    const [closed, setClosed] = useState(false)
    control.setClosed = setClosed
    return banner({ closed })
  }
  return { ui: <Harness />, close: () => act(() => control.setClosed(true)), reopen: () => act(() => control.setClosed(false)) }
}
const handlers = (view: object) => [
  http.get(`${API}/issues/7/workflow`, () => HttpResponse.json(view)),
  http.get(`${API}/workflows/3/versions/2`, () => HttpResponse.json(version)),
]

describe('워크플로우 조치 필요 배너', () => {
  afterEach(() => { vi.restoreAllMocks() })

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

  // WP-3035 — 오프라인 2시간으로 멈춘 실행: rule 은 UNRESPONSIVE 그대로, cause OFFLINE 이 제목·까닭 머리말을 가른다.
  test('offlineCause_showsOfflineTitleAndHeadline', async () => {
    const offline = {
      ...suspended,
      currentNode: { ...suspended.currentNode, suspendReason: { rule: 'UNRESPONSIVE', cause: 'OFFLINE', message: '담당 AI 봇 2시간째 오프라인 · 마지막 접속 09:10' } },
    }
    renderScreen(banner(), { handlers: handlers(offline) })
    await screen.findByTestId('issue-workflow-suspended-banner')
    expect(screen.getByTestId('issue-workflow-suspended-title')).toHaveTextContent('조치 필요 — 담당 AI 오프라인')
    expect(screen.getByTestId('issue-workflow-suspended-reason')).toHaveTextContent('담당 AI 오프라인 — 담당 AI 봇 2시간째 오프라인 · 마지막 접속 09:10')
    expect(screen.getByTestId('issue-workflow-suspended-reason')).not.toHaveTextContent('반응 없음')
  })

  // WP-3243 — 담당 없음: 관리자에게 「담당 바꾸기」(주 단추)가 「조치」 앞에 놓이고 누르면 담당 바꾸기 창이 열린다.
  const unassigned = {
    ...suspended,
    currentNode: {
      ...suspended.currentNode, assignees: [], reassignScope: 'ANY',
      suspendReason: { rule: 'UNRESPONSIVE', cause: 'UNASSIGNED', message: '봇이 이슈 담당에서 빠져 이 단계를 맡은 담당이 없습니다(나, 12/22 10:00)' },
    },
  }
  test('unassignedCause_managerSeesReassignButtonBeforeRecover_opensReassignDialog', async () => {
    const { user } = renderScreen(banner({ canEdit: true, isManager: true }), {
      handlers: [...handlers(unassigned), http.get(`${API}/projects/WP/members`, () => HttpResponse.json([]))],
    })
    await screen.findByTestId('issue-workflow-suspended-banner')
    expect(screen.getByTestId('issue-workflow-suspended-title')).toHaveTextContent('개발 — 조치 필요 — 담당 없음')
    expect(screen.getByTestId('issue-workflow-suspended-reason')).toHaveTextContent('담당 없음 — 봇이 이슈 담당에서 빠져')
    const reassign = screen.getByRole('button', { name: '담당 바꾸기' })
    const recover = screen.getByRole('button', { name: '조치' })
    expect(reassign.compareDocumentPosition(recover) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    await user.click(reassign)
    // ReassignDialog 만의 표지 — 제목 「담당 바꾸기」 + 범위 부제 + 「남길 말」 입력(조치 창에는 없다).
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByRole('heading', { name: '담당 바꾸기' })).toBeInTheDocument()
    expect(within(dialog).getByText('개발 · 프로젝트 구성원 누구나')).toBeInTheDocument()
    expect(within(dialog).getByRole('textbox', { name: '남길 말' })).toBeInTheDocument()
  })
  test('unassignedCause_nonManager_noReassignButton', async () => {
    renderScreen(banner({ canEdit: true, isManager: false }), { handlers: handlers(unassigned) })
    await screen.findByTestId('issue-workflow-suspended-banner')
    expect(screen.queryByRole('button', { name: '담당 바꾸기' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '조치' })).toBeInTheDocument()
  })
  test('unassignedCause_cannotEdit_onlyGuide', async () => {
    renderScreen(banner({ canEdit: false, isManager: true }), { handlers: handlers(unassigned) })
    await screen.findByTestId('issue-workflow-suspended-banner')
    expect(screen.queryByRole('button', { name: '담당 바꾸기' })).not.toBeInTheDocument()
    expect(screen.getByTestId('issue-workflow-suspended-guide')).toHaveTextContent('프로젝트 관리자·담당자에게 조치를 요청하세요.')
  })
  test('otherCause_managerSeesNoReassignButton', async () => {
    renderScreen(banner({ canEdit: true, isManager: true }), { handlers: handlers(suspended) })
    await screen.findByTestId('issue-workflow-suspended-banner')
    expect(screen.queryByRole('button', { name: '담당 바꾸기' })).not.toBeInTheDocument()
  })

  test.each([[undefined], [null], ['PICKUP'], ['SILENCE']])('cause_%s_keepsExistingWording', async (cause) => {
    const view = {
      ...suspended,
      currentNode: { ...suspended.currentNode, suspendReason: { rule: 'UNRESPONSIVE', cause, message: '30분 동안 작업을 시작하지 않았습니다' } },
    }
    renderScreen(banner(), { handlers: handlers(view) })
    await screen.findByTestId('issue-workflow-suspended-banner')
    expect(screen.getByTestId('issue-workflow-suspended-title')).toHaveTextContent('개발 — 조치 필요')
    expect(screen.getByTestId('issue-workflow-suspended-title')).not.toHaveTextContent('오프라인')
    expect(screen.getByTestId('issue-workflow-suspended-reason')).toHaveTextContent('담당 AI 반응 없음 — 30분 동안 작업을 시작하지 않았습니다')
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

  // WP-2438: 닫은(Esc) 창의 요청이 아직 도는 중에 다른 창을 열어도, 그 창은 자기가 제출하지 않았으니 붙잡지 않는다.
  // 예전에는 이슈 단위 요청 수를 두 번째 창이 자기 것으로 세어 RUNNING 이 돼도 내려가지 않았다.
  test('twoInstances_escapedWindowDoesNotMakeOtherWindowHeld', async () => {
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
    const first = await screen.findAllByRole('button', { name: '조치' })
    await user.click(first[0])
    await user.click(await screen.findByRole('radio', { name: '다시 시도' }))
    await user.click(screen.getByRole('button', { name: '확인' }))
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    // 첫 창의 요청은 아직 도는 중 — 두 번째 배너의 「조치」로 새 창을 연다.
    const second = await screen.findAllByRole('button', { name: '조치' })
    await user.click(second[1])
    expect(await screen.findByRole('dialog')).toBeVisible()
    view = { ...suspended, status: 'RUNNING' }
    await queryClient.invalidateQueries()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    // 풀어 둔 첫 요청은 파일 끝의 대기(waitForPendingRequests)가 마무리한다.
    release()
  })

  // WP-2438: 요청이 즉시 실패해도(진행 중 표시가 잠깐도 보이지 않아도) 창은 자기 제출을 기록했으므로 RUNNING 이 돼도 남아 오류를 보인다.
  test('recover_immediateFailure_keepsDialogAfterRunBecomesRunning', async () => {
    let view: object = suspended
    vi.spyOn(client, 'post').mockRejectedValueOnce(new Error('즉시 실패'))
    const { user, queryClient } = renderScreen(banner(), { handlers: handlers(view) })
    await user.click(await screen.findByRole('button', { name: '조치' }))
    await user.click(await screen.findByRole('radio', { name: '다시 시도' }))
    await user.click(screen.getByRole('button', { name: '확인' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('조치를 하지 못했습니다.')
    view = { ...suspended, status: 'RUNNING' }
    server.use(http.get(`${API}/issues/7/workflow`, () => HttpResponse.json(view)))
    await queryClient.invalidateQueries()
    await waitFor(() => expect(screen.queryByTestId('issue-workflow-suspended-banner')).not.toBeInTheDocument())
    expect(screen.getByRole('dialog')).toBeVisible()
    expect(screen.getByRole('alert')).toHaveTextContent('조치를 하지 못했습니다.')
  })

  // WP-2438: 보내지 않고 연 창은 RUNNING 이 되면 닫히고, 닫히면서 모델 없는 본문(「단계 목록을 불러오지 못했습니다」)을 DOM 에 남기지 않는다(회귀 방지 — 이전 코드에서도 통과한다).
  test('unsentDialog_closesWithoutLeavingMissingModelText', async () => {
    let view: object = suspended
    const { user, queryClient } = renderScreen(banner({ isManager: true }), { handlers: handlers(view) })
    await user.click(await screen.findByRole('button', { name: '조치' }))
    expect(await screen.findByRole('dialog')).toBeVisible()
    expect(screen.queryByText('단계 목록을 불러오지 못했습니다')).not.toBeInTheDocument()
    // 다시 읽은 시점부터 창이 사라질 때까지 DOM 에 더해진 노드 중 그 문구가 있었는지 기록한다 — 더해졌다 곧 지워진 노드도 기록(addedNodes)에는 남는다
    // (waitFor 폴링은 한 프레임을 놓친다). 다만 jsdom 에서는 React 가 한 번의 flush 안에서 더하고 지우는지를 구분해 주지 않으므로 이 시험은 회귀 방지용이다.
    let sawMissingModel = false
    const observer = new MutationObserver((records) => {
      if (records.some((r) => [...r.addedNodes].some((n) => n.textContent?.includes('단계 목록을 불러오지 못했습니다')))) sawMissingModel = true
    })
    observer.observe(document.body, { childList: true, subtree: true, characterData: true })
    view = { ...suspended, status: 'RUNNING' }
    server.use(http.get(`${API}/issues/7/workflow`, () => HttpResponse.json(view)))
    try {
      await queryClient.invalidateQueries()
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
      await new Promise((r) => setTimeout(r, 0))
    } finally {
      observer.disconnect()
    }
    expect(sawMissingModel).toBe(false)
  })

  // WP-2439: 요청 중 이슈가 닫히고(closed) 실행도 멈춤이 풀려도 보낸 창은 남아 실패 문구를 보이고, Esc 로 닫으면 배너·단추가 없다.
  test('banner_issueClosedDuringRequest_keepsDialogShowsError', async () => {
    let view: object = suspended
    let release = () => {}
    const hold = new Promise<void>((r) => { release = r })
    const closable = closableBanner()
    const { user, queryClient } = renderScreen(closable.ui, {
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
    view = { ...suspended, status: 'COMPLETED' }
    await queryClient.invalidateQueries()
    closable.close()
    await waitFor(() => expect(screen.queryByTestId('issue-workflow-suspended-banner')).not.toBeInTheDocument())
    expect(screen.getByRole('dialog')).toBeVisible()
    release()
    expect(await screen.findByRole('alert')).toHaveTextContent('조치에 실패했습니다')
    expect(screen.getByRole('dialog')).toBeVisible()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(screen.queryByRole('button', { name: '조치' })).not.toBeInTheDocument()
    expect(screen.queryByTestId('issue-workflow-suspended-banner')).not.toBeInTheDocument()
  })

  // WP-2439: 보내지 않고 연 창은 이슈가 닫히면(여전히 SUSPENDED) 닫히고, 단추 대신 안내만 남는다.
  test('banner_issueClosed_unsentDialogCloses', async () => {
    const closable = closableBanner()
    const { user } = renderScreen(closable.ui, { handlers: handlers(suspended) })
    await user.click(await screen.findByRole('button', { name: '조치' }))
    expect(await screen.findByRole('dialog')).toBeVisible()
    closable.close()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(screen.queryByRole('button', { name: '조치' })).not.toBeInTheDocument()
    expect(screen.getByTestId('issue-workflow-suspended-guide')).toHaveTextContent('닫힌 이슈라 조치할 수 없습니다.')
    // WP-2439 리뷰: 이슈가 다시 열려도(여전히 SUSPENDED) 누르지 않았으니 옛 창이 저절로 열리지 않는다.
    closable.reopen()
    expect(await screen.findByRole('button', { name: '조치' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  // WP-2439: 보낸 창은 실패 뒤 실행이 움직이면(RUNNING·revision 5) 확인을 막고 안내를 보인다.
  test('banner_sentDialog_runMovedAfterFailure_blocksConfirm', async () => {
    let view: object = suspended
    const { user, queryClient } = renderScreen(banner(), {
      handlers: [
        http.get(`${API}/issues/7/workflow`, () => HttpResponse.json(view)),
        http.get(`${API}/workflows/3/versions/2`, () => HttpResponse.json(version)),
        http.post(`${API}/issues/7/workflow/recover`, () => HttpResponse.json({ code: 'INTERNAL', message: '조치에 실패했습니다' }, { status: 500 })),
      ],
    })
    await user.click(await screen.findByRole('button', { name: '조치' }))
    await user.click(await screen.findByRole('radio', { name: '다시 시도' }))
    await user.click(screen.getByRole('button', { name: '확인' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('조치에 실패했습니다')
    view = { ...suspended, status: 'RUNNING', revision: 5 }
    await queryClient.invalidateQueries()
    await waitFor(() => expect(screen.getByTestId('recover-moved-away')).toBeInTheDocument())
    expect(screen.getByRole('button', { name: '확인' })).toBeDisabled()
    expect(screen.getByRole('dialog')).toBeVisible()
  })

  // WP-2439: 모델이 실행이 멈춤을 벗어난 뒤에 도착해도(조회가 SUSPENDED 일 때만 돌던 것을 고쳐) 보낸 창의 선택지를 채운다.
  test('banner_modelArrivesAfterRunLeftSuspended_fillsChoices', async () => {
    let view: object = suspended
    let releaseVersion = () => {}
    const versionGate = new Promise<void>((r) => { releaseVersion = r })
    let releaseRecover = () => {}
    const recoverGate = new Promise<void>((r) => { releaseRecover = r })
    const withOnError = {
      ...version,
      model: {
        ...version.model,
        nodes: [
          { ...version.model.nodes[0], onError: { to: 'fix' } },
          { key: 'fix', name: '수정', type: 'task', use: [], requires: [], outputs: [], outcomes: [], conditions: [] },
        ],
      },
    }
    const { user, queryClient } = renderScreen(banner({ isManager: true }), {
      handlers: [
        http.get(`${API}/issues/7/workflow`, () => HttpResponse.json(view)),
        http.get(`${API}/workflows/3/versions/2`, async () => {
          await versionGate
          return HttpResponse.json(withOnError)
        }),
        http.post(`${API}/issues/7/workflow/recover`, async () => {
          await recoverGate
          return HttpResponse.json({ code: 'INTERNAL', message: '조치에 실패했습니다' }, { status: 500 })
        }),
      ],
    })
    await user.click(await screen.findByRole('button', { name: '조치' }))
    await user.click(await screen.findByRole('radio', { name: '다시 시도' }))
    await user.click(screen.getByRole('button', { name: '확인' }))
    view = { ...suspended, status: 'RUNNING' }
    // 버전 조회가 gate 에 붙잡혀 있으니 invalidate 의 완료를 기다리지 않는다(기다리면 gate 가 풀리기 전엔 끝나지 않는다).
    void queryClient.invalidateQueries()
    await waitFor(() => expect(screen.queryByTestId('issue-workflow-suspended-banner')).not.toBeInTheDocument())
    releaseVersion()
    releaseRecover()
    expect(await screen.findByRole('alert')).toHaveTextContent('조치에 실패했습니다')
    expect(await screen.findByRole('radio', { name: /오류 경로로 보내기/ })).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: '다른 노드로 옮기기' })).toBeInTheDocument()
    expect(screen.queryByText('단계 목록을 불러오지 못했습니다')).not.toBeInTheDocument()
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
