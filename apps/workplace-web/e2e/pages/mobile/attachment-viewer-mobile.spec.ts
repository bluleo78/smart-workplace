// 통합 첨부 뷰어 모바일 배치·제스처(WP-278) — iPhone 13 뷰포트 + chromium(coarse 포인터).
// 터치는 CDP(e2e/fixtures/touch.ts)로만 만든다 — page.mouse 는 Touch Events·touch-action 경로를 타지 않는다.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import type { Locator, Page } from '@playwright/test'

import { type DriveStubFile, stubDriveFiles as stubDrive } from '../../fixtures/drive-mock'
import { expect, test } from '../../fixtures/mobile.fixture'
import { solidPng } from '../../fixtures/png'
import {
  centerOf,
  pausePageClock,
  type Pt,
  touchDoubleTap,
  touchDrag,
  touchPinch,
  touchPinchThenThirdFinger,
  touchScrollThenPinch,
  touchSwipeThenSecondFinger,
  touchTap,
} from '../../fixtures/touch'
import { trackRequests } from '../../fixtures/requests'
import { expectStays, nextFrame } from '../../fixtures/wait'
import { expectToggle } from '../../fixtures/selection'
import { expectPdfPageVisible } from '../../fixtures/pdf'

const SPACE_ID = 1
const HERE = path.dirname(fileURLToPath(import.meta.url))
const PDF = fs.readFileSync(path.join(HERE, '../../fixtures/sample-3p.pdf'))

/** 이 spec 의 드라이브 모킹 — 요약 기본은 DONE(✨ 보임), ⬇ 저장 확인용 /download 도 막는다. */
const stubDriveFiles = (page: Page, files: DriveStubFile[]) =>
  stubDrive(page, files, { spaceId: SPACE_ID, download: true, defaultSummary: { summary: '핵심 요약입니다.', status: 'DONE' } })

/** 목록에서 파일명을 탭해 뷰어를 연다. */
async function openViewer(page: Page, name: string) {
  await page.goto(`/drive/spaces/${SPACE_ID}`)
  await page.getByRole('button', { name, exact: true }).tap()
  await expect(page.getByTestId('preview-body')).toBeVisible()
}

/** 요소 안 비율 지점(fx·fy) — 확대 기준점 검증용. */
async function fractionOf(el: Locator, p: Pt) {
  const b = (await el.boundingBox())!
  return { fx: (p.x - b.x) / b.width, fy: (p.y - b.y) / b.height }
}
/** 요소 안 비율 지점이 지금 화면에서 기준점 p 와 얼마나 떨어져 있는지(px) — 확대 뒤에도 손가락 아래 같은 내용이 남았는가. */
async function anchorDrift(el: Locator, f: { fx: number; fy: number }, p: Pt) {
  const b = (await el.boundingBox())!
  return Math.hypot(b.x + f.fx * b.width - p.x, b.y + f.fy * b.height - p.y)
}
/** 확대 기준점 허용 오차(px) — 스크롤 정수 반올림·배율 둘째 자리 절사만큼. */
const ANCHOR_TOLERANCE_PX = 3

/** PDF 를 맨 아래로 스크롤한 뒤 3쪽의 화면에 보이는 부분 안쪽 한 점(가로 70%) — 앞 페이지 간격·여백이 쌓인 뒤 페이지 기준점 검증용. */
async function pointOnLastPdfPage(page: Page): Promise<Pt> {
  const doc = page.getByTestId('pdf-document')
  await doc.evaluate((el) => (el.scrollTop = el.scrollHeight))
  const p3 = page.getByTestId('pdf-page-3')
  await expect(p3).toBeInViewport()
  const d = (await doc.boundingBox())!
  const b = (await p3.boundingBox())!
  const top = Math.max(b.y, d.y)
  const bottom = Math.min(b.y + b.height, d.y + d.height)
  return { x: b.x + b.width * 0.7, y: top + (bottom - top) * 0.4 }
}

const IMG = (id: number, name = `사진${id}.png`): DriveStubFile => ({ id, name, mimeType: 'image/png', body: solidPng(800, 600) })
const MD = (id: number, name = `메모${id}.md`, body = '# 제목\n\n본문'): DriveStubFile => ({ id, name, mimeType: 'text/markdown', body })

