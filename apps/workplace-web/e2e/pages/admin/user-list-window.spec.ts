// WP-3292: 설정 › 구성원 목록 창 렌더링의 기하 — 빈틈·보던 행의 자리·열 폭은 실제 레이아웃이 있어야 판정된다(@layout).
// 첫 커밋 일부 렌더·초점 행 고정·타이핑 재렌더 등은 src/pages/admin/userList.test.tsx 가 지킨다.

import type { Page, Route } from '@playwright/test';

import { createUserListItem } from '../../factories/auth.factory';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { gate } from '../../fixtures/wait';

const PAGE_SIZE = 50;
const TOTAL = 300;

/** 7의 배수는 역할 2개, 35의 배수는 긴 이름 역할 3개(배지 2개 + +1) — 행 높이와 역할 열 폭이 섞인다. */
function rolesOf(n: number) {
  if (n % 35 === 0) {
    return [
      { id: 11, name: 'WORKSPACE_SECURITY_AUDIT_MANAGER' },
      { id: 12, name: 'PROJECT_PORTFOLIO_ADMINISTRATOR' },
      { id: 2, name: 'USER' },
    ];
  }
  if (n % 7 === 0) return [{ id: 1, name: 'ADMIN' }, { id: 2, name: 'USER' }];
  return [{ id: 2, name: 'USER' }];
}

const MEMBERS = Array.from({ length: TOTAL }, (_, i) =>
  createUserListItem({
    id: i + 1,
    name: `구성원 ${i + 1}`,
    username: `user${i + 1}@example.com`,
    email: `user${i + 1}@example.com`,
    roles: rolesOf(i + 1),
  }),
);

/** 5명마다 긴 역할 3개 — 어림 높이와의 오차가 창 여유(400px)를 넘게 쌓인다. */
const TALL_MEMBERS = MEMBERS.map((m, i) => ((i + 1) % 5 === 0 ? { ...m, roles: rolesOf(35) } : m));

/** 300명을 50명씩 주는 목록을 걸고 화면에 들어간다. hold 를 주면 그 쪽 응답은 until 까지 붙든다. */
async function openList(page: Page, { members = MEMBERS, hold }: { members?: typeof MEMBERS; hold?: { page: number; until: Promise<void> } } = {}) {
  await mockApi(page, 'GET', '/api/v1/roles', []);
  await page.route(
    (url) => url.pathname === '/api/v1/users',
    async (route: Route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      const n = Number(new URL(route.request().url()).searchParams.get('page') ?? 0);
      if (hold && n === hold.page) await hold.until;
      const body = createPageResponse(members.slice(n * PAGE_SIZE, (n + 1) * PAGE_SIZE), {
        page: n,
        size: PAGE_SIZE,
        totalElements: TOTAL,
        totalPages: TOTAL / PAGE_SIZE,
      });
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    },
  );
  await page.goto('/settings/users');
  await expect(memberLink(page, 1)).toBeVisible();
}

const memberLink = (page: Page, n: number) => page.getByRole('link', { name: `구성원 ${n}`, exact: true });
const body = (page: Page) => page.getByTestId('page-body');

/** n 번째 구성원 이름의 화면 위 자리(px). */
const linkTop = (page: Page, n: number) => memberLink(page, n).evaluate((a) => a.getBoundingClientRect().top);

/** 역할 열의 폭(px). */
const roleColumnWidth = (page: Page) =>
  page.getByRole('columnheader', { name: '역할' }).evaluate((el) => el.getBoundingClientRect().width);

/** 바닥으로 거듭 내려 last 번째 구성원까지 받는다(기본은 300명 전부) — 그 행이 보이면 끝. */
async function scrollToEnd(page: Page, last = TOTAL) {
  await expect(async () => {
    await body(page).evaluate((el) => el.scrollTo(0, el.scrollHeight));
    await expect(memberLink(page, last)).toBeInViewport({ timeout: 500 });
  }).toPass();
}

