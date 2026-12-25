// 캘린더 일정 창 닫힘 초점(WP-2604) — 삭제 확인을 취소하고 돌아온 일정 창을 Esc 로 닫으면 초점이 연 일정 칩으로 돌아간다.
// 실제 브라우저의 초점 이동·복원(Radix 가 언마운트 뒤 늦게 돌려주는 초점 포함)은 jsdom 이 같게 재현하지 못해 E2E(@input).
// 같은 흐름의 payload·화면 전환은 src/pages/calendar/calendarEventDialog.test.tsx 가 지킨다.
import type { Page } from '@playwright/test'

import type { CalendarEvent } from '../../../src/types/calendar'
import { calendarEvent } from '../../factories/calendar.factory'
import { restoreAnimations } from '../../fixtures/animations'
import { expect, test } from '../../fixtures/auth.fixture'
import { gate } from '../../fixtures/wait'

// GET 은 store 를 돌려주고, DELETE 는 store 에서 그 일정을 빼 204 로 답한다(WP-2606 — 삭제 뒤 목록 재조회가 칩을 뺀다). 그 밖은 통과.
async function stubEvents(page: Page, store: CalendarEvent[]) {
  await page.route(
    (url) => url.pathname.startsWith('/api/v1/calendar/events'),
    (route) => {
      const method = route.request().method()
      if (method === 'GET') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(store) })
      if (method === 'DELETE') {
        const id = Number(new URL(route.request().url()).pathname.split('/').pop())
        const at = store.findIndex((ev) => ev.id === id)
        if (at >= 0) store.splice(at, 1)
        return route.fulfill({ status: 204 })
      }
      return route.fallback()
    },
  )
}

test('일정 → 삭제 → 확인창 취소 → Esc 로 닫으면 초점이 일정 칩으로 돌아가고, 다시 삭제해도 확인창에서 초점을 빼지 않는다 (WP-2604)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  await page.clock.setFixedTime(new Date('2026-06-10T03:00:00Z'))
  await stubEvents(page, [calendarEvent()])
  await page.goto('/calendar')

  // 키보드로 칩을 열어 연 요소가 초점 칩이 되게 한다.
  const chip = page.getByTestId('calendar-event-1').first()
  await chip.focus()
  await page.keyboard.press('Enter')
  const dialog = page.getByTestId('calendar-event-dialog')
  await expect(dialog).toBeVisible()

  // 삭제 → 확인창 → 취소: 일정 창이 숨었다 다시 뜬다.
  await page.getByTestId('calendar-form-delete').click()
  const confirm = page.getByTestId('calendar-confirm-delete-dialog')
  await expect(confirm).toBeVisible()
  await page.getByTestId('calendar-confirm-delete-cancel').click()
  await expect(confirm).toBeHidden()
  await expect(dialog).toBeVisible()

  // 다시 삭제 — 숨기는 창의 닫힘 초점이 늦게 돌아도 떠 있는 확인창 안에 초점이 머문다.
  await page.getByTestId('calendar-form-delete').click()
  await expect(confirm).toBeVisible()
  await expect(page.getByTestId('calendar-confirm-delete-cancel')).toBeFocused()
  await page.getByTestId('calendar-confirm-delete-cancel').click()
  await expect(dialog).toBeVisible()

  // Esc 로 닫으면 초점은 칩 — body 가 아니다.
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(chip).toBeFocused()
})

// WP-2606 — 삭제 확인에서 「삭제」가 성공하면 일정 창은 이미 숨은 채, 확인창도 성공 전에 닫혀 초점이 body 로 떨어졌다.
// 연 칩은 삭제로 사라지니 그 칩이 있던 날짜 칸이 초점을 받는다.
test('일정 → 삭제 → 확인창 「삭제」가 성공하면 초점이 body 가 아니라 그 칩이 있던 날짜 칸으로 간다 (WP-2606)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  await page.clock.setFixedTime(new Date('2026-06-10T03:00:00Z'))
  await stubEvents(page, [calendarEvent()])
  await page.goto('/calendar')

  const chip = page.getByTestId('calendar-event-1').first()
  const cell = page.locator('[role="gridcell"]', { has: chip })
  const cellTestId = await cell.getAttribute('data-testid')
  await chip.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('calendar-event-dialog')).toBeVisible()

  await page.getByTestId('calendar-form-delete').click()
  await page.getByTestId('calendar-confirm-delete-confirm').click()

  // 삭제되어 칩이 사라지고 창도 닫힌다 — 초점은 그 날짜 칸.
  await expect(page.getByTestId('calendar-event-1')).toHaveCount(0)
  await expect(page.getByTestId('calendar-event-dialog')).toBeHidden()
  await expect(page.getByTestId(cellTestId!)).toBeFocused()
})

