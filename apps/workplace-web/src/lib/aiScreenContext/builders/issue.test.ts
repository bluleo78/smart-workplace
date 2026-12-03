import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { IssueFilters, IssueResponse } from '@/types/issue';

import { buildAiAgentsContext, buildAiTasksContext, buildIssueDetailContext, buildIssueListContext, buildMyTasksContext } from './issue';

const issue = {
  projectKey: 'WP',
  number: 12,
  title: '로그인 버그 수정',
  status: 'IN_PROGRESS',
  priority: 'HIGH',
  dueDate: '2026-10-03',
  assignees: [{ id: 1, username: 'dh', name: '양동희', kind: 'HUMAN' }],
  type: { id: 1, name: '버그', colorToken: 'red', icon: 'bug' },
  parent: { number: 3, title: '로그인 개편', type: { id: 2, name: '에픽', colorToken: 'x', icon: 'x' } },
  blocked: true,
} as unknown as IssueResponse;

const emptyFilters: IssueFilters = {
  q: '', statuses: [], statusIds: [], priorities: [], assigneeIds: [], includeUnassigned: false, dueFrom: null, dueTo: null,
  labelIds: [], cycleIds: [], componentIds: [], componentNone: false, fixVersionIds: [], fixVersionNone: false, affectsVersionIds: [], affectsVersionNone: false, milestoneIds: [], typeIds: [], parentNumber: null, topLevel: false, blocked: false,
  excludeSubtasks: false, closedIn: null, showAllClosed: false,
};

describe('buildIssueDetailContext', () => {
  it('issueKey·라벨·핵심 속성을 담는다', () => {
    const ctx = buildIssueDetailContext({ projectKey: 'WP', issue });
    expect(ctx.view).toBe('이슈 상세');
    expect(ctx.focus).toEqual({
      type: '이슈',
      label: 'WP-12 로그인 버그 수정',
      refs: { issueKey: 'WP-12' },
      facts: [
        { label: '상태', value: '진행 중' },
        { label: '우선순위', value: '높음' },
        { label: '담당', value: '양동희' },
        { label: '유형', value: '버그' },
        { label: '마감', value: '2026-10-03' },
        { label: '상위 이슈', value: 'WP-3 로그인 개편' },
        { label: '차단됨', value: '예' },
      ],
    });
    expect(ctx.scope).toEqual({ label: '프로젝트 WP', refs: { projectKey: 'WP' } });
  });

  it('AI 작업 상태가 담당 바로 뒤에 온다(막힌 작업이 있을 때만)', () => {
    const agentWork = [{ worker: { id: 9, username: 'bot', name: '봇', kind: 'AGENT' }, state: 'AUTH_REQUIRED', note: '토큰 만료' }];
    const labels = buildIssueDetailContext({ projectKey: 'WP', issue: { ...issue, agentWork } as unknown as IssueResponse }).focus!.facts!.map((f) => f.label);
    expect(labels.indexOf('AI 작업 상태')).toBe(labels.indexOf('담당') + 1);
    expect(buildIssueDetailContext({ projectKey: 'WP', issue }).focus!.facts!.map((f) => f.label)).not.toContain('AI 작업 상태');
  });

  it('담당 없음은 미할당, 긴 제목은 200자로 자른다', () => {
    const ctx = buildIssueDetailContext({ projectKey: 'WP', issue: { ...issue, assignees: [], title: 'x'.repeat(400) } });
    expect(ctx.focus!.label.length).toBe(200);
    expect(ctx.focus!.facts).toContainEqual({ label: '담당', value: '미할당' });
  });
});

