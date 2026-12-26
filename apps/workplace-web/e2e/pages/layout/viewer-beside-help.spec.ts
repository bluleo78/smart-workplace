// viewer-beside-help.spec.ts — 첨부 미리 보기가 도움말 패널 옆으로 비켜서는지(WP-3507) 브라우저로 판정한다.
// 어느 창이 non-modal 인지·어느 칸을 막는지는 vitest 가 지킨다. 여기엔 jsdom 이 잴 수 없는 것만 둔다:
// 실제 상자 위치·가림(@layout), 손잡이 끌기와 포커스 복원 뒤 키보드(@input), PDF 를 다시 배치해도 보던 자리(@platform).
import type { Locator, Page } from '@playwright/test'

import { type DriveStubFile, stubDriveFiles } from '../../fixtures/drive-mock'
import { expect, test } from '../../fixtures/auth.fixture'
import { mockHelpBundle, openHelpPanel } from '../../fixtures/help-bundle-mock'
import { stubMailWithAttachments } from '../../fixtures/mail-viewer-mock'
import { expectOnTop } from '../../fixtures/mobile.fixture'
import { expectPdfPageVisible } from '../../fixtures/pdf'
import { stableBox } from '../../fixtures/wait'
import { settleTopCenter } from './settle-top-center'

/** 넘겨 볼 글 파일 둘. */
const TEXT_FILES: DriveStubFile[] = [
  { id: 80, name: 'a.txt', mimeType: 'text/plain', body: '첫째 파일' },
  { id: 81, name: 'b.txt', mimeType: 'text/plain', body: '둘째 파일' },
]

/** 드라이브 공간을 연다(미리 보기·도움말은 아직 닫힘). */
async function gotoDrive(page: Page, { width = 1440, height = 900, files = TEXT_FILES } = {}) {
  await page.setViewportSize({ width, height })
  await stubDriveFiles(page, files)
  await mockHelpBundle(page)
  await page.goto('/drive/spaces/1')
  await expect(page.getByRole('button', { name: files[0].name, exact: true })).toBeVisible()
}

/** 키보드로 미리 보기를 연다 — 패널을 연 좁은 창에서는 이름 칸 위에 다른 칸이 겹쳐 마우스로는 눌리지 않는다. */
async function openPreview(page: Page, name = TEXT_FILES[0].name) {
  await page.getByRole('button', { name, exact: true }).press('Enter')
  await expect(page.getByTestId('attachment-viewer')).toBeVisible()
  await settleTopCenter(page)
}

const viewer = (page: Page) => page.getByTestId('attachment-viewer')

/** 도움말을 패널의 ✕ 로 닫는다 — 미리 보기 위에서는 「?」가 헤더로 들어가 가려질 수 있다. */
async function closeHelp(page: Page) {
  await page.getByTestId('help-close').click()
  await expect(page.getByTestId('help-panel')).toBeHidden()
  await settleTopCenter(page)
}

/** 미리 보기 오른쪽 끝이 도움말 왼쪽 끝과 맞닿는다(±1px). */
async function expectBeside(page: Page) {
  await expect
    .poll(async () => {
      const box = await stableBox(viewer(page))
      return Math.abs(box.x + box.width - (await stableBox(page.getByTestId('help-panel'))).x)
    })
    .toBeLessThanOrEqual(1)
}

/** 도움말 폭 손잡이를 가로로 dx 만큼 끈다. */
async function dragHelpHandle(page: Page, dx: number) {
  const handle = await stableBox(page.getByTestId('help-resize-handle'))
  const x = handle.x + handle.width / 2
  const y = handle.y + handle.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + dx, y, { steps: 8 })
  await page.mouse.up()
}

/** 미리 보기가 화면 폭 전체를 덮는다. */
async function expectFullWidth(page: Page) {
  await expect
    .poll(async () => {
      const box = await stableBox(viewer(page))
      return [Math.round(box.x), Math.round(box.width)]
    })
    .toEqual([0, page.viewportSize()!.width])
}

