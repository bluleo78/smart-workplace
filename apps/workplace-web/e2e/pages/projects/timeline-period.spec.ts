// 타임라인 조회 기간 E2E(WP-247) — 기본 활성 사이클로 거름(@wiring), 드롭다운 선택 행의 계산된 배경(@layout).
// 필터를 바꿔도 기간 유지·사이클 로딩·드롭다운·직접 지정·대체 기간·빈 상태는 timeline.test.tsx 로 옮겼다(WP-2430).
import type { Locator, Page } from '@playwright/test';

import { expect, test } from '../../fixtures/auth.fixture';
import { createIssue, createIssueSearchResponse } from '../../factories/issue.factory';
import { makeEpicType } from '../../factories/issueType.factory';
import { createLabel } from '../../factories/label.factory';
import { createMember, createProject } from '../../factories/project.factory';
import { mockHelpBundle } from '../../fixtures/help-bundle-mock';
import { boxOf } from '../../fixtures/layout';
import type { CycleResponse } from '../../../src/types/cycle';
import type { IssueResponse, IssueStatus } from '../../../src/types/issue';
import { expectSelectedRow } from '../../fixtures/selection';

const KEY = 'WP';
const EPIC_TYPE = makeEpicType();
// status: 부모(에픽) 상태 — 서버가 parent 요약에 싣는다(WP-247). 생략 시 상태 없는 payload.
const parent = (number: number, title: string, status?: IssueStatus) => ({ number, title, type: EPIC_TYPE, ...(status ? { status } : {}) });
const cycle = (o: Partial<CycleResponse>): CycleResponse => ({
  id: 1, projectId: 1, name: 'C', goal: null, startDate: null, endDate: null, status: 'PLANNED',
  capacityMinutes: null, createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-09-01T00:00:00Z', ...o,
});
const CYCLES = [
  cycle({ id: 1, name: 'GW-1', status: 'COMPLETED', startDate: '2026-09-17', endDate: '2026-09-30' }),
  cycle({ id: 2, name: 'GW-2', status: 'ACTIVE', startDate: '2026-10-01', endDate: '2026-10-14' }),
];
// 사이클 선택지는 소속으로 거른다(WP-1330) — 날짜와 함께 소속 사이클도 싣는다.
// 40 = GW-2 안 에픽(하위 41, GW-2 소속), 50 = GW-1 안 에픽(하위 51, GW-1 소속), 7 = GW-2 소속 단독, 8 = GW-2 소속·날짜 없음(일정 미정),
// 9 = 사이클 없음 — 날짜는 GW-2 기간 안이지만 소속이 없어 사이클 선택지에선 숨고 「사이클 없음」에서만 보인다.
const inCycle = (c: CycleResponse) => [{ id: c.id, name: c.name, status: c.status }];
function issues(): IssueResponse[] {
  const [gw1, gw2] = CYCLES;
  return [
    createIssue({ number: 40, title: '이번 에픽', type: EPIC_TYPE, startDate: '2026-10-01', dueDate: '2026-10-12', childCount: 1 }),
    createIssue({ number: 41, title: '이번 하위', parent: parent(40, '이번 에픽'), startDate: '2026-10-02', dueDate: '2026-10-06', cycles: inCycle(gw2) }),
    createIssue({ number: 50, title: '지난 에픽', type: EPIC_TYPE, startDate: '2026-09-17', dueDate: '2026-09-28', childCount: 1 }),
    createIssue({ number: 51, title: '지난 하위', parent: parent(50, '지난 에픽'), startDate: '2026-09-18', dueDate: '2026-09-25', cycles: inCycle(gw1) }),
    createIssue({ number: 7, title: '이번 단독', startDate: '2026-10-08', dueDate: '2026-10-09', cycles: inCycle(gw2) }),
    createIssue({ number: 8, title: '미정 단독', cycles: inCycle(gw2) }),
    createIssue({ number: 9, title: '미배정 단독', startDate: '2026-10-03', dueDate: '2026-10-04' }),
  ];
}

/** GET 만 스텁한다 — 나중에 건 것이 먼저 답하므로 setupStubs 뒤에 다시 부르면 그 응답을 덮는다. */
const stubGet = (page: Page, url: string, body: () => unknown) =>
  page.route(url, (route) => (route.request().method() === 'GET' ? route.fulfill({ json: body() }) : route.fallback()));

