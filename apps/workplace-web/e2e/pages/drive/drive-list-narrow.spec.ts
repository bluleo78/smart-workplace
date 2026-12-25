// 좁은 드라이브 목록(WP-3508) E2E — 1024px 에서 도움말·AI 패널을 열어도 항목 이름을 누를 수 있는지 실제 폭으로 지킨다.
// 행에 올리면 펼쳐지는 작업 단추가 이름 칸을 0px 로 누르던 결함이라, 폭·겹침·넘침은 jsdom 이 잴 수 없다.
// 접힌 동안 ⋯ 메뉴에 담기는 항목의 규칙은 src/pages/drive/driveRows.test.tsx 에도 있다 — 여기선 실제 CSS 폭 판정으로 확인한다.
import type { Locator, Page } from '@playwright/test'

import { createFile, createFolder, createSpace, personalSpace } from '../../factories/drive.factory'
import { createChannel } from '../../factories/messaging.factory'
import { mockApi } from '../../fixtures/api-mock'
import { expect, test } from '../../fixtures/auth.fixture'
import { mockHelpBundle } from '../../fixtures/help-bundle-mock'
import { stableBox } from '../../fixtures/wait'

const SPACE_ID = 1
/** 이름 칸에 남아야 하는 최소 폭(px). */
const MIN_NAME_WIDTH = 40
const folder = createFolder({ id: 10, name: '2026년 하반기 사업계획 참고 자료' })
const file = createFile({ id: 20, name: '2026년 하반기 사업계획서 최종 수정본.pdf', mimeType: 'application/pdf', category: 'PDF' })

/** 드라이브 공간과 그 루트 목록(폴더 하나·파일 하나)을 모킹한다. listed 는 목록의 파일. */
async function mockSpace(page: Page, listed = file) {
  const space = `/api/v1/drive/spaces/${SPACE_ID}`
  await mockApi(page, 'GET', space, createSpace())
  await mockApi(page, 'GET', `${space}/items`, { folders: [folder], files: [listed] })
}

/** 공간·목록 API 를 모킹하고 1024px 창에서 루트 폴더를 연다. storage 는 앱이 뜨기 전에 심는 기억 값(패널 폭), listed 는 목록의 파일. */
async function open(page: Page, storage: Record<string, string> = {}, listed = file) {
  await mockApi(page, 'GET', '/api/v1/drive/spaces', [personalSpace(), createSpace()])
  await mockSpace(page, listed)
  await mockHelpBundle(page)
  await page.addInitScript((entries) => {
    for (const [key, value] of Object.entries(entries)) window.localStorage.setItem(key, value)
  }, storage)
  await page.setViewportSize({ width: 1024, height: 768 })
  await page.goto(`/drive/spaces/${SPACE_ID}`)
  await expect(page.getByTestId(`drive-row-file-${file.id}`)).toBeVisible()
}

/** 1280px 데스크톱에서 채널에 들어가 헤더의 「파일」 서랍을 열고, 미끄러져 들어오는 동작이 끝날 때까지 기다린다. */
async function openChannelDrawer(page: Page) {
  const channel = createChannel({ id: 48, name: '파일서랍', role: 'OWNER', member: true })
  const base = `/api/v1/messaging/channels/${channel.id}`
  await mockApi(page, 'GET', '/api/v1/messaging/channels', [channel])
  await mockApi(page, 'GET', base, channel)
  await mockApi(page, 'GET', `${base}/messages`, { items: [], nextCursor: null, hasMore: false })
  await mockApi(page, 'POST', `${base}/drive-space`, { spaceId: SPACE_ID, archived: false })
  await mockSpace(page)
  await page.setViewportSize({ width: 1280, height: 768 })
  await page.goto(`/chat/channels/${channel.id}`)
  await page.getByTestId('channel-files-button').click()
  const drawer = page.getByTestId('drive-space-drawer')
  // 좌표를 한 번만 재므로 서랍의 오른쪽 끝이 창에 닿은 뒤에 잰다.
  await expect
    .poll(async () => {
      const box = await drawer.boundingBox()
      return box ? Math.round(box.x + box.width) : 0
    }, { message: '서랍 자리 잡기' })
    .toBe(1280)
  await expect(drawer.getByTestId(`drive-row-file-${file.id}`)).toBeVisible()
}

