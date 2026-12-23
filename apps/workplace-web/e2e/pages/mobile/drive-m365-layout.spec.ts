// 휴대폰 폭(390px)의 드라이브 「Microsoft 365」 라이브러리(WP-2992) — 긴 파일 이름·수정한 사람이 행을 가로로 넘치게 하지 않고,
// 메타 줄이 한 줄로 말줄임 되며 ⋯ 단추가 화면 안에 남는지는 jsdom 이 폭을 잴 수 없어 브라우저에서 본다(@layout).
// 사이드바 「Microsoft 365」 묶음의 긴 이름 줄바꿈·머리 줄 높이(WP-3313)도 여기서 본다.
// 목록 동작은 src/pages/drive/driveM365.test.tsx, 사이드바 → 화면 배선은 e2e/pages/drive/drive-m365.spec.ts.
import { personalSpace } from '../../factories/drive.factory'
import { m365Libraries, sharePointFolder, sharePointItem } from '../../factories/m365Drive.factory'
import { json } from '../../fixtures/mobile-chat'
import { expect, expectNoHorizontalOverflow, test } from '../../fixtures/mobile.fixture'
import { boxOf } from '../../fixtures/layout'

test.use({ viewport: { width: 390, height: 844 } })

const LONG_NAME = '2026년 하반기 전사 사업계획 및 예산 편성안 최종 검토본(경영지원팀 취합).docx'
// 사이드바 줄이 두 줄 이상이 되도록 긴 사이트 이름.
const LONG_SITE = '2026년 하반기 전사 사업계획 및 예산 편성 위원회 공동 작업용 문서 보관 사이트'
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

  test('사이드바의 긴 사이트 이름은 줄바꿈되고, 머리 줄 높이는 「공간」과 같으며 제목을 누르면 접힌다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    const [account] = m365Libraries().accounts
    const site = {
      id: 'site-1',
      name: LONG_SITE,
      webUrl: 'https://contoso.sharepoint.com/sites/long',
      libraries: [{ driveId: 'b!s1', name: 'Documents', webUrl: 'https://contoso.sharepoint.com/sites/long/docs' }],
    }
    await page.route((u) => u.pathname === '/api/v1/drive/spaces', (r) => r.fulfill(json([personalSpace()])))
    await page.route(
      (u) => u.pathname === '/api/v1/drive/m365/libraries',
      (r) => r.fulfill(json(m365Libraries({ accounts: [{ ...account, teams: [], sites: [site] }] }))),
    )
    await page.goto('/drive')

    const row = page.getByTestId('drive-m365-library-b!s1')
    const label = row.locator('span')
    await expect(row).toBeVisible()
    // 두 줄 이상 — 글자 높이가 line-height 의 1.5배를 넘는다.
    const lineHeight = await label.evaluate((n) => parseFloat(getComputedStyle(n).lineHeight))
    expect((await boxOf(label)).height).toBeGreaterThan(lineHeight * 1.5)
    await expectNoHorizontalOverflow(page)
    // 사이드바는 자기 스크롤 칸이 넘침을 삼켜 문서 폭만으로는 안 보인다 — 목록 칸 자체도 잰다.
    const [listScroll, listClient] = await page.getByTestId('mobile-module-list').evaluate((n) => [n.scrollWidth, n.clientWidth])
    expect(listScroll).toBeLessThanOrEqual(listClient)

    const spacesHead = await boxOf(page.getByTestId('drive-spaces-header'))
    const m365Head = await boxOf(page.getByTestId('drive-m365-header'))
    expect(Math.abs(m365Head.height - spacesHead.height), `머리 높이: ${m365Head.height} vs ${spacesHead.height}`).toBeLessThanOrEqual(1)

    await page.getByRole('button', { name: 'Microsoft 365' }).click()
    await expect(row).toHaveCount(0)
  })
})
