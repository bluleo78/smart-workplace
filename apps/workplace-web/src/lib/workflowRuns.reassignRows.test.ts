// 이동 기록에 담당 변경 줄을 섞는 순수 함수(WP-2242).
import { describe, expect, test } from 'vitest'

import { runTimelineRows, type WorkflowRunDetail } from './workflowRuns'

const u = (id: number, name: string) => ({ id, username: name, name, kind: 'HUMAN' as const })
const visit = (id: number, nodeKey: string, extra: object = {}) => ({
  id, nodeKey, nodeName: nodeKey, visitNo: 1, status: 'ACTIVE', assignees: [], workflowAssigned: [], outcome: null, outputs: null,
  commentId: null, waitingReason: null, error: null, actor: null, enteredAt: '2026-11-20T01:00:00Z', leftAt: null, viaReturn: false, ...extra,
})
const detail = (events: unknown[]) => ({
  run: { runId: 1, startedBy: u(1, '시작'), context: {} },
  nodeRuns: [visit(1, 'impl', { assignees: [u(3, '새담당')] })],
  events,
  model: { nodes: [{ key: 'impl', name: '구현', type: 'task', outcomes: [] }] },
}) as unknown as WorkflowRunDetail

describe('runTimelineRows', () => {
  test('reassignEvent_becomesRowWithNamesAndActor', () => {
    const rows = runTimelineRows(detail([
      { id: 9, type: 'NODE_ASSIGNEES_CHANGED', payload: { node: 'impl', previous: [8], assignees: [3] }, actor: u(1, '관리자'), at: '2026-11-20T02:00:00Z' },
    ]))
    expect(rows[0]).toMatchObject({ kind: 'reassign', nodeName: '구현', actorName: '관리자', previous: [{ id: 8, name: null }], next: [{ id: 3, name: '새담당' }] })
    expect(rows).toHaveLength(2)
  })

  test('issueAssigneeRemovedEvent_carriesReasonAndEmptyNext', () => {
    const rows = runTimelineRows(detail([
      { id: 9, type: 'NODE_ASSIGNEES_CHANGED', payload: { node: 'impl', previous: [3], assignees: [], reason: 'ISSUE_ASSIGNEE_REMOVED' }, actor: u(1, '관리자'), at: '2026-11-20T02:00:00Z' },
    ]))
    expect(rows[0]).toMatchObject({ kind: 'reassign', reason: 'ISSUE_ASSIGNEE_REMOVED', previous: [{ id: 3, name: '새담당' }], next: [] })
  })

  test('eventWithoutReason_reasonNull', () => {
    const rows = runTimelineRows(detail([
      { id: 9, type: 'NODE_ASSIGNEES_CHANGED', payload: { node: 'impl', previous: [8], assignees: [3] }, actor: u(1, '관리자'), at: '2026-11-20T02:00:00Z' },
    ]))
    expect(rows[0]).toMatchObject({ kind: 'reassign', reason: null })
  })

  test('otherEvents_ignored', () => {
    expect(runTimelineRows(detail([{ id: 1, type: 'RUN_STARTED', payload: {}, actor: null, at: '2026-11-20T02:00:00Z' }]))).toHaveLength(1)
  })
})
