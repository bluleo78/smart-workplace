// 조치 창의 되돌릴 수 없는 단계 경고(WP-2246) — 경고 대상 노드로 옮길 때만 상자·체크가 나오고 체크해야 보낼 수 있다.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'

import { useIssueWorkflow } from '@/lib/workflow'
import type { WorkflowModel } from '@/lib/workflows'
import { renderScreen } from '@/test/renderScreen'

import { RecoverDialog } from './RecoverDialog'

const base = '/api/v1'
const node = (key: string, name: string, extra: object = {}) => ({
  key, name, type: 'agent_task', use: [], requires: [], outputs: [], outcomes: [], conditions: [], ...extra,
})
const model = {
  schema: 's', roles: [], shared: [], layout: [], start: [],
  nodes: [node('start', '시작', { type: 'start' }), node('a', '작성'), node('review', '리뷰', { irreversible: true }), node('merge', '머지', { irreversible: true }), node('b', '검토')],
} as unknown as WorkflowModel

function setup(
  guard: string[] | undefined, passed: string[] = ['start', 'a', 'review'], recoverStatus = 200, current = model.nodes[4],
  extra: { guardState?: 'loading' | 'error' | 'ready'; onReloadGuard?: () => void } = {}, flags: { unassigned?: boolean } = {},
) {
  const posts: Record<string, unknown>[] = []
  const r = renderScreen(
    <RecoverDialog open onOpenChange={() => {}} issueId={70} projectKey="WP" revision={3} currentNode={current} model={model}
      irreversibleGuardNodes={guard} guardState={extra.guardState} onReloadGuard={extra.onReloadGuard} passedNodeKeys={passed} unassigned={flags.unassigned} canManage onDone={() => {}} />,
    {
      handlers: [http.post(base + '/issues/70/workflow/recover', async ({ request }) => { posts.push((await request.json()) as Record<string, unknown>); return recoverStatus === 200 ? HttpResponse.json({}) : HttpResponse.json({ errors: { code: 'WORKFLOW_IRREVERSIBLE_PASSED' }, message: 'x' }, { status: recoverStatus }) })],
    },
  )
  return { ...r, posts }
}

const pickMove = async (user: ReturnType<typeof setup>['user'], to: string) => {
  await user.click(await screen.findByRole('radio', { name: '다른 노드로 옮기기' }))
  await user.selectOptions(screen.getByRole('combobox', { name: '옮길 노드' }), to)
}

