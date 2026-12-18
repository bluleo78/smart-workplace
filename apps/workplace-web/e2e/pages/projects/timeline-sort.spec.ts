// 타임라인 목록 정렬 E2E (WP-3027) — SVAR 스토어가 tasks 참조가 바뀔 때(에픽 접기·펼치기) 고른 정렬을 비우는 실제 동작은
// jsdom 페이지 테스트로 재현할 수 없어 브라우저로 본다(@wiring).
import type { Page } from '@playwright/test';

import { expect, test } from '../../fixtures/auth.fixture';
import { createIssue, createIssueSearchResponse } from '../../factories/issue.factory';
import { makeEpicType } from '../../factories/issueType.factory';
import { createProject } from '../../factories/project.factory';

const KEY = 'WP';
const EPIC_TYPE = makeEpicType();
const GRID = '.timeline-gantt-root .wx-grid';

// 그룹 기본 상태는 접힘 — 하위를 보려면 그룹 행의 토글을 눌러 펼친다(timeline-epic-tree.spec.ts 와 같은 방식).
async function toggleGroup(page: Page, title: string) {
  await page
    .locator(`${GRID} .wx-row`, { hasText: title })
    .locator('.wx-toggle-icon, [class*="toggle"]')
    .first()
    .click();
}

// 보이는 그리드 행의 이슈 열 텍스트를 위→아래 순서로. (하위 행 텍스트는 이슈 키가 앞에 붙는다)
async function gridTitles(page: Page): Promise<string[]> {
  return page.locator(`${GRID} .wx-table-box .wx-row`).evaluateAll((rows) =>
    rows.map((r) => (r.querySelector('.wx-cell') as HTMLElement | null)?.textContent?.trim() ?? ''),
  );
}

// 에픽 2개(40 가 에픽·60 나 에픽) 각각 하위 2건 + 에픽 없는 이슈 1건. 하위 제목 순서와 키 순서가 달라도 정렬 기준(키+제목)에서 순서가 갈리게 한다.
function setupSortStubs(page: Page) {
  const ok = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  const get = (url: string, body: unknown) =>
    page.route(url, (r) => (r.request().method() === 'GET' ? r.fulfill(ok(body)) : r.fallback()));
  const epic40 = { number: 40, title: '가 에픽', type: EPIC_TYPE };
  const epic60 = { number: 60, title: '나 에픽', type: EPIC_TYPE };
  const issues = [
    createIssue({ number: 40, title: '가 에픽', type: EPIC_TYPE, startDate: '2026-07-01', dueDate: '2026-07-20', childCount: 2 }),
    createIssue({ number: 41, title: '가 하위', parent: epic40, startDate: '2026-07-02', dueDate: '2026-07-06' }),
    createIssue({ number: 42, title: '다 하위', parent: epic40, startDate: '2026-07-03', dueDate: '2026-07-07' }),
    createIssue({ number: 60, title: '나 에픽', type: EPIC_TYPE, startDate: '2026-07-01', dueDate: '2026-07-20', childCount: 2 }),
    createIssue({ number: 61, title: '라 하위', parent: epic60, startDate: '2026-07-02', dueDate: '2026-07-06' }),
    createIssue({ number: 62, title: '마 하위', parent: epic60, startDate: '2026-07-03', dueDate: '2026-07-07' }),
    createIssue({ number: 18, title: '에픽 없는 이슈', dueDate: '2026-07-08' }),
  ];
  return Promise.all([
    get(`**/api/v1/projects/${KEY}/members`, []),
    get(`**/api/v1/projects/${KEY}/labels`, []),
    get(`**/api/v1/projects/${KEY}`, createProject({ key: KEY })),
    get(`**/api/v1/projects/${KEY}/issues?*`, createIssueSearchResponse(issues)),
    get(`**/api/v1/projects/${KEY}/cycles`, []),
    get(`**/api/v1/projects/${KEY}/milestones`, []),
    get(`**/api/v1/projects/${KEY}/issue-dependencies`, []),
  ]);
}

const issueHeader = (page: Page) =>
  page.locator(`${GRID} [role="columnheader"]`, { hasText: '이슈' }).first();

// 모든 테스트 공통 준비 — 스텁을 깔고 타임라인에 들어가 첫 로드(에픽 행)를 기다린다.
test.beforeEach(async ({ authenticatedPage: page }) => {
  await setupSortStubs(page);
  await page.goto(`/projects/${KEY}/timeline?period=all`);
  await expect(page.locator(GRID)).toContainText('가 에픽');
});

// 이슈 머리글을 두 번 눌러(오름 → 내림) 내림차순으로 만든다.
async function sortIssueDesc(page: Page) {
  const header = issueHeader(page);
  await header.click();
  await header.click();
  await expect(header).toHaveAttribute('aria-sort', 'descending');
}

// 에픽 행이 내림차순(나 에픽이 가 에픽보다 앞)인지 단언한다.
function expectEpicsDesc(titles: string[]) {
  const epics = titles.filter((t) => t.includes('에픽 ('));
  expect(epics.findIndex((t) => t.startsWith('나 에픽'))).toBeLessThan(epics.findIndex((t) => t.startsWith('가 에픽')));
}

