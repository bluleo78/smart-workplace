// WP-3397 설정 › 에이전트 › 「설정」 탭 — 좁은 폭 탭 줄과 2단 배치(@layout). 에이전트 화면의 배선(@wiring)은 agents.spec.ts 가 지킨다.
// 권한·탭 상태는 src/pages/admin/agentSettingsTab.test.tsx, 절의 로딩·실패·저장 동작은
// src/pages/admin/workspaceAiSettings.test.tsx(vitest)가 지킨다.
import type { Page } from '@playwright/test'

import { mockAgentRuntimeNone } from '../../fixtures/agent-runtime-mock'
import { mockApi } from '../../fixtures/api-mock'
import { expect, test } from '../../fixtures/auth.fixture'
import { expectFullRing } from '../../fixtures/focus-ring'
import { expectSideBySide } from '../../fixtures/layout'
import { expectBodyNoHorizontalOverflow, expectNoHorizontalOverflow } from '../../fixtures/mobile.fixture'

// 탭 순서대로 — 「설정」은 마지막이라 좁은 폭에서 가장 먼저 잘린다. ready 는 그 탭 본문이 다 그려졌다는 표시(빈 상태 문구·스위치).
const TABS = [
  { id: 'list', url: /\/settings\/agents$/, ready: (page: Page) => page.getByText('에이전트 없음', { exact: true }) },
  { id: 'locations', url: /\/settings\/agents\/locations$/, ready: (page: Page) => page.getByText('실행 환경 없음', { exact: true }) },
  { id: 'accounts', url: /\/settings\/agents\/accounts$/, ready: (page: Page) => page.getByText('계정 없음', { exact: true }) },
  { id: 'settings', url: /\/settings\/agents\/settings$/, ready: (page: Page) => page.getByRole('switch', { name: '웹 검색 허용' }) },
]

// 탭을 오갈 때 각 탭이 부르는 조회를 빈 값으로 채운다.
async function stubTabs(page: Page) {
  await mockAgentRuntimeNone(page)
  for (const path of ['agents', 'agent-groups', 'agent-accounts', 'agent-account-groups']) {
    await mockApi(page, 'GET', `/api/v1/admin/${path}`, [])
  }
  await mockApi(page, 'GET', '/api/v1/admin/workspace-assistant', {
    agentUserId: null,
    agentName: null,
    hasActiveToken: false,
    model: null,
    thinkingDepth: null,
  })
}

// 탭 상자가 탭 줄(가로 스크롤 칸)과 화면 안에 온전히 있는지 — 탭 줄에 잘린 탭은 화면 폭만 보면 통과할 수 있다.
async function expectTabInView(page: Page, id: string) {
  const strip = page.getByTestId('agent-tab-strip')
  const width = page.viewportSize()!.width
  await expect
    .poll(async () => {
      const tab = (await page.getByTestId(`agent-tab-${id}`).boundingBox())!
      const box = (await strip.boundingBox())!
      const left = Math.max(box.x, 0)
      const right = Math.min(box.x + box.width, width)
      // 잘린 픽셀 수(반올림 오차 1px 허용)
      return Math.max(left - tab.x, tab.x + tab.width - right, 0)
    })
    .toBeLessThanOrEqual(1)
}

