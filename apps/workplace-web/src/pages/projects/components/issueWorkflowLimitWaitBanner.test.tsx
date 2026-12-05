// 사용 한도 대기 배너(WP-2402) — 실행 중·대기 중인 노드가 담당 AI 의 한도 때문에 기다릴 때만 주황 배너를 보인다.
// 멈춤(SUSPENDED)은 조치 필요 배너 몫이라 겹치지 않는지, limitWait 이 없거나 실행이 없으면 안 그리는지 본다.
import { screen } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { useIssueWorkflow } from '@/lib/workflow'
import { renderScreen } from '@/test/renderScreen'

import { IssueWorkflowLimitWaitBanner } from './IssueWorkflowLimitWaitBanner'

const API = '/api/v1'
const me = { id: 1, username: 'me', name: '나', kind: 'HUMAN' as const }
const limitWait = { agentNames: ['김에이'], resetsAt: '2026-12-05T06:30:00Z' }

const base = {
  runId: 5,
  status: 'RUNNING',
  revision: 4,
  workflowId: 3,
  versionNo: 2,
  currentNode: {
    key: 'dev', name: '개발', type: 'task', roleKey: null, assignees: [me], enteredAt: '2026-12-05T02:20:00Z',
    nodeRunStatus: 'ACTIVE', instructions: null, suspendReason: null, limitWait,
  },
  outcomes: [],
  path: [],
  remainingNodeKeys: [],
  context: {},
}
// 배너와 같은 쿼리를 읽는 탐침 — 데이터가 컴포넌트에 닿은 뒤에야 「배너 없음」을 단언하려고 쓴다(고정 대기 없이).
function Probe() {
  const data = useIssueWorkflow(7).data
  return data ? <span data-testid="probe" /> : null
}
const handlers = (view: object) => [http.get(`${API}/issues/7/workflow`, () => HttpResponse.json(view))]

describe('사용 한도 대기 배너', () => {
  // Date 만 고정 — 초기화 시각 표기가 「오늘」에 따라 달라서(MSW·react-query 타이머는 그대로 돈다)
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-05T03:00:00Z'))
  })
  afterEach(() => { vi.useRealTimers() })

  test('running_withLimitWait_showsTitleReasonNoButton', async () => {
    renderScreen(<IssueWorkflowLimitWaitBanner issueId={7} />, { handlers: handlers(base) })
    const box = await screen.findByTestId('issue-workflow-limit-wait-banner')
    expect(box).toHaveClass('border-warning/40')
    expect(screen.getByTestId('issue-workflow-limit-wait-title')).toHaveTextContent('개발 — 사용 한도 대기')
    expect(screen.getByTestId('issue-workflow-limit-wait-title')).toHaveTextContent('단계 진입 40분 전')
    expect(screen.getByTestId('issue-workflow-limit-wait-reason')).toHaveTextContent('담당 AI 김에이 계정 사용 한도 도달 · 15:30 초기화 뒤 다시 깨움')
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  test('waiting_withLimitWait_showsBanner', async () => {
    renderScreen(<IssueWorkflowLimitWaitBanner issueId={7} />, { handlers: handlers({ ...base, status: 'WAITING' }) })
    expect(await screen.findByTestId('issue-workflow-limit-wait-banner')).toBeInTheDocument()
  })

  const noLimit = { ...base.currentNode } as Record<string, unknown>
  delete noLimit.limitWait
  test.each([
    ['SUSPENDED', { ...base, status: 'SUSPENDED' }],
    ['limitWait null', { ...base, currentNode: { ...base.currentNode, limitWait: null } }],
    ['limitWait 필드 없음', { ...base, currentNode: noLimit }],
    ['runId null', { ...base, runId: null, status: null, currentNode: null }],
  ])('rendersNothing_%s', async (_name, view) => {
    renderScreen(
      <>
        <IssueWorkflowLimitWaitBanner issueId={7} />
        <Probe />
      </>,
      { handlers: handlers(view) },
    )
    await screen.findByTestId('probe')
    expect(screen.queryByTestId('issue-workflow-limit-wait-banner')).not.toBeInTheDocument()
  })
})
