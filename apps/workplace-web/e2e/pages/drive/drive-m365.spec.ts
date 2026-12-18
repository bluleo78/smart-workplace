// 드라이브 「Microsoft 365」(WP-2992) — 사이드바 라이브러리 줄 → /drive/m365/drives/:id?account= → children API → 행 배선 한 건(@wiring).
// 읽기 전용 배지·오류 안내·잘림·보기 창·행 메뉴는 src/pages/drive/driveM365.test.tsx 가 지킨다.
// 휴대폰 폭의 행 접힘은 e2e/pages/mobile/drive-m365-layout.spec.ts(@layout).
import type { Route } from '@playwright/test'

import { personalSpace } from '../../factories/drive.factory'
import { m365Libraries, sharePointFolder, sharePointItem } from '../../factories/m365Drive.factory'
import { expect, test } from '../../fixtures/auth.fixture'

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
