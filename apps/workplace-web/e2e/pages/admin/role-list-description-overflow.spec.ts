// /settings/roles — 설명이 긴 역할이 있어도 표가 컨테이너를 넘지 않고 삭제 버튼이 보인다(WP-2592).
// 데스크톱 설명 셀이 nowrap 으로 렌더돼 표가 가로로 늘어나던 결함 — jsdom 이 폭을 못 재므로 @layout 실측.

import { expect, test } from '../../fixtures/auth.fixture';
import { setupAdminAuth } from '../../fixtures/admin.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { createRole } from '../../factories/auth.factory';

const LONG_DESC = '긴설명 '.repeat(64).slice(0, 255);
const LONG_NAME = 'VERY_LONG_ROLE_NAME_'.repeat(3).slice(0, 49);

async function mockRoles(page: Parameters<typeof setupAdminAuth>[0]) {
  await setupAdminAuth(page);
  await mockApi(page, 'GET', '/api/v1/roles', [
    createRole({ id: 1, name: 'USER', description: '일반 사용자', isSystem: true }),
    createRole({ id: 3, name: 'LONGDESC', description: LONG_DESC, isSystem: false }),
    createRole({ id: 4, name: 'NODESC', description: null, isSystem: false }),
    createRole({ id: 5, name: LONG_NAME, description: LONG_DESC, isSystem: false }),
  ]);
}

// 표 scrollWidth 와 컨테이너 폭, 삭제 버튼 위치를 잰다
async function measure(page: Parameters<typeof setupAdminAuth>[0], label: string) {
  const table = page.getByRole('table', { name: '역할 목록' });
  const box = await table.evaluate((el) => {
    const c = el.parentElement!;
    const r = c.getBoundingClientRect();
    return { scrollWidth: el.scrollWidth, tableWidth: el.getBoundingClientRect().width, clientWidth: c.clientWidth, right: r.right, containerScrollWidth: c.scrollWidth };
  });
  const btn = await page.getByRole('button', { name: label }).boundingBox();
  return { box, btn };
}

test.describe('/settings/roles — 설명 열 잘림 (WP-2592)', () => {
  for (const width of [1024, 1280, 1440]) {
    test(`${width}px: 긴 설명 역할이 있어도 표가 넘치지 않고 삭제 버튼이 보인다`, { tag: '@layout' }, async ({ adminPage: page }) => {
      await page.setViewportSize({ width, height: 800 });
      await mockRoles(page);
      await page.goto('/settings/roles');
      await expect(page.getByRole('link', { name: 'LONGDESC' })).toBeVisible();

      const { box, btn } = await measure(page, 'LONGDESC 역할 삭제');
      expect(box.scrollWidth).toBeLessThanOrEqual(box.clientWidth);
      expect(box.containerScrollWidth).toBeLessThanOrEqual(box.clientWidth);
      expect(btn).not.toBeNull();
      expect(btn!.x + btn!.width).toBeLessThanOrEqual(box.right);
      expect(btn!.x + btn!.width).toBeLessThanOrEqual(width);

      // 설명 셀은 말줄임으로 잘리고 전문은 title 로 남는다
      const cell = page.getByTestId('role-row-3').getByRole('cell').nth(2);
      const style = await cell.evaluate((el) => {
        const s = getComputedStyle(el);
        return { textOverflow: s.textOverflow, overflow: s.overflow };
      });
      expect(style.textOverflow).toBe('ellipsis');
      expect(style.overflow).toBe('hidden');
      await expect(cell).toHaveAttribute('title', LONG_DESC);

      // 설명이 없으면 '-' 로 열이 그대로 보인다
      await expect(page.getByRole('row', { name: /NODESC/ }).getByRole('cell', { name: '-', exact: true })).toBeVisible();
    });
  }

  test('1024px: 이름도 매우 길 때 삭제 버튼 위치를 잰다', { tag: '@layout' }, async ({ adminPage: page }) => {
    await page.setViewportSize({ width: 1024, height: 800 });
    await mockRoles(page);
    await page.goto('/settings/roles');
    await expect(page.getByRole('link', { name: LONG_NAME })).toBeVisible();
    const { box, btn } = await measure(page, `${LONG_NAME} 역할 삭제`);
    expect(box.scrollWidth).toBeLessThanOrEqual(box.clientWidth);
    expect(btn).not.toBeNull();
    expect(btn!.x + btn!.width).toBeLessThanOrEqual(box.right);
  });

  test('390px 모바일: 가로 넘침이 없다', { tag: '@layout' }, async ({ adminPage: page }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    await mockRoles(page);
    await page.goto('/settings/roles');
    await expect(page.getByRole('link', { name: 'LONGDESC' })).toBeVisible();
    const { box, btn } = await measure(page, 'LONGDESC 역할 삭제');
    expect(box.scrollWidth).toBeLessThanOrEqual(box.clientWidth);
    expect(btn!.x + btn!.width).toBeLessThanOrEqual(390);
    await expect(page.getByRole('columnheader', { name: '설명' })).toBeHidden();
  });
});
