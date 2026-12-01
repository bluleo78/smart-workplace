// 이슈 정렬 메뉴 바깥 누름 E2E(WP-2072) — 성능 때문에 modal 이 아닌 정렬 메뉴를 바깥 누름으로 닫을 때, 그 누름이 닫기만 하는지 본다.
// 남는 것(@input): 바깥 입력을 누르면 포커스가 그 입력에 남는다(포커스 이동·Radix 의 되돌림 타이밍은 실제 브라우저에서만 잰다),
//                  메뉴를 연 채 행을 우클릭하면 메뉴만 닫히고 행 메뉴는 열리지 않는다(실제 브라우저의 우클릭 이벤트 순서).
// 클릭·터치 탭·contextmenu·auxclick 삼키기 단위 판정은 src/lib/swallowNextClick.test.ts · IssueSortMenu.test.tsx 가 지킨다.
import type { Page } from '@playwright/test';

import { createIssue, createIssueSearchResponse } from '../../factories/issue.factory';
import { createProject } from '../../factories/project.factory';
import { expect, test } from '../../fixtures/auth.fixture';

const KEY = 'WP';
const ISSUES_PATH = `/api/v1/projects/${KEY}/issues`;
const ISSUES = [createIssue({ id: 1, number: 11, title: '정렬 메뉴 뒤 이슈' })];

// 첫 목록 그리기 대기 — 워커가 처음 여는 화면은 dev 서버의 첫 변환을 기다린다(WP-1648).
const FIRST_LOAD = { timeout: 30_000 };
test.describe.configure({ timeout: 60_000 });

/** 평면 목록(사이클 없음)에 이슈 하나를 둔다. */
async function setup(page: Page) {
  const json = (body: unknown) => ({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(body),
  });
  await page.route(`**/api/v1/projects/${KEY}`, (route) => route.fulfill(json(createProject())));
  await page.route(
    (url) => url.pathname === ISSUES_PATH,
    (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      return route.fulfill(json(createIssueSearchResponse(ISSUES, null)));
    },
  );
}

/** 목록을 띄우고 정렬 메뉴를 연다. */
async function openSortMenu(page: Page) {
  await setup(page);
  await page.goto(`/projects/${KEY}?group=none`);
  await expect(page.getByTestId('issue-row-11')).toBeVisible(FIRST_LOAD);
  await page.getByTestId('issue-sort-chip').click();
  await expect(page.getByTestId('issue-sort-menu')).toBeVisible();
}

// 바깥 누름을 캡처에서 멈추면 Radix 는 바깥 상호작용 표시 없이 닫혀 칩으로 포커스를 되돌릴 수 있다(리뷰 지적 2회차).
// 닫힘 애니메이션이 없으면 메뉴가 누름 직후 사라져 그 표시가 설 기회(포커스 이동)가 더 줄어드니, 애니메이션을 끈 쪽으로 지킨다.
// 참고: Chromium 에서는 고치기 전에도 이 테스트가 통과했다 — 되돌림이 실제로 일어나는 브라우저·타이밍을 막는 회귀 보호다.
test('닫힘 애니메이션이 없어도 바깥 입력을 누르면 포커스가 입력에 남는다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  await openSortMenu(page);
  await page.addStyleTag({
    content: '[data-testid="issue-sort-menu"] { animation: none !important; }',
  });
  const input = page.getByRole('textbox', { name: '이슈 필터: 제목·키' });
  await input.click();
  await expect(page.getByTestId('issue-sort-menu')).toBeHidden();
  // eslint-disable-next-line playwright/no-wait-for-timeout -- 부재 확인(포커스가 칩으로 되돌아가지 않음) — Radix 는 닫힌 뒤 setTimeout 0 에 포커스를 되돌리므로 그 뒤에 본다
  await page.waitForTimeout(100);
  await expect(input).toBeFocused();
  await page.keyboard.type('abc');
  await expect(input).toHaveValue('abc');
});

test('정렬 메뉴를 연 채 행을 우클릭하면 메뉴만 닫히고 행 메뉴는 열리지 않는다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  await openSortMenu(page);
  await page.getByTestId('issue-row-11').getByText('정렬 메뉴 뒤 이슈').click({ button: 'right' });
  await expect(page.getByTestId('issue-sort-menu')).toBeHidden();
  await expect(page.getByTestId('issue-row-11-menu')).not.toHaveAttribute('aria-expanded', 'true');
  await expect(page).toHaveURL(new RegExp(`/projects/${KEY}\\?`));
  // 다음 우클릭은 행 메뉴를 연다 — 삼키기가 한 번만 걸린다.
  await page.getByTestId('issue-row-11').getByText('정렬 메뉴 뒤 이슈').click({ button: 'right' });
  await expect(page.getByTestId('issue-row-11-menu')).toHaveAttribute('aria-expanded', 'true');
});
