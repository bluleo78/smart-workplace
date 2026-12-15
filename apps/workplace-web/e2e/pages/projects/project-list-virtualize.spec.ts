// 프로젝트 목록 창 가림(가상화) 기하 E2E(@layout, WP-2881) — 100개 넘는 목록에서 행이 빈틈·겹침 없이 이어지고,
// 맨 아래까지 스크롤하면 마지막 행이 잘리지 않으며, 즐겨찾기를 켜면 머리글과 함께 맨 위로 올라가는지 본다.
// 실제 행 높이·spacer 로 유지되는 스크롤 길이·스크롤 앵커 보정은 jsdom 이 잴 수 없어 브라우저에서만 판정된다. 행 수·aria 만 보는 판정은 projectListVirtualize.test.tsx.
import { createProjects } from '../../factories/project.factory'
import { createPageResponse, mockApi } from '../../fixtures/api-mock'
import { expect, test } from '../../fixtures/auth.fixture'

const TOTAL = 150

/** 150건 — 번호가 클수록 최근(최근순 첫 행 P150, 마지막 행 P001). */
const projects = createProjects(TOTAL)

test.describe('프로젝트 목록 창 가림 레이아웃 (WP-2881)', { tag: ['@layout'] }, () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await mockApi(page, 'GET', '/api/v1/projects', createPageResponse(projects, { size: TOTAL }))
  })

  /** 그려진 항목(행·머리글)의 위·아래 y 를 화면 위에서부터 읽는다. data-index(평탄 항목 인덱스) 순서 = 시각 순서. spacer 에는 data-index 가 없다. */
  async function itemBoxes(page: import('@playwright/test').Page) {
    return page.evaluate(() => {
      const wrappers = [...document.querySelectorAll<HTMLElement>('[data-index]')]
      return wrappers
        .map((w) => ({ index: Number(w.dataset.index), top: w.getBoundingClientRect().top, bottom: w.getBoundingClientRect().bottom }))
        .sort((a, b) => a.index - b.index)
    })
  }

  test('그려진 항목이 빈틈·겹침 없이 이어진다', async ({ authenticatedPage: page }) => {
    await page.goto('/projects')
    await expect(page.getByTestId('project-row-P150')).toBeVisible()
    // 첫 측정이 끝나 행이 자리를 잡을 때까지 기다린다 — 두 번째 행이 첫 행 바로 아래에 붙는다.
    await expect
      .poll(async () => {
        const boxes = await itemBoxes(page)
        return boxes.length > 1 && Math.abs(boxes[1].top - boxes[0].bottom) <= 1
      })
      .toBe(true)

    const boxes = await itemBoxes(page)
    expect(boxes.length).toBeGreaterThan(5)
    // 가림 창이라 전부 그리지 않는다.
    expect(boxes.length).toBeLessThan(TOTAL)
    for (let i = 1; i < boxes.length; i++) {
      expect(boxes[i].index, '인덱스가 이어진다').toBe(boxes[i - 1].index + 1)
      expect(Math.abs(boxes[i].top - boxes[i - 1].bottom), `${boxes[i - 1].index} → ${boxes[i].index} 사이 간격`).toBeLessThanOrEqual(1)
    }
  })

  test('맨 아래까지 스크롤하면 마지막 행이 스크롤 영역 안에 온전히 들어온다', async ({ authenticatedPage: page }) => {
    await page.goto('/projects')
    await expect(page.getByTestId('project-row-P150')).toBeVisible()

    const body = page.getByTestId('page-body')
    // 측정으로 전체 높이가 바로잡히므로 바닥에 닿을 때까지 반복해 내린다.
    await expect
      .poll(async () => {
        await body.evaluate((el) => {
          el.scrollTop = el.scrollHeight
        })
        return page.getByTestId('project-row-P001').count()
      })
      .toBe(1)

    const last = page.locator('[aria-posinset="150"]')
    await expect(last).toBeVisible()
    await expect
      .poll(async () => {
        const r = await last.boundingBox()
        const b = await body.boundingBox()
        if (!r || !b) return false
        return r.y >= b.y - 1 && r.y + r.height <= b.y + b.height + 1
      })
      .toBe(true)
  })

  test('아래로 스크롤한 채 즐겨찾기를 켜면 맨 위에 머리글이 생기고 그 행이 1번이 된다', async ({ authenticatedPage: page }) => {
    await page.goto('/projects')
    await expect(page.getByTestId('project-row-P150')).toBeVisible()
    const body = page.getByTestId('page-body')

    // 중간쯤(행 60 근처)으로 내려 머리글 자리(맨 위)가 가림 창 밖에 있게 한다.
    await body.evaluate((el) => {
      el.scrollTop = 61 * 60
      el.dispatchEvent(new Event('scroll'))
    })
    const star = page.getByTestId('fav-toggle-P090')
    await expect(star).toBeVisible()
    /** 스크롤 영역 안에 보이는 첫 행의 키 — 즐겨찾기 전후로 보던 내용이 얼마나 움직였는지 본다. */
    const firstVisibleKey = () =>
      body.evaluate((el) => {
        const top = el.getBoundingClientRect().top
        const rows = [...el.querySelectorAll<HTMLElement>('[data-testid^="project-row-"][aria-posinset]')]
        const hit = rows.find((r) => r.getBoundingClientRect().bottom > top + 1)
        return hit?.dataset.testid ?? null
      })
    /** 행(testid)의 윗면이 스크롤 영역 윗면에서 얼마나 떨어져 있는지 — 보던 행이 몇 px 튀었는지 본다. */
    const rowTopInBody = (testid: string) =>
      body.evaluate((el, id) => el.querySelector(`[data-testid="${id}"]`)!.getBoundingClientRect().top - el.getBoundingClientRect().top, testid)
    const keyBefore = await firstVisibleKey()
    expect(keyBefore).not.toBeNull()
    const topBefore = await rowTopInBody(keyBefore!)
    const scrollBefore = await body.evaluate((el) => el.scrollTop)
    const heightBefore = await body.evaluate((el) => el.scrollHeight)

    await star.click()
    // 목록이 다시 정렬될 때까지 기다린다 — 머리글 2개(24×2)와 행이 늘고 옮긴 행이 빠져 전체 높이가 달라진다.
    await expect.poll(async () => body.evaluate((el) => el.scrollHeight)).not.toBe(heightBefore)
    const scrollAfter = await body.evaluate((el) => el.scrollTop)
    const keyAfter = await firstVisibleKey()
    // 보고용 — 스크롤한 채 토글했을 때 위치·보이는 첫 행이 어떻게 움직이는지 관찰한다(점프 여부).
    console.log(`[WP-2881] 즐겨찾기 전 scrollTop=${scrollBefore} 첫행=${keyBefore} / 후 scrollTop=${scrollAfter} 첫행=${keyAfter}`)
    // 보던 자리가 그대로다 — 맨 위에 머리글·핀 행이 끼어도 스크롤을 그만큼 옮겨 보던 첫 행이 첫 행으로 남는다(스크롤 기준점 유지).
    expect(keyAfter).toBe(keyBefore)
    // 같은 행일 뿐 아니라 같은 자리다 — 머리글 기본 높이가 실제와 달라 머리글이 창 밖일 때 8px 씩 튀던 회귀(WP-2881 리뷰)를 막는다.
    const topAfter = await rowTopInBody(keyBefore!)
    expect(Math.abs(topAfter - topBefore), '보던 행의 위치 변화(px)').toBeLessThanOrEqual(1)
    // 스크롤한 그 자리에서도 그려진 항목이 빈틈·겹침 없이 이어진다 — 머리글 뒤 offset 이 실제 높이와 맞아야 한다.
    const boxesHere = await itemBoxes(page)
    for (let i = 1; i < boxesHere.length; i++) {
      if (boxesHere[i].index !== boxesHere[i - 1].index + 1) continue
      expect(Math.abs(boxesHere[i].top - boxesHere[i - 1].bottom), `${boxesHere[i - 1].index} → ${boxesHere[i].index} 사이 간격`).toBeLessThanOrEqual(1)
    }

    // 맨 위로 올라가면 머리글이 첫 항목이고 즐겨찾기 행(aria-posinset=1)이 그 바로 아래에 붙는다.
    await body.evaluate((el) => {
      el.scrollTop = 0
      el.dispatchEvent(new Event('scroll'))
    })
    const header = page.getByTestId('fav-group')
    await expect(header).toBeVisible()
    const row = page.getByTestId('project-row-P090')
    await expect(row).toBeVisible()
    await expect(row).toHaveAttribute('aria-posinset', '1')
    const h = await header.boundingBox()
    const r = await row.boundingBox()
    expect(h && r && h.y < r.y).toBe(true)
    // 머리글 바로 아래에 행이 붙는다 — 사이 간격이 1px 이내.
    expect(Math.abs((r?.y ?? 0) - ((h?.y ?? 0) + (h?.height ?? 0)))).toBeLessThanOrEqual(1)
  })
})