test.describe('모바일 배치', () => {
  // 360·390 을 한 테스트에서 — 뷰어를 한 번만 열고 폭만 바꿔(setViewportSize, 모바일 배치 유지) 같은 단언을 두 폭에 건다.
  test('폭 360·390px — 상단 바(✕·이름·순번·⋯)와 하단 4칸, 가로 넘침 없음', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 360, height: 800 })
    await stubDriveFiles(page, [IMG(70), IMG(71), MD(72)])
    await openViewer(page, '사진70.png')
    const top = page.getByTestId('viewer-top-bar')
    const bar = page.getByTestId('viewer-action-bar')
    for (const width of [360, 390]) {
      await page.setViewportSize({ width, height: 800 })
      await expect(top.getByRole('button', { name: '닫기' })).toBeVisible()
      await expect(page.getByTestId('preview-meta')).toHaveText('1 / 3')
      // 4칸 순서·폭 — 각 칸이 바 폭의 1/4. 폭을 바꾼 직후라 재측정이 맞을 때까지 기다린다(드라이브 ☁ 빈칸도 같은 폭의 자리. 공유 칸이 canShare 거짓일 때 빈칸이 되는 것은 AttachmentViewer.mobile.test.tsx 가 본다).
      const ids = await bar.locator('[data-slot-id]').evaluateAll((els) => els.map((e) => e.getAttribute('data-slot-id')))
      expect(ids).toEqual(['save', 'share', 'drive', 'summary'])
      for (const id of ids) {
        await expect
          .poll(async () => Math.abs((await bar.locator(`[data-slot-id="${id}"]`).boundingBox())!.width - width / 4), { message: `${width}px ${id} 칸 폭` })
          .toBeLessThan(2)
      }
      // 드라이브 파일은 ☁ 없음(빈칸), ✨ 있음.
      await expect(bar.locator('[data-slot-id="drive"]')).toHaveAttribute('data-state', 'empty')
      await expect(page.getByTestId('viewer-slot-summary')).toBeEnabled()
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), { message: `${width}px 가로 넘침` }).toBe(true)
    }
  })

  test('360px — 긴 파일명은 앞부분만 말줄임되고 확장자는 늘 보인다(넘침 없음)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 360, height: 740 })
    const name = '2026_하반기_사업계획_도입제안서_최종_검토반영본_v3.png'
    await stubDriveFiles(page, [IMG(73, name)])
    await openViewer(page, name)
    const title = page.getByTestId('viewer-top-bar').getByTestId('viewer-title')
    const head = title.getByTestId('viewer-title-head')
    const tail = title.getByTestId('viewer-title-tail')
    // 꼬리(확장자 포함)는 줄지 않고 다 보이며 제목 상자 안에 있다.
    await expect(tail).toHaveText('v3.png')
    expect(await tail.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    const tb = (await title.boundingBox())!
    const kb = (await tail.boundingBox())!
    expect(kb.x).toBeGreaterThanOrEqual(tb.x - 0.5)
    expect(kb.x + kb.width).toBeLessThanOrEqual(tb.x + tb.width + 0.5)
    // 앞부분은 실제로 잘렸다(넘침을 말줄임으로 흡수) — 그래도 제목 자체는 넘치지 않는다.
    expect(await head.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true)
    expect(await title.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    // 접근 이름은 전체 파일명 + 미리보기 그대로.
    await expect(page.getByRole('dialog')).toHaveAccessibleName(`${name} 미리보기`)
  })

  // WP-1234: 드라이브 파일 ⋯ 의 유일한 항목이던 「링크 복사」가 상단 바 ⬆︎ 공유 시트로 옮겨 ⋯ 는 그리지 않는다.
  // 그 자리의 ⬆︎ 시트 항목이 터치 높이 44px 이상이고, 상단 바(✕·제목·⬆︎)가 360px 안에 들어가는지 본다.
  test('360px — 상단 바 ⬆︎ 공유 시트 항목은 터치 높이 44px 이상, 바와 시트가 화면 안', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 360, height: 740 })
    await stubDriveFiles(page, [IMG(70)])
    await openViewer(page, '사진70.png')
    const bar = page.getByTestId('viewer-top-bar')
    await expect(bar.getByRole('button', { name: '더 보기' })).toHaveCount(0)
    const share = bar.getByTestId('mobile-share-button')
    const sb = (await share.boundingBox())!
    expect(sb.x + sb.width).toBeLessThanOrEqual(360)
    await share.tap()
    const sheet = page.getByTestId('share-sheet')
    const items = sheet.locator('[data-testid^="mobile-action-"]')
    await expect(items.first()).toBeVisible()
    for (const b of await items.evaluateAll((els) => els.map((e) => e.getBoundingClientRect()))) {
      expect(b.height).toBeGreaterThanOrEqual(44)
      expect(b.right).toBeLessThanOrEqual(360 + 0.5)
    }
  })

  test('넘겨도 하단 칸 위치가 변하지 않는다 — ✨ 가 없는 파일은 그 칸만 비운다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await stubDriveFiles(page, [IMG(70), { ...IMG(71), summary: 403 }])
    await openViewer(page, '사진70.png')
    const bar = page.getByTestId('viewer-action-bar')
    await expect(page.getByTestId('viewer-slot-summary')).toBeVisible()
    const before = await Promise.all(['save', 'share', 'drive', 'summary'].map((id) => bar.locator(`[data-slot-id="${id}"]`).boundingBox()))
    await page.getByRole('button', { name: '다음 파일' }).tap()
    await expect(page.getByTestId('preview-meta')).toHaveText('2 / 2')
    await expect(bar.locator('[data-slot-id="summary"]')).toHaveAttribute('data-state', 'empty')
    const after = await Promise.all(['save', 'share', 'drive', 'summary'].map((id) => bar.locator(`[data-slot-id="${id}"]`).boundingBox()))
    for (let k = 0; k < 4; k++) {
      expect(after[k]!.x).toBeCloseTo(before[k]!.x, 0)
      expect(after[k]!.width).toBeCloseTo(before[k]!.width, 0)
    }
  })

  test('⬇ 저장은 파일을 내려받는다', { tag: '@platform' }, async ({ authenticatedPage: page }) => {
    await stubDriveFiles(page, [MD(72, 'note.md')])
    await openViewer(page, 'note.md')
    const download = page.waitForEvent('download')
    await page.getByTestId('preview-download').tap()
    expect((await download).suggestedFilename()).toBe('note.md')
  })

  test('열린 동안 상태바(theme-color)는 뷰어 배경색, 닫으면 원래 색으로 돌아온다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await stubDriveFiles(page, [IMG(70)])
    const color = () => page.locator('meta[name="theme-color"]').getAttribute('content')
    await page.goto(`/drive/spaces/${SPACE_ID}`)
    const original = await color()
    await page.getByRole('button', { name: '사진70.png', exact: true }).tap()
    await expect(page.getByTestId('preview-body')).toBeVisible()
    // 리터럴 검정이 아니라 뷰어 배경 레이어(bg-background 토큰)의 실제 색 — 상태바가 뷰어 배경과 이어진다.
    const backdropRgb = await page.getByTestId('viewer-backdrop').evaluate((el) => {
      const ctx = document.createElement('canvas').getContext('2d')!
      ctx.fillStyle = getComputedStyle(el).backgroundColor
      ctx.fillRect(0, 0, 1, 1)
      const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data
      return `rgb(${r}, ${g}, ${b})`
    })
    await expect.poll(color).toBe(backdropRgb)
    // 다크 배경이라 어둡다(각 채널 낮음) — 앱 보라색이 남지 않았다.
    expect(backdropRgb.match(/\d+/g)!.map(Number).every((v) => v < 48)).toBe(true)
    await page.getByTestId('viewer-top-bar').getByRole('button', { name: '닫기' }).tap()
    await expect(page.getByTestId('attachment-viewer')).toHaveCount(0)
    await expect.poll(color).toBe(original)
  })
})

