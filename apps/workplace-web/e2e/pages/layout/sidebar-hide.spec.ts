// 앱 왼쪽 메뉴 숨기기·잠깐 열기(WP-3398) — 실제 폭·겹침·눌림(@layout)과 실제 입력(@input)만 본다.
// 상태·저장·초점·닫힘 규칙은 components/layout/sidebar/sidebarHide.test.tsx, 새 항목 점과 노트 공간 고르기는 sidebarApps.test.tsx 가 지킨다.
import type { Page } from '@playwright/test'

import { createIssue, createIssueSearchResponse } from '../../factories/issue.factory'
import { mailAccount, mailServerFolder, detail, summary } from '../../factories/mail.factory'
import { createProject } from '../../factories/project.factory'
import { wikiPageSummary, wikiSpace } from '../../factories/wiki.factory'
import { mockApi } from '../../fixtures/api-mock'
import { expect, expectOnTop, stubChat, test } from '../../fixtures/mobile.fixture'
import { trackRequests } from '../../fixtures/requests'
import { dropDnd, expectStays, startKeyboardDrag } from '../../fixtures/wait'
import { stubApproval } from '../approval/approval-mocks'
import { stubBoard } from '../board/board-mocks'

const frameOf = (page: Page) => page.getByTestId('sidebar-frame')
const asideOf = (page: Page) => frameOf(page).locator('> aside')
const openerOf = (page: Page) => page.getByTestId('sidebar-open')
/** 틀의 실제 폭 — 폭 0 이면 boundingBox 가 아니라 이것으로 잰다. */
const frameWidth = (page: Page) => frameOf(page).evaluate((el) => el.getBoundingClientRect().width)
/** 본문의 첫 헤더 — 헤더가 없는 화면은 레이아웃이 그린 안전망 줄. */
const headerOf = (page: Page) => page.locator('[data-testid="page-header"], [data-testid="sidebar-open-fallback"]').first()

/** 메뉴를 숨긴 채 시작한다. */
const startHidden = (page: Page, key: string) => page.addInitScript((k) => localStorage.setItem(`sidebar-collapsed:${k}`, '1'), key)

async function stubMail(page: Page) {
  await mockApi(page, 'GET', '/api/v1/mail/accounts', [mailAccount()])
  await mockApi(page, 'GET', '/api/v1/mail/accounts/1/messages', [summary()])
  await mockApi(page, 'GET', '/api/v1/mail/messages/10', detail())
}

async function stubWiki(page: Page) {
  await mockApi(page, 'GET', '/api/v1/wiki/spaces', [wikiSpace({ id: 1, name: '내 노트', role: 'OWNER' })])
  await mockApi(page, 'GET', '/api/v1/wiki/spaces/1/pages', [
    wikiPageSummary({ id: 10, title: 'A', position: 0 }),
    wikiPageSummary({ id: 11, title: 'B', position: 1 }),
    wikiPageSummary({ id: 12, title: 'C', position: 2 }),
  ])
}

/** fallback: 본문에 헤더가 없어 안전망 줄의 버튼으로 여는 화면. */
const APPS: { name: string; path: string; stub?: (page: Page) => Promise<unknown>; fallback?: boolean }[] = [
  { name: '작업', path: '/projects' },
  { name: '메일', path: '/mail/1', stub: stubMail },
  { name: '대화', path: '/chat', stub: stubChat, fallback: true },
  { name: '결재', path: '/approval/pending', stub: stubApproval },
  { name: '게시판', path: '/board/1', stub: stubBoard },
  { name: '연락처', path: '/contacts' },
  { name: '설정', path: '/settings/profile' },
  { name: '노트', path: '/wiki/recent', stub: stubWiki },
  { name: '드라이브', path: '/drive/recent' },
  { name: '캘린더', path: '/calendar' },
]

