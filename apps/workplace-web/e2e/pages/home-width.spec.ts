// 홈 폭(가운데 1440px)과 제목 줄 양끝 맞춤(WP-3327) — 본문 스크롤바가 자리를 차지해야 어긋남이 드러난다.
// 헤드리스 Chromium 은 기본으로 --hide-scrollbars 를 붙여 스크롤바 폭이 0 이 되므로 이 파일만 그 인자를 뺀다(브라우저를 새로 띄운다).
import type { Page } from '@playwright/test'

import { expect, test } from '../fixtures/auth.fixture'
import { mockApi } from '../fixtures/api-mock'
import { gate, measureBox, nextFrame, startKeyboardDrag } from '../fixtures/wait'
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

// 본문 폭에 따른 위젯 열 수(WP-3647) — 열 수와 카드 폭은 실제 브라우저의 ResizeObserver 가 정해 늦게 반영되므로 기다려 잰다.

/** 오른쪽 패널 — 상단 단추를 누르면 열리고 다시 누르면 닫힌다. */
const SIDE_PANELS = [
  { name: '도움말', testId: 'help-panel', toggleTestId: 'help-toggle' },
  { name: 'AI 패널', testId: 'ai-side-panel', toggleTestId: 'chat-launcher' },
]

/** 본문을 좁히는 동작을 하고, 실제로 좁아질 때까지 기다린다 — 좁아지기 전 모습을 보고 통과하지 않게. */
async function narrowBody(page: Page, action: () => Promise<void>) {
  const body = page.getByTestId('page-body')
  const before = (await measureBox(body, '본문')).width
  await action()
  await expect.poll(async () => (await measureBox(body, '본문')).width).toBeLessThan(before)
}

/** 도움말을 열어 본문을 좁힌다. */
async function openHelp(page: Page) {
  await narrowBody(page, async () => {
    await page.getByTestId('help-toggle').click()
    await expect(page.getByTestId('help-panel')).toBeVisible()
  })
}

/** 알림 위젯 셋 — 세 열에는 하나씩, 두 열에는 첫째·셋째가 왼쪽에 놓인다. */
const threeWidgets = () =>
  layout(['w1', 'w2', 'w3'].map((id) => ({ id, type: 'notifications', count: 5, hidden: false })))

/** 저장된 레이아웃으로 홈을 열고 위젯 본문이 그려질 때까지 기다린다. */
async function openHome(page: Page, width: number, saved: DashboardLayout) {
  await page.setViewportSize({ width, height: 900 })
  await mockNotifications(page)
  await mockApi(page, 'GET', '/api/v1/home/sessions', { items: [], nextCursor: null })
  await mockApi(page, 'GET', '/api/v1/me/dashboard', saved)
  await page.goto('/')
  await expect(page.getByTestId('dash-notif').first()).toContainText('리뷰 요청 이슈')
}

/** 열마다 놓인 위젯 id(왼쪽 열부터). */
function columnIds(page: Page) {
  return page
    .getByTestId('dashboard-column')
    .evaluateAll((columns) =>
      columns.map((column) =>
        [...column.querySelectorAll<HTMLElement>('[data-testid="dashboard-widget"]')].map((el) => el.dataset.widgetId),
      ),
    )
}

