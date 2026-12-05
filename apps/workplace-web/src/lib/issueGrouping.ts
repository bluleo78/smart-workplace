// 이슈 목록을 group 기준(상태/우선순위/담당자)으로 클라이언트에서 묶는 순수 함수 (#58).
// 보드 뷰와 리스트 뷰가 동일한 그룹 결과를 공유한다.

import {
  ISSUE_PRIORITIES,
  type IssueGroupBy,
  type IssueGroupCountsResponse,
  type IssueListGroupBy,
  type IssuePriority,
  type IssueResponse,
  type IssueStatus,
  SYSTEM_ACTOR_NAME,
} from '../types/issue';
import type { ProjectStatus } from '../types/projectStatus';
import { compareEpicGroups, epicGroupOf, type EpicGroupRef, issueEpicOf } from './epicGroup';
import { ownLookup } from './ownLookup';
import { isEpicOrHiddenRef, parentTitleLabel } from './parentRef';
import { normalizeSingleLine } from './visibleText';

// 하나의 그룹 — key 는 React key·data-testid·droppable id 에 사용, label 은 헤더 표시.
export interface IssueGroup {
  key: string;
  label: string;
  issues: IssueResponse[];
}

/** 이슈 상태 → 표시 라벨. 상태 아이콘(IssueStatusIcon)·보드/리스트 그룹 헤더·드래그 스크린리더 안내·AI 화면 컨텍스트(WP-54)가 같은 문구를 쓰도록 공용으로 둔다. */
export const ISSUE_STATUS_LABEL: Record<IssueStatus, string> = {
  TODO: '할 일',
  IN_PROGRESS: '진행 중',
  DONE: '완료',
  CANCELED: '취소',
};

/** 상태 범주 선택지(할 일→진행 중→완료→취소) — 필터 facet 이 공용으로 쓴다(내 작업·모든 이슈). */
export const ISSUE_STATUS_OPTIONS: { value: IssueStatus; label: string }[] = [
  { value: 'TODO', label: ISSUE_STATUS_LABEL.TODO },
  { value: 'IN_PROGRESS', label: ISSUE_STATUS_LABEL.IN_PROGRESS },
  { value: 'DONE', label: ISSUE_STATUS_LABEL.DONE },
  { value: 'CANCELED', label: ISSUE_STATUS_LABEL.CANCELED },
];

/**
 * 이슈 우선순위 → 표시 라벨. 키 순서 = 표시 순서(매우 높음→높음→보통→낮음→매우 낮음, WP-886) — 그룹 버킷 순서가 이 키 순서를 따른다.
 * ISSUE_PRIORITIES 와 같은 순서로 둔다(issueGrouping.test 가 지킨다).
 */
export const ISSUE_PRIORITY_LABEL: Record<IssuePriority, string> = {
  HIGHEST: '매우 높음',
  HIGH: '높음',
  MID: '보통',
  LOW: '낮음',
  LOWEST: '매우 낮음',
};

/**
 * 우선순위 선택지(매우 높음→매우 낮음) — 상세 select·생성 다이얼로그·필터 facet·행 메뉴·모바일 시트가 모두 이 목록을 쓴다(WP-886).
 * 화면마다 따로 적던 목록이 단계 추가 때 어긋나지 않게 한 곳에서 파생한다.
 */
export const ISSUE_PRIORITY_OPTIONS: { value: IssuePriority; label: string }[] = ISSUE_PRIORITIES.map((p) => ({
  value: p,
  label: ISSUE_PRIORITY_LABEL[p],
}));

/**
 * 타입이 없는 값(AI 제안 payload 등)을 5단계 우선순위로 맞춘다(WP-886). 모르는 값(과거·미래 enum)·비문자열은 보통(MID) — 라벨·아이콘 조회가
 * undefined 로 깨지지 않는다. 타입이 IssuePriority 인 서버 응답에는 쓰지 않는다(서버가 5단계를 보장).
 */
export function toIssuePriority(value: unknown): IssuePriority {
  return typeof value === 'string' && (ISSUE_PRIORITIES as readonly string[]).includes(value) ? (value as IssuePriority) : 'MID';
}

