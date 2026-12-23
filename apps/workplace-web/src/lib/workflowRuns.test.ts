import { describe, expect, it } from 'vitest'

import { mkAskModel, mkModel } from '@/test/kits/projects/workflowRunFixtures'

import {
  collapsedDurations,
  collapsedRunPaint,
  elapsedTickMs,
  handoffSummaryLine,
  latestLimitWaitForVisit,
  latestUnresponsiveForVisit,
  liveNodeKey,
  mentionTokensAsNames,
  nodeDurationsMs,
  paintRun,
  pendingQuestion,
  questionFirstLine,
  questionOwners,
  runAskMarks,
  runDetailPollMs,
  runLogEvents,
  runMoveRows,
  runUserNames,
  traversedEdges,
  type WorkflowNodeRun,
  type WorkflowRunDetail,
} from './workflowRuns'

const u = (id: number, name: string) => ({ id, username: name, name })
function visit(id: number, nodeKey: string, enteredAt: string, leftAt: string | null, extra: Partial<WorkflowNodeRun> = {}): WorkflowNodeRun {
  return {
    id, nodeKey, nodeName: null, visitNo: 1, status: leftAt ? 'COMPLETED' : 'ACTIVE', assignees: [], workflowAssigned: [],
    outcome: null, outcomeName: null, outputs: null, commentId: null, waitingReason: null, error: null, actor: null, enteredAt, leftAt, viaReturn: false, ...extra,
  }
}
function detail(nodeRuns: WorkflowNodeRun[], status = 'WAITING', currentNode = 'b'): WorkflowRunDetail {
  return {
    run: { runId: 1, workflowId: 2, versionNo: 1, issueId: 3, issueNumber: 3, issueKey: 'WP-3', title: 't', status: status as never, revision: 1, currentNode,
      startedBy: u(9, '시작자'), startedAt: '2026-01-01T00:00:00Z', endedAt: null, context: {} },
    nodeRuns, events: [], model: mkModel(),
  }
}

