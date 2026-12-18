// 레일·시트 공용 AI 그룹 리마운트 회귀(WP-2829 리뷰 후속 #2799 ①) — workflow 유무로 컴포넌트 종류를 바꾸면(프로젝트 조회가
// 끝나 workflow 가 들어오는 순간 등) 그룹 전체가 리마운트돼 그룹 안 상태(조치 창 유지 등)가 날아간다.
// 같은 이슈에서 workflow 가 들어오거나 사라져도 「AI 에게 맡기기」 절은 같은 요소로 남아야 한다 — 그룹은 key(이슈 식별자)로만 새로 시작된다.
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, test } from 'vitest'

import { server } from '@/test/msw/server'
import { QueriesLoaded } from '@/test/QueriesLoaded'
import { renderWithProviders } from '@/test/renderWithProviders'

import { IssueAiGroup } from './IssueAiGroup'
import type { IssueWorkflowCardProps } from './IssueWorkflowCard'

const API = '/api/v1'
const workflow: IssueWorkflowCardProps = {
  issueId: 7, projectKey: 'WP', projectId: 9, issueNumber: 7,
  canEdit: true, isManager: false,
}
const recurrence = { projectKey: 'WP', number: 7, disabled: false }

/**
 * 실행 중 워크플로우 핸들러 — 「작업 단계」 절이 실제로 그려진 채 카드가 리마운트되지 않는지 본다.
 * 워크플로우·실행·버전 값은 mobileIssueDetail 시트 fixtures 와 같은 모양(버전 404·실행 모델 없음도 카드가 견딘다).
 */
const visibleWorkflowHandlers = [
  http.get(`${API}/projects/:key/issues/:n/recurrence`, () => new HttpResponse(null, { status: 204 })),
  http.get(`${API}/projects/:key/issues/:n/recurrence/agents`, () => HttpResponse.json([])),
  http.get(`${API}/issues/7/workflow`, () => HttpResponse.json({
    runId: 5, status: 'WAITING', revision: 1, workflowId: 3, versionNo: 2,
    currentNode: { key: 'ask', name: '질문 답변', type: 'human_task', roleKey: null, assignees: [], enteredAt: new Date().toISOString(), nodeRunStatus: 'ACTIVE', instructions: null },
    outcomes: [], path: [], remainingNodeKeys: [], context: {},
  })),
  http.get(`${API}/projects/9/workflows`, () =>
    HttpResponse.json([{ id: 3, name: 'AI 개발 흐름', enabled: true, activeVersionNo: 2, draftChanged: false, manualStart: true }])),
  http.get(`${API}/workflows/3/versions/2`, () => HttpResponse.json({}, { status: 404 })),
  http.get(`${API}/workflow-runs/5`, () =>
    HttpResponse.json({ run: { runId: 5, startedBy: null, startedAt: new Date().toISOString(), status: 'WAITING' }, nodeRuns: [], events: [], model: null })),
]

/** workflow 없음(숨은 절) 핸들러 — 일정 204, 프로젝트 정의 빈 목록. 이슈 워크플로우는 기본 핸들러(실행 없음)가 답한다. */
const hiddenWorkflowHandlers = [
  http.get(`${API}/projects/:key/issues/:n/recurrence`, () => new HttpResponse(null, { status: 204 })),
  http.get(`${API}/projects/:key/issues/:n/recurrence/agents`, () => HttpResponse.json([])),
  http.get(`${API}/projects/9/workflows`, () => HttpResponse.json([])),
]

/** AI 그룹 하나 — 접힘 저장 키는 레일·시트가 달리 넘기므로 기본은 시트 키, 레일 키는 인자로 바꾼다. */
function group(workflowProp?: IssueWorkflowCardProps, number = recurrence.number, storageKey = 'issue-sheet:ai') {
  return <IssueAiGroup storageKey={storageKey} recurrence={{ ...recurrence, number }} aiButton={false} workflow={workflowProp} />
}

