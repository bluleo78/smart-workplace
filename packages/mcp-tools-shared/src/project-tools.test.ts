import { describe, expect, it, vi } from 'vitest';
import { ISSUE_LIST_FIELDS, buildProjectTools, toIssueListItem } from './project-tools.js';
import type { MemberToolClient, ProjectToolClient } from './tool-client.js';
import { resultText } from './mcp-content.js';
import { exportIssuesInput } from './schemas.js';

type Client = ProjectToolClient & Pick<MemberToolClient, 'searchMembers'>;

/** 멤버 추가 대상 해석용 구성원 디렉터리(검색어와 username 이 정확히 같은 행만 돌려준다). */
const DIRECTORY = [
  { userId: 5, username: 'minsu', name: '김민수', active: true },
  { userId: 9, username: 'retired', name: '퇴사자', active: false },
];

/** 프로젝트·이슈 목록 클라이언트 mock. */
function mockClient(): Client {
  return {
    searchMembers: vi.fn(async ({ search }: { search?: string }) => DIRECTORY.filter((m) => m.username === search)),
    createProject: vi.fn().mockResolvedValue({ key: 'NEW', name: '새 프로젝트' }),
    addProjectMember: vi.fn().mockResolvedValue({ userId: 5, username: 'minsu', name: '김민수', role: 'MEMBER', kind: 'HUMAN' }),
    listProjects: vi.fn().mockResolvedValue({ items: [{ key: 'WP' }], total: 1, hasMore: false, page: 0 }),
    getProject: vi.fn().mockResolvedValue({ key: 'WP' }),
    getProjectTypes: vi.fn().mockResolvedValue([]),
    getProjectIssueTemplates: vi.fn().mockResolvedValue([]),
    getProjectLabels: vi.fn().mockResolvedValue([]),
    getProjectComponents: vi.fn().mockResolvedValue([]),
    getProjectVersions: vi.fn().mockResolvedValue([]),
    getProjectMembers: vi.fn().mockResolvedValue([]),
    getProjectMilestones: vi.fn().mockResolvedValue([]),
    getProjectCycles: vi.fn().mockResolvedValue([]),
    getCycleReview: vi.fn().mockResolvedValue({}),
    getProjectFields: vi.fn().mockResolvedValue([]),
    getProjectStatuses: vi.fn().mockResolvedValue([]),
    listIssueRelationTypes: vi.fn().mockResolvedValue([]),
    listIssues: vi.fn().mockResolvedValue({ items: [] }),
    exportIssuesToDrive: vi.fn().mockResolvedValue({
      driveFileId: 'f1', spaceId: 's1', folderId: 'd1', name: '이슈_WP.xlsx', url: '/drive/f/f1', path: '내보낸 파일/이슈_WP.xlsx', count: 3, truncated: false,
    }),
    updateProject: vi.fn().mockResolvedValue({ key: 'WP' }),
    createProjectMeta: vi.fn().mockResolvedValue({ id: 1, projectId: 2, name: 'x' }),
    updateProjectMeta: vi.fn().mockResolvedValue({ id: 1, projectId: 2, name: 'x' }),
    releaseProjectVersion: vi.fn().mockResolvedValue({}),
    unreleaseProjectVersion: vi.fn().mockResolvedValue({}),
  };
}

const tool = (c: Client, name: string) => buildProjectTools(c).find((x) => x.name === name)!;
/** listIssues 에 실제 전달된 쿼리 객체(undefined 키 유무까지 보려고 toStrictEqual 로 비교한다). */
const issueQuery = (c: Client) => vi.mocked(c.listIssues).mock.calls[0][0];

describe('list_projects', () => {
  it('기본 page 0 / size 50 으로 client.listProjects 호출', async () => {
    const c = mockClient();
    const out = await tool(c, 'list_projects').handler({});
    expect(c.listProjects).toHaveBeenCalledWith(0, 50);
    // 마지막 페이지면 total 만 싣고 hasMore·nextPage 는 생략한다(WP-352).
    expect(JSON.parse(resultText(out))).toEqual({ items: [{ projectKey: 'WP' }], total: 1 });
  });

  it('WP-1011: 연결된 저장소(주소·기본 브랜치)·내 멤버 역할을 그대로 싣고, 없으면(null) 뺀다 — start-agent 가 맡을 프로젝트를 고르는 근거', async () => {
    const c = mockClient();
    vi.mocked(c.listProjects).mockResolvedValue({
      items: [
        { key: 'WP', viewerIsMember: true, viewerRole: 'MEMBER', repositoryUrl: 'https://github.com/acme/wp.git', repositoryBranch: 'main' },
        { key: 'HR', viewerIsMember: true, viewerRole: null, repositoryUrl: null, repositoryBranch: null },
      ],
      total: 2,
      hasMore: false,
      page: 0,
    });
    const out = JSON.parse(resultText(await tool(c, 'list_projects').handler({})));
    expect(out.items).toEqual([
      { projectKey: 'WP', viewerIsMember: true, viewerRole: 'MEMBER', repositoryUrl: 'https://github.com/acme/wp.git', repositoryBranch: 'main' },
      // 관리자라 viewerIsMember 는 true 지만 멤버가 아니다 — viewerRole 이 없다
      { projectKey: 'HR', viewerIsMember: true },
    ]);
  });

  it('page/size 지정 시 그대로 전달', async () => {
    const c = mockClient();
    await tool(c, 'list_projects').handler({ page: 2, size: 10 });
    expect(c.listProjects).toHaveBeenCalledWith(2, 10);
  });

  it('WP-352: 다음 페이지가 있으면 hasMore:true 와 nextPage(다음 page 인자)·total 을 싣는다', async () => {
    const c = mockClient();
    vi.mocked(c.listProjects).mockResolvedValue({ items: [{ key: 'WP' }], total: 120, hasMore: true, page: 1 });
    const out = JSON.parse(resultText(await tool(c, 'list_projects').handler({ page: 1, size: 50 })));
    expect(out).toEqual({ items: [{ projectKey: 'WP' }], total: 120, hasMore: true, nextPage: 2 });
  });

  it('WP-352: 설명이 이어 조회하거나 잘렸다고 알리라고 안내한다', () => {
    const d = tool(mockClient(), 'list_projects').description;
    expect(d).toContain('nextPage');
    expect(d).toContain('say the list is partial');
  });
});

