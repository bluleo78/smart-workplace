import type { Page } from '@playwright/test'

import type { WorkflowDetail, WorkflowSummary } from '../../../src/lib/workflows'
import { createProject } from '../../factories/project.factory'
import { expect, test } from '../../fixtures/auth.fixture'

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

/** 두 상자의 세로 범위가 겹친다 — 같은 줄에 있다 */
function expectSameRow(a: { y: number, height: number }, b: { y: number, height: number }, message: string) {
  expect(a.y, message).toBeLessThan(b.y + b.height)
  expect(a.y + a.height, message).toBeGreaterThan(b.y)
}

/** label 안 글자 마디마다 — 각 어절이 차지한 줄 수와 마디 전체의 줄 수를 잰다(Range 의 줄 상자 top 을 센다). */
function measureWords(label: Element) {
  const lineCount = (r: Range) => new Set([...r.getClientRects()].map((b) => Math.round(b.top))).size
  const walker = document.createTreeWalker(label, NodeFilter.SHOW_TEXT)
  const texts: { text: string, lines: number, words: { word: string, lines: number }[] }[] = []
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    const text = node.textContent ?? ''
    if (!text.trim()) continue
    const all = document.createRange()
    all.selectNodeContents(node)
    const words: { word: string, lines: number }[] = []
    let at = 0
    for (const word of text.split(' ')) {
      const r = document.createRange()
      r.setStart(node, at)
      r.setEnd(node, at + word.length)
      words.push({ word, lines: lineCount(r) })
      at += word.length + 1
    }
    texts.push({ text, lines: lineCount(all), words })
  }
  return texts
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
    // 스위치와 상태 문구는 같은 줄에 있다(줄바꿈 없는 묶음 — 내려가는 것은 안내 문구뿐)
    const switchBox = (await toggle.boundingBox())!
    const statusBox = (await page.getByTestId('workflow-enable-switch-group').getByText('사용 안 함').boundingBox())!
    expectSameRow(statusBox, switchBox, '상태 문구가 스위치 줄에 있다')
    // 선택기가 스위치 자리에 밀려 화살표만(42px) 남지 않는다 — 고른 워크플로우 이름을 읽을 폭이 남고, 모자라면 스위치가 아래 줄로 내려간다
    const picker = (await page.getByRole('combobox', { name: '워크플로우 선택' }).boundingBox())!
    expect(picker.width, '선택기 폭').toBeGreaterThanOrEqual(100)
    // 스위치는 선택기와 겹치지 않는다(같은 줄이면 오른쪽, 아니면 아래 줄)
    expect(switchBox.x >= picker.x + picker.width || switchBox.y >= picker.y + picker.height, '스위치가 선택기와 겹치지 않는다').toBe(true)
    // 붐비는 머리줄(문제 배지 + 안내)도 화면 가로를 넘지 않는다 — 문서만 보면 overflow 숨김 안에서 넘친 것을 놓치므로 머리줄 요소 자체도 본다
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    const header = await page.getByTestId('workflow-header-main').evaluate((el) => ({
      scrollWidth: el.scrollWidth, clientWidth: el.clientWidth, right: el.getBoundingClientRect().right, viewport: window.innerWidth,
    }))
    expect(header.scrollWidth, '머리줄 안 넘침').toBeLessThanOrEqual(header.clientWidth)
    expect(header.right, '머리줄 오른쪽 끝').toBeLessThanOrEqual(header.viewport)
  })
}
