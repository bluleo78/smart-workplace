// 개인 체크리스트 그룹화 — 마감(due) 버킷 + 상태/우선순위 평탄 섹션.
// 취소는 모든 모드에서 따로 반환하고(화면 맨 아래 「취소」 묶음, WP-3383), 완료는 due 모드에서만 따로 반환한다. 정렬은 우선순위→마감 공유.
import { ISSUE_PRIORITY_OPTIONS, priorityRank } from '@/lib/issueGrouping';
import type { IssueClientGroupBy, IssueResponse } from '@/types/issue';
import type { ProjectStatus } from '@/types/projectStatus';

export type PersonalBucketKey = 'overdue' | 'today' | 'thisWeek' | 'upcoming' | 'noDue';
export interface PersonalGroup {
  key: string; // 섹션 식별(due 버킷 키 | 상태 | 우선순위). data-testid 에 사용.
  label: string;
  items: IssueResponse[];
}

const LABELS: Record<PersonalBucketKey, string> = {
  overdue: '지남',
  today: '오늘',
  thisWeek: '이번 주',
  upcoming: '예정',
  noDue: '기한 없음',
};
const ORDER: PersonalBucketKey[] = ['overdue', 'today', 'thisWeek', 'upcoming', 'noDue'];

// 상태 그룹 정의 — 평탄 섹션(CANCELED 는 별도 묶음). 우선순위 섹션은 공용 ISSUE_PRIORITY_OPTIONS 를 쓴다.
const STATUS_GROUPS: { status: string; label: string }[] = [
  { status: 'TODO', label: '할 일' },
  { status: 'IN_PROGRESS', label: '진행 중' },
  { status: 'DONE', label: '완료' },
];

// 우선순위(높음→낮음) 후 마감일 오름차순(마감 없음은 앞), 동률이면 id 오름차순. groupByDue 내부 정렬과 동일 규칙을 공유.
// id 동률 규칙은 서버 checklist 정렬(WP-918)과 완전히 같게 하려고 둔다 — 다르면 페이지를 이어 붙일 때 같은 섹션 안 순서가 흔들린다.
export function sortByPriorityThenDue(a: IssueResponse, b: IssueResponse): number {
  // 모르는 값은 보통 순위(priorityRank) — 예전 `?? 1` 은 5단계에선 「높음」 순위라 뒤섞였다(WP-886).
  const p = priorityRank(a.priority) - priorityRank(b.priority);
  if (p !== 0) return p;
  const d = (a.dueDate ?? '').localeCompare(b.dueDate ?? '');
  if (d !== 0) return d;
  return a.id - b.id;
}

// 로컬 오늘 0시와 이번 주 마지막 날(일요일) 0시 — groupByDue 와 서버 파라미터(dueBucketBounds)가 같은 경계를 쓰게 한 곳에서 계산한다.
function weekBounds(now: Date): { startOfToday: Date; endOfWeek: Date } {
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const daysUntilSunday = (7 - startOfToday.getDay()) % 7; // 오늘이 일요일이면 0
  const endOfWeek = new Date(startOfToday);
  endOfWeek.setDate(startOfToday.getDate() + daysUntilSunday);
  return { startOfToday, endOfWeek };
}

