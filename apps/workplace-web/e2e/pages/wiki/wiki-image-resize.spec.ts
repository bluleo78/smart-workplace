// 노트 사진 폭 조절 E2E (WP-2524) — 사진을 고르면 막대가 뜨고, 오른쪽 손잡이를 실제 마우스로 끌면 「N%」 라벨이 보이며,
// 놓는 순간 저장본 마크다운에 width="N%" 가 한 번 반영되고 실행 취소 한 번이 앞 폭으로 되돌린다.
// 끌기는 포인터 캡처·좌표 계산이라 jsdom 이 못 잰다 — 실제 브라우저 입력(@input)으로만 본다.
import type { Page } from '@playwright/test'
import { expect, test } from '../../fixtures/auth.fixture'
import { mockWikiPageEditor, savedMarkdown, wikiEditorOpener } from '../../fixtures/wiki-mock'

const SPACE_ID = 1
const PAGE_ID = 410
const CONTENT_PATH = '/api/v1/wiki/attachments/8/content'

const open = wikiEditorOpener(SPACE_ID, PAGE_ID)

// 400x200 SVG — 1x1 PNG 로는 폭 계산이 의미 없어 본래 크기가 있는 그림을 쓴다.
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200"><rect width="400" height="200" fill="#4f46e5"/></svg>'

/** 폭 50% 사진이 든 노트를 연다. */
async function setup(page: Page) {
  await page.route(CONTENT_PATH, (route) => route.fulfill({ status: 200, contentType: 'image/svg+xml', body: SVG }))
  await mockWikiPageEditor(page, {
    spaceId: SPACE_ID,
    pageId: PAGE_ID,
    title: '사진 폭',
    body: `# 제목\n\n<img src="${CONTENT_PATH}" alt="사진" width="50%">\n\n본문`,
  })
  await open(page)
  await expect(page.getByTestId('wiki-image')).toBeVisible()
}

test.describe('노트 사진 폭 끌기', { tag: '@input' }, () => {
  test('사진을 고르면 막대·손잡이가 뜨고, 손잡이를 끌어 놓으면 폭이 저장되며 실행 취소로 앞 폭이 된다', async ({
    authenticatedPage: page,
  }) => {
    await setup(page)

    await page.getByTestId('wiki-image').click()
    await expect(page.getByTestId('wiki-image-toolbar')).toBeVisible()
    await expect(page.getByTestId('wiki-image-width-50')).toHaveAttribute('aria-pressed', 'true')
    // 막대는 사진 위(줄 높이가 아니라 사진 사각형 기준) — 아래 끝이 사진 위 끝 +1px 이내.
    const barBox = (await page.getByTestId('wiki-image-toolbar').boundingBox())!
    const imgBox = (await page.getByTestId('wiki-image').boundingBox())!
    expect(barBox.y + barBox.height, `막대 아래 ${barBox.y + barBox.height} vs 사진 위 ${imgBox.y}`).toBeLessThanOrEqual(imgBox.y + 1)
    const handle = page.getByTestId('wiki-image-handle-right')
    await expect(handle).toBeVisible()

    // 컨테이너(문단) 폭의 약 20% 만큼 왼쪽으로 끌어 줄인다(50% → 약 30%).
    const container = (await page.getByTestId('wiki-image').locator('xpath=ancestor::p[1]').boundingBox())!
    const h = (await handle.boundingBox())!
    const x0 = h.x + h.width / 2
    const y0 = h.y + h.height / 2
    await page.mouse.move(x0, y0)
    await page.mouse.down()
    await page.mouse.move(x0 - container.width * 0.1, y0, { steps: 5 })
    await page.mouse.move(x0 - container.width * 0.2, y0, { steps: 5 })

    // 끄는 동안 라벨 「N%」 가 보이고, 아직 저장본은 그대로(로컬 상태만).
    const label = page.getByTestId('wiki-image-width-label')
    await expect(label).toHaveText(/^\d+%$/)
    const percent = Number.parseInt((await label.textContent())!, 10)
    expect(percent).toBeGreaterThanOrEqual(28)
    expect(percent).toBeLessThanOrEqual(32)
    expect(await savedMarkdown(page, PAGE_ID)).toContain('width="50%"')

    await page.mouse.up()
    await expect(label).toHaveCount(0)
    // 끌기를 놓은 뒤에도 사진이 통째 선택된 채라 막대·손잡이가 남는다(setNodeAttribute 로 선택 유지).
    await expect(page.getByTestId('wiki-image-toolbar')).toBeVisible()
    await expect(page.getByTestId('wiki-image-handle-right')).toBeVisible()
    await expect.poll(() => savedMarkdown(page, PAGE_ID)).toContain(`width="${percent}%"`)
    expect(await savedMarkdown(page, PAGE_ID)).not.toContain('width="50%"')

    // 한 번 끌기 = 실행 취소 한 걸음 → 앞 폭(50%).
    await page.locator('.ProseMirror').focus()
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => savedMarkdown(page, PAGE_ID)).toContain('width="50%"')
  })
})