// WP-2874 — 확인창 「삭제」 뒤 목록 재조회가 확인창 퇴장 애니메이션이 끝나기 전에 오면, 재조회 효과가 「초점이 이미 확인 단추에 있다」며
// 초점 복귀 기억을 비워 확인창이 사라진 뒤 초점이 body 로 떨어졌다. 픽스처의 애니메이션 끄기 스타일을 걷고 닫히는 확인창에만 퇴장 애니메이션을 넣어 그 순서를 만든다.
test('확인창 퇴장 애니메이션보다 목록 재조회가 먼저 와도 삭제 뒤 초점이 body 가 아니라 날짜 칸으로 간다 (WP-2874)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  await page.clock.setFixedTime(new Date('2026-06-10T03:00:00Z'))
  await stubEvents(page, [calendarEvent()])
  await page.goto('/calendar')

  const chip = page.getByTestId('calendar-event-1').first()
  const cell = page.locator('[role="gridcell"]', { has: chip })
  const cellTestId = await cell.getAttribute('data-testid')
  await chip.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('calendar-event-dialog')).toBeVisible()
  await page.getByTestId('calendar-form-delete').click()
  await expect(page.getByTestId('calendar-confirm-delete-dialog')).toBeVisible()

  // 확인창 퇴장 애니메이션을 1.5초로 늘린다 — 재조회 응답(즉시)이 확인창 언마운트보다 먼저 도착한다.
  await restoreAnimations(page)
  await page.addStyleTag({
    content: '[data-testid="calendar-confirm-delete-dialog"][data-state="closed"] { animation-duration: 1.5s !important; }',
  })
  await page.getByTestId('calendar-confirm-delete-confirm').click()

  await expect(page.getByTestId('calendar-confirm-delete-dialog')).toBeHidden({ timeout: 10_000 })
  await expect(page.getByTestId(cellTestId!)).toBeFocused()
})

// WP-3566 — 태그 지우기 확인 뒤 지운 행과 함께 초점이 body 로 사라졌다. 응답이 확인창 퇴장 애니메이션보다 먼저·늦게 오는 두 순서를 실제 브라우저로 본다.
for (const late of [false, true]) {
  test(`태그를 키보드로 지우면 초점이 다음 태그의 ⋯ 로 간다 — 응답이 확인창 닫힘보다 ${late ? '늦음' : '빠름'} (WP-3566)`, { tag: '@input' }, async ({ authenticatedPage: page }) => {
    let tags = [1, 2].map((id) => ({ id, name: `태그 ${id}`, color: 'pink', eventCount: 0, hasFeed: false, fromOutlook: false }))
    let respond = () => {}
    const gate = new Promise<void>((resolve) => { respond = resolve })
    await stubEvents(page, [])
    await page.route(
      (url) => url.pathname.startsWith('/api/v1/calendar/tags'),
      async (route) => {
        if (route.request().method() !== 'DELETE') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(tags) })
        if (late) await gate
        tags = tags.filter((t) => t.id !== 1)
        return route.fulfill({ status: 204 })
      },
    )
    await page.goto('/calendar')

    await page.getByTestId('calendar-tag-menu-1').focus()
    await page.keyboard.press('Enter')
    await page.getByTestId('calendar-tag-delete-1').press('Enter')
    const confirm = page.getByTestId('calendar-tag-delete-confirm')
    await expect(confirm).toBeVisible()
    if (!late) {
      await restoreAnimations(page)
      await page.addStyleTag({
        content: '[data-testid="calendar-tag-delete-confirm"][data-state="closed"] { animation-duration: 1.5s !important; }',
      })
    }
    await page.getByTestId('calendar-tag-delete-submit').press('Enter')
    await expect(confirm).toBeHidden({ timeout: 10_000 })
    if (late) {
      await expect(page.getByTestId('calendar-tag-menu-1')).toBeFocused()
      respond()
    }
    await expect(page.getByTestId('calendar-tag-item-1')).toHaveCount(0)
    await expect(page.getByTestId('calendar-tag-menu-2')).toBeFocused()
  })
}

