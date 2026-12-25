// 이슈 상세 「AI 작업 단계」 카드(WP-1989·WP-2160) — 한 단계 한 줄 타임라인(지나옴·지금·남은), 머리 줄 링크, 질문 대기 상자,
// 「워크플로우 시작」 단추(WP-2912), 켜지지 않은 프로젝트의 숨김. 계산은 lib/issueWorkflowSteps 가 하므로 여기는 화면 결과만 본다.
// 카드와 레일·시트 공용 AI 그룹(IssueAiGroup)만 renderScreen 으로 띄운다 — 이슈 상세 전체는 필요 없다.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { delay, http, HttpResponse, type RequestHandler } from 'msw'
import { useEffect, useState } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { useRecoverDialogHold } from '@/lib/useRecoverDialogHold'
import { useIssueWorkflow } from '@/lib/workflow'
import { useProjectWorkflows, workflowKeys } from '@/lib/workflows'
import { gate } from '@/test/loadErrorRetry'
import { recurrenceBaseHandlers } from '@/test/msw/baseHandlers'
import { QueriesLoaded } from '@/test/QueriesLoaded'
import { renderScreen } from '@/test/renderScreen'

import { IssueAiGroup } from './IssueAiGroup'
import { IssueWorkflowCard } from './IssueWorkflowCard'

const API = '/api/v1'
const ago = (min: number) => new Date(Date.now() - min * 60000).toISOString()
const user = (id: number, name: string, kind: 'HUMAN' | 'AGENT' = 'AGENT') => ({ id, username: name, name, kind })

const runningView = {
  runId: 5,
  status: 'WAITING',
  revision: 3,
  workflowId: 3,
  versionNo: 2,
  currentNode: {
    key: 'ask', name: '구현 질문 답변', type: 'task', roleKey: null,
    assignees: [user(9, '대표님', 'HUMAN')], enteredAt: ago(40), nodeRunStatus: 'ACTIVE', instructions: null,
  },
  outcomes: [],
  path: [
    { key: 'triage', name: '분류', outcome: 'done', actor: user(2, '팀장AI'), enteredAt: ago(300), leftAt: ago(200) },
    { key: 'design', name: '이해·설계', outcome: 'done', actor: user(3, '개발AI-2'), enteredAt: ago(200), leftAt: ago(40) },
  ],
  remainingNodeKeys: ['verify_pr', 'review', 'end'],
  context: {},
}
const noRun = { ...runningView, runId: null, status: null, workflowId: null, versionNo: null, currentNode: null, path: [], remainingNodeKeys: [] }
const enabledList = [{ id: 3, name: 'AI 개발 흐름', enabled: true, activeVersionNo: 2, draftChanged: false, manualStart: true, assignedStart: true }]
/** 정의 노드 — 본 흐름·질문 경로에 쓰는 값만 키로 주고, 나머지 필드는 템플릿과 같이 빈 값으로 깐다. */
const defNode = (n: { key: string; name?: string; type?: string; returnTo?: string; outcomes?: { key: string; to: string }[] }) => ({
  use: [], requires: [], outputs: [], conditions: [],
  ...n,
  type: n.type ?? 'task',
  outcomes: (n.outcomes ?? []).map((o) => ({ ...o, requireComment: false })),
})

/**
 * 본 흐름이 서는 정의 모델(WP-2160) — start → 분류 → 이해·설계 → 개발 → (개발 질문 답변으로 갔다가 돌아옴) | 검증·PR → PR 리뷰 → 끝.
 * 실행 픽스처(runningView)는 그대로 두고 정의만 이렇게 서서, 카드가 행 이름·본 흐름·질문 접기를 읽는다.
 * `ask` 는 지금 단계 픽스처(key 'ask')가 읽는 행 이름용 일반 단계 — 질문 경로(returnTo 없음)라 타임라인에 한 줄로 남는다.
 */
const fullModel = {
  schema: 's', roles: [], shared: [], layout: [],
  start: [{ to: 'triage' }],
  nodes: [
    defNode({ key: 'start', name: '시작', type: 'start' }),
    defNode({ key: 'triage', name: '분류', outcomes: [{ key: 'to_design', to: 'design' }] }),
    defNode({ key: 'design', name: '이해·설계', outcomes: [{ key: 'to_dev', to: 'dev' }] }),
    defNode({ key: 'dev', name: '개발', outcomes: [{ key: 'ask', to: 'dev_ask' }, { key: 'next', to: 'verify_pr' }] }),
    defNode({ key: 'dev_ask', name: '개발 질문 답변', type: 'human_task', returnTo: 'dev', outcomes: [{ key: 'answered', to: 'dev' }] }),
    defNode({ key: 'ask', name: '구현 질문 답변' }),
    defNode({ key: 'verify_pr', name: '검증·PR', outcomes: [{ key: 'pass', to: 'review' }] }),
    defNode({ key: 'review', name: 'PR 리뷰', outcomes: [{ key: 'approve', to: 'end' }] }),
    defNode({ key: 'end', name: '끝', type: 'end' }),
  ],
}
const version = { versionNo: 2, sourceYaml: '', model: fullModel }

// 질문 대기 실행 — 사람 차례(WAITING)의 질문 노드(dev_ask, returnTo dev)가 사람 답만 기다린다. 카드는 원래 단계(개발)로 접어 그린다.
const questionWaitingView = {
  ...runningView,
  currentNode: {
    key: 'dev_ask', name: '개발 질문 답변', type: 'human_task', roleKey: null,
    assignees: [user(9, '대표님', 'HUMAN')], enteredAt: ago(10), nodeRunStatus: 'ACTIVE',
    instructions: null, returnTo: 'dev',
  },
  outcomes: [{ key: 'answered', toNode: 'dev', requiredOutputs: [], requireComment: false, assignTo: null, candidateAssignees: [], assigneeRequired: null }],
  path: [
    { key: 'triage', name: '분류', outcome: 'done', actor: user(2, '팀장AI'), enteredAt: ago(300), leftAt: ago(200) },
    { key: 'design', name: '이해·설계', outcome: 'done', actor: user(3, '개발AI-2'), enteredAt: ago(200), leftAt: ago(40) },
    { key: 'dev', name: '개발', outcome: 'ask', actor: user(3, '개발AI-2'), enteredAt: ago(40), leftAt: ago(10) },
  ],
  context: { _qa: [{ askNode: 'dev', answerNode: 'dev_ask', question: '최대 크기는 얼마로 할까요?\n기본값은 1024 입니다.' }] },
}

// 개발 → 질문 → 답변 → 개발로 돌아온 실행 — 질문 노드 방문은 path 에 남지만 카드엔 「개발」 행 하나로 접힌다(방문 2 → '2번째').
const answeredView = {
  ...runningView,
  currentNode: {
    key: 'dev', name: '개발', type: 'task', roleKey: null,
    assignees: [user(4, '팀원', 'HUMAN')], enteredAt: ago(5), nodeRunStatus: 'ACTIVE', instructions: null,
  },
  path: [
    { key: 'triage', name: '분류', outcome: 'done', actor: user(2, '팀장AI'), enteredAt: ago(300), leftAt: ago(200) },
    { key: 'design', name: '이해·설계', outcome: 'done', actor: user(3, '개발AI-2'), enteredAt: ago(200), leftAt: ago(120) },
    { key: 'dev', name: '개발', outcome: 'ask', actor: user(3, '개발AI-2'), enteredAt: ago(120), leftAt: ago(60) },
    { key: 'dev_ask', name: '개발 질문 답변', outcome: 'answered', actor: user(9, '대표님', 'HUMAN'), enteredAt: ago(60), leftAt: ago(5) },
  ],
  context: { _qa: [{ askNode: 'dev', answerNode: 'dev_ask', question: '최대 크기는 얼마로 할까요?', answer: '4096 으로 하세요', answeredBy: 9 }] },
}

// 완료 실행 — 본 흐름 전 단계를 지나 끝에 도착했다. 각 행이 ✓ 와 시간 메타를 가진다.
// 서버는 끝난 실행의 currentNode 를 끝 노드로 주고 남은 단계는 비운다(WorkflowRunViews — 리뷰 ② 근거).
const completedView = {
  ...runningView,
  status: 'COMPLETED',
  endedAt: ago(5),
  currentNode: { key: 'end', name: '끝', type: 'end', roleKey: null, assignees: [], enteredAt: ago(5), nodeRunStatus: 'COMPLETED', instructions: null },
  outcomes: [],
  path: [
    { key: 'triage', name: '분류', outcome: 'done', actor: user(2, '팀장AI'), enteredAt: ago(300), leftAt: ago(240) },
    { key: 'design', name: '이해·설계', outcome: 'done', actor: user(3, '개발AI-2'), enteredAt: ago(240), leftAt: ago(180) },
    { key: 'dev', name: '개발', outcome: 'next', actor: user(3, '개발AI-2'), enteredAt: ago(180), leftAt: ago(60) },
    { key: 'verify_pr', name: '검증·PR', outcome: 'pass', actor: user(3, '개발AI-2'), enteredAt: ago(60), leftAt: ago(30) },
    { key: 'review', name: 'PR 리뷰', outcome: 'approve', actor: user(2, '팀장AI'), enteredAt: ago(30), leftAt: ago(5) },
  ],
  remainingNodeKeys: [],
}

/** 실행 상세(시작자·시각) — 카드의 첫 행 시작 메타가 이 요청을 한다. noRun 은 runId 가 없어 요청하지 않는다. */
const runHandler = http.get(`${API}/workflow-runs/5`, () => HttpResponse.json({
  run: { runId: 5, startedBy: user(1, '시작자', 'HUMAN'), startedAt: ago(300), status: 'WAITING' },
  nodeRuns: [], events: [], model: fullModel,
}))

/**
 * 「AI에게 맡기기」 절이 읽는 일정 조회 — 일정 없음(204)·담당 후보 없음.
 * AI 그룹은 작업 단계 절이 숨어도 이 절을 늘 그리고, renderScreen 은 baseHandlers 를 깔지 않아 핸들러가 없으면 요청이 실패한다.
 */
const recurrenceHandlers: RequestHandler[] = recurrenceBaseHandlers

/** 조회 3개 — 이슈 워크플로우·프로젝트 정의·버전. 실행 상세·담당 미리보기 응답은 상황에 맞게 곁들인다. */
function queryHandlers(view: object, list: object = enabledList, versionHandler?: RequestHandler): RequestHandler[] {
  return [
    http.get(`${API}/issues/7/workflow`, () => HttpResponse.json(view)),
    http.get(`${API}/projects/9/workflows`, () => HttpResponse.json(list)),
    versionHandler ?? http.get(`${API}/workflows/3/versions/2`, () => HttpResponse.json(version)),
    // 시작 창이 담당 후보의 에이전트 그룹을 덧붙이려고 읽는 프로젝트 구성원(WP-2918)
    http.get(`${API}/projects/WP/members`, () => HttpResponse.json([])),
    ...recurrenceHandlers,
  ]
}

