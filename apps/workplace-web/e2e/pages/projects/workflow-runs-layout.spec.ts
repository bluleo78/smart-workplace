// 워크플로우 실행 보기 세 칸 배치(WP-2237) — 넓은 폭 목록 | 그래프 | 이동 기록이 남은 높이를 채우고, 캔버스는 처음에 맞춤으로 열리며,
// 좁은 폭은 목록 → 상세 → 「‹ 실행 목록」·뒤로 가기로 한 칸씩 오간다. 기하(높이·경계·상자 안)는 jsdom 이 잴 수 없어 E2E 로 본다.
import type { Locator, Page } from '@playwright/test'

import { createProject } from '../../factories/project.factory'
import { expect, test } from '../../fixtures/auth.fixture'
import { expectInside, expectStartAligned } from '../../fixtures/layout'
import { expectNoHorizontalOverflow } from '../../fixtures/mobile.fixture'
import { measureBox, nextFrame } from '../../fixtures/wait'

const runUser = { id: 3, username: 'kim', name: '김', kind: 'HUMAN' }
const runNode = (key: string, type: string, extra: object = {}) => ({
  key, type, use: [], requires: [], outputs: [], outcomes: [], conditions: [], ...extra,
})
const runOutcome = (key: string, to: string) => ({ key, to, requireComment: false })

/** 실행 버전 모델 — start→dev(done→review, ask→dev_ask), review(merged→end, rework→dev). 아래 RUN_YAML 과 같은 그림이다. */
function runModel() {
  return {
    schema: 'v1', roles: [], shared: [], start: [], layout: [],
    nodes: [
      runNode('start', 'start', { defaultTo: 'dev' }),
      runNode('dev', 'human_task', { name: '개발', outcomes: [runOutcome('done', 'review'), runOutcome('ask', 'dev_ask')] }),
      runNode('dev_ask', 'human_task', { returnTo: 'dev', outcomes: [runOutcome('answered', 'dev')] }),
      runNode('review', 'human_task', { name: '리뷰', outcomes: [runOutcome('merged', 'end'), runOutcome('rework', 'dev')] }),
      runNode('end', 'end'),
    ],
  }
}

/** 실행 버전 원문 — 캔버스가 이 YAML 을 그린다(실행이 걸린 버전 v2 의 sourceYaml). */
const RUN_YAML = `schema: genia/workflow@1
roles: {}
nodes:
  start: { type: start }
  dev:
    type: human_task
    name: 개발
    outcomes:
      done: { to: review }
      ask: { to: dev_ask }
  dev_ask:
    type: human_task
    returnTo: dev
    outcomes:
      answered: { to: dev }
  review:
    type: human_task
    name: 리뷰
    outcomes:
      merged: { to: end }
      rework: { to: dev }
  end: { type: end }
start:
  - { when: { label: go }, to: dev }
`

/** 노드 방문 한 줄 — 기본은 정상으로 떠난 방문. */
const runVisit = (id: number, nodeKey: string, nodeName: string | null, extra: object = {}) => ({
  id, nodeKey, nodeName, visitNo: 1, status: 'COMPLETED', assignees: [], workflowAssigned: [], outcome: null, outputs: null,
  commentId: null, waitingReason: null, error: null, actor: null, enteredAt: '2026-11-20T01:00:00Z', leftAt: '2026-11-20T02:00:00Z', viaReturn: false, ...extra,
})

/** 실행 상세 응답 — 개발을 지나 리뷰에서 진행 중(RUNNING)인 실행. */
function runDetailBody(runId: number) {
  return {
    run: {
      runId, workflowId: 42, versionNo: 2, issueId: runId * 10, issueNumber: runId * 10, issueKey: 'WP-' + runId * 10, title: '로그인 개선 ' + runId,
      status: 'RUNNING', revision: 3, currentNode: 'review', startedBy: runUser, startedAt: '2026-11-20T00:00:00Z', endedAt: null, context: {},
    },
    nodeRuns: [
      runVisit(1, 'start', null, { outcome: 'go', actor: runUser, enteredAt: '2026-11-20T00:00:00Z', leftAt: '2026-11-20T00:00:01Z' }),
      runVisit(2, 'dev', '개발', { outcome: 'done', actor: runUser, enteredAt: '2026-11-20T00:00:01Z', leftAt: '2026-11-20T01:00:00Z' }),
      runVisit(3, 'review', '리뷰', { status: 'ACTIVE', assignees: [runUser], enteredAt: '2026-11-20T01:00:00Z', leftAt: null }),
    ],
    events: [],
    model: runModel(),
  }
}

