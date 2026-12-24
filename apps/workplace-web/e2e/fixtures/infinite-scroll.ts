// 무한 스크롤 선행 로드 판정 — 설정 목록(WP-3322)과 드라이브 「별표」(WP-3407) E2E 가 함께 쓴다.
// 실제 스크롤·교차 판정이 필요해 Playwright 에서만 쓴다.

import type { Page } from '@playwright/test';

import { expect } from './auth.fixture';
import { nextFrame } from './wait';

/**
 * 목록 끝 200px 앞에서 다음 묶음을 미리 요청하는지 본다(WP-3322).
 * gap = 푸터(sentinel) 위쪽 − 푸터를 담은 스크롤 칸(page-body) 아래쪽. 양수면 푸터가 아직 화면 밖이다.
 * gap 250px 에서는 요청이 없고, 100px 에서는 끝이 보이기 전에 요청이 나가야 한다.
 */
export async function expectPrefetchBeforeEnd(page: Page, footerTestId: string, nextRequests: () => number) {
  const footer = page.getByTestId(footerTestId);
  const gap = () =>
    footer.evaluate((el) => el.getBoundingClientRect().top - el.closest('[data-testid="page-body"]')!.getBoundingClientRect().bottom);
  // 스크롤 뒤 높이가 바뀔 수 있어, 옮기고 다시 재기를 gap 이 목표 ±2px 가 될 때까지 되풀이한다.
  const placeFooter = (target: number) =>
    expect
      .poll(async () => {
        const delta = (await gap()) - target;
        await footer.evaluate((el, by) => el.closest('[data-testid="page-body"]')!.scrollBy(0, by), delta);
        return Math.abs((await gap()) - target);
      })
      .toBeLessThanOrEqual(2);

  await placeFooter(250);
  await nextFrame(page); // 스크롤 뒤 IntersectionObserver 교차 판정이 돌 틈
  // 요청이 시작됐다면 붙잡힌 응답 때문에 푸터에 「불러오는 중…」이 남는다 — 요청 수가 아직 안 세어진 순간의 거짓 통과를 막는다.
  await expect(footer).toHaveText('');
  expect(nextRequests()).toBe(0);

  await placeFooter(100);
  await expect.poll(nextRequests).toBe(1);
  expect(await gap()).toBeGreaterThan(0); // 끝이 아직 보이지 않는데 요청이 나갔다
}
