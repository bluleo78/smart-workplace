// 본문 글자 크기 E2E(WP-2269) — 개인 설정 「화면」 본문 글자 크기가 본문 영역(이슈 본문·코멘트·메일 텍스트 본문·노트 본문)의
// 실제 계산된 글자 크기만 바꾸고, 메뉴(설정 사이드바 링크)·레일 버튼은 그대로인지 본다. jsdom 은 CSS 변수·cascade 를 계산하지 못해 @layout.
// 클래스가 붙는지(body-text)·대화 입력창이 그대로인지는 vitest(MessageRow·IssueCommentList·InlineEditableBody·RichInputBodyMode)가 본다.
import type { Locator, Page } from '@playwright/test'

import { createChatThread } from '../../factories/chat.factory'
import { createComment, createIssue, createIssueDetail } from '../../factories/issue.factory'
import { detail, mailAccount, summary } from '../../factories/mail.factory'
import { createProject } from '../../factories/project.factory'
import { mockApi } from '../../fixtures/api-mock'
import { expect, test } from '../../fixtures/auth.fixture'
import { mockWikiPageEditor, openWikiEditor } from '../../fixtures/wiki-mock'

const KEY = 'WP'
const ISSUE = createIssue({ id: 1, number: 7, projectKey: KEY, title: '글자 크기 확인' })
const SPACE_ID = 1
const PAGE_ID = 2269

/** 이슈 상세(본문 + 코멘트 하나)에 필요한 조회를 고정한다. */
async function mockIssue(page: Page) {
  const base = `/api/v1/projects/${KEY}/issues/${ISSUE.number}`
  const comments = [createComment({ id: 1, issueId: ISSUE.id, authorId: 2, body: '코멘트 본문' })]
  await page.route(`**/api/v1/projects/${KEY}`, (r) => r.fulfill({ json: createProject({ key: KEY }) }))
  await page.route((u) => u.pathname === base, (r) => r.fulfill({ json: createIssueDetail({ summary: ISSUE, body: '이슈 본문 글', comments }) }))
  await page.route((u) => ['watchers', 'labels', 'attachments', 'drive-links'].some((s) => u.pathname === `${base}/${s}`), (r) => r.fulfill({ json: [] }))
  await page.route((u) => u.pathname === `${base}/chat/thread`, (r) => r.fulfill({ json: createChatThread({ threadId: 999, recentMessages: [] }) }))
  await page.route((u) => u.pathname === `/api/v1/issues/${ISSUE.id}/comments`, (r) => r.fulfill({ json: comments }))
  for (const path of [`/api/v1/projects/${KEY}/members`, `/api/v1/projects/${KEY}/labels`, '/api/v1/drive/spaces']) {
    await page.route((u) => u.pathname === path, (r) => r.fulfill({ json: [] }))
  }
}

/** 메일 텍스트 본문(HTML 없음) 한 통. */
async function mockMail(page: Page) {
  await mockApi(page, 'GET', '/api/v1/mail/accounts', [mailAccount()])
  await page.route((u) => u.pathname === '/api/v1/mail/accounts/1/messages', (r) => r.fulfill({ json: [summary()] }))
  await mockApi(page, 'GET', '/api/v1/mail/messages/10', detail({ bodyText: '메일 텍스트 본문', bodyHtml: null }))
}

/** 저장된 값을 기억하는 화면 설정 API — PUT 이 바꾼 값을 다음 GET(다음 화면 진입)이 돌려준다. */
async function mockDisplayPreferences(page: Page) {
  let bodyFontSize = 'MEDIUM'
  await page.route((u) => u.pathname === '/api/v1/users/me/display-preferences', async (r) => {
    if (r.request().method() === 'PUT') bodyFontSize = (r.request().postDataJSON() as { bodyFontSize: string }).bodyFontSize
    return r.fulfill({ json: { bodyFontSize } })
  })
}

/** 요소의 계산된 글자 크기(px 수). */
const fontPx = async (locator: Locator) => locator.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))

const issueBody = (page: Page) => page.getByRole('button', { name: '본문 편집' }).getByTestId('markdown-content').locator('p').first()
const commentBody = (page: Page) => page.getByRole('region', { name: '코멘트' }).getByTestId('markdown-content').locator('p').first()
const noteBody = (page: Page) => page.locator('.ProseMirror p').first()
const sidebarLink = (page: Page) => page.getByRole('navigation', { name: '개인 설정' }).getByRole('link', { name: '화면' })
const railLink = (page: Page) => page.locator('[data-testid^="rail-link-"]').first()

test('크게를 고르면 본문 영역만 커지고(이슈·코멘트·메일 16px, 노트 ≈18.3px) 메뉴·레일은 그대로다', { tag: '@layout' }, async ({
  authenticatedPage: page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockDisplayPreferences(page)
  await mockIssue(page)
  await mockMail(page)
  await mockWikiPageEditor(page, { spaceId: SPACE_ID, pageId: PAGE_ID, title: '글자 크기', body: '노트 본문 글' })

  // 처음 사용자(보통) — 이슈 본문 14px·노트 16px(지금 모습 그대로).
  await page.goto(`/projects/${KEY}/issues/${ISSUE.number}`)
  await expect(issueBody(page)).toHaveText('이슈 본문 글')
  expect(await fontPx(issueBody(page))).toBe(14)
  await openWikiEditor(page, { spaceId: SPACE_ID, pageId: PAGE_ID })
  expect(await fontPx(noteBody(page))).toBe(16)

  // 설정 「화면」에서 크게 — 미리 보기는 바로 16px, 사이드바 링크·레일 버튼 글자는 고르기 전과 같다.
  await page.goto('/settings/display')
  await expect(sidebarLink(page)).toBeVisible()
  const before = { sidebar: await fontPx(sidebarLink(page)), rail: await fontPx(railLink(page)) }
  await page.getByTestId('body-font-size-large').click()
  await expect.poll(() => fontPx(page.getByTestId('body-font-preview'))).toBe(16)
  expect({ sidebar: await fontPx(sidebarLink(page)), rail: await fontPx(railLink(page)) }).toEqual(before)

  // 이슈 본문·코멘트 16px.
  await page.goto(`/projects/${KEY}/issues/${ISSUE.number}`)
  await expect(commentBody(page)).toHaveText('코멘트 본문')
  await expect.poll(() => fontPx(issueBody(page))).toBe(16)
  expect(await fontPx(commentBody(page))).toBe(16)

  // 메일 텍스트 본문 16px.
  await page.goto('/mail/1')
  await page.getByTestId('mail-row-10').click()
  await expect(page.getByTestId('mail-body-text')).toHaveText('메일 텍스트 본문')
  await expect.poll(() => fontPx(page.getByTestId('mail-body-text'))).toBe(16)

  // 노트 본문 — 기준 16px × 16/14 ≈ 18.29px(제목·코드도 같은 비율 — wiki-editor.css).
  await openWikiEditor(page, { spaceId: SPACE_ID, pageId: PAGE_ID, reload: false })
  await expect.poll(() => fontPx(noteBody(page))).toBeCloseTo((16 * 16) / 14, 1)
})
