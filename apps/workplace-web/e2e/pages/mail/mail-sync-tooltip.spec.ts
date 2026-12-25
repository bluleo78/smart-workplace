// 메일 동기화 아이콘 단추 툴팁(WP-1864) — 저장소 규칙(apps/workplace-web/CLAUDE.md 「테스트 종류 판정」)에
// 따라 실제 브라우저 입력·호버(@input 태그)는 E2E 로 본다. jsdom 은 가시성(getClientRects)·포인터 이벤트 경로를
// 실제 브라우저와 다르게 재므로, 키보드 Tab 초점 이동과 busy(응답 붙잡힘) 중 단추 호버가 실제로
// 「지금 새로고침」 툴팁을 띄우는지를 Chromium 에서 고정한다. (단순 hover 단언 하나는 vitest 와 중복이라
// 거기서만 본다.)
//
// 동기화 중·끝난 뒤·실패 뒤 초점이 단추에 남는지도 여기서 본다(WP-3561) — jsdom 은 꺼진 요소의 초점을
// 옮기지 않아 vitest 로는 잡히지 않는다.
import type { Page } from '@playwright/test'

import type { MailUnreadCounts } from '../../../src/types/mailMessage'
import { mailAccount, mailServerFolder } from '../../factories/mail.factory'
import { mockApi } from '../../fixtures/api-mock'
import { expect, test } from '../../fixtures/auth.fixture'
import { gate } from '../../fixtures/wait'

const COUNTS: MailUnreadCounts = {
  classificationActive: false,
  inbox: 0,
  byCategory: { 업무: 0, 개인: 0, 알림: 0, 프로모션: 0, 뉴스레터: 0 },
  needsReply: 0,
}

/**
 * 받은편지함(/mail/1, 메일 0건)을 목으로 깔고 계정 동기화 POST 를 붙잡는 함수를 돌려준다.
 * 빈 목이라 빈 상태와 동기화 줄이 함께 보인다. release() 를 부르면 붙잡힌 응답이 풀려 busy 가 끝난다.
 * syncStatus 에 500 을 주면 동기화가 실패한다. 진행 상태(sync-status)는 서버처럼 요청을 붙잡은 동안 running 이다.
 */
async function stubInbox(page: Page, syncStatus: 200 | 500 = 200) {
  await mockApi(page, 'GET', '/api/v1/mail/accounts', [mailAccount()])
  await mockApi(page, 'GET', '/api/v1/mail/accounts/1/unread-counts', COUNTS)
  await mockApi(page, 'GET', '/api/v1/mail/accounts/1/messages', [])
  let running = false
  const firstPost = gate()
  await page.route(
    (u) => u.pathname === '/api/v1/mail/accounts/1/sync-status',
    async (r) => {
      // 상태 조회가 동기화 요청보다 먼저 닿으면 running=false 로 답해 다시 묻지 않는다 — 요청이 온 뒤에 답한다.
      await firstPost.p
      return r.fulfill({ json: { phase: running ? 'HEADERS' : 'IDLE', total: 0, done: 0, running } })
    },
  )

  const reply = gate()
  let posted = 0
  await page.route(
    (u) => u.pathname === '/api/v1/mail/accounts/1/sync',
    async (r) => {
      if (r.request().method() !== 'POST') return r.fallback()
      posted += 1
      running = true
      firstPost.release()
      await reply.p
      running = false
      const body = syncStatus === 200 ? { fetched: 0, saved: 0 } : { message: '메일 서버에 연결하지 못했습니다' }
      return r.fulfill({ status: syncStatus, contentType: 'application/json', body: JSON.stringify(body) })
    },
  )
  return { release: reply.release, posted: () => posted }
}

test.describe('메일 동기화 단추 툴팁(WP-1864)', () => {
  test('키보드 Tab 으로 초점을 옮기면 「지금 새로고침」 툴팁이 뜬다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await stubInbox(page)
    await page.goto('/mail/1')
    const button = page.getByTestId('mail-sync')
    await expect(button).toBeVisible()
    await expect(page.getByRole('tooltip')).toHaveCount(0)

    // 고정 지점(필터 줄 키워드 칸)에 초점을 먼저 놓고 Tab 한 번으로 단추에 닿는지 본다 — 60회 루프 대신
    // toBeFocused 로 확인한다. 단추에 JS focus() 를 직접 걸어 닿는 것은 금지다 — Tab 이 실제 순서로 닿는지가 대상이라서.
    await page.getByTestId('mail-search').focus()
    await page.keyboard.press('Tab')
    await expect(button).toBeFocused()
    await expect(page.getByRole('tooltip')).toHaveText('지금 새로고침')
  })

  test('동기화 중(busy)에도 호버하면 툴팁이 뜬다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    const gate = await stubInbox(page)
    await page.goto('/mail/1')
    const button = page.getByTestId('mail-sync')
    await expect(button).toBeVisible()

    // 누르는 동안 응답을 붙잡아 busy 를 만든다 — POST 가 간 뒤(게이트 앞) 단추는 aria-disabled 로 바뀐다.
    await button.click()
    await expect.poll(() => gate.posted()).toBe(1)
    await expect(button).toHaveAttribute('aria-disabled', 'true')

    // 누르느라 단추 위에 있던 포인터를 먼저 빼, 그 전에 열렸던 툴팁이 남아 있는 게 아닌지 가린다.
    await page.mouse.move(0, 0)
    await expect(page.getByRole('tooltip')).toHaveCount(0)

    // 단추 한가운데로 포인터를 옮겨, 사용자가 그 자리에 마우스를 올린 것과 같은 이벤트가 span(트리거)까지
    // 올라가 툴팁이 뜨는지 본다.
    const box = await button.boundingBox()
    if (box == null) throw new Error('동기화 단추 자리(박스)를 찾지 못했습니다')
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await expect(page.getByRole('tooltip')).toHaveText('지금 새로고침')

    gate.release()
    await expect(button).not.toHaveAttribute('aria-disabled')
  })
})

