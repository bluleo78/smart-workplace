// 노트 사이드바 트리 — 하위 페이지 생성(parentId payload) + 접기/펼치기 + 삭제 다이얼로그.
// 하위 페이지 생성 payload·400 토스트·선택 표시·접기/펼치기·행 role=listitem·aria-level(WP-2601)·삭제 확인·하위 경고·AI 배지는 src/pages/wiki/wikiSidebar.test.tsx 가 지킨다(WP-983).
import type { Locator, Page } from '@playwright/test'

import type { WikiPageDetail, WikiPageSummary, WikiSpace } from '../../../src/types/wiki'
import { expect, test } from '../../fixtures/auth.fixture'
import { trackRequests } from '../../fixtures/requests'
import { gate, measureBox, nextFrame } from '../../fixtures/wait'

/** 페이지 생성 POST 본문. */
type CreateBody = { parentId: number | null; title: string }

const SPACE_ID = 1
const space: WikiSpace = {
  id: SPACE_ID,
  type: 'PERSONAL',
  name: '내 노트',
  ownerId: 1,
  role: 'OWNER',
  createdAt: '2026-06-01T00:00:00Z',
}
function detail(id: number, title: string, parentId: number | null): WikiPageDetail {
  return {
    id,
    spaceId: SPACE_ID,
    parentId,
    title,
    body: '',
    version: 1,
    updatedBy: 1,
    updatedAt: '2026-06-01T00:00:00Z',
    aiLastUsedAt: null,
    aiLastAction: null,
  }
}

async function routeCommon(page: Page) {
  await page.route('**/api/v1/wiki/spaces', (r) =>
    r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([space]) }),
  )
  await page.route('**/api/v1/wiki/pages/*/backlinks', (r) =>
    r.fulfill({ status: 200, contentType: 'application/json', body: '[]' }),
  )
  await page.route('**/api/v1/wiki/pages/*/mentions', (r) =>
    r.fulfill({ status: 200, contentType: 'application/json', body: '[]' }),
  )
}

test('새 페이지 생성 직후 제목 입력 — placeholder 위에 이어붙지 않고 입력값만 저장(#596)', { tag: '@input' }, async ({
  authenticatedPage: page,
}) => {
  await routeCommon(page)
  const creates = trackRequests(page, 'POST', `/api/v1/wiki/spaces/${SPACE_ID}/pages`)

  await page.route(`**/api/v1/wiki/spaces/${SPACE_ID}/pages`, (r) => {
    if (r.request().method() === 'POST') {
      return r.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify(detail(2, '', null)) })
    }
    return r.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([{ id: 1, parentId: null, title: '제품 문서', position: 0 }]),
    })
  })
  await page.route('**/api/v1/wiki/pages/*', (r) =>
    r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(detail(2, '', null)) }),
  )

  await page.goto(`/wiki/spaces/${SPACE_ID}`)
  await page.getByRole('button', { name: '새 페이지', exact: true }).click()

  await creates.waitFor()
  // 생성 요청 자체가 빈 문자열 title 이어야 한다(리터럴 "제목 없음" 전송 금지).
  expect(creates.lastBody<CreateBody>()?.title).toBe('')

  // 새 페이지 진입 시 제목 입력란은 실제 값이 비어 있어 placeholder 만 노출되고,
  // 클릭 후 바로 입력하면 접합 없이 입력값만 남아야 한다.
  const titleInput = page.getByPlaceholder('제목 없음')
  await expect(titleInput).toHaveValue('')
  await titleInput.click()
  await titleInput.pressSequentially('탐색 테스트 문서')
  await expect(titleInput).toHaveValue('탐색 테스트 문서')
})

