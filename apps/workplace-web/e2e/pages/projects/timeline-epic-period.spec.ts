// 타임라인 에픽 기간 E2E — 에픽 막대가 에픽에 설정한 기간으로 그려지고(WP-248),
// 그 아래 얇은 막대로 하위 이슈 실제 범위·에픽 기간 초과 구간이 보이는지(WP-249) 검증한다.
// 막대 위치·폭·::after 계산 스타일(@layout)과 막대 드래그 저장(@input)만 E2E 에 남는다 — 얇은 막대 변수(--rollup-*) 주입·갱신·제거는 timelineEpicTree.test.tsx(WP-2430).
import type { Locator, Page } from '@playwright/test';

import { expect, test } from '../../fixtures/auth.fixture';
import { trackRequests } from '../../fixtures/requests';
import { gotoTimeline, TIMELINE_SPEC_TIMEOUT } from '../../fixtures/timeline';
import { createIssue, createIssueSearchResponse } from '../../factories/issue.factory';
import { makeEpicType } from '../../factories/issueType.factory';
import { createMember, createProject } from '../../factories/project.factory';
import type { IssueResponse } from '../../../src/types/issue';

const KEY = 'WP';

// 공용 fixture 의 gotoTimeline 첫 로드 대기가 한도에 잘리지 않게 파일 한도를 늘린다(WP-1854).
test.describe.configure({ timeout: TIMELINE_SPEC_TIMEOUT });
const EPIC_TYPE = makeEpicType();
const parent = (number: number, title: string) => ({ number, title, type: EPIC_TYPE });

// 에픽 40: 기간 07-01~07-31, 하위 41(07-06~07-12)·42(07-27~08-04, 에픽 끝을 4일 넘김).
// 에픽 60: 자체 기간 없음, 하위 61(07-14~07-20) — 막대는 하위 롤업, 얇은 막대 없음.
// 드래그 테스트가 PATCH 로 바뀐 날짜를 재조회에 반영할 수 있도록 테스트마다 새 목록을 만든다.
function issues(): IssueResponse[] {
  return [
    createIssue({ number: 40, title: '기간 에픽', type: EPIC_TYPE, startDate: '2026-07-01', dueDate: '2026-07-31', childCount: 2 }),
    createIssue({ number: 41, title: '안쪽 하위', parent: parent(40, '기간 에픽'), startDate: '2026-07-06', dueDate: '2026-07-12' }),
    createIssue({ number: 42, title: '넘친 하위', parent: parent(40, '기간 에픽'), startDate: '2026-07-27', dueDate: '2026-08-04' }),
    createIssue({ number: 60, title: '기간 없는 에픽', type: EPIC_TYPE, childCount: 1 }),
    createIssue({ number: 61, title: '롤업 하위', parent: parent(60, '기간 없는 에픽'), startDate: '2026-07-14', dueDate: '2026-07-20' }),
  ];
}

async function setupStubs(page: Page, list: IssueResponse[] = issues()) {
  // 오늘 = 픽스처 기간(7월) — 처음 열 때 오늘 쪽으로 스크롤하므로(WP-486) 실제 오늘이면 7월 막대가 화면 밖이 된다.
  await page.clock.setFixedTime(new Date('2026-07-08T03:00:00Z'));
  const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  const get = (url: string, body: () => unknown) =>
    page.route(url, (route) => (route.request().method() === 'GET' ? route.fulfill(json(body())) : route.fallback()));
  await Promise.all([
    get(`**/api/v1/projects/${KEY}/members`, () => [createMember({ userId: 2, name: '김개발', username: 'kim@example.com' })]),
    get(`**/api/v1/projects/${KEY}/labels`, () => []),
    get(`**/api/v1/projects/${KEY}`, () => createProject({ key: KEY })),
    get(`**/api/v1/projects/${KEY}/issues?*`, () => createIssueSearchResponse(list)),
    get(`**/api/v1/projects/${KEY}/cycles`, () => []),
    get(`**/api/v1/projects/${KEY}/milestones`, () => []),
    get(`**/api/v1/projects/${KEY}/issue-dependencies`, () => []),
  ]);
}

/** 타임라인을 열고 첫 진입 스크롤이 걸릴 때까지 기다린다 — 그 전에 막대를 재면 드래그가 빈 곳을 눌렀다(gotoTimeline). */
const openTimeline = (page: Page) => gotoTimeline(page, `/projects/${KEY}/timeline?period=all`);

