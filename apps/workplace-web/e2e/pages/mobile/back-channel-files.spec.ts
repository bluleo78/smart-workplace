// 모바일 뒤로가기 히스토리 — 채널 파일 드로워(?files=1, 드로워 안 폴더 ?filesFolder)(WP-207).
// 폴더 진입은 push 라 back 한 번에 상위 폴더로, ✕ 는 하위 폴더가 몇 단이든 한 번에 채널로.
import type { Locator, Page } from '@playwright/test'

import type { DriveItemList } from '../../../src/types/drive'
import { createFolder, createSpace } from '../../factories/drive.factory'
import { createChannel, createChannelDriveSpace } from '../../factories/messaging.factory'
import { json, stubChannelMessages } from '../../fixtures/mobile-chat'
import { expect, test } from '../../fixtures/mobile.fixture'

const SPACE_ID = 8800
// 3단 폴더 — 실데이터 폭 확인용 긴 이름.
const FOLDERS = [
  { id: 101, parentId: null, name: '2026 하반기 마케팅 캠페인 기획 자료 모음' },
  { id: 102, parentId: 101, name: '10월 오프라인 행사 부스 디자인 시안' },
  { id: 103, parentId: 102, name: '최종 인쇄용 고해상도 원본' },
]

/** 채널 파일 드로워 목 — folders 는 위에서 아래로 한 줄로 이어진 폴더(경로 응답이 순서를 그대로 쓴다). */
async function stubFiles(page: Page, folders = FOLDERS) {
  await stubChannelMessages(page)
  await page.route((u) => u.pathname === '/api/v1/messaging/channels/1/drive-space', (r) =>
    r.fulfill(json(createChannelDriveSpace({ spaceId: SPACE_ID }))))
  await page.route((u) => u.pathname === `/api/v1/drive/spaces/${SPACE_ID}`, (r) =>
    r.fulfill(json(createSpace({ id: SPACE_ID, type: 'CHANNEL', name: '모바일-개편', role: 'EDITOR' }))))
  await page.route((u) => u.pathname === `/api/v1/drive/spaces/${SPACE_ID}/items`, (r) => {
    const parentId = new URL(r.request().url()).searchParams.get('parentId')
    const children = folders.filter((f) => String(f.parentId) === String(parentId)).map((f) => createFolder(f))
    const items: DriveItemList = { folders: children, files: [] }
    return r.fulfill(json(items))
  })
  for (const f of folders) {
    const path = folders.slice(0, folders.indexOf(f) + 1).map(({ id, name }) => ({ id, name }))
    await page.route((u) => u.pathname === `/api/v1/drive/folders/${f.id}/path`, (r) => r.fulfill(json(path)))
  }
}

// 일반 멤버 채널은 모바일 헤더 메뉴 항목이 '파일' 하나라 ⋯ 없이 인라인으로 렌더된다(MobileHeaderMore inline).
async function openFilesDrawer(page: Page) {
  await page.getByTestId('channel-files-button').tap()
  await expect(page.getByTestId('drive-space-drawer')).toBeVisible()
}

test('폴더 3단 진입 → goBack 은 상위 폴더로 한 단계씩, ✕ 는 한 번에 채널로', { tag: '@platform' }, async ({ authenticatedPage: page }) => {
  await stubFiles(page)
  await page.goto('/chat/channels/1')
  await openFilesDrawer(page)
  await expect(page).toHaveURL(/\/chat\/channels\/1\?files=1$/)
  const drawer = page.getByTestId('drive-space-drawer')
  for (const f of FOLDERS) await drawer.getByRole('button', { name: f.name, exact: true }).tap()
  await expect(page).toHaveURL(/files=1&filesFolder=103$/)

  await page.goBack()
  await expect(page).toHaveURL(/files=1&filesFolder=102$/)
  await expect(drawer).toBeVisible()
  await expect(drawer.getByRole('button', { name: FOLDERS[2].name, exact: true })).toBeVisible()

  await drawer.getByRole('button', { name: '닫기' }).tap()
  await expect(drawer).toHaveCount(0)
  await expect(page).toHaveURL(/\/chat\/channels\/1$/)
  // 풀페이지 드라이브 키(folderId)는 채널 URL 에 섞이지 않는다.
  expect(new URL(page.url()).searchParams.get('folderId')).toBeNull()
})

test('딥링크 ?files=1&filesFolder=102 → ✕ 는 하위 키까지 지우고 채널에 남는다', { tag: '@platform' }, async ({ authenticatedPage: page }) => {
  await stubFiles(page)
  await page.goto('/chat/channels/1?files=1&filesFolder=102')
  const drawer = page.getByTestId('drive-space-drawer')
  await expect(drawer.getByRole('button', { name: FOLDERS[2].name, exact: true })).toBeVisible()
  await drawer.getByRole('button', { name: '닫기' }).tap()
  await expect(page).toHaveURL(/\/chat\/channels\/1$/)
  await expect(page.getByTestId('channel-column')).toBeVisible()
})

