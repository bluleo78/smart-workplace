// 메일 본문 파일 다운로드 링크 E2E(WP-2605) — 격리 iframe(sandbox)에서 누른 링크가 실제 다운로드로 이어지는지(@platform).
// Chrome 은 allow-downloads 없는 sandbox 프레임이 시작한 다운로드를 막는다(링크를 눌러도 download 이벤트가 오지 않는다) — jsdom 은 이를 재현하지 못한다.
import type { Download, Page } from '@playwright/test'

import { detail, mailAccount, summary } from '../../factories/mail.factory'
import { mockApi } from '../../fixtures/api-mock'
import { expect, test } from '../../fixtures/auth.fixture'

test.describe('메일 본문 다운로드 링크', () => {
  async function mockMail(page: Page, bodyHtml: string) {
    await mockApi(page, 'GET', '/api/v1/mail/accounts', [mailAccount()])
    await page.route(
      (url) => url.pathname === '/api/v1/mail/accounts/1/messages',
      (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([summary({ id: 5, subject: '솔루션 도면 전달' })]) }),
    )
    await page.route(
      (url) => url.pathname === '/api/v1/mail/messages/5',
      (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(detail({ id: 5, subject: '솔루션 도면 전달', bodyText: null, bodyHtml, attachments: [] })),
        }),
    )
    // 본문 링크가 가리키는 대용량 파일 — 첨부 응답 헤더로 응답한다. 링크는 새 탭으로 열리므로 page 가 아니라 context 에 건다.
    await page.context().route(
      (url) => url.pathname === '/__dl/big.zip',
      (route) =>
        route.fulfill({
          status: 200,
          headers: { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename="big.zip"' },
          body: 'PK-fake',
        }),
    )
  }

  test('본문 안 파일 링크를 누르면 다운로드가 시작된다', { tag: '@platform' }, async ({ authenticatedPage: page }) => {
    await mockMail(page, '<p>도면입니다.</p><a id="dl" href="/__dl/big.zip">솔루션 도면.zip</a>')
    // 링크는 새 탭(target=_blank)으로 열리므로 본 페이지와 새로 열린 페이지 양쪽의 download 이벤트를 모두 받는다.
    // (막히면 download 이벤트가 오지 않아 테스트가 시간 초과로 실패한다.)
    const outcome = new Promise<Download>((resolve) => {
      page.on('download', resolve)
      page.context().on('page', (popup) => popup.on('download', resolve))
    })
    await page.goto('/mail/1')
    await page.getByText('솔루션 도면 전달').first().click()
    await page.frameLocator('[data-testid="mail-body-html"]').locator('#dl').click()
    const download = await outcome
    expect(download.suggestedFilename()).toBe('big.zip')
  })

  test('본문 안 iframe·object·embed 는 클릭 없이 다운로드되지 않는다', { tag: '@platform' }, async ({ authenticatedPage: page }) => {
    await mockMail(
      page,
      '<p id="ok">본문입니다.</p><iframe src="/__dl/big.zip"></iframe><object data="/__dl/big.zip"></object><embed src="/__dl/big.zip">',
    )
    let downloads = 0
    const count = () => downloads++
    page.on('download', count)
    page.context().on('page', (popup) => popup.on('download', count))
    await page.goto('/mail/1')
    await page.getByText('솔루션 도면 전달').first().click()
    // 본문이 그려진 뒤에 부재를 확인한다.
    await expect(page.frameLocator('[data-testid="mail-body-html"]').locator('#ok')).toBeVisible()
    // 부재 확인이라 불가피한 짧은 대기 — 하위 프레임 다운로드는 문서 로드 직후 비동기로 시작되므로 잠시 지켜본다(WP-82 예외).
    // eslint-disable-next-line playwright/no-wait-for-timeout
    await page.waitForTimeout(1500)
    expect(downloads).toBe(0)
  })
})