describe('조치 창 — 되돌릴 수 없는 단계 경고', () => {
  it('guardNode_showsWarning_confirmDisabledUntilChecked_sendsConfirm', async () => {
    const { user, posts } = setup(['a'])
    await pickMove(user, 'a')
    const box = screen.getByTestId('irreversible-warning')
    expect(box).toHaveTextContent('되돌릴 수 없는 단계 「리뷰」를 이미 지났습니다. 이 단계로 옮기면 그 단계에서 한 일(예: 머지)은 되돌려지지 않습니다.')
    expect(screen.getByRole('button', { name: '확인' })).toBeDisabled()
    await user.click(screen.getByRole('checkbox', { name: '알고 옮기기' }))
    expect(screen.getByRole('button', { name: '확인' })).toBeEnabled()
    await user.click(screen.getByRole('button', { name: '확인' }))
    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0]).toEqual({ action: 'MOVE_TO', toNode: 'a', confirmIrreversible: true, expectedRevision: 3 })
  })

  it('nonGuardNode_noWarning_noConfirmField', async () => {
    const { user, posts } = setup(['a'])
    await pickMove(user, 'review')
    expect(screen.queryByTestId('irreversible-warning')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '확인' }))
    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0]).toEqual({ action: 'MOVE_TO', toNode: 'review', expectedRevision: 3 })
  })

  // 되돌릴 수 없는 노드가 둘이고 하나(리뷰)만 지났으면 안 지난 머지는 문구에 넣지 않는다.
  it('warning_listsOnlyPassedIrreversibleNodes', async () => {
    const { user } = setup(['a'])
    await pickMove(user, 'a')
    const text = screen.getByTestId('irreversible-warning').textContent ?? ''
    expect(text).toContain('「리뷰」')
    expect(text).not.toContain('「머지」')
    expect(text).not.toContain(', 머지')
  })

  // 지금 멈춘 노드가 되돌릴 수 없는 노드면(path 에 leftAt 이 없어도) 그 노드도 지난 것으로 문구에 적는다.
  it('warning_includesCurrentSuspendedIrreversibleNode', async () => {
    const { user } = setup(['a', 'review'], ['start', 'a'], 200, model.nodes[2])
    await pickMove(user, 'a')
    expect(screen.getByTestId('irreversible-warning').textContent ?? '').toContain('「리뷰」')
  })

  it('actionChange_resetsConfirm', async () => {
    const { user } = setup(['a'])
    await pickMove(user, 'a')
    await user.click(screen.getByRole('checkbox', { name: '알고 옮기기' }))
    await user.click(screen.getByRole('radio', { name: '다시 시도' }))
    await user.click(screen.getByRole('radio', { name: '다른 노드로 옮기기' }))
    expect(screen.getByRole('button', { name: '확인' })).toBeDisabled()
  })

  // 가드 목록을 못 받은 채 서버가 409 로 막으면 쉬운 안내가 창 안에 보인다.
  it('serverIrreversible409_showsKoreanGuidance', async () => {
    const { user } = setup(undefined, [], 409)
    await pickMove(user, 'a')
    await user.click(screen.getByRole('button', { name: '확인' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('되돌릴 수 없는 단계를 이미 지났어요')
  })

  // 리뷰 후속(#2045): 경고 자료가 아직 없으면(로딩·실패) 옮기기 확인을 막고 안내한다 — 체크 상자 없이 409 만 되풀이되지 않게.
  it('guardLoading_blocksMoveConfirm_withNotice', async () => {
    const { user, posts } = setup(undefined, [], 200, model.nodes[4], { guardState: 'loading' })
    await pickMove(user, 'a')
    expect(screen.getByTestId('irreversible-guard-missing')).toHaveTextContent('되돌릴 수 없는 단계 정보를 불러오는 중입니다.')
    expect(screen.getByRole('button', { name: '확인' })).toBeDisabled()
    expect(posts).toHaveLength(0)
  })

  it('guardError_offersReload', async () => {
    let reloads = 0
    const { user } = setup(undefined, [], 200, model.nodes[4], { guardState: 'error', onReloadGuard: () => { reloads += 1 } })
    await pickMove(user, 'a')
    expect(screen.getByRole('button', { name: '확인' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: '다시 불러오기' }))
    expect(reloads).toBe(1)
  })

  // 409 WORKFLOW_IRREVERSIBLE_PASSED 를 받으면 조치 훅이 이슈 워크플로우(경고 자료)를 다시 읽는다 — 창을 여는 화면이 어디든(카드·실행 상세).
  it('server409_refetchesIssueWorkflow', async () => {
    let gets = 0
    function Harness() {
      const view = useIssueWorkflow(70)
      return <RecoverDialog open onOpenChange={() => {}} issueId={70} projectKey="WP" revision={3} currentNode={model.nodes[4]} model={model}
        irreversibleGuardNodes={view.data?.irreversibleGuardNodes} passedNodeKeys={[]} canManage onDone={() => {}} />
    }
    const { user } = renderScreen(<Harness />, {
      handlers: [
        http.get(base + '/issues/70/workflow', () => { gets += 1; return HttpResponse.json({ irreversibleGuardNodes: [], path: [] }) }),
        http.post(base + '/issues/70/workflow/recover', () => HttpResponse.json({ errors: { code: 'WORKFLOW_IRREVERSIBLE_PASSED' }, message: 'x' }, { status: 409 })),
      ],
    })
    await waitFor(() => expect(gets).toBe(1))
    await pickMove(user, 'a')
    await user.click(screen.getByRole('button', { name: '확인' }))
    await screen.findByRole('alert')
    await waitFor(() => expect(gets).toBe(2))
  })

  // WP-2438: 창이 제출을 직접 알린다 — 요청이 나가기 전에 한 번, 실패해도 마찬가지(실패면 창 안에 alert).
  it('onSubmitted_calledBeforeRequest_andOnFailure', async () => {
    const order: string[] = []
    const onSubmitted = vi.fn(() => { order.push('submitted') })
    const { user } = renderScreen(
      <RecoverDialog open onOpenChange={() => {}} issueId={70} projectKey="WP" revision={3} currentNode={model.nodes[4]} model={model}
        passedNodeKeys={[]} canManage onSubmitted={onSubmitted} onDone={() => {}} />,
      {
        handlers: [http.post(base + '/issues/70/workflow/recover', () => { order.push('request'); return HttpResponse.json({ errors: { code: 'X' }, message: 'x' }, { status: 500 }) })],
      },
    )
    await user.click(await screen.findByRole('button', { name: '확인' }))
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expect(onSubmitted).toHaveBeenCalledTimes(1)
    expect(order).toEqual(['submitted', 'request'])
  })

  it('noGuardList_noWarning', async () => {
    const { user } = setup(undefined)
    await pickMove(user, 'a')
    expect(screen.queryByTestId('irreversible-warning')).not.toBeInTheDocument()
  })
})

describe('조치 창 — 질문 단계로 옮기기(WP-3084)', () => {
  const qModel = {
    ...model,
    nodes: [...model.nodes, node('ask', '질문', { type: 'human_task', returnTo: 'a', outcomes: [{ key: 'answered' }] })],
  } as unknown as WorkflowModel
  const setupQ = () => {
    const posts: Record<string, unknown>[] = []
    const r = renderScreen(
      <RecoverDialog open onOpenChange={() => {}} issueId={70} projectKey="WP" revision={3} currentNode={model.nodes[4]} model={qModel} canManage onDone={() => {}} />,
      { handlers: [http.post(base + '/issues/70/workflow/recover', async ({ request }) => { posts.push((await request.json()) as Record<string, unknown>); return HttpResponse.json({}) })] },
    )
    return { ...r, posts }
  }

  it('recoverDialog_moveToQuestionNode_requiresQuestion', async () => {
    const { user, posts } = setupQ()
    await user.click(await screen.findByRole('radio', { name: '다른 노드로 옮기기' }))
    await user.selectOptions(screen.getByRole('combobox', { name: '옮길 노드' }), 'ask')
    const box = screen.getByRole('textbox', { name: '질문(필수)' })
    expect(screen.getByText('이슈 챗에 질문 글로 남습니다')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '확인' })).toBeDisabled()
    await user.type(box, '   ')
    expect(screen.getByRole('button', { name: '확인' })).toBeDisabled()
    // 제로폭 공백만 있어도 서버처럼 빈 질문으로 본다
    await user.clear(box)
    await user.paste('\u200B\u200B')
    expect(screen.getByRole('button', { name: '확인' })).toBeDisabled()
    await user.clear(box)
    await user.type(box, '어떻게 할까요?')
    expect(screen.getByRole('button', { name: '확인' })).toBeEnabled()
    await user.click(screen.getByRole('button', { name: '확인' }))
    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0]).toEqual({ action: 'MOVE_TO', toNode: 'ask', comment: '어떻게 할까요?', expectedRevision: 3 })
  })

  it('recoverDialog_switchBackToNormalNode_optional', async () => {
    const { user } = setupQ()
    await user.click(await screen.findByRole('radio', { name: '다른 노드로 옮기기' }))
    await user.selectOptions(screen.getByRole('combobox', { name: '옮길 노드' }), 'ask')
    expect(screen.getByRole('button', { name: '확인' })).toBeDisabled()
    await user.selectOptions(screen.getByRole('combobox', { name: '옮길 노드' }), 'a')
    expect(screen.getByRole('textbox', { name: '남길 말(선택)' })).toBeInTheDocument()
    expect(screen.queryByText('이슈 챗에 질문 글로 남습니다')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '확인' })).toBeEnabled()
  })

  it('recoverDialog_stoppedQuestionNode_notOffered (리뷰 후속 A)', async () => {
    // 서버는 「멈춘 노드 = 대상 질문 단계」이고 미답 질문이 남으면 새 질문 글을 올리지 않는다 — 창은 지금 노드를 옮길 후보에서 빼므로
    // 그 경우를 고를 수 없어, 「질문(필수)」 안내와 서버 처리가 어긋나지 않는다.
    const askNode = qModel.nodes.find((n) => n.key === 'ask')
    const r = renderScreen(
      <RecoverDialog open onOpenChange={() => {}} issueId={70} projectKey="WP" revision={3} currentNode={askNode} model={qModel} canManage onDone={() => {}} />,
      { handlers: [] },
    )
    await r.user.click(await screen.findByRole('radio', { name: '다른 노드로 옮기기' }))
    const options = within(screen.getByRole('combobox', { name: '옮길 노드' })).getAllByRole('option').map((o) => (o as HTMLOptionElement).value)
    expect(options).not.toContain('ask')
    expect(options).toContain('a')
  })
})