describe('workflowRuns', () => {
  it('runDetail_paintsPassedCurrentUnvisited', () => {
    const runs = [
      visit(1, 'start', '2026-01-01T00:00:00Z', '2026-01-01T00:00:01Z'),
      visit(2, 'a', '2026-01-01T00:00:01Z', '2026-01-01T00:10:00Z'),
      visit(3, 'b', '2026-01-01T00:10:00Z', null),
    ]
    expect(paintRun(detail(runs))).toEqual({ start: 'passed', a: 'passed', b: 'current', end: 'unvisited' })
    const done = paintRun(detail(runs.map((r) => (r.leftAt ? r : { ...r, leftAt: '2026-01-01T00:20:00Z', status: 'COMPLETED' as const })), 'COMPLETED'))
    expect(Object.values(done)).not.toContain('current')
  })

  // WP-2157 리뷰 후속 — 멈춘 실행(조치 필요)의 지금 노드는 「지금」이 아니라 실패로 칠한다
  it('paintRun_suspendedCurrentIsFailed', () => {
    const runs = [
      visit(1, 'start', '2026-01-01T00:00:00Z', '2026-01-01T00:00:01Z'),
      visit(2, 'a', '2026-01-01T00:00:01Z', null, { status: 'BLOCKED' }),
    ]
    expect(paintRun(detail(runs, 'SUSPENDED', 'a'))).toEqual({ start: 'passed', a: 'failed', b: 'unvisited', end: 'unvisited' })
  })

  // WP-2157 리뷰: 방문 상한 초과 등으로 멈췄지만 지금 노드 방문이 실패·차단이 아니면 「지금」 그대로 보인다.
  it('paintRun_suspendedWithoutFailedVisitStaysCurrent', () => {
    const runs = [
      visit(1, 'start', '2026-01-01T00:00:00Z', '2026-01-01T00:00:01Z'),
      visit(2, 'a', '2026-01-01T00:00:01Z', null),
    ]
    expect(paintRun(detail(runs, 'SUSPENDED', 'a')).a).toBe('current')
  })

  it('paintRun_loopAndUnknownNode', () => {
    const runs = [
      visit(1, 'a', '2026-01-01T00:00:00Z', '2026-01-01T00:10:00Z'),
      visit(2, 'old', '2026-01-01T00:10:00Z', '2026-01-01T00:11:00Z'),
      visit(3, 'a', '2026-01-01T00:11:00Z', '2026-01-01T00:16:00Z'),
    ]
    const d = detail(runs, 'COMPLETED')
    expect(paintRun(d)).not.toHaveProperty('old')
    expect(nodeDurationsMs(d, new Date('2026-02-01T00:00:00Z')).a).toBe(900000)
  })

  // 실패한 방문은 지나옴(체크)이 아니라 failed 로 칠하고, 같은 노드를 뒤에 정상 통과하면 passed 가 이긴다.
  it('paintRun_failedVisitIsNotPassed', () => {
    const runs = [
      visit(1, 'a', '2026-01-01T00:00:00Z', '2026-01-01T00:10:00Z', { status: 'FAILED' }),
      visit(2, 'b', '2026-01-01T00:10:00Z', '2026-01-01T00:11:00Z', { status: 'FAILED' }),
      visit(3, 'b', '2026-01-01T00:11:00Z', '2026-01-01T00:12:00Z'),
    ]
    expect(paintRun(detail(runs, 'COMPLETED'))).toMatchObject({ a: 'failed', b: 'passed' })
  })

  it('runMoveRows_newestFirst_withAssigneeChange', () => {
    const runs = [
      visit(1, 'start', '2026-01-01T00:00:00Z', '2026-01-01T00:00:01Z', { actor: u(1, '가') }),
      visit(2, 'a', '2026-01-01T00:00:01Z', '2026-01-01T00:10:00Z', { nodeName: '작성', outcome: 'done', outcomeName: 'done', actor: u(2, '나') }),
      visit(3, 'b', '2026-01-01T00:10:00Z', null, { nodeName: '검토', workflowAssigned: [u(5, '김')] }),
    ]
    const rows = runMoveRows(detail(runs))
    expect(rows).toHaveLength(2)
    expect(rows[0].to).toBe('검토')
    expect(rows[0].from).toBe('작성')
    expect(rows[0].assigned).toEqual(['김'])
    expect(rows[0].actorName).toBe('나')
    expect(rows[0].outcome).toBe('done')
    expect(rows[1].from).toBeNull()
    expect(rows[1].actorName).toBe('시작자')
  })

  it('runMoveRows_mergesStartIntoOneRow', () => {
    const runs = [
      visit(1, 'start', '2026-01-01T00:00:00Z', '2026-01-01T00:00:01Z'),
      visit(2, 'work', '2026-01-01T00:00:01Z', '2026-01-01T00:10:00Z', { nodeName: '작업', outcome: 'ask', actor: u(2, '나') }),
      visit(3, 'work_ask', '2026-01-01T00:10:00Z', null, { nodeName: '질문 답변' }),
    ]
    const d = { ...detail(runs), model: mkAskModel() }
    const rows = runMoveRows(d)
    expect(rows.map((r) => [r.from, r.to])).toEqual([['작업', '질문 답변'], [null, '작업']])
    expect(rows[1].actorName).toBe('시작자')
    expect(rows[1].at).toBe('2026-01-01T00:00:00Z')
  })

  it('runMoveRows_askRowCarriesQuestionFirstLine', () => {
    const runs = [
      visit(1, 'start', '2026-01-01T00:00:00Z', '2026-01-01T00:00:01Z'),
      visit(2, 'work', '2026-01-01T00:00:01Z', '2026-01-01T00:10:00Z', { nodeName: '작업', outcome: 'ask' }),
      visit(3, 'work_ask', '2026-01-01T00:10:00Z', null, { nodeName: '질문 답변' }),
    ]
    const d = detail(runs)
    d.model = mkAskModel()
    d.run.context = { _qa: [{ answerNode: 'work_ask', question: '장비 카드 배치를 어떻게 할까요?\n1안…' }] }
    const rows = runMoveRows(d)
    expect(rows[0].question).toBe('장비 카드 배치를 어떻게 할까요?')
    expect(rows[1].question).toBeNull()
  })

  // WP-2157 리뷰: 서버가 앞 항목을 잘라 항목이 방문보다 적으면 끝에서 맞춘다 — 최근 방문에 최근 질문, 앞 방문은 null.
  it('runMoveRows_questionPairingAlignsFromEnd', () => {
    const runs = [
      visit(1, 'work', '2026-01-01T00:00:00Z', '2026-01-01T00:00:01Z', { nodeName: '작업', outcome: 'ask' }),
      visit(2, 'work_ask', '2026-01-01T00:00:01Z', '2026-01-01T00:10:00Z', { nodeName: '질문 답변' }),
      visit(3, 'work', '2026-01-01T00:10:00Z', '2026-01-01T00:11:00Z', { nodeName: '작업', outcome: 'ask' }),
      visit(4, 'work_ask', '2026-01-01T00:11:00Z', null, { nodeName: '질문 답변' }),
    ]
    const d = detail(runs)
    d.model = mkAskModel()
    d.run.context = { _qa: [{ answerNode: 'work_ask', question: '최근 질문' }] }
    const rows = runMoveRows(d)
    expect(rows[0].question).toBe('최근 질문')
    expect(rows.find((r) => r.id === '2')!.question).toBeNull()
  })

  // WP-2157 리뷰: recover MOVE_TO 로 다른 노드(review)에서 질문 단계로 들어온 방문은 _qa 항목이 없다 — 첫 질문 방문만 짝지어진다.
  it('runMoveRows_recoverVisitIntoAskStepGetsNoQuestion', () => {
    const runs = [
      visit(1, 'work', '2026-01-01T00:00:01Z', '2026-01-01T00:10:00Z', { nodeName: '작업', outcome: 'ask' }),
      visit(2, 'work_ask', '2026-01-01T00:10:00Z', '2026-01-01T00:11:00Z', { nodeName: '질문 답변' }),
      visit(3, 'work', '2026-01-01T00:11:00Z', '2026-01-01T00:12:00Z', { nodeName: '작업' }),
      visit(4, 'review', '2026-01-01T00:12:00Z', '2026-01-01T00:13:00Z', { nodeName: '리뷰' }),
      visit(5, 'work_ask', '2026-01-01T00:13:00Z', null, { nodeName: '질문 답변' }),
    ]
    const d = detail(runs)
    d.model = mkAskModel()
    d.model.nodes.push({ ...d.model.nodes[1], key: 'review', name: '리뷰', outcomes: [] })
    d.run.context = { _qa: [{ answerNode: 'work_ask', question: '첫 질문' }] }
    const rows = runMoveRows(d)
    expect(rows.find((r) => r.id === '2')!.question).toBe('첫 질문')
    expect(rows.find((r) => r.id === '5')!.question).toBeNull()
  })

  // WP-2157 리뷰: 같은 질문 주인 노드에서 결과 없이(recover) 질문 단계로 들어온 방문도 _qa 항목이 없다.
  it('runMoveRows_recoverFromOwnerWithoutOutcomeGetsNoQuestion', () => {
    const runs = [
      visit(1, 'work', '2026-01-01T00:00:01Z', '2026-01-01T00:10:00Z', { nodeName: '작업', outcome: 'ask' }),
      visit(2, 'work_ask', '2026-01-01T00:10:00Z', '2026-01-01T00:11:00Z', { nodeName: '질문 답변' }),
      visit(3, 'work', '2026-01-01T00:11:00Z', '2026-01-01T00:12:00Z', { nodeName: '작업' }),
      visit(4, 'work_ask', '2026-01-01T00:12:00Z', null, { nodeName: '질문 답변' }),
    ]
    const d = detail(runs)
    d.model = mkAskModel()
    d.run.context = { _qa: [{ answerNode: 'work_ask', question: '첫 질문' }] }
    const rows = runMoveRows(d)
    expect(rows.find((r) => r.id === '2')!.question).toBe('첫 질문')
    expect(rows.find((r) => r.id === '4')!.question).toBeNull()
  })

  // WP-3084 리뷰: 일반 질문 이동과 복구 옮기기 질문(via:'recover' 항목)이 섞여도 각자 제 질문과 짝지어진다.
  it('runMoveRows_mixesNormalAndRecoverQuestions', () => {
    const runs = [
      visit(1, 'work', '2026-01-01T00:00:01Z', '2026-01-01T00:10:00Z', { nodeName: '작업', outcome: 'ask' }),
      visit(2, 'work_ask', '2026-01-01T00:10:00Z', '2026-01-01T00:11:00Z', { nodeName: '질문 답변' }),
      visit(3, 'work', '2026-01-01T00:11:00Z', '2026-01-01T00:12:00Z', { nodeName: '작업' }),
      visit(4, 'work_ask', '2026-01-01T00:12:00Z', '2026-01-01T00:13:00Z', { nodeName: '질문 답변' }),
      visit(5, 'work', '2026-01-01T00:13:00Z', '2026-01-01T00:14:00Z', { nodeName: '작업', outcome: 'ask' }),
      visit(6, 'work_ask', '2026-01-01T00:14:00Z', '2026-01-01T00:15:00Z', { nodeName: '질문 답변' }),
      visit(7, 'work', '2026-01-01T00:15:00Z', '2026-01-01T00:16:00Z', { nodeName: '작업' }),
      // 오류 경로처럼 결과도 복구 질문 글도 없이 들어온 방문 — 질문이 붙지 않고 다른 방문의 짝을 밀지 않는다
      visit(8, 'work_ask', '2026-01-01T00:16:00Z', null, { nodeName: '질문 답변' }),
    ]
    const d = detail(runs)
    d.model = mkAskModel()
    // 복구 옮기기 이벤트가 질문 글 id 와 연 방문 id 를 남긴다(WP-3084) — 그 방문(4)과 짝짓는다. 이벤트 시각이 방문보다 늦게 적혀도
    // (시각 정밀도·출처 차이) 방문 id 로 짝지으므로 뒤 방문(8)에 붙지 않는다
    d.events = [
      { id: 1, type: 'OVERRIDE_MOVED', payload: { to: 'work_ask', questionMessageId: 77, questionNodeRunId: 4 }, actor: null, at: '2026-01-01T00:12:00.5Z' },
    ]
    d.run.context = {
      _qa: [
        { answerNode: 'work_ask', question: '일반 질문 1' },
        { answerNode: 'work_ask', question: '복구 질문', via: 'recover', questionMessageId: 77 },
        { answerNode: 'work_ask', question: '일반 질문 2' },
      ],
    }
    const rows = runMoveRows(d)
    expect(rows.find((r) => r.id === '2')!.question).toBe('일반 질문 1')
    expect(rows.find((r) => r.id === '4')!.question).toBe('복구 질문')
    expect(rows.find((r) => r.id === '6')!.question).toBe('일반 질문 2')
    expect(rows.find((r) => r.id === '8')!.question).toBeNull()
  })

  // WP-3098: 오류 경로(ON_ERROR_MOVED)·다시 시도(RETRIED)로 질문 단계에 들어온 방문도 이벤트의 질문 글 id·방문 id 로 질문과 짝지어진다.
  it.each(['ON_ERROR_MOVED', 'RETRIED'])('runMoveRows_pairsRecoverQuestion_%s', (type) => {
    const runs = [
      visit(1, 'work', '2026-01-01T00:00:01Z', '2026-01-01T00:10:00Z', { nodeName: '작업', outcome: 'ask' }),
      visit(2, 'work_ask', '2026-01-01T00:10:00Z', '2026-01-01T00:11:00Z', { nodeName: '질문 답변' }),
      visit(3, 'work', '2026-01-01T00:11:00Z', '2026-01-01T00:12:00Z', { nodeName: '작업' }),
      visit(4, 'work_ask', '2026-01-01T00:12:00Z', '2026-01-01T00:13:00Z', { nodeName: '질문 답변' }),
      visit(5, 'work', '2026-01-01T00:13:00Z', '2026-01-01T00:14:00Z', { nodeName: '작업' }),
      // 복구 질문 글 없이 들어온 뒤 방문 — 질문이 붙지 않는다
      visit(6, 'work_ask', '2026-01-01T00:14:00Z', null, { nodeName: '질문 답변' }),
    ]
    const d = detail(runs)
    d.model = mkAskModel()
    d.events = [
      { id: 1, type, payload: { to: 'work_ask', questionMessageId: 77, questionNodeRunId: 4 }, actor: null, at: '2026-01-01T00:12:00.5Z' },
    ]
    d.run.context = {
      _qa: [
        { answerNode: 'work_ask', question: '일반 질문 1' },
        { answerNode: 'work_ask', question: '복구 질문', via: 'recover', questionMessageId: 77 },
      ],
    }
    const rows = runMoveRows(d)
    expect(rows.find((r) => r.id === '2')!.question).toBe('일반 질문 1')
    expect(rows.find((r) => r.id === '4')!.question).toBe('복구 질문')
    expect(rows.find((r) => r.id === '6')!.question).toBeNull()
  })

  it('runMoveRows_onlyStartVisit', () => {
    const rows = runMoveRows(detail([visit(1, 'start', '2026-01-01T00:00:00Z', null, { nodeName: '시작' })]))
    expect(rows).toHaveLength(1)
    expect(rows[0].from).toBeNull()
    expect(rows[0].to).toBe('시작')
  })

  it('runMoveRows_noStartVisit', () => {
    const rows = runMoveRows(detail([
      visit(1, 'a', '2026-01-01T00:00:00Z', '2026-01-01T00:01:00Z', { nodeName: '작성' }),
      visit(2, 'b', '2026-01-01T00:01:00Z', null, { nodeName: '검토' }),
    ]))
    expect(rows).toHaveLength(2)
    expect(rows[1].from).toBeNull()
    expect(rows[1].actorName).toBe('시작자')
  })

  it('runMoveRows_outcome_prefersServerName_thenDefaultName', () => {
    const runs = [
      visit(1, 'a', '2026-01-01T00:00:00Z', '2026-01-01T00:10:00Z', { outcome: 'approve', outcomeName: '승인' }),
      visit(2, 'b', '2026-01-01T00:10:00Z', '2026-01-01T00:20:00Z', { outcome: 'answered', outcomeName: '답변' }),
      visit(3, 'c', '2026-01-01T00:20:00Z', null),
    ]
    const rows = runMoveRows(detail(runs))
    expect(rows.map((r) => r.outcome)).toEqual(['답변', '승인', null])
  })

  // WP-2158 리뷰 후속 — 옛 서버 응답(outcomeName 없음)이어도 결과가 빈칸이 아니라 기본 이름·키로 보인다.
  it('runMoveRows_outcomeNameMissing_fallsBackToDefaultNameOrKey', () => {
    const runs = [
      visit(1, 'a', '2026-01-01T00:00:00Z', '2026-01-01T00:10:00Z', { outcome: 'approve' }),
      visit(2, 'b', '2026-01-01T00:10:00Z', '2026-01-01T00:20:00Z', { outcome: 'ask', outcomeName: null }),
      visit(3, 'c', '2026-01-01T00:20:00Z', null),
    ]
    // 옛 서버 모양 — 칸 자체가 없다(null 과 따로 본다).
    delete (runs[0] as { outcomeName?: string | null }).outcomeName
    const rows = runMoveRows(detail(runs))
    expect(rows.map((r) => r.outcome)).toEqual(['질문', 'approve', null])
  })

  // 같은 초 안에서 밀리초 유무가 섞여도(문자열 비교는 「…00Z」 > 「…00.5Z」) 방문 id 순서대로 이어진다.
  it('runMoveRows_mixedMillisSameSecond_ordersByVisitId', () => {
    const runs = [
      visit(1, 'start', '2026-01-01T00:00:00Z', '2026-01-01T00:00:01Z'),
      visit(2, 'a', '2026-01-01T00:00:01Z', '2026-01-01T00:00:01.500Z', { nodeName: '작성' }),
      visit(3, 'b', '2026-01-01T00:00:01.500Z', null, { nodeName: '검토' }),
    ]
    const rows = runMoveRows(detail(runs))
    expect(rows.map((r) => r.to)).toEqual(['검토', '작성'])
    expect(rows[0].from).toBe('작성')
  })

  it.each([
    ['\n어느 쪽?\n- A', '어느 쪽?'],
    ['  한 줄  ', '한 줄'],
    ['\r\n  \r\n둘째\r\n셋째', '둘째'],
    ['   \n \n', null],
    ['', null],
    [null, null],
  ])('questionFirstLine_%j', (q, expected) => {
    expect(questionFirstLine(q)).toBe(expected)
  })

  // WP-2093: 질문 원문의 멘션 토큰은 상세에 실린 사람 이름으로, 모르는 id 는 서버와 같은 @사용자.
  it('mentionTokensAsNames_usesRunUsers_unknownAsUser', () => {
    const names = runUserNames({
      run: { startedBy: u(1, '김') } as WorkflowRunDetail['run'],
      nodeRuns: [visit(1, 'a', '2026-11-20T00:00:00Z', null, { assignees: [u(2, '박')], workflowAssigned: [u(3, '이')], actor: u(4, '최') })],
    })
    expect(mentionTokensAsNames('<@2> <@3> 어느 쪽? <@4><@1> <@99>', names)).toBe('@박 @이 어느 쪽? @최@김 @사용자')
    expect(mentionTokensAsNames('토큰 없음', names)).toBe('토큰 없음')
  })

  it('pendingQuestion_lastUnansweredForNode', () => {
    const ctx = { _qa: [
      { answerNode: 'b', question: '앞 질문', answer: '답' },
      { answerNode: 'b', question: '뒤 질문' },
    ] }
    expect(pendingQuestion(ctx, 'b')).toBe('뒤 질문')
    expect(pendingQuestion(ctx, 'a')).toBeNull()
    expect(pendingQuestion({}, 'b')).toBeNull()
  })

  it('pendingQuestion_skipsSupersededEntry (WP-3084 리뷰 후속 C)', () => {
    // 뒤 질문이 답을 받은 뒤에도 밀려난 앞 질문을 대기 질문으로 보이지 않는다 — 서버 질문 대기 판정과 같은 기준
    const ctx = { _qa: [
      { answerNode: 'b', question: '앞 질문', superseded: true },
      { answerNode: 'b', question: '뒤 질문', answer: '답' },
    ] }
    expect(pendingQuestion(ctx, 'b')).toBeNull()
  })
})