test.describe('AI 요약 시트', () => {
  test('✨ 요약 → 반 높이 다크 시트, ⤢ 펼치기로 거의 전체, 요약 닫기로 닫힘', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await stubDriveFiles(page, [MD(80, 'plan.md')])
    await openViewer(page, 'plan.md')
    // 모바일은 저장된 패널 상태와 무관하게 닫힌 채 연다(판정 R10).
    await expect(page.getByTestId('viewer-summary-sheet')).toHaveCount(0)
    // WP-368 — ✨ 요약 토글이 켜진 동안은 글자가 primary 로 보이고(TOGGLE_ON_TEXT), 닫으면 원래 색으로 돌아온다.
    const slot = page.getByTestId('viewer-slot-summary')
    await expectToggle(slot, false, { textOnly: true })
    const offColor = await slot.evaluate((el) => getComputedStyle(el).color)
    await slot.tap()
    await expectToggle(slot, true, { textOnly: true })
    expect(await slot.evaluate((el) => getComputedStyle(el).color)).not.toBe(offColor)
    const sheet = page.getByTestId('viewer-summary-sheet')
    await expect(sheet.getByTestId('drive-summary-card')).toContainText('핵심 요약입니다.')
    // 보이는 "AI 요약" 제목은 카드 머리글 하나뿐(시트 자체 제목 없음) — 시트 접근 이름은 그대로 "AI 요약".
    await expect(sheet.getByRole('heading', { name: 'AI 요약' })).toHaveCount(0)
    await expect(sheet).toHaveAccessibleName('AI 요약')
    await expect(sheet.getByTestId('viewer-summary-sheet-handle')).toBeVisible()
    const vh = page.viewportSize()!.height
    const half = (await sheet.boundingBox())!.height
    expect(Math.abs(half - vh / 2)).toBeLessThan(vh * 0.08)
    const expand = sheet.getByRole('button', { name: '펼치기' })
    await expect(expand).toHaveAttribute('aria-expanded', 'false')
    await expand.tap()
    await expect(sheet.getByRole('button', { name: '접기' })).toHaveAttribute('aria-expanded', 'true')
    await expect.poll(async () => (await sheet.boundingBox())!.height).toBeGreaterThan(vh * 0.8)
    // 시트는 뷰어 다크 토큰 안에 있다(.dark 루트의 자손 — 하드코딩 색 없이 다크).
    expect(await sheet.evaluate((el) => el.closest('.dark') != null)).toBe(true)
    await sheet.getByRole('button', { name: '요약 닫기' }).tap()
    await expect(sheet).toHaveCount(0)
    await expectToggle(slot, false, { textOnly: true })
  })
})

test.describe('AI 요약 시트 — 배치 전환', { tag: '@layout' }, () => {
  test('데스크톱 배치에서 펼친 패널은 모바일 배치로 바뀌어도 시트로 따라오지 않는다(판정 R10)', async ({ authenticatedPage: page }) => {
    await stubDriveFiles(page, [MD(80, 'plan.md')])
    // 데스크톱 마지막 상태 = 펼침.
    await page.addInitScript(() => localStorage.setItem('attachment-viewer:summary-panel', '1'))
    await openViewer(page, 'plan.md')
    const vp = page.viewportSize()!
    // 창을 넓혀 데스크톱 배치 — 저장된 대로 사이드 패널이 펼쳐진다.
    await page.setViewportSize({ width: 1280, height: 800 })
    await expect(page.getByTestId('viewer-side-panel')).toBeVisible()
    // 다시 모바일 폭(회전·창 축소) — 패널이 본문 절반을 가리는 시트로 바뀌지 않고 닫힌 채다.
    await page.setViewportSize(vp)
    await expect(page.getByTestId('viewer-action-bar')).toBeVisible()
    await expect(page.getByTestId('viewer-summary-sheet')).toHaveCount(0)
    await expect(page.getByTestId('viewer-slot-summary')).toHaveAttribute('aria-pressed', 'false')
  })
})

test.describe('참조된 곳 띠', { tag: '@layout' }, () => {
  test('바 위에 띠가 얹혀도 문서 끝줄이 띠에 가려지지 않는다', async ({ authenticatedPage: page }) => {
    // ✨ 불가(403) + 참조 여러 건 → 띠가 하단 바 위에 얹힌다(판정 R11).
    const lines = Array.from({ length: 80 }, (_, i) => `줄 ${i + 1}`).join('\n\n')
    const backlinks = [1, 2, 3].map((n) => ({ sourceType: 'ISSUE', sourceId: n, label: `WP-${n} 검토`, deepLink: `/projects/WP/issues/${n}` }))
    await stubDriveFiles(page, [{ ...MD(85, 'long.md', `${lines}\n\n마지막 줄`), summary: 403, backlinks }])
    await openViewer(page, 'long.md')
    const strip = page.getByTestId('viewer-action-bar').getByTestId('file-backlinks')
    await expect(strip).toBeVisible()
    const body = page.getByTestId('preview-body')
    const last = body.getByText('마지막 줄')
    await expect(last).toBeAttached()
    // 띠 높이까지 반영된 여백으로 맨 끝까지 스크롤한 뒤, 끝줄이 하단 겹침 바(띠 포함) 위에 있어야 한다.
    await expect
      .poll(async () => {
        await body.evaluate((el) => el.scrollTo(0, el.scrollHeight))
        const lastBox = (await last.boundingBox())!
        const barBox = (await page.getByTestId('viewer-action-bar').boundingBox())!
        return lastBox.y + lastBox.height <= barBox.y
      })
      .toBe(true)
  })
})

test.describe('바 숨김과 본문 여백', { tag: '@layout' }, () => {
  test('가로 모드(바 기본 숨김) PDF 는 위아래 빈 띠 없이 화면 높이를 다 쓰고, 탭해 바를 보이면 여백이 돌아온다', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 844, height: 390 })
    await stubDriveFiles(page, [{ id: 74, name: 'doc.pdf', mimeType: 'application/pdf', body: PDF }])
    await openViewer(page, 'doc.pdf')
    await expectPdfPageVisible(page)
    await expect(page.getByTestId('viewer-top-bar')).toHaveAttribute('inert', '')
    const body = page.getByTestId('preview-body')
    const pad = () => body.evaluate((el) => [getComputedStyle(el).paddingTop, getComputedStyle(el).paddingBottom])
    // 바가 숨은 동안 본문(pdf-document 바깥)에는 여백이 없고, PDF 스크롤러가 화면 높이를 거의 다 쓴다.
    await expect.poll(pad).toEqual(['0px', '0px'])
    await expect.poll(async () => (await page.getByTestId('pdf-document').boundingBox())!.height).toBeGreaterThanOrEqual(388)
    // 탭해서 바를 보이면 끝줄이 바에 가리지 않도록 여백이 다시 붙는다.
    await touchTap(page, await centerOf(page.getByTestId('viewer-stage')))
    await expect(page.getByTestId('viewer-top-bar')).not.toHaveAttribute('inert', '')
    await expect.poll(async () => (await pad())[0]).not.toBe('0px')
  })
})

const LONG_MD = `# 긴 문서\n\n${Array.from({ length: 120 }, (_, k) => `${k + 1}번째 줄 내용입니다.`).join('\n\n')}`
/** 열이 많은 CSV — 390px 에서 가로로 넘친다. */
const WIDE_CSV = [
  Array.from({ length: 14 }, (_, k) => `열${k + 1}`).join(','),
  ...Array.from({ length: 6 }, (_, r) => Array.from({ length: 14 }, (_, k) => `값${r}-${k}`).join(',')),
].join('\n')

