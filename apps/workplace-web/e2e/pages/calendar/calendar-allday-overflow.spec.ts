// 캘린더 주·작업주·일 보기 종일 칸 「최대 3줄」 E2E (WP-2669).
// 브라우저가 필요한 이유(@layout): 종일 줄이 시간 그리드의 보이는 높이를 얼마나 남기는지는 jsdom 이 잴 수 없다.
// 종일 일정이 많으면 종일 줄이 끝없이 커져 시간 그리드가 밀려나던 것을, 칸마다 칩 2개 + 「+N」 으로 묶어 막는다.
import type { Page } from '@playwright/test'

import { calendarEvent } from '../../factories/calendar.factory'
import { mockApi } from '../../fixtures/api-mock'
import { expect, test } from '../../fixtures/auth.fixture'
import { stableBox } from '../../fixtures/wait'

test.use({ timezoneId: 'Asia/Seoul' })

/** 수요일(2026-06-10) 하루에 종일 일정 count 개를 모킹한다. */
async function stubAllDay(page: Page, count: number) {
  await page.clock.setFixedTime(new Date('2026-06-10T03:00:00Z'))
  const events = Array.from({ length: count }, (_, i) =>
    calendarEvent({
      id: i + 1,
      title: `종일 일정 ${i + 1}`,
      allDay: true,
      startsAt: '2026-06-10T00:00:00+09:00',
      endsAt: '2026-06-11T00:00:00+09:00',
    }),
  )
  await mockApi(page, 'GET', '/api/v1/calendar/events', events)
}

/** 시간 그리드(스크롤 요소)의 보이는 높이와 스크롤 가능 여부. */
async function gridMetrics(page: Page) {
  return page.getByTestId('calendar-day-column').first().evaluate((el) => {
    const grid = el.parentElement as HTMLElement
    return { visible: grid.clientHeight, scrollable: grid.scrollHeight > grid.clientHeight }
  })
}

test(
  '주 보기 — 종일 일정 20개여도 칩 2개와 「+18」만 보이고 시간 그리드가 550px 이상 남아 스크롤된다',
  { tag: '@layout' },
  async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await stubAllDay(page, 20)
    await page.goto('/calendar')
    await page.getByTestId('calendar-view-week-btn').click()

    const cell = page.getByTestId('calendar-allday-cell').nth(3)
    await expect(cell.locator('[data-testid^="calendar-event-"]')).toHaveCount(2)
    await expect(cell.getByTestId('calendar-more-2026-06-10')).toHaveText('+18')
    await stableBox(cell, '수요일 종일 칸')

    await expect.poll(async () => (await gridMetrics(page)).visible).toBeGreaterThanOrEqual(550)
    expect((await gridMetrics(page)).scrollable).toBe(true)
  },
)

test(
  '일 보기 모바일(390px) — 종일 일정 20개여도 시간 그리드가 보이고 세로로 스크롤된다',
  { tag: '@layout' },
  async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await stubAllDay(page, 20)
    await page.goto('/calendar')
    // 모바일은 보기 전환 버튼 대신 네이티브 select 를 쓴다.
    await page.getByTestId('calendar-view-select').selectOption('day')

    const cell = page.getByTestId('calendar-allday-cell').first()
    await expect(cell.locator('[data-testid^="calendar-event-"]')).toHaveCount(2)
    await expect(cell.getByTestId('calendar-more-2026-06-10')).toHaveText('+18')

    await expect.poll(async () => (await gridMetrics(page)).visible).toBeGreaterThanOrEqual(400)
    expect((await gridMetrics(page)).scrollable).toBe(true)
  },
)
