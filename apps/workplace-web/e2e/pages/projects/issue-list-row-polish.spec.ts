// 프로젝트 목록 소정리 E2E (WP-919) — 데스크톱 행·헤더 모양을 다른 이슈 목록과 맞춘 것을 고정한다.
// - ID 헤더 글자가 키 글자(유형 아이콘 뒤) 시작과 같은 x 에 온다 — 평면 목록·사이클 구간 목록 각각.
// - 1024px(데스크톱 하한)에서 우선순위·마감 칸이 보인다 — 죽은 640px(sm) 규칙을 지운 뒤에도 같다.
// 실제 글자 위치·폭이 필요한 것만 남긴다(@layout). 다중 선택 배경(bg-primary/10)과 빈 값 —·마감 날짜 표기는
// 페이지 테스트 src/pages/projects/issueListRowPolish.test.tsx 가 지킨다(WP-971).
import type { Locator, Page } from '@playwright/test';

import type { CycleProgress, CycleResponse } from '../../../src/types/cycle';
import { createIssue, createIssueSearchResponse } from '../../factories/issue.factory';
import { createProject } from '../../factories/project.factory';
import { expect, test } from '../../fixtures/auth.fixture';
import { expectTheme, textContrast, tokenColor, withTheme } from '../../fixtures/contrast';

const KEY = 'WP';
const ISSUES_PATH = `/api/v1/projects/${KEY}/issues`;

const ISSUES = [
  createIssue({ id: 1, number: 11, title: '올해 마감 이슈', dueDate: '2026-10-25' }),
  createIssue({ id: 2, number: 12, title: '다른 해 마감 이슈', dueDate: '2027-01-05' }),
  createIssue({ id: 3, number: 13, title: '마감·담당자 없는 이슈', dueDate: null, assignees: [] }),
];

const ACTIVE_CYCLE: CycleResponse = {
  id: 1,
  projectId: 1,
  name: '스프린트 12',
  goal: null,
  capacityMinutes: null,
  startDate: '2026-09-21',
  endDate: '2026-10-10',
  status: 'ACTIVE',
  createdAt: '',
  updatedAt: '',
};
const PROGRESS: CycleProgress[] = [{ cycleId: 1, total: 3, done: 0, byStatus: { TODO: 3 }, estimateMinutes: 0, spentMinutes: 0, remainingMinutes: 0 }];

/** 공통 목 — withCycle 이면 진행 중 사이클 하나를 줘 기본 그룹이 사이클 구간이 된다(없으면 평면 목록). */
async function setup(
  page: Page,
  { withCycle = false, issues = ISSUES }: { withCycle?: boolean; issues?: typeof ISSUES } = {},
) {
  // 올해 판정이 실제 시계에 기대지 않도록 로컬 날짜를 2026-10-01 로 고정한다.
  await page.clock.setFixedTime(new Date(2026, 9, 1, 10, 0));
  await page.route(`**/api/v1/projects/${KEY}`, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(createProject()) }),
  );
  if (withCycle) {
    await page.route(`**/api/v1/projects/${KEY}/cycles`, (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([ACTIVE_CYCLE]) });
    });
    await page.route(`**/api/v1/projects/${KEY}/cycles/progress`, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(PROGRESS) }),
    );
  }
  await page.route(
    (url) => url.pathname === ISSUES_PATH,
    (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      // 사이클 구간 모드에선 진행 중 사이클에만 행을 두고 백로그는 비운다.
      const cycleParam = new URL(route.request().url()).searchParams.get('cycle');
      const items = cycleParam === 'null' ? [] : issues;
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(createIssueSearchResponse(items, null)),
      });
    },
  );
}

/** 요소 안 글자의 실제 왼쪽 x — 패딩·들여쓰기를 뺀 글자 시작점을 Range 로 잰다. */
function textLeft(locator: Locator): Promise<number> {
  return locator.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    return range.getBoundingClientRect().x;
  });
}

/** ID 헤더 글자와 첫 행 키 글자의 왼쪽 x 차이. 보이는 열 머리 행이 DOM 상 첫 thead 다(구간별 thead 는 0 높이). */
async function idHeadOffset(page: Page): Promise<number> {
  const head = page.locator('thead').first().locator('th').filter({ hasText: /^ID$/ });
  const key = page.getByTestId('issue-row-11').getByText(`${KEY}-11`, { exact: true });
  await expect(key).toBeVisible();
  return Math.abs((await textLeft(head)) - (await textLeft(key)));
}