test.describe('스와이프 넘김', { tag: '@input' }, () => {
  test('왼쪽으로 폭 25% 넘게 밀면 다음, 오른쪽이면 이전', async ({ authenticatedPage: page }) => {
    await stubDriveFiles(page, [IMG(70), IMG(71), IMG(72)])
    await openViewer(page, '사진70.png')
    const c = await centerOf(page.getByTestId('viewer-stage'))
    await touchDrag(page, c, { x: c.x - 180, y: c.y })
    await expect(page.getByTestId('preview-meta')).toHaveText('2 / 3')
    await touchDrag(page, c, { x: c.x + 180, y: c.y })
    await expect(page.getByTestId('preview-meta')).toHaveText('1 / 3')
  })

  test('넓은 표는 내용이 먼저 — 가장자리에 닿은 뒤 다시 밀어야 다음 파일', async ({ authenticatedPage: page }) => {
    await stubDriveFiles(page, [{ id: 75, name: 'wide.csv', mimeType: 'text/csv', body: WIDE_CSV }, IMG(76)])
    await openViewer(page, 'wide.csv')
    const table = page.getByTestId('csv-table')
    await expect(table).toBeVisible()
    const c = await centerOf(table)
    await touchDrag(page, { x: c.x + 100, y: c.y }, { x: c.x - 100, y: c.y })
    // 넘기지 않은 것뿐 아니라 표가 실제로 먼저 스크롤됐는지 — 제스처가 아무 일도 안 한 경우와 구분.
    await expect.poll(() => table.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0)
    await expect(page.getByTestId('preview-meta')).toHaveText('1 / 2')
    // 오른쪽 끝까지 스크롤된 상태에서 다시 밀면 넘어간다.
    await table.evaluate((el) => (el.scrollLeft = el.scrollWidth))
    await touchDrag(page, { x: c.x + 100, y: c.y }, { x: c.x - 100, y: c.y })
    await expect(page.getByTestId('preview-meta')).toHaveText('2 / 2')
  })

  test('세로 끌기는 문서 스크롤(네이티브) — 넘기지 않는다, 가로 스와이프는 스크롤을 건드리지 않는다', async ({ authenticatedPage: page }) => {
    await stubDriveFiles(page, [MD(77, 'long.md', LONG_MD), IMG(78)])
    await openViewer(page, 'long.md')
    const body = page.getByTestId('preview-body')
    await expect(body).toContainText('1번째 줄')
    const c = await centerOf(body)
    await touchDrag(page, { x: c.x, y: c.y + 150 }, { x: c.x, y: c.y - 150 })
    await expect.poll(() => body.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
    await expect(page.getByTestId('preview-meta')).toHaveText('1 / 2')
    // 스크롤된 문서 위에서도 가로 스와이프는 넘김(가로 스크롤 영역이 없으므로).
    await touchDrag(page, c, { x: c.x - 180, y: c.y })
    await expect(page.getByTestId('preview-meta')).toHaveText('2 / 2')
  })

  test('스와이프 도중 두 번째 손가락이 닿으면 넘기지 않는다', async ({ authenticatedPage: page }) => {
    await stubDriveFiles(page, [MD(72), IMG(73)])
    await openViewer(page, '메모72.md')
    const c = await centerOf(page.getByTestId('viewer-stage'))
    await touchSwipeThenSecondFinger(page, c, -180)
    await expect(page.getByTestId('preview-meta')).toHaveText('1 / 2')
    await expect.poll(() => page.getByTestId('viewer-stage').evaluate((el) => getComputedStyle(el).transform)).toBe('none')
  })

  test('iPad 가로(1180px, 터치) — 데스크톱 배치에서도 스와이프가 동작한다', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 1180, height: 820 })
    await stubDriveFiles(page, [IMG(70), IMG(71)])
    await openViewer(page, '사진70.png')
    // 데스크톱 배치 — 하단 바 없음, 헤더 다운로드 있음.
    await expect(page.getByTestId('viewer-action-bar')).toHaveCount(0)
    await expect(page.getByTestId('preview-download')).toBeVisible()
    const c = await centerOf(page.getByTestId('viewer-stage'))
    await touchDrag(page, c, { x: c.x - 400, y: c.y })
    await expect(page.getByTestId('preview-meta')).toContainText('2 / 2')
  })
})

