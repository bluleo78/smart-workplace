// WP-1238 정렬 전환 규칙 — 열 머리 순환·메뉴 기준/방향 고르기·기본(수정일 내림차순) 정규화·단일 쓰기 경로(withSortParams).
import { describe, expect, it } from 'vitest';

import {
  columnSortKey,
  cycleHeaderSort,
  displayedSort,
  normalizeSort,
  pickSortDirection,
  pickSortKey,
  sortChipLabel,
  sortMenuModel,
  withSortParams,
} from './issueSort';

describe('cycleHeaderSort — 열 머리 클릭', () => {
  it('같은 열은 오름차순 → 내림차순 → 기본으로 돈다', () => {
    const asc = cycleHeaderSort(null, 'dueDate');
    expect(asc).toEqual({ key: 'dueDate', direction: 'asc' });
    const desc = cycleHeaderSort(asc, 'dueDate');
    expect(desc).toEqual({ key: 'dueDate', direction: 'desc' });
    expect(cycleHeaderSort(desc, 'dueDate')).toBeNull();
  });

  it('다른 열을 누르면 그 열 오름차순', () => {
    expect(cycleHeaderSort({ key: 'dueDate', direction: 'desc' }, 'status')).toEqual({ key: 'status', direction: 'asc' });
  });

  it('수정일은 내림차순이 기본이라 오름차순 → 기본 두 단계로 돈다', () => {
    const asc = cycleHeaderSort(null, 'updatedAt');
    expect(asc).toEqual({ key: 'updatedAt', direction: 'asc' });
    expect(cycleHeaderSort(asc, 'updatedAt')).toBeNull();
  });
});

describe('시간 열 정렬 키(WP-2307)', () => {
  it('예상·남은 열은 같은 이름의 정렬 키, 쓴 시간 열은 정렬할 수 없다', () => {
    expect(columnSortKey('estimate')).toBe('estimate');
    expect(columnSortKey('remaining')).toBe('remaining');
    expect(columnSortKey('spent')).toBeUndefined();
  });

  it('칩 문구에 「예상」「남은」 라벨이 쓰인다', () => {
    expect(sortChipLabel({ key: 'estimate', direction: 'asc' })).toBe('정렬: 예상 ↑');
    expect(sortChipLabel({ key: 'remaining', direction: 'desc' })).toBe('정렬: 남은 ↓');
  });
});

describe('메뉴 — 기준·방향 고르기', () => {
  it('기본에서 기준을 고르면 오름차순, 고른 상태면 지금 방향을 지킨다', () => {
    expect(pickSortKey(null, 'priority')).toEqual({ key: 'priority', direction: 'asc' });
    expect(pickSortKey({ key: 'dueDate', direction: 'desc' }, 'priority')).toEqual({ key: 'priority', direction: 'desc' });
  });

  it('기본에서 수정일을 고르거나 내림차순을 골라도 기본 그대로(null)다', () => {
    expect(pickSortKey(null, 'updatedAt')).toBeNull();
    expect(pickSortDirection(null, 'desc')).toBeNull();
    expect(pickSortKey({ key: 'dueDate', direction: 'desc' }, 'updatedAt')).toBeNull();
  });

  it('기본에서 오름차순을 고르면 수정일 오름차순', () => {
    expect(pickSortDirection(null, 'asc')).toEqual({ key: 'updatedAt', direction: 'asc' });
  });

  it('기본 상태의 체크 표시는 수정일·내림차순, 칩은 「정렬」', () => {
    expect(displayedSort(null)).toEqual({ key: 'updatedAt', direction: 'desc' });
    expect(sortChipLabel(null)).toBe('정렬');
    expect(sortChipLabel({ key: 'dueDate', direction: 'asc' })).toBe('정렬: 마감일 ↑');
    // 끝난 이슈 아래로를 끄면(WP-2103 리뷰 후속) 기본 순서가 아님을 칩 문구로도 알린다.
    expect(sortChipLabel(null, true)).toBe('정렬 · 끝난 이슈 섞음');
    expect(sortChipLabel({ key: 'dueDate', direction: 'asc' }, true)).toBe('정렬: 마감일 ↑ · 끝난 이슈 섞음');
  });

  it('normalizeSort 는 수정일 내림차순만 null 로 바꾼다', () => {
    expect(normalizeSort({ key: 'updatedAt', direction: 'desc' })).toBeNull();
    expect(normalizeSort({ key: 'updatedAt', direction: 'asc' })).toEqual({ key: 'updatedAt', direction: 'asc' });
  });
});

describe('withSortParams — 정렬 쓰기의 단일 경로', () => {
  it('필터·보기·그룹 원값(none)·열은 두고 정렬만 바꾼 정규형을 만든다', () => {
    const prev = new URLSearchParams('direction=asc&priority=HIGH&view=board&group=none&cols=due&sort=dueDate&boardTab=3');
    const next = withSortParams(prev, { key: 'status', direction: 'desc' });
    expect(next.toString()).toBe('view=board&group=none&priority=HIGH&sort=status&direction=desc&boardTab=3&cols=due');
  });

  it('「모든 이슈」 프로젝트 칩(project)은 정렬을 바꿔도 남는다(WP-2316 라이브 검증)', () => {
    const prev = new URLSearchParams('project=CLA,IMS&priority=HIGH');
    const next = withSortParams(prev, { key: 'priority', direction: 'asc' });
    expect(next.get('project')).toBe('CLA,IMS');
    expect(next.get('sort')).toBe('priority');
    expect(withSortParams(new URLSearchParams('priority=HIGH'), null).has('project')).toBe(false);
  });

  it('null·기본과 같은 정렬이면 sort·direction 이 사라진다', () => {
    const prev = new URLSearchParams('priority=HIGH&sort=dueDate&direction=asc');
    expect(withSortParams(prev, null).toString()).toBe('priority=HIGH');
    expect(withSortParams(prev, { key: 'updatedAt', direction: 'desc' }).toString()).toBe('priority=HIGH');
  });

  it('같은 정렬은 원래 쿼리 순서와 무관하게 같은 주소가 된다', () => {
    const s = { key: 'assignee', direction: 'asc' } as const;
    expect(withSortParams(new URLSearchParams('label=3&priority=HIGH'), s).toString())
      .toBe(withSortParams(new URLSearchParams('priority=HIGH&label=3&sort=dueDate'), s).toString());
  });
});

describe('보고자 정렬 (WP-2321)', () => {
  // WP-2307 이 시간 정렬(예상·남은)을 보고자 뒤에 더해 「맨 끝」 대신 메뉴에 보고자 기준이 있는지만 본다
  it('정렬 메뉴 기준에 보고자가 있고 열 머리도 보고자 정렬에 연결된다', () => {
    const keys = sortMenuModel(null).keys;
    expect(keys.find((k) => k.value === 'reporter')).toMatchObject({ value: 'reporter', label: '보고자' });
    expect(columnSortKey('reporter')).toBe('reporter');
  });
});