async function expandGroup(page: Page, title: string) {
  await page
    .locator('.timeline-gantt-root .wx-grid .wx-row', { hasText: title })
    .locator('.wx-toggle-icon, [class*="toggle"]')
    .first()
    .click();
}

const summaryBar = (page: Page, epicNumber: number) =>
  page.locator(`.timeline-gantt-root .wx-bar.wx-summary[data-task-id$="group-epic-${epicNumber}"]`);

/** 하위 막대 41(7일)의 폭으로 하루당 px 를 구한다 — 줌·컬럼 폭과 무관하게 비교하기 위함. */
async function pxPerDay(page: Page) {
  const box = (await page.locator('.timeline-gantt-root [data-task-id="41"]').boundingBox())!;
  return { box, perDay: box.width / 7 };
}

/** px 비교 — 하루당 px 를 7일 막대에서 역산하므로 긴 구간은 반올림 오차가 쌓인다. 반나절 이내면 같은 날짜로 본다. */
const expectDays = (actualPx: number, days: number, perDay: number) =>
  expect(Math.abs(actualPx - days * perDay)).toBeLessThan(perDay / 2);

/** 요약 막대 ::after(얇은 막대)의 계산된 위치·폭·배경. */
function thinBar(bar: Locator) {
  return bar.evaluate((el) => {
    const cs = getComputedStyle(el, '::after');
    return { content: cs.content, left: parseFloat(cs.left), width: parseFloat(cs.width), background: cs.backgroundImage };
  });
}

// 한 번 열어 세 계약을 함께 본다(WP-2430 — 로드 3회 → 1회): 에픽 막대·그리드 시작일이 에픽 기간(WP-248),
// 얇은 막대(::after)가 하위 범위를 그리고 넘친 구간만 빨강(WP-249), 에픽 자체 기간이 없으면 롤업 막대에 얇은 막대가 없다.
// --rollup-* 변수 값(86.66% 등)은 timelineEpicTree.test.tsx 가 보고, 여기선 그 변수로 그려진 ::after 의 위치·폭·색만 본다.
test('에픽 막대는 에픽 기간으로, 얇은 막대는 하위 범위(넘친 구간만 빨강)로 그려지고 기간 없는 에픽엔 얇은 막대가 없다 (WP-248·249)', { tag: '@layout' }, async ({
  authenticatedPage: page,
}) => {
  await setupStubs(page);
  await openTimeline(page);
  // 그리드 시작일 = 에픽 시작일(하위 최소 시작 07-06 이 아님). 표기는 다른 목록과 같은 연-월-일(WP-633 — 예전 일-월-연 「01-07-2026」)
  const epicRow = page.locator('.timeline-gantt-root .wx-grid .wx-row', { hasText: '기간 에픽' });
  await expect(epicRow).toContainText('2026-07-01');
  // 기간은 단위와 함께 — 숫자만 보이면 며칠인지 알기 어려웠다(WP-633)
  await expect(epicRow.locator('.wx-cell').nth(2)).toHaveText('31일');
  // 기간 없는 에픽은 하위 롤업 날짜로 그려지고 얇은 막대는 그리지 않는다.
  await expect(page.locator('.timeline-gantt-root .wx-grid .wx-row', { hasText: '기간 없는 에픽' })).toContainText('2026-07-14');
  const rollupBar = summaryBar(page, 60);
  await expect(rollupBar).toBeVisible();

  await expandGroup(page, '기간 에픽');
  const { box: child, perDay } = await pxPerDay(page);
  const bar = summaryBar(page, 40);
  // 롤업 변수 주입 effect 가 끝날 때까지 기다린 뒤 ::after 를 읽는다 — 주입 전에 읽으면 얇은 막대가 아직 없어 「없음」 판정이 거짓으로 통과한다.
  // 얇은 막대 30일(07-06~08-04) 중 앞 26일(~07-31)이 에픽 기간 안쪽 → 86.66%
  await expect.poll(() => bar.evaluate((el) => el.style.getPropertyValue('--rollup-in-end'))).toMatch(/^86\.66/);
  // 같은 effect 가 돈 뒤에도 기간 없는 에픽 막대는 변수가 없고 ::after 가 없다
  expect(await rollupBar.evaluate((el) => el.style.getPropertyValue('--rollup-in-end'))).toBe('');
  expect((await thinBar(rollupBar)).content).toBe('none');
  const epic = (await bar.boundingBox())!;
  // 에픽 막대: 07-01 시작(하위 41 보다 5일 앞) ~ 31일 폭
  expectDays(child.x - epic.x, 5, perDay);
  expectDays(epic.width, 31, perDay);
  // 얇은 막대: 에픽 시작 기준 +5일(07-06) ~ 30일 폭(07-06~08-04)
  const thin = await thinBar(bar);
  expect(thin.content).not.toBe('none');
  expectDays(thin.left, 5, perDay);
  expectDays(thin.width, 30, perDay);
  // 그라데이션에 destructive 색이 들어 있다(초과 구간)
  const destructive = await page.evaluate(() => {
    const probe = document.createElement('div');
    probe.style.color = 'var(--destructive)';
    document.querySelector('.timeline-gantt-root')!.appendChild(probe);
    const c = getComputedStyle(probe).color;
    probe.remove();
    return c;
  });
  expect(thin.background).toContain(destructive);
});