function handlers(view: object, list: object = enabledList, versionHandler?: RequestHandler): RequestHandler[] {
  return [
    ...queryHandlers(view, list, versionHandler),
    runHandler,
    // 담당 미리보기(WP-2120) — 기본은 지금 담당으로는 시작하지 않는 응답.
    http.post(`${API}/issues/7/workflow/assign-preview`, () => HttpResponse.json({ start: null, blocked: null, active: false, startRoles: ['developer'] })),
  ]
}

type GroupProps = { canEdit?: boolean; closed?: boolean }
/** 레일·시트 공용 AI 그룹 — 작업 단계 절의 보임·조치 창 유지를 그룹이 쥐므로 이 래퍼로 띄운다(WP-2999). */
function AiGroup({ canEdit = true, closed }: GroupProps) {
  return (
    <IssueAiGroup
      workflow={{ issueId: 7, projectKey: 'WP', projectId: 9, issueNumber: 7, canEdit, isManager: false, closed }}
      recurrence={{ projectKey: 'WP', number: 7, disabled: false }}
      aiButton={false}
      storageKey="issue-rail:ai"
    />
  )
}

type CardProps = { canEdit?: boolean; isManager?: boolean; closed?: boolean }
/** 카드만 띄운다 — 조치 창 유지 상태는 원래 AI 그룹이 쥐고 넘기므로 여기서 대신 쥔다(WP-2439 리뷰 후속). */
function CardOnly(props: CardProps) {
  const hold = useRecoverDialogHold()
  const [startOpen, setStartOpen] = useState(false)
  return (
    <IssueWorkflowCard issueId={7} projectKey="WP" projectId={9} issueNumber={7} canEdit={props.canEdit ?? true} isManager={props.isManager ?? false} closed={props.closed} hold={hold} startDialog={{ open: startOpen, setOpen: setStartOpen }} />
  )
}
const card = (props: CardProps = {}) => <CardOnly {...props} />
/** 카드와 조회 반영 탐침 — 고정 대기 대신 조회가 반영된 뒤 부재를 단언한다. */
const cardLoaded = (props: CardProps = {}) => <><CardOnly {...props} /><QueriesLoaded issueId={7} projectId={9} /></>

