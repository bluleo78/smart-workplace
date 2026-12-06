// 모바일 메일 길게 누르기 → 보관(WP-962) — 실제 터치 길게 누르기가 시트를 열고 보관이 요청까지 이어지는 배선 1건만 E2E 로 남긴다.
// 시트 항목·옮기기 시트(FOLDER)·상세 ⋯ 삭제(TRASH)·hover 묶음 없음은 src/pages/mail/mailTrashMobile.test.tsx 가 지킨다(WP-2432).
// 서버 요청은 실행 취소 토스트(5초)가 닫힐 때 나간다 — 길게 누르기는 앱 타이머를 쓰므로 시계를 흐르게 둔 채 설치하고(실제 길게 누르기 유지가 통한다),
// 토스트 5초는 page.clock.fastForward 로 넘긴다.
import type { Page } from '@playwright/test'

import type { MailMoveRequest, MailMoveResponse } from '../../../src/types/mailFolder'
import { detail, mailAccount, mailServerFolder, summary } from '../../factories/mail.factory'
import { mockApi } from '../../fixtures/api-mock'
import { longPress } from '../../fixtures/mobile-chat'
import { expect, stubChat, test } from '../../fixtures/mobile.fixture'
import { trackRequests } from '../../fixtures/requests'

const MOVE_PATH = '/api/v1/mail/accounts/1/messages/move'
/** 실행 취소 토스트가 닫히는 시간(5초) — 가짜 시계로 건너뛴다. */
const UNDO_TOAST_MS = 5_500
/** 시계를 건너뛴 뒤 요청이 나갈 때까지. */
const COMMIT_TIMEOUT = 5_000

async function stubMail(page: Page) {
  await stubChat(page)
  const moved = new Set<number>()
  await mockApi(page, 'GET', '/api/v1/mail/accounts', [mailAccount()])
  await mockApi(page, 'GET', '/api/v1/mail/unread-summary', { workUnread: 0 })
  await mockApi(page, 'GET', '/api/v1/mail/accounts/1/unread-counts', {
    classificationActive: false, inbox: 0, byCategory: { 업무: 0, 개인: 0, 알림: 0, 프로모션: 0, 뉴스레터: 0 }, needsReply: 0,
  })
  await mockApi(page, 'GET', '/api/v1/mail/accounts/1/folders', [
    mailServerFolder({ id: 1, displayName: 'Archive', role: 'ARCHIVE', unreadCount: 0 }),
    mailServerFolder({ id: 5, displayName: '프로젝트', unreadCount: 0 }),
  ])
  await page.route(
    (u) => u.pathname === '/api/v1/mail/accounts/1/messages',
    (r) => r.fulfill({ json: [summary({ id: 10, seen: true }), summary({ id: 11, seen: true, subject: '다른 메일' })].filter((m) => !moved.has(m.id)) }),
  )
  await page.route(
    (u) => u.pathname === MOVE_PATH,
    (r) => {
      const body = r.request().postDataJSON() as MailMoveRequest
      body.messageIds.forEach((id) => moved.add(id))
      const json: MailMoveResponse = { results: body.messageIds.map((id) => ({ messageId: id, ok: true, error: null })) }
      return r.fulfill({ json })
    },
  )
  await mockApi(page, 'GET', '/api/v1/mail/messages/10', { ...detail({ id: 10 }), seen: true })
  return trackRequests(page, 'POST', MOVE_PATH)
}

test('길게 누르기 → 보관 → 바로 빠지고 토스트가 닫히면 ARCHIVE 로 보낸다', { tag: ['@input', '@wiring'] }, async ({ authenticatedPage: page }) => {
  // 이동 전에 설치 — 시계는 그대로 흘러 실제 길게 누르기(CDP 터치 유지)가 통하고, 토스트 5초만 아래에서 건너뛴다.
  await page.clock.install()
  const moves = await stubMail(page)
  await page.goto('/mail/1')
  await longPress(page, page.getByTestId('mail-row-10'))
  await page.getByTestId('message-action-archive').click()
  await expect(page.getByTestId('mail-row-10')).toHaveCount(0)
  await expect(page.getByText('보관했습니다')).toBeVisible()
  expect(moves.count()).toBe(0)
  await page.clock.fastForward(UNDO_TOAST_MS)
  await moves.waitFor(1, { timeout: COMMIT_TIMEOUT })
  expect(moves.lastBody()).toEqual({ messageIds: [10], target: { kind: 'ARCHIVE' } })
})