// WP-3098: 오류 경로의 대상이 질문 단계면 「오류 경로로 보내기」도 질문이 필수다(서버가 422 로 막는 것과 같게).
describe('조치 창 — 오류 경로가 질문 단계(WP-3098)', () => {
  const setupE = (targetKey: 'ask' | 'a') => {
    const failing = node('fail', '실패', { onError: { to: targetKey } })
    const eModel = {
      ...model,
      nodes: [...model.nodes, failing, node('ask', '질문', { type: 'human_task', returnTo: 'a', outcomes: [{ key: 'answered' }] })],
    } as unknown as WorkflowModel
    const posts: Record<string, unknown>[] = []
    const r = renderScreen(
      <RecoverDialog open onOpenChange={() => {}} issueId={70} projectKey="WP" revision={3} currentNode={failing as never} model={eModel} canManage onDone={() => {}} />,
      { handlers: [http.post(base + '/issues/70/workflow/recover', async ({ request }) => { posts.push((await request.json()) as Record<string, unknown>); return HttpResponse.json({}) })] },
    )
    return { ...r, posts }
  }

  it('onError_toQuestionNode_requiresQuestion', async () => {
    const { user, posts } = setupE('ask')
    // 오류 경로가 있으면 기본 선택이 오류 경로로 보내기다
    const box = await screen.findByRole('textbox', { name: '질문(필수)' })
    expect(screen.getByText('이슈 챗에 질문 글로 남습니다')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '확인' })).toBeDisabled()
    await user.type(box, '   ')
    expect(screen.getByRole('button', { name: '확인' })).toBeDisabled()
    await user.clear(box)
    await user.type(box, '어떻게 할까요?')
    expect(screen.getByRole('button', { name: '확인' })).toBeEnabled()
    await user.click(screen.getByRole('button', { name: '확인' }))
    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0]).toEqual({ action: 'ON_ERROR', comment: '어떻게 할까요?', expectedRevision: 3 })
  })

  it('onError_toNormalNode_commentOptional', async () => {
    const { user, posts } = setupE('a')
    expect(await screen.findByRole('textbox', { name: '남길 말(선택)' })).toBeInTheDocument()
    expect(screen.queryByText('이슈 챗에 질문 글로 남습니다')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '확인' })).toBeEnabled()
    await user.click(screen.getByRole('button', { name: '확인' }))
    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0]).toEqual({ action: 'ON_ERROR', expectedRevision: 3 })
  })

  // 다시 시도는 화면이 미답 질문 여부를 몰라 질문을 강제하지 않는다 — 오류 경로 대상이 질문 단계여도 마찬가지.
  it('retry_notForcedEvenIfErrorTargetIsQuestion', async () => {
    const { user } = setupE('ask')
    await user.click(await screen.findByRole('radio', { name: '다시 시도' }))
    expect(screen.getByRole('textbox', { name: '남길 말(선택)' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '확인' })).toBeEnabled()
  })
})