/**
 * 우선순위 정렬 순위 — 매우 높음 0 … 매우 낮음 4(작을수록 먼저). 내 작업·개인 체크리스트 정렬이 공유한다(WP-886).
 * 모르는 값(과거·미래 enum)은 {@link toIssuePriority} 처럼 보통(MID) 순위로 본다 — 맨 앞·맨 뒤로 튀지 않게.
 */
export function priorityRank(priority: string): number {
  return ISSUE_PRIORITIES.indexOf(toIssuePriority(priority));
}

/**
 * 그룹 기준 → 표시 라벨. 필터 바의 그룹 선택 옵션과 AI 화면 컨텍스트가 공유한다.
 * 키 순서 = 필터 바 옵션 순서. cycle(#878)은 서버 구간 그룹이라 groupIssues 대상은 아니지만 라벨은 함께 둔다.
 */
export const ISSUE_GROUP_BY_LABEL: Record<IssueGroupBy, string> = {
  cycle: '사이클',
  status: '상태',
  assignee: '담당자',
  reporter: '보고자',
  priority: '우선순위',
  epic: '에픽',
};

// 라벨 맵 → 순서 고정 버킷 목록(객체 키 삽입 순서 = 버킷 순서).
const toOrder = (labels: Record<string, string>) => Object.entries(labels).map(([key, label]) => ({ key, label }));

// 상태 버킷: enum 순서로 고정, 빈 버킷도 항상 노출(칸반 컬럼 관례).
const STATUS_ORDER: { key: string; label: string }[] = toOrder(ISSUE_STATUS_LABEL);

// 상태 전체 목록(정의 순서) — 시트·드롭다운 등 선택지를 라벨 맵 하나에서 파생한다.
export const ISSUE_STATUSES = Object.keys(ISSUE_STATUS_LABEL) as IssueStatus[];

// 상태 표시 이름 — 프로젝트 상태 이름(응답 statusName, WP-808)이 있으면 그것, 없으면(범주만 아는 곳) 범주 한글 라벨.
// 배지·아이콘 읽기·드래그 스크린리더 안내·AI 화면 컨텍스트가 같은 규칙을 쓴다. 모르는 범주 값은 그대로.
export function statusLabel(status: string, name?: string | null): string {
  return name ?? ownLookup(ISSUE_STATUS_LABEL, status) ?? status;
}

// 우선순위 한글 라벨 — statusLabel 과 같은 규칙. 모르는 값(과거·미래 enum)은 그대로, 프로토타입 키는 ownLookup 으로 거른다.
export function priorityLabel(priority: string): string {
  return ownLookup(ISSUE_PRIORITY_LABEL, priority) ?? priority;
}

// 종료 상태(완료·취소)인지 — 에픽 패널의 종료 배지·드롭 차단 등 종료 판정의 단일 기준.
export function isClosedStatus(status: string): boolean {
  return status === 'DONE' || status === 'CANCELED';
}

// 우선순위 버킷: 매우 높음→매우 낮음 고정 순서(ISSUE_PRIORITY_LABEL 키 순서, WP-886).
const PRIORITY_ORDER: { key: string; label: string }[] = toOrder(ISSUE_PRIORITY_LABEL);

// 직계 부모가 에픽인지만 본다(에픽은 유형 이름이 'EPIC' 인 이슈 — useProjectEpics 와 같은 기준). 하위 태스크의 에픽(할아버지)은
// issueEpicOf 로 읽는다(WP-1692). 데스크톱 부모 칩 숨김 판정 등 직계 기준에 쓴다. 가려진 부모(WP-1038)도 에픽으로 본다.
export function isDirectEpicParent(issue: IssueResponse): boolean {
  return isEpicOrHiddenRef(issue.parent);
}

