// 드라이브 사이드바의 긴 공간 이름 배치 E2E (WP-3645) — 백엔드 없이 page.route 모킹.
// 띄어쓰기 없는 긴 이름이 링크 폭을 넓혀 잘리고 ⋯ 와 겹치는지는 실제 배치(폭·겹침·줄바꿈)를 재야 알 수 있어 브라우저가 필요하다(@layout).
import type { Page } from '@playwright/test'

import { createSpace, personalSpace } from '../../factories/drive.factory'
import { expect, test } from '../../fixtures/auth.fixture'
import { stubDriveFiles } from '../../fixtures/drive-mock'
import { measureBox } from '../../fixtures/wait'

// 개인 공간(⋯ 없음) + 짧은 이름 · 띄어쓰기 없는 긴 이름 · 띄어쓰기와 긴 덩어리가 섞인 이름의 팀 공간.
const spaces = [
  personalSpace(), // id 99, 「내 드라이브」 — ⋯ 없음
  createSpace({ id: 1, name: '디자인' }),
  createSpace({ id: 2, name: 'Global_Marketing_Operations_Archive_2026_Q4_Final' }),
  createSpace({ id: 3, name: '운영팀 2026_Q4_Operations_Report_Archive_Final 보관' }),
]

// 공간 목록·쿼터·항목 모킹 — /drive 는 개인 공간(99)으로 열린다.
const mockDrive = (page: Page) => stubDriveFiles(page, [], { spaces, spaceId: 99 })

// 모든 행의 링크는 목록 폭을 넘지 않고, 팀 공간 이름은 ⋯ 앞에서 끝나며, 긴 이름은 여러 줄로 다 보인다.
async function expectNamesWrapInside(page: Page) {
  const list = page.getByTestId('drive-space-list')
  const link = (id: number) => list.locator(`a[href="/drive/spaces/${id}"]`)
  const name = (id: number) => link(id).locator('span')

  await expect(async () => {
    const listBox = await measureBox(list, '공간 목록')
    for (const id of [99, 1, 2, 3]) {
      const linkBox = await measureBox(link(id), `링크 ${id}`)
      expect(Math.abs(linkBox.width - listBox.width), `링크 ${id} 폭`).toBeLessThanOrEqual(1)
    }
    for (const id of [1, 2, 3]) {
      const nameBox = await measureBox(name(id), `이름 ${id}`)
      const menuBox = await measureBox(page.getByTestId(`drive-space-menu-${id}`), `⋯ ${id}`)
      expect(nameBox.x + nameBox.width, `이름 ${id} 와 ⋯ 겹침`).toBeLessThanOrEqual(menuBox.x)
    }
    const shortNameBox = await measureBox(name(1), '짧은 이름')
    for (const id of [2, 3]) {
      const longNameBox = await measureBox(name(id), `긴 이름 ${id}`)
      expect(longNameBox.height, `이름 ${id} 줄바꿈`).toBeGreaterThan(shortNameBox.height * 1.5)
    }
  }).toPass()

  // 목록이 가로로 넘치지 않는다.
  expect(await list.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
}

test('긴 공간 이름은 사이드바 폭 안에서 줄바꿈되고 ⋯ 와 겹치지 않는다 (WP-3645)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await mockDrive(page)
  await page.goto('/drive')
  await expectNamesWrapInside(page)
})

// 터치 태블릿(pointer: coarse)은 ⋯ 가 상시 44px 라 이름 자리가 더 좁다.
test.describe('드라이브 긴 공간 이름 — 터치 태블릿', () => {
  test.use({ viewport: { width: 1180, height: 820 }, hasTouch: true, isMobile: true })

  test('터치 태블릿에서도 긴 공간 이름은 줄바꿈되고 ⋯ 와 겹치지 않는다 (WP-3645)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await mockDrive(page)
    await page.goto('/drive')
    expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true)
    await expectNamesWrapInside(page)
  })
})
