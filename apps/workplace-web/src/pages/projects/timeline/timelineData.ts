// 이슈/사이클/마일스톤 응답을 TimelineGantt 가 소비하는 모델로 변환하는 순수 함수 모음.
// 네트워크/상태와 분리해 vitest 로 검증한다.

import { addDays, addMonths, differenceInCalendarDays, differenceInCalendarMonths, endOfQuarter, format, getDaysInMonth, isValid, parseISO, startOfMonth, startOfQuarter, startOfWeek, subMonths } from 'date-fns';

import { CLOSED_ISSUE_STATUSES } from '@/lib/closedHiding';
import { epicColorToken } from '@/lib/epicColor';
import { compareEpicGroups, epicGroupKey, epicGroupOf, type EpicGroupRef, issueEpicOf } from '@/lib/epicGroup';
import { formatDateOnlyMonthDay, kstDayRelative } from '@/lib/formatters';
import { formatIssueKey } from '@/lib/issueKey';
import { isHiddenParent } from '@/lib/parentRef';
import type { CycleResponse } from '@/types/cycle';
import type { IssueResponse, IssueStatus, ParentRef } from '@/types/issue';
import type { MilestoneResponse } from '@/types/milestone';
import type { VersionResponse } from '@/types/version';

import type {
  CycleScope,
  DateSpan,
  PeriodParam,
  TimelineBar,
  TimelineCycleBand,
  TimelineDependencyEdge,
  TimelineEpicGroup,
  TimelineMilestoneMarker,
  TimelinePeriod,
  TimelineVersionMarker,
  TimelineViewOptions,
  TimelineZoom,
} from './timelineTypes';

/** 시작/종료 날짜가 모두 있는 사이클만 밴드로 변환. */
export function cyclesToBands(cycles: CycleResponse[]): TimelineCycleBand[] {
  return cycles
    .filter((c): c is CycleResponse & { startDate: string; endDate: string } =>
      Boolean(c.startDate && c.endDate),
    )
    .map((c) => ({ id: c.id, name: c.name, startDate: c.startDate, endDate: c.endDate }));
}

/**
 * 이름 순서(WP-1027) — 숫자를 값으로 비교해 v0.9.9 < v0.9.10. 같은 날짜 묶음 칩이 마지막 이름을 대표로 보이므로
 * 버전·마일스톤 레인이 같은 규칙을 쓴다.
 */
function compareLaneName(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true });
}

/** 마일스톤 목록을 간트 마커로 변환 — 마감일 오름차순(같은 날은 이름·id)으로 돌려 레인 배치·묶음이 결정적이게 한다(WP-1027). */
export function milestonesToMarkers(milestones: MilestoneResponse[]): TimelineMilestoneMarker[] {
  return milestones
    .map((m) => ({ id: m.id, name: m.name, dueDate: m.dueDate }))
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || compareLaneName(a.name, b.name) || a.id - b.id);
}

/**
 * 버전 목록을 간트 ▲ 마커로 변환(WP-888) — 출시일이 있는 미출시·출시됨만(날짜 없음·보관은 그리지 않는다).
 * 날짜 오름차순(같은 날은 이름·id)으로 돌려 겹침 배치가 마일스톤처럼 결정적이게 한다.
 */
export function versionsToMarkers(
  versions: Pick<VersionResponse, 'id' | 'name' | 'releaseDate' | 'status'>[],
): TimelineVersionMarker[] {
  const out: TimelineVersionMarker[] = [];
  for (const v of versions) {
    if (!v.releaseDate || v.status === 'ARCHIVED') continue;
    out.push({ id: v.id, name: v.name, date: v.releaseDate, status: v.status });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || compareLaneName(a.name, b.name) || a.id - b.id);
}

/**
 * 모바일 버전 시트 구역 — 예정(미출시)은 가까운 날짜부터, 출시됨은 최신부터. 다른 서비스(Jira·GitHub·App Store)처럼
 * 「다음 출시」와 「방금 나간 버전」이 시트 맨 위에 오게 한다 — 오래된 순 한 줄이면 릴리스가 잦을 때 둘 다 맨 아래에 묻혔다.
 * 입력(versionsToMarkers)은 날짜 → 이름 오름차순이라 출시됨은 뒤집기만 한다.
 */
export function versionSheetSections(versions: TimelineVersionMarker[]): {
  upcoming: TimelineVersionMarker[];
  released: TimelineVersionMarker[];
} {
  return {
    upcoming: versions.filter((v) => v.status !== 'RELEASED'),
    released: versions.filter((v) => v.status === 'RELEASED').reverse(),
  };
}

/**
 * 버전 시트 날짜 — 오늘·어제는 말로, 그 밖은 「10월 17일」(올해가 아니면 연도까지). 오늘·어제·올해 판정은 개요 카드·날짜
 * 묶음 이름과 같은 KST 달력(kstDayRelative·formatDateOnlyMonthDay)으로 한다.
 */
export function versionSheetDateLabel(date: string, now: Date = new Date()): string {
  const [y, m, d] = date.split('-').map(Number);
  const rel = kstDayRelative({ y, m, d, h: 0, min: 0 }, now);
  if (rel) return rel === 'today' ? '오늘' : '어제';
  return formatDateOnlyMonthDay(date, now);
}

/** 레인 칩 묶음(WP-1027) — 같은 날짜의 마일스톤·버전을 칩 하나로 그리기 위한 단위. */
export interface LaneChipGroup<T> {
  /** 묶음 날짜 yyyy-MM-dd — 칩의 X 와 키(묶음이면 가장 늦은 날짜). */
  date: string;
  /** 묶음의 항목들(날짜순, 같은 날짜는 입력 순서 유지) — 날짜 묶음이면 그 날짜, 화면 묶음(WP-1047)이면 여러 날짜. */
  items: T[];
}

/**
 * 날짜가 같은 항목을 하나로 묶는다(WP-1027) — 같은 날짜 칩을 겹침 피하기로 옆으로 밀면 뒤 칩이 다른 날짜에 있는 것처럼
 * 읽히므로, 같은 날짜는 칩 하나(그 날짜 점선 위)로 그린다. 입력이 날짜순이면 묶음도 날짜순이다.
 */
export function groupLaneChipsByDate<T>(items: T[], dateOf: (item: T) => string): LaneChipGroup<T>[] {
  const groups: LaneChipGroup<T>[] = [];
  const byDate = new Map<string, LaneChipGroup<T>>();
  for (const item of items) {
    const date = dateOf(item);
    let group = byDate.get(date);
    if (!group) {
      group = { date, items: [] };
      byDate.set(date, group);
      groups.push(group);
    }
    group.items.push(item);
  }
  return groups;
}

/** 화면에서 가까워 하나로 묶인 레인 칩(WP-1047) — 칩은 가장 늦은 날짜(date) 위에 서고, 목록 머리말은 firstDate~date 를 보인다. */
export interface LaneChipCluster<T> extends LaneChipGroup<T> {
  /** 묶음의 가장 이른 날짜 — 하나짜리면 date 와 같다. */
  firstDate: string;
}

/**
 * 날짜 묶음(groupLaneChipsByDate)을 지금 보기의 하루 폭으로 다시 묶는다(WP-1047) — 날짜마다 칩을 두면 하루 폭이 칩 폭보다
 * 좁은 주·월 보기에서 칩이 겹치고, 겹침 피하기로 뒤 칩이 오른쪽으로 줄줄이 밀려 다른 날짜로 읽혔다.
 *
 * 칩은 묶음의 가장 늦은 날짜 위에 서므로 두 가지를 함께 지킨다.
 * - 묶음 범위(첫 날짜 ~ 칩 날짜)는 칩 폭(minGapPx) 안으로 끊는다 — 일 보기에서 매일 나간 릴리스도 2~3일씩 나뉜다.
 *   앞 날짜와의 간격만 보고 이어 붙이면 매일 릴리스가 일 보기에서도 칩 하나로 뭉쳤다(사용자 결정: 시안 B).
 * - 칩 날짜끼리는 칩 폭 이상 떨어뜨린다 — 묶음을 닫으려는데 칩 날짜가 앞 칩과 너무 가까우면, 다음 날짜를 더 받아 칩 날짜를
 *   뒤로 옮기거나 앞 묶음에 합친다. 둘 중 묶음 범위가 덜 넓어지는 쪽을 고른다 — 늘 앞으로만 받으면 다음 릴리스가 몇 주 뒤일 때
 *   칩이 그 먼 날짜에 서서 가까운 점들 위에 칩이 없었고, 늘 앞 묶음에 합치면 고르지 않은 날짜에서 합치기가 끝없이 이어졌다.
 *   그래서 칩이 밀리지 않고 늘 제 날짜에 선다.
 */
