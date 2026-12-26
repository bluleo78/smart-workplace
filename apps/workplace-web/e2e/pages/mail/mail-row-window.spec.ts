// 받은편지함 창 렌더링(WP-3280) E2E — 높이가 제각각인 메일 300통에서 실제 높이·스크롤 위치를 브라우저로 지킨다.
// 행 수·aria·선택·초점처럼 jsdom 으로 판정되는 것은 src/pages/mail/mailRowWindow.test.tsx 에 있다.
import type { Page } from '@playwright/test'

import type { EmailMessageSummary } from '../../../src/types/mailMessage'
import { detail, mailAccount, summary } from '../../factories/mail.factory'
import { mockApi } from '../../fixtures/api-mock'
import { expect, test } from '../../fixtures/auth.fixture'
import { trackRequests } from '../../fixtures/requests'
import { gate, nextFrame } from '../../fixtures/wait'

const LIST = '/api/v1/mail/accounts/1/messages'
const COUNT = 300
const HOUR = 3_600_000
const BASE = Date.parse('2026-10-20T10:00:00Z')

/** 미리보기·배지 유무가 섞인 행 — id 가 클수록 최신. */
const row = (id: number): EmailMessageSummary =>
  summary({
    id,
    subject: `메일 ${id}`,
    snippet: id % 3 === 0 ? null : '내일 오후 2시에 회의를 진행합니다',
    aiCategory: id % 4 === 0 ? '업무' : null,
    confidential: id % 7 === 0,
    seen: true,
    receivedAt: new Date(BASE - (1000 - id) * HOUR).toISOString(),
  })

/** 계정·목록·상세를 모킹하고 받은편지함을 연다. 돌려준 rows 앞에 메일을 넣으면 다음 재조회부터 보인다. */
async function open(page: Page, count = COUNT) {
  const rows = Array.from({ length: count }, (_, i) => row(count - i))
  await mockApi(page, 'GET', '/api/v1/mail/accounts', [mailAccount()])
  await mockApi(page, 'GET', '/api/v1/mail/accounts/1/unread-counts', {
    classificationActive: true,
    inbox: 0,
    byCategory: { 업무: 0, 개인: 0, 알림: 0, 프로모션: 0, 뉴스레터: 0 },
    needsReply: 0,
  })
  await page.route(
    (u) => u.pathname === LIST,
    (route, req) => route.fulfill({ json: new URL(req.url()).searchParams.has('beforeId') ? [] : rows }),
  )
  await page.route(
    (u) => /^\/api\/v1\/mail\/messages\/\d+$/.test(u.pathname),
    (route, req) => route.fulfill({ json: detail({ id: Number(new URL(req.url()).pathname.split('/').pop()) }) }),
  )
  await page.goto('/mail/1')
  await expect(page.getByTestId(`mail-row-${count}`)).toBeVisible()
  return { rows, scroller: page.getByTestId('mail-list-scroll') }
}

/** 화면 세로 가운데 점에 있는 행의 메일 id 와 윗면 위치. 행이 아니면(빈 곳) null. */
function centerRow(page: Page) {
  return page.getByTestId('mail-list-scroll').evaluate((el) => {
    const view = el.getBoundingClientRect()
    const hit = document.elementFromPoint(view.left + view.width / 2, view.top + view.height / 2)
    const r = hit?.closest<HTMLElement>('[data-index]')
    return r ? { id: r.dataset.messageId!, top: r.getBoundingClientRect().top } : null
  })
}

/** 메일 id 행의 화면 위치(윗면). */
const topOf = (page: Page, id: string) => page.getByTestId(`mail-row-${id}`).evaluate((el) => el.getBoundingClientRect().top)

/** 스크롤 위치를 옮기고 창 갱신·위치 기록이 끝날 때까지 기다린다. */
async function scrollBy(page: Page, dy: number) {
  await page.getByTestId('mail-list-scroll').evaluate((el, d) => {
    el.scrollTop += d
  }, dy)
  await nextFrame(page)
}

