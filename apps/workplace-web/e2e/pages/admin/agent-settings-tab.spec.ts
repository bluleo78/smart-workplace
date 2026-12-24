// WP-3397 설정 › 에이전트 › 「설정」 탭 — 좁은 폭 탭 줄과 2단 배치(@layout). 에이전트 화면의 배선(@wiring)은 agents.spec.ts 가 지킨다.
// 권한·탭 상태는 src/pages/admin/agentSettingsTab.test.tsx, 절의 로딩·실패·저장 동작은
// src/pages/admin/workspaceAiSettings.test.tsx(vitest)가 지킨다.
import type { Page } from '@playwright/test'

import { mockAgentRuntimeNone } from '../../fixtures/agent-runtime-mock'
import { mockApi } from '../../fixtures/api-mock'
import { expect, test } from '../../fixtures/auth.fixture'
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
  const list = page.getByRole('tablist', { name: '에이전트 화면' })
  const width = page.viewportSize()!.width
  await expect
    .poll(async () => {
      const tab = (await page.getByTestId(`agent-tab-${id}`).boundingBox())!
      const strip = (await list.boundingBox())!
      const left = Math.max(strip.x, 0)
      const right = Math.min(strip.x + strip.width, width)
      // 잘린 픽셀 수(반올림 오차 1px 허용)
      return Math.max(left - tab.x, tab.x + tab.width - right, 0)
    })
    .toBeLessThanOrEqual(1)
}

// 고른 「설정」 탭의 밑줄이 세로로 잘리지 않고 탭 줄에 세로 스크롤이 없는지. 세로 방향만 본다(320px 의 가로 잘림은 탭 줄을 밀면 닿는다).
async function expectUnderlineNotClipped(page: Page) {
  const list = page.getByRole('tablist', { name: '에이전트 화면' })
  expect(await list.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(0)
  // 밑줄(::after)의 아래 끝이 탭 줄 안에 있는지 — 절대 배치라 탭의 패딩 상자 기준 bottom 값으로 계산한다.
  const underline = await page.getByTestId('agent-tab-settings').evaluate((el) => {
    const after = getComputedStyle(el, '::after')
    const bottom = el.getBoundingClientRect().bottom - parseFloat(getComputedStyle(el).borderBottomWidth) - parseFloat(after.bottom)
    return { opacity: after.opacity, over: bottom - el.parentElement!.getBoundingClientRect().bottom }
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
      expect(await list.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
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
