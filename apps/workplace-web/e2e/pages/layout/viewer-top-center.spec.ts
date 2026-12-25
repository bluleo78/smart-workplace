// viewer-top-center.spec.ts — 첨부 미리 보기 머리 줄과 상단 가운데 묶음(AI·검색·「?」)이 겹치지 않는지 브라우저로 판정한다(WP-3483).
// jsdom 이 잴 수 없는 기하(실제 상자 교차·히트테스트)만 본다 — 액션 자리 계산 규칙은 src/components/layout/useAiActionsWidth.test.tsx 가 지킨다.
import type { Page } from '@playwright/test'

import { createBoardPostDetail } from '../../../src/test/kits/board/factories'
import { createSpace, personalSpace } from '../../factories/drive.factory'
import { m365Libraries, sharePointFolder, sharePointItem } from '../../factories/m365Drive.factory'
import { restoreAnimations } from '../../fixtures/animations'
import { mockApi } from '../../fixtures/api-mock'
import { expect, test } from '../../fixtures/auth.fixture'
import { stubHomeChatAttachments } from '../../fixtures/chat-viewer-mock'
import { stubDriveFiles } from '../../fixtures/drive-mock'
import { mockHelpBundle, openHelpPanel } from '../../fixtures/help-bundle-mock'
import { expectOnTop } from '../../fixtures/mobile.fixture'
import { solidPng } from '../../fixtures/png'
import { stableBox } from '../../fixtures/wait'
import { stubBoard } from '../board/board-mocks'
import { settleTopCenter } from './settle-top-center'

const IMAGE_NAME = '연말정산_안내_화면.png'

/** 게시글 101번에 이미지 첨부 하나를 달고 연다(미리 보기는 아직 닫힘). */
async function gotoBoardPost(page: Page, { width = 1440, name = IMAGE_NAME } = {}) {
  await page.setViewportSize({ width, height: 900 })
  const png = solidPng(800, 600)
  await stubBoard(page)
  // stubBoard 의 첨부는 PDF 라, 나중에 건 route 로 이미지 첨부 글을 덮는다.
  await mockApi(
    page,
    'GET',
    '/api/v1/board-posts/101',
    createBoardPostDetail({ attachments: [{ fileId: 9, name, mimeType: 'image/png', sizeBytes: png.length }] }),
  )
  await page.route(
    (u) => u.pathname === '/api/v1/board-posts/101/attachments/9/content',
    (r) => r.fulfill({ status: 200, contentType: 'image/png', body: png }),
  )
  await mockHelpBundle(page)
  await page.goto('/board/posts/101')
  await expect(page.getByRole('list', { name: '첨부 파일' })).toBeVisible()
}

async function openBoardPreview(page: Page) {
  await page.getByRole('list', { name: '첨부 파일' }).getByRole('button').click()
  await expect(page.getByTestId('preview-download')).toBeVisible()
  await settleTopCenter(page)
}

async function openAiPanel(page: Page) {
  await page.keyboard.press('ControlOrMeta+k')
  await expect(page.getByTestId('ai-side-panel')).toBeVisible()
  await settleTopCenter(page)
}

/** 틀의 --ai-actions-width 값. */
const actionsWidth = (page: Page) =>
  page.evaluate(() => document.querySelector<HTMLElement>('[data-ai-chip]')!.style.getPropertyValue('--ai-actions-width'))

/** 묶음의 단계 — 틀 폭(알약 약 140px·동그라미 32px)과 페이지 헤더 안으로 들어갔는지. */
const stage = (page: Page) =>
  page.evaluate(() => {
    const chip = document.querySelector<HTMLElement>('[data-ai-chip]')!
    return { width: Math.round(chip.getBoundingClientRect().width), docked: chip.hasAttribute('data-ai-docked') }
  })

