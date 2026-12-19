// 새 이슈 창이 화면보다 길어질 때 창 안에서 스크롤되는지 E2E(WP-1453, @layout).
// 「AI 에게 맡기기」를 펼치면 창이 화면(높이 741px)보다 길어지는데, 창에 높이 상한·스크롤이 없고 Radix 가 body 스크롤을 잠가
// 제목 칸과 만들기 버튼에 닿을 수 없었다. 넘침·스크롤·화면 안 위치는 jsdom 이 잴 수 없어 실제 브라우저로 잰다.
// 펼친 칸의 내용·요청 차례는 src/pages/projects/issueCreateAiHandoff.test.tsx 화면 테스트가 지킨다.

import type { Page } from '@playwright/test';

import { expect, test } from '../../fixtures/auth.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { boxOf, expectScheduleChipGrid } from '../../fixtures/layout';
import { createIssue, createIssueSearchResponse } from '../../factories/issue.factory';
import { systemTypes } from '../../factories/issueType.factory';
import { createProject } from '../../factories/project.factory';

const PROJECT_KEY = 'WP';
const VIEWPORT = { width: 1280, height: 741 };

/** JSON 응답 한 건. */
function json(body: unknown, status = 200) {
  return { status, contentType: 'application/json', body: JSON.stringify(body) };
}

/** 프로젝트 보드와 새 이슈 창이 부르는 조회를 깐다 — 담당 AI 후보 하나를 주어 「AI 에게 맡기기」 칸이 다 펼쳐지게 한다. */
async function stubProject(page: Page) {
  await mockApi(page, 'GET', `/api/v1/projects/${PROJECT_KEY}`, createProject());
  await mockApi(
    page,
    'GET',
    `/api/v1/projects/${PROJECT_KEY}/issues`,
    createIssueSearchResponse([createIssue({ title: '기존 이슈' })]),
  );
  await page.route(`**/api/v1/projects/${PROJECT_KEY}/**`, (route) => {
    if (route.request().method() === 'GET' && !route.request().url().includes('/issues')) {
      return route.fulfill(json([]));
    }
    return route.fallback();
  });
  // 위 넓은 라우트보다 나중에 등록해 먼저 잡힌다(Playwright 는 마지막 등록 라우트부터 본다).
  await page.route((url) => url.pathname === `/api/v1/projects/${PROJECT_KEY}/types`, (route) =>
    route.fulfill(json(systemTypes())),
  );
  await page.route((url) => url.pathname === `/api/v1/projects/${PROJECT_KEY}/recurrence-agents`, (route) =>
    route.fulfill(json([{ id: 5, username: 'my-ai', name: '도우미', personalAssistant: true }])),
  );
  // 「만들고 지금 실행」 뒤의 실행 일정 저장·지금 실행.
  await page.route((url) => url.pathname === `/api/v1/projects/${PROJECT_KEY}/issues/42/recurrence`, (route) =>
    route.fulfill(json({ rrule: 'FREQ=ONCE', time: '09:00', enabled: true, nextRunAt: null, consecutiveFailures: 0, lastRunAt: null, agentUserId: 5, agentName: '도우미' })),
  );
  await page.route((url) => url.pathname === `/api/v1/projects/${PROJECT_KEY}/issues/42/recurrence/test-runs`, (route) =>
    route.fulfill({ status: 202, body: '' }),
  );
}

