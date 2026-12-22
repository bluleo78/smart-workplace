import { describe, expect, it } from 'vitest';

import { EMPTY_GLYPH, formatStorageSize } from './formatters';

// WP-3129 드라이브 사이드바 저장 공간 표기 — 「숫자 + 공백 + 단위」, 정수면 소수점 없이(10 GB), 소수는 그대로(1.5 GB).
describe('formatStorageSize (WP-3129)', () => {
  it('1 KB 미만은 바이트 그대로', () => {
    expect(formatStorageSize(0)).toBe('0 B');
    expect(formatStorageSize(512)).toBe('512 B');
  });

  it('정수 단위는 소수점을 떼고, 소수가 있으면 그대로 둔다', () => {
    expect(formatStorageSize(1024)).toBe('1 KB');
    expect(formatStorageSize(2_147_483_648)).toBe('2 GB');
    expect(formatStorageSize(10_737_418_240)).toBe('10 GB');
    expect(formatStorageSize(1_610_612_736)).toBe('1.5 GB');
    expect(formatStorageSize(57_461_965)).toBe('54.8 MB');
  });

  it('toFixed(1) 이 .0 으로 떨어지는 값(10.04 GB)도 소수점 없이 쓴다', () => {
    expect(formatStorageSize(10_780_000_000)).toBe('10 GB');
  });

  it('단위 경계 바로 아래 값은 「1024 MB」 대신 다음 단위로 올린다', () => {
    expect(formatStorageSize(1_048_570)).toBe('1 MB');
    expect(formatStorageSize(1_073_700_000)).toBe('1 GB');
  });

  // 리뷰 후속(PR #3253): GB 에서 멈추면 1 TB 이상이 「1024 GB」·「1536 GB」로 보였다.
  it('1 TB 이상은 TB 로 올린다', () => {
    expect(formatStorageSize(1_099_511_627_776)).toBe('1 TB');
    expect(formatStorageSize(1_649_267_441_664)).toBe('1.5 TB');
    expect(formatStorageSize(1_099_500_000_000)).toBe('1 TB');
    expect(formatStorageSize(1_073_741_824 * 1023)).toBe('1023 GB');
  });

  // 리뷰 후속(PR #3253): 숫자가 아닌 값(빠진 내역 칸)은 「NaN B」 대신 빈 값 표시.
  it('NaN·Infinity·음수는 EMPTY_GLYPH', () => {
    expect(formatStorageSize(Number.NaN)).toBe(EMPTY_GLYPH);
    expect(formatStorageSize(Number.POSITIVE_INFINITY)).toBe(EMPTY_GLYPH);
    expect(formatStorageSize(-1)).toBe(EMPTY_GLYPH);
  });
});