test('전체에서 열기 → 드라이브 풀페이지, goBack 은 드로워가 아니라 채널로', { tag: '@platform' }, async ({ authenticatedPage: page }) => {
  await stubFiles(page)
  await page.goto('/chat/channels/1')
  await openFilesDrawer(page)
  await page.getByTestId('drive-drawer-open-full').tap()
  await expect(page).toHaveURL(new RegExp(`/drive/spaces/${SPACE_ID}$`))
  await page.goBack()
  await expect(page).toHaveURL(/\/chat\/channels\/1$/)
  await expect(page.getByTestId('drive-space-drawer')).toHaveCount(0)
})

// 알려진 한계(D2) — "전체에서 열기"는 현재 항목(가장 깊은 폴더)만 드라이브로 replace 한다. 그 아래 쌓인
// 드로워 폴더 항목들은 남으므로, 폴더 깊이>0 에서 열면 back 이 채널이 아니라 드로워의 상위 폴더로 돌아온다.
// 드로워 항목을 모두 걷어내려면 비동기 go(-n) 뒤 push 가 필요해 경합이 생기므로 받아들인다. 실제 동작을 고정한다.
test('전체에서 열기(폴더 2단) → goBack 은 드로워의 상위 폴더로 돌아온다(알려진 한계)', { tag: '@platform' }, async ({ authenticatedPage: page }) => {
  await stubFiles(page)
  await page.goto('/chat/channels/1')
  await openFilesDrawer(page)
  const drawer = page.getByTestId('drive-space-drawer')
  await drawer.getByRole('button', { name: FOLDERS[0].name, exact: true }).tap()
  await drawer.getByRole('button', { name: FOLDERS[1].name, exact: true }).tap()
  await expect(page).toHaveURL(/files=1&filesFolder=102$/)
  await page.getByTestId('drive-drawer-open-full').tap()
  await expect(page).toHaveURL(new RegExp(`/drive/spaces/${SPACE_ID}$`))
  await page.goBack()
  await expect(page).toHaveURL(/\/chat\/channels\/1\?files=1&filesFolder=101$/)
  await expect(drawer).toBeVisible()
  await expect(drawer.getByRole('button', { name: FOLDERS[1].name, exact: true })).toBeVisible()
  // 이 상태에서 ✕ 는 마크를 이어받았으므로 한 번에 채널로 닫힌다.
  await drawer.getByRole('button', { name: '닫기' }).tap()
  await expect(page).toHaveURL(/\/chat\/channels\/1$/)
})

// WP-3563: 채널 관리자는 헤더 메뉴 항목이 여럿이라 「파일」이 ⋯ 메뉴 안에 있다 — 누른 항목은 메뉴와 함께 숨으므로 닫으면 ⋯ 단추가 초점을 받아야 한다.
test('⋯ 메뉴로 연 파일 서랍·이름 변경 창을 닫으면 초점이 ⋯ 단추로 돌아온다 (WP-3563)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  await stubFiles(page)
  await page.route((u) => u.pathname === '/api/v1/messaging/channels/1', (r) =>
    r.request().method() === 'GET' ? r.fulfill(json(createChannel({ id: 1, name: '모바일-개편', role: 'OWNER' }))) : r.fallback())
  await page.goto('/chat/channels/1')
  // 서랍 안 드라이브 머리 줄에도 ⋯ 가 있어 채널 헤더로 좁힌다.
  const more = page.getByTestId('channel-header').getByTestId('mobile-header-more')
  const drawer = page.getByTestId('drive-space-drawer')
  const rename = page.getByRole('dialog', { name: '채널 이름 변경' })
  for (const [item, opened, close] of [
    ['channel-files-button', drawer, () => page.keyboard.press('Escape')],
    ['channel-files-button', drawer, () => page.goBack()],
    ['channel-rename-action', rename, () => page.keyboard.press('Escape')],
  ] as const) {
    await more.focus()
    await page.keyboard.press('Enter')
    // 메뉴 이름은 ⋯ 단추에서 온다.
    await expect(page.getByRole('menu', { name: '더보기' })).toBeVisible()
    await page.getByTestId(item).focus()
    await page.keyboard.press('Enter')
    await expect(opened).toBeVisible()
    await expect(more).not.toBeFocused()
    await close()
    await expect(opened).toHaveCount(0)
    await expect(more).toBeFocused()
  }
})

/** 이름만 바꾼 3단 폴더 — id·부모 관계는 FOLDERS 와 같다. */
const namedFolders = (names: [string, string, string]) => FOLDERS.map((f, i) => ({ ...f, name: names[i] }))

