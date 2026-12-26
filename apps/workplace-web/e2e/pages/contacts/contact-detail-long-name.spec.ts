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
import {
  mockHelpBundle,
  openHelpPanel,
} from "../../fixtures/help-bundle-mock";
import { expectEndInset, expectInside, measureWords } from "../../fixtures/layout";
import { measureBox, stableBox } from "../../fixtures/wait";

// 띄어쓰기가 있는 평범한 이름 — 좁은 상세(300px)에서 두 줄로 꺾이던 것(WP-3646).
const SHORT_NAME = "외부 연락처 00";

// 공백 없는 80자 영문 이름 — 줄바꿈 지점이 없어 break-words 없이는 한 줄로 넘친다(한글은 글자 사이에서 꺾여 재현되지 않는다).
const LONG_NAME = "A".repeat(80);

async function stubAll(page: Page, name = LONG_NAME) {
  await page.route(
    (url) => url.pathname === "/api/v1/contacts",
    (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(
          makePage([member({ name }), external({ name })]),
        ),
      }),
  );
  await page.route(
    (url) => url.pathname === "/api/v1/contacts/members/1",
    (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(memberDetail({ name })),
      }),
  );
  await page.route(
    (url) => url.pathname === "/api/v1/contacts/external/100",
    (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(externalDetail({ name })),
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

test(
  "상세가 좁으면 수정·삭제가 아랫줄로 내려가 이름이 한 줄로 읽힌다 (WP-3646)",
  { tag: ["@layout"] },
  async ({ authenticatedPage: page }) => {
    await stubAll(page, SHORT_NAME);
    await mockHelpBundle(page);
    // 도움말을 연 1240px 가 두 칸으로 남는 가장 좁은 상세(300px 안팎)다.
    await page.setViewportSize({ width: 1240, height: 800 });
    await page.goto("/contacts?contact=external:100");
    const panel = page.getByTestId("contact-detail-external");
    const h2 = panel.locator("h2");
    await expect(h2).toHaveText(SHORT_NAME);
    await openHelpPanel(page);

    // 전제: 패널이 자리를 잡아 상세가 좁아진 뒤에 잰다.
    const panelWidth = async () => (await stableBox(panel)).width;
    await expect.poll(panelWidth).toBeLessThan(320);

    const fav = panel.getByTestId("contact-detail-fav");
    const del = panel.getByTestId("contact-delete");
    await expect(async () => {
      expect((await h2.evaluate(measureWords))[0].lines).toBe(1);
      const h2Box = await measureBox(h2, "h2");
      const editBox = await measureBox(panel.getByTestId("contact-edit"), "edit");
      const favBox = await measureBox(fav, "fav");
      expect(editBox.y).toBeGreaterThanOrEqual(h2Box.y + h2Box.height);
      expect(favBox.x).toBeGreaterThanOrEqual(h2Box.x + h2Box.width);
      await expectInside(fav, panel, 0.5);
      await expectInside(del, panel, 0.5);
    }).toPass();

    // 같은 좁은 상세에서 공백 없는 긴 이름도 패널 밖으로 넘치지 않는다. 도움말 열림은 기억돼 다시 열 필요가 없다.
    await stubAll(page, LONG_NAME);
    await page.goto("/contacts?contact=external:100");
    await expect(page.getByTestId("help-panel")).toBeVisible();
    await expect.poll(panelWidth).toBeLessThan(320);
    await expectTitleFits(page, "contact-detail-external");
  },
);

test(
  "상세가 넓으면 수정·삭제가 이름과 같은 줄 오른쪽에 있다 (WP-3646)",
  { tag: ["@layout"] },
  async ({ authenticatedPage: page }) => {
    await stubAll(page, SHORT_NAME);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/contacts?contact=external:100");
    const panel = page.getByTestId("contact-detail-external");
    const h2 = panel.locator("h2");
    await expect(h2).toHaveText(SHORT_NAME);

    await expect(async () => {
      const h2Box = await measureBox(h2, "h2");
      const editBox = await measureBox(panel.getByTestId("contact-edit"), "edit");
      expect(editBox.y).toBeLessThan(h2Box.y + h2Box.height);
      // 상세 여백 p-4(16px) — 단추가 오른쪽 끝에 붙어 있다.
      await expectEndInset(panel.getByTestId("contact-delete"), panel, 16);
    }).toPass();
  },
);