export function clusterLaneGroups<T>(
  groups: LaneChipGroup<T>[],
  pxPerDay: number,
  minGapPx: number,
): LaneChipCluster<T>[] {
  if (!groups.length) return [];
  // 날짜를 한 번만 화면 X(px)로 바꿔 둔다 — 비교는 숫자로만 한다.
  const origin = parseISO(groups[0].date);
  const xs = new Map(groups.map((g) => [g.date, differenceInCalendarDays(parseISO(g.date), origin) * pxPerDay]));
  const gap = (from: string, to: string) => xs.get(to)! - xs.get(from)!;
  /** 뒤 묶음(또는 날짜 묶음)을 앞 묶음에 붙인다 — 칩 날짜는 뒤의 날짜로 옮겨진다. */
  const absorb = (into: LaneChipCluster<T>, from: LaneChipGroup<T>) => {
    into.date = from.date;
    into.items.push(...from.items);
  };
  const clusters: LaneChipCluster<T>[] = [];
  // 칩 날짜가 앞 칩과 칩 폭 이상 떨어졌는가 — 첫 묶음은 앞 칩이 없다.
  const anchoredApart = (c: LaneChipCluster<T>) => {
    const prev = clusters[clusters.length - 1];
    return !prev || gap(prev.date, c.date) >= minGapPx;
  };
  let cur: LaneChipCluster<T> | null = null;
  for (const group of groups) {
    if (cur && gap(cur.firstDate, group.date) < minGapPx) {
      absorb(cur, group);
      continue;
    }
    if (cur && !anchoredApart(cur)) {
      const prev = clusters[clusters.length - 1];
      // 다음 날짜를 받으면 범위가 cur.firstDate~group, 앞 묶음에 합치면 prev.firstDate~cur — 덜 넓은 쪽.
      if (gap(cur.firstDate, group.date) <= gap(prev.firstDate, cur.date)) {
        absorb(cur, group);
        continue;
      }
      absorb(prev, cur);
      cur = null;
    }
    if (cur) clusters.push(cur);
    cur = { date: group.date, firstDate: group.date, items: [...group.items] };
  }
  if (!cur) return clusters;
  // 마지막 묶음의 칩 날짜가 앞 칩과 끝내 가까우면 앞 묶음에 합친다 — 앞 칩 날짜가 뒤로 옮겨질 뿐이라 그 앞과의 간격은 넓어진다.
  if (anchoredApart(cur)) clusters.push(cur);
  else absorb(clusters[clusters.length - 1], cur);
  return clusters;
}

/**
 * 묶음 칩 문구(WP-1027) — 하나면 그 이름, 여럿이면 마지막 이름에 나머지 개수(「v0.9.25 +1」, 「v0.9.25 +2」).
 * 대표 이름과 「+N」을 나눠 돌려 칩이 이름만 말줄임하고 「+N」은 늘 보이게 한다.
 * 칩 폭이 항목 수와 상관없이 짧게 유지되도록 늘 이름 하나만 보인다(사용자 결정). 마지막을 보이는 것은 같은 날 이름순
 * (숫자 값 비교 — compareLaneName)으로 가장 뒤(대개 가장 새 버전)가 대표이기 때문이다. 전체 이름은 칩을 누른 목록에 있다.
 */
export function laneGroupLabelParts(names: string[]): { name: string; rest: string } {
  if (names.length <= 1) return { name: names[0] ?? '', rest: '' };
  return { name: names[names.length - 1], rest: `+${names.length - 1}` };
}

/**
 * 의존 엣지 중 양끝 이슈가 모두 타임라인 막대(bars)에 존재하는 것만 남긴다 —
 * 일정 미정/CANCELED 이슈로의 화살표는 SVAR 가 렌더할 노드가 없어 제외해야 한다.
 */
export function filterRenderableDependencies(
  edges: TimelineDependencyEdge[],
  bars: TimelineBar[],
): TimelineDependencyEdge[] {
  const barIssueNumbers = new Set(bars.map((b) => b.issueNumber));
  return edges.filter(
    (e) => barIssueNumbers.has(e.fromIssueNumber) && barIssueNumbers.has(e.toIssueNumber),
  );
}

/**
 * 일정 미정 이슈를 타임라인에 배치할 때 보낼 날짜 — 기본은 오늘부터 7일.
 * 시작일이 이미 있으면(마감만 비어 미정) 그 시작일은 건드리지 않고 시작일 +7일을 마감으로만 채운다
 * (WP-483 — 전에는 기존 시작일을 오늘로 말없이 덮어썼다). 이때는 startDate 를 보내지 않아 이력에도 남지 않는다.
 */
export function defaultScheduleRange(
  today: Date,
  existingStart?: string | null,
): { startDate?: string; dueDate: string } {
  if (existingStart) {
    return { dueDate: format(addDays(parseISO(existingStart), 7), 'yyyy-MM-dd') };
  }
  return {
    startDate: format(today, 'yyyy-MM-dd'),
    dueDate: format(addDays(today, 7), 'yyyy-MM-dd'),
  };
}

/** yyyy-MM-dd 두 날짜의 일수 차(b - a). */
const dayDiff = (a: string, b: string) => differenceInCalendarDays(parseISO(b), parseISO(a));

/**
 * 에픽 막대(range) 기준 얇은 막대(rollup)의 기하 — 모두 % (WP-249).
 * - left/width: 에픽 막대 폭 대비 얇은 막대의 위치·폭. 앞으로 넘치면 left 가 음수, 뒤로 넘치면 left+width > 100.
 * - inStart/inEnd: 얇은 막대 폭 대비 에픽 기간 안쪽 구간. 이 밖은 초과 구간(빨강). 겹침이 없으면 inStart = inEnd.
 * 막대는 마감일 당일을 포함하므로(끝 = due + 1일) 일수에 1 을 더한다.
 */
export function rollupOverlay(
  range: DateSpan,
  rollup: DateSpan,
): { left: number; width: number; inStart: number; inEnd: number } {
  // 최소 1일 — 하위 롤업은 이슈별 start/due 를 따로 모아(min/max) 뒤집힐 수 있어 0·음수 나눗셈을 막는다.
  const epicDays = Math.max(1, dayDiff(range.start, range.due) + 1);
  const rollupDays = Math.max(1, dayDiff(rollup.start, rollup.due) + 1);
  const offset = dayDiff(range.start, rollup.start); // 에픽 시작 → 얇은 막대 시작
  const pct = (days: number, of: number) => (days / of) * 100;
  const clamp = (v: number) => Math.min(rollupDays, Math.max(0, v));
  const inStart = clamp(-offset); // 얇은 막대 안에서 에픽 시작 위치
  const inEnd = Math.max(inStart, clamp(epicDays - offset)); // 얇은 막대 안에서 에픽 끝 위치
  return {
    left: pct(offset, epicDays),
    width: pct(rollupDays, epicDays),
    inStart: pct(inStart, rollupDays),
    inEnd: pct(inEnd, rollupDays),
  };
}

/** 에픽 없는 이슈를 담는 가상 그룹의 키 — 간트 키보드 탐색도 이 그룹을 가려낸다(WP-3152). */
export const NO_EPIC_KEY = 'no-epic';

// 간트에서 그룹(에픽) 행의 task id 접두 — 숫자 이슈 번호와 겹치지 않게 한다.
const GROUP_ID_PREFIX = 'group-';

/** group key → 그룹 task id. */
export const groupTaskId = (key: string) => `${GROUP_ID_PREFIX}${key}`;

/** 그룹 행의 task id 인가. */
export const isGroupTaskId = (id: unknown): id is string => typeof id === 'string' && id.startsWith(GROUP_ID_PREFIX);

/** 그룹 task id → group key. 막대 없는 에픽 요약(range=null)은 id 에 '-nobar' 접미사가 붙으므로 제거한다. */
export const groupKeyFromTaskId = (id: string) => id.slice(GROUP_ID_PREFIX.length).replace(/-nobar$/, '');

/**
 * 이슈의 부모 에픽 묶음(WP-1039) — 같은 프로젝트 에픽은 번호로, 다른 프로젝트 에픽은 (키, 번호)로 묶는다(이슈 목록 에픽 그룹과 같은 키·순서, epicGroup).
 * 「이 이슈의 에픽」은 목록과 같은 issueEpicOf 로 판단한다(WP-1692). 가려진 에픽(볼 수 없는 에픽)은 번호·키가 없어 타임라인에선 묶지 않으므로 null(「에픽 없음」), 에픽이 없어도 null.
 */
function timelineEpicOf(i: Pick<IssueResponse, 'parent' | 'projectKey'>): EpicGroupRef | null {
  return epicGroupRefOf(issueEpicOf(i), i.projectKey);
}

/** 이미 구한 에픽(issueEpicOf)을 타임라인 묶음 ref 로 — 가려진 에픽·에픽 없음은 null. */
function epicGroupRefOf(epic: ParentRef | null, projectKey: string): EpicGroupRef | null {
  if (epic == null || isHiddenParent(epic)) return null;
  return epicGroupOf(epic, projectKey);
}

/** 그룹 제목 — 다른 프로젝트 에픽은 어느 프로젝트 에픽인지 알 수 있게 키를 앞에 붙인다(WP-1039). */
const epicTitleOf = (ref: EpicGroupRef, title: string) => (ref.projectKey ? `${formatIssueKey(ref.projectKey, ref.number)} ${title}` : title);

/**
 * 이슈를 에픽 묶음으로 나눈다 — 간트(groupTimelineIssues)·모바일 아젠다(buildAgendaSections)·기간 거름(prepareTimelineIssues)이 같은 규칙을 쓴다.
 * 응답의 에픽(늘 이 프로젝트 에픽)은 자기 묶음을, 하위는 부모 에픽 묶음에 든다. 응답에 에픽 행이 없는 묶음(필터로 빠진 에픽·다른 프로젝트 에픽,
 * WP-1039)은 하위의 부모 요약으로 합성한다. refs 는 처음 만난 순서(응답 에픽 → 하위로만 보이는 묶음), 에픽 없는 이슈는 loose.
 */