describe('buildIssueListContext', () => {
  it('필터 id 를 이름으로 해석하고 모르는 id 는 #id', () => {
    const ctx = buildIssueListContext({
      projectKey: 'WP',
      projectName: 'Workplace',
      view: 'list',
      groupBy: 'status',
      filters: { ...emptyFilters, q: '로그인', statuses: ['TODO', 'IN_PROGRESS'], assigneeIds: [1, 99], includeUnassigned: true, labelIds: [5] },
      lookups: { members: [{ userId: 1, name: '양동희' }], labels: [{ id: 5, name: '버그' }], types: [], cycles: [], milestones: [], statuses: [] },
      count: 23,
      hasMore: true,
    });
    expect(ctx.view).toBe('이슈 목록');
    expect(ctx.focus).toBeUndefined();
    expect(ctx.scope).toEqual({
      label: '프로젝트 Workplace 이슈 목록',
      refs: { projectKey: 'WP' },
      facts: [
        { label: '검색어', value: '로그인' },
        { label: '상태 범주', value: '할 일, 진행 중' },
        { label: '담당', value: '양동희, #99, 미할당' },
        { label: '라벨', value: '버그' },
        { label: '보기', value: '리스트' },
        { label: '그룹', value: '상태' },
      ],
      count: 23,
      hasMore: true,
    });
  });

  it('보고자 id 를 멤버 이름으로 해석해 담당 바로 뒤에 싣는다 (WP-2320)', () => {
    const ctx = buildIssueListContext({
      projectKey: 'WP', projectName: 'Workplace', view: 'list', groupBy: null,
      filters: { ...emptyFilters, assigneeIds: [1], reporterIds: [2] },
      lookups: { members: [{ userId: 1, name: '양동희' }, { userId: 2, name: '이영희' }], labels: [], types: [], cycles: [], milestones: [], statuses: [] },
    });
    const labels = ctx.scope!.facts!.map((x) => x.label);
    expect(ctx.scope!.facts).toContainEqual({ label: '보고자', value: '이영희' });
    expect(labels.indexOf('보고자')).toBe(labels.indexOf('담당') + 1);
  });

  it('필터가 없으면 보기만', () => {
    const ctx = buildIssueListContext({
      projectKey: 'WP', projectName: 'Workplace', view: 'board', groupBy: null, filters: emptyFilters,
      lookups: { members: [], labels: [], types: [], cycles: [], milestones: [], statuses: [] },
    });
    expect(ctx.scope!.facts).toEqual([{ label: '보기', value: '보드' }]);
    expect(ctx.scope!.count).toBeUndefined();
  });
});

describe('buildIssueListContext 완료일 필터 (WP-873)', () => {
  const lookups = { members: [], labels: [], types: [], cycles: [], milestones: [], statuses: [] };
  const build = (closedIn: string | null) =>
    buildIssueListContext({ projectKey: 'WP', projectName: 'Workplace', view: 'list', groupBy: null, filters: { ...emptyFilters, closedIn }, lookups });
  // 프리셋·연도 생략은 「지금」 기준이라 시계를 2026-10-23(금, KST) 로 고정한다.
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-23T03:00:00Z'));
  });
  afterEach(() => vi.useRealTimers());

  it('직접 지정 기간은 화면 칩과 같은 문구로 「완료일」 fact 에 싣는다', () => {
    expect(build('2026-10-01~2026-10-10').scope!.facts).toContainEqual({ label: '완료일', value: '10/1–10/10' });
  });
  it('프리셋은 이름과 기간을 함께 싣는다', () => {
    expect(build('last-week').scope!.facts).toContainEqual({ label: '완료일', value: '지난 주 (10/12–10/18)' });
  });
  it('필터가 없으면 「완료일」 fact 를 싣지 않는다', () => {
    expect(build(null).scope!.facts!.map((f) => f.label)).not.toContain('완료일');
  });
});

