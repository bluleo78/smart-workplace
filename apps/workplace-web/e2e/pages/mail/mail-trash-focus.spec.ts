// 메일 휴지통 「완전히 삭제」 초점 E2E(WP-1856) — 키보드로 확인 창을 거치는 동안 초점이 body 로 떨어지지 않는지(@input).
// WP-2278 이후 「완전히 삭제」는 ⋯ 더보기 메뉴 항목이다 — 항목을 고르면 메뉴가 닫히고 초점은 더보기 단추로 돌아온다.
// 확인 창이 닫힐 때도 초점은 body 로 떨어지지 않고 더보기 단추가 받아야 한다(항목은 메뉴와 함께 사라지므로 복원 대상이 아니다).
// 실제 브라우저의 초점 복원 규칙이 필요해 jsdom 이 아닌 Playwright 로 본다.
import type { Page } from '@playwright/test'

import type { MailMoveResponse } from '../../../src/types/mailFolder'
import type { MailUnreadCounts } from '../../../src/types/mailMessage'
import { detail, mailAccount, mailServerFolder, summary } from '../../factories/mail.factory'
import { mockApi } from '../../fixtures/api-mock'
import { expect, test } from '../../fixtures/auth.fixture'

const COUNTS: MailUnreadCounts = {
  classificationActive: false,
  inbox: 0,
  byCategory: { 업무: 0, 개인: 0, 알림: 0, 프로모션: 0, 뉴스레터: 0 },
  needsReply: 0,
}

/**
 * 휴지통(id 9) 보기와 메일 10 상세를 목으로 깔고, 완전 삭제 POST 를 붙잡는 함수를 돌려준다.
 * release() 를 부르면 붙잡힌 응답이 ok=false 로 풀려 상세가 그대로 남는다.
 */
async function stubTrash(page: Page) {
  await mockApi(page, 'GET', '/api/v1/mail/accounts', [mailAccount()])
  await mockApi(page, 'GET', '/api/v1/mail/accounts/1/unread-counts', COUNTS)
  await page.route(
    (u) => u.pathname === '/api/v1/mail/accounts/1/folders',
    (r) => r.fulfill({ json: [mailServerFolder({ id: 1, displayName: 'Archive', role: 'ARCHIVE' }), mailServerFolder({ id: 9, displayName: 'Trash', role: 'TRASH', totalCount: 3 })] }),
  )
  await mockApi(page, 'GET', '/api/v1/mail/accounts/1/messages', [summary({ id: 10, seen: true, subject: '지운 메일' })])
  await mockApi(page, 'GET', '/api/v1/mail/messages/10', detail({ id: 10, seen: true, subject: '지운 메일' }))
  await mockApi(page, 'GET', '/api/v1/mail/accounts/1/trash/empty', { state: 'IDLE', total: null, deleted: 0, failed: 0, startedAt: null, finishedAt: null, errorCode: null, error: null })
  await mockApi(page, 'GET', '/api/v1/mail/accounts/1/trash/count', { count: 3 })
  await mockApi(page, 'POST', '/api/v1/mail/accounts/1/folders/9/sync', { running: false, fetched: 0, saved: 0, seenChanged: 0, removed: 0, syncedSince: null, folderSyncedAt: null })

  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  let posted = 0
  await page.route(
    (u) => u.pathname === '/api/v1/mail/accounts/1/messages/permanent-delete',
    async (r) => {
      posted += 1
      await gate
      const body: MailMoveResponse = { results: [{ messageId: 10, ok: false, error: '메일 서버에서 지우지 못했습니다' }] }
      await r.fulfill({ json: body })
    },
  )
  return { release: () => release(), posted: () => posted }
}

