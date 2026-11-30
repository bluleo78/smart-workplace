import { describe, expect, it } from 'vitest';

import { formatDateOnlyKst } from './formatters';

// WP-2175 리뷰 후속 ④ — 만료 날짜는 서버 알림 문구(KST 고정)와 같은 기준으로 그린다.
// formatDateOnly 는 로컬 타임존이라 UTC 화면에서 하루가 어긋난다 — 이 함수는 어느 시간대에서도 KST 날짜를 낸다.
describe('formatDateOnlyKst', () => {
  it('KST 로 넘어가는 순간은 로컬 날짜가 아니라 KST 날짜를 쓴다', () => {
    // UTC 2026-12-05 15:00 = KST 2026-12-06 00:00 — 로컬이 UTC 여도 12-06 이 나와야 한다.
    expect(formatDateOnlyKst('2026-12-05T20:00:00Z')).toBe('2026-12-06');
    expect(formatDateOnlyKst('2026-12-05T15:00:00Z')).toBe('2026-12-06');
    expect(formatDateOnlyKst('2026-12-05T14:59:59Z')).toBe('2026-12-05');
  });

  it('KST 오프셋이 붙은 입력도 그 날짜 그대로다', () => {
    expect(formatDateOnlyKst('2026-06-21T12:00:00+09:00')).toBe('2026-06-21');
    expect(formatDateOnlyKst('2020-01-01T12:00:00+09:00')).toBe('2020-01-01');
  });

  it('값이 없거나 날짜로 읽지 못하면 -', () => {
    expect(formatDateOnlyKst(null)).toBe('-');
    expect(formatDateOnlyKst(undefined)).toBe('-');
    expect(formatDateOnlyKst('not-a-date')).toBe('-');
  });
});