test.describe('아래로 닫기·탭 바 토글', { tag: '@input' }, () => {
  test('원래 크기 이미지에서 아래로 쓸면 닫히고 URL 의 preview 도 사라진다', async ({ authenticatedPage: page }) => {
    await stubDriveFiles(page, [IMG(70)])
    await openViewer(page, '사진70.png')
    const c = await centerOf(page.getByTestId('viewer-stage'))
    await touchDrag(page, { x: c.x, y: c.y - 100 }, { x: c.x, y: c.y + 250 })
    await expect(page.getByTestId('attachment-viewer')).toHaveCount(0)
    await expect(page).toHaveURL(new RegExp(`/drive/spaces/${SPACE_ID}$`))
  })

  test('문서는 맨 위에서 당길 때만 닫힌다 — 중간이면 스크롤', async ({ authenticatedPage: page }) => {
    await stubDriveFiles(page, [MD(77, 'long.md', LONG_MD)])
    await openViewer(page, 'long.md')
    const body = page.getByTestId('preview-body')
    await expect(body).toContainText('1번째 줄')
    await body.evaluate((el) => (el.scrollTop = 600))
    const c = await centerOf(body)
    await touchDrag(page, { x: c.x, y: c.y - 120 }, { x: c.x, y: c.y + 120 })
    await expect(page.getByTestId('attachment-viewer')).toBeVisible()
    await body.evaluate((el) => (el.scrollTop = 0))
    await touchDrag(page, { x: c.x, y: c.y - 120 }, { x: c.x, y: c.y + 220 })
    await expect(page.getByTestId('attachment-viewer')).toHaveCount(0)
  })

  test('숨긴 바에는 Tab 이 들어가지 않는다', async ({ authenticatedPage: page }) => {
    await stubDriveFiles(page, [IMG(70), IMG(71)])
    await openViewer(page, '사진70.png')
    await touchTap(page, await centerOf(page.getByTestId('viewer-stage')))
    await expect(page.getByTestId('viewer-top-bar')).toHaveAttribute('inert', '')
    for (let k = 0; k < 6; k++) {
      await page.keyboard.press('Tab')
      const inBars = await page.evaluate(() =>
        !!document.activeElement?.closest('[data-testid="viewer-top-bar"], [data-testid="viewer-action-bar"]'))
      expect(inBars).toBe(false)
    }
  })

  // 참고: 탭의 click 이 포커스를 본문·다이얼로그로 옮기므로 이 테스트는 R7 없이도 통과할 수 있다 — R7 은 방어적 규칙(블루투스 키보드·스크린리더 경로)이고 회귀 신호로만 둔다.
  test('끝까지 스와이프한 뒤에도 탭이 바를 숨긴다(제스처 넘김은 ‹ › 로 포커스를 옮기지 않음)', async ({ authenticatedPage: page }) => {
    await stubDriveFiles(page, [IMG(70), IMG(71)])
    await openViewer(page, '사진70.png')
    const c = await centerOf(page.getByTestId('viewer-stage'))
    await touchDrag(page, c, { x: c.x - 180, y: c.y })
    await expect(page.getByTestId('preview-meta')).toHaveText('2 / 2')
    await touchTap(page, c)
    await expect(page.getByTestId('viewer-top-bar')).toHaveAttribute('inert', '')
  })

  test('탭 직후(300ms 안) 스와이프하면 대기 중이던 바 토글이 취소된다', async ({ authenticatedPage: page }) => {
    await stubDriveFiles(page, [IMG(70), IMG(71)])
    await openViewer(page, '사진70.png')
    const c = await centerOf(page.getByTestId('viewer-stage'))
    // 타이머를 멈춰 둔다 — 탭과 스와이프 사이 CDP 왕복이 벽시계 300ms 를 넘어도 토글 타이머가 먼저 터지지 않게(결정적).
    await pausePageClock(page)
    await touchTap(page, c)
    await touchDrag(page, c, { x: c.x - 180, y: c.y })
    await expect(page.getByTestId('preview-meta')).toHaveText('2 / 2')
    // 탭 판정 지연(300ms)을 넘겨 흘려도 취소된 토글은 터지지 않는다.
    await page.clock.runFor(400)
    await expect(page.getByTestId('viewer-top-bar')).not.toHaveAttribute('inert', '')
  })

  test('요약 시트가 열린 동안 Tab 은 덮인 액션 바로 새지 않고, 본문을 탭해도 바를 숨기지 않는다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await stubDriveFiles(page, [MD(80, 'plan.md')])
    await openViewer(page, 'plan.md')
    await page.getByTestId('viewer-slot-summary').tap()
    const sheet = page.getByTestId('viewer-summary-sheet')
    await expect(sheet.getByTestId('drive-summary-card')).toBeVisible()
    // 시트가 열린 동안 액션 바는 inert 라 Tab 을 아무리 눌러도 초점이 바로 새지 않는다 — jsdom 은 inert 를 넘는 Tab 을 못 잰다.
    await expect(page.getByTestId('viewer-action-bar')).toHaveAttribute('inert', '')
    // 액션 바는 DOM 에서 시트 앞에 있어 Tab 만으로는 닿지 않을 수 있다 — 앞(Shift+Tab)·뒤(Tab) 양쪽으로 돌아
    // inert 가 빠지면 실제로 바에 닿는 경로를 지나게 한다(깨기 확인: inert 에서 covered 를 빼면 실패).
    for (const key of ['Shift+Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab', 'Tab', 'Tab', 'Tab', 'Tab', 'Tab', 'Tab', 'Tab', 'Tab']) {
      await page.keyboard.press(key)
      expect(await page.evaluate(() => !!document.activeElement?.closest('[data-testid="viewer-action-bar"]'))).toBe(false)
    }
    // 시트는 무대 밖이라 시트 위 탭은 애초에 제스처를 타지 않는다 — 시트가 열린 채 "무대"(시트에 가리지 않은 위쪽 본문)를 탭해
    // toggleBars 의 sheetOpen 가드가 실제로 막는지 확인한다.
    const stage = page.getByTestId('viewer-stage')
    const sb = (await stage.boundingBox())!
    const top = (await sheet.boundingBox())!.y
    // 상단 바(약 56px) 아래 ~ 시트 위 사이의 본문 지점.
    const y = sb.y + 80
    expect(y).toBeLessThan(top)
    await pausePageClock(page)
    await touchTap(page, { x: sb.x + sb.width / 2, y })
    // 탭 판정 지연(300ms)을 흘려 토글 타이머가 실제로 돈 뒤에도 sheetOpen 가드로 바가 그대로다.
    await page.clock.runFor(400)
    await expect(page.getByTestId('viewer-top-bar')).not.toHaveAttribute('inert', '')
  })

  test('가로 모드(844×390)는 넘침 없이 전체 화면이고 바가 기본 숨김, 탭하면 표시 — 세로로 돌리면 다시 보이고 넘침 없음', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 844, height: 390 })
    await stubDriveFiles(page, [IMG(70), IMG(71)])
    await openViewer(page, '사진70.png')
    // 뷰어가 가로 화면을 꽉 채운다(전체 화면) — 별도 테스트였던 가로 모드 box 단언을 여기에 합쳤다.
    const box = (await page.getByTestId('attachment-viewer').boundingBox())!
    expect(Math.round(box.width)).toBe(844)
    expect(Math.round(box.height)).toBe(390)
    await expect(page.getByTestId('viewer-top-bar')).toHaveAttribute('inert', '')
    await touchTap(page, await centerOf(page.getByTestId('viewer-stage')))
    await expect(page.getByTestId('viewer-top-bar')).not.toHaveAttribute('inert', '')
    await page.setViewportSize({ width: 390, height: 844 })
    // 페이지가 세로를 실제로 한 프레임 겪게 한다 — 방향 미디어 쿼리 change 는 다음 렌더링 단계에서야 발화한다.
    // 바로 아래 단언은 이미 표시 상태라 즉시 통과하므로, 이 동기화 없이 곧장 가로로 돌리면 부하 중엔 세로 프레임이 한 번도
    // 돌지 않아 뷰어가 회전을 못 본 채(가로→가로) 낡은 '표시'를 유지한다 — 실제 회전(세로를 거침)을 재현하지 못한 것(WP-319).
    await nextFrame(page)
    await expect(page.getByTestId('viewer-top-bar')).not.toHaveAttribute('inert', '')
    await page.setViewportSize({ width: 844, height: 390 })
    await expect(page.getByTestId('viewer-top-bar')).toHaveAttribute('inert', '')
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  })
})