/**
 * 평탄한 이슈 목록을 그룹 기준으로 묶는다.
 *
 * - status/priority: 고정 버킷 전체를 순서대로 반환(빈 버킷 포함).
 *   status 는 statuses(프로젝트 상태, WP-808)를 주면 statusId 버킷(상태 표시 순서, key = statusId 문자열 — 서버
 *   groupBy=statusId 총계의 key 와 같다). 주지 않으면(프로젝트 횡단 화면·상태 목록 로딩 중) 범주 4버킷.
 * - assignee: 존재하는 담당자 버킷만 이름순 + "미지정" 버킷을 마지막에. 다중 담당자
 *   이슈는 각 담당자 그룹에 모두 등장한다.
 */
export function groupIssues(
  issues: IssueResponse[],
  groupBy: IssueListGroupBy,
  statuses?: readonly ProjectStatus[],
  // 프로젝트 키 → 이름(「모든 이슈」의 project 그룹 머리용, WP-2316) — 다른 그룹 기준에서는 쓰지 않는다.
  projectNames?: ReadonlyMap<string, string>,
  // 「모든 이슈」(WP-2317) — 상태 그룹을 프로젝트 상태 id 가 아니라 상태 이름으로 묶는다(프로젝트마다 id 가 다른 같은 이름 상태를 한 묶음으로).
  statusByName = false,
): IssueGroup[] {
  if (groupBy === 'project') return groupByProject(issues, projectNames);
  if (groupBy === 'status' && statusByName) return groupByStatusName(issues);
  if (groupBy === 'status' && statuses) return groupByProjectStatus(issues, statuses);
  if (groupBy === 'status') {
    return STATUS_ORDER.map((s) => ({
      key: s.key,
      label: s.label,
      issues: issues.filter((it) => it.status === s.key),
    }));
  }
  if (groupBy === 'priority') {
    return PRIORITY_ORDER.map((p) => ({
      key: p.key,
      label: p.label,
      issues: issues.filter((it) => it.priority === p.key),
    }));
  }
  // epic — 에픽 번호 오름차순 버킷, 에픽이 아닌 부모·부모 없음은 마지막 「에픽 없음」.
  // 개수는 로드된 행 기준(무한 스크롤로 증가) — 상태/우선순위 그룹과 같은 방식(별도 집계 API 없음).
  // WP-1038 에픽은 다른 프로젝트에 있을 수 있어 (프로젝트 키, 번호)로 묶는다(epicGroup — 타임라인과 같은 키·순서) — PLAN-3 과 WP-3 이 합쳐지지 않게. 같은 프로젝트 에픽의 그룹 key 는
  // 예전 그대로 `epic-{번호}`, 다른 프로젝트는 `epic-{키}-{번호}`, 가려진 에픽은 한 묶음 `epic-hidden`(「볼 수 없는 에픽」). 순서는 같은 프로젝트 에픽
  // (번호순) → 다른 프로젝트 에픽(키·번호순) → 볼 수 없는 에픽.
  if (groupBy === 'epic') {
    const byEpic = new Map<string, { ref: EpicGroupRef; group: IssueGroup }>();
    const none: IssueResponse[] = [];
    for (const it of issues) {
      // WP-1692 하위 태스크는 스토리의 에픽(parent.epic) 묶음에 든다 — issueEpicOf 가 직계·할아버지를 한 규칙으로 판단.
      const epic = issueEpicOf(it);
      if (!epic) {
        none.push(it);
        continue;
      }
      const ref = epicGroupOf(epic, it.projectKey);
      let entry = byEpic.get(ref.key);
      if (!entry) {
        entry = { ref, group: { key: ref.key, label: parentTitleLabel(epic), issues: [] } };
        byEpic.set(ref.key, entry);
      }
      entry.group.issues.push(it);
    }
    const groups = [...byEpic.values()].sort((a, b) => compareEpicGroups(a.ref, b.ref)).map((e) => e.group);
    if (none.length > 0) groups.push({ key: 'no-epic', label: '에픽 없음', issues: none });
    return groups;
  }
  // reporter — 동적 버킷. 한 이슈는 보고자 한 묶음에만 든다. 보고자 없는 시스템 이슈(reporterId null)는 마지막 「시스템」.
  // 목록 응답에 보고자 요약이 없는 행(권한상 가려짐 등)도 행을 잃지 않게 「알 수 없는 사용자」 묶음으로 남긴다.
  if (groupBy === 'reporter') {
    // 보고자 id → 묶음. id 를 키로 들고 있어 동률 깨기에 key 글자를 다시 풀지 않는다.
    const byReporter = new Map<number, IssueGroup>();
    const system: IssueResponse[] = [];
    for (const it of issues) {
      if (it.reporterId == null) {
        system.push(it);
        continue;
      }
      let g = byReporter.get(it.reporterId);
      if (!g) {
        g = {
          key: `${USER_GROUP_KEYS.reporter.prefix}${it.reporterId}`,
          label: it.reporter?.name ?? '알 수 없는 사용자',
          issues: [],
        };
        byReporter.set(it.reporterId, g);
      }
      g.issues.push(it);
    }
    // 같은 이름 다른 사용자도 묶음 순서가 불러온 순서에 따라 바뀌지 않게 보고자 id(숫자) 순으로 동률을 깬다 — key 글자 비교면 r-10 이 r-9 앞에 온다.
    const rGroups = [...byReporter.entries()]
      .sort(([ia, a], [ib, b]) => a.label.localeCompare(b.label, 'ko') || ia - ib)
      .map(([, g]) => g);
    if (system.length > 0) rGroups.push({ key: USER_GROUP_KEYS.reporter.none, label: SYSTEM_ACTOR_NAME, issues: system });
    return rGroups;
  }
  // assignee — 동적 버킷.
  const buckets = new Map<string, IssueGroup>();
  const unassigned: IssueResponse[] = [];
  for (const it of issues) {
    if (it.assignees.length === 0) {
      unassigned.push(it);
      continue;
    }
    for (const u of it.assignees) {
      const key = `${USER_GROUP_KEYS.assignee.prefix}${u.id}`;
      let g = buckets.get(key);
      if (!g) {
        g = { key, label: u.name, issues: [] };
        buckets.set(key, g);
      }
      g.issues.push(it);
    }
  }
  const groups = [...buckets.values()].sort((a, b) =>
    a.label.localeCompare(b.label, 'ko'),
  );
  if (unassigned.length > 0) {
    groups.push({ key: USER_GROUP_KEYS.assignee.none, label: '미지정', issues: unassigned });
  }
  return groups;
}