async function setupStubs(page: Page) {
  const get = (url: string, body: () => unknown) => stubGet(page, url, body);
  await page.clock.setFixedTime(new Date('2026-10-05T10:00:00+09:00'));
  await Promise.all([
    get(`**/api/v1/projects/${KEY}/members`, () => [createMember({ userId: 2, name: '김개발', username: 'kim@example.com' })]),
    get(`**/api/v1/projects/${KEY}/labels`, () => []),
    get(`**/api/v1/projects/${KEY}`, () => createProject({ key: KEY })),
    get(`**/api/v1/projects/${KEY}/issues?*`, () => createIssueSearchResponse(issues())),
    get(`**/api/v1/projects/${KEY}/cycles`, () => CYCLES),
    get(`**/api/v1/projects/${KEY}/milestones`, () => []),
    get(`**/api/v1/projects/${KEY}/issue-dependencies`, () => []),
  ]);
}

const gridRow = (page: Page, text: string) => page.locator('.timeline-gantt-root .wx-grid .wx-row', { hasText: text });

// 화면 배선 1건과 선택 행의 계산된 배경색만 E2E 에 남긴다. 기간 해석·거르기 규칙은 timelineData.test.ts(resolvePeriod 등)가 본다.
test.describe('타임라인 조회 기간 (WP-247)', () => {
  // 타임라인 화면 배선 — 라우트 → 이슈·사이클 API → 간트 행.
  test('기본은 활성 사이클 — 그 사이클 소속 에픽·이슈만 보이고 소속 일정 미정은 남는다', { tag: '@wiring' }, async ({ authenticatedPage: page }) => {
    await setupStubs(page);
    await page.goto(`/projects/${KEY}/timeline`);
    await expect(gridRow(page, '이번 에픽')).toBeVisible();
    // 에픽 없음 = 이번 단독(7) 하나 — 날짜는 기간 안이지만 사이클이 없는 미배정 단독(9)은 빠진다(WP-1330).
    await expect(gridRow(page, '에픽 없음')).toContainText('에픽 없음 (1)');
    await expect(gridRow(page, '지난 에픽')).toHaveCount(0);
    await expect(page.getByTestId('unscheduled-section')).toContainText('미정 단독');
  });

  // 조회 기간 드롭다운의 선택 행 표시(WP-368) — 현재 기간 행만 막대 + bg-selected 로, popover 위에서도 계산된 배경이 비선택 행과 구분된다.
  // 선택지·주소·목록·라벨·직접 지정·빈 상태·로딩·대체 기간 안내는 timeline.test.tsx(조회 기간 describe)가 본다 — 계산된 배경색만 jsdom 이 못 풀어 남긴다.
  test('드롭다운 — 현재 기간 행만 계산된 배경이 달라 선택 표시가 보인다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await setupStubs(page);
    await page.goto(`/projects/${KEY}/timeline`);
    await page.getByTestId('timeline-period-trigger').click();
    const pop = page.getByTestId('timeline-period-popover');
    await expectSelectedRow(pop.getByTestId('timeline-period-option-active'), pop.getByTestId('timeline-period-option-cycle-1'));
  });
});

