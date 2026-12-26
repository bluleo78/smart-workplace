// 드라이브 「별표」(WP-1698) — 사이드바 입구 → /drive/starred → 별표 목록 API → 행으로 이어지는 배선 한 건(@wiring).
// 목록 칸·빈 화면·빼기 토스트·되돌리기·폴더 이동 주소·보기 창·행 메뉴·공간 화면 메뉴 「별표」는 src/pages/drive/driveStarred.test.tsx 가 지킨다.
// 목록 끝 200px 앞에서 다음 묶음을 미리 요청하는 것(WP-3407, @layout)은 실제 스크롤·교차 판정이라 여기서 지킨다.
// 별표를 뺀 뒤 초점 이어 주기(WP-3666, @input) — 초점을 가진 요소가 지워지고 메뉴·보기 창이 닫힐 때의 동작은 실제 브라우저로 본다.
// 휴대폰 폭의 세 줄 행·누름 영역은 e2e/pages/mobile/drive-starred-layout.spec.ts(@layout).
import type { Route } from '@playwright/test'

import { personalSpace } from '../../factories/drive.factory'
import { expect, test } from '../../fixtures/auth.fixture'
import { stubDriveFiles } from '../../fixtures/drive-mock'
import { expectPrefetchBeforeEnd } from '../../fixtures/infinite-scroll'
import { trackRequests } from '../../fixtures/requests'
import { gate } from '../../fixtures/wait'
import type { DriveStarredItem, DriveStarredPage } from '../../../src/types/drive'

const SPACE_ID = personalSpace().id

const starred: DriveStarredItem = {
  kind: 'FILE',
  id: 70,
  name: '2026 사업계획.pdf',
  mimeType: 'application/pdf',
  sizeBytes: 2048,
  fileId: 970,
  category: 'DOCUMENT',
  versionCount: 1,
  available: true,
  folderCount: null,
  fileCount: null,
  parentFolderId: null,
  path: '',
  spaceId: SPACE_ID,
  spaceName: '내 드라이브',
  updatedAt: '2026-11-12T03:00:00Z',
  starredAt: '2026-11-13T03:00:00Z',
}

/** GET 만 이 본문으로 답하고 그 밖은 다음 route 로 넘긴다. */
const getJson = (body: unknown) => (route: Route) =>
  route.request().method() === 'GET'
    ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
    : route.fallback()

test('사이드바 「별표」를 누르면 /drive/starred 로 가서 별표 목록 API 결과를 행으로 보인다', { tag: '@wiring' }, async ({ authenticatedPage: page }) => {
  await page.route((u) => u.pathname === '/api/v1/drive/spaces', getJson([personalSpace()]))
  await page.route((u) => u.pathname === `/api/v1/drive/spaces/${SPACE_ID}`, getJson(personalSpace()))
  await page.route((u) => u.pathname === `/api/v1/drive/spaces/${SPACE_ID}/items`, getJson({ folders: [], files: [] }))
  await page.route((u) => u.pathname === '/api/v1/drive/quota', getJson({ usedBytes: 0, quotaBytes: 1024 }))
  await page.route((u) => u.pathname === '/api/v1/drive/shared-with-me', getJson([]))
  const page1: DriveStarredPage = { items: [starred], nextCursor: null }
  await page.route((u) => u.pathname === '/api/v1/drive/starred', getJson(page1))
  const lists = trackRequests(page, 'GET', '/api/v1/drive/starred')

  await page.goto(`/drive/spaces/${SPACE_ID}`)
  await page.getByTestId('drive-nav-starred').click()

  await expect(page).toHaveURL(/\/drive\/starred$/)
  await expect(page.getByTestId('drive-nav-starred')).toHaveAttribute('aria-current', 'page')
  const row = page.getByTestId('drive-starred-row-file-70')
  await expect(row.getByRole('button', { name: '2026 사업계획.pdf', exact: true })).toBeVisible()
  await expect(row.getByTestId('drive-starred-space-file-70')).toHaveText('내 드라이브')
  await expect.poll(() => lists.count()).toBeGreaterThanOrEqual(1)
})

