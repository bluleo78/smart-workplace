// 결재 화면의 가로 넘침(WP-3194) — 결재함 목록과 5단계 결재란 문서가 1440·390 폭에서 문서를 가로로 밀지 않고,
// 390 에서 처리 단추 줄(sticky bottom-0)이 화면 안에 보인다.
import { expect, test } from '../../fixtures/auth.fixture'
import { expectBodyNoHorizontalOverflow, expectNoHorizontalOverflow } from '../../fixtures/mobile.fixture'
import { LONG_TITLE, stubApproval } from './approval-mocks'

for (const width of [1440, 390]) {
  test.describe(`${width} 폭`, () => {
    test.use({ viewport: { width, height: width === 390 ? 844 : 900 }, ...(width === 390 ? { hasTouch: true, isMobile: true } : {}) })

    test('결재함 목록이 가로로 넘치지 않는다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
      await stubApproval(page)
      await page.goto('/approval/pending')
      await expect(page.getByRole('link', { name: LONG_TITLE })).toBeVisible()
      await expectNoHorizontalOverflow(page)
      await expectBodyNoHorizontalOverflow(page)
      await page.screenshot({ path: `test-results/tc/approval/list-${width}.png` })
    })

    test('5단계 결재란 문서가 가로로 넘치지 않는다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
      await stubApproval(page)
      await page.goto('/approval/documents/1?box=pending')
      await expect(page.getByRole('heading', { name: LONG_TITLE })).toBeVisible()
      await expect(page.getByRole('table', { name: '결재란' })).toBeVisible()
      await expectNoHorizontalOverflow(page)
      await expectBodyNoHorizontalOverflow(page)
      await page.screenshot({ path: `test-results/tc/approval/document-${width}.png` })

      if (width === 390) {
        // 단추 줄은 문서 맨 끝이 아니라 화면 아래에 붙어 있어야 한다 — 아래 끝이 뷰포트 안.
        const box = await page.getByRole('button', { name: '승인', exact: true }).boundingBox()
        expect(box).not.toBeNull()
        expect(box!.y + box!.height).toBeLessThanOrEqual(844)
      }
    })
  })
}
