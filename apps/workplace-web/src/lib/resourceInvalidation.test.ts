import type { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { notificationKeys } from '../hooks/queries/notificationKeys';
import resourceContract from './resource-contract.json';
import {
  createInvalidationBatcher,
  type InvalidationTarget,
  invalidationTargets,
  isProtectedKey,
  type ResourceChangedPayload,
  ruleResourceNames,
} from './resourceInvalidation';

describe('issue 변경 → 키 링크 상태 캐시(WP-2102)', () => {
  it('상태가 바뀌면 끝난 이슈 키 링크가 새로 받도록 [issue-key-status] 프로젝트 키를 무효화한다', () => {
    const keys = invalidationTargets({ resource: 'issue', op: 'updated', projectKey: 'EX', issueNumber: 21 }).map((t) => t.queryKey);
    expect(keys).toContainEqual(['issue-key-status', 'EX']);
    // 다른 프로젝트 캐시([issue-key-status, WP, 1])는 EX 접두사에 걸리지 않는다.
    expect(keys).not.toContainEqual(['issue-key-status']);
    expect(keys).not.toContainEqual(['issue-key-status', 'WP']);
  });
});

describe('issue 변경 → 사이클 상세 결과(WP-2504)', () => {
  it('이슈가 바뀌면 사이클 결과([cycleReview, pk])만 무효화하고 사이클 목록([cycles, pk])은 건드리지 않는다', () => {
    const keys = invalidationTargets({ resource: 'issue', op: 'updated', projectKey: 'EX', issueNumber: 21 }).map((t) => t.queryKey);
    expect(keys).toContainEqual(['cycleReview', 'EX']);
    expect(keys).not.toContainEqual(['cycles', 'EX']);
  });
});

describe('invalidationTargets', () => {
  it('workflow-run → 정의·이슈 id 가 있으면 그 실행 상세·목록·건수·노드 방문·내 차례·이슈 카드·AI 작업을 무효화한다(WP-2289)', () => {
    const keys = invalidationTargets({ resource: 'workflow-run', op: 'updated', ids: [7], workflowId: 3, issueId: 11, projectKey: 'WP' }).map((t) => t.queryKey);
    expect(keys).toEqual([
      ['workflow-runs', 'list', 3],
      ['workflow-runs', 'counts', 3],
      ['workflow-runs', 'node-visits', 3],
      ['workflow-runs', 'detail', 7],
      ['me', 'workflow-turns'],
      ['issue-workflow', 11],
      ['ai-tasks'],
    ]);
  });

  it('workflow-run → workflowId·issueId 가 없으면 접두사로 넓게 무효화한다', () => {
    const keys = invalidationTargets({ resource: 'workflow-run', op: 'updated', ids: [7] }).map((t) => t.queryKey);
    expect(keys).toEqual([['workflow-runs'], ['workflow-runs', 'detail', 7], ['me', 'workflow-turns'], ['issue-workflow'], ['ai-tasks']]);
  });

  it('approval → 함·위젯·건수·그 문서·알림을 무효화한다', () => {
    const keys = invalidationTargets({ resource: 'approval', op: 'updated', ids: [7] }).map((t) => t.queryKey);
    expect(keys).toEqual([['approval', 'box'], ['approval', 'top'], ['approval', 'count'], ['approval', 'detail', 7], notificationKeys.all]);
  });

  it('board-post → 그 게시판 글 목록·최근·북마크·필독을 무효화한다(boardId 가 없으면 게시판별 글 목록만 뺀다)', () => {
    const base: ResourceChangedPayload = { resource: 'board-post', op: 'updated', ids: [7] };
    const rest = [['boards', 'recent'], ['boards', 'bookmarks'], ['boards', 'must-read']];
    expect(invalidationTargets({ ...base, boardId: 3 }).map((t) => t.queryKey)).toEqual([['boards', 'posts', 3], ...rest]);
    expect(invalidationTargets({ ...base }).map((t) => t.queryKey)).toEqual(rest);
    // 글 삭제는 그 글의 알림 행도 지워, 알림 목록·안 읽음 배지를 함께 다시 읽는다.
    expect(invalidationTargets({ ...base, op: 'deleted' }).map((t) => t.queryKey)).toEqual([...rest, notificationKeys.all]);
  });

  it('board-post 필독 확인 신호만 그 글 상세와 읽음 현황까지 다시 읽는다', () => {
    const base: ResourceChangedPayload = { resource: 'board-post', op: 'updated', ids: [7], boardId: 3 };
    expect(invalidationTargets({ ...base, change: 'confirmed' })).toEqual([
      ...invalidationTargets(base),
      { queryKey: ['boards', 'post', 7], exact: true },
      { queryKey: ['boards', 'read-status', 7] },
    ]);
  });

  it('board → 게시판·글 목록을 무효화하고, 설정·삭제는 알림을, 삭제는 AI 초안도 다시 읽는다', () => {
    const base: Omit<ResourceChangedPayload, 'op'> = { resource: 'board', ids: [3], boardId: 3 };
    const common = [['boards', 'list'], ['boards', 'posts', 3], ['boards', 'recent'], ['boards', 'bookmarks'], ['boards', 'must-read']];
    expect(invalidationTargets({ ...base, op: 'created' }).map((t) => t.queryKey)).toEqual(common);
    expect(invalidationTargets({ ...base, op: 'updated' }).map((t) => t.queryKey)).toEqual([...common, ['boards', 'detail', 3], notificationKeys.all]);
    expect(invalidationTargets({ ...base, op: 'deleted' }).map((t) => t.queryKey)).toEqual([...common, ['boards', 'drafts'], notificationKeys.all]);
  });

  it('board·board-post 는 어느 op 도 글 상세를 다시 부르지 않는다(고치는 중인 폼·지운 글 404)', () => {
    for (const resource of ['board', 'board-post']) {
      for (const op of ['created', 'updated', 'deleted'] as const) {
        const keys = invalidationTargets({ resource, op, ids: [3], boardId: 3 }).map((t) => t.queryKey);
        expect(keys.filter((k) => k[0] === 'boards' && (k.length < 2 || k[1] === 'post'))).toEqual([]);
      }
    }
  });

  it('issue → 이슈 id 가 있으면 워크플로우 캐시는 그 이슈 것만, 없으면 접두사', () => {
    const base = { resource: 'issue', op: 'updated', projectKey: 'EX', issueNumber: 21 } as const;
    const withId = invalidationTargets({ ...base, ids: [39] }).map((t) => t.queryKey);
    expect(withId).toContainEqual(['issue-workflow', 39]);
    expect(withId).not.toContainEqual(['issue-workflow']);
    expect(invalidationTargets({ ...base }).map((t) => t.queryKey)).toContainEqual(['issue-workflow']);
  });

  it('issue 변경 → 시작 미리보기 캐시도 그 이슈 것만(없으면 접두사) 무효화한다', () => {
    const base = { resource: 'issue', op: 'updated', projectKey: 'EX', issueNumber: 21 } as const;
    expect(invalidationTargets({ ...base, ids: [39] }).map((t) => t.queryKey)).toContainEqual(['issue-workflow-preview', 39]);
    expect(invalidationTargets({ ...base }).map((t) => t.queryKey)).toContainEqual(['issue-workflow-preview']);
  });

  it('issue → 해당 프로젝트 검색·상세·하위 리소스 + 내 이슈 계열', () => {
    const keys = invalidationTargets({
      resource: 'issue', op: 'updated', scopeType: 'PROJECT', scopeId: 7, ids: [39], actorId: 1,
      projectKey: 'EX', issueNumber: 21,
    }).map((t) => t.queryKey);
    expect(keys).toEqual(
      expect.arrayContaining([
        ['issues', 'search', 'EX'],
        ['issues', 'EX'],
        ['me-issues'],
        ['all-issues'], // 「모든 이슈」 목록(WP-2316) — 그 프로젝트 목록 캐시가 없어도 다시 받는다
        ['ai-tasks'],
        ['watched-issues'],
        ['my-issue-dues'],
        ['home', 'myIssues'],
        ['home', 'watched'],
        ['home', 'activity'],
        ['issue-dependencies', 'EX'],
        ['attachments', 'EX'],
        ['watchers', 'EX'],
        ['issue-drive-links', 'EX'],
        ['issueCycles', 'EX'],
        ['cycleProgress', 'EX'],
      ]),
    );
  });

  it('issue 변경 → 내 작업 개요(기간·칸별)와 홈 어제/오늘 요약을 함께 다시 받는다(WP-1484)', async () => {
    const { QueryClient: RealQueryClient } = await import('@tanstack/react-query');
    const qc = new RealQueryClient();
    const overviewKey = ['me-overview', 'MONTH', 'DAY'];
    const todayKey = ['me-overview', 'today'];
    // 홈 훅이 실제로 쓰는 키 꼴(로컬 날짜가 붙은 today)과 내 작업 목록 — 「할 일 n건」 총수와 목록이 함께 다시 받아져야 한다(WP-2930 리뷰 후속).
    const todayDatedKey = ['me-overview', 'today', '2026-12-16'];
    const myIssuesKey = ['home', 'myIssues', { assignee: 'me', size: 50 }];
    qc.setQueryData(overviewKey, 1);
    qc.setQueryData(todayKey, 1);
    qc.setQueryData(todayDatedKey, 1);
    qc.setQueryData(myIssuesKey, 1);
    const targets = invalidationTargets({ resource: 'issue', op: 'updated', projectKey: 'EX', issueNumber: 21 });
    expect(targets).toContainEqual({ queryKey: ['me-overview'] });
    // prefix 무효화라 개요 키·today 키가 모두 stale 이 된다.
    await Promise.all(targets.map((t) => qc.invalidateQueries({ queryKey: t.queryKey, exact: t.exact ?? false })));
    expect(qc.getQueryState(overviewKey)?.isInvalidated).toBe(true);
    expect(qc.getQueryState(todayKey)?.isInvalidated).toBe(true);
    expect(qc.getQueryState(todayDatedKey)?.isInvalidated).toBe(true);
    expect(qc.getQueryState(myIssuesKey)?.isInvalidated).toBe(true);
  });

  it('issue 변경 → 그 프로젝트의 개요만 다시 받는다 — 다른 프로젝트 개요는 그대로(WP-1652)', async () => {
    const { QueryClient: RealQueryClient } = await import('@tanstack/react-query');
    const qc = new RealQueryClient();
    qc.setQueryData(['projectOverview', 'P'], 1);
    qc.setQueryData(['projectOverview', 'Q'], 1);
    const targets = invalidationTargets({ resource: 'issue', op: 'created', projectKey: 'P', issueNumber: 1 });
    expect(targets).toContainEqual({ queryKey: ['projectOverview', 'P'] });
    expect(targets).not.toContainEqual({ queryKey: ['projectOverview', 'Q'] });
    await Promise.all(targets.map((t) => qc.invalidateQueries({ queryKey: t.queryKey, exact: t.exact ?? false })));
    expect(qc.getQueryState(['projectOverview', 'P'])?.isInvalidated).toBe(true);
    expect(qc.getQueryState(['projectOverview', 'Q'])?.isInvalidated).toBe(false);
  });

  it('projectKey 없는 issue 이벤트 · 모르는 resource → 빈 목록', () => {
    expect(invalidationTargets({ resource: 'issue', op: 'updated' } as never)).toEqual([]);
    expect(invalidationTargets({ resource: 'nope', op: 'updated' } as never)).toEqual([]);
  });

  it('Object.prototype 상속 키(toString/constructor) resource → 빈 목록', () => {
    expect(invalidationTargets({ resource: 'toString', op: 'updated', projectKey: 'EX' } as never)).toEqual([]);
    expect(invalidationTargets({ resource: 'constructor', op: 'updated', projectKey: 'EX' } as never)).toEqual([]);
  });
});

describe('프로젝트 설정 규칙 (WP-60)', () => {
  const keysOf = (resource: string, op: ResourceChangedPayload['op'], projectKey = 'EX') =>
    invalidationTargets({ resource, op, projectKey }).map((t) => t.queryKey);

  it('label deleted → labels + 이슈 대상', () => {
    const keys = keysOf('label', 'deleted');
    expect(keys).toEqual(expect.arrayContaining([['labels', 'EX'], ['issues', 'search', 'EX']]));
  });

  it('version → 버전 목록, 수정·삭제는 이슈 대상도(WP-888)', () => {
    expect(keysOf('version', 'created')).toEqual([['versions', 'EX']]);
    expect(keysOf('version', 'updated')).toEqual(
      expect.arrayContaining([['versions', 'EX'], ['issues', 'search', 'EX']]),
    );
    expect(keysOf('version', 'deleted')).toEqual(
      expect.arrayContaining([['versions', 'EX'], ['issues', 'search', 'EX']]),
    );
  });

  it('component updated → 구성요소 목록 + 이슈 대상(이름·보관이 칩에 보인다, WP-933)', () => {
    expect(keysOf('component', 'updated')).toEqual(
      expect.arrayContaining([['components', 'EX'], ['issues', 'search', 'EX']]),
    );
    expect(keysOf('component', 'created')).toEqual([['components', 'EX']]);
  });

  it('label created → labels 만 (이슈 대상 없음)', () => {
    const keys = keysOf('label', 'created');
    expect(keys).toContainEqual(['labels', 'EX']);
    expect(keys).not.toContainEqual(['issues', 'search', 'EX']);
  });

  it('project-member deleted → projects + 이슈 대상', () => {
    expect(keysOf('project-member', 'deleted')).toEqual(
      expect.arrayContaining([['projects'], ['issues', 'search', 'EX']]),
    );
  });

  it('project-member deleted → 알림 목록·배지도 다시 받는다(WP-2900)', () => {
    expect(keysOf('project-member', 'deleted')).toContainEqual(['notifications']);
    // projectKey 없이 온 삭제 이벤트에서도 알림 키는 나온다(이슈 대상만 projectKey 필요)
    expect(
      invalidationTargets({ resource: 'project-member', op: 'deleted' }).map((t) => t.queryKey),
    ).toContainEqual(['notifications']);
  });

  it('project-member created → projects + 알림(WP-2909 — 재추가되면 배지가 옛 수로 남지 않는다)', () => {
    expect(keysOf('project-member', 'created')).toEqual([
      ['projects'],
      ['savedViews', '__accessible__'],
      ['notifications'],
    ]);
    expect(keysOf('project-member', 'created')).toContainEqual(['notifications']);
  });

  it('project-member updated(역할 변경) → projects 만 — 멤버십 여부가 바뀌지 않아 알림 불필요', () => {
    expect(keysOf('project-member', 'updated')).toEqual([['projects'], ['savedViews', '__accessible__']]);
    expect(keysOf('project-member', 'updated')).not.toContainEqual(['notifications']);
  });

  it('이슈 갱신은 워크플로우 단계(issue-workflow)도 다시 읽게 한다 (WP-1989)', () => {
    expect(keysOf('issue', 'updated')).toContainEqual(['issue-workflow']);
  });

  it('project-member-group created/updated → projects + 알림(부서로 들어오는 사람이 권한을 얻는다, WP-2909)', () => {
    for (const op of ['created', 'updated'] as const) {
      expect(keysOf('project-member-group', op)).toEqual([
        ['projects'],
        ['savedViews', '__accessible__'],
        ['notifications'],
      ]);
    }
  });

  it('project-member-group deleted → projects 만 (빠진 사람의 알림은 같이 오는 project-member deleted 가 맡는다)', () => {
    expect(keysOf('project-member-group', 'deleted')).toEqual([['projects'], ['savedViews', '__accessible__']]);
    expect(keysOf('project-member-group', 'deleted')).not.toContainEqual(['notifications']);
  });

  it('설정 수정·삭제의 이슈 대상은 목록·상세·내 이슈·워치만 (의존성·첨부·홈 위젯 제외)', () => {
    expect(keysOf('label', 'updated')).toEqual([
      ['labels', 'EX'],
      ['issueTemplates', 'EX'], // 템플릿의 기본 라벨 칩도 같이 다시 받는다(WP-2310)
      ['issues', 'search', 'EX'],
      ['issues', 'EX'],
      ['me-issues'],
      ['all-issues'],
      ['watched-issues'],
    ]);
    expect(keysOf('milestone', 'deleted')).not.toContainEqual(['home', 'activity']);
  });

  it('project-status 수정(이름 변경) → 상태 목록 + 이슈 값 대상 + 상태 이름을 싣는 교차 프로젝트 이슈 목록(WP-808)', () => {
    const keys = keysOf('project-status', 'updated');
    expect(keys).toEqual(
      expect.arrayContaining([
        ['projectStatuses', 'EX'],
        ['issues', 'search', 'EX'],
        ['issues', 'EX'],
        ['me-issues'],
        ['watched-issues'],
        ['ai-tasks'],
        ['my-issue-dues'],
        ['home', 'myIssues'],
        ['home', 'watched'],
      ]),
    );
    // 같은 키를 두 번 무효화하지 않는다
    expect(new Set(keys.map((k) => JSON.stringify(k))).size).toBe(keys.length);
    // 새 상태(생성)는 아직 쓰는 이슈가 없어 상태 목록만
    expect(keysOf('project-status', 'created')).toEqual([['projectStatuses', 'EX']]);
  });

  it('project-status 삭제는 볼 수 있는 저장 뷰 목록도 다시 받게 한다(서버가 뷰 쿼리를 다시 쓴다, WP-2319)', () => {
    expect(keysOf('project-status', 'deleted')).toContainEqual(['savedViews', '__accessible__']);
    expect(keysOf('project-status', 'updated')).not.toContainEqual(['savedViews', '__accessible__']);
  });

  it('project-status 삭제 → 이슈 검색·상세 + 다시 써진 저장된 뷰·고정 뷰(WP-809)', () => {
    const keys = keysOf('project-status', 'deleted');
    expect(keys).toEqual(
      expect.arrayContaining([
        ['projectStatuses', 'EX'],
        ['savedViews', 'EX'],
        ['pinnedViews'],
        ['issues', 'search', 'EX'],
        ['issues', 'EX'],
        ['me-issues'],
      ]),
    );
    expect(new Set(keys.map((k) => JSON.stringify(k))).size).toBe(keys.length);
    // 이름·색·순서 수정은 저장된 뷰를 건드리지 않는다
    expect(keysOf('project-status', 'updated')).not.toContainEqual(['savedViews', 'EX']);
  });

  it('cycle 수정·삭제 → cycles·cycleProgress·cycleReview·issueCycles + 이슈 값 대상', () => {
    expect(keysOf('cycle', 'deleted')).toEqual([
      ['cycles', 'EX'],
      ['cycleProgress', 'EX'],
      ['cycleReview', 'EX'],
      ['issueCycles', 'EX'],
      ['issues', 'search', 'EX'],
      ['issues', 'EX'],
      ['me-issues'],
      ['all-issues'],
      ['watched-issues'],
    ]);
    expect(keysOf('cycle', 'created')).toEqual([['cycles', 'EX'], ['cycleProgress', 'EX'], ['cycleReview', 'EX'], ['issueCycles', 'EX']]);
  });

  it('saved-view → savedViews + pinnedViews', () => {
    expect(keysOf('saved-view', 'created')).toEqual(expect.arrayContaining([['savedViews', 'EX'], ['pinnedViews']]));
  });

  // 모든 이슈 뷰(WP-2318) — scope=all-issues 인 saved-view 이벤트는 모든 이슈 뷰 목록과 고정 뷰를 다시 읽는다.
  it('saved-view(scope=all-issues) → 모든 이슈 뷰 + pinnedViews', () => {
    const keys = invalidationTargets({ resource: 'saved-view', op: 'updated', scope: 'all-issues' }).map((t) => t.queryKey);
    expect(keys).toEqual(
      expect.arrayContaining([['savedViews', '__all__'], ['pinnedViews']]),
    );
  });

  // 리뷰 후속(WP-2318) — projectKey 도 scope 도 없으면 ['savedViews', undefined] 를 만들지 않고 고정 뷰와 볼 수 있는 뷰 목록(WP-2319)만 다시 읽는다.
  it('saved-view(projectKey·scope 없음) → pinnedViews·accessible 만', () => {
    const keys = invalidationTargets({ resource: 'saved-view', op: 'updated' }).map((t) => t.queryKey);
    expect(keys).toEqual([['pinnedViews'], ['savedViews', '__accessible__']]);
  });

  // 홈 위젯의 볼 수 있는 저장 뷰 목록(WP-2319) — 프로젝트·모든 이슈·키 없음 어느 이벤트든 함께 다시 읽는다.
  it('saved-view → 볼 수 있는 뷰 목록(accessible) 항상 포함', () => {
    for (const payload of [
      { resource: 'saved-view', op: 'updated', projectKey: 'EX' },
      { resource: 'saved-view', op: 'updated', scope: 'all-issues' },
      { resource: 'saved-view', op: 'updated' },
    ] as const) {
      const keys = invalidationTargets(payload).map((t) => t.queryKey)
      expect(keys).toContainEqual(['savedViews', '__accessible__'])
    }
  });

  it('프로젝트·멤버·멤버 부서 변경은 볼 수 있는 저장 뷰 목록도 다시 받게 한다(WP-2319)', () => {
    for (const op of ['created', 'updated', 'deleted'] as const) {
      for (const resource of ['project', 'project-member', 'project-member-group']) {
        expect(keysOf(resource, op)).toContainEqual(['savedViews', '__accessible__']);
      }
    }
  });

  it('project deleted → projects, pinnedViews, me-issues', () => {
    expect(keysOf('project', 'deleted')).toEqual(
      expect.arrayContaining([['projects'], ['pinnedViews'], ['me-issues'], ['ai-tasks']]),
    );
    expect(keysOf('project', 'updated')).not.toContainEqual(['me-issues']);
    expect(keysOf('project', 'updated')).not.toContainEqual(['ai-tasks']);
  });

  it('project deleted → 알림 목록·배지도 다시 받는다(WP-2900)', () => {
    expect(keysOf('project', 'deleted')).toContainEqual(['notifications']);
    expect(keysOf('project', 'created')).not.toContainEqual(['notifications']);
    expect(keysOf('project', 'updated')).not.toContainEqual(['notifications']);
  });
});

describe('아바타 규칙 (WP-1226)', () => {
  it('avatar 변경·되돌리기 → 워크스페이스 아바타 표 [avatars] 를 다시 받는다', () => {
    for (const op of ['updated', 'deleted'] as const) {
      expect(invalidationTargets({ resource: 'avatar', op, ids: [7] })).toEqual([{ queryKey: ['avatars'] }]);
    }
  });
});

describe('AI 실행 규칙 (WP-1245)', () => {
  it('agent-runtime 변경 → 설정·목록 요약·실행 위치를 다시 받고 템플릿·맡는 프로젝트는 두지 않는다', () => {
    expect(invalidationTargets({ resource: 'agent-runtime', op: 'updated', ids: [6] })).toEqual([
      { queryKey: ['agent-runtime', 'setting'] },
      { queryKey: ['agent-runtime', 'summaries'] },
      { queryKey: ['agent-runtime', 'locations'] },
    ]);
  });
});

describe('isProtectedKey', () => {
  it('AI 요약·세션 계열은 보호, 일반 키는 아님', () => {
    expect(isProtectedKey(['mail-summary', 5])).toBe(true);
    expect(isProtectedKey(['mail-summary'])).toBe(false); // 위젯 키는 exact 로 무효화 가능
    expect(isProtectedKey(['messaging', 'catchup', 1, 'x'])).toBe(true);
    expect(isProtectedKey(['drive-file-summary', 3])).toBe(true);
    expect(isProtectedKey(['drive-thumbnail', 3])).toBe(true);
    expect(isProtectedKey(['priority-items'])).toBe(true);
    expect(isProtectedKey(['chat', 'messages', 1])).toBe(true);
    expect(isProtectedKey(['home', 'sessions'])).toBe(true);
    expect(isProtectedKey(['api-blob', '/api/v1/files/1'])).toBe(true);
    expect(isProtectedKey(['issues', 'search', 'EX'])).toBe(false);
  });
});

describe('createInvalidationBatcher', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('짧은 시간 안의 중복 대상은 한 번만 invalidate (MCP update_issue 가 5개 엔드포인트를 연달아 호출)', () => {
    const qc = { invalidateQueries: vi.fn() } as unknown as QueryClient;
    const b = createInvalidationBatcher(qc, 100);
    for (let i = 0; i < 5; i++) b.enqueue([{ queryKey: ['issues', 'search', 'EX'] }]);
    b.enqueue([{ queryKey: ['me-issues'] }]);
    expect(qc.invalidateQueries).not.toHaveBeenCalled();
    vi.advanceTimersByTime(100);
    expect(qc.invalidateQueries).toHaveBeenCalledTimes(2);
    expect(qc.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['issues', 'search', 'EX'], exact: false });
    expect(qc.invalidateQueries).toHaveBeenCalledWith({ queryKey: ['me-issues'], exact: false });
  });

  it('트레일링 디바운스 — t=0,80,160,240 간격 이벤트는 한 번만 flush', () => {
    const qc = { invalidateQueries: vi.fn() } as unknown as QueryClient;
    const b = createInvalidationBatcher(qc, 100);
    for (let i = 0; i < 4; i++) {
      b.enqueue([{ queryKey: ['issues', 'search', 'EX'] }]);
      if (i < 3) vi.advanceTimersByTime(80);
    }
    expect(qc.invalidateQueries).not.toHaveBeenCalled();
    vi.advanceTimersByTime(100);
    expect(qc.invalidateQueries).toHaveBeenCalledTimes(1);
  });

  it('끊임없는 이벤트(80ms 간격)도 첫 이벤트 후 500ms 안에는 flush 된다', () => {
    const qc = { invalidateQueries: vi.fn() } as unknown as QueryClient;
    const b = createInvalidationBatcher(qc, 100, 500);
    for (let at = 0; at < 480; at += 80) {
      b.enqueue([{ queryKey: ['issues', 'search', 'EX'] }]);
      vi.advanceTimersByTime(80);
    }
    expect(qc.invalidateQueries).not.toHaveBeenCalled(); // 480ms 시점
    b.enqueue([{ queryKey: ['issues', 'search', 'EX'] }]);
    vi.advanceTimersByTime(20); // 500ms
    expect(qc.invalidateQueries).toHaveBeenCalledTimes(1);
  });
});