/** 실행 목록 한 줄 — 리뷰에서 한 시간째 진행 중인 실행. */
const runListItem = (runId: number) => ({
  runId, issueId: runId * 10, issueNumber: runId * 10, issueKey: 'WP-' + runId * 10, title: '로그인 개선 ' + runId, status: 'RUNNING', currentNode: 'review',
  currentNodeName: '리뷰', assignees: [runUser], enteredAt: new Date(Date.now() - 3600_000).toISOString(),
  startedAt: '2026-11-20T00:00:00Z', versionNo: 2,
})

/** 실행 보기가 부르는 프로젝트·정의·목록·건수·버전 목록·실행 상세·실행 버전(v2 원문)을 스텁한다. */
async function mockRunsView(page: Page) {
  await page.route('**/api/v1/projects/WP', (route) => route.fulfill({
    json: createProject({ id: 7, key: 'WP', viewerRole: 'OWNER' }),
  }))
  await page.route('**/api/v1/projects/7/workflows', (route) => route.fulfill({
    json: [{ id: 42, name: '작업 정리', enabled: true, activeVersionNo: 2, draftChanged: false, manualStart: true, assignedStart: true }],
  }))
  await page.route('**/api/v1/workflows/42', (route) => route.fulfill({
    json: {
      id: 42, projectId: 7, name: '작업 정리', enabled: true, activeVersion: { no: 2, createdAt: '2026-11-22T10:00:00Z', createdBy: null },
      draftYaml: RUN_YAML, draftUpdatedAt: '2026-11-22T10:00:00Z', draftProblems: [],
    },
  }))
  await page.route('**/api/v1/workflows/validate', (route) => route.fulfill({ json: { problems: [] } }))
  await page.route('**/api/v1/workflows/42/runs?*', (route) => route.fulfill({
    json: { items: [runListItem(1), runListItem(2)], nextCursor: null },
  }))
  await page.route('**/api/v1/workflows/42/run-counts', (route) => route.fulfill({
    json: { counts: { review: 2 }, byStatus: { RUNNING: 2, WAITING: 0, SUSPENDED: 0, COMPLETED: 0, CANCELED: 0 } },
  }))
  await page.route('**/api/v1/workflows/42/versions', (route) => route.fulfill({
    json: [{ versionNo: 2, createdAt: '2026-11-22T10:00:00Z', createdBy: null, activeRuns: 2 }],
  }))
  await page.route('**/api/v1/workflows/42/versions/2', (route) => route.fulfill({
    json: { versionNo: 2, sourceYaml: RUN_YAML, model: runModel() },
  }))
  await page.route('**/api/v1/workflow-runs/*', (route) => route.fulfill({
    json: runDetailBody(Number(new URL(route.request().url()).pathname.split('/').pop())),
  }))
}

/** 탭 패널의 안쪽 여백(p-4 = 16px) — 실행 보기 영역의 바닥이 패널 바닥에서 이만큼 위에 있어야 남은 높이를 다 채운 것이다 */
const TAB_PANEL_PADDING = 16

/** 상자 높이·위치가 기대값과 ±2px 안에서 맞을 때까지 기다린다(레이아웃·폰트가 자리 잡는 동안). */
async function expectSpan(target: Locator, top: number, height: number) {
  await expect.poll(async () => {
    const box = await target.boundingBox()
    return box ? Math.abs(box.y - top) <= 2 && Math.abs(box.height - height) <= 2 : false
  }).toBe(true)
}

