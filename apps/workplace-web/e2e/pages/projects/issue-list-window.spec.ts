// 이슈 목록 창 렌더링 E2E(WP-2241) — 항목이 100건을 넘으면 보이는 행만 DOM 에 그린다.
// 몇 행이 그려지는지·스크롤 길이·키보드 초점은 실제 레이아웃이 있어야만 잰다(jsdom 은 높이가 0).
// 범위 계산 순수 함수(lib/rowWindow)와 창 연결 로직은 IssueListView.window.test.tsx·rowWindow 단위 테스트가 지키고,
// 여기서는 브라우저에서만 판정되는 것만 둔다: DOM 행 수 감소, 끝까지 스크롤, Tab 초점 유지, 전체선택, 행 클릭 이동.
import type { Page } from '@playwright/test';
import { expect, test } from '../../fixtures/auth.fixture';
import { trackRequests } from '../../fixtures/requests';
import { createIssue, createIssueSearchResponse } from '../../factories/issue.factory';
import { createProject } from '../../factories/project.factory';
import { gate, nextFrame } from '../../fixtures/wait';
import type { IssuePriority } from '../../../src/types/issue';

const KEY = 'WP';
/** 목록 건수 — 창 렌더링 임계(100)를 충분히 넘는 값. */
const TOTAL = 300;

/** 300건을 커서 없이 한 번에 내려주는 목 — 한 번에 모두 로드되므로 스크롤 중 추가 로드가 끼지 않는다. */
async function mockIssues(page: Page) {
  const issues = Array.from({ length: TOTAL }, (_, i) =>
    createIssue({ id: i + 1, number: i + 1, title: `창 렌더링 이슈 ${i + 1}` }),
  );
  await page.route(`**/api/v1/projects/${KEY}`, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(createProject()) }),
  );
  await page.route(
    (url) => url.pathname === `/api/v1/projects/${KEY}/issues`,
    (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(createIssueSearchResponse(issues, null)),
      });
    },
  );
}

/** 행 tr 의 data-testid(`issue-row-<번호>`)에서 이슈 번호를 읽는다. */
const rowNumberOf = (testid: string) => Number(testid.slice('issue-row-'.length));

/** 지금 DOM 에 그려진 행(issue-row-<번호> tr)의 수. 스페이서 tr 은 testid 가 없어 세지 않는다. */
function renderedRowCount(page: Page) {
  return page.locator('tr[data-testid^="issue-row-"]').count();
}

