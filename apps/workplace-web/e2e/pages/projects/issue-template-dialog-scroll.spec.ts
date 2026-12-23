// 이슈 템플릿 창의 겹스크롤(WP-3334) — 본문이 스스로 스크롤하는 창이라, 낮은 화면에서 본문 상한이 창 상한을 넘으면
// 창 바깥에도 스크롤이 생겨 저장 단추가 가려진다. 스크롤 높이는 jsdom 이 못 재서 브라우저(@layout)로 본다.
import { systemTypes } from '../../factories/issueType.factory'
import { mockApi } from '../../fixtures/api-mock'
import { expect, test } from '../../fixtures/auth.fixture'
import { mockProjectSettings } from '../../fixtures/project-settings-mocks'

test('이슈 템플릿 추가 창 — 낮은 화면에서 본문만 스크롤하고 창 바깥은 스크롤하지 않는다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await page.setViewportSize({ width: 1280, height: 600 })
  await mockProjectSettings(page)
  await mockApi(page, 'GET', '/api/v1/projects/WP/types', systemTypes())
  await mockApi(page, 'GET', '/api/v1/projects/WP/issue-templates', [])
  await page.goto('/projects/WP/settings')
  await page.getByRole('button', { name: '템플릿 추가' }).click()

  const dialog = page.getByTestId('issue-template-dialog')
  await expect(dialog).toBeVisible()
  // 본문이 상한을 넘게 입력 칸을 늘린다 — 안쪽 스크롤이 생긴 상태라야 창 상한과 겨룬다.
  await dialog.locator('textarea').first().evaluate((el) => { el.style.minHeight = '900px' })
  await expect(dialog.getByRole('button', { name: '저장' })).toBeInViewport({ ratio: 1 })
  expect(await dialog.evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0)
})
