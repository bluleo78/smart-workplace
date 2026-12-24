// 메일 본문 확대(WP-2276) E2E — 확대가 본문 iframe 안에서만 일어나고 페이지·목록·동작 줄·iframe 크기는 그대로인지(@layout).
// 비율 단계·단추 상태·메일 전환 시 100% 초기화·모바일 막대는 vitest(lib/mailZoom.test.ts·pages/mail/mailBodyZoom.test.tsx·mailBodyZoomMobile.test.tsx)가 지킨다.
// 본문 안 `#` 링크를 누른 뒤 상세가 한 번에 닫히는지(WP-3430, @platform)도 여기서 본다 — 같은 본문 iframe 의 실제 브라우저 기록 문제다.
import type { Page } from '@playwright/test'

import { detail, mailAccount, summary } from '../../factories/mail.factory'
import { mockApi } from '../../fixtures/api-mock'
import { expect, test } from '../../fixtures/auth.fixture'
import { historyKey } from '../../fixtures/history'
import { retryOnNavigation } from '../../fixtures/wait'

// 600px 고정 폭 표 + 10px 글씨 — 확대하면 iframe 폭(본문 칸)을 넘어 iframe 안에서 가로 스크롤이 생겨야 한다.
const FIXED_WIDTH_HTML =
  '<table width="600" style="width:600px"><tr><td style="font-size:10px">고정 폭 표 안의 작은 글씨입니다.</td></tr></table>'

test.describe('메일 본문 확대', () => {
  test(
    '확대는 본문 iframe 안에서만 — 페이지·목록·동작 줄·iframe 크기는 그대로, 넘치는 폭은 iframe 안 가로 스크롤',
    { tag: '@layout' },
    async ({ authenticatedPage: page }) => {
      await page.setViewportSize({ width: 1280, height: 800 })
      await mockApi(page, 'GET', '/api/v1/mail/accounts', [mailAccount()])
      await mockApi(page, 'GET', '/api/v1/mail/accounts/1/messages', [summary()])
      await mockApi(page, 'GET', '/api/v1/mail/messages/10', detail({ bodyText: null, bodyHtml: FIXED_WIDTH_HTML }))
      await page.goto('/mail/1')
      await page.getByTestId('mail-row-10').click()

      const iframe = page.getByTestId('mail-body-html')
      await expect(iframe).toBeVisible()
      // WP-2278 확대 막대는 ⋯ 더보기 → 본문 확대로 본문 칸 위에 연다 — 막대가 열린 뒤의 자리를 기준으로 삼는다.
      await page.getByTestId('mail-more').click()
      await page.getByTestId('mail-zoom-menu').click()
      await expect(page.getByTestId('mail-zoom-bar')).toBeVisible()
      const row = page.getByTestId('mail-row-10')
      const replyButton = page.getByRole('button', { name: '답장', exact: true }).first()
      const box = async (loc: typeof iframe) => {
        const b = await loc.boundingBox()
        if (!b) throw new Error('boundingBox 없음')
        return { x: b.x, width: b.width }
      }
      const before = { row: await box(row), actions: await box(replyButton), iframe: await box(iframe) }

      // + 다섯 번 → 150%
      for (let i = 0; i < 5; i++) await page.getByTestId('mail-zoom-in').click()
      await expect(page.getByTestId('mail-zoom-reset')).toHaveText('150%')
      await expect(iframe).toHaveAttribute('srcdoc', /data-mail-zoom/)

      // 페이지 자체는 가로로 밀리지 않는다.
      const pageFits = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
      expect(pageFits).toBe(true)

      // 목록 행·동작 줄·iframe 의 자리와 폭은 확대 전과 같다 — 본문만 커진다.
      expect(await box(row)).toEqual(before.row)
      expect(await box(replyButton)).toEqual(before.actions)
      expect(await box(iframe)).toEqual(before.iframe)

      // 600px x 1.5 = 900px 표가 iframe 폭을 넘어 iframe 문서 안에서 가로 스크롤이 생긴다.
      // srcdoc 를 다시 쓰는 순간 새 문서가 뜰 수 있어 값이 맞을 때까지 다시 잰다.
      // sandbox iframe 은 부모가 문서를 못 만지므로(contentDocument null) frameLocator 로 접근한다.
      const root = page.frameLocator('[data-testid="mail-body-html"]').locator('html')
      await expect
        .poll(() => retryOnNavigation(() => root.evaluate((el) => el.scrollWidth > el.clientWidth)))
        .toBe(true)
    },
  )
})

