// 프로젝트 설정에서 저장해도 키보드 초점이 그 단추·선택 상자에 남는다(WP-3552).
// 「연결된 저장소」 저장과 라벨·이슈 유형·프로젝트 필드 추가도 같다(WP-3590).
// 꺼진(disabled) 요소의 초점이 body 로 떨어지는 것은 브라우저만 재현해 E2E 로 본다. 요청 수·잠금 속성은
// src/pages/projects 의 components/StatusSummarySettings·repositorySettings·settingsAddForms 테스트가 지킨다.
import type { Page } from '@playwright/test'

import { createProject } from '../../factories/project.factory'
import { expect, test } from '../../fixtures/auth.fixture'
import { mockProjectSettings } from '../../fixtures/project-settings-mocks'
import { gate } from '../../fixtures/wait'

/**
 * 설정 화면을 열고 PATCH 응답을 붙잡아 둔다 — release() 하면 status 로 응답한다.
 * 성공한 저장은 이후 GET 에도 반영해, 다시 받은 값이 화면을 되돌리지 않게 한다.
 */
async function openSettings(page: Page, status = 200) {
  let project = createProject({ statusSummaryInterval: 'H2' })
  const held = gate()
  await mockProjectSettings(page, undefined, project)
  // mockProjectSettings 보다 나중에 등록해 먼저 받는다.
  await page.route((u) => u.pathname === '/api/v1/projects/WP', async (route) => {
    const request = route.request()
    if (request.method() === 'GET') return route.fulfill({ json: project })
    if (request.method() !== 'PATCH') return route.fallback()
    await held.p
    if (status !== 200) return route.fulfill({ status, json: { status, message: '서버가 저장하지 못했습니다' } })
    project = { ...project, ...(request.postDataJSON() as Partial<typeof project>) }
    return route.fulfill({ json: project })
  })
  await page.goto('/projects/WP/settings')
  return { release: held.release }
}

/** 설명을 고치고 Tab 으로 「저장」에 가 Enter — 기본 정보 폼의 제출 단추를 돌려준다. */
async function saveByKeyboard(page: Page) {
  const description = page.locator('#settings-desc')
  await expect(description).toHaveValue('v1')
  const save = page.locator('form', { has: description }).locator('button[type="submit"]')
  await expect(save).toBeVisible()
  await description.fill('v2')
  await page.keyboard.press('Tab')
  await expect(save).toBeFocused()
  await page.keyboard.press('Enter')
  return save
}

test('저장 중에도, 저장 뒤에도 초점이 「저장」 단추에 남는다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  const { release } = await openSettings(page)
  const save = await saveByKeyboard(page)
  await expect(save).toHaveText('저장 중…')
  await expect(save).toBeFocused()

  release()
  await expect(save).toHaveText('저장')
  await expect(save).toBeFocused()
})

test('저장이 실패해도 초점이 「저장」 단추에 남는다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  const { release } = await openSettings(page, 500)
  const save = await saveByKeyboard(page)
  await expect(save).toHaveText('저장 중…')

  release()
  await expect(page.getByText('서버가 저장하지 못했습니다')).toBeVisible()
  await expect(save).toHaveText('저장')
  await expect(save).toBeFocused()
})

test('상태 요약 간격을 키보드로 골라도 초점이 선택 상자에 남는다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  const { release } = await openSettings(page)
  const interval = page.getByRole('combobox', { name: '상태 요약 간격' })
  await expect(interval).toBeEnabled()
  await interval.focus()
  await page.keyboard.press('Enter')
  // 목록이 열리고 초점이 옮겨진 것을 보고 다음 키를 누른다 — 그 전의 방향키는 버려진다.
  await expect(page.getByRole('option', { name: '2시간' })).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(page.getByRole('option', { name: '4시간' })).toBeFocused()
  await page.keyboard.press('Enter')

  await expect(interval).toHaveAttribute('aria-disabled', 'true')
  await expect(interval).toBeFocused()

  release()
  await expect(interval).not.toHaveAttribute('aria-disabled')
  await expect(interval).toHaveText('4시간')
  await expect(interval).toBeFocused()
})

test('연결된 저장소를 저장해도 초점이 「저장」 단추에 남는다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  const { release } = await openSettings(page)
  const section = page.getByTestId('project-repository')
  await section.getByLabel('저장소 주소').fill('https://github.com/acme/app.git')
  await section.getByLabel('기본 브랜치').focus()
  await page.keyboard.press('Tab')
  const save = section.locator('button[type="submit"]')
  await expect(save).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(save).toHaveText('저장 중…')
  await expect(save).toHaveAttribute('aria-disabled', 'true')
  await expect(save).toHaveAttribute('aria-busy', 'true')
  await expect(save).toBeFocused()

  release()
  // 저장이 끝나면 바뀐 것이 없는 상태가 된다 — 그때도 단추는 꺼지지 않는다.
  await expect(save).toHaveText('저장')
  await expect(save).toHaveAttribute('aria-disabled', 'true')
  await expect(save).not.toHaveAttribute('aria-busy')
  await expect(save).toBeFocused()
})

for (const { title, path, form } of [
  { title: '라벨', path: 'labels', form: 'label-create-form' },
  { title: '이슈 유형', path: 'types', form: 'issue-type-create-form' },
  { title: '프로젝트 필드', path: 'fields', form: 'custom-field-create-form' },
]) {
  test(`${title} 추가 — 저장 중에도, 추가한 뒤에도 초점이 단추에 남는다`, { tag: '@input' }, async ({ authenticatedPage: page }) => {
    const held = gate()
    await openSettings(page)
    await page.route((u) => u.pathname === `/api/v1/projects/WP/${path}`, async (route) => {
      if (route.request().method() !== 'POST') return route.fallback()
      await held.p
      return route.fulfill({ json: {} })
    })
    const view = page.getByTestId(form)
    const name = view.getByLabel('이름')
    await name.fill('새 항목')
    const add = view.getByRole('button', { name: `${title} 추가` })
    await add.focus()
    await page.keyboard.press('Enter')
    await expect(add).toHaveAttribute('aria-busy', 'true')
    await expect(add).toBeFocused()

    held.release()
    await expect(name).toHaveValue('')
    await expect(add).not.toHaveAttribute('aria-busy')
    await expect(add).toBeFocused()
  })
}
