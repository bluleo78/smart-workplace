import type { Locator, Page } from '@playwright/test'

import type { WorkflowDetail, WorkflowSummary, WorkflowVersionDetail, WorkflowVersionSummary } from '../../../src/lib/workflows'
import { createProject } from '../../factories/project.factory'
import { expect, test } from '../../fixtures/auth.fixture'

// WP-2987 — 워크플로우 화면 select 는 appearance 를 끄고 화살표를 직접 그린다(Safari 에서도 h-8·같은 모양).
// 계산 스타일·히트 테스트는 jsdom 이 못 재므로 브라우저에서 본다.

const YAML = [
  'name: 작업 정리',
  'nodes:',
  '  start: { type: start, name: 시작 }',
  '  build:',
  '    type: agent_task',
  '    name: 개발',
  '    maxVisits: 3',
  '  finish: { type: end, name: 끝 }',
  'start:',
  '  - { when: { assigneeRole: dev }, to: build }',
].join('\n')

/** 게시 버전이 둘(1·2)인 워크플로우를 스텁한다 — 「게시 이력」 의 비교 select 가 보이도록. */
async function mockPublishedWorkflow(page: Page) {
  await page.route('**/api/v1/projects/WP', (route) => route.fulfill({
    json: createProject({ id: 7, key: 'WP', viewerRole: 'OWNER' }),
  }))
  await page.route('**/api/v1/projects/7/workflows', (route) => route.fulfill({
    json: [{ id: 42, name: '작업 정리', enabled: true, activeVersionNo: 2, draftChanged: false, manualStart: true, assignedStart: true }] satisfies WorkflowSummary[],
  }))
  await page.route('**/api/v1/workflows/42', (route) => route.fulfill({
    json: {
      id: 42, projectId: 7, name: '작업 정리', enabled: true,
      activeVersion: { no: 2, createdAt: '2026-11-22T10:00:00Z', createdBy: null },
      draftYaml: YAML, draftUpdatedAt: '2026-11-22T10:00:00Z', draftProblems: [],
    } satisfies WorkflowDetail,
  }))
  await page.route('**/api/v1/workflows/validate', (route) => route.fulfill({ json: { problems: [] } }))
  await page.route('**/api/v1/workflows/42/versions', (route) => route.fulfill({
    json: [
      { versionNo: 2, createdAt: '2026-11-22T10:00:00Z', createdBy: null, activeRuns: 0 },
      { versionNo: 1, createdAt: '2026-11-21T10:00:00Z', createdBy: null, activeRuns: 0 },
    ] satisfies WorkflowVersionSummary[],
  }))
  await page.route(/\/api\/v1\/workflows\/42\/versions\/\d+$/, (route) => route.fulfill({
    json: {
      versionNo: Number(route.request().url().split('/').pop()), sourceYaml: YAML,
      model: { schema: '', roles: [], shared: [], nodes: [], start: [], layout: [] },
    } satisfies WorkflowVersionDetail,
  }))
}

/** select 가 네이티브 모양을 끄고 높이 32px 이며, 오른쪽 끝 화살표 자리를 눌러도 select 가 포커스를 받는다. */
async function expectDrawnSelect(select: Locator) {
  await expect(select).toHaveCSS('appearance', 'none')
  const box = (await select.boundingBox())!
  expect(Math.abs(box.height - 32)).toBeLessThanOrEqual(0.5)
  // 화살표(pointer-events-none)는 클릭을 가로막지 않는다 — 오른쪽 끝에서 12px 안쪽을 누른다
  await select.page().mouse.click(box.x + box.width - 12, box.y + box.height / 2)
  await expect(select).toBeFocused()
  // 열린 네이티브 목록을 닫는다
  await select.page().keyboard.press('Escape')
}

test('workflowSelects_appearanceNone_height32_chevronClickFocuses', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await mockPublishedWorkflow(page)
  await page.goto('/projects/WP/workflow')

  // 게시 이력 탭의 버전 비교 select
  await page.getByRole('tab', { name: '게시 이력' }).click()
  await expectDrawnSelect(page.getByRole('combobox', { name: '기준 버전' }))

  // 노드 서랍(데스크톱은 complementary, 흐름 탭)의 반복 알림 횟수 select — 노드는 키보드로 연다
  await page.getByRole('tab', { name: '그래프' }).click()
  const sheet = page.getByRole('complementary', { name: '노드 설정' })
  const node = page.locator('.react-flow__node').filter({ hasText: '개발' })
  await node.first().focus()
  await page.keyboard.press('Enter')
  await expect(sheet).toBeVisible()
  await sheet.getByRole('tab', { name: '흐름' }).click()
  await expectDrawnSelect(sheet.getByRole('combobox', { name: '반복 알림 횟수' }))

  // 쓸 수 있는 select 에 비활성 option(「선택」 자리표시)이 있어도 흐리지 않는다 — 흐림은 select 자체가 비활성일 때만(PR #2973 리뷰)
  await sheet.getByRole('radio', { name: '직접 지정' }).click()
  const target = sheet.getByRole('combobox', { name: '조치 필요 시 도착 노드' })
  await expect(target).toBeEnabled()
  await expect(target.locator('option[disabled]')).toHaveCount(1)
  await expect(target.locator('..')).toHaveCSS('opacity', '1')

  // 머리 줄 워크플로우 선택기도 같은 공용 select 다(WP-2978 뒤 옮김)
  await expectDrawnSelect(page.getByRole('combobox', { name: '워크플로우 선택' }))
})