describe('get_project', () => {
  it('projectKey 로 조회하고 빈 메타는 빈 배열로 동봉한다', async () => {
    const c = mockClient();
    const out = JSON.parse(resultText(await tool(c, 'get_project').handler({ projectKey: 'WP' })));
    expect(c.getProject).toHaveBeenCalledWith('WP');
    expect(out).toEqual({ projectKey: 'WP', issueTypes: [], labels: [], components: [], versions: [], milestones: [], cycles: [], fields: [], statuses: [], members: [], relationTypes: [] });
  });


  it('get_project: statuses 를 포함한다', async () => {
    const c = mockClient();
    vi.mocked(c.getProjectStatuses).mockResolvedValue([
      { id: 10, name: '할 일', category: 'TODO', position: 0 },
      { id: 12, name: '검토 중', category: 'IN_PROGRESS', position: 2 },
    ]);
    const out = JSON.parse(resultText(await tool(c, 'get_project').handler({ projectKey: 'WP' })));
    expect(c.getProjectStatuses).toHaveBeenCalledWith('WP');
    // 숫자 id 는 빼고 이름·범주·순서만 — update_issue·list_issues 의 status 가 받는 이름이다(WP-807).
    expect(out.statuses).toEqual([
      { name: '할 일', category: 'TODO', position: 0 },
      { name: '검토 중', category: 'IN_PROGRESS', position: 2 },
    ]);
  });

  it('WP-887: relationTypes — 숨긴 유형은 빼고, 기본 유형은 code·사용자 정의 유형은 name 만, 방향 없는 유형은 inwardLabel 없이 싣는다', async () => {
    const c = mockClient();
    const row = (o: Record<string, unknown>) => ({ id: 1, code: null, name: 'x', directed: true, outwardLabel: 'o', inwardLabel: 'i', externalOnly: false, hidden: false, sortOrder: 1000, ...o });
    vi.mocked(c.listIssueRelationTypes).mockResolvedValue([
      row({ id: 2, code: 'RELATES', name: '관련', directed: false, outwardLabel: '관련', inwardLabel: null, sortOrder: 20 }),
      row({ id: 6, code: 'PARENT_EPIC', name: '상위 에픽', outwardLabel: '에픽에 속함', inwardLabel: null, externalOnly: true, sortOrder: 60 }),
      row({ id: 9, name: '검토 요청', outwardLabel: '검토를 요청함', inwardLabel: '검토 요청받음' }),
      row({ id: 10, name: '옛 유형', hidden: true }),
    ] as never);
    const out = JSON.parse(resultText(await tool(c, 'get_project').handler({ projectKey: 'WP' })));
    expect(out.relationTypes).toEqual([
      { code: 'RELATES', name: '관련', outwardLabel: '관련', externalOnly: false },
      { code: 'PARENT_EPIC', name: '상위 에픽', outwardLabel: '에픽에 속함', externalOnly: true },
      { name: '검토 요청', outwardLabel: '검토를 요청함', inwardLabel: '검토 요청받음', externalOnly: false },
    ]);
    expect(JSON.stringify(out.relationTypes)).not.toMatch(/"id"|sortOrder|hidden|directed/);
  });

  it('WP-887: 관계 유형 조회가 실패해도(API 가 더 옛 버전 등) get_project 는 돌려주고 relationTypes 키만 생략한다', async () => {
    const c = mockClient();
    vi.mocked(c.listIssueRelationTypes).mockRejectedValue(new Error('404'));
    const out = JSON.parse(resultText(await tool(c, 'get_project').handler({ projectKey: 'WP' })));
    expect(out).toMatchObject({ projectKey: 'WP', issueTypes: [], statuses: [], members: [] });
    expect(out).not.toHaveProperty('relationTypes');
  });

  it('WP-933: 구성요소 조회가 실패해도(API 가 더 옛 버전 등) get_project 는 돌려주고 components 키만 생략한다', async () => {
    const c = mockClient();
    vi.mocked(c.getProjectComponents).mockRejectedValue(new Error('404'));
    const out = JSON.parse(resultText(await tool(c, 'get_project').handler({ projectKey: 'WP' })));
    expect(out).toMatchObject({ projectKey: 'WP', issueTypes: [], labels: [], statuses: [], members: [], relationTypes: [] });
    expect(out).not.toHaveProperty('components');
  });

  it('WP-888: 버전 조회가 실패해도 get_project 는 돌려주고 versions 키만 생략한다', async () => {
    const c = mockClient();
    vi.mocked(c.getProjectVersions).mockRejectedValue(new Error('404'));
    const out = JSON.parse(resultText(await tool(c, 'get_project').handler({ projectKey: 'WP' })));
    expect(out).toMatchObject({ projectKey: 'WP', issueTypes: [], labels: [], statuses: [], members: [] });
    expect(out).not.toHaveProperty('versions');
  });

  it('WP-888: getProjectListsVersions — 이름·상태·출시일을 목록 순서대로 싣고 없는 값은 생략한다', async () => {
    const c = mockClient();
    vi.mocked(c.getProjectVersions).mockResolvedValue([
      { id: 1, name: 'v1.0', status: 'UNRELEASED', releaseDate: '2026-12-01' },
      { id: 2, name: 'v0.9', status: 'RELEASED', releaseDate: null },
      { id: 3, name: 'v0.1', status: 'ARCHIVED' },
    ]);
    const out = JSON.parse(resultText(await tool(c, 'get_project').handler({ projectKey: 'WP' })));
    expect(out.versions).toEqual([
      { name: 'v1.0', status: 'UNRELEASED', releaseDate: '2026-12-01' },
      { name: 'v0.9', status: 'RELEASED' },
      { name: 'v0.1', status: 'ARCHIVED' },
    ]);
    expect(c.getProjectVersions).toHaveBeenCalledWith('WP');
  });

  it('WP-2312: get_project 는 유형별 템플릿 이름·기본 표시를 싣고(본문 없음), 템플릿이 없거나 조회가 실패하면 키를 생략한다', async () => {
    const c = mockClient();
    vi.mocked(c.getProjectTypes).mockResolvedValue([{ id: 1, name: 'TASK' }, { id: 2, name: 'BUG' }]);
    vi.mocked(c.getProjectIssueTemplates).mockResolvedValue([
      { id: 11, typeId: 2, name: '기능 결함', body: '긴 본문', defaultPriority: 'HIGH', isDefault: true, position: 0, labels: [{ id: 5, name: '버그' }] },
      { id: 12, typeId: 2, name: '성능 결함', body: '본문', defaultPriority: null, isDefault: false, position: 1, labels: [] },
    ]);
    const out = JSON.parse(resultText(await tool(c, 'get_project').handler({ projectKey: 'WP' })));
    expect(out.issueTypes).toEqual(['TASK', 'BUG']);
    expect(out.issueTemplates).toEqual({ BUG: [{ name: '기능 결함', isDefault: true }, { name: '성능 결함' }] });
    expect(JSON.stringify(out)).not.toContain('긴 본문');
    vi.mocked(c.getProjectIssueTemplates).mockRejectedValue(new Error('404'));
    expect(JSON.parse(resultText(await tool(c, 'get_project').handler({ projectKey: 'WP' })))).not.toHaveProperty('issueTemplates');
  });

  it('옛 파라미터 key 는 거부한다(projectKey 만)', async () => {
    const c = mockClient();
    await expect(tool(c, 'get_project').handler({ key: 'WP' })).rejects.toThrow();
    expect(c.getProject).not.toHaveBeenCalled();
  });

  it('#844: 이슈 유형·라벨은 이름 목록, 멤버는 username·name·role 만(숫자 userId 없음) 동봉한다', async () => {
    const c = mockClient();
    vi.mocked(c.getProject).mockResolvedValue({ key: 'WP', name: '워크플레이스', description: null, type: 'TEAM' });
    vi.mocked(c.getProjectTypes).mockResolvedValue([
      { id: 1, name: 'TASK' },
      { id: 2, name: 'BUG' },
    ]);
    vi.mocked(c.getProjectLabels).mockResolvedValue([{ id: 3, name: 'frontend' }]);
    vi.mocked(c.getProjectComponents).mockResolvedValue([
      { id: 1, name: 'Compute', archived: false, defaultAssignee: { id: 77, username: 'alice', name: 'Alice' } as { username: string }, defaultAssigneeValid: true },
      { id: 2, name: 'Storage', archived: false, defaultAssignee: null },
      { id: 3, name: '옛 구성요소', archived: true, defaultAssignee: null },
    ]);
    vi.mocked(c.getProjectMilestones).mockResolvedValue([{ id: 4, name: 'v1.0', dueDate: '2026-12-01', description: null }]);
    vi.mocked(c.getProjectCycles).mockResolvedValue([
      { id: 5, name: 'Sprint 3', status: 'ACTIVE', goal: 'g', startDate: '2026-10-01', endDate: '2026-10-14' },
      { id: 6, name: 'Backlog idea', status: 'PLANNED', startDate: null, endDate: null },
    ]);
    vi.mocked(c.getProjectFields).mockResolvedValue([
      { id: 8, name: '고객사', type: 'SELECT', options: ['A사', 'B사'] },
      { id: 9, name: '견적', type: 'NUMBER', options: null },
    ]);
    vi.mocked(c.getProjectStatuses).mockResolvedValue([{ id: 12, name: '검토 중', category: 'IN_PROGRESS', position: 2 }]);
    vi.mocked(c.getProjectMembers).mockResolvedValue([
      { userId: 1010, username: 'alice', name: 'Alice', role: 'OWNER' } as { userId: number; username: string },
    ]);
    const raw = await tool(c, 'get_project').handler({ projectKey: 'WP' });
    expect(JSON.parse(resultText(raw))).toEqual({
      projectKey: 'WP',
      name: '워크플레이스',
      type: 'TEAM', // description:null 은 값이 없는 키라 생략된다(WP-353)
      issueTypes: ['TASK', 'BUG'],
      labels: ['frontend'],
      // WP-933: 구성요소 — 보관된 것도 싣고(archived), 담당자는 username 으로만
      components: [
        { name: 'Compute', assignee: 'alice' },
        { name: 'Storage' },
        { name: '옛 구성요소', archived: true },
      ],
      versions: [],
      // WP-356: 마일스톤 기한·사이클 기간·커스텀 필드 정의(숫자 id·목표는 빼고, 없는 값은 생략)
      milestones: [{ name: 'v1.0', dueDate: '2026-12-01' }],
      cycles: [
        { name: 'Sprint 3', status: 'ACTIVE', startDate: '2026-10-01', endDate: '2026-10-14' },
        { name: 'Backlog idea', status: 'PLANNED' },
      ],
      fields: [
        { name: '고객사', type: 'SELECT', options: ['A사', 'B사'] },
        { name: '견적', type: 'NUMBER' },
      ],
      statuses: [{ name: '검토 중', category: 'IN_PROGRESS', position: 2 }],
      members: [{ username: 'alice', name: 'Alice', role: 'OWNER' }],
      relationTypes: [], // WP-887: 관계 유형 mock 이 비어 있으면 빈 배열
    });
    expect(resultText(raw)).not.toContain('userId');
    expect(resultText(raw)).not.toContain('1010');
    for (const fn of [c.getProjectTypes, c.getProjectLabels, c.getProjectComponents, c.getProjectMilestones, c.getProjectCycles, c.getProjectFields, c.getProjectStatuses, c.getProjectMembers]) {
      expect(fn).toHaveBeenCalledWith('WP');
    }
  });

  it('get_project 는 서버가 담당 불가(assignable=false)로 표시한 AI 만 그 표시를 싣는다 (WP-2639)', async () => {
    const c = mockClient();
    vi.mocked(c.getProjectMembers).mockResolvedValue([
      { userId: 1, username: 'alice', name: 'Alice', role: 'OWNER', assignable: true },
      { userId: 2, username: 'ai-dev', name: 'AI 개발자', role: 'MEMBER', assignable: false },
    ]);
    const out = JSON.parse(resultText(await tool(c, 'get_project').handler({ projectKey: 'WP' })));
    expect(out.members).toEqual([
      { username: 'alice', name: 'Alice', role: 'OWNER' },
      { username: 'ai-dev', name: 'AI 개발자', role: 'MEMBER', assignable: false },
    ]);
  });
});

describe('프로젝트 정리 뷰 (WP-353)', () => {
  // 서버 ProjectResponse 형태 — id·ownerId·memberNames·isDefault:false·description:null 은 LLM 에 쓸모없다.
  const row = {
    id: 5, key: 'WP', name: '워크플레이스', description: null, ownerId: 9, type: 'TEAM', isDefault: false,
    createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z', issueTotal: 10, issueDone: 4, memberCount: 3, memberNames: ['앨리스', '밥', '캐롤'], memberIds: [9, 10, 11], viewerIsMember: true,
  };

  it('list_projects 는 id·ownerId·memberNames·memberIds 와 값이 없는/기본값 키를 뺀다', async () => {
    const c = mockClient();
    vi.mocked(c.listProjects).mockResolvedValue({ items: [row], total: 1, hasMore: false, page: 0 });
    const out = JSON.parse(resultText(await tool(c, 'list_projects').handler({})));
    expect(out.items[0]).toEqual({
      projectKey: 'WP', name: '워크플레이스', type: 'TEAM', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z',
      issueTotal: 10, issueDone: 4, memberCount: 3, viewerIsMember: true,
    });
    expect(JSON.stringify(out.items[0]).length).toBeLessThan(JSON.stringify(row).length * 0.8);
  });

  // 출력 식별자 이름 = 입력 이름(README 파라미터 명명 규칙 2) — 서버 필드 key 는 어디에도 남지 않고, 같은 값을 입력으로 되돌려 쓸 수 있다.
  it('서버 필드 key 는 projectKey 로 이름이 바뀌고(조회·쓰기 도구 모두) key 는 남지 않는다', async () => {
    const c = mockClient();
    vi.mocked(c.listProjects).mockResolvedValue({ items: [row], total: 1, hasMore: false, page: 0 });
    vi.mocked(c.getProject).mockResolvedValue(row);
    vi.mocked(c.createProject).mockResolvedValue(row);
    vi.mocked(c.updateProject).mockResolvedValue(row);
    for (const [name, args] of [
      ['list_projects', {}],
      ['get_project', { projectKey: 'WP' }],
      ['create_project', { projectKey: 'WP', name: 'x' }],
      ['update_project', { projectKey: 'WP', name: 'x' }],
    ] as const) {
      const out = JSON.parse(resultText(await tool(c, name).handler(args)));
      const project = name === 'list_projects' ? out.items[0] : out;
      expect(project, name).toMatchObject({ projectKey: 'WP' });
      expect(project, name).not.toHaveProperty('key');
    }
    // 키가 없는 응답에는 projectKey 도 만들어 넣지 않는다.
    vi.mocked(c.getProject).mockResolvedValue({ name: 'x' });
    expect(JSON.parse(resultText(await tool(c, 'get_project').handler({ projectKey: 'WP' })))).not.toHaveProperty('projectKey');
  });

  it('기본 프로젝트(isDefault:true)는 그 표시를 남긴다', async () => {
    const c = mockClient();
    vi.mocked(c.listProjects).mockResolvedValue({ items: [{ ...row, isDefault: true }], total: 1, hasMore: false, page: 0 });
    const out = JSON.parse(resultText(await tool(c, 'list_projects').handler({})));
    expect(out.items[0].isDefault).toBe(true);
  });
});