test.describe('메일 휴지통 완전 삭제 초점(WP-1856)', () => {
  test('키보드로 확인 → 처리 중 Esc 로 창을 닫아도 초점이 body 로 빠지지 않고 더보기 단추가 받는다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    const gate = await stubTrash(page)
    await page.goto('/mail/1?box=9')
    await page.getByTestId('mail-row-10').click()
    const more = page.getByTestId('mail-more')
    await expect(more).toBeVisible()

    // 키보드: 더보기에 초점 → Enter 로 메뉴 → End 로 맨 끝(완전히 삭제) → Enter 로 확인 창 → 「삭제」에 초점이 있는 채 Enter(POST 는 붙잡힘).
    await more.focus()
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('mail-more-menu')).toBeVisible()
    await page.keyboard.press('End')
    await expect(page.getByTestId('mail-permanent-delete')).toBeFocused()
    await page.keyboard.press('Enter')
    const ok = page.getByTestId('mail-permanent-delete-confirm-ok')
    await expect(ok).toBeVisible()
    await ok.focus()
    await page.keyboard.press('Enter')
    await expect.poll(() => gate.posted()).toBe(1)

    // Esc 로 창을 닫는다 — 초점이 body 로 빠지지 않고 더보기 단추가 받아야 한다.
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('mail-permanent-delete-confirm')).toHaveCount(0)
    await expect(more).toBeFocused()
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false)

    // 응답을 ok=false 로 풀어도(상세가 남는다) 초점은 더보기 단추에 그대로 있다.
    gate.release()
    await expect(page.getByTestId('mail-detail')).toBeVisible()
    await expect(more).toBeFocused()
  })

  test('마우스만으로 열고 확인하고 「취소」로 닫아도 툴팁이 억지로 뜨지 않는다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    // 열린 동안 포인터만 썼으면(마지막 입력 수단이 마우스) 닫아도 감싸개로 옮기지 않는다(초점은 body — 설계상 트레이드오프). 여기서는 포인터만으로 끝까지 본다.
    const gate = await stubTrash(page)
    await page.goto('/mail/1?box=9')
    await page.getByTestId('mail-row-10').click()
    await page.getByTestId('mail-more').click()
    await page.getByTestId('mail-permanent-delete').click()
    await page.getByTestId('mail-permanent-delete-confirm-ok').click()
    await expect.poll(() => gate.posted()).toBe(1)
    // 처리 중에 「취소」를 눌러 창을 닫는다(처리 중에도 취소는 켜져 있다).
    await page.getByTestId('mail-permanent-delete-confirm').getByRole('button', { name: '취소' }).click()
    await expect(page.getByTestId('mail-permanent-delete-confirm')).toHaveCount(0)
    // 마우스 사용이라 초점 복원이 감싸개 툴팁을 강제로 띄우지 않는다.
    await expect(page.getByRole('tooltip')).toHaveCount(0)
    gate.release()
    await page.getByTestId('mail-more').click()
    await expect(page.getByTestId('mail-permanent-delete')).not.toHaveAttribute('aria-disabled', 'true')
    await expect(page.getByRole('tooltip')).toHaveCount(0)
  })

  // WP-3560 행 우클릭 메뉴로 열면 돌려줄 더보기 단추가 없다 — 취소하면 그 행, 지우면 다음 행이 받는다.
  test('행 우클릭 메뉴에서 연 확인 창 — 취소하면 그 행, 삭제하면 다음 행이 초점을 받는다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await stubTrash(page)
    await mockApi(page, 'GET', '/api/v1/mail/accounts/1/messages', [
      summary({ id: 10, seen: true, subject: '지운 메일' }),
      summary({ id: 11, seen: true, subject: '다음 메일' }),
    ])
    const done: MailMoveResponse = { results: [{ messageId: 10, ok: true, error: null }] }
    await mockApi(page, 'POST', '/api/v1/mail/accounts/1/messages/permanent-delete', done)
    await page.goto('/mail/1?box=9')
    const open = async () => {
      await page.getByTestId('mail-row-10').click({ button: 'right' })
      await page.getByTestId('mail-row-menu-permanent-delete').click()
      await expect(page.getByTestId('mail-permanent-delete-confirm-ok')).toBeVisible()
    }
    await open()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('mail-permanent-delete-confirm')).toHaveCount(0)
    await expect(page.getByTestId('mail-row-open-10')).toBeFocused()

    await open()
    await page.getByTestId('mail-permanent-delete-confirm-ok').focus()
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('mail-permanent-delete-confirm')).toHaveCount(0)
    await expect(page.getByTestId('mail-row-10')).toHaveCount(0)
    await expect(page.getByTestId('mail-row-open-11')).toBeFocused()
  })
})
