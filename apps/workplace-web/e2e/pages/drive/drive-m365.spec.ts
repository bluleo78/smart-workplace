// 드라이브 「Microsoft 365」(WP-2992) — 사이드바 라이브러리 줄 → /drive/m365/drives/:id?account= → children API → 행 배선 한 건(@wiring).
// 읽기 전용 배지·오류 안내·잘림·보기 창·행 메뉴는 src/pages/drive/driveM365.test.tsx 가 지킨다.
// 사이드바 묶음이 「공간」 목록과 같은 모양인지(정렬·간격, @layout)도 여기서 본다. 접기·줄 설명은 vitest.
// 휴대폰 폭의 행 접힘은 e2e/pages/mobile/drive-m365-layout.spec.ts(@layout).
import type { Locator, Route } from '@playwright/test'

import { createSpace, personalSpace } from '../../factories/drive.factory'
import { m365Libraries, sharePointFolder, sharePointItem } from '../../factories/m365Drive.factory'
import { expect, test } from '../../fixtures/auth.fixture'
import { boxOf, expectEndAligned, expectStartAligned } from '../../fixtures/layout'

const SPACE_ID = personalSpace().id

/** GET 만 이 본문으로 답하고 그 밖은 다음 route 로 넘긴다. */
const getJson = (body: unknown) => (route: Route) =>
  route.request().method() === 'GET'
    ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
    : route.fallback()

test('사이드바 Microsoft 365 줄을 누르면 라이브러리 화면이 열리고 children API 결과가 행으로 보인다', { tag: '@wiring' }, async ({ authenticatedPage: page }) => {
  await page.route((u) => u.pathname === '/api/v1/drive/spaces', getJson([personalSpace()]))
  await page.route((u) => u.pathname === '/api/v1/drive/quota', getJson({ usedBytes: 0, quotaBytes: 1024 }))
  await page.route((u) => u.pathname === '/api/v1/drive/shared-with-me', getJson([]))
  await page.route((u) => u.pathname === '/api/v1/drive/m365/libraries', getJson(m365Libraries()))
  const folder = sharePointFolder({
    items: [
      sharePointItem({ id: 'X1', name: '분기 보고서.docx', lastModifiedBy: '김민준' }),
      sharePointItem({ id: 'X2', name: '예산안.xlsx', lastModifiedBy: '박서연' }),
    ],
  })
  await page.route((u) => u.pathname === '/api/v1/drive/m365/drives/b!t1/children', getJson(folder))

  await page.goto('/drive/recent')
  const childrenRequest = page.waitForRequest(
    (req) => req.method() === 'GET' && new URL(req.url()).pathname === '/api/v1/drive/m365/drives/b!t1/children',
  )
  await page.getByTestId('drive-m365-library-b!t1').click()

  await expect(page).toHaveURL(/\/drive\/m365\/drives\/b!t1\?account=7$/)
  expect(new URL((await childrenRequest).url()).searchParams.get('accountId')).toBe('7')
  const row = page.getByTestId('drive-m365-row-X1')
  await expect(row.getByText('분기 보고서.docx')).toBeVisible()
  await expect(row.getByRole('cell', { name: '김민준' })).toBeVisible()
  await expect(page.getByTestId('drive-m365-row-X2')).toBeVisible()
})

test('Microsoft 365 목록은 「공간」 목록과 아이콘·글자 시작 x, 줄 간격, 머리 단추 오른쪽 끝이 같다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  const lib = (driveId: string) => [{ driveId, name: 'Documents', webUrl: `https://contoso.sharepoint.com/${driveId}` }]
  const [account] = m365Libraries().accounts
  const libraries = m365Libraries({
    accounts: [
      {
        ...account,
        teams: [
          { id: 'team-1', name: '마케팅팀', libraries: lib('b!t1') },
          { id: 'team-2', name: '영업팀', libraries: lib('b!t2') },
        ],
        sites: [{ id: 'site-1', name: '인사 사이트', webUrl: 'https://contoso.sharepoint.com/sites/hr', libraries: lib('b!s1') }],
      },
    ],
  })
  await page.route((u) => u.pathname === '/api/v1/drive/spaces', getJson([personalSpace(), createSpace({ id: 2, name: '디자인팀' })]))
  await page.route((u) => u.pathname === '/api/v1/drive/quota', getJson({ usedBytes: 0, quotaBytes: 1024 }))
  await page.route((u) => u.pathname === '/api/v1/drive/shared-with-me', getJson([]))
  await page.route((u) => u.pathname === '/api/v1/drive/m365/libraries', getJson(libraries))
  await page.goto('/drive/recent')

  const spaceRows = page.getByTestId('drive-space-list').getByRole('link')
  const libraryRows = page.getByTestId('drive-m365-libraries').getByRole('link')
  await expect(spaceRows).toHaveCount(2)
  await expect(libraryRows).toHaveCount(3)

  // 아이콘·글자 시작 x
  for (let i = 0; i < 3; i++) {
    await expectStartAligned(libraryRows.nth(i).locator('svg'), spaceRows.first().locator('svg'))
    await expectStartAligned(libraryRows.nth(i).locator('span'), spaceRows.first().locator('span'))
  }

  // 머리 줄 아래 끝 → 첫 줄, 이웃한 줄 사이 간격
  const gap = async (upper: Locator, lower: Locator) => {
    const [a, b] = await Promise.all([boxOf(upper), boxOf(lower)])
    return b.y - (a.y + a.height)
  }
  const spaceHeadGap = await gap(page.getByTestId('drive-spaces-header'), spaceRows.first())
  const libraryHeadGap = await gap(page.getByTestId('drive-m365-header'), libraryRows.first())
  expect(Math.abs(libraryHeadGap - spaceHeadGap), `머리 간격: ${libraryHeadGap} vs ${spaceHeadGap}`).toBeLessThanOrEqual(1)
  const spaceRowGap = await gap(spaceRows.nth(0), spaceRows.nth(1))
  for (let i = 0; i < 2; i++) {
    const rowGap = await gap(libraryRows.nth(i), libraryRows.nth(i + 1))
    expect(Math.abs(rowGap - spaceRowGap), `줄 간격: ${rowGap} vs ${spaceRowGap}`).toBeLessThanOrEqual(1)
  }

  // 셰브론은 「공간」의 + 아이콘과 같은 오른쪽 끝
  await expectEndAligned(
    page.getByTestId('drive-m365-toggle').locator('svg'),
    page.getByRole('button', { name: '팀 공간 만들기' }).locator('svg'),
  )
})