describe('toIssueListItem agentWork (WP-377)', () => {
  it('agentWork 가 있으면 AI 작업 뷰로 싣고, 없으면 키가 없다', () => {
    const work = { worker: { id: 7, username: 'claude', name: 'Claude', kind: 'AI' }, tool: 'mcp', state: 'REVIEW', updatedAt: '2026-10-14T00:00:00Z' };
    const withWork = toIssueListItem({ projectKey: 'WP', number: 1, agentWork: [work] });
    expect(withWork.agentWork).toEqual([
      { worker: { username: 'claude', name: 'Claude', kind: 'AI' }, tool: 'mcp', state: 'REVIEW', updatedAt: '2026-10-14T09:00:00+09:00' },
    ]);
    const without = JSON.parse(JSON.stringify(Object.fromEntries(Object.entries(toIssueListItem({ projectKey: 'WP', number: 2 })).filter(([, v]) => v !== undefined))));
    expect(without).not.toHaveProperty('agentWork');
  });
});

describe('toIssueListItem sourceKey (WP-1239)', () => {
  it('가져온 이슈는 원본 키를 싣고, 없으면 키가 없다', () => {
    expect(toIssueListItem({ projectKey: 'WP', number: 1, sourceKey: 'INFRA-123' }).sourceKey).toBe('INFRA-123');
    expect(toIssueListItem({ projectKey: 'WP', number: 2, sourceKey: null }).sourceKey).toBeUndefined();
  });
});

describe('toIssueListItem mrState (WP-2342)', () => {
  it('MR 대표 상태와 접힌 건수를 싣고, 없으면 키가 없다', () => {
    const withMr = toIssueListItem({ projectKey: 'WP', number: 1, mrState: 'MERGED', mrExtra: 2 });
    expect(withMr.mrState).toBe('MERGED');
    expect(withMr.mrExtra).toBe(2);
    const without = toIssueListItem({ projectKey: 'WP', number: 2, mrState: null });
    expect(without.mrState).toBeUndefined();
    expect(without.mrExtra).toBeUndefined();
    expect(ISSUE_LIST_FIELDS).toContain('mrState');
    expect(ISSUE_LIST_FIELDS).toContain('mrExtra');
  });
});

describe('list_issues cycles (WP-1456)', () => {
  it('항목마다 사이클을 {name, status} 로 서버 순서대로 싣고, 없거나 null·배열 아님이면 키가 없다', async () => {
    const c = mockClient();
    vi.mocked(c.listIssues).mockResolvedValue({
      items: [
        // 사이클 0개 — 키 없음
        { projectKey: 'WP', number: 1, title: 'a', cycles: [] },
        // 사이클 1개
        { projectKey: 'WP', number: 2, title: 'b', cycles: [{ id: 11, name: 'S12', status: 'ACTIVE', startDate: '2026-11-01', endDate: '2026-11-14' }] },
        // 사이클 2개 — 서버 순서(시작일 최신순) 유지, 숫자 id·기간 제외
        {
          projectKey: 'WP', number: 3, title: 'c', agentWork: [{ tool: 'mcp', state: 'REVIEW' }],
          cycles: [
            { id: 11, name: 'S12', status: 'ACTIVE', startDate: '2026-11-01' },
            { id: 10, name: 'S11', status: 'COMPLETED', startDate: '2026-10-18' },
          ],
        },
        // null — 키 없음
        { projectKey: 'WP', number: 4, title: 'd', cycles: null },
        // 배열 아님(이상 응답) — 예외 없이 키 없음
        { projectKey: 'WP', number: 5, title: 'e', cycles: 'S12' as unknown as [] },
        // 이름 없는 이상 항목도 버리지 않는다 — 버리면 사이클에 든 이슈가 「사이클 없음」으로 읽힌다
        { projectKey: 'WP', number: 6, title: 'f', cycles: [{ id: 12, status: 'PLANNED' }, { id: 13, name: 'S13', status: 'PLANNED' }] },
      ],
    });
    const out = JSON.parse(resultText(await tool(c, 'list_issues').handler({ assignee: 'any' })));
    const byKey = Object.fromEntries(out.items.map((it: { issueKey: string }) => [it.issueKey, it]));
    expect(byKey['WP-1']).not.toHaveProperty('cycles');
    expect(byKey['WP-2'].cycles).toStrictEqual([{ name: 'S12', status: 'ACTIVE' }]);
    expect(byKey['WP-3'].cycles).toStrictEqual([
      { name: 'S12', status: 'ACTIVE' },
      { name: 'S11', status: 'COMPLETED' },
    ]);
    // 다른 항목 필드 회귀 없음
    expect(byKey['WP-3'].agentWork).toHaveLength(1);
    expect(byKey['WP-4']).not.toHaveProperty('cycles');
    expect(byKey['WP-5']).not.toHaveProperty('cycles');
    expect(byKey['WP-6'].cycles).toStrictEqual([{ status: 'PLANNED' }, { name: 'S13', status: 'PLANNED' }]);
  });

  it('도구 설명이 cycles 와 생략 의미(사이클 없음)를 알린다', () => {
    const d = tool(mockClient(), 'list_issues').description;
    expect(d).toContain('cycles');
    expect(d).toContain('cycles (absent = none)');
  });
});

describe('list_issues projectKeys (WP-2316)', () => {
  it('list_issues sends projectKeys as CSV project', async () => {
    const c = mockClient();
    await tool(c, 'list_issues').handler({ projectKeys: ['CLA', 'IMS'], label: '버그' });
    const q = issueQuery(c);
    expect(q.project).toBe('CLA,IMS');
    expect(q.label).toBe('버그');
    expect('projectKey' in q).toBe(false);
    // WP-2316 리뷰 — 두 프로젝트의 이슈를 묻는 조회라 담당자 기본값(me)을 붙이지 않는다.
    expect('assignee' in q).toBe(false);
  });

  it('projectKeys 와 assignee 를 함께 주면 그 담당자로 거른다', async () => {
    const c = mockClient();
    await tool(c, 'list_issues').handler({ projectKeys: ['CLA', 'IMS'], assignee: 'me' });
    const q = issueQuery(c);
    expect(q.project).toBe('CLA,IMS');
    expect(q.assignee).toBe('me');
  });

  it('projectKey 가 함께 오면 projectKey 가 이기고 project 는 보내지 않는다', async () => {
    const c = mockClient();
    await tool(c, 'list_issues').handler({ projectKey: 'CLA', projectKeys: ['IMS'] });
    const q = issueQuery(c);
    expect(q.projectKey).toBe('CLA');
    expect('project' in q).toBe(false);
  });

  it('parent 가 함께 오면 부모 키의 projectKey 로 고정되고 project 는 보내지 않는다', async () => {
    const c = mockClient();
    await tool(c, 'list_issues').handler({ parent: 'CLA-12', projectKeys: ['IMS'] });
    const q = issueQuery(c);
    expect(q.projectKey).toBe('CLA');
    expect('project' in q).toBe(false);
  });

  it('export_issues schema has no projectKeys', () => {
    expect('projectKeys' in exportIssuesInput.shape).toBe(false);
  });
});

describe('export_issues (WP-2315)', () => {
  it('export_issues 는 프로젝트 내보내기 저장 API 를 부르고 링크를 돌려준다', async () => {
    const c = mockClient();
    const out = JSON.parse(resultText(await tool(c, 'export_issues').handler({ projectKey: 'WP', format: 'xlsx', status: 'IN_PROGRESS' })));
    // projectKey 는 경로로 가고 쿼리에는 없다. 담당자 기본값(me)은 붙이지 않는다.
    expect(c.exportIssuesToDrive).toHaveBeenCalledWith('WP', { status: 'IN_PROGRESS', format: 'xlsx', fields: 'visible' });
    // truncated false 면 생략, path 는 싣지 않는다.
    expect(out).toEqual({ name: '이슈_WP.xlsx', url: '/drive/f/f1', driveFileId: 'f1', count: 3 });
  });

  it('export_issues no default assignee', async () => {
    const c = mockClient();
    await tool(c, 'export_issues').handler({ projectKey: 'WP' });
    expect(vi.mocked(c.exportIssuesToDrive).mock.calls[0][1]).not.toHaveProperty('assignee');
  });

  it('assignee any 는 서버에 보내지 않는다', async () => {
    const c = mockClient();
    await tool(c, 'export_issues').handler({ projectKey: 'WP', assignee: 'any' });
    expect(vi.mocked(c.exportIssuesToDrive).mock.calls[0][1]).not.toHaveProperty('assignee');
  });

  it('columns all → fields=all, 기본 format=xlsx', async () => {
    const c = mockClient();
    await tool(c, 'export_issues').handler({ projectKey: 'WP', columns: 'all' });
    expect(c.exportIssuesToDrive).toHaveBeenCalledWith('WP', { format: 'xlsx', fields: 'all' });
  });

  it('서버가 url 을 주지 않으면(공개 웹 주소 없음) url 을 싣지 않는다 — 상대 경로로 채우지 않는다', async () => {
    const c = mockClient();
    vi.mocked(c.exportIssuesToDrive).mockResolvedValue({ driveFileId: 'f', spaceId: 's', folderId: 'd', name: 'n', path: '/drive/spaces/1?preview=2', count: 1, truncated: false });
    const out = JSON.parse(resultText(await tool(c, 'export_issues').handler({ projectKey: 'WP' })));
    expect(out).toEqual({ name: 'n', driveFileId: 'f', count: 1 });
  });

  it('잘렸으면 truncated:true 를 싣는다', async () => {
    const c = mockClient();
    vi.mocked(c.exportIssuesToDrive).mockResolvedValue({ driveFileId: 'f', spaceId: 's', folderId: 'd', name: 'n', url: 'u', count: 5000, truncated: true });
    const out = JSON.parse(resultText(await tool(c, 'export_issues').handler({ projectKey: 'WP', format: 'csv' })));
    expect(out.truncated).toBe(true);
  });

  it('cycle 이름·parent 키를 list_issues 와 같이 해석해 내보내기에 넘긴다', async () => {
    const c = mockClient();
    vi.mocked(c.getProjectCycles).mockResolvedValue([{ id: 5, name: 'S13', status: 'ACTIVE' }]);
    await tool(c, 'export_issues').handler({ projectKey: 'WP', cycle: 'S13', parent: 'WP-12' });
    expect(c.exportIssuesToDrive).toHaveBeenCalledWith('WP', { cycle: '5', parent: 12, format: 'xlsx', fields: 'visible' });
  });

  it('export_issues rejects mixed status', async () => {
    const c = mockClient();
    await expect(tool(c, 'export_issues').handler({ projectKey: 'WP', status: 'TODO,검토' })).rejects.toThrow();
    expect(c.exportIssuesToDrive).not.toHaveBeenCalled();
  });
});

