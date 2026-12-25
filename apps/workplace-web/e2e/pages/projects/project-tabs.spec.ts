// 프로젝트 화면 탭 줄(WP-1477) — 좁은 폭에서 탭 줄이 줄바꿈 없이 한 줄로 가로 스크롤되는지(jsdom 이 잴 수 없는 기하).
// 탭 목록·선택·이동·마지막 탭 기억은 src/pages/projects/projectTabs.page.test.tsx 가 지킨다.
import type { Locator, Page } from '@playwright/test'

import { createProject } from '../../factories/project.factory'
import { expect, test } from '../../fixtures/auth.fixture'

const KEY = 'WP'

test.describe('프로젝트 탭 줄 — 좁은 폭', { tag: '@layout' }, () => {
  test.use({ viewport: { width: 320, height: 720 } })

  test('320px 에서 탭 다섯이 한 줄에 있고, 탭 줄 안에서만 가로로 스크롤된다', async ({ authenticatedPage: page }) => {
    await page.route(`**/api/v1/projects/${KEY}`, (r) => r.fulfill({ json: createProject({ key: KEY, name: '아주 긴 프로젝트 이름으로 머리줄을 채운다' }) }))
    await page.goto(`/projects/${KEY}/cycles`)
    // 탭 줄은 nav「프로젝트 탭」 안 페이지 이동 링크 — 지금 탭은 aria-current="page".
    const nav = page.getByRole('navigation', { name: '프로젝트 탭' })
    await expect(nav.getByRole('link', { name: '사이클' })).toHaveAttribute('aria-current', 'page')

    // 줄바꿈 없음 — 모든 탭의 위쪽이 같다.
    const tops = await nav.getByRole('link').evaluateAll((tabs) => tabs.map((t) => Math.round(t.getBoundingClientRect().top)))
    expect(tops).toHaveLength(5)
    expect(new Set(tops).size).toBe(1)

    // 문서는 가로로 넘치지 않고, 탭 줄(nav)만 스크롤 컨테이너다 — 스크롤바는 숨긴다.
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
    const style = await nav.evaluate((el) => ({ overflowX: getComputedStyle(el).overflowX, scrollbar: getComputedStyle(el).scrollbarWidth }))
    expect(style).toEqual({ overflowX: 'auto', scrollbar: 'none' })

    // 마지막 탭(버전)까지 스크롤해 누를 수 있다.
    await nav.getByRole('link', { name: '버전' }).click()
    await expect(page).toHaveURL(new RegExp(`/projects/${KEY}/versions$`))
  })
})

/** 활성 탭(aria-current="page")의 좌우가 탭 줄(nav) 안에 다 들어올 때까지 기다린다. */
async function expectActiveTabInView(nav: Locator, name: string) {
  const link = nav.getByRole('link', { name, exact: true })
  await expect(link).toHaveAttribute('aria-current', 'page')
  await expect
    .poll(() =>
      link.evaluate((el) => {
        const r = el.getBoundingClientRect()
        const c = el.closest('nav')!.getBoundingClientRect()
        return r.left >= c.left && r.right <= c.right
      }),
    )
    .toBe(true)
}

/** 다시 그리기·폭 변화 알림(ResizeObserver)이 끝난 뒤의 자리를 재려고 두 프레임을 기다린다. */
async function waitTwoFrames(page: Page) {
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
}