test.describe('도움말 옆의 첨부 미리 보기 배치(WP-3507)', { tag: '@layout' }, () => {
  for (const width of [1440, 1024]) {
    test(`${width}px 에서 「?」를 누르면 미리 보기가 옆으로 비켜서고, 닫으면 화면 전체로 돌아온다`, async ({ authenticatedPage: page }) => {
      await gotoDrive(page, { width })
      await openPreview(page)
      await expectFullWidth(page)
      // 같은 DOM 노드인지 뒤에서 확인할 표시 — 다시 마운트되면 스크롤·재생이 사라진다.
      await viewer(page).evaluate((el) => el.setAttribute('data-e2e-kept', ''))
      await openHelpPanel(page)
      await expect(viewer(page)).toBeVisible()
      await expectBeside(page)
      await expect(page.locator('[data-ai-cover-title]')).toHaveAttribute('data-ai-cover-title', '')
      await closeHelp(page)
      await expectFullWidth(page)
      await expect(page.locator('[data-ai-cover-title]')).toHaveAttribute('data-ai-cover-title', 'modal')
      await expect(viewer(page)).toHaveAttribute('data-e2e-kept', '')
    })
  }

  for (const { width, stacked } of [
    { width: 1440, stacked: false },
    { width: 1024, stacked: true },
  ]) {
    test(`${width}px 에서 AI·도움말 패널을 둘 다 가리지 않는다`, async ({ authenticatedPage: page }) => {
      await gotoDrive(page, { width })
      await openHelpPanel(page)
      // AI 패널을 미리 보기보다 먼저 연다 — 「?」와 AI 칩이 아직 가려지지 않은 때.
      await page.keyboard.press('ControlOrMeta+k')
      await expect(page.getByTestId('ai-side-panel')).toBeVisible()
      await settleTopCenter(page)
      await openPreview(page)
      await expect(page.getByTestId('right-dock-stacked')).toHaveCount(stacked ? 1 : 0)
      // 입력 칸 가운데를 실제로 누를 수 있다(가려지거나 inert 면 히트 테스트에 잡히지 않는다).
      await expectOnTop(page, page.getByTestId('help-search'), '[data-testid="help-search"]')
      await expectOnTop(page, page.getByTestId('chat-input'), '[data-testid="chat-input"]')
      const box = await stableBox(viewer(page))
      for (const testId of ['help-panel', 'ai-side-panel']) {
        expect(box.x + box.width, testId).toBeLessThanOrEqual((await stableBox(page.getByTestId(testId))).x + 1)
      }
    })
  }
})

test.describe('도움말 옆의 첨부 미리 보기 조작(WP-3507)', { tag: '@input' }, () => {
  test('도움말 폭 손잡이를 끌면 미리 보기 오른쪽 끝이 따라오고 닫히지 않는다', async ({ authenticatedPage: page }) => {
    await gotoDrive(page)
    await openPreview(page)
    await openHelpPanel(page)
    await expectBeside(page)
    const right = async (target: Locator) => {
      const box = await stableBox(target)
      return box.x + box.width
    }
    const before = await right(viewer(page))
    await dragHelpHandle(page, -80)
    // 실제로 움직인 것까지 본다 — 「맞닿음」만 보면 손잡이가 듣지 않아도 통과한다.
    await expect.poll(async () => Math.abs(before - (await right(viewer(page))) - 80)).toBeLessThanOrEqual(2)
    await expectBeside(page)
    await expect(viewer(page)).toBeVisible()
  })

  test('1024px 에서 도움말을 ✕ 로 닫은 뒤 → 키로 다음 파일로 넘어간다', async ({ authenticatedPage: page }) => {
    await gotoDrive(page, { width: 1024 })
    await openPreview(page)
    await expect(page.getByTestId('preview-body')).toContainText('첫째 파일')
    await openHelpPanel(page)
    await expectBeside(page)
    await closeHelp(page)
    // 포커스는 다음 프레임에 돌아온다 — 직접 누르거나 focus() 하지 않는다(그것이 판정 대상이다).
    await expect.poll(() => viewer(page).evaluate((el) => el.contains(document.activeElement))).toBe(true)
    await page.keyboard.press('ArrowRight')
    await expect(page.getByTestId('preview-body')).toContainText('둘째 파일')
  })

  test('도움말 머리의 빈 곳을 누른 뒤 Esc 는 미리 보기가 아니라 도움말을 닫는다', async ({ authenticatedPage: page }) => {
    await gotoDrive(page, { width: 1024 })
    await openPreview(page)
    await openHelpPanel(page)
    await expectBeside(page)
    // 제목 글자는 포커스를 받지 않는 곳 — 누른 자리의 포커스 가능 조상이 없으면 브라우저는 포커스를 body 로 떨어뜨린다.
    await page.getByTestId('help-panel-header').getByRole('heading').click()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('help-panel')).toBeHidden()
    await expect(viewer(page)).toBeVisible()
    await expect.poll(() => viewer(page).evaluate((el) => el.contains(document.activeElement))).toBe(true)
    await page.keyboard.press('ArrowRight')
    await expect(page.getByTestId('preview-body')).toContainText('둘째 파일')
  })
})