// 사이클 이름이 길거나 필터 줄이 좁아도 기간 단추가 말줄임해 「필터」를 화면에 남긴다 — 실제 폭·잘림은 jsdom 이 못 잰다.
test.describe('타임라인 기간 단추 폭 (WP-3533)', { tag: '@layout' }, () => {
  test.use({ viewport: { width: 1024, height: 768 } });

  /** 활성 사이클 하나만 주고 타임라인을 연다 — 기본 기간이 그 사이클이라 단추 라벨이 이름을 보여 준다. */
  async function openWithCycle(page: Page, name: string, { startDate = '2026-10-01', endDate = '2026-10-14', query = '' } = {}) {
    await stubGet(page, `**/api/v1/projects/${KEY}/cycles`, () => [cycle({ id: 2, name, status: 'ACTIVE', startDate, endDate })]);
    await page.goto(`/projects/${KEY}/timeline${query}`);
    await expect(page.getByTestId('timeline-period-name')).toHaveText(name);
  }
  const nameCell = (page: Page) => page.getByTestId('timeline-period-name');
  /** 칸의 내용이 칸 폭을 넘어 말줄임됐는지. */
  const isCut = (cell: Locator) => cell.evaluate((el) => el.scrollWidth > el.clientWidth);
  /** 요소의 오른쪽 끝 x 좌표. */
  const rightOf = async (target: Locator) => {
    const b = await boxOf(target);
    return b.x + b.width;
  };
  /** 글자 오른쪽 끝과 칸 오른쪽 끝의 차이(px) — 0 에 가까우면 칸 뒤에 빈틈이 없다. */
  const textGap = (cell: Locator) =>
    cell.evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return Math.abs(el.getBoundingClientRect().right - range.getBoundingClientRect().right);
    });
  /** 기간 칸 — 이름 칸 바로 뒤. */
  const spanCell = (page: Page) => nameCell(page).locator('xpath=following-sibling::span');

  test('이름이 길어도 필터 단추가 창 안에 남아 눌린다', async ({ authenticatedPage: page }) => {
    await setupStubs(page);
    const filter = page.getByTestId('add-filter-trigger');
    // 띄어 쓴 44자 이름과 공백 없는 60자 이름 — 줄바꿈 자리가 없어도 같아야 한다.
    for (const name of ['2026년 4분기 결제 정산 개편과 알림 채널 통합을 마무리하는 스프린트', '가'.repeat(60)]) {
      await openWithCycle(page, name);
      await expect(filter).toBeVisible();
      expect(await isCut(nameCell(page)), name).toBe(true);
      // 이름이 먼저 줄어 기간은 다 보인다.
      expect(await isCut(spanCell(page)), name).toBe(false);
      expect(await rightOf(filter), name).toBeLessThanOrEqual(1024);
      await filter.click();
      await expect(page.getByTestId('add-filter-facet-label')).toBeVisible();
    }
  });

  /** 구성원을 count 명으로 — 다섯을 넘으면 담당자 묶음이 「+n」까지 붙어 가장 넓다. */
  const stubMembers = (page: Page, count: number) =>
    stubGet(page, `**/api/v1/projects/${KEY}/members`, () =>
      Array.from({ length: count }, (_, i) => createMember({ userId: i + 2, name: `구성원${i}`, username: `m${i}@example.com` })));
  /** 필터 칩 셋을 단 주소와 그 이름들 — 칩에 이름이 보이도록 라벨·마일스톤을 준다(빈 목록이면 「(알 수 없음)」이라 칩 폭이 달라진다). */
  const CHIPS_QUERY = '?status=IN_PROGRESS&label=3&milestone=4';
  async function stubChips(page: Page) {
    const at = '2026-09-01T00:00:00Z';
    await stubGet(page, `**/api/v1/projects/${KEY}/labels`, () => [createLabel({ id: 3, name: '결제 정산' })]);
    await stubGet(page, `**/api/v1/projects/${KEY}/milestones`, () => [{ id: 4, projectId: 1, name: '4분기 정식 출시', dueDate: '2026-12-31', description: null, createdAt: at, updatedAt: at }]);
  }

  // 이름이 길면 칩이 한 줄에 하나씩 쌓이던 것 — 칩 묶음이 통째로 다음 줄로 내려가 두 줄에 그친다.
  test('이름이 길고 필터 칩이 셋이어도 칩은 한 줄에 놓인다', async ({ authenticatedPage: page }) => {
    await setupStubs(page);
    await stubMembers(page, 7);
    await stubChips(page);
    await openWithCycle(page, '2026년 4분기 결제 정산 개편과 알림 채널 통합을 마무리하는 스프린트', { query: CHIPS_QUERY });
    const chips = ['filter-chip-status', 'filter-chip-label', 'filter-chip-milestone', 'add-filter-trigger'].map((id) => page.getByTestId(id));
    await expect(chips[2]).toContainText('4분기 정식 출시');
    const boxes = await Promise.all(chips.map((c) => boxOf(c)));
    const middles = boxes.map((b) => b.y + b.height / 2);
    expect(Math.max(...middles) - Math.min(...middles)).toBeLessThanOrEqual(2);
    expect(await rightOf(chips[3])).toBeLessThanOrEqual(1024);
    expect(await isCut(spanCell(page))).toBe(false);
  });

  test('짧은 이름은 필터 칩이 여러 개여도 잘리지 않고 빈틈도 없다', async ({ authenticatedPage: page }) => {
    await setupStubs(page);
    await stubChips(page);

    for (const name of ['GW-2', 'S1']) {
      await openWithCycle(page, name, { query: CHIPS_QUERY });
      await expect(page.getByTestId('filter-chip-status')).toBeVisible();
      await expect(page.getByTestId('filter-chip-label')).toContainText('결제 정산');
      await expect(page.getByTestId('filter-chip-milestone')).toContainText('4분기 정식 출시');
      expect(await isCut(nameCell(page)), name).toBe(false);
      expect(await textGap(nameCell(page)), name).toBeLessThanOrEqual(1);
      expect(await isCut(spanCell(page)), name).toBe(false);
      expect(await rightOf(page.getByTestId('add-filter-trigger')), name).toBeLessThanOrEqual(1024);
    }
  });

  // 1280px 창에서 도움말 패널을 열면 필터 줄이 600px 안팎이다 — 기간이 따로 붙지 않는 라벨은 라벨 전체가 이름 칸이라 줄이면 끝 날짜가 사라진다.
  test('직접 지정한 기간은 줄이 조금 좁아도 끝 날짜까지 보인다', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 1280, height: 768 });
    await setupStubs(page);
    await stubMembers(page, 7);
    await mockHelpBundle(page);
    await page.goto(`/projects/${KEY}/timeline?period=range:2026-10-01~2027-01-04`);
    await expect(nameCell(page)).toHaveText('2026/10/1–2027/1/4');
    await page.getByTestId('help-toggle').click();
    const panel = page.getByTestId('help-panel');
    await expect(panel).toBeVisible();
    await expect(async () => {
      expect(await rightOf(page.getByTestId('add-filter-trigger'))).toBeLessThanOrEqual((await boxOf(panel)).x);
    }).toPass();
    expect(await isCut(nameCell(page))).toBe(false);
  });

  // 구성원이 많아 담당자 묶음이 가장 넓은 때 — 도움말 패널의 기본 폭과 가장 넓힌 폭(600px)에서도 「필터」가 필터 줄 안에 있고 짧은 이름은 다 보인다.
  for (const { width, name } of [{ width: 360, name: 'GW-13' }, { width: 600, name: 'S1' }]) {
    test(`도움말 패널(${width}px)을 연 좁은 줄에서도 필터 단추가 줄 밖으로 나가지 않는다 (${name})`, async ({ authenticatedPage: page }) => {
      await setupStubs(page);
      await stubMembers(page, 7);
      await mockHelpBundle(page);
      await page.addInitScript(([k, v]) => localStorage.setItem(k, v), ['help-panel-width', String(width)]);
      // 해를 넘는 기간 — 꼬리가 가장 긴 라벨.
      await openWithCycle(page, name, { startDate: '2026-09-22', endDate: '2027-01-04' });
      const filter = page.getByTestId('add-filter-trigger');
      await expect(filter).toBeVisible();

      await page.getByTestId('help-toggle').click();
      const panel = page.getByTestId('help-panel');
      await expect(panel).toBeVisible();
      await expect(async () => {
        const row = await boxOf(page.getByTestId('timeline-filter-bar'));
        expect(row.x + row.width).toBeLessThanOrEqual((await boxOf(panel)).x);
        expect(await rightOf(filter)).toBeLessThanOrEqual(row.x + row.width);
      }).toPass();
      expect(await isCut(nameCell(page))).toBe(false);
      expect(await nameCell(page).evaluate((el) => el.getBoundingClientRect().width)).toBeGreaterThan(0);
      await filter.click();
      await expect(page.getByTestId('add-filter-facet-label')).toBeVisible();
    });
  }
});

