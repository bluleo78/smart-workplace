// WP-2643 — 멤버 연락처 상세 부제(`멤버 · @username`)가 공백 없는 긴 아이디에서 줄바꿈되지 않고 패널 밖으로 넘치던 문제(@layout).
// 실제 레이아웃(overflow-wrap)이라 jsdom 으로 잴 수 없어 브라우저로 본다. page.route 모킹.
import type { Page } from "@playwright/test";

import {
  member,
  memberDetail,
  page as makePage,
} from "../../factories/contacts.factory";
import { expect, test } from "../../fixtures/auth.fixture";

// 공백 없는 80자 영문 아이디 — 줄바꿈 지점이 없어 break-words 없이는 한 줄로 넘친다.
const LONG_USERNAME = "a".repeat(80);

async function stubAll(page: Page) {
  await page.route(
    (url) => url.pathname === "/api/v1/contacts",
    (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(makePage([member()])),
      }),
  );
  await page.route(
    (url) => url.pathname === "/api/v1/contacts/members/1",
    (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(memberDetail({ username: LONG_USERNAME })),
      }),
  );
}

const VIEWPORTS = [
  { name: "1280", width: 1280, height: 900 },
  { name: "390", width: 390, height: 844 },
];

for (const vp of VIEWPORTS) {
  test(
    `긴 무공백 아이디의 멤버 연락처 상세 부제가 줄바꿈되어 패널 안에 들어온다 (${vp.name}px, WP-2643)`,
    { tag: ["@layout"] },
    async ({ authenticatedPage: page }) => {
      await stubAll(page);
      await page.setViewportSize({ width: vp.width, height: vp.height });
      // 딥링크(?contact=)로 상세를 직접 연다 — 모바일에선 목록이 시트라 행 클릭 경로가 다르다.
      await page.goto("/contacts?contact=member:1");
      const panel = page.getByTestId("contact-detail-member");
      const sub = panel.locator("p", { hasText: LONG_USERNAME });
      await expect(sub).toBeVisible();
      const panelBox = await panel.boundingBox();
      const subBox = await sub.boundingBox();
      expect(panelBox).not.toBeNull();
      expect(subBox).not.toBeNull();
      expect(subBox!.x + subBox!.width).toBeLessThanOrEqual(
        panelBox!.x + panelBox!.width + 0.5,
      );
      expect(await sub.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
      const docOverflow = await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      );
      expect(docOverflow).toBeLessThanOrEqual(0);
    },
  );
}