test.describe('데스크톱', () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  for (const app of APPS) {
    test(`${app.name} — 숨기면 메뉴 폭이 0 이고, 여는 버튼으로 본문을 밀지 않고 겹쳐 연다`, { tag: ['@layout', '@input'] }, async ({ authenticatedPage: page }) => {
      await app.stub?.(page)
      await page.goto(app.path)
      await page.getByRole('button', { name: `${app.name} 메뉴 접기` }).click()
      await expect(asideOf(page)).toBeHidden()
      expect(await frameWidth(page)).toBe(0)

      const opener = openerOf(page)
      await expect(opener).toHaveCount(1)
      await expect(page.getByTestId('sidebar-open-fallback')).toHaveCount(app.fallback ? 1 : 0)
      const box = (await opener.boundingBox())!
      expect(box.width).toBeGreaterThanOrEqual(32)
      expect(box.height).toBeGreaterThanOrEqual(32)
      await expectOnTop(page, opener, '[data-sidebar-open]')

      const before = (await headerOf(page).boundingBox())!
      await opener.click()
      await expect(asideOf(page)).toBeVisible()
      expect(await frameWidth(page)).toBe(0)
      const after = (await headerOf(page).boundingBox())!
      expect([after.x, after.width]).toEqual([before.x, before.width])
      // 겹친 메뉴는 본문 헤더 위에 있다 — 고정 버튼이 실제로 눌리는 자리다.
      await expectOnTop(page, page.getByRole('button', { name: `${app.name} 메뉴 고정` }), '[data-sidebar-toggle]')

      await page.keyboard.press('Escape')
      await expect(asideOf(page)).toBeHidden()
      await expect(opener).toBeFocused()
    })
  }

  test('키보드로 잠깐 열면 초점을 받은 메뉴에 초점 표시가 보이고, 마우스로 열면 보이지 않는다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await startHidden(page, 'contacts')
    await page.goto('/contacts')
    const ring = () => asideOf(page).evaluate((el) => getComputedStyle(el).outlineStyle)
    await openerOf(page).click()
    await expect(frameOf(page)).toBeFocused()
    expect(await ring()).toBe('none')
    await page.keyboard.press('Escape')
    await expect(openerOf(page)).toBeFocused()

    await page.keyboard.press('Enter')
    await expect(page.getByRole('group', { name: '연락처 메뉴' })).toBeFocused()
    expect(await ring()).toBe('solid')
  })

  // 빈 자리를 누르면 브라우저는 초점을 가장 가까운 초점 가능한 조상(본문 <main tabindex="-1">)에 준다 — jsdom 테스트에는 없는 동작이다.
  test('본문의 빈 자리를 누르면 닫히고 초점은 여는 버튼으로 온다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await startHidden(page, 'contacts')
    await page.goto('/contacts')
    await openerOf(page).click()
    await expect(asideOf(page)).toBeVisible()
    await page.mouse.click(1000, 800)
    await expect(asideOf(page)).toBeHidden()
    await expect(openerOf(page)).toBeFocused()
  })

  // 격리 iframe 안의 누르기는 부모 문서로 오지 않는다 — 실제 브라우저의 창 blur 와 activeElement 로만 알 수 있다.
  test('메일 본문(격리 iframe)을 누르면 닫히고 초점은 본문에 남는다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await stubMail(page)
    await mockApi(page, 'GET', '/api/v1/mail/messages/10', detail({ bodyText: null, bodyHtml: '<p>본문 첫 줄</p>' }))
    await startHidden(page, 'mail')
    await page.goto('/mail/1?messageId=10')
    const body = page.getByTestId('mail-body-html')
    await expect(body).toBeVisible()
    await openerOf(page).click()
    await expect(asideOf(page)).toBeVisible()
    await page.frameLocator('[data-testid="mail-body-html"]').getByText('본문 첫 줄').click()
    await expect(asideOf(page)).toBeHidden()
    await expect(body).toBeFocused()
  })

  // 숨은 ⋯ 버튼은 실제 브라우저에서만 초점을 받지 못한다(jsdom 은 CSS 로 숨긴 것을 모른다).
  test('캘린더 ⋯ 메뉴에서 연 대화상자를 닫으면 초점이 여는 버튼으로 온다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/calendar/tags', [{ id: 2, name: '운영', color: 'amber', eventCount: 5, hasFeed: false, fromOutlook: false }])
    await startHidden(page, 'calendar')
    await page.goto('/calendar')
    await openerOf(page).click()
    await page.getByTestId('calendar-tag-item-2').hover()
    await page.getByTestId('calendar-tag-menu-2').click()
    await page.getByTestId('calendar-tag-edit-2').click()
    const dialog = page.getByRole('dialog')
    await expect(dialog).toBeVisible()
    await expect(asideOf(page)).toBeHidden()
    await dialog.getByRole('heading').click()
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(openerOf(page)).toBeFocused()
  })

  // AI 입력칸의 초점은 패널이 뜬 뒤 옮겨진다 — 실제 단축키·초점 순서로 본다.
  test('잠깐 연 채 Ctrl/Cmd+K 로 AI 를 열면 메뉴가 닫히고, Esc 는 AI 를 닫는다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await startHidden(page, 'contacts')
    await page.goto('/contacts')
    await openerOf(page).click()
    await expect(asideOf(page)).toBeVisible()
    await page.keyboard.press('ControlOrMeta+k')
    await expect(page.getByTestId('chat-input')).toBeFocused()
    await expect(asideOf(page)).toBeHidden()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('ai-side-panel')).toBeHidden()
  })

  test('Tab 으로 메뉴 끝을 지나면 메뉴가 닫혀 초점이 가려지지 않는다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await startHidden(page, 'contacts')
    await page.goto('/contacts')
    await openerOf(page).click()
    await asideOf(page).locator('a, button').last().focus()
    await expect(asideOf(page)).toBeVisible()
    await page.keyboard.press('Tab')
    await expect(asideOf(page)).toBeHidden()
    await expect(page.locator(':focus')).toBeVisible()
  })

  test('메일 크게 보기에는 여는 버튼이 없고, 끝내면 돌아온다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await stubMail(page)
    await startHidden(page, 'mail')
    await page.goto('/mail/1?messageId=10')
    await expect(openerOf(page)).toBeVisible()
    await page.getByTestId('mail-full-view-toggle').click()
    await expect(openerOf(page)).toHaveCount(0)
    await page.getByTestId('mail-full-view-toggle').click()
    await expect(openerOf(page)).toBeVisible()
  })

  // 잠깐 연 노트 트리에서 끄는 중의 Esc 는 끌기만 취소한다 — 메뉴가 Esc 를 가로채면 끌기가 남아 놓는 순간 페이지가 옮겨진다.
  test.describe('잠깐 연 노트 트리에서 끄는 중 Esc', { tag: '@input' }, () => {
    /** 노트 메뉴를 잠깐 열고, 페이지 옮기기 요청 기록을 돌려준다. */
    async function peekTree(page: Page) {
      await stubWiki(page)
      const moves = trackRequests(page, 'PATCH', '/api/v1/wiki/pages/12/move')
      await page.route((u) => u.pathname === '/api/v1/wiki/pages/12/move', (r) => r.fulfill({ status: 204, body: '' }))
      await startHidden(page, 'wiki')
      await page.goto('/wiki/spaces/1')
      await openerOf(page).click()
      await expect(page.getByTestId('wiki-tree-row-12')).toBeVisible()
      return moves
    }
    const live = (page: Page) => page.locator('[id^="DndLiveRegion"]')

    test('마우스로 끌던 페이지는 놓아도 옮겨지지 않고 메뉴는 열린 채다', async ({ authenticatedPage: page }) => {
      const moves = await peekTree(page)
      const from = (await page.getByTestId('wiki-tree-open-12').boundingBox())!
      const to = (await page.getByTestId('wiki-tree-open-10').boundingBox())!
      await page.mouse.move(from.x + 24, from.y + 12)
      await page.mouse.down()
      await page.mouse.move(from.x + 24, to.y + 2, { steps: 12 })
      await expect(live(page)).toContainText('「A」 자리 위에 있습니다')
      await page.keyboard.press('Escape')
      await expect(live(page)).toHaveText('「C」 페이지 이동을 취소했습니다.')
      await dropDnd(page)
      await expectStays(page, () => moves.requests().length, 0)
      await expect(asideOf(page)).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(asideOf(page)).toBeHidden()
    })

    test('키보드로 끌던 페이지는 옮겨지지 않고 메뉴는 열린 채다', async ({ authenticatedPage: page }) => {
      const moves = await peekTree(page)
      await startKeyboardDrag(page.getByTestId('wiki-tree-row-12'), () => expect(live(page)).toHaveText('「C」 페이지를 집었습니다.'))
      await page.keyboard.press('ArrowUp')
      await expect(live(page)).toContainText('「B」 자리 위에 있습니다')
      await page.keyboard.press('Escape')
      await expect(live(page)).toHaveText('「C」 페이지 이동을 취소했습니다.')
      await expectStays(page, () => moves.requests().length, 0)
      await expect(asideOf(page)).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(asideOf(page)).toBeHidden()
    })
  })
})

