// WP-639: 관리자 설정 > 에이전트 표 — 휴대폰 폭에서 표가 가로로 넘치지 않고,
// 모든 행은 이름/이메일 두 줄 고정이고 상태·유형·실행 방식은 오른쪽 두 줄로 보인다(WP-2762). 행을 누르면 상세 페이지로 간다.
import type { Page } from '@playwright/test'

import type { AgentResponse } from '../../../src/types/agent'
import { mockAgentDetail, mockAgentRuntimeNone } from '../../fixtures/agent-runtime-mock'
import { expectTheme, withTheme } from '../../fixtures/contrast'
import { expect, expectNoHorizontalOverflow, test } from '../../fixtures/mobile.fixture'

// 실데이터 폭 검증용 긴 이름·긴 아이디
const AGENTS: AgentResponse[] = [
  {
    id: 100,
    username: 'release_coordinator_bot@iacloud.kr',
    email: null,
    name: '릴리스 일정 조율 및 배포 체크리스트 자동 점검 에이전트',
    isActive: true,
    createdAt: '2026-05-20T09:00:00Z',
    type: 'WORKSPACE',
    ownerName: null,
    runtime: 'EXTERNAL',
    runMode: 'EXTERNAL',
    description: null,
    instructions: null,
    lastKeyUsedAt: null,
  },
  {
    id: 101,
    username: 'assistant-kim@iacloud.kr',
    email: null,
    name: '김민수의 비서',
    isActive: true,
    createdAt: '2026-05-21T09:00:00Z',
    type: 'PERSONAL',
    ownerName: '김민수',
    runtime: 'INTERNAL',
    runMode: 'SERVER',
    description: null,
    instructions: null,
    lastKeyUsedAt: null,
  },
]

async function stubAgents(page: Page) {
  await mockAgentRuntimeNone(page)
  await mockAgentDetail(page, () => AGENTS)
  // 서버처럼 includePersonal=true 일 때만 개인 비서를 준다 — 「개인 비서 표시」는 기본 꺼짐(WP-1361).
  await page.route(/\/api\/v1\/admin\/agents(\?.*)?$/, (r) => {
    if (r.request().method() !== 'GET') return r.fallback()
    const include = new URL(r.request().url()).searchParams.get('includePersonal') === 'true'
    return r.fulfill({ json: include ? AGENTS : AGENTS.filter((a) => a.type !== 'PERSONAL') })
  })
  await page.route(/\/api\/v1\/admin\/agents\/\d+\/keys$/, (r) =>
    r.request().method() === 'GET' ? r.fulfill({ json: [] }) : r.fallback())
  await page.route(/\/api\/v1\/admin\/agents\/\d+\/provider-credential$/, (r) =>
    r.fulfill({ status: 404, json: { message: '없음' } }))
  await page.route('**/api/v1/admin/workspace-assistant', (r) =>
    r.fulfill({ json: { agentUserId: null, agentName: null, hasActiveToken: false, model: null, thinkingDepth: null } }))
}