/** 상단 「?」로 도움말 패널을 연다. */
async function openHelp(page: Page) {
  await page.getByTestId('help-toggle').click()
  await expect(page.getByTestId('help-panel')).toBeVisible()
}

/** 상단 칩으로 AI 사이드 패널을 연다. */
async function openAi(page: Page) {
  await page.getByTestId('chat-launcher').click()
  await expect(page.getByTestId('ai-side-panel')).toBeVisible()
}

/** 행과 그 안의 이름 단추·작업 묶음. */
function rowParts(page: Page, kind: 'file' | 'folder') {
  const item = kind === 'file' ? file : folder
  const row = page.getByTestId(`drive-row-${kind}-${item.id}`)
  return {
    row,
    name: row.getByRole('button', { name: item.name, exact: true }),
    actions: row.locator(`[data-${kind}-actions]`),
    more: row.getByRole('button', { name: `${item.name} 더보기` }),
  }
}

/**
 * 쉬는 상태의 이름 단추 가운데로 마우스를 옮기고, 작업 묶음이 펼쳐진 뒤 그 좌표를 돌려준다.
 * 좌표는 올리기 전에 한 번만 잰다 — 올린 뒤 다시 재면 단추가 밀려난 결함을 따라가 가려 버린다.
 */
async function hoverName(page: Page, parts: { name: Locator; actions: Locator }) {
  const box = await stableBox(parts.name, '이름 단추')
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  await page.mouse.move(point.x, point.y)
  await expect(parts.actions).toHaveCSS('opacity', '1')
  return point
}

/** 올린 상태에서 이름 칸이 남아 있고, 그 좌표가 여전히 이름 단추이며, 행이 가로로 넘치지 않는다. */
async function expectNameClickable(page: Page, kind: 'file' | 'folder') {
  const parts = rowParts(page, kind)
  const point = await hoverName(page, parts)
  const nameBox = await stableBox(parts.name, '올린 뒤 이름 단추')
  expect(nameBox.width, `${kind} 이름 폭`).toBeGreaterThanOrEqual(MIN_NAME_WIDTH)
  const hit = await parts.name.evaluate((el, { x, y }) => el.contains(document.elementFromPoint(x, y)), point)
  expect(hit, `${kind} 쉬는 상태의 이름 가운데가 올린 뒤에도 이름 단추`).toBe(true)
  const overflow = await parts.row.evaluate((el) => el.scrollWidth - el.clientWidth)
  expect(overflow, `${kind} 행 가로 넘침`).toBeLessThanOrEqual(0)
  return point
}

/** 패널이 기대한 폭으로 열렸는지 — 기억 값이 무시되면 600px 경우가 기본 폭 경우와 같은 것을 재게 된다. */
async function expectWidth(page: Page, testId: string, width: number) {
  await expect
    .poll(async () => Math.round((await page.getByTestId(testId).boundingBox())?.width ?? 0), { message: `${testId} 폭` })
    .toBe(width)
}

/** 열 머리와 폴더·파일 행에 크기·수정일 칸이 보인다. 행의 칸은 화면낭독기용 열 이름(sr-only)을 품은 바깥 칸으로 본다. */
async function expectColumnsVisible(page: Page) {
  for (const label of ['크기', '수정일']) {
    await expect(page.getByTestId('drive-column-header').getByText(label, { exact: true })).toBeVisible()
    for (const kind of ['folder', 'file'] as const) {
      await expect(rowParts(page, kind).row.getByText(label, { exact: true }).locator('..')).toBeVisible()
    }
  }
}

/** 여는 패널과, 다 연 뒤 오른쪽 칸의 [testid, 기대 폭(px)]. storage 는 기억된 패널 폭. */
const CASES: { title: string; help?: boolean; ai?: boolean; dock: [testId: string, width: number]; storage?: Record<string, string> }[] = [
  { title: '도움말', help: true, dock: ['help-panel', 360] },
  { title: 'AI', ai: true, dock: ['ai-side-panel', 380] },
  // 1024px 에서는 둘을 위아래로 합친 한 칸(AI 패널 폭)이 된다.
  { title: '도움말과 AI', help: true, ai: true, dock: ['right-dock-stacked', 380] },
  { title: '600px 도움말', help: true, dock: ['help-panel', 600], storage: { 'help-panel-width': '600' } },
  { title: '600px AI', ai: true, dock: ['ai-side-panel', 600], storage: { 'ai-side-width': '600' } },
]

