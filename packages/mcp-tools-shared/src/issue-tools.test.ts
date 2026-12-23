import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { buildSharedIssueTools } from './issue-tools.js';
import { INITIATIVE_EPIC_LIMIT } from './issue-detail.js';
import type { IssueToolClient } from './tool-client.js';
import { resultText } from './mcp-content.js';
import { ISSUE_BODY_MAX_LENGTH, updateIssueInput } from './schemas.js';

/** 관계 유형 목록 mock(GET /issue-relation-types) — 기본 유형 일부 + 사용자 정의 유형 + 숨긴 유형. */
const relationType = (o: Record<string, unknown>) => ({ id: 0, code: null, name: '', directed: true, outwardLabel: '', inwardLabel: null, externalOnly: false, hidden: false, sortOrder: 1000, ...o });
const RELATION_TYPES = [
  relationType({ id: 1, code: 'BLOCKS', name: '차단', outwardLabel: '차단 중', inwardLabel: '차단됨', sortOrder: 10 }),
  relationType({ id: 2, code: 'RELATES', name: '관련', directed: false, outwardLabel: '관련', sortOrder: 20 }),
  relationType({ id: 3, code: 'DUPLICATES', name: '중복', outwardLabel: '중복임', inwardLabel: '원본임', sortOrder: 30 }),
  relationType({ id: 6, code: 'PARENT_EPIC', name: '상위 에픽', outwardLabel: '에픽에 속함', externalOnly: true, sortOrder: 60 }),
  relationType({ id: 9, name: '검토 요청', outwardLabel: '검토를 요청함', inwardLabel: '검토 요청받음' }),
  relationType({ id: 10, name: '옛 유형', outwardLabel: '옛', inwardLabel: '옛2', hidden: true }),
];

/** 프로젝트 구성요소 mock(GET /projects/{key}/components) — 사용 중 둘 + 보관 하나. */
const COMPONENTS = [
  { id: 21, name: 'Compute', archived: false, defaultAssignee: { username: 'alice' } },
  { id: 22, name: 'Storage', archived: false, defaultAssignee: null },
  { id: 23, name: '옛 구성요소', archived: true, defaultAssignee: null },
];

/** 프로젝트 버전 mock(GET /projects/{key}/versions) — 미출시·출시됨 + 보관 하나(WP-888). */
const VERSIONS = [
  { id: 31, name: 'v1.0', status: 'UNRELEASED' },
  { id: 32, name: 'v0.9', status: 'RELEASED' },
  { id: 33, name: 'v0.1', status: 'ARCHIVED' },
];

/** 전 메서드 vi.fn() 인 mock. 개별 테스트에서 필요한 것만 재설정. */
function mockClient(): IssueToolClient {
  return {
    getProjectTypes: vi.fn().mockResolvedValue([{ id: 2, name: 'BUG' }]),
    getProjectIssueTemplates: vi.fn().mockResolvedValue([]),
    getProjectMembers: vi.fn().mockResolvedValue([{ userId: 10, username: 'alice' }]),
    getProject: vi.fn().mockResolvedValue({ key: 'WP', type: 'TEAM' }),
    getMe: vi.fn().mockResolvedValue({ id: 10, username: 'alice' }),
    getProjectLabels: vi.fn().mockResolvedValue([{ id: 100, name: 'urgent' }]),
    getProjectComponents: vi.fn().mockResolvedValue(COMPONENTS),
    getProjectVersions: vi.fn().mockResolvedValue(VERSIONS),
    replaceIssueComponents: vi.fn().mockResolvedValue([]),
    replaceIssueVersions: vi.fn().mockResolvedValue({ fixVersions: [], affectsVersions: [] }),
    getIssueDetail: vi.fn(),
    createIssue: vi.fn().mockResolvedValue({ ok: true }),
    updateIssueContent: vi.fn().mockResolvedValue({}),
    setIssueType: vi.fn().mockResolvedValue({}),
    setIssueParent: vi.fn().mockResolvedValue({}),
    replaceIssueAssignees: vi.fn().mockResolvedValue({}),
    changeIssueReporter: vi.fn().mockResolvedValue(undefined),
    replaceIssueLabels: vi.fn().mockResolvedValue({}),
    patchIssueAssignees: vi.fn().mockResolvedValue({}),
    patchIssueLabels: vi.fn().mockResolvedValue({}),
    addComment: vi.fn().mockResolvedValue(undefined),
    reportAgentWork: vi.fn().mockResolvedValue({ work: null, ended: true }),
    updateReviewNotes: vi.fn().mockResolvedValue({ updated: [] }),
    editComment: vi.fn().mockResolvedValue(undefined),
    addIssueDependency: vi.fn().mockResolvedValue({ summary: { title: 't', status: 'TODO', priority: 'MID', assignees: [] } }),
    removeIssueDependency: vi.fn().mockResolvedValue(undefined),
    addCommentReaction: vi.fn().mockResolvedValue(undefined),
    removeCommentReaction: vi.fn().mockResolvedValue(undefined),
    addIssueRelation: vi.fn().mockResolvedValue([]),
    removeIssueRelation: vi.fn().mockResolvedValue(undefined),
    addIssueExternalLink: vi.fn().mockResolvedValue([]),
    removeIssueExternalLink: vi.fn().mockResolvedValue(undefined),
    listIssueRelationTypes: vi.fn().mockResolvedValue(RELATION_TYPES),
    getProjectMilestones: vi.fn().mockResolvedValue([{ id: 7, name: 'v1.0' }]),
    getProjectCycles: vi.fn().mockResolvedValue([{ id: 30, name: 'Sprint 3' }]),
    replaceIssueCycles: vi.fn().mockResolvedValue([]),
    getIssueCycles: vi.fn().mockResolvedValue([]),
    createIssueWorklog: vi.fn().mockResolvedValue({ id: 1 }),
    watchIssue: vi.fn().mockResolvedValue(undefined),
    unwatchIssue: vi.fn().mockResolvedValue(undefined),
    getIssueWatchers: vi.fn().mockResolvedValue([]),
    getIssueDriveLinks: vi.fn().mockResolvedValue([]),
    getIssueDevelopment: vi.fn().mockResolvedValue(null),
    getInitiativeSummary: vi.fn().mockRejectedValue(new Error('not initiative')),
    getIssueChatThreadId: vi.fn().mockResolvedValue(55),
    getIssueChatThread: vi.fn().mockResolvedValue({ threadId: 55, members: [] }),
    addIssueChatMessage: vi.fn().mockResolvedValue(undefined),
    searchMembers: vi.fn().mockResolvedValue([]),
    listIssueChatMessages: vi.fn().mockResolvedValue({ items: [], nextCursor: null, hasMore: false }),
    getProjectFields: vi.fn().mockResolvedValue([
      { id: 8, name: '고객사', type: 'SELECT', options: ['A사', 'B사'] },
      { id: 9, name: '견적', type: 'NUMBER', options: null },
      { id: 10, name: '태그', type: 'MULTI_SELECT', options: ['x', 'y'] },
    ]),
    updateIssueFields: vi.fn().mockResolvedValue({}),
    getProjectStatuses: vi.fn().mockResolvedValue([
      { id: 10, name: '할 일', category: 'TODO', position: 0 },
      { id: 11, name: '진행 중', category: 'IN_PROGRESS', position: 1 },
      { id: 12, name: '검토 중', category: 'IN_PROGRESS', position: 2 },
    ]),
    addIssueDriveLink: vi.fn().mockResolvedValue(undefined),
    claimIssueAttachments: vi.fn().mockResolvedValue([]),
    claimIssue: vi.fn().mockResolvedValue({ assignees: [], labels: [] }),
    createIssueTemplate: vi.fn().mockResolvedValue({ id: 70, name: '템플릿', isDefault: false, createdBy: null }),
  };
}