// WP-3430: 본문 iframe 안 `#` 이동은 브라우저 뒤로 가기 기록에 칸을 쌓는다 — 상세 닫기가 그 칸만 되돌리면 상세가 남는다.
test.describe('메일 본문 안 링크 뒤 상세 닫기', () => {
  const TOC_HTML =
    '<p><a id="a1" href="#s1">1장</a> <a id="a2" href="#s2">2장</a></p><h2 id="s1">1장 제목</h2><div style="height:1500px"></div><h2 id="s2">2장 제목</h2><div style="height:1500px"></div>'

  // 앱의 다른 화면(`/`)에서 앱 안 링크로 메일에 들어가 상세를 열고 본문 링크를 두 번 누른다. 돌아와야 할 목록 항목을 돌려준다.
  async function openDetailAndFollowLinks(page: Page, mailLink: () => Promise<void>) {
    await mockApi(page, 'GET', '/api/v1/mail/accounts', [mailAccount()])
    await mockApi(page, 'GET', '/api/v1/mail/accounts/1/messages', [summary()])
    await mockApi(page, 'GET', '/api/v1/mail/messages/10', detail({ bodyText: null, bodyHtml: TOC_HTML }))
    await page.goto('/')
    await mailLink()
    const row = page.getByTestId('mail-row-10')
    await expect(row).toBeVisible()
    const list = { url: page.url(), key: await historyKey(page) }
    // 키를 못 읽으면 뒤의 「같은 항목」 단언이 undefined 끼리 통과한다.
    expect(list.key).toBeTruthy()
    await row.click()
    const frame = page.frameLocator('[data-testid="mail-body-html"]')
    for (const n of [1, 2]) {
      await frame.locator(`#a${n}`).click()
      await expect.poll(() => retryOnNavigation(() => frame.locator('body').evaluate(() => location.hash))).toBe(`#s${n}`)
    }
    return list
  }

  async function expectDetailClosed(page: Page, list: { url: string; key: string | undefined }) {
    await expect(page.getByTestId('mail-body-html')).toHaveCount(0)
    await expect(page).toHaveURL(list.url)
    await expect.poll(() => historyKey(page)).toBe(list.key)
  }

  test('데스크톱 — 본문 링크 두 번 뒤 Esc 한 번에 상세가 닫힌다', { tag: '@platform' }, async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    const list = await openDetailAndFollowLinks(page, () => page.locator('a[href="/mail"]').filter({ visible: true }).first().click())
    // 데스크톱 상세에는 닫기 단추가 없어 Esc 가 닫기다. 초점이 iframe 안이면 키가 앱에 닿지 않아 ⋯ 더보기로 옮긴 뒤 누른다.
    await page.getByTestId('mail-more').focus()
    await page.keyboard.press('Escape')
    await expectDetailClosed(page, list)
  })

  test('360px — 본문 링크 두 번 뒤 뒤로 단추 한 번에 상세가 닫힌다', { tag: '@platform' }, async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 360, height: 740 })
    const list = await openDetailAndFollowLinks(page, () => page.getByTestId('mobile-tab-mail').click())
    await page.getByTestId('mail-back').getByRole('button', { name: /뒤로/ }).click()
    await expectDetailClosed(page, list)
  })
})
