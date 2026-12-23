// 이슈 템플릿 창의 겹스크롤(WP-3334) — 본문이 스스로 스크롤하는 창이라, 낮은 화면에서 본문 상한이 창 상한을 넘으면
// 창 바깥에도 스크롤이 생겨 저장 단추가 가려진다. 스크롤 높이는 jsdom 이 못 재서 브라우저(@layout)로 본다.
// 창의 폭과 휴대폰 좌우 여백(WP-3311)도 같은 창으로 여기서 잰다.
import type { Page } from '@playwright/test'
import { systemTypes } from '../../factories/issueType.factory'
import { mockApi } from '../../fixtures/api-mock'
import { expect, test } from '../../fixtures/auth.fixture'
import { mockProjectSettings } from '../../fixtures/project-settings-mocks'

/** 프로젝트 설정에서 이슈 템플릿 추가 창을 열고 그 창을 돌려준다. */
async function openTemplateDialog(page: Page) {
  await mockProjectSettings(page)
  await mockApi(page, 'GET', '/api/v1/projects/WP/types', systemTypes())
  await mockApi(page, 'GET', '/api/v1/projects/WP/issue-templates', [])
  await page.goto('/projects/WP/settings')
  await page.getByRole('button', { name: '템플릿 추가' }).click()

  const dialog = page.getByTestId('issue-template-dialog')
  await expect(dialog).toBeVisible()
  return dialog
}

test('이슈 템플릿 추가 창 — 낮은 화면에서 본문만 스크롤하고 창 바깥은 스크롤하지 않는다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await page.setViewportSize({ width: 1280, height: 600 })
  const dialog = await openTemplateDialog(page)
  // 본문이 상한을 넘게 입력 칸을 늘린다 — 안쪽 스크롤이 생긴 상태라야 창 상한과 겨룬다.
  await dialog.locator('textarea').first().evaluate((el) => { el.style.minHeight = '900px' })
  await expect(dialog.getByRole('button', { name: '저장' })).toBeInViewport({ ratio: 1 })
  expect(await dialog.evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(0)
})

for (const { viewport, box } of [
  { viewport: { width: 1280, height: 800 }, box: { x: 304, width: 672 } },
  { viewport: { width: 390, height: 844 }, box: { x: 16, width: 358 } },
]) {
  test(`이슈 템플릿 추가 창 — ${viewport.width}px 에서 폭 ${box.width}px (WP-3311)`, { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await page.setViewportSize(viewport)
    const dialog = await openTemplateDialog(page)
    // 열림 애니메이션(확대)이 끝난 값을 재도록 기다린다.
    await expect
      .poll(async () => {
        const measured = await dialog.boundingBox()
        return measured && { x: Math.round(measured.x), width: Math.round(measured.width) }
      })
      .toEqual(box)
  })
}