describe('buildSharedIssueTools', () => {
  it('정확히 15종을 반환한다', () => {
    const names = buildSharedIssueTools(mockClient()).map((t) => t.name).sort();
    expect(names).toEqual(
      [
        'add_comment',
        'add_issue_chat',
        'link_issues',
        'add_issue_relation',
        'claim_issue',
        'create_issue',
        'create_issue_template',
        'update_comment',
        'get_issue_chat',
        'get_issue_detail',
        'remove_issue_relation',
        'report_agent_work',
        'update_issue',
        'update_review_notes',
        'watch_issue',
      ].sort(),
    );
  });

  it('get_issue_detail 은 normalizeIssueDetail 출력(superset)을 반환', async () => {
    const c = mockClient();
    vi.mocked(c.getIssueDetail).mockResolvedValue({
      issueKey: 'WP-12',
      summary: { projectKey: 'WP', number: 12, title: 'T', status: 'TODO', priority: 'MID', assignees: [], blockedBy: [{ number: 5, title: 'x', status: 'TODO' }], blocks: [], blocked: true },
      body: 'b',
      comments: [],
    });
    const out = JSON.parse(resultText(await buildSharedIssueTools(c).find((t) => t.name === 'get_issue_detail')!.handler({ issueKey: 'WP-12' })));
    expect(out).toMatchObject({ issueKey: 'WP-12', title: 'T', blocked: true, blockedBy: [{ issueKey: 'WP-5', title: 'x', status: 'TODO' }] });
    expect(c.getIssueDetail).toHaveBeenCalledWith('WP-12');
  });

  it('WP-353: get_issue_detail 은 코멘트를 최근 30건으로 자르고, allComments:true 면 전부 준다', async () => {
    const c = mockClient();
    const comments = Array.from({ length: 45 }, (_, i) => ({ id: i + 1, body: `c${i + 1}`, authorName: 'x', authorKind: 'HUMAN' }));
    vi.mocked(c.getIssueDetail).mockResolvedValue({ issueKey: 'WP-12', summary: { projectKey: 'WP', number: 12, title: 'T' }, comments });
    const detail = buildSharedIssueTools(c).find((t) => t.name === 'get_issue_detail')!;
    const cut = JSON.parse(resultText(await detail.handler({ issueKey: 'WP-12' })));
    expect(cut.comments).toHaveLength(30);
    expect(cut.commentsOmitted).toBe(15);
    const all = JSON.parse(resultText(await detail.handler({ issueKey: 'WP-12', allComments: true })));
    expect(all.comments).toHaveLength(45);
    expect(all).not.toHaveProperty('commentsOmitted');
    expect(detail.description).toMatch(/commentsOmitted/);
    expect(detail.description).toMatch(/allComments/);
    expect(detail.description).toMatch(/up to 200 comments/);
  });

  it('WP-176: get_issue_detail 은 이슈의 사이클을 name·status 로 동봉한다(숫자 id 없음)', async () => {
    const c = mockClient();
    vi.mocked(c.getIssueDetail).mockResolvedValue({
      issueKey: 'WP-12',
      summary: { title: 'T', status: 'DONE', priority: 'MID', assignees: [] },
      comments: [],
    });
    vi.mocked(c.getIssueCycles).mockResolvedValue([
      { id: 3001, name: 'Sprint 2', status: 'COMPLETED' },
      { id: 3002, name: 'Sprint 3', status: 'ACTIVE' },
    ]);
    const raw = await buildSharedIssueTools(c).find((t) => t.name === 'get_issue_detail')!.handler({ issueKey: 'WP-12' });
    expect(JSON.parse(resultText(raw)).cycles).toEqual([
      { name: 'Sprint 2', status: 'COMPLETED' },
      { name: 'Sprint 3', status: 'ACTIVE' },
    ]);
    expect(resultText(raw)).not.toContain('3001');
    expect(c.getIssueCycles).toHaveBeenCalledWith('WP-12');
  });

  it('WP-307: get_issue_detail 은 서버가 준 마일스톤 이름·작성자 username 을 쓰고 보조 조회를 하지 않는다', async () => {
    const c = mockClient();
    vi.mocked(c.getIssueDetail).mockResolvedValue({
      issueKey: 'WP-12',
      summary: { title: 'T', status: 'TODO', priority: 'MID', assignees: [], milestoneId: 7, milestoneName: 'v1.0' },
      comments: [{ id: 1, body: 'b', authorId: 10, authorName: 'Alice', authorKind: 'HUMAN', authorUsername: 'alice', createdAt: '2026-10-01T00:00:00Z' }],
    });
    const out = JSON.parse(resultText(await buildSharedIssueTools(c).find((t) => t.name === 'get_issue_detail')!.handler({ issueKey: 'WP-12' })));
    expect(out.milestone).toBe('v1.0');
    expect(out.comments[0].author).toEqual({ username: 'alice', name: 'Alice', kind: 'HUMAN' });
    expect(c.getProjectMilestones).not.toHaveBeenCalled();
    expect(c.getProjectMembers).not.toHaveBeenCalled();
  });

  it('add_comment 은 client.addComment 호출 후 "ok"', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'add_comment')!;
    await expect(t.handler({ issueKey: 'WP-12', body: '안녕' })).resolves.toBe('ok');
    expect(c.addComment).toHaveBeenCalledWith('WP-12', '안녕');
  });

  it('add_comment·update_comment 는 @username 을 멘션 토큰으로 바꿔 보낸다 — 멘션된 사람·AI 가 알림을 받게(WP-720)', async () => {
    const c = mockClient();
    vi.mocked(c.searchMembers).mockImplementation(async ({ search }) =>
      [{ userId: 9, username: 'teamleader', name: 'AI 팀장', kind: 'AGENT' }].filter((m) => m.username.includes(String(search))),
    );
    const tools = buildSharedIssueTools(c);
    await tools.find((x) => x.name === 'add_comment')!.handler({ issueKey: 'WP-12', body: '@teamleader 리뷰 부탁해요' });
    expect(c.addComment).toHaveBeenCalledWith('WP-12', '<@9> 리뷰 부탁해요');
    await tools.find((x) => x.name === 'update_comment')!.handler({ issueKey: 'WP-12', commentId: 3, body: '@teamleader 다시 봐 주세요' });
    expect(c.editComment).toHaveBeenCalledWith('WP-12', 3, '<@9> 다시 봐 주세요');
  });

  describe('update_review_notes', () => {
    const notesTool = (c: IssueToolClient) => buildSharedIssueTools(c).find((x) => x.name === 'update_review_notes')!;

    it('인자를 그대로 client 에 넘기고 updated JSON 을 돌려준다', async () => {
      const c = mockClient();
      vi.mocked(c.updateReviewNotes).mockResolvedValue({ updated: ['WP-1'] });
      const out = JSON.parse(resultText(await notesTool(c).handler({ issueKeys: ['WP-1', 'WP-2'], note: '리뷰 대기' })));
      expect(c.updateReviewNotes).toHaveBeenCalledWith({ issueKeys: ['WP-1', 'WP-2'], note: '리뷰 대기' });
      expect(out).toEqual({ updated: ['WP-1'] });
    });

    it('빈 issueKeys·121자 note 는 client 를 부르기 전에 거절한다', async () => {
      const c = mockClient();
      await expect(notesTool(c).handler({ issueKeys: [], note: 'a' })).rejects.toThrow();
      await expect(notesTool(c).handler({ issueKeys: ['WP-1'], note: 'a'.repeat(121) })).rejects.toThrow();
      expect(c.updateReviewNotes).not.toHaveBeenCalled();
    });
  });

  describe('report_agent_work', () => {
    const reportTool = (c: IssueToolClient) => buildSharedIssueTools(c).find((x) => x.name === 'report_agent_work')!;

    it('issueKey 를 뺀 본문을 reportAgentWork 로 넘기고 work.state 를 돌려준다', async () => {
      const c = mockClient();
      vi.mocked(c.reportAgentWork).mockResolvedValue({
        work: { worker: { id: 7, username: 'claude', name: 'Claude', kind: 'AI' }, tool: 'mcp', state: 'INPUT_REQUIRED', updatedAt: '2026-10-14T00:00:00Z' },
        ended: false,
      });
      const out = JSON.parse(resultText(await reportTool(c).handler({ issueKey: 'WP-12', state: 'INPUT_REQUIRED', message: '질문' })));
      expect(c.reportAgentWork).toHaveBeenCalledWith('WP-12', { state: 'INPUT_REQUIRED', message: '질문' });
      expect(out.work.state).toBe('INPUT_REQUIRED');
      expect(out.work.worker).toEqual({ username: 'claude', name: 'Claude', kind: 'AI' });
    });

    it('서버가 사람에게 보낸(맨 앞 멘션) WAITING 을 INPUT_REQUIRED 로 바꿔 저장하면 coercedFrom 을 함께 돌려주고, 바꾸지 않았으면 빠진다(WP-1217·WP-1841)', async () => {
      const c = mockClient();
      vi.mocked(c.reportAgentWork).mockResolvedValueOnce({
        work: { worker: { id: 7, username: 'claude', name: 'Claude', kind: 'AGENT' }, tool: 'mcp', state: 'INPUT_REQUIRED', updatedAt: '2026-10-30T00:00:00Z' },
        ended: false,
        coercedFrom: 'WAITING',
      });
      const coerced = JSON.parse(resultText(await reportTool(c).handler({ issueKey: 'WP-12', state: 'WAITING' })));
      expect(coerced.work.state).toBe('INPUT_REQUIRED');
      expect(coerced.coercedFrom).toBe('WAITING');

      vi.mocked(c.reportAgentWork).mockResolvedValueOnce({
        work: { worker: { id: 7, username: 'claude', name: 'Claude', kind: 'AGENT' }, tool: 'mcp', state: 'WAITING', updatedAt: '2026-10-30T00:00:00Z' },
        ended: false,
        coercedFrom: null,
      });
      const kept = JSON.parse(resultText(await reportTool(c).handler({ issueKey: 'WP-12', state: 'WAITING' })));
      expect(kept).not.toHaveProperty('coercedFrom');
    });

    it('message 의 @username 을 멘션 토큰 <@id> 로 바꿔 보낸다 — 메일 형식 username 도, 일반 메일 주소는 그대로(WP-1009)', async () => {
      const c = mockClient();
      vi.mocked(c.searchMembers).mockImplementation(async ({ search }) =>
        [
          { userId: 7, username: 'dh.yang@iacloud.kr', name: '양동희', kind: 'HUMAN' },
          { userId: 9, username: 'teamleader', name: 'AI 팀장', kind: 'AGENT' },
        ].filter((m) => m.username.includes(String(search))),
      );
      await reportTool(c).handler({
        issueKey: 'WP-12',
        state: 'REVIEW',
        message: '@teamleader 리뷰 부탁해요. @dh.yang@iacloud.kr 님 참고 — 문의는 help@iacloud.kr',
      });
      expect(c.reportAgentWork).toHaveBeenCalledWith('WP-12', {
        state: 'REVIEW',
        message: '<@9> 리뷰 부탁해요. <@7> 님 참고 — 문의는 help@iacloud.kr',
      });
    });

    it('message 의 공백 든 표시 이름 멘션(@AI 개발자1)도 이름 전체를 <@id> 로 바꾼다(WP-1030)', async () => {
      const c = mockClient();
      vi.mocked(c.searchMembers).mockImplementation(async ({ search }) =>
        [
          { userId: 11, username: 'developer1', name: 'AI 개발자1', kind: 'AGENT' },
          { userId: 20, username: 'developer10', name: 'AI 개발자10', kind: 'AGENT' },
        ].filter((m) => m.username.includes(String(search)) || m.name.includes(String(search))),
      );
      await reportTool(c).handler({ issueKey: 'WP-12', state: 'REVIEW', message: '@AI 개발자1님 리뷰 부탁, @AI 개발자10(developer10) 참고' });
      expect(c.reportAgentWork).toHaveBeenCalledWith('WP-12', { state: 'REVIEW', message: '<@11>님 리뷰 부탁, <@20> 참고' });
    });

    it('message 길이는 도구가 막지 않는다 — 멘션을 바꾼 뒤 글에 거는 서버 @Size 에 맡긴다', async () => {
      const c = mockClient();
      await reportTool(c).handler({ issueKey: 'WP-12', state: 'WORKING', message: 'x'.repeat(4001) });
      expect(c.reportAgentWork).toHaveBeenCalled();
    });

    it('message 가 없으면 구성원을 찾지 않고, 찾기가 실패하면 원문 그대로 보낸다', async () => {
      const c = mockClient();
      await reportTool(c).handler({ issueKey: 'WP-12', state: 'WORKING', note: '진행' });
      expect(c.searchMembers).not.toHaveBeenCalled();
      vi.mocked(c.searchMembers).mockRejectedValue(new Error('boom'));
      await reportTool(c).handler({ issueKey: 'WP-12', state: 'WORKING', message: '@kodi 확인' });
      expect(c.reportAgentWork).toHaveBeenLastCalledWith('WP-12', { state: 'WORKING', message: '@kodi 확인' });
    });

    it.each(['COMPLETED', 'FAILED', 'CANCELED', 'REJECTED'])('%s 보고는 work 없이 ended:true 만 돌려준다', async (state) => {
      const c = mockClient();
      const out = JSON.parse(resultText(await reportTool(c).handler({ issueKey: 'WP-12', state })));
      expect(c.reportAgentWork).toHaveBeenCalledWith('WP-12', { state });
      expect(out).toEqual({ ended: true });
    });

    it('상태 12종(대기 중 WAITING 포함, WP-1024)을 받고 옛 ENDED 는 거절한다', async () => {
      const c = mockClient();
      for (const state of ['WORKING', 'INPUT_REQUIRED', 'AUTH_REQUIRED', 'BLOCKED', 'PAUSED', 'REVIEW', 'WAITING', 'SCHEDULED', 'COMPLETED', 'FAILED', 'CANCELED', 'REJECTED']) {
        await reportTool(c).handler({ issueKey: 'WP-12', state });
      }
      expect(c.reportAgentWork).toHaveBeenCalledTimes(12);
      await expect(reportTool(c).handler({ issueKey: 'WP-12', state: 'ENDED' })).rejects.toThrow();
      expect(c.reportAgentWork).toHaveBeenCalledTimes(12);
    });

    it('SCHEDULED 보고는 nextRunAt 을 그대로 넘기고 응답 시각은 KST 로 바꾼다', async () => {
      const c = mockClient();
      vi.mocked(c.reportAgentWork).mockResolvedValue({
        work: { worker: { id: 7, username: 'claude', name: 'Claude', kind: 'AI' }, tool: 'mcp', state: 'SCHEDULED', updatedAt: '2026-10-14T00:00:00Z', nextRunAt: '2026-10-19T00:00:00Z' },
        ended: false,
      });
      const out = JSON.parse(resultText(await reportTool(c).handler({ issueKey: 'WP-12', state: 'SCHEDULED', nextRunAt: '2026-10-19T09:00:00+09:00' })));
      expect(c.reportAgentWork).toHaveBeenCalledWith('WP-12', { state: 'SCHEDULED', nextRunAt: '2026-10-19T09:00:00+09:00' });
      expect(out.work.nextRunAt).toBe('2026-10-19T09:00:00+09:00');
    });

    it.each([
      ['2026-10-19T09:00:00+09:00', '2026-10-19T09:00:00+09:00'],
      ['2026-10-19T00:00:00Z', '2026-10-19T00:00:00Z'],
      ['2026-10-19T00:00Z', '2026-10-19T00:00Z'],
      ['2026-10-19T00:00:00.123Z', '2026-10-19T00:00:00.123Z'],
      ['2026-10-19T09:00:00', '2026-10-19T09:00:00+09:00'],
      ['2026-10-19T09:00', '2026-10-19T09:00+09:00'],
    ])('nextRunAt %s 는 허용되고 %s 로 전송된다(오프셋 없으면 +09:00)', async (nextRunAt, sent) => {
      const c = mockClient();
      vi.mocked(c.reportAgentWork).mockResolvedValue({ work: null, ended: false });
      await reportTool(c).handler({ issueKey: 'WP-12', state: 'SCHEDULED', nextRunAt });
      expect(c.reportAgentWork).toHaveBeenCalledWith('WP-12', { state: 'SCHEDULED', nextRunAt: sent });
    });

    it.each([
      ['SCHEDULED 가 아닌 상태 + nextRunAt', { state: 'WORKING', nextRunAt: '2026-10-19T09:00:00+09:00' }],
      ['상태 없이 nextRunAt', { nextRunAt: '2026-10-19T09:00:00+09:00' }],
      ['RFC 2822 형식 nextRunAt', { state: 'SCHEDULED', nextRunAt: 'Mon, 19 Oct 2026 09:00:00 +09:00' }],
      ['공백 구분 nextRunAt', { state: 'SCHEDULED', nextRunAt: '2026-10-19 09:00' }],
      ['날짜가 아닌 nextRunAt', { state: 'SCHEDULED', nextRunAt: 'tomorrow' }],
    ])('nextRunAt 검증 실패: %s', async (_label, extra) => {
      const c = mockClient();
      await expect(reportTool(c).handler({ issueKey: 'WP-12', ...extra })).rejects.toThrow();
      expect(c.reportAgentWork).not.toHaveBeenCalled();
    });

    it('fileIds 는 message 와 함께 그대로 넘긴다(WP-515 — 챗 글 첨부)', async () => {
      const c = mockClient();
      await reportTool(c).handler({ issueKey: 'WP-12', state: 'INPUT_REQUIRED', message: 'A안/B안?', fileIds: [3, 4] });
      expect(c.reportAgentWork).toHaveBeenCalledWith('WP-12', { state: 'INPUT_REQUIRED', message: 'A안/B안?', fileIds: [3, 4] });
    });

    it.each([
      ['message 없이 fileIds', { state: 'REVIEW', fileIds: [3] }],
      ['공백 message + fileIds', { message: '   ', fileIds: [3] }],
      ['fileIds 11개', { message: '보고', fileIds: Array.from({ length: 11 }, (_, i) => i + 1) }],
    ])('fileIds 검증 실패: %s', async (_label, extra) => {
      const c = mockClient();
      await expect(reportTool(c).handler({ issueKey: 'WP-12', ...extra })).rejects.toThrow();
      expect(c.reportAgentWork).not.toHaveBeenCalled();
    });

    it('options 는 INPUT_REQUIRED 질문과 함께 앞뒤 공백을 걷어 그대로 넘긴다(WP-1569 — 질문 글 아래 답 선택지 칩)', async () => {
      const c = mockClient();
      await reportTool(c).handler({ issueKey: 'WP-12', state: 'INPUT_REQUIRED', message: 'A안/B안?', options: [' A안으로 (추천) ', 'B안으로'] });
      expect(c.reportAgentWork).toHaveBeenCalledWith('WP-12', {
        state: 'INPUT_REQUIRED',
        message: 'A안/B안?',
        options: ['A안으로 (추천)', 'B안으로'],
      });
    });

    it.each([
      ['INPUT_REQUIRED 가 아닌 상태 + options', { state: 'REVIEW', message: '검토 부탁', options: ['네', '아니요'] }],
      ['상태 없이 options', { message: '질문', options: ['네', '아니요'] }],
      ['message 없이 options', { state: 'INPUT_REQUIRED', options: ['네', '아니요'] }],
      ['공백 message + options', { state: 'INPUT_REQUIRED', message: '   ', options: ['네', '아니요'] }],
      ['options 1개', { state: 'INPUT_REQUIRED', message: '질문', options: ['네'] }],
      ['options 5개', { state: 'INPUT_REQUIRED', message: '질문', options: ['1', '2', '3', '4', '5'] }],
      ['41자 선택지', { state: 'INPUT_REQUIRED', message: '질문', options: ['가'.repeat(41), '아니요'] }],
      ['공백뿐인 선택지', { state: 'INPUT_REQUIRED', message: '질문', options: ['   ', '아니요'] }],
      ['이모지 41개(코드 포인트 41)', { state: 'INPUT_REQUIRED', message: '질문', options: ['😀'.repeat(41), '아니요'] }],
    ])('options 검증 실패: %s', async (_label, extra) => {
      const c = mockClient();
      await expect(reportTool(c).handler({ issueKey: 'WP-12', ...extra })).rejects.toThrow();
      expect(c.reportAgentWork).not.toHaveBeenCalled();
    });

    it('options 길이는 서버처럼 코드 포인트로 센다 — 이모지 40개(UTF-16 80단위)도 통과(WP-1569)', async () => {
      const c = mockClient();
      const emoji40 = '😀'.repeat(40);
      await reportTool(c).handler({ issueKey: 'WP-12', state: 'INPUT_REQUIRED', message: '질문', options: [emoji40, '아니요'] });
      expect(c.reportAgentWork).toHaveBeenCalledWith('WP-12', { state: 'INPUT_REQUIRED', message: '질문', options: [emoji40, '아니요'] });
    });

    it('앞뒤 공백을 걷으면 같아지는 options 는 서버 400 대신 분명한 메시지로 거절한다(WP-1569)', async () => {
      const c = mockClient();
      await expect(
        reportTool(c).handler({ issueKey: 'WP-12', state: 'INPUT_REQUIRED', message: '질문', options: ['네', ' 네 ', '아니요'] }),
      ).rejects.toThrow('options must be distinct');
      expect(c.reportAgentWork).not.toHaveBeenCalled();
    });

    it.each([
      ['stepsDone 만', { stepsDone: 2 }],
      ['stepsTotal 만', { stepsTotal: 5 }],
      ['stepsDone > stepsTotal', { stepsDone: 6, stepsTotal: 5 }],
      ['progress 101', { progress: 101 }],
      ['note 121자', { note: 'a'.repeat(121) }],
    ])('입력 검증 실패: %s', async (_label, extra) => {
      const c = mockClient();
      await expect(reportTool(c).handler({ issueKey: 'WP-12', ...extra })).rejects.toThrow();
      expect(c.reportAgentWork).not.toHaveBeenCalled();
    });
  });

  it('WP-3317: get_issue_detail 의 잠긴 드라이브 링크는 {locked, name} 뿐이다', async () => {
    const c = mockClient();
    vi.mocked(c.getIssueDetail).mockResolvedValue({ issueKey: 'WP-12', summary: { title: 'T' }, comments: [] });
    vi.mocked(c.getIssueDriveLinks).mockResolvedValue([
      { locked: true, linkId: 3, createdById: 4321, createdAt: '2026-10-01T00:00:00Z' },
      { locked: false, linkId: 4, driveFileId: 77, fileId: 9911, name: '견적서.pdf', spaceName: '영업', availability: 'ACTIVE', createdById: 4321 },
    ]);
    const out = JSON.parse(resultText(await buildSharedIssueTools(c).find((t) => t.name === 'get_issue_detail')!.handler({ issueKey: 'WP-12' })));
    expect(out.driveLinks).toEqual([
      { locked: true, name: '볼 권한이 없는 파일' },
      { driveFileId: 77, name: '견적서.pdf', spaceName: '영업' },
    ]);
  });

  it('WP-356: get_issue_detail 은 워처(username·name)와 드라이브 링크(driveFileId·이름)를 숫자 사용자 ID·core fileId 없이 동봉한다', async () => {
    const c = mockClient();
    vi.mocked(c.getIssueDetail).mockResolvedValue({ issueKey: 'WP-12', summary: { title: 'T' }, comments: [] });
    vi.mocked(c.getIssueWatchers).mockResolvedValue([{ userId: 4321, username: 'bob', name: '밥' }]);
    vi.mocked(c.getIssueDriveLinks).mockResolvedValue([
      { driveFileId: 77, fileId: 9911, name: '견적서.pdf', mimeType: 'application/pdf', sizeBytes: 10, hasThumbnail: false, spaceId: 3,
        spaceName: '영업', availability: 'ACTIVE', createdById: 4321, createdAt: '2026-10-01T00:00:00Z' },
      { driveFileId: 78, fileId: 9912, name: '옛 파일', spaceId: 3, spaceName: '영업', availability: 'TRASHED', createdById: 4321 },
    ]);
    const raw = resultText(await buildSharedIssueTools(c).find((t) => t.name === 'get_issue_detail')!.handler({ issueKey: 'WP-12' }));
    const out = JSON.parse(raw);
    expect(out.watchers).toEqual([{ username: 'bob', name: '밥' }]);
    expect(out.driveLinks).toEqual([
      { driveFileId: 77, name: '견적서.pdf', spaceName: '영업' },
      { driveFileId: 78, name: '옛 파일', spaceName: '영업', availability: 'TRASHED' },
    ]);
    expect(raw).not.toMatch(/4321|9911|createdById|"fileId"/);
    // 링크가 없으면 키를 싣지 않는다.
    vi.mocked(c.getIssueDriveLinks).mockResolvedValue([]);
    const none = JSON.parse(resultText(await buildSharedIssueTools(c).find((t) => t.name === 'get_issue_detail')!.handler({ issueKey: 'WP-12' })));
    expect(none).not.toHaveProperty('driveLinks');
  });

  /** WP-2340: 개발 정보 응답(Task 5 모양) 생성 — 목록은 n 개씩. */
  const devResponse = (n: number, over: Record<string, unknown> = {}) => ({
    connected: true,
    enabled: true,
    lastSyncedAt: '2026-12-04T00:00:00Z',
    lastError: null,
    mergeRequests: Array.from({ length: n }, (_, i) => ({
      iid: i + 1, title: 'MR ' + (i + 1), state: 'OPENED', sourceBranch: 'feat/' + (i + 1), targetBranch: 'main',
      pipelineStatus: 'success', url: 'https://gl/mr/' + (i + 1), author: 'bob', updatedAt: '2026-12-04T00:00:00Z',
    })),
    branches: Array.from({ length: n }, (_, i) => ({ name: 'feat/' + (i + 1), url: 'https://gl/b/' + (i + 1), committedAt: '2026-12-04T00:00:00Z' })),
    commits: Array.from({ length: n }, (_, i) => ({ sha: 'abc' + (i + 1), title: 'C ' + (i + 1), author: 'bob', url: 'https://gl/c', committedAt: '2026-12-04T00:00:00Z' })),
    ...over,
  });
  const detailOut = async (c: ReturnType<typeof mockClient>) => {
    vi.mocked(c.getIssueDetail).mockResolvedValue({ issueKey: 'WP-12', summary: { title: 'T' }, comments: [] });
    return JSON.parse(resultText(await buildSharedIssueTools(c).find((t) => t.name === 'get_issue_detail')!.handler({ issueKey: 'WP-12' })));
  };

  it('WP-2340: get_issue_detail 은 GitLab 개발 정보를 최근 10개 + totals 로 줄여 싣는다', async () => {
    const c = mockClient();
    vi.mocked(c.getIssueDevelopment).mockResolvedValue(devResponse(12));
    const out = await detailOut(c);
    expect(out.development.connected).toBe(true);
    expect(out.development.mergeRequests).toHaveLength(10);
    expect(out.development.mergeRequests[0]).toEqual({
      iid: 1, title: 'MR 1', state: 'OPENED', source: 'feat/1', target: 'main', pipeline: 'success', url: 'https://gl/mr/1',
    });
    expect(out.development.branches).toHaveLength(10);
    expect(out.development.branches[0]).toEqual({ name: 'feat/1', url: 'https://gl/b/1' });
    expect(out.development.commits).toHaveLength(10);
    expect(out.development.commits[0]).toEqual({ sha: 'abc1', title: 'C 1', author: 'bob' });
    expect(out.development.totals).toEqual({ mergeRequests: 12, branches: 12, commits: 12 });
    expect(out.development).not.toHaveProperty('lastError');
  });

  it('WP-2340: 동기화 오류가 있으면 lastError 를 싣는다(목록이 비어도)', async () => {
    const c = mockClient();
    vi.mocked(c.getIssueDevelopment).mockResolvedValue(devResponse(0, { lastError: 'GitLab 401' }));
    const out = await detailOut(c);
    expect(out.development.lastError).toBe('GitLab 401');
    expect(out.development.totals).toEqual({ mergeRequests: 0, branches: 0, commits: 0 });
  });

  it.each([
    ['null', null],
    ['connected:false', { connected: false, enabled: true, mergeRequests: [], branches: [], commits: [] }],
    ['빈 목록·오류 없음', devResponse(0)],
  ])('WP-2340: 개발 정보가 %s 이면 development 키를 싣지 않는다', async (_label, value) => {
    const c = mockClient();
    vi.mocked(c.getIssueDevelopment).mockResolvedValue(value as Record<string, unknown> | null);
    expect(await detailOut(c)).not.toHaveProperty('development');
  });

  it('WP-2340: getIssueDevelopment 가 던져도 get_issue_detail 은 성공한다', async () => {
    const c = mockClient();
    vi.mocked(c.getIssueDevelopment).mockRejectedValue(new Error('boom'));
    const out = await detailOut(c);
    expect(out.issueKey).toBe('WP-12');
    expect(out).not.toHaveProperty('development');
  });

  describe('WP-2512: 이니셔티브 담긴 에픽 요약', () => {
    const epicRow = (n: number) => ({
      key: `CLA-${2804 + n}`, projectKey: 'CLA', number: 2804 + n, title: `에픽 ${n}`, status: 'IN_PROGRESS', statusName: '진행 중', statusColor: '#fff',
      startDate: n === 1 ? '2026-12-01' : null, dueDate: null, childTotal: 5, childDone: 2, openCount: 3,
    });
    const summary = (over: Record<string, unknown> = {}) => ({
      epicCount: 3, hiddenEpicCount: 1, childTotal: 10, childDone: 4, openCount: 6, startDate: '2026-12-01', dueDate: '2027-01-31', epics: [epicRow(1), epicRow(2)], ...over,
    });
    const initOut = async (c: ReturnType<typeof mockClient>, type: string) => {
      vi.mocked(c.getIssueDetail).mockResolvedValue({ issueKey: 'WP-12', summary: { title: 'T', type: { name: type } }, comments: [] });
      return JSON.parse(resultText(await buildSharedIssueTools(c).find((t) => t.name === 'get_issue_detail')!.handler({ issueKey: 'WP-12' })));
    };

    it('INITIATIVE 면 initiative 뷰를 싣는다', async () => {
      const c = mockClient();
      vi.mocked(c.getInitiativeSummary).mockResolvedValue(summary());
      const out = await initOut(c, 'INITIATIVE');
      expect(out.initiative).toEqual({
        epicCount: 3, hiddenEpicCount: 1, progress: { total: 10, done: 4 }, openCount: 6, startDate: '2026-12-01', dueDate: '2027-01-31',
        epics: [
          { key: 'CLA-2805', title: '에픽 1', status: '진행 중', startDate: '2026-12-01', progress: { total: 5, done: 2 }, openCount: 3 },
          { key: 'CLA-2806', title: '에픽 2', status: '진행 중', progress: { total: 5, done: 2 }, openCount: 3 },
        ],
      });
    });

    it('볼 수 없는 에픽만이면 epics 빈 배열 + hiddenEpicCount', async () => {
      const c = mockClient();
      vi.mocked(c.getInitiativeSummary).mockResolvedValue(summary({ epicCount: 2, hiddenEpicCount: 2, epics: [], startDate: null, dueDate: null }));
      const out = await initOut(c, 'INITIATIVE');
      expect(out.initiative.epics).toEqual([]);
      expect(out.initiative.hiddenEpicCount).toBe(2);
      expect(out.initiative).not.toHaveProperty('startDate');
    });

    it('요약이 reject 돼도 상세는 성공하고 initiative 대신 initiativeUnavailable 을 싣는다(리뷰 후속)', async () => {
      const c = mockClient();
      vi.mocked(c.getInitiativeSummary).mockRejectedValue(new Error('boom'));
      const out = await initOut(c, 'INITIATIVE');
      expect(out.issueKey).toBe('WP-12');
      expect(out).not.toHaveProperty('initiative');
      expect(out.initiativeUnavailable).toBe(true);
    });

    it('에픽이 상한을 넘으면 앞 INITIATIVE_EPIC_LIMIT 개만 싣고 epicsOmitted 로 나머지 수를 알린다(리뷰 후속)', async () => {
      const c = mockClient();
      const epics = Array.from({ length: INITIATIVE_EPIC_LIMIT + 3 }, (_, i) => epicRow(i + 1));
      vi.mocked(c.getInitiativeSummary).mockResolvedValue(summary({ epicCount: epics.length, hiddenEpicCount: 0, epics }));
      const out = await initOut(c, 'INITIATIVE');
      expect(out.initiative.epics).toHaveLength(INITIATIVE_EPIC_LIMIT);
      expect(out.initiative.epics[0].key).toBe('CLA-2805');
      expect(out.initiative.epicsOmitted).toBe(3);
      expect(out.initiative.epicCount).toBe(INITIATIVE_EPIC_LIMIT + 3);
    });

    it('에픽이 상한 이하면 epicsOmitted 를 싣지 않는다', async () => {
      const c = mockClient();
      const epics = Array.from({ length: INITIATIVE_EPIC_LIMIT }, (_, i) => epicRow(i + 1));
      vi.mocked(c.getInitiativeSummary).mockResolvedValue(summary({ epicCount: epics.length, hiddenEpicCount: 0, epics }));
      const out = await initOut(c, 'INITIATIVE');
      expect(out.initiative.epics).toHaveLength(INITIATIVE_EPIC_LIMIT);
      expect(out.initiative).not.toHaveProperty('epicsOmitted');
    });

    it('TASK 는 요약을 부르지 않고 initiativeUnavailable 도 싣지 않는다', async () => {
      const c = mockClient();
      const out = await initOut(c, 'TASK');
      expect(c.getInitiativeSummary).not.toHaveBeenCalled();
      expect(out).not.toHaveProperty('initiative');
      expect(out).not.toHaveProperty('initiativeUnavailable');
    });
  });

  it('WP-356: create_issue 는 labels·milestone·cycles 이름을 id 로 바꿔 생성 요청 한 번에 싣는다', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'create_issue')!;
    await t.handler({ projectKey: 'WP', title: '새 이슈', labels: ['urgent'], milestone: 'v1.0', cycles: ['Sprint 3'] });
    expect(c.createIssue).toHaveBeenCalledTimes(1);
    expect(c.createIssue).toHaveBeenCalledWith('WP', expect.objectContaining({ labelIds: [100], milestoneId: 7, cycleIds: [30] }));
    // 후속 쓰기 호출이 없다(원자적 생성).
    expect(c.replaceIssueLabels).not.toHaveBeenCalled();
    expect(c.replaceIssueCycles).not.toHaveBeenCalled();
    expect(c.updateIssueContent).not.toHaveBeenCalled();
  });

  // WP-2312: 템플릿 이름으로 만들기 — 본문·라벨·우선순위는 템플릿 값, 준 값은 템플릿을 이긴다.
  describe('create_issue template (WP-2312)', () => {
    const FUNC = { id: 11, typeId: 2, name: '기능 결함', body: '## 재현 절차', defaultPriority: 'HIGH', isDefault: true, position: 0, labels: [{ id: 501, name: '버그' }] };
    const PERF = { id: 12, typeId: 2, name: '성능 결함', body: '## 측정값', defaultPriority: null, isDefault: false, position: 1, labels: [] };
    const OTHER = { id: 13, typeId: 1, name: '기능 요청', body: '요청', defaultPriority: null, isDefault: false, position: 0, labels: [] };
    function withTemplates() {
      const c = mockClient();
      vi.mocked(c.getProjectIssueTemplates).mockResolvedValue([FUNC, PERF, OTHER]);
      return { c, t: buildSharedIssueTools(c).find((x) => x.name === 'create_issue')! };
    }

    it('본문·라벨·우선순위를 템플릿 값으로 채운다', async () => {
      const { c, t } = withTemplates();
      await t.handler({ projectKey: 'WP', title: '결함', type: 'BUG', template: '기능 결함' });
      expect(c.createIssue).toHaveBeenCalledWith('WP', expect.objectContaining({ typeId: 2, body: '## 재현 절차', priority: 'HIGH', labelIds: [501] }));
    });

    it('준 본문·우선순위·라벨은 템플릿을 이기고, 템플릿에 우선순위가 없으면 보내지 않는다', async () => {
      const { c, t } = withTemplates();
      await t.handler({ projectKey: 'WP', title: '결함', type: 'BUG', template: '기능 결함', body: '내 글', priority: 'LOW', labels: [] });
      expect(c.createIssue).toHaveBeenLastCalledWith('WP', expect.objectContaining({ body: '내 글', priority: 'LOW' }));
      // labels: [] 는 준 값이라 템플릿 라벨을 막는다 — labelIds 는 아예 실리지 않는다.
      expect((vi.mocked(c.createIssue).mock.calls.at(-1)![1] as Record<string, unknown>).labelIds).toBeUndefined();
      await t.handler({ projectKey: 'WP', title: '성능', type: 'BUG', template: '성능 결함' });
      const sent = vi.mocked(c.createIssue).mock.calls.at(-1)![1] as Record<string, unknown>;
      expect(sent.body).toBe('## 측정값');
      expect(sent.priority).toBeUndefined();
    });

    it('서버 값이 우선순위 enum 밖이면 템플릿 우선순위를 빼고 만든다', async () => {
      const { c, t } = withTemplates();
      vi.mocked(c.getProjectIssueTemplates).mockResolvedValue([{ ...FUNC, defaultPriority: 'URGENT' }]);
      await t.handler({ projectKey: 'WP', title: '결함', type: 'BUG', template: '기능 결함' });
      const sent = vi.mocked(c.createIssue).mock.calls.at(-1)![1] as Record<string, unknown>;
      expect(sent.body).toBe('## 재현 절차');
      expect(sent.priority).toBeUndefined();
    });

    it('type 만 주고 template 이 없으면 템플릿을 쓰지 않는다', async () => {
      const { c, t } = withTemplates();
      await t.handler({ projectKey: 'WP', title: '결함', type: 'BUG' });
      const sent = vi.mocked(c.createIssue).mock.calls.at(-1)![1] as Record<string, unknown>;
      expect(sent.body).toBeUndefined();
      expect(c.getProjectIssueTemplates).not.toHaveBeenCalled();
    });

    it('없는 이름이면 만들지 않고 그 유형에서 고를 수 있는 이름을 담아 실패한다(다른 유형 템플릿은 빠진다)', async () => {
      const { c, t } = withTemplates();
      await expect(t.handler({ projectKey: 'WP', title: 'x', type: 'BUG', template: '없는 것' })).rejects.toThrow(/사용 가능: 기능 결함, 성능 결함/);
      await expect(t.handler({ projectKey: 'WP', title: 'x', type: 'BUG', template: '기능 요청' })).rejects.toThrow(/사용 가능: 기능 결함, 성능 결함/);
      expect(c.createIssue).not.toHaveBeenCalled();
    });

    it('템플릿 목록 조회가 실패하면 만들지 않고 template 없이 만들라는 안내를 낸다', async () => {
      const { c, t } = withTemplates();
      vi.mocked(c.getProjectIssueTemplates).mockRejectedValue(new Error('404'));
      await expect(t.handler({ projectKey: 'WP', title: 'x', type: 'BUG', template: '기능 결함' })).rejects.toThrow(/template 없이 만드세요: 404/);
      expect(c.createIssue).not.toHaveBeenCalled();
    });

    it('template 만 주고 type 이 없으면 만들지 않는다', async () => {
      const { c, t } = withTemplates();
      await expect(t.handler({ projectKey: 'WP', title: 'x', template: '기능 결함' })).rejects.toThrow(/type 과 함께/);
      expect(c.createIssue).not.toHaveBeenCalled();
    });
  });

  // WP-1523: 서버가 준 화면 주소(url)를 결과에 옮긴다 — AI 가 본문에 주소를 지어내지 않고 이 값을 쓴다. 서버가 안 주면(공개 웹 주소 미설정) 키가 없다.
  it('WP-1523: create_issue 결과에 서버가 준 url 을 싣고, 없으면 키가 없다', async () => {
    const c = mockClient();
    vi.mocked(c.createIssue).mockResolvedValue({ projectKey: 'WP', number: 80, title: '새 이슈', url: 'https://works.example.com/projects/WP/issues/80' });
    const t = buildSharedIssueTools(c).find((x) => x.name === 'create_issue')!;
    const out = JSON.parse(resultText(await t.handler({ projectKey: 'WP', title: '새 이슈' })));
    expect(out.issueKey).toBe('WP-80');
    expect(out.url).toBe('https://works.example.com/projects/WP/issues/80');
    vi.mocked(c.createIssue).mockResolvedValue({ projectKey: 'WP', number: 81, title: 'x' });
    expect(JSON.parse(resultText(await t.handler({ projectKey: 'WP', title: 'x' })))).not.toHaveProperty('url');
  });

  // WP-1523: update_issue 는 내용 PATCH 응답의 화면 주소(url)를 결과에 옮긴다 — 내용을 고치지 않았으면 키가 없다.
  it('WP-1523: update_issue 결과에 내용 수정 응답의 url 을 싣는다', async () => {
    const c = mockClient();
    vi.mocked(c.updateIssueContent).mockResolvedValue({ summary: { number: 12 }, url: 'https://works.example.com/projects/WP/issues/12' });
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    const out = JSON.parse(resultText(await t.handler({ issueKey: 'WP-12', title: '고친 제목' })));
    expect(out).toMatchObject({ ok: true, url: 'https://works.example.com/projects/WP/issues/12' });
    vi.mocked(c.updateIssueContent).mockResolvedValue(undefined);
    expect(JSON.parse(resultText(await t.handler({ issueKey: 'WP-12', title: 'x' })))).not.toHaveProperty('url');
  });

  // WP-2113(리뷰 후속): version 은 호출자가 상세에서 읽어 넘긴 값만 쓴다 — 쓰기 직전에 새로 읽으면 서버 값과 언제나 같아
  // 충돌 검사를 건너뛰게 되기 때문이다(검토자 지적 「보호가 비어 있다」).
  it('update_issue content with title sends the version the caller read', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    await t.handler({ issueKey: 'WP-12', title: '새 제목', version: 7 });
    expect(c.getIssueDetail).not.toHaveBeenCalled();
    expect(c.updateIssueContent).toHaveBeenCalledWith('WP-12', expect.objectContaining({ title: '새 제목', version: 7 }));
  });

  // WP-2113(리뷰 후속): 본문만 바꾸는 경우도 같다 — 읽은 version 을 그대로 싣는다.
  it('update_issue content with body sends the version the caller read', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    await t.handler({ issueKey: 'WP-12', body: '새 본문', version: 7 });
    expect(c.getIssueDetail).not.toHaveBeenCalled();
    expect(c.updateIssueContent).toHaveBeenCalledWith('WP-12', expect.objectContaining({ body: '새 본문', version: 7 }));
  });

  // WP-2113(리뷰 후속): version 없이 제목·본문을 바꾸면 version 없이 그대로 보낸다 — 자동으로 방금 읽은 값을 붙이지 않고
  // 서버 409 로 막히게 한다(그 안내를 받아 호출자가 get_issue_detail 로 다시 읽어 재시도한다).
  it('update_issue content without version sends none', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    await t.handler({ issueKey: 'WP-12', title: '새 제목' });
    expect(c.getIssueDetail).not.toHaveBeenCalled();
    expect(c.updateIssueContent).toHaveBeenCalledWith('WP-12', expect.not.objectContaining({ version: expect.any(Number) }));
  });

  // WP-2113(리뷰 후속): 준 version 은 글 필드가 아닌 내용 변경에도 그대로 쓴다 — 호출자가 충돌 검사를 넘기면 언제든 한다.
  it('update_issue sends the caller version on a non-text content change', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    await t.handler({ issueKey: 'WP-12', priority: 'HIGH', version: 3 });
    expect(c.updateIssueContent).toHaveBeenCalledWith('WP-12', expect.objectContaining({ priority: 'HIGH', version: 3 }));
  });

  // WP-2113: 제목·본문 없는 내용 PATCH(상태·우선순위만)는 조회를 하지 않는다 — 불필요한 GET 을 늘리지 않는다.
  it('update_issue statusOnly makes no detail read', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    await t.handler({ issueKey: 'WP-12', status: 'IN_PROGRESS' });
    expect(c.getIssueDetail).not.toHaveBeenCalled();
    expect(c.updateIssueContent).toHaveBeenCalledWith('WP-12', expect.not.objectContaining({ version: expect.any(Number) }));
  });

  // WP-2113(리뷰 후속): 상세 조회는 더 이상 하지 않으므로, 읽기 실패와 무관하게 내용 PATCH 는 그대로 나간다.
  it('update_issue content write does not depend on a detail read', async () => {
    const c = mockClient();
    vi.mocked(c.getIssueDetail).mockRejectedValue(new Error('네트워크 오류'));
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    const out = JSON.parse(resultText(await t.handler({ issueKey: 'WP-12', title: '새 제목' })));
    expect(out.ok).toBe(true);
    expect(c.getIssueDetail).not.toHaveBeenCalled();
    expect(c.updateIssueContent).toHaveBeenCalledWith('WP-12', expect.objectContaining({ title: '새 제목' }));
  });

  // WP-2113(반려 ②): version 없이 보낸 내용 PATCH 가 서버 409 로 거절되면 무엇을 해야 하는지 함께 돌려준다 —
  // 안내가 없으면 호출자(AI)는 같은 요청을 그대로 되풀이한다.
  it('version 없는 내용 PATCH 의 409 에 재시도 힌트를 덧붙인다', async () => {
    const c = mockClient();
    vi.mocked(c.updateIssueContent).mockRejectedValue(
      Object.assign(new Error('conflict'), {
        // 실서버는 @ResponseStatus ErrorResponse JSON 을 준다 — 문자열 본문 mock 으로는 실물 shape 를 못 잡는다(WP-2113 리뷰 Minor).
        response: { status: 409, data: { status: 409, message: '제목·본문을 고치려면 이슈의 최신 내용을 다시 확인해 주세요: WP-12' } },
      }),
    );
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    const out = JSON.parse(resultText(await t.handler({ issueKey: 'WP-12', title: '새 제목' })));
    expect(out.ok).toBe(false);
    expect(out.results.content).toContain('제목·본문을 고치려면 이슈의 최신 내용을 다시 확인해 주세요: WP-12');
    expect(out.results.content).toContain('get_issue_detail 의 version 을 실어 다시 보내세요');
  });

  // WP-2113(반려 ②): version 을 싣고도 409 면 남이 먼저 저장한 경우라 서버 안내가 이미 충분하다 — 힌트를 겹쳐 붙이지 않는다.
  it('version 을 싣고 409 가 나면 재시도 힌트를 붙이지 않는다', async () => {
    const c = mockClient();
    vi.mocked(c.updateIssueContent).mockRejectedValue(
      Object.assign(new Error('conflict'), { response: { status: 409, data: '먼저 저장한 내용이 있습니다' } }),
    );
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    const out = JSON.parse(resultText(await t.handler({ issueKey: 'WP-12', title: '새 제목', version: 3 })));
    expect(out.results.content).toContain('먼저 저장한 내용이 있습니다');
    expect(out.results.content).not.toContain('실어 다시 보내세요');
  });

  // WP-2113(반려 ③): 내용을 바꾼 뒤 서버가 준 새 version 을 결과에 싣는다 — 뒤이어 하는 쓰기가 이 값으로 409 를 맞지 않게.
  it('내용 PATCH 성공 결과에 새 version 을 싣는다', async () => {
    const c = mockClient();
    vi.mocked(c.updateIssueContent).mockResolvedValue({ summary: { number: 12, version: 9 } });
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    const out = JSON.parse(resultText(await t.handler({ issueKey: 'WP-12', title: '새 제목', version: 8 })));
    expect(out).toMatchObject({ ok: true, version: 9 });
    // 응답에 version 이 없으면(이 mock 처럼) 키를 싣지 않는다 — 실서비스의 내용 PATCH 응답은 version 을 준다.
    vi.mocked(c.updateIssueContent).mockResolvedValue(undefined);
    const noContent = JSON.parse(resultText(await t.handler({ issueKey: 'WP-12', status: 'DONE' })));
    expect(noContent).not.toHaveProperty('version');
  });

  it('WP-356: create_issue 는 모르는 마일스톤·사이클이면 이슈를 만들지 않고 사용 가능 목록을 담아 throw', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'create_issue')!;
    await expect(t.handler({ projectKey: 'WP', title: 'x', milestone: 'v9' })).rejects.toThrow('사용 가능: v1.0');
    await expect(t.handler({ projectKey: 'WP', title: 'x', cycles: ['S9'] })).rejects.toThrow('사용 가능: Sprint 3');
    expect(c.createIssue).not.toHaveBeenCalled();
  });

  it('WP-394: create_issue 는 없는 라벨을 이름으로 넘기고(서버가 만든다) 새로 생길 이름을 createdLabels 로 알린다', async () => {
    const c = mockClient();
    vi.mocked(c.createIssue).mockResolvedValue({ projectKey: 'WP', number: 5, title: '새 이슈', status: 'TODO', priority: 'MID', assignees: [], labels: [] });
    const t = buildSharedIssueTools(c).find((x) => x.name === 'create_issue')!;
    const out = JSON.parse(resultText(await t.handler({ projectKey: 'WP', title: '새 이슈', labels: [' urgent', 'ai-fix', 'ai-fix'] })));
    // 있는 라벨은 id(구버전 API 도 기존 라벨을 지우지 않게), 없는 라벨만 이름 — 서버가 만든다.
    expect(c.createIssue).toHaveBeenCalledWith('WP', expect.objectContaining({ labelIds: [100], labelNames: ['ai-fix'] }));
    expect(out.createdLabels).toEqual(['ai-fix']);
  });

  it('WP-394: create_issue 는 빈 라벨 이름·40자 초과면 이슈를 만들지 않고 throw', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'create_issue')!;
    await expect(t.handler({ projectKey: 'WP', title: 'x', labels: [' '] })).rejects.toThrow('라벨 이름이 비어 있습니다.');
    await expect(t.handler({ projectKey: 'WP', title: 'x', labels: ['x'.repeat(41)] })).rejects.toThrow('40자 이하');
    expect(c.createIssue).not.toHaveBeenCalled();
  });

  it('WP-394: update_issue 는 있는 라벨 id·없는 라벨 이름으로 집합을 교체하고, 교체가 성공했을 때만 createdLabels 를 싣는다', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    const out = JSON.parse(resultText(await t.handler({ issueKey: 'WP-12', labels: ['urgent', 'ai-fix'] })));
    expect(c.replaceIssueLabels).toHaveBeenCalledWith('WP-12', [100], ['ai-fix']);
    expect(out).toEqual({ ok: true, results: { labels: 'ok' }, createdLabels: ['ai-fix'] });

    // 교체가 실패하면 서버 트랜잭션이 롤백돼 라벨도 생기지 않았다 — createdLabels 를 싣지 않는다.
    vi.mocked(c.replaceIssueLabels).mockRejectedValueOnce(new Error('이슈를 찾을 수 없습니다'));
    const failed = JSON.parse(resultText(await t.handler({ issueKey: 'WP-12', labels: ['ai-fix'] })));
    expect(failed).toEqual({ ok: false, results: { labels: 'failed: 이슈를 찾을 수 없습니다' } });
  });

  it('WP-2642: update_issue addLabels·removeLabels 는 PATCH 로 증분만 보내고 교체(PUT)는 부르지 않는다 — 없는 이름은 만들고(createdLabels) 뗄 없는 이름은 무시', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    const out = JSON.parse(resultText(await t.handler({ issueKey: 'WP-12', addLabels: ['ai-fix'], removeLabels: ['urgent', '없는라벨'] })));
    expect(c.patchIssueLabels).toHaveBeenCalledWith('WP-12', { add: [], remove: [100], addNames: ['ai-fix'] });
    expect(c.replaceIssueLabels).not.toHaveBeenCalled();
    expect(out).toEqual({ ok: true, results: { labels: 'ok' }, createdLabels: ['ai-fix'], ignored: ['없는라벨'] });

    // 뗄 이름이 전부 없는 라벨이면 바꿀 게 없어 호출하지 않는다.
    vi.mocked(c.patchIssueLabels).mockClear();
    const noop = JSON.parse(resultText(await t.handler({ issueKey: 'WP-12', removeLabels: ['없는라벨'] })));
    expect(c.patchIssueLabels).not.toHaveBeenCalled();
    expect(noop).toEqual({ ok: true, results: { labels: 'ok' }, ignored: ['없는라벨'] });
  });

  it('WP-2657: update_issue removeLabels·addLabels 는 NFD 한글 이름도 NFC 라벨로 맞춘다', async () => {
    const c = mockClient();
    vi.mocked(c.getProjectLabels).mockResolvedValue([{ id: 200, name: '버그'.normalize('NFC') }]);
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    const rm = JSON.parse(resultText(await t.handler({ issueKey: 'WP-12', removeLabels: ['버그'.normalize('NFD')] })));
    expect(c.patchIssueLabels).toHaveBeenCalledWith('WP-12', { add: [], remove: [200] });
    expect(rm.ignored).toBeUndefined();
    vi.mocked(c.patchIssueLabels).mockClear();
    const add = JSON.parse(resultText(await t.handler({ issueKey: 'WP-12', addLabels: ['버그'.normalize('NFD')] })));
    expect(c.patchIssueLabels).toHaveBeenCalledWith('WP-12', { add: [200], remove: [] });
    expect(add.createdLabels).toBeUndefined();
    // 표기만 다른 같은 이름을 add 와 remove 에 함께 주면 거절한다.
    await expect(t.handler({ issueKey: 'WP-12', addLabels: ['버그'.normalize('NFC')], removeLabels: ['버그'.normalize('NFD')] })).rejects.toThrow('함께 줄 수 없습니다');
  });

  it('WP-2662: update_issue removeLabels 에 보이지 않는 문자가 섞여도 라벨을 뗀다', async () => {
    const c = mockClient();
    vi.mocked(c.getProjectLabels).mockResolvedValue([{ id: 200, name: 'bug' }]);
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    const rm = JSON.parse(resultText(await t.handler({ issueKey: 'WP-12', removeLabels: ['bug\u200b'] })));
    expect(c.patchIssueLabels).toHaveBeenCalledWith('WP-12', { add: [], remove: [200] });
    expect(rm.ignored).toBeUndefined();
  });

  it('WP-2662: 「Bug」 추가 + 옛 「bug\u200b」 삭제는 서로 다른 라벨이라 막지 않는다', async () => {
    const c = mockClient();
    vi.mocked(c.getProjectLabels).mockResolvedValue([{ id: 1, name: 'Bug' }, { id: 2, name: 'bug\u200b' }]);
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    await t.handler({ issueKey: 'WP-12', addLabels: ['Bug'], removeLabels: ['bug\u200b'] });
    expect(c.patchIssueLabels).toHaveBeenCalledWith('WP-12', { add: [1], remove: [2] });
    // 같은 라벨로 풀리면 막는다.
    await expect(t.handler({ issueKey: 'WP-12', addLabels: ['bug'], removeLabels: ['BUG'] })).rejects.toThrow('함께 줄 수 없습니다');
    // 새로 만들 이름끼리 같아도 막는다.
    await expect(t.handler({ issueKey: 'WP-12', addLabels: ['new'], removeLabels: ['NEW\u200b'] })).rejects.toThrow('함께 줄 수 없습니다');
  });

  it('WP-2662: removeLabels 의 보이지 않는 문자만 든 이름은 ignored 로 보고하고 함께 준 다른 변경은 저장한다', async () => {
    const c = mockClient();
    vi.mocked(c.getProjectLabels).mockResolvedValue([{ id: 200, name: 'bug' }]);
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    const out = JSON.parse(resultText(await t.handler({ issueKey: 'WP-12', removeLabels: ['\u200b', 'bug'] })));
    expect(c.patchIssueLabels).toHaveBeenCalledWith('WP-12', { add: [], remove: [200] });
    expect(out.ok).toBe(true);
    expect(out.ignored).toEqual(['\u200b']);
  });

  it('WP-2662: 담당자 겹침은 username 키(앞뒤 공백·대소문자 무시)로 본다', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    await expect(t.handler({ issueKey: 'WP-12', addAssignees: ['Alice '], removeAssignees: ['alice'] })).rejects.toThrow('같은 담당자을(를) 추가와 삭제에 함께 줄 수 없습니다');
  });

  it('WP-2662: 다듬으면 빈 이름끼리는 겹침이 아니라 빈 이름으로 거절한다', async () => {
    const c = mockClient();
    vi.mocked(c.getProjectLabels).mockResolvedValue([{ id: 200, name: 'bug' }]);
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    await expect(t.handler({ issueKey: 'WP-12', addLabels: [' '], removeLabels: ['\u200b'] })).rejects.toThrow('비어 있습니다');
  });

  it('WP-2642: update_issue addAssignees·removeAssignees(me 포함)는 PATCH 로 증분만 보낸다', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    vi.mocked(c.getIssueDetail).mockResolvedValue({ issueKey: 'WP-12', summary: { assignees: [{ id: 10, username: 'alice' }] }, comments: [] });
    const out = JSON.parse(resultText(await t.handler({ issueKey: 'WP-12', removeAssignees: ['me'] })));
    expect(c.patchIssueAssignees).toHaveBeenCalledWith('WP-12', { add: [], remove: [10] });
    expect(c.replaceIssueAssignees).not.toHaveBeenCalled();
    expect(out).toEqual({ ok: true, results: { assignees: 'ok' } });
    await t.handler({ issueKey: 'WP-12', addAssignees: ['alice'] });
    expect(c.patchIssueAssignees).toHaveBeenLastCalledWith('WP-12', { add: [10], remove: [] });
  });

  it('WP-2642: removeAssignees 는 이슈의 지금 담당에서 이름을 찾아 뺀다 — 프로젝트를 떠난 담당도 빼고, 담당이 아닌 이름은 무시하며, 함께 준 status 는 저장한다', async () => {
    const c = mockClient();
    // 지금 담당: alice(10), 프로젝트를 떠난 ghost(77) — getProjectMembers 에는 alice 만 있다.
    vi.mocked(c.getIssueDetail).mockResolvedValue({ issueKey: 'WP-12', summary: { assignees: [{ id: 10, username: 'alice' }, { id: 77, username: 'ghost' }] }, comments: [] });
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    const out = JSON.parse(resultText(await t.handler({ issueKey: 'WP-12', status: 'DONE', removeAssignees: ['ghost', 'nobody'] })));
    expect(c.patchIssueAssignees).toHaveBeenCalledWith('WP-12', { add: [], remove: [77] });
    expect(out.ok).toBe(true);
    expect(out.results.assignees).toBe('ok');
    expect(c.updateIssueContent).toHaveBeenCalled();
    // 담당이 아닌 이름뿐이면 바꿀 게 없어 호출하지 않는다.
    vi.mocked(c.patchIssueAssignees).mockClear();
    await t.handler({ issueKey: 'WP-12', removeAssignees: ['nobody'] });
    expect(c.patchIssueAssignees).not.toHaveBeenCalled();
  });

  it('WP-2642 리뷰 후속: 무시한 removeAssignees·removeLabels 이름은 결과의 ignored 로 돌려준다(성공 판정은 그대로)', async () => {
    const c = mockClient();
    vi.mocked(c.getIssueDetail).mockResolvedValue({ issueKey: 'WP-12', summary: { assignees: [{ id: 10, username: 'alice' }] }, comments: [] });
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    const out = JSON.parse(resultText(await t.handler({ issueKey: 'WP-12', removeAssignees: ['alice', 'typo'], removeLabels: ['없는라벨'] })));
    expect(out.ok).toBe(true);
    expect(out.ignored).toEqual(['typo', '없는라벨']);
    // 무시한 이름이 없으면 ignored 키 자체가 없다.
    const out2 = JSON.parse(resultText(await t.handler({ issueKey: 'WP-12', removeAssignees: ['alice'] })));
    expect(out2.ignored).toBeUndefined();
  });

  it('WP-2642 리뷰 후속: 같은 이름을 add 와 remove 에 함께 주면 쓰기 전에 거절하고 아무것도 쓰지 않는다', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    await expect(t.handler({ issueKey: 'WP-12', status: 'DONE', addLabels: ['버그'], removeLabels: [' 버그 '] })).rejects.toThrow('함께 줄 수 없습니다: 버그');
    await expect(t.handler({ issueKey: 'WP-12', addAssignees: ['alice'], removeAssignees: ['Alice'] })).rejects.toThrow('함께 줄 수 없습니다: alice');
    expect(c.updateIssueContent).not.toHaveBeenCalled();
    expect(c.patchIssueLabels).not.toHaveBeenCalled();
    expect(c.patchIssueAssignees).not.toHaveBeenCalled();
    // WP-2662: 라벨 겹침은 풀린 라벨 id 로 보므로 프로젝트 라벨은 읽지만(쓰기 전), 담당자 겹침은 이름을 풀기 전에 거절한다.
    expect(c.getProjectMembers).not.toHaveBeenCalled();
  });

  it('WP-2642 리뷰 후속: addAssignees ["me"] 와 removeAssignees [내 username] 은 id 로 풀린 뒤 쓰기 전에 거절하고 username 으로 알린다', async () => {
    const c = mockClient();
    vi.mocked(c.getMe).mockResolvedValue({ id: 10, username: 'alice' } as never);
    vi.mocked(c.getIssueDetail).mockResolvedValue({ issueKey: 'WP-12', summary: { assignees: [{ id: 10, username: 'alice' }] }, comments: [] });
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    await expect(t.handler({ issueKey: 'WP-12', status: 'DONE', addAssignees: ['me'], removeAssignees: ['alice'] })).rejects.toThrow('함께 줄 수 없습니다: me');
    expect(c.updateIssueContent).not.toHaveBeenCalled();
    expect(c.patchIssueAssignees).not.toHaveBeenCalled();
  });

  it('WP-2642 리뷰 후속: removeLabels 의 없는 이름은 throw 없이 trim·대소문자 무시로 한 번씩만 ignored 에 담긴다(빈 이름은 무시)', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    const out = JSON.parse(resultText(await t.handler({ issueKey: 'WP-12', removeLabels: [' Ghost ', 'ghost', '', 'GHOST'] })));
    expect(out.ok).toBe(true);
    expect(out.ignored).toEqual(['Ghost']);
    expect(c.patchIssueLabels).not.toHaveBeenCalled();
  });

  it('WP-2642: update_issue 는 교체 인자와 증분 인자를 함께 주면 아무것도 쓰지 않고 거절한다', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    await expect(t.handler({ issueKey: 'WP-12', title: 'x', labels: ['a'], addLabels: ['b'] })).rejects.toThrow('함께 줄 수 없습니다');
    await expect(t.handler({ issueKey: 'WP-12', assignees: ['alice'], removeAssignees: ['alice'] })).rejects.toThrow('함께 줄 수 없습니다');
    expect(c.updateIssueContent).not.toHaveBeenCalled();
    expect(c.patchIssueLabels).not.toHaveBeenCalled();
    expect(c.patchIssueAssignees).not.toHaveBeenCalled();
  });

  it('WP-933: create_issue 는 components 이름(대소문자 무시)을 componentIds 로 바꿔 생성 요청 한 번에 싣는다', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'create_issue')!;
    await t.handler({ projectKey: 'WP', title: '새 이슈', components: ['compute', 'Storage'] });
    expect(c.getProjectComponents).toHaveBeenCalledWith('WP');
    expect(c.createIssue).toHaveBeenCalledTimes(1);
    expect(c.createIssue).toHaveBeenCalledWith('WP', expect.objectContaining({ componentIds: [21, 22] }));
    expect(c.replaceIssueComponents).not.toHaveBeenCalled();
  });

  it('WP-933: create_issue 는 components 를 안 주면 구성요소를 조회하지 않고 componentIds 도 보내지 않는다', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'create_issue')!;
    await t.handler({ projectKey: 'WP', title: '새 이슈' });
    expect(c.getProjectComponents).not.toHaveBeenCalled();
    expect(vi.mocked(c.createIssue).mock.calls[0][1].componentIds).toBeUndefined();
  });

  it('WP-933: 없는 구성요소 이름이면 만들지 않고 이슈 생성 전에 사용 가능 목록을 담아 throw 한다', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'create_issue')!;
    await expect(t.handler({ projectKey: 'WP', title: 'x', components: ['Network'] })).rejects.toThrow('사용 가능: Compute, Storage');
    expect(c.createIssue).not.toHaveBeenCalled();
  });

  it('WP-933: 보관된 구성요소 이름은 새로 붙일 수 없어 이슈 생성 전에 throw 한다', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'create_issue')!;
    await expect(t.handler({ projectKey: 'WP', title: 'x', components: ['옛 구성요소'] })).rejects.toThrow('보관');
    expect(c.createIssue).not.toHaveBeenCalled();
  });

  it('WP-933: update_issue 는 components 를 집합 교체로 PUT 하고 결과에 components 를 싣는다', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    const out = JSON.parse(resultText(await t.handler({ issueKey: 'WP-12', components: ['Compute'] })));
    expect(c.replaceIssueComponents).toHaveBeenCalledWith('WP-12', [21]);
    expect(out).toEqual({ ok: true, results: { components: 'ok' } });
  });

  it('WP-933: update_issue 의 components: [] 는 구성요소 조회 없이 비운다', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    await t.handler({ issueKey: 'WP-12', components: [] });
    expect(c.getProjectComponents).not.toHaveBeenCalled();
    expect(c.replaceIssueComponents).toHaveBeenCalledWith('WP-12', []);
  });

  it('WP-933: update_issue 는 없는 구성요소 이름이면 다른 필드도 쓰지 않고 throw 한다', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    await expect(t.handler({ issueKey: 'WP-12', title: '바꿈', components: ['Network'] })).rejects.toThrow('사용 가능: Compute, Storage');
    expect(c.updateIssueContent).not.toHaveBeenCalled();
    expect(c.replaceIssueComponents).not.toHaveBeenCalled();
  });

  it('WP-933: update_issue 는 새로 붙이려는 보관 구성요소를 쓰기 전에 거절하지만, 이미 붙어 있는 보관 구성요소는 유지하게 둔다', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    vi.mocked(c.getIssueDetail).mockResolvedValue({ summary: { components: [{ id: 22, name: 'Storage', archived: false }] } });
    await expect(t.handler({ issueKey: 'WP-12', title: '바꿈', components: ['옛 구성요소'] })).rejects.toThrow('보관');
    expect(c.updateIssueContent).not.toHaveBeenCalled();
    expect(c.replaceIssueComponents).not.toHaveBeenCalled();

    vi.mocked(c.getIssueDetail).mockResolvedValue({ summary: { components: [{ id: 23, name: '옛 구성요소', archived: true }] } });
    await t.handler({ issueKey: 'WP-12', components: ['옛 구성요소', 'Compute'] });
    expect(c.replaceIssueComponents).toHaveBeenCalledWith('WP-12', [23, 21]);
  });

  it('WP-888: createIssueSetsVersionsAfterCreate — 이름을 해석해 이슈를 만든 뒤 PUT versions 로 두 종류를 붙이고 결과에 싣는다', async () => {
    const c = mockClient();
    vi.mocked(c.createIssue).mockResolvedValue({ number: 7, issueKey: 'WP-7', title: 'x' });
    vi.mocked(c.replaceIssueVersions).mockResolvedValue({ fixVersions: [{ id: 31, name: 'v1.0', status: 'UNRELEASED' }], affectsVersions: [{ id: 32, name: 'v0.9', status: 'RELEASED' }] });
    const t = buildSharedIssueTools(c).find((x) => x.name === 'create_issue')!;
    const out = JSON.parse(resultText(await t.handler({ projectKey: 'WP', title: 'x', fixVersions: ['V1.0'], affectsVersions: ['v0.9'] })));
    expect(vi.mocked(c.createIssue).mock.calls[0][1]).not.toHaveProperty('fixVersionIds');
    expect(c.replaceIssueVersions).toHaveBeenCalledWith('WP-7', { fixVersionIds: [31], affectsVersionIds: [32] });
    expect(out).toMatchObject({ issueKey: 'WP-7', fixVersions: ['v1.0'], affectsVersions: ['v0.9'] });
    expect(out).not.toHaveProperty('versionsError');
  });

  it('WP-888: create_issue 는 버전을 안 주면 버전 조회·PUT 을 하지 않는다', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'create_issue')!;
    await t.handler({ projectKey: 'WP', title: 'x' });
    expect(c.getProjectVersions).not.toHaveBeenCalled();
    expect(c.replaceIssueVersions).not.toHaveBeenCalled();
  });

  it('WP-888: unknownVersionFailsBeforeWrite — 없는 버전 이름이면 이슈를 만들지 않고 사용 가능 목록을 담아 throw 한다', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'create_issue')!;
    await expect(t.handler({ projectKey: 'WP', title: 'x', fixVersions: ['v9'] })).rejects.toThrow('사용 가능: v1.0, v0.9');
    expect(c.createIssue).not.toHaveBeenCalled();
    expect(c.replaceIssueVersions).not.toHaveBeenCalled();
  });

  it('WP-888: archivedVersionFailsOnCreate — 보관된 버전은 이슈를 만들기 전에 거절한다', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'create_issue')!;
    await expect(t.handler({ projectKey: 'WP', title: 'x', affectsVersions: ['v0.1'] })).rejects.toThrow('보관');
    expect(c.createIssue).not.toHaveBeenCalled();
  });

  it('WP-888: 만든 뒤 버전 붙이기가 실패하면 이슈는 남기고 versionsError 로 알린다', async () => {
    const c = mockClient();
    vi.mocked(c.createIssue).mockResolvedValue({ number: 7, issueKey: 'WP-7', title: 'x' });
    vi.mocked(c.replaceIssueVersions).mockRejectedValue(new Error('서버 오류'));
    const t = buildSharedIssueTools(c).find((x) => x.name === 'create_issue')!;
    const out = JSON.parse(resultText(await t.handler({ projectKey: 'WP', title: 'x', fixVersions: ['v1.0'] })));
    expect(out.issueKey).toBe('WP-7');
    expect(out.versionsError).toContain('서버 오류');
  });

  // WP-1456: 생성 응답은 cycles 가 null 이라, 사이클을 붙여 만들면 다시 읽어 결과에 싣는다(안 그러면 「사이클 없음」으로 읽힌다).
  it('WP-1456: 사이클을 주고 만들면 getIssueCycles 로 다시 읽어 결과에 {name, status} 로 싣는다', async () => {
    const c = mockClient();
    vi.mocked(c.createIssue).mockResolvedValue({ number: 7, issueKey: 'WP-7', title: 'x', cycles: null });
    vi.mocked(c.getIssueCycles).mockResolvedValue([{ id: 30, name: 'Sprint 3', status: 'ACTIVE' }]);
    const t = buildSharedIssueTools(c).find((x) => x.name === 'create_issue')!;
    const out = JSON.parse(resultText(await t.handler({ projectKey: 'WP', title: 'x', cycles: ['Sprint 3'] })));
    expect(vi.mocked(c.createIssue).mock.calls[0][1].cycleIds).toEqual([30]);
    expect(c.getIssueCycles).toHaveBeenCalledWith('WP-7');
    expect(out.cycles).toStrictEqual([{ name: 'Sprint 3', status: 'ACTIVE' }]);
    expect(out).not.toHaveProperty('cyclesError');
  });

  it('WP-1456: 사이클 없이 만들면 getIssueCycles 를 부르지 않고 cycles 키도 없다', async () => {
    const c = mockClient();
    vi.mocked(c.createIssue).mockResolvedValue({ number: 7, issueKey: 'WP-7', title: 'x', cycles: null });
    const t = buildSharedIssueTools(c).find((x) => x.name === 'create_issue')!;
    const out = JSON.parse(resultText(await t.handler({ projectKey: 'WP', title: 'x' })));
    expect(c.getIssueCycles).not.toHaveBeenCalled();
    expect(out).not.toHaveProperty('cycles');
    expect(out).not.toHaveProperty('cyclesError');
  });

  it('WP-1456: 만든 뒤 사이클 다시 읽기가 실패해도 이슈는 돌려주고 cyclesError 로 알린다', async () => {
    const c = mockClient();
    vi.mocked(c.createIssue).mockResolvedValue({ number: 7, issueKey: 'WP-7', title: 'x', cycles: null });
    vi.mocked(c.getIssueCycles).mockRejectedValue(new Error('서버 오류'));
    const t = buildSharedIssueTools(c).find((x) => x.name === 'create_issue')!;
    const out = JSON.parse(resultText(await t.handler({ projectKey: 'WP', title: 'x', cycles: ['Sprint 3'] })));
    expect(out.issueKey).toBe('WP-7');
    expect(out).not.toHaveProperty('cycles');
    expect(out.cyclesError).toContain('서버 오류');
  });

  it('WP-888: updateReplacesOnlyGivenKind — fixVersions 만 주면 PUT 본문에 그 종류만 싣는다', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    const out = JSON.parse(resultText(await t.handler({ issueKey: 'WP-12', fixVersions: ['v1.0', 'v0.9'] })));
    expect(c.replaceIssueVersions).toHaveBeenCalledWith('WP-12', { fixVersionIds: [31, 32] });
    expect(out).toEqual({ ok: true, results: { versions: 'ok' } });
  });

  it('WP-888: update_issue 의 affectsVersions: [] 는 조회 없이 그 종류만 비운다', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    await t.handler({ issueKey: 'WP-12', affectsVersions: [] });
    expect(c.getProjectVersions).not.toHaveBeenCalled();
    expect(c.replaceIssueVersions).toHaveBeenCalledWith('WP-12', { affectsVersionIds: [] });
  });

  it('WP-888: update_issue 는 없는 버전이면 다른 필드도 쓰지 않고 throw 한다', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    await expect(t.handler({ issueKey: 'WP-12', title: '바꿈', fixVersions: ['v9'] })).rejects.toThrow('사용 가능: v1.0, v0.9');
    expect(c.updateIssueContent).not.toHaveBeenCalled();
    expect(c.replaceIssueVersions).not.toHaveBeenCalled();
  });

  it('WP-888: updateKeepsAttachedArchived — 같은 종류로 이미 붙은 보관 버전은 유지하고, 새로 붙이는 보관 버전·다른 종류는 거절한다', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    vi.mocked(c.getIssueDetail).mockResolvedValue({ summary: { fixVersions: [{ id: 33, name: 'v0.1', status: 'ARCHIVED' }], affectsVersions: [] } });
    await t.handler({ issueKey: 'WP-12', fixVersions: ['v0.1', 'v1.0'] });
    expect(c.replaceIssueVersions).toHaveBeenCalledWith('WP-12', { fixVersionIds: [33, 31] });
    // 수정 버전으로 붙은 보관 버전은 영향 버전으로는 새로 붙이는 것이라 거절된다.
    vi.mocked(c.replaceIssueVersions).mockClear();
    await expect(t.handler({ issueKey: 'WP-12', affectsVersions: ['v0.1'] })).rejects.toThrow('보관');
    expect(c.replaceIssueVersions).not.toHaveBeenCalled();
  });

  it('WP-745: update_issue 는 유형과 부모를 함께 바꾸면 유형 요청 하나에 부모를 실어 보낸다', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    const out = JSON.parse(resultText(await t.handler({ issueKey: 'WP-12', type: 'BUG', parent: 'WP-3' })));
    expect(c.setIssueType).toHaveBeenCalledWith('WP-12', 2, 3);
    expect(c.setIssueParent).not.toHaveBeenCalled();
    expect(out).toEqual({ ok: true, results: { type: 'ok', parent: 'ok' } });

    // 부모만 바꾸거나 부모를 떼는 것(null)은 지금처럼 부모 요청으로 따로 보낸다.
    vi.mocked(c.setIssueType).mockClear();
    await t.handler({ issueKey: 'WP-12', type: 'BUG', parent: null });
    expect(c.setIssueType).toHaveBeenCalledWith('WP-12', 2);
    expect(c.setIssueParent).toHaveBeenCalledWith('WP-12', null);
  });

  it('WP-2097: update_issue 유형 변경에 relateToReleasedParent 를 주면 같은 옵션으로 부르고, 결과에 releasedParentKey 를 싣는다', async () => {
    const c = mockClient();
    vi.mocked(c.setIssueType).mockResolvedValue({ releasedParentKey: 'WP-3' });
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    const out = JSON.parse(resultText(await t.handler({ issueKey: 'WP-12', type: 'BUG', relateToReleasedParent: true })));
    expect(c.setIssueType).toHaveBeenCalledWith('WP-12', 2, undefined, { relateToReleasedParent: true });
    expect(out).toEqual({ ok: true, results: { type: 'ok' }, releasedParentKey: 'WP-3' });

    // 유형과 부모를 함께 바꿔도 같은 옵션을 실어 보낸다 — 옛 상위가 풀리는 것은 이 경로뿐이다.
    vi.mocked(c.setIssueType).mockClear();
    await t.handler({ issueKey: 'WP-12', type: 'BUG', parent: 'WP-3', relateToReleasedParent: true });
    expect(c.setIssueType).toHaveBeenCalledWith('WP-12', 2, 3, { relateToReleasedParent: true });

    // 옵션을 안 주면 3개 인자로 부르고(생략 = 서버 기본 끄기), 상위가 안 바뀌었으면(null) 결과에 키도 없다.
    vi.mocked(c.setIssueType).mockClear();
    vi.mocked(c.setIssueType).mockResolvedValue({ releasedParentKey: null });
    const plain = JSON.parse(resultText(await t.handler({ issueKey: 'WP-12', type: 'BUG' })));
    expect(c.setIssueType).toHaveBeenCalledWith('WP-12', 2);
    expect(plain).toEqual({ ok: true, results: { type: 'ok' } });
  });

  it('WP-2097 리뷰 후속: relateToReleasedParent 는 type 없이 또는 parent: null 과 함께 오면 쓰기 전에 에러로 돌려준다', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;

    // type 없음 — 옵션을 실 유형 요청이 없다(말없이 무시하지 않음).
    await expect(t.handler({ issueKey: 'WP-12', title: '바꿈', relateToReleasedParent: true })).rejects.toThrow('type 과 함께');
    // parent: null — 부모 해제는 setIssueParent 가 따로 가 유형 요청에 옵션이 닿지 않는다.
    await expect(t.handler({ issueKey: 'WP-12', type: 'BUG', parent: null, relateToReleasedParent: true })).rejects.toThrow('parent: null');

    // 어느 쪽도 쓰기 전이라 유형·부모·내용 쓰기가 하나도 없다.
    expect(c.setIssueType).not.toHaveBeenCalled();
    expect(c.setIssueParent).not.toHaveBeenCalled();
    expect(c.updateIssueContent).not.toHaveBeenCalled();

    // 명시적 false 는 서버 기본값과 같아 무시될 것이 없으니 그대로 지난다 — type 없이·parent: null 과 함께여도.
    await t.handler({ issueKey: 'WP-12', relateToReleasedParent: false });
    await t.handler({ issueKey: 'WP-12', type: 'BUG', parent: null, relateToReleasedParent: false });
    expect(c.setIssueType).toHaveBeenCalledWith('WP-12', 2, undefined, { relateToReleasedParent: false });
    expect(c.setIssueParent).toHaveBeenCalledWith('WP-12', null);
  });

  it('WP-2098: update_issue 는 convertSubtasksToType 이름을 type 과 같이 id 로 바꿔 setIssueType 옵션으로 보낸다', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    // 프로젝트 유형 목록에 EPIC(1)·TASK(3)을 둬서 이름 → id 변환이 type 과 같은 경로인지 본다.
    vi.mocked(c.getProjectTypes).mockResolvedValue([
      { id: 1, name: 'EPIC' },
      { id: 3, name: 'TASK' },
    ]);
    const out = JSON.parse(resultText(await t.handler({ issueKey: 'WP-12', type: 'EPIC', convertSubtasksToType: 'TASK' })));
    expect(c.setIssueType).toHaveBeenCalledWith('WP-12', 1, undefined, { convertSubtasksToTypeId: 3 });
    expect(out).toEqual({ ok: true, results: { type: 'ok' } });

    // 없는 유형 이름이면 type 과 같은 오류로 실패하고 아무것도 쓰지 않는다.
    vi.mocked(c.setIssueType).mockClear();
    await expect(t.handler({ issueKey: 'WP-12', type: 'EPIC', convertSubtasksToType: '없는유형' })).rejects.toThrow();
    expect(c.setIssueType).not.toHaveBeenCalled();

    // type 없이 주면 무시한다(오류 없음, 유형 요청도 없다).
    await t.handler({ issueKey: 'WP-12', convertSubtasksToType: 'TASK' });
    expect(c.setIssueType).not.toHaveBeenCalled();
  });

  it('WP-394: update_issue 는 담당자 이름이 틀리면 라벨을 포함해 아무것도 쓰지 않는다', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    await expect(t.handler({ issueKey: 'WP-12', labels: ['ai-fix'], assignees: ['nobody'] })).rejects.toThrow();
    expect(c.replaceIssueLabels).not.toHaveBeenCalled();
  });

  it('WP-394: update_issue 의 labels: [] 는 비우기 — 라벨 조회 없이 비우고 createdLabels 도 없다', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    const out = JSON.parse(resultText(await t.handler({ issueKey: 'WP-12', labels: [] })));
    expect(c.replaceIssueLabels).toHaveBeenCalledWith('WP-12', [], []);
    expect(c.getProjectLabels).not.toHaveBeenCalled();
    expect(out).toEqual({ ok: true, results: { labels: 'ok' } });
  });

  it('WP-356: update_issue 는 커스텀 필드를 이름으로 받아 정의 id·값으로 바꿔 한 번에 보내고 결과에 fields 를 싣는다', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    const out = JSON.parse(resultText(await t.handler({ issueKey: 'WP-12', fields: { 고객사: 'A사', 견적: '1500', 태그: ['x', 'y'] } })));
    expect(c.updateIssueFields).toHaveBeenCalledWith('WP-12', [
      { defId: 8, value: 'A사' },
      { defId: 9, value: 1500 },
      { defId: 10, value: ['x', 'y'] },
    ]);
    expect(out).toEqual({ ok: true, results: { fields: 'ok' } });
    // null 은 비우기 — 값 검증 없이 그대로 보낸다.
    await t.handler({ issueKey: 'WP-12', fields: { 고객사: null } });
    expect(c.updateIssueFields).toHaveBeenLastCalledWith('WP-12', [{ defId: 8, value: null }]);
  });

  it('WP-356: update_issue 는 없는 필드·선택지 밖 값·숫자 아님이면 아무것도 쓰지 않고 throw', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    await expect(t.handler({ issueKey: 'WP-12', title: '바꿈', fields: { 없음: 1 } })).rejects.toThrow('사용 가능: 고객사, 견적, 태그');
    await expect(t.handler({ issueKey: 'WP-12', title: '바꿈', fields: { 고객사: 'C사' } })).rejects.toThrow('사용 가능: A사, B사');
    await expect(t.handler({ issueKey: 'WP-12', title: '바꿈', fields: { 견적: '많이' } })).rejects.toThrow('숫자');
    expect(c.updateIssueContent).not.toHaveBeenCalled();
    expect(c.updateIssueFields).not.toHaveBeenCalled();
  });

  it('WP-356: update_issue 의 driveFileId 는 드라이브 링크를 추가하고 실패는 driveLink 결과로만 알린다', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    await t.handler({ issueKey: 'WP-12', driveFileId: 77 });
    expect(c.addIssueDriveLink).toHaveBeenCalledWith('WP-12', 77);
    vi.mocked(c.addIssueDriveLink).mockRejectedValueOnce(new Error('드라이브 권한 없음'));
    const out = JSON.parse(resultText(await t.handler({ issueKey: 'WP-12', status: 'DONE', driveFileId: 78 })));
    expect(out.ok).toBe(false);
    expect(out.results).toEqual({ content: 'ok', driveLink: 'failed: 드라이브 권한 없음' });
  });

  // WP-422: 외부 MCP 가 upload_file 로 스테이징한 파일을 이슈에 붙인다 — 생성은 본문에 실어 한 번에, 수정은 클레임 API 한 번.
  it('WP-422: create_issue: fileIds 는 생성 본문에 실려 한 번에 붙는다(클레임 호출 없음)', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'create_issue')!;
    await t.handler({ projectKey: 'WP', title: '새 이슈', fileIds: [5, 6] });
    expect(c.createIssue).toHaveBeenCalledTimes(1);
    expect(c.createIssue).toHaveBeenCalledWith('WP', expect.objectContaining({ fileIds: [5, 6] }));
    expect(c.claimIssueAttachments).not.toHaveBeenCalled();
  });

  // WP-1780: 서버 고치기 PATCH 가 fileIds 를 받아 자리표시 번호를 빼고 같은 트랜잭션에서 붙인다 — MCP 는 fileIds 를 내용 PATCH 에 그대로 싣는다.
  it('WP-1780: update_issue: fileIds 는 내용 PATCH 에 실려 가고 클레임을 따로 부르지 않는다', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    const out = JSON.parse(resultText(await t.handler({ issueKey: 'WP-12', body: '시안 ![a](file:5)', fileIds: [5, 6] })));
    expect(c.updateIssueContent).toHaveBeenCalledTimes(1);
    expect(c.updateIssueContent).toHaveBeenCalledWith('WP-12', expect.objectContaining({ body: '시안 ![a](file:5)', fileIds: [5, 6] }));
    expect(c.claimIssueAttachments).not.toHaveBeenCalled();
    expect(out).toEqual({ ok: true, results: { content: 'ok', attachments: 'ok' } });
  });

  // WP-2118: 이슈 쓰기 도구의 fileIds 는 20개까지(이슈 첨부 한도), 챗 글·보고는 그대로 10개.
  it.each(['create_issue', 'update_issue'])('WP-2118: %s 입력 fileIds 는 15·20개 통과, 21개 거절', (name) => {
    const t = buildSharedIssueTools(mockClient()).find((x) => x.name === name)!;
    const ids = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
    const base = name === 'create_issue' ? { projectKey: 'WP', title: 't' } : { issueKey: 'WP-12' };
    expect(t.inputSchema.safeParse({ ...base, fileIds: ids(15) }).success).toBe(true);
    expect(t.inputSchema.safeParse({ ...base, fileIds: ids(20) }).success).toBe(true);
    expect(t.inputSchema.safeParse({ ...base, fileIds: ids(21) }).success).toBe(false);
  });

  it('WP-2118: add_issue_chat 입력 fileIds 11개는 거절(챗 글은 10개 그대로)', () => {
    const t = buildSharedIssueTools(mockClient()).find((x) => x.name === 'add_issue_chat')!;
    const ids = Array.from({ length: 11 }, (_, i) => i + 1);
    expect(t.inputSchema.safeParse({ issueKey: 'WP-12', body: 'b', fileIds: ids }).success).toBe(false);
  });

  it('WP-2118: report_agent_work 입력 fileIds 11개는 거절(보고 글은 10개 그대로)', () => {
    const t = buildSharedIssueTools(mockClient()).find((x) => x.name === 'report_agent_work')!;
    const ids = Array.from({ length: 11 }, (_, i) => i + 1);
    expect(t.inputSchema.safeParse({ issueKey: 'WP-12', state: 'WORKING', fileIds: ids }).success).toBe(false);
  });

  it('WP-1780: update_issue: fileIds 만 주어도 내용 PATCH 한 번으로 보낸다', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    await t.handler({ issueKey: 'WP-12', fileIds: [5] });
    expect(c.updateIssueContent).toHaveBeenCalledTimes(1);
    expect(c.updateIssueContent).toHaveBeenCalledWith('WP-12', { fileIds: [5] });
    expect(c.claimIssueAttachments).not.toHaveBeenCalled();
  });

  it('WP-1780: update_issue: 빈 fileIds 는 싣지 않는다', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    const out = JSON.parse(resultText(await t.handler({ issueKey: 'WP-12', status: 'DONE', fileIds: [] })));
    expect(vi.mocked(c.updateIssueContent).mock.calls[0][1]).not.toHaveProperty('fileIds');
    expect(c.claimIssueAttachments).not.toHaveBeenCalled();
    expect(out).toEqual({ ok: true, results: { content: 'ok' } });
  });

  it('WP-1780: update_issue: 내용 PATCH 가 실패하면 attachments 도 같은 실패로 알린다', async () => {
    const c = mockClient();
    vi.mocked(c.updateIssueContent).mockRejectedValueOnce(new Error('만료된 파일'));
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    const out = JSON.parse(resultText(await t.handler({ issueKey: 'WP-12', body: 'x', fileIds: [7] })));
    expect(out.ok).toBe(false);
    expect(out.results.content).toMatch(/^failed: .*만료된 파일/);
    expect(out.results.attachments).toBe(out.results.content);
    expect(out.results).not.toHaveProperty('bodyFiles');
  });

  it('update_issue: driveFileId 와 status 를 함께 주면 드라이브 링크를 먼저, 내용(상태) 저장을 나중에 한다', async () => {
    // 드라이브 링크는 명시 status 보다 먼저 저장한다 — 링크·상태를 함께 줘도 상태가 마지막이다.
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    await t.handler({ issueKey: 'WP-12', status: 'TODO', driveFileId: 77, fileIds: [5] });
    const linkOrder = vi.mocked(c.addIssueDriveLink).mock.invocationCallOrder[0];
    const contentOrder = vi.mocked(c.updateIssueContent).mock.invocationCallOrder[0];
    expect(c.addIssueDriveLink).toHaveBeenCalledWith('WP-12', 77);
    expect(linkOrder).toBeLessThan(contentOrder);
  });

  it('WP-422: get_issue_detail 은 클레임된 첨부를 기존 attachments 뷰 그대로 보여 준다', async () => {
    const c = mockClient();
    vi.mocked(c.getIssueDetail).mockResolvedValue({
      issueKey: 'WP-12',
      summary: { projectKey: 'WP', number: 12, title: 'T', status: 'TODO', priority: 'MID', assignees: [] },
      body: 'b',
      comments: [],
      attachments: [
        { fileId: 11, issueId: 5, originalName: 'a.md', mimeType: 'text/markdown', sizeBytes: 100, attachedById: 3, attachedByName: 'Bob', attachedByUsername: 'bob', attachedAt: '2026-10-01T00:00:00Z' },
      ],
    });
    const out = JSON.parse(resultText(await buildSharedIssueTools(c).find((t) => t.name === 'get_issue_detail')!.handler({ issueKey: 'WP-12' })));
    expect(out.attachments).toEqual([
      { attachmentId: 11, name: 'a.md', mimeType: 'text/markdown', sizeBytes: 100, attachedBy: { username: 'bob', name: 'Bob', kind: null }, attachedAt: '2026-10-01T09:00:00+09:00' },
    ]);
  });

  it('create_issue 는 type/assignees 를 리졸브 후 createIssue 호출', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'create_issue')!;
    await t.handler({ projectKey: 'WP', title: '새 이슈', type: 'BUG', assignees: ['alice'] });
    expect(c.createIssue).toHaveBeenCalledWith('WP', expect.objectContaining({ title: '새 이슈', typeId: 2, assigneeIds: [10] }));
  });

  // WP-353: parent 는 이슈 도구의 다른 입력(issueKey·otherIssueKey)과 같은 이슈 키(WP-12)로 받고, 서버용 번호로 옮긴다.
  it('create_issue 의 parent 는 이슈 키 — 서버에는 같은 프로젝트의 번호(parentNumber)로 보낸다', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'create_issue')!;
    await t.handler({ projectKey: 'WP', title: '하위', parent: 'WP-7' });
    expect(c.createIssue).toHaveBeenCalledWith('WP', expect.objectContaining({ parentNumber: 7 }));
  });

  // 옛 클라이언트가 숫자를 보내 검증에 걸렸을 때 스키마 설명이 이슈 키를 안내한다.
  it('create_issue·update_issue 의 parent 입력 설명이 이슈 키(예: WP-12, 같은 프로젝트)를 안내한다', () => {
    for (const name of ['create_issue', 'update_issue']) {
      const schema = z.toJSONSchema(buildSharedIssueTools(mockClient()).find((x) => x.name === name)!.inputSchema as z.ZodType) as unknown as { properties: { parent: { description?: string } } };
      expect(schema.properties.parent.description, name).toContain('Parent issue key');
      expect(schema.properties.parent.description, name).toContain('same project');
    }
  });

  it('WP-1038: create_issue 는 다른 프로젝트의 부모 키를 parentKey 로, 같은 프로젝트는 parentNumber 로 보낸다', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'create_issue')!;
    await t.handler({ projectKey: 'WP', title: '하위', parent: 'ab-7' });
    const body = vi.mocked(c.createIssue).mock.calls[0][1] as Record<string, unknown>;
    expect(body.parentKey).toBe('AB-7'); // 대문자로 맞춘 키
    expect(body.parentNumber).toBeUndefined();
    await t.handler({ projectKey: 'WP', title: '하위', parent: 'WP-7' });
    const same = vi.mocked(c.createIssue).mock.calls[1][1] as Record<string, unknown>;
    expect(same.parentNumber).toBe(7);
    expect(same.parentKey).toBeUndefined();
    await expect(t.handler({ projectKey: 'WP', title: '하위', parent: 7 })).rejects.toThrow(); // 번호만은 더 이상 받지 않는다
  });

  it('update_issue 의 parent 는 같은 프로젝트면 번호, 다른 프로젝트(에픽)면 키, null 은 해제로 보낸다 (WP-1038)', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    await t.handler({ issueKey: 'WP-12', parent: 'WP-3' });
    expect(c.setIssueParent).toHaveBeenLastCalledWith('WP-12', 3);
    await t.handler({ issueKey: 'WP-12', parent: null });
    expect(c.setIssueParent).toHaveBeenLastCalledWith('WP-12', null);
    await t.handler({ issueKey: 'WP-12', parent: 'AB-3' });
    expect(c.setIssueParent).toHaveBeenLastCalledWith('WP-12', 'AB-3');
    // WP-2512: 다른 프로젝트 이니셔티브도 키 문자열 그대로 보낸다(회귀 보호).
    await t.handler({ issueKey: 'CLA-2805', parent: 'PLN-1' });
    expect(c.setIssueParent).toHaveBeenLastCalledWith('CLA-2805', 'PLN-1');
    // 유형과 함께 바꾸면 유형 요청 하나에 다른 프로젝트 키를 싣는다.
    await t.handler({ issueKey: 'WP-12', type: 'BUG', parent: 'AB-3' });
    expect(c.setIssueType).toHaveBeenLastCalledWith('WP-12', 2, 'AB-3');
    // 키 꼴이 아니면 아무것도 쓰기 전에 거부한다.
    vi.mocked(c.setIssueParent).mockClear();
    vi.mocked(c.updateIssueContent).mockClear();
    await expect(t.handler({ issueKey: 'WP-12', title: '수정', parent: 'not-a-key' })).rejects.toThrow();
    expect(c.updateIssueContent).not.toHaveBeenCalled();
    expect(c.setIssueParent).not.toHaveBeenCalled();
  });

  it('create_issue 결과에는 숫자 사용자 ID(reporterId·assignees[].id)가 없고 issueKey 가 있다 (#833, WP-353)', async () => {
    const c = mockClient();
    // 서버 IssueResponse 모양.
    vi.mocked(c.createIssue).mockResolvedValue({
      id: 100, projectKey: 'WP', number: 21, title: '새 이슈', status: 'TODO', priority: 'MID', reporterId: 10, milestoneId: null, version: 0,
      assignees: [{ id: 10, username: 'alice', name: '앨리스', kind: 'HUMAN' }], labels: [], blockedBy: [], blocks: [], blocked: false,
    });
    const t = buildSharedIssueTools(c).find((x) => x.name === 'create_issue')!;
    const text = resultText(await t.handler({ projectKey: 'WP', title: '새 이슈', assignees: ['alice'] }));
    const out = JSON.parse(text);
    expect(out).toMatchObject({ issueKey: 'WP-21', title: '새 이슈', assignees: [{ username: 'alice', name: '앨리스', kind: 'HUMAN' }] });
    expect(text).not.toMatch(/reporterId|"id"/);
  });

  it('link_issues(linked: true) 결과는 갱신된 의존성만 — 상세 raw 의 숫자 사용자 ID 를 싣지 않는다 (#833, WP-353)', async () => {
    const c = mockClient();
    vi.mocked(c.addIssueDependency).mockResolvedValue({
      summary: {
        id: 1, projectKey: 'WP', number: 1, title: 't', status: 'TODO', reporterId: 10,
        blockedBy: [], blocks: [{ number: 2, title: '후속', status: 'TODO', dueDate: null, type: null }], blocked: false,
      },
      comments: [{ id: 5, body: 'c', authorId: 10, authorName: '앨리스' }],
      history: [{ actorId: 10, actorName: '앨리스', eventType: 'DEPENDENCY_ADDED' }],
      reporter: { id: 10, username: 'alice', name: '앨리스', kind: 'HUMAN' },
    });
    const t = buildSharedIssueTools(c).find((x) => x.name === 'link_issues')!;
    const text = resultText(await t.handler({ issueKey: 'WP-1', otherIssueKey: 'WP-2', direction: 'blocks', linked: true }));
    expect(JSON.parse(text)).toEqual({ issueKey: 'WP-1', blockedBy: [], blocks: [{ issueKey: 'WP-2', title: '후속', status: 'TODO' }], blocked: false });
    expect(text).not.toMatch(/Id"|"id"/);
  });

  it('update_issue 는 fan-out 후 {ok,results}', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    const out = JSON.parse(resultText(await t.handler({ issueKey: 'WP-12', title: '수정', assignees: ['alice'] })));
    expect(out.ok).toBe(true);
    expect(out.results).toEqual({ content: 'ok', assignees: 'ok' });
    expect(c.updateIssueContent).toHaveBeenCalledWith('WP-12', { title: '수정' });
    expect(c.replaceIssueAssignees).toHaveBeenCalledWith('WP-12', [10]);
  });

  // WP-944: reporter username 은 담당자와 같은 이름 해석으로 id 를 찾아 PUT .../reporter 로 보낸다. 모르는 이름이면 아무것도 쓰지 않는다.
  it('update_issue 는 reporter 를 바꾸고, 모르는 이름이면 다른 필드도 쓰지 않는다', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    const out = JSON.parse(resultText(await t.handler({ issueKey: 'WP-12', reporter: 'alice' })));
    expect(out).toEqual({ ok: true, results: { reporter: 'ok' } });
    expect(c.changeIssueReporter).toHaveBeenCalledWith('WP-12', 10);

    vi.mocked(c.changeIssueReporter).mockClear();
    await expect(t.handler({ issueKey: 'WP-12', title: 'x', reporter: 'nobody' })).rejects.toThrow();
    expect(c.changeIssueReporter).not.toHaveBeenCalled();
    expect(c.updateIssueContent).not.toHaveBeenCalled();
  });

  // WP-1012: 오픈(OPEN) 프로젝트는 서버가 비멤버 구성원을 보고자로 받는다(WP-967) — 도구도 워크스페이스 구성원으로 해석한다. 팀 프로젝트는 그대로 멤버만.
  describe('reporter — 오픈 프로젝트의 비멤버 (WP-1012)', () => {
    const outsider = { userId: 77, username: 'jey@iacloud.kr', name: '양정모', kind: 'HUMAN', active: true };
    const tool = (c: IssueToolClient) => buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;

    it('오픈 프로젝트면 멤버가 아닌 워크스페이스 구성원도 보고자로 보낸다', async () => {
      const c = mockClient();
      vi.mocked(c.getProject).mockResolvedValue({ key: 'WP', type: 'OPEN' });
      vi.mocked(c.searchMembers).mockResolvedValue([outsider]);
      const out = JSON.parse(resultText(await tool(c).handler({ issueKey: 'WP-12', reporter: 'jey@iacloud.kr' })));
      expect(out).toEqual({ ok: true, results: { reporter: 'ok' } });
      expect(c.changeIssueReporter).toHaveBeenCalledWith('WP-12', 77);
    });

    it('오픈 프로젝트에서도 워크스페이스에 없는 이름은 아무것도 쓰지 않고 거절한다', async () => {
      const c = mockClient();
      vi.mocked(c.getProject).mockResolvedValue({ key: 'WP', type: 'OPEN' });
      await expect(tool(c).handler({ issueKey: 'WP-12', title: 'x', reporter: 'nobody' })).rejects.toThrow('search_members');
      expect(c.updateIssueContent).not.toHaveBeenCalled();
      expect(c.changeIssueReporter).not.toHaveBeenCalled();
    });

    it('팀 프로젝트는 비멤버를 여전히 거절하고 워크스페이스를 찾지 않는다', async () => {
      const c = mockClient();
      vi.mocked(c.searchMembers).mockResolvedValue([outsider]);
      await expect(tool(c).handler({ issueKey: 'WP-12', reporter: 'jey@iacloud.kr' })).rejects.toThrow('사용 가능 username: alice');
      expect(c.searchMembers).not.toHaveBeenCalled();
      expect(c.changeIssueReporter).not.toHaveBeenCalled();
    });

    it("멤버는 오픈 프로젝트에서도 프로젝트 조회 없이 해석하고, 'me' 가 비멤버여도 오픈이면 호출자로 지정한다", async () => {
      const c = mockClient();
      vi.mocked(c.getProject).mockResolvedValue({ key: 'WP', type: 'OPEN' });
      await tool(c).handler({ issueKey: 'WP-12', reporter: 'alice' });
      expect(c.changeIssueReporter).toHaveBeenLastCalledWith('WP-12', 10);
      expect(c.getProject).not.toHaveBeenCalled();

      vi.mocked(c.getMe).mockResolvedValue({ id: 55, username: 'outsider' });
      await tool(c).handler({ issueKey: 'WP-12', reporter: 'me' });
      expect(c.changeIssueReporter).toHaveBeenLastCalledWith('WP-12', 55);
    });
  });

  // WP-53: "나에게 할당해줘" — assignees 의 'me' 는 호출자 본인으로 지정된다.
  it("update_issue 는 assignees 'me' 를 호출자 userId 로 교체한다", async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    const out = JSON.parse(resultText(await t.handler({ issueKey: 'WP-12', assignees: ['me'] })));
    expect(out.results).toEqual({ assignees: 'ok' });
    expect(c.replaceIssueAssignees).toHaveBeenCalledWith('WP-12', [10]);
  });

  it("create_issue 는 assignees 'me' 를 호출자 userId 로 생성한다", async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'create_issue')!;
    await t.handler({ projectKey: 'WP', title: '새 이슈', assignees: ['me'] });
    expect(c.createIssue).toHaveBeenCalledWith('WP', expect.objectContaining({ assigneeIds: [10] }));
  });

  it('update_issue 는 milestone 이름을 milestoneId 로, cycles 이름을 집합 교체로 보낸다 (#854)', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    const out = JSON.parse(resultText(await t.handler({ issueKey: 'WP-12', milestone: 'v1.0', cycles: ['Sprint 3'] })));
    expect(out.results).toEqual({ content: 'ok', cycles: 'ok' });
    expect(c.updateIssueContent).toHaveBeenCalledWith('WP-12', { milestoneId: 7 });
    expect(c.replaceIssueCycles).toHaveBeenCalledWith('WP-12', [30]);
  });

  it('update_issue 는 milestone null 이면 clearMilestone, cycles [] 면 전부 해제 (#854)', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    await t.handler({ issueKey: 'WP-12', milestone: null, cycles: [] });
    expect(c.updateIssueContent).toHaveBeenCalledWith('WP-12', { clearMilestone: true });
    expect(c.replaceIssueCycles).toHaveBeenCalledWith('WP-12', []);
    expect(c.getProjectMilestones).not.toHaveBeenCalled();
  });

  // WP-870: status 는 범주(TODO/IN_PROGRESS/DONE/CANCELED) 또는 프로젝트 상태 이름 — 범주면 status, 이름이면 statusName 으로 보내 서버가 해석한다.
  it('update_issue: 범주 값이면 status 로 보낸다', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    const out = JSON.parse(resultText(await t.handler({ issueKey: 'WP-12', status: 'DONE' })));
    expect(out.results).toEqual({ content: 'ok' });
    expect(c.updateIssueContent).toHaveBeenCalledWith('WP-12', { status: 'DONE' });
    expect(c.getProjectStatuses).not.toHaveBeenCalled();
  });

  it('update_issue: 이름이면 statusName 으로 보내고 상태 목록을 조회하지 않는다', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    await t.handler({ issueKey: 'WP-12', status: ' 검토 중 ' });
    expect(c.updateIssueContent).toHaveBeenCalledWith('WP-12', { statusName: '검토 중' });
    expect(c.getProjectStatuses).not.toHaveBeenCalled();
  });

  it('update_issue: "DONE" 이름 상태가 있어도 범주로 해석한다', async () => {
    const c = mockClient();
    vi.mocked(c.getProjectStatuses).mockResolvedValue([{ id: 40, name: 'DONE', category: 'IN_PROGRESS', position: 0 }]);
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    await t.handler({ issueKey: 'WP-12', status: 'done' });
    expect(c.updateIssueContent).toHaveBeenCalledWith('WP-12', { status: 'DONE' });
    expect(c.getProjectStatuses).not.toHaveBeenCalled();
  });

  // WP-2306: 예상·작업 기록
  it('update_issue: estimate 와 logTime 은 PATCH estimateMinutes 와 POST worklogs 로 나간다', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-03T16:00:00Z')); // KST 12-04 01:00
    try {
      const c = mockClient();
      const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
      const out = JSON.parse(resultText(await t.handler({ issueKey: 'WP-12', estimate: '8h', logTime: { duration: '2h', note: '구현' } })));
      expect(c.updateIssueContent).toHaveBeenCalledWith('WP-12', { estimateMinutes: 480 });
      expect(c.createIssueWorklog).toHaveBeenCalledWith('WP-12', { workDate: '2026-12-04', minutes: 120, note: '구현' });
      expect(out).toMatchObject({ ok: true, results: { content: 'ok', estimate: 'ok', logTime: 'ok' } });
    } finally {
      vi.useRealTimers();
    }
  });

  it('update_issue: logTime.note 는 서버 @Size 와 같은 2000자까지 받는다', () => {
    const at = (n: number) => updateIssueInput.safeParse({ issueKey: 'WP-12', logTime: { duration: '1h', note: 'a'.repeat(n) } });
    expect(at(2000).success).toBe(true);
    expect(at(2001).success).toBe(false);
  });

  it('update_issue: logTime.date 를 주면 그 날짜로 기록한다', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    await t.handler({ issueKey: 'WP-12', logTime: { duration: '1:30', date: '2026-12-01' } });
    expect(c.createIssueWorklog).toHaveBeenCalledWith('WP-12', { workDate: '2026-12-01', minutes: 90 });
    expect(c.updateIssueContent).not.toHaveBeenCalled();
  });

  it('update_issue: estimate 빈 문자열은 clearEstimate 로 지운다', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    await t.handler({ issueKey: 'WP-12', estimate: '' });
    expect(c.updateIssueContent).toHaveBeenCalledWith('WP-12', { clearEstimate: true });
  });

  it('update_issue: logTime.duration 을 못 읽으면 POST 없이 logTime 만 실패하고 다른 칸은 저장된다', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    const out = JSON.parse(resultText(await t.handler({ issueKey: 'WP-12', title: '수정', version: 1, logTime: { duration: 'abc' } })));
    expect(c.createIssueWorklog).not.toHaveBeenCalled();
    expect(c.updateIssueContent).toHaveBeenCalledWith('WP-12', { title: '수정', version: 1 });
    expect(out.ok).toBe(false);
    expect(out.results.content).toBe('ok');
    expect(out.results.logTime).toMatch(/^failed:/);
  });

  it('update_issue: estimate 를 못 읽으면 그 칸만 실패하고 다른 칸은 저장된다', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    const out = JSON.parse(resultText(await t.handler({ issueKey: 'WP-12', priority: 'HIGH', estimate: 'abc' })));
    expect(c.updateIssueContent).toHaveBeenCalledWith('WP-12', { priority: 'HIGH' });
    expect(out.results.estimate).toMatch(/^failed:/);
    expect(out.results.content).toBe('ok');
  });

  it('update_issue: estimate 가 9999시간을 넘으면 PATCH 에 싣지 않고 그 칸만 실패한다', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    const out = JSON.parse(resultText(await t.handler({ issueKey: 'WP-12', priority: 'HIGH', estimate: '10000h' })));
    expect(c.updateIssueContent).toHaveBeenCalledWith('WP-12', { priority: 'HIGH' });
    expect(out.results.estimate).toMatch(/^failed:/);
  });

  it('update_issue: logTime.duration 이 7일을 넘으면 POST 하지 않고 logTime 만 실패한다', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    const out = JSON.parse(resultText(await t.handler({ issueKey: 'WP-12', logTime: { duration: '169h' } })));
    expect(c.createIssueWorklog).not.toHaveBeenCalled();
    expect(out.results.logTime).toMatch(/^failed:/);
  });

  it('update_issue: 빈 status 는 스키마 오류다', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    await expect(t.handler({ issueKey: 'WP-12', status: '' })).rejects.toThrow();
    expect(c.updateIssueContent).not.toHaveBeenCalled();
  });

  // WP-870: 모르는 이름은 서버가 사용 가능 목록과 함께 400 으로 거절한다 — 그 문구가 content 결과로 그대로 전달된다.
  it('update_issue: 모르는 이름은 서버 400 문구를 content 결과로 전한다', async () => {
    const c = mockClient();
    const message = "상태 'WRONG' 을(를) 찾을 수 없습니다. 사용 가능: 할 일, 진행 중, 검토 중";
    vi.mocked(c.updateIssueContent).mockRejectedValue(Object.assign(new Error('x'), { response: { status: 400, data: { message } } }));
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    const out = JSON.parse(resultText(await t.handler({ issueKey: 'WP-12', title: '수정', status: 'WRONG' })));
    expect(c.updateIssueContent).toHaveBeenCalledWith('WP-12', { title: '수정', statusName: 'WRONG' });
    expect(out.results.content).toBe(`failed: API 오류 400: ${message}`);
    expect(c.getProjectStatuses).not.toHaveBeenCalled();
  });

  // 모르는 상태 이름은 다른 쓰기보다 먼저 실패해야 한다 — 담당자·라벨만 바뀌고 상태는 그대로인 반쯤 고친 이슈를 남기지 않게.
  it('update_issue: 모르는 상태 이름이면 내용 저장이 먼저 실패하고 담당자·라벨·사이클·필드는 쓰지 않는다', async () => {
    const c = mockClient();
    const message = "상태 'WRONG' 을(를) 찾을 수 없습니다. 사용 가능: 할 일, 진행 중";
    vi.mocked(c.updateIssueContent).mockRejectedValue(Object.assign(new Error('x'), { response: { status: 400, data: { message } } }));
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    const out = JSON.parse(
      resultText(await t.handler({ issueKey: 'WP-12', status: 'WRONG', assignees: ['alice'], labels: ['urgent'], cycles: [], type: 'BUG' })),
    );
    expect(out).toEqual({ ok: false, results: { content: `failed: API 오류 400: ${message}` } });
    expect(c.replaceIssueAssignees).not.toHaveBeenCalled();
    expect(c.replaceIssueLabels).not.toHaveBeenCalled();
    expect(c.replaceIssueCycles).not.toHaveBeenCalled();
    expect(c.setIssueType).not.toHaveBeenCalled();
    expect(c.getProjectStatuses).not.toHaveBeenCalled();
  });

  // 드라이브 링크는 상태 저장보다 먼저 해(위 순서) 내용 저장을 앞당길 수 없다 — 그때만 상태 목록으로 이름을 먼저 확인한다.
  it('update_issue: 드라이브 링크와 모르는 상태 이름을 함께 주면 아무것도 쓰지 않고 content 실패로 알린다', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    const out = JSON.parse(resultText(await t.handler({ issueKey: 'WP-12', status: 'WRONG', fileIds: [5], driveFileId: 77, assignees: ['alice'] })));
    expect(out.ok).toBe(false);
    expect(Object.keys(out.results)).toEqual(['content']);
    expect(out.results.content).toMatch(/^failed: 상태 'WRONG' 을\(를\) 찾을 수 없습니다\. 사용 가능: /);
    expect(c.addIssueDriveLink).not.toHaveBeenCalled();
    expect(c.updateIssueContent).not.toHaveBeenCalled();
    expect(c.replaceIssueAssignees).not.toHaveBeenCalled();
  });

  it('WP-1780: update_issue: 모르는 상태 이름과 fileIds 는 미리 확인 없이 한 PATCH 로 함께 실패한다', async () => {
    // 첨부는 이제 내용 PATCH 와 한 트랜잭션이라 상태 목록을 먼저 조회할 필요가 없다 — 서버가 이름을 거절하면 첨부도 함께 안 붙는다.
    const c = mockClient();
    const message = "상태 'WRONG' 을(를) 찾을 수 없습니다. 사용 가능: 할 일, 진행 중";
    vi.mocked(c.updateIssueContent).mockRejectedValue(Object.assign(new Error('x'), { response: { status: 400, data: { message } } }));
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    const out = JSON.parse(resultText(await t.handler({ issueKey: 'WP-12', status: 'WRONG', fileIds: [5], assignees: ['alice'] })));
    expect(c.getProjectStatuses).not.toHaveBeenCalled();
    expect(c.updateIssueContent).toHaveBeenCalledTimes(1);
    expect(out.ok).toBe(false);
    expect(out.results.content).toMatch(/^failed: /);
    expect(out.results.attachments).toBe(out.results.content);
    expect(c.replaceIssueAssignees).not.toHaveBeenCalled();
  });

  it('update_issue 는 모르는 마일스톤이면 아무것도 쓰지 않고 throw (#854)', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    await expect(t.handler({ issueKey: 'WP-12', title: '수정', milestone: 'v9' })).rejects.toThrow('사용 가능: v1.0');
    expect(c.updateIssueContent).not.toHaveBeenCalled();
  });

  // WP-421: 구독·해제를 watch_issue 하나로 합쳤다 — watching 이 최종 상태라 멱등이고, 빠뜨리면 어느 쪽인지 모호해 거절한다.
  it('watch_issue: watching true 면 watchIssue, false 면 unwatchIssue', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'watch_issue')!;
    await expect(t.handler({ issueKey: 'WP-3', watching: true })).resolves.toBe('ok');
    expect(c.watchIssue).toHaveBeenCalledWith('WP-3');
    expect(c.unwatchIssue).not.toHaveBeenCalled();
    await expect(t.handler({ issueKey: 'WP-3', watching: false })).resolves.toBe('ok');
    expect(c.unwatchIssue).toHaveBeenCalledWith('WP-3');
    expect(c.watchIssue).toHaveBeenCalledTimes(1);
  });

  it('watch_issue: watching 이 없으면 거절', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'watch_issue')!;
    await expect(t.handler({ issueKey: 'WP-3' })).rejects.toThrow();
    await expect(t.handler({ issueKey: 'WP-3', watching: null })).rejects.toThrow();
    expect(c.watchIssue).not.toHaveBeenCalled();
    expect(c.unwatchIssue).not.toHaveBeenCalled();
  });

  // WP-800: AI 가 대기열 라벨 이슈를 한 동작으로 가져간다 — 결과는 사람을 username 으로만(#833) 가리키는 {assignees, labels} 로 줄인다.
  it('claim_issue: claimIssue(issueKey, queueLabel) 를 부르고 username·라벨 이름만 돌려준다', async () => {
    const c = mockClient();
    vi.mocked(c.claimIssue).mockResolvedValue({
      assignees: [
        { id: 3, username: 'dhyang', name: '양동희', kind: 'HUMAN' },
        { id: 9, username: 'dev-ai', name: 'AI 개발자', kind: 'AGENT' },
      ],
      labels: [{ id: 5, name: 'urgent', colorToken: 'RED' }],
    });
    const t = buildSharedIssueTools(c).find((x) => x.name === 'claim_issue')!;
    expect(t.kind).toBe('write');
    expect(t.hints).toEqual({ destructive: false, idempotent: false });
    const out = JSON.parse(resultText(await t.handler({ issueKey: 'WP-9', queueLabel: 'AI 개발팀' })));
    expect(c.claimIssue).toHaveBeenCalledWith('WP-9', 'AI 개발팀');
    expect(out).toEqual({ assignees: ['dhyang', 'dev-ai'], labels: ['urgent'] });
  });

  it('claim_issue: 빈 queueLabel·40자 초과·빠진 issueKey 는 서버 호출 없이 거절', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'claim_issue')!;
    await expect(t.handler({ issueKey: 'WP-9', queueLabel: '' })).rejects.toThrow();
    await expect(t.handler({ issueKey: 'WP-9', queueLabel: 'x'.repeat(41) })).rejects.toThrow();
    await expect(t.handler({ queueLabel: 'AI 개발팀' })).rejects.toThrow();
    expect(c.claimIssue).not.toHaveBeenCalled();
    // 경계: 40자는 통과
    await t.handler({ issueKey: 'WP-9', queueLabel: 'x'.repeat(40) });
    expect(c.claimIssue).toHaveBeenCalledTimes(1);
  });

  it('claim_issue: 서버 거절(409)은 그대로 던진다', async () => {
    const c = mockClient();
    vi.mocked(c.claimIssue).mockRejectedValue(new Error('API 오류 409: 대기열에 없습니다 — code: NOT_IN_QUEUE'));
    const t = buildSharedIssueTools(c).find((x) => x.name === 'claim_issue')!;
    await expect(t.handler({ issueKey: 'WP-9', queueLabel: 'AI 개발팀' })).rejects.toThrow('NOT_IN_QUEUE');
  });

  // WP-2386: 워크플로우가 맡는 이슈는 claim 이 거절된다 — 설명에 사유 코드 WORKFLOW_ACTIVE 를 알린다.
  it('claim_issue: 설명에 WORKFLOW_ACTIVE 거절 사유를 담고, 409 문구는 그대로 던진다', async () => {
    const c = mockClient();
    vi.mocked(c.claimIssue).mockRejectedValue(new Error('API 오류 409: 워크플로우가 맡는 이슈입니다 — code: WORKFLOW_ACTIVE'));
    const t = buildSharedIssueTools(c).find((x) => x.name === 'claim_issue')!;
    expect(t.description).toContain('WORKFLOW_ACTIVE');
    await expect(t.handler({ issueKey: 'WP-9', queueLabel: 'AI 개발팀' })).rejects.toThrow('WORKFLOW_ACTIVE');
  });

  // WP-2356: 이슈를 템플릿으로 저장 — 이슈 상세(raw)의 유형·본문·우선순위·라벨 id 로 만들고 응답에는 숫자 사용자 id 를 싣지 않는다.
  const TEMPLATE_SOURCE = {
    issueKey: 'WP-9',
    summary: { title: '로그인 오류 수정', priority: 'HIGH', type: { id: 2, name: 'BUG' }, labels: [{ id: 100, name: 'urgent' }, { id: 101, name: 'web' }] },
    body: '## 재현 절차',
  };

  it('create_issue_template: 이슈의 유형·본문·우선순위·라벨 id 로 템플릿을 만들고 숫자 userId 없이 돌려준다', async () => {
    const c = mockClient();
    vi.mocked(c.getIssueDetail).mockResolvedValue(TEMPLATE_SOURCE);
    vi.mocked(c.createIssueTemplate).mockResolvedValue({
      id: 70, projectId: 1, typeId: 2, name: '버그 템플릿', body: '## 재현 절차', isDefault: false, createdBy: { username: 'dev-ai', name: 'AI 개발자', kind: 'AGENT' },
    });
    const t = buildSharedIssueTools(c).find((x) => x.name === 'create_issue_template')!;
    expect(t.kind).toBe('write');
    const text = resultText(await t.handler({ issueKey: 'WP-9', name: '버그 템플릿' }));
    expect(c.createIssueTemplate).toHaveBeenCalledWith('WP', {
      typeId: 2, name: '버그 템플릿', body: '## 재현 절차', defaultPriority: 'HIGH', isDefault: false, labelIds: [100, 101],
    });
    expect(JSON.parse(text)).toEqual({ id: 70, name: '버그 템플릿', typeName: 'BUG', isDefault: false, createdBy: { name: 'AI 개발자', kind: 'AGENT' } });
    expect(text).not.toMatch(/userId|username|"projectId"/);
  });

  it('create_issue_template: includeLabelsAndPriority:false 면 우선순위 null·라벨 []', async () => {
    const c = mockClient();
    vi.mocked(c.getIssueDetail).mockResolvedValue(TEMPLATE_SOURCE);
    const t = buildSharedIssueTools(c).find((x) => x.name === 'create_issue_template')!;
    await t.handler({ issueKey: 'WP-9', name: 'N', includeLabelsAndPriority: false });
    expect(c.createIssueTemplate).toHaveBeenCalledWith('WP', expect.objectContaining({ defaultPriority: null, labelIds: [] }));
  });

  it('create_issue_template: name 을 생략하면 이슈 제목을 60자로 잘라 쓴다', async () => {
    const c = mockClient();
    vi.mocked(c.getIssueDetail).mockResolvedValue({ ...TEMPLATE_SOURCE, summary: { ...TEMPLATE_SOURCE.summary, title: '가'.repeat(80) }, body: null });
    const t = buildSharedIssueTools(c).find((x) => x.name === 'create_issue_template')!;
    await t.handler({ issueKey: 'WP-9' });
    expect(c.createIssueTemplate).toHaveBeenCalledWith('WP', expect.objectContaining({ name: '가'.repeat(60), body: null }));
  });

  it('create_issue_template: name 을 trim 하고, 제목을 자를 때 서로게이트 쌍을 끊지 않는다', async () => {
    const c = mockClient();
    // 59자 + 이모지(UTF-16 2칸) = 61 — 60 에서 자르면 이모지를 통째로 버려야 한다.
    vi.mocked(c.getIssueDetail).mockResolvedValue({ ...TEMPLATE_SOURCE, summary: { ...TEMPLATE_SOURCE.summary, title: '  ' + '가'.repeat(59) + '😀뒤' }, body: null });
    const t = buildSharedIssueTools(c).find((x) => x.name === 'create_issue_template')!;
    await t.handler({ issueKey: 'WP-9' });
    expect(c.createIssueTemplate).toHaveBeenLastCalledWith('WP', expect.objectContaining({ name: '가'.repeat(59) }));
    await t.handler({ issueKey: 'WP-9', name: '  직접 준 이름  ' });
    expect(c.createIssueTemplate).toHaveBeenLastCalledWith('WP', expect.objectContaining({ name: '직접 준 이름' }));
  });

  it('create_issue_template: 빈 이름이거나 본문이 20000자를 넘으면 서버 호출 없이 알기 쉬운 오류를 낸다', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'create_issue_template')!;
    vi.mocked(c.getIssueDetail).mockResolvedValue({ ...TEMPLATE_SOURCE, summary: { ...TEMPLATE_SOURCE.summary, title: '   ' } });
    await expect(t.handler({ issueKey: 'WP-9' })).rejects.toThrow('템플릿 이름이 비어 있습니다');
    await expect(t.handler({ issueKey: 'WP-9', name: '   ' })).rejects.toThrow('템플릿 이름이 비어 있습니다');
    vi.mocked(c.getIssueDetail).mockResolvedValue({ ...TEMPLATE_SOURCE, body: 'a'.repeat(20001) });
    await expect(t.handler({ issueKey: 'WP-9', name: 'N' })).rejects.toThrow('20000자를 넘어');
    expect(c.createIssueTemplate).not.toHaveBeenCalled();
  });

  it('create_issue_template: 잘못된 입력은 서버 호출 없이 거절하고 서버 오류는 그대로 던진다', async () => {
    const c = mockClient();
    vi.mocked(c.getIssueDetail).mockResolvedValue(TEMPLATE_SOURCE);
    const t = buildSharedIssueTools(c).find((x) => x.name === 'create_issue_template')!;
    await expect(t.handler({ issueKey: 'WP-9', name: 'x'.repeat(61) })).rejects.toThrow();
    await expect(t.handler({ name: 'N' })).rejects.toThrow();
    expect(c.createIssueTemplate).not.toHaveBeenCalled();
    vi.mocked(c.createIssueTemplate).mockRejectedValue(new Error('API 오류 409: 이 유형에 이미 있는 템플릿 이름입니다'));
    await expect(t.handler({ issueKey: 'WP-9', name: 'N' })).rejects.toThrow('이미 있는 템플릿 이름');
  });

  it('link_issues 는 다른 프로젝트 이슈와도 걸고 상대 프로젝트 키를 4번째 인자로 넘긴다 (WP-2508)', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'link_issues')!;
    await t.handler({ issueKey: 'CLA-1', otherIssueKey: 'SYN-1', direction: 'blockedBy', linked: true });
    expect(c.addIssueDependency).toHaveBeenCalledWith('CLA-1', 1, 'blockedBy', 'SYN');
    await t.handler({ issueKey: 'CLA-1', otherIssueKey: 'SYN-1', direction: 'blockedBy', linked: false });
    expect(c.removeIssueDependency).toHaveBeenCalledWith('CLA-1', 1, 'blockedBy', 'SYN');
    await t.handler({ issueKey: 'CLA-1', otherIssueKey: 'CLA-2', direction: 'blocks', linked: true });
    expect(c.addIssueDependency).toHaveBeenLastCalledWith('CLA-1', 2, 'blocks', undefined);
  });

  it('link_issues(linked: true) 는 같은 프로젝트면 otherNumber 로 호출', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'link_issues')!;
    await t.handler({ issueKey: 'WP-1', otherIssueKey: 'WP-2', direction: 'blocks', linked: true });
    expect(c.addIssueDependency).toHaveBeenCalledWith('WP-1', 2, 'blocks', undefined);
  });

  it('link_issues(linked: false) 는 "ok" 이고 제거만 부른다', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'link_issues')!;
    await expect(t.handler({ issueKey: 'WP-1', otherIssueKey: 'WP-2', direction: 'blockedBy', linked: false })).resolves.toBe('ok');
    expect(c.removeIssueDependency).toHaveBeenCalledWith('WP-1', 2, 'blockedBy', undefined);
    expect(c.addIssueDependency).not.toHaveBeenCalled();
  });

  it('link_issues 는 linked 를 빠뜨리면 거절한다(추가인지 제거인지 모호)', async () => {
    const c = mockClient();
    const t = buildSharedIssueTools(c).find((x) => x.name === 'link_issues')!;
    await expect(t.handler({ issueKey: 'WP-1', otherIssueKey: 'WP-2', direction: 'blocks' })).rejects.toThrow();
    expect(c.addIssueDependency).not.toHaveBeenCalled();
    expect(c.removeIssueDependency).not.toHaveBeenCalled();
  });
});

