import { describe, expect, it } from 'vitest';

import { isUtcDatePast } from './formatters';

// WP-2174 — 만료 판정을 컴포넌트 렌더가 아니라 이 보조 함수가 한다(렌더 중 Date.now() 직접 호출은
// react-hooks/purity 오류). 기준 시각은 실행 시각이라 과거·미래로 뚫린 값을 쓴다.
describe('isUtcDatePast', () => {
  it('지난 시각이면 true — 오프셋 있는(OffsetDateTime) 문자열도 판정한다', () => {
    expect(isUtcDatePast('2020-01-01T12:00:00+09:00')).toBe(true);
    expect(isUtcDatePast('2020-01-01T03:00:00Z')).toBe(true);
  });

  it('아직 오지 않은 시각이면 false', () => {
    expect(isUtcDatePast('2099-12-31T12:00:00+09:00')).toBe(false);
    expect(isUtcDatePast('2099-12-31')).toBe(false);
  });

  it('null/undefined/빈 문자열은 지나지 않은 것으로 본다 — 호출부가 「예정」을 그대로 두게', () => {
    expect(isUtcDatePast(null)).toBe(false);
    expect(isUtcDatePast(undefined)).toBe(false);
    expect(isUtcDatePast('')).toBe(false);
  });

  it('파싱할 수 없는 값은 지나지 않은 것으로 본다(예정 유지)', () => {
    expect(isUtcDatePast('not-a-date')).toBe(false);
  });
});