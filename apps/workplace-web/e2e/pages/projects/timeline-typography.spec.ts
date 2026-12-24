// 타임라인 타이포/행 밀도 E2E (#646) — 행 40px, 월 14px/주 12px 위계. 실제 렌더 크기·계산된 글꼴을 재므로 모두 @layout(WP-980).
import type { Page } from '@playwright/test';

import { expect, test } from '../../fixtures/auth.fixture';
import { openTimelineGantt, TIMELINE_SPEC_TIMEOUT } from '../../fixtures/timeline';
import { createIssue, createIssueSearchResponse } from '../../factories/issue.factory';
import { createProject } from '../../factories/project.factory';

const KEY = 'WP';

// 부하 속 첫 로드 대기는 openTimelineGantt 가 맡고, 테스트 한도는 파일 전체에 한 번 늘린다 — 다른 timeline spec 과 같은 모양(WP-3452).
test.describe.configure({ timeout: TIMELINE_SPEC_TIMEOUT });

// 그룹 기본은 접힘(사용자 요청) — 이슈는 에픽이 없어 "에픽 없음" 그룹에 묶이므로
// 실제 이슈 막대(task 행)를 검증하려면 먼저 그룹을 펼친다.
async function expandNoEpicGroup(page: Page) {
  await page
    .locator('.timeline-gantt-root .wx-grid .wx-row', { hasText: '에픽 없음' })
    .locator('.wx-toggle-icon, [class*="toggle"]')
    .first()
    .click();
}

function setupStubs(page: Page) {
  return Promise.all([
    page.route(`**/api/v1/projects/${KEY}`, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(createProject({ key: KEY })) }),
    ),
    page.route(`**/api/v1/projects/${KEY}/members`, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }),
    ),
    page.route(`**/api/v1/projects/${KEY}/labels`, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }),
    ),
    page.route(`**/api/v1/projects/${KEY}/cycles`, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }),
    ),
    page.route(`**/api/v1/projects/${KEY}/milestones`, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }),
    ),
    page.route(`**/api/v1/projects/${KEY}/issue-dependencies`, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }),
    ),
    page.route(`**/api/v1/projects/${KEY}/issues?*`, (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(
          createIssueSearchResponse([
            createIssue({
              number: 1,
              title: '아주 길어서 예전 행 높이에서는 잘리던 이슈 제목 예시입니다',
              startDate: '2026-07-01',
              dueDate: '2026-07-10',
            }),
          ]),
        ),
      }),
    ),
  ]);
}

test('간트 행 높이가 40px 로 렌더된다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await setupStubs(page);
  await openTimelineGantt(page, `/projects/${KEY}/timeline?period=all`);
  await expandNoEpicGroup(page);
  // SVAR 차트 영역의 이슈 막대 행 — cellHeight prop 이 적용되면 40px.
  // no-epic 가상 그룹의 summary 막대는 CSS 로 숨겨지므로(#649) 실제 이슈 막대(task)만 선택한다.
  const bar = page.locator('.timeline-gantt-root .wx-bar:not(.wx-summary)').first();
  await expect(bar).toBeVisible();
  const rowHeight = await page
    .locator('.timeline-gantt-root .wx-area .wx-row, .timeline-gantt-root .wx-grid .wx-row')
    .first()
    .evaluate((el) => el.getBoundingClientRect().height);
  expect(Math.round(rowHeight)).toBe(40);
});

test('시간축 텍스트 위계 — 상단 스케일 14px semibold, 하단 12px', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await setupStubs(page);
  await openTimelineGantt(page, `/projects/${KEY}/timeline?period=all`);
  const scaleRows = page.locator('.timeline-gantt-root .wx-scale .wx-row');
  const top = await scaleRows.nth(0).locator('.wx-cell').first().evaluate((el) => {
    const s = getComputedStyle(el);
    return { size: s.fontSize, weight: s.fontWeight };
  });
  const bottom = await scaleRows.nth(1).locator('.wx-cell').first().evaluate((el) => getComputedStyle(el).fontSize);
  expect(top.size).toBe('14px');
  expect(Number(top.weight)).toBeGreaterThanOrEqual(600);
  expect(bottom).toBe('12px');
});

// 다크 모드 높이 회귀 — WillowDark 는 .wx-willow-dark-theme 를 붙여, 라이트 전용 선택자
// (.wx-willow-theme)로는 height:100% 가 걸리지 않아 간트가 콘텐츠(행 개수)만큼만 그려지고
// 컨테이너 아래가 빈 여백으로 남던 버그. 공통 베이스 .wx-theme 로 타깃해 양 테마 모두 채운다.
test('다크 모드에서 간트가 컨테이너 높이를 꽉 채운다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  // next-themes 저장키('theme')를 로드 전에 dark 로 심어 WillowDark 래퍼로 렌더시킨다.
  await page.addInitScript(() => window.localStorage.setItem('theme', 'dark'));
  await setupStubs(page);
  await openTimelineGantt(page, `/projects/${KEY}/timeline?period=all`);
  // 실제로 WillowDark 가 렌더됐는지(다크 클래스) 확인 — 테스트 전제 보증.
  // (WillowDark 는 .wx-theme 를 중첩 렌더하므로 .first() 로 strict 매칭 회피)
  await expect(page.locator('.timeline-gantt-root .wx-theme.wx-willow-dark-theme').first()).toBeVisible();
  const { themeH, rootH } = await page
    .locator('.timeline-gantt-root')
    .evaluate((root) => ({
      rootH: root.getBoundingClientRect().height,
      themeH: root.querySelector('.wx-theme')!.getBoundingClientRect().height,
    }));
  // 콘텐츠는 스케일+행 1개(~113px)뿐 → 버그 시 themeH 가 컨테이너보다 훨씬 작다.
  // 수정 후엔 테마 래퍼가 컨테이너 높이를 그대로 채운다(오차 2px 이내).
  expect(rootH).toBeGreaterThan(300);
  expect(Math.abs(themeH - rootH)).toBeLessThanOrEqual(2);
});
