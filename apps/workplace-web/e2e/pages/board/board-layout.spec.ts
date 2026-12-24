// 게시판 화면의 기하와 모바일 틀(WP-3158) — 1440·390 가로 넘침, 저장 실패 안내의 위치, ☰ 바텀시트, 상세 화면의 ‹, ⋯ 에서 연 확인 창의 포커스 복귀.
import type { Page } from '@playwright/test'

import { createBoardPostRow, createPersonRef, createPostPage } from '../../../src/test/kits/board/factories'
import { mockApi } from '../../fixtures/api-mock'
import { expect, test } from '../../fixtures/auth.fixture'
import { expectBodyNoHorizontalOverflow, expectNoHorizontalOverflow } from '../../fixtures/mobile.fixture'
import { LONG_TITLE, stubBoard } from './board-mocks'

/** 목록·상세·쓰기·만들기 — 주소와 다 그려졌다는 표시. */
const SCREENS = [
  { name: 'list', path: '/board/1', ready: (page: Page) => page.getByRole('link', { name: LONG_TITLE }) },
  { name: 'detail', path: '/board/posts/101', ready: (page: Page) => page.getByRole('heading', { name: LONG_TITLE }) },
  { name: 'editor', path: '/board/1/write', ready: (page: Page) => page.getByTestId('board-post-body') },
  { name: 'create', path: '/board/new', ready: (page: Page) => page.getByLabel('이름', { exact: true }) },
]

for (const width of [1440, 390]) {
  test.describe(`${width} 폭`, () => {
    test.use({ viewport: { width, height: width === 390 ? 844 : 900 }, ...(width === 390 ? { hasTouch: true, isMobile: true } : {}) })

    test('목록·상세·쓰기·만들기 화면이 가로로 넘치지 않는다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
      await stubBoard(page, { canEdit: true })
      for (const screen of SCREENS) {
        await page.goto(screen.path)
        await expect(screen.ready(page)).toBeVisible()
        await expectNoHorizontalOverflow(page)
        await expectBodyNoHorizontalOverflow(page)
        await page.screenshot({ path: `test-results/tc/board/${screen.name}-${width}.png` })
      }
    })
  })
}

/** 끊을 자리(공백·/·-)가 없는 긴 주소 — 줄바꿈 규칙이 없으면 한 줄로 삐져나간다. */
const LONG_URL = `https://example.com/${'a'.repeat(600)}`

for (const [width, columns] of [[1440, 3], [390, 1]]) {
  test.describe(`${width} 폭 카드 게시판`, () => {
    test.use({ viewport: { width, height: width === 390 ? 844 : 900 }, ...(width === 390 ? { hasTouch: true, isMobile: true } : {}) })

    test(`카드는 ${columns}열이고, 요약의 긴 주소는 카드 안에서 줄바꿈된다`, { tag: '@layout' }, async ({ authenticatedPage: page }) => {
      await stubBoard(page, { listLayout: 'CARD', summary: LONG_URL })
      await page.goto('/board/1')
      const summary = page.getByText(LONG_URL)
      await expect(summary).toBeVisible()

      const cards = page.getByRole('list', { name: '게시글 목록' }).getByRole('listitem')
      await expect(cards).toHaveCount(3)
      const lefts = await cards.evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().left)))
      expect(new Set(lefts).size).toBe(columns)

      // 카드가 넘침을 가려 버리므로 문서가 아니라 요약 칸 자체를 잰다.
      const size = await summary.evaluate((el) => ({ sw: el.scrollWidth, cw: el.clientWidth, sh: el.scrollHeight, ch: el.clientHeight }))
      expect(size.sw).toBeLessThanOrEqual(size.cw)
      // 두 줄을 넘겨 접혀야 말줄임이 붙는다.
      expect(size.sh).toBeGreaterThan(size.ch)
      await expectNoHorizontalOverflow(page)
      await page.screenshot({ path: `test-results/tc/board/card-long-url-${width}.png` })
    })
  })
}

/** 공백 없는 긴 첨부 이름(200자)과 160자 발췌 — 서버가 주는 발췌는 맞은 곳 앞 8자부터다(WP-3451). */
const LONG_FILE_NAME = `${'취업규칙'.repeat(49)}.pdf`
const LONG_EXCERPT = `…제32조 (연차 휴가) ${'회사는 1년간 80퍼센트 이상 출근한 직원에게 유급휴일을 준다. '.repeat(5)}`.slice(0, 160) + '…'
const ATTACHMENT_POSTS = createPostPage([
  createBoardPostRow({ matchedAttachment: { fileName: LONG_FILE_NAME, excerpt: LONG_EXCERPT } }),
  createBoardPostRow({ id: 102, postNo: 127, matchedAttachment: { fileName: `휴가${LONG_FILE_NAME}`, excerpt: null } }),
])

