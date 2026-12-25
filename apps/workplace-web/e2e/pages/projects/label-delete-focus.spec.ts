// 프로젝트 설정 「라벨」 — 키보드로 지운 뒤 초점이 목록 가까이에 남는다(WP-3553).
// @input: 사라진 단추의 초점이 body 로 떨어지는 것과 그 뒤의 Tab 순서는 실제 브라우저에서만 끝까지 확인된다.
// 다음·앞 라벨, 이름 칸, 손댈 수 없는 행, 실패(500) 분기는 src/pages/projects/labels.test.tsx 가 지킨다.
import type { Page } from '@playwright/test'

import { createLabel } from '../../factories/label.factory'
import { expect, test } from '../../fixtures/auth.fixture'
import { mockProjectSettings } from '../../fixtures/project-settings-mocks'
import { gate } from '../../fixtures/wait'

const LABELS_PATH = '/api/v1/projects/WP/labels'

/**
 * 라벨(기본 A·B·C)로 설정 화면을 연다. POST 는 addHeld 를 풀 때까지 붙잡았다가 목록에 더하고, DELETE 는 목록에서 빼고, 그 뒤의 목록 GET 은 release() 까지 붙잡는다 —
 * 확인 창이 완전히 닫힌 뒤에 행이 빠지는 순서를 시간이 아니라 상태로 만든다.
 */
async function openSettings(page: Page, names = ['A', 'B', 'C']) {
  let labels = names.map((name, i) => createLabel({ id: i + 1, name, viewerCanManage: true }))
  let deleted = false
  const held = gate()
  const addHeld = gate()
  await mockProjectSettings(page)
  // mockProjectSettings 보다 나중에 등록해 먼저 받는다.
  await page.route((u) => u.pathname.startsWith(LABELS_PATH), async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (path.endsWith('/issue-count')) return route.fulfill({ json: { count: 0 } })
    if (request.method() === 'DELETE') {
      labels = labels.filter((l) => l.id !== Number(path.split('/').pop()))
      deleted = true
      return route.fulfill({ status: 204 })
    }
    if (request.method() === 'POST') {
      await addHeld.p
      const { name } = request.postDataJSON() as { name: string }
      const created = createLabel({ id: 99, name, viewerCanManage: true })
      labels = [...labels, created]
      return route.fulfill({ status: 201, json: created })
    }
    if (request.method() !== 'GET') return route.fallback()
    if (deleted) await held.p
    return route.fulfill({ json: labels })
  })
  await page.goto('/projects/WP/settings')
  return { release: held.release, releaseAdd: addHeld.release }
}

/** 「A 삭제」에서 Enter → 확인 창의 「삭제」까지 Tab → Enter. 창이 닫히고 초점이 연 단추로 돌아올 때까지 기다린다. */
async function deleteFirstByKeyboard(page: Page) {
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
}

test('키보드로 라벨을 지우면 초점이 다음 라벨의 삭제 단추에 있고 Tab 이 거기서 이어진다(WP-3553)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  const { release } = await openSettings(page)
  await deleteFirstByKeyboard(page)

  release()
  await expect(page.getByTestId('label-row-1')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'B 삭제' })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: 'C 편집' })).toBeFocused()
})

test('라벨이 빠지기 전에 이름 칸으로 옮겼으면 초점을 빼앗지 않는다(WP-3553)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  const { release } = await openSettings(page)
  await deleteFirstByKeyboard(page)

  const nameInput = page.getByTestId('label-create-form').getByLabel('이름')
  await nameInput.focus()
  release()
  await expect(page.getByTestId('label-row-1')).toHaveCount(0)
  await expect(nameInput).toBeFocused()
})

// 마지막 라벨을 지우면 초점은 「이름」 칸에 온다. 이어 추가할 때 「추가」 단추가 잠기며 초점이 body 로 가도,
// 지워진 「삭제」 단추의 옛 기억으로 새 라벨의 「삭제」에 초점을 주면 안 된다(다음 Enter 가 삭제 확인 창을 연다).
test('마지막 라벨을 지운 뒤 새 라벨을 추가해도 초점이 새 라벨의 삭제 단추로 튀지 않는다(WP-3553)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  const { release, releaseAdd } = await openSettings(page, ['A'])
  await deleteFirstByKeyboard(page)
  release()
  const form = page.getByTestId('label-create-form')
  const nameInput = form.getByLabel('이름')
  await expect(nameInput).toBeFocused()

  await nameInput.fill('새라벨')
  const add = form.getByRole('button', { name: '라벨 추가' })
  await add.focus()
  await page.keyboard.press('Enter')
  // 응답을 붙잡은 동안 단추가 잠긴 것을 확인한 뒤 푼다.
  await expect(add).toBeDisabled()
  releaseAdd()
  const newDelete = page.getByRole('button', { name: '새라벨 삭제' })
  await expect(newDelete).toBeVisible()
  await expect(newDelete).not.toBeFocused()
})