test.describe('핀치·두 번 탭 확대', { tag: '@input' }, () => {
  test('이미지 두 번 탭 = 2배(탭 지점 기준), 다시 두 번 탭 = 맞춤 — 바는 토글되지 않는다', async ({ authenticatedPage: page }) => {
    await stubDriveFiles(page, [IMG(70)])
    await openViewer(page, '사진70.png')
    const stage = page.getByTestId('viewer-stage')
    const img = page.getByRole('img', { name: '사진70.png' })
    await expect(img).toBeVisible()
    const w1 = (await img.boundingBox())!.width
    const b = (await stage.boundingBox())!
    // 이미지는 rAF 가 필요 없어 타이머를 멈춰 둔다 — 두 탭 사이에 단일 탭 토글(300ms)이 벽시계로 터지는 경합 제거.
    await pausePageClock(page)
    await touchDoubleTap(page, { x: b.x + b.width * 0.8, y: b.y + b.height / 2 })
    await expect(stage).toHaveAttribute('data-zoom', '2')
    await expect.poll(async () => (await img.boundingBox())!.width).toBeGreaterThan(w1 * 1.8)
    // 오른쪽을 두 번 탭했으니 그 지점이 제자리에 남도록 오른쪽으로 스크롤돼 있다.
    await expect.poll(() => page.getByTestId('preview-body').evaluate((el) => el.scrollLeft)).toBeGreaterThan(0)
    // 두 번 탭 뒤 단일 탭 판정 지연(300ms)을 흘려도 바가 토글되지 않는다.
    await page.clock.runFor(400)
    await expect(page.getByTestId('viewer-top-bar')).not.toHaveAttribute('inert', '')
    await touchDoubleTap(page, { x: b.x + b.width / 2, y: b.y + b.height / 2 })
    await expect(stage).toHaveAttribute('data-zoom', '1')
  })

  test('이미지 핀치로 벌리면 확대(최대 3배), 모으면 맞춤 아래로 내려가지 않는다', async ({ authenticatedPage: page }) => {
    await stubDriveFiles(page, [IMG(70)])
    await openViewer(page, '사진70.png')
    const stage = page.getByTestId('viewer-stage')
    await expect(page.getByRole('img', { name: '사진70.png' })).toBeVisible()
    const c = await centerOf(stage)
    await touchPinch(page, c, 80, 200)
    await expect.poll(async () => Number(await stage.getAttribute('data-zoom'))).toBeGreaterThan(1.5)
    await touchPinch(page, c, 60, 600)
    await expect(stage).toHaveAttribute('data-zoom', '3')
    await touchPinch(page, c, 300, 40)
    await expect(stage).toHaveAttribute('data-zoom', '1')
    await expect.poll(() => stage.evaluate((el) => getComputedStyle(el).transform)).toBe('none')
  })

  test('확대한 이미지는 가로 끌기가 넘김이 아니라 팬', async ({ authenticatedPage: page }) => {
    await stubDriveFiles(page, [IMG(70), IMG(71)])
    await openViewer(page, '사진70.png')
    const stage = page.getByTestId('viewer-stage')
    await expect(page.getByRole('img', { name: '사진70.png' })).toBeVisible()
    const c = await centerOf(stage)
    await touchDoubleTap(page, c)
    await expect(stage).toHaveAttribute('data-zoom', '2')
    await touchDrag(page, c, { x: c.x - 120, y: c.y })
    await expect(page.getByTestId('preview-meta')).toHaveText('1 / 2')
  })

  test('PDF 핀치 확대는 페이지를 그 배율로 다시 그린다(1~3배), 두 번 탭은 2배', async ({ authenticatedPage: page }) => {
    await stubDriveFiles(page, [{ id: 74, name: 'doc.pdf', mimeType: 'application/pdf', body: PDF }])
    await openViewer(page, 'doc.pdf')
    const page1 = await expectPdfPageVisible(page)
    const stage = page.getByTestId('viewer-stage')
    const w1 = (await page1.boundingBox())!.width
    // 맞춤 상태의 캔버스 백킹 폭(= CSS 폭 × DPR) — 렌더가 끝날 때까지 기다린 뒤 잰다.
    await expect.poll(() => page1.evaluate((el: HTMLCanvasElement) => el.width)).toBeGreaterThan(0)
    const backing1 = await page1.evaluate((el: HTMLCanvasElement) => el.width)
    const c = await centerOf(stage)
    await touchPinch(page, c, 80, 200)
    await expect.poll(async () => Number(await stage.getAttribute('data-zoom'))).toBeGreaterThan(1.5)
    await expect.poll(async () => (await page1.boundingBox())!.width).toBeGreaterThan(w1 * 1.5)
    // 캔버스 백킹 해상도도 커졌다(CSS 확대가 아니라 그 배율로 재렌더 — 글자 선명).
    await expect.poll(() => page1.evaluate((el: HTMLCanvasElement) => el.width)).toBeGreaterThan(backing1 * 1.3)
    await touchDoubleTap(page, c)
    await expect(stage).toHaveAttribute('data-zoom', '1')
    await touchDoubleTap(page, c)
    await expect(stage).toHaveAttribute('data-zoom', '2')
  })

  test('PDF 축소(3배 → 맞춤 쪽)에서도 보던 위치가 비례해 유지된다', async ({ authenticatedPage: page }) => {
    // 무거운 시나리오(PDF 로드 + DPR3 3배 재렌더 + 핀치 두 번)라 push 게이트 전체 E2E 부하에서 30초 한도를 넘겼다(WP-1846).
    // CPU 6배 재현에선 뷰어 열기만 ~28초, 비율 차 0.03 으로 동작은 정상 — 예산만 늘린다.
    test.slow()
    await stubDriveFiles(page, [{ id: 74, name: 'doc.pdf', mimeType: 'application/pdf', body: PDF }])
    await openViewer(page, 'doc.pdf')
    await expectPdfPageVisible(page)
    const stage = page.getByTestId('viewer-stage')
    const doc = page.getByTestId('pdf-document')
    const c = await centerOf(stage)
    await touchPinch(page, c, 60, 600)
    await expect(stage).toHaveAttribute('data-zoom', '3')
    // 문서 중간쯤으로 스크롤해 둔 뒤(최대값 근처가 아닌 위치) 반쯤 모은다.
    await doc.evaluate((el) => (el.scrollTop = Math.round(el.scrollHeight * 0.4)))
    const ratioBefore = await doc.evaluate((el) => el.scrollTop / el.scrollHeight)
    await touchPinch(page, c, 300, 200)
    await expect.poll(async () => Number(await stage.getAttribute('data-zoom'))).toBeLessThan(3)
    // 축소 뒤 스크롤 비율이 크게 어긋나지 않는다(브라우저가 잘라 낸 값을 기준으로 쓰면 맨 끝/맨 앞으로 튄다).
    await expect.poll(async () => Math.abs((await doc.evaluate((el) => el.scrollTop / el.scrollHeight)) - ratioBefore)).toBeLessThan(0.08)
  })

  test('두 번 탭한 지점이 확대 뒤에도 손가락 아래 남는다 — 좌우 여백이 있는 세로 이미지', async ({ authenticatedPage: page }) => {
    await stubDriveFiles(page, [{ id: 75, name: 'tall.png', mimeType: 'image/png', body: solidPng(400, 1000) }])
    await openViewer(page, 'tall.png')
    const img = page.getByRole('img', { name: 'tall.png' })
    // 맞춤 폭을 잰 뒤(명시 폭이 붙은 뒤)여야 배율이 크기에 반영된다.
    await expect.poll(() => img.evaluate((el) => el.style.width)).not.toBe('')
    const b = (await img.boundingBox())!
    const stageBox = (await page.getByTestId('viewer-stage').boundingBox())!
    // 맞춤에서는 좌우에 여백(가운데 정렬 auto 여백 + p-4)이 있다 — 단순 비례 모델이 어긋나던 조건.
    expect(b.width).toBeLessThan(stageBox.width - 60)
    const p = { x: b.x + b.width * 0.7, y: b.y + b.height * 0.3 }
    const f = await fractionOf(img, p)
    await pausePageClock(page)
    await touchDoubleTap(page, p)
    await expect(page.getByTestId('viewer-stage')).toHaveAttribute('data-zoom', '2')
    // 2배에서는 가로·세로 모두 넘쳐 스크롤로 맞춘다 — 탭한 그림 지점이 여전히 손가락 아래.
    await expect.poll(() => anchorDrift(img, f, p)).toBeLessThan(ANCHOR_TOLERANCE_PX)
    expect(await page.getByTestId('preview-body').evaluate((el) => el.scrollLeft > 0 && el.scrollTop > 0)).toBe(true)
  })

  test('PDF 뒤 페이지에서 두 번 탭해도 탭한 지점이 제자리 — 페이지 간격·여백이 쌓여도 어긋나지 않는다', async ({ authenticatedPage: page }) => {
    await stubDriveFiles(page, [{ id: 74, name: 'doc.pdf', mimeType: 'application/pdf', body: PDF }])
    await openViewer(page, 'doc.pdf')
    await expectPdfPageVisible(page)
    const p3 = page.getByTestId('pdf-page-3')
    const p = await pointOnLastPdfPage(page)
    const f = await fractionOf(p3, p)
    await touchDoubleTap(page, p)
    await expect(page.getByTestId('viewer-stage')).toHaveAttribute('data-zoom', '2')
    await expect.poll(() => anchorDrift(p3, f, p)).toBeLessThan(ANCHOR_TOLERANCE_PX)
  })

  test('PDF 뒤 페이지에서 핀치한 두 손가락 중점이 확대 뒤에도 제자리', async ({ authenticatedPage: page }) => {
    await stubDriveFiles(page, [{ id: 74, name: 'doc.pdf', mimeType: 'application/pdf', body: PDF }])
    await openViewer(page, 'doc.pdf')
    await expectPdfPageVisible(page)
    const p3 = page.getByTestId('pdf-page-3')
    const p = await pointOnLastPdfPage(page)
    const f = await fractionOf(p3, p)
    await touchPinch(page, p, 80, 200)
    await expect.poll(async () => Number(await page.getByTestId('viewer-stage').getAttribute('data-zoom'))).toBeGreaterThan(1.5)
    await expect.poll(() => anchorDrift(p3, f, p)).toBeLessThan(ANCHOR_TOLERANCE_PX)
    // 미리보기 scale 은 확정 뒤 남지 않는다.
    await expect.poll(() => page.getByTestId('viewer-stage').evaluate((el) => getComputedStyle(el).transform)).toBe('none')
  })

  test('문서를 손가락으로 스크롤하는 중 두 번째 손가락이 닿으면 핀치 미리보기·확대를 하지 않는다', async ({ authenticatedPage: page }) => {
    await stubDriveFiles(page, [{ id: 74, name: 'doc.pdf', mimeType: 'application/pdf', body: PDF }])
    await openViewer(page, 'doc.pdf')
    await expectPdfPageVisible(page)
    const stage = page.getByTestId('viewer-stage')
    const doc = page.getByTestId('pdf-document')
    const c = await centerOf(stage)
    let transformDuringPinch = 'unset'
    // 위로 끌어 문서를 아래로 스크롤(네이티브) — 스크롤이 시작된 뒤 두 번째 손가락을 얹고 벌린다.
    await touchScrollThenPinch(page, { x: c.x - 60, y: c.y + 100 }, -160, 160, {
      duringPinch: async () => {
        transformDuringPinch = await stage.evaluate((el) => el.style.transform)
      },
    })
    // 실제로 네이티브 스크롤이 일어난 상황이었다(재현 조건 확인).
    expect(await doc.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
    expect(transformDuringPinch).toBe('')
    await expect(stage).toHaveAttribute('data-zoom', '1')
  })

  test('확대 대상이 아닌 문서(마크다운)는 뷰어 배율이 그대로이고, 핀치는 브라우저 페이지 확대로 간다(WCAG 1.4.4)', async ({ authenticatedPage: page }) => {
    await stubDriveFiles(page, [MD(72)])
    await openViewer(page, '메모72.md')
    const stage = page.getByTestId('viewer-stage')
    await touchPinch(page, await centerOf(stage), 80, 240)
    await expect(stage).toHaveAttribute('data-zoom', '1')
    // touch-action: manipulation 이라 브라우저가 페이지를 확대한다(pan-x pan-y 였을 땐 1 그대로 — 글자를 키울 수단이 없었다).
    await expect.poll(() => page.evaluate(() => window.visualViewport!.scale)).toBeGreaterThan(1)
  })

  test('형식별 무대 touch-action — 맞춤 이미지 none, PDF pan, 확대 대상이 아닌 문서는 브라우저 핀치를 살리는 manipulation', async ({ authenticatedPage: page }) => {
    await stubDriveFiles(page, [IMG(70), { id: 74, name: 'doc.pdf', mimeType: 'application/pdf', body: PDF }, MD(72)])
    const touchAction = () =>
      page.getByTestId('viewer-stage').evaluate((el) => [getComputedStyle(el).touchAction, getComputedStyle(el.querySelector('[data-testid="preview-body"]')!).touchAction])
    await openViewer(page, '사진70.png')
    await expect.poll(touchAction).toEqual(['none', 'none'])
    await page.getByRole('button', { name: '다음 파일' }).tap()
    await expect(page.getByTestId('pdf-document')).toBeVisible()
    await expect.poll(touchAction).toEqual(['pan-x pan-y', 'pan-x pan-y'])
    await page.getByRole('button', { name: '다음 파일' }).tap()
    await expect(page.getByTestId('preview-body')).toContainText('본문')
    await expect.poll(touchAction).toEqual(['manipulation', 'manipulation'])
  })

  test('핀치 중 세 번째 손가락이 닿으면 확정 없이 미리보기 배율을 걷어낸다', async ({ authenticatedPage: page }) => {
    await stubDriveFiles(page, [IMG(70)])
    await openViewer(page, '사진70.png')
    const stage = page.getByTestId('viewer-stage')
    await expect(page.getByRole('img', { name: '사진70.png' })).toBeVisible()
    await touchPinchThenThirdFinger(page, await centerOf(stage), 80, 240)
    await expect.poll(() => stage.evaluate((el) => getComputedStyle(el).transform)).toBe('none')
    await expect(stage).toHaveAttribute('data-zoom', '1')
  })
})

/** Web Share 를 흉내 낸다 — 호출된 파일을 window.__shared 에 기록. mode='abort' 면 사용자가 취소한 것처럼 AbortError. */
async function stubWebShare(page: Page, mode: 'ok' | 'abort' = 'ok', opts: { standalone?: boolean } = {}) {
  await page.addInitScript(
    ([m, standalone]) => {
      const w = window as unknown as { __shared: { name: string; type: string; size: number }[] }
      w.__shared = []
      Object.defineProperty(navigator, 'canShare', { configurable: true, value: (d?: { files?: File[] }) => !!d?.files?.length })
      Object.defineProperty(navigator, 'share', {
        configurable: true,
        value: async (d: { files: File[] }) => {
          w.__shared.push(...d.files.map((f) => ({ name: f.name, type: f.type, size: f.size })))
          if (m === 'abort') throw new DOMException('cancel', 'AbortError')
        },
      })
      if (standalone) Object.defineProperty(navigator, 'standalone', { configurable: true, value: true })
    },
    [mode, !!opts.standalone] as const,
  )
}
const shared = (page: Page) => page.evaluate(() => (window as unknown as { __shared: unknown[] }).__shared)

test.describe('공유·저장', { tag: '@platform' }, () => {
  test('모바일에서도 변환 중 → PDF 로 바뀌고 공유는 원본을 받는다', async ({ authenticatedPage: page }) => {
    // WP-431: 변환 PDF 는 뷰어 밖으로 내보내지 않는다 — 공유 칸은 "받는 중"이 아니라 미지원 형식과 같은 "공유할 수 없음".
    await stubWebShare(page)
    const name = '2026년 언택트 AI R&D 과제기획 전담반 회의 참석안내.hwp'
    await stubDriveFiles(page, [
      { id: 86, name, mimeType: 'application/x-hwp', body: 'HWP Document File', preview: [{ status: 202 }, { status: 200 }] },
    ])
    const contents = trackRequests(page, 'GET', '/api/v1/drive/files/86/content')
    await openViewer(page, name)
    await expect(page.getByTestId('preview-converting')).toContainText('원래 모양으로 여는 중…')
    await expectPdfPageVisible(page)
    await expect(page.getByTestId('preview-converting')).toHaveCount(0)
    const share = page.getByTestId('viewer-slot-share')
    await expect(share).toHaveAccessibleName('공유할 수 없음')
    await expect(share).toBeDisabled()
    await expect(share).toHaveText('공유')
    await expect(page.getByTestId('viewer-slot-share-spinner')).toHaveCount(0)
    await expectStays(page, contents.count, 0)
  })

  test('iOS 홈 화면 앱은 ⬇ 저장이 공유 시트로 간다(blob 이 있을 때) — 다운로드는 일어나지 않는다', async ({ authenticatedPage: page }) => {
    await stubWebShare(page, 'ok', { standalone: true })
    await stubDriveFiles(page, [MD(72, 'note.md')])
    // 다운로드 경로(/download 요청·브라우저 다운로드 이벤트)를 세어 공유 시트 경로만 탔는지 본다.
    let downloadRequests = 0
    let downloads = 0
    page.on('request', (r) => {
      if (new URL(r.url()).pathname === '/api/v1/drive/files/72/download') downloadRequests++
    })
    page.on('download', () => downloads++)
    await openViewer(page, 'note.md')
    await expect(page.getByTestId('preview-body')).toContainText('본문')
    await page.getByTestId('preview-download').tap()
    await expect.poll(() => shared(page)).toEqual([expect.objectContaining({ name: 'note.md' })])
    // 다운로드가 "일어나지 않음" 부재 확인 — 공유 시트가 이미 열린 뒤라 짧은 창(250ms)이면 충분하다.
    await expectStays(page, () => [downloadRequests, downloads], [0, 0], { ms: 250 })
  })

  test('다른 파일로 넘기면 이전 파일 blob 으로 공유하지 않는다 — 새 파일이 올 때까지 받는 중, 오면 그 파일', async ({ authenticatedPage: page }) => {
    await stubWebShare(page)
    await stubDriveFiles(page, [IMG(70, 'first.png'), MD(71, 'second.md')])
    // 둘째 파일 본문 응답을 붙잡아 둔다(시간 지연이 아니라 gate) — 풀어 줄 때까지 "받는 중"이 결정적으로 유지된다.
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    await page.route((u) => u.pathname === '/api/v1/drive/files/71/content', async (r) => {
      await gate
      await r.fallback().catch(() => {})
    })
    await openViewer(page, 'first.png')
    const share = page.getByTestId('viewer-slot-share')
    await expect(share).toBeEnabled()
    await page.getByRole('button', { name: '다음 파일' }).tap()
    await expect(page.getByTestId('preview-meta')).toHaveText('2 / 2')
    // 첫 파일 blob 이 메모리에 있어도 둘째 파일의 공유 칸은 받는 중(비활성)이다.
    await expect(share).toBeDisabled()
    await expect(share).toHaveAccessibleName('공유 (받는 중)')
    release()
    await expect(share).toBeEnabled()
    await share.tap()
    await expect.poll(() => shared(page)).toEqual([expect.objectContaining({ name: 'second.md' })])
  })
})