for (const [width, layout] of [[1440, 'TABLE'], [1440, 'CARD'], [390, 'TABLE']] as const) {
  test.describe(`${width} 폭 ${layout} 맞은 첨부`, () => {
    test.use({ viewport: { width, height: width === 390 ? 844 : 900 }, ...(width === 390 ? { hasTouch: true, isMobile: true } : {}) })

    test('긴 첨부 이름·발췌가 넘치지 않고 맞은 글자가 보인다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
      await stubBoard(page, { listLayout: layout })
      await mockApi(page, 'GET', '/api/v1/boards/1/posts', ATTACHMENT_POSTS)
      await page.goto('/board/1?q=휴가')
      const list = page.getByRole(layout === 'CARD' || width === 390 ? 'list' : 'table', { name: '게시글 목록' })
      const lines = list.getByTestId('board-matched-attachment')
      await expect(lines).toHaveCount(2)

      for (const line of await lines.all()) {
        const fit = await line.evaluate((el) => {
          // 줄을 담은 칸 — 표는 셀, 카드·모바일은 링크.
          const box = el.closest('td, a')!.getBoundingClientRect()
          const own = el.getBoundingClientRect()
          const mark = el.querySelector('mark')!
          const clip = mark.closest('.truncate')!.getBoundingClientRect()
          return { inside: own.left >= box.left && own.right <= box.right + 0.5, width: el.scrollWidth - el.clientWidth, mark: mark.getBoundingClientRect().right - clip.right }
        })
        expect(fit.inside).toBe(true)
        expect(fit.width).toBeLessThanOrEqual(0)
        // 내용이 맞은 줄은 맞은 글자가 발췌 칸 안에 있어야 한다. 이름만 맞은 긴 이름은 넘치지만 않으면 된다(이름 앞머리가 맞아 함께 보인다).
        expect(fit.mark).toBeLessThanOrEqual(0.5)
      }

      const overflow = await list.evaluate((el) => el.scrollWidth - el.clientWidth)
      expect(overflow).toBeLessThanOrEqual(0)
      await expectNoHorizontalOverflow(page)
      await expectBodyNoHorizontalOverflow(page)
      await page.screenshot({ path: `test-results/tc/board/matched-attachment-${layout.toLowerCase()}-${width}.png` })
    })
  })
}

/** 저장이 늦게 거절되는 쓰기 화면. 돌려주는 함수를 부르면 500 으로 답한다. */
async function stubRejectedSave(page: Page) {
  let release = () => {}
  const gate = new Promise<void>((resolve) => (release = resolve))
  await stubBoard(page)
  await page.route(
    (url) => url.pathname === '/api/v1/boards/1/posts',
    async (route) => {
      if (route.request().method() !== 'POST') return route.fallback()
      await gate
      await route.fulfill({ status: 500, json: { message: '글을 저장하지 못했습니다' } })
    },
  )
  return () => release()
}

for (const width of [1440, 390]) {
  test.describe(`${width} 폭 저장 실패`, () => {
    test.use({ viewport: { width, height: width === 390 ? 844 : 700 }, ...(width === 390 ? { hasTouch: true, isMobile: true } : {}) })

    test('긴 글 끝에서 저장해도 실패 안내가 보이고, 저장 중에는 입력이 막힌다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
      const reject = await stubRejectedSave(page)
      await page.goto('/board/1/write')
      await page.getByLabel('제목').fill('긴 공지')
      const body = page.getByTestId('board-post-body')
      await body.fill(Array.from({ length: 80 }, (_, i) => `${i + 1}번째 줄`).join('\n'))
      const scroller = page.getByTestId('page-body')
      await scroller.evaluate((el) => el.scrollTo(0, el.scrollHeight))
      expect(await scroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(0)

      await body.focus()
      await body.press('ControlOrMeta+Enter')
      await expect(page.getByTestId('board-post-form')).toHaveAttribute('inert', '')
      // inert 는 초점을 뺀다 — 그동안 친 글자는 들어가지 않는다.
      await expect(body).not.toBeFocused()
      await page.keyboard.type('저장중입력')
      reject()

      const alert = page.getByRole('alert').filter({ hasText: '글을 저장하지 못했습니다' })
      await expect(alert).toBeInViewport({ ratio: 1 })
      await expect(body).toBeFocused()
      await expect(body).not.toContainText('저장중입력')
      await page.screenshot({ path: `test-results/tc/board/save-failed-${width}.png` })
    })
  })
}