test('인라인 액션 버튼 — WCAG 2.5.8 최소 24×24px 충족', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await routeCommon(page)
  const tree: WikiPageSummary[] = [
    { id: 1, parentId: null, title: '제품 문서', position: 0, aiLastUsedAt: null },
    { id: 2, parentId: 1, title: '기획', position: 0, aiLastUsedAt: null },
  ]
  await page.route(`**/api/v1/wiki/spaces/${SPACE_ID}/pages`, (r) =>
    r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(tree) }),
  )
  await page.route('**/api/v1/wiki/pages/*', (r) =>
    r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(detail(1, '제품 문서', null)) }),
  )

  await page.goto(`/wiki/spaces/${SPACE_ID}`)
  const row = page.getByTestId('wiki-tree-row-1')
  await row.hover()

  // 접기 토글, 하위 페이지, 페이지 메뉴 버튼 각각 24px 이상 확인 — 이름은 「<제목> <동작>」(WP-923).
  for (const label of ['제품 문서 접기', '제품 문서 하위 페이지 추가', '제품 문서 페이지 메뉴']) {
    const btn = row.getByRole('button', { name: label })
    const box = await btn.boundingBox()
    expect(box, `${label} 버튼의 boundingBox가 null`).not.toBeNull()
    expect(box!.width, `${label} 버튼 너비 < 24px`).toBeGreaterThanOrEqual(24)
    expect(box!.height, `${label} 버튼 높이 < 24px`).toBeGreaterThanOrEqual(24)
  }
})

// WP-237: 터치 태블릿(≥1024px, pointer: coarse)은 hover 가 없어 ＋·⋯ 클러스터에 닿지 못했다 → 제목 옆 44px ⋯ 하나로 모아 드롭다운으로 연다.
test.describe('트리 행 액션 — 터치 태블릿(≥1024px)', { tag: '@layout' }, () => {
  test.use({ viewport: { width: 1180, height: 820 }, hasTouch: true, isMobile: true })

  test('⋯ 하나가 상시 보이고(＋ 없음, 제목과 안 겹침) 메뉴로 하위 페이지 추가(POST parentId)·삭제(DELETE)', async ({
    authenticatedPage: page,
  }) => {
    await routeCommon(page)
    const creates = trackRequests(page, 'POST', `/api/v1/wiki/spaces/${SPACE_ID}/pages`)
    const deletes = trackRequests(page, 'DELETE', /^\/api\/v1\/wiki\/pages\/[^/]+$/)
    await page.route(`**/api/v1/wiki/spaces/${SPACE_ID}/pages`, (r) => {
      if (r.request().method() === 'POST') {
        return r.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify(detail(2, '', 1)) })
      }
      return r.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([{ id: 1, parentId: null, title: '아주 긴 제품 문서 제목이 사이드바 폭을 넘어가는 경우', position: 0 }]),
      })
    })
    await page.route('**/api/v1/wiki/pages/*', (r) => {
      if (r.request().method() === 'DELETE') {
        return r.fulfill({ status: 204, body: '' })
      }
      return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(detail(1, '제품 문서', null)) })
    })

    await page.goto(`/wiki/spaces/${SPACE_ID}`)
    expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true)
    const row = page.getByTestId('wiki-tree-row-1')
    const trigger = row.getByRole('button', { name: '페이지 메뉴' })
    await expect(trigger).toBeVisible()
    await expect(trigger).toHaveCSS('opacity', '1')
    await expect(row.getByRole('button', { name: '하위 페이지' })).toHaveCount(0)
    // 44px 터치 영역 + 제목 버튼과 겹치지 않음.
    const t = (await trigger.boundingBox())!
    expect(t.width).toBeGreaterThanOrEqual(44)
    expect(t.height).toBeGreaterThanOrEqual(44)
    const titleBox = (await row.getByRole('button', { name: '아주 긴 제품 문서 제목이 사이드바 폭을 넘어가는 경우', exact: true }).boundingBox())!
    expect(titleBox.x + titleBox.width).toBeLessThanOrEqual(t.x)

    await trigger.tap()
    await page.getByRole('menuitem', { name: '하위 페이지 추가' }).click()
    await creates.waitFor()
    expect(creates.lastBody<CreateBody>()?.parentId).toBe(1)

    await page.goto(`/wiki/spaces/${SPACE_ID}`)
    await page.getByTestId('wiki-tree-row-1').getByRole('button', { name: '페이지 메뉴' }).tap()
    await page.getByRole('menuitem', { name: '삭제' }).click()
    await page.getByTestId('wiki-delete-dialog').getByRole('button', { name: '삭제' }).click()
    await deletes.waitFor()
  })
})

