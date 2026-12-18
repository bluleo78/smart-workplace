// 메일 크게 보기(WP-2277) E2E — 주소·aria·Esc 는 mailFullView.test.tsx 가 지킨다.
// 여기서는 jsdom 이 못 재는 기하만 본다: 상세가 앱 레일 바로 옆까지 넓어지는지, 목록·트리가 실제로 안 보이는지,
// 폭 고정(600px) 표 메일이 넓은 칸에서 가로로 넘치지 않는지.
import { detail, mailAccount, summary } from '../../factories/mail.factory'
import { mockApi } from '../../fixtures/api-mock'
import { expect, test } from '../../fixtures/auth.fixture'

// 600px 고정 폭 표 — 크게 보기로 칸이 넓어져도 본문이 잘리거나 가로 스크롤이 생기면 안 된다.
const TABLE_HTML =
  '<html><body><table width="600" style="width:600px"><tr><td>고정 폭 표 본문</td></tr></table></body></html>'

test.describe('메일 크게 보기', () => {
  test(
    '켜면 상세가 레일 옆까지 넓어지고 목록·트리가 숨으며 본문이 넘치지 않는다',
    { tag: '@layout' },
    async ({ authenticatedPage: page }) => {
      await page.setViewportSize({ width: 1280, height: 800 })
      await mockApi(page, 'GET', '/api/v1/mail/accounts', [mailAccount()])
      await mockApi(page, 'GET', '/api/v1/mail/accounts/1/messages', [summary()])
      await mockApi(page, 'GET', '/api/v1/mail/messages/10', detail({ bodyText: null, bodyHtml: TABLE_HTML }))

      await page.goto('/mail/1?messageId=10')
      const pane = page.getByTestId('mail-detail-pane')
      await expect(pane).toBeVisible()
      await expect(page.getByTestId('mail-list')).toBeVisible()
      await expect(page.getByTestId('mail-sidebar')).toBeVisible()
      const before = await pane.boundingBox()

      await page.getByTestId('mail-full-view-toggle').click()
      await expect(page).toHaveURL(/view=full/)
      await expect(page.getByTestId('mail-list')).toBeHidden()
      await expect(page.getByTestId('mail-sidebar')).toBeHidden()

      // 상세 왼쪽 끝이 앱 레일 오른쪽 끝(+1px 오차) 안에 붙는다.
      const rail = await page.getByTestId('app-rail').boundingBox()
      await expect
        .poll(async () => (await pane.boundingBox())?.x ?? 9999)
        .toBeLessThanOrEqual(rail!.x + rail!.width + 1)
      const after = await pane.boundingBox()
      expect(after!.width).toBeGreaterThan(before!.width)

      // 본문 iframe 문서가 가로로 넘치지 않는다.
      const overflow = await page
        .frameLocator('[data-testid=mail-body-html]')
        .locator('html')
        .evaluate((el) => el.scrollWidth - el.clientWidth)
      expect(overflow).toBeLessThanOrEqual(0)

      // 다시 누르면 목록·트리가 돌아온다.
      await page.getByTestId('mail-full-view-toggle').click()
      await expect(page.getByTestId('mail-list')).toBeVisible()
      await expect(page.getByTestId('mail-sidebar')).toBeVisible()
    },
  )
})