test('workflowRuns_wide_threePanesFillHeight_bordersTopToBottom', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await mockRunsView(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/projects/WP/workflow?view=runs&run=1')
  const list = page.getByTestId('runs-list-pane')
  const detail = page.getByTestId('run-detail')
  const moves = page.getByRole('region', { name: '이동 기록' })
  await expect(detail).toBeVisible()
  await expect(moves).toBeVisible()
  await expect(list.getByRole('button', { name: /로그인 개선 1/ })).toBeVisible()
  await expect(page.getByTestId('workflow-canvas')).toBeVisible()

  // 실행 보기 영역 = 세 칸을 담은 grid. 영역은 탭 패널(p-4) 바닥까지 남은 높이를 채운다.
  const area = page.getByTestId('runs-grid')
  const areaBox = (await area.boundingBox())!
  const panel = (await page.getByRole('tabpanel').boundingBox())!
  expect(Math.abs(areaBox.y + areaBox.height - (panel.y + panel.height - TAB_PANEL_PADDING))).toBeLessThanOrEqual(2)
  expect(areaBox.height).toBeGreaterThan(500)

  // 세 칸 모두 영역 높이를 위아래로 채운다(±2px) — 내용 길이에 따라 칸이 짧아지면 경계선이 중간에서 끊긴다.
  for (const pane of [list, detail, moves]) await expectSpan(pane, areaBox.y, areaBox.height)

  // 왼쪽 → 가운데 → 오른쪽 순서로 나란히 놓인다
  const [listBox, detailBox, movesBox] = await Promise.all([list.boundingBox(), detail.boundingBox(), moves.boundingBox()])
  expect(listBox!.x + listBox!.width).toBeLessThanOrEqual(detailBox!.x + 1)
  expect(detailBox!.x + detailBox!.width).toBeLessThanOrEqual(movesBox!.x + 1)
  expect(Math.abs(listBox!.width - 300)).toBeLessThanOrEqual(2)
  expect(Math.abs(movesBox!.width - 260)).toBeLessThanOrEqual(2)

  // 칸 사이 경계 — 가운데·오른쪽 칸의 왼쪽 테두리가 실선으로 있고, 칸이 영역 높이를 채우므로 위에서 아래까지 이어진다.
  for (const pane of [detail, moves]) {
    const border = await pane.evaluate((node) => {
      const style = getComputedStyle(node)
      return { width: parseFloat(style.borderLeftWidth), style: style.borderLeftStyle }
    })
    expect(border.width).toBeGreaterThanOrEqual(1)
    expect(border.style).toBe('solid')
  }
})

test('workflowRuns_canvas_fitsAllNodesOnOpen', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await mockRunsView(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/projects/WP/workflow?view=runs&run=1')
  const canvas = page.getByTestId('workflow-canvas')
  const nodes = canvas.locator('.react-flow__node')
  // 질문 노드(dev_ask)는 기본으로 숨기므로 보이는 노드는 시작·개발·리뷰·끝 넷 이상이다
  await expect.poll(() => nodes.count()).toBeGreaterThanOrEqual(4)

  // 처음 맞춤이 끝나면 모든 노드 상자가 캔버스 상자 안에 든다 — 맞춤 전 기본 시야면 일부가 밖으로 잘린다.
  await expect.poll(async () => {
    const frame = await canvas.boundingBox()
    if (!frame) return false
    const boxes = await nodes.evaluateAll((els) => els.map((el) => {
      const r = el.getBoundingClientRect()
      return { x: r.x, y: r.y, width: r.width, height: r.height }
    }))
    return boxes.length >= 4 && boxes.every((b) => b.width > 0
      && b.x >= frame.x - 1 && b.y >= frame.y - 1
      && b.x + b.width <= frame.x + frame.width + 1 && b.y + b.height <= frame.y + frame.height + 1)
  }).toBe(true)
})

// 도형(시작·끝·분기)의 바깥 상자 폭은 이름 길이에 딱 맞다(nodeSize) — ✓·머문 시간이 같은 줄에서 폭을 차지하면 이름이 0폭(…)으로 잘린다.
// 지나온 시작 노드의 이름 글자가 보이고 잘리지 않는지 본다(✓·머문 시간은 흐름 밖에 얹는다).
test('workflowRuns_canvas_passedShapeNameNotClipped', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await mockRunsView(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/projects/WP/workflow?view=runs&run=1')
  const start = page.getByTestId('workflow-canvas').locator('.react-flow__node[data-id="start"]')
  await expect(start.locator('[data-paint="passed"]')).toBeVisible()
  await expect(start.getByRole('img', { name: '지나온 노드' })).toBeVisible()
  const name = start.locator('span.truncate', { hasText: 'start' })
  await expect(name).toBeVisible()
  const size = await name.evaluate((el) => ({ client: el.clientWidth, scroll: el.scrollWidth }))
  expect(size.client).toBeGreaterThan(10)
  expect(size.scroll).toBeLessThanOrEqual(size.client + 1)
})

test('workflowRuns_narrow_listThenDetail_backButtonAndHistoryBack', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await mockRunsView(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/projects/WP/workflow?view=runs')
  const list = page.getByTestId('runs-list-pane')
  const detail = page.getByTestId('run-detail')
  const row = list.getByRole('button', { name: /로그인 개선 1/ })

  // 고르기 전에는 목록만 — 상세 자리 안내도 숨는다
  await expect(row).toBeVisible()
  await expect(detail).toHaveCount(0)
  await expect(page.getByText('실행을 고르면 여기에 상세가 보입니다.')).toBeHidden()

  // 줄을 누르면 목록을 숨기고 상세만 — 캔버스는 고정 높이 360px
  await row.click()
  await expect(detail).toBeVisible()
  await expect(list).toBeHidden()
  const frame = page.getByTestId('workflow-canvas').locator('..')
  await expect.poll(async () => Math.abs(((await frame.boundingBox())?.height ?? 0) - 360)).toBeLessThanOrEqual(2)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)

  // 「‹ 실행 목록」으로 목록에 돌아간다
  await page.getByRole('button', { name: '‹ 실행 목록' }).click()
  await expect(row).toBeVisible()
  await expect(detail).toHaveCount(0)

  // 다시 고른 뒤 브라우저 뒤로 가기로도 목록에 돌아간다(선택은 주소 ?run= 에 push)
  await row.click()
  await expect(detail).toBeVisible()
  await page.goBack()
  await expect(row).toBeVisible()
  await expect(detail).toHaveCount(0)
})