/** 떠 있는 묶음의 보이는 단추와 미리 보기 머리 줄의 단추·링크가 겹치는 쌍의 이름. 헤더 안으로 들어간(docked) 단추는 묶음 밖이라 세지 않는다. */
const overlaps = (page: Page) =>
  page.evaluate(() => {
    const shown = (root: string) =>
      [...document.querySelectorAll<HTMLElement>(root)]
        .flatMap((el) => [...el.querySelectorAll<HTMLElement>('button, a[href]')])
        .filter((el) => getComputedStyle(el).visibility === 'visible' && el.getBoundingClientRect().width > 0)
        .map((el) => ({ name: el.getAttribute('aria-label') ?? el.dataset.testid ?? el.textContent ?? '', r: el.getBoundingClientRect() }))
    const viewer = shown('[data-testid="attachment-viewer"] header')
    return shown('[data-ai-chip]').flatMap((chip) =>
      viewer
        .filter(({ r }) => chip.r.left < r.right && r.left < chip.r.right && chip.r.top < r.bottom && r.top < chip.r.bottom)
        .map((v) => `${chip.name} × ${v.name}`),
    )
  })

/** 겹침이 없고, 다운로드 가운데 점을 누르면 다운로드가 받는다. */
async function expectDownloadClear(page: Page) {
  await expect.poll(() => overlaps(page)).toEqual([])
  await expectOnTop(page, page.getByTestId('preview-download'), '[data-testid="preview-download"]')
}

/** 위에 더해 「?」가 떠 있는 묶음 안에 보인다 — 겹침 목록이 비어서 통과하지 않게. */
async function expectClear(page: Page) {
  await expectDownloadClear(page)
  await expect(page.locator('[data-ai-chip]').getByTestId('help-toggle')).toBeVisible()
}

/** 묶음이 페이지 헤더 자리로 들어가 있다. */
async function expectDocked(page: Page) {
  await expect(page.locator('[data-ai-chip]').getByTestId('help-toggle')).toHaveCount(0)
  await expect(page.locator('[data-ai-header-dock]').getByTestId('help-toggle')).toHaveCount(1)
}

/** 스크립트가 든 발표.html 하나만 있는 드라이브 공간을 연다(미리 보기는 아직 닫힘). */
async function gotoPresentation(page: Page, { width = 1440, name = '발표.html', spaceName = createSpace().name } = {}) {
  await page.setViewportSize({ width, height: 900 })
  await stubDriveFiles(page, [
    { id: 110, name, mimeType: 'text/html', body: '<!doctype html><html><body><p>x</p><script>1</script></body></html>' },
  ], { spaces: [personalSpace(), createSpace({ name: spaceName })] })
  await page.route(
    (u) => u.pathname === '/api/v1/drive/files/110/security-check',
    (r) =>
      r.fulfill({
        json: { status: 'DONE', risk: 'LOW', headline: '문제 없어 보여요', evidence: [], checkedAt: '2026-11-01T01:00:00Z', reason: null },
      }),
  )
  await mockHelpBundle(page)
  await page.goto('/drive/spaces/1')
  await expect(page.getByRole('button', { name, exact: true })).toBeVisible()
}

/** 발표.html 미리 보기를 열고, 늦게 붙는 스크립트 스위치까지 나온 뒤 묶음이 가라앉기를 기다린다. */
async function openPresentationPreview(page: Page, name = '발표.html') {
  // 키보드로 연다 — 도움말 패널을 연 1024px 처럼 좁으면 목록의 이름 칸 위에 다른 칸이 겹쳐 마우스로는 눌리지 않는다.
  await page.getByRole('button', { name, exact: true }).press('Enter')
  await expect(page.getByRole('switch', { name: '스크립트 실행' })).toBeVisible()
  await settleTopCenter(page)
}

/** 미리 보기를 닫고 묶음이 가라앉기를 기다린다. */
async function closePreview(page: Page) {
  await page.getByTestId('attachment-viewer').getByRole('button', { name: '닫기', exact: true }).click()
  await expect(page.getByTestId('attachment-viewer')).toBeHidden()
  await settleTopCenter(page)
}

async function closeAiPanel(page: Page) {
  await page.getByTestId('ai-side-panel').getByRole('button', { name: '닫기', exact: true }).click()
  await expect(page.getByTestId('ai-side-panel')).toBeHidden()
  await settleTopCenter(page)
}