/** 스크롤·높이 재기·앵커 보정이 끝날 때까지 — 스크롤 위치와 내용 높이가 몇 프레임 동안 그대로면 끝. */
async function settle(page: Page) {
  await body(page).evaluate(
    (el) =>
      new Promise<void>((resolve) => {
        let last = '';
        let same = 0;
        const tick = () => {
          const now = `${el.scrollTop}/${el.scrollHeight}`;
          same = now === last ? same + 1 : 0;
          last = now;
          if (same >= 5) resolve();
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
  );
}

/** 스크롤 영역 안 표 본문 구간에서 그려진 행이 덮지 못한 가장 큰 틈(px)과 그 구간 길이. */
function coverage(page: Page) {
  return body(page).evaluate((el) => {
    const view = el.getBoundingClientRect();
    const tbody = el.querySelector('tbody')!.getBoundingClientRect();
    const top = Math.max(view.top, tbody.top);
    const bottom = Math.min(view.bottom, tbody.bottom);
    let covered = top;
    let gap = 0;
    for (const row of el.querySelectorAll('tbody tr[data-index]')) {
      const rect = row.getBoundingClientRect();
      if (rect.bottom <= top || rect.top >= bottom) continue;
      gap = Math.max(gap, rect.top - covered);
      covered = rect.bottom;
    }
    return { gap: Math.max(gap, bottom - covered), length: bottom - top };
  });
}

/** n 번째 구성원 행을 화면 가운데에 둔다 — 아직 안 그려졌으면 그려진 첫 행에서 어림해 다가간다. */
async function scrollToRow(page: Page, n: number) {
  await expect(async () => {
    await body(page).evaluate((el, index) => {
      const target = el.querySelector(`tbody tr[data-index="${index}"]`);
      if (target) return target.scrollIntoView({ block: 'center' });
      const first = el.querySelector('tbody tr[data-index]')!;
      el.scrollBy(0, (index - Number(first.getAttribute('data-index'))) * first.getBoundingClientRect().height);
    }, n - 1);
    await settle(page);
    await expect(memberLink(page, n)).toBeInViewport({ ratio: 1, timeout: 500 });
    const offset = await memberLink(page, n).evaluate((a) => {
      const rect = a.getBoundingClientRect();
      return Math.abs(rect.top - window.innerHeight / 2);
    });
    expect(offset).toBeLessThan(150);
  }).toPass();
}

test.describe('설정 › 구성원 창 렌더링 (WP-3292)', { tag: '@layout' }, () => {
  test('끝까지 내려 300명을 모두 받아도 행은 60개 미만이고 마지막 구성원이 보인다', async ({ adminPage: page }) => {
    await openList(page);
    await scrollToEnd(page);
    await expect(memberLink(page, TOTAL)).toBeInViewport();
    expect(await page.locator('tbody tr[data-index]').count()).toBeLessThan(60);
  });

  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 390, height: 844 },
  ]) {
    test(`중간으로 옮기면 화면 안에 빈 곳이 없다 — 폭 ${viewport.width}`, async ({ adminPage: page }) => {
      await page.setViewportSize(viewport);
      await openList(page);
      await scrollToEnd(page);
      for (const ratio of [0.5, 0.25, 0.75]) {
        await body(page).evaluate((el, r) => el.scrollTo(0, (el.scrollHeight - el.clientHeight) * r), ratio);
        await settle(page);
        const { gap, length } = await coverage(page);
        expect(length).toBeGreaterThan(viewport.height / 2);
        expect(gap).toBeLessThanOrEqual(1);
      }
    });
  }

  test('높이가 다른 행을 지나 조금씩 위로 올려도 보던 행이 튀지 않는다', async ({ adminPage: page }) => {
    await openList(page);
    await scrollToEnd(page);
    await settle(page);
    for (let step = 0; step < 20; step++) {
      // 스크롤 영역 맨 위에 온전히 보이는 첫 행을 잡는다.
      const before = await body(page).evaluate((el) => {
        const top = el.getBoundingClientRect().top;
        const row = [...el.querySelectorAll('tbody tr[data-index]')].find((r) => r.getBoundingClientRect().top >= top)!;
        return { index: row.getAttribute('data-index')!, y: row.getBoundingClientRect().top };
      });
      await body(page).evaluate((el) => el.scrollBy(0, -200));
      await settle(page);
      const after = await page
        .locator(`tbody tr[data-index="${before.index}"]`)
        .evaluate((r) => r.getBoundingClientRect().top);
      expect(Math.abs(after - before.y - 200), `${step + 1}번째, 행 ${before.index}`).toBeLessThanOrEqual(2);
    }
  });

  test('100명까지 받고 다음 쪽이 붙어 창이 켜져도 보던 행이 그 자리에 있다', async ({ adminPage: page }) => {
    // 101~150명 쪽 응답을 붙들어 두고, 창이 꺼진 상태에서 바닥까지 실제로 내린다.
    const held = gate();
    await openList(page, { members: TALL_MEMBERS, hold: { page: 2, until: held.p } });
    await scrollToEnd(page, 100);
    await settle(page);
    await expect(memberLink(page, 95)).toBeInViewport();
    const before = await linkTop(page, 95);

    held.release();
    await expect(page.getByRole('table', { name: '사용자 목록' })).toHaveAttribute('aria-rowcount', String(TOTAL + 1));
    await settle(page);
    await expect(memberLink(page, 95)).toBeInViewport();
    expect(Math.abs((await linkTop(page, 95)) - before)).toBeLessThanOrEqual(2);
  });

  test('목록 가운데서 표 위 검색 줄이 두 줄로 늘어도 보던 행이 그 자리에 있다', async ({ adminPage: page }) => {
    await openList(page);
    await scrollToEnd(page);
    await scrollToRow(page, 150);
    const before = await linkTop(page, 150);
    // 옆 패널을 열어 폭이 좁아지면 검색 줄이 접혀 높아진다 — 표 폭은 그대로 두고 높이만 바꿔 그 부분만 본다.
    await page.getByPlaceholder('이름 또는 아이디로 검색...').evaluate((input) => {
      let row: Element = input;
      while (!row.nextElementSibling?.querySelector('table')) row = row.parentElement!;
      (row as HTMLElement).style.height = `${row.getBoundingClientRect().height + 40}px`;
    });
    await settle(page);
    expect(Math.abs((await linkTop(page, 150)) - before)).toBeLessThanOrEqual(2);
  });

  test('넓은 배지 행이 화면 밖인 채 100명을 넘어 창이 켜져도 역할 열 폭이 줄지 않는다', async ({ adminPage: page }) => {
    // 긴 역할은 3번 한 명뿐 — 100명까지는 전부 그려 화면 밖이어도 열을 넓히지만, 창이 켜지면 그 행이 빠진다.
    const members = MEMBERS.map((m, i) => ({ ...m, roles: rolesOf(i + 1 === 3 ? 35 : 1) }));
    const held = gate();
    await openList(page, { members, hold: { page: 2, until: held.p } });
    await scrollToEnd(page, 100);
    await settle(page);
    const wideName = page.getByText('WORKSPACE_SECURITY_AUDIT_MANAGER');
    await expect(wideName.first()).toBeAttached();
    await expect(memberLink(page, 3)).not.toBeInViewport();
    const wide = await roleColumnWidth(page);
    // 긴 배지가 정말 열을 넓혔을 때만 아래 비교에 뜻이 있다(배지 없는 열은 66px 안팎).
    expect(wide).toBeGreaterThan(200);

    held.release();
    await expect(page.getByRole('table', { name: '사용자 목록' })).toHaveAttribute('aria-rowcount', String(TOTAL + 1));
    await expect(wideName).toHaveCount(0);
    expect(await roleColumnWidth(page)).toBeGreaterThanOrEqual(wide - 0.5);
  });

  test('넓은 배지 행이 창 밖으로 나가도 역할 열 폭이 줄지 않는다', async ({ adminPage: page }) => {
    // 높이 700 이면 52번을 가운데 뒀을 때 그려지는 행이 36~69번 안이라 긴 역할 행(35·70번)이 빠진다.
    await page.setViewportSize({ width: 1440, height: 700 });
    await openList(page);
    await scrollToEnd(page);
    const wideName = page.getByText('WORKSPACE_SECURITY_AUDIT_MANAGER');

    await scrollToRow(page, 35);
    await expect(wideName.first()).toBeAttached();
    const wide = await roleColumnWidth(page);

    await scrollToRow(page, 52);
    await expect(wideName).toHaveCount(0);
    expect(await roleColumnWidth(page)).toBeGreaterThanOrEqual(wide - 0.5);
  });
});
