// WP-3000 — 표 칸 넘침 후보 (@layout): 상태 이유 · 역할 배지(1024/390) · 구성요소/수정 버전 칩.
import type { Page } from '@playwright/test';
import type { IssueResponse } from '../../src/types/issue';
import { createIssue, createIssueSearchResponse } from '../factories/issue.factory';
import { createProject } from '../factories/project.factory';
import { expect, test } from '../fixtures/auth.fixture';
import { createPageResponse, mockApi } from '../fixtures/api-mock';
import { createAccount, createUsage } from '../../src/test/kits/admin/agentAccounts';
import { createUserListItem } from '../factories/auth.factory';
import { auditRow, json } from './table-cell-overflow-helpers';

test.describe.configure({ timeout: 60_000 });

// ── 1. 계정 상태 이유 span ──
const ACCOUNTS = [createAccount({ id: 1, label: 'Claude 팀 계정', status: 'NEEDS_CHECK', usage: createUsage({ status: 'CHECK_FAILED', checkedAt: '2026-12-18T02:00:00Z', errorCode: 'NETWORK', errorMessage: '연결 실패: registry unreachable — 과부하 상태의 긴 원인 메시지' }) })];

async function openAgentAccounts(page: Page, width: number) {
  await page.setViewportSize({ width, height: 900 });
  await page.route('**/api/v1/admin/agent-accounts', (r) => (r.request().method() === 'GET' ? r.fulfill(json(ACCOUNTS)) : r.fallback()));
  await page.route('**/api/v1/admin/agent-account-groups', (r) => r.fulfill(json([])));
  await page.goto('/settings/agents/accounts');
  await expect(page.getByTestId('agent-account-row-1')).toBeVisible();
}
for (const width of [1280, 1440, 1600]) {
  test.describe(`상태 이유 @${width}`, { tag: '@layout' }, () => {
    test.use({ timezoneId: 'Asia/Seoul' });
    test(`이유가 이웃을 덮지 않고 잘림은 말줄임 @${width}`, async ({ adminPage: page }) => {
      await openAgentAccounts(page, width);
      await auditRow('계정(1)', page.getByTestId('agent-account-row-1'), ['상태']);
    });
  });
}

// ── 2. 역할 배지 ──
const USERS = [createUserListItem({ id: 11, name: '박서연', username: 'seoyeon@example.com', roles: [{ id: 1, name: 'ADMIN' }, { id: 2, name: 'USER' }, { id: 3, name: 'PROJECT_MANAGER' }, { id: 5, name: 'AUDITOR' }] })];

async function openUsers(page: Page, width: number) {
  await page.setViewportSize({ width, height: 844 });
  await mockApi(page, 'GET', '/api/v1/users', createPageResponse(USERS));
  await mockApi(page, 'GET', '/api/v1/roles', []);
  await page.goto('/settings/users');
  await expect(page.getByRole('link', { name: '박서연' })).toBeVisible();
}
test('데스크톱 — 역할 열이 이웃을 덮지 않는다 @1024', { tag: '@layout' }, async ({ adminPage: page }) => {
  await openUsers(page, 1024);
  await auditRow('구성원(1)', page.getByRole('row').nth(1), ['역할']);
});
test('390 — 이름 아래 역할 줄이 폭 안에 든다', { tag: '@layout' }, async ({ adminPage: page }) => {
  await openUsers(page, 390);
  const badges = page.getByTestId('user-list-roles').filter({ visible: true });
  await expect(badges.first()).toBeVisible();
  const line = (await badges.first().boundingBox())!;
  const name = (await page.getByRole('link', { name: '박서연' }).boundingBox())!;
  expect(line.y).toBeGreaterThan(name.y);
  expect(line.x + line.width, `역할 줄 ${line.x}+${line.width}`).toBeLessThanOrEqual(390);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, '페이지 가로 오버플로').toBeLessThanOrEqual(0);
});

