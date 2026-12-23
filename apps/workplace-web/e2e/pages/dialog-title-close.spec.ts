// 창 제목과 닫기(X) 단추의 겹침·넘침 E2E (WP-3306, 백엔드 없이 page.route 모킹).
// 긴 제목이 단추를 덮거나 창 밖으로 나가는지는 jsdom 이 폭을 못 재서 브라우저(@layout)로만 판정된다.
// 제목 상자는 여백까지 포함하므로, 상자가 아니라 실제 글자 사각형(Range)을 잰다.
// 여러 줄로 접힌 제목의 줄 간격(WP-3334)도 같은 글자 사각형으로 잰다.
import type { Locator, Page } from '@playwright/test'

import { expect, test } from '../fixtures/auth.fixture'
import { stubDriveFiles } from '../fixtures/drive-mock'

// 띄어쓰기가 있는 긴 이름(제보된 형태)과, 줄바꿈 지점이 없는 최악의 이름.
const SPACED = '4. 최종보고서 - 교과목 개발결과보고서(AI인프라·서비스엔지니어링) v.5.7 - 20261116 1556 - 수정.hwpx'
const UNBROKEN = 'Very_Long_Unbroken_File_Name_Without_Any_Spaces_ABCDEFGHIJKLMNOPQRSTUVWXYZ_0123456789.hwpx'

const NARROW = { width: 390, height: 844 }
const VIEWPORTS = [{ width: 1280, height: 800 }, NARROW]

// 드라이브의 파일 한 개를 띄우고 행 메뉴에서 작업을 고른다. 휴대폰 폭은 ⋮ 시트, 데스크톱은 hover ⋯ 메뉴다.
async function openRowAction(page: Page, fileName: string, action: '이동' | '복사' | '버전 이력') {
  await stubDriveFiles(page, [{ id: 20, name: fileName, mimeType: 'text/plain', body: '' }])
  await page.goto('/drive/spaces/1')
  if (page.viewportSize()!.width < 768) {
    await page.getByTestId('drive-row-more-file-20').click()
    await page.getByRole('button', { name: action, exact: true }).click()
  } else {
    await page.getByRole('listitem').filter({ hasText: fileName }).hover()
    await page.getByRole('button', { name: `${fileName} 더보기` }).click()
    await page.getByRole('menuitem', { name: action, exact: true }).click()
  }
}

// 이동·복사 창을 연다.
async function openFolderPicker(page: Page, fileName: string, action: '이동' | '복사'): Promise<Locator> {
  await openRowAction(page, fileName, action)
  const dialog = page.getByTestId('folder-picker')
  await expect(dialog).toBeVisible()
  return dialog
}

// 버전 이력 창을 연다 — 제목이 공용 DialogTitle 의 글자 크기·줄 높이를 그대로 쓰는 창이다. 목록은 비워 둔다.
async function openVersionHistory(page: Page, fileName: string): Promise<Locator> {
  await page.route('**/api/v1/drive/files/20/versions', (route) => route.fulfill({ json: [] }))
  await openRowAction(page, fileName, '버전 이력')
  const dialog = page.getByTestId('version-history-modal')
  await expect(dialog).toBeVisible()
  return dialog
}

// 창의 확대 애니메이션이 끝난 뒤, 제목 글자 사각형·닫기 단추·창의 위치를 한 번에 잰다.
async function measureTitle(dialog: Locator) {
  await expect(dialog.locator('[data-slot=dialog-title]')).toBeVisible()
  return dialog.evaluate(async (el) => {
    const content = el.closest('[data-slot=dialog-content]')!
    await Promise.all(content.getAnimations().map((a) => a.finished))
    const range = document.createRange()
    range.selectNodeContents(content.querySelector('[data-slot=dialog-title]')!)
    const box = (r: DOMRect) => ({ left: r.left, right: r.right, top: r.top, bottom: r.bottom })
    return {
      text: [...range.getClientRects()].map(box),
      close: box(content.querySelector('[data-slot=dialog-close]')!.getBoundingClientRect()),
      content: box(content.getBoundingClientRect()),
      scrollWidth: content.scrollWidth,
      clientWidth: content.clientWidth,
    }
  })
}

