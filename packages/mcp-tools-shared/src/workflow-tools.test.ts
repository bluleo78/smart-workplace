// src/workflow-tools.test.ts — 워크플로우 도구 6종(실행 get/start/move_issue_workflow·정의 get/validate/update_workflow, WP-1988) 테스트.
// 목은 서버 record 필드를 그대로 따른다 — IssueWorkflowView·UserSummary(id·username·name·kind), WorkflowSummary, MemberRow(userId).
// 필드가 빠진 목은 「숫자 id 를 뺀다」 단언이 아무것도 검증하지 못하기 때문이다.
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { resultText } from './mcp-content.js';
import { describeApiError } from './parse.js';
import type { IssueWorkflowViewRow, MemberRow, WorkflowDetailRow, WorkflowProblemRow, WorkflowSummaryRow } from './tool-client.js';
import { buildWorkflowTools, formatProblems } from './workflow-tools.js';

/** 서버 UserSummary 모양의 사람(숫자 id 포함). */
const kim = { id: 42, username: 'kim', name: '김개발', kind: 'HUMAN' };
const lee = { id: 43, username: 'lee', name: '이검토', kind: 'HUMAN' };

/** 진행 중인 실행 view — 서버 IssueWorkflowView 와 같은 필드. */
const runningView: IssueWorkflowViewRow = {
  runId: 11,
  status: 'RUNNING',
  revision: 3,
  workflowId: 5,
  versionNo: 2,
  currentNode: {
    key: 'dev',
    name: '개발',
    type: 'task',
    roleKey: 'developer',
    assignees: [kim],
    enteredAt: '2026-11-23T01:00:00Z',
    nodeRunStatus: 'ACTIVE',
    instructions: 'PR 을 올리고 prUrl 을 남기세요.',
  },
  outcomes: [
    {
      key: 'done',
      name: '완료',
      toNode: 'review',
      requiredOutputs: [{ key: 'prUrl', name: 'PR 주소', type: 'string' }],
      requireComment: false,
      assignTo: 'reviewer',
      candidateAssignees: [lee],
      assigneeRequired: true,
    },
  ],
  path: [{ key: 'plan', name: '계획', outcome: 'ok', outcomeName: '확인', actor: kim, enteredAt: '2026-11-22T01:00:00Z', leftAt: '2026-11-23T01:00:00Z' }],
  remainingNodeKeys: ['review', 'end'],
  context: { plan: { summary: '요약' } },
};

/** 실행이 없는 이슈의 view — 서버 IssueWorkflowView.none(). */
const noneView: IssueWorkflowViewRow = {
  runId: null,
  status: null,
  revision: 0,
  workflowId: null,
  versionNo: null,
  currentNode: null,
  outcomes: [],
  path: [],
  remainingNodeKeys: [],
  context: {},
};

/** 서버 MemberSummary 모양의 검색 행. */
const member = (userId: number, username: string): MemberRow =>
  ({ userId, username, name: username, email: `${username}@x.com`, kind: 'HUMAN', active: true }) as MemberRow;

const wf = (id: number, name: string, enabled: boolean, activeVersionNo: number | null): WorkflowSummaryRow => ({
  id,
  name,
  enabled,
  activeVersionNo,
  draftChanged: false,
});

function mockClient() {
  return {
    getIssueWorkflow: vi.fn().mockResolvedValue(runningView),
    startIssueWorkflow: vi.fn().mockResolvedValue(runningView),
    moveIssueWorkflow: vi.fn().mockResolvedValue(runningView),
    recoverIssueWorkflow: vi.fn().mockResolvedValue(runningView),
    reassignIssueWorkflow: vi.fn().mockResolvedValue(runningView),
    migrateIssueWorkflow: vi.fn().mockResolvedValue({ fromVersionNo: 1, toVersionNo: 2, dryRun: true, migrated: false, workflow: runningView }),
    migrateWorkflowRuns: vi.fn().mockResolvedValue({ toVersionNo: 2, dryRun: true, migrated: [], rejected: [{ runId: 9, issueKey: 'WP-9', title: 't', currentNode: 'dev', currentNodeName: '개발', fromVersionNo: 1, reasons: [{ code: 'CURRENT_NODE_MISSING', nodeKey: 'dev', label: '개발', message: '없음' }] }], remaining: 1 }),
    listMyWorkflowTurns: vi.fn().mockResolvedValue([]),
    listWorkflows: vi.fn().mockResolvedValue([]),
    // update_workflow(yaml) 가 노드 급감 검사로 지금 초안을 읽는다(WP-2232) — 기본 초안은 nodes 가 없어 검사를 건너뛴다.
    getWorkflow: vi.fn().mockResolvedValue(detail()),
    getWorkflowVersionYaml: vi.fn(),
    createWorkflow: vi.fn(),
    saveWorkflowDraft: vi.fn(),
    renameWorkflow: vi.fn(),
    validateWorkflow: vi.fn(),
    publishWorkflow: vi.fn(),
    readStagedTextFile: vi.fn(),
    updateWorkflowAssignments: vi.fn(),
    getProjectMembers: vi.fn().mockResolvedValue([]),
    getMe: vi.fn(),
    getMember: vi.fn().mockRejectedValue({ response: { status: 404 } }),
    searchMembers: vi.fn().mockResolvedValue([]),
  };
}
type Client = ReturnType<typeof mockClient>;

const tool = (c: Client, name: string) => buildWorkflowTools(c).find((t) => t.name === name)!;
const out = (r: unknown) => JSON.parse(resultText(r as never));

/** axios 오류 모양 — 서버 WorkflowErrorResponse 본문. */
function apiError(status: number, errors: Record<string, unknown>, message = '거절') {
  return { response: { status, data: { status, error: 'x', message, errors, timestamp: 't', path: '/p', problems: [] } } };
}

/** 공유 레이어(workplace-mcp summarizeError·ai-agent)가 isError 텍스트로 만드는 방식 — 던진 axios 오류의 본문을 한 줄로. */
async function errorText(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    const r = (e as { response?: { status?: number; data?: unknown } }).response;
    return r ? describeApiError(r.status, r.data) : (e as Error).message;
  }
  throw new Error('오류가 나야 한다');
}

describe('get_issue_workflow', () => {
  // WP-3058: instructions:false 는 currentNode.instructions 키만 뺀다 — 나머지 칸은 기본 응답과 같다.
  it('getIssueWorkflow_instructionsFalse: false 면 currentNode 에서 instructions 키만 빠진다', async () => {
    const c = mockClient();
    const a = out(await tool(c, 'get_issue_workflow').handler({ issueKey: 'WP-7' }));
    const b = out(await tool(c, 'get_issue_workflow').handler({ issueKey: 'WP-7', instructions: false }));
    expect('instructions' in b.currentNode).toBe(false);
    const { instructions: _i, ...rest } = a.currentNode;
    expect(b.currentNode).toEqual(rest);
    expect({ ...b, currentNode: null }).toEqual({ ...a, currentNode: null });
  });

  it('getIssueWorkflow_instructionsTrueOrNull: true·null 은 기본 응답과 같다', async () => {
    const c = mockClient();
    const a = out(await tool(c, 'get_issue_workflow').handler({ issueKey: 'WP-7' }));
    const t1 = out(await tool(c, 'get_issue_workflow').handler({ issueKey: 'WP-7', instructions: true }));
    const n1 = out(await tool(c, 'get_issue_workflow').handler({ issueKey: 'WP-7', instructions: null }));
    expect(t1).toEqual(a);
    expect(n1).toEqual(a);
    expect(a.currentNode.instructions).toBe('PR 을 올리고 prUrl 을 남기세요.');
  });

  it('getIssueWorkflow_instructionsFalseNoRun: 실행이 없어도 오류 없이 기본 응답과 같다', async () => {
    const c = mockClient();
    c.getIssueWorkflow.mockResolvedValue({ ...runningView, status: null, currentNode: null, outcomes: [] } as unknown as IssueWorkflowViewRow);
    const a = out(await tool(c, 'get_issue_workflow').handler({ issueKey: 'WP-7' }));
    const b = out(await tool(c, 'get_issue_workflow').handler({ issueKey: 'WP-7', instructions: false }));
    expect(b).toEqual(a);
  });

  it('getIssueWorkflow_instructionsFalseDoesNotMutate: false 호출이 원본 view 를 바꾸지 않는다', async () => {
    const view = structuredClone(runningView);
    const c = mockClient();
    c.getIssueWorkflow.mockResolvedValue(view);
    await tool(c, 'get_issue_workflow').handler({ issueKey: 'WP-7', instructions: false });
    expect(view.currentNode!.instructions).toBe('PR 을 올리고 prUrl 을 남기세요.');
  });

  it('getIssueWorkflow_descriptionMentionsInstructionsFalse: 설명이 instructions:false 를 안내한다', () => {
    expect(tool(mockClient(), 'get_issue_workflow').description).toContain('instructions:false');
  });

  // WP-2266: 지금 노드로 넘긴 앞 노드의 의견(handoff)을 그대로 싣는다 — 넘긴 사람은 username·name 만(숫자 id 없음), 본문 멘션 토큰은 이름으로 푼다.
  it('getIssueWorkflow_handoff: handoff 가 있으면 fromNodeName·by·comment 를 싣고 숫자 id 는 뺀다', async () => {
    const view = {
      ...runningView,
      currentNode: {
        ...runningView.currentNode!,
        handoff: { fromNodeKey: 'plan', fromNodeName: '계획', by: lee, at: '2026-11-22T02:00:00Z', commentId: 901, comment: '설계는 끝났습니다. <@42> 님 부탁드려요.' },
      },
    } as unknown as IssueWorkflowViewRow;
    const c = mockClient();
    c.getIssueWorkflow.mockResolvedValue(view);
    c.getMember.mockResolvedValue(member(42, 'kim'));
    const body = out(await tool(c, 'get_issue_workflow').handler({ issueKey: 'WP-7' }));
    expect(body.currentNode.handoff.fromNodeName).toBe('계획');
    expect(body.currentNode.handoff.fromNodeKey).toBe('plan');
    expect(body.currentNode.handoff.by).toEqual({ username: 'lee', name: '이검토' });
    expect(body.currentNode.handoff.comment).toContain('설계는 끝났습니다.');
    expect(body.currentNode.handoff.comment).not.toContain('<@42>');
    expect(body.currentNode.handoff.comment).toContain('kim');
    expect(JSON.stringify(body.currentNode.handoff)).not.toContain('"id"');
  });

  // WP-2266 리뷰 후속: 서버가 구성원으로 걸러 실어 준 handoff.mentions 에 있는 id 는 getMember 를 부르지 않고, 빠진 id 만 조회한다.
  it('getIssueWorkflow_handoffMentions: 서버 mentions 로 푼 id 는 getMember 를 부르지 않고 빠진 id 만 조회한다', async () => {
    const view = {
      ...runningView,
      currentNode: {
        ...runningView.currentNode!,
        handoff: {
          fromNodeKey: 'plan',
          fromNodeName: '계획',
          by: lee,
          at: '2026-11-22T02:00:00Z',
          commentId: 901,
          comment: '<@42> 님 먼저, <@43> 님도 부탁드려요.',
          mentions: [{ id: 42, name: '김철수', kind: 'HUMAN' }],
        },
      },
    } as unknown as IssueWorkflowViewRow;
    const c = mockClient();
    c.getIssueWorkflow.mockResolvedValue(view);
    c.getMember.mockResolvedValue(member(43, 'park'));
    const body = out(await tool(c, 'get_issue_workflow').handler({ issueKey: 'WP-7' }));
    expect(body.currentNode.handoff.comment).toContain('@김철수');
    expect(body.currentNode.handoff.comment).toContain('park');
    expect(body.currentNode.handoff.comment).not.toMatch(/<@\d+>/);
    expect(c.getMember).toHaveBeenCalledTimes(1);
    expect(c.getMember).toHaveBeenCalledWith(43);
  });

  it('getIssueWorkflow_handoffNull: handoff 가 없으면 null', async () => {
    const body = out(await tool(mockClient(), 'get_issue_workflow').handler({ issueKey: 'WP-7' }));
    expect(body.currentNode.handoff).toBeNull();
  });

  it('getIssueWorkflow_descriptionMentionsHandoff: 도구 설명이 handoff 를 안내한다', () => {
    expect(tool(mockClient(), 'get_issue_workflow').description).toContain('handoff');
  });

  it('getIssueWorkflow_showsInstructionsAndOutcomes: 지시·고를 결과를 싣고 사람은 username·name 만', async () => {
    const c = mockClient();
    const body = out(await tool(c, 'get_issue_workflow').handler({ issueKey: 'WP-7' }));
    expect(c.getIssueWorkflow).toHaveBeenCalledWith('WP-7');
    expect(body.currentNode.instructions).toBe('PR 을 올리고 prUrl 을 남기세요.');
    expect(body.currentNode.role).toBe('developer');
    expect(body.currentNode.assignees[0]).toEqual({ username: 'kim', name: '김개발' });
    expect(body.currentNode.assignees[0]).not.toHaveProperty('id');
    expect(body.outcomes[0]).toEqual({
      key: 'done',
      name: '완료',
      toNode: 'review',
      requiredOutputs: [{ key: 'prUrl', name: 'PR 주소', type: 'string' }],
      // 옛 서버처럼 choiceOutputs 가 없으면 빈 목록
      choiceOutputs: [],
      requireComment: false,
      assignTo: 'reviewer',
      candidates: [{ username: 'lee', name: '이검토' }],
      assigneeRequired: true,
    });
    expect(body).toMatchObject({ runId: 11, status: 'RUNNING', revision: 3, versionNo: 2, remaining: ['review', 'end'] });
    expect(body.path[0]).toMatchObject({ outcome: 'ok', outcomeName: '확인' });
    expect(body.path[0].actor).toEqual({ username: 'kim', name: '김개발' });
    expect(body.context).toEqual({ plan: { summary: '요약' } });
    expect(JSON.stringify(body)).not.toMatch(/"id":/);
  });

  it('passes choice options to the agent: 선택 출력의 options 를 결과에 그대로 싣는다(WP-2181)', async () => {
    const c = mockClient();
    c.getIssueWorkflow.mockResolvedValueOnce({
      ...runningView,
      outcomes: [
        { ...runningView.outcomes[0], requiredOutputs: [{ key: 'size', name: '크기', type: 'choice', options: ['큼', '작음'] }] },
      ],
    });
    const body = out(await tool(c, 'get_issue_workflow').handler({ issueKey: 'WP-7' }));
    expect(body.outcomes[0].requiredOutputs).toEqual([{ key: 'size', name: '크기', type: 'choice', options: ['큼', '작음'] }]);
  });

  it('passes optional choice outputs: 필수 아닌 선택 출력의 항목(choiceOutputs)도 결과에 싣는다(WP-2181 리뷰)', async () => {
    const c = mockClient();
    c.getIssueWorkflow.mockResolvedValueOnce({
      ...runningView,
      outcomes: [{ ...runningView.outcomes[0], choiceOutputs: [{ key: 'tier', name: '등급', options: ['상', '하'] }] }],
    });
    const body = out(await tool(c, 'get_issue_workflow').handler({ issueKey: 'WP-7' }));
    expect(body.outcomes[0].choiceOutputs).toEqual([{ key: 'tier', name: '등급', options: ['상', '하'] }]);
  });

  it('qaUserIds_resolvedToUsernames: context._qa 의 askedBy·answeredBy·<@id> 를 사람 이름으로 풀고, 못 푼 id 는 숫자 없이 둔다', async () => {
    const c = mockClient();
    // 서버 WorkflowRunService.withQa 모양 — askedBy·answeredBy 는 숫자 사용자 id, 본문에는 멘션 토큰.
    c.getIssueWorkflow.mockResolvedValueOnce({
      ...runningView,
      context: {
        plan: { summary: '요약' },
        _qa: [
          { askNode: 'dev', answerNode: 'plan', question: '<@42> 확인? <@99>', askedBy: 42, answer: '네 <@43>', answeredBy: 99 },
          { askNode: 'dev', answerNode: 'plan', askedBy: 42 },
        ],
      },
    });
    c.getMember.mockImplementation(async (id: number) => {
      if (id === 42) return member(42, 'kim');
      if (id === 43) return member(43, 'lee');
      throw { response: { status: 404 } };
    });
    const body = out(await tool(c, 'get_issue_workflow').handler({ issueKey: 'WP-7' }));
    expect(body.context.plan).toEqual({ summary: '요약' });
    expect(body.context._qa).toEqual([
      { askNode: 'dev', answerNode: 'plan', question: '@kim(kim) 확인? @(알 수 없는 사용자)', askedBy: { username: 'kim', name: 'kim' }, answer: '네 @lee(lee)' },
      { askNode: 'dev', answerNode: 'plan', askedBy: { username: 'kim', name: 'kim' } },
    ]);
    // 같은 id 는 한 번만 조회한다(42·43·99 각 한 번).
    expect(c.getMember).toHaveBeenCalledTimes(3);
    expect(JSON.stringify(body)).not.toMatch(/<@\d+>|"askedBy":\d|"answeredBy"/);
  });

  it('_qa 가 없으면 구성원을 조회하지 않는다', async () => {
    const c = mockClient();
    await tool(c, 'get_issue_workflow').handler({ issueKey: 'WP-7' });
    expect(c.getMember).not.toHaveBeenCalled();
  });

  it('noActiveRun_saysStartFirst: 실행이 없으면 start_issue_workflow 로 시작하라고만 한다', async () => {
    const c = mockClient();
    c.getIssueWorkflow.mockResolvedValueOnce(noneView);
    const text = resultText((await tool(c, 'get_issue_workflow').handler({ issueKey: 'WP-7' })) as never);
    expect(text).toContain('start_issue_workflow');
    expect(JSON.parse(text)).toEqual({ status: null, hint: '진행 중인 워크플로우가 없습니다 — start_issue_workflow 로 시작하세요.' });
  });
});