// 고른 「설정」 탭의 밑줄이 세로로 잘리지 않고 탭 줄에 세로 스크롤이 없는지. 세로 방향만 본다(320px 의 가로 잘림은 탭 줄을 밀면 닿는다).
async function expectUnderlineNotClipped(page: Page) {
  const strip = page.getByTestId('agent-tab-strip')
  expect(await strip.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(0)
  // 밑줄(::after)의 아래 끝이 탭 줄 안에 있는지 — 절대 배치라 탭의 패딩 상자 기준 bottom 값으로 계산한다.
  const underline = await page.getByTestId('agent-tab-settings').evaluate((el) => {
    const after = getComputedStyle(el, '::after')
    const bottom = el.getBoundingClientRect().bottom - parseFloat(getComputedStyle(el).borderBottomWidth) - parseFloat(after.bottom)
    const strip = el.closest('[data-testid="agent-tab-strip"]')!
    return { opacity: after.opacity, over: bottom - strip.getBoundingClientRect().bottom }
  })
  expect(underline.opacity).toBe('1')
  expect(underline.over).toBeLessThanOrEqual(0.5)
}

for (const width of [360, 320]) {
  test(`에이전트 탭 네 개를 ${width}px 에서 차례로 눌러 옮겨 갈 수 있고 화면이 가로로 넘치거나 탭 밑줄이 잘리지 않는다`, { tag: '@layout' }, async ({ adminPage: page }) => {
    await page.setViewportSize({ width, height: 740 })
    await stubTabs(page)
    await page.goto('/settings/agents')
    const list = page.getByRole('tablist', { name: '에이전트 화면' })
    await expect(list).toBeVisible()
    // 360px 는 밀지 않아도 네 탭이 모두 보인다(누르기 전에 잰다 — 클릭은 탭 줄을 저절로 민다).
    if (width === 360) {
      for (const { id } of TABS) await expectTabInView(page, id)
      expect(await page.getByTestId('agent-tab-strip').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
    }
    for (const { id, url, ready } of TABS) {
      const tab = page.getByTestId(`agent-tab-${id}`)
      await tab.click()
      await expect(page).toHaveURL(url)
      await expect(tab).toHaveAttribute('aria-selected', 'true')
      await expect(ready(page)).toBeVisible()
      // 문서 폭과 본문 스크롤 칸을 함께 본다 — 본문(overflow-y-auto) 안의 넘침은 문서 폭을 늘리지 않는다.
      await expectNoHorizontalOverflow(page)
      await expectBodyNoHorizontalOverflow(page)
    }
    await expectTabInView(page, 'settings')
    await expectUnderlineNotClipped(page)
  })
}

test('에이전트 설정 탭은 넓은 화면에서 절 제목 칸과 스위치 칸이 나란하고 탭 밑줄이 잘리지 않는다', { tag: '@layout' }, async ({ adminPage: page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/settings/agents/settings')
  const section = page.getByTestId('workspace-ai-settings')
  await expect(section.getByRole('switch', { name: '웹 검색 허용' })).toBeVisible()
  await expectSideBySide(section)
  await expectUnderlineNotClipped(page)
})

// 주소로 마지막 탭에 바로 들어오면 탭 줄이 scrollLeft 0 에서 시작해 「설정」이 잘린 채였다(WP-3434).
test('320px 에서 설정 탭 주소로 바로 들어오면 고른 탭이 다 보인다', { tag: '@layout' }, async ({ adminPage: page }) => {
  await page.setViewportSize({ width: 320, height: 740 })
  await stubTabs(page)
  await page.goto('/settings/agents/settings')
  await expect(page.getByRole('switch', { name: '웹 검색 허용' })).toBeVisible()
  await expectTabInView(page, 'settings')
  await expectNoHorizontalOverflow(page)
  await expectBodyNoHorizontalOverflow(page)
})

// 초점 여유(p-1 -m-1)가 탭이 쓸 수 있는 폭을 줄이면, 탭이 줄에 딱 들어가는 폭에서 괜히 밀린다. 글꼴에 기대지 않게 화면 폭을 탭 목록 폭에서 거꾸로 구한다.
test('탭 목록이 줄 폭에 겨우 들어가는 화면에서는 탭 줄이 가로로 밀리지 않는다', { tag: '@layout' }, async ({ adminPage: page }) => {
  await page.setViewportSize({ width: 360, height: 740 })
  await stubTabs(page)
  await page.goto('/settings/agents/settings')
  const strip = page.getByTestId('agent-tab-strip')
  await expect(strip).toBeVisible()
  const list = (await page.getByRole('tablist', { name: '에이전트 화면' }).boundingBox())!.width
  const row = await strip.evaluate((el) => el.parentElement!.getBoundingClientRect().width)
  // 줄 폭이 탭 목록보다 2px 넓어지는 화면 폭.
  await page.setViewportSize({ width: Math.ceil(360 - row + list + 2), height: 740 })
  await expect.poll(() => strip.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
})

// 초점 테두리(ring 3px)가 가로 스크롤 칸에 잘리지 않는지 — 탭 상자의 3px 바깥까지가 칸 상자 안이어야 한다(네 방향, 오차 0.5px).
async function expectFocusRingNotClipped(page: Page, id: string) {
  const tab = page.getByTestId(`agent-tab-${id}`)
  await expect(tab).toBeFocused()
  await expect(tab).toHaveAttribute('aria-selected', 'true')
  await expect
    .poll(async () => {
      const t = (await tab.boundingBox())!
      const s = (await page.getByTestId('agent-tab-strip').boundingBox())!
      return Math.max(
        s.x - (t.x - 3),
        t.x + t.width + 3 - (s.x + s.width),
        s.y - (t.y - 3),
        t.y + t.height + 3 - (s.y + s.height),
      )
    })
    .toBeLessThanOrEqual(0.5)
}

for (const width of [320, 1280]) {
  test(`${width}px 에서 키보드로 어느 탭에 초점을 옮겨도 테두리가 잘리지 않고 본문으로 Tab 하면 테두리가 보인다`, { tag: '@layout' }, async ({ adminPage: page }) => {
    await page.setViewportSize({ width, height: 740 })
    await stubTabs(page)
    await page.goto('/settings/agents')
    await expect(page.getByText('에이전트 없음', { exact: true })).toBeVisible()
    await page.getByTestId('agent-tab-list').focus()
    // 화살표로 끝까지 갔다가 되돌아온다 — 고른 탭과 초점이 함께 움직인다(focus-visible 은 키보드 이동에서 켜진다).
    for (const id of ['locations', 'accounts', 'settings']) {
      await page.keyboard.press('ArrowRight')
      await expectFocusRingNotClipped(page, id)
    }
    for (const id of ['accounts', 'locations', 'list']) {
      await page.keyboard.press('ArrowLeft')
      await expectFocusRingNotClipped(page, id)
    }
    // 탭 줄에서 Tab 하면 「개인 비서 표시」 스위치를 지나 본문이 초점을 받는다 — 어디 있는지 보여야 한다.
    await page.keyboard.press('Tab')
    await expect(page.getByTestId('include-personal-toggle')).toBeFocused()
    await page.keyboard.press('Tab')
    const panel = page.getByRole('tabpanel')
    await expect(panel).toBeFocused()
    await expectFullRing(panel, '3px')
  })
}
