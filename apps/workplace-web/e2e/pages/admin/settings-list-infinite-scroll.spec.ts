// 설정 화면 목록(구성원·감사 로그·AI 처리 이력)의 무한 스크롤 — 실제 스크롤·교차 판정이라 E2E(@layout).
// 세 화면 모두 목록 끝 200px 앞에서 다음 묶음을 미리 요청하는 것을 이 파일이 지킨다(WP-3322).
// 구성원은 페이지 번호 대신 무한 스크롤이라 끝까지 스크롤하면 다음 페이지(page=1)를 자동으로 이어 붙인다(WP-182).
// 구성원의 다음 페이지 실패 → 「다시 시도」·자동 로드 멈춤, 아이디·이메일 보조 줄은 src/pages/admin/userList.test.tsx 가 지킨다(WP-966).

import type { Page, Route } from '@playwright/test';

import { createAuditLog } from '../../factories/admin.factory';
import { createAiRunItem, createAiRunPage } from '../../factories/aiStatus.factory';
import { createMember, createUserListItem } from '../../factories/auth.factory';
import { createPageResponse, mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { gate, nextFrame } from '../../fixtures/wait';

const PAGE_SIZE = 50;

/**
 * page 쿼리 파라미터별로 다른 응답을 돌려주는 offset 페이징 스텁.
 * hold 를 주면 둘째 묶음(page=1) 응답을 그 약속이 풀릴 때까지 붙잡는다. 반환값의 nextRequests 는 둘째 묶음 요청 수다.
 */
async function stubPaged<T>(page: Page, path: string, pages: T[][], hold?: Promise<void>) {
  const totalElements = pages.reduce((n, p) => n + p.length, 0);
  let nextRequests = 0;
  await page.route(
    (url) => url.pathname === path,
    async (route: Route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      const n = Number(new URL(route.request().url()).searchParams.get('page') ?? 0);
      if (n === 1) {
        // 붙잡기 전에 센다 — 응답을 기다리는 동안에도 요청이 나간 것이 보여야 한다.
        nextRequests += 1;
        await hold;
      }
      const body = createPageResponse(pages[n] ?? [], {
        page: n,
        size: PAGE_SIZE,
        totalElements,
        totalPages: pages.length,
      });
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    },
  );
  return { nextRequests: () => nextRequests };
}

/**
 * 목록 끝 200px 앞에서 다음 묶음을 미리 요청하는지 본다(WP-3322).
 * gap = 푸터(sentinel) 위쪽 − 푸터를 담은 스크롤 칸(page-body) 아래쪽. 양수면 푸터가 아직 화면 밖이다.
 * gap 250px 에서는 요청이 없고, 100px 에서는 끝이 보이기 전에 요청이 나가야 한다.
 */
async function expectPrefetchBeforeEnd(page: Page, footerTestId: string, nextRequests: () => number) {
  const footer = page.getByTestId(footerTestId);
  const gap = () =>
    footer.evaluate((el) => el.getBoundingClientRect().top - el.closest('[data-testid="page-body"]')!.getBoundingClientRect().bottom);
  // 스크롤 뒤 높이가 바뀔 수 있어, 옮기고 다시 재기를 gap 이 목표 ±2px 가 될 때까지 되풀이한다.
  const placeFooter = (target: number) =>
    expect
      .poll(async () => {
        const delta = (await gap()) - target;
        await footer.evaluate((el, by) => el.closest('[data-testid="page-body"]')!.scrollBy(0, by), delta);
        return Math.abs((await gap()) - target);
      })
      .toBeLessThanOrEqual(2);

  await placeFooter(250);
  await nextFrame(page); // 스크롤 뒤 IntersectionObserver 교차 판정이 돌 틈
  // 요청이 시작됐다면 붙잡힌 응답 때문에 푸터에 「불러오는 중…」이 남는다 — 요청 수가 아직 안 세어진 순간의 거짓 통과를 막는다.
  await expect(footer).toHaveText('');
  expect(nextRequests()).toBe(0);

  await placeFooter(100);
  await expect.poll(nextRequests).toBe(1);
  expect(await gap()).toBeGreaterThan(0); // 끝이 아직 보이지 않는데 요청이 나갔다
}

function members(from: number, count: number) {
  return Array.from({ length: count }, (_, i) =>
    createUserListItem({
      id: from + i,
      name: `구성원 ${from + i}`,
      username: `user${from + i}@example.com`,
      email: `user${from + i}@example.com`,
    }),
  );
}

/** 감사 로그 행 — 액션 글자는 모든 행이 같아 설명으로 구별한다. id 는 묶음 사이에 겹치면 중복 제거로 빠진다. */
function auditLogs(from: number, count: number) {
  return Array.from({ length: count }, (_, i) => createAuditLog({ id: from + i, description: `감사 기록 ${from + i}` }));
}

/** AI 처리 이력 행 — id(행 key)와 화면에 보이는 대상(메일은 「주인 님의 메일」로만 표시)을 행마다 다르게 둔다. */
function aiRuns(from: number, count: number) {
  return Array.from({ length: count }, (_, i) =>
    createAiRunItem({
      id: `R-${from + i}`,
      target: { type: 'MAIL_MESSAGE', id: String(from + i), label: null, ownerName: `주인${from + i}` },
    }),
  );
}

test.describe('설정 › 구성원 무한 스크롤 (WP-182)', () => {
  test('끝까지 스크롤하면 다음 페이지를 이어 붙이고 페이지 번호 버튼은 없다', { tag: '@layout' }, async ({ adminPage: page }) => {
    await page.route('**/api/v1/roles', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }));
    await stubPaged(page, '/api/v1/users', [members(1, PAGE_SIZE), members(1001, 3)]);
    await page.goto('/settings/users');

    await expect(page.getByRole('link', { name: '구성원 1', exact: true })).toBeVisible();
    await expect(page.getByTestId('user-list-total')).toHaveText('총 53명');
    // 페이지 번호 버튼(1·2…) 대신 무한 스크롤
    await expect(page.getByRole('button', { name: '2', exact: true })).toHaveCount(0);

    await page.getByRole('link', { name: `구성원 ${PAGE_SIZE}`, exact: true }).scrollIntoViewIfNeeded();
    await expect(page.getByRole('link', { name: '구성원 1003', exact: true })).toBeVisible();
    await expect(page.getByTestId('user-list-load-more')).toHaveCount(0);

    // WP-1862 리뷰 후속: 푸터에 늘 붙은 숨은 안내(role=status, 1px)가 칸 안 정적 위치에 놓인 채 담는 블록(앱 셸 main)의
    // 스크롤 범위를 목록 끝까지 늘리지 않는다 — 목록은 안쪽 칸만 스크롤하고 main·문서는 화면 높이를 넘지 않는다.
    const overflow = await page.evaluate(() =>
      [document.scrollingElement!, document.querySelector('main')!].map((el) => el.scrollHeight - el.clientHeight),
    );
    expect(overflow).toEqual([0, 0]);
  });

  test('구성원 목록은 끝 200px 앞에서 다음 묶음을 요청한다 (WP-3322)', { tag: '@layout' }, async ({ adminPage: page }) => {
    await page.route('**/api/v1/roles', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }));
    const second = gate(); // 둘째 묶음 응답을 붙잡는다
    const { nextRequests } = await stubPaged(page, '/api/v1/users', [members(1, PAGE_SIZE), members(1001, 3)], second.p);
    await page.goto('/settings/users');
    await expect(page.getByRole('link', { name: '구성원 1', exact: true })).toBeVisible();

    await expectPrefetchBeforeEnd(page, 'user-list-load-more', nextRequests);

    second.release();
    await expect(page.getByRole('link', { name: '구성원 1003', exact: true })).toBeAttached();
  });
});