describe('AI 작업 단계 카드', () => {
  test('closedIssue_noRun_hidesStartButton', async () => {
    renderScreen(cardLoaded({ closed: true }), { path: '/projects/WP/issues/1', handlers: handlers(noRun, enabledList) })
    await screen.findByTestId('issue-workflow-card')
    await screen.findByText('조회 반영됨')
    expect(screen.queryByRole('button', { name: '워크플로우 시작' })).not.toBeInTheDocument()
    expect(screen.queryByText('아직 워크플로우가 없어요.')).not.toBeInTheDocument()
  })

  test('card_showsPassedCurrentRemaining', async () => {
    renderScreen(card(), { path: '/projects/WP/issues/1', handlers: handlers(runningView) })
    // 지나온 단계는 이름 행으로 한 줄씩 — 첫 행은 시작자(실행 상세), 둘째 행은 그 방문의 행위자.
    const triage = (await screen.findByText('분류')).closest('li')
    expect(triage).not.toBeNull()
    await waitFor(() => expect(triage).toHaveTextContent('시작자'))
    const design = (await screen.findByText('이해·설계')).closest('li')
    expect(design).not.toBeNull()
    expect(design).toHaveTextContent('개발AI-2')
    // 지금 단계 이름과 머문 시간(「째」).
    expect(screen.getByText('구현 질문 답변')).toBeInTheDocument()
    expect(screen.getByText(/40분째/)).toBeInTheDocument()
    // 남은 단계는 각각 한 줄씩(옛 「검증·PR → PR 리뷰 → 끝」 한 줄 대신).
    expect(screen.getByText('검증·PR')).toBeInTheDocument()
    expect(screen.getByText('PR 리뷰')).toBeInTheDocument()
    expect(screen.getByText('끝')).toBeInTheDocument()
    expect(screen.getByText('AI 개발 흐름')).toBeInTheDocument()
    expect(screen.getByText('사람 차례')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '자세히 ›' })).toHaveAttribute('href', '/projects/WP/workflow?view=runs&workflow=3&run=5')
  })

  // PR #1936 반려 ① — 화면 수준: 되돌아 남은 단계가 된 행에는 옛 방문 담당·걸린 시간이 지난 단계처럼 보이지 않는다.
  // 계산 회귀는 lib/issueWorkflowSteps.test.ts 가, 화면 결과는 이 파일이 잡는다(파일 머리 선언).
  test('card_remainingRow_hidesPreviousVisitActorAndTime', async () => {
    const view = {
      ...runningView,
      // dev 를 path 에 더해 지나온(passed) 행 하나를 만들고, design 은 남은 단계에 넣어 방문했다가 되돌아온 행으로 만든다.
      path: [
        ...runningView.path,
        { key: 'dev', name: '개발', outcome: 'ask', actor: user(3, '개발AI-2'), enteredAt: '2026-11-27T00:00:00Z', leftAt: '2026-11-27T00:20:00Z' },
      ],
      remainingNodeKeys: ['design', 'verify_pr', 'review', 'end'],
    }
    renderScreen(card(), { path: '/projects/WP/issues/1', handlers: handlers(view) })
    const design = (await screen.findByText('이해·설계')).closest('li')
    expect(design).not.toBeNull()
    // 남은 단계 행 — 방문의 담당(개발AI-2)·걸린 시간(2시간 40분)이 지난 단계 정보로 남지 않는다.
    expect(design).not.toHaveTextContent('개발AI-2')
    expect(design!.textContent ?? '').not.toMatch(/시간|\d+분/)
    // 지나온 행은 그대로 — 담당·걸린 시간 메타가 비우기에 새지 않는다.
    const dev = (await screen.findByText('개발')).closest('li')
    expect(dev).toHaveTextContent('개발AI-2')
    expect(dev).toHaveTextContent('20분')
    // 시작 행(첫 자리)의 시작자 메타도 그대로다.
    const start = (await screen.findByText('분류')).closest('li')
    expect(start).toHaveTextContent('시작자')
  })

  // 리뷰 후속 ③ — 정의 id 를 아직 못 받았을 때(workflowId null) 주소에 `workflow=null` 을 남기지 않는다.
  // run id 로는 실행 상세가 열리므로 링크는 그대로 두고 정의 쪽만 뺀다.
  test('card_linkOmitsWorkflowParamWhenWorkflowIdNull', async () => {
    const view = { ...runningView, workflowId: null }
    renderScreen(card(), { path: '/projects/WP/issues/1', handlers: handlers(view) })
    const link = await screen.findByRole('link', { name: '자세히 ›' })
    expect(link).toHaveAttribute('href', '/projects/WP/workflow?view=runs&run=5')
  })

  // 디자인 시스템 07 §7.2 — 에이전트 주체는 Bot 아이콘 하나, 글자 배지·이모지로 대체하지 않는다.
  // 시작 행의 주체는 늘 시작자라 실행 상세 startedBy 의 kind 가 실려야 한다(이름·시각만 넘기면 Bot 표식이 사라진다, WP-2160 코드 리뷰).
  test('에이전트 주체는 Bot 아이콘 하나 — 시작 행에 글자 배지 없음', async () => {
    // 시작자만 에이전트로 바꾼 실행 상세 — 나머지 핸들러는 그대로 쓴다(공용 픽스처는 다른 테스트에 그대로 둔다).
    const agentStartRun = http.get(`${API}/workflow-runs/5`, () => HttpResponse.json({
      run: { runId: 5, startedBy: user(1, '시작자AI'), startedAt: ago(300), status: 'WAITING' },
      nodeRuns: [], events: [], model: fullModel,
    }))
    const hs = handlers(runningView).map((h) => (h === runHandler ? agentStartRun : h))
    renderScreen(card(), { path: '/projects/WP/issues/1', handlers: hs })
    const startRow = (await screen.findByText('분류')).closest('li')
    expect(startRow).not.toBeNull()
    // 시작자·시각은 실행 상세 조회에서 온다 — 행 이름은 실행 이름으로도 바로 나오므로(리뷰 ③) 기다려 받아 단언한다.
    // 그 행 안에 Bot 아이콘 하나가 있고(에이전트 시작자), 글자 배지는 없다.
    await waitFor(() => expect(startRow!.querySelector('svg.lucide-bot')).toBeInTheDocument())
    expect(startRow).not.toHaveTextContent('에이전트')
    // 시작자 이름 메타는 그대로 보인다 — 표식이 글자로 바뀐 게 아니라 아이콘이 곁에 붙은 것.
    await waitFor(() => expect(startRow).toHaveTextContent('시작자AI'))
  })

  // 사람 차례 칩은 배너·실행 목록과 같은 경고색이어야 한다(WP-2049) — 예전엔 info 파랑.
  test('statusChip_waitingUsesWarningTone', async () => {
    renderScreen(card(), { path: '/projects/WP/issues/1', handlers: handlers(runningView) })
    const chip = await screen.findByText('사람 차례')
    expect(chip).toHaveClass('bg-warning-subtle', 'text-warning-text')
    expect(chip).not.toHaveClass('text-info-text')
  })

  test('enteredAtSecondsAgo_showsJustNowWithoutSuffix', async () => {
    const view = { ...runningView, currentNode: { ...runningView.currentNode, enteredAt: new Date(Date.now() - 5000).toISOString() } }
    renderScreen(card(), { handlers: handlers(view) })
    expect(await screen.findByText(/방금/)).toHaveTextContent(/방금$/)
    expect(screen.queryByText(/방금째/)).not.toBeInTheDocument()
  })

  // 리뷰 ④ — 실행이 막 시작돼 첫 줄이 지금 단계이면 메타가 「시작 n분째」 — 시작 표식이 없으면
  // 첫 줄이 지금 단계인지 지난 줄인지 읽히지 않는다. 이때 담당 이름은 시작 표식 자리에 함께 두지 않는다(표식이 목적이므로).
  test('card_firstRowCurrent_startElapsedMeta_noAssigneeNames', async () => {
    const view = {
      ...runningView,
      currentNode: {
        key: 'triage', name: '분류', type: 'task', roleKey: null,
        assignees: [user(2, '팀장AI')], enteredAt: ago(5), nodeRunStatus: 'ACTIVE', instructions: null,
      },
      path: [],
      remainingNodeKeys: ['design', 'dev', 'verify_pr', 'review', 'end'],
    }
    renderScreen(card(), { handlers: handlers(view) })
    const row = (await screen.findByText('분류')).closest('li')
    expect(row).not.toBeNull()
    expect(row).toHaveTextContent(/시작 5분째/)
    expect(row).not.toHaveTextContent('팀장AI')
  })

  // 리뷰 ④ 둘째 갈래 — 시작자를 아직 못 읽을 때(실행 상세 조회 실패) 첫 줄 메타는 「시작 HH:MM」뿐이다 —
  // 시간만으로도 첫 줄임이 읽히고, 담당 이름은 시작 표식 자리에 함께 두지 않는다.
  test('card_startRow_withoutRunDetail_startClockOnly', async () => {
    renderScreen(card(), {
      handlers: [
        ...queryHandlers(runningView),
        http.post(`${API}/issues/7/workflow/assign-preview`, () => HttpResponse.json({ start: null, blocked: null, active: false, startRoles: ['developer'] })),
        http.get(`${API}/workflow-runs/5`, () => HttpResponse.json({ message: 'x' }, { status: 500 })),
      ],
    })
    const row = (await screen.findByText('분류')).closest('li')
    expect(row).not.toBeNull()
    const meta = () => row!.querySelector('div.text-xs')
    await waitFor(() => expect(meta()?.textContent ?? '').toMatch(/^시작 \d{2}:\d{2}$/))
    expect(meta()?.textContent ?? '').not.toContain('시작자')
  })

  // 서버 실제 계약 — path 첫 방문은 시작 노드다(WorkflowRunApiTest: path[0] = 'start').
  // 시작 노드가 첫 줄이 되어 시작자·시각을 지니고, 지금 단계는 그 뒤 줄이라 시작 표식(「시작 n분째」)은 붙지 않는다.
  test('card_productionPath_startVisitFirst_startMetaOnRow0', async () => {
    const view = {
      ...runningView,
      path: [
        { key: 'start', name: '시작', outcome: 'go', actor: null, enteredAt: ago(300), leftAt: ago(300) },
        ...runningView.path,
      ],
    }
    renderScreen(card(), { handlers: handlers(view) })
    const startRow = (await screen.findByText('시작')).closest('li')
    expect(startRow).not.toBeNull()
    await waitFor(() => expect(startRow).toHaveTextContent('시작자'))
    expect(startRow).toHaveTextContent(/\d{2}:\d{2}/)
    // 지금 단계(구현 질문 답변)는 첫 줄이 아니므로 시작 표식 없이 담당 · 머문 시간이다.
    const current = screen.getByText('구현 질문 답변').closest('li')
    expect(current).toHaveTextContent(/40분째/)
    expect(current).not.toHaveTextContent(/시작 40분째/)
  })

  // WP-2912 — 단추 보임 조건 여섯 가지와 옛 안내·링크 제거.
  const startButton = () => screen.queryByRole('button', { name: '워크플로우 시작' })

  test('startButton_noRun_showsAndOpensDialog_noLegacyNoteOrLink', async () => {
    const { user: userEvent } = renderScreen(card({ isManager: true }), { handlers: [...handlers(noRun), http.get(`${API}/issues/7/workflow/start-options`, () => HttpResponse.json({ workflowId: 3, manager: true, nodes: [], defaultNode: null, defaultAssigneeIds: [] }))] })
    const btn = await screen.findByTestId('issue-workflow-start-button')
    expect(btn).toHaveTextContent('워크플로우 시작')
    // 옛 안내·링크는 없다(관리자여도).
    expect(screen.queryByText('아직 워크플로우가 없어요.')).not.toBeInTheDocument()
    expect(screen.queryByTestId('workflow-start-condition')).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: '워크플로우 열기' })).not.toBeInTheDocument()
    await userEvent.click(btn)
    expect(await screen.findByRole('dialog')).toBeInTheDocument()
  })

  test('startButton_endedRun_shows', async () => {
    renderScreen(card(), { handlers: handlers(completedView) })
    expect(await screen.findByRole('button', { name: '워크플로우 시작' })).toBeInTheDocument()
  })

  test('startButton_runningRun_hidden', async () => {
    renderScreen(card(), { handlers: handlers(runningView) })
    await screen.findByText('구현 질문 답변')
    expect(startButton()).not.toBeInTheDocument()
  })

  test('startButton_suspendedRun_hidden', async () => {
    renderScreen(card(), { handlers: handlers({ ...runningView, status: 'SUSPENDED' }) })
    await screen.findByText('구현 질문 답변')
    expect(startButton()).not.toBeInTheDocument()
  })

  test('startButton_withoutEditPermission_hidden', async () => {
    renderScreen(cardLoaded({ canEdit: false }), { handlers: handlers(noRun) })
    await screen.findByTestId('issue-workflow-card')
    await screen.findByText('조회 반영됨')
    expect(startButton()).not.toBeInTheDocument()
  })

  test('startButton_noManualStartWorkflow_hidden', async () => {
    renderScreen(cardLoaded(), { handlers: handlers(noRun, [{ ...enabledList[0], manualStart: false }]) })
    await screen.findByTestId('issue-workflow-card')
    await screen.findByText('조회 반영됨')
    expect(startButton()).not.toBeInTheDocument()
  })

  // 409(이미 진행 중) 뒤 — 창이 실행 조회를 다시 읽으면 카드가 진행 중 모습이 되고 단추가 사라진다.
  test('startButton_conflict409_cardBecomesRunningAndButtonGone', async () => {
    let view: object = noRun
    const { user: userEvent } = renderScreen(card(), {
      handlers: [
        http.get(`${API}/issues/7/workflow`, () => HttpResponse.json(view)),
        http.get(`${API}/projects/9/workflows`, () => HttpResponse.json(enabledList)),
        http.get(`${API}/workflows/3/versions/2`, () => HttpResponse.json(version)),
        http.get(`${API}/projects/WP/members`, () => HttpResponse.json([])),
        runHandler,
        http.get(`${API}/issues/7/workflow/start-options`, () => HttpResponse.json({
          workflowId: 3, manager: true,
          nodes: [{ key: 'triage', name: '분류', type: 'task', roleKey: null, managerOnly: false, candidates: [user(4, '팀원', 'HUMAN')] }],
          defaultNode: 'triage', defaultAssigneeIds: [],
        })),
        http.post(`${API}/issues/7/workflow/start`, () => {
          view = runningView
          return HttpResponse.json({ message: '이미 진행 중이에요', errors: { code: 'WORKFLOW_ALREADY_ACTIVE' } }, { status: 409 })
        }),
      ],
    })
    await userEvent.click(await screen.findByRole('button', { name: '워크플로우 시작' }))
    const dialog = await screen.findByRole('dialog')
    const submit = await within(dialog).findByRole('button', { name: '시작' })
    await waitFor(() => expect(submit).toBeEnabled())
    await userEvent.click(submit)
    expect(await screen.findByText('사람 차례')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(startButton()).not.toBeInTheDocument()
  })

  test('disabledProject_noCardNoStartOption', async () => {
    let called = 0
    const hs: RequestHandler[] = [
      ...recurrenceHandlers,
      http.get(`${API}/issues/7/workflow`, () => { called++; return HttpResponse.json(noRun) }),
      http.get(`${API}/projects/9/workflows`, () => { called++; return HttpResponse.json([]) }),
    ]
    // 같은 QueryClient 의 두 조회가 성공 상태로 반영됐는지 보는 탐침 — 응답이 상태에 닿은 뒤에야 부재를 단언해 거짓 통과를 막는다.
    function Probe() {
      const view = useIssueWorkflow(7)
      const list = useProjectWorkflows(9)
      return view.isSuccess && list.isSuccess ? <p>조회 반영됨</p> : null
    }
    renderScreen(
      <>
        <AiGroup canEdit />
        <Probe />
      </>,
      { handlers: hs },
    )
    // 두 조회가 모두 화면 상태에 반영된 뒤에도 작업 단계 절·카드·시작 단추가 없다.
    expect(await screen.findByText('조회 반영됨')).toBeInTheDocument()
    expect(called).toBe(2)
    expect(screen.queryByTestId('ai-group-workflow')).not.toBeInTheDocument()
    expect(screen.queryByTestId('issue-workflow-card')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '워크플로우 시작' })).not.toBeInTheDocument()
  })

  test('enabledProject_sectionShowsTitle', async () => {
    renderScreen(
      <AiGroup canEdit />,
      { handlers: handlers(noRun) },
    )
    expect(await screen.findByTestId('ai-group-workflow')).toHaveTextContent('작업 단계')
    expect(await screen.findByTestId('issue-workflow-card')).toBeInTheDocument()
  })

  // WP-2912 — 실행이 없고 단추도 못 그릴 때는 머리글만 남는 빈 묶음을 그리지 않는다. 끝난 실행은 편집 권한이 없어도 묶음을 보인다.
  const group = (p: { canEdit?: boolean; closed?: boolean } = {}) => (
    <AiGroup canEdit={p.canEdit ?? true} closed={p.closed} />
  )

  test.each<[string, GroupProps, object[]]>([
    ['수동 시작 정의 없음', { canEdit: true }, [{ ...enabledList[0], manualStart: false }]],
    ['편집 권한 없음', { canEdit: false }, enabledList],
    ['닫힌 이슈', { canEdit: true, closed: true }, enabledList],
  ])('group_noRun_%s_hidesSection', async (_n, p, list) => {
    renderScreen(<><AiGroup canEdit={p.canEdit} closed={p.closed} /><QueriesLoaded issueId={7} projectId={9} /></>, { handlers: handlers(noRun, list) })
    expect(await screen.findByText('조회 반영됨')).toBeInTheDocument()
    expect(screen.queryByTestId('ai-group-workflow')).not.toBeInTheDocument()
    expect(screen.queryByTestId('issue-workflow-card')).not.toBeInTheDocument()
  })

  // WP-2912 리뷰 후속 — 창이 열린 동안 시작 조건(편집 권한)이 바뀌어도 작업 단계 절·창이 내려가지 않고, 단추 대신 빈 상태 문구가 보인다.
  test('group_startDialogOpen_canStartTurnsFalse_keepsDialogAndShowsEmptyText', async () => {
    function Host() {
      const [canEdit, setCanEdit] = useState(true)
      return (
        <>
          <button type="button" onClick={() => setCanEdit(false)}>권한 잃기</button>
          <AiGroup canEdit={canEdit} />
        </>
      )
    }
    const { user: u } = renderScreen(<Host />, {
      handlers: [
        ...handlers(noRun),
        http.get(`${API}/issues/7/workflow/start-options`, () =>
          HttpResponse.json({ workflowId: 3, manager: true, nodes: [], defaultNode: null, defaultAssigneeIds: [] })),
      ],
    })
    await u.click(await screen.findByRole('button', { name: '워크플로우 시작' }))
    expect(await screen.findByRole('dialog')).toBeInTheDocument()
    // 모달이 바깥 포인터를 막으므로 사용자 클릭 대신 이벤트로 권한 변화를 낸다(시험용 토글 단추).
    fireEvent.click(screen.getByText('권한 잃기'))
    await waitFor(() => expect(screen.queryByTestId('issue-workflow-start-button')).not.toBeInTheDocument())
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(screen.getByText('실행 중인 워크플로우가 없습니다.')).toBeInTheDocument()
  })

  test('group_endedRun_withoutEditPermission_showsSectionWithoutButton', async () => {
    renderScreen(group({ canEdit: false }), { handlers: handlers(completedView) })
    expect(await screen.findByTestId('ai-group-workflow')).toBeInTheDocument()
    expect(await screen.findByTestId('issue-workflow-card')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '워크플로우 시작' })).not.toBeInTheDocument()
  })

  test('workflowCard_endedRun_showsStartButtonWithoutLegacyNote', async () => {
    renderScreen(card(), {
      handlers: handlers({ ...runningView, status: 'COMPLETED', currentNode: null, outcomes: [], remainingNodeKeys: [] }),
    })
    expect(await screen.findByText('완료')).toBeInTheDocument()
    expect(await screen.findByText('분류')).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: '워크플로우 시작' })).toBeInTheDocument()
    expect(screen.queryByText(/이 담당으로는 시작하지 않아요/)).not.toBeInTheDocument()
  })

  test('remaining_fallsBackToKeys', async () => {
    renderScreen(card(), {
      handlers: handlers(runningView, enabledList, http.get(`${API}/workflows/3/versions/2`, () => HttpResponse.json({}, { status: 404 }))),
    })
    // 정의를 못 읽으면 남은 단계 이름 대신 키 그대로 한 줄씩 보인다.
    expect(await screen.findByText('verify_pr')).toBeInTheDocument()
    expect(screen.getByText('review')).toBeInTheDocument()
    expect(screen.getByText('end')).toBeInTheDocument()
  })

  // 개발 → 질문 → 답변 → 개발으로 돌아온 실행: 「개발」 행은 하나뿐이고 그 행에 다시 온 표식과 답변 수가 보인다.
  test('card_devRowOnlyOnce_withRepeatAndAnsweredCount', async () => {
    renderScreen(card(), { handlers: handlers(answeredView) })
    const devRows = await screen.findAllByText('개발')
    expect(devRows).toHaveLength(1)
    const row = devRows[0].closest('li')
    expect(row).not.toBeNull()
    expect(row).toHaveTextContent('2번째')
    expect(row).toHaveTextContent('질문 1건 · 답변함')
  })

  // 질문 대기 실행: 개발 행의 점은 warning 색이고 메타에 「질문 대기」, 그 아래 질문 첫 줄과 이슈 챗 링크가 보인다.
  test('card_questionWaiting_warningRowAndChatBox', async () => {
    renderScreen(card(), { handlers: handlers(questionWaitingView) })
    const meta = await screen.findByText(/질문 대기/)
    expect(meta).toHaveClass('text-warning-text')
    const row = meta.closest('li')
    expect(row).not.toBeNull()
    expect(row!.querySelector('.bg-warning')).toBeInTheDocument()
    expect(row).toHaveTextContent('최대 크기는 얼마로 할까요?')
    expect(within(row!).getByRole('link', { name: '챗에서 답하기' })).toHaveAttribute('href', '/projects/WP/issues/7?chat=1')
  })

  // 질문 대기가 아니어도(질문 노드 결과에 answered 가 아닌 것이 섞임) — 칩은 그대로 사람 차례이고,
  // 질문 노드는 원래 단계로 접혀 「개발」 행이 지금 단계로 남아야 한다. 「질문 대기」 메타·챗 상자·질문 노드 행은 나오지 않는다.
  test('card_askWaitingFalse_devRowStillCurrent_noAskMeta', async () => {
    const view = {
      ...questionWaitingView,
      outcomes: [
        ...questionWaitingView.outcomes,
        { key: 'skip', toNode: 'dev', requiredOutputs: [], requireComment: false, assignTo: null, candidateAssignees: [], assigneeRequired: null },
      ],
    }
    renderScreen(card(), { handlers: handlers(view) })
    expect(await screen.findByText('사람 차례')).toBeInTheDocument()
    const dev = (await screen.findByText('개발')).closest('li')
    expect(dev).not.toBeNull()
    // 지금 단계 표식 — 지난 줄의 ✓ 대신 warning 색 점과 머문 시간(「째」)이 그 행에 남는다.
    expect(dev!.querySelector('.text-success')).toBeNull()
    expect(dev!.querySelector('.bg-warning')).toBeInTheDocument()
    expect(dev).toHaveTextContent(/째/)
    expect(screen.queryByText('질문 대기')).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: '챗에서 답하기' })).not.toBeInTheDocument()
    expect(screen.queryByText('개발 질문 답변')).not.toBeInTheDocument()
  })

  // 완료 실행: 본 흐름 전 행이 ✓(success)와 시간 메타를 갖고, 끝 행 메타에 도착 시각(HH:MM)이 있다.
  test('card_completed_allChecksWithTimes', async () => {
    renderScreen(card(), { handlers: handlers(completedView) })
    for (const name of ['분류', '이해·설계', '개발', '검증·PR', 'PR 리뷰', '끝']) {
      const row = (await screen.findByText(name)).closest('li')
      expect(row).not.toBeNull()
      expect(row!.querySelector('.text-success')).toBeInTheDocument()
      const meta = row!.querySelector('div.text-xs')
      expect(meta?.textContent ?? '').toMatch(/\d{2}:\d{2}|\d+분|\d+시간/)
    }
    const endRow = (await screen.findByText('끝')).closest('li')
    expect(endRow).toHaveTextContent(/도착 \d{2}:\d{2}/)
  })

  // 머리 줄 — 정의 이름·상태 칩·상세 링크(↗ 와 버전 표기 없음).
  test('card_header_detailLink_noArrow_noVersion', async () => {
    renderScreen(card(), { handlers: handlers(runningView) })
    expect(await screen.findByText('AI 개발 흐름')).toBeInTheDocument()
    expect(screen.getByText('사람 차례')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '자세히 ›' })).toHaveAttribute('href', '/projects/WP/workflow?view=runs&workflow=3&run=5')
    expect(screen.queryByText(/실행 보기/)).not.toBeInTheDocument()
    expect(screen.queryByText(/↗/)).not.toBeInTheDocument()
    expect(screen.queryByText(/v\d+/)).not.toBeInTheDocument()
  })
})

