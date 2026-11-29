// 타임라인 가로·세로 스크롤 혼합 회귀 E2E (WP-2187) — 가로 휠 직후 세로 휠이 오른쪽 차트에 반영되지 않아
// 왼쪽 목록(.wx-gantt 가 세로 스크롤을 받음)과 차트(.wx-chart)의 세로 위치가 어긋나던 결함을 지킨다(@layout: 스크롤 위치는 jsdom 이 못 잰다).
import type { Page } from '@playwright/test';

import { expect, test } from '../../fixtures/auth.fixture';
import { createIssue, createIssueSearchResponse } from '../../factories/issue.factory';
import { createProject } from '../../factories/project.factory';
import { gotoTimeline, isoFromToday, TIMELINE_SPEC_TIMEOUT } from '../../fixtures/timeline';

const KEY = 'WP';

test.describe.configure({ timeout: TIMELINE_SPEC_TIMEOUT });

/** 에픽 없는 이슈 40건 — 오늘 -20일부터 2일 간격 시작, 기간 5~11일. 「에픽 없음」 그룹을 펼치면 세로 스크롤이 생길 만큼 길다. */
function makeIssues() {
  return Array.from({ length: 40 }, (_, i) => {
    const n = i + 1;
    const start = -20 + i * 2;
    return createIssue({
      id: 1000 + n,
      number: n,
      title: `이슈 ${String(n).padStart(2, '0')}`,
      startDate: isoFromToday(start),
      dueDate: isoFromToday(start + 5 + (i % 7)),
    });
  });
}

function setupStubs(page: Page) {
  // GET 만 받아 주고 나머지는 다음 핸들러로 넘긴다
  const stubGet = (pattern: string, body: string) =>
    page.route(pattern, (route) =>
      route.request().method() === 'GET' ? route.fulfill({ status: 200, contentType: 'application/json', body }) : route.fallback(),
    );
  const base = `**/api/v1/projects/${KEY}`;
  const issuesBody = JSON.stringify(createIssueSearchResponse(makeIssues()));
  return Promise.all([
    ...['members', 'labels', 'cycles', 'milestones', 'issue-dependencies'].map((path) => stubGet(`${base}/${path}`, '[]')),
    stubGet(base, JSON.stringify(createProject({ key: KEY }))),
    stubGet(`${base}/issues?*`, issuesBody),
  ]);
}

/** 차트(.wx-chart)·바깥(.wx-gantt, 세로 스크롤을 받음) 스크롤 위치를 한 번에 읽는다. 못 찾으면 서로 다른 음수라 「같음」으로 세지 않는다. */
function readScroll(page: Page) {
  return page.evaluate(() => {
    const root = document.querySelector('.timeline-gantt-root');
    const chart = root?.querySelector('.wx-chart') as HTMLElement | null;
    const gantt = root?.querySelector('.wx-gantt') as HTMLElement | null;
    return {
      chartTop: chart?.scrollTop ?? -1,
      chartLeft: chart?.scrollLeft ?? -1,
      chartMaxLeft: chart ? chart.scrollWidth - chart.clientWidth : -1,
      outerTop: gantt?.scrollTop ?? -2,
      outerMaxTop: gantt ? gantt.scrollHeight - gantt.clientHeight : -1,
    };
  });
}

type ScrollState = Awaited<ReturnType<typeof readScroll>>;

/**
 * 차트와 바깥 세로 위치가 같아질 때까지 poll 로 기다리고 마지막에 읽은 바깥 scrollTop 을 돌려준다.
 * notYet 이 메시지를 돌려주는 동안(휠이 아직 반영되지 않음)은 같은 poll 안에서 계속 기다린다 —
 * wheel 은 스크롤 반영을 기다리지 않아, 반영 전 chart==outer 로 거짓 통과하던 것을 막는다. 어긋남 판정은 그대로 엄격하다.
 */
async function expectSynced(page: Page, step: string, notYet: (s: ScrollState) => string | null = () => null) {
  let outer = -1;
  await expect
    .poll(async () => {
      const s = await readScroll(page);
      outer = s.outerTop;
      return notYet(s) ?? (s.chartTop === s.outerTop ? 'same' : `chart ${s.chartTop} / outer ${s.outerTop}`);
    }, { message: step })
    .toBe('same');
  return outer;
}

/** 바깥 scrollTop 이 prev 보다 커질 때까지(세로 휠이 반영될 때까지) 기다리는 조건. */
const movedPast = (prev: number) => (s: ScrollState) => (s.outerTop <= prev ? `not moved yet (outer ${s.outerTop}, prev ${prev})` : null);