// WP-1462: 루트 페이지가 많은 공간에서 선택 행이 목록(스크롤 nav) 밖에 남던 버그 — 스크롤 위치는 jsdom 이 못 재므로 E2E(@layout).
test.describe('긴 목록에서 선택 행 드러내기(WP-1462)', { tag: '@layout' }, () => {
  /** 루트 페이지 n개. */
  const rootPages = (n: number): WikiPageSummary[] =>
    Array.from({ length: n }, (_, i) => ({ id: i + 1, parentId: null, title: `문서 ${i + 1}`, position: i, aiLastUsedAt: null }))

  /** 선택 행이 nav 보이는 영역 안에 들어올 때까지 기다린다(스크롤은 조건 대기). */
  async function expectSelectedInNav(page: Page, id: number) {
    const selected = page.getByTestId(`wiki-tree-row-${id}`).locator('[aria-current="page"]')
    await expect(selected).toHaveCount(1)
    const nav = page.getByTestId('wiki-tree-nav')
    await expect
      .poll(async () => {
        const row = await measureBox(selected)
        const area = await measureBox(nav)
        return row.y >= area.y - 1 && row.y + row.height <= area.y + area.height + 1
      })
      .toBe(true)
    return nav
  }

  test.beforeEach(async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await routeCommon(page)
  })

  test('새 페이지를 만들면 — 목록이 새 행까지 스크롤된다', async ({ authenticatedPage: page }) => {
    const NEW_ID = 31
    let created = false
    await page.route(`**/api/v1/wiki/spaces/${SPACE_ID}/pages`, (r) => {
      if (r.request().method() === 'POST') {
        created = true
        return r.fulfill({ status: 201, json: detail(NEW_ID, '', null) })
      }
      const extra = created ? [{ id: NEW_ID, parentId: null, title: '', position: 30, aiLastUsedAt: null }] : []
      return r.fulfill({ json: [...rootPages(30), ...extra] })
    })
    await page.route('**/api/v1/wiki/pages/*', (r) => r.fulfill({ json: detail(NEW_ID, '', null) }))

    await page.goto(`/wiki/spaces/${SPACE_ID}`)
    await expect(page.getByTestId('wiki-tree-row-30')).toBeAttached()
    await page.getByRole('button', { name: '새 페이지', exact: true }).click()
    await expectSelectedInNav(page, NEW_ID)
  })

  test('아래쪽 페이지를 주소로 열면 — 트리만 스크롤되고 바깥은 밀리지 않는다', async ({ authenticatedPage: page }) => {
    const TARGET_ID = 28
    await page.route(`**/api/v1/wiki/spaces/${SPACE_ID}/pages`, (r) => r.fulfill({ json: rootPages(30) }))
    await page.route('**/api/v1/wiki/pages/*', (r) => r.fulfill({ json: detail(TARGET_ID, '문서 28', null) }))

    await page.goto(`/wiki/spaces/${SPACE_ID}/pages/${TARGET_ID}`)
    const nav = await expectSelectedInNav(page, TARGET_ID)
    expect(await nav.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)
    expect(await page.evaluate(() => document.scrollingElement?.scrollTop ?? 0)).toBe(0)
    await expect(page.getByRole('button', { name: '새 페이지', exact: true })).toBeInViewport()
  })

  // WP-3398 리뷰 후속: 메뉴가 숨은(display:none) 동안에는 크기가 0 이라 드러낼 수 없었고, 열 때도 다시 드러내지 않았다.
  test.describe('노트 메뉴를 숨긴 동안', () => {
    const aside = (page: Page) => page.getByTestId('sidebar-frame').locator('> aside')
    const scrollTop = (page: Page) => page.getByTestId('wiki-tree-nav').evaluate((el) => el.scrollTop)
    const collapse = async (page: Page) => {
      await page.getByRole('button', { name: '노트 메뉴 접기' }).click()
      await expect(aside(page)).toBeHidden()
    }
    const peek = async (page: Page) => {
      await page.getByTestId('sidebar-open').click()
      await expect(aside(page)).toBeVisible()
    }
    /** 맨 위로 굴린 채 메뉴를 숨기고, 숨긴 동안 뒤로 가기로 아래쪽 28번 페이지를 연다. */
    const moveTo28WhileHidden = async (page: Page) => {
      await page.goto(`/wiki/spaces/${SPACE_ID}/pages/28`)
      await expectSelectedInNav(page, 28)
      await page.getByTestId('wiki-tree-open-1').click()
      await expectSelectedInNav(page, 1)
      expect(await scrollTop(page)).toBe(0)

      await collapse(page)
      await page.goBack()
      await expect(page).toHaveURL(/\/pages\/28$/)
      await expect(page.getByTestId('wiki-tree-open-28')).toHaveAttribute('aria-current', 'page')
    }

    test.beforeEach(async ({ authenticatedPage: page }) => {
      await page.route(`**/api/v1/wiki/spaces/${SPACE_ID}/pages`, (r) => r.fulfill({ json: rootPages(30) }))
      await page.route('**/api/v1/wiki/pages/*', (r) => {
        const id = Number(new URL(r.request().url()).pathname.split('/').pop())
        return r.fulfill({ json: detail(id, `문서 ${id}`, null) })
      })
    })

    test('다른 페이지로 옮기면 — 메뉴를 열 때 그 행을 한 번 드러내고, 그 뒤 굴린 위치는 지킨다', async ({ authenticatedPage: page }) => {
      await moveTo28WhileHidden(page)
      await peek(page)
      const nav = await expectSelectedInNav(page, 28)

      // 드러내기는 한 번뿐 — 직접 굴린 뒤 다시 여닫아도 끌려가지 않는다.
      await nav.evaluate((el) => {
        el.scrollTop = 0
      })
      await page.keyboard.press('Escape')
      await expect(aside(page)).toBeHidden()
      await peek(page)
      await nextFrame(page)
      expect(await scrollTop(page)).toBe(0)
    })

    test('다른 페이지로 옮기고 메뉴를 고정하면 — 그 행을 드러낸다', async ({ authenticatedPage: page }) => {
      await moveTo28WhileHidden(page)
      await page.keyboard.press('ControlOrMeta+\\')
      await expect(page.getByRole('button', { name: '노트 메뉴 접기' })).toBeVisible()
      await expectSelectedInNav(page, 28)
    })

    test('페이지를 옮기지 않으면 — 메뉴를 열어도 이전 스크롤 위치 그대로다', async ({ authenticatedPage: page }) => {
      await page.goto(`/wiki/spaces/${SPACE_ID}/pages/1`)
      await expectSelectedInNav(page, 1)
      await page.getByTestId('wiki-tree-nav').evaluate((el) => {
        el.scrollTop = 200
      })
      await collapse(page)
      await peek(page)
      await nextFrame(page)
      expect(await scrollTop(page)).toBe(200)
    })
  })
})

