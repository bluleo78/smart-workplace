// duration.ts 테스트(WP-2306) — 웹 timeTracking.test.ts 의 parseDuration 사례표와 같다.
import { describe, expect, it } from 'vitest';
import { parseDuration, todayKst } from './duration.js';

describe('parseDuration', () => {
  it.each(['1h 30m', '1h30m', '1.5h', '90m', '1:30', ' 1H 30M '])('%s → 90', (v) => {
    expect(parseDuration(v)).toBe(90);
  });
  it('숫자만은 시간으로 읽는다', () => {
    expect(parseDuration('2')).toBe(120);
  });
  it('분 단독', () => {
    expect(parseDuration('45m')).toBe(45);
  });
  it.each(['0', '0h', '-1h', 'abc', '', '1:75'])('%j → null', (v) => {
    expect(parseDuration(v)).toBeNull();
  });
});

describe('parseDuration allowZero', () => {
  it.each(['0', '0m', '0h', '0:00', '0h 0m', '0.0h'])('%j → 0', (v) => {
    expect(parseDuration(v, { allowZero: true })).toBe(0);
  });
  it('0 이 아닌 값은 그대로, 읽을 수 없으면 null', () => {
    expect(parseDuration('1h 30m', { allowZero: true })).toBe(90);
    expect(parseDuration('0x', { allowZero: true })).toBeNull();
    expect(parseDuration('0:75', { allowZero: true })).toBeNull();
    expect(parseDuration('', { allowZero: true })).toBeNull();
  });
});

describe('todayKst', () => {
  it('UTC 15시 이후는 KST 로 다음 날이다', () => {
    expect(todayKst(new Date('2026-12-03T16:00:00Z'))).toBe('2026-12-04');
    expect(todayKst(new Date('2026-12-03T14:59:00Z'))).toBe('2026-12-03');
  });
});