test('이슈 열로 내림차순 정렬한 뒤 에픽을 펼쳐도 정렬이 유지되고 하위도 같은 기준으로 정렬된다', { tag: '@wiring' }, async ({
  authenticatedPage: page,
}) => {
  const header = issueHeader(page);
  await expect(header).toHaveAttribute('aria-sort', 'none');

  await sortIssueDesc(page);
  const sortedGroups = await gridTitles(page);
  expectEpicsDesc(sortedGroups);
  const epicOrder = sortedGroups.filter((t) => t.includes('에픽 ('));

  await toggleGroup(page, '가 에픽');
  await expect(page.locator(GRID)).toContainText('다 하위');
  await expect(header).toHaveAttribute('aria-sort', 'descending');
  const expanded = await gridTitles(page);
  // 에픽 행 순서는 그대로
  expect(expanded.filter((t) => t.includes('에픽 ('))).toEqual(epicOrder);
  // 하위도 내림차순(키가 앞에 붙은 텍스트 기준 — 42 다 하위 가 41 가 하위 보다 앞)
  const kids = expanded.filter((t) => t.includes('하위'));
  expect(kids).toEqual([expect.stringContaining('다 하위'), expect.stringContaining('가 하위')]);

  await toggleGroup(page, '가 에픽');
  await expect(page.locator(GRID)).not.toContainText('다 하위');
  await expect(header).toHaveAttribute('aria-sort', 'descending');
  expect((await gridTitles(page)).filter((t) => t.includes('에픽 ('))).toEqual(epicOrder);
});

test('정렬하지 않으면 펼쳐도 원래 순서 그대로다', { tag: '@wiring' }, async ({ authenticatedPage: page }) => {
  const header = issueHeader(page);
  await expect(header).toHaveAttribute('aria-sort', 'none');
  const before = await gridTitles(page);

  await toggleGroup(page, '가 에픽');
  await expect(page.locator(GRID)).toContainText('가 하위');
  await expect(header).toHaveAttribute('aria-sort', 'none');
  const kids = (await gridTitles(page)).filter((t) => t.includes('하위'));
  expect(kids).toEqual([expect.stringContaining('가 하위'), expect.stringContaining('다 하위')]);
  // 접힌 행들(에픽 행) 순서는 정렬 전과 같다
  expect((await gridTitles(page)).filter((t) => t.includes('에픽 ('))).toEqual(before.filter((t) => t.includes('에픽 (')));
});

// 눈금(일·주·월)을 바꾸면 SVAR 가 설정 변경으로 init 해 _sort 를 비운다 — 그래도 머리글 정렬 표시와 목록 순서가 유지돼야 한다.
test('정렬한 뒤 눈금(일·주·월)을 바꿔도 정렬 표시가 유지된다', { tag: '@wiring' }, async ({ authenticatedPage: page }) => {
  const header = issueHeader(page);
  await sortIssueDesc(page);

  const zoomGroup = page.getByRole('group', { name: '줌 전환' });
  for (const label of ['월', '일']) {
    await zoomGroup.getByRole('button', { name: label, exact: true }).click();
    await expect(zoomGroup.getByRole('button', { name: label, exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(header).toHaveAttribute('aria-sort', 'descending');
    expectEpicsDesc(await gridTitles(page));
  }
});

// 정렬 가능한 열 머리글의 ::after 계산 스타일(↕ 글리프) — 의사 요소는 locator 로 못 잡아 evaluate 로 읽는다.
async function sortHintStyle(header: ReturnType<typeof issueHeader>) {
  return header.locator('[class*="wx-sort"]').first().evaluate((el) => {
    const s = getComputedStyle(el, '::after');
    return {
      content: s.content,
      width: parseFloat(s.width) || 0,
      height: parseFloat(s.height) || 0,
      mask: s.maskImage !== 'none' ? s.maskImage : s.webkitMaskImage,
      opacity: parseFloat(s.opacity),
    };
  });
}

test('정렬할 수 있는 열 머리글에 정렬 전부터 흐린 ↕ 가 보이고 정렬하면 화살표로 바뀐다', { tag: '@layout' }, async ({
  authenticatedPage: page,
}) => {
  const headers = ['이슈', '시작일', '기간'].map((name) =>
    page.locator(`${GRID} [role="columnheader"][tabindex="0"]`, { hasText: name }).first(),
  );
  const hasHint = (s: { content: string }) => s.content !== 'none' && s.content !== 'normal';

  for (const h of headers) {
    await expect(h).toHaveAttribute('aria-sort', 'none');
    const s = await sortHintStyle(h);
    expect(hasHint(s)).toBe(true);
    expect(s.width).toBeGreaterThan(0);
    expect(s.height).toBeGreaterThan(0);
    expect(s.mask).not.toBe('none');
    expect(s.opacity).toBeLessThan(0.5);
  }

  // hover 하면 정렬 전 머리글의 ↕ 가 진해진다
  await headers[1].hover();
  await expect.poll(async () => (await sortHintStyle(headers[1])).opacity).toBeGreaterThan(0.5);

  // 정렬하면 그 열은 ↕ 가 사라지고 화살표만, 다른 열은 ↕ 그대로
  await headers[0].click();
  await expect(headers[0]).toHaveAttribute('aria-sort', 'ascending');
  expect(hasHint(await sortHintStyle(headers[0]))).toBe(false);
  await expect(headers[0].locator('.wxi-arrow-up')).toBeVisible();
  await page.mouse.move(0, 0);
  for (const h of [headers[1], headers[2]]) {
    expect(hasHint(await sortHintStyle(h))).toBe(true);
  }
});