describe('add_issue_chat (WP-719)', () => {
  const chatTool = (c: IssueToolClient) => buildSharedIssueTools(c).find((x) => x.name === 'add_issue_chat')!;

  it('이슈 키로 스레드를 찾아 글을 남기고 @username 을 멘션 토큰으로 바꾼다', async () => {
    const c = mockClient();
    vi.mocked(c.searchMembers).mockImplementation(async ({ search }) =>
      [{ userId: 7, username: 'dh.yang@iacloud.kr', name: '양동희', kind: 'HUMAN' }].filter((m) => m.username.includes(String(search))),
    );
    const out = await chatTool(c).handler({ issueKey: 'WP-1', body: '@dh.yang@iacloud.kr 원인은 X 입니다' });
    expect(c.getIssueChatThreadId).toHaveBeenCalledWith('WP-1');
    expect(c.addIssueChatMessage).toHaveBeenCalledWith(55, '<@7> 원인은 X 입니다', undefined);
    expect(resultText(out)).toBe('ok');
  });

  it('add_issue_chat 은 fileIds 를 이슈 챗 글에 함께 넘긴다(WP-1816)', async () => {
    const c = mockClient();
    await chatTool(c).handler({ issueKey: 'WP-1', body: '스크린샷 첨부', fileIds: [11, 12] });
    expect(c.addIssueChatMessage).toHaveBeenCalledWith(55, '스크린샷 첨부', [11, 12]);
  });

  it('add_issue_chat 은 fileIds 가 11개면 거절한다', async () => {
    const c = mockClient();
    const fileIds = Array.from({ length: 11 }, (_, i) => i + 1);
    await expect(chatTool(c).handler({ issueKey: 'WP-1', body: 'x', fileIds })).rejects.toThrow();
    expect(c.addIssueChatMessage).not.toHaveBeenCalled();
  });

  it('빈 본문은 보내기 전에 거절한다', async () => {
    const c = mockClient();
    await expect(chatTool(c).handler({ issueKey: 'WP-1', body: '' })).rejects.toThrow();
    expect(c.addIssueChatMessage).not.toHaveBeenCalled();
  });
});