// WP-3156: 삭제 응답이 확인창 닫힘 애니메이션보다 먼저 와도(빠른 응답) 포커스가 body 로 떨어지지 않고 이웃 행·「새 페이지」로 간다.
// jsdom 에는 닫힘 애니메이션이 없어 이 경합이 재현되지 않으므로 실제 브라우저로 본다(라이브 검증에서 찾은 결함).
test.describe('페이지 삭제 뒤 포커스 — 빠른 응답(WP-3156)', { tag: '@input' }, () => {
  async function routeTree(page: Page, pages: WikiPageSummary[]) {
    const deleted = new Set<number>()
    await routeCommon(page)
    await page.route(`**/api/v1/wiki/spaces/${SPACE_ID}/pages`, (r) =>
      r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(pages.filter((p) => !deleted.has(p.id))) }),
    )
    await page.route(/\/api\/v1\/wiki\/pages\/\d+$/, (r) => {
      const id = Number(new URL(r.request().url()).pathname.split('/').pop())
      if (r.request().method() === 'DELETE') {
        deleted.add(id)
        return r.fulfill({ status: 204 })
      }
      return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(detail(id, '', null)) })
    })
  }
  async function keyboardDelete(page: Page, id: number) {
    await page.locator(`[data-row-menu="${id}"]`).focus()
    await page.keyboard.press('Enter')
    const item = page.getByRole('menuitem', { name: '삭제' })
    await item.focus()
    await page.keyboard.press('Enter')
    await page.getByTestId('wiki-delete-dialog').getByRole('button', { name: '삭제' }).click()
  }
  const summary = (id: number, title: string, position: number): WikiPageSummary =>
    ({ id, parentId: null, title, position }) as WikiPageSummary

  test('가운데 행을 지우면 다음 행으로 포커스가 간다', async ({ authenticatedPage: page }) => {
    await routeTree(page, [summary(1, '첫째', 0), summary(2, '둘째', 1), summary(3, '셋째', 2)])
    await page.goto(`/wiki/spaces/${SPACE_ID}`)
    await keyboardDelete(page, 2)
    await expect(page.getByTestId('wiki-tree-row-2')).toHaveCount(0)
    await expect(page.locator('[data-open-page="3"]')).toBeFocused()
  })

  test('마지막 페이지를 지우면 「새 페이지」 단추로 포커스가 간다', async ({ authenticatedPage: page }) => {
    await routeTree(page, [summary(1, '하나뿐', 0)])
    await page.goto(`/wiki/spaces/${SPACE_ID}`)
    await keyboardDelete(page, 1)
    await expect(page.getByTestId('wiki-tree-row-1')).toHaveCount(0)
    await expect(page.getByRole('button', { name: '새 페이지', exact: true })).toBeFocused()
  })
})

