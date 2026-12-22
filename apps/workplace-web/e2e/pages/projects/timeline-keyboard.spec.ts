// 타임라인 왼쪽 표 키보드 탐색 E2E (WP-3152) — 실제 키 입력·포커스 이동·가상 스크롤·계산된 outline 은 브라우저가 있어야 판정된다(@input).
// 키 → 동작 판정표는 timelineGridKeyboard.test.ts(순수 함수), 접근 이름은 src/pages/projects/timelineKeyboard.test.tsx 가 맡는다.
import type { Page } from '@playwright/test';

import { expect, test } from '../../fixtures/auth.fixture';
import { expectTheme, type Theme, withTheme } from '../../fixtures/contrast';
import { openTimelineGantt, TIMELINE_SPEC_TIMEOUT } from '../../fixtures/timeline';
import { nextFrame } from '../../fixtures/wait';
import { createIssue, createIssueSearchResponse } from '../../factories/issue.factory';
import { makeEpicType } from '../../factories/issueType.factory';
import { createProject } from '../../factories/project.factory';

const KEY = 'WP';
const EPIC_TYPE = makeEpicType();
const GRID = '.timeline-gantt-root .wx-grid';
const HEADER = `${GRID} [role="columnheader"][data-header-id]`;
const CELLS = `${GRID} [role="gridcell"][data-row-id]`;
// 첫 열(이슈)의 열 id — 행 id 는 문자열이면 ':' 접두가 붙는다.
const COL = ':text';
const EPIC_ROW = ':group-epic-40';
const NO_EPIC_ROW = ':group-no-epic';
// 에픽 없는 이슈 40건(번호 101~140) — 마감일이 번호 순이라 펼치면 같은 순서로 놓인다.
const LOOSE_FIRST = 101;
const LOOSE_COUNT = 40;

test.describe.configure({ timeout: TIMELINE_SPEC_TIMEOUT });

