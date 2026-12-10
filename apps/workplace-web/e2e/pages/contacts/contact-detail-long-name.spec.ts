// WP-2584 — 연락처 상세 제목이 공백 없는 긴 이름에서 줄바꿈되지 않고 패널 밖으로 넘치던 문제(@layout).
// 실제 레이아웃(flex min-width, overflow-wrap)이라 jsdom 으로 볼 수 없어 브라우저로 본다. page.route 모킹.
import type { Page } from "@playwright/test";

import {
  external,
  externalDetail,
  member,
  memberDetail,
  page as makePage,
} from "../../factories/contacts.factory";
import { expect, test } from "../../fixtures/auth.fixture";

// 공백 없는 80자 영문 이름 — 줄바꿈 지점이 없어 break-words 없이는 한 줄로 넘친다(한글은 글자 사이에서 꺾여 재현되지 않는다).
const LONG_NAME = "A".repeat(80);

async function stubAll(page: Page) {
  await page.route(
    (url) => url.pathname === "/api/v1/contacts",
    (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(
          makePage([member({ name: LONG_NAME }), external({ name: LONG_NAME })]),
        ),
      }),
  );
  await page.route(
    (url) => url.pathname === "/api/v1/contacts/members/1",
    (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(memberDetail({ name: LONG_NAME })),
      }),
  );
  await page.route(
    (url) => url.pathname === "/api/v1/contacts/external/100",
    (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(externalDetail({ name: LONG_NAME })),
      }),
  );
}

// 제목·즐겨찾기 단추가 패널 안에 있고 문서에 가로 스크롤이 없음을 단언한다.
async function expectTitleFits(page: Page, detailTestId: string) {
  const panel = page.getByTestId(detailTestId);
  const h2 = panel.locator("h2");
  await expect(h2).toHaveText(LONG_NAME);
  const panelBox = await panel.boundingBox();
  const h2Box = await h2.boundingBox();
  const favBox = await panel.getByTestId("contact-detail-fav").boundingBox();
  expect(panelBox).not.toBeNull();
  expect(h2Box).not.toBeNull();
  expect(favBox).not.toBeNull();
  const panelRight = panelBox!.x + panelBox!.width;
  expect(h2Box!.x + h2Box!.width).toBeLessThanOrEqual(panelRight + 0.5);
  expect(favBox!.x).toBeGreaterThanOrEqual(panelBox!.x);
  expect(favBox!.x + favBox!.width).toBeLessThanOrEqual(panelRight + 0.5);
  const overflow = await h2.evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  const docOverflow = await page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );
  expect(docOverflow).toBeLessThanOrEqual(0);
}

const VIEWPORTS = [
  { name: "1280", width: 1280, height: 900 },
  { name: "390", width: 390, height: 844 },
];

for (const vp of VIEWPORTS) {
  test(
    `긴 무공백 이름의 멤버·외부 연락처 상세 제목이 줄바꿈되어 패널 안에 들어온다 (${vp.name}px, WP-2584)`,
    { tag: ["@layout"] },
    async ({ authenticatedPage: page }) => {
      await stubAll(page);
      await page.setViewportSize({ width: vp.width, height: vp.height });
      // 딥링크(?contact=)로 상세를 직접 연다 — 모바일에선 목록이 시트라 행 클릭 경로가 다르다.
      await page.goto("/contacts?contact=member:1");
      await expectTitleFits(page, "contact-detail-member");

      await page.goto("/contacts?contact=external:100");
      await expectTitleFits(page, "contact-detail-external");
    },
  );
}
