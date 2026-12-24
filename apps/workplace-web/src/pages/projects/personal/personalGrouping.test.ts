// groupChecklist(WP-412) — 개인 체크리스트 섹션 그룹화 규칙 단위 테스트.
// 개인 프로젝트 E2E 가 화면으로 확인하던 규칙(마감 버킷·완료 접힘·취소 분리·상태 섹션)을 여기로 옮겼다.
import { describe, expect, it } from 'vitest';

import type { IssueResponse } from '@/types/issue';
import type { ProjectStatus } from '@/types/projectStatus';

import {
  checklistOrderParams,
  dueBucketBounds,
  groupChecklist,
  sortByPriorityThenDue,
} from './personalGrouping';

function issue(over: Partial<IssueResponse>): IssueResponse {
  return {
    id: 1,
    projectKey: 'PME',
    number: 1,
    title: 't',
    status: 'TODO',
    statusId: 1,
    statusName: '할 일',
    priority: 'MID',
    dueDate: null,
    startDate: null,
    milestoneId: null,
    reporterId: 1,
    createdAt: '2026-06-20T00:00:00Z',
    updatedAt: '2026-06-20T00:00:00Z',
    labels: [],
    attachmentCount: 0,
    type: null,
    assignees: [],
    parent: null,
    childCount: 0,
    childDoneCount: 0,
    blockedBy: [],
    blocks: [],
    blocked: false,
    customFields: [],
    ...over,
  };
}

// 2026-06-17(수) 로컬 정오 — 이번 주 끝은 06-21(일).
const NOW = new Date(2026, 5, 17, 12);
const titlesBySection = (r: ReturnType<typeof groupChecklist>) =>
  Object.fromEntries(r.sections.map((s) => [s.key, s.items.map((i) => i.title)]));

describe('groupChecklist — 마감 기준(그룹 없음)', () => {
  const items = [
    issue({ number: 1, title: '지난작업', dueDate: '2020-01-01' }),
    issue({ number: 2, title: '오늘작업', dueDate: '2026-06-17' }),
    issue({ number: 3, title: '이번주작업', dueDate: '2026-06-21' }),
    issue({ number: 4, title: '미래작업', dueDate: '2999-12-31' }),
    issue({ number: 5, title: '기한없음' }),
    issue({ number: 6, title: '완료작업', status: 'DONE' }),
    issue({ number: 7, title: '취소작업', status: 'CANCELED' }),
  ];

  it('과거=overdue, 오늘=today, 일요일까지=thisWeek, 그 뒤=upcoming, 없음=noDue 순서로 섹션화한다', () => {
    const r = groupChecklist(items, null, NOW);
    expect(r.sections.map((s) => [s.key, s.label])).toEqual([
      ['overdue', '지남'],
      ['today', '오늘'],
      ['thisWeek', '이번 주'],
      ['upcoming', '예정'],
      ['noDue', '기한 없음'],
    ]);
    expect(titlesBySection(r).overdue).toEqual(['지난작업']);
    expect(titlesBySection(r).noDue).toEqual(['기한없음']);
  });

  it('완료는 collapsedDone, 취소는 collapsedCanceled 로 분리하고 섹션에는 없다', () => {
    const r = groupChecklist(items, null, NOW);
    expect(r.collapsedDone.map((i) => i.title)).toEqual(['완료작업']);
    expect(r.collapsedCanceled.map((i) => i.title)).toEqual(['취소작업']);
    const rest = [...r.sections.flatMap((s) => s.items), ...r.collapsedDone].map((i) => i.title);
    expect(rest).not.toContain('취소작업');
  });

  it('섹션 안은 우선순위(매우 높음→매우 낮음) 후 마감일 오름차순이다', () => {
    const r = groupChecklist(
      [
        issue({ title: 'L', priority: 'LOW', dueDate: '2020-01-01' }),
        issue({ title: 'H2', priority: 'HIGH', dueDate: '2020-01-05' }),
        issue({ title: 'H1', priority: 'HIGH', dueDate: '2020-01-02' }),
        issue({ title: 'LL', priority: 'LOWEST', dueDate: '2020-01-01' }),
        issue({ title: 'HH', priority: 'HIGHEST', dueDate: '2020-01-09' }),
      ],
      null,
      NOW,
    );
    expect(titlesBySection(r).overdue).toEqual(['HH', 'H1', 'H2', 'L', 'LL']);
  });
});