test.describe('메일 목록 창 렌더링(WP-3280)', { tag: '@layout' }, () => {
  test('끝까지 내려도 그린 행이 60개 미만이고 빈 곳이 없다', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    const { scroller } = await open(page)
    const atEnd = () => scroller.evaluate((el) => el.scrollTop + el.clientHeight >= el.scrollHeight - 1)
    for (let step = 0; step < 100 && !(await atEnd()); step++) {
      await scrollBy(page, 500)
      expect(await centerRow(page), `${step}번째 스크롤의 화면 가운데`).not.toBeNull()
      expect(await page.locator('[data-testid="mail-list-items"] > [data-index]').count()).toBeLessThan(60)
    }
    expect(await atEnd()).toBe(true)
    await expect(page.getByTestId('mail-row-1')).toBeVisible()
  })

  test('스크롤해도 보던 행이 튀지 않는다', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await open(page)
    await scrollBy(page, 3000)
    // 내려갈 때와, 아직 재지 않은 행이 위에서 들어오는 올라갈 때 모두 본다 — 먼저 멀리 뛰어 위쪽을 재지 않은 채로 둔다.
    await scrollBy(page, 9000)
    for (const step of [100, -100]) {
      for (let i = 0; i < 20; i++) {
        const before = (await centerRow(page))!
        await scrollBy(page, step)
        const moved = before.top - (await topOf(page, before.id))
        expect(Math.abs(moved - step), `${step}px 스크롤 ${i}번째에 ${before.id} 행이 움직인 거리 ${moved}`).toBeLessThanOrEqual(2)
      }
    }
  })

  // 창이 켜지기 전(100통 이하)의 실제 높이를 이어받지 않으면, 켜지는 순간 화면 위 행이 모두 어림 높이로 바뀌어 보던 행이 튄다.
  // 스크롤 앵커링이 없는 브라우저(Safari 등)를 흉내 내려 overflow-anchor 를 끈다 — 켜 두면 Chromium 이 가린다.
  test('배지가 섞인 목록이 100통에서 150통이 되어도 보던 행이 튀지 않는다', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    // 테두리 있는 배지(분류 전·기밀)와 없는 배지(AI 분류)를 섞는다.
    const badged = (id: number): EmailMessageSummary => ({
      ...row(id),
      categoryPending: id % 3 === 0,
      confidential: id % 3 === 1,
      aiCategory: id % 3 === 2 ? '업무' : null,
    })
    const third = gate()
    await mockApi(page, 'GET', '/api/v1/mail/accounts', [mailAccount()])
    await mockApi(page, 'GET', '/api/v1/mail/accounts/1/unread-counts', {
      classificationActive: true,
      inbox: 0,
      byCategory: { 업무: 0, 개인: 0, 알림: 0, 프로모션: 0, 뉴스레터: 0 },
      needsReply: 0,
    })
    // 50통씩 세 페이지 — 세 번째는 보던 행을 잰 뒤에 내준다.
    await page.route(
      (u) => u.pathname === LIST,
      async (route, req) => {
        const before = Number(new URL(req.url()).searchParams.get('beforeId') ?? 151)
        if (before === 51) await third.p
        const count = Math.min(50, before - 1)
        await route.fulfill({ json: Array.from({ length: count }, (_, i) => badged(before - 1 - i)) })
      },
    )
    await page.goto('/mail/1')
    await expect(page.getByTestId('mail-row-150')).toBeVisible()
    const scroller = page.getByTestId('mail-list-scroll')
    await scroller.evaluate((el) => el.style.setProperty('overflow-anchor', 'none'))
    const toEnd = () => scroller.evaluate((el) => el.scrollTo(0, el.scrollHeight))
    await toEnd()
    await expect(page.getByTestId('mail-row-51')).toBeAttached()
    const lists = trackRequests(page, 'GET', LIST)
    await toEnd()
    await lists.waitFor(1)
    await nextFrame(page)
    const before = await topOf(page, '55')

    third.release()
    await expect(page.getByTestId('mail-row-55')).toHaveAttribute('aria-setsize', '150')
    await nextFrame(page)
    expect(Math.abs((await topOf(page, '55')) - before)).toBeLessThanOrEqual(2)
  })

  // 창이 켜지는 커밋에서는 창 렌더링의 앵커가 아직 없다. 위 테스트처럼 overflow-anchor 를 꺼 브라우저가 가리지 않게 한다.
  test('내려 보는 중에 새 메일이 와 100통이 101통이 되어도 보던 행이 튀지 않는다', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.clock.install({ time: new Date('2026-10-21T00:00:00Z') })
    const { rows, scroller } = await open(page, 100)
    await scroller.evaluate((el) => el.style.setProperty('overflow-anchor', 'none'))
    await scrollBy(page, 3000)
    const id = '60'
    await expect(page.getByTestId(`mail-row-${id}`)).toBeInViewport()
    await expect(page.getByTestId(`mail-row-${id}`)).not.toHaveAttribute('aria-setsize')
    const before = await topOf(page, id)

    // 새 메일 — 60초 폴링 재조회로 목록 맨 앞에 끼어든다.
    rows.unshift(row(101))
    await page.clock.fastForward(61_000)
    await expect(page.getByTestId(`mail-row-${id}`)).toHaveAttribute('aria-setsize', '101')
    await nextFrame(page)
    expect(Math.abs((await topOf(page, id)) - before)).toBeLessThanOrEqual(2)
  })

  test('휴대폰에서 상세를 열었다 닫아도 보던 자리다', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    const { scroller } = await open(page)
    await scrollBy(page, 6000)
    const seen = (await centerRow(page))!
    const scrollTop = () => scroller.evaluate((el) => el.scrollTop)
    const before = await scrollTop()

    await page.getByTestId(`mail-row-${seen.id}`).click()
    await expect(page.getByTestId('mail-detail')).toBeVisible()
    await expect(scroller).toBeHidden()
    await page.getByTestId('mail-back').getByTestId('mobile-back').click()
    await expect(scroller).toBeVisible()
    await nextFrame(page)
    expect(Math.abs((await scrollTop()) - before)).toBeLessThanOrEqual(5)
    expect(Math.abs((await topOf(page, seen.id)) - seen.top)).toBeLessThanOrEqual(5)
  })

  test('휴대폰에서 상세를 보는 동안 새 메일이 와도 닫으면 같은 메일이 보던 자리다', async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.clock.install({ time: new Date('2026-10-21T00:00:00Z') })
    const { rows, scroller } = await open(page)
    await scrollBy(page, 6000)
    const seen = (await centerRow(page))!

    await page.getByTestId(`mail-row-${seen.id}`).click()
    await expect(page.getByTestId('mail-detail')).toBeVisible()
    await expect(scroller).toBeHidden()
    // 새 메일 — 60초 폴링 재조회로 목록 맨 앞에 끼어든다.
    rows.unshift(row(COUNT + 1))
    const lists = trackRequests(page, 'GET', LIST)
    await page.clock.fastForward(61_000)
    await lists.waitFor(1)
    await expect(page.getByTestId(`mail-row-${seen.id}`)).toHaveAttribute('aria-setsize', String(COUNT + 1))

    await page.getByTestId('mail-back').getByTestId('mobile-back').click()
    await expect(scroller).toBeVisible()
    await expect.poll(async () => Math.abs((await topOf(page, seen.id)) - seen.top)).toBeLessThanOrEqual(5)
  })
})