describe('traversedEdges', () => {
  const v = (id: number, nodeKey: string) => ({ id, nodeKey })
  const e = (from: string, to: string) => ({ from, to })
  it('이웃 방문 쌍 중 선이 있는 것만 지나간 선이다', () => {
    const r = traversedEdges([v(1, 'start'), v(2, 'triage'), v(3, 'assign'), v(4, 'develop')],
      [e('start', 'triage'), e('triage', 'assign'), e('assign', 'develop'), e('start', 'develop')])
    expect([...r].sort()).toEqual(['assign->develop', 'start->triage', 'triage->assign'])
  })
  it('되돌림·자기 고리·질문 왕복도 선이 있으면 잡는다', () => {
    expect(traversedEdges([v(1, 'review'), v(2, 'develop')], [e('review', 'develop')])).toEqual(new Set(['review->develop']))
    expect(traversedEdges([v(1, 'develop'), v(2, 'develop')], [e('develop', 'develop')])).toEqual(new Set(['develop->develop']))
    const r = traversedEdges([v(1, 'develop'), v(2, 'develop_ask'), v(3, 'develop')], [e('develop', 'develop_ask'), e('develop_ask', 'develop')])
    expect(r).toEqual(new Set(['develop->develop_ask', 'develop_ask->develop']))
  })
  it('단일 방문·선 없는 전이는 비어 있다', () => {
    expect(traversedEdges([v(1, 'start')], [e('start', 'a')]).size).toBe(0)
    expect(traversedEdges([v(1, 'develop'), v(2, 'done')], [e('develop', 'review')]).size).toBe(0)
  })
  it('입력 id 순서가 섞여도 같은 결과다', () => {
    const edges = [e('a', 'b'), e('b', 'c')]
    expect(traversedEdges([v(3, 'c'), v(1, 'a'), v(2, 'b')], edges)).toEqual(new Set(['a->b', 'b->c']))
  })
})

