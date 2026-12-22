// 조직도·내 그룹 접기 토글의 타깃 크기(WP-3181) — 토글은 32×32 이면서 그룹명·이웃 행을 덮지 않아야 한다.
// 실제 상자 크기·겹침·정렬은 jsdom 이 잴 수 없어 @layout 으로 둔다.
import type { Page } from '@playwright/test'

import { external, page as makePage } from '../../factories/contacts.factory'
import { personalDetail, personalNode, sharedNode, tree } from '../../factories/userGroups.factory'
import { expect, test } from '../../fixtures/auth.fixture'
import { boxOf, expectInside, expectStartAligned } from '../../fixtures/layout'

const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })

// 내 그룹: 하위 있는 최상위 둘(하나는 손자까지) + 하위 없는 최상위 하나.
const personal = [
  personalNode({
    children: [
      personalNode({
        id: 21,
        name: '하위 분류',
        parentId: 20,
        children: [personalNode({ id: 22, name: '손자 분류', parentId: 21 })],
      }),
    ],
  }),
  personalNode({ id: 30, name: '둘째 분류', children: [personalNode({ id: 31, name: '둘째 하위', parentId: 30 })] }),
  personalNode({ id: 40, name: '홑 분류' }),
]
// 조직도: 비관리자에게는 ⋯ 가 없는 행이라 터치에서 행 높이를 따로 확인한다.
const shared = [sharedNode({ children: [sharedNode({ id: 11, name: '플랫폼팀', parentId: 10 })] })]

/** 접기 토글이 있는 행 — [그룹 id, 그룹 이름]. */
const PARENTS: [number, string][] = [
  [10, '개발본부'],
  [20, '내 분류'],
  [21, '하위 분류'],
  [30, '둘째 분류'],
]
const ALL_IDS = [10, 11, 20, 21, 22, 30, 31, 40]

async function stub(page: Page) {
  await page.route((u) => u.pathname === '/api/v1/contacts', (r) => r.fulfill(json(makePage([external()]))))
  await page.route((u) => u.pathname === '/api/v1/user-groups', (r) =>
    r.request().method() === 'GET' ? r.fulfill(json(tree({ shared, personal }))) : r.fallback())
  await page.route((u) => u.pathname === '/api/v1/user-groups/20', (r) =>
    r.request().method() === 'GET' ? r.fulfill(json(personalDetail())) : r.fallback())
}

type Box = { x: number; y: number; width: number; height: number }

/** 두 상자의 겹친 넓이. */
const overlap = (a: Box, b: Box) =>
  Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
  Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y))

const nameOf = (page: Page, id: number) => page.getByTestId(`group-node-${id}`)

/** 토글 크기와 겹침 — 모든 토글이 32px 이상이고 자기 이름·다른 토글·다른 행 이름을 덮지 않으며 자기 행 안에 있다. */
async function expectToggleTargets(page: Page) {
  await expect(page.getByTestId('group-node-40')).toBeVisible()
  const names = new Map<number, Box>()
  for (const id of ALL_IDS) names.set(id, await boxOf(nameOf(page, id)))

  const toggles: { id: number; box: Box }[] = []
  for (const [id, name] of PARENTS) {
    const toggle = page.getByRole('button', { name: `${name} 접기`, exact: true })
    const box = await boxOf(toggle)
    expect(box.width, `${name} 토글 폭`).toBeGreaterThanOrEqual(32)
    expect(box.height, `${name} 토글 높이`).toBeGreaterThanOrEqual(32)
    await expectInside(toggle, toggle.locator('..'), 0.5)
    expect(box.x + box.width, `${name} 토글과 이름`).toBeLessThanOrEqual(names.get(id)!.x + 0.5)
    toggles.push({ id, box })
  }

  for (const t of toggles) {
    for (const other of toggles) {
      if (other.id !== t.id) expect(overlap(t.box, other.box), `토글 ${t.id}·${other.id}`).toBeLessThanOrEqual(0.5)
    }
    for (const [id, box] of names) {
      if (id !== t.id) expect(overlap(t.box, box), `토글 ${t.id}·이름 ${id}`).toBeLessThanOrEqual(0.5)
    }
  }
}

test.describe('그룹 트리 접기 토글', { tag: '@layout' }, () => {
  test('마우스 — 32px 이고 이름·이웃 행을 덮지 않으며, 같은 깊이의 이름은 줄이 맞는다', async ({ authenticatedPage: page }) => {
    await stub(page)
    await page.goto('/contacts')
    await expectToggleTargets(page)

    // 하위가 있든 없든 같은 깊이의 이름은 같은 x 에서 시작한다(깊이 0: 20·30·40, 깊이 1: 21·31).
    for (const [a, b] of [[20, 40], [30, 40], [21, 31]]) {
      await expectStartAligned(nameOf(page, a), nameOf(page, b), 0.5)
    }

    // 이름 버튼의 왼쪽 끝을 눌러도 접히지 않고 그 그룹이 선택된다.
    const name = await boxOf(nameOf(page, 20))
    await page.mouse.click(name.x + 1, name.y + name.height / 2)
    await expect(page.getByTestId('group-node-20')).toHaveAttribute('aria-current', 'page')
    await expect(page.getByRole('button', { name: '내 분류 접기', exact: true })).toHaveAttribute('aria-expanded', 'true')
  })

  test.describe('터치 태블릿', () => {
    test.use({ viewport: { width: 1180, height: 820 }, hasTouch: true, isMobile: true })

    test('터치 — ⋯ 없는 조직도 행에서도 32px 토글이 행 안에 있고 이웃을 덮지 않는다', async ({ authenticatedPage: page }) => {
      await stub(page)
      await page.goto('/contacts')
      expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true)
      await expectToggleTargets(page)
      // 비관리자 조직도는 하위 있는 행과 없는 행의 높이가 같다.
      const rowHeight = async (id: number) => (await page.getByTestId(`group-node-${id}`).locator('..').boundingBox())!.height
      expect(Math.abs((await rowHeight(10)) - (await rowHeight(11))), '조직도 행 높이').toBeLessThanOrEqual(0.5)
    })
  })

  test.describe('휴대폰 시트', () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

    test('☰ 시트 — 토글이 32px 이상이고 이웃을 덮지 않는다', async ({ authenticatedPage: page }) => {
      await stub(page)
      await page.goto('/contacts')
      await page.getByTestId('mobile-sidebar-trigger').click()
      await expectToggleTargets(page)
    })
  })
})
