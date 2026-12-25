// 이슈 목록 창 렌더링 E2E(WP-2241) — 항목이 100건을 넘으면 보이는 행만 DOM 에 그린다.
// 몇 행이 그려지는지·스크롤 길이·키보드 초점은 실제 레이아웃이 있어야만 잰다(jsdom 은 높이가 0).
// 범위 계산 순수 함수(lib/rowWindow)와 창 연결 로직은 IssueListView.window.test.tsx·rowWindow 단위 테스트가 지키고,
// 여기서는 브라우저에서만 판정되는 것만 둔다: DOM 행 수 감소·끝까지 스크롤 길이, Tab 초점 유지, 묶음 보기·재조회 앵커 보정(WP-3301).
// 상세를 닫고 돌아왔을 때 열었던 행의 초점 복귀(WP-3253, 창 밖 행 포함)도 실제 Enter·Esc 와 화면 안 여부로 여기서 본다.
// 전체선택(창 밖 행 포함)·스크롤로 새로 그려진 행 클릭 이동은 IssueListView.window.test.tsx 가 지킨다(WP-2419).
import type { Locator, Page } from '@playwright/test';
import { expect, test } from '../../fixtures/auth.fixture';
import { mockApi } from '../../fixtures/api-mock';
import { pushHeldEvents, resourceChangedFrame } from '../../fixtures/gatedEvents';
import { trackRequests } from '../../fixtures/requests';
import { deleteViaRowMenu } from '../../fixtures/row-menu';
import { createIssue, createIssueDetail, createIssueSearchResponse } from '../../factories/issue.factory';
import { createMember, createProject } from '../../factories/project.factory';
import { statusFieldsOf } from '../../factories/projectStatus.factory';
import { gate, nextFrame } from '../../fixtures/wait';
import type { IssuePriority } from '../../../src/types/issue';
import type { UserSummary } from '../../../src/types/user';

const KEY = 'WP';
/** 목록 건수 — 창 렌더링 임계(100)를 충분히 넘는 값. */
const TOTAL = 300;

/** 창 렌더링 임계를 넘는 이슈 300건. */
const makeIssues = () => Array.from({ length: TOTAL }, (_, i) => createIssue({ id: i + 1, number: i + 1, title: `창 렌더링 이슈 ${i + 1}` }));

/**
 * 300건을 커서 없이 한 번에 내려주는 목 — 한 번에 모두 로드되므로 스크롤 중 추가 로드가 끼지 않는다.
 * 테스트 도중 목록이 바뀌어야 하면 getIssues 로 그때의 목록을 준다.
 * getIssues 없이 쓰면 돌려준 배열의 순서를 바꿔 다음 조회부터 그 순서로 내려가게 할 수 있다.
 */
async function mockIssues(page: Page, getIssues?: () => ReturnType<typeof makeIssues>, project?: Parameters<typeof createProject>[0]) {
  const fixed = makeIssues();
  await page.route(`**/api/v1/projects/${KEY}`, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(createProject(project)) }),
  );
  await page.route(
    (url) => url.pathname === `/api/v1/projects/${KEY}/issues`,
    (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(createIssueSearchResponse(getIssues?.() ?? fixed, null)),
      });
    },
  );
  return fixed;
}

/** 행 번호의 제목 링크. */
function titleLink(page: Page, n: number) {
  return page.locator(`tr[data-menu-origin="${KEY}-${n}"] a[data-row-title]`);
}

/** 열어 볼 이슈 한 건의 상세 목 — 상세가 그려져야 Esc 로 닫을 수 있다(WP-3253). mockIssues 의 번호·제목과 맞춘다. */
async function mockDetail(page: Page, n: number) {
  const base = `/api/v1/projects/${KEY}/issues/${n}`;
  const summary = createIssue({ id: n, number: n, title: `창 렌더링 이슈 ${n}` });
  await mockApi(page, 'GET', base, createIssueDetail({ summary }));
  for (const sub of ['watchers', 'labels', 'attachments']) await mockApi(page, 'GET', `${base}/${sub}`, []);
}