test.describe('타임라인 완료·취소 에픽 표시 (WP-247)', { tag: '@layout' }, () => {
  async function setup(page: Page, list: IssueResponse[], query = '?period=all') {
    await setupStubs(page);
    await page.unroute(`**/api/v1/projects/${KEY}/issues?*`);
    await page.route(`**/api/v1/projects/${KEY}/issues?*`, (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(createIssueSearchResponse(list)) })
        : route.fallback(),
    );
    await page.goto(`/projects/${KEY}/timeline${query}`);
  }
  const summary = (page: Page, n: number) => page.locator(`.timeline-gantt-root .wx-bar.wx-summary[data-task-id$="group-epic-${n}"]`);

  test('완료 에픽 — 요약 막대가 완료 색, 그리드에 「완료」', async ({ authenticatedPage: page }) => {
    await setup(page, [
      createIssue({ number: 40, title: '끝난 에픽', type: EPIC_TYPE, status: 'DONE', startDate: '2026-10-01', dueDate: '2026-10-10', childCount: 1, childDoneCount: 1 }),
      createIssue({ number: 41, title: '끝난 하위', status: 'DONE', parent: parent(40, '끝난 에픽'), startDate: '2026-10-02', dueDate: '2026-10-05' }),
    ]);
    await expect(summary(page, 40)).toHaveAttribute('data-epic-status', 'DONE');
    await expect(gridRow(page, '끝난 에픽')).toContainText('완료');
    // 완료 색상 검증(WP-2201 옅은 바탕) — 바탕은 success 15% + background, 왼쪽 띠는 success, 진행률 채움은 100%.
    // 프로브 요소에 같은 식을 넣어 계산값을 읽고 요약 막대와 비교한다.
    const probe = await page.evaluate(() => {
      const el = document.createElement('div');
      el.style.color = 'var(--success)';
      el.style.backgroundColor = 'color-mix(in oklab, var(--success) 15%, var(--background))';
      document.querySelector('.timeline-gantt-root')!.appendChild(el);
      const cs = getComputedStyle(el);
      const computed = { success: cs.color, base: cs.backgroundColor };
      el.remove();
      return computed;
    });
    const bar = await summary(page, 40).evaluate((el) => ({
      bg: getComputedStyle(el).backgroundColor,
      band: getComputedStyle(el, '::before').backgroundColor,
      fill: getComputedStyle(el).backgroundImage,
    }));
    expect(bar.bg).toBe(probe.base);
    expect(bar.band).toBe(probe.success);
    expect(bar.fill).toMatch(/linear-gradient\(90deg, .+ 100%, rgba\(0, 0, 0, 0\) 100%\)/);
  });

  test('취소 에픽 — 기본은 숨고 하위 진행 중 이슈는 「에픽 없음」에 원래 에픽 이름과 함께, 「취소」 필터면 빗금 막대', async ({ authenticatedPage: page }) => {
    const list = [
      createIssue({ number: 70, title: '음성 메모', type: EPIC_TYPE, status: 'CANCELED', startDate: '2026-10-03', dueDate: '2026-10-12', childCount: 1 }),
      createIssue({ number: 71, title: '녹음 업로드 API', status: 'IN_PROGRESS', parent: parent(70, '음성 메모'), startDate: '2026-10-05', dueDate: '2026-10-08' }),
    ];
    await setup(page, list);
    // 「취소」 상태 필터 없으면 취소 에픽이 숨겨진다 — 요약 막대가 없음을 확인
    await expect(gridRow(page, '에픽 없음')).toBeVisible();
    await expect(summary(page, 70)).toHaveCount(0);
    // 취소 에픽의 진행 중 하위는 「에픽 없음」 그룹에 원래 에픽 이름과 함께 표시
    await gridRow(page, '에픽 없음').locator('.wx-toggle-icon, [class*="toggle"]').first().click();
    await expect(gridRow(page, '녹음 업로드 API')).toContainText('← 음성 메모');

    // 「취소」 필터를 추가하면 취소 에픽이 빗금 막대로 표시됨
    await setup(page, [list[0]], '?period=all&status=CANCELED');
    await expect(summary(page, 70)).toHaveAttribute('data-epic-status', 'CANCELED');
    await expect(gridRow(page, '음성 메모')).toContainText('취소');
    const bgImage = await summary(page, 70).evaluate((el) => getComputedStyle(el).backgroundImage);
    expect(bgImage).toContain('repeating-linear-gradient');
  });
});