test.describe('이슈 목록 창 렌더링 (WP-2241)', () => {
  test('300건이어도 DOM 에는 보이는 행만 그려진다(100개 미만) — 아래쪽 행은 아직 없다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await mockIssues(page);
    await page.goto(`/projects/${KEY}`);
    await expect(page.getByTestId('issue-row-1')).toBeVisible();

    // 창 안의 행만 있다 — 전부 그렸다면 300, 창이면 화면 높이+여유만큼이라 100 미만.
    await expect.poll(() => renderedRowCount(page)).toBeLessThan(100);
    expect(await renderedRowCount(page)).toBeGreaterThan(0);
    // 맨 아래 행은 스페이서가 대신하므로 DOM 에 없다.
    await expect(page.getByTestId(`issue-row-${TOTAL}`)).toHaveCount(0);
    // 생략한 구간은 aria-hidden 스페이서 행으로 남는다(스크린리더는 건너뜀).
    await expect(page.locator('tr[aria-hidden="true"]').first()).toBeAttached();
  });

  test('끝까지 스크롤하면 마지막 행이 나오고 스크롤 길이는 300행 높이와 거의 같다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await mockIssues(page);
    await page.goto(`/projects/${KEY}`);
    const scroll = page.getByTestId('issue-list-scroll');
    await expect(page.getByTestId('issue-row-1')).toBeVisible();
    await expect.poll(() => renderedRowCount(page)).toBeLessThan(100);

    // 끝까지 내린다 — 스크롤 높이가 추정치에서 실제 높이로 바뀔 수 있어 마지막 행이 보일 때까지 반복해 내린다.
    await expect
      .poll(async () => {
        await scroll.evaluate((el) => {
          el.scrollTop = el.scrollHeight;
        });
        return page.getByTestId(`issue-row-${TOTAL}`).isVisible();
      })
      .toBe(true);
    // 끝에서도 그려진 행은 100 미만이다 — 위쪽은 다시 스페이서로 바뀐다.
    expect(await renderedRowCount(page)).toBeLessThan(100);
    await expect(page.getByTestId('issue-row-1')).toHaveCount(0);

    // 전체 높이 ≈ 머리 높이 + 300 × 행 높이(±5%) — 스페이서가 생략한 만큼의 높이를 정확히 대신하는지.
    const { scrollHeight, theadH, lastOffsetTop } = await scroll.evaluate((el, n) => ({
      scrollHeight: el.scrollHeight,
      theadH: el.querySelector('thead')!.getBoundingClientRect().height,
      // tr 의 offsetParent 는 table — 표 맨 위(thead 시작)에서 마지막 행 윗면까지의 거리.
      lastOffsetTop: (el.querySelector(`tr[data-testid="issue-row-${n}"]`) as HTMLElement).offsetTop,
    }), TOTAL);
    // 행 높이는 연속한 행들의 윗면 간격(두 번째 행~마지막 행)으로 잰다 — 첫 행은 border-collapse 로 0.5px 낮아 쓰지 않는다.
    const rowH = await scroll.evaluate((el) => {
      const rows = [...el.querySelectorAll('tr[data-testid^="issue-row-"]')];
      return (rows[rows.length - 1].getBoundingClientRect().top - rows[1].getBoundingClientRect().top) / (rows.length - 2);
    });
    const expected = theadH + TOTAL * rowH;
    expect(Math.abs(scrollHeight - expected) / expected).toBeLessThan(0.05);
    // 더 조인 검사 — 마지막(300번째) 행 윗면 = thead + 299 × 행 높이(2px 안). 위쪽 spacer 가 299행 높이를 어긋남 없이 대신한다.
    expect(Math.abs(lastOffsetTop - (theadH + (TOTAL - 1) * rowH))).toBeLessThanOrEqual(2);
    // 마지막 행이 스크롤 칸 안쪽 끝에 닿아 있다(아래에 빈 스페이서가 더 남지 않는다).
    const scrollBox = (await scroll.boundingBox())!;
    const lastBox = (await page.getByTestId(`issue-row-${TOTAL}`).boundingBox())!;
    expect(lastBox.y + lastBox.height).toBeLessThanOrEqual(scrollBox.y + scrollBox.height + 1);
  });

  test('Tab 으로 행 링크를 40번 옮겨도 초점이 이어지고 활성 요소는 늘 행 안이다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await mockIssues(page);
    await page.goto(`/projects/${KEY}`);
    await expect(page.getByTestId('issue-row-1')).toBeVisible();
    await expect.poll(() => renderedRowCount(page)).toBeLessThan(100);

    // 첫 행의 제목 링크에서 시작한다.
    await page.getByTestId('issue-row-1').getByRole('link', { name: /창 렌더링 이슈 1$/ }).focus();

    /** 지금 초점이 있는 요소가 속한 행 번호 — 행 밖이거나 body 면 null. */
    const focusedRowNumber = () =>
      page.evaluate(() => {
        const tr = document.activeElement?.closest('tr[data-testid^="issue-row-"]');
        return tr ? Number(tr.getAttribute('data-testid')!.slice('issue-row-'.length)) : null;
      });

    let last = 1;
    for (let i = 0; i < 40; i++) {
      await page.keyboard.press('Tab');
      // 초점이 body 로 떨어지지 않고 행 안 요소에 있다 — 창 밖으로 나간 행이 DOM 에서 사라지면 여기서 null 이 된다.
      await expect.poll(focusedRowNumber, { message: `Tab ${i + 1}번째 후 초점이 행 안에 있어야 한다` }).not.toBeNull();
      const n = (await focusedRowNumber())!;
      // 초점은 뒤로 가지 않는다(한 행의 여러 탭 정지점은 같은 번호).
      expect(n).toBeGreaterThanOrEqual(last);
      last = n;
    }
    // 40번 Tab 으로 여러 행을 지났고 활성 요소는 행 안 링크 또는 입력이다.
    expect(last).toBeGreaterThan(10);
    await expect(page.locator(`tr[data-testid="issue-row-${last}"] :focus`)).toHaveCount(1);
    // 그동안에도 DOM 행은 창 크기를 지킨다.
    expect(await renderedRowCount(page)).toBeLessThan(100);
  });

  test('전체선택하면 「선택 300개」(창 밖 행 포함), 해제하면 일괄 바가 사라진다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await mockIssues(page);
    await page.goto(`/projects/${KEY}`);
    await expect(page.getByTestId('issue-row-1')).toBeVisible();
    await expect.poll(() => renderedRowCount(page)).toBeLessThan(100);

    await page.getByTestId('issue-select-all').click();
    const bar = page.getByTestId('issue-bulk-toolbar');
    // DOM 에 없는 행까지 포함한 전체 건수가 선택된다.
    await expect(bar).toContainText(`선택 ${TOTAL}개`);
    await expect(page.getByTestId('issue-row-1').getByRole('checkbox')).toBeChecked();

    await page.getByTestId('issue-select-all').click();
    await expect(bar).toHaveCount(0);
    await expect(page.getByTestId('issue-row-1').getByRole('checkbox')).not.toBeChecked();
  });

  test('행을 클릭하면 상세로 이동한다 — 스크롤로 새로 그려진 행도 마찬가지', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await mockIssues(page);
    await page.goto(`/projects/${KEY}`);
    const scroll = page.getByTestId('issue-list-scroll');
    await expect(page.getByTestId('issue-row-1')).toBeVisible();
    await expect.poll(() => renderedRowCount(page)).toBeLessThan(100);

    // 처음에는 DOM 에 없던 중간 행으로 스크롤해 새로 그려진 행을 누른다.
    await scroll.evaluate((el) => {
      el.scrollTop = el.scrollHeight / 2;
    });
    const rows = page.locator('tr[data-testid^="issue-row-"]');
    await expect.poll(async () => rowNumberOf((await rows.first().getAttribute('data-testid'))!)).toBeGreaterThan(50);
    const target = rows.nth(Math.floor((await rows.count()) / 2));
    const number = rowNumberOf((await target.getAttribute('data-testid'))!);
    await target.getByTestId(`issue-row-${number}-due`).click();
    await expect(page).toHaveURL(new RegExp(`/projects/${KEY}/issues/${number}$`));
  });

  test('묶음 보기에서 다음 쪽이 이미 본 그룹에 붙어도 화면 맨 위 행이 같은 자리에 있다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    // 1쪽·2쪽 150건씩, 우선순위 5종에 번갈아 흩어 2쪽 이슈가 1쪽에서 이미 지나온(화면 위쪽) 그룹에도 들어가게 한다.
    const PRIORITIES: IssuePriority[] = ['HIGHEST', 'HIGH', 'MID', 'LOW', 'LOWEST'];
    const make = (from: number) =>
      Array.from({ length: 150 }, (_, i) =>
        createIssue({ id: from + i, number: from + i, title: `묶음 이슈 ${from + i}`, priority: PRIORITIES[(from + i) % PRIORITIES.length] }),
      );
    const page1 = make(1);
    const page2 = make(151);
    const issuesPath = `/api/v1/projects/${KEY}/issues`;
    // 2쪽 응답은 테스트가 풀어 줄 때까지 붙잡아 둔다 — 붙기 전·후의 화면 위치를 따로 잰다.
    const g = gate();
    const cursorRequests = trackRequests(page, 'GET', (url) => url.pathname === issuesPath && url.searchParams.has('cursor'));
    await page.route(`**/api/v1/projects/${KEY}`, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(createProject()) }),
    );
    await page.route(
      (url) => url.pathname === issuesPath,
      async (route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        const hasCursor = new URL(route.request().url()).searchParams.has('cursor');
        if (hasCursor) await g.p;
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(hasCursor ? createIssueSearchResponse(page2, null) : createIssueSearchResponse(page1, 'c2')),
        });
      },
    );

    await page.goto(`/projects/${KEY}?group=priority`);
    const scroll = page.getByTestId('issue-list-scroll');
    await expect(page.getByTestId('issue-row-5')).toBeVisible();
    await expect.poll(() => renderedRowCount(page)).toBeLessThan(100);

    // 화면 맨 위(thead 바로 아래)에 처음 완전히 보이는 행의 번호와 화면상 y.
    const firstVisibleRow = () =>
      scroll.evaluate((el) => {
        const top = el.getBoundingClientRect().top + el.querySelector('thead')!.getBoundingClientRect().height;
        for (const tr of el.querySelectorAll('tr[data-testid^="issue-row-"]')) {
          const r = tr.getBoundingClientRect();
          if (r.top >= top - 1) return { number: Number(tr.getAttribute('data-testid')!.slice('issue-row-'.length)), y: r.top };
        }
        return null;
      });

    // 1쪽 끝까지 내려 sentinel 이 2쪽을 요청하게 한다(응답은 붙잡혀 있다).
    await expect
      .poll(async () => {
        await scroll.evaluate((el) => {
          el.scrollTop = el.scrollHeight;
        });
        return cursorRequests.count();
      })
      .toBeGreaterThan(0);
    // 끝에서 위치가 자리 잡을 때까지(창 범위 갱신·측정 반영) 두 프레임 쉰 뒤 잰다.
    await nextFrame(page);
    const before = await firstVisibleRow();
    expect(before).not.toBeNull();
    const heightBefore = await scroll.evaluate((el) => el.scrollHeight);

    g.release();
    // 2쪽이 붙으면 sentinel(목록 끝 더 불러오기)이 사라진다 — 같은 렌더에서 행도 늘어난다.
    await expect(page.getByTestId('issue-list-more')).toHaveCount(0);
    await nextFrame(page);
    // 위쪽 그룹에 끼어든 행만큼 전체 높이가 늘었는지 — 늘지 않았다면 이 검사는 아무것도 증명하지 못한다(대조).
    const heightAfter = await scroll.evaluate((el) => el.scrollHeight);
    expect(heightAfter).toBeGreaterThan(heightBefore + 1000);

    // 보던 행이 같은 번호로 같은 y(±2px)에 있다 — 보정이 없으면 위쪽 그룹에 끼어든 행 높이만큼 아래로 밀린다.
    const after = await firstVisibleRow();
    expect(after).not.toBeNull();
    expect(after!.number).toBe(before!.number);
    expect(Math.abs(after!.y - before!.y)).toBeLessThanOrEqual(2);
  });
});
