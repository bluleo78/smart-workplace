// 홈 폭(가운데 1440px)과 제목 줄 양끝 맞춤(WP-3327) — 본문 스크롤바가 자리를 차지해야 어긋남이 드러난다.
// 헤드리스 Chromium 은 기본으로 --hide-scrollbars 를 붙여 스크롤바 폭이 0 이 되므로 이 파일만 그 인자를 뺀다(브라우저를 새로 띄운다).
import type { Page } from '@playwright/test'

import { expect, test } from '../fixtures/auth.fixture'
import { mockApi } from '../fixtures/api-mock'
import { measureBox } from '../fixtures/wait'
import type { DashboardLayout, DashboardWidgetConfig } from '../../src/types/dashboard'
import type { NotificationResponse } from '../../src/types/notification'

test.use({ launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'] } })

/** 알림 위젯만 둔 레이아웃 응답 — 객체는 그대로, 문자열은 같은 값의 id 를 쓴다. */
function layout(widgets: (string | DashboardWidgetConfig)[]): DashboardLayout {
  return {
    widgets: widgets.map((w) => (typeof w === 'string' ? { id: w, type: w, count: 5, hidden: false } : w)),
    version: 0,
  }
}

// 알림 1건(안 읽음) — 위젯 본문이 그려졌는지 기다리는 기준.
async function mockNotifications(page: Page) {
  const list: NotificationResponse[] = [
    {
      id: 1,
      type: 'ASSIGNED',
      actorId: 2,
      actorName: '양동희',
      actorKind: 'HUMAN',
      issueId: 1,
      projectKey: 'WP',
      issueNumber: 7,
      issueTitle: '리뷰 요청 이슈',
      commentId: null,
      eventId: null,
      eventTitle: null,
      eventStartsAt: null,
      read: false,
      createdAt: '2026-06-16T00:00:00Z',
    },
  ]
  await mockApi(page, 'GET', '/api/v1/notifications', list)
  await mockApi(page, 'GET', '/api/v1/notifications/unread-count', { count: 1 })
}

/**
 * 본문이 화면을 넘칠 만큼의 위젯 — 알림 위젯을 id 만 바꿔 여러 개 둔다(본문 조회는 한 번으로 합쳐진다).
 * 넘치면 본문에만 스크롤바(8px)가 생겨, 제목 줄과 카드 끝이 어긋나지 않는지 함께 본다.
 */
const overflowingLayout = () =>
  layout(Array.from({ length: 45 }, (_, i) => ({ id: `n${i}`, type: 'notifications', count: 5, hidden: false })))

for (const { name, saved, overflows } of [
  { name: '본문이 넘칠 때', saved: overflowingLayout, overflows: true },
  { name: '위젯이 하나일 때', saved: () => layout(['notifications']), overflows: false },
]) {
  test(`2560px — 카드 영역은 1440px 이고 제목 줄 양끝이 카드 양끝과 맞는다 (${name}) (WP-3327)`, { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize({ width: 2560, height: 1440 })
    await mockNotifications(page)
    await mockApi(page, 'GET', '/api/v1/me/dashboard', saved())
    await page.goto('/')
    await expect(page.getByTestId('dash-notif').first()).toContainText('리뷰 요청 이슈')

    const body = page.getByTestId('page-body')
    await expect
      .poll(() => body.evaluate((el) => el.scrollHeight > el.clientHeight))
      .toBe(overflows)
    await expect(async () => {
      const dash = await measureBox(page.getByTestId('dashboard'), 'dashboard')
      const header = await measureBox(page.getByTestId('canvas-header'), '제목 줄')
      const bodyBox = await measureBox(body, '본문')
      const title = await measureBox(page.getByTestId('canvas-header').locator('[data-ai-left-group]'), '아이콘·제목 묶음')
      const toggle = await measureBox(page.getByTestId('dashboard-edit-toggle'), '편집 단추')
      expect(Math.abs(dash.width - 1440)).toBeLessThanOrEqual(1)
      expect(Math.abs(title.x - dash.x)).toBeLessThanOrEqual(1)
      expect(Math.abs(toggle.x + toggle.width - (dash.x + dash.width))).toBeLessThanOrEqual(1)
      // 구분선은 끝까지 — 제목 줄 요소는 좁히지 않는다.
      expect(Math.abs(header.width - bodyBox.width)).toBeLessThanOrEqual(1)
      const leftMargin = dash.x - bodyBox.x
      // 가운데는 스크롤바 자리를 뺀 영역 기준이다 — 제목 줄도 같은 자리를 비워 두 곳이 함께 움직인다.
      const contentWidth = await body.evaluate((el) => el.clientWidth)
      const rightMargin = bodyBox.x + contentWidth - (dash.x + dash.width)
      expect(Math.abs(leftMargin - rightMargin)).toBeLessThanOrEqual(1)
    }).toPass()
  })
}

for (const width of [1440, 1024]) {
  for (const { name, saved, overflows } of [
    { name: '본문이 넘칠 때', saved: overflowingLayout, overflows: true },
    { name: '위젯이 하나일 때', saved: () => layout(['notifications']), overflows: false },
  ]) {
    test(`${width}px — 카드 영역은 여백 16px 에서 시작하고 「편집」 끝이 카드 끝과 맞으며 가로로 넘치지 않는다 (${name}) (WP-3327)`, { tag: '@layout' }, async ({
      authenticatedPage: page,
    }) => {
      await page.setViewportSize({ width, height: 900 })
      await mockNotifications(page)
      await mockApi(page, 'GET', '/api/v1/me/dashboard', saved())
      await page.goto('/')
      await expect(page.getByTestId('dash-notif').first()).toContainText('리뷰 요청 이슈')
      const body = page.getByTestId('page-body')
      await expect.poll(() => body.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(overflows)
      await expect(async () => {
        expect(await body.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
        const dash = await measureBox(page.getByTestId('dashboard'), 'dashboard')
        const bodyBox = await measureBox(body, '본문')
        const toggle = await measureBox(page.getByTestId('dashboard-edit-toggle'), '편집 단추')
        expect(Math.abs(dash.x - (bodyBox.x + 16))).toBeLessThanOrEqual(1)
        // 카드가 넘쳐 본문에 스크롤바가 생겨도 제목 줄 오른쪽 끝은 카드 끝과 같다.
        expect(Math.abs(toggle.x + toggle.width - (dash.x + dash.width))).toBeLessThanOrEqual(1)
      }).toPass()
    })
  }
}

// 제목 줄이 가운데로 모여 「편집」이 본문 오른쪽 끝에서 떨어져 있는데, 상단 가운데 틀은 화면 가운데에 고정된다.
// 두 패널을 넓게 열면 본문 가운데가 왼쪽으로 크게 밀려 「편집」이 틀 자리로 온다 — 틀이 「편집」 앞에서 멈추는지 본다.
test('3440px + AI·도움말 패널을 가장 넓게 — 상단 가운데 단추가 「편집」 앞 16px 에서 멈춘다 (WP-3327)', { tag: '@layout' }, async ({
  authenticatedPage: page,
}) => {
  await page.addInitScript(() => {
    window.localStorage.setItem('ai-side-width', '600')
    window.localStorage.setItem('help-panel-width', '600')
  })
  await page.setViewportSize({ width: 3440, height: 1440 })
  await mockNotifications(page)
  await mockApi(page, 'GET', '/api/v1/home/sessions', { items: [], nextCursor: null })
  await mockApi(page, 'GET', '/api/v1/me/dashboard', layout(['notifications']))
  await page.goto('/')
  await expect(page.getByTestId('dash-notif')).toContainText('리뷰 요청 이슈')
  await page.getByTestId('chat-launcher').click()
  await expect(page.getByTestId('ai-side-panel')).toBeVisible()
  await page.getByTestId('help-toggle').click()
  await expect(page.getByTestId('help-panel')).toBeVisible()
  await expect(async () => {
    const ai = await measureBox(page.getByTestId('ai-side-panel'), 'AI 패널')
    const help = await measureBox(page.getByTestId('help-panel'), '도움말 패널')
    expect(ai.width + help.width).toBeCloseTo(1200, 0)
    const chip = await measureBox(page.getByTestId('chat-launcher'), 'AI 칩')
    const helpToggle = await measureBox(page.getByTestId('help-toggle'), '도움말 단추')
    const title = await measureBox(page.getByTestId('canvas-header').getByRole('heading', { name: '홈' }), '「홈」 제목')
    const edit = await measureBox(page.getByTestId('dashboard-edit-toggle'), '「편집」 단추')
    expect(edit.x - (helpToggle.x + helpToggle.width)).toBeCloseTo(16, 0)
    expect(chip.x).toBeGreaterThan(title.x + title.width)
  }).toPass()
})