describe('buildIssueListContext 상한 초과', () => {
  it('개별 상태(statusIds)는 「상태」로 이름을 싣고, 범주는 「상태 범주」로 따로 싣는다 (WP-808)', () => {
    const ctx = buildIssueListContext({
      projectKey: 'WP', projectName: 'Workplace', view: 'list', groupBy: null,
      filters: { ...emptyFilters, statusIds: [12, 99] },
      lookups: { members: [], labels: [], types: [], cycles: [], milestones: [], statuses: [{ id: 12, name: '검토 중' }] },
    });
    const facts = ctx.scope!.facts!;
    expect(facts).toContainEqual({ label: '상태', value: '검토 중, #99' });
    expect(facts.map((f) => f.label)).not.toContain('상태 범주');
  });
  // WP-1478 — 개요에서 연 「오래 멈춤」·「기다리는 중」 조건도 「차단됨」처럼 facts 로 싣는다(꺼져 있으면 싣지 않는다).
  it('오래 멈춤·기다리는 중 필터를 facts 로 싣고, 꺼져 있으면 뺀다', () => {
    const lookups = { members: [], labels: [], types: [], cycles: [], milestones: [], statuses: [] };
    const on = buildIssueListContext({
      projectKey: 'WP', projectName: 'Workplace', view: 'list', groupBy: null,
      filters: { ...emptyFilters, stale: true, waiting: true }, lookups,
    });
    expect(on.scope!.facts).toEqual(expect.arrayContaining([
      { label: '오래 멈춤', value: '예' },
      { label: '기다리는 중', value: '예' },
    ]));
    const off = buildIssueListContext({ projectKey: 'WP', projectName: 'Workplace', view: 'list', groupBy: null, filters: emptyFilters, lookups });
    expect(off.scope!.facts!.map((f) => f.label)).not.toContain('오래 멈춤');
    expect(off.scope!.facts!.map((f) => f.label)).not.toContain('기다리는 중');
  });
  it('모든 필터가 켜지면 12개로 자르되 밀린 필터 이름을 "기타 필터"로 요약', () => {
    const ctx = buildIssueListContext({
      projectKey: 'WP', projectName: 'Workplace', view: 'board', groupBy: 'status',
      filters: {
        ...emptyFilters, q: 'a', statuses: ['TODO'], priorities: ['HIGH'], assigneeIds: [1], labelIds: [5], typeIds: [2],
        dueFrom: '2026-10-01', dueTo: null, blocked: true, parentNumber: 3, topLevel: true, cycleIds: [7], milestoneIds: [8], showAllClosed: true,
      },
      lookups: {
        members: [{ userId: 1, name: '양' }], labels: [{ id: 5, name: 'L' }], types: [{ id: 2, name: 'T' }],
        cycles: [{ id: 7, name: 'C' }], milestones: [{ id: 8, name: 'M' }], statuses: [],
      },
    });
    const facts = ctx.scope!.facts!;
    expect(facts).toHaveLength(12);
    expect(facts.map((f) => f.label)).toContain('차단됨');
    expect(facts[11]).toEqual({ label: '기타 필터', value: '마일스톤, 종료 모두 보기, 보기, 그룹' });
  });
});

describe('buildMyTasksContext / buildAiTasksContext', () => {
  it('탭·facet 을 표시 문자열로', () => {
    const ctx = buildMyTasksContext({ tab: 'assigned', facets: { status: 'TODO', priority: 'HIGH,MID', dueTo: '2026-10-01', blocked: 'true' }, count: 4, hasMore: false });
    expect(ctx).toEqual({
      view: '내 작업',
      app: 'ISSUE',
      scope: {
        label: '내 작업 · 할당',
        facts: [
          { label: '상태', value: '할 일' },
          { label: '우선순위', value: '높음, 보통' },
          { label: '마감', value: '~ 2026-10-01' },
          { label: '차단됨', value: '예' },
        ],
        count: 4,
        hasMore: false,
      },
    });
  });
  it('AI 위임 작업', () => {
    expect(buildAiTasksContext({ facets: {}, count: 2 })).toEqual({ view: 'AI 위임 작업', app: 'ISSUE', scope: { label: 'AI 위임 작업', count: 2 } });
  });
  it('AI 위임 작업 — 범위 전체·AI 진행 칩을 facet 앞 facts 로(나와 관련·칩 없음이면 생략)', () => {
    expect(buildAiTasksContext({ facets: { status: 'TODO' }, count: 7, scope: 'all', stateLabel: '답변 필요' })).toEqual({
      view: 'AI 위임 작업',
      app: 'ISSUE',
      scope: {
        label: 'AI 위임 작업',
        facts: [
          { label: '범위', value: '전체' },
          { label: 'AI 진행', value: '답변 필요' },
          { label: '상태', value: '할 일' },
        ],
        count: 7,
      },
    });
    expect(buildAiTasksContext({ facets: {}, scope: 'mine' }).scope).toEqual({ label: 'AI 위임 작업' });
  });
  it('AI 위임 작업 AI별 보기(WP-1201) — 보기·범위·AI 상태 칩 + 보이는 AI 수', () => {
    expect(buildAiAgentsContext({ scope: 'all', rosterLabel: '차단됨', count: 2 }).scope).toEqual({
      label: 'AI 위임 작업',
      facts: [
        { label: '보기', value: 'AI별' },
        { label: '범위', value: '전체' },
        { label: 'AI 상태', value: '차단됨' },
      ],
      count: 2,
    });
    expect(buildAiAgentsContext({ scope: 'mine', rosterLabel: null }).scope).toEqual({
      label: 'AI 위임 작업',
      facts: [{ label: '보기', value: 'AI별' }],
    });
  });
  it('AI 위임 작업 — 서버가 무시하는 마감·차단됨 facet 은 facts 에 싣지 않는다', () => {
    const ctx = buildAiTasksContext({ facets: { priority: 'HIGH', dueTo: '2026-10-01', blocked: 'true' }, count: 1 });
    expect(ctx.scope?.facts).toEqual([{ label: '우선순위', value: '높음' }]);
  });
});

