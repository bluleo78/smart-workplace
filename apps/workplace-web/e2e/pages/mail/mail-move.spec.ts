// 메일 보관·옮기기·삭제 E2E(WP-962, 데스크톱) — 옮기기 메뉴 트리의 들여쓰기(기하, @layout)와 행 작업 뒤 키보드 초점(@input, WP-3560)만 남긴다.
// 보관·삭제·옮기기 요청 본문(5초 뒤)·실행 취소·화면 숨김 즉시 전송·실패 되돌림·보기별 버튼 유무는
// src/pages/mail/mailReadMove.test.tsx(vitest, WP-984)가 지킨다.
import type { Page } from '@playwright/test'

import type { MailServerFolder } from '../../../src/types/mailFolder'
import { mailAccount, mailServerFolder, summary } from '../../factories/mail.factory'
import { mockApi } from '../../fixtures/api-mock'
import { expect, test } from '../../fixtures/auth.fixture'

/** 보관(1) · 프로젝트(5) ⊃ 견적(6). */
const FOLDERS: MailServerFolder[] = [
  mailServerFolder({ id: 1, displayName: 'Archive', role: 'ARCHIVE', unreadCount: 0 }),
  mailServerFolder({ id: 5, displayName: '프로젝트', unreadCount: 0 }),
  mailServerFolder({ id: 6, displayName: '견적', parentId: 5, unreadCount: 0 }),
]

test.describe('메일 옮기기 메뉴 — 데스크톱(WP-962)', () => {
  test('옮기기 메뉴의 하위 메일함은 부모보다 더 들여 쓴다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await mockApi(page, 'GET', '/api/v1/mail/accounts', [mailAccount()])
    await mockApi(page, 'GET', '/api/v1/mail/accounts/1/folders', FOLDERS)
    await mockApi(page, 'GET', '/api/v1/mail/accounts/1/messages', [summary({ id: 10, subject: '보관할 메일' })])
    await page.goto('/mail/1')
    await page.getByTestId('mail-row-10').hover()
    await page.getByTestId('mail-row-move-10').click()
    const menu = page.getByTestId('mail-move-menu')
    await expect(menu.getByTestId('mail-move-target-folder-6')).toBeVisible()
    const x = async (id: number) => (await menu.getByTestId(`mail-move-target-folder-${id}`).locator('svg').boundingBox())!.x
    expect(await x(6)).toBeGreaterThan(await x(5))
  })

  /** WP-3560 세 통(10·11·12)이 있는 받은편지함을 연다. */
  const openThree = async (page: Page) => {
    await mockApi(page, 'GET', '/api/v1/mail/accounts', [mailAccount()])
    await mockApi(page, 'GET', '/api/v1/mail/accounts/1/folders', FOLDERS)
    await mockApi(page, 'GET', '/api/v1/mail/accounts/1/messages', [
      summary({ id: 10, seen: true, subject: '첫째' }),
      summary({ id: 11, seen: true, subject: '둘째' }),
      summary({ id: 12, seen: true, subject: '셋째' }),
    ])
    await mockApi(page, 'POST', '/api/v1/mail/accounts/1/messages/move', { results: [] })
    await page.goto('/mail/1')
  }

  // WP-3560 행과 단추가 함께 사라져도 초점이 body 로 떨어지지 않고 다음 행에서 Tab 이 이어진다.
  test('키보드로 행 보관·삭제 → 초점이 다음 행으로 이어진다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await openThree(page)
    /** Tab 을 눌러 목표 단추까지 간다(행 안 단추 수만큼만). */
    const tabTo = async (testId: string) => {
      const target = page.getByTestId(testId)
      for (let i = 0; i < 8; i += 1) {
        await page.keyboard.press('Tab')
        if (await target.evaluate((el) => el === document.activeElement)) break
      }
      await expect(target).toBeFocused()
    }

    await page.getByTestId('mail-row-open-10').focus()
    await tabTo('mail-row-archive-10')
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('mail-row-open-11')).toBeFocused()

    await tabTo('mail-row-trash-11')
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('mail-row-open-12')).toBeFocused()

    await page.keyboard.press('Tab')
    await expect(page.getByTestId('mail-row-12').locator(':focus')).toHaveCount(1)
    await expect(page.getByTestId('mail-row-open-12')).not.toBeFocused()
  })

  // WP-3560 초점이 다음 행의 열기 단추로 옮겨진 뒤에도 누르고 있던 Enter 의 자동 반복이 이어진다 — 그 반복이 다음 메일을 열면 안 된다.
  test('행 「보관」에서 Enter 를 누르고 있어도 다음 메일이 열리지 않는다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await openThree(page)
    await page.getByTestId('mail-row-archive-10').focus()
    await page.keyboard.down('Enter')
    await expect(page.getByTestId('mail-row-open-11')).toBeFocused()
    await page.keyboard.down('Enter') // 떼지 않고 다시 down — 브라우저에는 자동 반복(repeat)으로 간다.
    await page.keyboard.up('Enter')
    await expect(page.getByTestId('mail-row-open-11')).toBeFocused()
    await expect(page).not.toHaveURL(/messageId=/)
    // 새로 누른 Enter 는 그대로 연다.
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(/messageId=11/)
  })

  // WP-3560 별표 보기에서 별을 끄면 행과 별이 함께 사라진다 — 초점은 다음 행이 받는다.
  test('별표 보기에서 키보드로 별 끄기 → 초점이 다음 행으로 이어진다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await openThree(page)
    // 별 끄기를 서버처럼 목록에서도 빼 준다 — 안 빼면 끈 뒤의 재조회가 10번을 되살려, 초점 이동보다 먼저 닿으면 행이 남는다(WP-3634).
    let starred: number[] = [10, 11]
    await page.route(
      (url) => url.pathname === '/api/v1/mail/accounts/1/messages',
      (route) => {
        if (route.request().method() !== 'GET') return route.fallback()
        return route.fulfill({ json: starred.map((id) => summary({ id, seen: true, flagged: true })) })
      },
    )
    await page.route(
      (url) => url.pathname === '/api/v1/mail/messages/10/flag',
      (route) => {
        if (route.request().method() !== 'PUT') return route.fallback()
        if (route.request().postDataJSON().flagged === false) starred = starred.filter((id) => id !== 10)
        return route.fulfill({ json: {} })
      },
    )
    await page.goto('/mail/1?flagged=true')
    await page.getByTestId('mail-row-star-10').focus()
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('mail-row-open-11')).toBeFocused()
    // 화면만 바뀐 것이 아니라 서버에도 별 끄기가 갔는지 본다.
    await expect.poll(() => starred).toEqual([11])
  })
})
