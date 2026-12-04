// 이슈 개발 탭 표시 라벨·정렬 순수 함수 테스트(WP-2341).

import { describe, expect, it } from 'vitest';

import type { IssueDevelopment } from '../../../types/issueDevelopment';
import {
  developmentCount,
  mrStateBadgeVariant,
  mrStateLabel,
  orderByTime,
  pipelineBadgeVariant,
  pipelineLabel,
  safeExternalUrl,
  shortSha,
} from './issueDevelopmentLabels';

describe('mrStateLabel / mrStateBadgeVariant', () => {
  it('MR 상태를 한국어로 바꾸고 모르는 값은 원문을 쓴다', () => {
    expect(mrStateLabel('OPENED')).toBe('열림');
    expect(mrStateLabel('MERGED')).toBe('머지됨');
    expect(mrStateLabel('CLOSED')).toBe('닫힘');
    expect(mrStateLabel('LOCKED')).toBe('LOCKED');
  });

  it('열림 info, 머지됨 success, 그 밖은 secondary', () => {
    expect(mrStateBadgeVariant('OPENED')).toBe('info');
    expect(mrStateBadgeVariant('MERGED')).toBe('success');
    expect(mrStateBadgeVariant('CLOSED')).toBe('secondary');
    expect(mrStateBadgeVariant('LOCKED')).toBe('secondary');
  });
});

describe('pipelineLabel / pipelineBadgeVariant', () => {
  it('null 은 없음', () => {
    expect(pipelineLabel(null)).toBe('없음');
    expect(pipelineBadgeVariant(null)).toBeNull();
  });

  it('상태별 라벨', () => {
    expect(pipelineLabel('success')).toBe('통과');
    expect(pipelineLabel('failed')).toBe('실패');
    for (const s of ['running', 'pending', 'created', 'preparing', 'waiting_for_resource', 'scheduled']) {
      expect(pipelineLabel(s)).toBe('실행 중');
    }
    expect(pipelineLabel('canceled')).toBe('취소됨');
    expect(pipelineLabel('skipped')).toBe('건너뜀');
    expect(pipelineLabel('manual')).toBe('수동 대기');
    expect(pipelineLabel('weird')).toBe('weird');
  });

  it('상태별 배지 변형', () => {
    expect(pipelineBadgeVariant('success')).toBe('success');
    expect(pipelineBadgeVariant('failed')).toBe('destructive');
    for (const s of ['running', 'pending', 'created', 'preparing', 'waiting_for_resource', 'scheduled']) {
      expect(pipelineBadgeVariant(s)).toBe('info');
    }
    for (const s of ['canceled', 'skipped', 'manual']) {
      expect(pipelineBadgeVariant(s)).toBe('secondary');
    }
  });

  it('모르는 상태는 원문 라벨에 secondary 칩', () => {
    expect(pipelineBadgeVariant('weird')).toBe('secondary');
  });
});

describe('safeExternalUrl', () => {
  it('http/https 만 원문을 돌려준다', () => {
    const u = 'https://gitlab.example.com/a/b/-/merge_requests/7';
    expect(safeExternalUrl(u)).toBe(u);
    expect(safeExternalUrl('http://gitlab.example.com/a')).toBe('http://gitlab.example.com/a');
  });

  it('그 밖의 스킴·빈 값·파싱 불가는 null', () => {
    expect(safeExternalUrl('javascript:alert(1)')).toBeNull();
    expect(safeExternalUrl('data:text/html,hi')).toBeNull();
    expect(safeExternalUrl('ftp://example.com/a')).toBeNull();
    expect(safeExternalUrl('')).toBeNull();
    expect(safeExternalUrl(null)).toBeNull();
    expect(safeExternalUrl(undefined)).toBeNull();
    expect(safeExternalUrl('not a url')).toBeNull();
  });
});

describe('shortSha', () => {
  it('앞 7자를 돌려준다', () => {
    expect(shortSha('a1b2c3d4e5f6')).toBe('a1b2c3d');
    expect(shortSha('abc')).toBe('abc');
  });
});

describe('orderByTime', () => {
  type Row = { id: string; at: string | null };
  const rows: Row[] = [
    { id: 'none1', at: null },
    { id: 'b', at: '2026-12-02T00:00:00Z' },
    { id: 'a', at: '2026-12-01T00:00:00Z' },
    { id: 'bad', at: 'not-a-date' },
    { id: 'c', at: '2026-12-03T00:00:00Z' },
    { id: 'none2', at: null },
  ];
  const at = (r: Row) => r.at;

  it('oldest 는 오름차순이고 시각 없는 항목은 맨 뒤', () => {
    expect(orderByTime(rows, at, 'oldest').map((r) => r.id)).toEqual(['a', 'b', 'c', 'none1', 'bad', 'none2']);
  });

  it('newest 는 내림차순이고 시각 없는 항목도 맨 뒤', () => {
    expect(orderByTime(rows, at, 'newest').map((r) => r.id)).toEqual(['c', 'b', 'a', 'none1', 'bad', 'none2']);
  });

  it('같은 시각은 입력 순서를 유지하고 원본을 바꾸지 않는다', () => {
    const same: Row[] = [
      { id: 'x', at: '2026-12-01T00:00:00Z' },
      { id: 'y', at: '2026-12-01T00:00:00Z' },
      { id: 'z', at: '2026-12-01T00:00:00Z' },
    ];
    expect(orderByTime(same, at, 'newest').map((r) => r.id)).toEqual(['x', 'y', 'z']);
    expect(orderByTime(same, at, 'oldest').map((r) => r.id)).toEqual(['x', 'y', 'z']);
    expect(rows[0].id).toBe('none1');
  });
});

describe('developmentCount', () => {
  it('MR·브랜치·커밋 개수의 합', () => {
    const d = {
      connected: true,
      enabled: true,
      lastSyncedAt: null,
      lastError: null,
      mergeRequests: [{}, {}],
      branches: [{}],
      commits: [{}, {}, {}],
    } as unknown as IssueDevelopment;
    expect(developmentCount(d)).toBe(6);
  });
});
