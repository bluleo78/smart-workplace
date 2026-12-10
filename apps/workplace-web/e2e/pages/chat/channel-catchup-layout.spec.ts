// 채널 진입 캐치업 카드 레이아웃 안정성(WP-2616) — 요약이 늦게 도착해도 카드가 커지거나 줄지 않아
// 아래 메시지 행이 밀리지 않는다(레이아웃 이동 CLS). 로딩 스켈레톤 → 긴 요약 으로 바뀌는 실제 순서를 지연 응답으로 만든다.
import { expect, test } from '../../fixtures/auth.fixture';
import { createChannel, createMessage } from '../../factories/messaging.factory';

const CHANNEL_ID = 1;

// 데스크톱 폭과 좁은 폭(360px — 푸터가 두 줄로 바뀌면 카드가 커져 아래가 밀린다)에서 같은 단언을 건다.
for (const { label, width } of [{ label: '데스크톱', width: 1280 }, { label: '좁은 화면(360px)', width: 360 }]) {
  test(
    `캐치업 요약이 도착해도 카드 높이와 아래 메시지 위치가 변하지 않는다 — ${label}`,
    { tag: '@layout' },
    async ({ authenticatedPage: page }) => {
      await page.setViewportSize({ width, height: 800 });
      const channel = createChannel({ id: CHANNEL_ID, name: 'perf', kind: 'CHANNEL' });
      await page.route((url) => url.pathname === '/api/v1/messaging/channels', (route) =>
        route.request().method() === 'GET'
          ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([channel]) })
          : route.fallback());
      await page.route((url) => url.pathname === `/api/v1/messaging/channels/${CHANNEL_ID}`, (route) =>
        route.request().method() === 'GET'
          ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(channel) })
          : route.fallback());
      const items = Array.from({ length: 50 }, (_, i) =>
        createMessage({ id: 100 + i, channelId: CHANNEL_ID, authorId: 2 + (i % 3), body: `메시지 ${i + 1}` })).sort((a, b) => b.id - a.id);
      await page.route((url) => url.pathname === `/api/v1/messaging/channels/${CHANNEL_ID}/messages`, (route) =>
        route.request().method() === 'GET'
          ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items, nextCursor: null, hasMore: false }) })
          : route.fallback());
      // 캐치업은 늦게(스켈레톤이 보이는 동안 측정할 수 있게) 긴 요약으로 답한다.
      let releaseCatchup: () => void = () => {};
      const gate = new Promise<void>((resolve) => { releaseCatchup = resolve; });
      const group = (n: number) => ({ text: `결정 사항 ${n} — 배포 일정과 담당자를 정하고 후속 점검을 다음 주로 미루기로 했습니다.`, sourceMessageIds: [100 + n] });
      await page.route((url) => url.pathname === `/api/v1/messaging/channels/${CHANNEL_ID}/catchup`, async (route) => {
        await gate;
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            unreadCount: 12,
            decisions: [1, 2, 3, 4, 5, 6].map(group),
            yourTurn: [{ messageId: 101, authorName: '김철수', snippet: '확인 부탁드립니다' }],
            discussion: [7, 8].map(group),
          }),
        });
      });

      await page.goto(`/chat/channels/${CHANNEL_ID}`);
      const card = page.getByTestId('catchup-card');
      await expect(page.getByTestId('catchup-skeleton')).toBeVisible();
      const row = page.getByTestId('message-100');
      // 첫 측정 전에 행이 그려질 때까지 기다린다(boundingBox 가 null 로 터지지 않게).
      await expect(row).toBeVisible();
      const before = { card: (await card.boundingBox())!.height, row: (await row.boundingBox())!.y };

      releaseCatchup();
      await expect(page.getByTestId('catchup-confirm')).toBeVisible();
      const after = { card: (await card.boundingBox())!.height, row: (await row.boundingBox())!.y };

      // 헤더에 「안 읽은 N건」 글자가 붙으며 생기는 반 픽셀 이하 차이는 허용한다(레이아웃 이동으로 잡히지 않는다).
      expect(Math.abs(after.card - before.card)).toBeLessThan(1);
      expect(Math.abs(after.row - before.row)).toBeLessThan(1);

      // 긴 요약에서도 「내 차례」는 스크롤에 가려지지 않고 카드 안에 보이며, 넘치는 영역만 키보드 탭 정지·넘침 표시를 갖는다.
      const yourTurn = page.getByTestId('catchup-yourturn');
      await expect(yourTurn).toBeVisible();
      const [cardBox, turnBox] = [await card.boundingBox(), await yourTurn.boundingBox()];
      expect(turnBox!.y + turnBox!.height).toBeLessThanOrEqual(cardBox!.y + cardBox!.height);
      await expect(page.getByTestId('catchup-scroll')).toHaveAttribute('tabindex', '0');
      // 넘침 표시는 덧씌운 띠가 아니라 스크롤 영역 자체의 마스크 페이드다 — 넘칠 때 data-overflowing 이 붙는다.
      await expect(page.getByTestId('catchup-scroll')).toHaveAttribute('data-overflowing', 'true');
    },
  );
}