test('가로·세로 스크롤을 섞어도 차트 세로 위치가 목록과 같다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await page.setViewportSize({ width: 1440, height: 800 });
  await setupStubs(page);
  await gotoTimeline(page, `/projects/${KEY}/timeline?period=all`);
  await page
    .locator('.timeline-gantt-root .wx-grid .wx-row', { hasText: '에픽 없음' })
    .locator('.wx-toggle-icon')
    .first()
    .click();
  await expect(page.locator('.timeline-gantt-root .wx-grid')).toContainText('이슈 01'); // 그리드는 가상 스크롤이라 첫 행만 확인한다

  const box = await page.locator('.timeline-gantt-root .wx-chart').boundingBox();
  if (!box) throw new Error('차트 영역을 찾지 못했다');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);

  let last = await expectSynced(page, '시작');
  // 세로 끝에 닿으면 더 커질 수 없어 증가 단언이 거짓 실패하므로, 실제 최대값을 읽어 다음 회차(세로 휠 120+120=240px)가 끝을 넘지 않는 동안만 반복한다.
  let rounds = 0;
  let movedRounds = 0;
  // 가로 위치·최대값은 회차 맨 앞(직전 회차 끝)에서 한 번만 읽는다 — (a) 와 (b) 사이에 읽기를 끼우지 않고(가로 휠 직전 상태를 바꾸지 않게),
  // 최대값은 회차마다 새로 읽어 가상 스크롤·차트 폭이 바뀌어도 낡은 값으로 판정하지 않는다
  let s = await readScroll(page);
  while (last + 240 <= s.outerMaxTop) {
    const i = ++rounds;
    const leftBefore = s.chartLeft;
    // (a) 세로 휠만
    await page.mouse.wheel(0, 120);
    const afterA = await expectSynced(page, `${i}회차 세로 휠 뒤`, movedPast(last));
    // (b) 가로 휠 바로 뒤 세로 휠 — 차트가 세로 휠을 놓치던 순서. 둘 사이에 기다리지 않는다(기다리면 결함 조건이 사라진다)
    // 늘 오른쪽(+200)으로 민다 — 2.7.1 결함은 오른쪽 끝에서 잘리며 움직인 회차에서 드러났다(방향을 바꾸면 재현되지 않았다)
    await page.mouse.wheel(200, 0);
    await page.mouse.wheel(0, 120);
    last = await expectSynced(page, `${i}회차 가로+세로 휠 뒤`, movedPast(afterA));
    // 가로 휠이 차트를 움직였거나 오른쪽 끝(1px 이내 — scrollLeft 는 소수일 수 있다)에 있을 때까지 기다리고, 움직였을 때만 센다
    let moved = false;
    await expect
      .poll(async () => {
        s = await readScroll(page);
        moved = s.chartLeft !== leftBefore;
        return moved || s.chartMaxLeft - s.chartLeft <= 1;
      }, { message: `${i}회차 가로 휠로 차트 가로 이동` })
      .toBe(true);
    if (moved) movedRounds++;
  }
  // 2.7.1 결함은 4회차에서 드러났으므로 최소 4회는 돌아야 의미가 있다 — 모자라면 테스트 데이터가 부족한 것이다.
  expect(rounds, `반복 ${rounds}회 — 세로 스크롤 최대 ${s.outerMaxTop}px 가 짧아 테스트 데이터(이슈 수)가 부족하다`).toBeGreaterThanOrEqual(4);
  // 가로 휠이 한 번도 차트를 움직이지 못했다면 결함 순서를 재현하지 못한 것이다
  expect(movedRounds, '가로 휠로 차트가 움직인 회차 수').toBeGreaterThanOrEqual(1);
  // (c) 끝까지 내린 뒤 가로 휠 — 바닥(최대값 ±2px)에 닿고 차트도 같은 자리인지를 한 poll 에서 본다
  // (wheel 은 반영을 기다리지 않아, 따로 보면 내려가기 전 같은 자리로 거짓 통과할 수 있다)
  await page.mouse.wheel(0, 5000);
  await page.mouse.wheel(200, 0);
  await expectSynced(page, '끝까지 내린 뒤 가로 휠', (s) =>
    Math.abs(s.outerMaxTop - s.outerTop) > 2 ? `not at bottom (outer ${s.outerTop}, max ${s.outerMaxTop})` : null,
  );
});