// 「조치」 단추와 조치 창(WP-1989·1991) — 멈춘(조치 필요) 실행을 다시 시도·오류 경로·취소·옮기기로 푼다. 창은 실행 상세와 같은 RecoverDialog.
describe('AI 작업 단계 카드 — 조치 창', () => {
  const suspended = {
    ...runningView,
    status: 'SUSPENDED',
    revision: 4,
    currentNode: { ...runningView.currentNode, nodeRunStatus: 'BLOCKED' },
  }
  // WP-2246: 조치 필요 칩 아래 지금 단계 줄에 멈춘 까닭을 오류 색으로 보인다. 반응 없음은 말머리가 붙고 BLOCKED 는 그대로.
  test('suspendReason_unresponsive_showsPrefixedReasonLine', async () => {
    const view = { ...suspended, currentNode: { ...suspended.currentNode, suspendReason: { rule: 'UNRESPONSIVE', message: '30분 동안 작업을 시작하지 않았습니다' } } }
    renderScreen(card(), { handlers: handlers(view) })
    expect(await screen.findByText('조치 필요')).toBeInTheDocument()
    const line = await screen.findByTestId('workflow-suspend-reason')
    expect(line).toHaveTextContent('담당 AI 반응 없음 — 30분 동안 작업을 시작하지 않았습니다')
    expect(line).toHaveClass('text-destructive')
    expect(screen.getByText('구현 질문 답변').closest('li')).toContainElement(line)
  })

  test('suspendReason_blocked_showsMessageOnly', async () => {
    const view = { ...suspended, currentNode: { ...suspended.currentNode, suspendReason: { rule: 'BLOCKED', message: '막혔습니다' } } }
    renderScreen(card(), { handlers: handlers(view) })
    expect(await screen.findByTestId('workflow-suspend-reason')).toHaveTextContent(/^막혔습니다$/)
  })

  test('suspendReason_messageNull_noLine', async () => {
    const view = { ...suspended, currentNode: { ...suspended.currentNode, suspendReason: { rule: 'FAILED', message: null } } }
    renderScreen(card(), { handlers: handlers(view) })
    await screen.findByText('조치 필요')
    expect(screen.queryByTestId('workflow-suspend-reason')).not.toBeInTheDocument()
  })

  test('waitingQuestion_noReasonLine', async () => {
    renderScreen(card(), { handlers: handlers(questionWaitingView) })
    expect(await screen.findByText('질문 대기', { exact: false })).toBeInTheDocument()
    expect(screen.queryByTestId('workflow-suspend-reason')).not.toBeInTheDocument()
  })

  const running = { ...runningView, status: 'RUNNING', revision: 4, currentNode: { ...runningView.currentNode, nodeRunStatus: 'ACTIVE' } }
  const mkNode = (n: { key: string; name: string; type?: string }, extra: object = {}) => ({
    type: 'task', use: [], requires: [], outputs: [], outcomes: [], conditions: [], ...n, ...extra,
  })
  /** 지금 노드 ask(오류 경로 → triage 가 있거나 없는) + 시작·분류·검증 노드를 가진 모델. */
  const modelWith = (withOnError: boolean) => ({
    ...version,
    model: {
      ...version.model,
      nodes: [
        mkNode({ key: 'start', name: '시작', type: 'start' }),
        mkNode({ key: 'triage', name: '분류' }),
        mkNode({ key: 'ask', name: '구현 질문 답변' }, withOnError ? { onError: { to: 'triage' } } : {}),
        mkNode({ key: 'verify_pr', name: '검증·PR' }),
      ],
    },
  })

  /** 조치 요청 본문을 모으는 핸들러까지 붙여 띄운다. */
  function setup(view: object, props: { isManager?: boolean; canEdit?: boolean; closed?: boolean; withOnError?: boolean } = {}) {
    const recovers: Record<string, unknown>[] = []
    const rendered = renderScreen(card(props), {
      handlers: [
        ...handlers(view, enabledList, http.get(`${API}/workflows/3/versions/2`, () => HttpResponse.json(modelWith(props.withOnError ?? true)))),
        http.post(`${API}/issues/7/workflow/recover`, async ({ request }) => {
          recovers.push((await request.json()) as Record<string, unknown>)
          return HttpResponse.json(view)
        }),
      ],
    })
    return { ...rendered, recovers }
  }

  /** 조치 단추는 모델을 읽은 뒤 켜진다. */
  const openDialog = async (user: ReturnType<typeof setup>['user']) => {
    const btn = await screen.findByRole('button', { name: '조치' })
    await waitFor(() => expect(btn).toBeEnabled())
    await user.click(btn)
  }

  // 버전 모델을 못 읽어도(404) 조치는 꺼지지 않는다 — 다시 시도·실행 취소는 보낼 수 있고, 오류 경로·옮기기는 내놓지 않는다.
  test('versionModelFails_retryStillSent_noOnErrorNoMove', async () => {
    const recovers: Record<string, unknown>[] = []
    const { user } = renderScreen(card({ isManager: true }), {
      handlers: [
        ...handlers(suspended, enabledList, http.get(`${API}/workflows/3/versions/2`, () => HttpResponse.json({ code: 'NOT_FOUND', message: 'x' }, { status: 404 }))),
        http.post(`${API}/issues/7/workflow/recover`, async ({ request }) => {
          recovers.push((await request.json()) as Record<string, unknown>)
          return HttpResponse.json(suspended)
        }),
      ],
    })
    const btn = await screen.findByRole('button', { name: '조치' })
    await waitFor(() => expect(btn).toBeEnabled())
    await user.click(btn)
    expect(screen.getByRole('radio', { name: '다시 시도' })).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: '실행 취소' })).toBeInTheDocument()
    expect(screen.queryByRole('radio', { name: /오류 경로로 보내기/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('radio', { name: '다른 노드로 옮기기' })).not.toBeInTheDocument()
    expect(screen.getByText('단계 목록을 불러오지 못했습니다')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '확인' }))
    await waitFor(() => expect(recovers).toEqual([{ action: 'RETRY', expectedRevision: 4 }]))
  })

  // WP-2439 리뷰: 보내지 않고 연 창은 이슈가 닫히면 닫히고, 이슈가 다시 열려도 저절로 열리지 않는다(부모가 openRevision 을 지운다).
  test('card_issueClosed_unsentDialog_doesNotReopen', async () => {
    const control: { setClosed: (c: boolean) => void } = { setClosed: () => {} }
    function Harness() {
      const [closed, setClosed] = useState(false)
      useEffect(() => { control.setClosed = setClosed }, [])
      return card({ closed })
    }
    const { user } = renderScreen(<Harness />, {
      handlers: handlers(suspended, enabledList, http.get(`${API}/workflows/3/versions/2`, () => HttpResponse.json(modelWith(true)))),
    })
    await openDialog(user)
    expect(await screen.findByRole('dialog')).toBeVisible()
    act(() => control.setClosed(true))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(screen.queryByRole('button', { name: '조치' })).not.toBeInTheDocument()
    act(() => control.setClosed(false))
    expect(await screen.findByRole('button', { name: '조치' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  test('closedIssue_hidesRecoverMenu', async () => {
    setup(suspended, { closed: true })
    await screen.findByText('조치 필요')
    expect(screen.queryByRole('button', { name: '조치' })).not.toBeInTheDocument()
  })

  test('suspended_nonManager_noMoveTo_retryWithComment', async () => {
    const { user, recovers } = setup(suspended)
    await openDialog(user)
    expect(screen.getByRole('radio', { name: '다시 시도' })).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: /오류 경로로 보내기/ })).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: '실행 취소' })).toBeInTheDocument()
    // 관리자가 아니면 옮기기는 없다.
    expect(screen.queryByRole('radio', { name: '다른 노드로 옮기기' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('radio', { name: '다시 시도' }))
    await user.type(screen.getByRole('textbox', { name: '남길 말(선택)' }), '다시 해 봅시다')
    await user.click(screen.getByRole('button', { name: '확인' }))
    await waitFor(() => expect(recovers).toEqual([{ action: 'RETRY', expectedRevision: 4, comment: '다시 해 봅시다' }]))
  })

  test('onError_onlyWhenCurrentNodeHasOnError', async () => {
    const { user } = setup(suspended, { withOnError: false })
    await openDialog(user)
    expect(screen.getByRole('radio', { name: '다시 시도' })).toBeInTheDocument()
    expect(screen.queryByRole('radio', { name: /오류 경로로 보내기/ })).not.toBeInTheDocument()
  })

  test('onError_sendsActionWithoutComment', async () => {
    const { user, recovers } = setup(suspended)
    await openDialog(user)
    // 대상 노드 이름을 함께 보인다.
    await user.click(screen.getByRole('radio', { name: '오류 경로로 보내기 → 분류' }))
    await user.click(screen.getByRole('button', { name: '확인' }))
    await waitFor(() => expect(recovers).toEqual([{ action: 'ON_ERROR', expectedRevision: 4 }]))
  })

  // 서버는 멈춘 실행에만 조치를 받는다(WORKFLOW_NOT_SUSPENDED) — 실행 중이면 조치 단추가 없다.
  test('running_hasNoRecoverButton', async () => {
    setup(running, { isManager: true })
    await screen.findByText('구현 질문 답변')
    expect(screen.queryByRole('button', { name: '조치' })).not.toBeInTheDocument()
  })

  // WP-2437: 조치 요청 중 다시 읽기가 RUNNING 이 되어도 창이 남고, 요청이 실패하면 창 안에 오류가 보인다. 닫으면 단추도 없다.
  test('recover_runBecameRunningDuringRequest_keepsDialogShowsError', async () => {
    let view: object = suspended
    let release = () => {}
    const hold = new Promise<void>((r) => { release = r })
    const rendered = renderScreen(card(), {
      handlers: [
        http.get(`${API}/issues/7/workflow`, () => HttpResponse.json(view)),
        ...handlers(view, enabledList, http.get(`${API}/workflows/3/versions/2`, () => HttpResponse.json(modelWith(true)))).slice(1),
        http.post(`${API}/issues/7/workflow/recover`, async () => {
          await hold
          return HttpResponse.json({ code: 'INTERNAL', message: '조치에 실패했습니다' }, { status: 500 })
        }),
      ],
    })
    const { user, queryClient } = rendered
    await openDialog(user)
    await user.click(screen.getByRole('button', { name: '확인' }))
    // 요청이 도는 동안 다른 사람의 조치로 RUNNING — 다시 읽힌 것을 확인한다.
    view = running
    await queryClient.invalidateQueries()
    await waitFor(() => expect(screen.queryByText('조치 필요')).not.toBeInTheDocument())
    expect(screen.getByRole('dialog')).toBeVisible()
    release()
    expect(await screen.findByRole('alert')).toHaveTextContent('조치에 실패했습니다')
    expect(screen.getByRole('dialog')).toBeVisible()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(screen.queryByRole('button', { name: '조치' })).not.toBeInTheDocument()
  })

  // WP-2437 리뷰: 붙잡은 창은 요청 중 실행이 다른 노드로 움직여도 고를 때의 노드 내용(오류 경로)을 그대로 보인다.
  test('recover_heldDialog_keepsContentWhenRunMovesToAnotherNode', async () => {
    let view: object = suspended
    let release = () => {}
    const hold = new Promise<void>((r) => { release = r })
    const rendered = renderScreen(card(), {
      handlers: [
        http.get(`${API}/issues/7/workflow`, () => HttpResponse.json(view)),
        ...handlers(view, enabledList, http.get(`${API}/workflows/3/versions/2`, () => HttpResponse.json(modelWith(true)))).slice(1),
        http.post(`${API}/issues/7/workflow/recover`, async () => {
          await hold
          return HttpResponse.json({ code: 'INTERNAL', message: '조치에 실패했습니다' }, { status: 500 })
        }),
      ],
    })
    const { user, queryClient } = rendered
    await openDialog(user)
    expect(screen.getByText(/오류 경로로 보내기/)).toBeVisible()
    await user.click(screen.getByRole('button', { name: '확인' }))
    // 다른 사람의 조치로 오류 경로가 없는 분류 노드에서 진행 중이 됐다.
    view = { ...running, currentNode: { ...running.currentNode, key: 'triage', name: '분류' } }
    await queryClient.invalidateQueries()
    await waitFor(() => expect(screen.queryByText('조치 필요')).not.toBeInTheDocument())
    expect(screen.getByText(/오류 경로로 보내기/)).toBeVisible()
    release()
    expect(await screen.findByRole('alert')).toHaveTextContent('조치에 실패했습니다')
    expect(screen.getByText(/오류 경로로 보내기/)).toBeVisible()
  })

  // WP-2437: 보내지 않고 열어 둔 창은 멈춤이 풀리면 닫힌다.
  test('recover_unsentDialog_closesWhenRunNoLongerSuspended', async () => {
    let view: object = suspended
    const rendered = renderScreen(card(), {
      handlers: [
        http.get(`${API}/issues/7/workflow`, () => HttpResponse.json(view)),
        ...handlers(view, enabledList, http.get(`${API}/workflows/3/versions/2`, () => HttpResponse.json(modelWith(true)))).slice(1),
      ],
    })
    const { user, queryClient } = rendered
    await openDialog(user)
    expect(screen.getByRole('dialog')).toBeVisible()
    view = running
    await queryClient.invalidateQueries()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  // WP-2439: 보낸 창이 즉시 실패한 뒤 실행이 움직이면(RUNNING 으로 풀림 또는 revision 만 변경) 낡은 revision 으로 다시 보내지 못하게 확인을 막고 안내한다.
  describe('보낸 창 — 실패 뒤 실행이 움직임(WP-2439)', () => {
    /** 즉시 500 으로 실패하는 recover 와 바꿀 수 있는 view 를 가진 카드를 띄워, 실패 alert 까지 확인한 상태로 돌려준다. */
    async function sentAndFailed(asGroup = false) {
      let view: object = suspended
      let list: object = enabledList
      const ui = asGroup
        ? <AiGroup canEdit />
        : card()
      const rendered = renderScreen(ui, {
        handlers: [
          http.get(`${API}/issues/7/workflow`, () => HttpResponse.json(view)),
          http.get(`${API}/projects/9/workflows`, () => HttpResponse.json(list)),
          ...handlers(view, enabledList, http.get(`${API}/workflows/3/versions/2`, () => HttpResponse.json(modelWith(true)))).slice(2),
          http.post(`${API}/issues/7/workflow/recover`, () => HttpResponse.json({ code: 'INTERNAL', message: '조치에 실패했습니다' }, { status: 500 })),
        ],
      })
      const { user } = rendered
      await openDialog(user)
      await user.click(screen.getByRole('radio', { name: '다시 시도' }))
      await user.click(screen.getByRole('button', { name: '확인' }))
      expect(await screen.findByRole('alert')).toHaveTextContent('조치에 실패했습니다')
      return { ...rendered, setView: (v: object) => { view = v }, setList: (l: object) => { list = l } }
    }
    const expectBlocked = () => {
      expect(screen.getByTestId('recover-moved-away')).toHaveTextContent('실행이 다른 곳에서 진행됐습니다')
      expect(screen.getByRole('button', { name: '확인' })).toBeDisabled()
      expect(screen.getByRole('dialog')).toBeVisible()
    }

    test('card_sentDialog_runMovedAfterFailure_blocksConfirmWithGuide', async () => {
      const { queryClient, setView } = await sentAndFailed()
      setView({ ...suspended, status: 'RUNNING', revision: 5 })
      await queryClient.invalidateQueries()
      await waitFor(() => expect(screen.getByTestId('recover-moved-away')).toBeInTheDocument())
      expectBlocked()
    })

    // WP-2439 리뷰 후속: 보낸 창이 실패해 남은 채 실행 자체가 없어져도(runId null) 카드가 창·오류를 내리지 않고, 확인은 막는다.
    test('card_sentDialog_runDisappearedAfterFailure_keepsDialogAndError', async () => {
      const { queryClient, setView } = await sentAndFailed()
      setView(noRun)
      await queryClient.invalidateQueries()
      await waitFor(() => expect(screen.queryByText('조치 필요')).not.toBeInTheDocument())
      expect(screen.getByRole('alert')).toHaveTextContent('조치에 실패했습니다')
      expectBlocked()
    })

    // WP-2439 리뷰 후속: 실행이 없어지고 켜진 워크플로우도 없어져(절이 숨을 조건) 보낸 창이 있는 동안은 절이 카드·창을 내리지 않는다.
    test('group_sentDialog_runGoneAndWorkflowDisabled_keepsDialogAndError', async () => {
      const { queryClient, setView, setList } = await sentAndFailed(true)
      setView(noRun)
      setList([])
      await queryClient.invalidateQueries()
      await waitFor(() => expect(screen.queryByText('조치 필요')).not.toBeInTheDocument())
      expect(screen.getByRole('alert')).toHaveTextContent('조치에 실패했습니다')
      expectBlocked()
    })

    // WP-2442: 보내지 않은 창이 열린 채 작업 단계 절이 숨었다가(실행 없음·켜진 워크플로우 없음) 멈춘 실행으로 다시 보여도 창이 옛 revision 으로 저절로 뜨지 않는다.
    test('group_unsentDialog_hiddenThenShownAgain_doesNotReopen', async () => {
      let view: object = suspended
      let list: object = enabledList
      const { user, queryClient } = renderScreen(
        <AiGroup canEdit />,
        {
          handlers: [
            http.get(`${API}/issues/7/workflow`, () => HttpResponse.json(view)),
            http.get(`${API}/projects/9/workflows`, () => HttpResponse.json(list)),
            ...handlers(view, enabledList, http.get(`${API}/workflows/3/versions/2`, () => HttpResponse.json(modelWith(true)))).slice(2),
          ],
        },
      )
      await openDialog(user)
      expect(screen.getByRole('dialog')).toBeVisible()
      // 절이 숨을 조건 — 절째 내려간다.
      view = noRun
      list = []
      await queryClient.invalidateQueries()
      await waitFor(() => expect(screen.queryByTestId('ai-group-workflow')).not.toBeInTheDocument())
      // 같은 실행이 멈춘 채 다시 보이면 카드는 돌아오되 창은 닫혀 있어야 한다.
      view = suspended
      list = enabledList
      await queryClient.invalidateQueries()
      expect(await screen.findByTestId('issue-workflow-card')).toBeInTheDocument()
      expect(await screen.findByRole('button', { name: '조치' })).toBeInTheDocument()
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })

    test('card_sentDialog_revisionChangedStillSuspended_blocksConfirm', async () => {
      const { queryClient, setView } = await sentAndFailed()
      setView({ ...suspended, revision: 5 })
      await queryClient.invalidateQueries()
      await waitFor(() => expect(screen.getByTestId('recover-moved-away')).toBeInTheDocument())
      expectBlocked()
    })
  })

  // WP-2439: 보낸 창이 모델 없이 굳었어도(버전 응답이 늦음), 같은 실행·같은 버전의 모델이 오면 선택지를 채운다. 다른 실행의 모델로는 채우지 않는다.
  describe('보낸 창 — 늦게 온 모델(WP-2439)', () => {
    /** 버전 2 응답을 gate 로 붙잡은 채 조치 → 다시 시도 → 확인(recover 즉시 500) 까지 진행한다. 버전 3 요청 여부도 돌려준다. */
    async function sentWithoutModel() {
      const g = gate()
      let view: object = suspended
      const v3 = { called: false }
      const rendered = renderScreen(card({ isManager: true }), {
        handlers: [
          http.get(`${API}/issues/7/workflow`, () => HttpResponse.json(view)),
          ...handlers(view, enabledList, http.get(`${API}/workflows/3/versions/2`, async () => {
            await g.promise
            return HttpResponse.json(modelWith(true))
          })).slice(1),
          http.get(`${API}/workflow-runs/6`, () => HttpResponse.json({ run: { runId: 6, startedBy: user(1, '시작자', 'HUMAN'), startedAt: ago(30), status: 'SUSPENDED' }, nodeRuns: [], events: [], model: fullModel })),
          http.get(`${API}/workflows/3/versions/3`, () => {
            v3.called = true
            return HttpResponse.json({ ...modelWith(true), versionNo: 3 })
          }),
          http.post(`${API}/issues/7/workflow/recover`, () => HttpResponse.json({ code: 'INTERNAL', message: '조치에 실패했습니다' }, { status: 500 })),
        ],
      })
      const u = rendered.user
      await openDialog(u)
      await u.click(screen.getByRole('radio', { name: '다시 시도' }))
      await u.click(screen.getByRole('button', { name: '확인' }))
      expect(await screen.findByRole('alert')).toHaveTextContent('조치에 실패했습니다')
      expect(screen.getByText('단계 목록을 불러오지 못했습니다')).toBeInTheDocument()
      return { ...rendered, g, v3, setView: (v: object) => { view = v } }
    }

    test('card_sentDialog_modelArrivesAfterFreeze_showsOnErrorAndMove', async () => {
      const { g } = await sentWithoutModel()
      g.release()
      expect(await screen.findByRole('radio', { name: '다른 노드로 옮기기' })).toBeInTheDocument()
      expect(screen.getByRole('radio', { name: /오류 경로로 보내기/ })).toBeInTheDocument()
      expect(screen.queryByText('단계 목록을 불러오지 못했습니다')).not.toBeInTheDocument()
    })

    test('card_sentDialog_otherRunModel_doesNotFill', async () => {
      const { g, v3, queryClient, setView } = await sentWithoutModel()
      // 다른 실행(runId 6·버전 3)으로 바뀌고 그 버전의 모델이 온다 — 굳힌 창은 채우지 않는다.
      setView({ ...suspended, runId: 6, versionNo: 3 })
      await queryClient.invalidateQueries()
      // 버전 3 응답이 캐시에 들어온 뒤(고정 대기 대신) 그 렌더를 흘려보내고 단언한다 — 느린 CI 에서도 「모델이 왔는데 채우지 않음」을 본다(WP-2439 리뷰 후속).
      await waitFor(() => expect(v3.called).toBe(true))
      await waitFor(() => expect(queryClient.getQueryData(workflowKeys.version(3, 3))).toBeDefined())
      // 새 실행이 화면에 반영된 것(머리 줄 링크가 run=6)을 본 뒤 단언한다 — 그 렌더에서 카드는 버전 3 모델을 RecoverActions 에 넘긴다.
      await waitFor(() => expect(screen.getByRole('link', { name: /자세히/, hidden: true })).toHaveAttribute('href', expect.stringContaining('run=6')))
      expect(screen.getByText('단계 목록을 불러오지 못했습니다')).toBeInTheDocument()
      expect(screen.queryByRole('radio', { name: '다른 노드로 옮기기' })).not.toBeInTheDocument()
      // 같은 revision·멈춤이어도 굳힌 때와 다른 실행이면 확인을 막는다(옛 실행의 선택지로 새 실행에 보내지 않게).
      expect(screen.getByTestId('recover-moved-away')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: '확인' })).toBeDisabled()
      g.release()
    })
  })

  test('nonStaleError_keepsDialogAndComment', async () => {
    const rendered = renderScreen(card(), {
      handlers: [
        ...handlers(suspended, enabledList, http.get(`${API}/workflows/3/versions/2`, () => HttpResponse.json(modelWith(true)))),
        http.post(`${API}/issues/7/workflow/recover`, () => HttpResponse.json({ code: 'WORKFLOW_NO_ON_ERROR', message: '오류 경로가 없어요' }, { status: 422 })),
      ],
    })
    const { user } = rendered
    await openDialog(user)
    await user.type(screen.getByRole('textbox', { name: '남길 말(선택)' }), '메모')
    await user.click(screen.getByRole('button', { name: '확인' }))
    // 실패해도 창과 남길 말이 남고 이유가 창 안에 보인다.
    expect(await screen.findByRole('alert')).toHaveTextContent('오류 경로가 없어요')
    expect(screen.getByRole('textbox', { name: '남길 말(선택)' })).toHaveValue('메모')
  })

  test('manager_moveToNode_excludesCurrentAndStart', async () => {
    const { user, recovers } = setup(suspended, { isManager: true })
    await openDialog(user)
    await user.click(screen.getByRole('radio', { name: '다른 노드로 옮기기' }))
    // 노드를 고르기 전에는 확인할 수 없다. 후보에서 지금 노드(ask)와 start 는 빠진다.
    expect(screen.getByRole('button', { name: '확인' })).toBeDisabled()
    const select = screen.getByRole('combobox', { name: '옮길 노드' })
    const names = Array.from(select.querySelectorAll('option')).map((o) => o.textContent)
    expect(names).toEqual(['노드 고르기', '분류', '검증·PR'])
    await user.selectOptions(select, '분류')
    await user.click(screen.getByRole('button', { name: '확인' }))
    await waitFor(() => expect(recovers).toEqual([{ action: 'MOVE_TO', toNode: 'triage', expectedRevision: 4 }]))
  })

  // 창을 연 뒤 쿼리가 새로 고쳐져 revision 이 바뀌어도 창을 열 때의 revision 으로 보낸다.
  test('revisionFrozenAtOpen_whileQueryRefreshes', async () => {
    let view: object = suspended
    const recovers: Record<string, unknown>[] = []
    let gets = 0
    const { user, queryClient } = renderScreen(card(), {
      handlers: [
        http.get(`${API}/issues/7/workflow`, () => { gets += 1; return HttpResponse.json(view) }),
        http.get(`${API}/projects/9/workflows`, () => HttpResponse.json(enabledList)),
        http.get(`${API}/workflows/3/versions/2`, () => HttpResponse.json(modelWith(true))),
        // 카드의 실행 상세 조회(시작자·시각) — 빠뜨리면 핸들러 없는 요청으로 테스트가 깨진다.
        runHandler,
        http.post(`${API}/issues/7/workflow/recover`, async ({ request }) => {
          recovers.push((await request.json()) as Record<string, unknown>)
          return HttpResponse.json(view)
        }),
      ],
    })
    await openDialog(user)
    // 서버 쪽 revision 이 5 로 올라가고 쿼리가 새로 읽힌다(창은 그대로).
    view = { ...suspended, revision: 5 }
    const before = gets
    await queryClient.invalidateQueries({ queryKey: ['issue-workflow'] })
    await waitFor(() => expect(gets).toBeGreaterThan(before))
    await user.click(screen.getByRole('radio', { name: '다시 시도' }))
    await user.click(screen.getByRole('button', { name: '확인' }))
    await waitFor(() => expect(recovers).toEqual([{ action: 'RETRY', expectedRevision: 4 }]))
  })

  // STALE 이면 창이 닫히고, 다시 열면 새로 읽은 revision 으로 보낸다.
  test('stale_closesDialog_reopenSendsNewRevision', async () => {
    let view: object = suspended
    let stale = true
    let gets = 0
    const recovers: Record<string, unknown>[] = []
    const { user } = renderScreen(card(), {
      handlers: [
        http.get(`${API}/issues/7/workflow`, () => { gets += 1; return HttpResponse.json(view) }),
        http.get(`${API}/projects/9/workflows`, () => HttpResponse.json(enabledList)),
        http.get(`${API}/workflows/3/versions/2`, () => HttpResponse.json(modelWith(true))),
        // 카드의 실행 상세 조회(시작자·시각) — 빠뜨리면 핸들러 없는 요청으로 테스트가 깨진다.
        runHandler,
        http.post(`${API}/issues/7/workflow/recover`, async ({ request }) => {
          recovers.push((await request.json()) as Record<string, unknown>)
          if (stale) {
            stale = false
            view = { ...suspended, revision: 5 }
            return HttpResponse.json({ errors: { code: 'WORKFLOW_STALE' }, message: 'stale' }, { status: 409 })
          }
          return HttpResponse.json(view)
        }),
      ],
    })
    await openDialog(user)
    await user.click(screen.getByRole('radio', { name: '다시 시도' }))
    await user.click(screen.getByRole('button', { name: '확인' }))
    expect(await screen.findByText('그사이 단계가 바뀌었어요. 새로 불러왔어요.')).toBeVisible()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    // 새 revision(5)을 다시 읽은 뒤 다시 연다.
    await waitFor(() => expect(gets).toBeGreaterThan(1))
    await openDialog(user)
    await user.click(screen.getByRole('radio', { name: '다시 시도' }))
    await user.click(screen.getByRole('button', { name: '확인' }))
    await waitFor(() => expect(recovers).toEqual([{ action: 'RETRY', expectedRevision: 4 }, { action: 'RETRY', expectedRevision: 5 }]))
  })

  test('waitingOrEnded_orNoEdit_hasNoMenu', async () => {
    renderScreen(card(), { handlers: handlers(runningView) })
    await screen.findByText('구현 질문 답변')
    expect(screen.queryByRole('button', { name: '조치' })).not.toBeInTheDocument()
  })

  test('suspended_withoutEditPermission_hasNoMenu', async () => {
    setup(suspended, { canEdit: false })
    await screen.findByText('구현 질문 답변')
    expect(screen.queryByRole('button', { name: '조치' })).not.toBeInTheDocument()
  })
})

