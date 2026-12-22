// 일정 창 참석자 빈 시간 E2E — 390px 에서 펼친 막대가 창 폭을 넘치지 않는다(@layout). 요청 파라미터·이름 행은 AttendeeFreeBusy.test.tsx(MSW)가 본다. (WP-3171)
import type { Page } from '@playwright/test'

import type { MemberSummary } from '../../../src/types/member'
import { mockApi } from '../../fixtures/api-mock'
import { expect, test } from '../../fixtures/auth.fixture'

/** 참석자로 넣을 사람 한 명(나=id 1 이 아님) */
const PERSON: MemberSummary = {
  userId: 2, username: 'user2', name: '홍길동', email: 'user2@t.local', title: null,
  kind: 'HUMAN', active: true, membershipRole: null, membershipStatus: null,
}

/**
 * 새 일정 창을 열고 참석자 한 명을 넣은 뒤 빈 시간 줄을 펼친다.
 * 고정 시각(2026-06-10 수) 기준이라 새 일정은 그날 지금 시각부터 열린다. 홍길동은 09:00–10:00 바쁨으로 모킹한다.
 */
async function openFreeBusyPanel(page: Page) {
  await page.clock.setFixedTime(new Date('2026-06-10T03:00:00Z'))
  await mockApi(page, 'GET', '/api/v1/calendar/events', [])
  await mockApi(page, 'GET', '/api/v1/calendar/holidays', [])
  await mockApi(page, 'GET', '/api/v1/calendar/company-holidays', [])
  await mockApi(page, 'GET', '/api/v1/members', { content: [PERSON], page: 0, size: 20, totalElements: 1, totalPages: 1 })
  await mockApi(
    page,
    'GET',
    '/api/v1/calendar/free-busy',
    {
      users: [
        {
          userId: 2,
          username: 'user2',
          name: '홍길동',
          busy: [{ start: '2026-06-10T09:00:00+09:00', end: '2026-06-10T10:00:00+09:00', kind: 'BUSY' }],
        },
      ],
    },
  )

  await page.goto('/calendar?new=true')
  await page.getByTestId('attendee-add-btn').click()
  await page.getByTestId('attendee-picker-person-2').click()
  await expect(page.getByTestId('attendee-selected-2')).toBeVisible()
  // 고르기 창이 열려 있으면 줄이 가려질 수 있어 Escape 로 닫는다
  await page.keyboard.press('Escape')

  const toggle = page.getByTestId('calendar-freebusy-toggle')
  await expect(toggle).toContainText('참석자 빈 시간')
  await toggle.click()
  const panel = page.getByTestId('calendar-freebusy-panel')
  await expect(panel).toBeVisible()
  return { panel }
}

test(
  '모바일 390px — 펼친 참석자 빈 시간 막대가 창 폭을 넘치지 않고 가로 스크롤이 없다(WP-3171)',
  { tag: '@layout' },
  async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    const { panel } = await openFreeBusyPanel(page)

    // 패널 자신이 제 칸을 넘지 않는다
    const panelOverflow = await panel.evaluate((el) => el.scrollWidth - el.clientWidth)
    expect(panelOverflow).toBeLessThanOrEqual(0)
    // 다이얼로그 본문(스크롤 영역)에도 가로 스크롤이 없다 — 가장 가까운 스크롤 조상까지 올라가며 본다
    const dialogOverflow = await panel.evaluate((el) => {
      let node: Element | null = el
      let worst = 0
      while (node && node.getAttribute('data-testid') !== 'calendar-event-dialog') {
        worst = Math.max(worst, node.scrollWidth - node.clientWidth)
        node = node.parentElement
      }
      if (node) worst = Math.max(worst, node.scrollWidth - node.clientWidth)
      return worst
    })
    expect(dialogOverflow).toBeLessThanOrEqual(0)
    // 패널의 오른쪽 끝이 화면 안이다
    const box = await panel.boundingBox()
    expect(box).not.toBeNull()
    expect(box!.x + box!.width).toBeLessThanOrEqual(390)
  },
)