describe('캘린더 규칙', () => {
  it('calendar 는 [calendar] 루트 전체와 기본 캘린더 설정(WP-2169)을 무효화한다', () => {
    for (const op of ['created', 'updated', 'deleted'] as const) {
      expect(invalidationTargets({ resource: 'calendar', op, scopeType: 'USER', scopeId: 1, ids: [1] })).toEqual([
        { queryKey: ['calendar'] },
        { queryKey: ['calendar-settings'] },
      ]);
    }
  });

  it('calendar-event 생성·수정은 [calendar] 만 무효화한다', () => {
    for (const op of ['created', 'updated'] as const) {
      expect(invalidationTargets({ resource: 'calendar-event', op, scopeType: 'USER', scopeId: 1, ids: [1] })).toEqual([
        { queryKey: ['calendar'] },
      ]);
    }
  });
});

// WP-83 — 일정·이슈를 지우면 그 알림 행이 cascade 로 함께 사라지지만 notification 이벤트는 따로 오지 않는다.
// 삭제 이벤트에서 알림 목록·안 읽음 배지를 같이 무효화해야 열린 화면의 배지가 옛 값으로 남지 않는다.
describe('삭제 시 알림 무효화 (WP-83)', () => {
  it('calendar-event deleted → [calendar] + [notifications]', () => {
    const keys = invalidationTargets({ resource: 'calendar-event', op: 'deleted', scopeType: 'USER', scopeId: 1, ids: [1] }).map(
      (t) => t.queryKey,
    );
    expect(keys).toEqual([['calendar'], ['notifications']]);
  });

  it('issue deleted → 이슈 대상 + [notifications], 수정은 알림 미포함', () => {
    const del = invalidationTargets({ resource: 'issue', op: 'deleted', projectKey: 'EX', issueNumber: 1 }).map((t) => t.queryKey);
    expect(del).toEqual(expect.arrayContaining([['issues', 'search', 'EX'], ['notifications']]));
    const upd = invalidationTargets({ resource: 'issue', op: 'updated', projectKey: 'EX', issueNumber: 1 }).map((t) => t.queryKey);
    expect(upd).not.toContainEqual(['notifications']);
  });
});

