// 채널 콜드 진입 CLS 회귀 방지(WP-3214, @layout).
// 채널 메시지 목록은 끝 15행부터 나눠 그리는데(useProgressiveRows), 첫 묶음이 스크롤 영역을 못 채우면 scrollTop 0 이라
// Chromium 스크롤 앵커링이 안 걸려 두 번째 묶음(10행)이 위에 붙는 순간 아래 행이 통째로 밀렸다(1440x900·짧은 메시지 40건에서 CLS 0.1877).
// WP-2616·WP-2795 로 두 번 고친 뒤에도 CLS 를 지키는 테스트가 없어 회귀했다 — jsdom 은 레이아웃 시프트를 못 재므로 실제 브라우저로 잰다.
import type { Page } from '@playwright/test';
import { expect, test } from '../../fixtures/auth.fixture';
import { createChannel, createMessage } from '../../factories/messaging.factory';
import { expectStays, nextFrame } from '../../fixtures/wait';

const CHANNEL_ID = 1;
const MESSAGE_COUNT = 40;
const FIRST_ID = 100;

/**
 * 메시지 스크롤 영역 안에서 일어난 layout-shift(최근 입력 제외) 값만 window.__cls 에 합산한다. buffered 면 페이지 로드 전부터 쌓인 항목도 받는다.
 * 영역 밖(레일·사이드바·머리·글꼴 등 앱 부팅) 시프트는 빼고 잰다 — 이 테스트가 지키는 것은 나눠 그리기의 시프트라, 느린 CI·앱 셸 변경에
 * 무관하게 깨지지 않게 한다(WP-3214 리뷰 후속). addInitScript 로 직렬화되므로 바깥 값을 쓰지 않는 자기완결 함수로 둔다.
 */
function installClsObserver(buffered: boolean): void {
  (window as unknown as { __cls: number }).__cls = 0;
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries() as unknown as { value: number; hadRecentInput: boolean; sources?: { node: Node | null }[] }[]) {
      if (entry.hadRecentInput) continue;
      // 시프트 원소(sources) 중 하나라도 메시지 스크롤 영역 안(영역 자신은 빼고 — 앱 셸이 영역째 밀면 원소가 영역 div 다)이면 영역의 시프트로 센다.
      // 글자 노드는 부모 원소로 올라가 찾는다.
      const inArea = (entry.sources ?? []).some(({ node }) => {
        const el = node instanceof Element ? node : node?.parentElement;
        return !!el?.closest('[data-message-scroll-area]') && !el.matches('[data-message-scroll-area]');
      });
      if (inArea) (window as unknown as { __cls: number }).__cls += entry.value;
    }
  }).observe({ type: 'layout-shift', buffered });
}

/** 지금까지 합산된 CLS 값을 읽는다. */
function readCls(page: Page): Promise<number> {
  return page.evaluate(() => (window as unknown as { __cls: number }).__cls);
}

/**
 * 채널 목록·상세·메시지·읽음 라우트를 모킹한다. 메시지는 채널마다 한 줄짜리 짧은 MESSAGE_COUNT 건(작성자 한 명 — 첫 15행이 영역을 못 채우는 구성), 페이지는 DESC.
 * id 기준은 CHANNEL_ID 채널이 FIRST_ID, 그 밖의 채널은 id * 1000 부터다.
 */
async function mockChannels(page: Page, channels: ReturnType<typeof createChannel>[]): Promise<void> {
  const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  await page.route((url) => url.pathname === '/api/v1/messaging/channels', (route) =>
    route.request().method() === 'GET' ? route.fulfill(json(channels)) : route.fallback());
  for (const channel of channels) {
    const base = channel.id === CHANNEL_ID ? FIRST_ID : channel.id * 1000;
    const items = Array.from({ length: MESSAGE_COUNT }, (_, i) =>
      createMessage({ id: base + i, channelId: channel.id, authorId: 2, body: `짧은 메시지 ${i + 1}` })).sort((a, b) => b.id - a.id);
    await page.route((url) => url.pathname === `/api/v1/messaging/channels/${channel.id}`, (route) =>
      route.request().method() === 'GET' ? route.fulfill(json(channel)) : route.fallback());
    await page.route((url) => url.pathname === `/api/v1/messaging/channels/${channel.id}/messages`, (route) =>
      route.request().method() === 'GET' ? route.fulfill(json({ items, nextCursor: null, hasMore: false })) : route.fallback());
    await page.route((url) => url.pathname === `/api/v1/messaging/channels/${channel.id}/read`, (route) =>
      route.request().method() === 'POST' ? route.fulfill({ status: 204 }) : route.fallback());
  }
}