// WP-2428 리뷰 후속 2: 「보낸 창」 표시를 비우는 onClosed 는 닫힘이 모두 끝난 뒤에 불린다 —
// 닫는 순간에 같이 비우면 창이 즉시 언마운트돼 퇴장 애니메이션과 포커스 복원이 끊긴다.
describe('조치 창 — 닫힘 뒤 알리기', () => {
  it('closeNotifiesOnlyAfterDialogFinishedClosing', async () => {
    let closed = 0
    function Harness() {
      const [open, setOpen] = useState(true)
      return (
        <RecoverDialog open={open} onOpenChange={setOpen} onClosed={() => { closed += 1 }}
          issueId={70} projectKey="WP" revision={3} currentNode={model.nodes[4]} model={model}
          irreversibleGuardNodes={[]} passedNodeKeys={[]} canManage onDone={() => {}} />
      )
    }
    renderScreen(<Harness />, { handlers: [] })
    expect(await screen.findByRole('dialog')).toBeVisible()
    expect(closed).toBe(0)
    // await 없는 동기 클릭 — 닫힘과 같은 틱에는 아직 부르지 않는다(그 때 비우면 퇴장이 끊긴다)
    fireEvent.click(screen.getByRole('button', { name: '취소' }))
    expect(closed).toBe(0)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await waitFor(() => expect(closed).toBe(1))
  })

  // WP-2438 리뷰 후속: 닫힘이 끝나기 전에 창이 통째로 언마운트되면(호출자의 조기 반환 등) onCloseAutoFocus 가 오지 않는다 —
  // 그래도 「보낸 창」 표시가 남지 않게 언마운트 때 한 번 알린다.
  it('unmountBeforeClosingFinished_notifiesClosedOnce', async () => {
    let closed = 0
    const { unmount } = renderScreen(
      <RecoverDialog open onOpenChange={() => {}} onClosed={() => { closed += 1 }}
        issueId={70} projectKey="WP" revision={3} currentNode={model.nodes[4]} model={model}
        irreversibleGuardNodes={[]} passedNodeKeys={[]} canManage onDone={() => {}} />,
      { handlers: [] },
    )
    expect(await screen.findByRole('dialog')).toBeVisible()
    expect(closed).toBe(0)
    unmount()
    expect(closed).toBe(1)
  })
})

