import { describe, expect, it } from 'vitest';

import {
  effectiveEstimate,
  formatMinutes,
  formatMinutesShort,
  overflowAwarePercent,
  parseDuration,
  parseRemainingDuration,
  timeSummaryText,
} from './timeTracking';

// 파서 사례표 전체는 mcp-tools-shared duration.test.ts — 여기는 다시 내보낸 것이 이어졌는지만 본다.
describe('parseDuration', () => {
  it('공유 파서를 그대로 쓴다', () => {
    expect(parseDuration('1h 30m')).toBe(90);
    expect(parseDuration('1:30')).toBe(90);
    expect(parseDuration('0')).toBeNull();
  });
});

describe('formatMinutes', () => {
  it('시간·분 조합', () => {
    expect(formatMinutes(330)).toBe('5시간 30분');
    expect(formatMinutes(480)).toBe('8시간');
    expect(formatMinutes(30)).toBe('30분');
    expect(formatMinutes(0)).toBe('0분');
  });
  it('짧은 꼴', () => {
    expect(formatMinutesShort(330)).toBe('5h 30m');
    expect(formatMinutesShort(480)).toBe('8h');
    expect(formatMinutesShort(30)).toBe('30m');
  });
});

describe('parseRemainingDuration', () => {
  it.each(['0', '0m', '0h', '0:00', '0h 0m', '0.0h'])('%j → 0 (남은 시간은 0 을 받는다)', (v) => {
    expect(parseRemainingDuration(v)).toBe(0);
  });
  it('0 이 아닌 값은 parseDuration 과 같다', () => {
    expect(parseRemainingDuration('1h 30m')).toBe(90);
    expect(parseRemainingDuration('10m')).toBe(10);
  });
  it.each(['', 'abc', '-1h', '0x', '0:75'])('%j → null', (v) => {
    expect(parseRemainingDuration(v)).toBeNull();
  });
});

describe('overflowAwarePercent', () => {
  it('넘치지 않으면 내림·넘치면 올림 — 100% 경계에서 넘침이 숨지 않는다', () => {
    expect(overflowAwarePercent(996, 1000)).toBe(99);
    expect(overflowAwarePercent(1000, 1000)).toBe(100);
    expect(overflowAwarePercent(1004, 1000)).toBe(101);
    expect(overflowAwarePercent(450, 360)).toBe(125);
    expect(overflowAwarePercent(0, 60)).toBe(0);
  });
  it('부동소수 오차 없이 정수로 — 29% 는 29%', () => {
    expect(overflowAwarePercent(1740, 6000)).toBe(29);
  });
  it('전체가 0 이하면 null', () => {
    expect(overflowAwarePercent(10, 0)).toBeNull();
    expect(overflowAwarePercent(10, -5)).toBeNull();
  });
});

describe('timeSummaryText', () => {
  it('예상이 있으면 「쓴 / 예상 예상」, 쓴 값 0 도 같은 짧은 꼴(0m)', () => {
    expect(timeSummaryText(90, 240)).toBe('1h 30m / 4h 예상');
    expect(timeSummaryText(0, 240)).toBe('0m / 4h 예상');
  });
  it('예상이 없거나 0 이면 쓴 값만, 둘 다 없으면 null', () => {
    expect(timeSummaryText(90, null)).toBe('1h 30m');
    expect(timeSummaryText(90, 0)).toBe('1h 30m');
    expect(timeSummaryText(0, null)).toBeNull();
    expect(timeSummaryText(0, 0)).toBeNull();
  });
});

// WP-2835 — 예상 0 이하는 예상 없음과 같다(요약·예상 칸·하위 포함 줄·모바일 칩이 함께 쓴다).
describe('effectiveEstimate', () => {
  it('양수는 그대로, 0·음수·null·undefined 는 null', () => {
    expect(effectiveEstimate(90)).toBe(90);
    expect(effectiveEstimate(0)).toBeNull();
    expect(effectiveEstimate(-5)).toBeNull();
    expect(effectiveEstimate(null)).toBeNull();
    expect(effectiveEstimate(undefined)).toBeNull();
  });
});
