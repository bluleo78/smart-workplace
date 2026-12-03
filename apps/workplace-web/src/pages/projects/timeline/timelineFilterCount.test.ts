// 타임라인 필터 수·「전체 해제」 순수 함수 테스트(WP-2320) — 목록 주소에서 걸려 온 보고자 조건도 세고 지운다.
import { describe, expect, it } from 'vitest';

import { filtersToParams, parseFilters } from '../../../lib/issueFilters';
import { clearedTimelineFacets, timelineActiveFilterCount } from './useTimelineFilterControls';

describe('timelineActiveFilterCount', () => {
  it('보고자만 걸려 있어도 1 로 센다', () => {
    expect(timelineActiveFilterCount(parseFilters(new URLSearchParams('reporter=3')))).toBe(1);
  });

  it('조건이 없으면 0, 담당자·라벨이면 2', () => {
    expect(timelineActiveFilterCount(parseFilters(new URLSearchParams('')))).toBe(0);
    expect(timelineActiveFilterCount(parseFilters(new URLSearchParams('assignee=2&label=5')))).toBe(2);
  });
});

describe('clearedTimelineFacets', () => {
  it('보고자까지 비우고 검색어는 남긴다', () => {
    const cleared = clearedTimelineFacets(parseFilters(new URLSearchParams('q=결제&reporter=3&assignee=2&label=5')));
    expect(filtersToParams(cleared, 'list', null).toString()).toBe('q=%EA%B2%B0%EC%A0%9C');
    expect(timelineActiveFilterCount(cleared)).toBe(0);
  });
});