function bucketByEpic<T extends TimelineIssue>(issues: T[]) {
  const epicByKey = new Map<string, T>();
  const refs = new Map<string, EpicGroupRef>();
  for (const e of issues) {
    if (e.type?.name !== 'EPIC') continue;
    const ref = epicGroupOf({ number: e.number }, e.projectKey);
    epicByKey.set(ref.key, e);
    refs.set(ref.key, ref);
  }
  const children = new Map<string, T[]>();
  const loose: T[] = [];
  for (const i of issues) {
    if (i.type?.name === 'EPIC') continue;
    const ref = timelineEpicOf(i);
    if (!ref) {
      loose.push(i);
      continue;
    }
    // 매번 배열을 복사하지 않고 같은 배열에 push.
    const list = children.get(ref.key) ?? [];
    list.push(i);
    children.set(ref.key, list);
    if (!refs.has(ref.key)) refs.set(ref.key, ref);
  }
  return { epicByKey, refs, children, loose };
}

/** IssueResponse → TimelineBar 변환 (dueDate 필수 — 호출부가 사전에 필터링). */
function toBar(issue: TimelineIssue): TimelineBar {
  return {
    issueNumber: issue.number,
    issueKey: formatIssueKey(issue.projectKey, issue.number),
    title: issue.title,
    start: issue.startDate,
    due: issue.dueDate!,
    status: issue.status,
    ...(issue.formerEpicTitle ? { formerEpicTitle: issue.formerEpicTitle } : {}),
  };
}

/** yyyy-MM-dd 오름차순, 없는 쪽(null)은 뒤로. */
function compareNullableDate(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a == null) return 1;
  if (b == null) return -1;
  return a < b ? -1 : 1;
}

/**
 * 묶음 안 막대 순서(WP-1330) — 시작일(없으면 마감일 하루 막대라 마감일) 오름차순 → 마감일 오름차순 → 이슈 번호.
 * API 순서(번호·정렬 기준 제각각)로 두면 사이클 안 일의 흐름이 위아래로 뒤섞여 읽혔다. 묶음 순서 자체는 compareEpicGroups 그대로.
 */
export function compareBarsBySchedule(a: TimelineBar, b: TimelineBar): number {
  return (
    compareNullableDate(a.start ?? a.due, b.start ?? b.due) || compareNullableDate(a.due, b.due) || a.issueNumber - b.issueNumber
  );
}

/**
 * 막대 목록의 min-start(없으면 due) ~ max-due 롤업 range 계산 (#662).
 * 에픽 그룹과 no-epic 그룹이 동일한 규칙을 쓴다 — bars 가 비어 있으면 null.
 */
function rollupRange(bars: TimelineBar[]): DateSpan | null {
  if (bars.length === 0) return null;
  const starts = bars.map((b) => b.start ?? b.due);
  const dues = bars.map((b) => b.due);
  return { start: starts.reduce((a, b) => (a < b ? a : b)), due: dues.reduce((a, b) => (a > b ? a : b)) };
}

/** 화면 거름을 거친 이슈 — 취소된 에픽에서 「에픽 없음」으로 옮겨진 이슈는 원래 에픽 제목을 싣는다(WP-247). */
export type TimelineIssue = IssueResponse & { formerEpicTitle?: string };

/** 이슈의 날짜 구간 — 한쪽만 있으면 그날 하루, 뒤집혀 있으면 바로잡는다. 둘 다 없으면 null. */
function spanOf(start: string | null, due: string | null): DateSpan | null {
  const s = start ?? due;
  const e = due ?? start;
  if (!s || !e) return null;
  return s <= e ? { start: s, due: e } : { start: e, due: s };
}
const overlaps = (span: DateSpan, p: { from: string; to: string }) => span.start <= p.to && span.due >= p.from;

/** 이슈가 사이클 소속 거름(WP-1330)에 맞는지 — cycles 면 그 사이클 중 하나에 들었는지, none 이면 사이클이 하나도 없는지. */
function inCycleScope(issue: Pick<IssueResponse, 'cycles'>, scope: CycleScope): boolean {
  const cycles = issue.cycles ?? [];
  return scope.kind === 'none' ? cycles.length === 0 : cycles.some((c) => scope.ids.includes(c.id));
}

/**
 * 실제로 쓸 사이클 소속 거름(WP-1330) — 받은 이슈 중 `cycles` 필드를 실은 이슈가 하나도 없으면(구버전 서버 응답) 소속을 알 수 없으니
 * null 로 돌려 예전처럼 날짜 겹침으로 거른다. 빈 배열은 「사이클 없음」이라는 값이라 필드가 있는 것으로 본다.
 * 거름·빈 상태 문구·간트 축이 같은 판정을 쓴다.
 */
export function effectiveCycleScope(
  issues: Pick<IssueResponse, 'cycles'>[],
  scope: CycleScope | null | undefined,
): CycleScope | null {
  if (!scope) return null;
  return issues.some((i) => i.cycles !== undefined) ? scope : null;
}

/**
 * 사이클 소속으로 거른다(WP-1330). 에픽이 아닌 이슈는 자기 소속으로 거른다. 날짜는 보지 않는다 — 소속이 맞으면 날짜 없는 이슈도
 * 「일정 미정」·에픽 아래에 그대로 남는다. 에픽(묶음)은:
 * - 사이클 선택지(cycles): 에픽 자신이 그 사이클에 들었거나, 소속이 맞는 하위가 하나라도 있으면 보인다.
 * - 「사이클 없음」(none): 에픽 자신에 사이클이 없고, 하위가 아예 없거나 사이클 없는 하위가 하나라도 있으면 보인다
 *   (사이클에 든 하위만 있는 에픽은 그 사이클 쪽 일이라 뺀다). 하위는 위 규칙대로 따로 거른다.
 */
function filterByCycleScope(issues: TimelineIssue[], scope: CycleScope): TimelineIssue[] {
  const kept = new Set(issues.filter((i) => i.type?.name !== 'EPIC' && inCycleScope(i, scope)));
  const { children } = bucketByEpic(issues);
  const keepEpic = (epic: TimelineIssue): boolean => {
    const kids = children.get(epicGroupKey(epic.number)) ?? [];
    const keptKid = kids.some((k) => kept.has(k));
    return scope.kind === 'cycles'
      ? inCycleScope(epic, scope) || keptKid
      : inCycleScope(epic, scope) && (kids.length === 0 || keptKid);
  };
  return issues.filter((i) => (i.type?.name === 'EPIC' ? keepEpic(i) : kept.has(i)));
}

/** 기간 빈 상태 문구(WP-247·WP-1330) — 사이클 선택지·「사이클 없음」은 사이클 문구로. 간트·아젠다 공용. */
export function periodEmptyCopy(scope: CycleScope | null): { title: string; description: string } {
  if (!scope) return { title: '이 기간에 걸친 이슈가 없습니다', description: '기간을 「전체」로 바꿔 보세요' };
  if (scope.kind === 'none') return { title: '사이클에 속하지 않은 이슈가 없습니다', description: '다른 사이클이나 「전체」를 골라 보세요' };
  return { title: '이 사이클에 속한 이슈가 없습니다', description: '다른 사이클이나 「전체」를 골라 보세요' };
}

/**
 * 에픽 진행률(%) — 하위 이슈 중 완료 비율. 하위가 없으면 0. 에픽 막대 안쪽 채움 폭(--epic-progress)에 쓴다(WP-2201).
 */
export function epicProgressPercent(group: { total: number; done: number }): number {
  if (group.total <= 0) return 0;
  return Math.round((group.done / group.total) * 100);
}

/**
 * 에픽 지연 여부(WP-2201) — 에픽이 DONE·CANCELED 가 아니고, 하위가 전부 완료된 상태도 아니며, 막대 마감일이 오늘보다 이전이면 지연.
 * 날짜는 yyyy-MM-dd 문자열로 비교해 시간대·시각 영향이 없고, 마감이 오늘이면 아직 지연이 아니다.
 */
export function isEpicDelayed(
  group: { status?: string | null; range: { due?: string | null } | null; total: number; done: number },
  today: Date,
): boolean {
  if (group.status === 'DONE' || group.status === 'CANCELED') return false;
  if (group.total > 0 && group.done >= group.total) return false;
  const due = group.range?.due;
  if (!due) return false;
  return due < format(today, 'yyyy-MM-dd');
}

/** 에픽 자체 기간 — 마감일이 있을 때만(시작일이 없거나 마감일보다 늦으면 마감일 하루), 없으면 null(WP-248). 간트·아젠다 공용. */
function epicOwnRange(epic: Pick<IssueResponse, 'startDate' | 'dueDate'>): DateSpan | null {
  if (!epic.dueDate) return null;
  return { start: epic.startDate && epic.startDate <= epic.dueDate ? epic.startDate : epic.dueDate, due: epic.dueDate };
}

/**
 * 에픽 묶음 색 토큰(WP-1017) — 응답에 에픽이 있으면 그 에픽 색(없으면 유형 색), 필터로 에픽 행이 빠진 합성 묶음은 하위가 실어 온 부모 요약 색
 * (서버가 부모 요약 유형 색에 에픽 색을 싣는다). 간트 막대와 모바일 아젠다가 같은 규칙을 쓴다.
 */
function groupColorToken(epic: IssueResponse | null | undefined, kids: IssueResponse[]): string | undefined {
  return epic ? epicColorToken(epic) : kids[0]?.parent?.type?.colorToken;
}