test.describe('메일 쓰기 창을 연 채 보는 첨부 미리 보기(WP-3630)', () => {
  const dock = (page: Page) => page.getByTestId('mail-compose-dock')

  /** 메일 상세 옆에 쓰기 창을 띄워 제목을 쓴 뒤 첨부를 연다. */
  async function openWhileComposing(page: Page) {
    await page.setViewportSize({ width: 1440, height: 900 })
    await stubMailWithAttachments(page)
    await mockHelpBundle(page)
    await page.goto('/mail/1')
    await page.getByTestId('mail-row-10').click()
    await expect(page.getByTestId('mail-attachment-open-7')).toBeVisible()
    await page.getByTestId('mail-compose-new').click()
    await dock(page).getByPlaceholder('제목').fill('쓰던 메일')
    await page.getByTestId('mail-attachment-open-7').press('Enter')
    await expect(viewer(page)).toBeVisible()
    await settleTopCenter(page)
  }

  test('도움말을 열어도 쓰기 창이 도움말을 가리지 않고, 닫으면 쓰던 내용 그대로 돌아온다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await openWhileComposing(page)
    await openHelpPanel(page)
    await expectBeside(page)
    // 쓰기 창이 있던 자리(도움말 아래쪽)의 맨 위가 도움말이다.
    const help = await stableBox(page.getByTestId('help-panel'))
    const hit = await page.evaluate(
      ([x, y]) => document.elementFromPoint(x, y)?.closest('[data-testid="help-panel"], [data-testid="mail-compose-dock"]')?.getAttribute('data-testid'),
      [help.x + help.width / 2, help.y + help.height - 60] as const,
    )
    expect(hit).toBe('help-panel')
    await expect(dock(page)).toBeHidden()
    await page.mouse.click(help.x + help.width / 2, help.y + help.height - 60)
    await expect(viewer(page)).toBeVisible()

    await closeHelp(page)
    await page.keyboard.press('Escape')
    await expect(viewer(page)).toBeHidden()
    await expect(dock(page)).toBeVisible()
    await expect(dock(page).getByPlaceholder('제목')).toHaveValue('쓰던 메일')
  })

  test('미리 보기를 막 연 뒤 Shift+Tab 을 눌러도 가려진 쓰기 창으로 초점이 가지 않는다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await openWhileComposing(page)
    // 쓰기 창의 조작 요소 수보다 넉넉히 눌러 한 바퀴를 돈다.
    for (let i = 0; i < 40; i++) {
      await page.keyboard.press('Shift+Tab')
      expect(await dock(page).evaluate((el) => el.contains(document.activeElement)), `Shift+Tab ${i + 1}번째`).toBe(false)
    }
    await expect(viewer(page)).toBeVisible()
  })
})