test.describe('메일 동기화 단추 초점(WP-3561)', () => {
  for (const { name, status } of [
    { name: '성공', status: 200 },
    { name: '실패', status: 500 },
  ] as const) {
    test(`키보드로 동기화하면 동기화 중과 ${name} 뒤에도 초점이 단추에 남는다`, { tag: '@input' }, async ({ authenticatedPage: page }) => {
      const gate = await stubInbox(page, status)
      await page.goto('/mail/1')
      const button = page.getByTestId('mail-sync')
      await expect(button).toBeVisible()

      await page.getByTestId('mail-search').focus()
      await page.keyboard.press('Tab')
      await expect(button).toBeFocused()
      // 진행 상태가 「진행 중」으로 온 뒤에 끝나야, 그 값이 남아 단추가 멈추는지 볼 수 있다.
      const runningSeen = page.waitForResponse(async (r) => r.url().endsWith('/sync-status') && ((await r.json()) as { running: boolean }).running)
      await page.keyboard.press('Enter')
      await expect.poll(() => gate.posted()).toBe(1)
      await runningSeen
      await expect(button).toHaveAttribute('aria-busy', 'true')
      await expect(button).toHaveAttribute('aria-disabled', 'true')
      await expect(button).toBeFocused()

      // 동기화 중에 다시 눌러도 요청은 늘지 않는다(응답 뒤에 건수를 확인한다).
      await page.keyboard.press('Enter')

      gate.release()
      await expect(button).not.toHaveAttribute('aria-busy')
      await expect(button).not.toHaveAttribute('aria-disabled')
      await expect(button).toBeFocused()
      expect(gate.posted()).toBe(1)

      // 실패한 자리에서 Tab 없이 바로 다시 누를 수 있다.
      if (status === 500) {
        await page.keyboard.press('Enter')
        await expect.poll(() => gate.posted()).toBe(2)
        await expect(button).toBeFocused()
      }
    })
  }

  // 서버 메일함 상태 줄의 두 단추도 같다 — 가져오는 중에 꺼지면 초점이 본문으로 떨어진다.
  for (const { name, id } of [
    { name: '메일함 새로 고침', id: 'mail-box-refresh' },
    { name: '더 가져오기', id: 'mail-box-older' },
  ] as const) {
    test(`키보드로 「${name}」을 눌러도 가져오는 중과 끝난 뒤 초점이 단추에 남는다`, { tag: '@input' }, async ({ authenticatedPage: page }) => {
      await stubInbox(page)
      await mockApi(page, 'GET', '/api/v1/mail/accounts/1/folders', [
        mailServerFolder({ id: 5, displayName: '프로젝트', folderSyncedAt: new Date().toISOString() }),
      ])
      // 열 때 저절로 가져오는 첫 요청은 붙잡지 않는다.
      let reply = gate()
      reply.release()
      let posted = 0
      await page.route(
        (u) => u.pathname === '/api/v1/mail/accounts/1/folders/5/sync',
        async (r) => {
          posted += 1
          await reply.p
          return r.fulfill({ json: { running: false, fetched: 0, saved: 0, syncedSince: null } })
        },
      )
      await page.goto('/mail/1?box=5')
      const button = page.getByTestId(id)
      // 메일함을 열 때 저절로 가져오는 것이 끝난 뒤에 누른다.
      await expect.poll(() => posted).toBe(1)
      await expect(button).not.toHaveAttribute('aria-busy')

      reply = gate()
      await button.focus()
      await page.keyboard.press('Enter')
      await expect.poll(() => posted).toBe(2)
      await expect(button).toHaveAttribute('aria-busy', 'true')
      await expect(button).toBeFocused()
      // 가져오는 중에 다시 눌러도 요청은 늘지 않는다(끝난 뒤에 건수를 확인한다).
      await page.keyboard.press('Enter')

      reply.release()
      await expect(button).not.toHaveAttribute('aria-busy')
      await expect(button).toBeFocused()
      expect(posted).toBe(2)
    })
  }
})