describe('list_issues', () => {
  it('pendingForMe 를 서버 쿼리로 넘기고 기본 assignee=me 를 유지한다 (WP-373)', async () => {
    const c = mockClient();
    await tool(c, 'list_issues').handler({ pendingForMe: true });
    expect(issueQuery(c)).toStrictEqual({ pendingForMe: true, assignee: 'me', size: 30 });
  });

  it('mentionsMe 를 서버 쿼리로 넘기고 담당 밖 이슈도 보도록 기본 assignee=me 를 붙이지 않는다 (WP-719)', async () => {
    const c = mockClient();
    await tool(c, 'list_issues').handler({ projectKey: 'WP', mentionsMe: true });
    expect(issueQuery(c)).toStrictEqual({ projectKey: 'WP', mentionsMe: true, size: 30 });
  });

  it('sourceKey 를 서버 쿼리로 넘기고 가져온 이슈를 담당과 무관하게 찾도록 기본 assignee=me 를 붙이지 않는다 (WP-1239)', async () => {
    const c = mockClient();
    await tool(c, 'list_issues').handler({ projectKey: 'WP', sourceKey: 'INFRA-123' });
    expect(issueQuery(c)).toStrictEqual({ projectKey: 'WP', sourceKey: 'INFRA-123', size: 30 });
  });

  it('빈 sourceKey 는 서버가 걸러 필터가 없으니 기본 assignee=me 를 그대로 붙인다 (WP-1239)', async () => {
    const c = mockClient();
    await tool(c, 'list_issues').handler({ projectKey: 'WP', sourceKey: '  ' });
    expect(issueQuery(c)).toMatchObject({ projectKey: 'WP', assignee: 'me' });
  });

  it('mrState 를 서버 쿼리로 넘기고 담당과 무관하게 찾도록 기본 assignee=me 를 붙이지 않는다 (WP-2342)', async () => {
    const c = mockClient();
    await tool(c, 'list_issues').handler({ projectKey: 'WP', mrState: 'MERGED' });
    expect(issueQuery(c)).toStrictEqual({ projectKey: 'WP', mrState: 'MERGED', size: 30 });
  });

  it('mrState 가 없거나 비어 있으면 기본 assignee=me 를 그대로 붙인다 (WP-2342)', async () => {
    const c = mockClient();
    await tool(c, 'list_issues').handler({ projectKey: 'WP' });
    expect(issueQuery(c)).toMatchObject({ projectKey: 'WP', assignee: 'me' });
    expect(issueQuery(c)).not.toHaveProperty('mrState');
    const c2 = mockClient();
    await tool(c2, 'list_issues').handler({ projectKey: 'WP', mrState: '  ' });
    expect(issueQuery(c2)).toMatchObject({ projectKey: 'WP', assignee: 'me' });
  });

  it('assignee·reporter 모두 생략 시 assignee=me, 기본 size 30, undefined 필드는 쿼리에 없다', async () => {
    const c = mockClient();
    await tool(c, 'list_issues').handler({ status: 'TODO' });
    expect(issueQuery(c)).toStrictEqual({ status: 'TODO', assignee: 'me', size: 30 });
  });

  it('reporter 만 있으면 assignee 기본값을 붙이지 않는다 (#519/#841)', async () => {
    const c = mockClient();
    await tool(c, 'list_issues').handler({ reporter: 'user42' });
    expect(issueQuery(c)).toStrictEqual({ reporter: 'user42', size: 30 });
  });

  it('명시한 assignee 는 그대로 쓴다', async () => {
    const c = mockClient();
    await tool(c, 'list_issues').handler({ assignee: 'null', reporter: 'me' });
    expect(issueQuery(c)).toStrictEqual({ assignee: 'null', reporter: 'me', size: 30 });
  });

  it('#841: projectKey·label·type 은 그대로, priority 는 CSV 로 합쳐 서버에 전달한다', async () => {
    const c = mockClient();
    await tool(c, 'list_issues').handler({
      projectKey: 'WP',
      label: '버그',
      type: 'BUG',
      priority: ['HIGH', 'MID'],
      blocked: false,
      size: 10,
    });
    expect(issueQuery(c)).toStrictEqual({
      projectKey: 'WP',
      label: '버그',
      type: 'BUG',
      blocked: false,
      priority: 'HIGH,MID',
      assignee: 'me',
      size: 10,
    });
  });

  it('WP-933: component 는 이름 CSV 그대로(none 포함) 서버에 전달한다', async () => {
    const c = mockClient();
    await tool(c, 'list_issues').handler({ projectKey: 'WP', assignee: 'any', component: 'Compute,none' });
    expect(issueQuery(c)).toStrictEqual({ projectKey: 'WP', component: 'Compute,none', size: 30 });
  });

  it('WP-888: listIssuesPassesVersionFilters — 버전 이름을 id 로 풀고 none 은 그대로 보낸다(숫자 이름·보관 버전 포함)', async () => {
    const c = mockClient();
    vi.mocked(c.getProjectVersions).mockResolvedValue([
      { id: 11, name: '2026', status: 'UNRELEASED' },
      { id: 12, name: 'v0.9', status: 'ARCHIVED' },
    ] as never);
    await tool(c, 'list_issues').handler({ projectKey: 'WP', assignee: 'any', fixVersion: '2026,none', affectsVersion: 'V0.9' });
    expect(issueQuery(c)).toStrictEqual({ projectKey: 'WP', fixVersion: '11,none', affectsVersion: '12', size: 30 });
  });

  it('WP-888: 없는 버전 이름은 사용 가능 목록과 함께 실패하고 조회하지 않는다', async () => {
    const c = mockClient();
    vi.mocked(c.getProjectVersions).mockResolvedValue([{ id: 11, name: '2026', status: 'UNRELEASED' }] as never);
    await expect(tool(c, 'list_issues').handler({ projectKey: 'WP', assignee: 'any', fixVersion: 'v9' })).rejects.toThrow('사용 가능: 2026');
    expect(c.listIssues).not.toHaveBeenCalled();
  });

  it('WP-888: projectKey 가 없는 교차 검색은 버전 이름을 그대로 넘긴다', async () => {
    const c = mockClient();
    await tool(c, 'list_issues').handler({ assignee: 'any', fixVersion: 'v1.0,none' });
    expect(c.getProjectVersions).not.toHaveBeenCalled();
    expect(issueQuery(c)).toStrictEqual({ fixVersion: 'v1.0,none', size: 30 });
  });

  it('list_issues: 범주는 대문자로 맞춰 status, 이름은 statusName 으로 보낸다', async () => {
    const c = mockClient();
    await tool(c, 'list_issues').handler({ projectKey: 'WP', assignee: 'any', status: 'done, in_progress' });
    expect(issueQuery(c)).toStrictEqual({ projectKey: 'WP', status: 'DONE,IN_PROGRESS', size: 30 });
    await tool(c, 'list_issues').handler({ projectKey: 'WP', assignee: 'any', status: ' 검토 중 ' });
    // 이름 해석은 서버가 한다(projectKey 없으면 볼 수 있는 모든 프로젝트의 같은 이름) — 여기서는 상태 목록을 조회하지 않는다(WP-807).
    expect(vi.mocked(c.listIssues).mock.calls[1][0]).toStrictEqual({ projectKey: 'WP', statusName: '검토 중', size: 30 });
    expect(c.getProjectStatuses).not.toHaveBeenCalled();
  });

  it('list_issues: 범주와 이름을 섞으면 서버를 부르지 않고 거절한다(서버는 AND 라 뜻한 OR 와 다르다)', async () => {
    const c = mockClient();
    await expect(tool(c, 'list_issues').handler({ projectKey: 'WP', status: 'DONE,검토 중' })).rejects.toThrow(
      'status 에 범주(TODO 등)와 상태 이름을 함께 쓸 수 없습니다 — 따로 조회하세요',
    );
    expect(c.listIssues).not.toHaveBeenCalled();
  });

  it('list_issues: 범주만 주면 statusName 키가 없고, 이름만 주면 status 키가 없다', async () => {
    const c = mockClient();
    await tool(c, 'list_issues').handler({ assignee: 'any', status: 'TODO,IN_PROGRESS' });
    expect(issueQuery(c)).toStrictEqual({ status: 'TODO,IN_PROGRESS', size: 30 });
    await tool(c, 'list_issues').handler({ assignee: 'any', status: '검토 중,QA' });
    expect(vi.mocked(c.listIssues).mock.calls[1][0]).toStrictEqual({ statusName: '검토 중,QA', size: 30 });
  });

  it('WP-176: assignee="any" 면 담당자 조건을 싣지 않는다(담당자 무관 조회)', async () => {
    const c = mockClient();
    await tool(c, 'list_issues').handler({ projectKey: 'WP', assignee: 'ANY' });
    expect(issueQuery(c)).toStrictEqual({ projectKey: 'WP', size: 30 });
  });

  it('WP-176: cycle none/backlog 는 서버 토큰(none/null)으로 바꾸고 사이클 조회 없이 보낸다', async () => {
    const c = mockClient();
    await tool(c, 'list_issues').handler({ cycle: 'none, Backlog' });
    expect(issueQuery(c)).toMatchObject({ cycle: 'none,null' });
    expect(c.getProjectCycles).not.toHaveBeenCalled();
  });

  it('WP-176: cycle 이름·active 는 projectKey 의 사이클로 id 를 해석한다', async () => {
    const c = mockClient();
    vi.mocked(c.getProjectCycles).mockResolvedValue([
      { id: 5, name: 'Sprint 3', status: 'ACTIVE' },
      { id: 6, name: 'Sprint 4', status: 'PLANNED' },
    ]);
    await tool(c, 'list_issues').handler({ projectKey: 'WP', cycle: 'active,Sprint 4,none' });
    expect(issueQuery(c)).toMatchObject({ projectKey: 'WP', cycle: '5,6,none' });
    expect(c.getProjectCycles).toHaveBeenCalledTimes(1);
  });

  it('WP-176: 활성 사이클이 없으면 필터가 빠진 결과 대신 오류를 낸다', async () => {
    const c = mockClient();
    vi.mocked(c.getProjectCycles).mockResolvedValue([{ id: 6, name: 'Sprint 4', status: 'PLANNED' }]);
    await expect(tool(c, 'list_issues').handler({ projectKey: 'WP', cycle: 'active' })).rejects.toThrow('활성');
    expect(c.listIssues).not.toHaveBeenCalled();
  });

  it('WP-176: 없는 사이클 이름은 사용 가능 목록을, projectKey 없는 이름은 안내를 담아 거부한다', async () => {
    const c = mockClient();
    vi.mocked(c.getProjectCycles).mockResolvedValue([{ id: 5, name: 'Sprint 3', status: 'ACTIVE' }]);
    await expect(tool(c, 'list_issues').handler({ projectKey: 'WP', cycle: 'Sprint 9' })).rejects.toThrow('사용 가능: Sprint 3');
    await expect(tool(c, 'list_issues').handler({ cycle: 'active' })).rejects.toThrow('projectKey');
    expect(c.listIssues).not.toHaveBeenCalled();
  });

  it('WP-356: milestone 이름은 projectKey 의 마일스톤 id 로, 없는 이름은 사용 가능 목록을 담아 거부한다', async () => {
    const c = mockClient();
    vi.mocked(c.getProjectMilestones).mockResolvedValue([
      { id: 4, name: 'v1.0' },
      { id: 7, name: 'v2.0' },
    ]);
    await tool(c, 'list_issues').handler({ projectKey: 'WP', milestone: 'v1.0, v2.0' });
    expect(issueQuery(c)).toMatchObject({ projectKey: 'WP', milestone: '4,7' });
    await expect(tool(c, 'list_issues').handler({ projectKey: 'WP', milestone: 'v9' })).rejects.toThrow('사용 가능: v1.0, v2.0');
    await expect(tool(c, 'list_issues').handler({ milestone: 'v1.0' })).rejects.toThrow('projectKey');
    expect(c.listIssues).toHaveBeenCalledTimes(1);
  });

  it('WP-356: parent 는 이슈 키 — 번호와 그 프로젝트로 범위를 정하고, 담당자 기본값 me 를 붙이지 않는다', async () => {
    const c = mockClient();
    await tool(c, 'list_issues').handler({ parent: 'WP-12' });
    expect(issueQuery(c)).toStrictEqual({ projectKey: 'WP', parent: 12, size: 30 });
    await expect(tool(c, 'list_issues').handler({ projectKey: 'OTHER', parent: 'WP-12' })).rejects.toThrow('다른 프로젝트');
  });

  it('WP-356: watching:true 는 서버 watching 필터로 보내고 담당자 기본값 me 를 붙이지 않는다', async () => {
    const c = mockClient();
    await tool(c, 'list_issues').handler({ watching: true, status: 'TODO' });
    expect(issueQuery(c)).toStrictEqual({ status: 'TODO', watching: true, size: 30 });
    // false 는 필터 없음 — 쿼리에서 빠지고 기본 담당자(me)가 그대로다.
    const c2 = mockClient();
    await tool(c2, 'list_issues').handler({ watching: false });
    expect(issueQuery(c2)).toStrictEqual({ assignee: 'me', size: 30 });
  });

  it('WP-356: field "이름=값" 은 fieldId 와 JSON 값(문자열은 따옴표 포함)으로 바꾼다', async () => {
    const c = mockClient();
    vi.mocked(c.getProjectFields).mockResolvedValue([
      { id: 8, name: '고객사', type: 'SELECT', options: ['A사', 'B사'] },
      { id: 9, name: '견적', type: 'NUMBER' },
      { id: 10, name: '태그', type: 'MULTI_SELECT', options: ['x'] },
    ]);
    await tool(c, 'list_issues').handler({ projectKey: 'WP', field: '고객사=A사' });
    expect(issueQuery(c)).toMatchObject({ fieldId: 8, fieldValue: '"A사"' });
    await tool(c, 'list_issues').handler({ projectKey: 'WP', field: '견적 = 5' });
    expect(vi.mocked(c.listIssues).mock.calls[1][0]).toMatchObject({ fieldId: 9, fieldValue: '5' });
    // 선택지 밖 값·없는 필드·복수 선택·형식 오류·projectKey 없음은 조회 전에 거부한다.
    await expect(tool(c, 'list_issues').handler({ projectKey: 'WP', field: '고객사=C사' })).rejects.toThrow('사용 가능: A사, B사');
    await expect(tool(c, 'list_issues').handler({ projectKey: 'WP', field: '없음=1' })).rejects.toThrow('사용 가능: 고객사, 견적, 태그');
    await expect(tool(c, 'list_issues').handler({ projectKey: 'WP', field: '태그=x' })).rejects.toThrow('복수 선택');
    await expect(tool(c, 'list_issues').handler({ projectKey: 'WP', field: '고객사' })).rejects.toThrow('형식');
    await expect(tool(c, 'list_issues').handler({ field: '고객사=A사' })).rejects.toThrow('projectKey');
    expect(c.listIssues).toHaveBeenCalledTimes(2);
  });

  it('빈 priority 배열은 쿼리에 싣지 않는다', async () => {
    const c = mockClient();
    await tool(c, 'list_issues').handler({ priority: [] });
    expect(issueQuery(c)).not.toHaveProperty('priority');
  });

  it('#519 priority MID 는 통과하고 MEDIUM/CRITICAL 은 zod 파싱에서 거부된다', async () => {
    const c = mockClient();
    await expect(tool(c, 'list_issues').handler({ priority: ['MID'] })).resolves.toBeDefined();
    await expect(tool(c, 'list_issues').handler({ priority: ['MEDIUM'] })).rejects.toThrow();
    await expect(tool(c, 'list_issues').handler({ priority: ['CRITICAL'] })).rejects.toThrow();
  });

  it('응답 항목은 toIssueListItem 형태 — assignees 는 username/name/kind 만, 숫자 id 없음', async () => {
    const c = mockClient();
    vi.mocked(c.listIssues).mockResolvedValue({ items: [
      {
        id: 9001,
        projectKey: 'WP',
        number: 3,
        title: '버그',
        status: 'IN_PROGRESS',
        priority: 'HIGH',
        assignees: [{ id: 5005, username: 'alice', name: 'Alice', kind: 'HUMAN' }],
        dueDate: '2026-10-01',
        type: { id: 7, name: 'BUG', colorToken: 'RED', icon: 'Bug' },
        blocked: true,
      },
    ] });
    const raw = await tool(c, 'list_issues').handler({ status: 'IN_PROGRESS' });
    // #850: 값이 없는 키(null·빈 배열)는 생략된다. 다음 페이지가 없으면 hasMore·nextCursor 도 없다(WP-352).
    expect(JSON.parse(resultText(raw))).toEqual({ items: [
      {
        issueKey: 'WP-3',
        title: '버그',
        status: 'IN_PROGRESS',
        priority: 'HIGH',
        assignees: [{ username: 'alice', name: 'Alice', kind: 'HUMAN' }],
        dueDate: '2026-10-01',
        type: 'BUG',
        blocked: true,
      },
    ] });
    expect(raw).not.toContain('9001');
    expect(raw).not.toContain('5005');
  });

  it('list_issues 항목에 statusName 이 있다', async () => {
    const c = mockClient();
    vi.mocked(c.listIssues).mockResolvedValue({ items: [
      { projectKey: 'WP', number: 4, title: '리뷰', status: 'IN_PROGRESS', statusId: 12, statusName: '검토 중', priority: 'MID' },
    ] });
    const out = JSON.parse(resultText(await tool(c, 'list_issues').handler({})));
    // status 는 범주 그대로, statusName 은 프로젝트 상태 이름(WP-807). 숫자 statusId 는 싣지 않는다.
    expect(out.items[0]).toEqual({ issueKey: 'WP-4', title: '리뷰', status: 'IN_PROGRESS', statusName: '검토 중', priority: 'MID', blocked: false });
  });

  it('WP-307: 날짜·라벨·마일스톤·부모·하위 진행률을 싣고, 시각은 KST·유형은 이름만', async () => {
    const c = mockClient();
    vi.mocked(c.listIssues).mockResolvedValue({ items: [
      {
        projectKey: 'WP',
        number: 4,
        title: '하위 작업',
        status: 'DONE',
        priority: 'MID',
        assignees: [],
        dueDate: '2026-10-10',
        startDate: '2026-10-01',
        createdAt: '2026-09-30T23:30:00Z',
        updatedAt: '2026-10-07T15:30:00Z',
        closedAt: '2026-10-07T15:30:00Z',
        type: { id: 6, name: 'TASK', colorToken: 'BLUE', icon: 'Circle' },
        labels: [{ id: 3, name: 'frontend', color: 'RED' }],
        components: [{ id: 21, name: 'Compute', archived: false }],
        fixVersions: [{ id: 31, name: 'v1.0', status: 'UNRELEASED' }],
        affectsVersions: [{ id: 32, name: 'v0.9', status: 'RELEASED' }],
        milestoneName: 'v1.0',
        parent: { number: 1, title: '에픽', type: { name: 'EPIC' }, status: 'IN_PROGRESS' },
        childCount: 3,
        childDoneCount: 1,
        blocked: false,
      },
    ] });
    const {
      items: [item],
    } = JSON.parse(resultText(await tool(c, 'list_issues').handler({ projectKey: 'WP', closedFrom: '2026-10-08' })));
    expect(item).toEqual({
      issueKey: 'WP-4',
      title: '하위 작업',
      status: 'DONE',
      priority: 'MID',
      type: 'TASK',
      dueDate: '2026-10-10',
      startDate: '2026-10-01',
      createdAt: '2026-10-01T08:30:00+09:00',
      updatedAt: '2026-10-08T00:30:00+09:00',
      closedAt: '2026-10-08T00:30:00+09:00',
      labels: ['frontend'],
      components: ['Compute'],
      fixVersions: ['v1.0'],
      affectsVersions: ['v0.9'],
      milestone: 'v1.0',
      parent: { issueKey: 'WP-1', title: '에픽', status: 'IN_PROGRESS' },
      children: { total: 3, done: 1 },
      blocked: false,
    });
    expect(c.getProjectMilestones).not.toHaveBeenCalled();
    // 종료일 필터는 그대로 서버 쿼리로 간다.
    expect(issueQuery(c)).toMatchObject({ closedFrom: '2026-10-08' });
  });

  it('정렬(sort·direction)과 수정일·시작일 범위는 그대로 서버 쿼리로 간다 (WP-1238)', async () => {
    const c = mockClient();
    vi.mocked(c.listIssues).mockResolvedValue({ items: [] });
    await tool(c, 'list_issues').handler({
      projectKey: 'WP',
      sort: 'dueDate,priority',
      direction: 'asc,desc',
      updatedFrom: '2026-10-29',
      updatedTo: '2026-10-30',
      startFrom: '2026-10-01',
      startTo: '2026-10-31',
    });
    expect(issueQuery(c)).toMatchObject({
      sort: 'dueDate,priority',
      direction: 'asc,desc',
      updatedFrom: '2026-10-29',
      updatedTo: '2026-10-30',
      startFrom: '2026-10-01',
      startTo: '2026-10-31',
    });
  });
});

