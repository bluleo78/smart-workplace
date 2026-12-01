// 캘린더 사이드바 칩·케밥 한 칸 — 데스크톱(WP-2226)
// 「기본」·「읽기 전용」 칩이 케밥 자리(24px)만큼 어긋나던 것을, 칩과 케밥을 같은 grid 칸에 겹쳐 오른쪽 끝을 맞춘다.
// 겹침·정렬 기하는 jsdom 이 못 재므로 E2E(@layout), 키보드 포커스는 @input.
import type { Page } from '@playwright/test'

import type { Calendar } from '../../../src/types/calendar'
import { calendar } from '../../factories/calendar.factory'
import { mockApi } from '../../fixtures/api-mock'
import { expect, test } from '../../fixtures/auth.fixture'

// 기본(10, 쓰기 가능 M365)·읽기 전용(11)·긴 이름(12)·칩 없는 로컬(2) 행을 갖춘 스텁.
async function stub(page: Page) {
  const acct = { accountEmail: 'me@iacloud.kr', provider: 'M365_GRAPH' as const }
  const cals: Calendar[] = [
    calendar({ id: 1, name: 'Works 캘린더', isDefault: true }),
    calendar({ id: 2, name: '개인', isDefault: false }),
    calendar({ id: 10, name: 'Calendar', isDefault: false, isReadOnly: false, ...acct }),
    calendar({ id: 11, name: '한국의 공휴일', isDefault: false, isReadOnly: true, ...acct }),
    calendar({
      id: 12,
      name: '아주 긴 이름의 팀 공유 캘린더 프로젝트 일정',
      isDefault: false,
      isReadOnly: false,
      ...acct,
    }),
  ]
  await mockApi(page, 'GET', '/api/v1/calendars', cals)
  await mockApi(page, 'GET', '/api/v1/calendar/settings', { defaultCalendarId: 10 })
  await mockApi(page, 'GET', '/api/v1/calendar/events', [])
  await mockApi(page, 'GET', '/api/v1/me/issues', [])
}

// 요소의 오른쪽 끝 x
async function right(loc: ReturnType<Page['getByTestId']>) {
  const b = (await loc.boundingBox())!
  return b.x + b.width
}

test.describe('캘린더 칩·케밥 한 칸 — 데스크톱', { tag: '@layout' }, () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  test('「기본」·「읽기 전용」 칩 오른쪽 끝 x 가 같다', async ({ authenticatedPage: page }) => {
    await stub(page)
    await page.goto('/calendar')
    const def = page.getByTestId('calendar-list-item-10').getByTestId('calendar-default-badge')
    const ro = page.getByTestId('calendar-list-item-11').getByTestId('calendar-readonly-badge')
    await expect(def).toBeVisible()
    await expect(ro).toBeVisible()
    expect(Math.abs((await right(def)) - (await right(ro)))).toBeLessThanOrEqual(0.5)
  })

  test('hover 하면 케밥이 칩 자리에 나오고 칩은 가려진다', async ({ authenticatedPage: page }) => {
    await stub(page)
    await page.goto('/calendar')
    const row = page.getByTestId('calendar-list-item-10')
    const badge = row.getByTestId('calendar-default-badge')
    await expect(badge).toBeVisible()
    const before = (await row.boundingBox())!
    await row.hover()
    const menu = page.getByTestId('calendar-menu-10')
    await expect(menu).toHaveCSS('opacity', '1')
    await expect(badge).toHaveCSS('visibility', 'hidden')
    expect(Math.abs((await right(menu)) - (await right(badge)))).toBeLessThanOrEqual(0.5)
    expect((await row.boundingBox())!.height).toBe(before.height)
  })

  test('hover 를 드나들 때 칩과 케밥이 같은 길이로 엇갈려 흐려지고, 흐려지는 중에도 클릭은 케밥에 간다', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await stub(page)
    await page.goto('/calendar')
    const row = page.getByTestId('calendar-list-item-10')
    const badge = row.getByTestId('calendar-default-badge')
    const menu = page.getByTestId('calendar-menu-10')
    await expect(badge).toBeVisible()
    // 칩의 숨김도 케밥처럼 opacity 전환을 타고, 길이가 케밥과 같아야 한 쪽이 흐려지는 동안 다른 쪽이 나타난다
    const style = (l: typeof badge) =>
      l.evaluate((el) => ({ props: getComputedStyle(el).transitionProperty, dur: getComputedStyle(el).transitionDuration }))
    const [b, m] = await Promise.all([style(badge), style(menu)])
    expect(b.props).toBe('opacity, visibility')
    expect(b.dur).toBe(m.dur)
    // 들어가면 칩은 흐려져 사라지고, 나가면 다시 나타나며 케밥은 흐려진다
    await row.hover()
    // 들어간 직후(칩이 아직 흐려지는 중) 칩·케밥이 겹친 자리를 누르면 케밥이 받는다 — 칩이 클릭을 가로채지 않는다
    const hit = await menu.evaluate((el) => {
      const b = el.getBoundingClientRect()
      const top = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)
      return !!top && el.contains(top)
    })
    expect(hit).toBe(true)
    await expect(menu).toHaveCSS('opacity', '1')
    await expect(badge).toHaveCSS('opacity', '0')
    await expect(badge).toHaveCSS('visibility', 'hidden')
    await page.mouse.move(1000, 600)
    await expect(badge).toHaveCSS('visibility', 'visible')
    await expect(badge).toHaveCSS('opacity', '1')
    await expect(menu).toHaveCSS('opacity', '0')
  })

  for (const [id, name] of [
    [2, '개인'],
    [12, '아주 긴 이름의 팀 공유 캘린더 프로젝트 일정'],
  ] as const) {
    test(`칩 없는 행(${name})은 hover 때 케밥이 이름과 겹치지 않는다`, async ({ authenticatedPage: page }) => {
      await stub(page)
      await page.goto('/calendar')
      const row = page.getByTestId(`calendar-list-item-${id}`)
      await row.hover()
      const menu = page.getByTestId(`calendar-menu-${id}`)
      await expect(menu).toHaveCSS('opacity', '1')
      const nameBox = (await row.getByText(name, { exact: true }).boundingBox())!
      const m = (await menu.boundingBox())!
      expect(nameBox.x + nameBox.width).toBeLessThanOrEqual(m.x + 0.5)
    })
  }

  test('메뉴를 열면 마우스를 떼도 케밥 유지·칩 가림', async ({ authenticatedPage: page }) => {
    await stub(page)
    await page.goto('/calendar')
    const row = page.getByTestId('calendar-list-item-10')
    await row.hover()
    const menu = page.getByTestId('calendar-menu-10')
    await menu.click()
    await page.mouse.move(800, 450)
    await expect(menu).toHaveCSS('opacity', '1')
    await expect(row.getByTestId('calendar-default-badge')).toHaveCSS('visibility', 'hidden')
  })
})