test('하위 막대를 드래그해 저장해도 에픽 막대는 에픽 기간을 유지한다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  const list = issues();
  await setupStubs(page, list);
  const patches = trackRequests(page, 'PATCH', `/api/v1/projects/${KEY}/issues/41`);
  // 실제 서버처럼 저장한 날짜를 목록에 반영 — 재조회 응답이 바뀌어 간트가 새 데이터로 다시 그려진다.
  await page.route(`**/api/v1/projects/${KEY}/issues/41`, (route) => {
    if (route.request().method() !== 'PATCH') return route.fallback();
    const body = route.request().postDataJSON() as { startDate: string; dueDate: string };
    const child = list.find((i) => i.number === 41)!;
    Object.assign(child, { startDate: body.startDate, dueDate: body.dueDate });
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(child) });
  });
  await openTimeline(page);
  await expandGroup(page, '기간 에픽');
  const { box, perDay } = await pxPerDay(page);
  const before = (await summaryBar(page, 40).boundingBox())!;
  // 하위 41 을 오른쪽으로 끌어 저장 — SVAR 는 드래그 중 요약 막대를 하위 기준으로 다시 계산하지만,
  // 저장·재조회 뒤에는 에픽 기간으로 돌아와야 한다.
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 3 * perDay, box.y + box.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect.poll(() => patches.count()).toBeGreaterThan(0);
  await expect
    .poll(async () => {
      const b = (await summaryBar(page, 40).boundingBox())!;
      return [Math.round(b.x - before.x), Math.round(b.width - before.width)];
    })
    .toEqual([0, 0]);
});


// 하위 41 막대를 오른쪽으로 days 일 끌어 놓는다.
async function dragChild41(page: Page, days: number) {
  const { box, perDay } = await pxPerDay(page);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + days * perDay, box.y + box.height / 2, { steps: 8 });
  await page.mouse.up();
}

test('하위 막대 저장이 실패해도 하위·에픽 막대가 원래 자리로 돌아온다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  await setupStubs(page);
  await page.route(`**/api/v1/projects/${KEY}/issues/41`, (route) =>
    route.request().method() === 'PATCH'
      ? route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ message: '일정 변경에 실패했습니다' }) })
      : route.fallback(),
  );
  await openTimeline(page);
  await expandGroup(page, '기간 에픽');
  // 드래그 중 차트가 스크롤될 수 있어, 움직이지 않는 하위 42 막대 기준 상대 위치로 비교한다.
  const layout = async () => {
    const anchor = (await page.locator('.timeline-gantt-root [data-task-id="42"]').boundingBox())!;
    const child = (await page.locator('.timeline-gantt-root [data-task-id="41"]').boundingBox())!;
    const epic = (await summaryBar(page, 40).boundingBox())!;
    return [child.x - anchor.x, epic.x - anchor.x, epic.width].map(Math.round);
  };
  const before = await layout();
  await dragChild41(page, 3);
  await expect(page.getByText('일정 변경에 실패했습니다')).toBeVisible();
  // SVAR 는 드래그로 하위를 옮기고 에픽 요약 막대도 하위 기준으로 다시 계산해 둔다 — 실패 복원 뒤엔 모두 원래대로여야 한다.
  await expect.poll(layout).toEqual(before);
});
