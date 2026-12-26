// 채널 「파일」 창이 도움말·AI 옆 패널 옆으로 비켜서는지(WP-3538) 브라우저로 판정한다.
// 창의 모달 여부·inert·닫힘 규칙은 vitest(channelPage.test.tsx, useAiPanelAwareDialog*.test.tsx)가 지킨다.
// 여기엔 jsdom 이 잴 수 없는 것만 둔다: 실제 상자 위치·겹침·스크롤 자리·가림(@layout), 실제 Tab·Esc 의 포커스 이동(@input).
import type { Page } from '@playwright/test'

import { expect, test } from '../../fixtures/auth.fixture'
import { mockFilesChannel, openChannelFiles } from '../../fixtures/channel-files'
import { type DriveStubFile, stubDriveFiles } from '../../fixtures/drive-mock'
import { closeHelpPanel, expectBesideHelp, expectRightEdge, mockHelpBundle, openHelpPanel } from '../../fixtures/help-bundle-mock'
import { stableBox } from '../../fixtures/wait'
import { settleTopCenter } from '../layout/settle-top-center'

/** 목록이 스크롤될 만큼 긴 파일 목록. */
const FILES: DriveStubFile[] = Array.from({ length: 40 }, (_, i) => ({
  id: 100 + i,
  name: `파일 ${i + 1}.txt`,
  mimeType: 'text/plain',
  body: `${i + 1}번째 내용`,
}))

/** 파일 창의 폭(px) — 패널 없는 데스크톱과 같다. */
const DRAWER_WIDTH = 512

const drawer = (page: Page) => page.getByTestId('drive-space-drawer')
const list = (page: Page) => drawer(page).getByTestId('drive-dropzone')

/** 채널 화면에 들어간다(창·패널은 아직 닫힘). storage 는 앱이 뜨기 전에 심는 기억 값(패널 폭). */
async function gotoChannel(page: Page, width: number, storage: Record<string, string> = {}) {
  await page.setViewportSize({ width, height: 800 })
  await stubDriveFiles(page, FILES)
  await mockHelpBundle(page)
  const path = await mockFilesChannel(page, 1)
  await page.addInitScript((entries) => {
    for (const [key, value] of Object.entries(entries)) window.localStorage.setItem(key, value)
  }, storage)
  await page.goto(path)
  // 1024px 에서는 패널 없이도 「파일」이 ⋯ 로 접힐 수 있어(WP-3657) 머리 줄만 기다린다 — 여는 쪽(openChannelFiles)이 어느 모양인지 본다.
  await expect(page.getByTestId('channel-header-name')).toBeVisible()
}

/** 파일 창을 열고 목록이 그려질 때까지 기다린다. */
async function openFiles(page: Page) {
  await openChannelFiles(page)
  await expect(drawer(page).getByRole('button', { name: FILES[0].name, exact: true })).toBeVisible()
}

/** 창 폭이 그대로이고 오른쪽 끝이 도움말 왼쪽 끝과 맞닿는다. */
async function expectDrawerBesideHelp(page: Page) {
  await expectBesideHelp(drawer(page))
  await expect.poll(async () => Math.round((await stableBox(drawer(page))).width)).toBe(DRAWER_WIDTH)
}

/** 창 머리의 상단 단추(AI·검색·「?」)가 모두 보이고 창 제목과 겹치지 않는다. */
async function expectButtonsClearOfTitle(page: Page) {
  await settleTopCenter(page)
  const title = await stableBox(page.getByTestId('drive-drawer-title'))
  for (const testId of ['chat-launcher', 'global-search-toggle', 'help-toggle']) {
    const button = page.getByTestId(testId)
    await expect(button, testId).toBeVisible()
    const box = await stableBox(button)
    const overlaps =
      box.x < title.x + title.width && title.x < box.x + box.width && box.y < title.y + title.height && title.y < box.y + box.height
    expect(overlaps, `${testId} ${JSON.stringify(box)} 와 제목 ${JSON.stringify(title)} 겹침`).toBe(false)
  }
}

/** 목록을 중간까지 내리고 그 자리를 돌려준다. 창에는 다시 마운트되지 않았는지 볼 표시를 남긴다. */
async function scrollList(page: Page) {
  await drawer(page).evaluate((el) => el.setAttribute('data-e2e-kept', ''))
  const { top, spare } = await list(page).evaluate((el) => {
    el.scrollTop = 300
    return { top: el.scrollTop, spare: el.scrollHeight - el.clientHeight - el.scrollTop }
  })
  // 끝에 걸리지 않은 중간 자리라야 「같다」가 뜻이 있다.
  expect(top).toBe(300)
  expect(spare).toBeGreaterThan(0)
  return top
}

/** 창이 같은 DOM 이고 목록이 보던 자리 그대로다. */
async function expectListKept(page: Page, top: number) {
  await expect(drawer(page)).toHaveAttribute('data-e2e-kept', '')
  expect(await list(page).evaluate((el) => el.scrollTop)).toBe(top)
}

/** 도움말을 ✕ 로 닫으면 창이 화면 오른쪽 끝으로 돌아온다. */
async function closeHelpAndExpectScreenEdge(page: Page) {
  await closeHelpPanel(page)
  await expectRightEdge(drawer(page), async () => page.viewportSize()!.width)
}

/**
 * 왼쪽 메뉴 한가운데의 맨 위에 그려지는 것. 메뉴는 inert 라 elementFromPoint 가 건너뛰어 막이 메뉴 아래에 깔려도
 * 막이 잡힌다 — 한 번의 evaluate 안에서 inert 를 떼고 잰 뒤 바로 되돌려, 그려지는 순서만 본다.
 */