// ── 3. 구성요소 / 수정 버전 칩 ──
const KEY = 'WP';
const ISSUES_PATH = `/api/v1/projects/${KEY}/issues`;
const ISSUE: IssueResponse = createIssue({
  id: 1, number: 1, title: '칩 긴 이름',
  components: [{ id: 10, name: '구성요소이름 매우 길게 만든 영역 이름 테스트용', archived: false }, { id: 11, name: '두 번째 영역', archived: false }],
  fixVersions: [{ id: 20, name: 'v2026.12.x-major-release-with-very-long-name', status: 'UNRELEASED' }, { id: 21, name: 'v1.0', status: 'RELEASED' }],
});
async function setupProject(page: Page) {
  await page.clock.setFixedTime(new Date('2026-12-18T03:00:00Z'));
  for (const p of [`projects/${KEY}`, `projects/${KEY}/members`, `projects/${KEY}/labels`, `projects/${KEY}/saved-views`, `projects/${KEY}/fields`, `projects/${KEY}/cycles`]) {
    await page.route(`**/api/v1/${p}`, (r) => r.fulfill(json(p === `projects/${KEY}` ? createProject() : [])));
  }
  await page.route(`**/api/v1/projects/${KEY}/cycles/progress`, (r) => r.fulfill(json([])));
  await page.route((url) => url.pathname === ISSUES_PATH, (r) => {
    if (r.request().method() !== 'GET') return r.fallback();
    return r.fulfill(json(createIssueSearchResponse([ISSUE])));
  });
}
for (const width of [1024, 1280, 1440, 1600]) {
  test.describe(`구성요소/수정 버전 @${width}`, { tag: '@layout' }, () => {
    test.use({ timezoneId: 'Asia/Seoul' });
    test(`칩이 이웃을 덮지 않고 잘림은 말줄임 @${width}`, async ({ authenticatedPage: page }) => {
      await page.setViewportSize({ width, height: 900 });
      await setupProject(page);
      await page.goto(`/projects/${KEY}?view=list&cols=components,fixVersions`);
      await expect(page.getByTestId('issue-row-1')).toBeVisible();
      await auditRow('이슈(1)', page.getByTestId('issue-row-1'), ['구성요소', '수정 버전']);
      for (const col of ['components', 'fixVersions']) {
        const td = page.getByTestId(`issue-row-1-${col}`);
        const bundle = td.locator('span.inline-flex').first();
        // 칩들이 한 줄에 정렬(세로 상단 일치)이고 묶음 높이가 행 높이 안에 들어가는지 본다. 한 줄 = 묶음 높이가 칩 하나 높이와 같아야 한다.
        const height = await bundle.evaluate((el) => el.clientHeight);
        const rowHeight = await page.getByTestId('issue-row-1').evaluate((el) => el.clientHeight);
        expect(height, `${col} 묶음이 행 높이 안에`).toBeLessThanOrEqual(rowHeight);
        // 묶음 안의 칩들이 같은 줄에 붙어 있는지(수직 상단 일치) 본다.
        const chips = await bundle.locator('> span.inline-flex').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().top));
        expect(new Set(chips.map((t) => Math.round(t * 10) / 10)).size, `${col} 칩 수직 미사용 정렬`).toBeLessThanOrEqual(1);
      }
    });
  });
}

// ── 4. 보드 카드 — 칩과 라벨이 한 줄에 붙는다(@layout) ──
test('보드 카드 — 구성요소와 라벨이 한 줄에 붙는다 @layout', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await page.setViewportSize({ width: 1024, height: 900 });
  await page.clock.setFixedTime(new Date('2026-12-18T03:00:00Z'));
  await page.route(`**/api/v1/projects/${KEY}`, (r) => r.fulfill(json(createProject())));
  await page.route(`**/api/v1/projects/${KEY}/members`, (r) => r.fulfill(json([])));
  await page.route((url) => url.pathname === ISSUES_PATH, (r) => {
    if (r.request().method() !== 'GET') return r.fallback();
    const issue = createIssue({
      id: 1, number: 1, title: '보드 카드 칩',
      components: [{ id: 10, name: '구성요소이름 매우 길게 만든 영역 이름 테스트용', archived: false }],
      labels: [{ id: 30, name: '긴 라벨 이름 테스트용 영역', colorToken: 'BLUE' }],
    });
    return r.fulfill(json(createIssueSearchResponse([issue])));
  });
  await page.goto(`/projects/${KEY}?view=board`);
  const components = page.getByTestId('issue-card-1-components');
  await expect(components).toBeVisible();
  const label = page.getByText('긴 라벨 이름 테스트용 영역').first();
  const chip = await components.boundingBox();
  const wrap = await components.evaluate((el) => {
    const p = el.parentElement!;
    const r = p.getBoundingClientRect();
    return { left: r.left, right: r.right };
  });
  expect(chip, '칩 위치 확인').toBeTruthy();
  const lbl = await label.boundingBox();
  expect(lbl, '라벨 위치 확인').toBeTruthy();
  expect(chip!.x + chip!.width, '구성요소 칩이 줄 안에 있음').toBeLessThanOrEqual(wrap.right + 1);
  expect(lbl!.y, '라벨이 같은 줄 아래 줄 안에(카드 높이 안에 든다)').toBeGreaterThanOrEqual(chip!.y - 2);
});