test(
  '채널 첫 진입에서 나눠 그리기가 레이아웃 시프트를 내지 않는다',
  { tag: ['@layout'] },
  async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    // 미읽음 없음(읽음 워터마크가 최신 메시지 id — null 이면 전부 미읽음으로 보여 캐치업 카드가 뜬다·unreadCount 0) — 구분선·캐치업 앵커가 없는 하단 진입이어야 나눠 그리기가 아래에서 위로 간다.
    const channel = createChannel({ id: CHANNEL_ID, name: 'perf', kind: 'CHANNEL', unreadCount: 0, lastReadMessageId: FIRST_ID + MESSAGE_COUNT - 1 });
    await mockChannels(page, [channel]);
    // 메시지 영역 안 layout-shift(최근 입력 제외) 값을 페이지 로드 전부터 합산해 둔다.
    await page.addInitScript(installClsObserver, true);

    await page.goto(`/chat/channels/${CHANNEL_ID}`);
    // 나눠 그리기가 끝나 40행이 모두 마운트될 때까지 기다린다.
    await expect(page.locator('[id^=message-anchor-]')).toHaveCount(MESSAGE_COUNT);
    const last = page.getByTestId(`message-${FIRST_ID + MESSAGE_COUNT - 1}`);
    await expect(last).toBeVisible();

    // 마지막 묶음이 붙은 뒤 늦게 보고되는 시프트가 없는지 본다 — 시프트는 프레임 뒤에 보고되므로 두 프레임을 넘기고,
    // 이어 300ms 동안 합이 0.1 미만으로 유지되는지 지켜본다(부재 확인이라 조건 대기가 없다).
    await nextFrame(page);
    await expectStays(page, async () => (await readCls(page)) < 0.1, true, { message: '레이아웃 시프트 합이 0.1 미만' });

    // 하단 진입 — 마지막 메시지가 스크롤 영역 안에 보인다.
    // toBeVisible 는 뷰포트 교차가 아니라 렌더 여부라 스크롤 영역 안인지는 기하로 잰다. 바닥 스크롤은 조금 늦을 수 있어 조건 대기한다.
    const area = page.getByTestId('message-scroll-area');
    await expect.poll(async () => {
      const [areaBox, lastBox] = [await area.boundingBox(), await last.boundingBox()];
      return lastBox!.y + lastBox!.height <= areaBox!.y + areaBox!.height + 1 && lastBox!.y >= areaBox!.y;
    }).toBe(true);
  },
);

test(
  '캐시된 채널로 앱 안에서 돌아올 때도 나눠 그리기가 레이아웃 시프트를 내지 않는다',
  { tag: ['@layout'] },
  async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    // 캐시된 채널로 돌아오면 목록 행이 스크롤 영역 div 와 같은 커밋에 마운트된다 — 자식(useProgressiveRows)의 레이아웃 이펙트가
    // 부모 영역의 ref 부착보다 먼저 돌아, 영역을 못 찾으면 더 드러내기가 동작하지 않았다(WP-3214 수정 라운드 1).
    const OTHER_ID = 2;
    const channels = [CHANNEL_ID, OTHER_ID].map((id) =>
      createChannel({ id, name: `perf${id}`, kind: 'CHANNEL', unreadCount: 0, lastReadMessageId: (id === CHANNEL_ID ? FIRST_ID : id * 1000) + MESSAGE_COUNT - 1 }));
    await mockChannels(page, channels);
    await page.goto(`/chat/channels/${CHANNEL_ID}`);
    await expect(page.locator('[id^=message-anchor-]')).toHaveCount(MESSAGE_COUNT);
    // 다른 채널로 앱 안 이동(history.pushState + popstate) — 클릭은 이동 직후 500ms 동안 hadRecentInput 으로 시프트가 집계에서 빠져
    // 회귀를 가릴 수 있어 입력 없이 이동한다. 이동 뒤 측정은 새로 시작한다.
    const navigate = (path: string) => page.evaluate((p) => {
      window.history.pushState({}, '', p);
      window.dispatchEvent(new PopStateEvent('popstate'));
    }, path);
    await navigate(`/chat/channels/${OTHER_ID}`);
    await expect(page.getByTestId(`message-${OTHER_ID * 1000 + MESSAGE_COUNT - 1}`)).toBeVisible();
    await expect(page.locator('[id^=message-anchor-]')).toHaveCount(MESSAGE_COUNT);

    // 돌아오기 직전부터 시프트 합산을 시작한다(처음 진입분은 제외).
    await page.evaluate(installClsObserver, false);
    await navigate(`/chat/channels/${CHANNEL_ID}`);
    await expect(page.getByTestId(`message-${FIRST_ID + MESSAGE_COUNT - 1}`)).toBeVisible();
    await expect(page.locator('[id^=message-anchor-]')).toHaveCount(MESSAGE_COUNT);
    await nextFrame(page);
    // 부재 확인 — 시프트는 프레임 뒤에 보고되므로 합이 0.1 미만으로 유지되는지 지켜본다.
    await expectStays(page, async () => (await readCls(page)) < 0.1, true, { message: '레이아웃 시프트 합이 0.1 미만' });
  },
);