/**
 * 에픽 진행률 — 응답에 에픽이 있으면 서버 집계, 필터로 빠져 합성한 에픽이면 보이는 하위 기준. 간트·아젠다 공용.
 * 합성 쪽도 서버 집계(WP-243)처럼 완료·취소 하위를 완료로 센다 — DONE 만 세면 같은 에픽이 이슈 상세 2/2, 타임라인 1/2 로 갈렸다(WP-688).
 */
function epicProgress(epic: IssueResponse | null | undefined, kids: IssueResponse[]): { done: number; total: number } {
  return epic
    ? { done: epic.childDoneCount, total: epic.childCount }
    : { done: kids.filter((k) => CLOSED_ISSUE_STATUSES.has(k.status)).length, total: kids.length };
}

/**
 * 하위 실제 범위 — 하위 날짜(시작·마감) 전체의 최소 ~ 최대. 날짜 있는 하위가 없으면 null.
 * 시작 > 마감인 잘못된 데이터도 뒤집히지 않는다. 아젠다 얇은 막대·머리 행 날짜(WP-251)용.
 * 조회 기간 거름은 간트 막대와 맞추려고 이것 대신 마감일 있는 하위만의 rollupRange 를 쓴다(WP-247).
 */
function childDateSpan(kids: Pick<IssueResponse, 'startDate' | 'dueDate'>[]): DateSpan | null {
  const dates = kids.flatMap((k) => [k.startDate, k.dueDate]).filter((d): d is string => d != null).sort();
  return dates.length > 0 ? { start: dates[0], due: dates[dates.length - 1] } : null;
}

/** 두 날짜 구간의 겹침 — 없으면 null. */
function intersectSpan(a: DateSpan, b: DateSpan): DateSpan | null {
  const start = a.start > b.start ? a.start : b.start;
  const due = a.due < b.due ? a.due : b.due;
  return start <= due ? { start, due } : null;
}

/**
 * 타임라인에 올릴 이슈 — 간트(groupTimelineIssues)와 모바일 아젠다(buildAgendaSections)가 같은 규칙을 쓴다.
 * 1) 상태: SUBTASK 제외. 취소 이슈·취소 에픽은 「취소」 상태 필터(includeCanceled)일 때만 남긴다.
 *    취소된 에픽의 할 일·진행 중 하위는 부모를 떼어 「에픽 없음」으로 옮기고(formerEpicTitle), 완료·취소 하위는
 *    「취소」 필터면 (보이는) 취소 에픽 아래 그대로 두고, 아니면 숨긴다. 필터로 취소 에픽 행이 응답에 없어도 하위의
 *    parent.status 가 CANCELED 면 같은 규칙을 적용한다(「취소」 필터의 완료·취소 하위는 부모 요약으로 합성한 묶음 아래 남는다).
 * 2) 기간(period): 에픽은 간트 막대와 같은 정의로 판단한다 — 자체 기간(epicOwnRange) 또는 마감일 있는 하위 롤업
 *    (rollupRange — 간트 range/얇은 막대와 같은 min(start ?? due) ~ max(due))이 겹치면 하위 전부와 함께 보인다(일정 초과 하위도 보이게).
 *    에픽 없는 이슈는 자기 구간으로. 마감일이 없는 이슈(간트에선 막대 없이 「일정 미정」)와 막대가 없는 에픽은 거르지 않는다.
 * 3) 사이클 소속(cycleScope, WP-1330): 있으면 2) 대신 소속으로 거른다(filterByCycleScope) — 사이클 선택지·「사이클 없음」.
 */
export function prepareTimelineIssues(
  issues: IssueResponse[],
  { includeCanceled = false, period = null, cycleScope = null }: TimelineViewOptions = {},
): TimelineIssue[] {
  const canceledEpics = new Map(
    issues.filter((i) => i.type?.name === 'EPIC' && i.status === 'CANCELED').map((i) => [epicGroupKey(i.number), i.title]),
  );
  const byStatus: TimelineIssue[] = [];
  for (const i of issues) {
    // WP-1692: 하위 태스크는 parent.epic 이 있어도 타임라인에서 제외한다.
    if (i.type?.name === 'SUBTASK') continue;
    // 취소 에픽 하위 판정 — 응답의 취소 에픽 우선, 필터로 에픽 행이 빠졌으면(다른 프로젝트 에픽은 늘) 하위의 에픽 요약 status 로 판단한다(WP-247).
    const epic = issueEpicOf(i);
    const ref = epicGroupRefOf(epic, i.projectKey);
    const canceledParent =
      ref && epic
        ? (canceledEpics.get(ref.key) ?? (epic.status === 'CANCELED' ? epic.title : undefined))
        : undefined;
    if (canceledParent !== undefined) {
      if (i.status === 'TODO' || i.status === 'IN_PROGRESS') byStatus.push({ ...i, parent: null, formerEpicTitle: canceledParent });
      // 완료·취소 하위 — 「취소」 필터로 취소 에픽이 보일 때는 그 아래 하위로 둔다.
      else if (includeCanceled) byStatus.push(i);
      continue;
    }
    if (i.status === 'CANCELED' && !includeCanceled) continue;
    byStatus.push(i);
  }
  // 사이클 선택지(WP-1330) — 날짜 겹침 대신 소속으로 거른다(기간은 간트 축 맞춤용일 뿐이라 여기서 다시 보지 않는다).
  // cycles 필드가 없는 응답(구버전 서버)은 소속을 알 수 없어 날짜로 거른다(effectiveCycleScope).
  const scope = effectiveCycleScope(issues, cycleScope);
  if (scope) return filterByCycleScope(byStatus, scope);
  if (!period) return byStatus;

  // 에픽 묶음 키 → 에픽·하위(응답에 에픽이 없는 합성 묶음·다른 프로젝트 에픽 묶음 포함).
  const { epicByKey, refs, children: kidsOf } = bucketByEpic(byStatus);
  const visibleEpics = new Set<string>();
  for (const num of refs.keys()) {
    const epic = epicByKey.get(num);
    // 에픽 기간 = 간트 막대(groupTimelineIssues 의 range)와 같은 정의 — 막대는 기간 안인데 거름에서 빠지는 어긋남을 막는다(WP-247 코멘트, WP-248).
    // 여기에 마감일 있는 하위 롤업(간트 rollupRange — WP-249 얇은 막대와 같은 정의)을 더해 range ∪ rollup 과 겹치면 보인다 —
    // 에픽 기간이 지났어도 남은 하위가 조회 기간에 걸치면 보이게. 마감일 없는 하위는 간트에 막대가 없어 판단에 넣지 않는다.
    const own = epic ? epicOwnRange(epic) : null;
    const rollup = rollupRange((kidsOf.get(num) ?? []).filter((k) => k.dueDate).map(toBar));
    // 마감일도 마감일 있는 하위도 없으면(시작일만 있는 에픽 포함) 간트에 막대가 없다 — 「일정 미정」처럼 기간과 무관하게 남긴다.
    const undated = !own && !rollup;
    if (undated || (own && overlaps(own, period)) || (rollup && overlaps(rollup, period))) visibleEpics.add(num);
  }
  return byStatus.filter((i) => {
    if (i.type?.name === 'EPIC') return visibleEpics.has(epicGroupKey(i.number));
    const ref = timelineEpicOf(i);
    if (ref) return visibleEpics.has(ref.key);
    // 마감일 없는 이슈는 간트에서 「일정 미정」(막대는 dueDate 필수) — 기간과 무관하게 남긴다.
    if (!i.dueDate) return true;
    return overlaps(spanOf(i.startDate, i.dueDate)!, period);
  });
}

/**
 * 이슈를 에픽 트리 구조로 그룹핑 (#649).
 * - EPIC 유형 → 그룹 행, 하위 이슈는 parent(EPIC) 기준으로 소속. 에픽 없는 이슈는 no-epic 가상 그룹(맨 뒤).
 * - SUBTASK 는 계획 단위가 아니므로 전면 제외. 상태·기간 거름은 prepareTimelineIssues(WP-247).
 * - range: 에픽 자체 기간(마감일이 있을 때, 시작일 없으면 마감일 하루) 우선, 없으면 하위 막대 min start(없으면 due) ~ max due 롤업(WP-248).
 * - rollup: range 가 에픽 자체 기간일 때의 하위 롤업 — 에픽 막대 아래 얇은 막대로 그린다(WP-249).
 *   범위를 계산할 수 없는 그룹은 간트에 그릴 것이 없으므로 groups 에서 제외한다(하위 미정 이슈는 unscheduled 로).
 * - 에픽이 필터로 응답에 없어도 하위의 parent 요약으로 그룹을 합성한다(제목/진행률은 보이는 하위 기준).
 */