test.describe('프로젝트 탭 줄 — 활성 탭 보이기(WP-3532)', { tag: '@layout' }, () => {
  test.use({ viewport: { width: 390, height: 844 } })

  /** 탭 일곱이 모두 보이는 프로젝트 — OWNER 라 워크플로우 탭이, 노트 공간이 있어 노트 탭이 낀다. */
  async function mockSevenTabProject(page: Page, noteSpaceGate: Promise<void> = Promise.resolve(), { id, key } = { id: 7, key: KEY }) {
    await page.route(`**/api/v1/projects/${key}`, (r) => r.fulfill({ json: createProject({ id, key, viewerRole: 'OWNER' }) }))
    await page.route(`**/api/v1/wiki/project-spaces/${key}`, async (r) => {
      await noteSpaceGate
      await r.fulfill({ json: { id: id + 2, name: '워크플레이스', projectKey: key } })
    })
  }

  /** 노트 공간 응답을 붙잡아 둔 채(탭 여섯) 버전 탭을 연다 — release 를 부르면 앞쪽에 노트 탭이 끼어 버전 탭이 오른쪽으로 밀린다. */
  async function openVersionsBeforeNotes(page: Page) {
    let release!: () => void
    await mockSevenTabProject(page, new Promise<void>((resolve) => (release = resolve)))
    await page.goto(`/projects/${KEY}/versions`)
    const nav = page.getByRole('navigation', { name: '프로젝트 탭' })
    await expect(nav.getByRole('link')).toHaveCount(6)
    await expectActiveTabInView(nav, '버전')
    return { nav, release }
  }

  test('주소로 버전 탭에 바로 들어와도 활성 탭이 탭 줄 안에 다 보인다', async ({ authenticatedPage: page }) => {
    await mockSevenTabProject(page)
    await page.goto(`/projects/${KEY}/versions`)
    const nav = page.getByRole('navigation', { name: '프로젝트 탭' })
    await expect(nav.getByRole('link')).toHaveCount(7)
    // 넘침이 전제 — 탭이 다 보이는 폭이면 이 테스트는 아무것도 지키지 못한다.
    expect(await nav.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true)

    await expectActiveTabInView(nav, '버전')
    // 탭 줄만 움직이고 문서는 가로로 넘치지도, 굴러가지도 않는다.
    expect(await page.evaluate(() => ({ fits: document.documentElement.scrollWidth <= 390, x: window.scrollX, y: window.scrollY }))).toEqual({ fits: true, x: 0, y: 0 })
  })

  test('노트 탭이 늦게 끼어도 활성 탭이 다 보인다', async ({ authenticatedPage: page }) => {
    const { nav, release } = await openVersionsBeforeNotes(page)
    release()
    await expect(nav.getByRole('link')).toHaveCount(7)
    await expectActiveTabInView(nav, '버전')
  })

  test('사람이 민 자리는 두고, 다른 탭을 누르면 그 탭을 보인다', async ({ authenticatedPage: page }) => {
    await mockSevenTabProject(page)
    await page.goto(`/projects/${KEY}/versions`)
    const nav = page.getByRole('navigation', { name: '프로젝트 탭' })
    await expect(nav.getByRole('link')).toHaveCount(7)
    await expectActiveTabInView(nav, '버전')

    await nav.evaluate((el) => (el.scrollLeft = 30))
    // 쿼리만 바꿔 화면을 다시 그린다 — 활성 탭·탭 구성은 그대로다.
    await page.evaluate(() => {
      window.history.replaceState(window.history.state, '', '?rerender=1')
      window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }))
    })
    await waitTwoFrames(page)
    await expect(page).toHaveURL(/rerender=1$/)
    expect(await nav.evaluate((el) => el.scrollLeft)).toBe(30)

    // 왼쪽이 잘린 「개요」를 누른다 — locator.click 은 누르기 전에 스스로 굴리므로, 앱이 맞추는지 보려면 클릭 이벤트만 보낸다.
    const overview = nav.getByRole('link', { name: '개요' })
    expect(await overview.evaluate((el) => el.getBoundingClientRect().left < el.closest('nav')!.getBoundingClientRect().left)).toBe(true)
    await overview.dispatchEvent('click')
    await expectActiveTabInView(nav, '개요')
  })

  test('탭 줄을 민 채 앞서 연 다른 프로젝트의 같은 탭으로 옮기면 활성 탭을 다시 보인다', async ({ authenticatedPage: page }) => {
    const OTHER = 'OTHER'
    await mockSevenTabProject(page)
    await mockSevenTabProject(page, undefined, { id: 8, key: OTHER })
    const nav = page.getByRole('navigation', { name: '프로젝트 탭' })
    const versions = nav.getByRole('link', { name: '버전', exact: true })
    /** 앱 안에서 주소만 바꿔 옮긴다 — 새로 열면(goto) 캐시와 탭 줄이 모두 새로 만들어진다. */
    const moveTo = async (key: string) => {
      await page.evaluate((to) => {
        window.history.pushState(window.history.state, '', to)
        window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }))
      }, `/projects/${key}/versions`)
      await expect(versions).toHaveAttribute('href', `/projects/${key}/versions`)
      await expect(nav.getByRole('link')).toHaveCount(7)
      await expectActiveTabInView(nav, '버전')
    }
    // 옮겨 갈 프로젝트를 먼저 연다 — 처음 여는 프로젝트는 「로딩 중…」을 거치며 탭 줄이 새로 그려져, 민 자리가 남는 경우가 아니다.
    await page.goto(`/projects/${OTHER}/versions`)
    await expect(nav.getByRole('link')).toHaveCount(7)
    await moveTo(KEY)

    await nav.evaluate((el) => (el.scrollLeft = 0))
    await waitTwoFrames(page)
    expect(await nav.evaluate((el) => el.scrollLeft)).toBe(0)
    const before = await nav.elementHandle()
    await moveTo(OTHER)
    // 같은 탭 줄이 남아 있어야 한다 — 새로 그려졌으면 처음 맞추기만으로 통과해 이 테스트가 아무것도 지키지 못한다.
    expect(await nav.evaluate((el, prev) => el === prev, before)).toBe(true)
  })

  test('사람이 민 뒤에 노트 탭이 끼면 민 자리를 둔다', async ({ authenticatedPage: page }) => {
    const { nav, release } = await openVersionsBeforeNotes(page)
    await nav.evaluate((el) => (el.scrollLeft = 5))

    release()
    await expect(nav.getByRole('link')).toHaveCount(7)
    await waitTwoFrames(page)
    expect(await nav.evaluate((el) => el.scrollLeft)).toBe(5)
  })

  test('넓은 화면에서 좁은 화면으로 돌려도 활성 탭이 다 보인다', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 844, height: 390 })
    await mockSevenTabProject(page)
    await page.goto(`/projects/${KEY}/versions`)
    const nav = page.getByRole('navigation', { name: '프로젝트 탭' })
    await expect(nav.getByRole('link')).toHaveCount(7)
    // 가로 화면에서는 탭이 다 보여 줄이 움직이지 않는다.
    expect(await nav.evaluate((el) => ({ left: el.scrollLeft, fits: el.scrollWidth <= el.clientWidth }))).toEqual({ left: 0, fits: true })

    await page.setViewportSize({ width: 390, height: 844 })
    await expect.poll(() => nav.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true)
    await expectActiveTabInView(nav, '버전')
  })
})