/** 띄어쓰기 없는 긴 질문 — 브라우저는 주소를 「/」·「-」 뒤에서는 끊으므로, 끊을 곳 없는 토큰이 가장 넓은 칸(1024px 창)도 넘게 한다(WP-3546 리뷰 후속). */
const LONG_URL_QUESTION = 'https://example.com/share?token=' + 'a1B2c3D4'.repeat(25)

/** 이동 기록이 긴 실행 — 개발·리뷰를 여러 번 오가 기록이 10줄 넘게 쌓이고, 한 줄은 긴 주소를 물은 질문인 상세(WP-3546). mockRunsView 뒤에 부르면 나중 라우트가 이긴다. */
async function mockLongMoves(page: Page) {
  const at = (hour: number) => new Date(Date.UTC(2026, 10, 20, hour)).toISOString()
  // 개발·리뷰를 번갈아 10번 떠난 방문 — id 2~11, 한 시간씩 뒤로 간다. 두 번째 개발은 질문으로 떠나 다음 방문이 질문 단계다
  const loops = Array.from({ length: 10 }, (_, i) => {
    const base = { visitNo: Math.floor(i / 2) + 1, actor: runUser, enteredAt: at(i + 1), leftAt: at(i + 2) }
    if (i === 2) return runVisit(i + 2, 'dev', '개발', { ...base, outcome: 'ask' })
    if (i === 3) return runVisit(i + 2, 'dev_ask', null, { ...base, visitNo: 1, outcome: 'answered' })
    return i % 2 === 0 ? runVisit(i + 2, 'dev', '개발', { ...base, outcome: 'done' }) : runVisit(i + 2, 'review', '리뷰', { ...base, outcome: 'rework' })
  })
  await page.route('**/api/v1/workflow-runs/*', (route) => {
    const body = runDetailBody(Number(new URL(route.request().url()).pathname.split('/').pop()))
    return route.fulfill({ json: {
      ...body,
      run: { ...body.run, context: { _qa: [{ answerNode: 'dev_ask', question: LONG_URL_QUESTION, answer: '네' }] } },
      nodeRuns: [
        body.nodeRuns[0],
        ...loops,
        runVisit(12, 'review', '리뷰', { visitNo: 6, status: 'ACTIVE', assignees: [runUser], enteredAt: at(11), leftAt: null }),
      ],
    } })
  })
}