test('에이전트 표는 휴대폰 폭 안에 들어오고, 모든 행이 같은 두 줄 높이이며 유형·실행 방식은 오른쪽 둘째 줄에 보인다', { tag: '@layout' }, async ({ adminPage: page }) => {
  await stubAgents(page)
  await page.goto('/settings/agents')
  const table = page.getByRole('table', { name: '에이전트 목록' })
  await expect(page.getByTestId('agent-row-100')).toBeVisible()

  // 페이지·표 스크롤 칸 모두 가로로 넘치지 않는다
  await expectNoHorizontalOverflow(page)
  const overflow = await table.evaluate((t) => {
    const box = t.parentElement as HTMLElement
    return box.scrollWidth - box.clientWidth
  })
  expect(overflow).toBeLessThanOrEqual(0)

  // 좁은 화면에서는 실행 방식·계정·상태·실행 환경·생성일 열 머리를 숨긴다(「아이디」·「유형」 열은 에이전트 칸으로 합쳤다, WP-2762)
  for (const name of ['실행 방식', '계정', '상태', '실행 환경', '생성일']) {
    await expect(page.getByRole('columnheader', { name, exact: true })).toBeHidden()
  }

  // 아이디·이메일은 이름 아래 한 줄, 숨긴 값은 오른쪽 두 줄에 모인다
  await expect(page.getByTestId('agent-contact-100')).toContainText('release_coordinator_bot@iacloud.kr')
  const meta = page.getByTestId('agent-meta-100')
  await expect(meta).toBeVisible()
  await expect(meta).toContainText('공통')
  await expect(meta).toContainText('외부')
  // 개인 비서는 「개인 비서 표시」를 켜야 보인다(기본 꺼짐, WP-1361).
  await expect(page.getByTestId('agent-row-101')).toHaveCount(0)
  await page.getByTestId('include-personal-toggle').tap()
  // 소유자 이름은 터치 화면에서도 보이게 배지 글자에 둔다(title 은 터치로 볼 수 없다)
  await expect(page.getByTestId('agent-meta-101')).toContainText('개인 · 김민수')
  // 긴 이름·이메일이 있어도 두 행의 높이가 같다(두 줄 고정)
  const h100 = (await page.getByTestId('agent-row-100').boundingBox())!.height
  const h101 = (await page.getByTestId('agent-row-101').boundingBox())!.height
  expect(Math.abs(h100 - h101)).toBeLessThanOrEqual(1)

  // 행을 누르면 상세 페이지로 간다
  await page.getByTestId('agent-row-100').tap()
  await expect(page).toHaveURL(/\/settings\/agents\/100$/)
  await expect(page.getByTestId('agent-detail-page')).toBeVisible()
})

// WP-2762: 데스크톱 폭별 열 — 768~1279px 은 에이전트·실행 방식·상태, 1280px~ 에 계정·실행 환경, 1536px~ 에 생성일. 어느 폭에서도 표가 가로로 넘치지 않는다.
for (const [width, shown, hidden] of [
  [1024, ['에이전트', '실행 방식', '상태'], ['계정', '실행 환경', '생성일']],
  [1440, ['에이전트', '실행 방식', '계정', '상태', '실행 환경'], ['생성일']],
  [1600, ['에이전트', '실행 방식', '계정', '상태', '실행 환경', '생성일'], []],
] as const) {
  test(`에이전트 표는 ${width}px 에서 가로로 넘치지 않고 폭에 맞는 열만 보인다`, { tag: '@layout' }, async ({ adminPage: page }) => {
    await page.setViewportSize({ width, height: 900 })
    await stubAgents(page)
    await page.goto('/settings/agents')
    await expect(page.getByTestId('agent-row-100')).toBeVisible()
    for (const name of shown) await expect(page.getByRole('columnheader', { name, exact: true })).toBeVisible()
    for (const name of hidden) await expect(page.getByRole('columnheader', { name, exact: true })).toBeHidden()
    // 표 스크롤 칸이 넘치지 않는다 — 「실행 환경」·「생성일」이 잘리지 않는다
    const overflow = await page.getByRole('table', { name: '에이전트 목록' }).evaluate((t) => {
      const box = t.parentElement as HTMLElement
      return box.scrollWidth - box.clientWidth
    })
    expect(overflow).toBeLessThanOrEqual(0)
    await expectNoHorizontalOverflow(page, width)
  })
}