describe('list_issues 페이지 (WP-352)', () => {
  const row = (number: number) => ({ projectKey: 'WP', number, title: `이슈 ${number}`, status: 'TODO', priority: 'MID', assignees: [] });

  it('다음 페이지가 없으면 { items } 만 — hasMore·nextCursor 키는 생략한다(null 도 싣지 않는다)', async () => {
    const c = mockClient();
    vi.mocked(c.listIssues).mockResolvedValue({ items: [row(1)], nextCursor: null, hasMore: false });
    const out = JSON.parse(resultText(await tool(c, 'list_issues').handler({})));
    expect(Object.keys(out)).toEqual(['items']);
    expect(out.items).toHaveLength(1);
  });

  it('size 를 안 줘도 기본 30건에서 잘리면 hasMore:true·nextCursor 로 알린다', async () => {
    const c = mockClient();
    vi.mocked(c.listIssues).mockResolvedValue({ items: [row(1), row(2)], nextCursor: 'abc==', hasMore: true });
    const out = JSON.parse(resultText(await tool(c, 'list_issues').handler({ projectKey: 'WP' })));
    expect(issueQuery(c)).toMatchObject({ size: 30 });
    expect(out).toMatchObject({ hasMore: true, nextCursor: 'abc==' });
    expect(out.items.map((i: { issueKey: string }) => i.issueKey)).toEqual(['WP-1', 'WP-2']);
  });

  it('cursor 입력은 서버 쿼리의 cursor 로 그대로 전달한다', async () => {
    const c = mockClient();
    await tool(c, 'list_issues').handler({ projectKey: 'WP', cursor: 'abc==', size: 100 });
    expect(issueQuery(c)).toMatchObject({ projectKey: 'WP', cursor: 'abc==', size: 100 });
  });

  it('cursor 를 안 주면 쿼리에 cursor 키가 없다', async () => {
    const c = mockClient();
    await tool(c, 'list_issues').handler({});
    expect(issueQuery(c)).not.toHaveProperty('cursor');
  });

  it('설명이 이어 조회하거나 잘렸다고 알리라고 안내한다(전부로 오해 금지)', () => {
    const d = tool(mockClient(), 'list_issues').description;
    expect(d).toContain('nextCursor');
    expect(d).toContain('pass nextCursor as cursor');
    expect(d).toContain('say the list is partial');
  });
});