// 키 팩토리(driveKeys·messagingKeys·wikiKeys …)로 바꿔도 실제 키 값이 그대로인지 리터럴로 고정한다 — 팩토리로 기대값을 만들면 같은 실수를 검증하지 못한다.
describe('규칙 키 값 고정', () => {
  const keys = (p: ResourceChangedPayload) => invalidationTargets(p);

  // 멤버 부서(WP-1058)는 ['messaging','members',3,'groups'] — 멤버 접두 무효화가 덮는다.
  it('channel → 채널 목록·탐색·상세·멤버·요약·드라이브 공간 목록', () => {
    expect(keys({ resource: 'channel', op: 'updated', channelId: 3 })).toEqual([
      { queryKey: ['messaging', 'channels'] },
      { queryKey: ['messaging', 'discover'] },
      { queryKey: ['messaging', 'detail', 3] },
      { queryKey: ['messaging', 'members', 3] },
      { queryKey: ['messaging-summary'] },
      { queryKey: ['drive', 'spaces'] },
      { queryKey: ['issue-drive-links'] },
    ]);
  });

  it('dm → DM 목록·요약', () => {
    expect(keys({ resource: 'dm', op: 'created', channelId: 4 })).toEqual([
      { queryKey: ['messaging', 'dms'] },
      { queryKey: ['messaging-summary'] },
    ]);
  });

  // 그룹 DM 나가기(WP-1677) — 서버가 남은 참여자·나간 사람에게 dm/updated 를 보낸다. DM 헤더 인원수·참여자와 사이드바가 DM 목록에서 오므로 DM 목록을 다시 받는다.
  it('dm/updated(그룹 DM 나가기) → DM 목록·요약', () => {
    expect(keys({ resource: 'dm', op: 'updated', channelId: 4 })).toEqual([
      { queryKey: ['messaging', 'dms'] },
      { queryKey: ['messaging-summary'] },
    ]);
  });

  it('drive → 공간 prefix(items·trash) + 별표 목록(WP-1698)·quota·첨부·백링크', () => {
    expect(keys({ resource: 'drive', op: 'updated', spaceId: 2 })).toEqual([
      { queryKey: ['drive', 'items', 2] },
      { queryKey: ['drive', 'trash', 2] },
      { queryKey: ['drive', 'starred'] },
      { queryKey: ['drive', 'quota'] },
      { queryKey: ['drive-attachments'] },
      { queryKey: ['drive-file-backlinks'] },
      // 링크한 파일이 옮겨지면 잠긴다(WP-3317) — 열어 둔 이슈에 옛 이름이 남지 않게.
      { queryKey: ['issue-drive-links'] },
    ]);
  });

  it('drive-space → 공간 목록·별표 목록(WP-1698)·최근·공유받은 항목·quota(WP-3485)·단건·멤버·멤버 부서(WP-1056)·items prefix', () => {
    expect(keys({ resource: 'drive-space', op: 'updated', spaceId: 2 })).toEqual([
      { queryKey: ['drive', 'spaces'] },
      { queryKey: ['drive', 'starred'] },
      { queryKey: ['drive', 'recent'] },
      { queryKey: ['drive', 'shared-with-me'] },
      { queryKey: ['drive', 'quota'] },
      { queryKey: ['drive', 'space', 2] },
      { queryKey: ['drive', 'members', 2] },
      { queryKey: ['drive', 'member-groups', 2] },
      { queryKey: ['drive', 'items', 2] },
      { queryKey: ['issue-drive-links'] },
    ]);
  });

  it('contact·notification → 루트 전체(연락처는 그룹 소속 멤버도 — WP-2681)', () => {
    expect(keys({ resource: 'contact', op: 'updated' })).toEqual([{ queryKey: ['contacts'] }, { queryKey: ['user-groups'] }]);
    expect(keys({ resource: 'contact', op: 'deleted' })).toEqual([{ queryKey: ['contacts'] }, { queryKey: ['user-groups'] }]);
    // 즐겨찾기·새 연락처는 그룹 소속을 바꾸지 않는다 — 그룹 캐시는 그대로 둔다.
    expect(keys({ resource: 'contact', op: 'updated', favorite: true })).toEqual([{ queryKey: ['contacts'] }]);
    expect(keys({ resource: 'contact', op: 'created' })).toEqual([{ queryKey: ['contacts'] }]);
    expect(keys({ resource: 'notification', op: 'updated' })).toEqual([{ queryKey: ['notifications'] }]);
  });

  it('mail → 계정 목록 prefix·회신필요 수·안 읽은 수·탭 합계·상세·연결 이슈·요약 위젯(exact)·펼친 대화', () => {
    expect(keys({ resource: 'mail', op: 'updated', accountId: 5, messageId: 9 })).toEqual([
      { queryKey: ['mail-messages', 5] },
      { queryKey: ['mail-unread-counts', 5] },
      { queryKey: ['mail-unread-summary'] },
      { queryKey: ['mail-message', 9] },
      { queryKey: ['mail', 'linked-issue', 9] },
      { queryKey: ['mail-summary'], exact: true },
      // WP-2982 펼친 대화 묶음(접두사).
      { queryKey: ['mail', 'conversation'] },
    ]);
  });

  it('wiki-space·wiki-attachment → 스페이스 목록·멤버·트리 / 페이지', () => {
    expect(keys({ resource: 'wiki-space', op: 'updated', spaceId: 2 })).toEqual([
      { queryKey: ['wiki', 'spaces'] },
      { queryKey: ['wiki', 'projectSpace'] },
      { queryKey: ['wiki', 'members', 2] },
      { queryKey: ['wiki', 'member-groups', 2] },
      { queryKey: ['wiki', 'tree', 2] },
      { queryKey: ['wiki', 'starred'] },
      { queryKey: ['wiki', 'recent'] },
      // WP-2271 리뷰 후속: 스페이스 이름을 싣는 공유 중 목록·백링크
      { queryKey: ['wiki', 'sharedPages', 2] },
      { queryKey: ['wiki', 'myShares'] },
      { queryKey: ['wiki', 'allShares'] },
      { queryKey: ['wiki', 'backlinks'] },
    ]);
    // 삭제(WP-580)는 목록·프로젝트 공간 요약만 — 지운 스페이스의 트리·멤버를 다시 받지 않는다.
    expect(keys({ resource: 'wiki-space', op: 'deleted', spaceId: 2 })).toEqual([
      { queryKey: ['wiki', 'spaces'] },
      { queryKey: ['wiki', 'projectSpace'] },
    ]);
    expect(keys({ resource: 'wiki-attachment', op: 'created', spaceId: 2, pageId: 8 })).toEqual([
      { queryKey: ['wiki', 'page', 8] },
    ]);
    expect(keys({ resource: 'wiki-recording', op: 'updated', spaceId: 2, pageId: 8 })).toEqual([
      { queryKey: ['wiki', 'recordings', 8] },
    ]);
  });

  it('wikiSpace_updated_invalidatesProjectSpaceQueries', () => {
    // WP-2559: 프로젝트 이름 변경이 노트 공간 이름을 바꾸는 이벤트 — 열린 프로젝트 설정의 노트 공간 링크 쿼리도 다시 받는다.
    for (const op of ['updated', 'deleted'] as const) {
      const k = keys({ resource: 'wiki-space', op, spaceId: 7 });
      expect(k).toContainEqual({ queryKey: ['wiki', 'projectSpace'] });
      expect(k).toContainEqual({ queryKey: ['wiki', 'spaces'] });
    }
  });

  it('chat-thread → 스레드 응답만', () => {
    expect(keys({ resource: 'chat-thread', op: 'updated', projectKey: 'EX', issueNumber: 1 })).toEqual([
      { queryKey: ['chat', 'thread', 'EX', 1] },
    ]);
  });
});