// WP-3534: 단계가 깊어지면 들여쓰기가 제목 자리를 다 먹어 제목 폭이 0 이 되던 버그 — 폭은 jsdom 이 못 재므로 E2E(@layout).
test.describe('깊은 트리의 제목 폭(WP-3534)', { tag: '@layout' }, () => {
  /** 14단계로 겹친 페이지 + 그 아래 15단계 HTML 문서(HTML·AI·공유 표시가 함께 붙는 가장 좁은 행). */
  const deepTree: WikiPageSummary[] = Array.from({ length: 15 }, (_, i) => ({
    id: i + 1,
    parentId: i === 0 ? null : i,
    title: i === 14 ? '15단계 HTML 대시보드' : `${i + 1}단계 회의 기록`,
    position: 0,
    ...(i === 14 ? { kind: 'HTML' as const, aiLastUsedAt: '2026-06-01T00:00:00Z', share: { audience: 'WORKSPACE' as const, includeChildren: false } } : { aiLastUsedAt: null }),
  }))

  async function openDeepTree(page: Page) {
    await routeCommon(page)
    await page.route(`**/api/v1/wiki/spaces/${SPACE_ID}/pages`, (r) => r.fulfill({ json: deepTree }))
    await page.route('**/api/v1/wiki/pages/*', (r) => r.fulfill({ json: detail(1, '1단계 회의 기록', null) }))
    await page.goto(`/wiki/spaces/${SPACE_ID}`)
    await expect(page.getByTestId('wiki-tree-row-15')).toBeAttached()
  }

  /** 모든 행의 제목 칸이 40px(제목이 더 짧으면 제 폭) 이상이고, 가장 좁은 행의 공유 표시가 잘리지 않는지 본다. */
  async function expectTitlesVisible(page: Page) {
    await openDeepTree(page)
    // 제목 단추가 넘친 내용을 자르므로(overflow-hidden) 칸 폭이 아니라 단추 안에서 실제로 보이는 폭을 잰다.
    const titles = await page.locator('[data-testid^="wiki-tree-open-"]').evaluateAll((buttons) =>
      buttons.map((button) => {
        const title = button.querySelector('span[title]')!
        const box = title.getBoundingClientRect()
        return { visible: Math.min(box.right, button.getBoundingClientRect().right) - box.left, full: title.scrollWidth }
      }),
    )
    expect(titles).toHaveLength(deepTree.length)
    titles.forEach(({ visible, full }, i) => {
      expect(visible, `${i + 1}단계 제목 폭`).toBeGreaterThanOrEqual(Math.min(40, full))
    })
    // 공유 중이라는 표시는 HTML·AI 표시보다 먼저 자리를 얻는다(리뷰 후속) — 잘리는 것은 단추라 단추 오른쪽 끝과 견준다.
    const share = await page.getByTestId('wiki-tree-open-15').evaluate((button) => {
      const mark = button.querySelector('[data-testid="wiki-tree-shared-15"]')!.getBoundingClientRect()
      return { overflow: mark.right - button.getBoundingClientRect().right, width: mark.width }
    })
    expect(share.width, '공유 표시 폭').toBe(14)
    expect(share.overflow, '공유 표시가 단추 밖으로 넘친 폭').toBeLessThanOrEqual(0)
  }

  test('표시가 붙어도 짧은 제목은 글자 폭만 차지하고, 긴 제목은 말줄임표로 잘린다', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await routeCommon(page)
    const aiLastUsedAt = '2026-06-01T00:00:00Z'
    const tree: WikiPageSummary[] = [
      { id: 1, parentId: null, title: '기획', position: 0, aiLastUsedAt },
      { id: 2, parentId: null, title: '아주 긴 제품 문서 제목이 사이드바 폭을 넘어가는 경우', position: 1, aiLastUsedAt },
    ]
    await page.route(`**/api/v1/wiki/spaces/${SPACE_ID}/pages`, (r) => r.fulfill({ json: tree }))
    await page.goto(`/wiki/spaces/${SPACE_ID}`)
    await expect(page.getByTestId('wiki-tree-ai-badge-1')).toBeVisible()

    /** 제목 칸 폭과 글자 폭 — scrollWidth 는 칸 폭보다 작아지지 않아 Range 로 글자를 잰다. */
    const widths = (id: number) =>
      page
        .getByTestId(`wiki-tree-open-${id}`)
        .locator('span[title]')
        .first()
        .evaluate((el) => {
          const range = document.createRange()
          range.selectNodeContents(el)
          return {
            box: el.getBoundingClientRect().width,
            text: range.getBoundingClientRect().width,
            ellipsis: getComputedStyle(el).textOverflow,
          }
        })
    const short = await widths(1)
    expect(short.box, '짧은 제목 칸 폭').toBeLessThanOrEqual(short.text + 1)
    const long = await widths(2)
    expect(long.text, '긴 제목은 칸보다 넓다').toBeGreaterThan(long.box + 1)
    expect(long.ellipsis).toBe('ellipsis')
  })

  test('마우스(1440×900) — 깊은 단계의 제목과 공유 표시가 보인다', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await expectTitlesVisible(page)
  })

  // 들여쓰기가 멈춘 단계에서는 가로로 끌어도 행이 움직이지 않아, 놓일 부모의 제목을 띄운다(리뷰 후속).
  test('깊은 단계에서 끌면 놓일 부모의 제목이 보이고, 들여쓰기로 보이는 단계에서는 사라진다', { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await openDeepTree(page)
    const hint = page.getByTestId('wiki-tree-drop-parent')
    const box = await measureBox(page.getByTestId('wiki-tree-open-15'))
    // 끌기 전 행 자리 — 끄는 행은 포인터를 따라 좌우로 움직이지만 안내는 이 폭 안에 머문다.
    const row = await measureBox(page.getByTestId('wiki-tree-row-15'))
    const x = box.x + 20
    const y = box.y + box.height / 2
    await page.mouse.move(x, y)
    await expect(hint).toHaveCount(0)
    await page.mouse.down()
    await page.mouse.move(x + 8, y, { steps: 4 })
    await expect(hint).toHaveText('「14단계 회의 기록」 하위로')
    await page.mouse.move(x - 48, y, { steps: 4 })
    await expect(hint).toHaveText('「11단계 회의 기록」 하위로')
    const label = await measureBox(hint)
    expect(label.y).toBeGreaterThanOrEqual(row.y + row.height - 1)
    expect(label.x).toBeGreaterThanOrEqual(row.x)
    expect(label.x + label.width).toBeLessThanOrEqual(row.x + row.width + 1)
    // 흐려지는 것은 끄는 행의 본문뿐이고 안내는 또렷하다.
    await expect(page.getByTestId('wiki-tree-row-15').locator(':scope > div').first()).toHaveCSS('opacity', '0.5')
    await expect(page.getByTestId('wiki-tree-row-15')).toHaveCSS('opacity', '1')
    // 4단계(depth 3)부터는 들여쓰기로 보인다 — depth 14 에서 열한 칸 왼쪽.
    await page.mouse.move(x - 176, y, { steps: 8 })
    await expect(hint).toHaveCount(0)
    await page.keyboard.press('Escape')
    await page.mouse.up()
  })

  test.describe('터치(1180×820)', () => {
    test.use({ viewport: { width: 1180, height: 820 }, hasTouch: true, isMobile: true })

    test('터치 태블릿 — 44px ⋯ 단추가 있어도 깊은 단계의 제목과 공유 표시가 보인다', async ({ authenticatedPage: page }) => {
      await expectTitlesVisible(page)
    })
  })
})