test.describe('터치로 쓰는 도움말 옆의 첨부 미리 보기(WP-3507)', { tag: '@input' }, () => {
  // 모바일 판정은 폭(lg 미만)뿐이라 1024px 이상의 터치 화면(태블릿 가로·터치 노트북)은 데스크톱 배치를 쓴다.
  test.use({ hasTouch: true })

  test('누르면 사라지는 도움말 항목을 탭해도 미리 보기는 닫히지 않는다', async ({ authenticatedPage: page }) => {
    await gotoDrive(page, { width: 1024 })
    await openPreview(page)
    await openHelpPanel(page)
    await expectBeside(page)
    // 드라이브 주소에는 장이 없어 목차가 보인다 — 항목을 누르면 목차가 본문으로 바뀌며 누른 단추가 사라진다.
    await page.getByTestId('help-toc').getByRole('button', { name: '홈', exact: true }).tap()
    await expect(page.getByTestId('help-toc')).toHaveCount(0)
    await expect(page.getByTestId('help-panel-content')).toContainText('홈 첫머리 문단 1.')
    await expect(viewer(page)).toBeVisible()
  })
})

/**
 * 빈 Letter 크기 쪽이 pageCount 개인 PDF. 공용 sample-3p.pdf 는 3쪽이 마지막이라, 도움말 옆에서 쪽이 화면보다 작아지면
 * 3쪽 중간을 화면 위에 둘 수 없다(스크롤이 끝에 걸린다) — 뒤에 쪽이 더 있어야 한다.
 */
function blankPdf(pageCount: number) {
  const kids = Array.from({ length: pageCount }, (_, i) => `${i + 3} 0 R`).join(' ')
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${kids}] /Count ${pageCount} >>`,
    ...Array.from({ length: pageCount }, () => '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>'),
  ]
  let body = '%PDF-1.4\n'
  const offsets = objects.map((object, i) => {
    const offset = body.length
    body += `${i + 1} 0 obj\n${object}\nendobj\n`
    return `${String(offset).padStart(10, '0')} 00000 n \n`
  })
  const xref = body.length
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.join('')}`
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(body)
}

/** PDF 화면 위쪽 선이 걸친 쪽·그 쪽 안 비율과, 그 쪽 폭·남은 스크롤 여유. */
const pdfTopLine = (page: Page) =>
  page.getByTestId('pdf-document').evaluate((el) => {
    const viewTop = el.getBoundingClientRect().top
    const pages = [...el.querySelectorAll<HTMLElement>('[data-page]')].map((n) => n.getBoundingClientRect())
    const index = pages.findIndex((p) => p.top + p.height > viewTop)
    return {
      page: index + 1,
      ratio: (viewTop - pages[index].top) / pages[index].height,
      width: Math.round(pages[index].width),
      spare: el.scrollHeight - el.clientHeight - el.scrollTop,
    }
  })

/** PDF 3쪽 중간을 화면 위쪽 선에 둔다. */
async function scrollToThirdPageMiddle(page: Page) {
  await page.getByTestId('pdf-document').evaluate((el) => {
    const third = el.querySelector('[data-page="3"]')!.getBoundingClientRect()
    el.scrollTop += third.top + third.height * 0.5 - el.getBoundingClientRect().top
  })
  const line = await pdfTopLine(page)
  expect(line.page).toBe(3)
  expect(Math.abs(line.ratio - 0.5)).toBeLessThanOrEqual(0.02)
  return line
}

test('PDF 를 보던 중 도움말을 열고 닫아도 화면 위쪽 선이 같은 자리다(WP-3507)', { tag: '@platform' }, async ({ authenticatedPage: page }) => {
  // 1024px — 페이지 폭은 1000px 상한이라 넓은 창에서는 도움말을 열어도 다시 배치되지 않는다.
  await gotoDrive(page, {
    width: 1024,
    files: [{ id: 72, name: 'six.pdf', mimeType: 'application/pdf', body: blankPdf(6) }],
  })
  await openPreview(page, 'six.pdf')
  await expectPdfPageVisible(page)
  await expect(page.getByTestId('pdf-document').locator('canvas')).toHaveCount(6)
  const before = await scrollToThirdPageMiddle(page)
  // 끝에 걸려 잘린 자리가 아니다.
  expect(before.spare).toBeGreaterThan(0)

  /** 새 폭으로 다시 배치된 뒤에도 같은 쪽·비율이다. */
  const expectSameLine = async (widthChanged: (width: number) => boolean) => {
    await expect.poll(async () => widthChanged((await pdfTopLine(page)).width)).toBe(true)
    await settleTopCenter(page)
    const now = await pdfTopLine(page)
    expect(now.page).toBe(3)
    expect(Math.abs(now.ratio - before.ratio)).toBeLessThanOrEqual(0.02)
  }

  await openHelpPanel(page)
  await expectBeside(page)
  await expectSameLine((width) => width < before.width - 100)
  await closeHelp(page)
  await expectSameLine((width) => width === before.width)
})

