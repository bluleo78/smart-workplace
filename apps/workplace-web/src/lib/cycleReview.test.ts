// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';

import type { CycleReviewItem, CycleReviewResponse, CycleSummary } from '../types/cycle';
import type { ParentRef } from '../types/issue';
import {
  closedDayText,
  completedOnText,
  CYCLE_GROUP_BY_STORAGE_KEY,
  cycleOutcomeText,
  cycleReviewProgress,
  cycleReviewSummaryText,
  groupReviewByEpic,
  readCycleGroupBy,
  writeCycleGroupBy,
} from './cycleReview';

const cyc = (id: number, name: string): CycleSummary => ({ id, name, status: 'ACTIVE' });
const S14 = cyc(14, 'S14');
const S15 = cyc(15, 'S15');

const type = (name: string) => ({ id: name === 'EPIC' ? 1 : 2, name, color: null, icon: null }) as never;

function item(o: Partial<CycleReviewItem> = {}): CycleReviewItem {
  return {
    key: 'WP-1',
    number: 1,
    title: '이슈',
    type: null,
    status: 'DONE',
    statusId: null,
    statusName: null,
    statusColor: null,
    closedAt: null,
    assignees: [],
    parent: null,
    outcome: null,
    targetCycle: null,
    ...o,
  };
}

function review(o: {
  ended?: boolean;
  completed?: number;
  rest?: number;
  notCarried?: number;
  carriedTo?: { cycle: CycleSummary; count: number }[];
  total?: number;
}): CycleReviewResponse {
  return {
    cycle: { id: 7 } as never,
    ended: o.ended ?? true,
    cutoff: null,
    summary: {
      total: o.total ?? 0,
      completed: o.completed ?? 0,
      rest: o.rest ?? 0,
      notCarried: o.notCarried ?? 0,
      carriedTo: o.carriedTo ?? [],
    },
    completed: [],
    rest: [],
  };
}

describe('cycleReviewSummaryText', () => {
  it('끝난 사이클: 이월처와 넘기지 않음', () => {
    expect(
      cycleReviewSummaryText(review({ completed: 178, rest: 37, carriedTo: [{ cycle: cyc(14, '스프린트 14'), count: 30 }], notCarried: 7 })),
    ).toBe('기간 안 완료 178 · 이월 37(스프린트 14 로 30 · 넘기지 않음 7)');
  });
  it('이월처 둘', () => {
    expect(
      cycleReviewSummaryText(review({ completed: 5, rest: 4, carriedTo: [{ cycle: S14, count: 3 }, { cycle: S15, count: 1 }] })),
    ).toBe('기간 안 완료 5 · 이월 4(S14 로 3 · S15 로 1)');
  });
  it('넘기지 않음만', () => {
    expect(cycleReviewSummaryText(review({ completed: 5, rest: 2, notCarried: 2 }))).toBe('기간 안 완료 5 · 이월 2(넘기지 않음 2)');
  });
  it('이월 0', () => {
    expect(cycleReviewSummaryText(review({ completed: 5, rest: 0 }))).toBe('기간 안 완료 5 · 이월 0');
  });
  it('진행 중 사이클', () => {
    expect(cycleReviewSummaryText(review({ ended: false, completed: 9, rest: 11 }))).toBe('완료 9 · 남은 11');
  });
});

describe('cycleReviewProgress', () => {
  it('요약을 진행 집계로 바꾼다', () => {
    expect(cycleReviewProgress(review({ total: 20, completed: 9 }))).toMatchObject({
      cycleId: 7,
      total: 20,
      done: 9,
      byStatus: { DONE: 9 },
    });
  });
  it('취소로 닫힌 이슈는 CANCELED 로 나눈다', () => {
    const r = {
      ...review({ total: 4, completed: 3 }),
      completed: [item({ number: 1 }), item({ number: 2 }), item({ number: 3, status: 'CANCELED' })],
    };
    const p = cycleReviewProgress(r);
    expect(p.byStatus).toEqual({ DONE: 2, CANCELED: 1 });
    expect(p.done).toBe(3);
  });
  it('done 0 이면 byStatus 비어 있다', () => {
    expect(cycleReviewProgress(review({ total: 3, completed: 0 })).byStatus).toEqual({});
  });
});

describe('cycleOutcomeText', () => {
  it('결과별 문구', () => {
    expect(cycleOutcomeText(item({ outcome: 'CARRIED', targetCycle: S14 }))).toBe('S14 로 넘김');
    expect(cycleOutcomeText(item({ outcome: 'DONE_LATER', targetCycle: S14 }))).toBe('S14 에서 완료');
    expect(cycleOutcomeText(item({ outcome: 'NOT_CARRIED' }))).toBe('넘기지 않음');
    expect(cycleOutcomeText(item({ outcome: null }))).toBeNull();
  });
});

describe('날짜 문구', () => {
  const now = new Date('2026-12-08T00:00:00Z');
  it('closedDayText 는 KST 날짜', () => {
    expect(closedDayText('2026-12-04T16:30:00Z', now)).toBe('12월 5일 완료');
    expect(closedDayText(null, now)).toBe('');
  });
  it('completedOnText', () => {
    expect(completedOnText('2026-12-09T03:00:00Z', now)).toBe('완료 처리 12월 9일');
    expect(completedOnText(null, now)).toBe('');
    expect(completedOnText(undefined, now)).toBe('');
  });
});

describe('groupReviewByEpic', () => {
  const parent = (number: number, title: string, extra: Partial<ParentRef> = {}): ParentRef =>
    ({ number, title, type: type('EPIC'), ...extra }) as ParentRef;
  it('에픽별로 묶고 순서·라벨을 지킨다', () => {
    const items = [
      item({ key: 'WP-10', number: 10, parent: parent(3, '에픽3 제목') }),
      item({ key: 'WP-11', number: 11, parent: parent(1, '에픽1 제목') }),
      item({ key: 'WP-12', number: 12, parent: parent(2, '계획 에픽', { projectKey: 'PLAN' }) }),
      item({ key: 'WP-13', number: 13, parent: parent(0, '', { hidden: true }) }),
      item({ key: 'WP-14', number: 14, parent: null }),
      item({
        key: 'WP-15',
        number: 15,
        parent: { number: 20, title: '스토리', type: type('STORY'), epic: parent(1, '에픽1 제목') } as ParentRef,
      }),
    ];
    const groups = groupReviewByEpic(items, 'WP');
    expect(groups.map((g) => g.key)).toEqual(['epic-1', 'epic-3', 'epic-PLAN-2', 'epic-hidden', 'epic-none']);
    expect(groups.map((g) => g.label)).toEqual(['에픽1 제목', '에픽3 제목', 'PLAN-2 계획 에픽', '볼 수 없는 에픽', '에픽 없음']);
    expect(groups[0].items.map((i) => i.key)).toEqual(['WP-11', 'WP-15']);
  });
});

describe('cycleGroupBy 저장', () => {
  beforeEach(() => localStorage.clear());
  it('기본·저장·잘못된 값', () => {
    expect(readCycleGroupBy()).toBe('epic');
    localStorage.setItem(CYCLE_GROUP_BY_STORAGE_KEY, 'type');
    expect(readCycleGroupBy()).toBe('type');
    localStorage.setItem(CYCLE_GROUP_BY_STORAGE_KEY, 'zzz');
    expect(readCycleGroupBy()).toBe('epic');
  });
  it('write 뒤 read', () => {
    writeCycleGroupBy('type');
    expect(readCycleGroupBy()).toBe('type');
  });
});