const CREATE_ERROR = '상위 페이지를 찾을 수 없습니다'

/** 만들기 응답을 붙잡는 라우트를 건다 — 만드는 중의 초점을 안정적으로 본다. 푸는 함수와 요청 기록을 돌려준다(WP-3607). */
async function holdCreate(page: Page, status: 201 | 400, tree: WikiPageSummary[]) {
  const creates = trackRequests(page, 'POST', `/api/v1/wiki/spaces/${SPACE_ID}/pages`)
  const held = gate()
  await page.route(`**/api/v1/wiki/spaces/${SPACE_ID}/pages`, async (r) => {
    if (r.request().method() !== 'POST') return r.fulfill({ json: tree })
    await held.p
    return r.fulfill({ status, json: status === 201 ? detail(2, '', null) : { message: CREATE_ERROR } })
  })
  return { creates, release: held.release }
}

/** 초점이 있는 만들기 단추를 Enter 로 누른다 — 만드는 중에 꺼지지 않아 초점이 남는지까지 본다. */
async function pressCreate(page: Page, button: Locator, creates: { waitFor: () => Promise<unknown> }) {
  await expect(button).toBeFocused()
  await page.keyboard.press('Enter')
  await creates.waitFor()
  await expect(button).toHaveAttribute('aria-disabled', 'true')
  await expect(button).toBeFocused()
  // 만드는 중에 다시 눌러도 요청은 늘지 않는다(응답 뒤에 건수를 확인한다).
  await page.keyboard.press('Enter')
}