describe('start_issue_workflow', () => {
  it('passes startNode and resolved assignee ids (WP-2911)', async () => {
    const c = mockClient();
    c.listWorkflows.mockResolvedValueOnce([wf(1, '개발', true, 1)]);
    c.getProjectMembers.mockResolvedValue([member(42, 'dev1')]);
    await tool(c, 'start_issue_workflow').handler({ issueKey: 'WP-7', startNode: 'dev', assignees: ['dev1'] });
    expect(c.startIssueWorkflow).toHaveBeenCalledWith('WP-7', 1, { startNode: 'dev', assigneeIds: [42] });
  });

  it('unknown assignee throws before calling server (WP-2911)', async () => {
    const c = mockClient();
    c.listWorkflows.mockResolvedValueOnce([wf(1, '개발', true, 1)]);
    c.getProjectMembers.mockResolvedValue([member(42, 'dev1')]);
    c.searchMembers.mockResolvedValue([]);
    await expect(tool(c, 'start_issue_workflow').handler({ issueKey: 'WP-7', assignees: ['nobody'] })).rejects.toThrow();
    expect(c.startIssueWorkflow).not.toHaveBeenCalled();
  });

  it('more than 20 assignees is rejected before calling server (WP-2911 리뷰 후속)', async () => {
    const c = mockClient();
    const many = Array.from({ length: 21 }, (_, i) => `u${i}`);
    await expect(tool(c, 'start_issue_workflow').handler({ issueKey: 'WP-7', assignees: many })).rejects.toThrow();
    expect(c.startIssueWorkflow).not.toHaveBeenCalled();
  });

  it('without choice calls with workflowId only (WP-2911)', async () => {
    const c = mockClient();
    c.listWorkflows.mockResolvedValueOnce([wf(1, '개발', true, 1)]);
    await tool(c, 'start_issue_workflow').handler({ issueKey: 'WP-7', startNode: null, assignees: null });
    expect(c.startIssueWorkflow).toHaveBeenCalledWith('WP-7', 1, undefined);
  });

  it('start_withoutName_multipleEnabled_listsNames: 켜진 게시본이 여럿이면 이름을 대라고 거절한다', async () => {
    const c = mockClient();
    c.listWorkflows.mockResolvedValueOnce([wf(1, '개발', true, 1), wf(2, '버그', true, 3), wf(3, '꺼짐', false, 1)]);
    await expect(tool(c, 'start_issue_workflow').handler({ issueKey: 'WP-7' })).rejects.toThrow(
      '워크플로우가 여럿입니다 — workflowName 을 주세요 (있는 것: 개발, 버그)',
    );
    expect(c.listWorkflows).toHaveBeenCalledWith('WP');
    expect(c.startIssueWorkflow).not.toHaveBeenCalled();
  });

  it('이름 없이 켜진 게시본이 하나면 그것으로 시작하고 get 과 같은 모양으로 답한다', async () => {
    const c = mockClient();
    c.listWorkflows.mockResolvedValueOnce([wf(1, '개발', true, 1), wf(2, '초안만', true, null), wf(3, '꺼짐', false, 1)]);
    const body = out(await tool(c, 'start_issue_workflow').handler({ issueKey: 'WP-7' }));
    expect(c.startIssueWorkflow).toHaveBeenCalledWith('WP-7', 1, undefined);
    expect(body.currentNode.key).toBe('dev');
  });

  it('start_withoutName_skipsNoManualTrigger: 이름 없이 고를 때 수동 시작 트리거가 없는 정의는 세지 않는다(WP-2182)', async () => {
    const c = mockClient();
    c.listWorkflows.mockResolvedValueOnce([
      { ...wf(1, '개발', true, 1), manualStart: true },
      { ...wf(2, '라벨 자동', true, 1), manualStart: false },
    ]);
    await tool(c, 'start_issue_workflow').handler({ issueKey: 'WP-7' });
    expect(c.startIssueWorkflow).toHaveBeenCalledWith('WP-7', 1, undefined);
  });

  it('start_withoutName_noneManual_saysNoManualTrigger: 켜진 게시본이 있어도 모두 수동 시작이 없으면 그 이유로 거절한다(WP-2182)', async () => {
    const c = mockClient();
    c.listWorkflows.mockResolvedValueOnce([{ ...wf(2, '라벨 자동', true, 1), manualStart: false }]);
    await expect(tool(c, 'start_issue_workflow').handler({ issueKey: 'WP-7' })).rejects.toThrow(
      '수동 시작 트리거가 있는 켜진 워크플로우가 없습니다.',
    );
    expect(c.startIssueWorkflow).not.toHaveBeenCalled();
  });

  it('이름 없이 켜진 게시본이 없으면 거절한다', async () => {
    const c = mockClient();
    c.listWorkflows.mockResolvedValueOnce([wf(2, '초안만', true, null), wf(3, '꺼짐', false, 1)]);
    await expect(tool(c, 'start_issue_workflow').handler({ issueKey: 'WP-7' })).rejects.toThrow('켜진(게시된) 워크플로우가 없습니다.');
  });

  it('start_byName_caseInsensitive: 정확히 같은 이름이 없으면 대소문자를 무시해 고른다', async () => {
    const c = mockClient();
    c.listWorkflows.mockResolvedValueOnce([wf(1, 'Dev Flow', true, 1), wf(2, 'Bug', true, 1)]);
    await tool(c, 'start_issue_workflow').handler({ issueKey: 'WP-7', workflowName: 'dev flow' });
    expect(c.startIssueWorkflow).toHaveBeenCalledWith('WP-7', 1, undefined);
  });

  it('정확히 같은 이름이 대소문자 무시 후보보다 먼저다', async () => {
    const c = mockClient();
    c.listWorkflows.mockResolvedValueOnce([wf(1, 'dev', true, 1), wf(2, 'Dev', true, 1)]);
    await tool(c, 'start_issue_workflow').handler({ issueKey: 'WP-7', workflowName: 'Dev' });
    expect(c.startIssueWorkflow).toHaveBeenCalledWith('WP-7', 2, undefined);
  });

  it('없는 이름이면 있는 이름을 함께 알린다', async () => {
    const c = mockClient();
    c.listWorkflows.mockResolvedValueOnce([wf(1, 'dev', true, 1), wf(2, 'bug', false, 1)]);
    await expect(tool(c, 'start_issue_workflow').handler({ issueKey: 'WP-7', workflowName: 'ops' })).rejects.toThrow(
      '워크플로우를 찾을 수 없습니다: ops (있는 것: dev, bug)',
    );
    expect(c.startIssueWorkflow).not.toHaveBeenCalled();
  });

  it('pick_ambiguousName_saysExactName: 대소문자만 다른 여럿이면 「찾을 수 없음」이 아니라 정확한 이름을 달라고 거절한다', async () => {
    const c = mockClient();
    c.listWorkflows.mockResolvedValueOnce([wf(1, 'dev', true, 1), wf(2, 'DEV', true, 1)]);
    await expect(tool(c, 'start_issue_workflow').handler({ issueKey: 'WP-7', workflowName: 'Dev' })).rejects.toThrow(
      '이름이 대소문자만 다른 워크플로우가 여럿입니다: Dev (있는 것: dev, DEV) — 정확한 이름을 주세요.',
    );
    expect(c.startIssueWorkflow).not.toHaveBeenCalled();
  });
});

describe('recover_issue_workflow', () => {
  const base = { issueKey: 'WP-7', action: 'MOVE_TO' as const, toNode: 'dev', expectedRevision: 3 };

  it('MOVE_TO 는 toNode·confirmIrreversible 을 본문에 실어 조치 경로를 부른다(WP-2246)', async () => {
    const c = mockClient();
    await tool(c, 'recover_issue_workflow').handler({ ...base, comment: '다시 돌립니다', confirmIrreversible: true });
    expect(c.recoverIssueWorkflow).toHaveBeenCalledWith('WP-7', {
      action: 'MOVE_TO',
      toNode: 'dev',
      comment: '다시 돌립니다',
      expectedRevision: 3,
      confirmIrreversible: true,
    });
  });

  it('쓰지 않는 칸(null·공백 의견)은 본문에서 뺀다', async () => {
    const c = mockClient();
    await tool(c, 'recover_issue_workflow').handler({ issueKey: 'WP-7', action: 'RETRY', toNode: null, comment: '  ', confirmIrreversible: null, expectedRevision: 3 });
    expect(c.recoverIssueWorkflow).toHaveBeenCalledWith('WP-7', { action: 'RETRY', expectedRevision: 3 });
  });

  it('알 수 없는 action 은 서버를 부르기 전에 거절한다', async () => {
    const c = mockClient();
    await expect(tool(c, 'recover_issue_workflow').handler({ ...base, action: 'DELETE' })).rejects.toThrow();
    expect(c.recoverIssueWorkflow).not.toHaveBeenCalled();
  });

  it('응답의 멈춘 까닭(suspendReason)을 지금 노드에 싣는다', async () => {
    const c = mockClient();
    c.getIssueWorkflow.mockResolvedValue({
      ...runningView,
      runId: 5,
      status: 'SUSPENDED',
      currentNode: {
        key: 'dev', name: '개발', type: 'agent_task', roleKey: null, assignees: [], enteredAt: '2026-12-02T00:00:00Z', nodeRunStatus: 'BLOCKED',
        instructions: null, suspendReason: { rule: 'UNRESPONSIVE', message: '반응 없음' },
      },
    });
    const v = out(await tool(c, 'get_issue_workflow').handler({ issueKey: 'WP-7' }));
    expect(v.currentNode.suspendReason).toEqual({ rule: 'UNRESPONSIVE', message: '반응 없음' });
  });

  it('toIssueWorkflowView passes limitWait through', async () => {
    const c = mockClient();
    const node = {
      key: 'dev', name: '개발', type: 'agent_task', roleKey: null, assignees: [], enteredAt: '2026-12-02T00:00:00Z', nodeRunStatus: 'ACTIVE',
      instructions: null,
    };
    c.getIssueWorkflow.mockResolvedValue({
      ...runningView, runId: 5,
      currentNode: { ...node, limitWait: { agentNames: ['봇'], resetsAt: '2026-12-05T05:00:00Z' } },
    });
    const v = out(await tool(c, 'get_issue_workflow').handler({ issueKey: 'WP-7' }));
    expect(v.currentNode.limitWait).toEqual({ agentNames: ['봇'], resetsAt: '2026-12-05T05:00:00Z' });

    c.getIssueWorkflow.mockResolvedValue({ ...runningView, runId: 5, currentNode: { ...node, limitWait: null } });
    const w = out(await tool(c, 'get_issue_workflow').handler({ issueKey: 'WP-7' }));
    expect('limitWait' in w.currentNode).toBe(false);
  });
});