test('별표 목록은 끝 200px 앞에서 다음 묶음을 요청한다 (WP-3407)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await page.route((u) => u.pathname === '/api/v1/drive/spaces', getJson([personalSpace()]))
  await page.route((u) => u.pathname === '/api/v1/drive/quota', getJson({ usedBytes: 0, quotaBytes: 1024 }))
  await page.route((u) => u.pathname === '/api/v1/drive/shared-with-me', getJson([]))

  /** id 만 다른 별표 파일 묶음 — id 는 행 key 라 묶음 사이에 겹치지 않게 준다. */
  const files = (from: number, count: number): DriveStarredItem[] =>
    Array.from({ length: count }, (_, i) => ({ ...starred, id: from + i, name: `별표 파일 ${from + i}.pdf` }))
  const second = gate() // 둘째 묶음 응답을 붙잡는다
  let nextRequests = 0
  // 커서 페이징 — cursor 가 없으면 첫 묶음, c2 면 둘째 묶음.
  await page.route(
    (u) => u.pathname === '/api/v1/drive/starred',
    async (route: Route) => {
      const isSecond = new URL(route.request().url()).searchParams.get('cursor') === 'c2'
      if (isSecond) {
        // 붙잡기 전에 센다 — 응답을 기다리는 동안에도 요청이 나간 것이 보여야 한다.
        nextRequests += 1
        await second.p
      }
      const body: DriveStarredPage = isSecond ? { items: files(1001, 3), nextCursor: null } : { items: files(1, 50), nextCursor: 'c2' }
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
    },
  )

  await page.goto('/drive/starred')
  await expect(page.getByTestId('drive-starred-row-file-1')).toBeVisible()

  await expectPrefetchBeforeEnd(page, 'drive-starred-more', () => nextRequests)

  second.release()
  await expect(page.getByTestId('drive-starred-row-file-1003')).toBeAttached()
  expect(nextRequests).toBe(1)
})

test('별표 — 키보드로 별을 빼면(별 단추·⋯ 메뉴·보기 창) 초점이 다음 행의 이름으로, 마지막이면 빈 안내로 간다 (WP-3666)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  const files: DriveStarredItem[] = [1, 2, 3, 4].map((id) => ({ ...starred, id, fileId: 900 + id, name: `메모${id}.txt`, mimeType: 'text/plain', category: 'TEXT' }))
  const ids = new Set(files.map((f) => f.id))
  await stubDriveFiles(page, files.map((f) => ({ id: f.id, name: f.name, mimeType: 'text/plain', body: '본문' })), { spaceId: SPACE_ID })
  await page.route((u) => u.pathname === '/api/v1/drive/shared-with-me', getJson([]))
  await page.route(
    (u) => u.pathname === '/api/v1/drive/starred',
    (r) => r.fulfill({ json: { items: files.filter((f) => ids.has(f.id)), nextCursor: null } satisfies DriveStarredPage }),
  )
  await page.route(
    (u) => u.pathname === '/api/v1/drive/stars',
    (r) => {
      if (r.request().method() !== 'DELETE') return r.fallback()
      ids.delete((r.request().postDataJSON() as { id: number }).id)
      return r.fulfill({ status: 204, body: '' })
    },
  )
  await page.goto('/drive/starred')

  const row = (id: number) => page.getByTestId(`drive-starred-row-file-${id}`)
  const name = (id: number) => page.getByTestId(`drive-starred-open-file-${id}`)

  // 별 단추
  await page.getByTestId('drive-starred-star-file-1').focus()
  await page.keyboard.press('Enter')
  await expect(row(1)).toHaveCount(0)
  await expect(name(2)).toBeFocused()

  // ⋯ 메뉴 「별표 빼기」
  await page.getByTestId('drive-starred-menu-file-2').focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('menu')).toBeVisible()
  await page.keyboard.press('End')
  await expect(page.getByRole('menuitem', { name: '별표 빼기' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(row(2)).toHaveCount(0)
  await expect(name(3)).toBeFocused()

  // 보기 창에서 빼고 닫기
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('preview-body')).toBeVisible()
  await page.getByTestId('viewer-star').focus()
  await page.keyboard.press('Enter')
  await expect(row(3)).toHaveCount(0)
  await expect(page.getByTestId('viewer-star')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('attachment-viewer')).toHaveCount(0)
  await expect(name(4)).toBeFocused()

  // 마지막 하나
  await page.getByTestId('drive-starred-star-file-4').focus()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('drive-starred-empty')).toBeFocused()
})
