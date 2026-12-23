// 이동 창의 폭·넘침·단추 배치 E2E (WP-3315, 백엔드 없이 page.route 모킹) — jsdom 이 못 재는 기하라 브라우저(@layout)로 본다.
import type { Locator, Page } from '@playwright/test'

import { createFolder } from '../../factories/drive.factory'
import { expect, test } from '../../fixtures/auth.fixture'
import { openDriveFileDialog } from '../../fixtures/drive-mock'
import { boxOf } from '../../fixtures/layout'

// 창 폭보다 긴 파일 이름(줄바꿈 지점 없음).
const LONG_NAME = 'Very_Long_Unbroken_File_Name_Without_Any_Spaces_ABCDEFGHIJKLMNOPQRSTUVWXYZ_0123456789.hwpx'

/** 긴 이름 파일의 이동 창을 열고 확대 애니메이션이 끝난 뒤 돌려준다. */
async function openMoveDialog(page: Page): Promise<Locator> {
  const dialog = await openDriveFileDialog(page, LONG_NAME)
  // 확대 중에 재면 폭이 작게 나온다.
  await dialog.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))
  return dialog
}

test.describe('이동 창 배치 (1280px)', () => {
  test.use({ viewport: { width: 1280, height: 800 } })

  // 긴 이름 줄과 닫기 단추·창의 관계는 dialog-title-close.spec.ts 가 지킨다.
  test('창 폭은 448px 이다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    const dialog = await openMoveDialog(page)
    expect(Math.round((await boxOf(dialog)).width)).toBe(448)
  })
})

test.describe('이동 창 배치 (390px)', () => {
  test.use({ viewport: { width: 390, height: 844 } })

  test('창과 문서에 가로 넘침이 없고 단추 두 개의 폭이 같다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    const dialog = await openMoveDialog(page)
    const overflow = await dialog.evaluate((el) => ({
      dialog: el.scrollWidth - el.clientWidth,
      document: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    }))
    expect(overflow.dialog, '창 가로 넘침').toBeLessThanOrEqual(0)
    expect(overflow.document, '문서 가로 넘침').toBeLessThanOrEqual(0)
    const content = await boxOf(dialog)
    expect(content.x, '창 왼쪽').toBeGreaterThanOrEqual(0)
    expect(content.x + content.width, '창 오른쪽').toBeLessThanOrEqual(390)
    const cancel = await boxOf(dialog.getByRole('button', { name: '취소' }))
    const confirm = await boxOf(dialog.getByTestId('folder-picker-confirm'))
    expect(Math.abs(cancel.width - confirm.width), `취소 ${cancel.width} vs 확정 ${confirm.width}`).toBeLessThanOrEqual(1)
  })

  test('깊고 긴 폴더로 들어가도 경로는 한 줄이고 창 높이가 그대로다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    const dialog = await openMoveDialog(page)
    // 어느 위치에서나 긴 이름의 하위 폴더 하나를 돌려준다.
    let nextId = 100
    await page.route(
      (u) => u.pathname === '/api/v1/drive/spaces/1/items',
      (r) => r.fulfill({ json: { folders: [createFolder({ id: ++nextId, name: `아주 긴 이름의 하위 폴더 자료 모음 ${nextId}` })], files: [] } }),
    )
    // 첫 조회는 앞에서 끝났으므로 새 폴더 만들기로 첫 단계에 들어간 뒤 목록을 눌러 내려간다.
    await page.route(
      (u) => u.pathname === '/api/v1/drive/spaces/1/folders',
      (r) => r.fulfill({ json: createFolder({ id: nextId, name: '아주 긴 이름의 첫 번째 폴더 자료 모음' }) }),
    )
    const height = async () => Math.round((await boxOf(dialog)).height)
    const rootHeight = await height()
    await dialog.getByTestId('folder-picker-new').click()
    await dialog.getByTestId('folder-picker-new-input').fill('첫 폴더')
    await dialog.getByTestId('folder-picker-new-input').press('Enter')
    const path = dialog.getByTestId('folder-picker-path')
    for (let depth = 1; depth <= 4; depth++) {
      expect(await height(), `${depth}단계 창 높이`).toBe(rootHeight)
      // 한 줄이면 경로 막대 높이는 공간 상자 하나 높이다.
      const nav = await boxOf(path)
      expect(nav.height, `${depth}단계 경로 높이`).toBeLessThanOrEqual(34)
      const overflow = await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)
      expect(overflow, `${depth}단계 창 가로 넘침`).toBeLessThanOrEqual(0)
      const right = await path.evaluate((el) => el.scrollWidth - el.clientWidth)
      expect(right, `${depth}단계 경로 넘침`).toBeLessThanOrEqual(0)
      if (depth < 4) await dialog.locator('ul').getByRole('button', { name: /하위 폴더 자료 모음/ }).click()
    }
  })
})