// WP-3559 — 단일 일정을 반복으로 바꿔 저장하면 저장 응답이 캐시에서 첫 회차 모양으로 바뀌어 연 칩이 창보다 먼저 DOM 에서 빠지고,
// 초점이 body 로 떨어졌다. PATCH 는 요청 본문을 합쳐 새 버전으로 답하고, 그 뒤 목록은 첫 회차 모양을 release 를 부를 때까지 붙들었다 준다.
// 회차 표기는 캐시가 만드는 것(2026-06-10T01:00Z)과 다르게 초까지 적어, 재조회에서 칩이 한 번 더 바뀌게 한다.
const CACHED_CHIP = 'calendar-event-1-2026-06-10T01:00Z'
const REFETCHED_CHIP = 'calendar-event-1-2026-06-10T01:00:00Z'

async function openAndChooseDaily(page: Page) {
  await page.clock.setFixedTime(new Date('2026-06-10T03:00:00Z'))
  let saved: CalendarEvent | null = null
  const held = gate()
  await page.route(
    (url) => url.pathname === '/api/v1/calendar/events' || url.pathname === '/api/v1/calendar/events/1',
    async (route) => {
      const method = route.request().method()
      const isList = new URL(route.request().url()).pathname === '/api/v1/calendar/events'
      if (method === 'PATCH') {
        saved = calendarEvent({ ...route.request().postDataJSON(), id: 1, updatedAt: '2026-06-10T03:00:00Z' })
        return route.fulfill({ json: saved })
      }
      if (method !== 'GET') return route.fallback()
      if (!isList) return route.fulfill({ json: saved ?? calendarEvent() })
      if (!saved) return route.fulfill({ json: [calendarEvent()] })
      await held.p
      return route.fulfill({ json: [{ ...saved, masterEventId: 1, occurrenceDate: '2026-06-10T01:00:00Z' }] })
    },
  )
  await page.goto('/calendar')

  const chip = page.getByTestId('calendar-event-1').first()
  await chip.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('calendar-event-dialog')).toBeVisible()
  await page.getByTestId('calendar-form-recurrence-freq').click()
  await page.getByRole('option', { name: '매일' }).click()
  return held.release
}

test('단일 일정을 반복으로 바꿔 저장하면 초점이 body 가 아니라 첫 회차 칩에 있고, 늦은 재조회 뒤에도 남는다 (WP-3559)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  const release = await openAndChooseDaily(page)
  await page.getByTestId('calendar-form-submit').click()

  await expect(page.getByTestId('calendar-event-dialog')).toBeHidden()
  await expect(page.getByTestId(CACHED_CHIP)).toBeFocused()

  release()
  await expect(page.getByTestId(CACHED_CHIP)).toHaveCount(0)
  await expect(page.getByTestId(REFETCHED_CHIP)).toBeFocused()
})

// 재조회가 일정 창 퇴장 애니메이션 중에 오면, 그 효과가 「초점이 이미 창 안에 있다」며 복귀 기억을 비우지 않아야 한다.
test('일정 창 퇴장 애니메이션보다 재조회가 먼저 와도 반복으로 바꿔 저장한 뒤 초점이 첫 회차 칩으로 간다 (WP-3559)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  const release = await openAndChooseDaily(page)
  release()
  await restoreAnimations(page)
  await page.addStyleTag({
    content: '[data-testid="calendar-event-dialog"][data-state="closed"] { animation-duration: 1.5s !important; }',
  })
  // 제목 칸에서 Enter 로 저장한다 — 저장 단추는 누르면 꺼져 초점이 창 밖으로 먼저 나가므로 「초점이 창 안에 있는 채 닫히는」 상황이 되지 않는다.
  await page.getByTestId('calendar-form-title').press('Enter')

  await expect(page.getByTestId('calendar-event-dialog')).toBeHidden({ timeout: 10_000 })
  await expect(page.getByTestId(REFETCHED_CHIP)).toBeFocused()
})