// 제목이 두 줄 이상으로 접히고 줄 간격이 px(반올림 오차 1px)이다 — 글자 사각형의 top 을 정렬해 이웃 줄과의 차이를 잰다.
// 한 줄에 글자 노드가 여럿이면 사각형도 여럿이라, 1px 이내 차이는 같은 줄로 본다.
async function expectLinePitch(dialog: Locator, px: number) {
  const m = await measureTitle(dialog)
  const tops: number[] = []
  for (const top of m.text.map((t) => t.top).sort((a, b) => a - b)) {
    if (tops.length === 0 || top - tops[tops.length - 1] > 1) tops.push(top)
  }
  expect(tops.length, '제목 줄 수').toBeGreaterThan(1)
  for (const pitch of tops.slice(1).map((top, i) => top - tops[i])) {
    expect(Math.abs(pitch - px), `줄 간격 ${pitch}`).toBeLessThanOrEqual(1)
  }
}

// 글자가 닫기 단추와 겹치지 않고 창 오른쪽 안에 있으며, 창에 가로 스크롤이 생기지 않는다.
async function expectTitleClearOfClose(dialog: Locator) {
  const m = await measureTitle(dialog)
  expect(m.text.length, '제목 글자').toBeGreaterThan(0)
  for (const t of m.text) {
    const overlaps = t.left < m.close.right && t.right > m.close.left && t.top < m.close.bottom && t.bottom > m.close.top
    expect(overlaps, `글자 ${JSON.stringify(t)} 가 닫기 단추 ${JSON.stringify(m.close)} 와 겹친다`).toBe(false)
    expect(t.right, `글자 right ${t.right} > 창 right ${m.content.right}`).toBeLessThanOrEqual(m.content.right)
  }
  expect(m.scrollWidth, `창 scrollWidth ${m.scrollWidth} > clientWidth ${m.clientWidth}`).toBeLessThanOrEqual(m.clientWidth)
}

for (const viewport of VIEWPORTS) {
  test.describe(`창 제목과 닫기 단추 (${viewport.width}px)`, () => {
    test.use({ viewport })

    for (const [kind, name] of [['띄어쓰기가 있는', SPACED], ['띄어쓰기 없는', UNBROKEN]]) {
      test(`${kind} 긴 파일 이름의 이동 창 제목이 닫기 단추와 겹치지 않고 창 안에서 접힌다`, { tag: '@layout' }, async ({ authenticatedPage: page }) => {
        await expectTitleClearOfClose(await openFolderPicker(page, name, '이동'))
      })
    }

    test('긴 파일 이름의 복사 창 제목도 닫기 단추와 겹치지 않는다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
      await expectTitleClearOfClose(await openFolderPicker(page, SPACED, '복사'))
    })
  })
}

// 줄 간격은 화면 폭을 타지 않아, 제목이 꼭 접히는 휴대폰 폭에서만 잰다(WP-3334).
test.describe('여러 줄로 접힌 창 제목의 줄 간격', () => {
  test.use({ viewport: NARROW })

  test('공용 제목(버전 이력 창)은 디자인 문서 heading-card 의 28px 이다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await expectLinePitch(await openVersionHistory(page, SPACED), 28)
  })

  test('글자 크기를 text-sm 으로 바꾼 제목(이동 창)은 그 크기의 줄 높이 20px 을 지킨다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await expectLinePitch(await openFolderPicker(page, SPACED, '이동'), 20)
  })
})

// 휴대폰 폭에서만 — 단추 자리를 비우느라 제목의 정렬이 바뀌지 않았는지 지킨다.
test.describe('좁은 화면의 창 제목 정렬', () => {
  test.use({ viewport: NARROW })

  test('짧은 제목은 창 가운데에 한 줄로 그대로 있다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    const m = await measureTitle(await openFolderPicker(page, 'a.txt', '이동'))
    expect(new Set(m.text.map((t) => Math.round(t.top))).size, '글자 줄 수').toBe(1)
    const textCenter = (Math.min(...m.text.map((t) => t.left)) + Math.max(...m.text.map((t) => t.right))) / 2
    const contentCenter = (m.content.left + m.content.right) / 2
    expect(Math.abs(textCenter - contentCenter), `글자 중심 ${textCenter} vs 창 중심 ${contentCenter}`).toBeLessThanOrEqual(1)
  })

  test('왼쪽 정렬인 새 소식 제목은 들여지지 않는다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await page.goto('/apps')
    await page.getByTestId('apps-account').click()
    await page.getByTestId('apps-whats-new').click()
    const m = await measureTitle(page.getByTestId('whats-new-dialog'))
    // 테두리 1px + 창 여백 24px.
    const indent = Math.min(...m.text.map((t) => t.left)) - m.content.left
    expect(indent, `제목 글자 왼쪽 들여쓰기 ${indent}`).toBeLessThanOrEqual(26)
  })
})
