// 휴대폰 폭(390px)의 드라이브 「Microsoft 365」 라이브러리(WP-2992) — 긴 파일 이름·수정한 사람이 행을 가로로 넘치게 하지 않고,
// 메타 줄이 한 줄로 말줄임 되며 ⋯ 단추가 화면 안에 남는지는 jsdom 이 폭을 잴 수 없어 브라우저에서 본다(@layout).
// 사이드바 「Microsoft 365」 묶음의 긴 이름 줄바꿈·머리 줄 높이(WP-3313)도 여기서 본다.
// 정리(WP-3356)의 머리 줄 ⋯ 메뉴·행 메뉴·창 셋(새 폴더·이름 변경·삭제)이 390px 안에 드는지도 여기서 본다.
// 이동·복사 창과 복사의 라이브러리 고르기 목록(WP-3357)도 여기서 본다.
// 목록 동작은 src/pages/drive/driveM365.test.tsx, 사이드바 → 화면 배선은 e2e/pages/drive/drive-m365.spec.ts.
import type { Locator, Page } from '@playwright/test'

import { personalSpace } from '../../factories/drive.factory'
import { m365Libraries, sharePointFolder, sharePointItem } from '../../factories/m365Drive.factory'
import { json } from '../../fixtures/mobile-chat'
import { expect, expectNoHorizontalOverflow, test } from '../../fixtures/mobile.fixture'
import { boxOf } from '../../fixtures/layout'

test.use({ viewport: { width: 390, height: 844 } })

const LONG_NAME = '2026년 하반기 전사 사업계획 및 예산 편성안 최종 검토본(경영지원팀 취합).docx'
// 사이드바 줄이 두 줄 이상이 되도록 긴 사이트 이름.
const LONG_SITE = '2026년 하반기 전사 사업계획 및 예산 편성 위원회 공동 작업용 문서 보관 사이트'
const LONG_PERSON = '김민준(경영지원팀 사업계획 총괄 책임자 겸 예산 편성 위원회 간사)'

// 띄어 쓸 곳이 없는 이름 — 한글·공백이 섞인 이름은 저절로 접혀 넘침을 드러내지 못한다(WP-3356).
const UNBROKEN_NAME = `FY2026_H2_company_wide_business_plan_and_budget_${'revision_'.repeat(6)}final.docx`

/** 글자가 몇 줄로 그려지는지 — 아이콘은 빼고 텍스트 노드만 잰다(메뉴 항목은 최소 높이가 44px 라 높이로는 가를 수 없다). */
const textLines = (target: Locator) =>
  target.evaluate((el) => {
    const tops = new Set<number>()
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent?.trim()) continue
      const range = document.createRange()
      range.selectNodeContents(node)
      for (const r of range.getClientRects()) tops.add(Math.round(r.top))
    }
    return tops.size
  })

/** 메뉴가 화면 가로(0~390) 안에 있고 항목 이름이 차례대로이며 각각 한 줄인지. */
async function expectMenuFits(menu: Locator, names: string[]) {
  const items = menu.getByRole('menuitem')
  await expect(items).toHaveText(names)
  for (const item of await items.all()) expect(await textLines(item), await item.innerText()).toBe(1)
  const box = await boxOf(menu)
  expect(box.x).toBeGreaterThanOrEqual(0)
  expect(box.x + box.width).toBeLessThanOrEqual(390)
}

/** 창과 문서가 가로로 넘치지 않고 창의 단추가 화면 안에 온전히 있는지. */
async function expectDialogFits(page: Page, dialog: Locator, buttons: string[]) {
  await expect(dialog).toBeVisible()
  const [scrollWidth, clientWidth] = await dialog.evaluate((n) => [n.scrollWidth, n.clientWidth])
  expect(scrollWidth).toBeLessThanOrEqual(clientWidth)
  for (const name of buttons) {
    await expect(dialog.getByRole('button', { name, exact: true })).toBeInViewport({ ratio: 1 })
  }
  await expectNoHorizontalOverflow(page)
}

