// 모바일 뒤로가기 히스토리 — 캘린더 일정 상세(?eventId)(WP-208).
// 일정 클릭은 push, 시스템 뒤로가기는 다이얼로그만 닫는다 — 실제 Chromium 세션 히스토리·터치 tap 대표 1건만 남긴다.
// 나머지(ESC·취소·저장 후 닫기·바깥 진입 삭제/회차 수정)는 vitest 로 옮겼다 — src/pages/calendar/calendarEventHistory.test.tsx(「딥링크 실패·ESC 닫기」 describe 포함)
import type { Page } from '@playwright/test'

import type { CalendarEvent } from '../../../src/types/calendar'
import { calendar, calendarEvent } from '../../factories/calendar.factory'
import { mockApi } from '../../fixtures/api-mock'
import { expect, test, toCalendarMonthView } from '../../fixtures/mobile.fixture'

// 실데이터 폭 검증용 긴 제목.
const LONG_TITLE = '분기 경영 실적 리뷰 및 2027년 상반기 신규 사업 투자 우선순위 결정 회의(임원 전원 참석)'

async function stubCalendar(page: Page, events: CalendarEvent[]) {
  await page.clock.setFixedTime(new Date('2026-06-10T10:00:00'))
  await mockApi(page, 'GET', '/api/v1/calendars', [calendar()])
  await page.route((u) => u.pathname.startsWith('/api/v1/calendar/events'), (r) => {
    const req = r.request()
    const m = /\/api\/v1\/calendar\/events\/(\d+)$/.exec(new URL(req.url()).pathname)
    if (req.method() === 'GET' && m) {
      const ev = events.find((e) => e.id === Number(m[1]))
      return ev ? r.fulfill({ json: ev }) : r.fulfill({ status: 404, json: { message: '없음' } })
    }
    if (req.method() === 'GET') return r.fulfill({ json: events })
    return r.fallback()
  })
}

// 모바일 기본 보기(목록, WP-136)가 아닌 월 보기로 바꿔 둔다(toCalendarMonthView) — 다이얼로그를 닫은 뒤에도 그 보기가 남아 있는지로
// "리마운트 없이 캘린더에 남았다"를 확인한다(기본 보기를 쓰면 리마운트돼도 같은 화면이라 구분되지 않는다).

test('일정 클릭 → goBack 은 다이얼로그만 닫고 캘린더에 남는다 — 취소도 같은 결과', { tag: '@platform' }, async ({ authenticatedPage: page }) => {
  await stubCalendar(page, [calendarEvent({ id: 42, title: LONG_TITLE, startsAt: '2026-06-11T01:00:00Z', endsAt: '2026-06-11T02:00:00Z' })])
  await page.goto('/calendar')
  await toCalendarMonthView(page)
  await page.getByTestId('calendar-event-42').tap()
  const dialog = page.getByTestId('calendar-event-dialog')
  await expect(dialog).toBeVisible()
  await expect(page).toHaveURL(/\/calendar\?eventId=42$/)

  await page.goBack()
  await expect(page).toHaveURL(/\/calendar$/)
  await expect(dialog).toBeHidden()
  // 같은 라우트라 리마운트가 없어 고른 보기(월)가 유지된다.
  await expect(page.getByTestId('calendar-view-month')).toBeVisible()

  await page.getByTestId('calendar-event-42').tap()
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: '취소' }).tap()
  await expect(page).toHaveURL(/\/calendar$/)
  await expect(dialog).toBeHidden()
})
