// 게시판 배선과 실제 브라우저 입력(WP-3158). 목록·상세·편집기의 내용과 분기는 src/pages/board/*.test.tsx 가 지킨다.
import { expect, test } from '../../fixtures/auth.fixture'
import { LONG_TITLE, stubBoard } from './board-mocks'

test('레일의 게시판 → 첫 게시판 목록 → 글', { tag: '@wiring' }, async ({ authenticatedPage: page }) => {
  await stubBoard(page)
  await page.goto('/')
  await page.getByTestId('rail-link-/board').click()
  await expect(page).toHaveURL(/\/board\/1$/)
  await expect(page.getByRole('table', { name: '게시글 목록' }).getByRole('row')).toHaveCount(4)
  await page.getByRole('link', { name: LONG_TITLE }).click()
  await expect(page).toHaveURL(/\/board\/posts\/101$/)
  await expect(page.getByRole('heading', { level: 1, name: LONG_TITLE })).toBeVisible()
  await expect(page).toHaveTitle(`${LONG_TITLE} · 게시판 · Gen:iA Works`)
})

// jsdom 은 브라우저의 뒤로 가기(실제 히스토리와 popstate 순서)를 그대로 재현하지 못한다.
test('쓰던 글이 있으면 브라우저 뒤로 가기가 묻고, 계속 쓰면 남고 버리면 목록으로 간다', { tag: '@input' }, async ({
  authenticatedPage: page,
}) => {
  await stubBoard(page)
  await page.goto('/board/1')
  await page.getByRole('complementary', { name: '게시판 사이드바' }).getByRole('link', { name: '글쓰기' }).click()
  // 편집기 청크를 받기 전에는 목록의 「제목·내용·작성자」 칸이 남아 있다 — 이름을 정확히 짚는다.
  const title = page.getByLabel('제목', { exact: true })
  await title.fill('쓰던 제목')
  const confirm = page.getByRole('alertdialog', { name: '저장하지 않은 내용을 버릴까요?' })

  await page.goBack()
  await confirm.getByRole('button', { name: '계속 쓰기' }).click()
  await expect(page).toHaveURL(/\/board\/1\/write$/)
  await expect(title).toHaveValue('쓰던 제목')

  // 한 번 더 눌러도 다시 묻는다.
  await page.goBack()
  await confirm.getByRole('button', { name: '버리고 나가기' }).click()
  await expect(page).toHaveURL(/\/board\/1$/)
  await expect(page.getByRole('table', { name: '게시글 목록' })).toBeVisible()
})