/**
 * 프로젝트별 버킷(WP-2316 「모든 이슈」) — 불러온 행이 있는 프로젝트만 묶음이 생기고(빈 묶음 없음) 키 오름차순이다.
 * 서버도 이 그룹에서 프로젝트 키 순으로 준다(allIssuesServerParams) — 다음 쪽 행은 마지막 묶음에 이어지거나 뒤에 새 묶음을 붙일 뿐
 * 앞 묶음 순서를 바꾸지 않는다.
 * 묶음 key = 프로젝트 키(서버 group-counts 의 key 와 같다), 머리 = 「<이름> <키>」 — 이름을 모르면(목록 조회 실패·보관 프로젝트) 키만.
 */
function groupByProject(issues: IssueResponse[], projectNames?: ReadonlyMap<string, string>): IssueGroup[] {
  const buckets = new Map<string, IssueGroup>();
  for (const it of issues) {
    let g = buckets.get(it.projectKey);
    if (!g) {
      const name = projectNames?.get(it.projectKey);
      g = { key: it.projectKey, label: name ? `${name} ${it.projectKey}` : it.projectKey, issues: [] };
      buckets.set(it.projectKey, g);
    }
    g.issues.push(it);
  }
  return [...buckets.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

/**
 * 상태 이름 버킷 비교 키(WP-2317) — 서버 IssueStatuses.statusNameKey(SingleLineTitles.normalize 뒤 소문자)와 같은 규칙.
 * group-counts 의 키와 묶음 key 가 이 값으로 맞는다. 안쪽 공백은 합치지 않는다 — 서버가 합치지 않아 「In  Progress」와 「In Progress」를
 * 다른 묶음으로 세는데 여기서만 합치면 두 묶음 개수가 한 머리에 덮어써진다.
 */
export function statusNameKey(name: string): string {
  return normalizeSingleLine(name).toLowerCase();
}

/**
 * 상태 이름별 버킷(WP-2317 「모든 이슈」) — 같은 이름(대소문자 무시) 상태는 프로젝트가 달라도 한 묶음. 불러온 행이 있는 이름만 묶음이 생기고
 * 순서는 행이 처음 나온 순서다 — 서버가 statusName 정렬(범주 → 소문자 이름)로 주므로 다음 쪽 행은 마지막 묶음에 이어지거나 뒤에 새 묶음을 붙일 뿐
 * 앞 묶음 순서를 바꾸지 않는다. 머리 표기는 서버 총계의 대표 표기와 같게 문자열 순으로 가장 앞선 표기를 쓴다.
 */
function groupByStatusName(issues: IssueResponse[]): IssueGroup[] {
  const buckets = new Map<string, IssueGroup>();
  for (const it of issues) {
    const key = statusNameKey(it.statusName);
    let g = buckets.get(key);
    if (!g) {
      g = { key, label: it.statusName, issues: [] };
      buckets.set(key, g);
    } else if (it.statusName < g.label) {
      g.label = it.statusName;
    }
    g.issues.push(it);
  }
  return [...buckets.values()];
}

/**
 * 프로젝트 상태별 버킷(WP-808) — 받은 상태 목록 순서(서버 표시 순서: 범주 → position)대로 빈 버킷까지 만든다.
 * 목록에 없는 statusId(방금 추가돼 상태 목록 캐시가 아직 옛것 등)는 행을 잃지 않게 이슈의 statusName 으로 버킷을 뒤에 덧붙인다.
 */
function groupByProjectStatus(issues: IssueResponse[], statuses: readonly ProjectStatus[]): IssueGroup[] {
  const buckets = new Map<number, IssueGroup>(
    statuses.map((s) => [s.id, { key: String(s.id), label: s.name, issues: [] }]),
  );
  for (const it of issues) {
    let g = buckets.get(it.statusId);
    if (!g) {
      g = { key: String(it.statusId), label: it.statusName, issues: [] };
      buckets.set(it.statusId, g);
    }
    g.issues.push(it);
  }
  return [...buckets.values()];
}

/**
 * 사용자로 묶는 그룹의 key 규칙 — 묶음 id 앞머리와 「없음」 묶음 key. groupIssues 와 groupCountsByKey 가 함께 읽어
 * 두 곳의 key 가 어긋나 헤더 총계가 빠지는 일을 막는다.
 */
const USER_GROUP_KEYS = {
  assignee: { prefix: 'u-', none: 'unassigned' },
  reporter: { prefix: 'r-', none: 'system' },
} as const;

/**
 * 서버 그룹 총계(WP-472)를 groupIssues 의 그룹 key 로 옮긴 맵 — 헤더가 「불러온 행 수」 대신 정확한 수를 쓴다.
 * 상태(범주 또는 statusId, WP-808)·우선순위는 값 그대로, 담당자는 `u-{id}`, 담당자 없음(null)은 `unassigned`, 보고자는 `r-{id}`, 보고자 없음(null)은 `system`.
 */
export function groupCountsByKey(res: IssueGroupCountsResponse | undefined, statusByName = false): ReadonlyMap<string, number> {
  const out = new Map<string, number>();
  for (const g of res?.groups ?? []) {
    const by = res!.groupBy;
    const userKeys = by === 'assignee' || by === 'reporter' ? USER_GROUP_KEYS[by] : undefined;
    const key = userKeys ? (g.key == null ? userKeys.none : `${userKeys.prefix}${g.key}`) : (g.key ?? '');
    // 모든 이슈의 상태 총계(WP-2317)는 키가 상태 이름(대표 표기)이라 묶음 key(statusNameKey)로 옮긴다.
    out.set(statusByName && by === 'status' ? statusNameKey(key) : key, g.count);
  }
  return out;
}