/** 3쪽짜리 PDF 의 마지막 쪽 중간을 화면 위에 두고 연 뒤, 도움말을 열어 스크롤이 끝에 걸린 상태까지 만든다. */
async function clampAtDocumentEnd(page: Page) {
  // 1024×500 — 넓은 배치에서는 마지막 쪽 중간을 화면 위에 둘 수 있고, 좁아지면 쪽이 화면보다 낮아져 끝에 걸린다.
  await gotoDrive(page, {
    width: 1024,
    height: 500,
    files: [{ id: 72, name: 'three.pdf', mimeType: 'application/pdf', body: blankPdf(3) }],
  })
  await openPreview(page, 'three.pdf')
  await expectPdfPageVisible(page)
  await expect(page.getByTestId('pdf-document').locator('canvas')).toHaveCount(3)
  const before = await scrollToThirdPageMiddle(page)

  await openHelpPanel(page)
  await expectBeside(page)
  await expect.poll(async () => (await pdfTopLine(page)).width).toBeLessThan(before.width - 100)
  await settleTopCenter(page)
  // 실제로 끝에 걸렸다 — 같은 자리를 지킬 수 없어야 아래 판정이 뜻이 있다.
  const clamped = await pdfTopLine(page)
  expect(clamped.spare).toBeLessThanOrEqual(1)
  expect(clamped.page).toBeLessThan(3)
  return before
}

/** 도움말을 닫고 원래 폭으로 다시 배치된 뒤의 화면 위쪽 선이 expected 와 같다. */
async function closeHelpAndExpectLine(page: Page, width: number, expected: { page: number; ratio: number }) {
  await closeHelp(page)
  await expect.poll(async () => (await pdfTopLine(page)).width).toBe(width)
  await settleTopCenter(page)
  const now = await pdfTopLine(page)
  expect(now.page).toBe(expected.page)
  expect(Math.abs(now.ratio - expected.ratio)).toBeLessThanOrEqual(0.02)
}

test.describe('PDF 끝부분의 보던 자리(WP-3507)', { tag: '@platform' }, () => {
  test('마지막 쪽에서 도움말을 열어 끝에 걸려도, 폭을 더 바꾼 뒤 닫으면 보던 자리로 돌아온다', async ({ authenticatedPage: page }) => {
    const before = await clampAtDocumentEnd(page)
    // 손잡이를 끌어 폭을 여러 번 잇따라 바꿔도 처음 자리를 지켜야 한다.
    const narrowed = (await pdfTopLine(page)).width
    await dragHelpHandle(page, -80)
    await expect.poll(async () => (await pdfTopLine(page)).width).toBeLessThan(narrowed)
    await settleTopCenter(page)
    await closeHelpAndExpectLine(page, before.width, before)
  })

  test('끝에 걸린 뒤 사용자가 위로 스크롤하면, 닫아도 되돌아가지 않고 그 자리를 지킨다', async ({ authenticatedPage: page }) => {
    const before = await clampAtDocumentEnd(page)
    const clampedTop = await page.getByTestId('pdf-document').evaluate((el) => el.scrollTop)
    await page.getByTestId('pdf-document').hover()
    await page.mouse.wheel(0, -200)
    await expect.poll(() => page.getByTestId('pdf-document').evaluate((el) => el.scrollTop)).toBeLessThan(clampedTop - 150)
    await settleTopCenter(page)
    const scrolled = await pdfTopLine(page)
    await closeHelpAndExpectLine(page, before.width, scrolled)
  })
})