function setupStubs(page: Page) {
  const ok = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  const get = (url: string, body: unknown) =>
    page.route(url, (r) => (r.request().method() === 'GET' ? r.fulfill(ok(body)) : r.fallback()));
  const loose = Array.from({ length: LOOSE_COUNT }, (_, i) => {
    const dueDate = new Date(Date.UTC(2026, 6, 1 + i)).toISOString().slice(0, 10);
    return createIssue({ id: 1000 + i, number: LOOSE_FIRST + i, title: `낱개 ${LOOSE_FIRST + i}`, dueDate });
  });
  const issues = [
    createIssue({ number: 40, title: '가 에픽', type: EPIC_TYPE, startDate: '2026-07-01', dueDate: '2026-07-20', childCount: 1 }),
    createIssue({
      number: 41,
      title: '가 하위',
      parent: { number: 40, title: '가 에픽', type: EPIC_TYPE },
      startDate: '2026-07-02',
      dueDate: '2026-07-06',
    }),
    ...loose,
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

async function openTimeline(page: Page) {
  await setupStubs(page);
  await openTimelineGantt(page, `/projects/${KEY}/timeline?period=all`);
  await expect(page.locator(GRID)).toContainText('가 에픽');
}

const cell = (page: Page, rowId: string, col = COL) =>
  page.locator(`${GRID} [role="gridcell"][data-row-id="${rowId}"][data-col-id="${col}"]`);
const header = (page: Page, col = COL) => page.locator(`${HEADER}[data-header-id="${col}"]`);
// 접힘 상태는 셀이 아니라 행의 aria-expanded 에 있다.
const rowOf = (page: Page, rowId: string) =>
  page.locator(`${GRID} [role="row"]`).filter({ has: page.locator(`[role="gridcell"][data-row-id="${rowId}"]`) });
const columnIds = (page: Page) => page.locator(HEADER).evaluateAll((els) => els.map((e) => e.getAttribute('data-header-id')!));
// 지금 DOM 에 있는 행 id(화면 순서) — 가상 스크롤이라 맨 위에서만 비교에 쓴다.
const rowIds = (page: Page) =>
  page.locator(`${CELLS}[data-col-id="${COL}"]`).evaluateAll((els) => els.map((e) => e.getAttribute('data-row-id')!));

// 열 이름에서 ↓ 로 첫 행(에픽)에 들어간다.
async function enterGrid(page: Page) {
  await header(page).focus();
  await page.keyboard.press('ArrowDown');
  await expect(cell(page, EPIC_ROW)).toBeFocused();
}

// 「에픽 없음」 그룹을 키보드로 펼치고 그 그룹 행에 머문다.
async function expandNoEpic(page: Page) {
  await enterGrid(page);
  await page.keyboard.press('ArrowDown');
  await expect(cell(page, NO_EPIC_ROW)).toBeFocused();
  await page.keyboard.press('Space');
  await expect(rowOf(page, NO_EPIC_ROW)).toHaveAttribute('aria-expanded', 'true');
  await expect(cell(page, String(LOOSE_FIRST))).toBeVisible();
  await expect(cell(page, NO_EPIC_ROW)).toBeFocused();
}

// 화면 프레임을 흘려 SVAR 의 늦은 다시 그리기와 앞 이동의 포커스 지키기가 끝나게 한다.
// nextFrame 은 두 프레임씩이라 10번이 20프레임이다.
async function settle(page: Page) {
  for (let i = 0; i < 10; i++) {
    await nextFrame(page);
  }
}

// SVAR 삭제 단축키는 「선택된」 작업에만 듣는다 — 눌러도 상세로 가지 않는 「에픽 없음」 행을 마우스로 골라 둔다.
// 선택이 없으면 차단이 깨져도 지워지지 않아 아래 검사가 헛통과한다.
async function selectNoEpic(page: Page) {
  await cell(page, NO_EPIC_ROW).click();
  await expect(rowOf(page, NO_EPIC_ROW)).toHaveClass(/\bwx-selected\b/);
  await expect(cell(page, NO_EPIC_ROW)).toBeFocused();
  // 누른 직후 SVAR 가 그 셀을 한 번 더 포커스한다 — 사람보다 빠른 다음 키가 끼어들지 않게 기다린다.
  await settle(page);
}

// 지금 포커스가 표 본문 셀·열 이름 중 어디에 있는가.
const focusPlace = (page: Page) =>
  page.evaluate(() => {
    const el = document.activeElement;
    return {
      body: !el || el === document.body,
      cell: !!el?.closest('.timeline-gantt-root [role="gridcell"]'),
      header: !!el?.closest('.timeline-gantt-root [role="columnheader"]'),
    };
  });

test.describe('타임라인 표 키보드 탐색', { tag: '@input' }, () => {
  test('열 이름과 첫 행을 ↓·↑ 로 오가고, 표 뿌리의 ↓ 도 첫 행으로 간다', async ({ authenticatedPage: page }) => {
    await openTimeline(page);
    await enterGrid(page);
    await page.keyboard.press('ArrowUp');
    await expect(header(page)).toBeFocused();

    const layout = page.locator('.timeline-gantt-root .wx-layout').first();
    await layout.focus();
    await expect(layout).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(cell(page, EPIC_ROW)).toBeFocused();
  });

  test('↓·→ 는 주소를 바꾸지 않고 셀 사이로 포커스만 옮긴다', async ({ authenticatedPage: page }) => {
    await openTimeline(page);
    const url = page.url();
    const cols = await columnIds(page);
    expect(cols[0]).toBe(COL);

    await enterGrid(page);
    await page.keyboard.press('ArrowDown');
    await expect(cell(page, NO_EPIC_ROW)).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(cell(page, NO_EPIC_ROW, cols[1])).toBeFocused();
    expect(page.url()).toBe(url);
  });

  test('그룹 행의 Space 는 누를 때마다 한 번만 접고 펴며 포커스를 지킨다', async ({ authenticatedPage: page }) => {
    await openTimeline(page);
    await enterGrid(page);
    const row = rowOf(page, EPIC_ROW);
    await expect(row).toHaveAttribute('aria-expanded', 'false');

    // 누른 채 — 두 번째 down 은 event.repeat 라 무시돼야 한다(접혔다면 아래 press 뒤 값이 어긋난다).
    await page.keyboard.down('Space');
    await expect(row).toHaveAttribute('aria-expanded', 'true');
    await expect(cell(page, '41')).toBeVisible();
    await page.keyboard.down('Space');
    await page.keyboard.up('Space');
    await expect(row).toHaveAttribute('aria-expanded', 'true');
    await expect(cell(page, EPIC_ROW)).toBeFocused();

    await page.keyboard.press('Space');
    await expect(row).toHaveAttribute('aria-expanded', 'false');
    await expect(cell(page, '41')).toHaveCount(0);
    await expect(cell(page, EPIC_ROW)).toBeFocused();
  });

  test('화면 밖 행까지 ↓ 로 가면 열 이름 아래에 보이고, Ctrl+Home 은 첫 행으로 돌아온다', async ({ authenticatedPage: page }) => {
    await openTimeline(page);
    await expandNoEpic(page);
    // ↓ 30번 — 에픽 없음 그룹 행에서 30번째 낱개 이슈.
    const target = cell(page, String(LOOSE_FIRST + 29));
    await expect(target).not.toBeInViewport();
    for (let i = 0; i < 30; i++) await page.keyboard.press('ArrowDown');
    await expect(target).toBeFocused();
    await expect(target).toBeInViewport({ ratio: 1 });
    const headerBox = (await header(page).boundingBox())!;
    const targetBox = (await target.boundingBox())!;
    expect(targetBox.y).toBeGreaterThanOrEqual(headerBox.y + headerBox.height - 1);

    await page.keyboard.press('Control+Home');
    await expect(cell(page, EPIC_ROW)).toBeFocused();
    await expect(cell(page, EPIC_ROW)).toBeInViewport({ ratio: 1 });
  });

  test('이슈 행의 Enter 는 상세를 연다', async ({ authenticatedPage: page }) => {
    await openTimeline(page);
    await expandNoEpic(page);
    await page.keyboard.press('ArrowDown');
    await expect(cell(page, String(LOOSE_FIRST))).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`/projects/${KEY}/issues/${LOOSE_FIRST}$`));
  });

  test('셀의 Backspace·Control+d 는 선택된 행을 지우지 않는다', async ({ authenticatedPage: page }) => {
    await openTimeline(page);
    await expandNoEpic(page);
    // 가상 스크롤 행이 다 그려진 뒤(고르기가 기다린다)의 목록을 기준으로 삼는다.
    await selectNoEpic(page);
    const before = await rowIds(page);

    for (const key of ['Backspace', 'Control+d', 'Alt+Backspace', 'Shift+Backspace', 'Control+Backspace', 'Meta+Backspace']) {
      // 키마다 다시 고른다 — 앞 키 뒤의 이동으로 선택이 풀려 있으면 차단이 깨져도 지울 대상이 없다.
      await selectNoEpic(page);
      await page.keyboard.press(key);
      // 다음 동작이 그려진 뒤에 비교해야 삭제가 반영되기 전에 통과하지 않는다.
      await page.keyboard.press('ArrowDown');
      await expect(cell(page, String(LOOSE_FIRST))).toBeFocused();
      await page.keyboard.press('ArrowUp');
      await expect(cell(page, NO_EPIC_ROW)).toBeFocused();
      expect(await rowIds(page), key).toEqual(before);
    }
  });

  test('표 상자(.wx-table-box)의 Control+d·Backspace 는 선택된 행을 지우지 않는다', async ({ authenticatedPage: page }) => {
    await openTimeline(page);
    await expandNoEpic(page);
    await selectNoEpic(page);
    const before = await rowIds(page);

    const box = page.locator('.timeline-gantt-root .wx-table-box');
    for (const key of ['Control+d', 'Backspace']) {
      await box.focus();
      await expect(box).toBeFocused();
      await page.keyboard.press(key);
      await enterGrid(page);
      expect(await rowIds(page), key).toEqual(before);
    }
  });

  test('수식 키 + ↑·↓ 는 셀·열 이름·표 상자 어디서도 이슈를 열지 않는다', async ({ authenticatedPage: page }) => {
    await openTimeline(page);
    await expandNoEpic(page);
    await selectNoEpic(page);
    const url = page.url();
    const keys = ['Control+ArrowDown', 'Meta+ArrowDown', 'Alt+ArrowDown', 'Shift+ArrowDown', 'Control+Shift+ArrowUp'];

    for (const key of keys) {
      await page.keyboard.press(key);
      await expect(cell(page, NO_EPIC_ROW), key).toBeFocused();
    }
    const box = page.locator('.timeline-gantt-root .wx-table-box');
    for (const target of [header(page), box]) {
      for (const key of keys) {
        await target.focus();
        await page.keyboard.press(key);
        await expect(target, key).toBeFocused();
      }
    }
    // 뒤이은 동작이 그려진 뒤에 주소를 본다 — 늦게 오는 이동을 놓치지 않게.
    await enterGrid(page);
    expect(page.url()).toBe(url);
  });

  test('셀에서 열 이름으로 올라간 뒤의 Enter 는 정렬만 하고 행을 접지 않는다', async ({ authenticatedPage: page }) => {
    await openTimeline(page);
    await expandNoEpic(page);
    // 마우스로 고른 셀로 방향키로 돌아오면 SVAR 가 그 셀을 다시 기억한다 — 이 상태에서 열 이름으로 올라간다.
    await selectNoEpic(page);
    for (const key of ['ArrowUp', 'ArrowDown']) await page.keyboard.press(key);
    await expect(cell(page, NO_EPIC_ROW)).toBeFocused();
    // Shift+Tab·마우스처럼 방향키를 거치지 않고 열 이름으로 올라간다.
    await header(page).focus();
    await page.keyboard.press('Enter');
    await expect(header(page)).toHaveAttribute('aria-sort', 'ascending');
    // 뒤이은 이동이 그려진 뒤에 접힘을 본다.
    await page.keyboard.press('ArrowDown');
    await expect(page.locator(`${GRID} [role="gridcell"]:focus`)).toHaveCount(1);
    await expect(rowOf(page, NO_EPIC_ROW)).toHaveAttribute('aria-expanded', 'true');
  });

  for (const selector of ['.wx-table-box', '.wx-layout', '.wx-chart']) {
    test(`셀이 아닌 ${selector} 의 ↓·↑ 는 이슈를 열지 않는다`, async ({ authenticatedPage: page }) => {
      await openTimeline(page);
      await expandNoEpic(page);
      await selectNoEpic(page);
      const url = page.url();
      const target = page.locator(`.timeline-gantt-root ${selector}`).first();

      for (const key of ['ArrowDown', 'ArrowUp']) {
        // 차트처럼 스스로 포커스를 받지 않는 대상은 잠시 tabindex 를 줘서 올려 둔다.
        // 앞 이동이 끝난 뒤에 올린다 — 도중이면 표 뿌리의 포커스를 「잃은 것」으로 보고 셀로 되가져간다.
        await settle(page);
        await target.evaluate((el: HTMLElement) => {
          if (!el.hasAttribute('tabindex')) el.setAttribute('tabindex', '-1');
          el.focus();
        });
        await expect(target).toBeFocused();
        await page.keyboard.press(key);
        // 표 상자·표 뿌리는 첫 행으로 들어가고, 차트는 삼키기만 한다.
        if (selector === '.wx-chart') await expect(target).toBeFocused();
        else await expect(cell(page, EPIC_ROW)).toBeFocused();
      }
      await enterGrid(page);
      expect(page.url()).toBe(url);
    });
  }

  for (const key of ['Tab', 'Shift+Tab']) {
    // SVAR 는 마지막으로 고른 셀 하나만 tabindex=0 으로 둔다 — 그 셀이 지금 셀의 앞이든 뒤든 건너뛰어야 한다.
    test(`방향키로 옮긴 셀의 ${key} 는 표 본문 셀을 벗어난다`, async ({ authenticatedPage: page }) => {
      await openTimeline(page);
      await expandNoEpic(page);
      const cols = await columnIds(page);
      // 마우스로 고른 셀(Tab 의 다음 자리 후보)에서 위(Tab)·아래(Shift+Tab)로 옮긴 뒤 누른다.
      await selectNoEpic(page);
      await page.keyboard.press(key === 'Tab' ? 'ArrowUp' : 'ArrowDown');
      await page.keyboard.press('ArrowRight');
      const from = cell(page, key === 'Tab' ? EPIC_ROW : String(LOOSE_FIRST), cols[1]);
      await expect(from).toBeFocused();

      await page.keyboard.press(key);
      await expect.poll(() => focusPlace(page)).toEqual({ body: false, cell: false, header: key === 'Shift+Tab' });
    });
  }

  for (const theme of ['light', 'dark'] as Theme[]) {
    test(`키보드로 옮긴 셀에 2px 포커스 테두리가 보인다 (${theme})`, async ({ authenticatedPage: page }) => {
      await withTheme(page, theme);
      await openTimeline(page);
      await expectTheme(page, theme);
      await enterGrid(page);
      const focused = cell(page, EPIC_ROW);
      await expect(focused).toHaveCSS('outline-style', 'solid');
      await expect(focused).toHaveCSS('outline-width', '2px');
      await expect(focused).not.toHaveCSS('outline-color', 'rgba(0, 0, 0, 0)');
    });
  }
});