// 좁은 폭은 칸이 위아래로 쌓인다 — 칸이 내용보다 줄면 이동 기록이 그래프 위에 겹치고, 남는 높이를 행에 나눠 주면 사이가 벌어진다(WP-3546).
for (const { width, height, kind } of [
  { width: 1024, height: 768, kind: 'long' }, { width: 1024, height: 768, kind: 'short' },
  // 390 짧은 기록은 844 에선 겹치지 않아(18.8px 벌어질 뿐) 높이를 640 으로 줄여 겹침을 잡는다
  { width: 390, height: 844, kind: 'long' }, { width: 390, height: 640, kind: 'short' },
  // 남는 높이가 행에 나뉘는 경우 — 800px 창은 실행 영역이 768px(= @3xl)이라 넓은 배치가 되므로 768px 창을 쓴다
  { width: 768, height: 1200, kind: 'short' },
] as const) {
  test(`workflowRuns_narrow_movesBelowCanvas_${width}x${height}_${kind}`, { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await mockRunsView(page)
    if (kind === 'long') await mockLongMoves(page)
    await page.setViewportSize({ width, height })
    await page.goto('/projects/WP/workflow?view=runs&run=1')
    const frame = page.getByTestId('workflow-canvas').locator('..')
    const detail = page.getByTestId('run-detail')
    const moves = page.getByTestId('run-moves')
    const grid = page.getByTestId('runs-grid')
    await expect(page.getByTestId('workflow-canvas')).toBeVisible()
    // 긴 기록 목이 실제로 먹혔는지 — 시작 방문은 첫 이동 줄에 합쳐져 방문 12건이 11줄이다
    if (kind === 'long') {
      await expect(moves.locator('li')).toHaveCount(11)
      await expect(moves.getByText(LONG_URL_QUESTION)).toBeVisible()
    }

    // 이동 기록은 그래프 바로 아래(grid gap-4 = 16px) — 음수면 겹침, 크면 벌어짐
    await expect(async () => {
      const [f, m] = await Promise.all([measureBox(frame), measureBox(moves)])
      const gap = m.y - (f.y + f.height)
      expect(gap).toBeGreaterThanOrEqual(14)
      expect(gap).toBeLessThanOrEqual(18)
    }).toPass({ timeout: 5000 })

    // 한 열 배치(좁은 폭)임을 확인
    await expectStartAligned(moves, detail)

    // 끝까지 스크롤하면 마지막 이동 기록까지 상자 안에 들어온다
    await grid.evaluate((el) => { el.scrollTop = el.scrollHeight })
    await expectInside(moves.locator('li').last(), grid)
    // 가로 넘침이 없다 — 실행 영역이 스스로 스크롤하는 상자라 문서 폭만 보면 안쪽 넘침을 놓친다
    expect(await grid.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
    await expectNoHorizontalOverflow(page, width)
  })
}

// 넓은 폭은 이동 기록 칸이 스스로 스크롤하는 상자라, 긴 주소가 끊기지 않으면 칸 안이 가로로 밀린다(WP-3546 리뷰 후속).
test('workflowRuns_wide_longUrlQuestion_wrapsInMovesPane', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await mockRunsView(page)
  await mockLongMoves(page)
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto('/projects/WP/workflow?view=runs&run=1')
  const moves = page.getByTestId('run-moves')
  await expect(moves.getByText(LONG_URL_QUESTION)).toBeVisible()
  expect(await moves.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
})

// 좁은 폭은 목록과 상세가 같은 상자의 스크롤을 쓴다 — 받아 둔 실행은 곧바로 내용이 차서, 되돌리지 않으면 목록을 내린 만큼 상세가 중간부터 열린다(WP-3546 리뷰 후속).
test('workflowRuns_narrow_openFromScrolledList_startsAtTop', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await mockRunsView(page)
  await mockLongMoves(page)
  await page.route('**/api/v1/workflows/42/runs?*', (route) => route.fulfill({
    json: {
      items: Array.from({ length: 30 }, (_, i) => runListItem(i + 1)),
      nextCursor: null,
    },
  }))
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/projects/WP/workflow?view=runs')
  const grid = page.getByTestId('runs-grid')
  const lastRow = page.getByTestId('runs-list-pane').getByRole('button', { name: /로그인 개선 30/ })
  const back = page.getByRole('button', { name: '‹ 실행 목록' })
  const scrollTop = () => grid.evaluate((el) => el.scrollTop)

  // 목록을 끝까지 내린 채 한 번 열어 상세를 받아 두고, 상세도 끝까지 내린 뒤 돌아온다 — 목록은 보던 자리 그대로다
  await expect(lastRow).toBeVisible()
  await grid.evaluate((el) => { el.scrollTop = el.scrollHeight })
  const listTop = await scrollTop()
  expect(listTop).toBeGreaterThan(100)
  await lastRow.click()
  await expect(page.getByTestId('run-moves').locator('li')).toHaveCount(11)
  await grid.evaluate((el) => { el.scrollTop = el.scrollHeight })
  await page.goBack()
  await expect(lastRow).toBeInViewport()
  expect(await scrollTop()).toBe(listTop)

  // 받아 둔 실행을 다시 열어도 상세는 머리부터 보인다
  await lastRow.click()
  await expect(page.getByTestId('run-moves').locator('li')).toHaveCount(11)
  expect(await scrollTop()).toBe(0)
  await expect(back).toBeInViewport()

  // 줄을 누르지 않고 브라우저 앞으로 가기로 들어가도, 돌아오면 그때 보던 자리다
  await page.goBack()
  await expect(lastRow).toBeVisible()
  await grid.evaluate((el) => { el.scrollTop = 150 })
  // 화면은 scroll 이벤트에서 자리를 적고 그 이벤트는 다음 프레임에 온다 — 사람이 본 자리가 된 뒤에 떠난다(WP-3594).
  await nextFrame(page)
  await page.goForward()
  await expect(back).toBeInViewport()
  await page.goBack()
  await expect(lastRow).toBeVisible()
  expect(await scrollTop()).toBe(150)
})