describe('groupChecklist — 프로젝트 상태 묶음(WP-2971)', () => {
  const statuses: ProjectStatus[] = [
    { id: 1, name: '할 일', category: 'TODO', position: 0 },
    { id: 2, name: '진행 중', category: 'IN_PROGRESS', position: 1 },
    { id: 5, name: '검토 대기', category: 'IN_PROGRESS', position: 2 },
    { id: 3, name: '완료', category: 'DONE', position: 3 },
    { id: 4, name: '취소', category: 'CANCELED', position: 4 },
  ];
  const items = [
    issue({ id: 1, title: '할일A', status: 'TODO', statusId: 1 }),
    issue({ id: 2, title: '진행B', status: 'IN_PROGRESS', statusId: 2 }),
    issue({ id: 3, title: '검토C', status: 'IN_PROGRESS', statusId: 5 }),
    issue({ id: 4, title: '취소D', status: 'CANCELED', statusId: 4 }),
  ];

  it('취소 범주 상태가 둘이어도 collapsedCanceled 한 목록에 우선순위 순으로 모인다', () => {
    const two: ProjectStatus[] = [...statuses, { id: 6, name: '폐기', category: 'CANCELED', position: 5 }];
    const r = groupChecklist(
      [
        issue({ id: 11, title: '낮은취소', status: 'CANCELED', statusId: 4, priority: 'LOW' }),
        issue({ id: 12, title: '높은폐기', status: 'CANCELED', statusId: 6, priority: 'HIGH' }),
      ],
      'status',
      NOW,
      two,
    );
    expect(r.sections).toEqual([]);
    expect(r.collapsedCanceled.map((i) => i.title)).toEqual(['높은폐기', '낮은취소']);
  });

  it('새 상태는 같은 범주여도 자기 묶음이고, 취소 범주 상태는 섹션이 없다', () => {
    const r = groupChecklist(items, 'status', NOW, statuses);
    expect(r.sections.map((s) => [s.key, s.label])).toEqual([
      ['status-1', '할 일'],
      ['status-2', '진행 중'],
      ['status-5', '검토 대기'],
    ]);
    expect(titlesBySection(r)['status-5']).toEqual(['검토C']);
    expect(r.collapsedCanceled.map((i) => i.title)).toEqual(['취소D']);
  });

  it('이름이 바뀌면 묶음 이름도 바뀐다', () => {
    const renamed = statuses.map((s) => (s.id === 5 ? { ...s, name: '리뷰 중' } : s));
    expect(groupChecklist(items, 'status', NOW, renamed).sections.map((s) => s.label)).toContain('리뷰 중');
  });

  it('상태 목록이 없으면 범주 묶음으로 대신한다', () => {
    expect(groupChecklist(items, 'status', NOW, []).collapsedCanceled.map((i) => i.title)).toEqual(['취소D']);
    expect(groupChecklist(items, 'status', NOW, undefined).sections.map((s) => s.key)).toEqual(['TODO', 'IN_PROGRESS']);
    expect(groupChecklist(items, 'status', NOW, []).sections.map((s) => s.key)).toEqual(['TODO', 'IN_PROGRESS']);
  });

  it('statusId 가 없는 이슈는 상태 묶음 뒤 범주 묶음에 담는다', () => {
    const r = groupChecklist([...items, issue({ id: 9, title: '무상태', status: 'DONE', statusId: undefined })], 'status', NOW, statuses);
    expect(r.sections.at(-1)).toMatchObject({ key: 'DONE', items: [expect.objectContaining({ title: '무상태' })] });
  });

  // 목록이 낡아 모르는 상태(방금 만든 할 일 상태)의 작업은 할 일 범주 자리에 — 「진행 중」·「완료」 묶음 아래로 밀리지 않는다.
  it('모르는 상태의 작업은 그 범주의 상태 묶음 바로 뒤, 다음 범주 앞에 둔다', () => {
    const r = groupChecklist([...items, issue({ id: 10, title: '새할일', status: 'TODO', statusId: 99 })], 'status', NOW, statuses);
    expect(r.sections.map((s) => s.key)).toEqual(['status-1', 'TODO', 'status-2', 'status-5']);
    expect(titlesBySection(r).TODO).toEqual(['새할일']);
  });
});