for (const panel of SIDE_PANELS) {
  test(`1024px + ${panel.name} — 위젯이 두 열로 줄고 닫으면 세 열로 돌아온다 (WP-3647)`, { tag: '@layout' }, async ({
    authenticatedPage: page,
  }) => {
    await openHome(page, 1024, threeWidgets())
    const columns = page.getByTestId('dashboard-column')
    await expect(columns).toHaveCount(3)

    await page.getByTestId(panel.toggleTestId).click()
    await expect(page.getByTestId(panel.testId)).toBeVisible()
    await expect(columns).toHaveCount(2)
    await expect(async () => {
      for (const column of await columns.all()) {
        expect((await measureBox(column, '열')).width).toBeGreaterThanOrEqual(248)
      }
      expect(await page.getByTestId('page-body').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
    }).toPass()

    await page.getByTestId(panel.toggleTestId).click()
    await expect(page.getByTestId(panel.testId)).toBeHidden()
    await expect(columns).toHaveCount(3)
  })
}

test('1024px + 도움말 편집 — 「항목 수」가 한 줄이고 조작 단추가 카드마다 한 줄이다 (WP-3647)', { tag: '@layout' }, async ({
  authenticatedPage: page,
}) => {
  await mockApi(page, 'GET', '/api/v1/me/activity', { items: [], nextCursor: null })
  // 활동 피드는 설정 단추까지 있어 머리 단추가 가장 많은(여섯) 카드다.
  await openHome(page, 1024, layout(['notifications', 'activity']))
  await openHelp(page)
  await expect(page.getByTestId('dashboard-column')).toHaveCount(2)
  await page.getByTestId('dashboard-edit-toggle').click()

  const countLabel = page.getByTestId('widget-count-select').getByText('항목 수', { exact: true })
  await expect.poll(async () => (await measureBox(countLabel, '「항목 수」')).height).toBeLessThan(20)

  for (const [id, buttonCount] of [
    ['notifications', 5],
    ['activity', 6],
  ] as const) {
    // 드래그 핸들은 제목 쪽에 있어 뺀다.
    const buttons = page.locator(
      `[data-widget-id="${id}"] [data-slot="card-header"] button:not([data-testid="widget-drag-handle"])`,
    )
    await expect(buttons).toHaveCount(buttonCount)
    await expect(async () => {
      const tops = []
      for (const button of await buttons.all()) tops.push(Math.round((await measureBox(button, `${id} 단추`)).y))
      expect(new Set(tops).size, `${id} 단추 줄 수`).toBe(1)
    }).toPass()
  }
})

test('1280px + 도움말 — 세 열 그대로다 (WP-3647)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await openHome(page, 1280, threeWidgets())
  await openHelp(page)
  await expect(page.getByTestId('dashboard-column')).toHaveCount(3)
})

test('두 열에서 키보드로 위젯을 옆 열로 옮긴다 (WP-3647)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  await openHome(page, 1024, threeWidgets())
  await openHelp(page)
  await expect(page.getByTestId('dashboard-column')).toHaveCount(2)
  await page.getByTestId('dashboard-edit-toggle').click()
  await expect.poll(() => columnIds(page)).toEqual([['w1', 'w3'], ['w2']])

  const handle = page.locator('[data-widget-id="w1"]').getByTestId('widget-drag-handle')
  const liveRegion = page.locator('[id^="DndLiveRegion"]')
  await startKeyboardDrag(handle, () => expect(liveRegion).toContainText('집었습니다'))
  await page.keyboard.press('ArrowRight')
  // 놓을 자리는 다음 프레임에 잡힌다 — 안내가 나온 뒤 놓는다.
  await expect(liveRegion).toContainText('2번째 자리 위에')
  await page.keyboard.press('Space')
  await expect(liveRegion).toContainText('2번째 자리에 놓았습니다')
  await expect.poll(() => columnIds(page)).toEqual([['w2', 'w3'], ['w1']])
})

test('위젯을 키보드로 집은 채 도움말을 열어도 놓을 때까지 세 열을 지키고, 놓으면 두 열이 된다 (WP-3647)', { tag: '@input' }, async ({
  authenticatedPage: page,
}) => {
  await openHome(page, 1024, threeWidgets())
  await page.getByTestId('dashboard-edit-toggle').click()
  await expect.poll(() => columnIds(page)).toEqual([['w1'], ['w2'], ['w3']])

  const liveRegion = page.locator('[id^="DndLiveRegion"]')
  const handle = page.locator('[data-widget-id="w1"]').getByTestId('widget-drag-handle')
  await startKeyboardDrag(handle, () => expect(liveRegion).toContainText('집었습니다'))
  await openHelp(page)
  await nextFrame(page)
  expect(await columnIds(page)).toEqual([['w1'], ['w2'], ['w3']])

  // 옮기지 않고 제자리에 놓는다 — dnd-kit 은 좁아진 카드 자리를 잠시 뒤에 다시 재므로, 바로 방향키를 누르면 옛 자리로 가 결과가 갈린다.
  await page.keyboard.press('Space')
  await expect.poll(() => columnIds(page)).toEqual([['w1', 'w3'], ['w2']])
})