describe('move_issue_workflow', () => {
  const base = { issueKey: 'WP-7', fromNode: 'dev', outcome: 'done', expectedRevision: 3 };

  it('description_explainsAskGoesToChat: ask 의견은 이슈 챗 질문으로 남고 챗 답이 answered 로 되돌린다고 안내한다(WP-2093)', () => {
    const c = mockClient();
    const description = tool(c, 'move_issue_workflow').description;
    expect(description).toContain('issue chat');
    expect(description).toContain('answered');
    expect(description).toContain('get_issue_chat');
    // 결과(outcome)는 get_issue_workflow 가 돌려준 후보에서 고른다 — 출처 안내를 지우지 않는다(WP-2093 리뷰 후속).
    expect(description).toContain('by an outcome from get_issue_workflow');
    // 질문 의견은 챗 글 상한(4000자)을 넘으면 서버가 422 로 거절한다 — 미리 알린다(WP-2093 리뷰 후속).
    // 상한은 @username 을 <@id> 토큰으로 바꾼 뒤 글자로 잰다 — 도구 검사·서버 판정과 같은 기준임을 알린다.
    expect(description).toContain('max 4000 chars after @username→<@id>');
    // 선택 출력은 항목 중 하나여야 한다 — 서버가 거절하기 전에 알린다(WP-2181).
    expect(description).toContain('choice outputs must be one of their options');
    // 질문 칩은 권하는 답을 앞에 둔다 — 사람이 첫 칩을 그대로 누르기 쉽게(WP-2147, 최종 리뷰에서 되살림)
    expect(description).toContain('options (chips, best first)');
    // 답 결과(answered)는 답한 사람이 고른다 — AI 가 스스로 옮기지 않게(WP-2181 리뷰: 「it」으로 줄여 뜻이 흐려졌던 것)
    expect(description).toContain('never move answered yourself');
  });

  it('move_askCommentTooLongAfterLinking_rejectedBeforeServer: 멘션 토큰으로 바꾼 뒤 4000자를 넘는 질문 의견은 서버를 부르지 않고 몇 자인지 알려 거절한다', async () => {
    const c = mockClient();
    c.searchMembers.mockResolvedValue([member(12345, 'kim')]);
    // 바꾸기 전 4000자(@kim 4자 + 3996자) — <@12345> 로 바뀌면 4004자가 된다.
    const comment = '@kim ' + 'a'.repeat(3995);
    expect([...comment].length).toBe(4000);
    await expect(tool(c, 'move_issue_workflow').handler({ ...base, outcome: 'ask', comment })).rejects.toThrow(
      '질문 의견이 4004자입니다(@username 을 <@id> 멘션 토큰으로 바꾼 뒤 기준) — 4000자 이하로 줄여 다시 보내세요.',
    );
    expect(c.moveIssueWorkflow).not.toHaveBeenCalled();
  });

  it('move_askCommentAtLimitAfterLinking_sent: 바뀐 뒤 딱 4000자(코드포인트)면 그대로 보낸다', async () => {
    const c = mockClient();
    c.searchMembers.mockResolvedValue([member(12345, 'kim')]);
    // 이모지(서로게이트 쌍)도 서버처럼 한 글자로 센다 — <@12345>(8) + 공백(1) + 이모지 3991개 = 4000자.
    const comment = '@kim ' + '😀'.repeat(3991);
    await tool(c, 'move_issue_workflow').handler({ ...base, outcome: 'ask', comment });
    expect(c.moveIssueWorkflow).toHaveBeenCalledWith('WP-7', expect.objectContaining({ comment: '<@12345> ' + '😀'.repeat(3991) }));
  });

  it('assigneesByUsername_resolvedToIds: username 을 id 로 풀고 idempotencyKey 를 규칙대로 만든다', async () => {
    const c = mockClient();
    c.getProjectMembers.mockResolvedValue([member(42, 'kim')]);
    const body = out(
      await tool(c, 'move_issue_workflow').handler({ ...base, assignees: ['kim'], outputs: { prUrl: 'https://x/pr/1' }, comment: '올림' }),
    );
    expect(c.moveIssueWorkflow).toHaveBeenCalledWith('WP-7', {
      fromNode: 'dev',
      outcome: 'done',
      outputs: { prUrl: 'https://x/pr/1' },
      assigneeIds: [42],
      comment: '올림',
      expectedRevision: 3,
      idempotencyKey: 'WP-7:dev:3:done',
    });
    expect(body.currentNode.key).toBe('dev');
  });

  it('move_commentMentions_linked: 의견의 @username 을 <@id> 멘션 토큰으로 바꿔 보낸다 — ask 의견이 챗 질문이 되어 멘션 알림이 가게(WP-2093)', async () => {
    const c = mockClient();
    c.searchMembers.mockResolvedValue([member(42, 'kim')]);
    await tool(c, 'move_issue_workflow').handler({ ...base, outcome: 'ask', comment: '@kim A 와 B 중 어느 쪽?' });
    expect(c.moveIssueWorkflow).toHaveBeenCalledWith('WP-7', {
      fromNode: 'dev',
      outcome: 'ask',
      comment: '<@42> A 와 B 중 어느 쪽?',
      expectedRevision: 3,
      idempotencyKey: 'WP-7:dev:3:ask',
    });
  });

  it('assignees·outputs·comment 를 안 주면 본문에 싣지 않는다', async () => {
    const c = mockClient();
    await tool(c, 'move_issue_workflow').handler({ ...base, assignees: null, comment: null });
    expect(c.moveIssueWorkflow).toHaveBeenCalledWith('WP-7', {
      fromNode: 'dev',
      outcome: 'done',
      expectedRevision: 3,
      idempotencyKey: 'WP-7:dev:3:done',
    });
    expect(c.getProjectMembers).not.toHaveBeenCalled();
  });

  it('move_runId_forwarded: runId 를 주면 본문에 싣는다(get_issue_workflow 의 실행을 겨눈다)', async () => {
    const c = mockClient();
    await tool(c, 'move_issue_workflow').handler({ ...base, runId: 11 });
    expect(c.moveIssueWorkflow).toHaveBeenCalledWith('WP-7', {
      fromNode: 'dev',
      outcome: 'done',
      expectedRevision: 3,
      idempotencyKey: 'WP-7:dev:3:done',
      runId: 11,
    });
  });

  it('runId 는 양의 정수만 받는다', async () => {
    const c = mockClient();
    await expect(tool(c, 'move_issue_workflow').handler({ ...base, runId: 0 })).rejects.toThrow();
    expect(c.moveIssueWorkflow).not.toHaveBeenCalled();
  });

  it('move_askWithMockupsAndOptions_forwarded: ask 의견과 함께 준 fileIds·options 를 본문에 싣는다(WP-2147 — 시안을 보고 칩으로 고르게)', async () => {
    const c = mockClient();
    await tool(c, 'move_issue_workflow').handler({
      ...base,
      outcome: 'ask',
      comment: '배치 두 안 중 고르세요',
      fileIds: [31, 32],
      options: [' 1안 — 카드형 ', '2안 — 표형'],
    });
    expect(c.moveIssueWorkflow).toHaveBeenCalledWith('WP-7', {
      fromNode: 'dev',
      outcome: 'ask',
      comment: '배치 두 안 중 고르세요',
      expectedRevision: 3,
      idempotencyKey: 'WP-7:dev:3:ask',
      fileIds: [31, 32],
      options: ['1안 — 카드형', '2안 — 표형'],
    });
  });

  it('move_extrasWithoutComment_rejectedBeforeServer: 질문 글(의견) 없이 fileIds·options 를 주면 서버를 부르지 않고 거절한다(WP-2147)', async () => {
    const c = mockClient();
    await expect(tool(c, 'move_issue_workflow').handler({ ...base, outcome: 'ask', fileIds: [31] })).rejects.toThrow(/질문 글/);
    await expect(
      tool(c, 'move_issue_workflow').handler({ ...base, outcome: 'ask', comment: '  ', options: ['가', '나'] }),
    ).rejects.toThrow(/질문 글/);
    expect(c.moveIssueWorkflow).not.toHaveBeenCalled();
  });

  it('move_optionsShape_validated: 선택지는 2~4개·중복 없이 — report_agent_work 와 같은 규칙(WP-2147)', async () => {
    const c = mockClient();
    const t = tool(c, 'move_issue_workflow');
    await expect(t.handler({ ...base, outcome: 'ask', comment: 'q', options: ['하나'] })).rejects.toThrow();
    await expect(t.handler({ ...base, outcome: 'ask', comment: 'q', options: ['가', ' 가 '] })).rejects.toThrow(/distinct/);
    expect(c.moveIssueWorkflow).not.toHaveBeenCalled();
  });

  it('move_blankComment_omitted: 공백뿐인 comment 는 본문에서 뺀다', async () => {
    const c = mockClient();
    await tool(c, 'move_issue_workflow').handler({ ...base, comment: '   ' });
    expect(c.moveIssueWorkflow).toHaveBeenCalledWith('WP-7', {
      fromNode: 'dev',
      outcome: 'done',
      expectedRevision: 3,
      idempotencyKey: 'WP-7:dev:3:done',
    });
  });

  it('move_unknownAssignee_failsBeforeServer: 프로젝트 멤버가 아니면 서버를 부르지 않고 사용 가능 username 을 안내한다', async () => {
    const c = mockClient();
    c.getProjectMembers.mockResolvedValue([member(42, 'kim')]);
    await expect(tool(c, 'move_issue_workflow').handler({ ...base, assignees: ['kim', 'ghost'] })).rejects.toThrow(
      /ghost.*사용 가능 username: kim/,
    );
    expect(c.getProjectMembers).toHaveBeenCalledWith('WP');
    expect(c.moveIssueWorkflow).not.toHaveBeenCalled();
  });

  it('move_meAssignee_resolvedToCaller: "me" 는 호출자 본인 id 로 푼다', async () => {
    const c = mockClient();
    c.getProjectMembers.mockResolvedValue([member(42, 'kim')]);
    c.getMe.mockResolvedValue({ id: 42, username: 'kim' });
    await tool(c, 'move_issue_workflow').handler({ ...base, assignees: ['me'] });
    expect(c.moveIssueWorkflow.mock.calls[0][1].assigneeIds).toEqual([42]);
  });

  it('move_staleRevision_returnsCurrentNodeHint: 409 STALE 은 오류 경로로 code·지금 노드·revision 을 한 줄에 보인다', async () => {
    const c = mockClient();
    const err = apiError(409, { code: 'WORKFLOW_STALE', currentNode: 'review', revision: '5' }, '그사이 워크플로우가 바뀌었습니다.');
    c.moveIssueWorkflow.mockRejectedValueOnce(err);
    const text = await errorText(tool(c, 'move_issue_workflow').handler(base));
    expect(text).toContain('409');
    expect(text).toContain('WORKFLOW_STALE');
    expect(text).toContain('currentNode: review');
    expect(text).toContain('revision: 5');
  });

  it('move_outputMissing_namesTheKey: 422 OUTPUT_MISSING 은 빠진 키를 보인다', async () => {
    const c = mockClient();
    c.moveIssueWorkflow.mockRejectedValueOnce(apiError(422, { code: 'WORKFLOW_OUTPUT_MISSING', keys: 'prUrl' }, '꼭 내놓아야 할 값이 빠졌습니다.'));
    const text = await errorText(tool(c, 'move_issue_workflow').handler(base));
    expect(text).toContain('WORKFLOW_OUTPUT_MISSING');
    expect(text).toContain('prUrl');
  });

  // Review Focus 3: 서버 오류 errors 칸에 숫자 사용자 id 가 들어가는지 서버를 읽어 확인했다 — 없다.
  // MoveViolation 의 errors 칸은 STALE 의 currentNode·revision, 출력의 keys, 담당의 role·candidates 뿐이고,
  // candidates 는 AssigneeResolution.usernames(…)가 만든 「username 쉼표 목록」이다(id 가 아니다). WorkflowException 의 다른 사유는 errors 가 code 뿐.
  // 그래서 도구는 오류를 가공하지 않고 그대로 다시 던진다 — 이 테스트는 「errors 를 그대로 둔다」를 단언한다.
  it('move_errorDetails_noUserIds: 서버 errors(candidates 는 username 목록)를 바꾸지 않고 그대로 던진다', async () => {
    const c = mockClient();
    c.getProjectMembers.mockResolvedValue([member(42, 'kim')]);
    const err = apiError(422, { code: 'WORKFLOW_ASSIGNEE_NOT_IN_ROLE', role: 'reviewer', candidates: 'lee,park' });
    c.moveIssueWorkflow.mockRejectedValueOnce(err);
    await expect(tool(c, 'move_issue_workflow').handler({ ...base, assignees: ['kim'] })).rejects.toBe(err);
    expect(err.response.data.errors).toEqual({ code: 'WORKFLOW_ASSIGNEE_NOT_IN_ROLE', role: 'reviewer', candidates: 'lee,park' });
    const text = await errorText(Promise.reject(err));
    expect(text).toContain('candidates: lee,park');
    expect(text).not.toMatch(/\b42\b/);
  });

  it('같은 username 을 두 번 줘도 멤버 조회는 한 번이고 id 는 그대로 보낸다', async () => {
    const c = mockClient();
    c.getProjectMembers.mockResolvedValue([member(42, 'kim')]);
    await tool(c, 'move_issue_workflow').handler({ ...base, assignees: ['kim', 'kim'] });
    expect(c.getProjectMembers).toHaveBeenCalledTimes(1);
    expect(c.moveIssueWorkflow.mock.calls[0][1].assigneeIds).toEqual([42]);
  });

  it('expectedRevision 은 필수다', async () => {
    const c = mockClient();
    await expect(tool(c, 'move_issue_workflow').handler({ issueKey: 'WP-7', fromNode: 'dev', outcome: 'done' })).rejects.toThrow();
    expect(c.moveIssueWorkflow).not.toHaveBeenCalled();
  });
});

describe('도구 메타', () => {
  it.each(['get_workflow', 'validate_workflow', 'update_workflow'])(
    '%s 도움말에서 시작 조건의 issueLabel 이 프로젝트에 있는 라벨 이름이라고 안내한다',
    (name) => {
      const description = tool(mockClient(), name).description;

      expect(description).toMatch(/start[^.]*issueLabel[^.]*existing project label/i);
    },
  );

  it('실행 3종은 issue 앱·정의 3종은 project 앱이고, get·validate 는 read, start·move·update 는 비파괴 write 다', () => {
    const tools = buildWorkflowTools(mockClient());
    const meta = Object.fromEntries(tools.map((t) => [t.name, [t.app, t.kind, t.hints ?? null]]));
    expect(meta).toEqual({
      get_issue_workflow: ['issue', 'read', null],
      start_issue_workflow: ['issue', 'write', { destructive: false, idempotent: false }],
      move_issue_workflow: ['issue', 'write', { destructive: false, idempotent: true }],
      recover_issue_workflow: ['issue', 'write', { destructive: true, idempotent: false }], // WP-2408
      reassign_issue_workflow: ['issue', 'write', { destructive: false, idempotent: false }],
      list_my_workflow_turns: ['issue', 'read', null],
      get_workflow: ['project', 'read', null],
      validate_workflow: ['project', 'read', null],
      update_workflow: ['project', 'write', { destructive: false, idempotent: false }],
    });
  });
});

/** 서버 WorkflowProblem 모양의 문제 한 건. */
const problem = (severity: 'ERROR' | 'WARNING', line: number, code: string, nodeKey: string | null = null): WorkflowProblemRow => ({
  severity,
  code,
  message: `${code} 문제`,
  line,
  column: 3,
  nodeKey,
});

/** 서버 WorkflowDetail 모양 — 게시한 사람(WorkflowActor)은 숫자 id 를 갖는다. */
const detail = (over: Partial<WorkflowDetailRow> = {}): WorkflowDetailRow => ({
  id: 5,
  projectId: 9,
  name: '개발',
  enabled: true,
  activeVersion: { no: 2, createdAt: '2026-11-20T00:00:00Z', createdBy: { id: 42, username: 'kim', name: '김개발' } },
  draftYaml: 'name: 개발\n',
  draftUpdatedAt: '2026-11-22T00:00:00Z',
  draftProblems: [],
  ...over,
});

