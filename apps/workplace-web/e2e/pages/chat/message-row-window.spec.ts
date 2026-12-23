// 채널 메시지 행 껍데기(WP-3282) — 먼 행은 안쪽을 그리지 않아도 화면이 평소와 같이 보이고 움직이는지 실제 브라우저로 본다.
// 교차 판정·행 높이·스크롤 위치(@layout)와 키보드 초점(@input)은 브라우저만 판정한다. 접힘 상태·순서 규칙은 vitest 가 지킨다.
import type { Page } from '@playwright/test';

import type { MessageAttachment } from '../../../src/types/messaging';
import { createChannel, createMessage } from '../../factories/messaging.factory';
import { mockApi } from '../../fixtures/api-mock';
import { expect, test } from '../../fixtures/auth.fixture';
import { solidPng } from '../../fixtures/png';
import { trackRequests } from '../../fixtures/requests';
import { gate, nextFrame, stableBox } from '../../fixtures/wait';

const CHANNEL_ID = 3282;
const BASE = `/api/v1/messaging/channels/${CHANNEL_ID}`;
const PAGE_SIZE = 50;
const PAGES = 6;
const TOTAL = PAGE_SIZE * PAGES;
const LINE = '행 높이가 제각각이어야 추정 높이와 실제 높이가 어긋나는 상황을 볼 수 있습니다.';

/** page(1=최신) 의 가장 오래된 메시지 id. */
const oldestOf = (pageNo: number) => TOTAL - PAGE_SIZE * pageNo + 1;

// 본문은 1~6줄로 섞고, 작성자를 번갈아 행이 묶이지 않게 한다. 서버처럼 최신이 앞(DESC).
function messagesOf(pageNo: number) {
  return Array.from({ length: PAGE_SIZE }, (_, i) => {
    const id = oldestOf(pageNo) + PAGE_SIZE - 1 - i;
    return createMessage({
      id,
      channelId: CHANNEL_ID,
      authorId: id % 2 === 0 ? 2 : 3,
      authorName: id % 2 === 0 ? '밥' : '캐럴',
      body: Array.from({ length: (id % 6) + 1 }, (_, line) => `${id}번 ${line + 1}줄 — ${LINE}`).join('\n'),
    });
  });
}

interface OpenOptions {
  gates?: Record<number, Promise<void>>;
  query?: string;
  /** 첫 응답에 전부 담는다 — 열자마자 100건이 넘어 위쪽은 한 번도 그리지 않은 접힌 행이 된다. */
  single?: boolean;
  /** 최신 메시지에 붙일 첨부. */
  lastAttachments?: MessageAttachment[];
}

/** 채널 진입 모킹 — 다 읽은 채널이라 하단으로 들어간다. gates[n] 을 주면 n 번째 페이지 응답을 붙잡는다. */
async function openChannel(page: Page, { gates = {}, query = '', single = false, lastAttachments }: OpenOptions = {}) {
  const channel = createChannel({ id: CHANNEL_ID, member: true, lastReadMessageId: TOTAL });
  await mockApi(page, 'GET', '/api/v1/messaging/channels', [channel]);
  await mockApi(page, 'GET', BASE, channel);
  await mockApi(page, 'POST', `${BASE}/read`, {});
  await page.route(
    (url) => url.pathname === `${BASE}/messages`,
    async (route) => {
      if (route.request().method() === 'POST') {
        const { body } = route.request().postDataJSON() as { body: string };
        const sent = createMessage({ id: TOTAL + 1, channelId: CHANNEL_ID, authorId: 1, body });
        return route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify(sent) });
      }
      const pageNo = Number(new URL(route.request().url()).searchParams.get('cursor')?.slice(1) ?? 1);
      await gates[pageNo];
      const hasMore = !single && pageNo < PAGES;
      const items = single ? Array.from({ length: PAGES }, (_, i) => messagesOf(i + 1)).flat() : messagesOf(pageNo);
      if (lastAttachments && pageNo === 1) items[0] = { ...items[0], attachments: lastAttachments };
      const body = { items, nextCursor: hasMore ? `c${pageNo + 1}` : null, hasMore };
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    },
  );
  await page.goto(`/chat/channels/${CHANNEL_ID}${query}`);
}