test.describe('모바일', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test('☰ 는 게시판 목록을 바텀시트로 띄우고, 글 화면에는 탭바 대신 ‹ 가 있다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await stubBoard(page)
    await page.goto('/board/1')
    await expect(page.getByTestId('mobile-tabbar')).toBeVisible()
    await page.getByTestId('mobile-sidebar-trigger').click()
    const sheet = page.getByTestId('mobile-sidebar-sheet')
    await expect(sheet.getByRole('link', { name: '공지사항' })).toBeVisible()
    // 시트는 화면 아래에 붙는다.
    await expect.poll(async () => {
      const box = await sheet.boundingBox()
      return box ? Math.round(box.y + box.height) : 0
    }).toBe(844)
    await page.keyboard.press('Escape')

    await page.getByRole('link', { name: LONG_TITLE }).click()
    await expect(page.getByTestId('mobile-back')).toBeVisible()
    await expect(page.getByTestId('mobile-tabbar')).toBeHidden()
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1)
    await page.getByTestId('mobile-back').click()
    await expect(page).toHaveURL(/\/board\/1$/)
  })

  test('긴 게시판 이름의 목록 머리말은 ⋯·☰ 만 더해 넘치지 않는다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await stubBoard(page, { boardName: '경영지원팀 복리후생 및 근태 안내 게시판' })
    await page.goto('/board/1')
    await expect(page.getByRole('link', { name: LONG_TITLE })).toBeVisible()
    await expect(page.getByTestId('mobile-header-more')).toBeVisible()
    await expectNoHorizontalOverflow(page)
    await page.screenshot({ path: 'test-results/tc/board/list-long-390.png' })
    await page.getByTestId('mobile-header-more').click()
    await expect(page.getByRole('menuitem', { name: '새 글 알림 끄기' })).toBeVisible()
    await expect(page.getByRole('menuitem', { name: '게시판 설정' })).toBeVisible()
  })

  test('⋯ 에서 연 삭제 확인 창을 닫으면 초점이 ⋯ 로 돌아온다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await stubBoard(page, { canEdit: true })
    await page.goto('/board/posts/101')
    const more = page.getByTestId('mobile-header-more')
    await more.click()
    await page.getByRole('menuitem', { name: '삭제' }).click()
    const confirm = page.getByRole('alertdialog')
    await confirm.getByRole('button', { name: '취소' }).click()
    await expect(confirm).toBeHidden()
    await expect(more).toBeFocused()
  })
})

/** 긴 AI 작성자 이름·긴 게시판 이름 — 줄임은 이름에만 걸리고 「AI」 표식은 줄 안에 남아야 한다(WP-3169). */
const AGENT_AUTHOR = createPersonRef({ name: '전사 공지와 복리후생 안내를 대신 작성하는 도우미 에이전트', kind: 'AGENT' })
const AGENT_POST = createBoardPostRow({ author: AGENT_AUTHOR, boardName: '경영지원팀 복리후생 및 근태 안내 게시판', mustRead: true })

for (const width of [1440, 390]) {
  test.describe(`${width} 폭 AI 작성자`, () => {
    test.use({ viewport: { width, height: width === 390 ? 844 : 900 }, ...(width === 390 ? { hasTouch: true, isMobile: true } : {}) })

    test('작성자 이름이 길어도 「AI」 표식은 잘리지 않는다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
      await stubBoard(page)
      await mockApi(page, 'GET', '/api/v1/board-posts/recent', createPostPage([AGENT_POST]))
      await page.goto('/board/recent')
      const mark = page.getByRole(width === 390 ? 'list' : 'table', { name: '게시글 목록' }).getByText('AI', { exact: true })
      await expect(mark).toBeVisible()
      // 표식을 담은 줄 안에 통째로 있고, 표식 자체도 눌려 줄지 않는다.
      const fit = await mark.evaluate((el) => {
        const own = el.getBoundingClientRect()
        const row = el.parentElement!.getBoundingClientRect()
        return { inside: own.left >= row.left && own.right <= row.right + 0.5, clipped: el.scrollWidth > el.clientWidth + 1 }
      })
      expect(fit).toEqual({ inside: true, clipped: false })
      // 긴 게시판 이름이 있어도 작성자 이름이 통째로 밀려나지 않는다(말줄임이 될 만큼은 남는다).
      const name = await page.getByText(AGENT_AUTHOR.name, { exact: true }).boundingBox()
      expect(name!.width).toBeGreaterThan(40)
      await expectNoHorizontalOverflow(page)
      await page.screenshot({ path: `test-results/tc/board/agent-author-${width}.png` })
    })
  })
}

// 글쓰기의 「작성자」·「작성일」(WP-3446) — 넓으면 나란히, 모바일이면 위아래.
for (const [width, layout] of [[1280, '두 칸이 나란히 놓인다'], [390, '작성일이 작성자 아래에 놓이고 가로로 넘치지 않는다']] as const) {
  test.describe(`${width} 폭 작성자·작성일`, () => {
    test.use({ viewport: { width, height: width === 390 ? 844 : 900 }, ...(width === 390 ? { hasTouch: true, isMobile: true } : {}) })

    test(`${layout}`, { tag: '@layout' }, async ({ adminPage: page }) => {
      await stubBoard(page)
      await page.goto('/board/1/write')
      const author = page.getByRole('combobox', { name: '작성자' })
      const createdAt = page.getByLabel('작성일')
      await expect(createdAt).toBeVisible()
      const a = (await author.boundingBox())!
      const c = (await createdAt.boundingBox())!
      if (width === 390) {
        expect(c.y).toBeGreaterThanOrEqual(a.y + a.height)
        await expectNoHorizontalOverflow(page)
        await expectBodyNoHorizontalOverflow(page)
      } else {
        expect(Math.round(c.y)).toBe(Math.round(a.y))
        expect(c.x).toBeGreaterThanOrEqual(a.x + a.width)
      }
      await createdAt.scrollIntoViewIfNeeded()
      await page.screenshot({ path: `test-results/tc/board/authorship-${width}.png` })
    })
  })
}