// WP-3559 리뷰 후속 — 단일 일정의 날짜를 옮겨 저장하면 칩이 다른 칸에 새로 그려져 초점이 body 로 떨어졌다.
// PATCH 는 요청 본문을 합쳐 새 버전으로 답하고, 그 뒤 목록은 release 를 부를 때까지 붙들었다 준다. start·end 는 폼에 넣을 값(현지 시각, 종일이면 날짜).
async function openAndMove(page: Page, { start, end, view = 'month', opened = calendarEvent(), others = [] }: { start: string; end: string; view?: string; opened?: CalendarEvent; others?: CalendarEvent[] }) {
  await page.clock.setFixedTime(new Date('2026-06-10T03:00:00Z'))
  let saved: CalendarEvent | null = null
  const held = gate()
  await page.route(
    (url) => url.pathname === '/api/v1/calendar/events' || url.pathname === '/api/v1/calendar/events/1',
    async (route) => {
      const method = route.request().method()
      const isList = new URL(route.request().url()).pathname === '/api/v1/calendar/events'
      if (method === 'PATCH') {
        saved = calendarEvent({ ...opened, ...route.request().postDataJSON(), id: 1, updatedAt: '2026-06-10T03:00:00Z' })
        return route.fulfill({ json: saved })
      }
      if (method !== 'GET') return route.fallback()
      if (!isList) return route.fulfill({ json: saved ?? opened })
      if (!saved) return route.fulfill({ json: [opened] })
      await held.p
      // 서버는 요청한 기간에 걸치는 일정만 준다 — 화면 밖 달로 옮긴 일정은 목록에 없다.
      const to = new URL(route.request().url()).searchParams.get('to')
      // 제목을 다르게 줘 재조회가 화면에 그려진 때를 테스트가 알 수 있게 한다. 옮긴 일정이 화면 밖이면 others(재조회에만 있는 일정)로 안다.
      return route.fulfill({ json: to && new Date(saved.startsAt) >= new Date(to) ? others : [{ ...saved, title: '재조회한 회의' }, ...others] })
    },
  )
  await page.goto('/calendar')
  await page.getByTestId(`calendar-view-${view}-btn`).click()
  await expect(page.getByTestId(`calendar-view-${view}`)).toBeVisible()

  const chip = page.getByTestId('calendar-event-1').first()
  await chip.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('calendar-event-dialog')).toBeVisible()
  await page.getByTestId('calendar-form-start').fill(start)
  await page.getByTestId('calendar-form-end').fill(end)
  await page.getByTestId('calendar-form-submit').click()
  await expect(page.getByTestId('calendar-event-dialog')).toBeHidden()
  return held.release
}

test('단일 일정의 날짜를 옮겨 저장하면 초점이 옮겨 간 칸의 칩에 있고, 늦은 재조회 뒤에도 남는다 (WP-3559)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  const release = await openAndMove(page, { start: '2026-06-17T10:00', end: '2026-06-17T11:00' })
  const moved = page.getByTestId('calendar-cell-2026-06-17').getByTestId('calendar-event-1')
  await expect(moved).toBeFocused()

  release()
  await expect(moved).toContainText('재조회한 회의')
  await expect(moved).toBeFocused()
})

test('단일 일정을 화면에 없는 달로 옮겨 저장하면 초점이 원래 날짜 칸으로 간다 (WP-3559)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  const release = await openAndMove(page, { start: '2026-09-17T10:00', end: '2026-09-17T11:00' })
  release()
  await expect(page.getByTestId('calendar-event-1')).toHaveCount(0)
  await expect(page.getByTestId('calendar-cell-2026-06-10')).toBeFocused()
})

test('주 보기에서 보이지 않는 시각으로 옮겨 저장하면 초점을 받은 칩이 화면에 보인다 (WP-3559)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  await openAndMove(page, { view: 'week', start: '2026-06-12T22:00', end: '2026-06-12T23:00' })
  const moved = page.getByTestId('calendar-event-1')
  await expect(moved).toBeFocused()
  await expect(moved).toBeInViewport()
})

