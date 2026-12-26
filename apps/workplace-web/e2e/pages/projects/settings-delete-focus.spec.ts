// 프로젝트 설정의 상태·이슈 유형·구성요소 — 키보드로 지우거나 보관한 뒤, 이슈 템플릿 — 순서를 바꾼 뒤 초점이 목록 가까이에 남는다(WP-3664).
// @input: 사라진 단추의 초점이 body 로 떨어지는 것, 메뉴·확인 창이 닫히며 초점을 되돌리는 순서는 실제 브라우저에서만 끝까지 확인된다.
// 범주의 끝·남은 줄 없음·취소·반복 Enter 분기는 vitest(settingsStatuses·issueComponents 등)가 지킨다.
import type { Page } from '@playwright/test'

import type { IssueTemplateResponse } from '../../../src/types/issueTemplate'
import { createComponent } from '../../factories/component.factory'
import { makeIssueType } from '../../factories/issueType.factory'
import { withCustomStatuses } from '../../factories/projectStatus.factory'
import { expect, test } from '../../fixtures/auth.fixture'
import { mockProjectSettings, mockStatusManagement } from '../../fixtures/project-settings-mocks'
import { gate } from '../../fixtures/wait'

const TYPES_PATH = '/api/v1/projects/WP/types'
const COMPONENTS_PATH = '/api/v1/projects/WP/components'

/** 지울 수 있는 유형 A·B·C 로 설정 화면을 연다. 삭제 뒤의 목록 GET 은 release() 까지 붙잡아 확인 창이 닫힌 뒤에 행이 빠지게 한다. */
async function openTypes(page: Page) {
  let types = ['A', 'B', 'C'].map((name, i) => makeIssueType({ id: i + 1, name }))
  let deleted = false
  const held = gate()
  await mockProjectSettings(page)
  // mockProjectSettings 보다 나중에 등록해 먼저 받는다.
  await page.route((u) => u.pathname.startsWith(TYPES_PATH), async (route) => {
    const request = route.request()
    if (request.method() === 'DELETE') {
      types = types.filter((t) => t.id !== Number(new URL(request.url()).pathname.split('/').pop()))
      deleted = true
      return route.fulfill({ status: 204 })
    }
    if (request.method() !== 'GET') return route.fallback()
    if (deleted) await held.p
    return route.fulfill({ json: types })
  })
  await page.goto('/projects/WP/settings')
  return { release: held.release }
}

test('키보드로 상태를 지우면 초점이 다음 상태의 ⋯ 에 있다(WP-3664)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  await mockProjectSettings(page)
  // 「진행 중」 범주: 진행 중(2) · A(11) · B(12).
  await mockStatusManagement(page, { statuses: withCustomStatuses('A', 'B') })
  await page.goto('/projects/WP/settings')

  await page.getByTestId('status-menu-11').focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('menuitem', { name: '편집' })).toBeFocused()
  for (const name of ['위로 이동', '아래로 이동', '삭제']) {
    await page.keyboard.press('ArrowDown')
    await expect(page.getByRole('menuitem', { name })).toBeFocused()
  }
  await page.keyboard.press('Enter')

  const dialog = page.getByRole('alertdialog')
  const confirm = dialog.getByTestId('status-delete-confirm')
  // 삭제 영향을 받기 전에는 막혀 있어 Tab 이 건너뛴다.
  await expect(confirm).toBeEnabled()
  await page.keyboard.press('Tab')
  await expect(confirm).toBeFocused()
  await page.keyboard.press('Enter')

  // 재조회가 창보다 먼저 끝난다 — 창이 사라진 뒤 초점을 본다.
  await expect(dialog).toHaveCount(0)
  await expect(page.getByTestId('status-row-11')).toHaveCount(0)
  await expect(page.getByTestId('status-menu-12')).toBeFocused()
  await expect(page.locator('body')).not.toBeFocused()
})

test('키보드로 이슈 유형을 지우면 초점이 다음 유형의 삭제 단추에 있고 Tab 이 거기서 이어진다(WP-3664)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  const { release } = await openTypes(page)
  const trigger = page.getByRole('button', { name: 'A 삭제' })
  await trigger.focus()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('alertdialog')
  await expect(dialog).toBeVisible()
  await page.keyboard.press('Tab')
  await expect(dialog.getByRole('button', { name: '삭제' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(dialog).toHaveCount(0)
  await expect(trigger).toBeFocused()

  release()
  await expect(page.getByTestId('issue-type-row-1')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'B 삭제' })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: 'C 편집' })).toBeFocused()
})

test('키보드로 구성요소를 보관하면 초점이 다음 구성요소의 보관 단추에 있다(WP-3664)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  let components = ['A', 'B'].map((name, i) => createComponent({ id: i + 1, name }))
  await mockProjectSettings(page)
  await page.route((u) => u.pathname.startsWith(COMPONENTS_PATH), async (route) => {
    const request = route.request()
    if (request.method() === 'PATCH') {
      const id = Number(new URL(request.url()).pathname.split('/').pop())
      const patch = request.postDataJSON() as { archived: boolean }
      components = components.map((c) => (c.id === id ? { ...c, ...patch } : c))
      return route.fulfill({ json: components.find((c) => c.id === id) })
    }
    if (request.method() !== 'GET') return route.fallback()
    return route.fulfill({ json: components })
  })
  await page.goto('/projects/WP/settings')

  await page.getByRole('button', { name: 'A 보관' }).focus()
  await page.keyboard.press('Enter')

  await expect(page.getByRole('button', { name: 'A 보관' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'B 보관' })).toBeFocused()
})

test('키보드로 템플릿을 내리면 줄이 옮겨 가도 초점이 누른 단추에 남고, 끝에 닿아도 그대로다(WP-3664)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  let templates = ['A', 'B', 'C'].map((name, i): IssueTemplateResponse => ({
    id: i + 1, projectId: 1, typeId: 1, name, body: '', defaultPriority: null, isDefault: false, position: i, labels: [], createdBy: null, viewerCanManage: true,
  }))
  await openTypes(page)
  await page.route((u) => u.pathname.startsWith('/api/v1/projects/WP/issue-templates'), async (route) => {
    const request = route.request()
    if (request.method() === 'PUT') {
      const { ids } = request.postDataJSON() as { ids: number[] }
      templates = ids.map((id, position) => ({ ...templates.find((t) => t.id === id)!, position }))
    }
    return route.fulfill({ json: templates })
  })
  await page.goto('/projects/WP/settings')

  const down = page.getByRole('button', { name: 'A 아래로' })
  const rows = page.locator('[data-issue-template-row]')
  await down.focus()
  for (const at of [1, 2]) {
    await page.keyboard.press('Enter')
    await expect(rows.nth(at)).toHaveAttribute('data-testid', 'issue-template-row-1')
    await expect(down).not.toHaveAttribute('aria-busy')
    await expect(down).toBeFocused()
  }
  await expect(down).toHaveAttribute('aria-disabled', 'true')
})
