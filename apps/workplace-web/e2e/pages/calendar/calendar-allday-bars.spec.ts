// 캘린더 주 보기 종일 줄 여러 날 일정 막대의 열 정렬 E2E (WP-3024).
// 브라우저가 필요한 이유(@layout): 막대 겹층이 날짜 열 격자와 픽셀 단위로 맞는지는 jsdom 이 잴 수 없다.
// (긴 제목 막대의 좌우 끝 검증은 calendar.spec.ts 에 있고, 여기서는 날짜 범위별 열 맞춤과 이어짐 표시를 본다.)
import type { Page } from '@playwright/test'

import { calendarEvent } from '../../factories/calendar.factory'
import { mockApi } from '../../fixtures/api-mock'
import { expect, test } from '../../fixtures/auth.fixture'

test.use({ timezoneId: 'Asia/Seoul' })

/** 시각을 2026-06-10(수) 로 고정하고 주어진 일정을 모킹한 뒤 주 보기를 연다. */
async function openWeek(page: Page, events: ReturnType<typeof calendarEvent>[]) {
  await page.clock.setFixedTime(new Date('2026-06-10T03:00:00Z'))
  await mockApi(page, 'GET', '/api/v1/calendar/events', events)
  await page.goto('/calendar')
  await page.getByTestId('calendar-view-week-btn').click()
}

test(
  '주 보기 — 06-09~06-11 종일 일정이 막대 하나로, 왼쪽 끝은 화요일 열 왼쪽·오른쪽 끝은 목요일 열 오른쪽에 맞는다',
  { tag: '@layout' },
  async ({ authenticatedPage: page }) => {
    await openWeek(page, [
      calendarEvent({
        id: 1, allDay: true, title: '사내 워크숍',
        startsAt: '2026-06-09T00:00:00+09:00', endsAt: '2026-06-12T00:00:00+09:00',
      }),
    ])
    const bar = page.getByTestId('calendar-event-1')
    await expect(bar).toHaveCount(1)
    await expect(bar).not.toHaveAttribute('data-continues-before', 'true')
    await expect(bar).not.toHaveAttribute('data-continues-after', 'true')

    // 주는 일요일 시작이라 화요일은 2번째, 목요일은 4번째 열이다.
    const headers = page.getByTestId('calendar-day-header')
    const box = (await bar.boundingBox())!
    const tue = (await headers.nth(2).boundingBox())!
    const thu = (await headers.nth(4).boundingBox())!
    expect(Math.abs(box.x - tue.x), '막대 왼쪽 끝').toBeLessThanOrEqual(3)
    expect(Math.abs(box.x + box.width - (thu.x + thu.width)), '막대 오른쪽 끝').toBeLessThanOrEqual(3)
  },
)

test(
  '주 보기 — 다음 주로 이어지는 06-12~06-16 일정은 금·토 열을 덮고 오른쪽 이어짐 표시가 보인다',
  { tag: '@layout' },
  async ({ authenticatedPage: page }) => {
    await openWeek(page, [
      calendarEvent({
        id: 2, allDay: true, title: '장기 출장',
        startsAt: '2026-06-12T00:00:00+09:00', endsAt: '2026-06-17T00:00:00+09:00',
      }),
    ])
    const bar = page.getByTestId('calendar-event-2')
    await expect(bar).toHaveCount(1)
    await expect(bar).toHaveAttribute('data-continues-after', 'true')
    await expect(bar).not.toHaveAttribute('data-continues-before', 'true')
    await expect(bar.getByText('뒤로 이어짐')).toBeAttached()
    await expect(bar.locator('svg')).toBeVisible()

    // 금(5번째)·토(6번째) 열을 덮고, 오른쪽 끝은 이번 주 마지막 열 끝에서 멈춘다.
    const headers = page.getByTestId('calendar-day-header')
    const box = (await bar.boundingBox())!
    const fri = (await headers.nth(5).boundingBox())!
    const sat = (await headers.nth(6).boundingBox())!
    expect(Math.abs(box.x - fri.x), '막대 왼쪽 끝').toBeLessThanOrEqual(3)
    expect(Math.abs(box.x + box.width - (sat.x + sat.width)), '막대 오른쪽 끝').toBeLessThanOrEqual(3)
  },
)

test(
  '주 보기 — 첫째 줄 막대가 끝나고 둘째 줄 막대만 지나는 날, 하루 일정 칩 2개가 칸의 1번째·3번째 줄에 놓이고 둘째 줄 막대와 겹치지 않는다',
  { tag: '@layout' },
  async ({ authenticatedPage: page }) => {
    // jsdom 은 grid 자동 배치를 못 재서 여기서 본다 — A(06-07~06-09, 첫째 줄)가 끝난 06-10(수)에 B(06-08~06-12, 둘째 줄)만 지난다.
    await openWeek(page, [
      calendarEvent({ id: 11, allDay: true, title: '막대 A', startsAt: '2026-06-07T00:00:00+09:00', endsAt: '2026-06-10T00:00:00+09:00' }),
      calendarEvent({ id: 12, allDay: true, title: '막대 B', startsAt: '2026-06-08T00:00:00+09:00', endsAt: '2026-06-13T00:00:00+09:00' }),
      calendarEvent({ id: 13, allDay: true, title: '하루 1', startsAt: '2026-06-10T00:00:00+09:00', endsAt: '2026-06-11T00:00:00+09:00' }),
      calendarEvent({ id: 14, allDay: true, title: '하루 2', startsAt: '2026-06-10T00:00:00+09:00', endsAt: '2026-06-11T00:00:00+09:00' }),
    ])
    // 수요일은 주의 넷째 열(인덱스 3)
    const cell = page.getByTestId('calendar-allday-cell').nth(3)
    const chip1 = cell.getByTestId('calendar-event-13')
    const chip2 = cell.getByTestId('calendar-event-14')
    await expect(chip1).toBeVisible()
    await expect(chip2).toBeVisible()
    const cellBox = (await cell.boundingBox())!
    const barB = (await page.getByTestId('calendar-event-12').boundingBox())!
    const y1 = (await chip1.boundingBox())!
    const y2 = (await chip2.boundingBox())!
    // 줄 높이 24 + 간격 2 — 1번째 줄은 칸 위 2px, 3번째 줄은 54px (WP-3177)
    expect(Math.abs(y1.y - cellBox.y - 2), '첫 칩 위치').toBeLessThanOrEqual(3)
    expect(Math.abs(y2.y - cellBox.y - 54), '둘째 칩 위치').toBeLessThanOrEqual(3)
    // 둘째 줄 막대와 세로로 겹치지 않는다
    expect(y1.y + y1.height, '첫 칩 아래가 막대 위').toBeLessThanOrEqual(barB.y + 1)
    expect(y2.y, '둘째 칩 위가 막대 아래').toBeGreaterThanOrEqual(barB.y + barB.height - 1)
  },
)