// WP-2762: 목록 두 줄 고정이 720px(768px 미만 모바일 배치)과 다크 테마에서도 같다 — 같은 높이·가로 넘침 없음·소유자 이름이 글자로 보임.
for (const [label, width, theme] of [
  ['720px 라이트', 720, 'light'],
  ['390px 다크', 390, 'dark'],
  ['720px 다크', 720, 'dark'],
] as const) {
  test(`에이전트 표는 ${label} 에서도 모든 행이 같은 두 줄 높이이고 가로로 넘치지 않는다`, { tag: '@layout' }, async ({ adminPage: page }) => {
    await page.setViewportSize({ width, height: 900 })
    await withTheme(page, theme)
    await stubAgents(page)
    await page.goto('/settings/agents')
    await expectTheme(page, theme)
    await expect(page.getByTestId('agent-row-100')).toBeVisible()
    await page.getByTestId('include-personal-toggle').click()
    await expect(page.getByTestId('agent-meta-101')).toContainText('개인 · 김민수')
    await expectNoHorizontalOverflow(page, width)
    const h100 = (await page.getByTestId('agent-row-100').boundingBox())!.height
    const h101 = (await page.getByTestId('agent-row-101').boundingBox())!.height
    expect(Math.abs(h100 - h101)).toBeLessThanOrEqual(1)
  })
}

// WP-2762: 390px 실행 환경 탭 — 긴 설명이 줄바꿈되어 「⋯」 메뉴 단추가 화면 안에 있다(vitest 는 클래스만 본다).
test('실행 환경 탭은 휴대폰 폭에서 긴 설명이 줄바꿈되고 「⋯」 메뉴가 화면 안에 있다', { tag: '@layout' }, async ({ adminPage: page }) => {
  await stubAgents(page)
  await page.route('**/api/v1/admin/agent-locations', (r) =>
    r.request().method() === 'GET'
      ? r.fulfill({
          json: [
            {
              id: 1,
              name: 'iacloud-prod-genia-agents-production-cluster',
              description: 'iacloud-prod 클러스터의 genia-agents 네임스페이스에서 사내 서비스용 AI 작업 공간을 돌리는 아주 긴 설명 문장입니다',
              isDefault: true,
              capacity: 4,
              quotaCapacity: null,
              used: 1,
              agents: [{ id: 100, name: '릴리스 일정 조율 및 배포 체크리스트 자동 점검 에이전트' }],
              settingCount: 1,
              connection: 'CONNECTED',
              lastSeenAt: null,
              tokenPrefix: 'rt_abcd',
              metricsAvailable: true,
            },
          ],
        })
      : r.fallback(),
  )
  await page.goto('/settings/agents/locations')
  const menu = page.getByTestId('agent-location-menu-1')
  await expect(menu).toBeVisible()
  await expectNoHorizontalOverflow(page)
  const box = (await menu.boundingBox())!
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width)
})

// WP-2762 리뷰 후속: 하이픈·공백 없는 긴 이름·URL 은 break-words 로는 표의 최소 폭을 못 줄여 「⋯」 가 밀렸다 — overflow-wrap:anywhere 로 끊는다.
test('실행 환경 탭은 하이픈·공백 없는 긴 이름·설명이어도 가로로 넘치지 않고 「⋯」 가 화면 안에 있다', { tag: '@layout' }, async ({ adminPage: page }) => {
  await stubAgents(page)
  const long = 'iacloudproductiongeniaagentsnamespaceverylongclusternamewithouthyphens'
  await page.route('**/api/v1/admin/agent-locations', (r) =>
    r.request().method() === 'GET'
      ? r.fulfill({
          json: [
            {
              id: 1,
              name: long,
              description: 'https://genia-works.iacloud.kr/settings/agents/locations/' + long + long,
              isDefault: false,
              capacity: 4,
              quotaCapacity: null,
              used: 0,
              agents: [],
              settingCount: 0,
              connection: 'CONNECTED',
              lastSeenAt: null,
              tokenPrefix: 'rt_abcd',
              metricsAvailable: true,
            },
          ],
        })
      : r.fallback(),
  )
  await page.goto('/settings/agents/locations')
  const menu = page.getByTestId('agent-location-menu-1')
  await expect(menu).toBeVisible()
  await expectNoHorizontalOverflow(page)
  const box = (await menu.boundingBox())!
  expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width)
})
