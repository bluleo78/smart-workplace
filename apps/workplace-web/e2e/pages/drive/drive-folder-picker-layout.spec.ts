// 이동 창의 폭·넘침·단추 배치 E2E (WP-3315, 백엔드 없이 page.route 모킹) — jsdom 이 못 재는 기하라 브라우저(@layout)로 본다.
// 꺼진 단추에서 초점이 빠지는 것도 jsdom 이 흉내 내지 못해 여기서 본다(@input, WP-3373).
import type { Locator, Page } from '@playwright/test'

import { createFolder, createSpace, personalSpace } from '../../factories/drive.factory'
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

  test('고른 폴더가 지워져 이동에 실패하면 초점이 「취소」로 가고 이어 누른 Enter 는 옮기지 않는다', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    const dialog = await openMoveDialog(page)
    let gone = false
    let moves = 0
    await page.route(
      (u) => u.pathname === '/api/v1/drive/spaces/1/items' && u.searchParams.get('parentId') === '100',
      (r) => (gone ? r.fulfill({ status: 404, json: { message: '폴더를 찾을 수 없습니다' } }) : r.fulfill({ json: { folders: [], files: [] } })),
    )
    await page.route(
      (u) => u.pathname === '/api/v1/drive/spaces/1/folders',
      (r) => r.fulfill({ json: createFolder({ id: 100, name: '곧 지울 폴더' }) }),
    )
    await page.route(
      (u) => u.pathname === '/api/v1/drive/spaces/1/items/move',
      (r) => {
        moves += 1
        gone = true
        return r.fulfill({ status: 404, json: { message: '폴더를 찾을 수 없습니다' } })
      },
    )
    await dialog.getByTestId('folder-picker-new').click()
    await dialog.getByTestId('folder-picker-new-input').fill('곧 지울 폴더')
    await dialog.getByTestId('folder-picker-new-input').press('Enter')
    const confirm = dialog.getByTestId('folder-picker-confirm')
    await expect(dialog.getByText('폴더 없음')).toBeVisible()
    await confirm.press('Enter')
    await expect(dialog.getByTestId('folder-picker-gone-notice')).toBeVisible()
    await expect(dialog.getByRole('button', { name: '취소' })).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(dialog).toBeHidden()
    expect(moves).toBe(1)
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

  test('긴 이름의 다른 공간을 골라 안내 두 줄이 보여도 가로 넘침이 없고 안내는 목록과 단추 사이다', { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    // 줄바꿈 지점 없는 긴 공간 이름 — 경로의 공간 상자와 안내 첫 줄에 함께 들어간다.
    const spaceName = 'Very_Long_Unbroken_Team_Space_Name_ABCDEFGHIJKLMNOPQRSTUVWXYZ_0123456789'
    await page.route(
      (u) => u.pathname === '/api/v1/drive/spaces/5/items',
      (r) => r.fulfill({ json: { folders: [], files: [] } }),
    )
    await page.route(
      (u) => u.pathname === '/api/v1/drive/spaces/1/items/link-count',
      (r) => r.fulfill({ json: { external: 2, internal: 1 } }),
    )
    const dialog = await openDriveFileDialog(page, LONG_NAME, '이동', {
      spaces: [personalSpace(), createSpace({ id: 5, name: spaceName })],
    })
    await dialog.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))
    await dialog.getByTestId('folder-picker-space-select').click()
    await page.getByRole('option', { name: spaceName }).click()
    const notice = dialog.getByTestId('drive-transfer-notice')
    await expect(notice).toContainText(`「${spaceName}」 멤버가 볼 수 있게 됩니다.`)
    await expect(notice).toContainText('외부 공유 링크 2개, 사내 공유 링크 1개가 끊깁니다.')

    const overflow = await dialog.evaluate((el) => ({
      dialog: el.scrollWidth - el.clientWidth,
      document: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    }))
    expect(overflow.dialog, '창 가로 넘침').toBeLessThanOrEqual(0)
    expect(overflow.document, '문서 가로 넘침').toBeLessThanOrEqual(0)
    const content = await boxOf(dialog)
    const box = await boxOf(notice)
    expect(box.x, '안내 왼쪽').toBeGreaterThanOrEqual(content.x)
    expect(box.x + box.width, '안내 오른쪽').toBeLessThanOrEqual(content.x + content.width)
    const list = await boxOf(dialog.locator('ul'))
    expect(list.y + list.height, '목록 아래 ≤ 안내 위').toBeLessThanOrEqual(box.y)
    for (const button of [dialog.getByRole('button', { name: '취소' }), dialog.getByTestId('folder-picker-confirm')]) {
      expect(box.y + box.height, '안내 아래 ≤ 단추 위').toBeLessThanOrEqual((await boxOf(button)).y)
    }
    // 긴 공간 이름이 있어도 공간 목록은 화면 안에 있고 이름이 잘리지 않는다.
    await dialog.getByTestId('folder-picker-space-select').click()
    const listbox = page.getByRole('listbox')
    const listBox = await boxOf(listbox)
    expect(listBox.x).toBeGreaterThanOrEqual(0)
    expect(listBox.x + listBox.width).toBeLessThanOrEqual(page.viewportSize()!.width)
    const option = listbox.getByRole('option', { name: spaceName })
    expect(await option.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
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
