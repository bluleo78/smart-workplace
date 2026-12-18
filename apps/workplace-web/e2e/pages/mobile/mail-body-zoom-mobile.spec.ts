// 메일 본문 확대 — 휴대폰 배치(WP-2276). 확대 막대가 본문 위에 sticky 로 붙고, HTML 본문 iframe 이 막대와 함께
// 본문 칸(100cqh) 안에 들어가 아래가 잘리지 않는지 본다 — jsdom 이 잴 수 없는 기하라 @layout.
// 막대 열기·비율·메일별 초기화·메뉴 항목 숨김은 src/pages/mail/mailBodyZoomMobile.test.tsx 가 지킨다.
import type { Page } from '@playwright/test'

import { detail, mailAccount, summary } from '../../factories/mail.factory'
import { mockApi } from '../../fixtures/api-mock'
import { expect, stubChat, test } from '../../fixtures/mobile.fixture'

// 스크롤이 생기도록 긴 HTML 본문.
const BODY_HTML = `<div>${Array.from({ length: 30 }, (_, i) => `<p>${i + 1}번째 문단입니다. 본문 확대 막대 배치를 확인합니다.</p>`).join('')}</div>`

/** 메일 화면 API 를 모킹한다. 10 = 긴 HTML 본문. */
async function stubMail(page: Page) {
  await stubChat(page)
  await mockApi(page, 'GET', '/api/v1/mail/accounts', [mailAccount({ aiEnabled: false })])
  await mockApi(page, 'GET', '/api/v1/mail/unread-summary', { workUnread: 0 })
  await mockApi(page, 'GET', '/api/v1/mail/accounts/1/unread-counts', {
    classificationActive: false, inbox: 0, byCategory: { 업무: 0, 개인: 0, 알림: 0, 프로모션: 0, 뉴스레터: 0 }, needsReply: 0,
  })
  await mockApi(page, 'GET', '/api/v1/mail/accounts/1/messages', [summary({ id: 10, seen: true, subject: '확대 막대 메일' })])
  await mockApi(page, 'GET', '/api/v1/mail/messages/10', detail({
    id: 10, seen: true, subject: '확대 막대 메일', bodyText: null, bodyHtml: BODY_HTML, attachments: [],
  }))
  await mockApi(page, 'GET', '/api/v1/mail/messages/10/linked-issue', { issueKey: null })
}

test('확대 막대를 열면 HTML 본문이 막대 아래에서 잘리지 않고, 스크롤해도 막대가 위에 붙어 있다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await stubMail(page)
  await page.goto('/mail/1')
  await page.getByTestId('mail-row-10').click()
  const frame = page.getByTestId('mail-body-html')
  await expect(frame).toBeVisible()
  const scroller = page.getByTestId('mail-detail-scroll')
  const slot = page.getByTestId('mail-body-slot')
  const box = async (l: ReturnType<Page['getByTestId']>) => (await l.boundingBox())!
  const closedHeight = (await box(frame)).height

  await page.getByRole('button', { name: '메일 메뉴' }).click()
  await page.getByTestId('mail-zoom-menu').click()
  const bar = page.getByTestId('mail-zoom-bar')
  await expect(bar).toBeVisible()

  // 막대 + iframe 이 슬롯 안에 들어간다 — iframe 은 막대 아래에서 시작하고 슬롯 아래로 넘치지 않으며, 막대만큼 낮아진다.
  const [b, f, s] = [await box(bar), await box(frame), await box(slot)]
  expect(f.y).toBeGreaterThanOrEqual(b.y + b.height - 1)
  expect(f.y + f.height).toBeLessThanOrEqual(s.y + s.height + 1)
  expect(f.height).toBeLessThan(closedHeight)

  // 본문 칸을 끝까지 내리면 iframe 아래 끝이 스크롤 영역 안에 보인다(잘림 없음), 막대는 스크롤 영역 위에 붙어 있다.
  await scroller.evaluate((el) => el.scrollTo({ top: el.scrollHeight }))
  await expect.poll(async () => {
    const [sc, fr, br] = [await box(scroller), await box(frame), await box(bar)]
    return fr.y + fr.height <= sc.y + sc.height + 1 && br.y >= sc.y - 1 && br.y + br.height <= fr.y + 1
  }).toBe(true)
  await expect(bar).toBeInViewport()
})