test('메뉴 스크롤 위치는 숨겼다 열어도 남는다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await page.setViewportSize({ width: 1440, height: 500 })
  await stubMail(page)
  await mockApi(page, 'GET', '/api/v1/mail/accounts/1/folders', Array.from({ length: 30 }, (_, i) => mailServerFolder({ id: 100 + i, displayName: `메일함 ${i}` })))
  await page.goto('/mail/1')
  await expect(page.getByText('메일함 29')).toBeAttached()
  const scroller = asideOf(page).locator('> div.overflow-y-auto')
  await scroller.evaluate((el) => {
    el.scrollTop = 300
  })
  await page.getByRole('button', { name: '메일 메뉴 접기' }).click()
  await expect(asideOf(page)).toBeHidden()
  await openerOf(page).click()
  await expect(asideOf(page)).toBeVisible()
  expect(await scroller.evaluate((el) => el.scrollTop)).toBe(300)
})

// 예전엔 1280px 미만에서 작업 메뉴가 저절로 접혔다. 이제 펼친 채이므로 좁은 창에서도 목록을 쓸 수 있다는 최소 기준을 지킨다.
test('1024px 창에서 작업 메뉴를 고정해도 이슈 제목 칸이 남고 접기 버튼이 눌린다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await page.setViewportSize({ width: 1024, height: 800 })
  await mockApi(page, 'GET', '/api/v1/projects/WP', createProject())
  await mockApi(page, 'GET', '/api/v1/projects/WP/fields', [])
  await mockApi(page, 'GET', '/api/v1/projects/WP/issues', createIssueSearchResponse([createIssue({ id: 1, number: 1, title: '결제 모듈 개편' })], null))
  await page.goto('/projects/WP?group=none')
  const cell = page.getByTestId('issue-row-1-title-cell')
  await expect(cell).toBeVisible()
  await expect(frameOf(page)).toHaveAttribute('data-mode', 'pinned')
  await expect(page.getByTestId('epic-panel-toggle')).toHaveAttribute('aria-pressed', 'false')
  await expect(page.getByTestId('epic-panel-frame')).toHaveCount(0)
  const pinned = (await cell.boundingBox())!.width
  // 지금 252px. 200px 이면 14px 글자로 제목 앞 열 자 남짓을 읽을 수 있다.
  expect(pinned).toBeGreaterThanOrEqual(200)
  await expect(cell.getByRole('link', { name: '결제 모듈 개편' })).toBeVisible()
  await page.getByRole('button', { name: '작업 메뉴 접기' }).click()
  await expect.poll(async () => (await cell.boundingBox())!.width).toBeGreaterThan(pinned)
})

test.describe('터치 태블릿', { tag: '@input' }, () => {
  test.use({ viewport: { width: 1180, height: 820 }, hasTouch: true, isMobile: true })

  test('메일 메뉴를 탭으로 열고 바깥을 탭해 닫는다', async ({ authenticatedPage: page }) => {
    await stubMail(page)
    await startHidden(page, 'mail')
    await page.goto('/mail/1')
    await openerOf(page).tap()
    await expect(asideOf(page)).toBeVisible()
    // 메뉴 오른쪽 바깥의 빈 자리(본문 아래쪽).
    await page.touchscreen.tap(1100, 780)
    await expect(asideOf(page)).toBeHidden()
    await expect(page).toHaveURL(/\/mail\/1$/)
  })
})