// 「담당 바꾸기」 단추(WP-2242) — 관리자·진행 중 실행·열린 이슈의 지금 단계에만.
describe('AI 작업 단계 카드 — 담당 바꾸기 단추', () => {
  const withRole = (over: object = {}) => ({ ...runningView, currentNode: { ...runningView.currentNode, roleKey: 'dev' }, ...over })
  const open = (view: object, props: { isManager?: boolean; closed?: boolean } = {}) =>
    renderScreen(card(props), { path: '/projects/WP/issues/1', handlers: handlers(view) })

  test('manager_running_showsButton', async () => {
    open(withRole(), { isManager: true })
    expect(await screen.findByRole('button', { name: '담당 바꾸기' })).toBeInTheDocument()
  })

  test('nonManager_noButton', async () => {
    open(withRole())
    await screen.findByText('구현 질문 답변')
    expect(screen.queryByRole('button', { name: '담당 바꾸기' })).not.toBeInTheDocument()
  })

  test('closedIssue_noButton', async () => {
    open(withRole(), { isManager: true, closed: true })
    await screen.findByText('구현 질문 답변')
    expect(screen.queryByRole('button', { name: '담당 바꾸기' })).not.toBeInTheDocument()
  })

  test('endedRun_noButton', async () => {
    open(withRole({ status: 'COMPLETED' }), { isManager: true })
    await screen.findByText('구현 질문 답변')
    expect(screen.queryByRole('button', { name: '담당 바꾸기' })).not.toBeInTheDocument()
  })

  test('directAssignedNode_showsButton_WP2697', async () => {
    // 역할 없이 노드에 직접 지정한 노드 — view 엔 표시가 없어 실행 버전 모델의 assignDirect 로 단추를 보인다.
    const direct = { ...version, model: { ...fullModel, nodes: fullModel.nodes.map((n) => (n.key === 'ask' ? { ...n, assignDirect: true } : n)) } }
    renderScreen(card({ isManager: true }), { path: '/projects/WP/issues/1', handlers: handlers(runningView, enabledList, http.get(`${API}/workflows/3/versions/2`, () => HttpResponse.json(direct))) })
    expect(await screen.findByRole('button', { name: '담당 바꾸기' })).toBeInTheDocument()
  })

  // WP-2698: 서버가 싣는 reassignScope 가 있으면 그 값이 단추를 정한다(역할 없는 ANY 노드도 보인다).
  test('serverScopeANY_roleless_showsButton_WP2698', async () => {
    open({ ...runningView, currentNode: { ...runningView.currentNode, roleKey: null, reassignScope: 'ANY' } }, { isManager: true })
    expect(await screen.findByRole('button', { name: '담당 바꾸기' })).toBeInTheDocument()
  })

  test('serverScopeAbsent_roleless_noButton_WP2698', async () => {
    open({ ...runningView, currentNode: { ...runningView.currentNode, roleKey: null } }, { isManager: true })
    await screen.findByText('구현 질문 답변')
    expect(screen.queryByRole('button', { name: '담당 바꾸기' })).not.toBeInTheDocument()
  })

  test('serverScopeNull_withRole_noButton_WP2698', async () => {
    open(withRole({ currentNode: { ...runningView.currentNode, roleKey: 'dev', reassignScope: null } }), { isManager: true })
    await screen.findByText('구현 질문 답변')
    expect(screen.queryByRole('button', { name: '담당 바꾸기' })).not.toBeInTheDocument()
  })

  test('nodeWithoutRole_noButton', async () => {
    open(runningView, { isManager: true })
    await screen.findByText('구현 질문 답변')
    expect(screen.queryByRole('button', { name: '담당 바꾸기' })).not.toBeInTheDocument()
  })
})

