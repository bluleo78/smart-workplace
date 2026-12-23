// WP-3320 — 긴 소속 이름이 있는 외부 보기가 360px 폭을 넘지 않는다(@layout).
// 필터 줄의 줄바꿈·말줄임과 행의 이름 상한 폭(70%)은 실제 배치 폭이 있어야 판정된다. page.route 모킹.
import type { Locator } from '@playwright/test'

import { external, page as makePage } from '../../factories/contacts.factory'
import { expect, test } from '../../fixtures/auth.fixture'

const WIDTH = 360
// 360px 를 확실히 넘는 긴 소속 이름과, 줄바꿈 지점이 없는 긴 사람 이름.
const LONG_ORG = '한국지능형업무환경연구개발협동조합 부설 인공지능 협업 플랫폼 실증센터'
const LONG_NAME = 'A'.repeat(80)

/** 요소가 화면 좌우 안에 있다. */
async function expectInsideViewport(target: Locator) {
  await expect(target).toBeVisible()
  const box = (await target.boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(WIDTH + 0.5)
}

/** 말줄임으로 가려진 폭(px) — 0 이면 글이 다 보인다. */
const clipped = (target: Locator) => target.evaluate((el) => el.scrollWidth - el.clientWidth)

test(
  '360px 외부 보기 — 긴 소속 이름에도 필터 줄·행이 화면 폭 안이고, 이름이 먼저 보이며 뒤 글이 말줄임된다 (WP-3320)',
  { tag: ['@layout'] },
  async ({ authenticatedPage: page }) => {
    await page.route(
      (url) => url.pathname === '/api/v1/contacts',
      (route) =>
        route.fulfill({
          json: makePage([
            external({ id: 100, name: '박외부', organization: LONG_ORG, title: '책임연구원' }),
            external({ id: 101, name: LONG_NAME, organization: LONG_ORG }),
          ]),
        }),
    )
    await page.route(
      (url) => url.pathname === '/api/v1/contacts/facets',
      (route) =>
        route.fulfill({
          json: { organizations: [LONG_ORG], titles: [], organizationCounts: [{ organization: LONG_ORG, count: 2 }] },
        }),
    )
    await page.setViewportSize({ width: WIDTH, height: 800 })
    // 긴 소속을 고른 상태 — 필터 줄에 소속 칩·「필터 지우기」·보기 전환이 모두 놓이는 가장 좁은 경우.
    await page.goto(`/contacts?type=EXTERNAL&organization=${encodeURIComponent(LONG_ORG)}`)

    const shortRow = page.getByTestId('contact-row-EXTERNAL-100')
    const longRow = page.getByTestId('contact-row-EXTERNAL-101')

    // 짧은 이름은 다 보이고, 뒤의 「소속 · 직책」이 말줄임된다.
    const shortName = shortRow.getByTitle('박외부', { exact: true })
    const shortMeta = shortRow.getByTitle(`${LONG_ORG} · 책임연구원`, { exact: true })
    await expect(shortName).toBeVisible()
    expect(await clipped(shortName)).toBeLessThanOrEqual(0)
    expect(await clipped(shortMeta)).toBeGreaterThan(0)

    // 긴 이름은 줄의 70% 에서 말줄임 — 소속 글이 밀려 사라지지 않는다.
    const longName = longRow.getByTitle(LONG_NAME, { exact: true })
    const longMeta = longRow.getByTitle(LONG_ORG, { exact: true })
    expect(await clipped(longName)).toBeGreaterThan(0)
    const ratio = await longName.evaluate((el) => el.getBoundingClientRect().width / el.parentElement!.getBoundingClientRect().width)
    expect(ratio).toBeLessThanOrEqual(0.71)
    expect((await longMeta.boundingBox())!.width).toBeGreaterThan(40)
    await expectInsideViewport(longMeta)

    // 필터 줄·검색 칸·「필터 지우기」와 행이 화면 폭 안에 있다. 긴 소속 칩 값은 칩 안에서 말줄임된다.
    const filterLine = page.getByTestId('contact-filter-line')
    await expectInsideViewport(filterLine)
    await expectInsideViewport(page.getByTestId('contact-search'))
    await expectInsideViewport(page.getByTestId('contact-filter-clear'))
    expect(await clipped(page.getByTestId('quick-filter-organization').getByText(LONG_ORG, { exact: true }))).toBeGreaterThan(0)
    await expectInsideViewport(shortRow)
    await expectInsideViewport(longRow)

    // 좁은 폭의 둘째 줄은 칩·보기 전환이 가로 스크롤한다(FilterLine) — 넘침은 그 영역 안에 갇히고, 밀어서 끝까지 닿는다.
    const sortToggle = filterLine.getByRole('group', { name: '보기 방식' })
    await sortToggle.scrollIntoViewIfNeeded()
    await expectInsideViewport(sortToggle)

    // 소속별 보기의 긴 소속 제목 줄도 폭 안에서 말줄임된다.
    await sortToggle.getByText('소속별').click()
    const heading = page.getByTestId('contact-list').locator('h3 button')
    await expectInsideViewport(heading)
    expect(await clipped(heading.getByTitle(LONG_ORG, { exact: true }))).toBeGreaterThan(0)

    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0)
  },
)
