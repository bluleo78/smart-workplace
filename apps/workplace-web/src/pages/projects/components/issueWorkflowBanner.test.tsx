// 워크플로우 사람 차례 배너(WP-1989) — 결과 고르기·넘기기·「답으로 보내기」.
import { act, fireEvent,screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { useState } from 'react'
import { describe, expect, test, vi } from 'vitest'

import { renderScreen } from '@/test/renderScreen'

import { IssueWorkflowBanner } from './IssueWorkflowBanner'

const API = '/api/v1'
const me = { id: 1, username: 'me', name: '나', kind: 'HUMAN' }
// 서버는 name 을 늘 풀어 보낸다(WP-2158) — 기본 픽스처는 key 와 같은 이름.
const outcome = (o: Record<string, unknown> = {}) => ({ key: 'answered', name: (o.key as string | undefined) ?? 'answered', toNode: 'dev', requiredOutputs: [], requireComment: false, assignTo: null, candidateAssignees: [], assigneeRequired: null, ...o })
function run(over: object = {}) {
  return {
    runId: 11,
    status: 'WAITING',
    revision: 4,
    workflowId: 5,
    versionNo: 7,
    currentNode: { key: 'dev_ask', name: '구현 질문 답변', type: 'human_task', roleKey: null, assignees: [me], enteredAt: new Date().toISOString(), nodeRunStatus: 'ACTIVE', instructions: null },
    outcomes: [outcome()],
    path: [],
    remainingNodeKeys: [],
    // 서버 실제 모양 — askedBy 는 숫자 id, question 은 저장된 댓글 본문.
    context: { _qa: [{ askNode: 'dev', answerNode: 'dev_ask', question: '최대 크기를 얼마로 할까요?', askedBy: 9 }] },
    ...over,
  }
}

function setup(view: object | ((gets: number) => object), moves: Record<string, unknown>[] = [], props: { meId?: number; posted?: { body: string; at: number } | null; onLeave?: () => void } = {}, moveStatus = 200, counter?: { gets: number; delayMs?: number }) {
  // 바깥 입력 — 넘긴 뒤 사용자가 다른 곳으로 초점을 옮긴 경우를 재현한다(WP-2055).
  const screenResult = renderScreen(<><input aria-label="바깥 입력" /><IssueWorkflowBanner issueId={7} projectKey="WP" meId={props.meId ?? 1} posted={props.posted} onLeave={props.onLeave} /></>, {
    handlers: [
      http.get(`${API}/issues/7/workflow`, async () => {
        if (counter) counter.gets++
        // 첫 조회 뒤의 재조회를 늦춰 그 사이 사용자의 초점 이동을 끼워 넣는다.
        if (counter?.delayMs && counter.gets > 1) await new Promise((r) => setTimeout(r, counter.delayMs))
        return HttpResponse.json(typeof view === 'function' ? view(counter?.gets ?? 0) : view)
      }),
      http.post(`${API}/issues/7/workflow/move`, async ({ request }) => {
        moves.push((await request.json()) as Record<string, unknown>)
        if (moveStatus === 409) return HttpResponse.json({ errors: { code: 'WORKFLOW_STALE' }, message: 'stale' }, { status: 409 })
        if (moveStatus === 500) return HttpResponse.json({ message: 'boom' }, { status: 500 })
        return HttpResponse.json(run())
      }),
    ],
  })
  return screenResult
}

describe('워크플로우 사람 차례 배너', () => {
  test('humanTurn_bannerOnlyForAssignee_andOutcomeButtons', async () => {
    setup(run())
    expect(await screen.findByText('구현 질문 답변 — 내 차례')).toBeInTheDocument()
    expect(screen.getByText('「최대 크기를 얼마로 할까요?」')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'answered' })).toBeInTheDocument()
  })

  // WP-2093: 질문 경로 노드(returnTo)는 내가 담당이어도 결과 단추 배너를 그리지 않는다 — 챗 답 글이 실행을 움직인다.
  test('askNode_returnTo_noBannerEvenForAssignee', async () => {
    const counter = { gets: 0 }
    const base = run()
    setup(run({ currentNode: { ...(base.currentNode as object), returnTo: 'dev' } }), [], {}, 200, counter)
    await waitFor(() => expect(counter.gets).toBeGreaterThan(0))
    await new Promise((r) => setTimeout(r, 50))
    expect(screen.queryByTestId('issue-workflow-banner')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'answered' })).not.toBeInTheDocument()
  })

  // WP-2093 리뷰 후속: 질문 노드에 answered 말고 다른 결과도 있으면 배너는 보이되 answered 단추만 뺀다(답은 챗으로).
  test('askNode_withOtherOutcomes_bannerWithoutAnswered', async () => {
    const moves: Record<string, unknown>[] = []
    const base = run()
    setup(run({ currentNode: { ...(base.currentNode as object), returnTo: 'dev' }, outcomes: [outcome(), outcome({ key: 'giveUp', toNode: 'end' })] }), moves)
    const user = userEvent.setup()
    expect(await screen.findByTestId('issue-workflow-banner')).toBeInTheDocument()
    expect(screen.getByText('질문에 대한 답은 이슈 챗에 쓰면 돼요.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'answered' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'giveUp' }))
    await user.click(screen.getByRole('button', { name: '넘기기' }))
    await waitFor(() => expect(moves).toHaveLength(1))
    expect(moves[0]).toMatchObject({ fromNode: 'dev_ask', outcome: 'giveUp' })
  })

  test('humanTurn_notAssignee_noBanner', async () => {
    const counter = { gets: 0 }
    setup(run(), [], { meId: 99 }, 200, counter)
    await waitFor(() => expect(counter.gets).toBeGreaterThan(0))
    await new Promise((r) => setTimeout(r, 50))
    expect(screen.queryByTestId('issue-workflow-banner')).not.toBeInTheDocument()
  })

  test('requireComment_blocksSubmitUntilFilled', async () => {
    const moves: Record<string, unknown>[] = []
    setup(run({ outcomes: [outcome({ requireComment: true })] }), moves)
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'answered' }))
    expect(screen.getByRole('button', { name: '넘기기' })).toBeDisabled()
    await user.type(screen.getByRole('textbox', { name: '의견' }), '25MB')
    expect(screen.getByRole('button', { name: '넘기기' })).toBeEnabled()
    await user.click(screen.getByRole('button', { name: '넘기기' }))
    await waitFor(() =>
      expect(moves).toEqual([{ fromNode: 'dev_ask', outcome: 'answered', comment: '25MB', expectedRevision: 4, runId: 11, idempotencyKey: 'web:7:dev_ask:4:answered' }]),
    )
  })

  test('requiredOutputs_sentTyped', async () => {
    const moves: Record<string, unknown>[] = []
    setup(run({ outcomes: [outcome({ requiredOutputs: [{ key: 'size', type: 'number', name: 'size' }, { key: 'ok', type: 'boolean', name: 'ok' }] })] }), moves)
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'answered' }))
    expect(screen.getByRole('button', { name: '넘기기' })).toBeDisabled()
    await user.type(screen.getByLabelText('size'), '3')
    await user.click(screen.getByRole('checkbox', { name: 'ok' }))
    await user.click(screen.getByRole('button', { name: '넘기기' }))
    await waitFor(() => expect(moves).toHaveLength(1))
    expect(moves[0].outputs).toEqual({ size: 3, ok: true })
  })

  // WP-2181 Ruling 4 — 선택 출력은 항목 select 로 고르고, 항목 안의 값일 때만 넘길 수 있다
  test('choiceOutput_selectOfOptions_sentAsPicked', async () => {
    const moves: Record<string, unknown>[] = []
    setup(run({ outcomes: [outcome({ requiredOutputs: [{ key: 'size', type: 'choice', name: '규모', options: ['큼', '작음'] }] })] }), moves)
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'answered' }))
    const select = screen.getByRole('combobox', { name: '규모' })
    expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual(['고르세요', '큼', '작음'])
    expect(select).toHaveValue('')
    expect(screen.getByRole('button', { name: '넘기기' })).toBeDisabled()
    await user.selectOptions(select, '작음')
    expect(screen.getByRole('button', { name: '넘기기' })).toBeEnabled()
    await user.click(screen.getByRole('button', { name: '넘기기' }))
    await waitFor(() => expect(moves).toHaveLength(1))
    expect(moves[0].outputs).toEqual({ size: '작음' })
  })

  test('changeOutcome_clearsAssigneeAndOutputs', async () => {
    const moves: Record<string, unknown>[] = []
    const cand = { id: 5, username: 'c', name: '후보', kind: 'HUMAN' }
    setup(run({ outcomes: [
      outcome({ key: 'a', candidateAssignees: [cand], assigneeRequired: true, requiredOutputs: [{ key: 'memo', type: 'string', name: 'memo' }] }),
      outcome({ key: 'b', candidateAssignees: [{ ...cand, id: 6, name: '다른후보' }], assigneeRequired: false }),
    ] }), moves)
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'a' }))
    await user.click(screen.getByRole('radio', { name: '후보' }))
    await user.type(screen.getByLabelText('memo'), 'x')
    await user.click(screen.getByRole('button', { name: 'b' }))
    await user.click(screen.getByRole('button', { name: '넘기기' }))
    await waitFor(() => expect(moves).toHaveLength(1))
    // b 로 바꾸면 a 에서 고른 담당·출력은 실리지 않는다.
    expect(moves[0].assigneeIds).toBeUndefined()
    expect(moves[0].outputs).toBeUndefined()
  })

  test('urlOutput_requiresParsableUrl', async () => {
    setup(run({ outcomes: [outcome({ requiredOutputs: [{ key: 'link', type: 'url', name: 'link' }] })] }))
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'answered' }))
    await user.type(screen.getByLabelText('link'), 'not a url')
    expect(screen.getByRole('button', { name: '넘기기' })).toBeDisabled()
    await user.clear(screen.getByLabelText('link'))
    await user.type(screen.getByLabelText('link'), 'https://example.com/a')
    expect(screen.getByRole('button', { name: '넘기기' })).toBeEnabled()
  })

  // 서버(OutputRules)와 같게 host 있는 http(s) 만 url — 'abc:def'·'javascript:x' 는 거절.
  test('urlOutput_rejectsNonHttpSchemes', async () => {
    setup(run({ outcomes: [outcome({ requiredOutputs: [{ key: 'link', type: 'url', name: 'link' }] })] }))
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'answered' }))
    for (const bad of ['abc:def', 'javascript:x']) {
      await user.clear(screen.getByLabelText('link'))
      await user.type(screen.getByLabelText('link'), bad)
      expect(screen.getByRole('button', { name: '넘기기' })).toBeDisabled()
    }
    await user.clear(screen.getByLabelText('link'))
    await user.type(screen.getByLabelText('link'), 'https://a.b/c')
    expect(screen.getByRole('button', { name: '넘기기' })).toBeEnabled()
  })

  // 들어온 시각을 모르면 오래된 글이 답 후보가 되지 않게 단추를 숨긴다.
  test('enteredAtNull_noSendAsAnswerButton', async () => {
    const base = run()
    setup(run({ currentNode: { ...(base.currentNode as object), enteredAt: null } }), [], { posted: { body: '글', at: Date.now() } })
    await screen.findByRole('button', { name: 'answered' })
    expect(screen.queryByRole('button', { name: '방금 쓴 글을 답으로 보내기' })).not.toBeInTheDocument()
  })

  test('move_doubleClick_sendsOnceWithSameKey', async () => {
    const moves: Record<string, unknown>[] = []
    setup(run(), moves)
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'answered' }))
    const btn = screen.getByRole('button', { name: '넘기기' })
    // 같은 틱에 두 번 — disabled 가 아니라 ref 방어가 막는지 본다.
    act(() => {
      btn.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      btn.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await waitFor(() => expect(moves).toHaveLength(1))
    await new Promise((r) => setTimeout(r, 50))
    expect(moves).toHaveLength(1)
  })

  test('staleMove_showsRefreshMessage', async () => {
    const counter = { gets: 0 }
    // 재조회는 revision 5·다른 사람 노드를 돌려준다 — 배너가 사라지고 key 가 바뀌어도 안내는 남아야 한다.
    const next = run({ revision: 5, currentNode: { ...run().currentNode, key: 'other', assignees: [{ ...me, id: 2 }] } })
    setup((gets) => (gets <= 1 ? run() : next), [], {}, 409, counter)
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'answered' }))
    await user.click(screen.getByRole('button', { name: '넘기기' }))
    expect(await screen.findByText('그사이 단계가 바뀌었어요. 새로 불러왔어요.')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByTestId('issue-workflow-banner')).not.toBeInTheDocument())
    expect(screen.getByText('그사이 단계가 바뀌었어요. 새로 불러왔어요.')).toBeInTheDocument()
  })

  test('answerNodeActive_humanChatPost_offersSendAsAnswer_noAutoMove', async () => {
    const moves: Record<string, unknown>[] = []
    setup(run(), moves, { posted: { body: '25MB 로 해 주세요', at: Date.now() + 1000 } })
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: '방금 쓴 글을 답으로 보내기' }))
    expect(await screen.findByDisplayValue('25MB 로 해 주세요')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '넘기기' })).toBeEnabled()
    expect(moves).toHaveLength(0)
  })

  test('postedBeforeNodeEntered_noSendAsAnswerButton', async () => {
    setup(run(), [], { posted: { body: '옛 글', at: Date.now() - 3_600_000 } })
    await screen.findByText('구현 질문 답변 — 내 차례')
    expect(screen.queryByRole('button', { name: '방금 쓴 글을 답으로 보내기' })).not.toBeInTheDocument()
  })

  // 브라우저 시계가 서버보다 늦어도(노드 진입 30초 전으로 보여도) 1분 여유 안이면 후보로 본다.
  test('postedWithinClockSkew_stillOffersSendAsAnswer', async () => {
    setup(run(), [], { posted: { body: '시계가 느린 글', at: Date.now() - 30_000 } })
    expect(await screen.findByRole('button', { name: '방금 쓴 글을 답으로 보내기' })).toBeInTheDocument()
  })

  test('assigneeRequired_noCandidates_showsReason', async () => {
    setup(run({ outcomes: [outcome({ assigneeRequired: true })] }))
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'answered' }))
    expect(screen.getByText('넘길 수 있는 담당 후보가 없어요. 프로젝트 관리자에게 알려 주세요.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '넘기기' })).toBeDisabled()
  })

  test('assigneeRequired_pickCandidate_sendsAssigneeIds', async () => {
    const moves: Record<string, unknown>[] = []
    const dev = { id: 5, username: 'dev', name: '개발자', kind: 'HUMAN' }
    setup(run({ outcomes: [outcome({ assigneeRequired: true, candidateAssignees: [dev, { ...dev, id: 6, name: '다른이' }] })] }), moves)
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'answered' }))
    expect(screen.getByRole('button', { name: '넘기기' })).toBeDisabled()
    await user.click(within(screen.getByRole('radiogroup', { name: '다음 담당' })).getByRole('radio', { name: '개발자' }))
    await user.click(screen.getByRole('button', { name: '넘기기' }))
    await waitFor(() => expect(moves).toHaveLength(1))
    expect(moves[0].assigneeIds).toEqual([5])
  })

  // WP-2055 — 넘긴 뒤 초점. 눌렀던 단추가 사라져도 초점이 body 로 떨어지지 않아야 한다.
  test('movedAgain_focusesNewTitle', async () => {
    const counter = { gets: 0 }
    const next = run({ revision: 5, currentNode: { ...run().currentNode, key: 'qa', name: 'QA 확인' } })
    setup((gets) => (gets <= 1 ? run() : next), [], {}, 200, counter)
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'answered' }))
    await user.click(screen.getByRole('button', { name: '넘기기' }))
    await waitFor(() => expect(screen.getByTestId('issue-workflow-banner-title')).toHaveFocus())
    expect(screen.getByTestId('issue-workflow-banner-title')).toHaveTextContent(/^QA 확인 — 내 차례/)
  })

  // WP-2055 리뷰 후속: 넘기기가 실패(500)하면 표지를 지운다 — 뒤에 남이 옮겨 배너가 사라져도 onLeave 로 초점을 뺏지 않는다.
  test('moveFailed_thenOthersMove_doesNotCallOnLeave', async () => {
    const counter = { gets: 0 }
    const onLeave = vi.fn()
    const away = run({ revision: 5, currentNode: { ...run().currentNode, assignees: [{ ...me, id: 2 }] } })
    const { queryClient } = setup((gets) => (gets <= 1 ? run() : away), [], { onLeave }, 500, counter)
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'answered' }))
    await user.click(screen.getByRole('button', { name: '넘기기' }))
    await screen.findByText('다음 단계로 넘기지 못했어요.')
    await act(() => queryClient.invalidateQueries())
    await waitFor(() => expect(screen.queryByTestId('issue-workflow-banner')).not.toBeInTheDocument())
    expect(onLeave).not.toHaveBeenCalled()
  })

  // 리뷰 후속(code-review): 다른 이슈로 바뀌면 앞 이슈의 표지를 버린다.
  test('issueChangedWhileMoving_doesNotCallOnLeaveForNewIssue', async () => {
    const onLeave = vi.fn()
    let release: () => void = () => {}
    // 같은 자리에서 이슈만 바꾸는 부모 — 단추로 7 → 8.
    function Switcher() {
      const [id, setId] = useState(7)
      return (
        <>
          <button type="button" onClick={() => setId(8)}>이슈 바꾸기</button>
          <IssueWorkflowBanner issueId={id} projectKey="WP" meId={1} onLeave={onLeave} />
        </>
      )
    }
    renderScreen(<Switcher />, {
      handlers: [
        http.get(`${API}/issues/7/workflow`, () => HttpResponse.json(run())),
        http.get(`${API}/issues/8/workflow`, () => HttpResponse.json(run({ runId: 99, currentNode: { ...run().currentNode, assignees: [{ ...me, id: 2 }] } }))),
        http.post(`${API}/issues/7/workflow/move`, async () => {
          await new Promise<void>((res) => { release = res })
          return HttpResponse.json(run())
        }),
      ],
    })
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'answered' }))
    await user.click(screen.getByRole('button', { name: '넘기기' }))
    // 요청이 걸린 동안 같은 자리에서 다른 이슈(8)로 바뀐다.
    // 초점을 잃은 상태(body)에서 바꾼다 — fireEvent 는 초점을 옮기지 않는다(바뀐 이슈의 상태 변화를 내 떠남으로 오해하면 onLeave 가 불린다).
    ;(document.activeElement as HTMLElement | null)?.blur()
    fireEvent.click(screen.getByRole('button', { name: '이슈 바꾸기' }))
    await waitFor(() => expect(screen.queryByTestId('issue-workflow-banner')).not.toBeInTheDocument())
    await act(() => new Promise((res) => setTimeout(res, 50)))
    release()
    expect(onLeave).not.toHaveBeenCalled()
  })

  test('movedAway_callsOnLeaveOnce', async () => {
    const counter = { gets: 0 }
    const onLeave = vi.fn()
    const next = run({ revision: 5, currentNode: { ...run().currentNode, assignees: [{ ...me, id: 2 }] } })
    setup((gets) => (gets <= 1 ? run() : next), [], { onLeave }, 200, counter)
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'answered' }))
    await user.click(screen.getByRole('button', { name: '넘기기' }))
    await waitFor(() => expect(onLeave).toHaveBeenCalledTimes(1))
    expect(screen.queryByTestId('issue-workflow-banner')).not.toBeInTheDocument()
  })

  // 남이 옮겨 배너가 사라진 경우 — queryClient 무효화로 재조회를 일으킨다.
  test('othersMove_doesNotCallOnLeave', async () => {
    const counter = { gets: 0 }
    const onLeave = vi.fn()
    const next = run({ revision: 5, currentNode: { ...run().currentNode, assignees: [{ ...me, id: 2 }] } })
    const { queryClient } = setup((gets) => (gets <= 1 ? run() : next), [], { onLeave }, 200, counter)
    await screen.findByTestId('issue-workflow-banner')
    // 내가 넘기지 않고 다른 사람이 옮긴 뒤의 재조회 — 캐시를 무효화해 두 번째 응답을 받는다.
    await act(() => queryClient.invalidateQueries())
    await waitFor(() => expect(screen.queryByTestId('issue-workflow-banner')).not.toBeInTheDocument())
    expect(onLeave).not.toHaveBeenCalled()
  })

  // 넘겼는데 재조회가 같은 revision 이면 표지를 지운다 — 뒤에 남이 옮겨 사라져도 onLeave 를 부르지 않는다.
  test('movedSameRevision_thenOthersMove_doesNotCallOnLeave', async () => {
    const counter = { gets: 0 }
    const onLeave = vi.fn()
    const away = run({ revision: 5, currentNode: { ...run().currentNode, assignees: [{ ...me, id: 2 }] } })
    // 1~2회째(첫 조회·넘긴 뒤 재조회)는 같은 revision, 3회째부터 남이 옮긴 상태.
    const { queryClient } = setup((gets) => (gets <= 2 ? run() : away), [], { onLeave }, 200, counter)
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'answered' }))
    await user.click(screen.getByRole('button', { name: '넘기기' }))
    await waitFor(() => expect(counter.gets).toBe(2))
    await act(() => new Promise((r) => setTimeout(r, 20)))
    await act(() => queryClient.invalidateQueries())
    await waitFor(() => expect(screen.queryByTestId('issue-workflow-banner')).not.toBeInTheDocument())
    expect(onLeave).not.toHaveBeenCalled()
  })

  // 넘긴 뒤 재조회가 오기 전에 사용자가 바깥 입력으로 옮겼으면 배너가 떠나도 onLeave 로 초점을 뺏지 않는다.
  test('movedAway_userFocusedElsewhere_doesNotCallOnLeave', async () => {
    const counter = { gets: 0, delayMs: 300 }
    const moves: Record<string, unknown>[] = []
    const onLeave = vi.fn()
    const next = run({ revision: 5, currentNode: { ...run().currentNode, assignees: [{ ...me, id: 2 }] } })
    setup((gets) => (gets <= 1 ? run() : next), moves, { onLeave }, 200, counter)
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'answered' }))
    await user.click(screen.getByRole('button', { name: '넘기기' }))
    await waitFor(() => expect(moves).toHaveLength(1))
    const input = screen.getByRole('textbox', { name: '바깥 입력' })
    input.focus()
    await waitFor(() => expect(screen.queryByTestId('issue-workflow-banner')).not.toBeInTheDocument())
    expect(onLeave).not.toHaveBeenCalled()
    expect(input).toHaveFocus()
  })

  // 같은 이유로, 새 단계도 내 차례인 경우 새 제목이 초점을 뺏지 않는다.
  test('movedAgain_userFocusedElsewhere_doesNotFocusTitle', async () => {
    const counter = { gets: 0, delayMs: 300 }
    const moves: Record<string, unknown>[] = []
    const next = run({ revision: 5, currentNode: { ...run().currentNode, key: 'qa', name: 'QA 확인' } })
    setup((gets) => (gets <= 1 ? run() : next), moves, {}, 200, counter)
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'answered' }))
    await user.click(screen.getByRole('button', { name: '넘기기' }))
    await waitFor(() => expect(moves).toHaveLength(1))
    const input = screen.getByRole('textbox', { name: '바깥 입력' })
    input.focus()
    await waitFor(() => expect(screen.getByTestId('issue-workflow-banner-title')).toHaveTextContent(/^QA 확인/))
    expect(screen.getByTestId('issue-workflow-banner-title')).not.toHaveFocus()
    expect(input).toHaveFocus()
  })

  // 409(낡은 화면) 뒤 재조회로 새 revision 이 뜨면 본문이 다시 마운트돼 넘기기 단추가 사라진다 — 초점이 body 로 떨어지지 않고 새 제목으로 간다.
  test('moveStale_focusesNewTitle', async () => {
    const counter = { gets: 0 }
    const next = run({ revision: 5, currentNode: { ...run().currentNode, key: 'qa', name: 'QA 확인' } })
    setup((gets) => (gets <= 1 ? run() : next), [], {}, 409, counter)
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'answered' }))
    await user.click(screen.getByRole('button', { name: '넘기기' }))
    expect(await screen.findByText('그사이 단계가 바뀌었어요. 새로 불러왔어요.')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByTestId('issue-workflow-banner-title')).toHaveTextContent(/^QA 확인/))
    await waitFor(() => expect(screen.getByTestId('issue-workflow-banner-title')).toHaveFocus())
  })

  // WP-2060 — 결과를 고르면 스크린리더가 고른 결과·아래 폼을 듣는다(aria-pressed·status·group).
  test('outcome_pick_announcesFormAndPressedState', async () => {
    setup(run({ outcomes: [outcome({ key: 'a', requireComment: true }), outcome({ key: 'b' })] }))
    const user = userEvent.setup()
    const banner = await screen.findByTestId('issue-workflow-banner')
    const status = within(banner).getByRole('status')
    expect(status).toHaveTextContent(/^$/)
    expect(screen.getByRole('button', { name: 'a' })).toHaveAttribute('aria-pressed', 'false')
    await user.click(screen.getByRole('button', { name: 'a' }))
    expect(screen.getByRole('button', { name: 'a' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'b' })).toHaveAttribute('aria-pressed', 'false')
    expect(status).toHaveTextContent('「a」 결과를 골랐어요. 아래에서 의견(필수)을 적고 넘기기를 누르세요.')
    expect(screen.getByRole('group', { name: '「a」 결과 입력' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'b' }))
    expect(status).toHaveTextContent('「b」 결과를 골랐어요. 아래에서 의견을 적고 넘기기를 누르세요.')
    expect(screen.getByRole('group', { name: '「b」 결과 입력' })).toBeInTheDocument()
  })

  test('outcome_pick_announcesRequiredFieldsAndNoCandidate', async () => {
    const cand = { id: 5, username: 'dev', name: '개발자', kind: 'HUMAN' }
    setup(run({ outcomes: [
      outcome({ key: 'a', requiredOutputs: [{ key: 'link', type: 'url', name: 'link' }], assigneeRequired: true, candidateAssignees: [cand] }),
      outcome({ key: 'b', assigneeRequired: true }),
    ] }))
    const user = userEvent.setup()
    const status = within(await screen.findByTestId('issue-workflow-banner')).getByRole('status')
    await user.click(screen.getByRole('button', { name: 'a' }))
    expect(status).toHaveTextContent('「a」 결과를 골랐어요. 아래에서 필수 항목(link·다음 담당)을 채우고 의견을 적고 넘기기를 누르세요.')
    await user.click(screen.getByRole('button', { name: 'b' }))
    expect(status).toHaveTextContent('「b」 결과를 골랐어요. 넘길 수 있는 담당 후보가 없어 넘길 수 없어요.')
  })

  // WP-2158 — 단추·안내·입력 칸에 키 대신 표시 이름을 쓴다(키는 그대로 서버로 간다).
  test('outcomeNames_shownInButtonsAnnounceAndOutputLabels', async () => {
    const moves: Record<string, unknown>[] = []
    setup(run({ outcomes: [
      outcome({ key: 'approve', name: '승인', requiredOutputs: [{ key: 'tag', type: 'string', name: '태그' }] }),
      outcome({ key: 'reject', name: 'reject' }),
    ] }), moves)
    const user = userEvent.setup()
    const status = within(await screen.findByTestId('issue-workflow-banner')).getByRole('status')
    expect(screen.getByRole('button', { name: '승인' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'reject' })).toBeInTheDocument()
    expect(screen.queryByText('approve')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '승인' }))
    expect(status).toHaveTextContent('「승인」 결과를 골랐어요')
    expect(screen.getByRole('group', { name: '「승인」 결과 입력' })).toBeInTheDocument()
    await user.type(screen.getByLabelText('태그'), 'v1')
    await user.click(screen.getByRole('button', { name: '넘기기' }))
    await waitFor(() => expect(moves).toHaveLength(1))
    expect(moves[0]).toMatchObject({ outcome: 'approve', outputs: { tag: 'v1' } })
  })

  // WP-2158 리뷰 후속 — 서버 name 이 없는 응답(옛 서버)이어도 단추·안내·입력 칸이 기본 이름·키로 보인다.
  test('outcomeNamesMissing_fallBackToDefaultNameOrKey', async () => {
    setup(run({ outcomes: [
      outcome({ key: 'ask', name: undefined, requiredOutputs: [{ key: 'memo', type: 'string' }] }),
      outcome({ key: 'approve', name: null }),
    ] }))
    const user = userEvent.setup()
    const status = within(await screen.findByTestId('issue-workflow-banner')).getByRole('status')
    expect(screen.getByRole('button', { name: '질문' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'approve' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '질문' }))
    expect(status).toHaveTextContent('「질문」 결과를 골랐어요')
    expect(status).toHaveTextContent('필수 항목(memo)')
    expect(screen.getByRole('group', { name: '「질문」 결과 입력' })).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: 'memo' })).toBeInTheDocument()
  })

  // WP-2266 — 노드 지시는 길이와 상관없이 처음엔 접혀 있고 「지시 보기」로 펼친다. 다른 노드로 넘어가면 다시 접힌다.
  test('instructions_alwaysCollapsed_expandOnClick_resetOnNodeChange', async () => {
    const first = run({ currentNode: { ...(run().currentNode as object), instructions: '짧은 지시' } })
    const next = run({ currentNode: { ...(run().currentNode as object), key: 'qa', name: 'QA 확인', instructions: '다음 지시' } })
    const counter = { gets: 0 }
    setup((gets) => (gets <= 1 ? first : next), [], {}, 200, counter)
    const user = userEvent.setup()
    const toggle = await screen.findByRole('button', { name: '지시 보기' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText('짧은 지시')).not.toBeInTheDocument()
    await user.click(toggle)
    expect(screen.getByText('짧은 지시')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '지시 접기' })).toHaveAttribute('aria-expanded', 'true')
    await user.click(screen.getByRole('button', { name: 'answered' }))
    await user.click(screen.getByRole('button', { name: '넘기기' }))
    await waitFor(() => expect(screen.getByTestId('issue-workflow-banner-title')).toHaveTextContent(/^QA 확인/))
    expect(screen.getByRole('button', { name: '지시 보기' })).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText('다음 지시')).not.toBeInTheDocument()
  })

  test('instructions_renderedAsMarkdown', async () => {
    const base = run()
    setup(run({ currentNode: { ...(base.currentNode as object), instructions: '### 확인할 것\n\n| 항목 | 값 |\n|---|---|\n| 태그 | v1 |\n\n- 하나\n- 둘' } }))
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: '지시 보기' }))
    const banner = screen.getByTestId('issue-workflow-banner')
    expect(within(banner).getByRole('heading', { name: '확인할 것' })).toBeInTheDocument()
    expect(within(banner).getByRole('table')).toBeInTheDocument()
    expect(within(banner).getAllByRole('listitem')).toHaveLength(2)
  })

  test('instructions_scriptNotRendered', async () => {
    const base = run()
    setup(run({ currentNode: { ...(base.currentNode as object), instructions: '안녕 <script>window.__x=1</script>' } }))
    await userEvent.setup().click(await screen.findByRole('button', { name: '지시 보기' }))
    const banner = screen.getByTestId('issue-workflow-banner')
    expect(banner.querySelector('script')).toBeNull()
  })

  test('header_showsElapsedSinceEntered', async () => {
    setup(run())
    expect(await screen.findByText('· 방금 전')).toBeInTheDocument()
  })

  // WP-2183: 서버가 다음 담당을 자동으로 정한 결과(후보 1명·필수 아님) — 필수 표시 없이 고르지 않고 바로 넘기고, 담당은 서버가 정하므로 assigneeIds 를 보내지 않는다.
  test('nextAssignee_singleCandidateNotRequired_movesWithoutPick', async () => {
    const moves: Record<string, unknown>[] = []
    const p = { ...me, id: 5, name: '개발자', kind: 'HUMAN' }
    setup(run({ outcomes: [outcome({ candidateAssignees: [p], assigneeRequired: false })] }), moves)
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'answered' }))
    // 「다음 담당」 이 필수 항목 안내에 없다.
    expect(screen.queryByText(/필수 항목\(.*다음 담당/)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '넘기기' })).toBeEnabled()
    await user.click(screen.getByRole('button', { name: '넘기기' }))
    await waitFor(() => expect(moves).toHaveLength(1))
    expect(moves[0].assigneeIds).toBeUndefined()
  })

  // WP-2183: 근거 없이 후보가 여럿이고 필수 — 고르기 전엔 넘기기가 막히고, 고른 후보 id 만 보낸다. 화면에 규칙 영어 키가 새지 않는다.
  test('nextAssignee_manyCandidatesRequired_blocksUntilPicked', async () => {
    const moves: Record<string, unknown>[] = []
    const d1 = { ...me, id: 5, name: '개발자1', kind: 'HUMAN' }
    const d2 = { ...me, id: 6, name: '개발자2', kind: 'HUMAN' }
    setup(run({ outcomes: [outcome({ candidateAssignees: [d1, d2], assigneeRequired: true })] }), moves)
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'answered' }))
    expect(screen.getByRole('button', { name: '넘기기' })).toBeDisabled()
    expect(screen.queryByText(/assignTo|keep/)).not.toBeInTheDocument()
    await user.click(within(screen.getByRole('radiogroup', { name: '다음 담당' })).getByRole('radio', { name: '개발자2' }))
    expect(screen.getByRole('button', { name: '넘기기' })).toBeEnabled()
    await user.click(screen.getByRole('button', { name: '넘기기' }))
    await waitFor(() => expect(moves).toHaveLength(1))
    expect(moves[0].assigneeIds).toEqual([6])
    expect(screen.queryByText(/assignTo|keep/)).not.toBeInTheDocument()
  })
  // WP-2266 — 「볼 것」 상자.
  const handoff = (comment: string, over: object = {}) => ({ fromNodeKey: 'review', fromNodeName: '검토 대기 보고', by: { id: 2, username: 'kim', name: '김개발', kind: 'HUMAN' }, at: new Date().toISOString(), commentId: 77, comment, ...over })
  const withHandoff = (h: object | null, over: object = {}) => run({ currentNode: { ...(run().currentNode as object), handoff: h }, context: {}, ...over })

  test('handoff_shownWithHeadAndMarkdown', async () => {
    setup(withHandoff(handoff('### 결과\n\n- 하나\n- 둘')))
    expect(await screen.findByTestId('workflow-handoff-head')).toHaveTextContent('볼 것 · 검토 대기 보고 · 김개발 · 방금 전')
    const box = screen.getByTestId('workflow-handoff-box')
    expect(within(box).getByRole('heading', { name: '결과' })).toBeInTheDocument()
    expect(within(box).getAllByRole('listitem')).toHaveLength(2)
    expect(within(box).queryByRole('button', { name: '전체 보기' })).not.toBeInTheDocument()
  })

  test('handoff_null_noBox_outcomeButtonKeepsName', async () => {
    setup(withHandoff(null, { outcomes: [outcome({ key: 'approve', name: '승인합니다' })] }))
    expect(await screen.findByRole('button', { name: '승인합니다' })).toBeInTheDocument()
    expect(screen.queryByTestId('workflow-handoff-box')).not.toBeInTheDocument()
  })

  test('handoff_longByLines_collapsedThenExpands', async () => {
    const long = Array.from({ length: 11 }, (_, i) => `줄 ${i + 1}`).join('\n\n')
    setup(withHandoff(handoff(long)))
    const user = userEvent.setup()
    const toggle = await screen.findByRole('button', { name: '전체 보기' })
    expect(screen.getByTestId('workflow-handoff-body')).toHaveClass('max-h-40')
    await user.click(toggle)
    expect(screen.getByTestId('workflow-handoff-body')).not.toHaveClass('max-h-40')
    expect(screen.getByRole('button', { name: '접기' })).toHaveAttribute('aria-expanded', 'true')
  })

  test('handoff_longByChars_collapsed', async () => {
    setup(withHandoff(handoff('가'.repeat(801))))
    expect(await screen.findByRole('button', { name: '전체 보기' })).toBeInTheDocument()
  })

  test('handoff_tenNonBlankLines_notCollapsed', async () => {
    const ten = Array.from({ length: 10 }, (_, i) => `줄 ${i + 1}`).join('\n\n')
    setup(withHandoff(handoff(ten)))
    await screen.findByTestId('workflow-handoff-box')
    expect(screen.queryByRole('button', { name: '전체 보기' })).not.toBeInTheDocument()
  })

  test('question_aboveHandoff_withChatLink', async () => {
    setup(withHandoff(handoff('보고 본문'), { context: { _qa: [{ askNode: 'dev', answerNode: 'dev_ask', question: '크기는?\n둘째 줄', askedBy: 9 }] } }))
    const q = await screen.findByTestId('workflow-handoff-question')
    expect(q).toHaveTextContent('「크기는?」')
    const box = screen.getByTestId('workflow-handoff-box')
    expect(q.compareDocumentPosition(within(box).getByText('보고 본문')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

})
