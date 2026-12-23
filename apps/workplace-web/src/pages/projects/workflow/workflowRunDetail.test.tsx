// 워크플로우 실행 상세 — 그래프 칠하기·머리, 사람 차례 배너, 조치 창, 이동 기록(WP-1991).
// 그래프는 실행 버전 원문(versions/<run.versionNo>)을 공용 읽기 전용 캔버스로 그리고, 이동 기록은 상세 밖 형제 칸이다(WP-2237).
import { act, screen, waitFor, within } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { client } from '@/api/client'
import { mkAskModel, mkModel } from '@/test/kits/projects/workflowRunFixtures'
import { renderScreen } from '@/test/renderScreen'

import { WorkflowRunDetail } from './WorkflowRunDetail'

// WP-2810: 캔버스 지연 마운트 신호를 테스트에서 붙잡아 둘 수 있게 한다 — force 가 null 이면 실제 훅(첫 페인트 뒤 true), boolean 이면 그 값으로 고정.
// 값을 바꾸면 구독 중인 화면이 다시 그려지도록 작은 외부 저장소로 둔다(renderScreen 의 rerender 는 공급자를 벗겨 쓸 수 없다).
const deferred = vi.hoisted(() => {
  const listeners = new Set<() => void>()
  const state = { force: null as boolean | null }
  return {
    get: () => state.force,
    set: (v: boolean | null) => { state.force = v; listeners.forEach((l) => l()) },
    subscribe: (l: () => void) => { listeners.add(l); return () => { listeners.delete(l) } },
  }
})
vi.mock('@/hooks/useDeferredMount', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/hooks/useDeferredMount')>()
  const react = await import('react')
  return {
    useDeferredMount: (enabled?: boolean) => {
      const real = actual.useDeferredMount(enabled)
      const force = react.useSyncExternalStore(deferred.subscribe, deferred.get)
      return force ?? real
    },
  }
})

const base = '/api/v1'

// jsdom 에는 ReactFlow 가 쓰는 DOMMatrixReadOnly 가 없다 — 캔버스 테스트와 같은 최소 스텁
beforeAll(() => {
  vi.stubGlobal('DOMMatrixReadOnly', class { m22 = 1 })
})

/** mkModel 과 같은 모양의 실행 버전 원문 — 시작 → a(작성) → b(검토) → end */
const RUN_YAML = `schema: genia/workflow@1
roles: {}
nodes:
  start: { type: start }
  a:
    type: agent_task
    name: 작성
    outcomes:
      done: { to: b }
  b:
    type: human_task
    name: 검토
    outcomes:
      ok: { to: end }
  end: { type: end }
start:
  - { when: { label: go }, to: a }
`

/** mkAskModel 과 같은 모양 — work(작업) → ask → work_ask(질문 답변, returnTo work) → answered → work */
const ASK_YAML = `schema: genia/workflow@1
roles: {}
nodes:
  start: { type: start }
  work:
    type: agent_task
    name: 작업
    outcomes:
      ask: { to: work_ask }
      done: { to: end }
  work_ask:
    type: human_task
    name: 질문 답변
    returnTo: work
    outcomes:
      answered: { to: work }
  end: { type: end }
start:
  - { when: { label: go }, to: work }
`

/** 실행 버전 원문 조회 — 요청한 버전 번호를 모은다. fail 이면 500. */
function versionHandler(seen: string[] = [], fail: () => boolean = () => false, yaml = RUN_YAML) {
  return http.get(base + '/workflows/42/versions/:no', ({ params }) => {
    seen.push(String(params.no))
    return fail() ? new HttpResponse(null, { status: 500 }) : HttpResponse.json({ versionNo: Number(params.no), sourceYaml: yaml, model: mkModel() })
  })
}

const flowNode = (key: string) => document.querySelector<HTMLElement>(`.react-flow__node[data-id="${key}"]`)
const paintOf = (key: string) => flowNode(key)?.querySelector('[data-paint]')?.getAttribute('data-paint') ?? null
const kim = { id: 3, username: 'kim', name: '김', kind: 'HUMAN' as const }
const park = { id: 4, username: 'park', name: '박', kind: 'HUMAN' as const }
const lee = { id: 5, username: 'lee', name: '이', kind: 'HUMAN' as const }
const visit = (id: number, nodeKey: string, nodeName: string, extra: object = {}) => ({
  id, nodeKey, nodeName, visitNo: 1, status: 'COMPLETED', assignees: [], workflowAssigned: [], outcome: null, outcomeName: null, outputs: null,
  commentId: null, waitingReason: null, error: null, actor: null, enteredAt: '2026-11-20T01:00:00Z', leftAt: '2026-11-20T02:00:00Z', viaReturn: false, ...extra,
})

/** 시작 → a(작성, 끝남) → b(검토, 지금) 인 실행 상세. */
function detail(status: string, current: object = {}, run: object = {}) {
  return {
    run: {
      runId: 7, workflowId: 42, versionNo: 2, issueId: 70, issueNumber: 70, issueKey: 'WP-70', title: '로그인 개선', status, revision: 3, currentNode: 'b',
      startedBy: kim, startedAt: '2026-11-20T00:00:00Z', endedAt: null, context: {}, ...run,
    },
    nodeRuns: [
      visit(1, 'a', '작성', { actor: kim, outcome: 'done', outcomeName: 'done', enteredAt: '2026-11-20T00:00:00Z', leftAt: '2026-11-20T01:00:00Z' }),
      visit(2, 'b', '검토', { status: 'ACTIVE', assignees: [park], workflowAssigned: [lee], enteredAt: '2026-11-20T01:00:00Z', leftAt: null, ...current }),
    ],
    events: [],
    model: mkModel(),
  }
}

const issueView = (revision = 3) => ({
  runId: 7, status: 'WAITING', revision, workflowId: 42, versionNo: 2,
  currentNode: { key: 'b', name: '검토', type: 'human_task', roleKey: null, assignees: [park], enteredAt: '2026-11-20T01:00:00Z', nodeRunStatus: 'ACTIVE', instructions: null },
  outcomes: [{ key: 'approve', name: 'approve', to: 'end', requireComment: false, requiredOutputs: [], assigneeRequired: false, candidateAssignees: [] }],
  path: [], remainingNodeKeys: [], context: {}, irreversibleGuardNodes: ['a'],
})

function setup(body: object | (() => object), opts: { canManage?: boolean; canRecover?: boolean; meId?: number; versionFails?: () => boolean; onBack?: () => void; yaml?: string } = {}) {
  const gets = { detail: 0 }
  const versions: string[] = []
  const posts: { url: string; body: Record<string, unknown> }[] = []
  const view = body
  const r = renderScreen(<WorkflowRunDetail runId={7} workflowId={42} projectKey="WP" canManage={opts.canManage ?? false} canRecover={opts.canRecover ?? true} meId={opts.meId ?? 1} onBack={opts.onBack ?? (() => {})} />, {
    path: '/projects/WP/workflow?view=runs&run=7',
    handlers: [
      versionHandler(versions, opts.versionFails, opts.yaml),
      http.get(base + '/workflow-runs/7', () => { gets.detail += 1; return HttpResponse.json(typeof view === 'function' ? (view as () => object)() : view) }),
      http.get(base + '/issues/70/workflow', () => HttpResponse.json(issueView())),
      http.post(base + '/issues/70/workflow/move', async ({ request }) => { posts.push({ url: 'move', body: (await request.json()) as Record<string, unknown> }); return HttpResponse.json(issueView(4)) }),
      http.post(base + '/issues/70/workflow/recover', async ({ request }) => { posts.push({ url: 'recover', body: (await request.json()) as Record<string, unknown> }); return HttpResponse.json(issueView(4)) }),
    ],
  })
  return { ...r, gets, posts, versions }
}