describe('화면 앱 (WP-379)', () => {
  it('이슈 상세·목록은 ISSUE', () => {
    expect(buildIssueDetailContext({ projectKey: 'WP', issue }).app).toBe('ISSUE');
    const list = buildIssueListContext({
      projectKey: 'WP',
      projectName: 'Workplace',
      view: 'list',
      groupBy: null,
      filters: emptyFilters,
      lookups: { members: [], labels: [], types: [], cycles: [], milestones: [], statuses: [] },
    });
    expect(list.app).toBe('ISSUE');
  });
});

// WP-933: 구성요소 필터·이슈 구성요소를 이름으로 싣는다(AI 도구 component 인자가 이름을 받는다).
describe('구성요소 (WP-933)', () => {
  it('목록 필터의 구성요소 id·「구성요소 없음」을 이름으로', () => {
    const ctx = buildIssueListContext({
      projectKey: 'WP', projectName: 'Workplace', view: 'list', groupBy: null,
      filters: { ...emptyFilters, componentIds: [3, 9], componentNone: true },
      lookups: { members: [], labels: [], types: [], cycles: [], milestones: [], statuses: [], components: [{ id: 3, name: 'Compute' }] },
    });
    expect(ctx.scope!.facts).toContainEqual({ label: '구성요소', value: 'Compute, #9, 구성요소 없음' });
  });
  it('이슈 상세는 붙은 구성요소 이름을, 없으면 싣지 않는다', () => {
    const withComp = buildIssueDetailContext({ projectKey: 'WP', issue: { ...issue, components: [{ id: 1, name: 'Compute', archived: false }] } });
    expect(withComp.focus!.facts).toContainEqual({ label: '구성요소', value: 'Compute' });
    expect(buildIssueDetailContext({ projectKey: 'WP', issue }).focus!.facts!.map((f) => f.label)).not.toContain('구성요소');
  });
});

// WP-888: 버전 필터·이슈 버전을 이름으로 싣는다(AI 도구 fixVersion·affectsVersion 인자가 이름을 받는다).
describe('버전 (WP-888)', () => {
  it('목록 필터의 수정·영향 버전 id·「없음」을 이름으로', () => {
    const ctx = buildIssueListContext({
      projectKey: 'WP', projectName: 'Workplace', view: 'list', groupBy: null,
      filters: { ...emptyFilters, fixVersionIds: [3, 9], fixVersionNone: true, affectsVersionNone: true },
      lookups: { members: [], labels: [], types: [], cycles: [], milestones: [], statuses: [], versions: [{ id: 3, name: '1.2' }] },
    });
    expect(ctx.scope!.facts).toContainEqual({ label: '수정 버전', value: '1.2, #9, 수정 버전 없음' });
    expect(ctx.scope!.facts).toContainEqual({ label: '영향 버전', value: '영향 버전 없음' });
  });
  it('이슈 상세는 붙은 버전 이름을, 없으면 싣지 않는다', () => {
    const withV = buildIssueDetailContext({
      projectKey: 'WP',
      issue: { ...issue, fixVersions: [{ id: 1, name: '1.2', status: 'UNRELEASED' }], affectsVersions: [{ id: 2, name: '1.1', status: 'RELEASED' }] },
    });
    expect(withV.focus!.facts).toContainEqual({ label: '수정 버전', value: '1.2' });
    expect(withV.focus!.facts).toContainEqual({ label: '영향 버전', value: '1.1' });
    const labels = buildIssueDetailContext({ projectKey: 'WP', issue }).focus!.facts!.map((f) => f.label);
    expect(labels).not.toContain('수정 버전');
    expect(labels).not.toContain('영향 버전');
  });
});