describe('formatProblems', () => {
  it('줄:열 [SEVERITY CODE] 메시지 에 노드가 있으면 (노드 key) 를 붙인다', () => {
    expect(
      formatProblems([
        { line: 12, column: 3, severity: 'ERROR', code: 'UNKNOWN_NODE', message: '없는 노드', nodeKey: 'dev' },
        { line: 1, column: 1, severity: 'WARNING', code: 'UNUSED', message: '안 쓰임', nodeKey: null },
      ]),
    ).toEqual(['12:3 [ERROR UNKNOWN_NODE] 없는 노드 (노드 dev)', '1:1 [WARNING UNUSED] 안 쓰임']);
  });
});

describe('get_workflow', () => {
  it('getWorkflow_list_triggerStarts: 목록 항목에 manualStart·assignedStart 를 싣는다(WP-2182, 옛 서버는 칸 생략)', async () => {
    const c = mockClient();
    c.listWorkflows.mockResolvedValue([{ ...wf(5, '개발', true, 2), manualStart: true, assignedStart: false }, wf(6, '버그', true, 1)]);
    const list = out(await tool(c, 'get_workflow').handler({ projectKey: 'WP' }));
    expect(list.workflows[0]).toMatchObject({ name: '개발', manualStart: true, assignedStart: false });
    expect(list.workflows[1]).not.toHaveProperty('manualStart');
  });

  it('getWorkflow_list_and_detail: 이름 없으면 목록, 이름 있으면 상세(게시한 사람은 username·name 만)', async () => {
    const c = mockClient();
    c.listWorkflows.mockResolvedValue([{ ...wf(5, '개발', true, 2), draftChanged: true }, wf(6, '버그', false, null)]);
    const list = out(await tool(c, 'get_workflow').handler({ projectKey: 'WP' }));
    expect(c.listWorkflows).toHaveBeenCalledWith('WP');
    expect(list).toEqual({
      workflows: [
        { name: '개발', enabled: true, activeVersionNo: 2, draftChanged: true },
        { name: '버그', enabled: false, activeVersionNo: null, draftChanged: false },
      ],
    });

    c.getWorkflow.mockResolvedValueOnce(detail({ draftProblems: [problem('WARNING', 4, 'UNUSED')] }));
    c.getWorkflowVersionYaml.mockResolvedValueOnce('name: 개발 게시본\n');
    const body = out(await tool(c, 'get_workflow').handler({ projectKey: 'WP', name: '개발' }));
    expect(c.getWorkflow).toHaveBeenCalledWith(5);
    expect(c.getWorkflowVersionYaml).toHaveBeenCalledWith(5, 2);
    expect(body).toEqual({
      name: '개발',
      enabled: true,
      activeVersionNo: 2,
      publishedAt: '2026-11-20T00:00:00Z',
      publishedBy: { username: 'kim', name: '김개발' },
      draftYaml: 'name: 개발\n',
      draftUpdatedAt: '2026-11-22T00:00:00Z',
      draftProblems: ['4:3 [WARNING UNUSED] UNUSED 문제'],
      publishedYaml: 'name: 개발 게시본\n',
    });
    expect(JSON.stringify(body)).not.toMatch(/"id":/);
  });

  it('초안이 게시본과 같으면 publishedYaml 을 붙이지 않는다(대소문자 무시로 찾는다)', async () => {
    const c = mockClient();
    c.listWorkflows.mockResolvedValue([wf(5, 'Dev', true, 2)]);
    c.getWorkflow.mockResolvedValueOnce(detail({ name: 'Dev' }));
    c.getWorkflowVersionYaml.mockResolvedValueOnce('name: 개발\n');
    const body = out(await tool(c, 'get_workflow').handler({ projectKey: 'WP', name: 'dev' }));
    expect(c.getWorkflowVersionYaml).toHaveBeenCalledWith(5, 2);
    expect(body).not.toHaveProperty('publishedYaml');
  });

  it('getWorkflow_staleListDraftChanged_decidesFromDetail: 목록이 초안 같음이라 해도 상세 초안이 게시본과 다르면 publishedYaml 을 싣는다', async () => {
    const c = mockClient();
    // 목록을 읽은 뒤 그사이 누가 초안을 바꿨다 — 목록 draftChanged 는 false 지만 상세 draftYaml 은 게시본과 다르다.
    c.listWorkflows.mockResolvedValue([wf(5, '개발', true, 2)]);
    c.getWorkflow.mockResolvedValueOnce(detail({ draftYaml: 'name: 개발 새 초안\n' }));
    c.getWorkflowVersionYaml.mockResolvedValueOnce('name: 개발\n');
    const body = out(await tool(c, 'get_workflow').handler({ projectKey: 'WP', name: '개발' }));
    expect(body).toMatchObject({ draftYaml: 'name: 개발 새 초안\n', publishedYaml: 'name: 개발\n' });
  });

  it('getWorkflow_publishedYaml_usesDetailActiveVersion: 목록을 읽은 뒤 그사이 게시돼도 상세의 activeVersion.no 버전 YAML 을 읽는다', async () => {
    const c = mockClient();
    // 목록은 2번이 활성이라 했지만 상세를 읽을 때는 3번이 게시돼 있다.
    c.listWorkflows.mockResolvedValue([{ ...wf(5, '개발', true, 2), draftChanged: true }]);
    c.getWorkflow.mockResolvedValueOnce(detail({ activeVersion: { no: 3, createdAt: '2026-11-23T00:00:00Z', createdBy: null } }));
    c.getWorkflowVersionYaml.mockResolvedValueOnce('name: 개발 3판\n');
    const body = out(await tool(c, 'get_workflow').handler({ projectKey: 'WP', name: '개발' }));
    expect(c.getWorkflowVersionYaml).toHaveBeenCalledWith(5, 3);
    expect(body).toMatchObject({ activeVersionNo: 3, publishedYaml: 'name: 개발 3판\n' });
  });

  it('게시한 적 없으면 activeVersionNo·publishedAt·publishedBy 가 null 이다', async () => {
    const c = mockClient();
    c.listWorkflows.mockResolvedValue([{ ...wf(5, '개발', true, null), draftChanged: true }]);
    c.getWorkflow.mockResolvedValueOnce(detail({ activeVersion: null }));
    const body = out(await tool(c, 'get_workflow').handler({ projectKey: 'WP', name: '개발' }));
    expect(body).toMatchObject({ activeVersionNo: null, publishedAt: null, publishedBy: null });
    expect(body).not.toHaveProperty('publishedYaml');
    expect(c.getWorkflowVersionYaml).not.toHaveBeenCalled();
  });
});

describe('validate_workflow', () => {
  it('validateWorkflow_okWhenOnlyWarnings: 경고만 있으면 ok, 오류가 하나라도 있으면 ok 가 아니다', async () => {
    const c = mockClient();
    c.validateWorkflow.mockResolvedValueOnce({ problems: [problem('WARNING', 2, 'UNUSED')] });
    const ok = out(await tool(c, 'validate_workflow').handler({ projectKey: 'WP', yaml: 'a: 1' }));
    expect(c.validateWorkflow).toHaveBeenCalledWith('WP', 'a: 1');
    expect(ok).toEqual({ ok: true, problems: ['2:3 [WARNING UNUSED] UNUSED 문제'] });

    c.validateWorkflow.mockResolvedValueOnce({ problems: [problem('ERROR', 7, 'BAD', 'dev')] });
    const bad = out(await tool(c, 'validate_workflow').handler({ projectKey: 'WP', yaml: 'a: 1' }));
    expect(bad).toEqual({ ok: false, problems: ['7:3 [ERROR BAD] BAD 문제 (노드 dev)'] });
  });

  // WP-2186 리뷰: 기존 워크플로우면 workflowId 를 실어 게시본의 라벨 참조로 판정하게 한다(웹 저장·게시와 같은 결과).
  it('입력 name 으로 기존 워크플로우를 찾으면 workflowId 를 함께 보낸다', async () => {
    const c = mockClient();
    c.listWorkflows.mockResolvedValueOnce([wf(5, '개발', true, 2), wf(6, '버그', true, 1)]);
    c.validateWorkflow.mockResolvedValueOnce({ problems: [] });
    await tool(c, 'validate_workflow').handler({ projectKey: 'WP', name: '버그', yaml: 'name: 개발\n' });
    expect(c.listWorkflows).toHaveBeenCalledWith('WP');
    expect(c.validateWorkflow).toHaveBeenCalledWith('WP', 'name: 개발\n', 6);
  });

  // WP-2186 리뷰 후속: 이미 있는 워크플로우면 name 을 꼭 넘기라고 입력 설명이 알린다 — 없으면 새 워크플로우로 검사한다.
  it('도구 설명이 이미 있는 워크플로우면 name 을 넘기라고 알린다', () => {
    expect(tool(mockClient(), 'validate_workflow').description).toContain('Pass name if saved, else checked as new.');
  });

  // WP-2186 리뷰 후속: YAML 의 name 은 쓰지 않는다(도구 설명) — 명시한 name 인자로만 기존 워크플로우를 찾는다.
  it('입력 name 이 없으면 YAML 의 name 이 기존 워크플로우와 같아도 찾지 않고 프로젝트만 보낸다', async () => {
    const c = mockClient();
    c.listWorkflows.mockResolvedValue([wf(5, 'Dev Flow', true, 2)]);
    c.validateWorkflow.mockResolvedValueOnce({ problems: [] });
    const yaml = 'schema: genia/workflow@1\nname: Dev Flow\nstart: []\n';
    await tool(c, 'validate_workflow').handler({ projectKey: 'WP', yaml });
    expect(c.listWorkflows).not.toHaveBeenCalled();
    expect(c.validateWorkflow).toHaveBeenCalledWith('WP', yaml);
  });

  it('이름이 없거나 못 찾거나 모호하면 프로젝트만 보낸다', async () => {
    const c = mockClient();
    c.validateWorkflow.mockResolvedValue({ problems: [] });
    c.listWorkflows.mockResolvedValue([wf(1, 'dev', true, 1), wf(2, 'Dev', true, 1)]);
    await tool(c, 'validate_workflow').handler({ projectKey: 'WP', name: '새 흐름', yaml: 'a: 1' });
    expect(c.validateWorkflow).toHaveBeenLastCalledWith('WP', 'a: 1');
    await tool(c, 'validate_workflow').handler({ projectKey: 'WP', name: 'DEV', yaml: 'a: 1' });
    expect(c.validateWorkflow).toHaveBeenLastCalledWith('WP', 'a: 1');
    c.listWorkflows.mockClear();
    await tool(c, 'validate_workflow').handler({ projectKey: 'WP', yaml: 'a: 1' });
    expect(c.listWorkflows).not.toHaveBeenCalled();
    expect(c.validateWorkflow).toHaveBeenLastCalledWith('WP', 'a: 1');
  });
});

describe('recover_issue_workflow MIGRATE (WP-2490)', () => {
  it('recover_issue_workflow MIGRATE calls migrate endpoint', async () => {
    const c = mockClient();
    const body = out(await tool(c, 'recover_issue_workflow').handler({ issueKey: 'WP-7', action: 'MIGRATE', expectedRevision: 3, dryRun: true, toNode: 'x', comment: 'c', confirmIrreversible: true }));
    expect(c.migrateIssueWorkflow).toHaveBeenCalledWith('WP-7', { expectedRevision: 3, dryRun: true });
    expect(c.recoverIssueWorkflow).not.toHaveBeenCalled();
    expect(body).toMatchObject({ fromVersionNo: 1, toVersionNo: 2, dryRun: true, migrated: false });
    // 다른 조치와 같은 뷰 칸(runId 등)이 함께 실린다.
    expect(body.runId).toBe(runningView.runId);
  });

  it('dryRun 을 안 주면 본문에 싣지 않는다', async () => {
    const c = mockClient();
    await tool(c, 'recover_issue_workflow').handler({ issueKey: 'WP-7', action: 'MIGRATE', expectedRevision: 3 });
    expect(c.migrateIssueWorkflow).toHaveBeenCalledWith('WP-7', { expectedRevision: 3 });
  });

  it('recover_issue_workflow MIGRATE surfaces reasons on 422', async () => {
    const c = mockClient();
    const err = apiError(422, { code: 'WORKFLOW_MIGRATE_INCOMPATIBLE', reasons: [{ code: 'CURRENT_NODE_MISSING', nodeKey: 'dev', label: '개발', message: '없음' }] }, '옮길 수 없습니다');
    c.migrateIssueWorkflow.mockRejectedValueOnce(err);
    const text = await errorText(tool(c, 'recover_issue_workflow').handler({ issueKey: 'WP-7', action: 'MIGRATE', expectedRevision: 3 }));
    expect(text).toContain('WORKFLOW_MIGRATE_INCOMPATIBLE');
    expect(text).toContain('CURRENT_NODE_MISSING');
  });
});