function topmostOverRail(page: Page) {
  return page.getByTestId('app-rail').evaluate((rail) => {
    const inerted: Element[] = []
    for (let node: Element | null = rail; node; node = node.parentElement) {
      if (node.hasAttribute('inert')) inerted.push(node)
    }
    // 창 열림 효과(inert)가 걸리기 전에는 재지 않는다.
    if (inerted.length === 0) return 'inert 아님'
    inerted.forEach((node) => node.removeAttribute('inert'))
    try {
      const box = rail.getBoundingClientRect()
      const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
      return hit?.closest('[data-testid]')?.getAttribute('data-testid') ?? null
    } finally {
      inerted.forEach((node) => node.setAttribute('inert', ''))
    }
  })
}

test.describe('도움말·AI 옆의 채널 파일 창 배치(WP-3538)', { tag: '@layout' }, () => {
  for (const width of [1440, 1024]) {
    test(`${width}px 에서 창을 먼저 열고 창 안 「?」를 누르면 창이 도움말 옆으로 비켜선다`, async ({ authenticatedPage: page }) => {
      await gotoChannel(page, width)
      await openFiles(page)
      await expectButtonsClearOfTitle(page)
      const top = await scrollList(page)

      await openHelpPanel(page)
      await expectDrawerBesideHelp(page)
      await expectListKept(page, top)
      await expectButtonsClearOfTitle(page)

      await closeHelpAndExpectScreenEdge(page)
      await expectListKept(page, top)
    })

    test(`${width}px 에서 도움말을 먼저 열고 연 파일 창은 도움말 옆에 선다`, async ({ authenticatedPage: page }) => {
      await gotoChannel(page, width)
      await openHelpPanel(page)
      await openFiles(page)
      await expectDrawerBesideHelp(page)
      await expectButtonsClearOfTitle(page)
      const top = await scrollList(page)

      await closeHelpAndExpectScreenEdge(page)
      await expectListKept(page, top)
      await expectButtonsClearOfTitle(page)

      await openHelpPanel(page)
      await expectDrawerBesideHelp(page)
      await expectListKept(page, top)
    })

    test(`${width}px 에서 AI 옆 패널을 먼저 열고 연 파일 창은 패널을 가리지 않는다`, async ({ authenticatedPage: page }) => {
      await gotoChannel(page, width)
      await page.getByTestId('chat-launcher').click()
      await expect(page.getByTestId('ai-side-panel')).toBeVisible()
      await openFiles(page)
      await expectRightEdge(drawer(page), async () => (await stableBox(page.getByTestId('ai-side-panel'))).x)

      // 실제로 누르고 친다 — 창이나 막이 덮고 있으면 클릭이 가지 않거나 창이 닫힌다.
      await page.getByTestId('chat-input').click()
      await page.keyboard.type('이 파일들 정리해 줘')
      await expect(page.getByTestId('chat-input')).toHaveValue('이 파일들 정리해 줘')
      await expect(drawer(page)).toBeVisible()
    })

    test(`${width}px 에서 패널 없이 연 파일 창의 흐린 막은 왼쪽 메뉴도 덮는다`, async ({ authenticatedPage: page }) => {
      await gotoChannel(page, width)
      await openFiles(page)
      await expect.poll(() => topmostOverRail(page)).toBe('ai-aware-dialog-overlay')
    })
  }

  test('1024px·600px 도움말에서는 창이 남은 폭 안으로 줄어 왼쪽이 잘리지 않는다', async ({ authenticatedPage: page }) => {
    await gotoChannel(page, 1024, { 'help-panel-width': '600' })
    await openFiles(page)
    await openHelpPanel(page)
    // 기억 값이 무시되면 기본 폭(360px)을 재게 된다.
    await expect.poll(async () => Math.round((await stableBox(page.getByTestId('help-panel'))).width)).toBe(600)
    await expectBesideHelp(drawer(page))
    expect((await stableBox(drawer(page))).x).toBeGreaterThanOrEqual(0)
    await expectButtonsClearOfTitle(page)
  })
})

test.describe('도움말 옆의 채널 파일 창 조작(WP-3538)', { tag: '@input' }, () => {
  test('파일 창에서 연 미리 보기의 Shift+Tab 은 덮인 파일 창으로 가지 않고, Esc 는 미리 보기만 닫는다', async ({
    authenticatedPage: page,
  }) => {
    await gotoChannel(page, 1440)
    await openHelpPanel(page)
    await openFiles(page)
    await drawer(page).getByRole('button', { name: FILES[0].name, exact: true }).press('Enter')
    const viewer = page.getByTestId('attachment-viewer')
    await expect(viewer).toBeVisible()
    await expect(page.getByTestId('preview-body')).toContainText('1번째 내용')
    const focusInViewer = () => viewer.evaluate((el) => el.contains(document.activeElement))
    const focusInDrawer = () => drawer(page).evaluate((el) => el.contains(document.activeElement))
    await expect.poll(focusInViewer).toBe(true)

    for (let i = 0; i < 12; i++) {
      await page.keyboard.press('Shift+Tab')
      expect(await focusInDrawer(), `Shift+Tab ${i + 1}번째`).toBe(false)
    }

    // Tab 이 도움말까지 돌았을 수 있다 — 도움말에서 누른 Esc 는 도움말을 닫으므로 미리 보기로 되돌린 뒤 누른다.
    await viewer.focus()
    await expect.poll(focusInViewer).toBe(true)
    await page.keyboard.press('Escape')
    await expect(viewer).toBeHidden()
    await expect(page).not.toHaveURL(/[?&]preview=/)
    await expect(drawer(page)).toBeVisible()
    await expect(page.getByTestId('help-panel')).toBeVisible()
    await expect.poll(focusInDrawer).toBe(true)
  })
})
