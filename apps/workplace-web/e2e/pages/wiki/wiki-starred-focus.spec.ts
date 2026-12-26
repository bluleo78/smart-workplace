// 노트 「즐겨찾기」 별 빼기 뒤 초점(WP-3666) E2E — 초점을 가진 요소가 지워질 때의 동작과 Tab 순서는 실제 브라우저로 본다.
import type { WikiStarredItem } from '../../../src/types/wiki'
import { wikiSpace } from '../../factories/wiki.factory'
import { mockApi } from '../../fixtures/api-mock'
import { expect, test } from '../../fixtures/auth.fixture'

const starred = (id: number): WikiStarredItem => ({
  pageId: id,
  title: `노트${id}`,
  spaceId: 1,
  spaceName: '내 노트',
  ancestorTitles: [],
  starredAt: new Date(Date.now() - 600_000).toISOString(),
  url: `http://localhost/wiki/spaces/1/pages/${id}`,
})

test('즐겨찾기 — 키보드로 별을 빼면 초점이 다음 행으로, 마지막이면 빈 안내의 단추로 간다 (WP-3666)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  const ids = new Set([1, 2])
  await mockApi(page, 'GET', '/api/v1/wiki/spaces', [wikiSpace({ id: 1, type: 'PERSONAL', name: '내 노트', role: 'OWNER' })])
  await page.route((u) => u.pathname === '/api/v1/wiki/starred', (r) => r.fulfill({ json: { items: [...ids].map(starred), nextCursor: null } }))
  await page.route((u) => u.pathname === '/api/v1/wiki/starred/ids', (r) => r.fulfill({ json: { pageIds: [...ids] } }))
  await page.route((u) => /^\/api\/v1\/wiki\/pages\/\d+\/star$/.test(u.pathname), (r) => {
    if (r.request().method() !== 'DELETE') return r.fallback()
    ids.delete(Number(new URL(r.request().url()).pathname.split('/')[5]))
    return r.fulfill({ status: 204, body: '' })
  })
  await page.goto('/wiki/starred')

  const star = (id: number) => page.getByTestId(`wiki-starred-row-${id}`).getByTestId('wiki-star-button')
  await expect(star(1)).toHaveAttribute('aria-pressed', 'true')
  await star(1).focus()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('wiki-starred-row-1')).toHaveCount(0)
  await expect(page.getByTestId('wiki-starred-row-2').getByRole('link')).toBeFocused()

  await page.keyboard.press('Tab')
  await expect(star(2)).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('wiki-starred-empty-create')).toBeFocused()
})