// 로컬 날짜 YYYY-MM-DD — toISOString 은 UTC 라 자정 근처에 하루가 어긋난다.
function localYmd(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** 마감 버킷 경계 — groupByDue 와 서버 checklist 정렬이 같은 값을 쓴다(로컬 날짜 YYYY-MM-DD). */
export function dueBucketBounds(now: Date = new Date()): { today: string; weekEnd: string } {
  const { startOfToday, endOfWeek } = weekBounds(now);
  return { today: localYmd(startOfToday), weekEnd: localYmd(endOfWeek) };
}

/**
 * 서버 checklist 정렬 파라미터 — groupBy null=due, 'status', 'priority'(그 밖은 화면처럼 due).
 * 서버가 화면 섹션 순서로 내려줘야 페이지를 이어 붙여도 위 섹션이 되돌아가지 않는다(WP-918).
 * 이 값은 그대로 쿼리 키에 들어간다 — 커서(c1)에 모드·날짜가 없으므로, 자정을 넘기거나 모드가 바뀌면 키가 바뀌어 1페이지부터 다시 받는다.
 */
export function checklistOrderParams(groupBy: IssueClientGroupBy | null, now: Date = new Date()): Record<string, string> {
  if (groupBy === 'status' || groupBy === 'priority') return { order: 'checklist', mode: groupBy };
  return { order: 'checklist', mode: 'due', ...dueBucketBounds(now) };
}

// now 는 테스트 주입용(기본 현재 시각). DONE 은 done 으로 분리한다. 취소는 groupChecklist 가 먼저 갈라 여기 오지 않는다.
export function groupByDue(
  items: IssueResponse[],
  now: Date = new Date(),
): { active: PersonalGroup[]; done: IssueResponse[] } {
  const { startOfToday, endOfWeek } = weekBounds(now);

  const done: IssueResponse[] = [];
  const buckets: Record<PersonalBucketKey, IssueResponse[]> = {
    overdue: [], today: [], thisWeek: [], upcoming: [], noDue: [],
  };

  for (const it of items) {
    if (it.status === 'DONE') { done.push(it); continue; }
    if (!it.dueDate) { buckets.noDue.push(it); continue; }
    const d = new Date(it.dueDate + 'T00:00:00');
    if (d < startOfToday) buckets.overdue.push(it);
    else if (d.getTime() === startOfToday.getTime()) buckets.today.push(it);
    else if (d <= endOfWeek) buckets.thisWeek.push(it);
    else buckets.upcoming.push(it);
  }

  const active = ORDER.map((k) => ({ key: k, label: LABELS[k], items: buckets[k].sort(sortByPriorityThenDue) }))
    .filter((g) => g.items.length > 0);
  done.sort(sortByPriorityThenDue);
  return { active, done };
}

// 체크리스트 그룹핑 결과. due 모드는 collapsedDone(완료 접힘) 사용, status/priority 모드는 평탄 섹션.
// collapsedCanceled(취소 접힘)는 세 모드 모두 쓴다 — sections 에는 취소가 들지 않는다.
export interface ChecklistGrouping {
  sections: PersonalGroup[];
  collapsedDone: IssueResponse[];
  collapsedCanceled: IssueResponse[];
}

// groupBy=null → 마감 버킷(+완료 접힘). status/priority → 평탄 섹션(+취소 접힘).
// statuses — 프로젝트 상태 목록(서버 표시 순서). status 모드에서 상태마다 묶음을 만든다(WP-2971: 새 상태·바뀐 이름이 묶음에 보이게).
// 목록이 비었거나 상태 id 가 없는 이슈는 범주 묶음으로 대신한다.
export function groupChecklist(
  items: IssueResponse[],
  groupBy: IssueClientGroupBy | null,
  now: Date = new Date(),
  statuses?: readonly ProjectStatus[],
): ChecklistGrouping {
  // 세 모드 모두 섹션을 만들기 전에 취소를 먼저 갈라 「취소」 묶음으로 보낸다(WP-3383).
  const canceled = items.filter((it) => it.status === 'CANCELED').sort(sortByPriorityThenDue);
  const open = items.filter((it) => it.status !== 'CANCELED');
  if (groupBy !== 'status' && groupBy !== 'priority') {
    const { active, done } = groupByDue(open, now);
    return { sections: active, collapsedDone: done, collapsedCanceled: canceled };
  }
  if (groupBy === 'status') {
    // 이슈를 한 번 훑어 묶음 key 별로 담는다 — 아는 상태면 `status-<id>`, 모르면(목록 없음·statusId 없음·낡은 목록) 범주 key.
    const known = new Set((statuses ?? []).map((s) => s.id));
    const buckets = new Map<string, IssueResponse[]>();
    for (const it of open) {
      const key = it.statusId != null && known.has(it.statusId) ? `status-${it.statusId}` : it.status;
      // 기존 배열에 붙인다 — 항목마다 배열을 복사하면 O(n²) 이다(WP-2971 리뷰 후속).
      const bucket = buckets.get(key);
      if (bucket) bucket.push(it);
      else buckets.set(key, [it]);
    }
    // 범주 순서(할 일→진행 중→완료)대로 그 범주의 상태 묶음(목록 순서) 뒤에 범주 대체 묶음을 둔다 — 낡은 목록의 할 일 작업이
    // 「완료」 묶음 아래로 밀리지 않게(서버 섹션 순서와 같은 범주 순서를 지킨다). 섹션 key 는 테스트 testid 로도 쓴다.
    const active = STATUS_GROUPS.flatMap((g) => [
      ...(statuses ?? []).filter((s) => s.category === g.status).map((s) => ({ key: `status-${s.id}`, label: s.name })),
      { key: g.status, label: g.label },
    ])
      .map((sec) => ({ ...sec, items: (buckets.get(sec.key) ?? []).sort(sortByPriorityThenDue) }))
      .filter((g) => g.items.length > 0);
    return { sections: active, collapsedDone: [], collapsedCanceled: canceled };
  }
  // 섹션은 공용 선택지 순서(매우 높음→매우 낮음, WP-886) 그대로 — 팀 보드 그룹과 같은 순서·문구.
  const active = ISSUE_PRIORITY_OPTIONS.map((g) => ({
    key: g.value,
    label: g.label,
    items: open.filter((it) => it.priority === g.value).sort(sortByPriorityThenDue),
  })).filter((g) => g.items.length > 0);
  return { sections: active, collapsedDone: [], collapsedCanceled: canceled };
}
