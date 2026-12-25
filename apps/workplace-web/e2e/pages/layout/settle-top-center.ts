// 상단 가운데 묶음·머리 줄 배치가 멈추기를 기다리는 E2E 도우미 — 폭을 재는 @layout 스펙이 함께 쓴다.
import { expect, type Page } from '@playwright/test';

/**
 * 상단 가운데 묶음(AI·검색·「?」)과 머리 줄 왼쪽 묶음의 자리가 500ms 동안 그대로일 때까지 기다린다 —
 * 밀도 단계(~250ms)와 left 전환(200ms)이 끝난 뒤에 판정하려고. 창 폭을 바꾼 직후에는 옛 배치가 남아 있어 바로 재면 이전 폭의 값이 나온다.
 */
export async function settleTopCenter(page: Page) {
  let previous = '';
  let since = Date.now();
  await expect
    .poll(
      async () => {
        const now = await page.evaluate(() => {
          const chip = document.querySelector<HTMLElement>('[data-ai-chip]');
          if (!chip) return '';
          const r = chip.getBoundingClientRect();
          const group = document.querySelector<HTMLElement>('[data-ai-left-group]')?.getBoundingClientRect();
          return [
            innerWidth,
            r.left,
            r.width,
            chip.style.getPropertyValue('--ai-actions-width'),
            chip.hasAttribute('data-ai-docked'),
            group?.left,
            group?.width,
          ].join('|');
        });
        if (now !== previous) {
          previous = now;
          since = Date.now();
        }
        return now !== '' && Date.now() - since >= 500;
      },
      { intervals: [50] },
    )
    .toBe(true);
}