// 「실행 취소」 단추(WP-2408) — 관리자·진행 중(RUNNING·WAITING) 실행·열린 이슈의 머리 줄에만. 멈춘 실행은 기존 조치 아이콘이 맡는다.
describe('AI 작업 단계 카드 — 실행 취소 단추', () => {
  const running = { ...runningView, status: 'RUNNING' }
  const open = (view: object, props: { isManager?: boolean; closed?: boolean } = {}) => {
    const recovers: Record<string, unknown>[] = []
    const rendered = renderScreen(card(props), {
      path: '/projects/WP/issues/1',
      handlers: [
        ...handlers(view),
        http.post(`${API}/issues/7/workflow/recover`, async ({ request }) => {
          recovers.push((await request.json()) as Record<string, unknown>)
          return HttpResponse.json(view)
        }),
      ],
    })
    return { ...rendered, recovers }
  }

  test('manager_running_cancelSendsCancelWithRevisionAndComment', async () => {
    const { user, recovers } = open(running, { isManager: true })
    await user.click(await screen.findByRole('button', { name: '실행 취소' }))
    expect(await screen.findByText('실행을 취소할까요?')).toBeInTheDocument()
    await user.type(screen.getByPlaceholderText('취소 사유(선택)'), '방향이 바뀜')
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '실행 취소' }))
    await waitFor(() => expect(recovers).toEqual([{ action: 'CANCEL', expectedRevision: 3, comment: '방향이 바뀜' }]))
  })

  test('manager_waiting_showsButton', async () => {
    open(runningView, { isManager: true })
    expect(await screen.findByRole('button', { name: '실행 취소' })).toBeInTheDocument()
  })

  test('revisionMoves_closesDialogWithToast', async () => {
    let view: object = running
    const { user, queryClient } = renderScreen(card({ isManager: true }), {
      path: '/projects/WP/issues/1',
      handlers: [
        ...queryHandlers(running).slice(1),
        http.get(`${API}/issues/7/workflow`, () => HttpResponse.json(view)),
        runHandler,
      ],
    })
    await user.click(await screen.findByRole('button', { name: '실행 취소' }))
    await screen.findByText('실행을 취소할까요?')
    // WP-2408: 창이 열린 동안 revision 이 움직이면 창이 닫힌다.
    view = { ...running, revision: 4 }
    await queryClient.invalidateQueries()
    await waitFor(() => expect(screen.queryByText('실행을 취소할까요?')).not.toBeInTheDocument())
  })

  test('pendingRequest_disablesCloseButton', async () => {
    const { user } = renderScreen(card({ isManager: true }), {
      path: '/projects/WP/issues/1',
      handlers: [
        ...handlers(running),
        http.post(`${API}/issues/7/workflow/recover`, async () => {
          await delay(300)
          return HttpResponse.json(running)
        }),
      ],
    })
    await user.click(await screen.findByRole('button', { name: '실행 취소' }))
    const dialog = await screen.findByRole('alertdialog')
    await user.click(within(dialog).getByRole('button', { name: '실행 취소' }))
    // WP-2408: 요청이 진행 중인 동안 닫기는 꺼진다.
    await waitFor(() => expect(within(dialog).getByRole('button', { name: '닫기' })).toBeDisabled())
  })

  test('cancelSucceeds_runBecomesCanceled_stillShowsSuccessToast', async () => {
    // WP-2408 리뷰: 취소 응답 뒤 다시 읽기가 실행을 CANCELED 로 바꿔 단추·창이 내려가도 성공 알림은 남는다.
    let view: object = running
    const { user } = renderScreen(card({ isManager: true }), {
      path: '/projects/WP/issues/1',
      handlers: [
        ...queryHandlers(running).slice(1),
        http.get(`${API}/issues/7/workflow`, () => HttpResponse.json(view)),
        runHandler,
        http.post(`${API}/issues/7/workflow/recover`, () => {
          view = { ...running, status: 'CANCELED', revision: 4 }
          return HttpResponse.json(view)
        }),
        // 끝난 실행의 카드는 시작 미리 보기를 읽는다.
        http.post(`${API}/issues/7/workflow/assign-preview`, () => HttpResponse.json({ start: null, blocked: null, active: false, startRoles: ['developer'] })),
      ],
    })
    await user.click(await screen.findByRole('button', { name: '실행 취소' }))
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '실행 취소' }))
    expect(await screen.findByText('실행을 취소했습니다')).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('button', { name: '실행 취소' })).not.toBeInTheDocument())
  })

  test('revisionMovesWhilePending_keepsDialogOpen', async () => {
    // WP-2408 리뷰: 요청 중에는 실행이 움직여도 창을 저절로 닫지 않는다(결과 알림·오류가 사라지지 않게).
    let view: object = running
    let release: () => void = () => {}
    const { user, queryClient } = renderScreen(card({ isManager: true }), {
      path: '/projects/WP/issues/1',
      handlers: [
        ...queryHandlers(running).slice(1),
        http.get(`${API}/issues/7/workflow`, () => HttpResponse.json(view)),
        runHandler,
        http.post(`${API}/issues/7/workflow/recover`, async () => {
          await new Promise<void>((r) => { release = r })
          return HttpResponse.json({ error: 'x' }, { status: 403 })
        }),
      ],
    })
    await user.click(await screen.findByRole('button', { name: '실행 취소' }))
    const dialog = await screen.findByRole('alertdialog')
    await user.click(within(dialog).getByRole('button', { name: '실행 취소' }))
    await waitFor(() => expect(within(dialog).getByRole('button', { name: '닫기' })).toBeDisabled())
    view = { ...running, revision: 4 }
    await queryClient.invalidateQueries()
    // 부재 확인이라 다시 그리기가 끝날 짧은 틈을 둔다 — 요청 중이 아니면 이 사이에 창이 닫힌다(revisionMoves_closesDialogWithToast).
    await new Promise((r) => setTimeout(r, 300))
    expect(screen.getByText('실행을 취소할까요?')).toBeInTheDocument()
    release()
    await waitFor(() => expect(within(dialog).getByRole('button', { name: '닫기' })).toBeEnabled())
  })

  test('nonManager_noButton', async () => {
    open(running)
    await screen.findByText('구현 질문 답변')
    expect(screen.queryByRole('button', { name: '실행 취소' })).not.toBeInTheDocument()
    expect(screen.queryByTestId('workflow-head-separator')).not.toBeInTheDocument()
  })

  test('suspended_noTextButton', async () => {
    open({ ...runningView, status: 'SUSPENDED' }, { isManager: true })
    await screen.findByText('구현 질문 답변')
    expect(screen.queryByRole('button', { name: '실행 취소' })).not.toBeInTheDocument()
    expect(screen.queryByTestId('workflow-head-separator')).not.toBeInTheDocument()
  })

  test('suspended_otherRecoverPending_noTextButton', async () => {
    // WP-2408 리뷰 후속 4: 멈춘 실행에 다른 조치(다시 시도 등) 요청이 도는 동안에도 「실행 취소」 글자 단추는 나오지 않는다 — 취소 요청만 센다.
    const { queryClient } = open({ ...runningView, status: 'SUSPENDED' }, { isManager: true })
    await screen.findByText('구현 질문 답변')
    void queryClient
      .getMutationCache()
      .build(queryClient, { mutationKey: ['issue-workflow-recover', 7, 'recover'], mutationFn: () => new Promise(() => {}) })
      .execute(undefined)
    await waitFor(() => expect(queryClient.isMutating()).toBe(1))
    expect(screen.queryByRole('button', { name: '실행 취소' })).not.toBeInTheDocument()
  })

  test('manager_running_separatorBetweenCancelAndDetailLink_hiddenFromAT', async () => {
    // WP-3545: 「실행 취소」 글자 단추와 「자세히 ›」 링크가 한 덩어리로 읽히지 않게 사이에 구분점을 둔다.
    open(running, { isManager: true })
    const cancel = await screen.findByRole('button', { name: '실행 취소' })
    const link = await screen.findByRole('link', { name: '자세히 ›' })
    const sep = screen.getByTestId('workflow-head-separator')
    expect(sep).toHaveTextContent('·')
    // 낭독기에는 읽히지 않는 장식이다.
    expect(sep).toHaveAttribute('aria-hidden', 'true')
    // 순서: 실행 취소 → 구분점 → 자세히 ›
    expect(cancel.compareDocumentPosition(sep) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(sep.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  test('completed_noButtonNoSeparator', async () => {
    // WP-3545: 끝난 실행에는 「자세히 ›」만 남는다 — 구분점이 홀로 남지 않는다.
    open({ ...runningView, status: 'COMPLETED' }, { isManager: true })
    await screen.findByRole('link', { name: '자세히 ›' })
    expect(screen.queryByRole('button', { name: '실행 취소' })).not.toBeInTheDocument()
    expect(screen.queryByTestId('workflow-head-separator')).not.toBeInTheDocument()
  })

  test('closedIssue_noButton', async () => {
    open(running, { isManager: true, closed: true })
    await screen.findByText('구현 질문 답변')
    expect(screen.queryByRole('button', { name: '실행 취소' })).not.toBeInTheDocument()
    expect(screen.queryByTestId('workflow-head-separator')).not.toBeInTheDocument()
  })
})

// WP-2402: 사용 한도 대기 — 지금 단계 줄 아래 주황 줄 하나, 상태 칩은 그대로.
describe('사용 한도 대기 줄', () => {
  // Date 만 고정 — 초기화 시각 표기가 「오늘」에 따라 달라서(MSW·react-query 타이머는 그대로 돈다)
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-05T03:00:00Z'))
  })
  afterEach(() => { vi.useRealTimers() })

  const limited = {
    ...runningView,
    status: 'RUNNING',
    currentNode: { ...runningView.currentNode, limitWait: { agentNames: ['김에이'], resetsAt: '2026-12-05T06:30:00Z' } },
  }

  test('limitWait_showsLine_chipUnchanged', async () => {
    renderScreen(card(), { path: '/projects/WP/issues/1', handlers: handlers(limited) })
    const line = await screen.findByTestId('workflow-limit-wait')
    expect(line).toHaveTextContent('사용 한도 대기 — 김에이 계정 · 15:30 초기화 뒤 다시 깨움')
    expect(screen.getByText('AI 작업 중')).toBeInTheDocument()
  })

  test('noLimitWait_noLine', async () => {
    renderScreen(card(), { path: '/projects/WP/issues/1', handlers: handlers({ ...limited, currentNode: runningView.currentNode }) })
    await screen.findByText('구현 질문 답변')
    expect(screen.queryByTestId('workflow-limit-wait')).not.toBeInTheDocument()
  })

  // 멈춤(SUSPENDED)은 조치 필요 몫이라 한도 줄을 겹쳐 그리지 않는다 — 단계 이름이 보인 뒤(데이터 렌더 확인)에 부재를 단언.
  test('suspendedWithLimitWait_noLine', async () => {
    renderScreen(card(), { path: '/projects/WP/issues/1', handlers: handlers({ ...limited, status: 'SUSPENDED' }) })
    await screen.findByText('구현 질문 답변')
    expect(screen.queryByTestId('workflow-limit-wait')).not.toBeInTheDocument()
  })
})