describe('get_issue_chat (WP-373)', () => {
  const rows = [
    { id: 11, authorId: 7, authorName: '코디', authorUsername: 'kodi', authorKind: 'AGENT', body: '질문', question: true,
      createdAt: '2026-10-14T01:00:00Z', editedAt: null, deleted: false, mentions: [], driveLinks: [],
      attachments: [{ fileId: 900, messageId: 11, originalName: 'a.txt', mimeType: 'text/plain', sizeBytes: 12, attachedById: 7, attachedByName: '코디', attachedAt: 'x', extraction: { status: 'READY', totalChars: 12, truncated: false, reasonCode: null } }] },
    { id: 12, authorId: 3, authorName: '양동희', authorUsername: 'dh', authorKind: 'HUMAN', body: '(삭제됨)', question: false,
      createdAt: '2026-10-14T01:01:00Z', editedAt: null, deleted: true, mentions: [], driveLinks: [], attachments: [] },
  ];
  const chatTool = (c: IssueToolClient) => buildSharedIssueTools(c).find((x) => x.name === 'get_issue_chat')!;

  it('after 가 없으면 afterMine 경로로 읽고 author 를 username 으로 준다(숫자 사용자 id 없음)', async () => {
    const c = mockClient();
    vi.mocked(c.listIssueChatMessages).mockResolvedValue({ items: rows, nextCursor: null, hasMore: false });
    const out = JSON.parse(resultText(await chatTool(c).handler({ issueKey: 'WP-1' })));
    expect(c.getIssueChatThread).toHaveBeenCalledWith('WP-1');
    expect(c.listIssueChatMessages).toHaveBeenCalledWith(55, { after: undefined, limit: 30 });
    expect(out).toEqual({
      messages: [
        { id: 11, author: { username: 'kodi', name: '코디', kind: 'AGENT' }, body: '질문', question: true, createdAt: '2026-10-14T10:00:00+09:00',
          attachments: [{ attachmentId: 900, name: 'a.txt', mimeType: 'text/plain', size: 12, extraction: { status: 'READY', totalChars: 12 } }] },
        { id: 12, author: { username: 'dh', name: '양동희', kind: 'HUMAN' }, deleted: true, createdAt: '2026-10-14T10:01:00+09:00' },
      ],
      hasMore: false,
    });
    expect(JSON.stringify(out)).not.toMatch(/authorId|attachedById/);
  });

  it('after 가 없으면 현재 참여자를 username·name·kind 로 함께 준다(숫자 id·읽음 위치 없음, WP-1009)', async () => {
    const c = mockClient();
    vi.mocked(c.getIssueChatThread).mockResolvedValue({
      threadId: 55,
      members: [
        { userId: 3, username: 'dh', name: '양동희', kind: 'HUMAN', lastReadMessageId: 12, joinedAt: '2026-10-14T01:00:00Z' },
        { userId: 7, username: 'kodi', name: '코디', kind: 'AGENT', lastReadMessageId: null, joinedAt: '2026-10-14T01:00:00Z' },
      ],
    });
    const out = JSON.parse(resultText(await chatTool(c).handler({ issueKey: 'WP-1' })));
    expect(out.participants).toEqual([
      { username: 'dh', name: '양동희', kind: 'HUMAN' },
      { username: 'kodi', name: '코디', kind: 'AGENT' },
    ]);
  });

  it('질문 글의 options 는 있을 때만 싣고, 삭제된 글·빈 배열·null 이면 뺀다(WP-1569)', async () => {
    const c = mockClient();
    vi.mocked(c.listIssueChatMessages).mockResolvedValue({
      items: [
        { ...rows[0], attachments: [], options: ['A안으로', 'B안으로'] },
        { ...rows[0], id: 14, attachments: [], options: null },
        { ...rows[0], id: 15, attachments: [], options: [] },
        { ...rows[1], options: ['남은 값'] },
      ],
      nextCursor: null,
      hasMore: false,
    });
    const out = JSON.parse(resultText(await chatTool(c).handler({ issueKey: 'WP-1' })));
    expect(out.messages[0].options).toEqual(['A안으로', 'B안으로']);
    expect(out.messages.slice(1).map((m: Record<string, unknown>) => 'options' in m)).toEqual([false, false, false]);
  });

  it('참여자 조회가 실패해도 메시지는 돌려준다(참여자만 빠진다)', async () => {
    const c = mockClient();
    vi.mocked(c.getIssueChatThread).mockRejectedValue(new Error('boom'));
    vi.mocked(c.listIssueChatMessages).mockResolvedValue({ items: rows.slice(0, 1), nextCursor: null, hasMore: false });
    const out = JSON.parse(resultText(await chatTool(c).handler({ issueKey: 'WP-1' })));
    expect(out.messages).toHaveLength(1);
    expect('participants' in out).toBe(false);
  });

  it('after 로 이어 읽을 때는 캐시된 스레드 id 로 메시지만 받고 참여자는 싣지 않는다', async () => {
    const c = mockClient();
    const out = JSON.parse(resultText(await chatTool(c).handler({ issueKey: 'WP-1', after: 10 })));
    expect(c.getIssueChatThread).not.toHaveBeenCalled();
    expect(c.getIssueChatThreadId).toHaveBeenCalledWith('WP-1');
    expect('participants' in out).toBe(false);
  });

  it('본문의 멘션 토큰 <@id> 은 이름으로 풀어 숫자 id 를 AI 에 넘기지 않는다', async () => {
    const c = mockClient();
    const row = { ...rows[0], id: 13, body: '<@3> A안으로 가죠', question: false,
      mentions: [{ id: 3, username: 'dh', name: '양동희', kind: 'HUMAN' }], attachments: [] };
    vi.mocked(c.listIssueChatMessages).mockResolvedValue({ items: [row], nextCursor: null, hasMore: false });
    const text = resultText(await chatTool(c).handler({ issueKey: 'WP-1' }));
    expect(JSON.parse(text).messages[0].body).toBe('@양동희(dh) A안으로 가죠');
    expect(text).not.toContain('<@');
  });

  it('extraction 은 {status,totalChars,reason} 만 준다(truncated·reasonCode 제외)', async () => {
    const c = mockClient();
    const att = { ...rows[0].attachments[0], extraction: { status: 'SKIPPED', totalChars: null, truncated: false, reasonCode: 'TOO_BIG', reason: '너무 큼' } };
    vi.mocked(c.listIssueChatMessages).mockResolvedValue({ items: [{ ...rows[0], attachments: [att] }], nextCursor: null, hasMore: false });
    const out = JSON.parse(resultText(await chatTool(c).handler({ issueKey: 'WP-1' })));
    expect(out.messages[0].attachments[0].extraction).toEqual({ status: 'SKIPPED', reason: '너무 큼' });
  });

  it('after·limit 을 넘기고 hasMore 면 next 를 숫자로 준다', async () => {
    const c = mockClient();
    vi.mocked(c.listIssueChatMessages).mockResolvedValue({ items: rows.slice(0, 1), nextCursor: '11', hasMore: true });
    const out = JSON.parse(resultText(await chatTool(c).handler({ issueKey: 'WP-1', after: 10, limit: 1 })));
    expect(c.listIssueChatMessages).toHaveBeenCalledWith(55, { after: 10, limit: 1 });
    expect(out.hasMore).toBe(true);
    expect(out.next).toBe(11);
  });

  it('서버가 truncated 를 주면 그대로 싣고, 없으면 키를 싣지 않는다', async () => {
    const c = mockClient();
    vi.mocked(c.listIssueChatMessages).mockResolvedValue({ items: rows.slice(0, 1), nextCursor: null, hasMore: false, truncated: true });
    const cut = JSON.parse(resultText(await chatTool(c).handler({ issueKey: 'WP-1' })));
    expect(cut.truncated).toBe(true);
    expect(cut.hasMore).toBe(false);
    vi.mocked(c.listIssueChatMessages).mockResolvedValue({ items: rows.slice(0, 1), nextCursor: null, hasMore: false });
    expect('truncated' in JSON.parse(resultText(await chatTool(c).handler({ issueKey: 'WP-1' })))).toBe(false);
  });
});