// WP-3243 — 담당 없음으로 멈춘 실행은 다시 시도해도 맡을 담당이 없어 곧 다시 멈춘다. 다시 시도를 막고 담당 바꾸기를 먼저 안내한다.
describe('조치 창 — 담당 없음 (WP-3243)', () => {
  it('unassigned_disablesRetry_showsGuide_keepsMoveAndCancel', async () => {
    renderScreen(
      <RecoverDialog open onOpenChange={() => {}} issueId={70} projectKey="WP" revision={3} currentNode={model.nodes[4]} model={model} unassigned canManage onDone={() => {}} />,
      { handlers: [] },
    )
    expect(await screen.findByRole('radio', { name: '다시 시도' })).toBeDisabled()
    expect(screen.getByText('담당 바꾸기를 먼저 해 주세요')).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: '다른 노드로 옮기기' })).toBeEnabled()
    expect(screen.getByRole('radio', { name: '실행 취소' })).toBeEnabled()
    expect(screen.getByRole('button', { name: '취소' })).toBeEnabled()
  })
  // 기본 선택이 없어야 「확인」 한 번에 실행이 취소되지 않는다 — 관리자·비관리자, 단계 목록 유무, 오류 경로 유무와 상관없이 같다.
  it.each([
    { name: '관리자', canManage: true, current: model.nodes[4], m: model },
    { name: '관리자 아님', canManage: false, current: model.nodes[4], m: model },
    { name: '단계 목록을 아직 못 받음', canManage: true, current: undefined, m: undefined },
    { name: '오류 경로가 있음', canManage: true, current: { ...model.nodes[4], onError: { to: 'a' } } as typeof model.nodes[number], m: model },
  ])('unassigned_opensWithNothingPicked_confirmBlocked — $name', async ({ canManage, current, m }) => {
    renderScreen(
      <RecoverDialog open onOpenChange={() => {}} issueId={70} projectKey="WP" revision={3} currentNode={current} model={m} unassigned canManage={canManage} onDone={() => {}} />,
      { handlers: [] },
    )
    expect(await screen.findByRole('radio', { name: '실행 취소' })).not.toBeChecked()
    for (const radio of screen.getAllByRole('radio')) expect(radio).not.toBeChecked()
    expect(screen.getByRole('button', { name: '확인' })).toBeDisabled()
  })
  it('unassigned_pickCancel_enablesConfirm_andSends', async () => {
    const { user, posts } = setup(undefined, [], 200, model.nodes[4], {}, { unassigned: true })
    await user.click(await screen.findByRole('radio', { name: '실행 취소' }))
    await user.click(screen.getByRole('button', { name: '확인' }))
    await waitFor(() => expect(posts).toEqual([{ action: 'CANCEL', expectedRevision: 3 }]))
  })
  it('unassigned_modelArrivesLate_stillNothingPicked', async () => {
    let arrive: () => void = () => {}
    function Harness() {
      const [m, setM] = useState<WorkflowModel | undefined>(undefined)
      arrive = () => setM(model)
      return <RecoverDialog open onOpenChange={() => {}} issueId={70} projectKey="WP" revision={3} currentNode={m?.nodes[4]} model={m} unassigned canManage onDone={() => {}} />
    }
    renderScreen(<Harness />, { handlers: [] })
    await screen.findByRole('radio', { name: '실행 취소' })
    await act(async () => { arrive() })
    expect(screen.getByRole('radio', { name: '다른 노드로 옮기기' })).not.toBeChecked()
    expect(screen.getByRole('radio', { name: '실행 취소' })).not.toBeChecked()
    expect(screen.getByRole('button', { name: '확인' })).toBeDisabled()
  })
  // 열릴 때는 원인을 몰라 다시 시도가 골라져 있다가, 나중에 담당 없음으로 확인되는 경우 — 다른 조치로 옮겨 가지 않고 비워진다.
  it.each([
    { name: '관리자', canManage: true },
    { name: '관리자 아님', canManage: false },
  ])('unassigned_flipsLate_retrySelected_clearsSelection — $name', async ({ canManage }) => {
    // 모달이 바깥을 가리므로 단추 대신 바깥에서 상태를 뒤집는다.
    let flip: () => void = () => {}
    function Harness() {
      const [u, setU] = useState(false)
      flip = () => setU(true)
      return <RecoverDialog open onOpenChange={() => {}} issueId={70} projectKey="WP" revision={3} currentNode={model.nodes[4]} model={model} unassigned={u} canManage={canManage} onDone={() => {}} />
    }
    renderScreen(<Harness />, { handlers: [] })
    expect(await screen.findByRole('radio', { name: '다시 시도' })).toBeChecked()
    await act(async () => { flip() })
    for (const radio of screen.getAllByRole('radio')) expect(radio).not.toBeChecked()
    expect(screen.getByRole('radio', { name: '다시 시도' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '확인' })).toBeDisabled()
  })
  it('unassigned_flipsLate_otherSelection_isKept', async () => {
    // 모달이 바깥을 가리므로 단추 대신 바깥에서 상태를 뒤집는다.
    let flip: () => void = () => {}
    function Harness() {
      const [u, setU] = useState(false)
      flip = () => setU(true)
      return <RecoverDialog open onOpenChange={() => {}} issueId={70} projectKey="WP" revision={3} currentNode={model.nodes[4]} model={model} unassigned={u} canManage onDone={() => {}} />
    }
    const { user } = renderScreen(<Harness />, { handlers: [] })
    await user.click(await screen.findByRole('radio', { name: '실행 취소' }))
    await act(async () => { flip() })
    expect(screen.getByRole('radio', { name: '실행 취소' })).toBeChecked()
  })
  it('unassigned_nonManager_showsAskManagerGuide', async () => {
    renderScreen(
      <RecoverDialog open onOpenChange={() => {}} issueId={70} projectKey="WP" revision={3} currentNode={model.nodes[4]} model={model} unassigned canManage={false} onDone={() => {}} />,
      { handlers: [] },
    )
    expect(await screen.findByText('관리자에게 담당 바꾸기를 요청하세요')).toBeInTheDocument()
    expect(screen.queryByText('담당 바꾸기를 먼저 해 주세요')).not.toBeInTheDocument()
  })
  it('notUnassigned_retryEnabled_noGuide', async () => {
    renderScreen(
      <RecoverDialog open onOpenChange={() => {}} issueId={70} projectKey="WP" revision={3} currentNode={model.nodes[4]} model={model} canManage onDone={() => {}} />,
      { handlers: [] },
    )
    expect(await screen.findByRole('radio', { name: '다시 시도' })).toBeEnabled()
    expect(screen.queryByText('담당 바꾸기를 먼저 해 주세요')).not.toBeInTheDocument()
  })
})