/**
 * 제목·메타가 폭을 가진 채 묶음 왼쪽에서 끝난다. 제목은 1px 로 잘려도 통과하지 않게 minTitleWidth 보다 넓어야 한다
 * (메타는 글자가 짧아 폭이 있기만 하면 된다).
 */
async function expectTitleBeforeChip(page: Page, minTitleWidth = 100) {
  const chip = await stableBox(page.locator('[data-ai-chip]'))
  for (const testId of ['viewer-title', 'preview-meta']) {
    const text = await stableBox(page.getByTestId(testId))
    expect(text.width).toBeGreaterThan(testId === 'viewer-title' ? minTitleWidth : 0)
    expect(text.x + text.width).toBeLessThanOrEqual(chip.x)
  }
}

test.describe('첨부 미리 보기와 상단 가운데 묶음(WP-3483)', { tag: '@layout' }, () => {
  test('AI 패널을 연 채 게시글 이미지를 열어도 단추가 겹치지 않는다', async ({ authenticatedPage: page }) => {
    await gotoBoardPost(page)
    await openAiPanel(page)
    await openBoardPreview(page)
    await expectClear(page)
  })

  test('늦게 붙는 HTML 스크립트 스위치까지 피해 선다', async ({ authenticatedPage: page }) => {
    await gotoPresentation(page)
    await openAiPanel(page)
    // 전환을 되살린다 — 밀도 판정이 틀의 left transitionend 에서 다시 재는 실제 경로로 돌게.
    await restoreAnimations(page)
    await openPresentationPreview(page)
    await expectDownloadClear(page)
    // 스위치까지 붙으면 제목 자리가 100px 안팎이라 묶음은 페이지 헤더 안으로 들어간다.
    await expectDocked(page)
  })

  test('1024px 에서도 겹치지 않는다', async ({ authenticatedPage: page }) => {
    await gotoBoardPost(page, { width: 1024 })
    await openAiPanel(page)
    await openBoardPreview(page)
    await expect.poll(() => overlaps(page)).toEqual([])
    // 겹침 목록이 빈 까닭은 묶음이 페이지 헤더 자리로 들어갔기 때문이다.
    await expectDocked(page)
  })

  test('미리 보기를 연 채 패널을 열면 비켜서고, 닫으면 처음 자리로 돌아온다', async ({ authenticatedPage: page }) => {
    await gotoBoardPost(page)
    await openBoardPreview(page)
    const x = async (testId: string) => (await stableBox(page.getByTestId(testId))).x
    const before = { help: await x('help-toggle'), download: await x('preview-download') }
    await openAiPanel(page)
    await expectClear(page)
    await closeAiPanel(page)
    expect(Math.abs((await x('help-toggle')) - before.help)).toBeLessThanOrEqual(1)
    expect(Math.abs((await x('preview-download')) - before.download)).toBeLessThanOrEqual(1)
  })

  test('미리 보기를 닫으면 액션 자리와 묶음 단계가 열기 전으로 돌아온다', async ({ authenticatedPage: page }) => {
    // 1050px — 열기 전에는 동그라미로 떠 있고(제목 자리 약 178px), 헤더 안으로 들어간 뒤 다시 재기만 하면 되돌아올 여유(200px)가 모자라 갇히던 폭이다.
    await gotoBoardPost(page, { width: 1050 })
    await openAiPanel(page)
    // 전환을 되살린다 — 닫힌 뒤 재측정이 left 전환보다 늦게 도는 실제 경로로 보게.
    await restoreAnimations(page)
    const before = await actionsWidth(page)
    const stageBefore = await stage(page)
    await openBoardPreview(page)
    expect(stageBefore).toEqual({ width: 32, docked: false })
    await expectDocked(page)
    // 미리 보기가 값을 실제로 바꿔야 「돌아왔다」가 뜻이 있다.
    expect(await actionsWidth(page)).not.toBe(before)
    await closePreview(page)
    // 밀도 단계가 다 가라앉은 뒤의 값을 한 번만 본다 — poll 은 잠깐 지나가는 값에도 통과한다.
    expect(await actionsWidth(page)).toBe(before)
    expect(await stage(page)).toEqual(stageBefore)
  })

  test('아주 긴 파일 이름은 묶음 앞에서 잘린다', async ({ authenticatedPage: page }) => {
    await gotoBoardPost(page, { name: `${'아주긴이름'.repeat(40)}.png` })
    await openAiPanel(page)
    await openBoardPreview(page)
    await expect
      .poll(async () => {
        const title = await stableBox(page.getByTestId('viewer-title'))
        const chip = await stableBox(page.locator('[data-ai-chip]'))
        return title.x + title.width - chip.x
      })
      .toBeLessThanOrEqual(0)
  })

  // 404 처럼 페이지 헤더가 없는 화면에서도 AI 패널 대화의 첨부로 미리 보기를 열 수 있다 — 묶음이 들어갈 헤더 자리가 없다.
  test('페이지 헤더가 없는 화면에서도 묶음이 제목을 덮지 않는다', async ({ authenticatedPage: page }) => {
    // 가장 좁은 데스크톱 폭에 가장 넓은 패널 — 묶음이 왼쪽으로 가장 많이 밀린다.
    await page.setViewportSize({ width: 1024, height: 900 })
    await page.addInitScript(() => localStorage.setItem('ai-side-width', '600'))
    await stubHomeChatAttachments(page)
    await mockHelpBundle(page)
    await page.goto('/no-such-page')
    await expect(page.getByText('페이지를 찾을 수 없습니다')).toBeVisible()
    await openAiPanel(page)
    await page.getByTestId('chat-session-switcher').click()
    await page.getByTestId('chat-session-select').first().click()
    await page.getByTestId('attachment-image-open-77').click()
    await expect(page.getByTestId('preview-download')).toBeVisible()
    await settleTopCenter(page)
    await expectClear(page)
    // 묶음이 가장 많이 밀리는 배치라 제목이 남아 있는지만 본다.
    await expectTitleBeforeChip(page, 0)
  })

  test('여는 애니메이션(확대) 중에 잰 작은 값이 남지 않는다', async ({ authenticatedPage: page }) => {
    await gotoBoardPost(page)
    await openAiPanel(page)
    await restoreAnimations(page)
    await openBoardPreview(page)
    // 액션 자리 = 머리 줄 오른쪽 끝 - 좌우 여백 16 - 단추 묶음 왼쪽 끝. 확대 중(95%) 값이 남으면 이보다 작다.
    await expect
      .poll(async () => {
        const expected = await page.evaluate(() => {
          const actions = document.querySelector<HTMLElement>('[data-ai-cover-actions]')
          if (!actions) return NaN
          return actions.closest('header')!.getBoundingClientRect().right - 16 - actions.getBoundingClientRect().left
        })
        return Math.abs(parseFloat(await actionsWidth(page)) - expected)
      })
      .toBeLessThanOrEqual(1)
  })
})