describe('실행 상세', () => {
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); deferred.set(null) })

  it('runDetail_paintsPassedCurrentUnvisited', async () => {
    setup(detail('WAITING'))
    expect(await screen.findByText(/실행 #7 · v2/)).toBeVisible()
    expect(screen.getByText(/김 시작/)).toBeVisible()
    expect(screen.getByRole('link', { name: '이슈 열기 ›' })).toHaveAttribute('href', '/projects/WP/issues/70')
    await waitFor(() => expect(paintOf('a')).toBe('passed'))
    expect(paintOf('b')).toBe('current')
    expect(paintOf('end')).toBe('unvisited')
  })

  // WP-2237: 그래프 원문은 게시 버전이 아니라 실행 버전(run.versionNo)에서 읽고, 실제로 지나간 선(a→b)만 칠한다.
  it('runDetail_graphFromRunVersion_paintsAndTraversedEdges', async () => {
    const { versions } = setup(detail('WAITING', {}, { versionNo: 1 }))
    expect(await screen.findByTestId('workflow-canvas')).toBeInTheDocument()
    expect(versions).toEqual(['1'])
    await waitFor(() => expect(paintOf('b')).toBe('current'))
    expect(paintOf('a')).toBe('passed')
    await waitFor(() => expect(document.querySelectorAll('[data-traversed="true"]')).toHaveLength(1))
    const id = document.querySelector('[data-traversed="true"]')!.closest('.react-flow__edge')!.getAttribute('data-id')
    expect(id?.startsWith('a->b')).toBe(true)
  })

  // WP-2810: 행 클릭 직후 한 덩어리 render 를 쪼갠다 — 캔버스는 첫 페인트 뒤에 올라오고, 그 사이 칸은 스켈레톤이 채운다.
  it('지연_중에는_그래프_스켈레톤_캔버스는_없다', async () => {
    deferred.set(false)
    setup(detail('WAITING'))
    const skeleton = await screen.findByRole('status', { name: '그래프 불러오는 중' })
    expect(skeleton).toHaveAttribute('aria-busy', 'true')
    expect(screen.queryByLabelText('WP-70 실행 그래프')).not.toBeInTheDocument()
    expect(screen.queryByTestId('workflow-canvas')).not.toBeInTheDocument()
  })

  it('지연이_끝나면_캔버스가_나온다', async () => {
    deferred.set(false)
    setup(detail('WAITING'))
    await screen.findByRole('status', { name: '그래프 불러오는 중' })
    act(() => deferred.set(true))
    expect(await screen.findByTestId('workflow-canvas')).toBeInTheDocument()
    expect(screen.queryByRole('status', { name: '그래프 불러오는 중' })).not.toBeInTheDocument()
  })

  it('버전_오류면_지연_없이_오류_안내', async () => {
    deferred.set(false)
    setup(detail('WAITING'), { versionFails: () => true })
    expect(await screen.findByText(/실행 버전을 불러오지 못했습니다\./, undefined, { timeout: 10000 })).toBeVisible()
    expect(screen.queryByRole('status', { name: '그래프 불러오는 중' })).not.toBeInTheDocument()
  })

  // 실제 훅 — 목 없이: 첫 페인트 뒤 transition 으로 캔버스가 나오고, 나온 뒤에는 스켈레톤이 남지 않는다(행 전환은 부모의 key=runId 리마운트라 같은 경로).
  it('realHook_afterFirstPaint_showsCanvasAndNoSkeleton', async () => {
    setup(detail('WAITING'))
    expect(await screen.findByLabelText('WP-70 실행 그래프')).toBeInTheDocument()
    expect(screen.queryByRole('status', { name: '그래프 불러오는 중' })).not.toBeInTheDocument()
  })

  it('runDetail_versionLoadFails_showsErrorAndRetries', async () => {
    let fail = true
    const { user, versions } = setup(detail('WAITING'), { versionFails: () => fail })
    expect(await screen.findByText(/실행 버전을 불러오지 못했습니다\./, undefined, { timeout: 10000 })).toBeVisible()
    expect(screen.queryByTestId('workflow-canvas')).not.toBeInTheDocument()
    const before = versions.length
    fail = false
    await user.click(screen.getByRole('button', { name: '다시 불러오기' }))
    await waitFor(() => expect(versions.length).toBeGreaterThan(before))
    expect(await screen.findByTestId('workflow-canvas')).toBeInTheDocument()
    expect(screen.queryByText(/실행 버전을 불러오지 못했습니다/)).not.toBeInTheDocument()
  })

  // 세 칸 보기: 이동 기록은 상세(가운데 칸) 밖의 형제 칸이다.
  it('runDetail_moveLogIsSiblingOfDetail', async () => {
    setup(detail('WAITING'))
    const center = await screen.findByTestId('run-detail')
    const moves = screen.getByTestId('run-moves')
    expect(moves).toHaveAccessibleName('이동 기록')
    expect(center.contains(moves)).toBe(false)
    expect(moves.parentElement).toBe(center.parentElement)
  })

  // 좁은 폭의 「‹ 실행 목록」 — 가운데 머리 맨 앞, 넓은 폭에서는 숨는다. 누르면 onBack.
  it('runDetail_backToListButton', async () => {
    const onBack = vi.fn()
    const { user } = setup(detail('WAITING'), { onBack })
    const center = await screen.findByTestId('run-detail')
    const back = within(center).getByRole('button', { name: '‹ 실행 목록' })
    expect(back).toHaveClass('@3xl/runs:hidden')
    expect(center.firstElementChild!.firstElementChild).toBe(back)
    await user.click(back)
    expect(onBack).toHaveBeenCalledTimes(1)
  })

  // 사람 차례(WAITING) 상태 글자가 warning 색을 갖는지 본다 — 색 매핑이 빠지면 목록·상세에서 상태가 눈에 안 띈다.
  it('runDetail_waitingStatusMetaUsesWarningTone', async () => {
    setup(detail('WAITING'))
    await screen.findByText(/실행 #7 · v2/)
    // 머리 메타의 상태 글자(● 사람 차례)가 warning 글자색을 갖는다.
    expect(screen.getByText('● 사람 차례')).toHaveClass('text-warning-text')
  })

  it('waitingBanner_answerMovesRun', async () => {
    const { user, posts, gets } = setup(detail('WAITING'), { meId: 4 })
    const approve = await screen.findByRole('button', { name: 'approve' })
    const before = gets.detail
    await user.click(approve)
    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0].body).toMatchObject({ fromNode: 'b', outcome: 'approve', expectedRevision: 3 })
    await waitFor(() => expect(gets.detail).toBeGreaterThan(before))
  })

  // WP-2055 리뷰 후속: 넘긴 뒤 다음 단계가 남의 차례라 배너가 물러나면 초점이 body 가 아니라 실행 제목으로 간다.
  it('waitingBanner_movedAway_focusesRunHeading', async () => {
    let moved = false
    const r = renderScreen(<WorkflowRunDetail runId={7} workflowId={42} projectKey="WP" canManage={false} canRecover meId={4} onBack={() => {}} />, {
      path: '/projects/WP/workflow?view=runs&run=7',
      handlers: [
        versionHandler(),
        // 넘긴 뒤에는 담당이 이(5)로 바뀐 상세·보기를 돌려준다.
        http.get(base + '/workflow-runs/7', () => HttpResponse.json(moved ? detail('WAITING', { assignees: [lee] }, { revision: 4 }) : detail('WAITING'))),
        http.get(base + '/issues/70/workflow', () =>
          HttpResponse.json(moved ? { ...issueView(4), currentNode: { ...issueView(4).currentNode, assignees: [lee] } } : issueView()),
        ),
        http.post(base + '/issues/70/workflow/move', () => {
          moved = true
          return HttpResponse.json(issueView(4))
        }),
      ],
    })
    await r.user.click(await screen.findByRole('button', { name: 'approve' }))
    await waitFor(() => expect(screen.queryByTestId('issue-workflow-banner')).not.toBeInTheDocument())
    await waitFor(() => expect(screen.getByRole('heading', { level: 2, name: 'WP-70 로그인 개선' })).toHaveFocus())
  })

  it('waitingBanner_notAssignee_showsQuestionOnly', async () => {
    setup(detail('WAITING', {}, { context: { _qa: [{ answerNode: 'b', question: '배포해도 될까요?', answer: null }] } }), { meId: 1 })
    expect(await screen.findByText('「배포해도 될까요?」')).toBeVisible()
    expect(screen.getByText('담당: 박')).toBeVisible()
    expect(screen.queryByRole('button', { name: '넘기기' })).not.toBeInTheDocument()
  })

  // WP-2093: 질문 대기(returnTo 노드)면 질문 첫 줄과 챗 링크만 — 담당이 나여도 결과 단추 배너는 없다.
  it('askWaiting_showsFirstLineAndChatLink_noOutcomeButtons', async () => {
    const d = {
      ...detail('WAITING', { nodeKey: 'work_ask', nodeName: '질문 답변' }, {
        currentNode: 'work_ask',
        // 질문 원문은 챗 글이라 멘션 토큰이 있다 — 상세에 실린 사람(박=4)은 이름으로, 모르는 id 는 @사용자.
        context: { _qa: [{ answerNode: 'work_ask', question: '\n<@4> <@99> 어느 쪽?\n- A\n- B', answer: null }] },
      }),
      model: mkAskModel(),
    }
    // WP-2157: 질문은 원래 노드(work)에서 질문해 들어온 방문에만 붙는다 — 앞 방문을 work 로 둔다.
    d.nodeRuns[0] = visit(1, 'work', '작업', { actor: kim, outcome: 'ask', enteredAt: '2026-11-20T00:00:00Z', leftAt: '2026-11-20T01:00:00Z' })
    setup(d, { meId: 4 })
    // 배너와 이동 기록 둘 다 질문 첫 줄을 보인다.
    expect(await screen.findAllByText('「@박 @사용자 어느 쪽?」')).toHaveLength(2)
    expect(within(screen.getByTestId('run-waiting-banner')).getByText('「@박 @사용자 어느 쪽?」')).toBeVisible()
    expect(screen.queryByText(/- A/)).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: '챗에서 답하기' })).toHaveAttribute('href', '/projects/WP/issues/70?chat=1')
    expect(screen.queryByTestId('run-ask-empty')).not.toBeInTheDocument() // WP-3073: 질문 글이 있으면 안내 없음
    expect(screen.queryByTestId('issue-workflow-banner')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '넘기기' })).not.toBeInTheDocument()
  })

  // WP-2186: 질문 대기 배너도 지금 노드 담당이 비어 있으면 「담당 없음」으로 보인다(줄을 숨기지 않는다).
  it('askWaiting_emptyAssignees_showsNoAssignee', async () => {
    const d = {
      ...detail('WAITING', { nodeKey: 'work_ask', nodeName: '질문 답변' }, {
        currentNode: 'work_ask',
        context: { _qa: [{ answerNode: 'work_ask', question: '어느 쪽?', answer: null }] },
      }),
      model: mkAskModel(),
    }
    d.nodeRuns = d.nodeRuns.map((v) => (v.nodeKey === 'work_ask' ? { ...v, assignees: [] } : v))
    setup(d, { meId: 4 })
    const banner = await screen.findByTestId('run-waiting-banner')
    expect(within(banner).getByText('담당 없음')).toBeVisible()
  })

  // WP-3073: 질문 글 없이 질문 대기에 든 옛 실행은 배너가 그 사실을 알리고 챗 링크는 그대로 둔다. 질문 글이 있으면 안내가 없다.
  it('askWaiting_emptyQuestion_showsNoticeAndChatLink', async () => {
    const mk = (qa: unknown) => ({
      ...detail('WAITING', { nodeKey: 'work_ask', nodeName: '질문 답변' }, { currentNode: 'work_ask', context: qa }),
      model: mkAskModel(),
    })
    setup(mk({ _qa: [{ answerNode: 'work_ask', answer: null }] }), { meId: 4 })
    const banner = await screen.findByTestId('run-waiting-banner')
    expect(within(banner).getByTestId('run-ask-empty')).toHaveTextContent('질문 글이 남지 않았습니다 — 질문한 사람에게 이슈 챗에 물을 내용을 남겨 달라고 요청해 주세요.')
    expect(within(banner).getByRole('link', { name: '챗에서 답하기' })).toBeVisible()
  })

  it('askWaiting_noQa_showsNotice', async () => {
    const d = {
      ...detail('WAITING', { nodeKey: 'work_ask', nodeName: '질문 답변' }, { currentNode: 'work_ask', context: {} }),
      model: mkAskModel(),
    }
    setup(d, { meId: 4 })
    expect(await screen.findByTestId('run-ask-empty')).toBeVisible()
  })

  // WP-2093 리뷰 후속: 질문 노드에 다른 결과도 있으면 질문 대기 상자 대신 일반 사람 차례 — 담당인 나에게 배너가 보인다(배너가 answered 를 뺀다).
  it('askNodeWithOtherOutcomes_assignee_showsBanner', async () => {
    const model = mkAskModel()
    const askNode = model.nodes.find((x) => x.key === 'work_ask')!
    askNode.outcomes = [...askNode.outcomes, { key: 'approve', to: 'end', requireComment: false }]
    const d = {
      ...detail('WAITING', { nodeKey: 'work_ask', nodeName: '질문 답변' }, {
        currentNode: 'work_ask',
        context: { _qa: [{ answerNode: 'work_ask', question: '어느 쪽?', answer: null }] },
      }),
      model,
    }
    setup(d, { meId: 4 })
    expect(await screen.findByTestId('issue-workflow-banner')).toBeVisible()
    expect(screen.queryByText(/질문 대기/)).not.toBeInTheDocument()
    expect(await screen.findByRole('button', { name: 'approve' })).toBeVisible()
  })

  // WP-2246: 담당 AI 반응 없음 이벤트가 그 방문에 묶여 있으면 배너에 말머리와 함께 까닭이 보이고, 이동 기록에도 한 줄이 생긴다.
  it('unresponsive_event_showsInBannerAndMoveLog', async () => {
    const d = detail('SUSPENDED', { status: 'BLOCKED', error: '원문 오류' })
    d.events = [{ id: 9, type: 'NODE_UNRESPONSIVE', payload: { node: 'b', nodeRunId: 2, rule: 'PICKUP', message: '30분 동안 작업을 시작하지 않았습니다' }, actor: null, at: '2026-11-20T01:40:00Z' }] as never
    setup(d)
    const banner = await screen.findByTestId('run-suspended-banner')
    expect(banner).toHaveTextContent('담당 AI 반응 없음 — 30분 동안 작업을 시작하지 않았습니다')
    expect(banner).not.toHaveTextContent('원문 오류')
    const line = screen.getByTestId('run-move-unresponsive')
    expect(line).toHaveTextContent('담당 AI 반응 없음 — 30분 동안 작업을 시작하지 않았습니다')
    expect(line).toHaveClass('flex')
    // 시간 역순 — 이 줄은 b 로 들어간 줄(01:00)보다 위에 온다.
    const items = within(screen.getByTestId('run-moves')).getAllByRole('listitem')
    expect(items[0]).toBe(line)
  })

  // WP-2402: 사용 한도 대기 — 지금 방문에 묶인 한도 이벤트가 있으면 주황 배너, 풀리면 사라지고 이동 기록에 줄이 남는다.
  const limitWaitEvent = (nodeRunId: number) => ({
    id: 11, type: 'NODE_LIMIT_WAIT', actor: null, at: '2026-11-20T01:10:00Z',
    payload: { node: 'b', nodeRunId, agents: [{ id: 9, name: '김에이', accountLabel: null, resetsAt: '2026-12-05T06:30:00Z' }], resetsAt: '2026-12-05T06:30:00Z' },
  })
  const limitClearedEvent = () => ({
    id: 12, type: 'NODE_LIMIT_CLEARED', actor: null, at: '2026-11-20T01:20:00Z',
    payload: { node: 'b', nodeRunId: 2, agents: [{ id: 9, name: '김에이', accountLabel: null, resetsAt: null }], via: 'reset' },
  })

  it('limitWait_showsBannerAndMoveLine', async () => {
    // Date 만 고정 — 초기화 시각 표기가 「오늘」에 따라 달라서(afterEach 가 실시간으로 되돌린다)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-05T03:00:00Z'))
    const d = detail('RUNNING')
    d.events = [limitWaitEvent(2)] as never
    setup(d)
    const banner = await screen.findByTestId('run-limit-wait-banner')
    expect(banner).toHaveTextContent('검토 — 사용 한도 대기')
    expect(banner).toHaveTextContent('담당 AI 김에이 계정 사용 한도 도달 · 15:30 초기화 뒤 다시 깨움')
    expect(banner.querySelector('button')).toBeNull()
    expect(screen.getByTestId('run-move-limit-wait')).toBeInTheDocument()
  })

  // 사람 차례(WAITING)에도 이슈 배너·카드처럼 한도 배너가 보인다 — 다른 사람 차례 배너보다 앞선다.
  it('limitWait_waitingRun_showsBanner', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-05T03:00:00Z'))
    const d = detail('WAITING')
    d.events = [limitWaitEvent(2)] as never
    setup(d)
    const banner = await screen.findByTestId('run-limit-wait-banner')
    expect(banner).toHaveTextContent('담당 AI 김에이 계정 사용 한도 도달 · 15:30 초기화 뒤 다시 깨움')
    expect(screen.queryByTestId('run-waiting-banner')).not.toBeInTheDocument()
  })

  it('limitCleared_hidesBanner_keepsMoveLine', async () => {
    const d = detail('RUNNING')
    d.events = [limitWaitEvent(2), limitClearedEvent()] as never
    setup(d)
    expect(await screen.findByTestId('run-move-limit-cleared')).toHaveTextContent('사용 한도 풀림 — 다시 깨움')
    expect(screen.queryByTestId('run-limit-wait-banner')).not.toBeInTheDocument()
  })

  it('limitWait_otherVisit_noBanner', async () => {
    const d = detail('RUNNING')
    d.events = [limitWaitEvent(1)] as never
    setup(d)
    expect(await screen.findByText(/실행 #7 · v2/)).toBeVisible()
    expect(screen.queryByTestId('run-limit-wait-banner')).not.toBeInTheDocument()
  })

  it('suspendedBanner_showsReason', async () => {
    setup(detail('SUSPENDED', { status: 'BLOCKED', error: '빌드가 깨졌습니다' }))
    expect(await screen.findByText('빌드가 깨졌습니다')).toBeVisible()
  })

  it('suspendedBanner_closedFailedVisit_showsItsError', async () => {
    // 연쇄 한도 초과 — 서버가 이미 닫힌 FAILED 방문을 써서 열린 방문이 없다 (WP-1991 리뷰 후속).
    const d = detail('SUSPENDED')
    d.nodeRuns[1] = visit(2, 'b', '검토', { status: 'FAILED', error: '연쇄 한도 초과: 같은 노드를 너무 많이 지났습니다' })
    setup(d)
    expect(await screen.findByText('연쇄 한도 초과: 같은 노드를 너무 많이 지났습니다')).toBeVisible()
    expect(screen.queryByText('멈춘 이유가 기록되지 않았습니다')).toBeNull()
  })

  // 가장 늦은 방문이 정상으로 끝난 앞 회차 방문이면 그 낡은 사유를 이번 멈춤의 이유로 쓰지 않는다 (WP-1991 리뷰 후속).
  it('suspendedBanner_latestVisitCompleted_noStaleReason', async () => {
    const d = detail('SUSPENDED')
    d.nodeRuns[1] = visit(2, 'b', '검토', { status: 'COMPLETED', error: '지난번 사유' })
    setup(d)
    expect(await screen.findByText('멈춘 이유가 기록되지 않았습니다')).toBeVisible()
    expect(screen.queryByText('지난번 사유')).toBeNull()
  })

  // 닫힌 방문으로 대신 찾는 것은 SUSPENDED 일 때뿐이다 — 사람 차례(WAITING)에 지금 노드의 방문이 닫혀 있으면 그 담당을 보이지 않는다.
  it('waitingBanner_closedLatestVisit_showsNoAssignees', async () => {
    const d = detail('WAITING')
    d.nodeRuns[1] = visit(2, 'b', '검토', { status: 'FAILED', assignees: [park] })
    setup(d, { meId: 1 })
    // 담당이 비어 있으면 「담당:」만 덜렁 보이지 않고 「담당 없음」으로 보인다(WP-2186).
    expect(await screen.findByText('담당 없음')).toBeVisible()
    expect(screen.queryByText('담당: 박')).toBeNull()
  })

  // 라벨·유형으로 시작해 역할 구성원이 이슈 담당이 되기 전 — 지금 노드 방문 담당이 빈 배열이다.
  it('waitingBanner_emptyCurrentAssignees_showsNoAssignee', async () => {
    const d = detail('WAITING')
    d.nodeRuns[1] = visit(2, 'b', '검토', { status: 'ACTIVE', assignees: [], leftAt: null })
    setup(d, { meId: 1 })
    expect(await screen.findByText('담당 없음')).toBeVisible()
    expect(screen.queryByText('담당:')).toBeNull()
  })

  it('suspendedBanner_recoverActions_managerOnlyMoveTo', async () => {
    const first = setup(detail('SUSPENDED', { status: 'BLOCKED', error: 'x' }))
    await first.user.click(await screen.findByRole('button', { name: '조치 고르기' }))
    expect(screen.getByRole('radio', { name: '다시 시도' })).toBeVisible()
    expect(screen.getByRole('radio', { name: /오류 경로로 보내기/ })).toBeVisible()
    expect(screen.getByRole('radio', { name: '실행 취소' })).toBeVisible()
    expect(screen.queryByRole('radio', { name: '다른 노드로 옮기기' })).not.toBeInTheDocument()
    first.unmount()

    const { user, posts } = setup(detail('SUSPENDED', { status: 'BLOCKED', error: 'x' }), { canManage: true })
    await user.click(await screen.findByRole('button', { name: '조치 고르기' }))
    await user.click(screen.getByRole('radio', { name: '다른 노드로 옮기기' }))
    await user.selectOptions(screen.getByRole('combobox', { name: '옮길 노드' }), 'a')
    await user.type(screen.getByRole('textbox', { name: '남길 말(선택)' }), '다시 작성')
    await user.click(screen.getByRole('button', { name: '확인' }))
    // 이슈 workflow 응답이 a 를 경고 대상으로 알린다(WP-2246) — 알고 옮기기를 체크해야 보낼 수 있다.
    expect(await screen.findByTestId('irreversible-warning')).toBeVisible()
    expect(screen.getByRole('button', { name: '확인' })).toBeDisabled()
    await user.click(screen.getByRole('checkbox', { name: '알고 옮기기' }))
    await user.click(screen.getByRole('button', { name: '확인' }))
    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0].body).toEqual({ action: 'MOVE_TO', toNode: 'a', comment: '다시 작성', confirmIrreversible: true, expectedRevision: 3 })
  })

  // WP-3243: 이슈 워크플로우 view 의 멈춘 까닭이 UNASSIGNED 면 실행 상세의 조치 창도 다시 시도를 막고 담당 바꾸기를 안내한다.
  it('suspendedUnassigned_recoverDialog_retryDisabledWithGuide', async () => {
    const view = { ...issueView(), status: 'SUSPENDED', currentNode: { ...issueView().currentNode, suspendReason: { rule: 'UNRESPONSIVE', cause: 'UNASSIGNED', message: '담당이 없습니다' } } }
    const { user } = setup(detail('SUSPENDED', { status: 'BLOCKED', error: 'x' }), { canManage: true })
    const { server } = await import('@/test/msw/server')
    server.use(http.get(base + '/issues/70/workflow', () => HttpResponse.json(view)))
    await user.click(await screen.findByRole('button', { name: '조치 고르기' }))
    expect(await screen.findByText('담당 바꾸기를 먼저 해 주세요')).toBeVisible()
    expect(screen.getByRole('radio', { name: '다시 시도' })).toBeDisabled()
  })

  // STALE 이면 토스트로 이유를 보이고 상세를 다시 읽은 뒤 창을 닫는다(열린 채면 고정된 revision 으로 계속 STALE).
  it('recover_stale_toastsClosesDialog_refetchesDetail', async () => {
    const { user, gets } = setup(detail('SUSPENDED', { status: 'BLOCKED', error: 'x' }))
    const { server } = await import('@/test/msw/server')
    server.use(http.post(base + '/issues/70/workflow/recover', () => HttpResponse.json({ errors: { code: 'WORKFLOW_STALE' }, message: 'stale' }, { status: 409 })))
    await user.click(await screen.findByRole('button', { name: '조치 고르기' }))
    const before = gets.detail
    await user.click(screen.getByRole('button', { name: '확인' }))
    expect(await screen.findByText('그사이 단계가 바뀌었어요. 새로 불러왔어요.')).toBeVisible()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await waitFor(() => expect(gets.detail).toBeGreaterThan(before))
  })

  it('runDetail_headerTitleOnceWithColoredStatusMeta', async () => {
    setup(detail('RUNNING'))
    const h2 = await screen.findByRole('heading', { level: 2 })
    expect(h2).toHaveTextContent(/^WP-70 로그인 개선$/)
    const meta = screen.getByText(/실행 #7/).closest('p')!
    expect(within(meta).getByText(/AI 작업 중/)).toHaveClass('text-ai-accent')
    expect(meta).toHaveTextContent('WP-70')
  })

  it('runDetail_actionMenuOnlyWhenSuspended', async () => {
    const first = setup(detail('RUNNING'))
    await screen.findByRole('heading', { level: 2 })
    expect(screen.queryByRole('button', { name: '실행 메뉴' })).not.toBeInTheDocument()
    first.unmount()
    const { user } = setup(detail('SUSPENDED', { status: 'BLOCKED', error: 'x' }))
    await user.click(await screen.findByRole('button', { name: '실행 메뉴' }))
    await user.click(await screen.findByRole('menuitem', { name: '조치 고르기' }))
    expect(await screen.findByRole('radio', { name: '다시 시도' })).toBeVisible()
  })

  it('runDetail_askBannerChatLinkKept', async () => {
    const d = {
      ...detail('WAITING', { nodeKey: 'work_ask', nodeName: '질문 답변' }, { currentNode: 'work_ask', context: { _qa: [{ answerNode: 'work_ask', question: '어느 쪽?', answer: null }] } }),
      model: mkAskModel(),
    }
    setup(d, { meId: 4 })
    expect(await screen.findByRole('link', { name: '챗에서 답하기' })).toHaveAttribute('href', '/projects/WP/issues/70?chat=1')
  })

  it('runDetail_moveHistoryStartOneRow', async () => {
    setup(detail('WAITING'))
    await screen.findByRole('heading', { level: 2 })
    const region = within(screen.getByRole('region', { name: '이동 기록' }))
    expect(region.getByText('워크플로우 시작 → 작성')).toBeVisible()
    expect(region.queryByText(/^시작 → /)).toBeNull()
  })

  it('runDetail_moveHistoryAskQuestionLine', async () => {
    const d = detail('WAITING', { nodeKey: 'work_ask', nodeName: '질문 답변' }, { currentNode: 'work_ask', context: { _qa: [{ answerNode: 'work_ask', question: '어느 쪽?\n- A', answer: null }] } })
    d.nodeRuns = [visit(1, 'work', '작업', { actor: kim, outcome: 'ask' }), d.nodeRuns[1]]
    setup({ ...d, model: mkAskModel() })
    await screen.findByRole('heading', { level: 2 })
    const region = within(screen.getByRole('region', { name: '이동 기록' }))
    expect(region.getByText('「어느 쪽?」')).toBeVisible()
    expect(region.queryByText(/- A/)).toBeNull()
  })

  // WP-2157 리뷰: 끝난 실행(CANCELED)은 currentNode 가 질문 노드여도 주황 곁 노드를 그리지 않는다.
  it('runDetail_endedRunHasNoCurrentSideNode', async () => {
    const d = {
      ...detail('CANCELED', { nodeKey: 'work_ask', nodeName: '질문 답변', status: 'COMPLETED', leftAt: '2026-11-20T02:00:00Z' }, { currentNode: 'work_ask' }),
      model: mkAskModel(),
    }
    d.nodeRuns = [visit(1, 'work', '작업', { actor: kim, outcome: 'ask' }), d.nodeRuns[1]]
    setup(d, { yaml: ASK_YAML })
    await screen.findByRole('heading', { level: 2 })
    await waitFor(() => expect(paintOf('work')).not.toBeNull())
    expect(document.querySelector('[data-paint="current"]')).toBeNull()
  })

  // WP-2157 리뷰: 첫 방문이 start 가 아니면 「워크플로우 시작」으로 합치지 않고 그 노드 이름을 보인다.
  it('runDetail_singleNonStartVisitShowsNodeName', async () => {
    const d = detail('RUNNING')
    d.nodeRuns = [visit(2, 'a', '작성', { status: 'ACTIVE', leftAt: null })]
    d.run.currentNode = 'a'
    setup(d)
    await screen.findByRole('heading', { level: 2 })
    const region = within(screen.getByRole('region', { name: '이동 기록' }))
    expect(region.getByText('워크플로우 시작 → 작성')).toBeVisible()
  })

  // WP-2157 리뷰: 상세 영역의 접근 이름은 이슈 키 + 제목(WP-2053).
  it('runDetail_regionNameHasIssueKeyAndTitle', async () => {
    setup(detail('WAITING'))
    await screen.findByRole('heading', { level: 2 })
    expect(screen.getByRole('region', { name: 'WP-70 로그인 개선' })).toBeVisible()
  })

  it('moveLog_rowsNewestFirst', async () => {
    setup(detail('WAITING'))
    await screen.findByText(/실행 #7/)
    const items = within(screen.getByRole('region', { name: '이동 기록' })).getAllByRole('listitem')
    expect(items).toHaveLength(2)
    expect(items[0]).toHaveTextContent('작성 → 검토')
    expect(items[0]).toHaveTextContent('김 · 결과 done')
    expect(items[0]).toHaveTextContent('담당 → 이')
    expect(items[1]).toHaveTextContent('워크플로우 시작 → 작성')
    expect(items[1]).toHaveTextContent('김')
  })

  // 서버 조치는 이슈 쓰기 + 프로젝트 구성원이 필요하다 — 구성원이 아니면 단추를 그리지 않는다(이유 문구는 그대로).
  it('suspendedBanner_nonMember_hasNoRecoverButton', async () => {
    setup(detail('SUSPENDED', { status: 'BLOCKED', error: '빌드가 깨졌습니다' }), { canRecover: false })
    expect(await screen.findByText('빌드가 깨졌습니다')).toBeVisible()
    expect(screen.queryByRole('button', { name: '조치 고르기' })).not.toBeInTheDocument()
  })

  it('runOfAnotherWorkflow_showsNoticeInsteadOfDetail', async () => {
    renderScreen(<WorkflowRunDetail runId={7} workflowId={99} projectKey="WP" canManage={false} canRecover meId={1} onBack={() => {}} />, {
      handlers: [http.get(base + '/workflow-runs/7', () => HttpResponse.json(detail('WAITING')))],
    })
    expect(await screen.findByText('이 실행은 다른 워크플로우의 실행입니다')).toBeVisible()
    expect(screen.queryByTestId('run-detail')).not.toBeInTheDocument()
  })

  it('runDetail_404_showsNotFound', async () => {
    renderScreen(<WorkflowRunDetail runId={7} workflowId={42} projectKey="WP" canManage={false} canRecover meId={1} onBack={() => {}} />, {
      handlers: [http.get(base + '/workflow-runs/7', () => HttpResponse.json({ code: 'NOT_FOUND', message: 'x' }, { status: 404 }))],
    })
    expect(await screen.findByText('실행을 찾을 수 없습니다')).toBeVisible()
  })

  // WP-2286: 진행 중 실행의 상세는 30초마다 다시 읽는다(다른 곳에서 진행돼도 낡지 않게).
  it('runDetail_activeRun_refetchesEvery30s', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const { gets } = setup(detail('WAITING'))
    expect(await screen.findByText(/실행 #7 · v2/)).toBeVisible()
    const first = gets.detail
    // 30초 전에는 묻지 않는다(주기가 30초보다 짧아지지 않았는지)
    await vi.advanceTimersByTimeAsync(29_000)
    expect(gets.detail).toBe(first)
    await vi.advanceTimersByTimeAsync(1_000)
    await waitFor(() => expect(gets.detail).toBe(first + 1))
  })

  // WP-2286: 끝난 실행은 더 변하지 않으므로 다시 읽지 않는다.
  it('runDetail_endedRun_doesNotRefetch', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const { gets } = setup(detail('COMPLETED', { status: 'COMPLETED', leftAt: '2026-11-20T02:00:00Z' }, { endedAt: '2026-11-20T02:00:00Z' }))
    expect(await screen.findByText(/실행 #7 · v2/)).toBeVisible()
    const first = gets.detail
    await vi.advanceTimersByTimeAsync(61_000)
    expect(gets.detail).toBe(first)
  })

  // WP-2286: 지금 노드의 경과 시간은 초 단위가 보이는 동안 1초마다 갱신된다(예전엔 60초 tick).
  it('runDetail_elapsedTicksEverySecond', async () => {
    const entered = new Date('2026-11-20T01:00:00Z').getTime()
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.setSystemTime(entered + 10_000)
    setup(detail('WAITING', { enteredAt: '2026-11-20T01:00:00Z' }))
    // 1분 미만은 0.1초까지 보이고(formatDurationMs) 응답·타이머 등록에 실제 시간이 조금 흐르므로 소수 자리는 묻지 않는다.
    expect(await screen.findByText(/^10(\.\d)?초$/)).toBeVisible()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await screen.findByText(/^11(\.\d)?초$/)).toBeVisible()
  })

  // WP-2286 리뷰: 이미 보이는 상세는 배경 재조회 한 번이 실패해도 오류 화면으로 바뀌지 않는다(열린 조치 창·입력을 지킨다).
  it('runDetail_backgroundRefetchFails_keepsDetail', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    let fail = false
    let gets = 0
    renderScreen(<WorkflowRunDetail runId={7} workflowId={42} projectKey="WP" canManage={false} canRecover meId={1} onBack={() => {}} />, {
      handlers: [
        versionHandler([]),
        http.get(base + '/workflow-runs/7', () => {
          gets += 1
          return fail ? HttpResponse.json({ code: 'INTERNAL', message: 'x' }, { status: 500 }) : HttpResponse.json(detail('WAITING'))
        }),
        http.get(base + '/issues/70/workflow', () => HttpResponse.json(issueView())),
      ],
    })
    expect(await screen.findByText(/실행 #7 · v2/)).toBeVisible()
    fail = true
    const before = gets
    await vi.advanceTimersByTimeAsync(30_000)
    await waitFor(() => expect(gets).toBeGreaterThan(before))
    await vi.advanceTimersByTimeAsync(5_000)
    expect(screen.getByText(/실행 #7 · v2/)).toBeVisible()
    expect(screen.queryByText(/실행을 불러오지 못했습니다/)).not.toBeInTheDocument()
  })

  // WP-2286 리뷰: 보던 실행이 없어지면(404) 찾을 수 없다고 보이고 30초마다 404 를 다시 묻지 않는다.
  it('runDetail_goneWhileOpen_showsNotFoundAndStopsPolling', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    let gone = false
    let gets = 0
    renderScreen(<WorkflowRunDetail runId={7} workflowId={42} projectKey="WP" canManage={false} canRecover meId={1} onBack={() => {}} />, {
      handlers: [
        versionHandler([]),
        http.get(base + '/workflow-runs/7', () => {
          gets += 1
          return gone ? HttpResponse.json({ code: 'NOT_FOUND', message: 'x' }, { status: 404 }) : HttpResponse.json(detail('WAITING'))
        }),
        http.get(base + '/issues/70/workflow', () => HttpResponse.json(issueView())),
      ],
    })
    expect(await screen.findByText(/실행 #7 · v2/)).toBeVisible()
    gone = true
    await vi.advanceTimersByTimeAsync(30_000)
    expect(await screen.findByText('실행을 찾을 수 없습니다')).toBeVisible()
    const after = gets
    await vi.advanceTimersByTimeAsync(61_000)
    expect(gets).toBe(after)
  })

  // WP-2286 리뷰 후속: 권한을 잃으면(403) 다시 물어도 같은 답이라 주기 재조회를 멈춘다 — 보이던 상세는 그대로 둔다.
  it('runDetail_forbiddenWhileOpen_stopsPolling', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    let forbidden = false
    let gets = 0
    renderScreen(<WorkflowRunDetail runId={7} workflowId={42} projectKey="WP" canManage={false} canRecover meId={1} onBack={() => {}} />, {
      handlers: [
        versionHandler([]),
        http.get(base + '/workflow-runs/7', () => {
          gets += 1
          return forbidden ? HttpResponse.json({ code: 'FORBIDDEN', message: 'x' }, { status: 403 }) : HttpResponse.json(detail('WAITING'))
        }),
        http.get(base + '/issues/70/workflow', () => HttpResponse.json(issueView())),
      ],
    })
    expect(await screen.findByText(/실행 #7 · v2/)).toBeVisible()
    forbidden = true
    const before = gets
    await vi.advanceTimersByTimeAsync(30_000)
    await waitFor(() => expect(gets).toBe(before + 1))
    await vi.advanceTimersByTimeAsync(61_000)
    expect(gets).toBe(before + 1)
    expect(screen.getByText(/실행 #7 · v2/)).toBeVisible()
  })

  // WP-2286 리뷰 후속: 조치 창이 열린 동안 실행이 다른 곳에서 멈춤을 벗어나면 창을 닫고 알린다 — 다시 멈춰도 옛 revision 으로 저절로 열리지 않는다.
  it('recoverDialog_runResumedElsewhere_closesAndDoesNotReopen', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    let body: object = detail('SUSPENDED', { status: 'BLOCKED', error: 'x' })
    const { user, gets } = setup(() => body)
    await user.click(await screen.findByRole('button', { name: '조치 고르기' }))
    expect(await screen.findByRole('dialog')).toBeVisible()
    body = detail('WAITING', {}, { revision: 4 })
    const before = gets.detail
    await vi.advanceTimersByTimeAsync(30_000)
    await waitFor(() => expect(gets.detail).toBeGreaterThan(before))
    expect(await screen.findByText('실행이 다른 곳에서 진행돼 창을 닫았습니다')).toBeVisible()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    body = detail('SUSPENDED', { status: 'BLOCKED', error: 'y' }, { revision: 5 })
    const again = gets.detail
    await vi.advanceTimersByTimeAsync(30_000)
    await waitFor(() => expect(gets.detail).toBeGreaterThan(again))
    expect(await screen.findByText('y')).toBeVisible()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  // WP-2428: 조치 요청 중 실행이 다른 사람의 조치로 조치 불가(RUNNING)가 되어도 창이 남고, 요청이 실패하면 창 안에 오류가 보인다.
  it('recover_runBecameRunningDuringRequest_keepsDialogShowsError', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    let moved = false // 다른 사람이 먼저 조치함 → 상세가 RUNNING
    let releaseRecover = () => {}
    const hold = new Promise<void>((r) => { releaseRecover = r })
    let recoverFailed = false
    let gets = 0
    const { user } = renderScreen(<WorkflowRunDetail runId={7} workflowId={42} projectKey="WP" canManage={false} canRecover meId={1} onBack={() => {}} />, {
      path: '/projects/WP/workflow?view=runs&run=7',
      handlers: [
        versionHandler([]),
        http.get(base + '/workflow-runs/7', () => {
          gets += 1
          return HttpResponse.json(moved ? detail('RUNNING') : detail('SUSPENDED', { status: 'BLOCKED', error: 'x' }))
        }),
        http.get(base + '/issues/70/workflow', () => HttpResponse.json(issueView())),
        http.post(base + '/issues/70/workflow/recover', async () => {
          await hold
          return recoverFailed
            ? HttpResponse.json({ code: 'INTERNAL', message: '조치에 실패했습니다' }, { status: 500 })
            : HttpResponse.json(issueView(4))
        }),
      ],
    })
    await user.click(await screen.findByRole('button', { name: '조치 고르기' }))
    await user.click(screen.getByRole('button', { name: '확인' }))
    // 요청이 도는 동안 30초 폴링으로 실행이 RUNNING — canAct false
    moved = true
    const before = gets
    await vi.advanceTimersByTimeAsync(30_000)
    await waitFor(() => expect(gets).toBeGreaterThan(before))
    // 창이 남아 있다
    expect(screen.getByRole('dialog')).toBeVisible()
    recoverFailed = true
    releaseRecover()
    // 실패가 창 안에 보인다
    expect(await screen.findByRole('alert')).toBeVisible()
    expect(screen.getByRole('alert')).toHaveTextContent('조치에 실패했습니다')
    expect(screen.getByRole('dialog')).toBeVisible()
    // 실패 뒤에도 실행은 조치 불가 — 창을 남기되 확인을 막고 닫으라고 안내한다(리뷰 후속 1)
    expect(await screen.findByTestId('recover-moved-away')).toHaveTextContent('실행이 다른 곳에서 진행됐습니다 — 창을 닫아 주세요')
    expect(screen.getByRole('button', { name: '확인' })).toBeDisabled()
    expect(screen.getByRole('dialog')).toBeVisible()
  })

  // WP-2438: 요청이 즉시 실패해도(진행 중 표시가 잠깐도 보이지 않아도) 창은 자기 제출을 기록했으므로 폴링으로 RUNNING 이 돼도 남아 오류를 보인다.
  it('recover_immediateFailure_keepsDialogShowsError', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    let body: object = detail('SUSPENDED', { status: 'BLOCKED', error: 'x' })
    vi.spyOn(client, 'post').mockRejectedValueOnce(new Error('즉시 실패'))
    const { user, gets } = setup(() => body)
    await user.click(await screen.findByRole('button', { name: '조치 고르기' }))
    await user.click(screen.getByRole('button', { name: '확인' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('조치를 하지 못했습니다.')
    // 요청은 이미 실패로 끝났다 — 이후 30초 폴링으로 실행이 RUNNING(조치 불가)이 돼도 창과 오류가 남는다.
    body = detail('RUNNING')
    const before = gets.detail
    await vi.advanceTimersByTimeAsync(30_000)
    await waitFor(() => expect(gets.detail).toBeGreaterThan(before))
    await waitFor(() => expect(screen.queryByRole('button', { name: '실행 메뉴' })).not.toBeInTheDocument())
    expect(screen.getByRole('dialog')).toBeVisible()
    expect(screen.getByRole('alert')).toHaveTextContent('조치를 하지 못했습니다.')
  })

  // WP-2286 리뷰 후속: 열린 동안 revision 만 바뀌어도(여전히 멈춤) 고정한 revision 이 낡았으니 창을 닫고 알린다.
  it('recoverDialog_revisionChangedElsewhere_closes', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    let body: object = detail('SUSPENDED', { status: 'BLOCKED', error: 'x' })
    const { user, gets } = setup(() => body)
    await user.click(await screen.findByRole('button', { name: '조치 고르기' }))
    expect(await screen.findByRole('dialog')).toBeVisible()
    body = detail('SUSPENDED', { status: 'BLOCKED', error: 'x' }, { revision: 4 })
    const before = gets.detail
    await vi.advanceTimersByTimeAsync(30_000)
    await waitFor(() => expect(gets.detail).toBeGreaterThan(before))
    expect(await screen.findByText('실행이 다른 곳에서 진행돼 창을 닫았습니다')).toBeVisible()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  // WP-2428 리뷰 후속 3: 조치 요청 성공 갈래(/recover 200)를 실제로 밟는다 — 실행이 움직인 뒤의 성공도 창을 닫고,
  // 「보낸 창」 표시는 닫힘 뒤에 비워져, 다시 연 창은 그 뒤 실행이 움직이면 스스로 닫힌다.
  it('recover_successAfterRunMoved_closesDialogAndClearsSentFlag', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    let status: 'SUSPENDED' | 'WAITING' = 'SUSPENDED'
    let revision = 3
    let releaseRecover = () => {}
    const hold = new Promise<void>((r) => { releaseRecover = r })
    let gets = 0
    const { user } = renderScreen(<WorkflowRunDetail runId={7} workflowId={42} projectKey="WP" canManage={false} canRecover meId={1} onBack={() => {}} />, {
      path: '/projects/WP/workflow?view=runs&run=7',
      handlers: [
        versionHandler([]),
        http.get(base + '/workflow-runs/7', () => {
          gets += 1
          return HttpResponse.json(status === 'SUSPENDED'
            ? detail('SUSPENDED', { status: 'BLOCKED', error: 'x' }, { revision })
            : detail('WAITING', {}, { revision }))
        }),
        http.get(base + '/issues/70/workflow', () => HttpResponse.json(issueView())),
        http.post(base + '/issues/70/workflow/recover', async () => { await hold; return HttpResponse.json(issueView(4)) }),
      ],
    })
    await user.click(await screen.findByRole('button', { name: '조치 고르기' }))
    await user.click(screen.getByRole('button', { name: '확인' }))
    // 요청이 도는 동안 실행이 다른 곳에서 움직인다
    status = 'WAITING'
    revision = 4
    const moved = gets
    await vi.advanceTimersByTimeAsync(30_000)
    await waitFor(() => expect(gets).toBeGreaterThan(moved))
    expect(screen.getByRole('dialog')).toBeVisible()
    releaseRecover()
    // 성공 — 「조치했어요.」 와 함께 창이 닫힌다
    expect(await screen.findByText('조치했어요.')).toBeVisible()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    // 「보낸 창」 표시가 닫힘 뒤에 비워져야 다음 열림이 다시 정상으로 닫힌다
    await vi.advanceTimersByTimeAsync(50)
    status = 'SUSPENDED'
    revision = 5
    const resumed = gets
    await vi.advanceTimersByTimeAsync(30_000)
    await waitFor(() => expect(gets).toBeGreaterThan(resumed))
    await user.click(await screen.findByRole('button', { name: '조치 고르기' }))
    expect(screen.getByRole('dialog')).toBeVisible()
    status = 'WAITING'
    revision = 6
    const again = gets
    await vi.advanceTimersByTimeAsync(30_000)
    await waitFor(() => expect(gets).toBeGreaterThan(again))
    expect(await screen.findByText('실행이 다른 곳에서 진행돼 창을 닫았습니다')).toBeVisible()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })
})

// 담당 바꾸기(WP-2242) — 실행 메뉴 항목·이동 기록의 담당 변경 줄.
// WP-2408 리뷰 후속 5: 실행 취소 요청이 도는 동안에도 조치 창은 낡은 revision 이면 닫는다 — 붙드는 것은 취소 창뿐이다.
describe('실행 상세 — 취소 요청 중 다른 창', () => {
  afterEach(() => { vi.useRealTimers() })

  it('recoverDialog_closesOnRevisionChange_evenWhileCancelPending', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    let body: object = detail('SUSPENDED', { status: 'BLOCKED', error: 'x' })
    const { user, gets, queryClient } = setup(() => body)
    await user.click(await screen.findByRole('button', { name: '조치 고르기' }))
    expect(await screen.findByRole('dialog')).toBeVisible()
    // 같은 이슈의 실행 취소 요청이 끝나지 않고 도는 중
    void queryClient
      .getMutationCache()
      .build(queryClient, { mutationKey: ['issue-workflow-recover', 70, 'cancel'], mutationFn: () => new Promise(() => {}) })
      .execute(undefined)
    await waitFor(() => expect(queryClient.isMutating()).toBe(1))
    body = detail('SUSPENDED', { status: 'BLOCKED', error: 'x' }, { revision: 4 })
    const before = gets.detail
    await vi.advanceTimersByTimeAsync(30_000)
    await waitFor(() => expect(gets.detail).toBeGreaterThan(before))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('recoverDialog_staysOpenWhileItsOwnRequestPending', async () => {
    // 리뷰 후속 반영 리뷰: 조치 창 자신의 요청이 도는 동안에는 실행이 움직여도 그 창을 닫지 않는다(결과 알림·오류가 사라지지 않게).
    vi.useFakeTimers({ shouldAdvanceTime: true })
    let body: object = detail('SUSPENDED', { status: 'BLOCKED', error: 'x' })
    // 조치 창이 확인을 눌러 직접 보낸 요청이 끝나지 않고 도는 중(WP-2438: 「보낸 창」은 창이 알리는 신호로 판정한다)
    const { user, gets } = setup(() => body)
    const { server } = await import('@/test/msw/server')
    server.use(http.post(base + '/issues/70/workflow/recover', () => new Promise<never>(() => {})))
    await user.click(await screen.findByRole('button', { name: '조치 고르기' }))
    expect(await screen.findByRole('dialog')).toBeVisible()
    await user.click(screen.getByRole('button', { name: '확인' }))
    body = detail('SUSPENDED', { status: 'BLOCKED', error: 'x' }, { revision: 4 })
    const before = gets.detail
    await vi.advanceTimersByTimeAsync(30_000)
    await waitFor(() => expect(gets.detail).toBeGreaterThan(before))
    await new Promise((r) => setTimeout(r, 300))
    expect(screen.getByRole('dialog')).toBeVisible()
  })
})

describe('실행 상세 — 담당 바꾸기', () => {
  const roleModel = () => { const m = mkModel(); return { ...m, nodes: m.nodes.map((n) => (n.key === 'b' ? { ...n, roleKey: 'dev' } : n)) } }
  const withRole = (status: string, events: unknown[] = []) => ({ ...detail(status), events, model: roleModel() })

  it('manager_running_menuHasReassign', async () => {
    const { user } = setup(withRole('WAITING'), { canManage: true })
    await user.click(await screen.findByRole('button', { name: '실행 메뉴' }))
    expect(await screen.findByRole('menuitem', { name: '담당 바꾸기' })).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: '조치 고르기' })).not.toBeInTheDocument()
  })

  it('nonManager_noReassignMenu', async () => {
    setup(withRole('WAITING'))
    await screen.findByText(/실행 #7/)
    expect(screen.queryByRole('button', { name: '실행 메뉴' })).not.toBeInTheDocument()
  })

  it('directAssignedNode_menuHasReassign_WP2697', async () => {
    // 역할 없이 노드에 직접 지정한 지금 노드 — 실행 메뉴에 담당 바꾸기가 보인다.
    const m = mkModel()
    const direct = { ...detail('WAITING'), events: [], model: { ...m, nodes: m.nodes.map((n) => (n.key === 'b' ? { ...n, assignDirect: true } : n)) } }
    const { user } = setup(direct, { canManage: true })
    await user.click(await screen.findByRole('button', { name: '실행 메뉴' }))
    expect(await screen.findByRole('menuitem', { name: '담당 바꾸기' })).toBeInTheDocument()
  })

  // WP-2698: 실행 상세 응답의 run.reassignScope 로 메뉴를 판정한다. 칸이 없는 옛 응답이면 옛 규칙(역할·직접 지정)으로 돌아간다.
  const plainWithScope = (reassignScope: string | null) => { const d = detail('RUNNING'); return { ...d, events: [], run: { ...d.run, reassignScope } } }
  const plain = () => ({ ...detail('RUNNING'), events: [] })

  it('plainNode_runScopeAny_menuHasReassign_WP2698', async () => {
    const { user } = setup(plainWithScope('ANY'), { canManage: true })
    await user.click(await screen.findByRole('button', { name: '실행 메뉴' }))
    expect(await screen.findByRole('menuitem', { name: '담당 바꾸기' })).toBeInTheDocument()
  })

  it('plainNode_runWithoutScope_noReassign_WP2698', async () => {
    const { user } = setup(plain(), { canManage: true })
    // 실행 취소 항목은 남으므로 메뉴는 열리고, 담당 바꾸기만 없어야 한다.
    await user.click(await screen.findByRole('button', { name: '실행 메뉴' }))
    await screen.findByRole('menuitem', { name: /실행 취소/ })
    expect(screen.queryByRole('menuitem', { name: '담당 바꾸기' })).not.toBeInTheDocument()
  })

  it('roleNode_runScopeNull_noReassign_WP2698', async () => {
    // 서버가 null(바꿀 수 없음)이라 하면 역할 노드라도 옛 규칙으로 되돌아가지 않는다.
    const d = withRole('RUNNING') as { run: Record<string, unknown> }
    const { user } = setup({ ...d, run: { ...d.run, reassignScope: null } }, { canManage: true })
    await user.click(await screen.findByRole('button', { name: '실행 메뉴' }))
    await screen.findByRole('menuitem', { name: /실행 취소/ })
    expect(screen.queryByRole('menuitem', { name: '담당 바꾸기' })).not.toBeInTheDocument()
  })

  it('roleNode_runWithoutScope_menuHasReassign_WP2698', async () => {
    const { user } = setup(withRole('RUNNING'), { canManage: true })
    await user.click(await screen.findByRole('button', { name: '실행 메뉴' }))
    expect(await screen.findByRole('menuitem', { name: '담당 바꾸기' })).toBeInTheDocument()
  })

  it('ended_noReassignMenu', async () => {
    setup(withRole('COMPLETED'), { canManage: true })
    await screen.findByText(/실행 #7/)
    expect(screen.queryByRole('button', { name: '실행 메뉴' })).not.toBeInTheDocument()
  })

  it('reassignEvent_showsMoveLine', async () => {
    renderScreen(<WorkflowRunDetail runId={7} workflowId={42} projectKey="WP" canManage={false} canRecover meId={1} onBack={() => {}} />, {
      path: '/projects/WP/workflow?view=runs&run=7',
      handlers: [
        versionHandler(),
        http.get(base + '/workflow-runs/7', () => HttpResponse.json(withRole('WAITING', [
          { id: 5, type: 'NODE_ASSIGNEES_CHANGED', payload: { node: 'b', previous: [9], assignees: [4] }, actor: kim, at: '2026-11-20T01:30:00Z' },
        ]))),
        http.get(base + '/projects/WP/members', () => HttpResponse.json([{ userId: 9, username: 'old', name: '옛담당', kind: 'HUMAN', role: 'MEMBER', createdAt: null }])),
      ],
    })
    expect(await screen.findByText('담당 변경 옛담당 → 박 (김)')).toBeInTheDocument()
  })

  it('issueAssigneeRemovedEvent_showsNoAssigneeAndTag', async () => {
    renderScreen(<WorkflowRunDetail runId={7} workflowId={42} projectKey="WP" canManage={false} canRecover meId={1} onBack={() => {}} />, {
      path: '/projects/WP/workflow?view=runs&run=7',
      handlers: [
        versionHandler(),
        http.get(base + '/workflow-runs/7', () => HttpResponse.json(withRole('WAITING', [
          { id: 5, type: 'NODE_ASSIGNEES_CHANGED', payload: { node: 'b', previous: [9], assignees: [], reason: 'ISSUE_ASSIGNEE_REMOVED' }, actor: kim, at: '2026-11-20T01:30:00Z' },
        ]))),
        http.get(base + '/projects/WP/members', () => HttpResponse.json([{ userId: 9, username: 'old', name: '옛담당', kind: 'AGENT', role: 'MEMBER', createdAt: null }])),
      ],
    })
    // 새 담당이 비면 빈칸이 아니라 「담당 없음」, 이슈 담당에서 빠져 자동으로 바뀐 것은 꼬리표로 가른다(WP-2407).
    expect(await screen.findByText('담당 변경 옛담당 → 담당 없음 (김) · 이슈 담당에서 뺌')).toBeInTheDocument()
  })
})

// 실행 취소(WP-2408) — 관리자의 ⋯ 「실행 메뉴」 항목과 확인 창. 멈춘 실행에는 항목이 없다(「조치 고르기」가 맡는다).
describe('실행 상세 — 실행 취소', () => {
  it('manager_running_menuCancelSendsCancelWithRevision', async () => {
    const { user, posts } = setup(detail('RUNNING'), { canManage: true })
    await user.click(await screen.findByRole('button', { name: '실행 메뉴' }))
    await user.click(await screen.findByRole('menuitem', { name: '실행 취소' }))
    expect(await screen.findByText('실행을 취소할까요?')).toBeInTheDocument()
    await user.type(screen.getByPlaceholderText('취소 사유(선택)'), '중단')
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '실행 취소' }))
    await waitFor(() => expect(posts).toEqual([{ url: 'recover', body: { action: 'CANCEL', expectedRevision: 3, comment: '중단' } }]))
  })

  it('nonManager_running_noMenu', async () => {
    setup(detail('RUNNING'))
    await screen.findByText(/실행 #7/)
    expect(screen.queryByRole('button', { name: '실행 메뉴' })).not.toBeInTheDocument()
  })

  it('suspended_menuHasNoCancelItem', async () => {
    const { user } = setup(detail('SUSPENDED', { status: 'BLOCKED', error: 'x' }), { canManage: true })
    await user.click(await screen.findByRole('button', { name: '실행 메뉴' }))
    expect(await screen.findByRole('menuitem', { name: '조치 고르기' })).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: '실행 취소' })).not.toBeInTheDocument()
  })
})