describe('update_workflow', () => {
  it('update_workflow migrateRuns dryRun only', async () => {
    const c = mockClient();
    c.listWorkflows.mockResolvedValue([wf(5, '개발', true, 2)]);
    const body = out(await tool(c, 'update_workflow').handler({ projectKey: 'WP', name: '개발', migrateRuns: { dryRun: true } }));
    expect(c.migrateWorkflowRuns).toHaveBeenCalledWith(5, { dryRun: true });
    expect(body.migrateRuns.rejected[0].reasons[0].code).toBe('CURRENT_NODE_MISSING');
    expect(c.saveWorkflowDraft).not.toHaveBeenCalled();
    expect(c.createWorkflow).not.toHaveBeenCalled();
  });

  it('migrateRuns 만 주면서 publish 를 주면 거절하고 아무것도 부르지 않는다', async () => {
    const c = mockClient();
    c.listWorkflows.mockResolvedValue([wf(5, '개발', true, 2)]);
    await expect(tool(c, 'update_workflow').handler({ projectKey: 'WP', name: '개발', publish: true, migrateRuns: { dryRun: true } })).rejects.toThrow(/publish/);
    await expect(tool(c, 'update_workflow').handler({ projectKey: 'WP', name: '개발', confirmShrink: true, migrateRuns: { dryRun: true } })).rejects.toThrow();
    expect(c.migrateWorkflowRuns).not.toHaveBeenCalled();
    expect(c.publishWorkflow).not.toHaveBeenCalled();
    expect(c.saveWorkflowDraft).not.toHaveBeenCalled();
  });

  it('migrateRuns 만 주고 이름이 없으면 만들지 않고 던진다', async () => {
    const c = mockClient();
    c.listWorkflows.mockResolvedValue([]);
    await expect(tool(c, 'update_workflow').handler({ projectKey: 'WP', name: '없음', migrateRuns: { dryRun: true } })).rejects.toThrow();
    expect(c.createWorkflow).not.toHaveBeenCalled();
    expect(c.migrateWorkflowRuns).not.toHaveBeenCalled();
  });

  it('update_workflow publish + migrateRuns', async () => {
    const c = mockClient();
    c.listWorkflows.mockResolvedValue([wf(5, '개발', true, 2)]);
    c.saveWorkflowDraft.mockResolvedValueOnce({ draftUpdatedAt: 't', problems: [] });
    c.publishWorkflow.mockResolvedValueOnce({ versionNo: 3, runningRunsOnOlderVersions: 1 });
    const body = out(await tool(c, 'update_workflow').handler({ projectKey: 'WP', name: '개발', yaml: 'y', publish: true, migrateRuns: { dryRun: false, fromVersionNo: 2 } }));
    expect(c.migrateWorkflowRuns).toHaveBeenCalledWith(5, { dryRun: false, fromVersionNo: 2 });
    expect(c.publishWorkflow.mock.invocationCallOrder[0]).toBeLessThan(c.migrateWorkflowRuns.mock.invocationCallOrder[0]);
    expect(body.published).toBe(true);
    expect(body.migrateRuns.toVersionNo).toBe(2);
  });

  it('저장과 함께 migrateRuns 를 주면서 publish 가 없으면 거절하고 아무것도 부르지 않는다', async () => {
    const c = mockClient();
    c.listWorkflows.mockResolvedValue([wf(5, '개발', true, 2)]);
    await expect(tool(c, 'update_workflow').handler({ projectKey: 'WP', name: '개발', yaml: 'y', migrateRuns: { dryRun: false } })).rejects.toThrow(/publish/);
    expect(c.saveWorkflowDraft).not.toHaveBeenCalled();
    expect(c.migrateWorkflowRuns).not.toHaveBeenCalled();
  });

  it('edits 에 시각이 없고 migrateRuns 에 publish 도 없으면 두 이유를 함께 알린다', async () => {
    const c = mockClient();
    const p = tool(c, 'update_workflow').handler({ projectKey: 'WP', name: '개발', edits: [{ op: 'replace', oldString: 'a', newString: 'b' }], migrateRuns: { dryRun: false } });
    await expect(p).rejects.toThrow(/expectedDraftUpdatedAt/);
    await expect(p).rejects.toThrow(/publish: true/);
  });

  it('오류 problems 로 게시가 막히면 migrateRuns 를 부르지 않고 건너뛴 이유를 알린다', async () => {
    const c = mockClient();
    c.listWorkflows.mockResolvedValue([wf(5, '개발', true, 2)]);
    c.saveWorkflowDraft.mockResolvedValueOnce({ draftUpdatedAt: 't', problems: [{ severity: 'ERROR', code: 'X', message: 'm', line: 1, column: 1 }] });
    const body = out(await tool(c, 'update_workflow').handler({ projectKey: 'WP', name: '개발', yaml: 'y', publish: true, migrateRuns: { dryRun: false } }));
    expect(c.migrateWorkflowRuns).not.toHaveBeenCalled();
    expect(body.published).toBe(false);
    expect(body.migrateRunsSkipped).toEqual(expect.any(String));
  });
  it('saveWorkflow_errors_listLineNumbers: 저장 응답의 문제를 줄 번호와 함께 보인다', async () => {
    const c = mockClient();
    c.listWorkflows.mockResolvedValue([wf(5, '개발', true, 2)]);
    c.saveWorkflowDraft.mockResolvedValueOnce({
      draftUpdatedAt: 't',
      problems: [{ line: 12, column: 3, severity: 'ERROR', code: 'UNKNOWN_NODE', message: '없는 노드입니다', nodeKey: 'dev' }],
    });
    const text = resultText((await tool(c, 'update_workflow').handler({ projectKey: 'WP', name: '개발', yaml: 'y' })) as never);
    expect(text).toContain('12:3 [ERROR UNKNOWN_NODE]');
    expect(JSON.parse(text)).toEqual({
      saved: true,
      created: false,
      draftUpdatedAt: 't',
      problems: ['12:3 [ERROR UNKNOWN_NODE] 없는 노드입니다 (노드 dev)'],
    });
  });

  it('update_existing_savesDraft: 있는 이름이면(대소문자 무시) 초안을 저장하고 만들지 않는다', async () => {
    const c = mockClient();
    c.listWorkflows.mockResolvedValue([wf(5, 'Dev', true, 2)]);
    c.saveWorkflowDraft.mockResolvedValueOnce({ draftUpdatedAt: 't', problems: [] });
    const body = out(await tool(c, 'update_workflow').handler({ projectKey: 'WP', name: 'dev', yaml: 'y' }));
    expect(c.saveWorkflowDraft).toHaveBeenCalledWith(5, 'y', undefined);
    expect(c.createWorkflow).not.toHaveBeenCalled();
    expect(c.publishWorkflow).not.toHaveBeenCalled();
    // yaml 저장 응답에도 다음 edits 에 되보낼 draftUpdatedAt 을 싣는다(WP-2232).
    expect(body).toEqual({ saved: true, created: false, draftUpdatedAt: 't', problems: [] });
  });

  it('update_expectedDraftUpdatedAt_forwarded: 주면 초안 저장에 넘기고, 그사이 바뀌어 409 WORKFLOW_DRAFT_CONFLICT 면 그대로 던진다', async () => {
    const c = mockClient();
    c.listWorkflows.mockResolvedValue([wf(5, '개발', true, 2)]);
    c.saveWorkflowDraft.mockResolvedValueOnce({ draftUpdatedAt: 't2', problems: [] });
    await tool(c, 'update_workflow').handler({ projectKey: 'WP', name: '개발', yaml: 'y', expectedDraftUpdatedAt: '2026-11-22T00:00:00Z' });
    expect(c.saveWorkflowDraft).toHaveBeenCalledWith(5, 'y', '2026-11-22T00:00:00Z');

    const err = apiError(409, { code: 'WORKFLOW_DRAFT_CONFLICT' }, '그사이 초안이 바뀌었습니다.');
    c.saveWorkflowDraft.mockRejectedValueOnce(err);
    await expect(
      tool(c, 'update_workflow').handler({ projectKey: 'WP', name: '개발', yaml: 'y', expectedDraftUpdatedAt: 'old', publish: true }),
    ).rejects.toBe(err);
    expect(c.publishWorkflow).not.toHaveBeenCalled();
  });

  it('update_newName_createsThenPublishes: 새 이름이면 만들고 publish 면 게시한다', async () => {
    const c = mockClient();
    c.listWorkflows.mockResolvedValue([wf(5, '개발', true, 2)]);
    c.createWorkflow.mockResolvedValueOnce(detail({ id: 8, name: '버그', activeVersion: null, draftProblems: [problem('WARNING', 1, 'UNUSED')] }));
    c.publishWorkflow.mockResolvedValueOnce({ versionNo: 1, runningRunsOnOlderVersions: 0 });
    const body = out(await tool(c, 'update_workflow').handler({ projectKey: 'WP', name: '버그', yaml: 'y', publish: true }));
    expect(c.createWorkflow).toHaveBeenCalledWith('WP', '버그', 'y');
    expect(c.saveWorkflowDraft).not.toHaveBeenCalled();
    expect(c.publishWorkflow).toHaveBeenCalledWith(8, '2026-11-22T00:00:00Z');
    expect(body).toEqual({
      saved: true,
      created: true,
      draftUpdatedAt: '2026-11-22T00:00:00Z',
      published: true,
      versionNo: 1,
      runningRunsOnOlderVersions: 0,
      problems: ['1:3 [WARNING UNUSED] UNUSED 문제'],
    });
  });

  it('update_existingPublish_forwardsDraftUpdatedAt: 저장 응답의 draftUpdatedAt 을 게시의 expectedDraftUpdatedAt 으로 넘긴다', async () => {
    const c = mockClient();
    c.listWorkflows.mockResolvedValue([wf(5, '개발', true, 2)]);
    c.saveWorkflowDraft.mockResolvedValueOnce({ draftUpdatedAt: '2026-11-23T01:02:03Z', problems: [] });
    c.publishWorkflow.mockResolvedValueOnce({ versionNo: 3, runningRunsOnOlderVersions: 0 });
    await tool(c, 'update_workflow').handler({ projectKey: 'WP', name: '개발', yaml: 'y', publish: true });
    expect(c.publishWorkflow).toHaveBeenCalledWith(5, '2026-11-23T01:02:03Z');
  });

  it('update_publishDraftConflict409_passesThrough: 게시가 409 WORKFLOW_DRAFT_CONFLICT 면 그대로 던진다', async () => {
    const c = mockClient();
    c.listWorkflows.mockResolvedValue([wf(5, '개발', true, 2)]);
    c.saveWorkflowDraft.mockResolvedValueOnce({ draftUpdatedAt: 't', problems: [] });
    const err = apiError(409, { code: 'WORKFLOW_DRAFT_CONFLICT' }, '그사이 초안이 바뀌었습니다.');
    c.publishWorkflow.mockRejectedValueOnce(err);
    await expect(tool(c, 'update_workflow').handler({ projectKey: 'WP', name: '개발', yaml: 'y', publish: true })).rejects.toBe(err);
  });

  it('update_publishWithErrors_skipsPublish: 오류가 있으면 저장만 하고 게시를 부르지 않는다', async () => {
    const c = mockClient();
    c.listWorkflows.mockResolvedValue([wf(5, '개발', true, 2)]);
    c.saveWorkflowDraft.mockResolvedValueOnce({ draftUpdatedAt: 't', problems: [problem('ERROR', 3, 'BAD')] });
    const body = out(await tool(c, 'update_workflow').handler({ projectKey: 'WP', name: '개발', yaml: 'y', publish: true }));
    expect(c.publishWorkflow).not.toHaveBeenCalled();
    expect(body).toEqual({
      saved: true,
      created: false,
      draftUpdatedAt: 't',
      published: false,
      reason: '오류가 있어 게시하지 않았습니다.',
      problems: ['3:3 [ERROR BAD] BAD 문제'],
    });
  });

  it('update_publishRejected422_listsProblems: 게시가 422 WORKFLOW_INVALID 면 문제 줄을 오류 문장에 붙인다', async () => {
    const c = mockClient();
    c.listWorkflows.mockResolvedValue([wf(5, '개발', true, 2)]);
    c.saveWorkflowDraft.mockResolvedValueOnce({ draftUpdatedAt: 't', problems: [] });
    const err = apiError(422, { code: 'WORKFLOW_INVALID' }, '워크플로우에 오류가 있습니다.');
    err.response.data.problems = [problem('ERROR', 9, 'ROLE_EMPTY', 'review')] as never;
    c.publishWorkflow.mockRejectedValueOnce(err);
    const text = await errorText(tool(c, 'update_workflow').handler({ projectKey: 'WP', name: '개발', yaml: 'y', publish: true }));
    expect(text).toContain('422');
    expect(text).toContain('WORKFLOW_INVALID');
    expect(text).toContain('워크플로우에 오류가 있습니다.');
    expect(text).toContain('9:3 [ERROR ROLE_EMPTY] ROLE_EMPTY 문제 (노드 review)');
  });

  it('게시의 다른 오류(403 등)는 그대로 던진다', async () => {
    const c = mockClient();
    c.listWorkflows.mockResolvedValue([wf(5, '개발', true, 2)]);
    c.saveWorkflowDraft.mockResolvedValueOnce({ draftUpdatedAt: 't', problems: [] });
    const err = apiError(403, { code: 'FORBIDDEN' });
    c.publishWorkflow.mockRejectedValueOnce(err);
    await expect(tool(c, 'update_workflow').handler({ projectKey: 'WP', name: '개발', yaml: 'y', publish: true })).rejects.toBe(err);
  });

  it('update_expectedDraftUpdatedAt_unknownName_rejects: 본 초안 시각을 줬는데 이름이 없으면 새로 만들지 않고 거절한다', async () => {
    const c = mockClient();
    c.listWorkflows.mockResolvedValue([wf(5, '개발', true, 2)]);
    await expect(
      tool(c, 'update_workflow').handler({ projectKey: 'WP', name: '개발2', yaml: 'y', expectedDraftUpdatedAt: '2026-11-22T00:00:00Z', publish: true }),
    ).rejects.toThrow('이름 개발2 의 워크플로우가 없습니다 — get_workflow 로 이름을 확인하세요 (있는 것: 개발)');
    expect(c.createWorkflow).not.toHaveBeenCalled();
    expect(c.saveWorkflowDraft).not.toHaveBeenCalled();
    expect(c.publishWorkflow).not.toHaveBeenCalled();
  });

  it('워크플로우가 하나도 없으면 「있는 것: 없음」으로 알린다', async () => {
    const c = mockClient();
    await expect(
      tool(c, 'update_workflow').handler({ projectKey: 'WP', name: '개발', yaml: 'y', expectedDraftUpdatedAt: 't' }),
    ).rejects.toThrow('(있는 것: 없음)');
  });

  it('대소문자만 다른 여럿과 겹치면 새로 만들지 않고 거절한다', async () => {
    const c = mockClient();
    c.listWorkflows.mockResolvedValue([wf(1, 'dev', true, 1), wf(2, 'DEV', true, 1)]);
    await expect(tool(c, 'update_workflow').handler({ projectKey: 'WP', name: 'Dev', yaml: 'y' })).rejects.toThrow(/dev, DEV/);
    expect(c.createWorkflow).not.toHaveBeenCalled();
    expect(c.saveWorkflowDraft).not.toHaveBeenCalled();
  });
});

