import { describe, expect, test } from 'vitest';

import { countVisibleAttachments } from './mailAttachmentFit';

describe('countVisibleAttachments', () => {
  test('모두 들어가면(폭이 정확히 같아도) 전부 — 「+n개」 자리를 빼지 않는다', () => {
    expect(
      countVisibleAttachments({ chipWidths: [100, 100], containerWidth: 210, gap: 10, moreWidth: 50 }),
    ).toBe(2);
  });

  test('모두 안 들어가면 「+n개」 자리를 빼고 센다', () => {
    // 2개면 100+10+100+10+50=270 > 250 → 1개
    expect(
      countVisibleAttachments({ chipWidths: [100, 100, 100], containerWidth: 250, gap: 10, moreWidth: 50 }),
    ).toBe(1);
    // 2개면 270 ≤ 280 → 2개
    expect(
      countVisibleAttachments({ chipWidths: [100, 100, 100], containerWidth: 280, gap: 10, moreWidth: 50 }),
    ).toBe(2);
  });

  test('칸 폭이 0 이하(재지 못함)이면 전부', () => {
    expect(
      countVisibleAttachments({ chipWidths: [100, 100, 100], containerWidth: 0, gap: 10, moreWidth: 50 }),
    ).toBe(3);
    expect(
      countVisibleAttachments({ chipWidths: [100, 100, 100], containerWidth: -5, gap: 10, moreWidth: 50 }),
    ).toBe(3);
  });

  test('경계: 「+n개」까지 더한 폭이 정확히 같으면 들어간다', () => {
    // 일부: 100+10+100+10+50 = 270 == 270 → 2개
    expect(
      countVisibleAttachments({ chipWidths: [100, 100, 100], containerWidth: 270, gap: 10, moreWidth: 50 }),
    ).toBe(2);
    // 한 칸 모자라면 1개
    expect(
      countVisibleAttachments({ chipWidths: [100, 100, 100], containerWidth: 269, gap: 10, moreWidth: 50 }),
    ).toBe(1);
  });

  test('빈 배열은 0', () => {
    expect(
      countVisibleAttachments({ chipWidths: [], containerWidth: 300, gap: 10, moreWidth: 50 }),
    ).toBe(0);
  });

  test('칩 폭이 제각각이면 앞에서부터 센다 — 넓은 둘째 칩에서 멈춘다', () => {
    // 뒤의 50px 칩이 남는 자리에 들어가더라도 순서를 건너뛰지 않는다.
    expect(
      countVisibleAttachments({ chipWidths: [50, 200, 50], containerWidth: 200, gap: 10, moreWidth: 50 }),
    ).toBe(1);
  });

  test('아무리 좁아도 최소 1 — 첨부가 1개뿐일 때도 같다', () => {
    expect(
      countVisibleAttachments({ chipWidths: [300], containerWidth: 100, gap: 10, moreWidth: 50 }),
    ).toBe(1);
    expect(
      countVisibleAttachments({ chipWidths: [100, 100, 100], containerWidth: 1, gap: 10, moreWidth: 50 }),
    ).toBe(1);
  });
});