/**
 * 제목 링크에서 Enter 로 상세를 열고, 상세가 그려진 뒤 Esc 로 닫아 목록 주소로 돌아온다(WP-3253).
 * 같은 번호의 행이 여러 그룹에 보이면 `link` 로 열 행을 고르고(WP-3345), `onDetail` 은 상세에 머무는 동안 할 일이다.
 */
async function openByEnterAndCloseByEsc(
  page: Page,
  n: number,
  { link = titleLink(page, n), onDetail }: { link?: Locator; onDetail?: () => Promise<void> } = {},
) {
  await link.focus();
  // 목록 주소는 여는 시점의 것을 그대로 쓴다 — 닫기는 이 주소로 되감는 것이다.
  const listUrl = page.url();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(new RegExp(`/projects/${KEY}/issues/${n}$`));
  // 상세가 그려지기 전에 누른 Esc 는 닫기로 이어지지 않는다.
  await expect(page.getByTestId('issue-back')).toBeVisible();
  await onDetail?.();
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(listUrl);
}

/** 목록 끝까지 내린다 — 다음 쪽이 붙거나 추정 높이가 실제 높이로 바뀌면 끝이 멀어지므로 target 이 보일 때까지 되풀이한다. */
async function scrollToEndUntilVisible(page: Page, target: Locator) {
  await expect
    .poll(async () => {
      await page.getByTestId('issue-list-scroll').evaluate((el) => {
        el.scrollTop = el.scrollHeight;
      });
      return target.isVisible();
    })
    .toBe(true);
}

/** 지금 DOM 에 그려진 행(issue-row-<번호> tr)의 수. 스페이서 tr 은 testid 가 없어 세지 않는다. */
function renderedRowCount(page: Page) {
  return page.locator('tr[data-testid^="issue-row-"]').count();
}