describe('questionOwners · runAskMarks · collapsedRunPaint · collapsedDurations', () => {
  const askDetail = (nodeRuns: WorkflowNodeRun[], status: string, currentNode: string): WorkflowRunDetail => ({ ...detail(nodeRuns, status, currentNode), model: mkAskModel() })
  const owners = new Map([['work_ask', 'work']])
  const visits = [
    visit(1, 'work', '2026-01-01T00:00:00Z', '2026-01-01T00:01:00Z', { outcome: 'ask' }),
    visit(2, 'work_ask', '2026-01-01T00:01:00Z', null),
  ]
  it('questionOwners 는 숨은 노드로 가는 ask 선의 출발을 주인으로 고른다', () => {
    const edges = [
      { from: 'work', to: 'work_ask', kind: 'ask' },
      { from: 'work_ask', to: 'work', kind: 'outcome' },
      { from: 'work', to: 'review', kind: 'outcome' },
    ]
    expect(questionOwners(new Set(['work_ask']), edges)).toEqual(owners)
    // 숨지 않은 노드는 ask 로 닿아도 주인이 없다 — 그래프에 그대로 보이는 노드라 접지 않는다
    expect(questionOwners(new Set(), edges).size).toBe(0)
  })
  it('활성이고 지금 질문 노드면 waiting', () => {
    const d = askDetail(visits, 'WAITING', 'work_ask')
    expect(runAskMarks(d, paintRun(d), owners)).toEqual({ work: 'waiting' })
  })
  it('끝난 실행에서 질문 노드를 방문했으면 passed, 방문 없으면 빈 객체', () => {
    const done = visits.map((x) => ({ ...x, leftAt: x.leftAt ?? '2026-01-01T00:02:00Z' }))
    const d1 = askDetail(done, 'COMPLETED', 'end')
    expect(runAskMarks(d1, paintRun(d1), owners)).toEqual({ work: 'passed' })
    const d2 = askDetail([visits[0]], 'COMPLETED', 'end')
    expect(runAskMarks(d2, paintRun(d2), owners)).toEqual({})
  })
  it('질문 단계에서 실패로 멈추면 사람 차례(waiting)가 아니고 주인이 실패로 칠해진다', () => {
    const failed = [visits[0], { ...visits[1], status: 'FAILED' as const }]
    const d = askDetail(failed, 'SUSPENDED', 'work_ask')
    const paint = paintRun(d)
    expect(paint.work_ask).toBe('failed')
    expect(runAskMarks(d, paint, owners).work).not.toBe('waiting')
    expect(collapsedRunPaint(paint, owners).work).toBe('failed')
  })
  it('지금 노드가 질문 노드면 주인을 current 로 칠하고 원본은 그대로', () => {
    const d = askDetail(visits, 'WAITING', 'work_ask')
    const paint = paintRun(d)
    expect(paint.work_ask).toBe('current')
    const before = { ...paint }
    const out = collapsedRunPaint(paint, owners)
    expect(out.work).toBe('current')
    expect(paint).toEqual(before)
  })
  it('주인이 없으면(펼침·숨은 질문 없음) 같은 객체를 돌려준다', () => {
    const d = askDetail(visits, 'WAITING', 'work_ask')
    const paint = paintRun(d)
    expect(collapsedRunPaint(paint, new Map())).toBe(paint)
  })
  it('collapsedDurations 는 숨은 질문 노드의 머문 시간을 주인에 더한다', () => {
    expect(collapsedDurations({ work: 60_000, work_ask: 3_000, review: 5 }, owners)).toEqual({ work: 63_000, review: 5 })
    expect(collapsedDurations({ work_ask: 7 }, owners)).toEqual({ work: 7 })
  })
})