// WP-3556: 만드는 동안 ＋ 를 disabled 로 끄면 키보드 초점이 body 로 떨어졌다 — jsdom 은 꺼진 요소의 초점을 옮기지 않아 E2E(@input).
test.describe('「새 페이지」 단추 초점(WP-3556)', { tag: '@input' }, () => {
  for (const { name, path, status } of [
    { name: '페이지를 연 상태에서 성공', path: `/wiki/spaces/${SPACE_ID}/pages/1`, status: 201 },
    { name: '공간 첫 화면에서 성공', path: `/wiki/spaces/${SPACE_ID}`, status: 201 },
    { name: '페이지를 연 상태에서 실패', path: `/wiki/spaces/${SPACE_ID}/pages/1`, status: 400 },
  ] as const) {
    test(`키보드로 만들면 — ${name}해도 만드는 중과 뒤에 초점이 단추에 남는다`, async ({ authenticatedPage: page }) => {
      await routeCommon(page)
      const { creates, release } = await holdCreate(page, status, [
        { id: 1, parentId: null, title: '제품 문서', position: 0, aiLastUsedAt: null },
      ])
      await page.route('**/api/v1/wiki/pages/*', (r) => {
        const id = Number(new URL(r.request().url()).pathname.split('/').pop())
        return r.fulfill({ json: detail(id, id === 1 ? '제품 문서' : '', null) })
      })

      await page.goto(path)
      // 화면이 다 뜬 뒤에 초점을 잡는다 — 늦게 그려지는 본문이 초점 순서에 끼어들지 않게.
      await expect(page.getByTestId('wiki-tree-row-1')).toBeVisible()
      const titleInput = page.getByPlaceholder('제목 없음')
      if (path.endsWith('/pages/1')) await expect(titleInput).toHaveValue('제품 문서')

      // 바로 앞 초점 자리(스페이스 ⋯)에서 Tab 한 번으로 ＋ 에 닿는다.
      const button = page.getByRole('button', { name: '새 페이지', exact: true })
      await page.getByTestId('wiki-space-menu').focus()
      await page.keyboard.press('Tab')
      await pressCreate(page, button, creates)

      release()
      if (status === 201) {
        await expect(page).toHaveURL(new RegExp(`/wiki/spaces/${SPACE_ID}/pages/2$`))
        await expect(titleInput).toBeVisible()
        await expect(titleInput).toHaveValue('')
      } else {
        await expect(page.getByText(CREATE_ERROR)).toBeVisible()
      }
      await expect(button).not.toHaveAttribute('aria-disabled')
      await expect(button).toBeFocused()
      expect(creates.count()).toBe(1)
    })
  }
})