describe('mail-account 안 읽은 수', () => {
  it('mail-account → 안 읽은 수·탭 합계도 다시 받는다', () => {
    const k = invalidationTargets({ resource: 'mail-account', op: 'updated', accountId: 5 });
    expect(k).toContainEqual({ queryKey: ['mail-unread-counts'] });
    expect(k).toContainEqual({ queryKey: ['mail-unread-summary'] });
  });
});

describe('mail-account 규칙 범위', () => {
  const keysOf = (op: ResourceChangedPayload['op'], accountId: number) =>
    invalidationTargets({ resource: 'mail-account', op, accountId }).map((t) => t.queryKey);

  it('개별 계정 수정 → 그 계정 메일 목록만, 캘린더는 유지(M365 연결이 updated 로 온다)', () => {
    const keys = keysOf('updated', 5);
    expect(keys).toContainEqual(['mail-messages', 5]);
    expect(keys).not.toContainEqual(['mail-messages']);
    expect(keys).toContainEqual(['calendar']);
  });

  it('일괄 설정(accountId 0)·생성·삭제 → 전체 메일 목록 prefix', () => {
    expect(keysOf('updated', 0)).toContainEqual(['mail-messages']);
    expect(keysOf('created', 5)).toContainEqual(['mail-messages']);
    expect(keysOf('deleted', 5)).toContainEqual(['mail-messages']);
    expect(keysOf('deleted', 5)).toContainEqual(['calendar']);
  });
});