test(
  '키보드 포커스로 케밥이 나오면 그 행 칩은 가려진다',
  { tag: '@input' },
  async ({ authenticatedPage: page }) => {
    await stub(page)
    await page.goto('/calendar')
    const menu = page.getByTestId('calendar-menu-10')
    await expect(menu).toHaveCSS('opacity', '0')
    // 키보드 Tab 으로 도달해야 focus-visible 이 된다 — 행 10 직전 체크박스에 포커스 후 Tab 1회(체크박스 → 케밥)
    await page.getByTestId('calendar-toggle-10').focus()
    await page.keyboard.press('Tab')
    await expect(menu).toBeFocused()
    await expect(menu).toHaveCSS('opacity', '1')
    await expect(page.getByTestId('calendar-list-item-10').getByTestId('calendar-default-badge')).toHaveCSS(
      'visibility',
      'hidden',
    )
  },
)

// 터치 태블릿 — 케밥이 상시 보이고(44px) 칩은 그 왼쪽에 놓인다. 읽기 전용 행은 빈 칸을 둬 칩 끝이 같다(WP-2226).
test.describe('캘린더 칩·케밥 — 터치 태블릿', { tag: '@layout' }, () => {
  test.use({ viewport: { width: 1180, height: 820 }, hasTouch: true, isMobile: true })

  test('칩은 케밥 왼쪽, 케밥 44px, 칩 끝이 읽기 전용 행과 같다', async ({ authenticatedPage: page }) => {
    await stub(page)
    await page.goto('/calendar')
    expect(await page.evaluate(() => window.matchMedia('(pointer: coarse)').matches)).toBe(true)
    const menu = page.getByTestId('calendar-menu-10')
    await expect(menu).toHaveCSS('opacity', '1')
    const mb = (await menu.boundingBox())!
    expect(mb.width).toBeGreaterThanOrEqual(44)
    expect(mb.height).toBeGreaterThanOrEqual(44)
    const def = page.getByTestId('calendar-list-item-10').getByTestId('calendar-default-badge')
    const ro = page.getByTestId('calendar-list-item-11').getByTestId('calendar-readonly-badge')
    await expect(def).toHaveCSS('visibility', 'visible')
    expect(await right(def)).toBeLessThanOrEqual(mb.x + 0.5)
    expect(Math.abs((await right(def)) - (await right(ro)))).toBeLessThanOrEqual(0.5)
    const longRow = page.getByTestId('calendar-list-item-12')
    const nameBox = (await longRow.getByText('아주 긴 이름의 팀 공유 캘린더 프로젝트 일정', { exact: true }).boundingBox())!
    const m12 = (await page.getByTestId('calendar-menu-12').boundingBox())!
    expect(nameBox.x + nameBox.width).toBeLessThanOrEqual(m12.x + 0.5)
    // 메뉴를 열어도(peer-data-[state=open]) 기본 칩은 숨겨지지 않고 케밥 왼쪽에 남는다(WP-2226)
    await menu.click()
    await expect(page.getByRole('menuitem').first()).toBeVisible()
    await expect(def).toHaveCSS('visibility', 'visible')
    expect(await right(def)).toBeLessThanOrEqual(mb.x + 0.5)
  })
})
