// 알림 인박스(앱 레일 종) E2E — 화면 배선(@wiring)과 알림에서 다른 화면으로 넘어가 그 화면이 열리는 흐름(@flow)만 남긴다.
// 목록 문구·에이전트 배지·빈 상태·「모두 읽음」 활성/요청·행 클릭의 읽음 요청과 이동 주소·다음 페이지 이어 붙이기는
// 화면 컴포넌트 테스트 src/components/layout/appRail.test.tsx 가, 없는 일정 딥링크 안내는
// src/pages/calendar/calendarEventHistory.test.tsx 의 「딥링크 실패·ESC 닫기」 describe 가 지킨다(WP-971).
import { mockApi } from '../fixtures/api-mock'
import { mockAgentWorkDetail } from '../fixtures/issue-detail-mock'
import { expect, test } from '../fixtures/auth.fixture'
import type { NotificationResponse } from '../../src/types/notification'

// 알림 1건 팩토리.
function notif(over: Partial<NotificationResponse> = {}): NotificationResponse {
  return {
    id: 1,
    type: 'COMMENTED',
    actorId: 9,
    actorName: 'AI 동료',
    actorKind: 'AGENT',
    issueId: 7,
    projectKey: 'WP',
    issueNumber: 3,
    issueTitle: '리팩터링',
    commentId: 55,
    eventId: null,
    eventTitle: null,
    eventStartsAt: null,
    read: false,
    createdAt: new Date().toISOString(),
    ...over,
  }
}

test('안읽음 배지가 카운트를 렌더한다', { tag: ['@wiring', '@smoke'] }, async ({ authenticatedPage: page }) => {
  await mockApi(page, 'GET', '/api/v1/notifications/unread-count', { count: 3 })
  await page.goto('/')
  await expect(page.getByTestId('inbox-badge')).toHaveText('3')
})

// #659 — 캘린더 알림 클릭 시 고정 '/calendar' 대신 eventId 딥링크로 이동 + 해당 일정 상세 모달 자동 오픈.
test('REMINDER 알림은 일정 정보를 렌더하고 클릭 시 해당 일정 상세로 딥링크된다 (#659)', { tag: '@flow' }, async ({
  authenticatedPage: page,
}) => {
  await mockApi(page, 'GET', '/api/v1/notifications/unread-count', { count: 1 })
  await mockApi(page, 'GET', '/api/v1/notifications', [
    notif({
      id: 2,
      type: 'REMINDER',
      actorId: null,
      actorName: null,
      actorKind: null,
      commentId: null,
      eventId: 5,
      eventTitle: '팀 회의',
      eventStartsAt: '2026-06-10T01:00:00Z',
    }),
  ])
  await mockApi(page, 'POST', '/api/v1/notifications/2/read', {}, { status: 204 })
  // 딥링크가 여는 단건 일정 조회 — CalendarPage 가 이 응답으로 anchor 이동 + 모달 오픈.
  await mockApi(page, 'GET', '/api/v1/calendar/events/5', {
    id: 5,
    title: '팀 회의',
    description: null,
    startsAt: '2026-06-10T01:00:00Z',
    endsAt: '2026-06-10T02:00:00Z',
    allDay: false,
    location: null,
    color: null,
    calendarId: 1,
    calendarName: '기본',
    effectiveColor: 'blue',
    reminderMinutes: null,
    recurrenceRule: null,
    createdAt: '2026-06-10T01:00:00Z',
    updatedAt: '2026-06-10T01:00:00Z',
  })
  await page.goto('/')
  await page.getByTestId('inbox-trigger').click()
  const item = page.getByTestId('inbox-item').first()
  await expect(item).toContainText('일정 알림')
  await expect(item).toContainText('팀 회의')
  await item.click()

  // 상세 모달이 자동으로 열리고 해당 일정 제목이 채워진다.
  await expect(page.getByTestId('calendar-event-dialog')).toBeVisible()
  await expect(page.getByTestId('calendar-form-title')).toHaveValue('팀 회의')
  // 일정 상세는 URL ?eventId 로 열린 상태를 유지한다(뒤로가기로 닫힘, WP-208).
  await expect(page).toHaveURL(/\/calendar\?eventId=\d+$/)
})