test.describe('이슈 목록 창 렌더링 (WP-2241)', () => {
  test('300건이어도 DOM 에는 보이는 행만 그려지고(100개 미만), 끝까지 스크롤하면 마지막 행이 나오며 스크롤 길이는 300행 높이와 거의 같다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await mockIssues(page);
    await page.goto(`/projects/${KEY}`);
    await expect(page.getByTestId('issue-row-1')).toBeVisible();

    // 창 안의 행만 있다 — 전부 그렸다면 300, 창이면 화면 높이+여유만큼이라 100 미만.
    await expect.poll(() => renderedRowCount(page)).toBeLessThan(100);
    expect.soft(await renderedRowCount(page), '창 안에 행이 있다').toBeGreaterThan(0);
    // 맨 아래 행은 스페이서가 대신하므로 DOM 에 없다.
    await expect.soft(page.getByTestId(`issue-row-${TOTAL}`), '맨 아래 행은 아직 없다').toHaveCount(0);
    // 생략한 구간은 aria-hidden 스페이서 행으로 남는다(스크린리더는 건너뜀).
    await expect.soft(page.locator('tr[aria-hidden="true"]').first(), '스페이서 행').toBeAttached();

    // 같은 목록에서 이어 본다(반복 goto·300행 목 제거) — 끝까지 스크롤.
    const scroll = page.getByTestId('issue-list-scroll');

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
      // 한 번만 읽는다 — 초점이 아직 안 옮겨졌을 때(null)만 조건 대기로 다시 읽는다.
      let n = await focusedRowNumber();
      if (n === null) {
        await expect.poll(focusedRowNumber, { message: `Tab ${i + 1}번째 후 초점이 행 안에 있어야 한다` }).not.toBeNull();
        n = (await focusedRowNumber())!;
      }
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

  test('보던 행의 위아래 행이 맨 앞으로 옮겨 간 목록을 다시 받아도 보던 행이 같은 자리에 있다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    const issues = await mockIssues(page);
    await page.goto(`/projects/${KEY}`);
    await expect(page.getByTestId('issue-row-1')).toBeVisible();
    await expect.poll(() => renderedRowCount(page)).toBeLessThan(100);

    const scroll = page.getByTestId('issue-list-scroll');
    /** 보던 행 번호 — 목록 중간의 행. */
    const viewed = 150;
    /** 그 행의 화면 y — 그려져 있지 않으면 null. */
    const viewedY = () =>
      scroll.evaluate((el, n) => el.querySelector(`tr[data-testid="issue-row-${n}"]`)?.getBoundingClientRect().top ?? null, viewed);

    // 보던 행이 화면 맨 위(thead 바로 아래)에 윗부분이 10px 가려진 채 걸치게 내린다 — 훅이 기준으로 삼는 행이 바로 이 행이 된다.
    await expect
      .poll(() =>
        scroll.evaluate((el, n) => {
          const headBottom = el.querySelector('thead')!.getBoundingClientRect().bottom;
          const tr = el.querySelector(`tr[data-testid="issue-row-${n}"]`);
          // 아직 창 밖이면 균일한 행 높이로 어림해 그 근처로 먼저 내린다.
          if (!tr) {
            el.scrollTop = (n - 1) * el.querySelector('tr[data-testid^="issue-row-"]')!.getBoundingClientRect().height;
            return null;
          }
          const off = tr.getBoundingClientRect().top - (headBottom - 10);
          el.scrollTop += off;
          return Math.abs(off) <= 1;
        }, viewed),
      )
      .toBe(true);
    await nextFrame(page);
    const before = await viewedY();
    expect(before).not.toBeNull();

    // 바로 위·아래 행이 맨 앞으로 옮겨 간 순서로 바꾸고, 변경 알림(SSE)으로 목록을 다시 받게 한다.
    const moved = [issues[viewed - 2], issues[viewed]];
    issues.splice(viewed, 1);
    issues.splice(viewed - 2, 1);
    issues.unshift(...moved);
    await pushHeldEvents(page, resourceChangedFrame({ resource: 'issue', op: 'updated', projectKey: KEY }));
    // 새 순서가 그려지면 아래 행이 더는 보던 행 바로 뒤에 있지 않다.
    await expect(page.locator(`tr[data-testid="issue-row-${viewed}"] + tr[data-testid="issue-row-${viewed + 1}"]`)).toHaveCount(0);
    await nextFrame(page);

    const after = await viewedY();
    expect(after, '보던 행이 그대로 그려져 있다').not.toBeNull();
    expect(Math.abs(after! - before!)).toBeLessThanOrEqual(2);
  });

  // 상세로 가면 목록이 언마운트돼, 돌아온 목록이 열었던 행을 다시 찾지 않으면 초점이 body 로 떨어진다(WP-3253, WCAG 2.4.3).
  test('이슈를 Enter 로 열고 Esc 로 닫으면 그 행 링크에 초점이 있다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await mockIssues(page);
    await mockDetail(page, 3);
    await page.goto(`/projects/${KEY}`);
    // 첫 행이 아닌 행에서 연다 — 「첫 행에 초점」으로는 통과하지 못하게.
    await openByEnterAndCloseByEsc(page, 3);

    await expect(titleLink(page, 3)).toBeFocused();
  });

  // 맨 위부터 다시 그려지는 목록에서도, 돌아오면 열었던 아래쪽 행이 화면 안에서 초점을 받아야 한다(WP-3253).
  test('창 밖 아래쪽 행을 열고 닫아도 그 행이 다시 그려져 화면 안에서 초점을 받는다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await mockIssues(page);
    await mockDetail(page, TOTAL);
    await page.goto(`/projects/${KEY}`);
    await expect(page.getByTestId('issue-row-1')).toBeVisible();
    // 처음 화면에는 그려지지 않는 아래쪽 행이다(대조).
    await expect(page.getByTestId(`issue-row-${TOTAL}`)).toHaveCount(0);

    await scrollToEndUntilVisible(page, page.getByTestId(`issue-row-${TOTAL}`));
    await openByEnterAndCloseByEsc(page, TOTAL);

    // 돌아온 뒤에는 테스트가 스크롤하지 않는다 — 화면에 들어오는 것까지 앱의 몫이다.
    const link = titleLink(page, TOTAL);
    await expect(link).toBeFocused();
    await expect(link).toBeInViewport();
    // 초점 뒤 높이 측정·창 범위 보정이 끝난 다음에도 화면 안에 남는다.
    await nextFrame(page);
    await expect(link).toBeInViewport();
    // 전부 그려서 통과한 것이 아니다 — 창 렌더링은 그대로다.
    expect(await renderedRowCount(page)).toBeLessThan(100);
  });

  // 메뉴가 열린 사이 그 행이 창 밖으로 옮겨 가면, 닫을 때 행이 DOM 에 없어 초점이 body 로 떨어졌다(WP-3302). 실제 키보드 초점과 스크롤 위치로 본다.
  test('행 메뉴에서 담당자를 바꿔 그 행이 창 밖으로 옮겨 가도, 메뉴를 닫으면 그 행에 초점이 있고 목록은 보던 자리에 있다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    const TARGET = 150;
    const kim = createMember({ userId: 2, name: '김개발', username: 'kim', role: 'MEMBER' });
    let issues = makeIssues();
    await mockIssues(page, () => issues, { viewerIsMember: true });
    await mockApi(page, 'GET', `/api/v1/projects/${KEY}/members`, [createMember({ userId: 1, name: '테스트 사용자', username: 'testuser' }), kim]);
    // 담당자를 바꾸면 그 이슈가 목록 맨 앞으로 옮겨 간다(서버 정렬이 바뀐 상황).
    await page.route(
      (url) => url.pathname === `/api/v1/projects/${KEY}/issues/${TARGET}/assignees`,
      (route) => {
        const assignees = [{ id: kim.userId, username: kim.username, name: kim.name, kind: kim.kind }];
        const moved = { ...issues.find((i) => i.number === TARGET)!, assignees };
        issues = [moved, ...issues.filter((i) => i.number !== TARGET)];
        return route.fulfill({ json: assignees });
      },
    );

    await page.goto(`/projects/${KEY}`);
    await expect(page.getByTestId('issue-row-1')).toBeVisible();
    const scroll = page.getByTestId('issue-list-scroll');
    const row = page.getByTestId(`issue-row-${TARGET}`);
    // 목록 중간으로 내린다 — 높이를 실제로 재기 전후로 위치가 달라질 수 있어 대상 행이 보일 때까지 반복한다.
    await expect
      .poll(async () => {
        await scroll.evaluate((el, n) => {
          el.scrollTop = (n - 6) * 37;
        }, TARGET);
        return row.isVisible();
      })
      .toBe(true);
    const more = page.getByTestId(`issue-row-${TARGET}-menu`);
    await more.focus();
    await nextFrame(page);
    const before = await scroll.evaluate((el) => el.scrollTop);

    await page.keyboard.press('Enter');
    await expect(page.getByTestId('issue-row-menu')).toBeVisible();
    await page.getByTestId('row-menu-assignee').focus();
    await page.keyboard.press('ArrowRight');
    await page.getByTestId(`row-menu-assignee-${kim.userId}`).focus();
    await page.keyboard.press('Enter');
    // 다시 받은 목록에서 대상 행이 맨 앞(머리 행 다음)으로 갔다.
    await expect(row).toHaveAttribute('aria-rowindex', '2');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('issue-row-menu')).toBeHidden();

    await expect(more).toBeFocused();
    await nextFrame(page);
    const after = await scroll.evaluate((el) => el.scrollTop);
    expect(Math.abs(after - before)).toBeLessThanOrEqual(40);
    expect(await renderedRowCount(page)).toBeLessThan(100);
  });

  // 담당자 그룹에서는 함께 맡은 이슈가 여러 그룹에 보인다 — 목록 캐시가 비워져 첫 쪽부터 다시 받는 동안에도
  // 위쪽 그룹(창 안)의 행이 아니라 열었던 아래쪽 그룹(창 밖)의 행이 초점을 받아야 한다(WP-3345).
  // 캐시가 남아 있으면 첫 그리기가 전체 행을 그려 결함이 나지 않으므로, 시계를 넘겨 캐시를 비운다.
  test('목록 캐시가 비워진 뒤 돌아와도, 담당자 그룹 둘에 보이는 이슈는 열었던 아래쪽 그룹의 행이 초점을 받는다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    // 담당자 그룹은 이름순 — 가영(위) → 나리 → 하준(아래).
    const [gayoung, nari, hajun]: UserSummary[] = ['가영', '나리', '하준'].map((name, i) => ({
      id: 11 + i,
      username: `user${11 + i}@example.com`,
      name,
      kind: 'HUMAN',
    }));
    const make = (number: number, assignees: UserSummary[]) =>
      createIssue({ id: number, number, title: `창 렌더링 이슈 ${number}`, assignees });
    // 1쪽 150건(가영 4건·나리 146건), 2쪽은 하준 20건 뒤에 가영·하준이 함께 맡은 1건.
    const page1 = Array.from({ length: 150 }, (_, i) => make(i + 1, [i < 4 ? gayoung : nari]));
    const shared = 171;
    const page2 = [...Array.from({ length: 20 }, (_, i) => make(151 + i, [hajun])), make(shared, [gayoung, hajun])];
    const issuesPath = `/api/v1/projects/${KEY}/issues`;
    await mockApi(page, 'GET', `/api/v1/projects/${KEY}`, createProject());
    await mockApi(page, 'GET', `${issuesPath}/group-counts`, {
      groupBy: 'assignee',
      groups: [
        { key: String(gayoung.id), count: 5 },
        { key: String(nari.id), count: 146 },
        { key: String(hajun.id), count: 21 },
      ],
    });
    await page.route(
      (url) => url.pathname === issuesPath,
      (route) => {
        if (route.request().method() !== 'GET') return route.fallback();
        const hasCursor = new URL(route.request().url()).searchParams.has('cursor');
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(hasCursor ? createIssueSearchResponse(page2, null) : createIssueSearchResponse(page1, 'c2')),
        });
      },
    );
    await mockDetail(page, shared);
    const firstPageRequests = trackRequests(page, 'GET', (url) => url.pathname === issuesPath && !url.searchParams.has('cursor'));

    // 캐시 수명(gcTime) 타이머를 넘길 수 있게 앱이 뜨기 전에 시계를 갈아 끼운다.
    await page.clock.install();
    await page.goto(`/projects/${KEY}?group=assignee`);
    const linkIn = (user: UserSummary) =>
      page.locator(`[data-row-group="u-${user.id}"] tr[data-menu-origin="${KEY}-${shared}"] a[data-row-title]`);
    const link = linkIn(hajun);
    // 끝까지 내려 2쪽을 받고 맨 아래 하준 그룹의 행까지 간다.
    await scrollToEndUntilVisible(page, link);

    let requestsBeforeReturn = 0;
    await openByEnterAndCloseByEsc(page, shared, {
      link,
      onDetail: async () => {
        requestsBeforeReturn = firstPageRequests.count();
        await page.clock.fastForward('40:00');
      },
    });

    // 돌아온 뒤에는 테스트가 스크롤하지 않는다 — 이어 받기와 화면에 들어오는 것까지 앱의 몫이다.
    await expect(link).toBeFocused();
    await expect(link).toBeInViewport();
    await nextFrame(page);
    await expect(link).toBeInViewport();
    expect(await renderedRowCount(page)).toBeLessThan(100);
    // 위쪽 가영 그룹에도 같은 이슈의 행이 있다(대조) — 없으면 이 테스트는 그룹을 가리는지 재지 못한다.
    await expect(linkIn(gayoung)).toHaveCount(1);
    // 캐시가 정말 비워졌다(대조) — 남아 있었다면 첫 쪽을 다시 요청하지 않고도 통과할 수 있다.
    expect(firstPageRequests.count()).toBeGreaterThan(requestsBeforeReturn);
  });

  // 삭제를 확정하면 확인 창이 ⋯ 로 돌려준 초점이 행과 함께 사라졌다(WP-3378) — 실제 브라우저의 초점 이동으로 본다.
  test('행 ⋯ 에서 삭제를 확정하면 다음 행의 ⋯ 에 초점이 있다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    let issues = makeIssues();
    await mockIssues(page, () => issues, { viewerIsMember: true });
    await page.route(
      (url) => url.pathname === `/api/v1/projects/${KEY}/issues/3`,
      (route) => {
        if (route.request().method() !== 'DELETE') return route.fallback();
        issues = issues.filter((i) => i.number !== 3);
        return route.fulfill({ status: 204 });
      },
    );
    await page.goto(`/projects/${KEY}`);
    // 창 렌더링 중인 목록이다.
    await expect.poll(() => renderedRowCount(page)).toBeLessThan(100);

    await deleteViaRowMenu(page, 'issue-row-3-menu');

    await expect(page.getByTestId('issue-row-3')).toHaveCount(0);
    await expect(page.getByTestId('issue-row-4-menu')).toBeFocused();
  });

  // 묶음의 마지막 행을 지우면 바로 위 행으로 가는데, 그 행이 고정 머리글 뒤·화면 밖이면 초점이 보이지 않았다(WP-3378 리뷰 후속).
  test('화면 맨 위에 걸린 묶음의 마지막 행을 지우면 초점이 간 윗 행이 머리글 아래로 보인다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    // 1~150 은 할 일(위 묶음), 나머지는 진행 중 — 150 번은 위 묶음의 마지막이고 아래로 더 굴릴 곳이 있다.
    let issues = makeIssues().map((i) => (i.number > 150 ? { ...i, ...statusFieldsOf(2) } : i));
    await mockIssues(page, () => issues, { viewerIsMember: true });
    await page.route(
      (url) => url.pathname === `/api/v1/projects/${KEY}/issues/150`,
      (route) => {
        if (route.request().method() !== 'DELETE') return route.fallback();
        issues = issues.filter((i) => i.number !== 150);
        return route.fulfill({ status: 204 });
      },
    );
    await page.goto(`/projects/${KEY}?group=status`);
    await expect.poll(() => renderedRowCount(page)).toBeLessThan(100);

    // 150 번이 고정 머리글 바로 아래에 오게 굴린다 — 창 렌더링이라 행이 그려질 때까지 조금씩 내린다.
    const scroll = page.getByTestId('issue-list-scroll');
    const theadBottom = () => scroll.locator('thead').evaluate((el) => el.getBoundingClientRect().bottom);
    const last = page.getByTestId('issue-row-150');
    await expect
      .poll(async () => {
        if ((await last.count()) === 0) {
          await scroll.evaluate((el) => {
            el.scrollTop += 400;
          });
          return false;
        }
        const gap = (await last.evaluate((el) => el.getBoundingClientRect().top)) - (await theadBottom());
        await scroll.evaluate((el, d) => {
          el.scrollTop += d;
        }, gap);
        return Math.abs(gap) < 2;
      }, { intervals: [50] })
      .toBe(true);

    await deleteViaRowMenu(page, 'issue-row-150-menu');

    await expect(last).toHaveCount(0);
    await expect(page.getByTestId('issue-row-149-menu')).toBeFocused();
    const top = await page.getByTestId('issue-row-149').evaluate((el) => el.getBoundingClientRect().top);
    expect(top).toBeGreaterThanOrEqual((await theadBottom()) - 1);
  });

  // 상태를 바꾼 행이 먼 묶음으로 옮겨 가도 목록에 남으면 초점은 그 행을 따라간다 — 창 밖이라고 이웃 행으로 가면 안 된다(WP-3378 리뷰 후속).
  test('상태를 바꾼 행이 창 밖 묶음으로 옮겨 가도 초점은 그 행에 남고, 굴려도 그대로다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    let issues = makeIssues().map((i) => (i.number <= 150 ? { ...i, ...statusFieldsOf(2) } : i));
    await mockIssues(page, () => issues, { viewerIsMember: true });
    const moved = trackRequests(page, 'PATCH', (url) => url.pathname.endsWith('/status'));
    await page.route(
      (url) => /\/issues\/\d+\/status$/.test(url.pathname),
      (route) => {
        const n = Number(route.request().url().match(/issues\/(\d+)\/status/)![1]);
        issues = issues.map((i) => (i.number === n ? { ...i, ...statusFieldsOf(route.request().postDataJSON().statusId) } : i));
        return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(issues.find((i) => i.number === n)) });
      },
    );
    await page.goto(`/projects/${KEY}?group=status&closed=all`);
    await expect.poll(() => renderedRowCount(page)).toBeLessThan(100);

    // 맨 위 행을 완료로 — 완료 묶음은 맨 아래라 옮긴 행은 창 밖이다.
    const first = (await page.locator('tr[data-menu-origin]').first().getAttribute('data-menu-origin'))!.split('-')[1];
    const more = page.getByTestId(`issue-row-${first}-menu`);
    await more.focus();
    await page.keyboard.press('Enter');
    await page.getByTestId('row-menu-status').focus();
    await page.keyboard.press('ArrowRight');
    // 메뉴가 열린 동안 켜지는 에픽 조회(type)도 같은 주소라 뺀다 — 목록 재조회가 온 뒤를 봐야 한다.
    const refetched = page.waitForResponse((r) => {
      const url = new URL(r.url());
      return r.request().method() === 'GET' && url.pathname === `/api/v1/projects/${KEY}/issues` && !url.searchParams.has('type');
    });
    await page.getByTestId('row-menu-status-3').focus();
    await page.keyboard.press('Enter');
    await refetched;
    expect(moved.count()).toBe(1);
    await expect(page.locator('[data-row-group]').filter({ has: more })).toHaveCount(1);
    await expect(more).toBeFocused();

    // 옮겨 간 행에서 먼 곳으로 굴려도 초점과 화면을 이웃으로 끌어가지 않는다.
    const scroll = page.getByTestId('issue-list-scroll');
    await scroll.hover();
    await page.mouse.wheel(0, 1500);
    await expect.poll(() => scroll.evaluate((el) => el.scrollTop)).toBeGreaterThan(1000);
    await nextFrame(page);
    await nextFrame(page);
    await expect(more).toBeFocused();
    expect(await scroll.evaluate((el) => el.scrollTop)).toBeGreaterThan(1000);
  });

  // 「채팅·이슈로 보내기」 창은 메뉴가 닫힌 뒤 열려, 닫으면 초점이 body 로 떨어졌다(WP-3378).
  test('행 ⋯ 에서 연 보내기 창을 Esc 로 닫으면 그 행의 ⋯ 에 초점이 있다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await mockIssues(page, undefined, { viewerIsMember: true });
    await page.goto(`/projects/${KEY}`);
    await expect.poll(() => renderedRowCount(page)).toBeLessThan(100);
    const more = page.getByTestId('issue-row-3-menu');
    const dialog = page.getByTestId('send-to-chat-dialog');
    const sendAndClose = async () => {
      await page.getByTestId('row-menu-send-to-chat').click();
      // 창 안으로 초점이 들어간 뒤에 Esc 를 누른다.
      await expect(dialog.locator(':focus')).toHaveCount(1);
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
      await expect(more).toBeFocused();
    };

    // 행의 빈 곳을 우클릭하면 행이(링크 위면 링크가) 초점을 받고 메뉴가 열린다. 창은 메뉴가 닫혀 초점이 body 인 때 열리므로 메뉴를 연 행을 넘겨야 ⋯ 로 돌아온다.
    // 창이 메뉴의 복귀보다 먼저 닫혀도 ⋯ 다(WP-3475).
    await page.getByTestId('issue-row-3').click({ button: 'right' });
    await sendAndClose();

    // 키보드로 ⋯ 에서 연 경우.
    await page.keyboard.press('Enter');
    await sendAndClose();
  });
});