// 옆 패널을 닫은 미리 보기는 화면 전체를 덮는다 — 그 머리 줄 위에도 묶음이 뜬다.
test.describe('AI 패널을 닫은 채 연 미리 보기(WP-3490)', { tag: '@layout' }, () => {
  for (const width of [1440, 1024]) {
    test(`${width}px 에서 아주 긴 파일 이름과 단추를 덮지 않는다`, async ({ authenticatedPage: page }) => {
      await gotoBoardPost(page, { width, name: `${'아주긴이름'.repeat(40)}.png` })
      await openBoardPreview(page)
      await expectClear(page)
      await expectTitleBeforeChip(page)
    })
  }

  // 미리 보기 뒤에 가려진 페이지 단추 폭까지 세면 묶음이 왼쪽으로 밀려 파일 이름이 사라진다.
  test('1024px 에서 페이지 헤더 단추가 넓어도 파일 이름이 남는다', async ({ authenticatedPage: page }) => {
    await gotoBoardPost(page, { width: 1024, name: `${'아주긴이름'.repeat(40)}.png` })
    // 단추가 많은 화면을 폭으로 흉내 낸다 — 화면마다 단추 구성이 바뀌어도 판정이 흔들리지 않게.
    // 요소에 직접 준다 — head 에 넣은 스타일은 문서를 이어 쓰는 다음 테스트에 남는다(reuse-app).
    await page.locator('[data-ai-actions]').evaluate((el: HTMLElement) => { el.style.minWidth = '700px' })
    await settleTopCenter(page)
    const before = { width: await actionsWidth(page), stage: await stage(page) }
    expect(parseFloat(before.width)).toBeGreaterThanOrEqual(700)
    await openBoardPreview(page)
    await expectClear(page)
    // 단추가 적은 화면에서 열었을 때와 같이 이름 자리가 넉넉해야 한다.
    await expectTitleBeforeChip(page, 200)
    await closePreview(page)
    expect({ width: await actionsWidth(page), stage: await stage(page) }).toEqual(before)
  })

  test('1024px 에서 HTML 스크립트 스위치를 덮지 않고 「?」가 눌린다', async ({ authenticatedPage: page }) => {
    await gotoPresentation(page, { width: 1024 })
    await openPresentationPreview(page)
    await expectClear(page)
    await expectOnTop(page, page.getByRole('switch', { name: '스크립트 실행' }), '[role="switch"]')
    await expectOnTop(page, page.locator('[data-ai-chip]').getByTestId('help-toggle'), '[data-testid="help-toggle"]')
  })

  test('1024px 에서 「Office에서 편집」을 덮지 않는다', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 1024, height: 900 })
    await page.route((u) => u.pathname === '/api/v1/drive/m365/libraries', (r) => r.fulfill({ json: m365Libraries() }))
    const folder = sharePointFolder({ items: [sharePointItem()] })
    await page.route((u) => u.pathname === '/api/v1/drive/m365/drives/b!t1/children', (r) => r.fulfill({ json: folder }))
    // 내용은 이 판정과 무관하다 — 미리 보기 머리 줄만 있으면 된다.
    await page.route((u) => u.pathname === '/api/v1/drive/m365/drives/b!t1/items/X1/content', (r) => r.fulfill({ status: 500, json: {} }))
    await mockHelpBundle(page)
    await page.goto('/drive/m365/drives/b!t1')
    await page.getByRole('button', { name: sharePointItem().name, exact: true }).click()
    await expect(page.getByTestId('viewer-office-edit')).toBeVisible()
    await settleTopCenter(page)
    await expectClear(page)
    await expectOnTop(page, page.getByTestId('viewer-office-edit'), '[data-testid="viewer-office-edit"]')
  })

  test('미리 보기를 닫으면 묶음이 열기 전 자리와 단계로 돌아온다', async ({ authenticatedPage: page }) => {
    await gotoPresentation(page, { width: 1024 })
    await settleTopCenter(page)
    const helpX = async () => (await stableBox(page.getByTestId('help-toggle'))).x
    const before = { x: await helpX(), stage: await stage(page) }
    await openPresentationPreview(page)
    await closePreview(page)
    expect(await stage(page)).toEqual(before.stage)
    expect(Math.abs((await helpX()) - before.x)).toBeLessThanOrEqual(1)
  })

  // 도움말 패널이 열려 있으면 미리 보기는 그 옆에 선다(WP-3507) — 좁아진 머리 줄에서도 파일 이름이 남고 묶음과 겹치지 않아야 한다.
  for (const width of [1440, 1024]) {
    test(`${width}px 에서 도움말 패널을 연 채 열어도 파일 이름이 남고 겹치지 않는다`, async ({ authenticatedPage: page }) => {
      const name = `${'아주긴이름'.repeat(20)}.html`
      await gotoPresentation(page, { width, name })
      await openHelpPanel(page)
      await settleTopCenter(page)
      const stageBefore = await stage(page)
      await openPresentationPreview(page, name)
      const viewer = await stableBox(page.getByTestId('attachment-viewer'))
      const help = await stableBox(page.getByTestId('help-panel'))
      expect(Math.abs(viewer.x + viewer.width - help.x)).toBeLessThanOrEqual(1)
      // 두 폭 모두 묶음이 페이지 헤더 안으로 들어간다 — 머리 줄 위에 뜬 단추가 하나도 없어야 파일 이름·단추를 덮지 않는다.
      await expectDocked(page)
      await expect(page.locator('[data-ai-chip] button')).toHaveCount(0)
      await expectDownloadClear(page)
      // 파일 이름 자리 — 실측 1440px 약 480px, 1024px 약 65px.
      expect((await stableBox(page.getByTestId('viewer-title'))).width).toBeGreaterThan(width === 1440 ? 400 : 50)
      await closePreview(page)
      expect(await stage(page)).toEqual(stageBefore)
    })
  }

  // 머리 줄 단추가 적은 이미지는 도움말 옆에서도 묶음이 위에 뜰 수 있다 — 뜬 채로 파일 이름·단추를 덮지 않는지 본다(WP-3507).
  test('1440px 에서 도움말 패널을 연 채 이미지를 열면 뜬 묶음이 긴 파일 이름과 단추를 덮지 않는다', async ({ authenticatedPage: page }) => {
    await gotoBoardPost(page, { name: `${'아주긴이름'.repeat(40)}.png` })
    await openHelpPanel(page)
    await settleTopCenter(page)
    await openBoardPreview(page)
    const viewer = await stableBox(page.getByTestId('attachment-viewer'))
    expect(Math.abs(viewer.x + viewer.width - (await stableBox(page.getByTestId('help-panel'))).x)).toBeLessThanOrEqual(1)
    await expectClear(page)
    await expectTitleBeforeChip(page)
  })

  // WP-3518: 닫을 때 묶음은 전환 없이 제자리로 간다 — 전환 끝 알림이 없어도 페이지 제목 폭을 다시 재야 한다.
  test('도움말 패널을 연 채 열었다 닫아도 긴 페이지 제목이 묶음 앞에서 끝난다', async ({ authenticatedPage: page }) => {
    await gotoPresentation(page, { spaceName: '아주긴공간이름'.repeat(40) })
    await openHelpPanel(page)
    // 전환을 되살린다 — 전환이 한 프레임에 끝나면 끝 알림이 늘 와서 놓친 재측정이 드러나지 않는다.
    await restoreAnimations(page)
    await settleTopCenter(page)
    /** 페이지 제목 묶음의 오른쪽 끝에서 AI·검색·「?」 묶음 왼쪽 끝까지의 거리 — 음수면 제목이 묶음 밑으로 들어갔다. */
    const gap = async () => {
      const title = await stableBox(page.locator('[data-ai-left-group]'))
      return (await stableBox(page.locator('[data-ai-chip]'))).x - (title.x + title.width)
    }
    // 제목이 폭 제한에 걸려 있어야 판정이 뜻이 있다(간격 16).
    expect(Math.abs((await gap()) - 16)).toBeLessThanOrEqual(1)
    await openPresentationPreview(page)
    const chipX = (await stableBox(page.locator('[data-ai-chip]'))).x
    // 미리 보기를 연 채 도움말을 닫아 묶음이 실제로 움직이게 한다 — 움직여야 「다시 쟀다」가 뜻이 있다(WP-3507: 열고 닫기만으로는 안 움직일 수 있다).
    await page.getByTestId('help-close').click()
    await expect(page.getByTestId('help-panel')).toBeHidden()
    await settleTopCenter(page)
    expect(Math.abs((await stableBox(page.locator('[data-ai-chip]'))).x - chipX)).toBeGreaterThan(50)
    await closePreview(page)
    expect(Math.abs((await gap()) - 16)).toBeLessThanOrEqual(1)
  })

  // 패널을 열고 닫으면 대화상자가 non-modal ↔ modal 로 다시 붙는다 — 밀도 판정이 그때 제목 표식의 값을 다시 읽어야 한다.
  test('패널을 열어 헤더로 들어간 묶음이 패널을 닫으면 다시 위에 뜬다', async ({ authenticatedPage: page }) => {
    await gotoPresentation(page, { width: 1024 })
    await openPresentationPreview(page)
    await expectClear(page)
    await openAiPanel(page)
    await expectDocked(page)
    await closeAiPanel(page)
    await expectClear(page)
  })
})