// 주 보기의 여러 날 종일 막대를 하루로 줄이면 막대 대신 날짜 칸에 칩이 새로 생긴다. 막대의 연 칸은 첫날(6/9, WP-3611)이라,
// 첫날로 줄이면 연 칸 안의 새 칩을, 다른 날로 줄이면 연 칸 밖의 새 칩을 찾는지 본다.
for (const { day, where } of [
  { day: '2026-06-09', where: '막대 첫날' },
  { day: '2026-06-10', where: '다른 날' },
]) {
  test(`주 보기의 여러 날 종일 막대를 ${where} 하루로 줄여 저장하면 초점이 새 칩에 있다 (WP-3559)`, { tag: '@input' }, async ({ authenticatedPage: page }) => {
    const opened = calendarEvent({ allDay: true, startsAt: '2026-06-08T15:00:00Z', endsAt: '2026-06-11T15:00:00Z' })
    await openAndMove(page, { view: 'week', opened, start: day, end: day })
    await expect(page.getByTestId('calendar-allday-bars')).toHaveCount(0)
    await expect(page.locator(`[data-move-kind="day"][data-move-day="${day}"]`).getByTestId('calendar-event-1')).toBeFocused()
  })
}

// WP-3611 — 여러 날 종일 막대는 날짜 칸 밖 겹층이라 삭제하거나 보이는 주 밖으로 옮기면 초점이 body 로 떨어졌다.
// 막대가 덮던 첫 보이는 날(6/9~6/11 일정이면 6/9)의 종일 칸이 초점을 받아야 한다.
const multiDayEvent = () => calendarEvent({ allDay: true, startsAt: '2026-06-08T15:00:00Z', endsAt: '2026-06-11T15:00:00Z' })
const FIRST_DAY_CELL = '[data-move-kind="day"][data-move-day="2026-06-09"]'

test('주 보기의 여러 날 종일 막대를 보이는 주 밖으로 옮겨 저장하면 초점이 막대가 있던 날짜 칸에 있고, 늦은 재조회 뒤에도 남는다 (WP-3611)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  const release = await openAndMove(page, { view: 'week', opened: multiDayEvent(), start: '2026-06-23', end: '2026-06-25', others: [calendarEvent({ id: 2 })] })
  const cell = page.locator(FIRST_DAY_CELL)
  await expect(page.getByTestId('calendar-event-1')).toHaveCount(0)
  await expect(cell).toBeFocused()

  release()
  await expect(page.getByTestId('calendar-event-2')).toBeVisible()
  await expect(cell).toBeFocused()
})

test('주 보기의 여러 날 종일 막대를 같은 주 안에서 옮겨 저장하면 초점이 막대에 남는다 (WP-3611)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  const release = await openAndMove(page, { view: 'week', opened: multiDayEvent(), start: '2026-06-10', end: '2026-06-12' })
  const bar = page.getByTestId('calendar-event-1')
  await expect(bar).toBeFocused()

  release()
  await expect(bar).toContainText('재조회한 회의')
  await expect(bar).toBeFocused()
})

test('주 보기의 여러 날 종일 막대를 삭제하면 초점이 막대가 있던 날짜 칸에 있고, 재조회 뒤에도 남는다 (WP-3611)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  await page.clock.setFixedTime(new Date('2026-06-10T03:00:00Z'))
  await stubEvents(page, [multiDayEvent()])
  await page.goto('/calendar')
  await page.getByTestId('calendar-view-week-btn').click()
  await expect(page.getByTestId('calendar-view-week')).toBeVisible()

  const bar = page.getByTestId('calendar-event-1')
  await bar.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('calendar-event-dialog')).toBeVisible()

  await page.getByTestId('calendar-form-delete').click()
  const refetched = page.waitForResponse((res) => res.request().method() === 'GET' && new URL(res.url()).pathname === '/api/v1/calendar/events')
  await page.getByTestId('calendar-confirm-delete-confirm').click()
  await refetched

  await expect(bar).toHaveCount(0)
  await expect(page.getByTestId('calendar-event-dialog')).toBeHidden()
  await expect(page.locator(FIRST_DAY_CELL)).toBeFocused()
})