test.describe('새 이슈 창 — 화면보다 길면 창 안에서 스크롤 (WP-1453)', () => {
  test('AI 에게 맡기기를 펼쳐도 창은 화면 안에 있고, 창을 스크롤해 제목 칸과 만들기 버튼에 닿는다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await stubProject(page);
    const create = await mockApi(
      page,
      'POST',
      `/api/v1/projects/${PROJECT_KEY}/issues`,
      createIssue({ number: 42, projectKey: PROJECT_KEY }),
      { status: 201, capture: true },
    );
    await page.setViewportSize(VIEWPORT);
    await page.goto(`/projects/${PROJECT_KEY}`);
    await page.getByRole('button', { name: '+ 새 이슈' }).click();
    const dialog = page.getByRole('dialog', { name: '새 이슈' });
    await expect(dialog).toBeVisible();

    await dialog.getByTestId('create-ai-handoff-toggle').click();
    await expect(dialog.getByTestId('create-ai-handoff-panel')).toBeVisible();
    // 담당 AI 를 받아 버튼이 「만들고 지금 실행」으로 바뀌고 풀릴 때까지 — 펼친 칸이 다 그려진 상태에서 잰다.
    await expect(dialog.getByTestId('create-and-run')).toBeEnabled();
    // 창이 열릴 때 zoom-in-95(200ms) 애니메이션 중이면 상자가 95% 로 줄어 화면 안 판정이 거짓으로 통과한다 — 창과 그 안의 애니메이션이 끝난 뒤 잰다.
    await expect.poll(() => dialog.evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(0);

    // 창의 위·아래가 화면 안이다(가운데 정렬된 채 넘치면 위가 음수, 아래가 화면 밖으로 나갔다).
    const box = (await dialog.boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(VIEWPORT.height);
    // 내용이 창보다 길다 — 창 안에서 스크롤된다.
    const { scrollHeight, clientHeight } = await dialog.evaluate((el) => ({ scrollHeight: el.scrollHeight, clientHeight: el.clientHeight }));
    expect(scrollHeight).toBeGreaterThan(clientHeight);

    // 제목 칸이 화면 안에 보여 입력할 수 있다.
    const title = dialog.getByLabel(/^제목/);
    await expect(title).toBeInViewport();
    await title.fill('회의록 정리');

    // 창을 끝까지 스크롤하면 만들기 버튼이 화면 안에 보이고, 눌러 만들기 요청이 나간다.
    await dialog.evaluate((el) => { el.scrollTop = el.scrollHeight; });
    const submit = dialog.getByTestId('create-and-run');
    await expect(submit).toBeInViewport({ ratio: 1 });
    await submit.click();
    const sent = await create.waitForRequest();
    expect(sent.payload).toMatchObject({ title: '회의록 정리' });
  });
});

// WP-2291: 만들기 창의 일정 칩 일곱 개(「직접 실행」 포함)는 네 칸씩 두 줄(몇 시간마다 두 칸) — 글자 잘림·줄바꿈은 jsdom 이 잴 수 없다.
test.describe('새 이슈 창 — 실행 일정 칩 배치 (WP-2291)', () => {
  test('실행 일정 칩 일곱 개가 네 칸씩 두 줄에 각자 한 줄 글자로 보인다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await stubProject(page);
    await page.setViewportSize(VIEWPORT);
    await page.goto(`/projects/${PROJECT_KEY}`);
    await page.getByRole('button', { name: '+ 새 이슈' }).click();
    const dialog = page.getByRole('dialog', { name: '새 이슈' });
    await expect(dialog).toBeVisible();
    await dialog.getByTestId('create-ai-handoff-toggle').click();
    await expect(dialog.getByTestId('create-and-run')).toBeEnabled();
    await expect.poll(() => dialog.evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(0);
    await expectScheduleChipGrid(
      dialog.getByRole('group', { name: '실행 일정' }),
      ['한 번만', '직접 실행', '매일', '평일', '매주', '매월', '몇 시간마다'],
      [4, 3],
    );
  });
});

// WP-3095: 한 창 안의 액션 단추 높이(28·30·32·36 혼용)와 라벨→입력 간격(4px/8px 혼용)은 jsdom 이 잴 수 없는 기하라
// 실제 브라우저에서 잰다 — 완료 기준 「주변 문맥 기준 32px 이상으로 통일」「간격 한 값」의 회귀를 막는다.
test.describe('새 이슈 창 — 단추 높이·라벨 간격 (WP-3095)', () => {
  test('본문 이미지·AI 제안 32px, 푸터 단추 36px, 라벨→입력 간격 8px 이다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await stubProject(page);
    await page.setViewportSize(VIEWPORT);
    await page.goto(`/projects/${PROJECT_KEY}`);
    await page.getByRole('button', { name: '+ 새 이슈' }).click();
    const dialog = page.getByRole('dialog', { name: '새 이슈' });
    await expect(dialog).toBeVisible();
    // 본문 칸은 첫 페인트 뒤에 붙는다(WP-2531) — 붙을 때까지 기다린다.
    await expect(dialog.getByTestId('issue-body-image-button')).toBeVisible();
    // 창이 열릴 때 zoom-in-95 애니메이션 중이면 상자가 95% 로 줄어 높이가 작게 잡힌다 — 끝난 뒤 잰다.
    await expect.poll(() => dialog.evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(0);

    const height = async (target: import('@playwright/test').Locator) => (await boxOf(target)).height;
    // 본문 「이미지」 는 size="sm" 을 따르고(h-8=32) 직접 주는 h-* 로 28px 로 줄지 않는다.
    const imageHeight = await height(dialog.getByTestId('issue-body-image-button'));
    expect(imageHeight).toBeGreaterThanOrEqual(31.5);
    expect(imageHeight).toBeLessThanOrEqual(32.5);
    // AI 제안 받기 — §7.2 고정 32(sm).
    expect(await height(dialog.getByTestId('ai-classify-btn'))).toBeGreaterThanOrEqual(31.5);
    expect(await height(dialog.getByTestId('ai-classify-btn'))).toBeLessThanOrEqual(32.5);
    // 푸터 액션 단추(취소·생성/만들고 지금 실행)는 폼 단추 규격 default(36) — 한 창 안에서 높이가 갈리지 않는다.
    const footerButtons = dialog.locator('[data-slot="dialog-footer"] button');
    const footerCount = await footerButtons.count();
    expect(footerCount).toBeGreaterThan(1);
    for (let i = 0; i < footerCount; i++) {
      const h = await height(footerButtons.nth(i));
      expect(h).toBeGreaterThanOrEqual(35.5);
      expect(h).toBeLessThanOrEqual(36.5);
    }

    // 라벨→입력 간격 — 같은 폼 전체가 8px 한 값이다(제목은 원래 8px, 나머지 라벨은 4px 여백에
    // `<label>` 이 inline 이라 여백이 적용되지 않고 3px 로 남았다 — block 으로 바꾼 뒤라 눈에 보이는 간격이 같다).
    const gapOf = async (id: string) => {
      const label = await boxOf(dialog.locator(`label[for="${id}"]`).first());
      const control = await boxOf(dialog.locator(`#${id}`).first());
      return Math.round((control.y - (label.y + label.height)) * 10) / 10;
    };
    for (const id of ['issue-title', 'issue-priority', 'issue-start']) {
      const gap = await gapOf(id);
      expect(gap, `${id} 라벨→입력 간격`).toBeGreaterThanOrEqual(7.5);
      expect(gap, `${id} 라벨→입력 간격`).toBeLessThanOrEqual(8.5);
    }
  });
});
