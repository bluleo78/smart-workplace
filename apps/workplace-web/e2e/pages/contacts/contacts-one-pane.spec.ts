// WP-3661 — 도움말 패널이 열려 본문이 좁으면 목록·상세 중 한 칸만 보인다(@layout).
// 실제 패널 배치에 따른 폭·이름 잘림은 jsdom 으로 잴 수 없어 브라우저로 본다. page.route 모킹.
import type { Page } from '@playwright/test'

import { external, externalDetail, page as makePage } from '../../factories/contacts.factory'
import { expect, test } from '../../fixtures/auth.fixture'
import { mockHelpBundle, openHelpPanel } from '../../fixtures/help-bundle-mock'
import { expectEndAligned, expectStartAligned } from '../../fixtures/layout'
import { measureBox } from '../../fixtures/wait'

const NAMES = Array.from({ length: 8 }, (_, i) => `외부 연락처 ${String(i).padStart(2, '0')}`)

async function openContacts(page: Page, width: number) {
  await page.route(
    (url) => url.pathname === '/api/v1/contacts',
    (route) => route.fulfill({ json: makePage(NAMES.map((name, i) => external({ id: 100 + i, name }))) }),
  )
  await page.route(
    (url) => url.pathname === '/api/v1/contacts/external/100',
    (route) => route.fulfill({ json: externalDetail({ name: NAMES[0] }) }),
  )
  await mockHelpBundle(page)
  await page.setViewportSize({ width, height: 800 })
  await page.goto('/contacts')
  await expect(page.getByTestId('contact-row-EXTERNAL-100')).toBeVisible()
}

const panesWidth = async (page: Page) => (await measureBox(page.getByTestId('contact-panes'), 'contact-panes')).width

/** 칸이 두 칸을 감싼 요소의 폭을 모두 쓴다 — 도움말 패널이 자리를 잡을 때까지 다시 본다. */
async function expectFillsPanes(page: Page, testId: string) {
  const panes = page.getByTestId('contact-panes')
  await expect(async () => {
    await expectStartAligned(page.getByTestId(testId), panes, 0.5)
    await expectEndAligned(page.getByTestId(testId), panes, 0.5)
  }).toPass()
}

test('도움말을 열면 목록이 전체 폭을 쓰고 이름이 잘리지 않는다', { tag: ['@layout'] }, async ({ authenticatedPage: page }) => {
  await openContacts(page, 1024)
  await openHelpPanel(page)

  await expect(page.getByTestId('contact-detail')).toBeHidden()
  await expectFillsPanes(page, 'contact-list')
  for (const [i, name] of NAMES.entries()) {
    const size = await page
      .getByTestId(`contact-row-EXTERNAL-${100 + i}`)
      .locator(`span[title="${name}"]`)
      .evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }))
    // clientWidth 0 이면 잘림 판정이 헛돌아 함께 본다.
    expect(size.client).toBeGreaterThan(0)
    expect(size.scroll).toBeLessThanOrEqual(size.client)
  }
})

test('고르면 상세만 보이고, 「목록으로」로 돌아온다', { tag: ['@layout'] }, async ({ authenticatedPage: page }) => {
  await openContacts(page, 1024)
  await openHelpPanel(page)
  await expect(page.getByTestId('contact-detail')).toBeHidden()

  await page.getByTestId('contact-row-EXTERNAL-100').getByRole('button').first().click()
  await expect(page.getByTestId('contact-detail-external')).toBeVisible()
  await expect(page.getByTestId('contact-list')).toBeHidden()
  await expectFillsPanes(page, 'contact-detail')

  await page.getByRole('button', { name: '목록으로' }).click()
  await expect(page.getByTestId('contact-list')).toBeVisible()
  await expect(page.getByTestId('contact-detail')).toBeHidden()
})

test('1280px 에서 도움말을 열어도 두 칸이다', { tag: ['@layout'] }, async ({ authenticatedPage: page }) => {
  await openContacts(page, 1280)
  const before = await panesWidth(page)
  await openHelpPanel(page)
  // 패널이 자리를 차지한 뒤에 판정한다 — 폭이 줄기 전이면 두 칸은 당연하다.
  await expect.poll(() => panesWidth(page)).toBeLessThan(before)
  expect(await panesWidth(page)).toBeGreaterThanOrEqual(600)

  await expect(page.getByTestId('contact-list')).toBeVisible()
  await expect(page.getByTestId('contact-detail')).toBeVisible()
  await page.getByTestId('contact-row-EXTERNAL-100').getByRole('button').first().click()
  await expect(page.getByTestId('contact-detail-external')).toBeVisible()
  await expect(page.getByTestId('contact-list')).toBeVisible()
  await expect(page.getByTestId('contact-back-to-list')).toHaveCount(0)
})

// jsdom 은 숨긴 칸의 초점을 떨어뜨리지 않아, 초점이 실제로 이어지는지는 브라우저로 본다(WP-3661).
test('키보드로 고르고 돌아와도 초점이 이어진다', { tag: ['@input'] }, async ({ authenticatedPage: page }) => {
  await openContacts(page, 1024)
  await openHelpPanel(page)
  await expect(page.getByTestId('contact-detail')).toBeHidden()
  const rowButton = page.getByTestId('contact-row-EXTERNAL-100').getByRole('button').first()
  const back = page.getByRole('button', { name: '목록으로' })

  await rowButton.press('Enter')
  await expect(back).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(rowButton).toBeFocused()

  // 「목록으로」를 누르지 않고 브라우저 뒤로 가도 같다 — 초점 있던 단추가 사라지는 닫힘이다.
  await page.keyboard.press('Enter')
  await expect(back).toBeFocused()
  await page.goBack()
  await expect(page.getByTestId('contact-detail')).toBeHidden()
  await expect(rowButton).toBeFocused()
})

// 창 폭으로 배치가 휴대폰 꼴로 바뀌는 것은 jsdom 이 흉내 내지 못한다(폭 판정이 파일마다 하나로 고정된다).
test('「목록으로」에 초점을 둔 채 창이 휴대폰 배치로 좁아지면 상세 헤더의 뒤로 단추로 초점이 간다', { tag: ['@input'] }, async ({ authenticatedPage: page }) => {
  await openContacts(page, 1024)
  await openHelpPanel(page)
  await expect(page.getByTestId('contact-detail')).toBeHidden()
  await page.getByTestId('contact-row-EXTERNAL-100').getByRole('button').first().press('Enter')
  await expect(page.getByRole('button', { name: '목록으로' })).toBeFocused()

  await page.setViewportSize({ width: 900, height: 800 })
  await expect(page.getByTestId('contact-back-to-list')).toHaveCount(0)
  await expect(page.getByTestId('contact-back').getByRole('button').first()).toBeFocused()
})