describe('이슈 관계·외부 링크 도구 (WP-887)', () => {
  const addTool = (c: IssueToolClient) => buildSharedIssueTools(c).find((x) => x.name === 'add_issue_relation')!;
  const removeTool = (c: IssueToolClient) => buildSharedIssueTools(c).find((x) => x.name === 'remove_issue_relation')!;
  /** 서버가 돌려주는 상세 raw(관계·외부 링크 포함) — 쓰기 뒤 결과 조립이 이걸 다시 읽는다. */
  const detailRaw = {
    summary: { projectKey: 'WP', number: 1, title: 't', status: 'TODO', priority: 'MID', assignees: [] },
    relations: [{ id: 31, typeId: 2, typeCode: 'RELATES', label: '관련', issue: { projectKey: 'AB', number: 7, title: '다른 팀', status: 'TODO', type: null } }],
    externalLinks: [{ id: 41, typeId: 9, typeCode: null, label: '검토를 요청함', url: 'https://jira.example/CLIM-1', key: 'CLIM-1', title: '외부' }],
    comments: [], history: [], attachments: [],
  };

  it('add_issue_relation: 코드로 유형을 풀어 POST — side 기본 source, 같은 프로젝트도 키를 실어 보낸다', async () => {
    const c = mockClient();
    vi.mocked(c.getIssueDetail).mockResolvedValue(detailRaw);
    const out = JSON.parse(resultText(await addTool(c).handler({ issueKey: 'WP-1', type: 'relates', otherIssueKey: 'AB-7' })));
    expect(c.addIssueRelation).toHaveBeenCalledWith('WP-1', { typeId: 2, side: 'source', target: { projectKey: 'AB', number: 7 } });
    expect(c.addIssueExternalLink).not.toHaveBeenCalled();
    // 결과는 두 목록 모두 — 사용자 정의 유형은 이름으로 채운다. 숫자 id 는 relationId·externalLinkId 뿐.
    expect(out).toEqual({
      issueKey: 'WP-1',
      relations: [{ relationId: 31, type: 'RELATES', label: '관련', issueKey: 'AB-7', title: '다른 팀', status: 'TODO' }],
      externalLinks: [{ externalLinkId: 41, type: '검토 요청', label: '검토를 요청함', key: 'CLIM-1', title: '외부', url: 'https://jira.example/CLIM-1' }],
    });
  });

  it('add_issue_relation: 이름으로도 풀고 side:target 을 그대로 보낸다', async () => {
    const c = mockClient();
    vi.mocked(c.getIssueDetail).mockResolvedValue(detailRaw);
    await addTool(c).handler({ issueKey: 'WP-1', type: '중복', side: 'target', otherIssueKey: 'WP-2' });
    expect(c.addIssueRelation).toHaveBeenCalledWith('WP-1', { typeId: 3, side: 'target', target: { projectKey: 'WP', number: 2 } });
  });

  it('add_issue_relation: externalLink 는 외부 링크 경로로 — 외부 전용 유형도 허용, key 생략 가능', async () => {
    const c = mockClient();
    vi.mocked(c.getIssueDetail).mockResolvedValue(detailRaw);
    await addTool(c).handler({ issueKey: 'WP-1', type: 'PARENT_EPIC', externalLink: { url: 'https://jira.example/CLIM-1', key: 'CLIM-1', title: '에픽' } });
    expect(c.addIssueExternalLink).toHaveBeenCalledWith('WP-1', { typeId: 6, side: 'source', url: 'https://jira.example/CLIM-1', key: 'CLIM-1', title: '에픽' });
    expect(c.addIssueRelation).not.toHaveBeenCalled();
    await addTool(c).handler({ issueKey: 'WP-1', type: '검토 요청', side: 'target', externalLink: { url: 'https://x.example/1', title: '키 없음' } });
    expect(c.addIssueExternalLink).toHaveBeenLastCalledWith('WP-1', { typeId: 9, side: 'target', url: 'https://x.example/1', key: undefined, title: '키 없음' });
  });

  it('add_issue_relation: null 로 채운 반대쪽 인자는 생략으로 받는다', async () => {
    const c = mockClient();
    vi.mocked(c.getIssueDetail).mockResolvedValue(detailRaw);
    await addTool(c).handler({ issueKey: 'WP-1', type: 'RELATES', otherIssueKey: 'WP-2', externalLink: null });
    expect(c.addIssueRelation).toHaveBeenCalledTimes(1);
  });

  it('add_issue_relation: 둘 다/둘 다 없음, 차단·외부 전용·숨김·모르는 유형은 쓰기 전에 거부한다', async () => {
    const c = mockClient();
    const link = { url: 'https://x.example', title: 't' };
    await expect(addTool(c).handler({ issueKey: 'WP-1', type: 'RELATES' })).rejects.toThrow('정확히 하나');
    await expect(addTool(c).handler({ issueKey: 'WP-1', type: 'RELATES', otherIssueKey: 'WP-2', externalLink: link })).rejects.toThrow('정확히 하나');
    await expect(addTool(c).handler({ issueKey: 'WP-1', type: 'BLOCKS', otherIssueKey: 'WP-2' })).rejects.toThrow('link_issues');
    await expect(addTool(c).handler({ issueKey: 'WP-1', type: '차단', otherIssueKey: 'WP-2' })).rejects.toThrow('link_issues');
    await expect(addTool(c).handler({ issueKey: 'WP-1', type: 'PARENT_EPIC', otherIssueKey: 'WP-2' })).rejects.toThrow('externalLink');
    await expect(addTool(c).handler({ issueKey: 'WP-1', type: '옛 유형', otherIssueKey: 'WP-2' })).rejects.toThrow('숨겨져');
    await expect(addTool(c).handler({ issueKey: 'WP-1', type: '없는유형', otherIssueKey: 'WP-2' })).rejects.toThrow(/사용 가능: .*RELATES.*검토 요청/);
    // 숨긴 유형은 사용 가능 목록에도 나오지 않는다.
    const message = await addTool(c).handler({ issueKey: 'WP-1', type: '없는유형', otherIssueKey: 'WP-2' }).catch((e: Error) => e.message);
    expect(message).not.toContain('옛 유형');
    expect(c.addIssueRelation).not.toHaveBeenCalled();
    expect(c.addIssueExternalLink).not.toHaveBeenCalled();
  });

  it('add_issue_relation: 서버 거절(읽을 수 없는 상대 등)은 그대로 전파한다', async () => {
    const c = mockClient();
    vi.mocked(c.addIssueRelation).mockRejectedValue(new Error('상대 이슈를 찾을 수 없습니다'));
    await expect(addTool(c).handler({ issueKey: 'WP-1', type: 'RELATES', otherIssueKey: 'XX-9' })).rejects.toThrow('상대 이슈');
  });

  it('remove_issue_relation: relationId 면 관계, externalLinkId 면 외부 링크를 지우고 "ok"', async () => {
    const c = mockClient();
    await expect(removeTool(c).handler({ issueKey: 'WP-1', relationId: 31 })).resolves.toBe('ok');
    expect(c.removeIssueRelation).toHaveBeenCalledWith('WP-1', 31);
    await expect(removeTool(c).handler({ issueKey: 'WP-1', externalLinkId: 41, relationId: null })).resolves.toBe('ok');
    expect(c.removeIssueExternalLink).toHaveBeenCalledWith('WP-1', 41);
  });

  it('remove_issue_relation: 둘 다/둘 다 없음은 거부한다', async () => {
    const c = mockClient();
    await expect(removeTool(c).handler({ issueKey: 'WP-1' })).rejects.toThrow('정확히 하나');
    await expect(removeTool(c).handler({ issueKey: 'WP-1', relationId: 1, externalLinkId: 2 })).rejects.toThrow('정확히 하나');
    expect(c.removeIssueRelation).not.toHaveBeenCalled();
    expect(c.removeIssueExternalLink).not.toHaveBeenCalled();
  });

  it('get_issue_detail: relations·externalLinks 를 싣고, 사용자 정의 유형이 있을 때만 유형 목록을 읽어 이름을 채운다', async () => {
    const c = mockClient();
    vi.mocked(c.getIssueDetail).mockResolvedValue(detailRaw);
    const t = buildSharedIssueTools(c).find((x) => x.name === 'get_issue_detail')!;
    const out = JSON.parse(resultText(await t.handler({ issueKey: 'WP-1' })));
    expect(out.relations).toEqual([{ relationId: 31, type: 'RELATES', label: '관련', issueKey: 'AB-7', title: '다른 팀', status: 'TODO' }]);
    expect(out.externalLinks[0]).toMatchObject({ externalLinkId: 41, type: '검토 요청', key: 'CLIM-1' });
    expect(c.listIssueRelationTypes).toHaveBeenCalledTimes(1);
    // 기본 유형뿐이면 유형 목록을 읽지 않는다.
    vi.mocked(c.listIssueRelationTypes).mockClear();
    vi.mocked(c.getIssueDetail).mockResolvedValue({ ...detailRaw, externalLinks: [] });
    await t.handler({ issueKey: 'WP-1' });
    expect(c.listIssueRelationTypes).not.toHaveBeenCalled();
  });

  it('get_issue_detail: 유형 목록 조회가 실패해도 상세는 돌려준다(type 은 이 이슈 쪽 말)', async () => {
    const c = mockClient();
    vi.mocked(c.getIssueDetail).mockResolvedValue(detailRaw);
    vi.mocked(c.listIssueRelationTypes).mockRejectedValue(new Error('boom'));
    const t = buildSharedIssueTools(c).find((x) => x.name === 'get_issue_detail')!;
    const out = JSON.parse(resultText(await t.handler({ issueKey: 'WP-1' })));
    expect(out.externalLinks[0].type).toBe('검토를 요청함');
  });
});

