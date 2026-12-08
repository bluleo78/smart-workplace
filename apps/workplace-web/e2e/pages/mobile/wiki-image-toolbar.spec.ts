// 모바일 노트 사진 폭 막대 (WP-2524) — 손가락 환경(거친 포인터)에서는 끌기 손잡이가 숨고 막대의 단계 버튼이 유일한 폭 조절 수단이다.
// 사진을 탭하면 막대가 뜨고 390px 화면 안에 다 들어와야 하며(잘리거나 넘치면 「꽉 차게」·「원래 크기」를 못 누른다), 손잡이는 없어야 한다.
import { expect, test } from '../../fixtures/auth.fixture'
import { mockWikiPageEditor, wikiEditorOpener } from '../../fixtures/wiki-mock'

const SPACE_ID = 1
const PAGE_ID = 411
const CONTENT_PATH = '/api/v1/wiki/attachments/9/content'

const open = wikiEditorOpener(SPACE_ID, PAGE_ID)

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200"><rect width="400" height="200" fill="#4f46e5"/></svg>'

test.describe('모바일 노트 사진 막대', { tag: '@layout' }, () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test('사진을 탭하면 막대가 화면 안에 보이고 손잡이는 없다', async ({ authenticatedPage: page }) => {
    await page.route(CONTENT_PATH, (route) => route.fulfill({ status: 200, contentType: 'image/svg+xml', body: SVG }))
    await mockWikiPageEditor(page, {
      spaceId: SPACE_ID,
      pageId: PAGE_ID,
      title: '사진 폭',
      body: `# 제목\n\n<img src="${CONTENT_PATH}" alt="사진" width="50%">\n\n본문`,
    })
    await open(page)

    await page.getByTestId('wiki-image').tap()

    const toolbar = page.getByTestId('wiki-image-toolbar')
    await expect(toolbar).toBeVisible()
    await expect(page.getByTestId('wiki-image-handle-left')).toHaveCount(0)
    await expect(page.getByTestId('wiki-image-handle-right')).toHaveCount(0)

    // 막대는 사진 위(줄 높이가 아니라 사진 사각형 기준) — 아래 끝이 사진 위 끝 +1px 이내(아래로 뒤집힌 배치가 아니다).
    const imgBox = (await page.getByTestId('wiki-image').boundingBox())!
    const barBox = (await toolbar.boundingBox())!
    expect(barBox.y + barBox.height, `막대 아래 ${barBox.y + barBox.height} vs 사진 위 ${imgBox.y}`).toBeLessThanOrEqual(imgBox.y + 1)

    // 막대 전체가 뷰포트 가로 안 — 다섯 단계 버튼이 모두 화면 안에서 눌린다.
    const viewportWidth = page.viewportSize()!.width
    const box = (await toolbar.boundingBox())!
    expect(box.x, `막대 왼쪽 ${box.x}`).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width, `막대 오른쪽 ${box.x + box.width} vs 화면 ${viewportWidth}`).toBeLessThanOrEqual(viewportWidth)
    for (const id of ['33', '50', '75', '100', 'original']) {
      const b = (await page.getByTestId(`wiki-image-width-${id}`).boundingBox())!
      expect(b.x, `버튼 ${id} 왼쪽`).toBeGreaterThanOrEqual(0)
      expect(b.x + b.width, `버튼 ${id} 오른쪽`).toBeLessThanOrEqual(viewportWidth)
    }
  })
})