// WP-452 — 이슈 챗 AI 질문·멘션 알림은 기존 행 레이아웃 그대로 문구만 다르고, 클릭하면 이슈 챗 드로워가 열린 이슈 상세로 간다.
test('이슈 챗 AI 질문·멘션 알림을 렌더하고, 클릭하면 이슈 챗 드로워가 열린 이슈로 이동한다 (WP-452)', { tag: '@flow' }, async ({
  authenticatedPage: page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockApi(page, 'GET', '/api/v1/notifications/unread-count', { count: 2 })
  await mockApi(page, 'GET', '/api/v1/notifications', [
    notif({ id: 21, type: 'AI_QUESTION', actorName: '개발 에이전트', commentId: null, issueNumber: 12, issueTitle: '알림 연결' }),
    notif({
      id: 22,
      type: 'ISSUE_CHAT_MENTION',
      actorName: '박민수',
      actorKind: 'HUMAN',
      commentId: null,
      issueNumber: 12,
      issueTitle: '알림 연결',
    }),
  ])
  const readCapture = await mockApi(page, 'POST', '/api/v1/notifications/21/read', {}, {
    status: 204,
    capture: true,
  })
  // 이동한 이슈 상세(WP-12)와 그 이슈 챗 스레드 모킹.
  await mockAgentWorkDetail(page, undefined)
  await page.goto('/')
  await page.getByTestId('inbox-trigger').click()

  const items = page.getByTestId('inbox-item')
  // AGENT 행위자는 이름 뒤에 에이전트 배지가 붙는다 — 이름·문구를 따로 확인.
  await expect(items.nth(0)).toContainText('개발 에이전트')
  await expect(items.nth(0)).toContainText('님이 이슈 챗에서 질문했습니다')
  await expect(items.nth(0)).toContainText('WP-12 알림 연결')
  await expect(items.nth(1)).toContainText('박민수님이 이슈 챗에서 회원님을 멘션했습니다')

  await items.nth(0).click()
  await readCapture.waitForRequest()
  await expect(page).toHaveURL(/\/projects\/WP\/issues\/12\?chat=1$/)
  await expect(page.getByTestId('issue-chat-drawer')).toBeVisible()
})


// WP-2876 — 키보드로 「모두 읽음」을 눌러 초점이 목록 영역으로 복구되면 초점 링이 실제로 그려진다.
// 실제 브라우저의 키보드 초점과 계산된 outline 이 필요해 jsdom 으로는 못 본다(outline-none 이 링을 지우던 결함의 회귀 방지).
test('키보드로 모두 읽음을 누르면 복구된 목록 영역에 초점 링이 그려지고 Tab 으로 벗어나면 사라진다 (WP-2876)', { tag: ['@input'] }, async ({
  authenticatedPage: page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  let unread = 1
  await page.route('**/api/v1/notifications/unread-count', (route) => route.fulfill({ json: { count: unread } }))
  await page.route('**/api/v1/notifications/read-all', (route) => {
    unread = 0
    return route.fulfill({ json: { changed: 1 } })
  })
  await mockApi(page, 'GET', '/api/v1/notifications', [notif({ id: 1 })])
  await page.goto('/')
  await page.getByTestId('inbox-trigger').click()
  await expect(page.getByTestId('inbox-item').first()).toBeVisible()

  // Tab 으로 「모두 읽음」에 도달한다(실제 키보드 초점 = :focus-visible).
  const markAll = page.getByTestId('inbox-mark-all')
  for (let i = 0; i < 30; i++) {
    if (await markAll.evaluate((el) => el === document.activeElement)) break
    await page.keyboard.press('Tab')
  }
  await expect(markAll).toBeFocused()
  await page.keyboard.press('Enter')

  const area = page.getByTestId('inbox-scroll-area')
  await expect(area).toBeFocused()
  await expect(area).toHaveAttribute('data-focus-ring', '')
  const outline = await area.evaluate((el) => {
    const cs = getComputedStyle(el)
    return { style: cs.outlineStyle, width: cs.outlineWidth }
  })
  expect(outline).toEqual({ style: 'solid', width: '2px' })

  await page.keyboard.press('Tab')
  await expect(area).not.toHaveAttribute('data-focus-ring')
})

// WP-2878 보관함 목 — 되돌리기 전에는 알림 1건, 되돌린 뒤에는 빈 목록을 돌려준다(하나뿐인 마지막 행이 사라지는 상황).
// 마지막 행이 사라지면 초점이 목록 영역으로 복구되는데, 이 도착지에도 초점 링이 그려져야 한다.
async function mockLastArchivedRow(page: import('@playwright/test').Page) {
  let restored = false
  await mockApi(page, 'GET', '/api/v1/notifications/unread-count', { count: 0 })
  // 받은 목록 요청은 쿼리(?limit=20&offset=0)가 붙어 글롭이 맞지 않는다 — 경로 기준으로 모킹한다.
  await mockApi(page, 'GET', '/api/v1/notifications', [])
  await page.route(/\/api\/v1\/notifications\/archived(\?.*)?$/, (route) =>
    route.fulfill({ json: restored ? [] : [notif({ id: 1, read: true })] }),
  )
  await page.route('**/api/v1/notifications/unarchive', (route) => {
    restored = true
    return route.fulfill({ json: { restoredIds: [1] } })
  })
}

// WP-2878 — 키보드로 보관함의 하나뿐인 알림을 되돌리면 복구된 목록 영역에 초점 링이 그려지고 떠나면 사라진다.
// 실제 키보드 초점(:focus-visible)과 계산된 outline 이 필요해 jsdom 으로는 못 본다.
test('키보드로 보관함의 하나뿐인 알림을 되돌리면 복구된 목록 영역에 초점 링이 그려지고 벗어나면 사라진다 (WP-2878)', { tag: ['@input'] }, async ({
  authenticatedPage: page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockLastArchivedRow(page)
  await page.goto('/')
  await page.getByTestId('inbox-trigger').click()
  await page.getByTestId('inbox-tab-archive').click()
  await expect(page.getByTestId('inbox-item').first()).toBeVisible()

  // Tab 으로 행의 「되돌리기」 버튼에 도달해 Enter 로 누른다.
  const unarchive = page.getByTestId('inbox-unarchive')
  for (let i = 0; i < 30; i++) {
    if (await unarchive.evaluate((el) => el === document.activeElement)) break
    await page.keyboard.press('Tab')
  }
  await expect(unarchive).toBeFocused()
  await page.keyboard.press('Enter')

  const area = page.getByTestId('inbox-scroll-area')
  await expect(area).toBeFocused()
  // 되돌린 뒤에도 보기는 보관함 그대로여야 한다(받은 탭으로 옮겨 가지 않음).
  await expect(page.getByTestId('inbox-tab-archive')).toHaveAttribute('aria-selected', 'true')
  const outline = await area.evaluate((el) => {
    const cs = getComputedStyle(el)
    return { style: cs.outlineStyle, width: cs.outlineWidth }
  })
  expect(outline).toEqual({ style: 'solid', width: '2px' })

  // 영역을 떠나면 링이 사라진다.
  await page.keyboard.press('Tab')
  await expect(area).not.toBeFocused()
  expect(await area.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe('none')
})

// WP-2878 — 마우스로 되돌리면 초점은 영역으로 가되 링은 그려지지 않는다(:focus-visible 이 아니므로).
test('마우스로 되돌리면 복구된 목록 영역에 초점 링이 없다 (WP-2878)', { tag: ['@input'] }, async ({
  authenticatedPage: page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockLastArchivedRow(page)
  await page.goto('/')
  await page.getByTestId('inbox-trigger').click()
  await page.getByTestId('inbox-tab-archive').click()
  await expect(page.getByTestId('inbox-item').first()).toBeVisible()

  await page.getByTestId('inbox-unarchive').click()

  const area = page.getByTestId('inbox-scroll-area')
  await expect(area).toBeFocused()
  expect(await area.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe('none')
})

// WP-2878 — 마우스로 「되돌리기」에 초점만 둔 뒤 Enter 로 누르면, :focus-visible 이 아닌 경로여도 복구된 영역에 링 표지가 달려 그려진다.
// Chromium 은 이 경우에도 :focus-visible 로 그려 outline 만으론 표지 경로를 가릴 수 없어 표지 속성으로 잰다.
test('마우스로 초점만 준 「되돌리기」를 Enter 로 누르면 복구된 목록 영역에 초점 링 표지가 달린다 (WP-2878)', { tag: ['@input'] }, async ({
  authenticatedPage: page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockLastArchivedRow(page)
  await page.goto('/')
  await page.getByTestId('inbox-trigger').click()
  await page.getByTestId('inbox-tab-archive').click()
  await expect(page.getByTestId('inbox-item').first()).toBeVisible()

  // 누름을 단추 밖에서 떼어 click 이 나지 않게 한다 — 초점만 단추에 남는다.
  const unarchive = page.getByTestId('inbox-unarchive')
  const box = await unarchive.boundingBox()
  if (!box) throw new Error('되돌리기 단추 위치를 알 수 없다')
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await page.mouse.down()
  await page.mouse.move(box.x - 40, box.y + box.height / 2)
  await page.mouse.up()
  await expect(unarchive).toBeFocused()
  // 마우스로 되돌려지지 않았어야 Enter 경로를 잰다 — 행이 그대로 있다.
  await expect(page.getByTestId('inbox-item')).toHaveCount(1)
  await page.keyboard.press('Enter')

  const area = page.getByTestId('inbox-scroll-area')
  await expect(area).toBeFocused()
  await expect(area).toHaveAttribute('data-focus-ring')
  const outline = await area.evaluate((el) => {
    const cs = getComputedStyle(el)
    return { style: cs.outlineStyle, width: cs.outlineWidth }
  })
  expect(outline).toEqual({ style: 'solid', width: '2px' })
})