describe('get_workflow 부분 읽기(WP-2232)', () => {
  /** Task 1 모듈 테스트와 같은 합성 픽스처 — 주석·빈 줄·블록 스칼라·흐름 맵이 섞여 있다. */
  const sample = readFileSync(new URL('./__fixtures__/edits-sample.yaml', import.meta.url), 'utf8');

  it('get_workflow outline: 구역·노드별 「path a–b」 줄과 draftUpdatedAt 만 싣고 초안 YAML 은 싣지 않는다', async () => {
    const c = mockClient();
    c.listWorkflows.mockResolvedValue([wf(5, '개발', true, 2)]);
    c.getWorkflow.mockResolvedValueOnce(detail({ draftYaml: sample, draftUpdatedAt: 'T1' }));
    const body = out(await tool(c, 'get_workflow').handler({ projectKey: 'WP', name: '개발', outline: true }));
    expect(Object.keys(body).sort()).toEqual(['draftUpdatedAt', 'name', 'outline']);
    expect(body).toMatchObject({ name: '개발', draftUpdatedAt: 'T1' });
    expect(body.outline).toContain('nodes.develop 14–20');
    expect(body.outline).toContain('nodes.done 27–27');
    for (const line of body.outline) expect(line).toMatch(/^\S+ \d+–\d+$/);
    expect(body).not.toHaveProperty('draftYaml');
    // 부분 읽기는 게시본을 싣지 않으므로 게시본 YAML 을 부르지 않는다.
    expect(c.getWorkflowVersionYaml).not.toHaveBeenCalled();
  });

  it('get_workflow path: 블록 원문·시작 줄·draftUpdatedAt 을 싣고, 없는 path 는 형제 key 와 함께 거절한다', async () => {
    const c = mockClient();
    c.listWorkflows.mockResolvedValue([wf(5, '개발', true, 2)]);
    c.getWorkflow.mockResolvedValue(detail({ draftYaml: sample, draftUpdatedAt: 'T1' }));
    const body = out(await tool(c, 'get_workflow').handler({ projectKey: 'WP', name: '개발', path: 'nodes.develop.instructions' }));
    expect(body).toEqual({
      name: '개발',
      draftUpdatedAt: 'T1',
      path: 'nodes.develop.instructions',
      startLine: 18,
      text: '    instructions: |\n      첫 줄 지시\n      둘째 줄 지시',
    });
    expect(body).not.toHaveProperty('draftYaml');

    const rejected = tool(c, 'get_workflow').handler({ projectKey: 'WP', name: '개발', path: 'nodes.nope' });
    await expect(rejected).rejects.toThrow(/start, develop, review, done/);
  });

  it('get_workflow outline+path 함께는 거절', async () => {
    const c = mockClient();
    await expect(
      tool(c, 'get_workflow').handler({ projectKey: 'WP', name: '개발', outline: true, path: 'nodes.develop' }),
    ).rejects.toThrow('outline 과 path 는 함께 줄 수 없습니다');
    expect(c.listWorkflows).not.toHaveBeenCalled();
  });

  it('name 없이 outline 은 거절', async () => {
    const c = mockClient();
    await expect(tool(c, 'get_workflow').handler({ projectKey: 'WP', outline: true })).rejects.toThrow('name');
    await expect(tool(c, 'get_workflow').handler({ projectKey: 'WP', path: 'nodes' })).rejects.toThrow('name');
    expect(c.listWorkflows).not.toHaveBeenCalled();
  });

  it('outline:false 는 「주지 않음」이라 path 와 함께 줘도 path 로 읽는다', async () => {
    const c = mockClient();
    c.listWorkflows.mockResolvedValue([wf(5, '개발', true, 2)]);
    c.getWorkflow.mockResolvedValueOnce(detail({ draftYaml: sample }));
    const body = out(await tool(c, 'get_workflow').handler({ projectKey: 'WP', name: '개발', outline: false, path: 'schema' }));
    expect(body).toMatchObject({ path: 'schema', startLine: 2, text: 'schema: 1' });
  });
});

// WP-3326: newName 은 이름만 바꾸는 갈래 — 저장·게시·만들기와 섞이지 않는다.
describe('update_workflow newName(WP-3326)', () => {
  /** 이름을 바꾸는 갈래에서 불리면 안 되는 쓰기 호출들이 모두 0 인지 확인한다. */
  const expectNoOtherWrites = (c: Client) => {
    expect(c.saveWorkflowDraft).not.toHaveBeenCalled();
    expect(c.createWorkflow).not.toHaveBeenCalled();
    expect(c.publishWorkflow).not.toHaveBeenCalled();
    expect(c.migrateWorkflowRuns).not.toHaveBeenCalled();
    expect(c.updateWorkflowAssignments).not.toHaveBeenCalled();
  };
  const listed = () => {
    const c = mockClient();
    c.listWorkflows.mockResolvedValue([wf(5, '개발', true, 2)]);
    c.renameWorkflow.mockResolvedValue({ ...detail(), name: '개발 흐름' });
    return c;
  };
  const rename = (c: Client, extra: Record<string, unknown> = {}) =>
    tool(c, 'update_workflow').handler({ projectKey: 'WP', name: '개발', newName: ' 개발 흐름 ', ...extra });
  /** 함께 줄 수 없는 칸과 그럴듯한 값. */
  const others: [string, unknown][] = [
    ['yaml', 'y'],
    ['fileId', 9],
    ['edits', [{ op: 'remove', path: 'nodes.a' }]],
    ['publish', true],
    ['assignments', [{ kind: 'ROLE', key: 'developer', usernames: [] }]],
    ['renames', [{ kind: 'ROLE', from: 'a', to: 'b' }]],
    ['migrateRuns', { dryRun: true }],
    ['confirmShrink', true],
    ['expectedDraftUpdatedAt', '2026-11-22T00:00:00Z'],
  ];

  it('이름만 바꾸고 저장·게시·만들기를 부르지 않는다', async () => {
    const c = listed();
    expect(out(await rename(c))).toEqual({ renamed: true, name: '개발 흐름', previousName: '개발' });
    expect(c.renameWorkflow).toHaveBeenCalledWith(5, '개발 흐름');
    expectNoOtherWrites(c);
  });

  it.each(others)('다른 칸(%s)과 함께 주면 그 칸 이름을 담아 거절하고 아무것도 부르지 않는다', async (field, value) => {
    const c = listed();
    const err = await rename(c, { [field]: value }).then(
      () => { throw new Error('거절해야 한다'); },
      (e: { issues: { message: string }[] }) => e,
    );
    // newName 한 문장만 나온다 — 「yaml 필요」·「edits 에는 시각 필요」 같은 저장 갈래 문구가 섞이지 않는다.
    expect(err.issues.map((i) => i.message)).toEqual([`newName 은 이름만 바꿉니다 — ${field} 와(과) 함께 줄 수 없습니다. 따로 보내세요.`]);
    expect(c.listWorkflows).not.toHaveBeenCalled();
    expect(c.renameWorkflow).not.toHaveBeenCalled();
  });

  it('쓰지 않는 칸이 null 이면 받는다', async () => {
    const c = listed();
    const nulls = Object.fromEntries(others.map(([field]) => [field, null]));
    expect(out(await rename(c, nulls)).renamed).toBe(true);
    expect(c.renameWorkflow).toHaveBeenCalledWith(5, '개발 흐름');
  });

  it('publish·confirmShrink 가 기본값 false 면 받는다', async () => {
    const c = listed();
    expect(out(await rename(c, { publish: false, confirmShrink: false })).renamed).toBe(true);
    expect(c.renameWorkflow).toHaveBeenCalledWith(5, '개발 흐름');
    expectNoOtherWrites(c);
  });

  it('없는 이름이면 만들지 않고 있는 이름을 알린다', async () => {
    const c = listed();
    await expect(rename(c, { name: '없음' })).rejects.toThrow('이름 없음 의 워크플로우가 없습니다 — get_workflow 로 이름을 확인하세요 (있는 것: 개발)');
    expect(c.renameWorkflow).not.toHaveBeenCalled();
    expectNoOtherWrites(c);
  });

  it('대소문자만 다른 여럿이면 거절한다', async () => {
    const c = listed();
    c.listWorkflows.mockResolvedValue([wf(5, 'dev', true, 2), wf(6, 'DEV', true, 2)]);
    await expect(rename(c, { name: 'Dev' })).rejects.toThrow(/dev, DEV/);
    expect(c.renameWorkflow).not.toHaveBeenCalled();
  });

  it('서버 WORKFLOW_NAME_TAKEN 은 그대로 던진다', async () => {
    const c = listed();
    const err = apiError(400, { code: 'WORKFLOW_NAME_TAKEN' });
    c.renameWorkflow.mockRejectedValue(err);
    await expect(rename(c)).rejects.toBe(err);
  });

  it('101자는 스키마가 거절하고 100자는 받는다', async () => {
    const c = listed();
    await expect(rename(c, { newName: 'a'.repeat(101) })).rejects.toThrow();
    expect(c.renameWorkflow).not.toHaveBeenCalled();
    await rename(c, { newName: 'a'.repeat(100) });
    expect(c.renameWorkflow).toHaveBeenCalledWith(5, 'a'.repeat(100));
  });

  it('도구 설명이 newName 을 안내한다', () => {
    expect(tool(mockClient(), 'update_workflow').description).toContain('newName');
  });
});

describe('update_workflow edits(WP-2232)', () => {
  const draft = 'nodes:\n  a: { type: start }\n  b:\n    name: 옛\n';
  const T0 = '2026-12-01T00:00:00Z';
  const T1 = '2026-12-01T00:01:00Z';
  const edit = { op: 'replace', oldString: '옛', newString: '새' };

  /** 이름 flow(id 7)의 초안이 draft·시각 at 인 클라이언트. */
  function editsClient(at = T0) {
    const c = mockClient();
    c.listWorkflows.mockResolvedValue([wf(7, 'flow', true, 1)]);
    c.getWorkflow.mockResolvedValue(detail({ id: 7, name: 'flow', draftYaml: draft, draftUpdatedAt: at }));
    c.saveWorkflowDraft.mockResolvedValue({ draftUpdatedAt: T1, problems: [] });
    return c;
  }

  it('edits 로 한 줄 바꿔 저장', async () => {
    const c = editsClient();
    const body = out(
      await tool(c, 'update_workflow').handler({ projectKey: 'WP', name: 'flow', edits: [edit], expectedDraftUpdatedAt: T0 }),
    );
    expect(c.saveWorkflowDraft).toHaveBeenCalledWith(7, 'nodes:\n  a: { type: start }\n  b:\n    name: 새\n', T0);
    expect(body).toMatchObject({ saved: true, created: false, draftUpdatedAt: T1, problems: [] });
    expect(body.changed).toHaveLength(1);
    expect(body.changed[0]).toMatchObject({ edit: 0, lines: '4–4' });
    expect(c.createWorkflow).not.toHaveBeenCalled();
  });

  it('edit 항목의 null 칸은 생략으로 받는다(AI 클라이언트가 빈 칸을 null 로 채운다)', async () => {
    const c = editsClient();
    const nullish = { op: 'replace', oldString: '옛', newString: '새', path: null, yaml: null, after: null, replaceAll: null };
    await tool(c, 'update_workflow').handler({ projectKey: 'WP', name: 'flow', edits: [nullish], expectedDraftUpdatedAt: T0 });
    expect(c.saveWorkflowDraft).toHaveBeenCalledWith(7, 'nodes:\n  a: { type: start }\n  b:\n    name: 새\n', T0);
  });

  it('edits 시각이 다르면 저장 안 함 — 같은 순간의 다른 표기는 통과한다', async () => {
    const c = editsClient('2026-12-01T00:05:00Z');
    await expect(
      tool(c, 'update_workflow').handler({ projectKey: 'WP', name: 'flow', edits: [edit], expectedDraftUpdatedAt: T0 }),
    ).rejects.toThrow(/get_workflow 로 다시 읽으세요 — 아무것도 저장하지 않았습니다/);
    expect(c.saveWorkflowDraft).not.toHaveBeenCalled();

    const same = editsClient('2026-12-01T00:00:00.000Z');
    await tool(same, 'update_workflow').handler({ projectKey: 'WP', name: 'flow', edits: [edit], expectedDraftUpdatedAt: T0 });
    // 서버 409 검사에는 호출자가 본 시각을 그대로 넘긴다 — 방금 읽은 서버 시각을 넘기면 그 사이 저장을 서버가 못 잡는다(PR 리뷰 후속).
    expect(same.saveWorkflowDraft).toHaveBeenCalledWith(7, expect.any(String), T0);
  });

  // 밀리초까지만 같고 마이크로초가 다르면 다른 순간이다 — Date.parse 는 밀리초까지만 읽어 같다고 보던 구멍(PR 리뷰 후속).
  it('edits 시각이 마이크로초만 달라도 저장 안 함', async () => {
    const c = editsClient('2026-12-01T00:00:00.123456Z');
    await expect(
      tool(c, 'update_workflow').handler({
        projectKey: 'WP',
        name: 'flow',
        edits: [edit],
        expectedDraftUpdatedAt: '2026-12-01T00:00:00.123Z',
      }),
    ).rejects.toThrow(/get_workflow 로 다시 읽으세요/);
    expect(c.saveWorkflowDraft).not.toHaveBeenCalled();

    const padded = editsClient('2026-12-01T00:00:00.123000Z');
    await tool(padded, 'update_workflow').handler({
      projectKey: 'WP',
      name: 'flow',
      edits: [edit],
      expectedDraftUpdatedAt: '2026-12-01T00:00:00.123Z',
    });
    expect(padded.saveWorkflowDraft).toHaveBeenCalledWith(7, expect.any(String), '2026-12-01T00:00:00.123Z');
  });

  it('edits 실패면 저장 안 함', async () => {
    const c = editsClient();
    await expect(
      tool(c, 'update_workflow').handler({
        projectKey: 'WP',
        name: 'flow',
        edits: [edit, { op: 'replace', oldString: '없는 글', newString: 'x' }],
        expectedDraftUpdatedAt: T0,
      }),
    ).rejects.toThrow(/failedEdit 1: .* — 아무것도 저장하지 않았습니다/);
    await expect(
      tool(c, 'update_workflow').handler({
        projectKey: 'WP',
        name: 'flow',
        edits: [{ op: 'replace', oldString: '없는 글', newString: 'x' }],
        expectedDraftUpdatedAt: T0,
      }),
    ).rejects.toThrow(/failedEdit 0/);
    expect(c.saveWorkflowDraft).not.toHaveBeenCalled();
  });

  it('edits 인데 워크플로우 없으면 거절', async () => {
    const c = editsClient();
    c.listWorkflows.mockResolvedValue([]);
    await expect(
      tool(c, 'update_workflow').handler({ projectKey: 'WP', name: 'flow', edits: [edit], expectedDraftUpdatedAt: T0 }),
    ).rejects.toThrow('이름 flow 의 워크플로우가 없습니다');
    expect(c.createWorkflow).not.toHaveBeenCalled();
    expect(c.saveWorkflowDraft).not.toHaveBeenCalled();
  });

  it.each([
    ['yaml 과 edits 를 함께', { yaml: 'y', edits: [edit], expectedDraftUpdatedAt: T0 }, '함께 줄 수 없습니다'],
    ['yaml·edits 둘 다 없음', {}, '하나가 필요합니다'],
    ['edits 인데 expectedDraftUpdatedAt 없음', { edits: [edit] }, 'expectedDraftUpdatedAt'],
    ['edits 21개', { edits: Array.from({ length: 21 }, () => edit), expectedDraftUpdatedAt: T0 }, 'too_big'],
    ['op 별 필수 칸 없음', { edits: [{ op: 'set', path: 'nodes.b' }], expectedDraftUpdatedAt: T0 }, 'yaml'],
  ])('입력 거절 — %s 이면 서버를 부르지 않는다', async (_label, extra, message) => {
    const c = editsClient();
    await expect(tool(c, 'update_workflow').handler({ projectKey: 'WP', name: 'flow', ...extra })).rejects.toThrow(message);
    expect(c.listWorkflows).not.toHaveBeenCalled();
    expect(c.getWorkflow).not.toHaveBeenCalled();
    expect(c.saveWorkflowDraft).not.toHaveBeenCalled();
  });

  it('edits + publish 는 저장한 새 시각으로 게시한다', async () => {
    const c = editsClient();
    c.publishWorkflow.mockResolvedValueOnce({ versionNo: 2, runningRunsOnOlderVersions: 0 });
    const body = out(
      await tool(c, 'update_workflow').handler({ projectKey: 'WP', name: 'flow', edits: [edit], expectedDraftUpdatedAt: T0, publish: true }),
    );
    expect(c.publishWorkflow).toHaveBeenCalledWith(7, T1);
    expect(body).toMatchObject({ published: true, versionNo: 2, draftUpdatedAt: T1 });
    expect(body.changed).toHaveLength(1);
  });
});

