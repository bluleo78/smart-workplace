// 조직도를 깊게 겹쳐도 기본 폭 사이드바에서 부서 이름이 읽힌다(WP-3541) — 들여쓰기는 깊이 4(다섯 번째 단계)까지만 늘어난다.
// 이름 상자의 실제 폭·시작 x 는 jsdom 이 잴 수 없어 @layout 으로 둔다.
import type { Page } from '@playwright/test'

import type { UserGroupNode } from '../../../src/types/userGroup'
import { external, page as makePage } from '../../factories/contacts.factory'
import { sharedNode, tree } from '../../factories/userGroups.factory'
import { expect, test } from '../../fixtures/auth.fixture'
import { boxOf, expectStartAligned } from '../../fixtures/layout'

const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })

const LEVELS = 15
/** n 단계(1부터) 부서의 id — 100 ~ 114. */
const idOf = (level: number) => 99 + level
/** 14단계 부서의 형제(하위 없음) id — 접기 단추가 없는 행도 같은 x 에서 시작하는지 본다. */
const SIBLING_ID = 200
const ALL_LEVELS = Array.from({ length: LEVELS }, (_, i) => i + 1)

/** level 단계 부서와 그 아래 전부. 13단계의 자식에는 14단계 형제를 더한다. */
function department(level: number): UserGroupNode {
  const id = idOf(level)
  const children = level < LEVELS ? [department(level + 1)] : []
  if (level === 13) children.push(sharedNode({ id: SIBLING_ID, name: '14단계 형제', parentId: id }))
  return sharedNode({ id, name: `${level}단계 부서`, parentId: level === 1 ? null : id - 1, children })
}

async function stub(page: Page) {
  await page.route((u) => u.pathname === '/api/v1/contacts', (r) => r.fulfill(json(makePage([external()]))))
  await page.route((u) => u.pathname === '/api/v1/user-groups', (r) =>
    r.request().method() === 'GET' ? r.fulfill(json(tree({ shared: [department(1)], personal: [] }))) : r.fallback())
}

const nameOf = (page: Page, id: number) => page.getByTestId(`group-node-${id}`)

test.describe('깊은 조직도 들여쓰기', { tag: '@layout' }, () => {
  // 기본 폭(224px) 사이드바가 그대로 보이는 가장 좁은 데스크톱 폭.
  test.use({ viewport: { width: 1024, height: 900 } })

  test('15단계에서도 이름이 읽히고, 들여쓰기는 다섯 번째 단계에서 멈추며 단계 정보는 실제 깊이다', async ({ authenticatedPage: page }) => {
    await stub(page)
    await page.goto('/contacts')

    const ids = [...ALL_LEVELS.map(idOf), SIBLING_ID]
    const boxes = new Map<number, { x: number; width: number }>()
    for (const id of ids) boxes.set(id, await boxOf(nameOf(page, id)))

    for (const id of ids) expect(boxes.get(id)!.width, `${id} 이름 폭`).toBeGreaterThanOrEqual(100)
    // 1~5단계는 12px 씩 들어간다.
    for (let level = 2; level <= 5; level++) {
      const step = boxes.get(idOf(level))!.x - boxes.get(idOf(level - 1))!.x
      expect(Math.abs(step - 12), `${level}단계 들여쓰기 ${step}`).toBeLessThanOrEqual(0.5)
    }
    // 6단계부터(형제 포함)는 5단계와 같은 x — 접기 단추가 있든 없든 같다.
    for (const id of [...ALL_LEVELS.slice(5).map(idOf), SIBLING_ID]) {
      await expectStartAligned(nameOf(page, id), nameOf(page, idOf(5)), 0.5)
    }
    // 눈으로는 같은 줄에 서도 화면 읽기에는 실제 깊이를 알린다.
    await expect(nameOf(page, idOf(LEVELS)).locator('xpath=ancestor::*[@role="listitem"][1]'))
      .toHaveAttribute('aria-level', String(LEVELS))
  })

  test('관리자 — 가장 깊은 행에 마우스를 올려 ⋯ 가 보여도 이름이 읽힌다', async ({ adminPage: page }) => {
    await stub(page)
    await page.goto('/contacts')
    const name = nameOf(page, idOf(LEVELS))
    await boxOf(name)
    await name.hover()

    const more = page.getByTestId(`org-more-${idOf(LEVELS)}`)
    await expect(more).toHaveCSS('opacity', '1')
    await expect(more).toHaveCSS('width', '24px')
    expect((await boxOf(name)).width, 'hover 중 이름 폭').toBeGreaterThanOrEqual(80)
  })
})
