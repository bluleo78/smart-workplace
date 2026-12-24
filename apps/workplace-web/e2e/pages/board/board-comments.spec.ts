// 댓글을 끈 게시판의 긴 글(WP-3448) — 마지막 댓글을 지워 댓글 영역이 사라져도 초점은 화면 안에 남고 앱 셸이 늘어나지 않는다.
import { createBoardComment, createBoardPostDetail } from '../../../src/test/kits/board/factories'
import { mockApi } from '../../fixtures/api-mock'
import { expect, test } from '../../fixtures/auth.fixture'
import { stubBoard } from './board-mocks'

for (const width of [1440, 390]) {
  test.describe(`${width} 폭 댓글`, () => {
    test.use({ viewport: { width, height: width === 390 ? 844 : 900 }, ...(width === 390 ? { hasTouch: true, isMobile: true } : {}) })

    test('댓글을 끈 긴 글에서 마지막 댓글을 지워도 초점이 화면 안에 있다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
      await stubBoard(page)
      const body = Array.from({ length: 120 }, (_, i) => `${i + 1}번째 문단입니다.`).join('\n\n')
      await mockApi(page, 'GET', '/api/v1/board-posts/101', createBoardPostDetail({ body, commentsEnabled: false }))
      let comments = [createBoardComment({ canDelete: true })]
      await page.route(
        (url) => url.pathname === '/api/v1/board-posts/101/comments',
        (route) => route.fulfill({ json: comments }),
      )
      await page.route(
        (url) => url.pathname === '/api/v1/board-comments/501',
        (route) => {
          comments = []
          return route.fulfill({ status: 204 })
        },
      )
      await page.goto('/board/posts/101')
      await page.getByRole('button', { name: '댓글 삭제' }).press('Enter')
      await page.getByRole('alertdialog').getByRole('button', { name: '삭제' }).press('Enter')

      const gone = page.getByText('댓글이 없습니다', { exact: true })
      await expect(gone).toBeFocused()
      await expect(page.getByRole('heading', { name: /^댓글/ })).toHaveCount(0)
      // sr-only 는 1px 로 잘려 toBeInViewport 의 비율이 늘 0 이라 좌표로 본다.
      const box = await gone.boundingBox()
      if (!box) throw new Error('초점 받은 문장을 재지 못했습니다')
      expect(box.y).toBeGreaterThanOrEqual(0)
      expect(box.y).toBeLessThan(width === 390 ? 844 : 900)
      // 앱 셸(main)이 본문 길이만큼 늘어나면 초점을 따라가는 동작이 머리말까지 밀어 올린다.
      const overflow = await page.locator('main').first().evaluate((el) => el.scrollHeight - el.clientHeight)
      expect(overflow).toBeLessThanOrEqual(1)
    })
  })
}