const area = (page: Page) => page.getByTestId('message-scroll-area');
const row = (page: Page, id: number) => page.getByTestId(`message-${id}`);
/** 행의 자식 수 — 0 이면 접힌 행이다. */
const childCount = (page: Page, id: number) => row(page, id).evaluate((el) => el.childElementCount);

const scrollToTop = (page: Page) => area(page).evaluate((el) => void (el.scrollTop = 0));
const scrollToBottom = (page: Page) => area(page).evaluate((el) => void (el.scrollTop = el.scrollHeight));

/** 스크롤 위치·콘텐츠 높이·펼친 행 수가 10프레임 동안 그대로일 때까지 기다린다(접고 펼치는 묶음이 끝남). */
function settle(page: Page) {
  return area(page).evaluate(
    (el) =>
      new Promise<void>((resolve) => {
        let last = '';
        let same = 0;
        const tick = () => {
          const open = Array.from(el.querySelectorAll('[data-message-id]')).filter((r) => r.childElementCount > 0).length;
          const now = `${el.scrollTop}:${el.scrollHeight}:${open}`;
          same = now === last ? same + 1 : 0;
          last = now;
          if (same >= 10) resolve();
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
  );
}

/** 맨 위로 올리기를 거듭해 모든 페이지를 받는다. */
async function loadAll(page: Page) {
  await expect(row(page, oldestOf(1))).toBeAttached();
  for (let pageNo = 2; pageNo <= PAGES; pageNo++) {
    await expect(async () => {
      await scrollToTop(page);
      await expect(row(page, oldestOf(pageNo))).toBeAttached({ timeout: 1000 });
    }).toPass();
  }
  await settle(page);
}

/** 화면과 겹치는 행 — 접힌 것의 id 와, 맨 위에 걸친 행의 id. */
function visibleRows(page: Page) {
  return area(page).evaluate((el) => {
    const view = el.getBoundingClientRect();
    const rows = Array.from(el.querySelectorAll<HTMLElement>('[data-message-id]')).filter((r) => {
      const rect = r.getBoundingClientRect();
      return rect.bottom > view.top && rect.top < view.bottom;
    });
    return {
      empty: rows.filter((r) => r.childElementCount === 0).map((r) => Number(r.dataset.messageId)),
      first: Number(rows[0]?.dataset.messageId),
    };
  });
}

/** 행이 강조된 채 스크롤 영역 가운데(±80px)에 펼쳐져 있는지 본다. */
async function expectCentered(page: Page, id: number) {
  await expect(row(page, id)).toHaveAttribute('data-link-highlight', 'true');
  await expect
    .poll(async () => {
      const [target, view] = [await stableBox(row(page, id)), await stableBox(area(page))];
      return Math.abs(target.y + target.height / 2 - (view.y + view.height / 2));
    })
    .toBeLessThanOrEqual(80);
  expect(await childCount(page, id)).toBeGreaterThan(0);
}

test.describe('메시지 행 껍데기 (WP-3282)', () => {
  test('여러 페이지를 받아도 펼친 행은 화면 주변으로 묶인다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await openChannel(page);
    await loadAll(page);

    const rows = page.getByTestId('message-list').locator(':scope > [data-message-id]');
    await expect(rows).toHaveCount(TOTAL);
    await expect.poll(() => rows.evaluateAll((els) => els.filter((el) => el.childElementCount > 0).length)).toBeLessThanOrEqual(120);
  });

  test('앞 페이지가 붙고 행이 펼쳐져도 보던 메시지가 제자리다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    const gates = Array.from({ length: PAGES - 1 }, () => gate());
    await openChannel(page, { gates: Object.fromEntries(gates.map((g, i) => [i + 2, g.p])) });
    const older = trackRequests(page, 'GET', (url) => url.pathname === `${BASE}/messages` && url.searchParams.has('cursor'));
    await expect(row(page, oldestOf(1))).toBeAttached();

    for (let pageNo = 2; pageNo <= PAGES; pageNo++) {
      await expect(async () => {
        await scrollToTop(page);
        expect(older.count()).toBeGreaterThanOrEqual(pageNo - 1);
      }).toPass();
      await settle(page);
      const reference = row(page, oldestOf(pageNo - 1));
      const before = await stableBox(reference);
      gates[pageNo - 2].release();
      await expect(row(page, oldestOf(pageNo))).toBeAttached();
      await nextFrame(page);
      await settle(page);
      const after = await stableBox(reference);
      expect(Math.abs(after.y - before.y), `${pageNo}페이지가 붙은 뒤 밀림`).toBeLessThanOrEqual(2);
    }
  });

  test('위로 천천히 올리는 동안 화면에 빈 행이 없고 보던 메시지가 튀지 않는다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    test.slow(); // 휠 20번마다 자리가 멎기를 기다려 25초 안팎이 든다 — 부하가 걸리면 기본 30초를 넘는다.
    await openChannel(page);
    await loadAll(page);
    await scrollToBottom(page);
    await settle(page);
    // 올라갈 곳의 행이 접혀 있어야 검사에 뜻이 있다.
    expect(await childCount(page, 200)).toBe(0);
    await area(page).hover();

    for (let step = 1; step <= 20; step++) {
      const { first } = await visibleRows(page);
      const before = await stableBox(row(page, first));
      const top = await area(page).evaluate((el) => el.scrollTop);
      await page.mouse.wheel(0, -300);
      await expect.poll(() => area(page).evaluate((el) => el.scrollTop)).not.toBe(top);
      await nextFrame(page);
      expect((await visibleRows(page)).empty, `${step}번째 휠 뒤 빈 행`).toEqual([]);
      await settle(page);
      const after = await stableBox(row(page, first));
      expect(Math.abs(after.y - before.y - 300), `${step}번째 휠 뒤 밀림`).toBeLessThanOrEqual(2);
    }
  });

  test('접힌 메시지 링크를 열면 가운데에 보이고 강조된다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await openChannel(page);
    await loadAll(page);
    await scrollToBottom(page);
    await settle(page);
    expect(await childCount(page, 40)).toBe(0);

    // 같은 대화 안에서 메시지 링크를 누른 것처럼 주소만 바꾼다(화면이 다시 마운트되지 않는다).
    await page.evaluate(() => {
      window.history.pushState({}, '', '?message=40');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    await expectCentered(page, 40);
  });

  test('펼쳐져 있지만 화면 위에 있는 메시지 링크를 열어도 가운데에 보이고 강조된다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await openChannel(page, { single: true });
    await expect(row(page, TOTAL)).toBeAttached();
    await settle(page);
    // 화면 위 500~900px 에 있는 펼친 행 — 그 위는 그려 본 적 없어 추정 높이로 접혀 있다.
    const id = await area(page).evaluate((el) => {
      const top = el.getBoundingClientRect().top;
      const found = Array.from(el.querySelectorAll<HTMLElement>('[data-message-id]')).find((r) => {
        const above = top - r.getBoundingClientRect().bottom;
        return r.childElementCount > 0 && above >= 500 && above <= 900;
      });
      return Number(found?.dataset.messageId);
    });
    expect(id).toBeGreaterThan(20);
    expect(await childCount(page, id - 20)).toBe(0);

    await page.evaluate((messageId) => {
      window.history.pushState({}, '', `?message=${messageId}`);
      window.dispatchEvent(new PopStateEvent('popstate'));
    }, id);
    await expectCentered(page, id);
  });

  test('접었다 다시 펼친 이미지 행은 원본을 다시 받지 않고 처음부터 같은 크기다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    // 최대 크기(320x256)에 눌리는 큰 그림과, 원본 크기 그대로 그리는 작은 그림.
    const sizes = [
      { fileId: 1, width: 600, height: 300 },
      { fileId: 2, width: 100, height: 80 },
    ];
    const pathOf = (fileId: number) => `${BASE}/messages/${TOTAL}/attachments/${fileId}/content`;
    const attachments: MessageAttachment[] = [];
    for (const { fileId, width, height } of sizes) {
      const png = solidPng(width, height);
      await page.route(
        (url) => url.pathname === pathOf(fileId),
        (route) => route.fulfill({ status: 200, contentType: 'image/png', body: png }),
      );
      attachments.push({ fileId, messageId: TOTAL, originalName: `그림${fileId}.png`, mimeType: 'image/png', sizeBytes: png.length, attachedById: 2, attachedByName: '밥', attachedAt: '2026-06-01T00:00:00Z' });
    }
    const requests = trackRequests(page, 'GET', (url) => sizes.some((s) => url.pathname === pathOf(s.fileId)));
    await openChannel(page, { single: true, lastAttachments: attachments });
    const image = (fileId: number) => page.getByTestId(`attachment-image-${fileId}`);
    for (const { fileId, width } of sizes) {
      await expect.poll(() => image(fileId).evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(width);
    }
    await settle(page);
    const height = (await stableBox(row(page, TOTAL))).height;
    const first = [await stableBox(image(1)), await stableBox(image(2))];

    await scrollToTop(page);
    await expect.poll(() => childCount(page, TOTAL)).toBe(0);
    // 다시 펼치는 커밋마다의 행 높이를 모은다 — 자리표시자나 덜 읽힌 그림이 다른 높이를 차지하면 여기에 남는다.
    await row(page, TOTAL).evaluate((el) => {
      const seen: number[] = [];
      (window as unknown as { rowHeights: number[] }).rowHeights = seen;
      new MutationObserver(() => seen.push(el.getBoundingClientRect().height)).observe(el, { childList: true, subtree: true });
    });
    await scrollToBottom(page);
    await expect(image(1)).toBeInViewport();
    await settle(page);

    for (const [i, { fileId }] of sizes.entries()) {
      const again = await stableBox(image(fileId));
      expect(Math.abs(again.width - first[i].width), `그림 ${fileId} 폭`).toBeLessThanOrEqual(0.5);
      expect(Math.abs(again.height - first[i].height), `그림 ${fileId} 높이`).toBeLessThanOrEqual(0.5);
    }
    const seen = await page.evaluate(() => (window as unknown as { rowHeights: number[] }).rowHeights);
    expect(seen.length).toBeGreaterThan(0);
    expect(Math.max(...seen.map((h) => Math.abs(h - height)))).toBeLessThanOrEqual(0.5);
    expect(requests.count()).toBe(2);
  });

  test('열린 스레드의 원글에서 멀리 올라가도 스레드를 닫으면 연 단추로 초점이 돌아온다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', `/api/v1/messaging/messages/${TOTAL}/replies`, { items: [], nextCursor: null, hasMore: false });
    await openChannel(page, { single: true });
    await expect(row(page, TOTAL)).toBeAttached();
    await settle(page);
    const opener = page.getByTestId(`message-reply-${TOTAL}`);
    await opener.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('thread-panel')).toBeVisible();
    await page.getByTestId('thread-close').focus();

    await scrollToTop(page);
    await settle(page);
    expect(await childCount(page, TOTAL - 1)).toBe(0);
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('thread-panel')).toHaveCount(0);
    await expect(opener).toBeFocused();
  });

  test('메시지 링크로 들어오면 여러 페이지 앞 메시지가 가운데에 보이고 강조된다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await openChannel(page, { query: '?message=40' });
    await expectCentered(page, 40);
  });

  test('Home·End 로 접힌 행에 가도 초점이 행에 있고 본문이 보인다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await openChannel(page);
    await loadAll(page);
    await scrollToBottom(page);
    await settle(page);
    await row(page, TOTAL).focus();
    expect(await childCount(page, 1)).toBe(0);

    await page.keyboard.press('Home');
    await expect(row(page, 1)).toBeFocused();
    await expect(page.getByTestId('message-body-1')).toBeInViewport();

    await settle(page);
    expect(await childCount(page, TOTAL)).toBe(0);
    await page.keyboard.press('End');
    await expect(row(page, TOTAL)).toBeFocused();
    await expect(page.getByTestId(`message-body-${TOTAL}`)).toBeInViewport();
  });

  test('300건을 받은 뒤 메시지를 보내면 그 행이 펼쳐진 채 화면 안에 보인다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await openChannel(page);
    await loadAll(page);
    await scrollToBottom(page);
    await settle(page);

    await page.getByTestId('message-composer-input').click();
    await page.keyboard.type('새로 보낸 메시지');
    await page.keyboard.press('Enter');

    await expect(page.getByTestId(`message-body-${TOTAL + 1}`)).toBeInViewport();
    await settle(page);
    expect(await childCount(page, TOTAL + 1)).toBeGreaterThan(0);
  });
});