describe('IssueAiGroup — workflow 유무 전환에 그룹이 리마운트되지 않는다(WP-2829 리뷰 후속)', () => {
  test('「작업 단계」 절이 보이고 숨어도 「AI 에게 맡기기」 절은 같은 요소로 남는다', async () => {
    server.use(...visibleWorkflowHandlers)
    const { rerender } = renderWithProviders(group())
    const before = await screen.findByTestId('ai-group-handoff')
    // workflow 가 들어오면 절이 그려진다 — 리마운트면 handoff 요소가 새로 만들어진다.
    rerender(group(workflow))
    await waitFor(() => expect(screen.getByTestId('ai-group-workflow')).toBeInTheDocument())
    expect(screen.getByTestId('ai-group-handoff')).toBe(before)
    // workflow 가 사라져 절이 숨어도 카드는 그대로다.
    rerender(group())
    await waitFor(() => expect(screen.queryByTestId('ai-group-workflow')).not.toBeInTheDocument())
    expect(screen.getByTestId('ai-group-handoff')).toBe(before)
  })

  test('workflow 가 들어와 절이 숨는 경우에도(정의만 있고 실행 없음) 카드가 리마운트되지 않는다', async () => {
    server.use(...hiddenWorkflowHandlers)
    const { rerender } = renderWithProviders(group())
    const before = await screen.findByTestId('ai-group-handoff')
    rerender(group(workflow))
    // 실행 없음 + 정의 없음이면 절은 숨지만, 카드 종류가 바뀌는 리마운트는 prop 이 바뀌는 순간 일어나 그때 잡는다.
    expect(screen.queryByTestId('ai-group-workflow')).not.toBeInTheDocument()
    expect(screen.getByTestId('ai-group-handoff')).toBe(before)
  })

  // WP-2912 — 시트의 AI 그룹도 같은 그룹이라 실행이 없거나 끝났으면 「워크플로우 시작」 단추가 시트 안에 보인다(기존 visibleWorkflowHandlers 는 WAITING 실행이라 단추가 숨는다).
  const runView = (over: object) => http.get(`${API}/issues/7/workflow`, () => HttpResponse.json({
    runId: null, status: null, revision: 0, workflowId: null, versionNo: null, currentNode: null,
    outcomes: [], path: [], remainingNodeKeys: [], context: {}, ...over,
  }))
  const manualList = (manualStart: boolean) => http.get(`${API}/projects/9/workflows`, () =>
    HttpResponse.json([{ id: 3, name: 'AI 개발 흐름', enabled: true, activeVersionNo: 2, draftChanged: false, manualStart }]))
  const baseSheet = [
    http.get(`${API}/projects/:key/issues/:n/recurrence`, () => new HttpResponse(null, { status: 204 })),
    http.get(`${API}/projects/:key/issues/:n/recurrence/agents`, () => HttpResponse.json([])),
    http.get(`${API}/workflows/3/versions/2`, () => HttpResponse.json({}, { status: 404 })),
    http.get(`${API}/workflow-runs/5`, () => HttpResponse.json({ run: { runId: 5, startedBy: null, startedAt: new Date().toISOString(), status: 'COMPLETED' }, nodeRuns: [], events: [], model: null })),
  ]

  test('실행이 없고 수동 시작 정의가 있으면 시트 안에 「워크플로우 시작」 단추가 보인다', async () => {
    server.use(...baseSheet, runView({}), manualList(true))
    renderWithProviders(group(workflow))
    const section = await screen.findByTestId('ai-group-workflow')
    expect(within(section).getByRole('button', { name: '워크플로우 시작' })).toBeInTheDocument()
  })

  test('끝난 실행이면 시트 안에 단추가 보이고, 편집 권한이 없으면 절은 있어도 단추는 없다', async () => {
    server.use(...baseSheet, runView({ runId: 5, status: 'COMPLETED', workflowId: 3, versionNo: 2, endedAt: new Date().toISOString() }), manualList(true))
    const { rerender } = renderWithProviders(group(workflow))
    const section = await screen.findByTestId('ai-group-workflow')
    expect(await within(section).findByRole('button', { name: '워크플로우 시작' })).toBeInTheDocument()
    rerender(group({ ...workflow, canEdit: false }))
    await waitFor(() => expect(within(screen.getByTestId('ai-group-workflow')).queryByRole('button', { name: '워크플로우 시작' })).not.toBeInTheDocument())
  })

  test.each([
    ['수동 시작 정의 없음', workflow, false],
    ['편집 권한 없음', { ...workflow, canEdit: false }, true],
    ['닫힌 이슈', { ...workflow, closed: true }, true],
  ])('실행이 없고 단추도 못 그리면(%s) 시트에 작업 단계 절이 없다', async (_n, wf, manual) => {
    server.use(...baseSheet, runView({}), manualList(manual))
    renderWithProviders(<>{group(wf)}<QueriesLoaded issueId={7} projectId={9} /></>)
    await screen.findByTestId('ai-group-handoff')
    await screen.findByText('조회 반영됨')
    expect(screen.queryByTestId('ai-group-workflow')).not.toBeInTheDocument()
  })

  test('이슈를 옮기면(key 바뀜) 카드는 새로 시작한다 — 옆 이슈로 상태가 새지 않는다', async () => {
    server.use(...hiddenWorkflowHandlers)
    const { rerender } = renderWithProviders(group(undefined, 7))
    const before = await screen.findByTestId('ai-group-handoff')
    rerender(group(undefined, 8))
    await waitFor(() => expect(screen.getByTestId('ai-group-handoff')).not.toBe(before))
  })

  test('storageKey 로 접힘 상태를 따로 저장한다', async () => {
    server.use(...hiddenWorkflowHandlers)
    renderWithProviders(group(undefined, recurrence.number, 'issue-rail:ai'))
    await screen.findByTestId('ai-group-handoff')
    await userEvent.click(within(screen.getByTestId('property-group-ai')).getByRole('button', { name: 'AI' }))
    // 접으면 레일 키에만 남고 시트 키는 건드리지 않는다.
    await waitFor(() => expect(screen.queryByTestId('ai-group-handoff')).not.toBeInTheDocument())
    expect(localStorage.getItem('issue-rail:ai')).not.toBeNull()
    expect(localStorage.getItem('issue-sheet:ai')).toBeNull()
  })
})
