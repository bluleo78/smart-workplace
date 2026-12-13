// 이슈 상세 제목 편집 입력 칸 폭(WP-2774 리뷰 1) — 이슈 상세는 표시 제목이 줄바꿈(wrap)돼 본문 열 전체를 쓰므로,
// 작업 상세(truncate) 경로와 폭이 다르다. 잰 폭을 min(잰 폭, 100%) 로 주지 않으면 편집 중 컨테이너가 좁아질 때
// 입력 칸이 제목 열을 넘어 3열 레이아웃이 가로로 지난다.
// jsdom 이 잴 수 없는 기하(제목 열 폭·입력 칸 폭)이므로 E2E 로 본다(@layout).

import { expect, test } from '../../fixtures/auth.fixture';
import { createChatThread } from '../../factories/chat.factory';
import { createIssue, createIssueDetail, createIssueSearchResponse } from '../../factories/issue.factory';
import { createProject } from '../../factories/project.factory';
import { boxOf } from '../../fixtures/layout';

const KEY = 'WP';
const ISSUES_PATH = `/api/v1/projects/${KEY}/issues`;
const ISSUE_DETAIL_PATH = `${ISSUES_PATH}/1`;
const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

/** 제목 열(InlineEditableTitle 을 감싸는 머리) — 입력 칸이 이 폭을 넘지 않아야 한다. */
const TITLE_COLUMN = '[data-testid="issue-title-heading"]';

/** 본문 열 전체를 줄바꿈으로 가득 채울 만큼 긴 제목 — 이슈 상세(wrap) 경로에서만 그렇다. */
const LONG_TITLE =
  '이슈 상세 머리의 제목이 본문 열 전체를 줄바꿈으로 가득 채우는 긴 문구 — 편집에 들어가면 이 폭만큼의 입력 칸이 필요하다 ' +
  '그래서 표시 폭을 그대로 최소 폭으로 삼는다 '.repeat(2);

async function mock(page: import('@playwright/test').Page, title: string) {
  const issue = createIssue({ id: 1, number: 1, projectKey: KEY, title, version: 1 });
  await Promise.all([
    page.route(`**/api/v1/projects/${KEY}`, (route) => route.fulfill(json(createProject({ key: KEY })))),
    page.route(`**/api/v1/projects/${KEY}/members`, (route) => route.fulfill(json([]))),
    page.route(`**/api/v1/projects/${KEY}/labels`, (route) => route.fulfill(json([]))),
    page.route(`**/api/v1/drive/spaces`, (route) => route.fulfill(json([]))),
    page.route(
      (url) => url.pathname === ISSUES_PATH,
      (route) => (route.request().method() === 'GET' ? route.fulfill(json(createIssueSearchResponse([issue]))) : route.fallback()),
    ),
    page.route((url) => url.pathname === ISSUE_DETAIL_PATH, (route) => route.fulfill(json(createIssueDetail({ summary: issue })))),
    ...['watchers', 'labels', 'attachments', 'children', 'drive-links'].map((sub) =>
      page.route((url) => url.pathname === `${ISSUE_DETAIL_PATH}/${sub}`, (route) => route.fulfill(json([]))),
    ),
    page.route(
      (url) => url.pathname === `${ISSUE_DETAIL_PATH}/chat/thread`,
      (route) => route.fulfill(json(createChatThread({ threadId: 99, recentMessages: [] }))),
    ),
  ]);
}

test('이슈 상세 제목 편집 입력 칸이 표시 폭 이상이면서 제목 열을 넘지 않는다(WP-2774)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await mock(page, LONG_TITLE);
  await page.goto(`/projects/${KEY}/issues/1`);

  // 표시 제목 텍스트 span — 편집 진입 후 unmount 되므로 폭을 먼저 구해 둔다.
  const display = page.getByTestId('issue-title-edit').locator('..').getByText(LONG_TITLE, { exact: true });
  const displayBox = await boxOf(display);
  // 줄바꿈으로 실제 폭을 쓰는 제목인지 — 이 단언이 공허하면 뒤의 폭 비교도 의미가 없다.
  // span 은 flex item 이라 block 으로 섬기는 바 getClientRects() 가 줄마다 하나를 못 준다 — 내용에 걸린 Range 로 센다.
  const lines = await display.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    return range.getClientRects().length;
  });
  expect(lines, '표시 제목이 줄바꿈된다').toBeGreaterThan(1);

  await page.getByTestId('issue-title-edit').click();
  const input = page.getByTestId('issue-title-input');
  const column = page.locator(TITLE_COLUMN);

  // 표시 폭 이상 — 이슈에서 요구한 "입력 폭 ≥ 표시 폭".
  const inputBox = await boxOf(input);
  expect(inputBox.width, `표시 ${displayBox.width}px vs 편집 ${inputBox.width}px`).toBeGreaterThanOrEqual(displayBox.width - 1);
  // 제목 열 폭 이하 — "입력 폭 ≤ 제목 열 폭".
  const columnBox = await boxOf(column);
  expect(inputBox.width, `편집 ${inputBox.width}px vs 제목 열 ${columnBox.width}px`).toBeLessThanOrEqual(columnBox.width + 1);

  // 편집 중 컨테이너가 좁아지면(AI 옆 패널 열기·창 축소) 입력 칸이 제목 열을 넘겨 가로가 새는 회귀(WP-2774 리뷰 1).
  // 폭은 1440 → 1344 로만 좁힌다 — 1024 에서는 사이드바가 접히고 본문이 세로 스택으로 바뀌어 제목 열이 오히려 넓어져
  // 이 단언이 고정 px 구현도 통과하는 공허한 단언이 된다(리뷰어 지적). 3분할(@container ≥1032)은 그대로 유지한다.
  await page.setViewportSize({ width: 1344, height: 900 });
  // 전제 — 실제로 좁혀졌는지 먼저 본다. 안 붙으면 이 아래 단언은 아무것도 못 잡는다.
  await expect
    .poll(async () => (await boxOf(column)).width, { message: '좁힌 뒤 제목 열이 표시 폭보다 좁아진다' })
    .toBeLessThan(displayBox.width - 1);
  const narrowColumn = await boxOf(column);
  const narrowBox = await boxOf(input);
  expect(narrowBox.width, `좁힌 뒤 편집 ${narrowBox.width}px vs 제목 열 ${narrowColumn.width}px`).toBeLessThanOrEqual(
    narrowColumn.width + 1,
  );
});