export function groupTimelineIssues(issues: IssueResponse[], opts: TimelineViewOptions = {}): {
  groups: TimelineEpicGroup[];
  unscheduled: IssueResponse[];
} {
  const active = prepareTimelineIssues(issues, opts);

  // 묶음 키 → 에픽·하위·묶음 참조. 다른 프로젝트 에픽(WP-1039)은 응답에 에픽 행이 없어 하위의 부모 요약으로 합성한다.
  const { epicByKey, refs, children, loose: looseIssues } = bucketByEpic(active);

  const groups: TimelineEpicGroup[] = [];
  const unscheduled: IssueResponse[] = [];

  // 에픽 그룹 — 응답에 있는 에픽 + 하위만 보이는 합성 에픽을 번호 오름차순으로, 다른 프로젝트 에픽 묶음은 그 뒤(키·번호순).
  const epicRefs = [...refs.values()].sort(compareEpicGroups);
  for (const ref of epicRefs) {
    const num = ref.number;
    const epic = epicByKey.get(ref.key) ?? null;
    const kids = children.get(ref.key) ?? [];
    const bars = kids.filter((k) => k.dueDate).map(toBar).sort(compareBarsBySchedule);
    // 미정 하위는 "일정 미정" 섹션이 아니라 소속 에픽 아래 행으로 노출한다(중복 없음). 날짜 있는 막대 뒤에 오며,
    // 시작일만 있는 하위가 그 시작일 순으로 앞에 선다(WP-1330).
    const undatedChildren = kids
      .filter((k) => !k.dueDate)
      .sort((a, b) => compareNullableDate(a.startDate, b.startDate) || a.number - b.number);

    // range(에픽 막대): 에픽 자체 기간(마감일 기준) 우선 → 없으면 날짜 있는 자식 롤업 → 그것도 없으면 null (WP-248).
    // null 이어도 그룹은 만든다 — 에픽 막대는 안 그리지만 그룹 행/펼침·미정 자식 노출은 유지한다.
    // rollup(얇은 막대, WP-249): 에픽 기간으로 막대를 그릴 때만 하위 실제 범위를 따로 둔다 —
    // 막대가 이미 하위 롤업이면 같은 내용이라 생략한다.
    const childRange = rollupRange(bars);
    const ownRange = epic ? epicOwnRange(epic) : null;
    const range: TimelineEpicGroup['range'] = ownRange ?? childRange;
    const rollup: TimelineEpicGroup['rollup'] = ownRange ? childRange : null;
    // 합성 그룹(응답에 에픽 객체 없음)인데 자식도 전혀 없으면 무의미 — 스킵(실제로는 발생 안 함).
    if (!epic && kids.length === 0) continue;

    groups.push({
      key: ref.key,
      epicNumber: num,
      ...(ref.projectKey ? { epicProjectKey: ref.projectKey } : {}),
      title: epicTitleOf(ref, epic?.title ?? kids[0]?.parent?.title ?? `#${num}`),
      // 합성 그룹(응답에 에픽 없음)은 하위가 실어 온 부모 상태로 — 「취소」 필터로 남은 취소 에픽 하위 묶음도 취소 표시가 되게(WP-247).
      status: epic?.status ?? kids[0]?.parent?.status ?? null,
      colorToken: groupColorToken(epic, kids),
      ...epicProgress(epic, kids),
      range,
      rollup,
      bars,
      undatedChildren,
    });
  }

  // no-epic 그룹 — 막대 있는 이슈만, 맨 뒤에.
  const looseBars = looseIssues.filter((i) => i.dueDate).map(toBar).sort(compareBarsBySchedule);
  for (const issue of looseIssues) if (!issue.dueDate) unscheduled.push(issue);
  if (looseBars.length > 0) {
    groups.push({
      key: NO_EPIC_KEY,
      epicNumber: null,
      title: '에픽 없음',
      status: null,
      done: 0,
      total: 0,
      // 그리드의 시작일/기간 컬럼에 의미 있는 값을 보이기 위해 에픽 그룹과 동일하게 롤업(#662).
      // 간트 영역의 막대는 range 여부와 무관하게 group id 기준 CSS 로 항상 숨긴다(timeline-gantt.css) —
      // "no-epic 은 롤업 막대를 그리지 않는다" 는 시각적 불변식은 그대로 유지된다.
      range: rollupRange(looseBars),
      rollup: null, // no-epic 은 막대 자체를 그리지 않는다.
      bars: looseBars,
      undatedChildren: [], // no-epic 그룹은 미정 자식 개념이 없다(미정 loose 는 unscheduled 로).
    });
  }

  return { groups, unscheduled };
}

// ─── 모바일 타임라인 아젠다(WP-197) ───────────────────────────────────────────────
// 간트 대신 월별 세로 목록. 기준일 = 시작일(없으면 마감일). 에픽은 자기 기준일의 월에 두고 하위를 바로 아래에 묶는다
// (하위의 월이 달라도 — 시안 기준). 날짜 계산은 yyyy-MM-dd 문자열로만 해 타임존과 무관하게 한다.

/** 아젠다 행 1개. */
export interface AgendaRow {
  issueNumber: number;
  title: string;
  /** epic = 에픽 머리 행(굵게·보라), child = 에픽 하위(들여쓰기), issue = 에픽 없는 이슈. */
  kind: 'epic' | 'child' | 'issue';
  /** 표시 날짜(yyyy-MM-dd). 자기 날짜가 없는 에픽 머리 행은 하위 롤업(가장 이른 기준일 ~ 가장 늦은 끝). */
  start: string | null;
  due: string | null;
  /** 이슈 상태 — 완료·취소 에픽 행 표시용(WP-247). 합성 에픽 머리 행은 TODO 로 둔다. */
  status: IssueStatus;
  /** 취소된 에픽에서 옮겨진 단독 행의 원래 에픽 제목(WP-247). */
  formerEpicTitle?: string;
  /** 선행 이슈가 끝나지 않아 차단됐는지 — 이슈 카드와 같은 ⛔ 표시용(WP-646). 합성 에픽 머리 행은 false. */
  blocked: boolean;
  /** 섹션 월 안 막대 위치(0~1 비율, 월 밖은 0/1 로 잘림). 날짜가 하나도 없으면 null. */
  bar: { left: number; right: number } | null;
  /** 소속 에픽 묶음 키(epicGroupKey) — epic·child 행은 그 묶음, issue 는 null. 접기(WP-251)에 쓴다 — 다른 프로젝트 에픽(WP-1039)과 번호가 겹쳐도 갈린다. */
  groupKey: string | null;
  /** 다른 프로젝트 에픽 머리 행(WP-1039)의 프로젝트 키 — 누르면 그 프로젝트 이슈로 간다. 그 밖의 행은 없음(이 프로젝트). */
  projectKey?: string;
  /** 에픽 행 색 토큰(WP-1017) — 머리 글자·막대 색. 그 밖의 행은 없음. */
  colorToken?: string;
  /** 에픽 행 진행률(완료/전체, epicProgress). 그 밖의 행은 null. */
  progress: { done: number; total: number } | null;
  /** 에픽 행에 하위 행이 있는지 — 펼침 버튼 표시 여부. 그 밖의 행은 false. */
  hasChildren: boolean;
  /**
   * 에픽 행 아래 얇은 막대(WP-251, 데스크톱 WP-249 와 같은 규칙) — 날짜 있는 하위의 실제 범위(bar)와
   * 그중 에픽 기간 안쪽 구간(inside, 겹침 없으면 null). bar 중 inside 밖은 초과 구간이다.
   * 에픽 자체 기간(epicOwnRange — 데스크톱과 같은 기준)이 없거나 날짜 있는 하위가 없으면 null.
   */
  rollup: {
    bar: { left: number; right: number };
    inside: { left: number; right: number } | null;
    /** 하위 실제 범위 날짜와 에픽 기간 초과 여부 — 색 외 수단(스크린리더 문구)용. */
    span: DateSpan;
    overflow: boolean;
  } | null;
}

/** 아젠다 섹션 1개 — 월 또는 「일정 미정」. */
export interface AgendaSection {
  /** 'yyyy-MM' 또는 'undated' — testid 접미사(agenda-month-{key}). */
  key: string;
  /** 「2026년 10월」 / 「일정 미정」. */
  label: string;
  /** 오늘이 이 월이면 오늘 선 위치(0~1, 그날의 가운데), 아니면 null. 미정 섹션은 항상 null. */
  todayRatio: number | null;
  rows: AgendaRow[];
}

const UNDATED_KEY = 'undated';
// 일정 기준일 — 마감일이 있어야 일정이 정해진 것으로 본다(간트와 같은 정의, WP-484). 시작일만 있으면 null(「일정 미정」).
const basisOf = (i: { startDate: string | null; dueDate: string | null }) => (i.dueDate ? (i.startDate ?? i.dueDate) : null);
const monthKeyOf = (date: string) => date.slice(0, 7);
// 'YYYY-MM' 월의 일수 — m 은 1-based 라 Date 월 인덱스(0-based)로 바꿔 넘긴다.
const daysInMonth = (key: string) => {
  const [y, m] = key.split('-').map(Number);
  return getDaysInMonth(new Date(y, m - 1, 1));
};

/** 날짜의 월 안 위치 — 이전 달이면 0, 다음 달이면 1(잘림). end=true 면 그날의 끝. */
function ratioInMonth(key: string, date: string, end: boolean): number {
  const dk = monthKeyOf(date);
  if (dk < key) return 0;
  if (dk > key) return 1;
  return (Number(date.slice(8, 10)) - (end ? 0 : 1)) / daysInMonth(key);
}

/** 섹션 월 기준 막대 — 한쪽 날짜만 있으면 그날 하루, 시작 > 마감(잘못된 데이터)이면 뒤집는다. */
function barIn(key: string, start: string | null, due: string | null): AgendaRow['bar'] {
  const s = start ?? due;
  const e = due ?? start;
  if (!s || !e) return null;
  const [a, b] = s <= e ? [s, e] : [e, s];
  return { left: ratioInMonth(key, a, false), right: ratioInMonth(key, b, true) };
}

