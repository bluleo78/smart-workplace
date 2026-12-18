// 메일 목록 폭 조절(WP-2268) — 목록↔상세 경계를 끌어 폭을 바꾸고, 세 메일함(받은·임시보관·예약됨)이 한 폭을 공유한다.
// 실제 포인터·키보드 입력은 @input, 좁은 폭에서의 실제 배치(필터 줄·행 잘림, 창 폭 상한, 모바일 손잡이 숨김)는 @layout.
// 범위·저장값 해석은 mailListWidth.test.ts, 틀 단위 동작은 MailListFrame.test.tsx(vitest)가 지킨다.
import type { Locator, Page } from '@playwright/test'

import { detail, mailAccount, summary } from '../../factories/mail.factory'
import { mockApi } from '../../fixtures/api-mock'
import { expect, test } from '../../fixtures/auth.fixture'

/** 계정 1건 + 받은편지함 행 1건(보낸 사람이 긴 이름 — 좁은 폭에서 날짜와 겹치지 않는지 보려고) + 예약됨 빈 목록. */
async function mockMail(page: Page) {
  await mockApi(page, 'GET', '/api/v1/mail/accounts', [mailAccount()])
  await mockApi(page, 'GET', '/api/v1/mail/accounts/1/messages', [
    summary({ fromName: '아주아주 긴 이름을 가진 보낸 사람 앨리스 컴퍼니' }),
  ])
  await mockApi(page, 'GET', '/api/v1/mail/messages/10', detail())
  await mockApi(page, 'GET', '/api/v1/mail/drafts/scheduled', [])
}

const list = (page: Page) => page.getByTestId('mail-list')
const pane = (page: Page) => page.getByTestId('mail-detail-pane')
const handle = (page: Page) => page.getByTestId('mail-list-resize-handle')

/** 요소의 실제 폭(px). */
async function widthOf(loc: Locator) {
  return (await loc.boundingBox())!.width
}

/** 목록 폭이 target(px)에 tol 이내로 닿을 때까지 기다린다(렌더 지연 흡수). */
async function expectListWidth(page: Page, target: number, tol = 2) {
  // 메일함을 옮긴 직후엔 새 화면이 목록 틀을 다시 그리는 중이라 boundingBox 가 잠깐 null 이다(보인다고 확인한 직후에도 틀이 교체될 수 있다).
  // null 이면 아직 못 잰 것으로 보고(Infinity) 재시도한다 — 고정 대기 없이 그려질 때까지 폴링한다.
  await expect
    .poll(async () => {
      const box = await list(page).boundingBox()
      return box ? Math.abs(box.width - target) : Infinity
    })
    .toBeLessThanOrEqual(tol)
}

/** 목록 틀의 부모(메일 영역) 폭 — 조절 전 배치·창 폭 상한의 기준. */
function areaWidth(page: Page) {
  return list(page).evaluate((el) => el.parentElement!.getBoundingClientRect().width)
}

/** 손잡이를 잡고 dx 만큼 끈다(실제 포인터 이벤트). */
async function dragHandle(page: Page, dx: number) {
  const box = (await handle(page).boundingBox())!
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + dx / 2, y)
  await page.mouse.move(x + dx, y)
  await page.mouse.up()
}

/** inner 가 outer 안에 완전히 들어 있는지(서브픽셀 오차 1px 허용). */
async function expectInside(inner: Locator, outer: Locator) {
  const i = (await inner.boundingBox())!
  const o = (await outer.boundingBox())!
  expect(i.x).toBeGreaterThanOrEqual(o.x - 1)
  expect(i.x + i.width).toBeLessThanOrEqual(o.x + o.width + 1)
}

