// /settings/users — 역할 열·배지 줄의 기하(@layout, WP-2633). 데스크톱은 「역할」 열, 390px 은 열 없이 이름 아래 배지 줄이고
// 이름·배지가 행 밖으로 넘치지 않는다. 배지·필터 동작 자체는 src/pages/admin/userList.test.tsx 가 지킨다.
import { createUserListItem } from '../../factories/auth.factory';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';

const ROWS = [
  createUserListItem({
    id: 11,
    name: '박서연',
    username: 'seoyeon@example.com',
    roles: [
      { id: 1, name: 'ADMIN' },
      { id: 2, name: 'USER' },
      { id: 3, name: 'PROJECT_MANAGER' },
      { id: 5, name: 'AUDITOR' },
    ],
  }),
];

async function open(page: Parameters<Parameters<typeof test>[2]>[0]['adminPage']) {
  await mockApi(page, 'GET', '/api/v1/users', createPageResponse(ROWS));
  await mockApi(page, 'GET', '/api/v1/roles', []);
  await page.goto('/settings/users');
  await expect(page.getByRole('link', { name: '박서연' })).toBeVisible();
}

test.describe('구성원 목록 역할 열 (WP-2633)', () => {
  test.use({ viewport: { width: 1024, height: 768 } });

  test('데스크톱은 「역할」 열에 배지 2개와 +2 가 한 줄로 보인다', { tag: '@layout' }, async ({ adminPage: page }) => {
    await open(page);
    await expect(page.getByRole('columnheader', { name: '역할' })).toBeVisible();
    const cell = page.getByTestId('user-list-roles').filter({ visible: true }).first();
    await expect(cell).toBeVisible();
    await expect(cell.getByText('+2')).toBeVisible();
    const box = (await cell.boundingBox())!;
    const row = (await page.getByRole('row').nth(1).boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(row.y + row.height + 1);
  });
});

test.describe('구성원 목록 역할 배지 줄 — 모바일 (WP-2633)', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('390px 에서는 열 없이 이름 아래 줄에 배지가 보이고 가로로 넘치지 않는다', { tag: '@layout' }, async ({ adminPage: page }) => {
    await open(page);
    await expect(page.getByRole('columnheader', { name: '역할' })).toBeHidden();
    const badges = page.getByTestId('user-list-roles').filter({ visible: true });
    await expect(badges).toHaveCount(1);
    const name = (await page.getByRole('link', { name: '박서연' }).boundingBox())!;
    const line = (await badges.first().boundingBox())!;
    // 배지 줄은 이름 아래에 놓이고 화면 폭 안에 든다
    expect(line.y).toBeGreaterThan(name.y);
    expect(line.x + line.width).toBeLessThanOrEqual(390);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(0);
  });
});