/**
 * WP-1494: get_issue_detail 크기 옵션(comments·history·bodyMaxChars). 옵션을 안 주면 크기 옵션이 끼어들지 않은 기본 응답이어야
 * 한다 — work-loop 같은 기존 AI 가 기본 코멘트·이력에 기대기 때문이다. 기본 응답은 스냅숏으로 고정한다.
 * WP-2113 리뷰 후속: 응답에 version 을 더해(호출자가 update_issue(version) 로 넘길 값) baseline 은 그때 갱신했다.
 */
describe('get_issue_detail 크기 옵션 (WP-1494)', () => {
  // 서로게이트 쌍(😀) 이 경계에 걸리게 본문을 짠다 — 'a' 9개 + 😀 + 'b' 여러 개.
  const longBody = `${'a'.repeat(9)}😀${'b'.repeat(500)}`;
  const rich = {
    issueKey: 'WP-12',
    summary: {
      projectKey: 'WP', number: 12, title: '긴 이슈', status: 'IN_PROGRESS', statusName: '진행 중', priority: 'HIGH',
      assignees: [{ id: 1, username: 'alice', name: '앨리스', kind: 'HUMAN' }], labels: [{ id: 1, name: 'bug', colorToken: 'red' }],
      blockedBy: [{ number: 5, title: 'x', status: 'TODO' }], blocks: [], blocked: true,
      agentWork: [{ agentUsername: 'ai1', agentName: 'AI', state: 'WORKING', note: 'n' }],
      createdAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-02T00:00:00Z',
    },
    body: longBody,
    reporter: { id: 2, username: 'bob', name: '밥', kind: 'HUMAN' },
    comments: Array.from({ length: 45 }, (_, i) => ({ id: i + 1, body: `코멘트 ${i + 1}`, authorUsername: 'alice', authorName: '앨리스', authorKind: 'HUMAN', createdAt: '2026-11-03T00:00:00Z' })),
    history: Array.from({ length: 40 }, (_, i) => ({ createdAt: '2026-11-03T00:00:00Z', actorUsername: 'bob', actorName: '밥', actorKind: 'HUMAN', eventType: 'TITLE_CHANGED', fromValue: `t${i}`, toValue: `t${i + 1}` })),
    attachments: [{ fileId: 77, originalName: 'a.txt', mimeType: 'text/plain', sizeBytes: 3, attachedByUsername: 'bob', attachedByName: '밥', attachedAt: '2026-11-03T00:00:00Z' }],
    relations: [{ id: 3, typeCode: 'RELATES', label: '관련', issue: { projectKey: 'WP', number: 7, title: 'r', status: 'TODO' } }],
  };
  const setup = () => {
    const c = mockClient();
    vi.mocked(c.getIssueDetail).mockResolvedValue(structuredClone(rich));
    vi.mocked(c.getIssueCycles).mockResolvedValue([{ id: 1, name: 'S1', status: 'ACTIVE' }] as never);
    vi.mocked(c.getIssueWatchers).mockResolvedValue([{ userId: 1, username: 'alice', name: '앨리스' }] as never);
    const t = buildSharedIssueTools(c).find((x) => x.name === 'get_issue_detail')!;
    return async (args: Record<string, unknown>) => resultText(await t.handler({ issueKey: 'WP-12', ...args }));
  };

  it('옵션이 없으면 크기 옵션 없는 기본 응답이다', async () => {
    expect(await setup()({})).toMatchSnapshot();
  });

  it('comments:0 이면 코멘트를 싣지 않고 commentsOmitted 로 전체 수를 알린다', async () => {
    const out = JSON.parse(await setup()({ comments: 0 }));
    expect(out.comments).toEqual([]);
    expect(out.commentsOmitted).toBe(45);
  });

  it('comments:N 이면 최근 N건만 — allComments 보다 우선하고, 하드 상한(200)을 넘지 않는다', async () => {
    const run = setup();
    const five = JSON.parse(await run({ comments: 5, allComments: true }));
    expect(five.comments.map((c: { id: number }) => c.id)).toEqual([41, 42, 43, 44, 45]);
    expect(five.commentsOmitted).toBe(40);
    const many = JSON.parse(await run({ comments: 1000 }));
    expect(many.comments).toHaveLength(45);
    expect(many).not.toHaveProperty('commentsOmitted');
  });

  it('history:false 면 history 를 빼고 historyTotal 로 전체 수를 알린다(historyOmitted 는 잘림 전용이라 싣지 않는다)', async () => {
    const out = JSON.parse(await setup()({ history: false }));
    expect(out).not.toHaveProperty('history');
    expect(out).not.toHaveProperty('historyOmitted');
    expect(out.historyTotal).toBe(40);
    // 코멘트는 기본(최근 30건) 그대로다.
    expect(out.comments).toHaveLength(30);
  });

  it('bodyMaxChars 면 본문 앞 N 코드 포인트만 싣고 bodyTruncated·bodyLength 로 알린다(서로게이트 쌍을 가르지 않는다)', async () => {
    const out = JSON.parse(await setup()({ bodyMaxChars: 10 }));
    expect(out.body).toBe(`${'a'.repeat(9)}😀`);
    expect(out.bodyTruncated).toBe(true);
    expect(out.bodyLength).toBe(Array.from(longBody).length);
    // 키 순서 — body 바로 뒤에 표지가 온다.
    const keys = Object.keys(out);
    expect(keys.slice(keys.indexOf('body'), keys.indexOf('body') + 3)).toEqual(['body', 'bodyTruncated', 'bodyLength']);
  });

  it('본문이 bodyMaxChars 이하면 그대로 두고 표지를 달지 않는다', async () => {
    const out = JSON.parse(await setup()({ bodyMaxChars: 100_000 }));
    expect(out.body).toBe(longBody);
    expect(out).not.toHaveProperty('bodyTruncated');
    expect(out).not.toHaveProperty('bodyLength');
  });

  it('bodyMaxChars 는 1 이상, comments 는 0 이상 정수만 받는다', async () => {
    const run = setup();
    await expect(run({ bodyMaxChars: 0 })).rejects.toThrow();
    await expect(run({ comments: -1 })).rejects.toThrow();
  });

  it('도구 설명이 새 옵션을 알린다', () => {
    const d = buildSharedIssueTools(mockClient()).find((x) => x.name === 'get_issue_detail')!.description;
    for (const k of ['comments:N', 'max 200', 'history:false', 'historyTotal', 'bodyMaxChars', 'bodyTruncated', 'parent, children']) expect(d).toContain(k);
  });
});