// WP-3607: 빈 화면의 만들기 단추도 만드는 동안 끄지 않는다 — 끄면 초점이 body 로 떨어지고, 실패해도 돌아오지 않았다.
test.describe('빈 화면의 만들기 단추 초점(WP-3607)', { tag: '@input' }, () => {
  /** 빈 공간 첫 화면을 열고, 붙잡아 둔 만들기 응답을 푸는 함수와 요청 수를 돌려준다. */
  async function openEmptySpace(page: Page, status: 201 | 400) {
    await routeCommon(page)
    const hold = await holdCreate(page, status, [])
    await page.route('**/api/v1/wiki/pages/*', (r) => r.fulfill({ json: detail(2, '', null) }))
    await page.goto(`/wiki/spaces/${SPACE_ID}`)
    await expect(page.getByText('표시할 페이지가 없습니다')).toBeVisible()
    return hold
  }

  /** 빈 화면의 단추에 초점을 두고 누른다. */
  async function pressEmptyCreate(page: Page, name: string, creates: { waitFor: () => Promise<unknown> }) {
    const button = page.getByTestId('wiki-empty-state').getByRole('button', { name })
    await button.focus()
    await pressCreate(page, button, creates)
    return button
  }

  test('「새 페이지 만들기」로 만들면 초점이 새 페이지의 제목으로 간다', async ({ authenticatedPage: page }) => {
    const { creates, release } = await openEmptySpace(page, 201)
    await pressEmptyCreate(page, '새 페이지 만들기', creates)
    release()
    await expect(page.getByRole('textbox', { name: '페이지 제목' })).toBeFocused()
    expect(creates.count()).toBe(1)
  })

  test('「AI 초안으로 시작」으로 만들면 초점이 초안 주제 입력칸으로 간다', async ({ authenticatedPage: page }) => {
    const { creates, release } = await openEmptySpace(page, 201)
    await pressEmptyCreate(page, 'AI 초안으로 시작', creates)
    release()
    const topic = page.getByRole('textbox', { name: '초안 주제' })
    await expect(topic).toBeFocused()
    expect(creates.count()).toBe(1)

    // 연 단추가 빈 화면과 함께 사라졌으므로, 닫으면 초점은 새 페이지의 제목으로 간다.
    await page.keyboard.press('Escape')
    await expect(topic).toBeHidden()
    const title = page.getByRole('textbox', { name: '페이지 제목' })
    await expect(title).toBeFocused()

    // 표식은 한 번만 쓴다 — 닫은 뒤 새로고침해도 초안 입력이 다시 열리지 않는다.
    await page.reload()
    await expect(title).toBeVisible()
    await expect(topic).toHaveCount(0)
  })

  test('만드는 사이 옮긴 초점은 빼앗지 않는다', async ({ authenticatedPage: page }) => {
    const { creates, release } = await openEmptySpace(page, 201)
    await pressEmptyCreate(page, '새 페이지 만들기', creates)
    // 응답을 기다리는 동안, 새 페이지로 옮긴 뒤에도 남는 사이드바 단추로 초점을 옮긴다.
    const menu = page.getByTestId('wiki-space-menu')
    await menu.focus()
    await expect(menu).toBeFocused()
    release()
    await expect(page).toHaveURL(new RegExp(`/wiki/spaces/${SPACE_ID}/pages/2$`))
    // 제목이 보인 뒤(초점을 옮길 수 있는 때가 지난 뒤)에도 초점은 옮긴 자리에 있다.
    await expect(page.getByRole('textbox', { name: '페이지 제목' })).toBeVisible()
    await expect(menu).toBeFocused()
    expect(creates.count()).toBe(1)
  })

  test('만들기가 실패하면 초점이 누른 단추에 남는다', async ({ authenticatedPage: page }) => {
    const { creates, release } = await openEmptySpace(page, 400)
    const button = await pressEmptyCreate(page, '새 페이지 만들기', creates)
    release()
    await expect(page.getByText(CREATE_ERROR)).toBeVisible()
    await expect(button).not.toHaveAttribute('aria-disabled')
    await expect(button).toBeFocused()
    expect(creates.count()).toBe(1)
  })
})