test.describe('드라이브 Microsoft 365 — 휴대폰 폭 @layout', () => {
  test('긴 이름·긴 수정한 사람도 행이 넘치지 않고 메타는 한 줄이며 ⋯ 는 화면 안에 있다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await page.route((u) => u.pathname === '/api/v1/drive/m365/libraries', (r) => r.fulfill(json(m365Libraries())))
    const folder = sharePointFolder({
      items: [sharePointItem({ id: 'X1', name: LONG_NAME, lastModifiedBy: LONG_PERSON })],
    })
    await page.route((u) => u.pathname === '/api/v1/drive/m365/drives/b!t1/children', (r) => r.fulfill(json(folder)))
    await page.goto('/drive/m365/drives/b!t1')

    const list = page.getByTestId('drive-m365-list')
    const row = page.getByTestId('drive-m365-row-X1')
    const meta = page.getByTestId('drive-m365-meta-X1')
    await expect(row).toBeVisible()
    await expectNoHorizontalOverflow(page)

    // 목록·행이 자기 폭 안에 든다.
    for (const el of [list, row]) {
      const [scrollWidth, clientWidth] = await el.evaluate((n) => [n.scrollWidth, n.clientWidth])
      expect(scrollWidth).toBeLessThanOrEqual(clientWidth)
    }

    // 메타 줄은 한 줄 — 높이가 line-height 의 1.5배 미만(말줄임이 줄바꿈을 막는다).
    const lineHeight = await meta.evaluate((n) => parseFloat(getComputedStyle(n).lineHeight))
    expect((await boxOf(meta)).height).toBeLessThan(lineHeight * 1.5)

    // ⋯ 단추가 뷰포트 안.
    const menu = await boxOf(page.getByTestId('drive-m365-menu-X1'))
    expect(menu.x + menu.width).toBeLessThanOrEqual(390)
  })

  test('Office 편집은 목록 줄에 없고 ⋯ 메뉴와 미리 보기 하단 칸에서 화면 안에 보인다(WP-3355)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await page.route((u) => u.pathname === '/api/v1/drive/m365/libraries', (r) => r.fulfill(json(m365Libraries())))
    const folder = sharePointFolder({ items: [sharePointItem({ id: 'X1', name: LONG_NAME, lastModifiedBy: LONG_PERSON })] })
    await page.route((u) => u.pathname === '/api/v1/drive/m365/drives/b!t1/children', (r) => r.fulfill(json(folder)))
    // 내용은 이 판정과 무관하다 — 미리 보기 창과 바만 있으면 된다.
    await page.route((u) => u.pathname === '/api/v1/drive/m365/drives/b!t1/items/X1/content', (r) => r.fulfill({ ...json({}), status: 500 }))
    await page.goto('/drive/m365/drives/b!t1')

    await expect(page.getByTestId('drive-m365-row-X1')).toBeVisible()
    await expect(page.getByTestId('drive-m365-edit-X1')).toBeHidden()

    await page.getByTestId('drive-m365-menu-X1').click()
    for (const name of ['Office에서 편집', 'SharePoint에서 열기']) {
      const item = page.getByRole('menuitem', { name })
      // 한 줄 — 글자가 두 줄이 되면 line-height 두 배를 넘는다.
      const lineHeight = await item.evaluate((n) => parseFloat(getComputedStyle(n).lineHeight))
      expect((await boxOf(item)).height, name).toBeLessThan(lineHeight * 2)
    }
    const menu = await boxOf(page.getByRole('menu'))
    expect(menu.x).toBeGreaterThanOrEqual(0)
    expect(menu.x + menu.width).toBeLessThanOrEqual(390)
    await page.keyboard.press('Escape')

    await page.getByRole('button', { name: LONG_NAME, exact: true }).click()
    const slot = page.getByTestId('viewer-slot-edit')
    await expect(slot).toBeInViewport({ ratio: 1 })
    await expectNoHorizontalOverflow(page)
  })

  test('업로드 확인 창은 겹친 파일이 20개여도 가로로 넘치지 않고 목록만 스크롤하며 단추가 화면 안에 있다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    const names = Array.from({ length: 20 }, (_, i) => `${i + 1}-${LONG_NAME}`)
    await page.route((u) => u.pathname === '/api/v1/drive/m365/libraries', (r) => r.fulfill(json(m365Libraries())))
    await page.route((u) => u.pathname === '/api/v1/drive/m365/drives/b!t1/children', (r) => r.fulfill(json(sharePointFolder())))
    await page.route(
      (u) => u.pathname === '/api/v1/drive/m365/drives/b!t1/upload-checks',
      (r) => r.fulfill(json({ conflicts: names.map((name, i) => ({ name, item: sharePointItem({ id: `E${i}`, name, lastModifiedBy: LONG_PERSON }) })) })),
    )
    await page.goto('/drive/m365/drives/b!t1')

    await expect(page.getByTestId('drive-m365-empty')).toBeVisible()
    // 모바일은 헤더 ⋯ 메뉴의 「업로드」로 고른다 — 메뉴가 닫혀도 파일 입력이 남아 고른 파일이 전해져야 한다.
    await page.getByTestId('mobile-header-more').click()
    const chooser = page.waitForEvent('filechooser')
    await page.getByRole('menuitem', { name: '업로드' }).click()
    await (await chooser).setFiles(names.map((name) => ({ name, mimeType: 'text/plain', buffer: Buffer.from('x') })))
    const dialog = page.getByRole('dialog', { name: '같은 이름의 파일 20개' })
    await expect(dialog).toBeVisible()

    // 창·목록 모두 가로로 넘치지 않는다.
    const list = page.getByTestId('drive-m365-conflict-list')
    for (const el of [dialog, list]) {
      const [scrollWidth, clientWidth] = await el.evaluate((n) => [n.scrollWidth, n.clientWidth])
      expect(scrollWidth).toBeLessThanOrEqual(clientWidth)
    }
    // 창은 스크롤하지 않고 목록만 스크롤한다.
    const [dialogScroll, dialogClient] = await dialog.evaluate((n) => [n.scrollHeight, n.clientHeight])
    expect(dialogScroll).toBeLessThanOrEqual(dialogClient)
    const [listScroll, listClient] = await list.evaluate((n) => [n.scrollHeight, n.clientHeight])
    expect(listScroll).toBeGreaterThan(listClient)

    // 마지막 줄까지 내려도 단추는 화면 안에 그대로다.
    await list.evaluate((n) => n.scrollTo(0, n.scrollHeight))
    for (const name of ['파일 20개 업로드', '취소']) {
      await expect(dialog.getByRole('button', { name })).toBeInViewport({ ratio: 1 })
    }

    // 닫으면 초점은 목록 영역으로 — 「업로드」 단추는 닫힌 ⋯ 메뉴 안이라 초점을 받지 못한다.
    await dialog.getByRole('button', { name: '취소' }).click()
    await expect(page.getByTestId('drive-m365-dropzone')).toBeFocused()
  })

  test('정리의 머리 줄 ⋯ 메뉴·행 메뉴와 새 폴더·이름 변경·삭제 창이 화면 안에 든다(WP-3356)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await page.route((u) => u.pathname === '/api/v1/drive/m365/libraries', (r) => r.fulfill(json(m365Libraries())))
    const folder = sharePointFolder({ items: [sharePointItem({ id: 'X1', name: UNBROKEN_NAME, lastModifiedBy: LONG_PERSON })] })
    await page.route((u) => u.pathname === '/api/v1/drive/m365/drives/b!t1/children', (r) => r.fulfill(json(folder)))
    await page.goto('/drive/m365/drives/b!t1')
    await expect(page.getByTestId('drive-m365-row-X1')).toBeVisible()
    await expectNoHorizontalOverflow(page)

    // 머리 줄 ⋯ 메뉴 → 새 폴더 창.
    await page.getByTestId('mobile-header-more').click()
    await expectMenuFits(page.getByTestId('mobile-header-more-menu'), ['새 폴더', '업로드', 'SharePoint에서 열기'])
    await page.getByTestId('drive-m365-new-folder').click()
    const create = page.getByRole('dialog', { name: '새 폴더' })
    await create.getByTestId('folder-name-input').fill(UNBROKEN_NAME)
    await expectDialogFits(page, create, ['취소', '만들기'])
    await create.getByRole('button', { name: '취소' }).click()
    await expect(create).toHaveCount(0)

    // 행 ⋯ 메뉴 → 이름 변경 창.
    const rowMenu = page.getByTestId('drive-m365-menu-X1')
    await rowMenu.click()
    await expectMenuFits(page.getByRole('menu'), [
      'Office에서 편집',
      '다운로드',
      '링크 복사',
      '채팅·이슈로 보내기',
      '이름 변경',
      '이동',
      '복사',
      'SharePoint에서 열기',
      '삭제',
    ])
    await page.getByRole('menuitem', { name: '이름 변경' }).click()
    const rename = page.getByRole('dialog', { name: '파일 이름 변경' })
    await expectDialogFits(page, rename, ['취소', '이름 변경'])
    await rename.getByRole('button', { name: '취소' }).click()
    await expect(rename).toHaveCount(0)

    // 행 ⋯ 메뉴 → 삭제 창.
    await rowMenu.click()
    await page.getByRole('menuitem', { name: '삭제' }).click()
    await expectDialogFits(page, page.getByTestId('drive-m365-delete-dialog'), ['취소', '삭제'])
  })

  test('이동·복사 창과 라이브러리 고르기 목록이 화면 안에 들고 확정 단추가 보인다(WP-3357)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    const [account] = m365Libraries().accounts
    // 띄어 쓸 곳이 없는 긴 라이브러리 이름 — ▾ 목록과 공간 상자의 넘침이 드러난다.
    const site = {
      id: 'site-1',
      name: UNBROKEN_NAME,
      webUrl: 'https://contoso.sharepoint.com/sites/long',
      libraries: [{ driveId: 'b!s1', name: 'Documents', webUrl: 'https://contoso.sharepoint.com/sites/long/docs' }],
    }
    await page.route(
      (u) => u.pathname === '/api/v1/drive/m365/libraries',
      (r) => r.fulfill(json(m365Libraries({ accounts: [{ ...account, sites: [site] }] }))),
    )
    const folder = sharePointFolder({
      items: [
        sharePointItem({ id: 'F1', name: UNBROKEN_NAME, folder: true, childCount: 0, size: null, mimeType: null }),
        sharePointItem({ id: 'X1', name: UNBROKEN_NAME, lastModifiedBy: LONG_PERSON }),
      ],
    })
    await page.route((u) => /\/drive\/m365\/drives\/[^/]+\/children$/.test(u.pathname), (r) => r.fulfill(json(folder)))
    await page.goto('/drive/m365/drives/b!t1')

    const dialog = page.getByTestId('folder-picker')
    /** 행 메뉴에서 창을 열고 창·확정 단추가 화면 안인지 본다. */
    const openAndMeasure = async (menu: string, confirm: string) => {
      await page.getByTestId('drive-m365-menu-X1').click()
      // 「링크 복사」가 함께 걸리지 않게 이름 전체로 찾는다.
      await page.getByRole('menuitem', { name: menu, exact: true }).click()
      await expectDialogFits(page, dialog, ['취소', confirm])
      const box = await boxOf(dialog)
      expect(box.x).toBeGreaterThanOrEqual(0)
      expect(box.x + box.width).toBeLessThanOrEqual(390)
    }
    await openAndMeasure('이동', '여기로 이동')
    await dialog.getByRole('button', { name: '취소' }).click()
    await expect(dialog).toHaveCount(0)
    await openAndMeasure('복사', '여기로 복사')

    // 복사 창의 라이브러리 목록.
    await page.getByTestId('folder-picker-space-select').click()
    const list = page.getByRole('listbox')
    await expect(list.getByRole('option')).toHaveCount(2)
    await expect(list).toBeInViewport({ ratio: 1 })
    const [scrollWidth, clientWidth] = await list.evaluate((n) => [n.scrollWidth, n.clientWidth])
    expect(scrollWidth).toBeLessThanOrEqual(clientWidth)

    // 긴 이름의 라이브러리를 골라도 창이 넘치지 않는다.
    await list.getByRole('option', { name: UNBROKEN_NAME }).click()
    await expectDialogFits(page, dialog, ['취소', '여기로 복사'])
  })

  test('사이드바의 긴 사이트 이름은 줄바꿈되고, 머리 줄 높이는 「공간」과 같으며 제목을 누르면 접힌다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    const [account] = m365Libraries().accounts
    const site = {
      id: 'site-1',
      name: LONG_SITE,
      webUrl: 'https://contoso.sharepoint.com/sites/long',
      libraries: [{ driveId: 'b!s1', name: 'Documents', webUrl: 'https://contoso.sharepoint.com/sites/long/docs' }],
    }
    await page.route((u) => u.pathname === '/api/v1/drive/spaces', (r) => r.fulfill(json([personalSpace()])))
    await page.route(
      (u) => u.pathname === '/api/v1/drive/m365/libraries',
      (r) => r.fulfill(json(m365Libraries({ accounts: [{ ...account, teams: [], sites: [site] }] }))),
    )
    await page.goto('/drive')

    const row = page.getByTestId('drive-m365-library-b!s1')
    const label = row.locator('span')
    await expect(row).toBeVisible()
    // 두 줄 이상 — 글자 높이가 line-height 의 1.5배를 넘는다.
    const lineHeight = await label.evaluate((n) => parseFloat(getComputedStyle(n).lineHeight))
    expect((await boxOf(label)).height).toBeGreaterThan(lineHeight * 1.5)
    await expectNoHorizontalOverflow(page)
    // 사이드바는 자기 스크롤 칸이 넘침을 삼켜 문서 폭만으로는 안 보인다 — 목록 칸 자체도 잰다.
    const [listScroll, listClient] = await page.getByTestId('mobile-module-list').evaluate((n) => [n.scrollWidth, n.clientWidth])
    expect(listScroll).toBeLessThanOrEqual(listClient)

    const spacesHead = await boxOf(page.getByTestId('drive-spaces-header'))
    const m365Head = await boxOf(page.getByTestId('drive-m365-header'))
    expect(Math.abs(m365Head.height - spacesHead.height), `머리 높이: ${m365Head.height} vs ${spacesHead.height}`).toBeLessThanOrEqual(1)

    await page.getByRole('button', { name: 'Microsoft 365' }).click()
    await expect(row).toHaveCount(0)
  })
})