describe('toIssueListItem', () => {
  it('issueKey 가 있으면 그대로 쓰고, 누락 필드는 기본값으로 채운다', () => {
    expect(toIssueListItem({ issueKey: 'AB-1', assignees: [{ username: 'bob' }] })).toEqual({
      issueKey: 'AB-1',
      title: '',
      status: '',
      priority: '',
      type: null,
      assignees: [{ username: 'bob', name: 'bob', kind: 'HUMAN' }],
      dueDate: null,
      startDate: null,
      createdAt: null,
      updatedAt: null,
      closedAt: null,
      labels: [],
      components: [],
      fixVersions: [],
      affectsVersions: [],
      milestone: null,
      parent: null,
      children: null,
      blocked: false,
    });
  });

  it('assignees 가 배열이 아니면 빈 배열', () => {
    expect(toIssueListItem({ projectKey: 'WP', number: 1, assignees: null }).assignees).toEqual([]);
  });
});

describe('update_project (#854, #858)', () => {
  // 서버 PATCH 가 부분 수정이라(#858) 현재 값을 읽어 병합하지 않고 준 필드만 보낸다.
  it('이름만 주면 이름만 보내고 현재 값을 조회하지 않는다', async () => {
    const c = mockClient();
    await tool(c, 'update_project').handler({ projectKey: 'WP', name: '새 이름' });
    expect(c.updateProject).toHaveBeenCalledWith('WP', { name: '새 이름', description: undefined });
    expect(c.getProject).not.toHaveBeenCalled();
  });

  it('설명을 주면 설명만, description null 은 clearDescription 으로 보낸다', async () => {
    const c = mockClient();
    await tool(c, 'update_project').handler({ projectKey: 'WP', description: '새 설명' });
    await tool(c, 'update_project').handler({ projectKey: 'WP', description: null });
    expect(vi.mocked(c.updateProject).mock.calls).toEqual([
      ['WP', { name: undefined, description: '새 설명' }],
      ['WP', { name: undefined, clearDescription: true }],
    ]);
  });

  it('바꿀 필드가 없으면 거절한다', async () => {
    const c = mockClient();
    await expect(tool(c, 'update_project').handler({ projectKey: 'WP' })).rejects.toThrow();
    expect(c.updateProject).not.toHaveBeenCalled();
  });
});

describe('create_project (WP-349)', () => {
  it('projectKey 를 서버 필드 key 로 옮겨 POST /projects 하고 응답을 그대로 돌려준다', async () => {
    const c = mockClient();
    const out = await tool(c, 'create_project').handler({ projectKey: 'NEW', name: '새 프로젝트', type: 'OPEN' });
    expect(c.createProject).toHaveBeenCalledWith({ key: 'NEW', name: '새 프로젝트', type: 'OPEN' });
    expect(JSON.parse(resultText(out))).toEqual({ projectKey: 'NEW', name: '새 프로젝트' });
  });

  it('서버 key 형식(대문자 시작 대문자·숫자 2~10자)이 아니면 부르지 않는다', async () => {
    const c = mockClient();
    for (const projectKey of ['wp', 'W', '1WP', 'ABCDEFGHIJK']) {
      await expect(tool(c, 'create_project').handler({ projectKey, name: 'n' }), projectKey).rejects.toThrow();
    }
    expect(c.createProject).not.toHaveBeenCalled();
  });

  // WP-2975: 원본 프로젝트 설정 복사 — 인자 이름은 MCP(sourceProjectKey)와 서버 본문(sourceKey)이 다르다.
  it('sourceProjectKey·copyItems 를 서버 본문 sourceKey·copyItems 로 옮긴다', async () => {
    const c = mockClient();
    await tool(c, 'create_project').handler({ projectKey: 'IOS', name: 'iOS', sourceProjectKey: 'DEMO', copyItems: ['STATUSES', 'LABELS'] });
    expect(c.createProject).toHaveBeenCalledWith({ key: 'IOS', name: 'iOS', sourceKey: 'DEMO', copyItems: ['STATUSES', 'LABELS'] });
  });

  it('원본 인자가 없으면 본문에 sourceKey·copyItems 키 자체가 없다(지금과 같은 본문)', async () => {
    const c = mockClient();
    await tool(c, 'create_project').handler({ projectKey: 'NEW', name: 'n' });
    const body = vi.mocked(c.createProject).mock.calls[0][0];
    expect(Object.keys(body).sort()).toEqual(['key', 'name']);
  });

  it('sourceProjectKey 만 주면 copyItems 는 보내지 않는다(서버가 모두 복사)', async () => {
    const c = mockClient();
    await tool(c, 'create_project').handler({ projectKey: 'IOS', name: 'iOS', sourceProjectKey: 'DEMO' });
    const body = vi.mocked(c.createProject).mock.calls[0][0];
    expect(body).toEqual({ key: 'IOS', name: 'iOS', sourceKey: 'DEMO' });
    expect('copyItems' in body).toBe(false);
  });

  it('알 수 없는 copyItems 값·빈 배열·잘못된 원본 키는 부르지 않는다', async () => {
    const c = mockClient();
    const base = { projectKey: 'IOS', name: 'iOS' };
    await expect(tool(c, 'create_project').handler({ ...base, sourceProjectKey: 'DEMO', copyItems: ['NOPE'] })).rejects.toThrow();
    await expect(tool(c, 'create_project').handler({ ...base, sourceProjectKey: 'DEMO', copyItems: [] })).rejects.toThrow();
    await expect(tool(c, 'create_project').handler({ ...base, sourceProjectKey: 'demo' })).rejects.toThrow();
    expect(c.createProject).not.toHaveBeenCalled();
  });
});

describe('add_project_member (WP-349)', () => {
  it('username 을 user id 로 해석해 추가하고, 결과에는 숫자 userId 없이 username·name·role 만 싣는다', async () => {
    const c = mockClient();
    const out = await tool(c, 'add_project_member').handler({ projectKey: 'WP', username: 'minsu' });
    expect(c.addProjectMember).toHaveBeenCalledWith('WP', { userId: 5, role: 'MEMBER' });
    expect(JSON.parse(resultText(out))).toEqual({ projectKey: 'WP', member: { username: 'minsu', name: '김민수', role: 'MEMBER' } });
  });

  it('없는 username·비활성 계정은 서버를 부르지 않고 교정 가능한 사유로 거절한다', async () => {
    const c = mockClient();
    await expect(tool(c, 'add_project_member').handler({ projectKey: 'WP', username: 'ghost' })).rejects.toThrow(
      "username='ghost' 인 구성원을 찾을 수 없습니다",
    );
    await expect(tool(c, 'add_project_member').handler({ projectKey: 'WP', username: 'retired' })).rejects.toThrow(
      '퇴사자(retired) 은 비활성 계정입니다',
    );
    expect(c.addProjectMember).not.toHaveBeenCalled();
  });

  it('role 을 주면 그대로 보낸다 — VIEWER(보기 전용)는 직접 실행도 된다(WP-3065)', async () => {
    const c = mockClient();
    expect(Object.keys((tool(c, 'add_project_member').inputSchema as unknown as { shape: object }).shape)).toEqual(['projectKey', 'username', 'role']);
    await tool(c, 'add_project_member').handler({ projectKey: 'WP', username: 'minsu', role: 'VIEWER' });
    expect(c.addProjectMember).toHaveBeenCalledWith('WP', { userId: 5, role: 'VIEWER' });
    await tool(c, 'add_project_member').handler({ projectKey: 'WP', username: 'minsu', role: 'MEMBER' });
    expect(c.addProjectMember).toHaveBeenLastCalledWith('WP', { userId: 5, role: 'MEMBER' });
  });

  it('OWNER 부여(권한 변경)는 확인 카드만 한다 — role OWNER 는 스키마가 거절하고 서버도 부르지 않는다', async () => {
    const c = mockClient();
    await expect(tool(c, 'add_project_member').handler({ projectKey: 'WP', username: 'minsu', role: 'OWNER' })).rejects.toThrow();
    expect(c.addProjectMember).not.toHaveBeenCalled();
  });
});