// 실행 상세 실시간 갱신(WP-2286) — 진행 중일 때만 30초 주기로 다시 읽고, 경과 시간 표시는 크기에 따라 1초/1분 틱.
const runWith = (status: string) => ({ run: { status } }) as unknown as WorkflowRunDetail

describe('runDetailPollMs', () => {
  it('runDetailPollMs_activeRun_30s', () => {
    for (const s of ['RUNNING', 'WAITING', 'SUSPENDED']) expect(runDetailPollMs(runWith(s))).toBe(30_000)
  })
  it('runDetailPollMs_endedRun_false', () => {
    for (const s of ['COMPLETED', 'CANCELED']) expect(runDetailPollMs(runWith(s))).toBe(false)
  })
  it('runDetailPollMs_noData_false', () => {
    expect(runDetailPollMs(undefined)).toBe(false)
  })
})

describe('elapsedTickMs', () => {
  it('1시간 미만은 1초 주기', () => {
    expect(elapsedTickMs(0)).toBe(1000)
    expect(elapsedTickMs(3_599_999)).toBe(1000)
  })
  it('elapsedTickMs_boundary: 1시간부터 1분 주기', () => {
    expect(elapsedTickMs(3_600_000)).toBe(60_000)
  })
  it('값이 없거나 잘못되면 null', () => {
    expect(elapsedTickMs(undefined)).toBeNull()
    expect(elapsedTickMs(-1)).toBeNull()
    expect(elapsedTickMs(NaN)).toBeNull()
  })
})