/** 기준일 오름차순(없으면 뒤), 같으면 번호 오름차순. */
function byBasis(a: { basis: string | null; number: number }, b: { basis: string | null; number: number }): number {
  if (a.basis !== b.basis) {
    if (a.basis == null) return 1;
    if (b.basis == null) return -1;
    return a.basis < b.basis ? -1 : 1;
  }
  return a.number - b.number;
}

/** 이슈 → 모바일 아젠다 섹션(월 오름차순, 「일정 미정」 맨 뒤). today 는 오늘 선 위치에만 쓴다. */
export function buildAgendaSections(issues: IssueResponse[], today: Date, opts: TimelineViewOptions = {}): AgendaSection[] {
  const active = prepareTimelineIssues(issues, opts);
  // 묶음 키 → 에픽·하위·묶음 참조 — 다른 프로젝트 에픽 묶음(WP-1039)은 하위의 부모 요약으로 합성한다(groupTimelineIssues 와 같은 규칙).
  const { epicByKey, refs, children, loose } = bucketByEpic(active);

  // 막대는 섹션 월이 정해진 뒤 계산하므로, 그 전엔 날짜 구간만 들고 있는다(rollupSpan/insideSpan).
  type Item = Omit<AgendaRow, 'bar' | 'rollup'> & { rollupSpan?: DateSpan; insideSpan?: DateSpan | null };
  // 블록 = 섹션에 함께 들어가는 행 묶음(에픽 머리 + 하위, 또는 단독 이슈). 블록 기준일로 섹션·순서를 정한다.
  const blocks: { basis: string | null; number: number; items: Item[] }[] = [];
  const toItem = (i: TimelineIssue, kind: AgendaRow['kind'], groupKey: string | null): Item => ({
    issueNumber: i.number,
    title: i.title,
    kind,
    start: i.startDate,
    due: i.dueDate,
    groupKey,
    progress: null,
    hasChildren: false,
    status: i.status,
    blocked: i.blocked,
    ...(i.formerEpicTitle ? { formerEpicTitle: i.formerEpicTitle } : {}),
  });

  for (const ref of refs.values()) {
    const num = ref.number;
    const epic = epicByKey.get(ref.key);
    const kids = (children.get(ref.key) ?? []).map((k) => ({ basis: basisOf(k), number: k.number, k })).sort(byBasis);
    const kidBases = kids.map((x) => x.basis).filter((b): b is string => b != null); // byBasis 정렬이라 이미 오름차순
    // 하위 실제 범위 = 마감일 있는 하위 날짜 전체의 최소 ~ 최대(시작 > 마감인 잘못된 데이터도 뒤집히지 않는다).
    // 시작일만 있는 하위는 간트처럼 에픽 기간에 넣지 않는다(WP-484).
    const kidSpan = childDateSpan(kids.filter((x) => x.k.dueDate).map((x) => x.k));
    const own = epic ? basisOf(epic) : null;
    const epicRow = {
      groupKey: ref.key,
      // 다른 프로젝트 에픽 머리 행(WP-1039)은 그 프로젝트로 잇는다.
      ...(ref.projectKey ? { projectKey: ref.projectKey } : {}),
      progress: epicProgress(epic, kids.map((x) => x.k)),
      hasChildren: kids.length > 0,
      colorToken: groupColorToken(epic, kids.map((x) => x.k)),
    };
    // 에픽 자기 날짜가 있으면 그대로, 없으면(또는 응답에 에픽이 없으면) 하위 롤업으로 머리 행 날짜·막대를 만든다.
    let head: Item;
    if (epic && own) {
      head = { ...toItem(epic, 'epic', ref.key), ...epicRow };
      // 에픽 자체 기간 vs 하위 실제 범위 — 얇은 막대와 기간 안쪽 구간(WP-251). 기준은 데스크톱 간트와 같다.
      const ownRange = epicOwnRange(epic);
      if (ownRange && kidSpan) {
        head.rollupSpan = kidSpan;
        head.insideSpan = intersectSpan(ownRange, kidSpan);
      }
    } else {
      head = {
        issueNumber: num,
        title: epicTitleOf(ref, epic?.title ?? kids[0]?.k.parent?.title ?? `#${num}`),
        kind: 'epic',
        // 합성 머리 행은 하위가 실어 온 부모 상태(없으면 TODO) — 간트 합성 그룹과 같은 규칙.
        status: epic?.status ?? kids[0]?.k.parent?.status ?? 'TODO',
        blocked: false,
        start: kidSpan?.start ?? null,
        due: kidSpan?.due ?? null,
        ...epicRow,
      };
    }
    blocks.push({ basis: own ?? kidBases[0] ?? null, number: num, items: [head, ...kids.map((x) => toItem(x.k, 'child', ref.key))] });
  }
  for (const i of loose) blocks.push({ basis: basisOf(i), number: i.number, items: [toItem(i, 'issue', null)] });
  blocks.sort(byBasis);

  const todayStr = format(today, 'yyyy-MM-dd');
  const sections = new Map<string, AgendaSection>();
  for (const b of blocks) {
    const key = b.basis ? monthKeyOf(b.basis) : UNDATED_KEY;
    let sec = sections.get(key);
    if (!sec) {
      const [y, m] = key.split('-');
      sec =
        key === UNDATED_KEY
          ? { key, label: '일정 미정', todayRatio: null, rows: [] }
          : {
              key,
              label: `${y}년 ${Number(m)}월`,
              todayRatio:
                monthKeyOf(todayStr) === key ? (Number(todayStr.slice(8, 10)) - 0.5) / daysInMonth(key) : null,
              rows: [],
            };
      sections.set(key, sec);
    }
    for (const { rollupSpan, insideSpan, ...it } of b.items) {
      const dated = key !== UNDATED_KEY;
      sec.rows.push({
        ...it,
        // 마감일 없는 행(일정 있는 에픽 아래 시작일만 있는 하위)은 막대를 그리지 않는다 — 간트도 막대가 없다(WP-484).
        bar: dated && it.due ? barIn(key, it.start, it.due) : null,
        rollup:
          dated && rollupSpan
            ? {
                bar: barIn(key, rollupSpan.start, rollupSpan.due)!,
                inside: insideSpan ? barIn(key, insideSpan.start, insideSpan.due) : null,
                span: rollupSpan,
                overflow: insideSpan?.start !== rollupSpan.start || insideSpan?.due !== rollupSpan.due,
              }
            : null,
      });
    }
  }
  // blocks 가 기준일 오름차순(미정 맨 뒤)이라 Map 삽입 순서 = 섹션 순서.
  return [...sections.values()];
}

// ─── 조회 기간(WP-247) ────────────────────────────────────────────────────────────
// URL `period` 값 ↔ PeriodParam, 그리고 사이클·오늘 기준으로 실제 기간(양끝 포함)을 푼다. 화면 거름은 prepareTimelineIssues.

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const validIso = (s: string) => ISO_DATE.test(s) && isValid(parseISO(s));
const iso = (d: Date) => format(d, 'yyyy-MM-dd');

/** URL 값 → PeriodParam. 비었거나 알 수 없거나 형식이 틀리면 active(기본). range 가 뒤집혀 있으면 바로잡는다. */
export function parsePeriodParam(raw: string | null): PeriodParam {
  if (raw === 'all' || raw === 'quarter' || raw === 'rolling' || raw === 'no-cycle') return { kind: raw };
  const cycleMatch = raw?.match(/^cycle-(\d+)$/);
  if (cycleMatch) return { kind: 'cycle', id: Number(cycleMatch[1]) };
  const rangeMatch = raw?.match(/^range:(.+)~(.+)$/);
  if (rangeMatch && validIso(rangeMatch[1]) && validIso(rangeMatch[2])) {
    const [from, to] = rangeMatch[1] <= rangeMatch[2] ? [rangeMatch[1], rangeMatch[2]] : [rangeMatch[2], rangeMatch[1]];
    return { kind: 'range', from, to };
  }
  return { kind: 'active' };
}

/** PeriodParam → URL 값. 기본(active)은 null 을 돌려 URL 에서 뺀다. */
export function periodParamToString(p: PeriodParam): string | null {
  switch (p.kind) {
    case 'active':
      return null;
    case 'cycle':
      return `cycle-${p.id}`;
    case 'range':
      return `range:${p.from}~${p.to}`;
    default:
      return p.kind;
  }
}

