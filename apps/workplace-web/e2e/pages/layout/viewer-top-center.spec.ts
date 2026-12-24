// viewer-top-center.spec.ts — 첨부 미리 보기 머리 줄과 상단 가운데 묶음(AI·검색·「?」)이 겹치지 않는지 브라우저로 판정한다(WP-3483).
// jsdom 이 잴 수 없는 기하(실제 상자 교차·히트테스트)만 본다 — 액션 자리 계산 규칙은 src/components/layout/useAiActionsWidth.test.tsx 가 지킨다.
import type { Page } from '@playwright/test'

import { createBoardPostDetail } from '../../../src/test/kits/board/factories'
import { restoreAnimations } from '../../fixtures/animations'
import { mockApi } from '../../fixtures/api-mock'
import { expect, test } from '../../fixtures/auth.fixture'
import { stubDriveFiles } from '../../fixtures/drive-mock'
import { mockHelpBundle } from '../../fixtures/help-bundle-mock'
import { expectOnTop } from '../../fixtures/mobile.fixture'
import { solidPng } from '../../fixtures/png'
import { stableBox } from '../../fixtures/wait'
import { stubBoard } from '../board/board-mocks'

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
  await settle(page)
}

async function openAiPanel(page: Page) {
  await page.keyboard.press('ControlOrMeta+k')
  await expect(page.getByTestId('ai-side-panel')).toBeVisible()
  await settle(page)
}

/** 묶음의 위치·액션 자리가 500ms 동안 그대로일 때까지 기다린다 — 밀도 단계(~250ms)와 left 전환(200ms)이 끝난 뒤에 판정하려고. */
async function settle(page: Page) {
  let previous = ''
  let since = Date.now()
  await expect
    .poll(
      async () => {
        const now = await page.evaluate(() => {
          const chip = document.querySelector<HTMLElement>('[data-ai-chip]')
          if (!chip) return ''
          const r = chip.getBoundingClientRect()
          return [r.left, r.width, chip.style.getPropertyValue('--ai-actions-width'), chip.hasAttribute('data-ai-docked')].join('|')
        })
        if (now !== previous) {
          previous = now
          since = Date.now()
        }
        return now !== '' && Date.now() - since >= 500
      },
      { intervals: [50] },
    )
    .toBe(true)
}

/** 틀의 --ai-actions-width 값. */
const actionsWidth = (page: Page) =>
  page.evaluate(() => document.querySelector<HTMLElement>('[data-ai-chip]')!.style.getPropertyValue('--ai-actions-width'))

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

test.describe('첨부 미리 보기와 상단 가운데 묶음(WP-3483)', { tag: '@layout' }, () => {
  test('AI 패널을 연 채 게시글 이미지를 열어도 단추가 겹치지 않는다', async ({ authenticatedPage: page }) => {
    await gotoBoardPost(page)
    await openAiPanel(page)
    await openBoardPreview(page)
    await expectClear(page)
  })

  test('늦게 붙는 HTML 스크립트 스위치까지 피해 선다', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await stubDriveFiles(page, [
      { id: 110, name: '발표.html', mimeType: 'text/html', body: '<!doctype html><html><body><p>x</p><script>1</script></body></html>' },
    ])
    await page.route(
      (u) => u.pathname === '/api/v1/drive/files/110/security-check',
      (r) =>
        r.fulfill({
          json: { status: 'DONE', risk: 'LOW', headline: '문제 없어 보여요', evidence: [], checkedAt: '2026-11-01T01:00:00Z', reason: null },
        }),
    )
    await mockHelpBundle(page)
    await page.goto('/drive/spaces/1')
    await expect(page.getByRole('button', { name: '발표.html', exact: true })).toBeVisible()
    await openAiPanel(page)
    // 전환을 되살린다 — 밀도 판정이 틀의 left transitionend 에서 다시 재는 실제 경로로 돌게.
    await restoreAnimations(page)
    await page.getByRole('button', { name: '발표.html', exact: true }).click()
    await expect(page.getByRole('switch', { name: '스크립트 실행' })).toBeVisible()
    await settle(page)
    await expectDownloadClear(page)
    // 묶음은 떠 있어도, 자리가 모자라 페이지 헤더 안(docked)에 들어가도 된다. 떠 있으면 「?」가 그 안에 보여야 한다.
    if ((await page.locator('[data-ai-chip][data-ai-docked]').count()) === 0) {
      await expect(page.locator('[data-ai-chip]').getByTestId('help-toggle')).toBeVisible()
    }
  })

  test('1024px 에서도 겹치지 않는다', async ({ authenticatedPage: page }) => {
    await gotoBoardPost(page, { width: 1024 })
    await openAiPanel(page)
    await openBoardPreview(page)
    await expect.poll(() => overlaps(page)).toEqual([])
    // 겹침 목록이 빈 까닭은 묶음이 페이지 헤더 자리로 들어갔기 때문이다.
    await expect(page.locator('[data-ai-chip]').getByTestId('help-toggle')).toHaveCount(0)
    await expect(page.locator('[data-ai-header-dock]').getByTestId('help-toggle')).toHaveCount(1)
  })

  test('미리 보기를 연 채 패널을 열면 비켜서고, 닫으면 처음 자리로 돌아온다', async ({ authenticatedPage: page }) => {
    await gotoBoardPost(page)
    await openBoardPreview(page)
    const x = async (testId: string) => (await stableBox(page.getByTestId(testId))).x
    const before = { help: await x('help-toggle'), download: await x('preview-download') }
    await openAiPanel(page)
    await expectClear(page)
    await page.getByTestId('ai-side-panel').getByRole('button', { name: '닫기', exact: true }).click()
    await expect(page.getByTestId('ai-side-panel')).toBeHidden()
    await settle(page)
    expect(Math.abs((await x('help-toggle')) - before.help)).toBeLessThanOrEqual(1)
    expect(Math.abs((await x('preview-download')) - before.download)).toBeLessThanOrEqual(1)
  })

  test('미리 보기를 닫으면 액션 자리가 페이지 값으로 돌아온다', async ({ authenticatedPage: page }) => {
    await gotoBoardPost(page)
    await openAiPanel(page)
    const before = await actionsWidth(page)
    await openBoardPreview(page)
    // 미리 보기가 값을 실제로 바꿔야 「돌아왔다」가 뜻이 있다.
    expect(await actionsWidth(page)).not.toBe(before)
    await page.getByTestId('attachment-viewer').getByRole('button', { name: '닫기', exact: true }).click()
    await expect(page.getByTestId('attachment-viewer')).toBeHidden()
    // 밀도 단계가 다 가라앉은 뒤의 값을 한 번만 본다 — poll 은 잠깐 지나가는 값에도 통과한다.
    await settle(page)
    expect(await actionsWidth(page)).toBe(before)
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
