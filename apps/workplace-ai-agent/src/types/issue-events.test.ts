import { describe, expect, it } from 'vitest';
import { issueEventEnvelope } from './issue-events.js';

// WP-1994: issue.assigned 의 선택 칸 workflow — 워크플로우 노드 깨우기에서만 실린다.
const base = {
  projectKey: 'WP',
  issueKey: 'WP-42',
  issueId: 42,
  issueTitle: '분석',
  actor: { id: 7, username: 'alice', kind: 'HUMAN' },
  assignees: [{ id: 201, username: 'ai-bot', kind: 'AGENT' }],
  occurredAt: '2026-05-25T12:00:00Z',
  actingAgentId: 201,
  added: [{ id: 201, username: 'ai-bot', kind: 'AGENT' }],
  removed: [],
};
const parse = (extra: Record<string, unknown>) =>
  issueEventEnvelope.safeParse({ type: 'issue.assigned', payload: { ...base, ...extra } });

describe('issueAssignedPayload.workflow', () => {
  it('workflow 가 있으면 값을 보존한다', () => {
    const r = parse({ workflow: { runId: 7, nodeKey: 'dev' } });
    expect(r.success).toBe(true);
    if (r.success && r.data.type === 'issue.assigned') expect(r.data.payload.workflow).toEqual({ runId: 7, nodeKey: 'dev' });
  });
  it('workflow 가 없거나 null 이어도 통과한다(옛 api)', () => {
    expect(parse({}).success).toBe(true);
    expect(parse({ workflow: null }).success).toBe(true);
  });
  // WP-2185: 일정이 시작한 실행의 노드 깨우기는 시스템 주체(id·username null, kind SYSTEM)를 actor 로 싣는다.
  it('시스템 주체 actor 를 받는다(일정 시작 실행)', () => {
    const r = parse({ actor: { id: null, username: null, name: '시스템', kind: 'SYSTEM' }, workflow: { runId: 7, nodeKey: 'dev' } });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.payload.actor).toEqual({ id: null, username: null, name: '시스템', kind: 'SYSTEM' });
  });
  it('사람·AI 인데 id 가 비었거나 actor 가 null 이면 여전히 거절한다', () => {
    expect(parse({ actor: { id: null, username: null, kind: 'HUMAN' } }).success).toBe(false);
    expect(parse({ actor: null }).success).toBe(false);
  });
  it('nodeKey 빈 문자열·runId 0 은 거절한다', () => {
    expect(parse({ workflow: { runId: 7, nodeKey: '' } }).success).toBe(false);
    expect(parse({ workflow: { runId: 0, nodeKey: 'dev' } }).success).toBe(false);
  });
});
