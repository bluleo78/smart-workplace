// formatDateRangeShort(WP-2511) — 모바일 이니셔티브 에픽 행의 짧은 기간 표기.
import { describe, expect, it } from 'vitest';

import { formatDateRangeShort } from './formatters';

describe('formatDateRangeShort', () => {
  it('둘 다 있으면 MM-DD ~ MM-DD', () => {
    expect(formatDateRangeShort('2026-11-03', '2027-01-29')).toBe('11-03 ~ 01-29');
  });
  it('둘 다 없으면 「—」', () => {
    expect(formatDateRangeShort(null, null)).toBe('—');
  });
  it('시작만/종료만 있으면 열린 범위', () => {
    expect(formatDateRangeShort('2026-11-03', null)).toBe('11-03 ~');
    expect(formatDateRangeShort(null, '2027-01-29')).toBe('~ 01-29');
  });
});