// WP-2286: 경과 글자는 진행 중이고 지금 노드에 열린 방문이 있을 때만 따로 갱신한다.
describe('liveNodeKey', () => {
  const runAt = (status: string, leftAt: string | null) =>
    ({ run: { status, currentNode: 'work' }, nodeRuns: [{ nodeKey: 'work', leftAt }] }) as unknown as WorkflowRunDetail
  it('liveNodeKey_openVisit_currentNode', () => {
    expect(liveNodeKey(runAt('WAITING', null))).toBe('work')
    expect(liveNodeKey(runAt('RUNNING', null))).toBe('work')
  })
  it('liveNodeKey_closedVisitOrEnded_null', () => {
    expect(liveNodeKey(runAt('SUSPENDED', '2026-11-20T02:00:00Z'))).toBeNull()
    expect(liveNodeKey(runAt('COMPLETED', null))).toBeNull()
  })
})

// WP-2347 멈춤 배너 까닭 — 같은 방문의 가장 최근 멈춤 이벤트가 반응 없음일 때만 반응 없음 문구를 쓴다.
describe('latestUnresponsiveForVisit', () => {
  const ev = (id: number, type: string, nodeRunId: number) => ({ id, type, payload: { nodeRunId }, actor: null, at: '2026-11-20T01:40:00Z' })
  it('unresponsiveThenBlockedOnSameVisit_notUnresponsive', () => {
    expect(latestUnresponsiveForVisit([ev(1, 'NODE_UNRESPONSIVE', 7), ev(2, 'NODE_RESUMED', 7), ev(3, 'NODE_BLOCKED', 7)], 7)).toBeUndefined()
  })
  it('onlyUnresponsive_returnsIt', () => {
    expect(latestUnresponsiveForVisit([ev(1, 'NODE_UNRESPONSIVE', 7)], 7)?.id).toBe(1)
  })
  it('otherVisitEvents_ignored', () => {
    expect(latestUnresponsiveForVisit([ev(1, 'NODE_UNRESPONSIVE', 7), ev(2, 'NODE_FAILED', 8)], 7)?.id).toBe(1)
    expect(latestUnresponsiveForVisit([ev(1, 'NODE_UNRESPONSIVE', 8)], 7)).toBeUndefined()
  })
})