test.describe('좁은 드라이브 목록', { tag: '@layout' }, () => {
  for (const { title, help, ai, dock, storage } of CASES) {
    test(`${title} 패널을 열어도 행에 올린 채 이름을 누를 수 있다`, async ({ authenticatedPage: page }) => {
      await open(page, storage)
      if (help) await openHelp(page)
      if (ai) await openAi(page)
      await expectWidth(page, ...dock)

      // 파일을 누르면 보기 창이 열려 배치가 바뀌므로 폴더를 먼저 본다.
      await expectNameClickable(page, 'folder')
      const point = await expectNameClickable(page, 'file')
      await page.mouse.click(point.x, point.y)
      await expect(page).toHaveURL(new RegExp(`[?&]preview=${file.id}(&|$)`))
    })
  }

  test('좁은 목록에서는 숨긴 행 단추의 작업이 ⋯ 메뉴에 담긴다', async ({ authenticatedPage: page }) => {
    await open(page)
    await openHelp(page)

    const fileRow = rowParts(page, 'file')
    await hoverName(page, fileRow)
    await fileRow.more.click()
    const menu = page.getByRole('menu')
    await expect(menu.getByRole('menuitem', { name: '다운로드', exact: true })).toBeVisible()
    await expect(menu.getByRole('menuitem', { name: '공유 링크', exact: true })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(menu).toHaveCount(0)

    const folderRow = rowParts(page, 'folder')
    await hoverName(page, folderRow)
    await folderRow.more.click()
    await expect(menu.getByRole('menuitem', { name: '이동', exact: true })).toBeVisible()
  })

  test('패널을 닫은 1024px 에서는 크기·수정일 칸과 행 단추가 그대로 보인다', async ({ authenticatedPage: page }) => {
    await open(page)

    await expectColumnsVisible(page)
    const parts = rowParts(page, 'file')
    await hoverName(page, parts)
    await expect(parts.row.getByRole('button', { name: `${file.name} 다운로드` })).toBeVisible()
    await expect(parts.row.getByTestId('share-link-btn')).toHaveText('공유')
    await expect(parts.row.getByTestId('share-link-btn')).toBeVisible()
  })

  // 채널 파일 서랍(최대 32rem)은 패널 없는 데스크톱에서 늘 같은 폭이다 — 칸은 보이고, 단추만 ⋯ 로 접혀 이름 가운데를 누를 수 있다.
  test('데스크톱의 채널 파일 서랍에서는 크기·수정일 칸이 보이고 이름을 눌러 열 수 있다', async ({ authenticatedPage: page }) => {
    await openChannelDrawer(page)

    await expectColumnsVisible(page)

    // 파일을 누르면 보기 창이 열리므로 폴더를 먼저 본다.
    await expectNameClickable(page, 'folder')
    const point = await expectNameClickable(page, 'file')
    await expect(rowParts(page, 'file').row.locator('[data-inline-actions]')).toBeHidden()
    await page.mouse.click(point.x, point.y)
    await expect(page).toHaveURL(new RegExp(`[?&]preview=${file.id}(&|$)`))
  })

  // 칸은 보이고 단추만 접히는 구간 — 칸 기준(28rem) 바로 위에서 이름 자리가 가장 빠듯하고, 배지가 그 자리를 더 가져간다.
  test('칸이 보이는 가장 좁은 목록에서도 배지 달린 파일 이름을 누를 수 있다', async ({ authenticatedPage: page }) => {
    await open(page, {}, { ...file, available: false, starred: true })
    // 1024px 창에서 목록은 712px — 창을 줄이면 모바일 배치가 되므로 목록 칸의 폭만 좁힌다.
    await page.getByTestId('drive-list-frame').evaluate((el) => { el.style.width = '450px' })

    await expectColumnsVisible(page)
    await expectNameClickable(page, 'file')
  })
})