test('종료 제목은 흐리고 취소에 삭선이 있으며 행 hover로 제목 색을 복원한다', { tag: '@input' }, async ({
  authenticatedPage: page,
}) => {
  const done = createIssue({ id: 21, number: 21, title: '검수가 끝난 작업', status: 'DONE' });
  const canceled = createIssue({ id: 22, number: 22, title: '취소한 작업', status: 'CANCELED' });
  await setup(page, { issues: [done, canceled] });
  await page.goto(`/projects/${KEY}?group=none&closed=all`);
  await page.mouse.move(0, 0);

  const doneTitle = page.getByRole('link', { name: done.title, exact: true });
  const canceledTitle = page.getByTestId('issue-row-22-title-cell').locator('a');
  await expect(doneTitle).toBeVisible();
  await expect(canceledTitle).toBeVisible();

  const muted = await tokenColor(page, '--muted-foreground');
  const foreground = await tokenColor(page, '--foreground');
  await expect(doneTitle).toHaveCSS('color', muted);
  await expect(doneTitle).toHaveCSS('text-decoration-line', 'none');
  await expect(canceledTitle).toHaveCSS('color', muted);
  await expect(canceledTitle).toHaveCSS('text-decoration-line', 'line-through');

  await page.getByTestId('issue-row-21-key').hover();
  await expect(doneTitle).toHaveCSS('color', foreground);
  await canceledTitle.hover();
  await expect(canceledTitle).toHaveCSS('color', foreground);
  await expect(canceledTitle).toHaveCSS('text-decoration-line', /line-through/);
  await expect(doneTitle).toHaveCSS('color', muted);

  await page.getByTestId('issue-row-22-menu').click();
  await expect(page.getByTestId('issue-row-22-menu')).toHaveAttribute('aria-expanded', 'true');
  await expect(canceledTitle).toHaveCSS('color', foreground);
  await expect(canceledTitle).toHaveCSS('text-decoration-line', /line-through/);
  await page.keyboard.press('Escape');

  await page.getByTestId('select-issue-21').check();
  await expect(doneTitle).toHaveCSS('color', foreground);
  expect(await textContrast(doneTitle)).toBeGreaterThanOrEqual(4.5);
});

test('다크 모드의 종료 제목은 흐린 글자색으로 표시하고 배경과 4.5:1 이상 대비된다', { tag: '@layout' }, async ({
  authenticatedPage: page,
}) => {
  const done = createIssue({ id: 21, number: 21, title: '검수가 끝난 작업', status: 'DONE' });
  await withTheme(page, 'dark');
  await setup(page, { issues: [done] });
  await page.goto(`/projects/${KEY}?group=none&closed=all`);
  await page.mouse.move(0, 0);
  await expectTheme(page, 'dark');

  const title = page.getByRole('link', { name: done.title, exact: true });
  await expect(title).toBeVisible();
  await expect(title).toHaveCSS('color', await tokenColor(page, '--muted-foreground'));
  expect(await textContrast(title)).toBeGreaterThanOrEqual(4.5);
});

test.describe('프로젝트 목록 소정리 (WP-919)', { tag: '@layout' }, () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  // 같은 평면 목록 화면에서 이어 본다(반복 goto·setup 제거) — 1440px 에서 ID 헤더 위치, 이어 1024px(데스크톱 하한)로 줄여 우선순위·마감 칸 가시성과 위치를 다시 본다.
  test('평면 목록 — ID 헤더 글자가 키 글자와 2px 이내로 맞고, 1024px 에서도 우선순위·마감 칸이 보인다', async ({ authenticatedPage: page }) => {
    await setup(page);
    await page.goto(`/projects/${KEY}`);
    expect.soft(await idHeadOffset(page), '1440px 에서 ID 헤더 offset').toBeLessThanOrEqual(2);

    await page.setViewportSize({ width: 1024, height: 800 });
    await expect.soft(page.getByTestId('issue-row-11-priority'), '1024px 우선순위 칸').toBeVisible();
    await expect.soft(page.getByTestId('issue-row-11-due'), '1024px 마감 칸').toBeVisible();
    // 유형 아이콘도 키 앞에 보인다(예전 sm:inline-flex).
    expect.soft(await idHeadOffset(page), '1024px 에서 ID 헤더 offset').toBeLessThanOrEqual(2);
  });

  test('사이클 구간 목록 — ID 헤더 글자가 키 글자와 2px 이내로 맞는다', async ({ authenticatedPage: page }) => {
    await setup(page, { withCycle: true });
    await page.goto(`/projects/${KEY}`);
    await expect(page.getByTestId('list-cycle-section-cycle-1')).toBeVisible();
    expect(await idHeadOffset(page)).toBeLessThanOrEqual(2);
  });
});