// WP-2347 이동 기록에 섞는 이벤트 줄 — 반응 없음은 지금 문구 그대로, 자동 재개는 새 줄, 그 밖은 뺀다.
describe('runLogEvents', () => {
  const ev = (id: number, type: string, payload: Record<string, unknown> | null) => ({ id, type, payload, actor: null, at: '2026-11-20T01:40:00Z' })
  it('nodeResumed_becomesAutoResumeLine', () => {
    const lines = runLogEvents([ev(1, 'NODE_RESUMED', { node: 'b', nodeRunId: 2, reason: '담당 AI 보고로 자동 재개', via: 'REPORT' })])
    expect(lines).toEqual([{ kind: 'resumed', id: 'ev-1', at: '2026-11-20T01:40:00Z', text: '자동 재개 — 담당 AI 보고로 자동 재개' }])
  })
  it('nodeResumed_withoutReason_usesDefault', () => {
    expect(runLogEvents([ev(2, 'NODE_RESUMED', { node: 'b' })])[0].text).toBe('자동 재개 — 담당 AI 보고로 자동 재개')
  })
  // 리뷰 후속 — 사유가 없어도 이동으로 풀린 것은 이동 문구로 적는다.
  it('nodeResumed_withoutReason_viaMove_usesMoveDefault', () => {
    expect(runLogEvents([ev(6, 'NODE_RESUMED', { node: 'b', via: 'MOVE' })])[0].text).toBe('자동 재개 — 담당 AI 이동으로 자동 재개')
  })
  // WP-3243 — 사람이 담당을 채워 푼 재개는 「자동」이라고 적지 않는다.
  it.each([
    ['REASSIGN', '단계 담당을 바꿈'],
    ['ISSUE_ASSIGN', '이슈 담당에 AI 를 넣음'],
  ])('nodeResumed_via%s_isNotAutomatic', (via, reason) => {
    const actor = { id: 1, username: 'pm', name: '김관리' }
    const line = runLogEvents([{ ...ev(8, 'NODE_RESUMED', { node: 'b', via, reason }), actor }])[0]
    expect(line.text).toBe(`재개 — ${reason} · 김관리`)
  })
  it('nodeUnresponsive_keepsExistingText', () => {
    const lines = runLogEvents([ev(3, 'NODE_UNRESPONSIVE', { message: '30분 동안 작업을 시작하지 않았습니다' })])
    expect(lines).toEqual([{ kind: 'unresponsive', id: 'ev-3', at: '2026-11-20T01:40:00Z', text: '담당 AI 반응 없음 — 30분 동안 작업을 시작하지 않았습니다' }])
  })
  it('unresponsiveWithoutMessage_andOtherTypes_dropped', () => {
    expect(runLogEvents([ev(4, 'NODE_UNRESPONSIVE', {}), ev(5, 'MOVED', { node: 'b' })])).toEqual([])
  })
  // WP-2402 — 사용 한도 대기·풀림
  // 「오늘」 고정 — 초기화 시각 표기가 날짜에 따라 달라지므로(시험은 Asia/Seoul)
  const now = new Date('2026-12-05T03:00:00Z')
  it('nodeLimitWait_becomesWaitLine', () => {
    const agents = [{ id: 1, name: '김에이', accountLabel: 'a', resetsAt: '2026-12-05T06:30:00Z' }]
    const lines = runLogEvents([ev(7, 'NODE_LIMIT_WAIT', { node: 'b', nodeRunId: 2, agents, resetsAt: '2026-12-05T06:30:00Z' })], now)
    expect(lines).toEqual([{ kind: 'limitWait', id: 'ev-7', at: '2026-11-20T01:40:00Z', text: '사용 한도 대기 — 김에이 계정 · 15:30 초기화 예정' }])
  })
  it('nodeLimitWait_noReset_omitsTime', () => {
    const agents = [{ id: 1, name: '김에이' }]
    expect(runLogEvents([ev(8, 'NODE_LIMIT_WAIT', { nodeRunId: 2, agents, resetsAt: null })])[0].text).toBe('사용 한도 대기 — 김에이 계정')
  })
  it('nodeLimitWait_noNames', () => {
    expect(runLogEvents([ev(9, 'NODE_LIMIT_WAIT', { nodeRunId: 2, agents: [], resetsAt: '2026-12-05T06:30:00Z' })], now)[0].text).toBe('사용 한도 대기 · 15:30 초기화 예정')
    expect(runLogEvents([ev(10, 'NODE_LIMIT_WAIT', { nodeRunId: 2 })])[0].text).toBe('사용 한도 대기')
  })
  it('nodeLimitWait_otherDay_showsDate', () => {
    const agents = [{ id: 1, name: '김에이' }]
    expect(runLogEvents([ev(13, 'NODE_LIMIT_WAIT', { nodeRunId: 2, agents, resetsAt: '2026-12-08T06:30:00Z' })], now)[0].text).toBe('사용 한도 대기 — 김에이 계정 · 12월 8일 15:30 초기화 예정')
  })
  it('nodeLimitWait_midnight_is0005', () => {
    const agents = [{ id: 1, name: '김에이' }]
    const next = new Date('2026-12-06T03:00:00Z')
    expect(runLogEvents([ev(14, 'NODE_LIMIT_WAIT', { nodeRunId: 2, agents, resetsAt: '2026-12-05T15:05:00Z' })], next)[0].text).toBe('사용 한도 대기 — 김에이 계정 · 00:05 초기화 예정')
  })
  it('nodeLimitCleared_reset', () => {
    const lines = runLogEvents([ev(11, 'NODE_LIMIT_CLEARED', { nodeRunId: 2, agents: [], via: 'reset' })])
    expect(lines).toEqual([{ kind: 'limitCleared', id: 'ev-11', at: '2026-11-20T01:40:00Z', text: '사용 한도 풀림 — 다시 깨움' }])
  })
  it('nodeLimitCleared_alive', () => {
    const lines = runLogEvents([ev(12, 'NODE_LIMIT_CLEARED', { nodeRunId: 2, agents: [], via: 'alive' })])
    expect(lines).toEqual([{ kind: 'limitCleared', id: 'ev-12', at: '2026-11-20T01:40:00Z', text: '사용 한도 풀림 — 담당이 일을 시작함' }])
  })
  // WP-2491: 게시 버전으로 옮긴 실행 기록 줄.
  it('runLogEvents_versionMigrated_showsFromToAndActor', () => {
    const actor = { id: 1, username: 'kim', name: '김관리' }
    const e = { id: 7, type: 'VERSION_MIGRATED', payload: { fromVersionNo: 2, toVersionNo: 3 }, actor, at: '2026-11-20T01:40:00Z' }
    expect(runLogEvents([e])).toEqual([{ kind: 'migrated', id: 'ev-7', at: '2026-11-20T01:40:00Z', text: '버전 2 → 3으로 옮김 · 김관리' }])
    expect(runLogEvents([{ ...e, actor: null }])[0].text).toBe('버전 2 → 3으로 옮김')
    expect(runLogEvents([{ ...e, payload: { fromVersionNo: '2', toVersionNo: 3 } }])).toEqual([])
  })
})