// 「최신 게시 버전으로 옮기기」 버전 줄(WP-2491) — 관리자·진행 중·이전 버전일 때만.
describe('AI 작업 단계 카드 — 버전 옮기기 줄', () => {
  const list3 = [{ ...enabledList[0], activeVersionNo: 3 }]
  // 프로젝트 워크플로우 목록 응답을 센다 — 부재 단언이 목록이 실린 뒤에 이뤄지게(목록이 늦으면 줄이 아직 없을 뿐이라 거짓 통과한다).
  let listLoaded = 0
  beforeEach(() => { listLoaded = 0 })
  const countedHandlers = (view: object, list: object) => [
    http.get(`${API}/projects/9/workflows`, () => { listLoaded++; return HttpResponse.json(list) }),
    ...handlers(view, list),
  ]
  test('versionLine_shownForManagerWhenOlder_opensDialog', async () => {
    const { user } = renderScreen(card({ isManager: true }), { path: '/projects/WP/issues/1', handlers: [...handlers(runningView, list3), http.post(`${API}/issues/7/workflow/migrate`, () => HttpResponse.json({ fromVersionNo: 2, toVersionNo: 3, dryRun: true, migrated: false, workflow: runningView }))] })
    const line = await screen.findByTestId('workflow-version-line')
    expect(line).toHaveTextContent('버전 2로 진행 중')
    await user.click(screen.getByRole('button', { name: '버전 3으로 옮기기' }))
    expect(await screen.findByRole('dialog', { name: '버전 3으로 옮기기' })).toBeInTheDocument()
  })
  test('versionLine_hiddenForNonManager', async () => {
    renderScreen(card({ isManager: false }), { path: '/projects/WP/issues/1', handlers: countedHandlers(runningView, list3) })
    await screen.findByText('분류')
    await waitFor(() => expect(listLoaded).toBeGreaterThan(0))
    await waitFor(() => expect(screen.queryByTestId('workflow-version-line')).not.toBeInTheDocument())
  })
  test('versionLine_hiddenWhenIssueClosed', async () => {
    renderScreen(card({ isManager: true, closed: true }), { path: '/projects/WP/issues/1', handlers: countedHandlers(runningView, list3) })
    await screen.findByText('분류')
    await waitFor(() => expect(listLoaded).toBeGreaterThan(0))
    expect(screen.queryByTestId('workflow-version-line')).not.toBeInTheDocument()
  })
  test('versionLine_hiddenWhenLatest', async () => {
    renderScreen(card({ isManager: true }), { path: '/projects/WP/issues/1', handlers: countedHandlers(runningView, enabledList) })
    await screen.findByText('분류')
    await waitFor(() => expect(listLoaded).toBeGreaterThan(0))
    expect(screen.queryByTestId('workflow-version-line')).not.toBeInTheDocument()
  })
  test('versionLine_hiddenWhenEnded', async () => {
    renderScreen(card({ isManager: true }), { path: '/projects/WP/issues/1', handlers: countedHandlers(completedView, list3) })
    await screen.findByText('분류')
    await waitFor(() => expect(listLoaded).toBeGreaterThan(0))
    expect(screen.queryByTestId('workflow-version-line')).not.toBeInTheDocument()
  })
  test('dialog_staysOpenWhenRunBecomesLatestAfterAlreadyLatest', async () => {
    let latest = false
    const { user } = renderScreen(card({ isManager: true }), {
      path: '/projects/WP/issues/1',
      handlers: [
        http.get(`${API}/issues/7/workflow`, () => HttpResponse.json(latest ? { ...runningView, versionNo: 3 } : runningView)),
        http.post(`${API}/issues/7/workflow/migrate`, () => { latest = true; return HttpResponse.json({ errors: { code: 'WORKFLOW_ALREADY_LATEST' }, message: 'm' }, { status: 409 }) }),
        http.get(`${API}/workflows/3/versions/3`, () => HttpResponse.json({ ...version, versionNo: 3 })),
        ...handlers(runningView, list3),
      ],
    })
    await user.click(await screen.findByRole('button', { name: '버전 3으로 옮기기' }))
    expect(await screen.findByText('이미 최신 버전입니다')).toBeInTheDocument()
    // 다시 읽은 실행이 최신이라 줄은 내려가지만 창과 안내는 남는다.
    await waitFor(() => expect(screen.queryByTestId('workflow-version-line')).not.toBeInTheDocument())
    expect(screen.getByRole('dialog', { name: '버전 3으로 옮기기' })).toBeInTheDocument()
    expect(screen.getByText('이미 최신 버전입니다')).toBeInTheDocument()
  })
})