describe('create_project_meta·update_project_meta (WP-356)', () => {
  it('kind 별 경로로 생성하고, 출력은 숫자 id·projectId·시각 없이 kind 와 함께 준다(색 토큰은 color)', async () => {
    const c = mockClient();
    vi.mocked(c.createProjectMeta).mockResolvedValue({
      id: 3, projectId: 2, name: 'bug', colorToken: 'RED', createdAt: '2026-10-13T00:00:00Z', updatedAt: '2026-10-13T00:00:00Z',
    });
    const out = JSON.parse(resultText(await tool(c, 'create_project_meta').handler({ projectKey: 'WP', kind: 'label', name: 'bug', color: 'red' })));
    expect(c.createProjectMeta).toHaveBeenCalledWith('WP', 'label', { name: 'bug', colorToken: 'RED' });
    expect(out).toEqual({ kind: 'label', name: 'bug', color: 'RED' });
  });

  it('라벨 색을 안 주면 GRAY, 없는 색은 허용 목록을 담아 서버를 부르지 않고 거부한다', async () => {
    const c = mockClient();
    await tool(c, 'create_project_meta').handler({ projectKey: 'WP', kind: 'label', name: 'a' });
    expect(c.createProjectMeta).toHaveBeenCalledWith('WP', 'label', { name: 'a', colorToken: 'GRAY' });
    // 빈 문자열은 생략과 같다(수정의 "" 비우기와 달리 색은 필수라 비울 수 없다).
    await tool(c, 'create_project_meta').handler({ projectKey: 'WP', kind: 'label', name: 'a2', color: '' });
    expect(c.createProjectMeta).toHaveBeenLastCalledWith('WP', 'label', { name: 'a2', colorToken: 'GRAY' });
    await expect(tool(c, 'create_project_meta').handler({ projectKey: 'WP', kind: 'label', name: 'b', color: 'MAGENTA' })).rejects.toThrow(
      '사용 가능: GRAY',
    );
    expect(c.createProjectMeta).toHaveBeenCalledTimes(2);
  });

  it('마일스톤은 dueDate 가 필요하고, kind 에 없는 필드는 쓰기 전에 거부한다', async () => {
    const c = mockClient();
    await expect(tool(c, 'create_project_meta').handler({ projectKey: 'WP', kind: 'milestone', name: 'M1' })).rejects.toThrow('dueDate');
    await expect(
      tool(c, 'create_project_meta').handler({ projectKey: 'WP', kind: 'label', name: 'x', dueDate: '2026-12-01' }),
    ).rejects.toThrow('dueDate');
    await expect(tool(c, 'create_project_meta').handler({ projectKey: 'WP', kind: 'cycle', name: 'C', color: 'RED' })).rejects.toThrow('color');
    expect(c.createProjectMeta).not.toHaveBeenCalled();
    // WP-1316: 사이클은 시작일·종료일이 모두 필요하다.
    await expect(tool(c, 'create_project_meta').handler({ projectKey: 'WP', kind: 'cycle', name: 'C', startDate: '2026-10-01' })).rejects.toThrow('startDate·endDate');
    await expect(tool(c, 'create_project_meta').handler({ projectKey: 'WP', kind: 'cycle', name: 'C', endDate: '2026-10-14', startDate: '' })).rejects.toThrow('startDate·endDate');
    expect(c.createProjectMeta).not.toHaveBeenCalled();
    await tool(c, 'create_project_meta').handler({ projectKey: 'WP', kind: 'cycle', name: 'C', startDate: '2026-10-01', endDate: '2026-10-14', goal: '' });
    // 빈 문자열은 생략과 같다.
    expect(c.createProjectMeta).toHaveBeenCalledWith('WP', 'cycle', { name: 'C', startDate: '2026-10-01', endDate: '2026-10-14', goal: undefined });
  });

  it('WP-1316: 사이클 기간은 수정으로 비울 수 없고, 날짜 없는 예전 사이클은 두 날짜를 함께 줘야 바뀐다', async () => {
    const c = mockClient();
    vi.mocked(c.getProjectCycles).mockResolvedValue([
      { id: 5, name: 'Sprint 3', status: 'ACTIVE', goal: null, startDate: '2026-10-01', endDate: '2026-10-14' },
      { id: 6, name: '예전', status: 'PLANNED', goal: null, startDate: null, endDate: null },
    ]);
    await expect(tool(c, 'update_project_meta').handler({ projectKey: 'WP', kind: 'cycle', name: 'Sprint 3', endDate: '' })).rejects.toThrow('비울 수 없습니다');
    await expect(tool(c, 'update_project_meta').handler({ projectKey: 'WP', kind: 'cycle', name: '예전', status: 'ACTIVE' })).rejects.toThrow('두 날짜');
    expect(c.updateProjectMeta).not.toHaveBeenCalled();
    await tool(c, 'update_project_meta').handler({ projectKey: 'WP', kind: 'cycle', name: '예전', startDate: '2026-11-01', endDate: '2026-11-14' });
    expect(c.updateProjectMeta).toHaveBeenCalledWith('WP', 'cycle', 6, {
      name: '예전', goal: null, startDate: '2026-11-01', endDate: '2026-11-14', status: 'PLANNED',
    });
  });

  it('수정은 지금 이름으로 찾아 준 필드만 바꾼 전체 본문을 보낸다(서버는 덮어쓰기) — "" 는 비우기', async () => {
    const c = mockClient();
    vi.mocked(c.getProjectCycles).mockResolvedValue([
      { id: 5, name: 'Sprint 3', status: 'ACTIVE', goal: '출시', startDate: '2026-10-01', endDate: '2026-10-14' },
    ]);
    await tool(c, 'update_project_meta').handler({ projectKey: 'WP', kind: 'cycle', name: 'Sprint 3', newName: 'Sprint 3a', endDate: '2026-10-21', goal: '' });
    expect(c.updateProjectMeta).toHaveBeenCalledWith('WP', 'cycle', 5, {
      name: 'Sprint 3a', goal: null, startDate: '2026-10-01', endDate: '2026-10-21', status: 'ACTIVE',
    });
  });

  it('update_project_meta 는 사이클 가용량을 싣지 않는다 (WP-2308 리뷰 후속) — 서버가 빠진 가용량을 유지해 읽어 둔 옛 값으로 덮지 않는다', async () => {
    const c = mockClient();
    vi.mocked(c.getProjectCycles).mockResolvedValue([
      { id: 3, name: 'S1', goal: null, startDate: '2026-12-01', endDate: '2026-12-14', status: 'PLANNED', capacityMinutes: 2400 },
    ]);
    await tool(c, 'update_project_meta').handler({ projectKey: 'WP', kind: 'cycle', name: 'S1', goal: '새 목표' });
    const body = vi.mocked(c.updateProjectMeta).mock.calls[0][3] as Record<string, unknown>;
    expect(body).not.toHaveProperty('capacityMinutes');
    expect(body.goal).toBe('새 목표');
  });

  it('마일스톤 이름만 바꿔도 기한·설명이 유지되고, 라벨 색만 바꿔도 이름이 유지된다', async () => {
    const c = mockClient();
    vi.mocked(c.getProjectMilestones).mockResolvedValue([{ id: 4, name: 'v1', dueDate: '2026-12-01', description: '첫 출시' }]);
    vi.mocked(c.getProjectLabels).mockResolvedValue([{ id: 3, name: 'bug', colorToken: 'RED' }]);
    await tool(c, 'update_project_meta').handler({ projectKey: 'WP', kind: 'milestone', name: 'v1', newName: 'v1.0' });
    expect(c.updateProjectMeta).toHaveBeenCalledWith('WP', 'milestone', 4, { name: 'v1.0', dueDate: '2026-12-01', description: '첫 출시' });
    await tool(c, 'update_project_meta').handler({ projectKey: 'WP', kind: 'label', name: 'bug', color: 'blue' });
    expect(c.updateProjectMeta).toHaveBeenLastCalledWith('WP', 'label', 3, { name: 'bug', colorToken: 'BLUE' });
  });

  it('모델이 쓰지 않는 필드를 null 로 채워도 생략으로 받는다(kind 밖 필드로 세지 않는다)', async () => {
    const c = mockClient();
    await tool(c, 'create_project_meta').handler({
      projectKey: 'WP', kind: 'milestone', name: 'M1', dueDate: '2026-12-01', color: null, goal: null, startDate: null, endDate: null, status: null,
    });
    expect(c.createProjectMeta).toHaveBeenCalledWith('WP', 'milestone', expect.objectContaining({ name: 'M1', dueDate: '2026-12-01' }));
  });

  it('마일스톤 dueDate 는 "" 로 비울 수 없다(서버 필수) — 서버를 부르지 않고 거부한다', async () => {
    const c = mockClient();
    vi.mocked(c.getProjectMilestones).mockResolvedValue([{ id: 4, name: 'v1', dueDate: '2026-12-01' }]);
    await expect(tool(c, 'update_project_meta').handler({ projectKey: 'WP', kind: 'milestone', name: 'v1', dueDate: '' })).rejects.toThrow(
      'dueDate',
    );
    expect(c.updateProjectMeta).not.toHaveBeenCalled();
  });

  it('없는 이름은 사용 가능 목록을 담아 서버를 부르지 않고 거부한다', async () => {
    const c = mockClient();
    vi.mocked(c.getProjectLabels).mockResolvedValue([{ id: 3, name: 'bug' }]);
    await expect(tool(c, 'update_project_meta').handler({ projectKey: 'WP', kind: 'label', name: 'feature', color: 'RED' })).rejects.toThrow(
      '사용 가능: bug',
    );
    expect(c.updateProjectMeta).not.toHaveBeenCalled();
  });
  // WP-1005: kind: version — 릴리스 스킬이 버전을 만들고 출시 처리한다(REST 토큰 연동 대신).
  describe('kind: version (WP-1005)', () => {
    const rows = (status: string) => [{ id: 7, name: 'v1.0.0', status, releaseDate: null }] as never;

    it('만들기 — versions 경로로 name·description·releaseDate 를 보낸다', async () => {
      const c = mockClient();
      vi.mocked(c.createProjectMeta).mockResolvedValue({ id: 7, projectId: 2, name: 'v1.0.0', status: 'UNRELEASED', releaseDate: '2026-11-01' });
      const out = JSON.parse(
        resultText(await tool(c, 'create_project_meta').handler({ projectKey: 'WP', kind: 'version', name: 'v1.0.0', releaseDate: '2026-11-01', description: '' })),
      );
      expect(c.createProjectMeta).toHaveBeenCalledWith('WP', 'version', { name: 'v1.0.0', releaseDate: '2026-11-01', description: undefined });
      expect(out).toMatchObject({ kind: 'version', name: 'v1.0.0', status: 'UNRELEASED' });
      expect(out.id).toBeUndefined();
    });

    it('만들 때는 status·archived 를 받지 않는다', async () => {
      const c = mockClient();
      await expect(tool(c, 'create_project_meta').handler({ projectKey: 'WP', kind: 'version', name: 'v1', status: 'RELEASED' })).rejects.toThrow('status');
      expect(c.createProjectMeta).not.toHaveBeenCalled();
    });

    it('이름 변경 — PATCH 만 부르고 출시는 부르지 않는다', async () => {
      const c = mockClient();
      vi.mocked(c.getProjectVersions).mockResolvedValue(rows('UNRELEASED'));
      await tool(c, 'update_project_meta').handler({ projectKey: 'WP', kind: 'version', name: 'v1.0.0', newName: 'v1.0.1', description: '' });
      expect(c.updateProjectMeta).toHaveBeenCalledWith('WP', 'version', 7, { name: 'v1.0.1', clearDescription: true });
      expect(c.releaseProjectVersion).not.toHaveBeenCalled();
    });

    it('RELEASED — 미출시 버전이면 출시 호출, 날짜를 함께 주면 PATCH 후 출시(PATCH 가 먼저)', async () => {
      const c = mockClient();
      vi.mocked(c.getProjectVersions).mockResolvedValue(rows('UNRELEASED'));
      await tool(c, 'update_project_meta').handler({ projectKey: 'WP', kind: 'version', name: 'v1.0.0', status: 'RELEASED', releaseDate: '2026-11-01' });
      expect(c.updateProjectMeta).toHaveBeenCalledWith('WP', 'version', 7, { releaseDate: '2026-11-01' });
      expect(c.releaseProjectVersion).toHaveBeenCalledWith('WP', 7);
      expect(vi.mocked(c.updateProjectMeta).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(c.releaseProjectVersion).mock.invocationCallOrder[0]);
    });

    it('RELEASED — 이미 출시됐으면 아무것도 부르지 않는다(반복 호출 안전)', async () => {
      const c = mockClient();
      vi.mocked(c.getProjectVersions).mockResolvedValue(rows('RELEASED'));
      await tool(c, 'update_project_meta').handler({ projectKey: 'WP', kind: 'version', name: 'v1.0.0', status: 'RELEASED' });
      expect(c.releaseProjectVersion).not.toHaveBeenCalled();
      expect(c.updateProjectMeta).not.toHaveBeenCalled();
    });

    it('UNRELEASED — 출시된 버전의 출시를 취소한다', async () => {
      const c = mockClient();
      vi.mocked(c.getProjectVersions).mockResolvedValue(rows('RELEASED'));
      await tool(c, 'update_project_meta').handler({ projectKey: 'WP', kind: 'version', name: 'v1.0.0', status: 'UNRELEASED' });
      expect(c.unreleaseProjectVersion).toHaveBeenCalledWith('WP', 7);
    });

    it('보관 — archived 를 PATCH 로 보낸다', async () => {
      const c = mockClient();
      vi.mocked(c.getProjectVersions).mockResolvedValue(rows('RELEASED'));
      await tool(c, 'update_project_meta').handler({ projectKey: 'WP', kind: 'version', name: 'v1.0.0', archived: true });
      expect(c.updateProjectMeta).toHaveBeenCalledWith('WP', 'version', 7, { archived: true });
    });

    it('권한 없음(403) 메시지는 그대로 올린다', async () => {
      const c = mockClient();
      vi.mocked(c.getProjectVersions).mockResolvedValue(rows('UNRELEASED'));
      vi.mocked(c.releaseProjectVersion).mockRejectedValue(new Error('API 오류 403: 권한이 부족합니다: OWNER 필요'));
      await expect(
        tool(c, 'update_project_meta').handler({ projectKey: 'WP', kind: 'version', name: 'v1.0.0', status: 'RELEASED' }),
      ).rejects.toThrow('OWNER 필요');
    });

    it('없는 버전·다른 kind 의 status 는 쓰기 전에 거절한다', async () => {
      const c = mockClient();
      await expect(tool(c, 'update_project_meta').handler({ projectKey: 'WP', kind: 'version', name: 'nope', status: 'RELEASED' })).rejects.toThrow('nope');
      await expect(tool(c, 'update_project_meta').handler({ projectKey: 'WP', kind: 'version', name: 'v', status: 'ACTIVE' })).rejects.toThrow('RELEASED | UNRELEASED');
      await expect(tool(c, 'update_project_meta').handler({ projectKey: 'WP', kind: 'cycle', name: 'c', status: 'RELEASED' })).rejects.toThrow('PLANNED | ACTIVE | COMPLETED');
      expect(c.updateProjectMeta).not.toHaveBeenCalled();
    });
  });
});