// WP-2344 — 「볼 것」 한 줄 요약
describe('handoffSummaryLine', () => {
  it('첫 줄이 80자를 넘으면 한 줄 자리에서 잘리므로 펼침을 둔다(WP-2344)', () => {
    const long = '가'.repeat(81)
    expect(handoffSummaryLine(long)).toEqual({ line: long, more: true })
    expect(handoffSummaryLine('가'.repeat(80))).toEqual({ line: '가'.repeat(80), more: false })
  })
  it('머리 기호를 걷고 나머지 줄이 있으면 more', () => {
    expect(handoffSummaryLine('### 결과\n\n- 하나')).toEqual({ line: '결과', more: true })
  })
  it('굵게 표시를 걷으면 요약이 원문과 달라 more(마크다운으로 볼 수 있게)', () => {
    expect(handoffSummaryLine('승인 — **하위 작업** 4개로 나눠 개발')).toEqual({ line: '승인 — 하위 작업 4개로 나눠 개발', more: true })
  })
  it('앞 빈 줄·목록 기호·코드 표시·공백을 걷는다', () => {
    expect(handoffSummaryLine('\n\n  - 첫 `코드`  \n')).toEqual({ line: '첫 코드', more: true })
  })
  it('한 줄 평문은 more 아님', () => {
    expect(handoffSummaryLine('승인 — 개발 시작')).toEqual({ line: '승인 — 개발 시작', more: false })
  })
  it('한 줄이어도 링크가 있으면 more(펼쳐 마크다운 링크로 본다)', () => {
    expect(handoffSummaryLine('[PR](https://x.y/1)').more).toBe(true)
    expect(handoffSummaryLine('PR: https://x.y/1').more).toBe(true)
  })
  it('단어 안의 _·* 는 지우지 않는다', () => {
    expect(handoffSummaryLine('my_file.ts 를 고쳤다')).toEqual({ line: 'my_file.ts 를 고쳤다', more: false })
    expect(handoffSummaryLine('a*b*c 계산')).toEqual({ line: 'a*b*c 계산', more: false })
  })
  it('한글에 붙은 _·* 도 강조로 오해하지 않는다', () => {
    expect(handoffSummaryLine('값_a_를 바꿈')).toEqual({ line: '값_a_를 바꿈', more: false })
    expect(handoffSummaryLine('파일*중요*메모')).toEqual({ line: '파일*중요*메모', more: false })
  })
  it('펜스 줄뿐이면 빈 요약이어도 펼칠 수 있다', () => {
    expect(handoffSummaryLine('```\n```')).toEqual({ line: '', more: true })
  })
  it('짝을 이룬 강조는 걷는다', () => {
    expect(handoffSummaryLine('_기울임_ 과 *강조* 와 __굵게__').line).toBe('기울임 과 강조 와 굵게')
  })
  it('겹친 머리 기호(인용 + 목록)를 모두 걷는다(리뷰 후속)', () => {
    expect(handoffSummaryLine('> - 항목').line).toBe('항목')
    expect(handoffSummaryLine('> > ## 제목').line).toBe('제목')
  })
  it('구분선·기호뿐인 줄은 건너뛰고 다음 줄을 요약한다(리뷰 후속)', () => {
    expect(handoffSummaryLine('---\n결과 요약')).toEqual({ line: '결과 요약', more: true })
    expect(handoffSummaryLine('* * *\n>\n> 인용 본문').line).toBe('인용 본문')
    expect(handoffSummaryLine('---\n___')).toEqual({ line: '', more: true })
    expect(handoffSummaryLine('#\n실제 보고').line).toBe('실제 보고')
    expect(handoffSummaryLine('-\n1.\n===\n실제 보고').line).toBe('실제 보고')
  })
  it('번호 목록 기호는 한 번만 걷어 날짜·단계 번호를 지우지 않는다(리뷰 후속)', () => {
    expect(handoffSummaryLine('2026. 12. 04. 배포 완료').line).toBe('12. 04. 배포 완료')
    expect(handoffSummaryLine('> 1. 첫 항목').line).toBe('첫 항목')
  })
  it('첫 줄이 코드 펜스면 건너뛴다', () => {
    expect(handoffSummaryLine('```ts\nconst a = 1')).toEqual({ line: 'const a = 1', more: true })
  })
})

// WP-2402 — 지금 방문의 한도 대기 판정
describe('latestLimitWaitForVisit', () => {
  const ev = (id: number, type: string, payload: Record<string, unknown>) => ({ id, type, payload, actor: null, at: '2026-12-05T01:00:00Z' })
  const wait = (id: number, nodeRunId: number, name: string, resetsAt: string | null) =>
    ev(id, 'NODE_LIMIT_WAIT', { nodeRunId, agents: [{ id: 1, name }], resetsAt })
  it('waitOnly_returnsView', () => {
    expect(latestLimitWaitForVisit([wait(1, 7, '김에이', '2026-12-05T06:30:00Z')], 7)).toEqual({ agentNames: ['김에이'], resetsAt: '2026-12-05T06:30:00Z' })
  })
  it('waitThenCleared_null', () => {
    expect(latestLimitWaitForVisit([wait(1, 7, '김에이', null), ev(2, 'NODE_LIMIT_CLEARED', { nodeRunId: 7, via: 'reset' })], 7)).toBeNull()
  })
  it('otherVisit_null', () => {
    expect(latestLimitWaitForVisit([wait(1, 8, '김에이', null)], 7)).toBeNull()
  })
  it('clearedThenNewWait_newValue', () => {
    const events = [wait(1, 7, '김에이', '2026-12-05T06:30:00Z'), ev(2, 'NODE_LIMIT_CLEARED', { nodeRunId: 7, via: 'reset' }), wait(3, 7, '이비', '2026-12-05T09:00:00Z')]
    expect(latestLimitWaitForVisit(events, 7)).toEqual({ agentNames: ['이비'], resetsAt: '2026-12-05T09:00:00Z' })
  })
})