// WP-3059: update_issue 의 bodyEdits — 긴 본문을 통째로 다시 보내지 않고 찾아 바꾸기·섹션 교체로 고친다.
describe('update_issue bodyEdits (WP-3059)', () => {
  /** 상세가 주어진 본문·version 을 돌려주는 mock 과 update_issue 도구. */
  function setup(body: string | null, version = 5) {
    const c = mockClient();
    vi.mocked(c.getIssueDetail).mockResolvedValue({ summary: { version }, body });
    const t = buildSharedIssueTools(c).find((x) => x.name === 'update_issue')!;
    return { c, t };
  }
  /** 거절이면 오류 문구를 돌려주고, 그때 아무것도 쓰지 않았음을 함께 확인한다. */
  async function rejected(c: IssueToolClient, run: () => Promise<unknown>): Promise<string> {
    const err = await run().then(
      () => undefined,
      (e: Error) => e,
    );
    expect(err).toBeInstanceOf(Error);
    expect(c.updateIssueContent).not.toHaveBeenCalled();
    expect(c.addIssueDriveLink).not.toHaveBeenCalled();
    return (err as Error).message;
  }

  it('찾아 바꾸기 — 적용한 본문을 version 과 함께 내용 PATCH 한 번으로 보내고 changedLines 를 돌려준다', async () => {
    const { c, t } = setup('# 제목\n\n- a\n- b\n');
    const out = JSON.parse(resultText(await t.handler({ issueKey: 'WP-12', version: 5, bodyEdits: [{ oldText: '- a', newText: '- A' }] })));
    expect(c.updateIssueContent).toHaveBeenCalledTimes(1);
    expect(c.updateIssueContent).toHaveBeenCalledWith('WP-12', expect.objectContaining({ body: '# 제목\n\n- A\n- b\n', version: 5 }));
    // bodyEdits 자체는 서버로 보내지 않는다.
    expect(vi.mocked(c.updateIssueContent).mock.calls[0][1]).not.toHaveProperty('bodyEdits');
    expect(out.ok).toBe(true);
    expect(out.changedLines).toBe(1);
  });

  it('섹션 교체 — 제목 줄부터 하위 제목까지 한 구간을 바꾼다(content 에 제목 줄을 포함, 노트 edits 와 같다)', async () => {
    const { c, t } = setup('## 완료 기준\n- x\n### 세부\n- y\n## 결정\n- z\n');
    await t.handler({ issueKey: 'WP-12', version: 5, bodyEdits: [{ section: '## 완료 기준', content: '## 완료 기준\n- 새\n' }] });
    expect(c.updateIssueContent).toHaveBeenCalledWith('WP-12', expect.objectContaining({ body: '## 완료 기준\n- 새\n## 결정\n- z\n' }));
  });

  it('앞 edit 이 만든 글을 뒤 edit 이 찾는다(차례 적용)', async () => {
    const { c, t } = setup('a-x');
    await t.handler({ issueKey: 'WP-12', version: 5, bodyEdits: [{ oldText: 'a', newText: 'b' }, { oldText: 'b-x', newText: 'c' }] });
    expect(c.updateIssueContent).toHaveBeenCalledWith('WP-12', expect.objectContaining({ body: 'c' }));
  });

  it('body 와 함께 주면 상세도 읽지 않고 거절한다', async () => {
    const { c, t } = setup('a');
    const msg = await rejected(c, () => t.handler({ issueKey: 'WP-12', version: 5, body: '전체', bodyEdits: [{ oldText: 'a', newText: 'b' }] }));
    expect(msg).toBe('body(전체 교체)는 bodyEdits(부분 고치기)와 함께 줄 수 없습니다 — 하나만 쓰세요.');
    expect(c.getIssueDetail).not.toHaveBeenCalled();
  });

  it('version 이 없으면 상세도 읽지 않고 거절한다', async () => {
    const { c, t } = setup('a');
    const msg = await rejected(c, () => t.handler({ issueKey: 'WP-12', bodyEdits: [{ oldText: 'a', newText: 'b' }] }));
    expect(msg).toBe('bodyEdits 에는 get_issue_detail 의 version 이 필요합니다.');
    expect(c.getIssueDetail).not.toHaveBeenCalled();
  });

  it('상세의 version 이 다르면 저장하지 않고 두 version 을 알린다', async () => {
    const { c, t } = setup('a', 6);
    const msg = await rejected(c, () => t.handler({ issueKey: 'WP-12', version: 5, bodyEdits: [{ oldText: 'a', newText: 'b' }] }));
    expect(msg).toBe('본문이 그사이 바뀌었습니다(읽은 version 5, 지금 6) — get_issue_detail 로 다시 읽으세요. 저장하지 않았습니다.');
  });

  it('oldText 가 0곳이면 bodyEdits[i] 와 get_issue_detail 안내로 거절한다', async () => {
    const { c, t } = setup('a');
    const msg = await rejected(c, () => t.handler({ issueKey: 'WP-12', version: 5, bodyEdits: [{ oldText: 'a', newText: 'b' }, { oldText: 'zzz', newText: 'y' }] }));
    expect(msg).toContain('bodyEdits[1]');
    expect(msg).toContain('get_issue_detail 로 다시 읽고 맞춰 보세요');
  });

  it('oldText 가 2곳이면 거절한다', async () => {
    const { c, t } = setup('a a');
    const msg = await rejected(c, () => t.handler({ issueKey: 'WP-12', version: 5, bodyEdits: [{ oldText: 'a', newText: 'b' }] }));
    expect(msg).toContain('bodyEdits[0]');
    expect(msg).toContain('2번 나옵니다');
  });

  it('없는 제목이면 get_issue_detail 로 본문을 다시 읽으라고 거절한다', async () => {
    const { c, t } = setup('## 있는 제목\n- x\n');
    const msg = await rejected(c, () => t.handler({ issueKey: 'WP-12', version: 5, bodyEdits: [{ section: '## 없는 제목', content: 'z' }] }));
    expect(msg).toContain('bodyEdits[0]');
    expect(msg).toContain('get_issue_detail 로 본문을 다시 읽고 제목 줄을 그대로 옮기세요');
  });

  it('적용한 본문이 상한을 넘으면 거절한다', async () => {
    const { c, t } = setup('a');
    const msg = await rejected(c, () => t.handler({ issueKey: 'WP-12', version: 5, bodyEdits: [{ oldText: 'a', newText: 'b'.repeat(ISSUE_BODY_MAX_LENGTH + 1) }] }));
    expect(msg).toBe(`bodyEdits 를 적용한 본문이 ${ISSUE_BODY_MAX_LENGTH}자를 넘습니다 — 저장하지 않았습니다.`);
  });

  it('거절은 driveFileId 와 함께여도 드라이브 링크를 쓰기 전에 던진다', async () => {
    const { c, t } = setup('a');
    await rejected(c, () => t.handler({ issueKey: 'WP-12', version: 5, driveFileId: 77, bodyEdits: [{ oldText: 'zzz', newText: 'y' }] }));
  });

  it('한 항목에 oldText 와 section 을 함께 주면 입력 검사가 노트와 같은 문구로 거절한다', () => {
    const r = updateIssueInput.safeParse({ issueKey: 'WP-12', version: 1, bodyEdits: [{ oldText: 'a', newText: 'b', section: '## s', content: 'c' }] });
    expect(r.success).toBe(false);
    expect(JSON.stringify(r.error?.issues)).toContain('한 edit 은 {oldText,newText} 또는 {section,content} 중 하나만 채웁니다.');
  });

  it('CRLF 본문에는 LF 로 보낸 여러 줄 oldText 도 맞고 줄끝을 살린다', async () => {
    const { c, t } = setup('a\r\nb\r\n');
    await t.handler({ issueKey: 'WP-12', version: 5, bodyEdits: [{ oldText: 'a\nb', newText: 'c\nd' }] });
    expect(c.updateIssueContent).toHaveBeenCalledWith('WP-12', expect.objectContaining({ body: 'c\r\nd\r\n' }));
  });

  it('본문이 null 이면 빈 본문으로 보고 섹션은 제목 없음 오류가 된다', async () => {
    const { c, t } = setup(null);
    const msg = await rejected(c, () => t.handler({ issueKey: 'WP-12', version: 5, bodyEdits: [{ section: '## 결정', content: 'x' }] }));
    expect(msg).toContain("제목 '## 결정' 을 찾지 못했습니다");
  });

  it('status 와 함께 주면 내용 PATCH 한 번에 body·상태가 함께 가고 content 결과가 ok 다', async () => {
    const { c, t } = setup('a');
    const out = JSON.parse(resultText(await t.handler({ issueKey: 'WP-12', version: 5, status: 'DONE', bodyEdits: [{ oldText: 'a', newText: 'b' }] })));
    expect(c.updateIssueContent).toHaveBeenCalledTimes(1);
    expect(c.updateIssueContent).toHaveBeenCalledWith('WP-12', expect.objectContaining({ body: 'b', version: 5, status: 'DONE' }));
    expect(out.results.content).toBe('ok');
  });

  it('newText 가 같은 글이면 changedLines 0 이고 PATCH 는 보낸다', async () => {
    const { c, t } = setup('a\nb\n');
    const out = JSON.parse(resultText(await t.handler({ issueKey: 'WP-12', version: 5, bodyEdits: [{ oldText: 'a', newText: 'a' }] })));
    expect(out.changedLines).toBe(0);
    expect(c.updateIssueContent).toHaveBeenCalledTimes(1);
  });

  it('내용 PATCH 가 실패하면 changedLines 없이 content 실패를 알린다', async () => {
    const { c, t } = setup('a');
    vi.mocked(c.updateIssueContent).mockRejectedValue(Object.assign(new Error('conflict'), { response: { status: 409, data: { message: '최신 내용을 다시 확인해 주세요' } } }));
    const out = JSON.parse(resultText(await t.handler({ issueKey: 'WP-12', version: 5, bodyEdits: [{ oldText: 'a', newText: 'b' }] })));
    expect(out.ok).toBe(false);
    expect(out).not.toHaveProperty('changedLines');
    expect(out.results.content).toMatch(/^failed/);
  });

  it('bodyEdits 를 주지 않으면 changedLines 가 없다', async () => {
    const { t } = setup('a');
    const out = JSON.parse(resultText(await t.handler({ issueKey: 'WP-12', title: 'x', version: 5 })));
    expect(out).not.toHaveProperty('changedLines');
  });
});
