import type { Page } from '@playwright/test'

import type { WorkflowDetail, WorkflowSummary } from '../../../src/lib/workflows'
import { createProject } from '../../factories/project.factory'
import { expect, test } from '../../fixtures/auth.fixture'
import { measureWords } from '../../fixtures/layout'

// WP-3041 — 좁은 폭 워크플로우 머리줄의 「워크플로우 사용」 스위치 옆 문구가 한글 글자 중간에서 끊겼다(「사용 안 / 함」, 「있 / 습니다」).
// 줄이 어디서 바뀌는지·머리줄이 넘치는지는 jsdom 이 잴 수 없어 브라우저에서 본다.

/** 게시 버전이 없는 초안 워크플로우 — 「게시하면 켤 수 있습니다」 안내와 문제 배지(오류·경고)가 함께 보여 머리줄이 가장 붐비는 상태. */
async function mockDraftWorkflow(page: Page) {
  await page.route('**/api/v1/projects/WP', (route) => route.fulfill({
    json: createProject({ id: 7, key: 'WP', viewerRole: 'OWNER' }),
  }))
  await page.route('**/api/v1/projects/7/workflows', (route) => route.fulfill({
    json: [{ id: 42, name: '작업 정리', enabled: false, activeVersionNo: null, draftChanged: true, manualStart: true, assignedStart: true }] satisfies WorkflowSummary[],
  }))
  const problems = [
    { severity: 'ERROR' as const, code: 'YAML_EMPTY', message: '내용이 비어 있습니다', line: 1, column: 1, nodeKey: null },
    { severity: 'WARNING' as const, code: 'W1', message: '경고 하나', line: 1, column: 1, nodeKey: null },
    { severity: 'WARNING' as const, code: 'W2', message: '경고 둘', line: 1, column: 1, nodeKey: null },
  ]
  await page.route('**/api/v1/workflows/42', (route) => route.fulfill({
    json: {
      id: 42, projectId: 7, name: '작업 정리', enabled: false, activeVersion: null,
      draftYaml: '', draftUpdatedAt: '2026-12-19T10:00:00Z', draftProblems: problems,
    } satisfies WorkflowDetail,
  }))
  await page.route('**/api/v1/workflows/validate', (route) => route.fulfill({ json: { problems } }))
  await page.route('**/api/v1/workflows/42/versions', (route) => route.fulfill({ json: [] }))
}

for (const width of [390, 340]) {
  test(`토글 문구가 어절 중간에서 끊기지 않고 머리줄이 넘치지 않는다 — ${width}px (WP-3041)`, { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width, height: 844 })
    await mockDraftWorkflow(page)
    await page.goto('/projects/WP/workflow')
    const toggle = page.getByRole('switch', { name: '워크플로우 사용' })
    await expect(toggle).toBeVisible()
    await expect(toggle).toBeDisabled()

    const texts = await toggle.locator('xpath=ancestor::label[1]').evaluate(measureWords)
    expect(texts.map((t) => t.text)).toEqual(['사용 안 함', '게시하면 켤 수 있습니다'])
    // 상태 문구는 한 줄
    expect(texts[0].lines).toBe(1)
    // 안내 문구는 어절마다 한 줄 안에 있다(어절 사이에서만 줄이 바뀐다)
    for (const w of texts[1].words) expect(w, w.word).toMatchObject({ lines: 1 })
    // 붐비는 머리줄(문제 배지 + 안내)도 화면 가로를 넘지 않는다
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  })
}
