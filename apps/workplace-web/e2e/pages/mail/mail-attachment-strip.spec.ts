// 메일 상세 첨부 한 줄 칩(WP-3154) E2E — jsdom 이 못 재는 기하만 본다: 한 줄에 놓이는지, 칸을 넘치지 않는지,
// 칸 폭이 바뀌면 보이는 개수가 따라가는지, 아주 좁은 칸에서 확장자와 크기가 겹치지 않는지.
// 펼침 상태·초점·개수 셈은 pages/mail/mailAttachmentStrip.test.tsx, 휴대폰 흐림은 pages/mobile/mail-detail-mobile.spec.ts.
import type { Page } from '@playwright/test'

import { detail, mailAccount, summary } from '../../factories/mail.factory'
import { mockApi } from '../../fixtures/api-mock'
import { expect, test } from '../../fixtures/auth.fixture'
import { boxOf, expectInside } from '../../fixtures/layout'

/** 첨부 5개 — 이름이 길어 칩마다 최대 폭(190px)까지 찬다. */
const ATTACHMENTS = [1, 2, 3, 4, 5].map((id) => ({
  id,
  filename: `현장 점검 결과 보고서 ${id}차 수도권 지사.pdf`,
  contentType: 'application/pdf',
  sizeBytes: 891 * 1024,
  contentId: null,
}))

async function openMail(page: Page, attachments = ATTACHMENTS) {
  await mockApi(page, 'GET', '/api/v1/mail/accounts', [mailAccount()])
  await mockApi(page, 'GET', '/api/v1/mail/accounts/1/messages', [summary()])
  await mockApi(page, 'GET', '/api/v1/mail/messages/10', detail({ attachments }))
  await page.goto('/mail/1?messageId=10')
  await expect(list(page)).toBeVisible()
}

const list = (page: Page) => page.getByTestId('mail-attachments')
const chips = (page: Page) => list(page).locator('[data-testid^="mail-attachment-open-"]')
const toggle = (page: Page) => page.getByTestId('mail-attachments-toggle')

/** 1024 에서 앱 레일 펼침 + 폴더 트리·메일 목록을 넓혀 둔 배치 — 사용자가 만들 수 있는 가장 좁은 상세 칸. */
async function openNarrowMail(page: Page, attachments = ATTACHMENTS) {
  await page.setViewportSize({ width: 1024, height: 800 })
  await page.addInitScript(() => {
    localStorage.setItem('app-rail-expanded', 'true')
    localStorage.setItem('sidebar-width:mail', '480')
    localStorage.setItem('mail-list-width', '900')
  })
  await openMail(page, attachments)
  // 전제 — 이 폭이 아니면 좁은 칸 판정은 아무것도 지키지 않는다.
  expect(await list(page).evaluate((ul) => ul.clientWidth)).toBeLessThanOrEqual(180)
}

/** 줄의 칩·단추가 한 줄(top 이 같음)이고 줄이 칸을 넘치지 않는다. */
async function expectOneRow(page: Page) {
  const tops = await list(page)
    .locator('button')
    .evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)))
  expect(Math.max(...tops) - Math.min(...tops)).toBeLessThanOrEqual(1)
  expect(await list(page).evaluate((ul) => ul.scrollWidth - ul.clientWidth)).toBeLessThanOrEqual(0)
}

/** 칩이 눌려 줄지 않고 본래 폭(이름이 길어 최대 190px)이다 — 접힌 칩은 줄 수 있어, 개수를 많이 잡아도 줄은 넘치지 않고 이렇게만 드러난다. */
async function expectFullWidthChips(page: Page) {
  const widths = await chips(page).evaluateAll((els) => els.map((e) => e.getBoundingClientRect().width))
  expect(Math.min(...widths)).toBeGreaterThanOrEqual(189)
}

test.describe('메일 첨부 한 줄 칩', { tag: '@layout' }, () => {
  test('좁으면 한 줄에 들어가는 만큼과 「+n개」만 보이고, 누르면 모두 펼친다', async ({ authenticatedPage: page }) => {
    // 1280 — 폴더 트리·목록을 둔 상세 칸(첨부 줄 520px 안팎).
    await page.setViewportSize({ width: 1280, height: 800 })
    await openMail(page)

    await expect(toggle(page)).toBeVisible()
    const visible = await chips(page).count()
    expect(visible).toBeGreaterThanOrEqual(1)
    expect(visible).toBeLessThan(ATTACHMENTS.length)
    await expect(toggle(page)).toHaveText(`+${ATTACHMENTS.length - visible}개`)
    await expectOneRow(page)
    await expectFullWidthChips(page)

    await toggle(page).click()
    await expect(toggle(page)).toHaveText('접기')
    await expect(chips(page)).toHaveCount(ATTACHMENTS.length)
    for (const chip of await chips(page).all()) await expect(chip).toBeInViewport()
  })

  test('크게 보기로 칸이 넓어지면 보이는 칩이 늘고, 되돌리면 줄어든다', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await openMail(page)
    await expect(toggle(page)).toBeVisible()
    const narrow = await chips(page).count()

    await page.getByTestId('mail-full-view-toggle').click()
    await expect.poll(() => chips(page).count()).toBeGreaterThan(narrow)
    await expectOneRow(page)

    await page.getByTestId('mail-full-view-toggle').click()
    await expect.poll(() => chips(page).count()).toBe(narrow)
    await expectOneRow(page)
    await expectFullWidthChips(page)
  })

  test('아주 좁은 칸에서도 첫 칩의 확장자가 크기와 겹치지 않고 줄이 넘치지 않는다', async ({ authenticatedPage: page }) => {
    await openNarrowMail(page)
    await expect(toggle(page)).toBeVisible()
    await expectOneRow(page)

    const chip = chips(page).first()
    const tail = page.getByTestId('mail-attachment-name-1').locator('span').last()
    await expect(tail).toHaveText(/\.pdf$/)
    await expectInside(tail, chip)
    // 「+n개」와 한 줄을 나눠 쓰므로 크기는 숨는다 — 글자를 먼저 봐 빈 조회가 「숨음」으로 통과하지 않게 한다.
    const size = chip.locator(':scope > span').last()
    await expect(size).toHaveText(/KB$/)
    await expect(size).toBeHidden()
  })

  test('아주 좁은 칸의 첨부 1개는 이름과 크기가 함께 보이고 겹치지 않는다', async ({ authenticatedPage: page }) => {
    await openNarrowMail(page, ATTACHMENTS.slice(0, 1))
    await expect(toggle(page)).toHaveCount(0)
    await expectOneRow(page)

    const chip = chips(page).first()
    const tail = page.getByTestId('mail-attachment-name-1').locator('span').last()
    const size = chip.locator(':scope > span').last()
    await expect(tail).toHaveText(/\.pdf$/)
    await expect(size).toHaveText(/KB$/)
    await expect(size).toBeVisible()
    await expectInside(size, chip)
    const [tailBox, sizeBox] = await Promise.all([boxOf(tail), boxOf(size)])
    expect(tailBox.x + tailBox.width).toBeLessThanOrEqual(sizeBox.x)
  })
})
