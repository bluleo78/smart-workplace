import { describe, expect, it } from 'vitest';

import {
  formatMinutes,
  formatMinutesShort,
  parseDuration,
  parseRemainingDuration,
  progressPercent,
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

describe('progressPercent', () => {
  it('반올림·상한 없음·예상 없음', () => {
    expect(progressPercent(330, 480)).toBe(69);
    expect(progressPercent(600, 480)).toBe(125);
    expect(progressPercent(10, null)).toBeNull();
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