test.describe('메일 목록 폭 조절', () => {
  test.beforeEach(async ({ authenticatedPage: page }) => {
    await mockMail(page)
  })

  test.describe('데스크톱 1440', () => {
    test.use({ viewport: { width: 1440, height: 900 } })

    test('목록 경계를 끌고 화살표·두 번 누르기로 폭을 바꾸고 다른 메일함에도 같은 폭', { tag: '@input' }, async ({ authenticatedPage: page }) => {
      await page.goto('/mail/1')
      await expect(handle(page)).toBeVisible()
      // 저장값이 없으면 예전 고정 폭(28rem = 448px).
      await expect.poll(() => widthOf(list(page))).toBeCloseTo(448, 0)
      const paneBefore = await widthOf(pane(page))

      // 왼쪽으로 100px — 목록이 줄고 상세가 그만큼 넓어진다.
      await dragHandle(page, -100)
      await expectListWidth(page, 348)
      const paneAfter = await widthOf(pane(page))
      expect(Math.abs(paneAfter - paneBefore - 100)).toBeLessThanOrEqual(2)

      // 메일을 열어 둔 채에도(선택 상태) 손잡이가 경계에 보이고 끌기가 먹는다.
      await page.getByTestId('mail-row-10').click()
      await expect(handle(page)).toBeVisible()
      const wOpen = await widthOf(list(page))
      await dragHandle(page, 30)
      await expectListWidth(page, wOpen + 30)
      await dragHandle(page, -30)
      await expectListWidth(page, wOpen)

      // 키보드 — 포커스 뒤 → 한 번에 16px.
      const w1 = await widthOf(list(page))
      await handle(page).focus()
      await page.keyboard.press('ArrowRight')
      await expectListWidth(page, w1 + 16)

      // 더 끌어도 최소 폭(320) 아래로는 안 간다.
      await dragHandle(page, -200)
      await expectListWidth(page, 320, 1)

      // 기본이 아닌 값(약 400)으로 올려 저장 — 새로고침·다른 메일함에서 이 값이 이어지는지 본다.
      await dragHandle(page, 80)
      await expectListWidth(page, 400)
      const saved = await widthOf(list(page))

      await page.reload()
      await expect(handle(page)).toBeVisible()
      await expectListWidth(page, saved, 1)

      // 임시보관함·예약됨도 같은 폭 — 세 화면이 한 키를 공유한다.
      // 사이드바 링크로 옮겨 간다(SPA 이동) — 폴더마다 goto 로 앱을 다시 띄우지 않는다. 폴더 화면은 목록 틀을 새로 그리므로 저장값을 다시 읽는다.
      await page.getByTestId('mail-folder-drafts').click()
      await expect(page).toHaveURL(/folder=drafts/)
      await expect(handle(page)).toBeVisible()
      await expectListWidth(page, saved, 1)
      await page.getByTestId('mail-folder-scheduled').click()
      await expect(page).toHaveURL(/folder=scheduled/)
      await expect(handle(page)).toBeVisible()
      await expectListWidth(page, saved, 1)

      // 두 번 누르면 기본 폭(448)으로 돌아오고 저장값도 지운다.
      await handle(page).dblclick()
      await expect.poll(() => widthOf(list(page))).toBeCloseTo(448, 0)
      expect(await page.evaluate(() => localStorage.getItem('mail-list-width'))).toBeNull()
    })
  })

  // 같은 1024 뷰포트의 두 판정(저장값 없는 기본 배치 → 저장값 600 을 심은 좁은 메일 영역)을 한 테스트로 본다. 단계마다 soft 로 이름을 붙여 어느 쪽이 깨졌는지 드러낸다(WP-2419).
  test.describe('데스크톱 1024', () => {
    test.use({ viewport: { width: 1024, height: 800 } })

    test('기본 배치는 min(448, 메일 영역의 50%), 메일 영역이 좁으면 60% 상한이 320 하한보다 먼저 걸린다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
      // ── 1) 조절하기 전 기본 배치는 예전과 같다 ──
      await page.goto('/mail/1')
      await expect(page.getByTestId('mail-row-10')).toBeVisible()
      const baseAreaW = await areaWidth(page)
      await expectListWidth(page, Math.min(448, baseAreaW * 0.5))
      // 첫 끌기는 보이는 폭에서 시작한다(튀지 않음).
      const before = await widthOf(list(page))
      await dragHandle(page, -20)
      await expectListWidth(page, Math.max(320, before - 20))

      // ── 2) 저장값 600 을 심고 다시 진입 — 앞 단계의 끌기 저장값을 덮어쓴다(상태 오염 없이 같은 시작점) ──
      await page.evaluate(() => localStorage.setItem('mail-list-width', '600'))
      await page.reload()
      await expect(handle(page)).toBeVisible()
      // 메일 영역을 500px 로 좁힌다(AI 패널을 연 좁은 창과 같은 상황) — 60% = 300 < 320.
      await list(page).evaluate((el) => {
        el.parentElement!.style.width = '500px'
        el.parentElement!.style.flex = 'none'
      })
      const areaW = await areaWidth(page)
      expect.soft(areaW, '메일 영역 폭').toBeLessThan(533)
      await expect
        .poll(async () => {
          const w = await widthOf(list(page))
          return w <= areaW * 0.6 + 1
        })
        .toBe(true)
      // 상세가 눌리지 않고 영역의 40% 가까이 남는다.
      expect.soft(await widthOf(pane(page)), '상세 폭').toBeGreaterThanOrEqual(areaW * 0.4 - 2)
      // 손잡이 값도 실제 폭 범위와 같다 — 최대는 영역의 60%, 최소는 그보다 크지 않다.
      // 상한은 ResizeObserver 가 영역 폭 변화를 읽은 뒤 속성에 반영한다 — 폭을 막 줄인 직후엔 옛 값일 수 있어 반영될 때까지 폴링한다.
      await expect
        .poll(async () => Number(await handle(page).getAttribute('aria-valuemax')), { message: 'aria-valuemax' })
        .toBeLessThanOrEqual(Math.floor(areaW * 0.6))
      const min = Number(await handle(page).getAttribute('aria-valuemin'))
      // 영역이 534px 미만이면 하한도 60% 상한(±1)이다 — 320 으로 상한을 넘지 않는다.
      expect.soft(Math.abs(min - Math.floor(areaW * 0.6)), 'aria-valuemin').toBeLessThanOrEqual(1)
    })
  })

  test.describe('데스크톱 1280', () => {
    test.use({ viewport: { width: 1280, height: 800 } })

    test('최소 폭에서 필터 줄·행이 잘리지 않는다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
      const controls = ['mail-search', 'mail-sync', 'mail-unread-toggle', 'mail-mark-all-read']

      // 1) 저장값 없는 기본 폭(448) — 예전 배치 그대로 필터 컨트롤이 목록 안에 있다.
      await page.goto('/mail/1')
      await expect(page.getByTestId('mail-row-10')).toBeVisible()
      for (const id of controls) await expectInside(page.getByTestId(id), list(page))

      // 2) 최소 폭(320) 저장 — 줄바꿈으로 컨트롤이 잘리지 않고, 행의 날짜가 보낸 사람과 겹치지 않는다.
      await page.evaluate(() => localStorage.setItem('mail-list-width', '320'))
      await page.reload()
      await expect(page.getByTestId('mail-row-10')).toBeVisible()
      await expectListWidth(page, 320, 1)
      for (const id of controls) await expectInside(page.getByTestId(id), list(page))

      const row = page.getByTestId('mail-row-10')
      const sender = page.getByTestId('mail-row-open-10').locator('span').first()
      const date = row.locator('span.shrink-0.text-xs.text-muted-foreground').last()
      const rowBox = (await row.boundingBox())!
      const senderBox = (await sender.boundingBox())!
      const dateBox = (await date.boundingBox())!
      expect(senderBox.x + senderBox.width).toBeLessThanOrEqual(dateBox.x + 1)
      expect(dateBox.x + dateBox.width).toBeLessThanOrEqual(rowBox.x + rowBox.width + 1)

      // 2-1) 동기화 진행률이 긴 상태(본문 보충 중) — 320px 칸에서도 필터 줄의 어떤 요소도 목록 오른쪽 끝을 넘지 않는다.
      await mockApi(page, 'POST', '/api/v1/mail/accounts/1/sync', { fetched: 0, saved: 0 })
      await mockApi(page, 'GET', '/api/v1/mail/accounts/1/sync-status', { phase: 'BODIES', total: 123456789, done: 123456788, running: true })
      await page.getByTestId('mail-sync').click()
      await expect(page.getByTestId('mail-sync-progress')).toBeVisible()
      const listRight = (await list(page).boundingBox())!.x + (await widthOf(list(page)))
      const overflow = await page.getByTestId('mail-filter-line').evaluate((line, right) => {
        return Array.from(line.querySelectorAll('*'))
          .filter((el) => el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().right > right + 1)
          .map((el) => el.getAttribute('data-testid') ?? el.tagName)
      }, listRight)
      expect(overflow).toEqual([])
      // 뒤 단계에 진행률이 남지 않게 동기화를 끝난 상태로 되돌린다.
      await mockApi(page, 'GET', '/api/v1/mail/accounts/1/sync-status', { phase: 'IDLE', total: 0, done: 0, running: false })

      // 3) 창을 1024 로 줄이고 아주 넓은 저장값(900) — 표시는 메일 영역의 60% 로 줄어든다.
      await page.evaluate(() => localStorage.setItem('mail-list-width', '900'))
      await page.setViewportSize({ width: 1024, height: 800 })
      await page.reload()
      await expect(handle(page)).toBeVisible()
      const areaW = await areaWidth(page)
      await expect
        .poll(async () => {
          const w = await widthOf(list(page))
          return w <= areaW * 0.6 + 1 && w >= areaW * 0.6 - 2
        })
        .toBe(true)

      // 4) 390(모바일) — 손잡이가 보이지 않는다.
      await page.setViewportSize({ width: 390, height: 800 })
      await expect(list(page)).toBeVisible()
      await expect(handle(page)).toBeHidden()
    })
  })
})