describe('update_workflow yaml 노드 급감 검사(WP-2232)', () => {
  const four = 'nodes:\n  a: { type: start }\n  b: { type: agent }\n  c: { type: agent }\n  d: { type: end }\n';
  const three = 'nodes:\n  a: { type: start }\n  b: { type: agent }\n  d: { type: end }\n';
  const one = 'nodes:\n  b: { type: agent }\n';

  function shrinkClient(draftYaml = four) {
    const c = mockClient();
    c.listWorkflows.mockResolvedValue([wf(7, 'flow', true, 1)]);
    c.getWorkflow.mockResolvedValue(detail({ id: 7, name: 'flow', draftYaml }));
    c.saveWorkflowDraft.mockResolvedValue({ draftUpdatedAt: 't', problems: [] });
    return c;
  }

  it('yaml 로 노드가 크게 줄면 거절', async () => {
    const c = shrinkClient();
    const err = tool(c, 'update_workflow').handler({ projectKey: 'WP', name: 'flow', yaml: one });
    await expect(err).rejects.toThrow('4개 → 1개');
    await expect(tool(c, 'update_workflow').handler({ projectKey: 'WP', name: 'flow', yaml: one })).rejects.toThrow(/edits.*confirmShrink/);
    expect(c.getWorkflow).toHaveBeenCalledWith(7);
    expect(c.saveWorkflowDraft).not.toHaveBeenCalled();
  });

  it('nodes 없이 노드 조각만 보낸 yaml 도 0개로 보고 거절한다', async () => {
    const c = shrinkClient();
    await expect(
      tool(c, 'update_workflow').handler({ projectKey: 'WP', name: 'flow', yaml: 'b:\n  type: agent\n' }),
    ).rejects.toThrow('4개 → 0개');
    expect(c.saveWorkflowDraft).not.toHaveBeenCalled();
  });

  // /code-review 후속: 문법 오류가 남은 전체 yaml 은 노드를 셀 수 없을 뿐 줄어든 것이 아니다 — 저장하고 문제 줄로 알린다.
  it('파싱되지 않는 새 yaml 은 줄어듦 검사를 하지 않고 저장한다', async () => {
    const c = shrinkClient();
    const broken = 'nodes:\n  a: { type: start\n  b: { type: agent }\n';
    await tool(c, 'update_workflow').handler({ projectKey: 'WP', name: 'flow', yaml: broken });
    expect(c.saveWorkflowDraft).toHaveBeenCalledWith(7, broken, undefined);
  });

  it('confirmShrink:true 면 저장', async () => {
    const c = shrinkClient();
    await tool(c, 'update_workflow').handler({ projectKey: 'WP', name: 'flow', yaml: one, confirmShrink: true });
    expect(c.saveWorkflowDraft).toHaveBeenCalledWith(7, one, undefined);
  });

  it('노드 4개 → 3개는 그대로 저장', async () => {
    const c = shrinkClient();
    await tool(c, 'update_workflow').handler({ projectKey: 'WP', name: 'flow', yaml: three });
    expect(c.saveWorkflowDraft).toHaveBeenCalledWith(7, three, undefined);
  });

  it('초안이 파싱 안 되면 줄어듦 검사 없이 저장', async () => {
    const c = shrinkClient('nodes:\n  a: { type: start\n  b: [\n');
    await tool(c, 'update_workflow').handler({ projectKey: 'WP', name: 'flow', yaml: one });
    expect(c.saveWorkflowDraft).toHaveBeenCalledWith(7, one, undefined);
  });

  // edits 도 nodes 를 통째로 set 하면 한 번에 노드가 지워진다 — yaml 과 같은 급감 검사를 건다(PR 리뷰 후속).
  function shrinkEditsClient() {
    const c = shrinkClient();
    c.getWorkflow.mockResolvedValue(detail({ id: 7, name: 'flow', draftYaml: four, draftUpdatedAt: 'T' }));
    return c;
  }
  const setNodes = { op: 'set', path: 'nodes', yaml: 'b: { type: agent }' };

  it('edits 로 노드가 크게 줄면 거절', async () => {
    const c = shrinkEditsClient();
    await expect(
      tool(c, 'update_workflow').handler({ projectKey: 'WP', name: 'flow', edits: [setNodes], expectedDraftUpdatedAt: 'T' }),
    ).rejects.toThrow('edits 로 노드 4개 → 1개 — 의도했다면 confirmShrink: true. 저장하지 않았습니다');
    expect(c.saveWorkflowDraft).not.toHaveBeenCalled();
  });

  it('edits 도 confirmShrink:true 면 저장', async () => {
    const c = shrinkEditsClient();
    await tool(c, 'update_workflow').handler({
      projectKey: 'WP',
      name: 'flow',
      edits: [setNodes],
      expectedDraftUpdatedAt: 'T',
      confirmShrink: true,
    });
    expect(c.saveWorkflowDraft).toHaveBeenCalledWith(7, 'nodes:\n  b: { type: agent }\n', 'T');
  });

  it('edits 로 노드 4개 중 하나 지우기는 그대로 저장', async () => {
    const c = shrinkEditsClient();
    await tool(c, 'update_workflow').handler({
      projectKey: 'WP',
      name: 'flow',
      edits: [{ op: 'remove', path: 'nodes.c' }],
      expectedDraftUpdatedAt: 'T',
    });
    expect(c.saveWorkflowDraft).toHaveBeenCalledWith(7, three, 'T');
  });

  it('새로 만들 때는 줄어듦 검사 없음', async () => {
    const c = shrinkClient();
    c.createWorkflow.mockResolvedValueOnce(detail({ id: 8, name: 'new', activeVersion: null }));
    await tool(c, 'update_workflow').handler({ projectKey: 'WP', name: 'new', yaml: one });
    expect(c.createWorkflow).toHaveBeenCalledWith('WP', 'new', one);
    expect(c.getWorkflow).not.toHaveBeenCalled();
  });
});

describe('공유 워크플로우 스키마', () => {
  it('일정 겹침 설정 overlap 은 세 값의 선택 칸이고 get_workflow 설명에 적는다 (WP-3364)', () => {
    const schema = JSON.parse(readFileSync(new URL('./workflow-schema.json', import.meta.url), 'utf8'));
    expect(schema.$defs.Schedule.properties.overlap.enum).toEqual(['allow', 'skip', 'replace']);
    expect(schema.$defs.Schedule.required).not.toContain('overlap');
    expect(tool(mockClient(), 'get_workflow').description).toContain('overlap');
  });

  it('예약 시각을 줄바꿈 없이 정확히 다섯 글자로 제한한다', () => {
    const schema = JSON.parse(readFileSync(new URL('./workflow-schema.json', import.meta.url), 'utf8'));
    expect(schema.$defs.Schedule.properties.time).toMatchObject({ minLength: 5, maxLength: 5 });
  });

  it('기존 트리거와 일정 및 만들 이슈 양식을 도구 소비자에게 노출한다', () => {
    const schema = JSON.parse(readFileSync(new URL('./workflow-schema.json', import.meta.url), 'utf8'));
    expect(schema.$defs.Trigger.properties.on.enum).toEqual([
      'manual', 'assigned', 'issueCreated', 'labelAdded', 'statusChanged', 'schedule',
    ]);
    expect(schema.$defs.Trigger.properties.schedule.$ref).toBe('#/$defs/Schedule');
    expect(schema.$defs.Schedule.properties.frequency.enum).toEqual(['daily', 'weekly']);
    expect(schema.$defs.Schedule.properties.issueTemplate.$ref).toBe('#/$defs/ScheduledIssueTemplate');
    expect(schema.$defs.ScheduledIssueTemplate.required).toEqual(['title', 'type']);
    expect(Object.keys(schema.$defs.ScheduledIssueTemplate.properties)).toEqual([
      'title', 'type', 'parentIssueKey', 'assigneeUsername',
    ]);
  });
});

// WP-2228: 큰 YAML 을 upload_file 로 올린 fileId 로 넘기는 갈래 — yaml 갈래와 검사·저장 결과가 같다.
describe('validate_workflow·update_workflow 의 fileId 갈래(WP-2228)', () => {
  const BIG = 'a: 1\n'.repeat(30000);

  it('validate_workflow: fileId 면 서버가 읽어 준 내용을 그대로 검사한다', async () => {
    const c = mockClient();
    c.readStagedTextFile.mockResolvedValue({ name: 'x.yaml', content: BIG });
    c.validateWorkflow.mockResolvedValue({ problems: [] });
    const r = out(await tool(c, 'validate_workflow').handler({ projectKey: 'WP', fileId: 7 }));
    expect(c.readStagedTextFile).toHaveBeenCalledWith(7);
    expect(c.validateWorkflow).toHaveBeenCalledWith('WP', BIG);
    expect(r.ok).toBe(true);
  });

  it('validate_workflow: name 이 있으면 listWorkflows 가 끝난 뒤에 파일을 읽는다', async () => {
    const c = mockClient();
    const order: string[] = [];
    c.listWorkflows.mockImplementation(async () => { order.push('listWorkflows'); return [wf(3, '개발', true, 1)]; });
    c.readStagedTextFile.mockImplementation(async () => { order.push('readStagedTextFile'); return { name: 'x.yaml', content: BIG }; });
    c.validateWorkflow.mockImplementation(async () => { order.push('validateWorkflow'); return { problems: [] }; });
    await tool(c, 'validate_workflow').handler({ projectKey: 'WP', name: '개발', fileId: 7 });
    expect(order).toEqual(['listWorkflows', 'readStagedTextFile', 'validateWorkflow']);
  });

  it('validate_workflow: listWorkflows 가 실패하면 readStagedTextFile 을 부르지 않는다', async () => {
    const c = mockClient();
    const err = new Error('목록 실패');
    c.listWorkflows.mockRejectedValue(err);
    await expect(tool(c, 'validate_workflow').handler({ projectKey: 'WP', name: '개발', fileId: 7 })).rejects.toBe(err);
    expect(c.readStagedTextFile).not.toHaveBeenCalled();
  });

  it('update_workflow: fileId 면 읽은 내용을 초안으로 저장한다(createWorkflow 갈래 포함)', async () => {
    const c = mockClient();
    c.readStagedTextFile.mockResolvedValue({ name: 'x.yaml', content: BIG });
    c.listWorkflows.mockResolvedValue([]);
    c.createWorkflow.mockResolvedValue({ id: 5, draftProblems: [], draftUpdatedAt: 't1' });
    const r = out(await tool(c, 'update_workflow').handler({ projectKey: 'WP', name: '새 흐름', fileId: 9 }));
    expect(c.readStagedTextFile).toHaveBeenCalledWith(9);
    expect(c.createWorkflow).toHaveBeenCalledWith('WP', '새 흐름', BIG);
    expect(r).toMatchObject({ saved: true, created: true });
  });

  it('update_workflow: 있는 워크플로우는 saveWorkflowDraft 에 읽은 내용을 넘긴다', async () => {
    const c = mockClient();
    c.readStagedTextFile.mockResolvedValue({ name: 'x.yaml', content: BIG });
    c.listWorkflows.mockResolvedValue([wf(3, '개발', true, 1)]);
    c.saveWorkflowDraft.mockResolvedValue({ draftUpdatedAt: 't2', problems: [] });
    await tool(c, 'update_workflow').handler({ projectKey: 'WP', name: '개발', fileId: 9, expectedDraftUpdatedAt: 't1' });
    expect(c.saveWorkflowDraft).toHaveBeenCalledWith(3, BIG, 't1');
  });

  it('update_workflow: 이름 검사에서 거절되면 파일을 읽지 않는다', async () => {
    const c = mockClient();
    c.listWorkflows.mockResolvedValue([]);
    await expect(tool(c, 'update_workflow').handler({ projectKey: 'WP', name: '오타', fileId: 9, expectedDraftUpdatedAt: 't' })).rejects.toThrow(/워크플로우가 없습니다/);
    expect(c.readStagedTextFile).not.toHaveBeenCalled();
  });

  it.each(['validate_workflow', 'update_workflow'])('%s: yaml·fileId 둘 다, 둘 다 없음은 한국어 입력 오류 — API 를 부르지 않는다', async (name) => {
    const c = mockClient();
    const base = { projectKey: 'WP', name: '개발' };
    await expect(tool(c, name).handler({ ...base, yaml: 'a: 1', fileId: 1 })).rejects.toThrow(/함께 줄 수 없습니다/);
    await expect(tool(c, name).handler({ ...base })).rejects.toThrow(/yaml\(내용\) 또는 fileId/);
    await expect(tool(c, name).handler({ ...base, yaml: null, fileId: null })).rejects.toThrow(/yaml\(내용\) 또는 fileId/);
    expect(c.readStagedTextFile).not.toHaveBeenCalled();
    expect(c.listWorkflows).not.toHaveBeenCalled();
    expect(c.validateWorkflow).not.toHaveBeenCalled();
  });

  it('서버가 남의·없는·만료된 fileId 를 거절하면 그 오류를 그대로 던진다', async () => {
    const c = mockClient();
    const err = apiError(400, {}, '첨부 파일을 사용할 수 없어요. 파일을 다시 올려 주세요. (fileId: 4)');
    c.readStagedTextFile.mockRejectedValue(err);
    await expect(tool(c, 'validate_workflow').handler({ projectKey: 'WP', fileId: 4 })).rejects.toBe(err);
    expect(c.validateWorkflow).not.toHaveBeenCalled();
  });

  it('yaml 이 빈 문자열이어도 yaml 갈래다(fileId 를 읽지 않는다)', async () => {
    const c = mockClient();
    c.validateWorkflow.mockResolvedValue({ problems: [] });
    await tool(c, 'validate_workflow').handler({ projectKey: 'WP', yaml: '' });
    expect(c.readStagedTextFile).not.toHaveBeenCalled();
    expect(c.validateWorkflow).toHaveBeenCalledWith('WP', '');
  });

  it('설명은 판에 맞게 갈린다 — 링크를 쓰는 판은 upload_file link, AI Chat 판은 content', () => {
    for (const name of ['validate_workflow', 'update_workflow']) {
      const withLink = buildWorkflowTools(mockClient()).find((t) => t.name === name)!;
      const chat = buildWorkflowTools(mockClient(), { allowUploadLink: false }).find((t) => t.name === name)!;
      expect(withLink.description).toContain('fileId of a staged link upload');
      expect(chat.description).toContain('fileId of a staged text file');
      expect(chat.description).not.toContain('link');
    }
  });
});