describe('groupChecklist — 상태·우선순위', () => {
  const items = [
    issue({ title: '할일A', status: 'TODO', priority: 'HIGH', dueDate: '2020-01-01' }),
    issue({ title: '진행B', status: 'IN_PROGRESS', priority: 'LOW' }),
    issue({ title: '완료C', status: 'DONE', priority: 'HIGH' }),
    issue({ title: '취소D', status: 'CANCELED', priority: 'HIGH' }),
  ];

  it('상태 그룹은 TODO/IN_PROGRESS/DONE 평탄 섹션 — 완료도 접지 않고, 취소는 collapsedCanceled 에만 있다', () => {
    const r = groupChecklist(items, 'status', NOW);
    expect(titlesBySection(r)).toEqual({ TODO: ['할일A'], IN_PROGRESS: ['진행B'], DONE: ['완료C'] });
    expect(r.collapsedDone).toEqual([]);
    expect(r.collapsedCanceled.map((i) => i.title)).toEqual(['취소D']);
  });

  it('우선순위 그룹은 높음/보통/낮음 섹션 — 취소는 빠지고 빈 섹션은 생략한다', () => {
    const r = groupChecklist(items, 'priority', NOW);
    expect(r.sections.map((s) => s.label)).toEqual(['높음', '낮음']);
    expect(titlesBySection(r).HIGH).toHaveLength(2);
    expect(r.collapsedCanceled.map((i) => i.title)).toEqual(['취소D']);
  });

  it('우선순위 그룹은 5단계를 매우 높음→매우 낮음 순서로 둔다(WP-886)', () => {
    const r = groupChecklist(
      [
        issue({ title: '최저', priority: 'LOWEST' }),
        issue({ title: '보통', priority: 'MID' }),
        issue({ title: '최고', priority: 'HIGHEST' }),
      ],
      'priority',
      NOW,
    );
    expect(r.sections.map((s) => s.label)).toEqual(['매우 높음', '보통', '매우 낮음']);
  });
});

// 서버 checklist 정렬 파라미터(WP-918) — 버킷 경계가 groupByDue 와 같은 로컬 날짜이고, 모드·날짜가 쿼리 키에 들어갈 값인지 본다.
describe('checklistOrderParams·dueBucketBounds', () => {
  it('dueBucketBounds는 일요일까지 — 토요일이면 다음 날, 일요일이면 오늘', () => {
    expect(dueBucketBounds(new Date(2026, 9, 24, 23, 59))).toEqual({ today: '2026-10-24', weekEnd: '2026-10-25' });
    expect(dueBucketBounds(new Date(2026, 9, 25, 0, 1))).toEqual({ today: '2026-10-25', weekEnd: '2026-10-25' });
    // 월요일이면 그 주 일요일. 월이 넘어가도 0 채움 형식.
    expect(dueBucketBounds(new Date(2026, 8, 28, 9))).toEqual({ today: '2026-09-28', weekEnd: '2026-10-04' });
  });

  it('그룹 없음은 mode=due 와 today·weekEnd, 상태·우선순위는 날짜 없음', () => {
    const now = new Date(2026, 9, 24, 12);
    expect(checklistOrderParams(null, now)).toEqual({ order: 'checklist', mode: 'due', today: '2026-10-24', weekEnd: '2026-10-25' });
    expect(checklistOrderParams('status', now)).toEqual({ order: 'checklist', mode: 'status' });
    expect(checklistOrderParams('priority', now)).toEqual({ order: 'checklist', mode: 'priority' });
  });

  it('자정을 넘기면 값이 달라진다 — 쿼리 키가 바뀌어 1페이지부터 다시 받는다', () => {
    const before = checklistOrderParams(null, new Date(2026, 9, 24, 23, 59, 59));
    const after = checklistOrderParams(null, new Date(2026, 9, 25, 0, 0, 1));
    expect(after).not.toEqual(before);
    // 상태 모드는 날짜에 기대지 않으므로 그대로다(불필요한 재조회 없음).
    expect(checklistOrderParams('status', new Date(2026, 9, 25))).toEqual(checklistOrderParams('status', new Date(2026, 9, 24)));
  });

  it('sortByPriorityThenDue는 같은 우선순위·마감이면 id 오름차순', () => {
    const a = issue({ id: 9, title: 'a', priority: 'HIGH', dueDate: '2026-10-30' });
    const b = issue({ id: 3, title: 'b', priority: 'HIGH', dueDate: '2026-10-30' });
    const c = issue({ id: 5, title: 'c', priority: 'HIGH', dueDate: null });
    const d = issue({ id: 1, title: 'd', priority: 'LOW', dueDate: null });
    expect([a, d, b, c].sort(sortByPriorityThenDue).map((x) => x.title)).toEqual(['c', 'b', 'a', 'd']);
  });
});
