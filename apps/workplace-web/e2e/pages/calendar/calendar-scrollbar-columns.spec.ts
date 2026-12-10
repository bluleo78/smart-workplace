// 캘린더 주·작업주·일 보기 스크롤 막대 열 정렬 E2E (WP-2664).
// 브라우저가 필요한 이유(@layout): 스크롤 막대가 차지하는 폭과 그에 따른 열의 실제 위치·폭은 jsdom 에서 계산되지 않는다.
// 시간 그리드만 스크롤 컨테이너라 막대가 자리를 차지하면 그 열만 좁아져 날짜 헤더·종일 칸과 열 경계가 어긋났다.
import type { Page } from '@playwright/test'

import { calendarEvent } from '../../factories/calendar.factory'
import { mockApi } from '../../fixtures/api-mock'
import { expect, test } from '../../fixtures/auth.fixture'
import { stableBox } from '../../fixtures/wait'

// 헤드리스 기본 인자 --hide-scrollbars 를 빼 스크롤 막대가 자리를 차지하게 한다.
test.use({
  timezoneId: 'Asia/Seoul',
  viewport: { width: 1440, height: 900 },
  launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] },
})

/** 일정 목록 조회(GET)를 막아 종일 일정 3개를 돌려준다. */
async function stubEvents(page: Page) {
  // 같은 날(수요일 2026-06-10) 종일 일정 3개 — 종일 줄이 높아져도 마지막 칩이 칸 안에 들어오는지 본다.
  const events = [1, 2, 3].map((id) =>
    calendarEvent({
      id,
      title: `종일 일정 ${id}`,
      allDay: true,
      startsAt: '2026-06-10T00:00:00+09:00',
      endsAt: '2026-06-11T00:00:00+09:00',
    }),
  )
  await mockApi(page, 'GET', '/api/v1/calendar/events', events)
}

// [보기, 열 수, 수요일(2026-06-10) 열 번호]
for (const [view, cols, wedIdx] of [
  ['week', 7, 3],
  ['workweek', 5, 2],
  ['day', 1, 0],
] as const) {
  test(
    `${view} 보기 — 스크롤 막대가 공간을 차지해도 날짜 헤더·종일 칸·시간 칸 열 경계가 1px 이내로 맞는다`,
    { tag: '@layout' },
    async ({ authenticatedPage: page }) => {
      await page.clock.setFixedTime(new Date('2026-06-10T03:00:00Z'))
      await stubEvents(page)

      await page.goto('/calendar')
      // 맥 헤드리스는 오버레이 스크롤 막대(폭 0)라, 막대가 자리를 차지하는 환경을 CSS 로 만든다.
      // 운영은 thin 이지만 어긋남은 막대 폭이 얼마든 생기므로 12px 로 고정해 뚜렷하게 본다.
      await page.addStyleTag({
        content:
          '*{scrollbar-width:auto !important;scrollbar-color:auto !important}*::-webkit-scrollbar{width:12px;height:12px}*::-webkit-scrollbar-thumb{background:#999}',
      })
      await page.getByTestId(`calendar-view-${view}-btn`).click()

      const headers = page.getByTestId('calendar-day-header')
      const cells = page.getByTestId('calendar-allday-cell')
      const columns = page.getByTestId('calendar-day-column')
      await expect(headers).toHaveCount(cols)
      await expect(cells).toHaveCount(cols)
      await expect(columns).toHaveCount(cols)

      // 전제: 시간 그리드(첫 날짜 열의 부모)에 스크롤 막대 자리가 실제로 있어야 테스트가 거짓 통과하지 않는다.
      const scrollbarWidth = await columns
        .first()
        .evaluate((el) => {
          const grid = el.parentElement as HTMLElement
          return grid.offsetWidth - grid.clientWidth
        })
      expect(scrollbarWidth, '시간 그리드 스크롤 막대 폭').toBeGreaterThan(0)

      for (let i = 0; i < cols; i++) {
        const h = await stableBox(headers.nth(i), `${i}번째 날짜 헤더`)
        const c = await stableBox(cells.nth(i), `${i}번째 종일 칸`)
        const g = await stableBox(columns.nth(i), `${i}번째 시간 칸`)
        expect(Math.abs(c.x - h.x), `${i}번째 종일 칸 왼쪽`).toBeLessThanOrEqual(1)
        expect(Math.abs(g.x - h.x), `${i}번째 시간 칸 왼쪽`).toBeLessThanOrEqual(1)
        expect(Math.abs(c.x + c.width - (h.x + h.width)), `${i}번째 종일 칸 오른쪽`).toBeLessThanOrEqual(1)
        expect(Math.abs(g.x + g.width - (h.x + h.width)), `${i}번째 시간 칸 오른쪽`).toBeLessThanOrEqual(1)
      }

      // 종일 일정이 여러 개여도 마지막 칩이 해당 날 종일 칸 안에 들어간다.
      const chip = await stableBox(page.getByTestId('calendar-event-3').first(), '마지막 종일 칩')
      const cell = await stableBox(cells.nth(wedIdx), '수요일 종일 칸')
      expect(chip.x).toBeGreaterThanOrEqual(cell.x - 0.5)
      expect(chip.y).toBeGreaterThanOrEqual(cell.y - 0.5)
      expect(chip.x + chip.width).toBeLessThanOrEqual(cell.x + cell.width + 0.5)
      expect(chip.y + chip.height).toBeLessThanOrEqual(cell.y + cell.height + 0.5)
      // boundingBox 는 overflow 로 잘린 부분도 그대로 재므로, 잘림은 종일 줄(overflow-hidden, WP-2664)의 넘침 여부로 본다 —
      // 줄이 칩 높이만큼 늘어나 넘치는 내용이 없어야 한다.
      const overflow = await cells.first().evaluate((el) => {
        const row = el.parentElement as HTMLElement
        return { y: row.scrollHeight - row.clientHeight, x: row.scrollWidth - row.clientWidth }
      })
      expect(overflow, '종일 줄 넘침(잘린 내용)').toEqual({ y: 0, x: 0 })
    },
  )
}