/** 기간 문구 "10/1–10/14" — 어느 한쪽이라도 연도가 오늘과 다르면 양쪽에 연도를 붙인다("2025/12/1–2026/1/14"). */
export function formatPeriodSpan(from: string, to: string, today: Date): string {
  const year = String(today.getFullYear());
  const withYear = from.slice(0, 4) !== year || to.slice(0, 4) !== year;
  const md = (d: string) => `${withYear ? `${d.slice(0, 4)}/` : ''}${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
  return `${md(from)}–${md(to)}`;
}

type DatedCycle = CycleResponse & { startDate: string; endDate: string };
const isDated = (c: CycleResponse): c is DatedCycle => Boolean(c.startDate && c.endDate);
const ROLLING_LABEL = '최근 3개월 ~ 향후 6개월';

/** 이름과 기간으로 라벨을 만든다 — 꼬리(labelTail)를 함께 실어 화면이 라벨을 다시 쪼개지 않게 한다(WP-3533). */
const spanLabel = (name: string, from: string, to: string, today: Date, mark = '') => {
  const labelTail = `${mark} · ${formatPeriodSpan(from, to, today)}`;
  return { label: name + labelTail, labelTail };
};

function rollingPeriod(today: Date, fallbackNote: string | null): TimelinePeriod {
  return { from: iso(subMonths(today, 3)), to: iso(addMonths(today, 6)), label: ROLLING_LABEL, fallbackNote };
}

/** 풀린 조회 기간과 사이클 소속 거름(WP-1330) — 한 리졸버(resolveTimelinePeriod)가 함께 정해 대체 규칙이 한곳에만 있다. */
export interface ResolvedTimelinePeriod {
  period: TimelinePeriod | null;
  cycleScope: CycleScope | null;
}

/**
 * 활성 사이클 규칙(WP-247·WP-1330).
 * - 거름(cycleScope): ACTIVE 사이클 전부 — 날짜 없는 ACTIVE 도 소속으로 거른다. ACTIVE 가 없으면 가장 가까운 PLANNED 하나, 그것도 없으면 null(날짜로 거름).
 * - 축(period): 날짜 있는 ACTIVE 합집합. 날짜 있는 ACTIVE 가 없으면 기존 대체(가장 가까운 PLANNED → rolling) 기간을 쓴다.
 *   ACTIVE 가 있지만 모두 날짜가 없으면 거름은 ACTIVE 소속 그대로, 라벨은 그 사이클 이름, 축만 대체 기간이다(안내 문구로 알린다).
 * note 는 대체 시 덧씌울 안내(지정 사이클 대체용).
 */
function resolveActive(cycles: CycleResponse[], today: Date, note: string | null): ResolvedTimelinePeriod {
  const activeAll = cycles.filter((c) => c.status === 'ACTIVE');
  const dated = activeAll.filter(isDated);
  const activeName = (cs: CycleResponse[]) => (cs.length === 1 ? cs[0].name : `활성 사이클 ${cs.length}개`);
  if (dated.length > 0) {
    const from = dated.map((c) => c.startDate).reduce((x, y) => (x < y ? x : y));
    const to = dated.map((c) => c.endDate).reduce((x, y) => (x > y ? x : y));
    return {
      period: { from, to, ...spanLabel(activeName(activeAll), from, to, today), fallbackNote: note },
      cycleScope: { kind: 'cycles', ids: activeAll.map((c) => c.id) },
    };
  }
  // 날짜 있는 ACTIVE 가 없다 — 축은 가장 가까운 PLANNED, 없으면 rolling.
  const todayStr = iso(today);
  const planned = cycles.filter((c) => c.status === 'PLANNED').filter(isDated);
  // 오늘 이후 가장 먼저 시작하는 것, 없으면 시작일이 오늘에 가장 가까운 것.
  const upcoming = planned.filter((c) => c.startDate >= todayStr).sort((x, y) => x.startDate.localeCompare(y.startDate));
  const distance = (c: DatedCycle) => Math.abs(differenceInCalendarDays(parseISO(c.startDate), today));
  const pick: DatedCycle | undefined = upcoming[0] ?? [...planned].sort((x, y) => distance(x) - distance(y))[0];
  const axis = pick
    ? { from: pick.startDate, to: pick.endDate }
    : { from: iso(subMonths(today, 3)), to: iso(addMonths(today, 6)) };
  if (activeAll.length > 0) {
    // ACTIVE 는 있지만 날짜가 없다 — 소속으로 거르고 축만 대체(조용히 날짜 겹침으로 바꾸지 않는다).
    return {
      period: {
        ...axis,
        label: activeName(activeAll),
        fallbackNote: note ?? `활성 사이클에 날짜가 없어 기간 축은 ${pick ? `${pick.name} (예정)` : ROLLING_LABEL} 기준으로 봅니다`,
      },
      cycleScope: { kind: 'cycles', ids: activeAll.map((c) => c.id) },
    };
  }
  if (pick) {
    return {
      period: {
        ...axis,
        // 「(예정)」은 꼬리에 둔다 — 이름과 같이 말줄임되면 활성 사이클로 보인다(WP-3533).
        ...spanLabel(pick.name, pick.startDate, pick.endDate, today, ' (예정)'),
        fallbackNote: note ?? '활성 사이클이 없어 가장 가까운 예정 사이클로 봅니다',
      },
      cycleScope: { kind: 'cycles', ids: [pick.id] },
    };
  }
  // 사이클이 아예 없다 — rolling, 날짜로 거른다.
  return { period: rollingPeriod(today, note ?? '활성·예정 사이클이 없어 최근 3개월 ~ 향후 6개월로 봅니다'), cycleScope: null };
}

/** 처음 열 때 오늘을 차트 왼쪽 끝에서 이만큼 띄운다 — 오늘선 앞 맥락(지난주)이 보이게. */
const INITIAL_SCROLL_LEAD_DAYS = 7;

/**
 * 간트를 처음 열 때 스크롤할 날짜(WP-486) — 차트는 가장 이른 막대부터 그려져, 1024 처럼 좁은 폭에선 오늘·조회 기간이 화면 밖이었다.
 * 오늘이 조회 기간 안이거나 기간이 없으면(전체) 오늘 −7일, 기간이 오늘을 포함하지 않으면 그 기간 시작.
 * 기간 시작이 그보다 늦으면(오늘 직전에 시작한 사이클) 기간 시작으로 — 기간 앞의 빈 구간을 보이지 않게.
 */
export function initialScrollDate(period: TimelinePeriod | null, today: Date): string {
  const lead = format(addDays(today, -INITIAL_SCROLL_LEAD_DAYS), 'yyyy-MM-dd');
  if (!period) return lead;
  const todayStr = format(today, 'yyyy-MM-dd');
  if (todayStr < period.from || todayStr > period.to) return period.from;
  return period.from > lead ? period.from : lead;
}

/**
 * PeriodParam → 조회 기간 + 사이클 소속 거름(WP-247·WP-1330). 대체 규칙은 여기 한곳에만 있다.
 * - period: 간트 축·스크롤·날짜 거름용 기간. all·no-cycle 이면 null(기간 제한 없음).
 * - cycleScope: 사이클 선택지는 날짜 겹침이 아니라 소속으로 거른다 — active·cycle 은 그 사이클들, no-cycle 은 사이클 없는 이슈.
 *   분기·rolling·직접 지정·전체, 그리고 rolling 으로 대체된 경우는 null(날짜로 거름).
 * cyclesFailed: 사이클 조회 실패 — 사이클이 필요한 active·cycle 은 rolling 으로 대체하고 이유를 안내한다(날짜로 거름).
 */
export function resolveTimelinePeriod(
  param: PeriodParam,
  cycles: CycleResponse[],
  today: Date,
  { cyclesFailed = false }: { cyclesFailed?: boolean } = {},
): ResolvedTimelinePeriod {
  const dateOnly = (period: TimelinePeriod | null): ResolvedTimelinePeriod => ({ period, cycleScope: null });
  if (cyclesFailed && (param.kind === 'active' || param.kind === 'cycle')) {
    return dateOnly(rollingPeriod(today, '사이클을 불러오지 못해 최근 3개월 ~ 향후 6개월로 봅니다'));
  }
  switch (param.kind) {
    case 'all':
      return dateOnly(null);
    case 'no-cycle': // 「사이클 없음」은 기간 제한이 없다 — 사이클 없는 이슈만.
      return { period: null, cycleScope: { kind: 'none' } };
    case 'rolling':
      return dateOnly(rollingPeriod(today, null));
    case 'quarter': {
      const from = iso(startOfQuarter(today));
      const to = iso(endOfQuarter(today));
      return dateOnly({ from, to, ...spanLabel('이번 분기', from, to, today), fallbackNote: null });
    }
    case 'range':
      return dateOnly({ from: param.from, to: param.to, label: formatPeriodSpan(param.from, param.to, today), fallbackNote: null });
    case 'cycle': {
      const c = cycles.find((x) => x.id === param.id);
      if (c && isDated(c)) {
        return {
          period: { from: c.startDate, to: c.endDate, ...spanLabel(c.name, c.startDate, c.endDate, today), fallbackNote: null },
          cycleScope: { kind: 'cycles', ids: [c.id] },
        };
      }
      return resolveActive(cycles, today, '선택한 사이클을 찾을 수 없거나 날짜가 없어 활성 사이클 기준으로 봅니다');
    }
    case 'active':
      return resolveActive(cycles, today, null);
  }
}

/** 조회 기간만 — resolveTimelinePeriod 의 period(기간 바꿀 때 스크롤 위치 등). 규칙은 resolveTimelinePeriod 한곳. */
export function resolvePeriod(
  param: PeriodParam,
  cycles: CycleResponse[],
  today: Date,
  opts: { cyclesFailed?: boolean } = {},
): TimelinePeriod | null {
  return resolveTimelinePeriod(param, cycles, today, opts).period;
}

/** 기간 표시 이름 — 드롭다운 트리거·모바일 칩 공용. 기간이 없으면 「전체」, 「사이클 없음」(WP-1330)은 기간이 없어도 그 이름. */
export function periodDisplayLabel(param: PeriodParam, period: TimelinePeriod | null): string {
  if (param.kind === 'no-cycle') return NO_CYCLE_LABEL;
  return period ? period.label : '전체';
}

/**
 * 기간 표시 이름을 이름과 기간 꼬리로 나눈다 — 좁을 때 단추가 둘을 따로 줄여 긴 이름이 기간을 밀어내지 않게(WP-3533).
 * name + span 은 늘 periodDisplayLabel 과 같다. mark 는 span 맨 앞의 표시(「 (예정)」, 없으면 빈 문자열) — 기간을 빼고 이름만 보이는 모바일 칩이 쓴다.
 */
export function periodLabelParts(param: PeriodParam, period: TimelinePeriod | null): { name: string; mark: string; span: string } {
  const label = periodDisplayLabel(param, period);
  const span = (param.kind !== 'no-cycle' && period?.labelTail) || '';
  // 꼬리는 우리가 만든 「표시 · 기간」 꼴이라 첫 「 · 」 앞이 표시다 — 사용자가 지은 이름은 들어 있지 않다.
  return { name: label.slice(0, label.length - span.length), mark: span.split(' · ')[0], span };
}

/** 「사이클 없음」 선택지·칩 이름(WP-1330). */
export const NO_CYCLE_LABEL = '사이클 없음';

/** 간트 축을 조회 기간 앞뒤로 넓혀 둘 여유(개월) — 기간을 걸치는 이슈 막대가 축 끝에서 바로 잘리지 않게. */
const GANTT_AXIS_MARGIN_MONTHS = 12;
/** 기간 「전체」일 때 오늘 앞뒤로 둘 축 범위(개월). */
const GANTT_AXIS_ALL_MONTHS = 60;

/**
 * 간트 축 범위 상한(WP-595). SVAR 는 기본으로 모든 막대를 덮게 축을 넓히는데, 1900~2099 같은 이슈 하나가 축을 200년(약 100만 px)으로
 * 늘리면 처음 열 때도 「오늘」을 눌러도 엉뚱한 해(2005년 근처)가 보였다. 막대 범위가 조회 기간 앞뒤 12개월(전체면 오늘 앞뒤 5년)을 넘을
 * 때만 그 안으로 자른 범위를 돌려주고, 넘지 않으면 null — SVAR 자동 범위를 그대로 쓴다. 넘는 막대는 축 끝에서 잘려 보인다.
 *
 * markerDates — 마일스톤 마감·버전 출시일(WP-1146). SVAR 자동 범위는 막대만 덮어, 막대보다 이른(늦은) 마커는 축 밖에서 숨은 채
 * 스크롤로도 닿을 수 없었다(지난달 마감 마일스톤). 조회 기간 안(전체면 축 상한 안)의 마커가 막대 범위 밖에 있으면 그 마커까지 덮는
 * 월 경계 범위를 돌려준다. 기간 밖의 마커로는 넓히지 않는다 — 오래된 마일스톤 하나가 축을 몇 년씩 늘리지 않게.
 * fitData — 사이클 소속 거름(WP-1330)이면 막대 범위로 상한을 넓혀 막대를 자르지 않는다.
 */
export function ganttAxisBounds(
  dataStart: Date | null,
  dataEnd: Date | null,
  period: Pick<TimelinePeriod, 'from' | 'to'> | null | undefined,
  today: Date,
  markerDates: Date[] = [],
  { fitData = false }: { fitData?: boolean } = {},
): { start: Date; end: Date } | null {
  const margin = period ? GANTT_AXIS_MARGIN_MONTHS : GANTT_AXIS_ALL_MONTHS;
  // fitData(WP-1330): 사이클 소속 거름은 날짜가 아니라 소속으로 고른 이슈라 기간 밖 막대도 그 사이클의 일이다 — 상한을 막대 범위까지 넓혀
  // (기간 ±12개월 ∪ 막대 min~max) 잘리지 않게 한다. 단 기간 ±5년(「전체」와 같은 상한)까지만 — 1900~2099 같은 막대 하나가
  // 축을 200년으로 늘려 「오늘」이 엉뚱한 해로 가던 문제(WP-595)가 사이클 보기에서 되살아나지 않게.
  const anchorFrom = period ? parseISO(period.from) : today;
  const anchorTo = period ? parseISO(period.to) : today;
  let lo = subMonths(anchorFrom, margin);
  let hi = addMonths(anchorTo, margin);
  if (fitData) {
    const capLo = subMonths(anchorFrom, GANTT_AXIS_ALL_MONTHS);
    const capHi = addMonths(anchorTo, GANTT_AXIS_ALL_MONTHS);
    if (dataStart && dataStart < lo) lo = dataStart < capLo ? capLo : dataStart;
    if (dataEnd && dataEnd > hi) hi = dataEnd > capHi ? capHi : dataEnd;
  }
  // 축에 담을 마커 — 조회 기간 안(기간의 끝날 하루 전체 포함), 전체면 축 상한 안.
  const markerLo = period ? parseISO(period.from) : lo;
  const markerHi = period ? addDays(parseISO(period.to), 1) : hi;
  let start = dataStart;
  let end = dataEnd;
  let widened = false;
  for (const m of markerDates) {
    if (m < markerLo || m >= markerHi) continue;
    const mEnd = addDays(m, 1); // 마커가 선 날 칸까지 축에 들어오게
    if (!start || m < start) {
      start = m;
      widened = true;
    }
    if (!end || mEnd > end) {
      end = mEnd;
      widened = true;
    }
  }
  if (!start || !end) return null;
  if (!widened && start >= lo && end <= hi) return null;
  // 축 끝은 월 경계에 맞춘다 — 월 중간에서 시작하면 SVAR 의 월 칸이 어긋나 오늘(10월) 위에 「8월」이 적혔다.
  return {
    start: startOfMonth(start < lo ? lo : start),
    end: startOfMonth(addMonths(end > hi ? hi : end, 1)),
  };
}

// ── 주 보기 위쪽 월 칸(WP-605) ─────────────────────────────────────────────
// SVAR 는 월 칸 폭을 「그 달이 걸친 주 수(앞뒤 주 올림)」로 재서 달 경계 주를 양쪽 달에 두 번 센다 — 축이 길수록
// 위쪽 월 칸이 아래쪽 주 칸보다 밀린다(21개월에 3달). 주 보기에서는 달을 주 경계에 맞춘 「주 단위 달」로 그린다.
// 한 주는 그 달이 4일 이상 차지하는 달(= 주 시작 + 3일이 든 달) 소속이다. 아래쪽 주 칸('W'w)과 같은 일요일 시작.

/** 타임라인 간트의 주 시작 요일 — SVAR 기본 로케일·date-fns 'w' 와 같은 일요일. */
export const TIMELINE_WEEK_STARTS_ON = 0;

/** date 가 든 주가 속한 달의 1일. */
export function weekMonthOf(date: Date): Date {
  return startOfMonth(addDays(startOfWeek(date, { weekStartsOn: TIMELINE_WEEK_STARTS_ON }), 3));
}

/** month(그 달 1일)의 주 단위 달이 시작하는 주의 첫날 — 그 달 4일이 든 주. */
function weekMonthBoundary(month: Date): Date {
  return startOfWeek(addDays(startOfMonth(month), 3), { weekStartsOn: TIMELINE_WEEK_STARTS_ON });
}

/** date 가 든 주 단위 달의 시작(주 첫날). */
export function weekMonthStart(date: Date): Date {
  return weekMonthBoundary(weekMonthOf(date));
}

/**
 * date 에서 주 단위 달 n 개 뒤 — 달 시작에서 떨어진 거리는 그대로 둔다(달 시작이면 n 달 뒤 달 시작).
 * SVAR 는 단위들의 add(오늘, 1) 을 견줘 가장 작은 단위를 고르므로, 경계로 붙이면 월말에 주보다 작아 보인다.
 */
export function weekMonthAdd(date: Date, n: number): Date {
  const offset = date.getTime() - weekMonthStart(date).getTime();
  return new Date(weekMonthBoundary(addMonths(weekMonthOf(date), n)).getTime() + offset);
}

/** date 가 든 주 단위 달의 마지막 순간(다음 달 시작 1ms 전) — SVAR 단위 end 규약. */
export function weekMonthEnd(date: Date): Date {
  return new Date(weekMonthAdd(weekMonthStart(date), 1).getTime() - 1);
}

/** a 가 b 보다 몇 주 단위 달 뒤인지. */
export function weekMonthDiff(a: Date, b: Date): number {
  return differenceInCalendarMonths(weekMonthOf(a), weekMonthOf(b));
}

/** date 가 든 주 단위 달의 주 수(4 또는 5). */
export function weeksInWeekMonth(date: Date): number {
  return differenceInCalendarDays(weekMonthAdd(weekMonthStart(date), 1), weekMonthStart(date)) / 7;
}

// ── 일 보기(WP-889) ─────────────────────────────────────────────

const TIMELINE_ZOOMS: readonly TimelineZoom[] = ['day', 'week', 'month'];

/** 저장해 둔 보기 단위 문자열 → 보기 단위. 없거나 모르는 값이면 주 보기(예전 기본값). */
export function parseTimelineZoom(raw: string | null | undefined): TimelineZoom {
  return TIMELINE_ZOOMS.includes(raw as TimelineZoom) ? (raw as TimelineZoom) : 'week';
}

const WEEKDAY_KO = ['일', '월', '화', '수', '목', '금', '토'] as const;

/** 일 보기 아래 행 칸 라벨 — 「25 토」(날짜·요일). 칸이 좁아 요일은 한 글자다. */
export function dayCellLabel(date: Date): string {
  return `${date.getDate()} ${WEEKDAY_KO[date.getDay()]}`;
}

/** 토·일요일인지 — 일 보기 주말 음영. */
export function isWeekend(date: Date): boolean {
  const day = date.getDay();
  return day === 0 || day === 6;
}