// WP-1789: 알림 범위(notify-mode) 변경은 계정 목록만 다시 받는다. 표시가 없으면 기존 규칙(메일·안 읽은 수·일정)을 그대로 탄다.
describe('mail-account 알림 범위 변경', () => {
  it('change=notify-mode → 계정 목록만', () => {
    expect(
      invalidationTargets({ resource: 'mail-account', op: 'updated', accountId: 5, change: 'notify-mode' }),
    ).toEqual([{ queryKey: ['mail-accounts'] }]);
  });

  it('표시가 없는 계정 수정은 지금처럼 메일 목록·안 읽은 수·일정까지', () => {
    const keys = invalidationTargets({ resource: 'mail-account', op: 'updated', accountId: 5 }).map((t) => t.queryKey);
    expect(keys).toContainEqual(['mail-messages', 5]);
    expect(keys).toContainEqual(['calendar']);
  });
});

describe('리소스 이름 계약', () => {
  it('RULES 키 목록 = resource-contract.json (백엔드 ResourceChangedContractTest 가 같은 파일을 RESOURCE_* 상수와 비교)', () => {
    expect([...ruleResourceNames()].sort()).toEqual([...resourceContract].sort());
  });
});

// 규칙이 캐시 패치·AI 요약·세션 키를 건드리지 않는지 — 리소스를 추가하는 task 는 SAMPLES 에 샘플 payload 를 넣는다.
const SAMPLES: ResourceChangedPayload[] = [
  { resource: 'issue', op: 'updated', projectKey: 'EX', issueNumber: 1 },
  // 캘린더 — calendar-event(ids)·calendar 는 projectKey 없이 scope USER 로 온다.
  { resource: 'calendar-event', op: 'updated', scopeType: 'USER', scopeId: 1, ids: [7] },
  { resource: 'calendar', op: 'updated', scopeType: 'USER', scopeId: 1, ids: [3] },
  // 채널·DM — attrs 는 channelId 만.
  { resource: 'channel', op: 'updated', scopeType: 'CHANNEL', scopeId: 3, channelId: 3 },
  { resource: 'dm', op: 'created', scopeType: 'CHANNEL', scopeId: 4, channelId: 4 },
  // 드라이브 — attrs 는 spaceId 만(ids 는 비어 있을 수 있음).
  { resource: 'drive', op: 'updated', scopeType: 'USER', scopeId: 1, spaceId: 2 },
  { resource: 'drive-space', op: 'updated', scopeType: 'USER', scopeId: 1, spaceId: 2 },
  { resource: 'contact', op: 'updated', scopeType: 'USER', scopeId: 1 },
  { resource: 'notification', op: 'updated', scopeType: 'USER', scopeId: 1 },
  { resource: 'chat-thread', op: 'updated', projectKey: 'EX', issueNumber: 1 },
  { resource: 'mail', op: 'updated', accountId: 5, messageId: 9 },
  { resource: 'mail-account', op: 'updated', accountId: 5 },
  { resource: 'wiki-space', op: 'updated', spaceId: 2 },
  { resource: 'wiki-attachment', op: 'updated', spaceId: 2, pageId: 8 },
  { resource: 'wiki-recording', op: 'updated', spaceId: 2, pageId: 8 },
  ...['project', 'project-member', 'project-member-group', 'label', 'milestone', 'cycle', 'field-def', 'issue-type', 'issue-template', 'saved-view', 'project-status', 'component', 'version'].map(
    (resource) => ({ resource, op: 'updated' as const, projectKey: 'EX' }),
  ),
];

function forbiddenTarget(t: InvalidationTarget): boolean {
  const [a, b] = t.queryKey as unknown[];
  if (a === 'mail-summary') return !(t.queryKey.length === 1 && t.exact === true); // 위젯 키는 exact 만 허용
  if (a === 'messaging') return t.queryKey.length === 1 || ['messages', 'thread', 'threads', 'catchup'].includes(b as string);
  if (a === 'chat') return b !== 'thread';
  return isProtectedKey(t.queryKey);
}

describe('금지 키 가드', () => {
  it.each(SAMPLES.flatMap((s) => (['created', 'updated', 'deleted'] as const).map((op) => ({ ...s, op }))))(
    '$resource/$op 규칙은 금지 키를 무효화하지 않는다',
    (p) => {
      const targets = invalidationTargets(p);
      expect(targets.length).toBeGreaterThan(0);
      expect(targets.filter(forbiddenTarget)).toEqual([]);
    },
  );
});
