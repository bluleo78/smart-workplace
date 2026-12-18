// 휴대폰 폭(390px)의 드라이브 「Microsoft 365」 라이브러리(WP-2992) — 긴 파일 이름·수정한 사람이 행을 가로로 넘치게 하지 않고,
// 메타 줄이 한 줄로 말줄임 되며 ⋯ 단추가 화면 안에 남는지는 jsdom 이 폭을 잴 수 없어 브라우저에서 본다(@layout).
// 목록 동작은 src/pages/drive/driveM365.test.tsx, 사이드바 → 화면 배선은 e2e/pages/drive/drive-m365.spec.ts.
import { m365Libraries, sharePointFolder, sharePointItem } from '../../factories/m365Drive.factory'
import { json } from '../../fixtures/mobile-chat'
import { expect, expectNoHorizontalOverflow, test } from '../../fixtures/mobile.fixture'
import { boxOf } from '../../fixtures/layout'

test.use({ viewport: { width: 390, height: 844 } })

const LONG_NAME = '2026년 하반기 전사 사업계획 및 예산 편성안 최종 검토본(경영지원팀 취합).docx'
const LONG_PERSON = '김민준(경영지원팀 사업계획 총괄 책임자 겸 예산 편성 위원회 간사)'

test.describe('드라이브 Microsoft 365 — 휴대폰 폭 @layout', () => {
  test('긴 이름·긴 수정한 사람도 행이 넘치지 않고 메타는 한 줄이며 ⋯ 는 화면 안에 있다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await page.route((u) => u.pathname === '/api/v1/drive/m365/libraries', (r) => r.fulfill(json(m365Libraries())))
    const folder = sharePointFolder({
      items: [sharePointItem({ id: 'X1', name: LONG_NAME, lastModifiedBy: LONG_PERSON })],
    })
    await page.route((u) => u.pathname === '/api/v1/drive/m365/drives/b!t1/children', (r) => r.fulfill(json(folder)))
    await page.goto('/drive/m365/drives/b!t1')

    const list = page.getByTestId('drive-m365-list')
    const row = page.getByTestId('drive-m365-row-X1')
    const meta = page.getByTestId('drive-m365-meta-X1')
    await expect(row).toBeVisible()
    await expectNoHorizontalOverflow(page)

    // 목록·행이 자기 폭 안에 든다.
    for (const el of [list, row]) {
      const [scrollWidth, clientWidth] = await el.evaluate((n) => [n.scrollWidth, n.clientWidth])
      expect(scrollWidth).toBeLessThanOrEqual(clientWidth)
    }

    // 메타 줄은 한 줄 — 높이가 line-height 의 1.5배 미만(말줄임이 줄바꿈을 막는다).
    const lineHeight = await meta.evaluate((n) => parseFloat(getComputedStyle(n).lineHeight))
    expect((await boxOf(meta)).height).toBeLessThan(lineHeight * 1.5)

    // ⋯ 단추가 뷰포트 안.
    const menu = await boxOf(page.getByTestId('drive-m365-menu-X1'))
    expect(menu.x + menu.width).toBeLessThanOrEqual(390)
  })
})