/** 서버 WorkflowAssignmentsView 모양 — users 에 숫자 id 가 있다(도구는 싣지 않는다). */
const assignmentsView = {
  roles: [{ key: 'developer', name: '개발자', users: [{ id: 42, username: 'kim', name: '김개발', active: true }], unused: false }],
  nodes: [{ key: 'deploy', name: '배포', users: [], unused: false }],
  warnings: [{ kind: 'NO_ASSIGNEE', key: 'deploy', message: '배포 노드에 담당이 없습니다' }],
};

describe('담당 지정(WP-2230)', () => {
  it('get_workflow_assignments: 상세에 담당 지정·경고를 싣고 사람은 username·name·active 만(숫자 id 없음)', async () => {
    const c = mockClient();
    c.listWorkflows.mockResolvedValue([wf(5, '개발', true, null)]);
    c.getWorkflow.mockResolvedValueOnce(detail({ activeVersion: null, assignments: assignmentsView }));
    const body = out(await tool(c, 'get_workflow').handler({ projectKey: 'WP', name: '개발' }));
    expect(body.assignments).toEqual({
      roles: [{ key: 'developer', name: '개발자', users: [{ username: 'kim', name: '김개발', active: true }], unused: false }],
      nodes: [{ key: 'deploy', name: '배포', users: [], unused: false }],
      warnings: assignmentsView.warnings,
    });
    expect(JSON.stringify(body.assignments)).not.toMatch(/"id":/);
  });

  it('get_workflow 는 옛 서버(assignments 칸 없음)면 칸을 싣지 않는다', async () => {
    const c = mockClient();
    c.listWorkflows.mockResolvedValue([wf(5, '개발', true, null)]);
    c.getWorkflow.mockResolvedValueOnce(detail({ activeVersion: null }));
    expect(out(await tool(c, 'get_workflow').handler({ projectKey: 'WP', name: '개발' }))).not.toHaveProperty('assignments');
  });

  it('update_workflow_assignments: username 을 id 로 풀어 항목마다 PUT 하고 새 요약을 숫자 id 없이 돌려준다', async () => {
    const c = mockClient();
    c.listWorkflows.mockResolvedValue([wf(5, '개발', true, 2)]);
    c.getProjectMembers.mockResolvedValue([
      { userId: 42, username: 'kim', name: '김개발' },
      { userId: 43, username: 'lee', name: '이검토' },
    ]);
    // 지정 PUT 전의 검사에는 ASSIGNMENT_MISSING 이 남아 있고, 지정 뒤 다시 검사하면 사라진다.
    c.saveWorkflowDraft.mockResolvedValueOnce({ draftUpdatedAt: 't', problems: [problem('WARNING', 2, 'ASSIGNMENT_MISSING')] });
    c.validateWorkflow.mockResolvedValueOnce({ problems: [] });
    c.updateWorkflowAssignments.mockResolvedValue(assignmentsView);
    const body = out(
      await tool(c, 'update_workflow').handler({
        projectKey: 'WP',
        name: '개발',
        yaml: 'y',
        assignments: [
          { kind: 'ROLE', key: 'developer', usernames: ['kim', 'lee'] },
          { kind: 'NODE', key: 'deploy', usernames: [] },
        ],
        renames: [{ kind: 'ROLE', from: 'dev', to: 'developer' }],
      }),
    );
    expect(c.saveWorkflowDraft).toHaveBeenCalledWith(5, 'y', undefined, [{ kind: 'ROLE', from: 'dev', to: 'developer' }]);
    expect(c.updateWorkflowAssignments).toHaveBeenCalledTimes(2);
    expect(c.updateWorkflowAssignments).toHaveBeenNthCalledWith(1, 5, { kind: 'ROLE', key: 'developer', userIds: [42, 43] });
    expect(c.updateWorkflowAssignments).toHaveBeenNthCalledWith(2, 5, { kind: 'NODE', key: 'deploy', userIds: [] });
    expect(body.assignments.roles[0].users).toEqual([{ username: 'kim', name: '김개발', active: true }]);
    expect(JSON.stringify(body)).not.toMatch(/"id":/);
    // 지정 뒤 다시 검사해 방금 지정한 키의 옛 경고가 남지 않는다.
    expect(c.validateWorkflow).toHaveBeenCalledWith('WP', 'y', 5);
    expect(body.problems).toEqual([]);
  });

  it('update_workflow_assignmentPutFails: 지정 PUT 이 중간에 실패하면 저장된 것(초안·앞 지정)을 알린다', async () => {
    const c = mockClient();
    c.listWorkflows.mockResolvedValue([wf(5, '개발', true, 2)]);
    c.getProjectMembers.mockResolvedValue([{ userId: 42, username: 'kim', name: '김개발' }]);
    c.saveWorkflowDraft.mockResolvedValueOnce({ draftUpdatedAt: 't', problems: [] });
    c.updateWorkflowAssignments.mockResolvedValueOnce(assignmentsView).mockRejectedValueOnce(new Error('boom'));
    const text = await errorText(
      tool(c, 'update_workflow').handler({
        projectKey: 'WP',
        name: '개발',
        yaml: 'y',
        assignments: [
          { kind: 'ROLE', key: 'developer', usernames: ['kim'] },
          { kind: 'NODE', key: 'deploy', usernames: ['kim'] },
        ],
      }),
    );
    expect(text).toContain('NODE/deploy');
    expect(text).toContain('boom');
    expect(text).toContain('이미 저장됨: 초안, 지정 ROLE/developer');
  });

  it('update_workflow_assignmentPutFails_serverReason: 서버 응답이 있으면 그 이유를 싣는다', async () => {
    const c = mockClient();
    c.listWorkflows.mockResolvedValue([wf(5, '개발', true, 2)]);
    c.getProjectMembers.mockResolvedValue([{ userId: 42, username: 'kim', name: '김개발' }]);
    c.saveWorkflowDraft.mockResolvedValueOnce({ draftUpdatedAt: 't', problems: [] });
    c.updateWorkflowAssignments.mockRejectedValueOnce(
      Object.assign(new Error('Request failed with status code 409'), {
        response: { status: 409, data: { message: '이 키에는 지정을 둘 수 없습니다' } },
      }),
    );
    const text = await errorText(
      tool(c, 'update_workflow').handler({
        projectKey: 'WP',
        name: '개발',
        yaml: 'y',
        assignments: [{ kind: 'ROLE', key: 'developer', usernames: ['kim'] }],
      }),
    );
    expect(text).toContain('이 키에는 지정을 둘 수 없습니다');
    expect(text).toContain('API 오류 409');
  });

  it('update_workflow_unknownUsername: 멤버가 아니면 아무것도 저장하지 않고 사용 가능 username 을 안내한다', async () => {
    const c = mockClient();
    c.listWorkflows.mockResolvedValue([wf(5, '개발', true, 2)]);
    c.getProjectMembers.mockResolvedValue([{ userId: 42, username: 'kim', name: '김개발' }]);
    await expect(
      tool(c, 'update_workflow').handler({ projectKey: 'WP', name: '개발', yaml: 'y', assignments: [{ kind: 'ROLE', key: 'developer', usernames: ['nobody'] }] }),
    ).rejects.toThrow(/nobody.*kim/);
    expect(c.saveWorkflowDraft).not.toHaveBeenCalled();
    expect(c.updateWorkflowAssignments).not.toHaveBeenCalled();
  });

  it('update_workflow_newWorkflow: 새로 만든 워크플로우의 id 로 담당을 지정한다', async () => {
    const c = mockClient();
    c.listWorkflows.mockResolvedValue([]);
    c.getProjectMembers.mockResolvedValue([{ userId: 42, username: 'kim', name: '김개발' }]);
    c.createWorkflow.mockResolvedValueOnce(detail({ id: 8, name: '버그', activeVersion: null }));
    c.updateWorkflowAssignments.mockResolvedValue(assignmentsView);
    c.validateWorkflow.mockResolvedValueOnce({ problems: [] });
    await tool(c, 'update_workflow').handler({ projectKey: 'WP', name: '버그', yaml: 'y', assignments: [{ kind: 'ROLE', key: 'developer', usernames: ['kim'] }] });
    expect(c.updateWorkflowAssignments).toHaveBeenCalledWith(8, { kind: 'ROLE', key: 'developer', userIds: [42] });
  });

  it('assignments·renames 를 안 주면 지정 호출 없이 기존 모양 그대로 저장한다', async () => {
    const c = mockClient();
    c.listWorkflows.mockResolvedValue([wf(5, '개발', true, 2)]);
    c.saveWorkflowDraft.mockResolvedValueOnce({ draftUpdatedAt: 't', problems: [] });
    const body = out(await tool(c, 'update_workflow').handler({ projectKey: 'WP', name: '개발', yaml: 'y' }));
    expect(c.updateWorkflowAssignments).not.toHaveBeenCalled();
    expect(c.saveWorkflowDraft).toHaveBeenCalledWith(5, 'y', undefined);
    expect(body).toEqual({ saved: true, created: false, draftUpdatedAt: 't', problems: [] });
  });

  it('도구 설명: members 를 말하지 않고 assign: direct 와 세 가지 지정 방식을 안내한다', () => {
    const c = mockClient();
    for (const n of ['get_workflow', 'update_workflow', 'validate_workflow']) {
      expect(tool(c, n).description).not.toContain('members');
    }
    const d = tool(c, 'update_workflow').description;
    expect(d).toContain('assign: direct');
    expect(d).toContain('assignments');
    expect(d).toContain('renames');
  });
});

// WP-2242: 진행 중 노드의 담당 바꾸기 도구와 내 차례(agent_task) 조회 도구.
describe('reassign_issue_workflow (WP-2242)', () => {
  const rbase = { issueKey: 'WP-7', nodeKey: 'dev', expectedRevision: 3, assignees: ['kim'] };

  it('reassign_resolvesUsernamesToIds: username 을 id 로 풀어 본문(nodeKey·expectedRevision·assigneeIds)으로 보낸다', async () => {
    const c = mockClient();
    c.getProjectMembers.mockResolvedValue([member(42, 'kim')]);
    const r = out(await tool(c, 'reassign_issue_workflow').handler(rbase));
    expect(c.reassignIssueWorkflow).toHaveBeenCalledWith('WP-7', { nodeKey: 'dev', expectedRevision: 3, assigneeIds: [42] });
    expect(r.runId).toBe(11);
  });

  it('reassign_comment_linkedAndTrimmed: 공백뿐인 글은 빼고, 글은 멘션 토큰으로 바꿔 보낸다', async () => {
    const c = mockClient();
    c.getProjectMembers.mockResolvedValue([member(42, 'kim')]);
    await tool(c, 'reassign_issue_workflow').handler({ ...rbase, comment: '   ' });
    expect(c.reassignIssueWorkflow.mock.calls[0][1]).not.toHaveProperty('comment');
    await tool(c, 'reassign_issue_workflow').handler({ ...rbase, comment: '휴가라 넘깁니다' });
    expect(c.reassignIssueWorkflow.mock.calls[1][1].comment).toBe('휴가라 넘깁니다');
  });

  it('reassign_unknownAssignee_failsBeforeServer: 못 찾은 담당이면 서버를 부르지 않는다', async () => {
    const c = mockClient();
    c.getProjectMembers.mockResolvedValue([member(42, 'kim')]);
    await expect(tool(c, 'reassign_issue_workflow').handler({ ...rbase, assignees: ['ghost'] })).rejects.toThrow(/ghost/);
    expect(c.reassignIssueWorkflow).not.toHaveBeenCalled();
  });

  it('reassign_emptyAssignees_rejectedBySchema: 빈 담당은 스키마가 거절한다', async () => {
    const c = mockClient();
    await expect(tool(c, 'reassign_issue_workflow').handler({ ...rbase, assignees: [] })).rejects.toThrow();
    expect(c.reassignIssueWorkflow).not.toHaveBeenCalled();
  });

  it('reassign_runIdMismatch_failsBeforeServer: runId 가 지금 실행과 다르면 서버 변경을 부르지 않는다', async () => {
    const c = mockClient();
    c.getProjectMembers.mockResolvedValue([member(42, 'kim')]);
    await expect(tool(c, 'reassign_issue_workflow').handler({ ...rbase, runId: 99 })).rejects.toThrow(/WORKFLOW_STALE/);
    expect(c.reassignIssueWorkflow).not.toHaveBeenCalled();
    await tool(c, 'reassign_issue_workflow').handler({ ...rbase, runId: 11 });
    expect(c.reassignIssueWorkflow).toHaveBeenCalledTimes(1);
  });

  it('reassign_notManager_passesErrorCode: 403 WORKFLOW_NOT_MANAGER 는 코드 그대로 던진다', async () => {
    const c = mockClient();
    c.getProjectMembers.mockResolvedValue([member(42, 'kim')]);
    c.reassignIssueWorkflow.mockRejectedValueOnce(apiError(403, { code: 'WORKFLOW_NOT_MANAGER' }, '담당을 바꿀 권한이 없습니다.'));
    const text = await errorText(tool(c, 'reassign_issue_workflow').handler(rbase));
    expect(text).toContain('403');
    expect(text).toContain('WORKFLOW_NOT_MANAGER');
  });
});

describe('list_my_workflow_turns (WP-2242)', () => {
  const row = {
    runId: 11, issueId: 77, issueNumber: 7, issueKey: 'WP-7', title: '제목', projectId: 3, projectKey: 'WP', workflowId: 5, workflowName: '개발',
    versionNo: 2, nodeKey: 'dev', nodeName: '개발', enteredAt: '2026-12-02T00:00:00Z', handedBy: kim, question: null, asking: false,
  };

  it('turns_passesFiltersAndDropsNumericIds: nodeType·projectKey 를 넘기고 응답에서 숫자 id 를 뺀다', async () => {
    const c = mockClient();
    c.listMyWorkflowTurns.mockResolvedValue([row]);
    const r = out(await tool(c, 'list_my_workflow_turns').handler({ nodeType: 'agent_task', projectKey: 'WP' }));
    expect(c.listMyWorkflowTurns).toHaveBeenCalledWith({ nodeType: 'agent_task', projectKey: 'WP' });
    expect(r.items).toHaveLength(1);
    expect(r.items[0]).toMatchObject({ runId: 11, issueKey: 'WP-7', nodeKey: 'dev', handedBy: { username: 'kim', name: '김개발' } });
    expect(JSON.stringify(r)).not.toMatch(/"(issueId|projectId|workflowId|id)"/);
  });

  it('turns_noArgs_sendsEmptyFilter: 인자를 안 주면 빈 필터', async () => {
    const c = mockClient();
    await tool(c, 'list_my_workflow_turns').handler({});
    expect(c.listMyWorkflowTurns).toHaveBeenCalledWith({});
  });
});
