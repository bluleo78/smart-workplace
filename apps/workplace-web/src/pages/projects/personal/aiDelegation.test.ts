// WP-2636 AI 위임 판정·정렬·건수 배지 순수 함수 단위 테스트.
import { describe, expect, it } from 'vitest'

import type { AgentWorkView, IssueResponse } from '@/types/issue'

import { aiDelegationStatusCounts, isAiDelegated, sortAiDelegated } from './aiDelegation'

const human = { id: 1, username: 'me', name: '나', kind: 'HUMAN' } as const
const agent = { id: 2, username: 'bot', name: '봇', kind: 'AGENT' } as const

const work = (state: AgentWorkView['state'], updatedAt = '2026-12-01T00:00:00Z', stale = false): AgentWorkView => ({
  worker: agent, tool: 'claude-code', state, note: null, progress: null, stepsDone: null, stepsTotal: null,
  startedAt: '2026-12-01T00:00:00Z', updatedAt, stale,
})

type Item = Pick<IssueResponse, 'id' | 'assignees' | 'status' | 'agentWork'>
const issue = (extra: Partial<Item> = {}): IssueResponse =>
  ({ id: 1, assignees: [agent], status: 'IN_PROGRESS', agentWork: [], ...extra }) as unknown as IssueResponse

describe('isAiDelegated', () => {
  it('AI 담당이면 위임', () => expect(isAiDelegated(issue())).toBe(true))
  it('담당이 사람이어도 AI 작업이 있으면 위임', () =>
    expect(isAiDelegated(issue({ assignees: [human], agentWork: [work('WORKING')] }))).toBe(true))
  it('사람만이면 아니다', () => expect(isAiDelegated(issue({ assignees: [human] }))).toBe(false))
  it('DONE·CANCELED 는 아니다', () => {
    expect(isAiDelegated(issue({ status: 'DONE' }))).toBe(false)
    expect(isAiDelegated(issue({ status: 'CANCELED' }))).toBe(false)
  })
})

describe('보고가 끊긴 작업 기록(WP-2689)', () => {
  const stuck = () => issue({ id: 1, agentWork: [work('WORKING', undefined, true), work('SCHEDULED')] })
  it('대표가 아니라 건너뛰어 「다음 회차 대기」로 세어진다', () => {
    expect(aiDelegationStatusCounts([stuck()])).toEqual([{ label: '다음 회차 대기', count: 1, human: false }])
  })
  it('진행 중 이슈보다 뒤로 정렬된다', () => {
    const running = issue({ id: 2, agentWork: [work('WORKING')] })
    expect(sortAiDelegated([stuck(), running]).map((i) => i.id)).toEqual([2, 1])
  })
})

describe('sortAiDelegated', () => {
  it('사람이 할 일 → 진행 중 → 대기·예약, 동순위는 최근 보고 먼저', () => {
    const items = [
      issue({ id: 1, agentWork: [work('WAITING')] }),
      issue({ id: 2, agentWork: [work('WORKING')] }),
      issue({ id: 3, agentWork: [work('REVIEW', '2026-12-01T00:00:00Z')] }),
      issue({ id: 4, agentWork: [work('INPUT_REQUIRED', '2026-12-02T00:00:00Z')] }),
      issue({ id: 5, agentWork: [work('SCHEDULED')] }),
    ]
    expect(sortAiDelegated(items).map((i) => i.id)).toEqual([4, 3, 2, 1, 5])
  })
  it('원본 배열을 바꾸지 않는다', () => {
    const items = [issue({ id: 1, agentWork: [work('WAITING')] }), issue({ id: 2, agentWork: [work('WORKING')] })]
    sortAiDelegated(items)
    expect(items.map((i) => i.id)).toEqual([1, 2])
  })
})

describe('aiDelegationStatusCounts', () => {
  it('AI 담당이지만 활성 작업이 없으면 행 배지와 같이 「AI 위임」으로 세고 「시작 전」은 없다', () => {
    expect(aiDelegationStatusCounts([issue({ status: 'IN_PROGRESS', agentWork: [] })])).toEqual([
      { label: 'AI 위임', count: 1, human: false },
    ])
  })
  it('응답 순서를 뒤집어도 같은 결과', () => {
    const items = [
      issue({ status: 'IN_PROGRESS', agentWork: [] }),
      issue({ agentWork: [work('REVIEW')] }),
      issue({ agentWork: [work('WORKING')] }),
      issue({ agentWork: [work('FAILED')] }),
    ]
    expect(aiDelegationStatusCounts([...items].reverse())).toEqual(aiDelegationStatusCounts(items))
  })
  it('「시작 전」은 실제 NOT_STARTED(TODO + AI 담당 + 작업 없음)일 때만', () => {
    expect(aiDelegationStatusCounts([issue({ status: 'TODO', agentWork: [] })])).toEqual([
      { label: '시작 전', count: 1, human: false },
    ])
  })
  it('상태 라벨별 건수를 정렬 순서로, 사람이 할 일 여부와 함께 낸다', () => {
    const items = [
      issue({ agentWork: [work('WORKING')] }),
      issue({ agentWork: [work('WORKING')] }),
      issue({ agentWork: [work('REVIEW')] }),
    ]
    expect(aiDelegationStatusCounts(items)).toEqual([
      { label: '검토 필요', count: 1, human: true },
      { label: '작업 중', count: 2, human: false },
    ])
  })
})
