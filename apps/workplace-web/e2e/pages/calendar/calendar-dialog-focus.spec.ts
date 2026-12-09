// 캘린더 일정 창 닫힘 초점(WP-2604) — 삭제 확인을 취소하고 돌아온 일정 창을 Esc 로 닫으면 초점이 연 일정 칩으로 돌아간다.
// 실제 브라우저의 초점 이동·복원(Radix 가 언마운트 뒤 늦게 돌려주는 초점 포함)은 jsdom 이 같게 재현하지 못해 E2E(@input).
// 같은 흐름의 payload·화면 전환은 src/pages/calendar/calendarEventDialog.test.tsx 가 지킨다.
import type { Page } from '@playwright/test'

import type { CalendarEvent } from '../../../src/types/calendar'
import { calendarEvent } from '../../factories/calendar.factory'
import { expect, test } from '../../fixtures/auth.fixture'

// GET 만 모킹 — 이 흐름은 삭제를 끝까지 하지 않는다(취소·닫기).
async function stubEvents(page: Page, store: CalendarEvent[]) {
  await page.route(
    (url) => url.pathname.startsWith('/api/v1/calendar/events'),
    (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(store) })
        : route.fallback(),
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