test('위젯 설정 창을 연 채 본문이 좁아져도 닫을 때까지 세 열과 적던 값을 지키고, 닫으면 두 열이 되며 초점은 설정 단추에 남는다 (WP-3647)', { tag: '@input' }, async ({
  authenticatedPage: page,
}) => {
  await mockApi(page, 'GET', '/api/v1/wiki/spaces', [])
  // 노트(설정이 있는 위젯)는 셋째 열이라 두 열이 되면 첫 열로 옮겨 가 새로 만들어진다.
  await openHome(page, 1280, layout(['notifications', { id: 'n2', type: 'notifications', count: 5, hidden: false }, 'wiki']))
  await openHelp(page)
  await page.getByTestId('dashboard-edit-toggle').click()
  await expect.poll(() => columnIds(page)).toEqual([['notifications'], ['n2'], ['wiki']])

  const settings = page.locator('[data-widget-id="wiki"]').getByTestId('widget-settings')
  await settings.click()
  const label = page.getByTestId('widget-settings-label')
  await label.fill('우리 팀 소식')
  await narrowBody(page, () => page.setViewportSize({ width: 1024, height: 900 }))
  // 열 수는 크기 알림을 받고 그리기 직전에 바뀐다 — 한 프레임을 넘긴 뒤에도 그대로인지 본다.
  await nextFrame(page)
  expect(await columnIds(page)).toEqual([['notifications'], ['n2'], ['wiki']])
  await expect(label).toHaveValue('우리 팀 소식')

  await page.keyboard.press('Escape')
  await expect.poll(() => columnIds(page)).toEqual([['notifications', 'wiki'], ['n2']])
  await expect(settings).toBeFocused()
})

for (const { name, saved } of [
  { name: '하나뿐인 위젯', saved: () => layout(['notifications']) },
  { name: '위젯 셋 가운데 하나', saved: threeWidgets },
]) {
  test(`집은 채 지웠다가 되돌려도 도움말을 열면 두 열이 된다 — ${name} (WP-3647)`, { tag: '@input' }, async ({
    authenticatedPage: page,
  }) => {
    await openHome(page, 1024, saved())
    await page.getByTestId('dashboard-edit-toggle').click()
    const cards = page.getByTestId('dashboard-widget')
    const count = await cards.count()
    const liveRegion = page.locator('[id^="DndLiveRegion"]')
    await startKeyboardDrag(cards.first().getByTestId('widget-drag-handle'), () => expect(liveRegion).toContainText('집었습니다'))
    await cards.first().getByTestId('widget-remove').click()
    await expect(cards).toHaveCount(count - 1)
    await page.getByTestId('dashboard-edit-undo').click()
    await expect(cards).toHaveCount(count)
    await expect(page.getByTestId('dashboard-column')).toHaveCount(3)
    await openHelp(page)
    await expect(page.getByTestId('dashboard-column')).toHaveCount(2)
  })
}

test('1024px + 도움말 — 불러오는 중 자리표시자도 위젯과 같은 두 열이다 (WP-3647)', { tag: '@layout' }, async ({
  authenticatedPage: page,
}) => {
  await page.setViewportSize({ width: 1024, height: 900 })
  await mockNotifications(page)
  await mockApi(page, 'GET', '/api/v1/me/dashboard', threeWidgets())
  // 저장된 배치 응답을 붙잡아 자리표시자를 보이게 한다.
  const saved = gate()
  await page.route('**/api/v1/me/dashboard', async (route) => {
    await saved.p
    await route.fallback()
  })
  await page.goto('/')
  const skeleton = page.getByTestId('dashboard-skeleton')
  const skeletonColumns = () => skeleton.evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length)
  await expect.poll(skeletonColumns).toBe(3)
  await openHelp(page)
  await expect.poll(skeletonColumns).toBe(2)
  saved.release()
  await expect(page.getByTestId('dashboard-column')).toHaveCount(2)
})