test.describe('설정 › 감사 로그·AI 처리 이력 선행 로드 (WP-3322)', () => {
  test('감사 로그는 끝 200px 앞에서 다음 묶음을 요청한다 (WP-3322)', { tag: '@layout' }, async ({ adminPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/members', createPageResponse([createMember()]));
    const second = gate(); // 둘째 묶음 응답을 붙잡는다
    const { nextRequests } = await stubPaged(page, '/api/v1/admin/audit-logs', [auditLogs(1, PAGE_SIZE), auditLogs(1001, 3)], second.p);
    await page.goto('/settings/audit-logs');
    await expect(page.getByText('감사 기록 1', { exact: true })).toBeVisible();

    await expectPrefetchBeforeEnd(page, 'audit-log-load-more', nextRequests);

    second.release();
    await expect(page.getByText('감사 기록 1003', { exact: true })).toBeAttached();
  });

  test('AI 처리 이력은 끝 200px 앞에서 다음 묶음을 요청한다 (WP-3322)', { tag: '@layout' }, async ({ adminPage: page }) => {
    const second = gate(); // 둘째 묶음 응답을 붙잡는다
    let nextRequests = 0;
    // 커서 페이징이라 stubPaged(offset) 대신 직접 스텁한다 — cursor 가 없으면 첫 묶음, c2 면 둘째 묶음.
    await page.route(
      (url) => url.pathname === '/api/v1/admin/ai-status/runs',
      async (route: Route) => {
        const isSecond = new URL(route.request().url()).searchParams.get('cursor') === 'c2';
        if (isSecond) {
          nextRequests += 1;
          await second.p;
        }
        const body = isSecond ? createAiRunPage(aiRuns(1001, 3)) : createAiRunPage(aiRuns(1, PAGE_SIZE), 'c2');
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
      },
    );
    await page.goto('/settings/ai-status/history');
    await expect(page.getByText('주인1 님의 메일', { exact: true })).toBeVisible();

    await expectPrefetchBeforeEnd(page, 'ai-run-load-more', () => nextRequests);

    second.release();
    await expect(page.getByText('주인1003 님의 메일', { exact: true })).toBeAttached();
  });
});

// 감사 로그 무한 스크롤의 경계 중복 제거(flattenUniquePages)·다음 페이지 판정은 offsetPaging.test 가 지킨다(WP-412).