/** 드로워의 본문 경로 줄. */
const drawerCrumbs = (page: Page) => page.getByTestId('drive-space-drawer').getByTestId('drive-breadcrumb')

/** 눌리는 항목의 폭·높이 하한 — 높이는 44px 줄에서 아래 테두리 1px 를 뺀 값을 채운다. */
async function expectTapSize(target: Locator, minWidth = 32) {
  const box = (await target.boundingBox())!
  expect(box.width).toBeGreaterThanOrEqual(minWidth - 0.5)
  expect(box.height).toBeGreaterThanOrEqual(42.5)
}

// WP-3536: 390px 에서 긴 폴더명 3단 경로의 중간 폴더가 8~13px 로 눌려 읽거나 누를 수 없었다 — 이제 「…」 메뉴로 접힌다.
test('긴 폴더명 경로 줄은 중간 폴더를 「…」로 접고, 보이는 항목은 누를 수 있는 크기를 지킨다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  const currentName = '최종 인쇄용 고해상도 원본 — 부스 벽면·배너·전단 전체 묶음'
  await stubFiles(page, namedFolders([FOLDERS[0].name, FOLDERS[1].name, currentName]))
  await page.goto('/chat/channels/1?files=1&filesFolder=103')
  const crumbs = drawerCrumbs(page)
  const current = crumbs.getByTestId('drive-crumb-103')
  const more = crumbs.getByTestId('breadcrumb-more')
  await expect(current).toHaveText(currentName)
  await expect(current).toHaveAttribute('title', currentName)
  await expect(more).toBeVisible()
  await expect(crumbs.getByTestId('drive-crumb-101')).toHaveCount(0)
  await expect(crumbs.getByTestId('drive-crumb-102')).toHaveCount(0)

  // 모바일 경로 행은 h-11(44px) 터치 타깃 한 줄.
  const nav = (await crumbs.boundingBox())!
  const row = (await crumbs.locator('..').boundingBox())!
  expect(row.height).toBeGreaterThanOrEqual(43.5)
  expect(row.height).toBeLessThanOrEqual(45)
  await expectTapSize(crumbs.getByTestId('drive-root'))
  await expectTapSize(more, 44)
  expect(await current.evaluate((el) => el.scrollWidth > el.clientWidth), '현재 폴더 이름이 말줄임됨').toBe(true)
  // 현재 폴더는 말줄임돼도 몇 글자는 보이고 줄 오른쪽 끝을 넘지 않는다.
  const cur = (await current.boundingBox())!
  expect(cur.width).toBeGreaterThanOrEqual(56)
  expect(cur.x + cur.width).toBeLessThanOrEqual(nav.x + nav.width + 0.5)
  const { scrollW, innerW } = await page.evaluate(() => ({
    scrollW: document.documentElement.scrollWidth,
    innerW: window.innerWidth,
  }))
  expect(scrollW).toBeLessThanOrEqual(innerW)

  // 접힌 중간 폴더는 메뉴로 간다.
  await more.tap()
  await page.getByRole('menuitem', { name: FOLDERS[1].name }).tap()
  await expect(page).toHaveURL(/files=1&filesFolder=102$/)
})

test('짧은 3단 경로는 접지 않고, 한 글자 폴더도 누를 폭이 있다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await stubFiles(page, namedFolders(['문서', 'A', '초안']))
  await page.goto('/chat/channels/1?files=1&filesFolder=103')
  const crumbs = drawerCrumbs(page)
  await expect(crumbs.getByTestId('drive-crumb-103')).toHaveText('초안')
  await expect(crumbs.getByTestId('drive-crumb-101')).toBeVisible()
  await expect(crumbs.getByTestId('breadcrumb-more')).toHaveCount(0)
  await expectTapSize(crumbs.getByTestId('drive-crumb-102'))
})

test('접힌 경로 줄은 화면을 넓히면 다시 펼쳐지고 좁히면 다시 접힌다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await stubFiles(page, namedFolders(['마케팅 캠페인 자료', '오프라인 행사 시안', '인쇄용 원본 파일']))
  await page.goto('/chat/channels/1?files=1&filesFolder=103')
  const crumbs = drawerCrumbs(page)
  const more = crumbs.getByTestId('breadcrumb-more')
  await expect(more).toBeVisible()

  await page.setViewportSize({ width: 1000, height: 844 })
  await expect(more).toHaveCount(0)
  await expect(crumbs.getByTestId('drive-crumb-102')).toBeVisible()

  await page.setViewportSize({ width: 390, height: 844 })
  await expect(more).toBeVisible()
  await expect(crumbs.getByTestId('drive-crumb-102')).toHaveCount(0)
})
