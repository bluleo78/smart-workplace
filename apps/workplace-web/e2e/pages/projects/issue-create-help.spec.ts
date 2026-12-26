// 새 이슈 창과 도움말 패널의 배치(WP-3640, @layout) — 창이 도움말 옆으로 비켜서는지와 그 상태에서 검색 칸에 입력되는지를 실제 브라우저에서 본다.
// 내용 유지·버림 확인·모달 표시는 src/pages/projects/issueCreateHelp.test.tsx 화면 테스트가 지킨다.
import { createProject } from '../../factories/project.factory'
import { mockApi } from '../../fixtures/api-mock'
import { expect, test } from '../../fixtures/auth.fixture'
import { mockHelpBundle } from '../../fixtures/help-bundle-mock'
import { measureBox } from '../../fixtures/wait'

test.describe('새 이슈 창 — 도움말과 나란히 (WP-3640)', { tag: '@layout' }, () => {
  for (const viewport of [{ width: 1280, height: 720 }, { width: 1024, height: 768 }]) {
    test(`${viewport.width}×${viewport.height} 에서 「?」를 누르면 창이 도움말 왼쪽에 있고 검색 칸에 입력된다`, async ({ authenticatedPage: page }) => {
      await mockApi(page, 'GET', '/api/v1/projects/WP', createProject({ key: 'WP', name: '프로젝트' }))
      await mockApi(page, 'GET', '/api/v1/home/sessions', { items: [], nextCursor: null })
      await mockHelpBundle(page)
      await page.setViewportSize(viewport)
      await page.goto('/projects/WP')
      await page.getByRole('button', { name: '+ 새 이슈' }).click()
      const dialog = page.getByRole('dialog', { name: '새 이슈' })
      const title = dialog.getByLabel(/^제목/)
      await title.fill('적던 제목')

      await page.getByTestId('help-toggle').click()
      const help = page.getByTestId('help-panel')
      await expect(help).toBeVisible()
      await expect(async () => {
        const box = await measureBox(dialog, 'issue-create-dialog')
        const panel = await measureBox(help, 'help-panel')
        expect(box.x + box.width, '창 오른쪽 ≤ 도움말 왼쪽').toBeLessThanOrEqual(panel.x + 0.5)
      }).toPass()
      // 1024px 는 제목 자리가 모자라 두 단추를 헤더(흐린 막 아래)에 넣는 폭이다 — 창이 열린 동안에는 떠 있어 막 위에서 눌리고, 창의 닫기 단추와 겹치지 않는다.
      await expect(page.locator('[data-ai-header-dock] [data-testid="help-toggle"]')).toHaveCount(0)
      const close = await measureBox(dialog.getByRole('button', { name: '닫기', exact: true }), 'dialog-close')
      const toggle = await measureBox(page.getByTestId('help-toggle'), 'help-toggle')
      expect(toggle.y + toggle.height, '「?」 아래 끝 ≤ 창의 닫기 단추 위 끝').toBeLessThanOrEqual(close.y)

      const search = page.getByTestId('help-search')
      await search.click()
      await search.pressSequentially('위젯')
      await expect(search).toHaveValue('위젯')

      // 도움말을 둔 채 상단 검색을 열고 닫은 뒤 「?」로 도움말을 닫는다 — 어느 누름도 창의 닫기 요청이 되지 않는다.
      await page.getByTestId('global-search-toggle').click()
      await expect(page.getByTestId('global-search')).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('global-search')).toHaveCount(0)
      await page.getByTestId('help-toggle').click()
      await expect(help).toHaveCount(0)
      await expect(title).toHaveValue('적던 제목')
      await expect(page.getByTestId('issue-create-discard-dialog')).toHaveCount(0)

      // 창을 닫으면 단추 자리는 원래 규칙으로 돌아간다.
      await dialog.getByRole('button', { name: '취소' }).click()
      await page.getByTestId('issue-create-discard-confirm').click()
      await expect(dialog).toHaveCount(0)
      await page.getByTestId('help-toggle').click()
      if (viewport.width === 1024) await expect(page.locator('[data-ai-header-dock] [data-testid="help-toggle"]')).toBeAttached()
    })
  }
})

test.describe('새 이슈 창 — 적던 내용을 두고 검색 결과를 고르면 (WP-3640)', { tag: '@input' }, () => {
  test('팔레트가 닫힌 뒤 확인 창이 초점을 받고, 「계속 작성」이면 새 이슈 창으로 돌아온다', async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/projects/WP', createProject({ key: 'WP', name: '프로젝트' }))
    await mockApi(page, 'GET', '/api/v1/projects', {
      content: [createProject({ id: 2, key: 'AP', name: '알파 프로젝트' })], page: 0, size: 100, totalElements: 1, totalPages: 1,
    })
    await page.goto('/projects/WP')
    await page.getByRole('button', { name: '+ 새 이슈' }).click()
    const dialog = page.getByRole('dialog', { name: '새 이슈' })
    const title = dialog.getByLabel(/^제목/)
    await title.fill('적던 제목')

    await page.getByTestId('global-search-toggle').click()
    await page.getByTestId('global-search-input').fill('알파')
    await page.getByRole('option', { name: /알파 프로젝트/ }).click()

    const confirm = page.getByTestId('issue-create-discard-dialog')
    await expect(page.getByTestId('global-search')).toHaveCount(0)
    await expect(page.getByTestId('issue-create-discard-keep')).toBeFocused()
    await expect(page).toHaveURL(/\/projects\/WP(\/|\?|$)/)

    // 누름이 실제로 확인 창 단추에 닿는다(겹침) — 가려져 있으면 Playwright 가 누르지 못한다.
    await page.getByTestId('issue-create-discard-keep').click()
    await expect(confirm).toHaveCount(0)
    await expect(title).toHaveValue('적던 제목')
    await expect.poll(() => dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true)

    // 다시 골라 「버리기」 — 창이 닫히고 그 화면으로 옮긴다.
    await page.getByTestId('global-search-toggle').click()
    await page.getByTestId('global-search-input').fill('알파')
    await page.getByRole('option', { name: /알파 프로젝트/ }).click()
    await page.getByTestId('issue-create-discard-confirm').click()
    await expect(page).toHaveURL(/\/projects\/AP/)
    await expect(page.getByRole('dialog')).toHaveCount(0)
  })
})
