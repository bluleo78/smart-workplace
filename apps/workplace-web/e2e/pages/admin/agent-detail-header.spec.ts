// /settings/agents/:id 머리 줄(WP-3548) — 좁은 데스크톱 창에서는 에이전트 이름이 먼저 보이고 아이디·배지가 먼저 숨는다.
// 잘림·넘침·가림은 jsdom 이 잴 수 없는 기하라 E2E(@layout)로 지킨다.
import type { Locator, Page } from '@playwright/test';

import { createAgent } from '../../../src/test/kits/admin/agentRuntime';
import { mockAgentDetail, mockAgentRuntimeNone } from '../../fixtures/agent-runtime-mock';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

const HANDLE = 'r14a@t.local';
const NAME = 'r14 개발자';
const LONG_NAME = '지역 매장 재고와 발주를 함께 보는 운영 도우미 에이전트';

/** 외부 실행 + 사용 중지 AI 한 명의 상세 — 머리 줄 덧붙임 정보(아이디·「외부」·「사용 중지」)가 모두 있는 상태. */
async function openDetail(page: Page, name: string) {
  const agent = createAgent(100, { username: HANDLE, name, runtime: 'EXTERNAL', runMode: 'EXTERNAL', isActive: false });
  await mockAgentRuntimeNone(page);
  await mockAgentDetail(page, () => [agent]);
  for (const path of ['keys', 'repo-credentials']) await mockApi(page, 'GET', `/api/v1/admin/agents/100/${path}`, []);
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.goto('/settings/agents/100');
  const header = page.getByTestId('page-header');
  await expect(header.getByRole('heading', { level: 1 })).toContainText(name);
  return {
    name: header.getByRole('heading', { level: 1 }).getByText(name, { exact: true }),
    agentBadge: header.getByTestId('agent-badge'),
    handle: header.getByText(HANDLE, { exact: true }),
    mode: header.getByText('외부', { exact: true }),
    inactive: header.getByText('사용 중지', { exact: true }),
  };
}

/**
 * 화면에 실제로 보이는 폭 — 요소 rect 를 overflow 가 visible 이 아닌 조상의 rect(가로·세로)와 상단 가운데 단추 왼쪽 끝으로 자른다.
 * 다음 줄로 밀려 한 줄 높이 밖에서 가려진 항목은 0 이 된다.
 */
function widths(target: Locator) {
  return target.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    let { left, right, top, bottom } = rect;
    for (let p = el.parentElement; p; p = p.parentElement) {
      const style = getComputedStyle(p);
      if (style.overflowX === 'visible' && style.overflowY === 'visible') continue;
      const box = p.getBoundingClientRect();
      left = Math.max(left, box.left);
      right = Math.min(right, box.right);
      top = Math.max(top, box.top);
      bottom = Math.min(bottom, box.bottom);
    }
    const chip = document.querySelector('[data-ai-chip]')?.getBoundingClientRect();
    if (chip && chip.width > 0) right = Math.min(right, chip.left);
    const visible = bottom - top > 1 ? Math.max(0, right - left) : 0;
    return { visible, full: rect.width, left: rect.left, truncated: el.scrollWidth - el.clientWidth };
  });
}

/** 온전히 보임(1px 오차). */
const isWhole = async (target: Locator) => {
  const w = await widths(target);
  return w.full > 0 && w.visible >= w.full - 1;
};

/** 반쯤 보임 — 글자 조각이 남는 상태. */
const isPartial = async (target: Locator) => {
  const w = await widths(target);
  return w.visible > 0 && w.visible < w.full - 1;
};

/** 이름이 말줄임 없이 온전히 보임. */
const isNameWhole = async (target: Locator) => (await widths(target)).truncated <= 0 && (await isWhole(target));

test.describe('/settings/agents/:id 머리 줄', { tag: '@layout' }, () => {
  test('1024px 창의 에이전트 상세 머리 줄에서 이름이 온전히 보이고 아이디가 먼저 숨는다', async ({ adminPage: page }) => {
    const head = await openDetail(page, NAME);

    await expect.poll(() => isNameWhole(head.name)).toBe(true);
    await expect.poll(async () => (await widths(head.handle)).visible).toBe(0);
    for (const item of [head.handle, head.mode, head.inactive]) await expect.poll(() => isPartial(item)).toBe(false);
  });

  test('이름이 아주 길면 1024px 에서 말줄임되고 전체 이름을 title 로 보인다', async ({ adminPage: page }) => {
    const head = await openDetail(page, LONG_NAME);

    await expect(head.name).toHaveAttribute('title', LONG_NAME);
    await expect.poll(async () => (await widths(head.name)).visible).toBeGreaterThanOrEqual(60);
    await expect.poll(async () => (await widths(head.name)).truncated).toBeGreaterThan(0);
    await expect.poll(() => isWhole(head.agentBadge)).toBe(true);
    for (const item of [head.handle, head.mode, head.inactive]) await expect.poll(() => isPartial(item)).toBe(false);
  });

  test('창을 넓혀 가면 「사용 중지」 → 실행 방식 → 아이디 순으로 통째로 나타나고 원래 순서로 놓인다', async ({ adminPage: page }) => {
    const head = await openDetail(page, NAME);
    // 숨기는 순서의 반대로 둔다 — 앞 항목일수록 좁아도 남는다.
    const items = [head.inactive, head.mode, head.handle];
    const seen: number[] = [];

    for (const width of [1120, 1200, 1280, 1360, 1440, 1600, 1920]) {
      await page.setViewportSize({ width, height: 800 });
      let count = 0;
      // 이름은 늘 온전하고, 온전히 보이는 항목은 앞에서부터 이어지며(먼저 숨는 것만 남지 않는다), 반쯤 보이는 항목은 없다.
      await expect
        .poll(async () => {
          const [name, whole, partial] = await Promise.all([
            isNameWhole(head.name),
            Promise.all(items.map(isWhole)),
            Promise.all(items.map(isPartial)),
          ]);
          count = whole.filter(Boolean).length;
          return { name, inOrder: whole.slice(0, count).every(Boolean), partial: partial.includes(true) };
        })
        .toEqual({ name: true, inOrder: true, partial: false });
      seen.push(count);
    }
    // 일부만 보이는 폭을 실제로 지났는지 — 늘 0개나 3개면 순서를 본 것이 아니다.
    expect(seen.some((n) => n === 1 || n === 2)).toBe(true);

    // 다 들어가는 폭에서는 셋 모두 보이고 왼쪽부터 아이디·실행 방식·「사용 중지」 순이다.
    for (const item of items) await expect.poll(() => isWhole(item)).toBe(true);
    const [inactive, mode, handle] = await Promise.all(items.map(async (item) => (await widths(item)).left));
    expect(handle).toBeLessThan(mode);
    expect(mode).toBeLessThan(inactive);
  });
});
