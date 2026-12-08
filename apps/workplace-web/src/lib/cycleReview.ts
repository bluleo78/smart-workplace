// 사이클 결과(리뷰) 화면의 순수 함수 — 요약 문구·진행 집계·이월 결과·날짜 문구·에픽 묶기·묶기 기준 저장(WP-2504).

import type { CycleProgress, CycleReviewItem, CycleReviewResponse } from '../types/cycle';
import { compareEpicGroups, epicGroupOf, type EpicGroupRef, issueEpicOf } from './epicGroup';
import { formatDateOnlyMonthDay, kstDateKey } from './formatters';
import { formatIssueKey } from './issueKey';
import { isHiddenParent, parentProjectKey, parentTitleLabel } from './parentRef';

/** 요약 한 줄 — 끝난 사이클은 「기간 안 완료 · 이월(이월처별·넘기지 않음)」, 진행 중이면 「완료 · 남은」. */
export function cycleReviewSummaryText(r: CycleReviewResponse): string {
  const { completed, rest, notCarried, carriedTo } = r.summary;
  if (!r.ended) return `완료 ${completed} · 남은 ${rest}`;
  const parts = carriedTo.map((c) => `${c.cycle.name} 로 ${c.count}`);
  if (notCarried > 0) parts.push(`넘기지 않음 ${notCarried}`);
  const detail = parts.length > 0 ? `(${parts.join(' · ')})` : '';
  return `기간 안 완료 ${completed} · 이월 ${rest}${detail}`;
}

/** 결과 요약 → 사이클 진행 막대용 집계 — 담은 양·시간은 결과에 없어 0. */
export function cycleReviewProgress(r: CycleReviewResponse): CycleProgress {
  const { total, completed } = r.summary;
  // 취소로 닫힌 이슈는 사이클 카드처럼 옅은 색(CANCELED)으로 나눈다 — 나머지 완료는 DONE.
  // 완료 수는 요약 값을 믿고(done 불변), 취소만 목록에서 센다.
  const canceled = r.completed.filter((i) => i.status === 'CANCELED').length;
  const byStatus: Record<string, number> = {};
  if (completed - canceled > 0) byStatus.DONE = completed - canceled;
  if (canceled > 0) byStatus.CANCELED = canceled;
  return {
    cycleId: r.cycle.id,
    total,
    done: completed,
    byStatus,
    estimateMinutes: 0,
    spentMinutes: 0,
    remainingMinutes: 0,
  };
}

/** 이월 결과 문구 — 결과가 없으면 null(칩을 그리지 않는다). */
export function cycleOutcomeText(item: CycleReviewItem): string | null {
  switch (item.outcome) {
    case 'CARRIED':
      return item.targetCycle ? `${item.targetCycle.name} 로 넘김` : '넘김';
    case 'DONE_LATER':
      return item.targetCycle ? `${item.targetCycle.name} 에서 완료` : '나중에 완료';
    case 'NOT_CARRIED':
      return '넘기지 않음';
    default:
      return null;
  }
}

/** 「12월 5일」 — 시각(Instant)을 KST 날짜로 바꾼 뒤 표기(브라우저 시간대와 무관), 올해(KST)가 아니면 연도를 붙인다. 해석 못 하면 ''. */
function monthDayText(iso: string | null | undefined, now: Date): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return formatDateOnlyMonthDay(kstDateKey(d), now);
}

/** 이슈 완료 날짜 — 「12월 5일 완료」, 없으면 ''. */
export function closedDayText(closedAt: string | null, now: Date = new Date()): string {
  const day = monthDayText(closedAt, now);
  return day ? `${day} 완료` : '';
}

/** 사이클 완료 처리 날짜 — 「완료 처리 12월 9일」, 없으면 ''. */
export function completedOnText(completedAt: string | null | undefined, now: Date = new Date()): string {
  const day = monthDayText(completedAt, now);
  return day ? `완료 처리 ${day}` : '';
}

/** 에픽 묶음 — key 는 epicGroupOf 의 키, 에픽 없는 이슈는 'epic-none'. */
export interface CycleEpicGroup {
  key: string;
  label: string;
  items: CycleReviewItem[];
}

const NONE_KEY = 'epic-none';

/**
 * 결과 항목을 부모 에픽별로 묶는다 — 순서는 목록과 같다(같은 프로젝트 에픽 번호순 → 다른 프로젝트 → 볼 수 없는 에픽 → 에픽 없음).
 * 하위 태스크는 스토리 부모의 에픽(parent.epic)으로 묶는다. 같은 프로젝트 에픽 라벨은 제목, 다른 프로젝트는 「키 제목」.
 */
export function groupReviewByEpic(items: readonly CycleReviewItem[], projectKey: string): CycleEpicGroup[] {
  const map = new Map<string, { ref: EpicGroupRef; group: CycleEpicGroup }>();
  const none: CycleReviewItem[] = [];
  for (const it of items) {
    const epic = issueEpicOf(it);
    if (!epic) {
      none.push(it);
      continue;
    }
    const ref = epicGroupOf(epic, projectKey);
    const found = map.get(ref.key);
    if (found) {
      found.group.items.push(it);
      continue;
    }
    let label: string;
    if (isHiddenParent(epic)) label = parentTitleLabel(epic);
    else if (ref.projectKey) label = `${formatIssueKey(parentProjectKey(epic, projectKey), epic.number)} ${epic.title}`;
    else label = epic.title;
    map.set(ref.key, { ref, group: { key: ref.key, label, items: [it] } });
  }
  const groups = [...map.values()].sort((a, b) => compareEpicGroups(a.ref, b.ref)).map((v) => v.group);
  if (none.length > 0) groups.push({ key: NONE_KEY, label: '에픽 없음', items: none });
  return groups;
}

/** 묶기 기준 — 에픽별 / 유형별. */
export type CycleGroupBy = 'epic' | 'type';

export const CYCLE_GROUP_BY_STORAGE_KEY = 'cycleDetail.groupBy';

/** 저장된 묶기 기준 — 없거나 모르는 값·저장소 오류면 'epic'. */
export function readCycleGroupBy(): CycleGroupBy {
  try {
    return localStorage.getItem(CYCLE_GROUP_BY_STORAGE_KEY) === 'type' ? 'type' : 'epic';
  } catch {
    return 'epic';
  }
}

/** 묶기 기준 저장 — 저장소를 못 쓰는 환경(사생활 모드 등)의 예외는 삼킨다. */
export function writeCycleGroupBy(v: CycleGroupBy): void {
  try {
    localStorage.setItem(CYCLE_GROUP_BY_STORAGE_KEY, v);
  } catch {
    // 저장 실패는 무시 — 다음 방문에 기본값으로 열릴 뿐이다.
  }
}
