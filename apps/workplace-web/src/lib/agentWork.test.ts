import { describe, expect, it } from 'vitest'

import type { AgentWorkView } from '../types/issue'
import { AGENT_STATE_LABEL, agentQuestionWorks, agentStateTone, agentToolLabel, displayStale, displayState, isAgentQuestion, lastReportKind, OFFLINE_NO_SINCE_TOOLTIP, primaryWork, progressView, unreportedTooltip, workerOfflineTooltip } from './agentWork'

const w = (state: AgentWorkView['state'], extra: Partial<AgentWorkView> = {}): AgentWorkView => ({
  worker: { id: 1, username: 'me', name: '나', kind: 'HUMAN' }, tool: 'claude-code', state, note: null,
  progress: null, stepsDone: null, stepsTotal: null, startedAt: '2026-10-14T00:00:00Z', updatedAt: '2026-10-14T00:00:00Z', stale: false, ...extra,
})

describe('AGENT_STATE_LABEL', () => {
  it('A2A 상태 어휘의 화면 라벨', () => {
    expect(AGENT_STATE_LABEL.INPUT_REQUIRED).toBe('답변 필요')
    expect(AGENT_STATE_LABEL.AUTH_REQUIRED).toBe('인증 필요')
    expect(AGENT_STATE_LABEL.SUBMITTED).toBe('작업 예정')
    expect(AGENT_STATE_LABEL.NOT_STARTED).toBe('시작 전')
    expect(AGENT_STATE_LABEL.SCHEDULED).toBe('다음 회차 대기')
  })
  it('종료 상태 라벨(WP-396 완료 보기)', () => {
    expect(AGENT_STATE_LABEL.COMPLETED).toBe('완료')
    expect(AGENT_STATE_LABEL.FAILED).toBe('실패')
    expect(AGENT_STATE_LABEL.CANCELED).toBe('취소')
    expect(AGENT_STATE_LABEL.REJECTED).toBe('반려')
  })
})
describe('agentStateTone', () => {
  it('사람이 할 일은 action, 작업 중은 info, 차단됨은 warning', () => {
    for (const s of ['INPUT_REQUIRED', 'AUTH_REQUIRED', 'REVIEW'] as const) expect(agentStateTone(s)).toBe('action')
    expect(agentStateTone('WORKING')).toBe('info')
    expect(agentStateTone('BLOCKED')).toBe('warning')
  })
  it('종료 결과 — 완료는 success, 실패는 destructive, 취소·반려는 중립(muted)', () => {
    expect(agentStateTone('COMPLETED')).toBe('success')
    expect(agentStateTone('FAILED')).toBe('destructive')
    expect(agentStateTone('CANCELED')).toBe('muted')
    expect(agentStateTone('REJECTED')).toBe('muted')
  })
  it('일시 중지·작업 예정·시작 전은 중립', () => {
    for (const s of ['PAUSED', 'SUBMITTED', 'NOT_STARTED'] as const) expect(agentStateTone(s)).toBe('muted')
  })
})
describe('primaryWork', () => {
  it('서버가 급한 순으로 준 첫 건', () => expect(primaryWork([w('INPUT_REQUIRED'), w('WORKING')])?.state).toBe('INPUT_REQUIRED'))
  it('없으면 null', () => expect(primaryWork(undefined)).toBeNull())
  it('보고가 끊긴(stale) 기록은 건너뛰고 살아 있는 첫 건(WP-2689)', () => {
    const list = [w('WORKING', { stale: true }), w('SCHEDULED')]
    expect(primaryWork(list)?.state).toBe('SCHEDULED')
    expect(displayState({ assignees: [], status: 'IN_PROGRESS', agentWork: list })).toBe('SCHEDULED')
    expect(displayStale({ agentWork: list })).toBe(false)
  })
  it('stale 기록뿐이면 그 기록 그대로, 무소식 표시', () => {
    const list = [w('WORKING', { stale: true })]
    expect(primaryWork(list)?.state).toBe('WORKING')
    expect(displayStale({ agentWork: list })).toBe(true)
  })
})
describe('progressView', () => {
  it('단계가 있으면 막대도 글자도 단계 환산', () => expect(progressView(w('WORKING', { progress: 90, stepsDone: 5, stepsTotal: 5 }))).toEqual({ pct: 100, text: '5/5' }))
  it('progress 와 단계가 어긋나도 같은 근거를 쓴다', () => expect(progressView(w('WORKING', { progress: 45, stepsDone: 2, stepsTotal: 5 }))).toEqual({ pct: 40, text: '2/5' }))
  it('단계만', () => expect(progressView(w('WORKING', { stepsDone: 1, stepsTotal: 4 }))).toEqual({ pct: 25, text: '1/4' }))
  it('퍼센트만', () => expect(progressView(w('WORKING', { progress: 40 }))).toEqual({ pct: 40, text: '40%' }))
  it('단계에 stepsDone 없으면 0', () => expect(progressView(w('WORKING', { stepsTotal: 5 }))).toEqual({ pct: 0, text: '0/5' }))
  it('없으면 null', () => expect(progressView(w('WORKING'))).toBeNull())
})
describe('agentToolLabel', () => {
  it('알려진 이름', () => expect(agentToolLabel('claude-code')).toBe('Claude Code'))
  it('모르면 원문', () => expect(agentToolLabel('mcp')).toBe('mcp'))
  it('프로토타입 키도 원문(WP-416)', () => {
    expect(agentToolLabel('constructor')).toBe('constructor')
    expect(agentToolLabel('toString')).toBe('toString')
  })
})
describe('displayState', () => {
  const agent = { id: 9, username: 'aki', name: '아키', kind: 'AGENT' as const }
  it('작업 없고 AI 담당 TODO 면 시작 전', () => expect(displayState({ assignees: [agent], status: 'TODO' })).toBe('NOT_STARTED'))
  it('작업 없고 진행 중이면 null', () => expect(displayState({ assignees: [agent], status: 'IN_PROGRESS' })).toBeNull())
  it('작업 예정(SUBMITTED) 행이 대표면 그 상태 — 도구는 아직 null', () =>
    expect(displayState({ assignees: [agent], status: 'TODO', agentWork: [w('SUBMITTED', { tool: null })] })).toBe('SUBMITTED'))
  it('종료 작업이 대표면(완료 보기) 그 종료 상태', () =>
    expect(displayState({ assignees: [agent], status: 'DONE', agentWork: [w('COMPLETED')] })).toBe('COMPLETED'))
  it('멈춘 실행(workflowSuspended)이 있으면 대표 작업보다 먼저 조치 필요(WP-2362)', () =>
    expect(
      displayState({
        assignees: [agent],
        status: 'TODO',
        agentWork: [w('WORKING')],
        workflowSuspended: { nodeKey: 'n', nodeName: '구현', suspendReason: null, suspendedAt: '2026-12-04T00:00:00Z' },
      }),
    ).toBe('ACTION_REQUIRED'))
  it('작업 있으면 대표 상태', () => expect(displayState({ assignees: [agent], status: 'TODO', agentWork: [w('BLOCKED')] })).toBe('BLOCKED'))
})
describe('isAgentQuestion', () => {
  const agent = { id: 9, username: 'aki', name: '아키', kind: 'AGENT' as const }
  it('AI 구성원의 답변 필요', () => expect(isAgentQuestion(w('INPUT_REQUIRED', { worker: agent }))).toBe(true))
  it('AI 구성원의 인증 필요는 질문이 아니다', () => expect(isAgentQuestion(w('AUTH_REQUIRED', { worker: agent }))).toBe(false))
  it('사람의 답변 필요는 터미널에서 답하므로 아니다', () => expect(isAgentQuestion(w('INPUT_REQUIRED'))).toBe(false))
})