/** WP-1494: list_issues fields — 항목을 고른 키로만 줄인다(issueKey 는 늘 남는다). 옵션이 없으면 응답이 이전과 같다. */
describe('list_issues fields (WP-1494)', () => {
  const rows = [
    {
      projectKey: 'WP', number: 1, title: '첫째', status: 'TODO', statusName: '할 일', priority: 'HIGH', type: { id: 1, name: 'BUG' },
      assignees: [{ id: 1, username: 'alice', name: '앨리스', kind: 'HUMAN' }], dueDate: '2026-11-30', createdAt: '2026-11-01T00:00:00Z',
      updatedAt: '2026-11-02T00:00:00Z', labels: [{ id: 1, name: 'bug' }], milestoneName: 'v1', blocked: true, childCount: 3, childDoneCount: 1,
      cycles: [{ id: 9, name: 'S1', status: 'ACTIVE' }],
    },
    { projectKey: 'WP', number: 2, title: '둘째', status: 'DONE', priority: 'LOW', closedAt: '2026-11-03T00:00:00Z' },
  ];
  const setup = () => {
    const c = mockClient();
    vi.mocked(c.listIssues).mockResolvedValue({ items: structuredClone(rows), hasMore: true, nextCursor: 'abc' } as never);
    return { c, run: async (args: Record<string, unknown>) => resultText(await tool(c, 'list_issues').handler({ assignee: 'any', ...args })) };
  };

  it('옵션이 없으면 응답 문자열이 변경 전과 같다', async () => {
    expect(await setup().run({})).toMatchSnapshot();
  });

  it('fields 는 항목을 그 키로만 줄이고 issueKey 는 늘 남긴다 — 페이지 필드는 그대로', async () => {
    const out = JSON.parse(await setup().run({ fields: 'title, status,dueDate' }));
    expect(out.items).toStrictEqual([
      { issueKey: 'WP-1', title: '첫째', status: 'TODO', dueDate: '2026-11-30' },
      // 값이 없는 키는 기본처럼 뺀다.
      { issueKey: 'WP-2', title: '둘째', status: 'DONE' },
    ]);
    expect(out.hasMore).toBe(true);
    expect(out.nextCursor).toBe('abc');
  });

  it('모르는 필드 이름은 조회 전에 거절하고 쓸 수 있는 이름을 알린다', async () => {
    const { c, run } = setup();
    await expect(run({ fields: 'title,body' })).rejects.toThrow(/body.*issueKey.*title/s);
    expect(c.listIssues).not.toHaveBeenCalled();
  });

  it('도구 설명이 fields 와 고를 수 있는 키 이름 전부를 알린다', () => {
    const d = tool(mockClient(), 'list_issues').description;
    expect(d).toContain('fields: CSV');
    expect(d).toContain(ISSUE_LIST_FIELDS.join(','));
  });
});

describe('get_cycle_review (WP-2503)', () => {
  const item = (over: Record<string, unknown> = {}) => ({
    key: 'CLA-1', number: 1, title: '로그인', type: { id: 2, name: 'Task' }, status: 'DONE', statusId: 9, statusName: '완료', statusColor: '#0f0',
    closedAt: '2026-10-10T01:00:00Z', assignees: [{ id: 5, username: 'minsu', name: '김민수', kind: 'HUMAN' }], parent: null, outcome: null, targetCycle: null, ...over,
  });
  const review = () => ({
    cycle: { id: 7, projectId: 3, name: '스프린트 13', goal: null, startDate: '2026-10-01', endDate: '2026-10-14', status: 'COMPLETED', completedAt: '2026-10-15T00:00:00Z' },
    ended: true,
    cutoff: '2026-10-15T00:00:00Z',
    summary: { total: 3, completed: 1, rest: 2, notCarried: 1, carriedTo: [{ cycle: { id: 8, name: '스프린트 14', status: 'ACTIVE' }, count: 1 }] },
    completed: [item({ parent: { number: 9, title: '에픽', type: 'EPIC', status: 'OPEN', statusId: 1, statusName: '진행', statusColor: '#000', projectKey: 'CLA', hidden: false, epic: true } })],
    rest: [
      item({ key: 'CLA-2', number: 2, status: 'OPEN', closedAt: null, outcome: 'CARRIED', targetCycle: { id: 8, name: '스프린트 14', status: 'ACTIVE' }, parent: { number: 3, projectKey: 'OTH', hidden: true } }),
      item({ key: 'CLA-3', number: 3, status: 'OPEN', closedAt: null, outcome: 'NOT_CARRIED' }),
    ],
  });
  const mk = () => {
    const c = mockClient();
    vi.mocked(c.getProjectCycles).mockResolvedValue([{ id: 7, name: '스프린트 13' }]);
    vi.mocked(c.getCycleReview).mockResolvedValue(review() as never);
    return c;
  };

  it('이름으로 사이클을 찾아 getCycleReview(key, id) 를 부르고 요약 수를 그대로 싣는다', async () => {
    const c = mk();
    const out = JSON.parse(resultText(await tool(c, 'get_cycle_review').handler({ projectKey: 'CLA', cycle: '스프린트 13' })));
    expect(c.getCycleReview).toHaveBeenCalledWith('CLA', 7);
    expect(out.summary).toEqual({ total: 3, completed: 1, rest: 2, notCarried: 1, carriedTo: [{ cycle: '스프린트 14', count: 1 }] });
    expect(out.cycle).toEqual({ name: '스프린트 13', status: 'COMPLETED', startDate: '2026-10-01', endDate: '2026-10-14', completedAt: expect.any(String) });
    expect(out.rest[0]).toMatchObject({ key: 'CLA-2', outcome: 'CARRIED', targetCycle: '스프린트 14', assignees: ['김민수'] });
    expect(out.completed[0].parent).toEqual({ key: 'CLA-9', title: '에픽' });
  });

  it('숫자 id 키는 출력에 없고, 숨긴 부모는 {hidden:true} 다', async () => {
    const c = mk();
    const text = resultText(await tool(c, 'get_cycle_review').handler({ projectKey: 'CLA', cycle: '스프린트 13' }));
    expect(text).not.toMatch(/"(id|statusId|projectId)"/);
    expect(JSON.parse(text).rest[0].parent).toEqual({ hidden: true });
  });

  it('사이클 이름은 대소문자를 무시하고, 없는 이름은 사용 가능한 이름과 함께 오류', async () => {
    const c = mk();
    await tool(c, 'get_cycle_review').handler({ projectKey: 'CLA', cycle: '스프린트 13' });
    vi.mocked(c.getProjectCycles).mockResolvedValue([{ id: 7, name: 'Sprint 13' }]);
    await tool(c, 'get_cycle_review').handler({ projectKey: 'CLA', cycle: 'sprint 13' });
    expect(c.getCycleReview).toHaveBeenLastCalledWith('CLA', 7);
    await expect(tool(c, 'get_cycle_review').handler({ projectKey: 'CLA', cycle: '없음' })).rejects.toThrow("사이클 '없음'");
  });
});
