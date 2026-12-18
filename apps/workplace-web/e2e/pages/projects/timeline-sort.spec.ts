// 타임라인 목록 정렬 E2E (WP-3027) — 정렬할 수 있는 열 머리글의 ↕ 글리프(의사 요소 계산 스타일·hover)는 브라우저가 있어야 잰다(@layout).
// 정렬 유지(에픽 접기·펼치기)·미정 하위 자리는 SVAR 그리드 DOM 으로 판정되므로 src/pages/projects/timelineSort.test.tsx 로 옮겼다(리뷰 후속 —
// 타임라인 화면의 @wiring 은 timeline.spec.ts 가 맡는다).
import type { Page } from '@playwright/test';

import { expect, test } from '../../fixtures/auth.fixture';
import { createIssue, createIssueSearchResponse } from '../../factories/issue.factory';
import { makeEpicType } from '../../factories/issueType.factory';
import { createProject } from '../../factories/project.factory';

const KEY = 'WP';
const EPIC_TYPE = makeEpicType();
const GRID = '.timeline-gantt-root .wx-grid';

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