describe('agentQuestionWorks (WP-391)', () => {
  const agent = (id: number) => ({ id, username: `a${id}`, name: 'AI', kind: 'AGENT' as const })
  it('AI 구성원만 id → 답변 대기 여부·갱신 시각(ms)으로, 사람 작업은 뺀다', () => {
    const m = agentQuestionWorks([
      w('INPUT_REQUIRED'),
      w('INPUT_REQUIRED', { worker: agent(9), updatedAt: '2026-10-14T00:00:05Z' }),
      w('WORKING', { worker: agent(10) }),
    ])
    expect([...m.keys()]).toEqual([9, 10])
    expect(m.get(9)).toEqual({ waiting: true, updatedAt: Date.parse('2026-10-14T00:00:05Z') })
    expect(m.get(10)?.waiting).toBe(false)
  })
  it('목록이 없으면 빈 맵', () => expect(agentQuestionWorks(undefined).size).toBe(0))
})

// 마지막 보고 칸이 무엇을 보일지(WP-3006) — 오프라인 > (작업 예정 미시작 | 무소식) > 보통. 종료 행은 지금대로.
describe('lastReportKind (WP-3006)', () => {
  it('오프라인이 가장 먼저 — 미시작·무소식과 겹쳐도 오프라인', () => {
    expect(lastReportKind(w('SUBMITTED', { workerOffline: true, unreported: true }))).toBe('offline')
    expect(lastReportKind(w('WORKING', { workerOffline: true, stale: true }))).toBe('offline')
  })
  it('작업 예정은 unreported 일 때만 미시작, 아니면 칸에 보일 것이 없다', () => {
    expect(lastReportKind(w('SUBMITTED', { unreported: true }))).toBe('unreported')
    expect(lastReportKind(w('SUBMITTED', { unreported: false }))).toBe('none')
    expect(lastReportKind(w('SUBMITTED'))).toBe('none')
  })
  it('작업 중 무소식은 stale, 아니면 보통', () => {
    expect(lastReportKind(w('WORKING', { stale: true }))).toBe('stale')
    expect(lastReportKind(w('WORKING'))).toBe('normal')
  })
  it('종료 행은 오프라인·미시작을 무시하고 지금대로(보통)', () => {
    expect(lastReportKind(w('COMPLETED', { endedAt: '2026-10-14T01:00:00Z', workerOffline: true }))).toBe('normal')
  })
})

describe('툴팁 문구 (WP-3006)', () => {
  it('미시작', () => expect(unreportedTooltip('2시간 전')).toBe('넘겨받고 2시간 전 이후 시작 보고 없음'))
  it('오프라인 — 끊긴 시각을 알 때·모를 때', () => {
    expect(workerOfflineTooltip('3시간 전')).toBe('담당 AI 오프라인 — 3시간 전부터 연결 끊김')
    expect(workerOfflineTooltip(null)).toBe(OFFLINE_NO_SINCE_TOOLTIP)
    expect(OFFLINE_NO_SINCE_TOOLTIP).toBe('담당 AI 오프라인 — 하루 넘게 연결 없음')
  })
})
