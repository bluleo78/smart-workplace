import type { Locator, Page } from '@playwright/test'

import { parse } from 'yaml'

import type { WorkflowDetail, WorkflowSummary, WorkflowVersionDetail, WorkflowVersionSummary } from '../../../src/lib/workflows'
import { HEADER_NARROW_WIDTH } from '../../../src/hooks/useNarrowWidth'
import { createProject } from '../../factories/project.factory'
import { expect, test } from '../../fixtures/auth.fixture'
import { expectTheme, withTheme } from '../../fixtures/contrast'
import { startImeComposition } from '../../fixtures/ime'
import { measureBox } from '../../fixtures/wait'

/**
 * 워크플로우 YAML 편집기(CodeMirror 6, WP-2548) 도우미.
 * 편집 영역은 contenteditable(role textbox) 이라 inputValue/toHaveValue 가 없고, 화면 밖 줄은 DOM 에 없어 innerText 로도 못 읽는다.
 * CM6 가 .cm-content 에 붙이는 cmView 로 문서 전체 글자·선택 위치를 읽는다.
 */
function yamlEditor(page: Page) {
  return page.getByRole('textbox', { name: '워크플로우 YAML' })
}

/** .cm-content 에 CM6 가 붙이는 뷰 참조 — CM6 6.4x 는 cmTile, 옛 버전은 cmView 에 붙인다 */
type CmNode = { cmTile?: { view: unknown }; cmView?: { view: unknown } }

/** 편집기 문서 전체 글자 */
async function readEditorValue(page: Page): Promise<string> {
  return page.locator('.cm-content').evaluate((node) => {
    const holder = node as unknown as CmNode
    const view = (holder.cmTile ?? holder.cmView)!.view as { state: { doc: { toString(): string } } }
    return view.state.doc.toString()
  })
}

/** 편집기 커서(선택 머리)의 문서 안 글자 위치 */
async function readEditorCursor(page: Page): Promise<number> {
  return page.locator('.cm-content').evaluate((node) => {
    const holder = node as unknown as CmNode
    const view = (holder.cmTile ?? holder.cmView)!.view as { state: { selection: { main: { head: number } } } }
    return view.state.selection.main.head
  })
}

/** 줄 번호 거터의 실제 번호 칸 — CM6 가 폭 잡이로 넣는 숨은 칸(visibility: hidden)은 뺀다 */
function gutterNumbers(page: Page) {
  return page.locator('.cm-lineNumbers .cm-gutterElement:not([style*="visibility: hidden"])')
}

/** 실제 라우터가 읽는 등록된 초안과 검증 응답을 스텁한다. */
async function mockWorkflow(page: Page, yaml = 'name: 작업 정리\nnodes:\n  review:\n    type: agent_task', draftUpdatedAt = '2026-11-22T10:00:00Z') {
  await page.route('**/api/v1/projects/WP', (route) => route.fulfill({
    json: createProject({ id: 7, key: 'WP', viewerRole: 'OWNER' }),
  }))
  await page.route('**/api/v1/projects/7/workflows', (route) => route.fulfill({
    json: [{ id: 42, name: '작업 정리', enabled: false, activeVersionNo: null, draftChanged: true }],
  }))
  await page.route('**/api/v1/workflows/42', (route) => route.fulfill({
    json: {
      id: 42, projectId: 7, name: '작업 정리', enabled: false, activeVersion: null,
      draftYaml: yaml, draftUpdatedAt, draftProblems: [],
    },
  }))
  await page.route('**/api/v1/workflows/validate', (route) => route.fulfill({
    json: {
      problems: [{ severity: 'WARNING', code: 'REVIEW', message: '검토 단계를 확인하세요.', line: 3, column: 3, nodeKey: 'review' }],
    },
  }))
}

/** 실제 라우터와 브라우저에서 편집하면 서버 검증이 행 위치를 편집기 커서에 연결한다. */
test('프로젝트 워크플로우 탭에서 YAML 경고 위치를 찾아간다', { tag: ['@wiring'] }, async ({ authenticatedPage: page }) => {
  await mockWorkflow(page)
  await page.goto('/projects/WP/cycles')
  await page.getByRole('navigation', { name: '프로젝트 탭' }).getByRole('link', { name: '워크플로우' }).click()
  await expect(page).toHaveURL(/\/projects\/WP\/workflow$/)

  // 기본 보기는 그래프 — YAML 보기로 바꿔 편집기를 연다
  await page.getByRole('tab', { name: 'YAML' }).click()
  const editor = yamlEditor(page)
  await editor.fill('name: 수정\nnodes:\n  review: {}')
  await expect.poll(() => readEditorValue(page)).toBe('name: 수정\nnodes:\n  review: {}')
  await page.getByRole('button', { name: /3행 3열.*검토 단계를 확인하세요/ }).click()
  await expect(editor).toBeFocused()
  expect(await readEditorCursor(page)).toBe('name: 수정\nnodes:\n  '.length)
  const publish = page.getByRole('button', { name: '게시', exact: true })
  await expect(publish).toBeEnabled()
  await expect(page.getByText('사용 안 함')).toBeVisible()
  await publish.click()
  const confirmation = page.getByRole('dialog', { name: '워크플로우 게시' })
  await expect(confirmation.getByText('진행 중 실행 0은 시작한 버전으로 계속')).toBeVisible()
  await expect(confirmation.getByRole('button', { name: '게시', exact: true })).toBeEnabled()
})

test('workflowTab_desktopShowsProblemsBesideEditor_mobileStacksProblems', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await mockWorkflow(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/projects/WP/workflow?view=yaml')
  const editor = yamlEditor(page)
  const frame = page.getByTestId('workflow-yaml-editor')
  const scroller = page.locator('.cm-scroller')
  const problems = page.getByRole('region', { name: '문제' })
  // WP-2546: 줄 번호는 줄마다 한 칸 — 1·2·3 줄이 차례로 있는지 본다(숨은 폭 잡이 칸은 뺀다)
  await expect(gutterNumbers(page).nth(0)).toHaveText('1')
  await expect(gutterNumbers(page).nth(1)).toHaveText('2')
  await expect(gutterNumbers(page).nth(2)).toHaveText('3')
  const frameBox = await frame.boundingBox()
  const problemBox = await problems.boundingBox()
  expect(problemBox!.x).toBeGreaterThanOrEqual(frameBox!.x + frameBox!.width)

  // WP-2202: 편집기가 남는 높이를 채우므로 스크롤이 생기도록 화면보다 긴 60줄을 넣는다.
  // 마지막 줄을 아주 길게 해 가로 스크롤도 만든다 — 줄 번호 거터는 가로로 밀려도 제자리여야 한다(WP-2548).
  await editor.fill(Array.from({ length: 60 }, (_, index) => 'step' + index + ': ' + (index === 59 ? 'x'.repeat(600) : '{}')).join('\n'))
  await expect.poll(() => scroller.evaluate((node) => node.scrollHeight > node.clientHeight)).toBe(true)
  await scroller.evaluate((node) => { node.scrollTop = 96 })
  await expect.poll(() => scroller.evaluate((node) => node.scrollTop)).toBe(96)
  // 줄 번호가 글자 줄과 같은 줄 높이로 따라온다 — 96px(4줄) 내려가면 5번 줄 번호가 첫 줄 자리(패딩 8px 아래)에 온다
  await expect.poll(() => page.evaluate(() => {
    const top = document.querySelector('.cm-scroller')!.getBoundingClientRect().top
    const fifth = [...document.querySelectorAll('.cm-lineNumbers .cm-gutterElement')].find((el) => el.textContent === '5')!
    return Math.round(fifth.getBoundingClientRect().top - top)
  })).toBe(8)
  const gutterLeft = await gutterNumbers(page).first().evaluate((node) => node.getBoundingClientRect().left)
  await scroller.evaluate((node) => { node.scrollLeft = 300 })
  await expect.poll(() => scroller.evaluate((node) => node.scrollLeft)).toBeGreaterThan(0)
  expect(await gutterNumbers(page).first().evaluate((node) => node.getBoundingClientRect().left)).toBe(gutterLeft)

  await page.setViewportSize({ width: 390, height: 844 })
  await expect.poll(async () => {
    const currentEditor = await frame.boundingBox()
    const currentProblems = await problems.boundingBox()
    return !!currentEditor && !!currentProblems && currentProblems.y >= currentEditor.y + currentEditor.height
  }).toBe(true)
})

/**
 * WP-3568: 키보드로 워크플로우를 만들면 창을 연 단추가 다시 그려지며 사라지므로 새 선택 상자가 초점을 받는다.
 * 창 닫힘(애니메이션·초점 복귀)이 끝난 뒤를 보려고 창이 사라진 다음에 단언한다. Esc 로 닫으면 연 단추로 돌아간다.
 */
for (const width of [1440, 390]) {
  test(`workflowTab_createByKeyboard_focusesPicker_escReturnsToOpener_${width}`, { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await mockWorkflow(page)
    await page.setViewportSize({ width, height: 900 })
    // 빈 목록에서 시작해 POST 마다 새 정의(51, 52)를 목록·상세에 더하는 상태 있는 스텁 — 뒤에 건 route 가 mockWorkflow 를 이긴다
    const created: WorkflowDetail[] = []
    await page.route('**/api/v1/projects/7/workflows', (route) => {
      if (route.request().method() !== 'POST') {
        return route.fulfill({
          json: created.map(({ id, name }): WorkflowSummary => ({ id, name, enabled: false, activeVersionNo: null, draftChanged: true, manualStart: false, assignedStart: false })),
        })
      }
      const item: WorkflowDetail = {
        id: 51 + created.length, projectId: 7, name: (route.request().postDataJSON() as { name: string }).name, enabled: false,
        activeVersion: null, draftYaml: 'nodes: {}', draftUpdatedAt: '2026-12-25T00:00:00Z', draftProblems: [],
      }
      created.push(item)
      // 라이브처럼 「만드는 중」(입력칸 잠김)이 한 번 그려진 뒤 응답이 오게 늦춘다 — 곧바로 답하면 창 닫힘과의 순서가 달라진다
      return new Promise((resolve) => setTimeout(resolve, 300)).then(() => route.fulfill({ json: item }))
    })
    await page.route(/\/api\/v1\/workflows\/5[12]$/, (route) => route.fulfill({
      json: created.find((item) => route.request().url().endsWith('/' + item.id)),
    }))
    await page.goto('/projects/WP/workflow')

    const opener = page.getByRole('button', { name: '워크플로우 만들기' })
    const dialog = page.getByRole('dialog', { name: '워크플로우 만들기' })
    // 좁은 폭은 폭을 잰 뒤 머리가 좁은 배치로 갈린다 — 갈린 뒤의 머리에서 선택 상자를 찾아야 갈리며 잃은 초점을 잡아낸다
    const header = width < HEADER_NARROW_WIDTH ? page.getByTestId('workflow-header-main') : page
    const picker = header.getByRole('combobox', { name: '워크플로우 선택' })
    /** 초점 있는 만들기 단추를 Enter 로 열고 이름을 넣어 Enter 로 만든다 */
    const createByKeyboard = async (name: string) => {
      await opener.focus()
      await page.keyboard.press('Enter')
      await dialog.getByLabel('이름').fill(name)
      await page.keyboard.press('Enter')
      await expect(dialog).toHaveCount(0)
    }

    // 빈 상태 단추로 만들기
    await createByKeyboard('첫째')
    await expect(picker).toHaveValue('51')
    await expect(picker).toBeFocused()

    // 머리의 「＋」로 만들기
    await createByKeyboard('둘째')
    await expect(picker).toHaveValue('52')
    await expect(picker).toBeFocused()

    // 선택 상자에서 다른 워크플로우를 골라 머리가 다시 그려져도 새 선택 상자에 남는다
    await picker.selectOption('51')
    await expect(picker).toHaveValue('51')
    await expect(picker).toBeFocused()

    // 창 폭이 바뀌어 머리 배치가 갈려도 선택 상자의 초점은 새 머리의 선택 상자가 이어받는다.
    // 모바일 폭까지 줄이면 앱 틀째 다시 그려지므로, 데스크톱 틀 안에서 머리만 갈리는 폭으로 오간다
    if (width === 1440) {
      for (const [nextWidth, narrowHeaders] of [[1100, 1], [1440, 0]]) {
        await page.setViewportSize({ width: nextWidth, height: 900 })
        await expect(page.getByTestId('workflow-header-main')).toHaveCount(narrowHeaders)
        await expect(page.getByRole('combobox', { name: '워크플로우 선택' })).toBeFocused()
      }
    }

    // Esc 로 닫으면 연 단추로 돌아간다
    await opener.focus()
    await page.keyboard.press('Enter')
    await expect(dialog).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(opener).toBeFocused()
  })
}

/** 200줄 YAML — 기본 높이를 넘겨 편집기가 안에서 스크롤돼야 하는 길이 */
const LONG_YAML = Array.from({ length: 200 }, (_, index) => 'step' + index + ': {}').join('\n')

/** 편집기 틀(테두리) 바닥이 기대 위치에서 ±6px 안에 자리 잡을 때까지 기다린다 */
async function expectBottomNear(target: Locator, bottom: number) {
  await expect.poll(async () => {
    const box = await target.boundingBox()
    return box ? Math.abs(box.y + box.height - bottom) <= 6 : false
  }).toBe(true)
}

/** CodeMirror 편집기(.cm-editor)가 편집기 틀을 빈틈없이 채운다 — height: 100% 가 풀려 글자 높이로 줄면 틀만 크고 아래가 빈다 */
async function expectEditorFillsFrame(page: Page) {
  const [cm, frame] = await Promise.all([
    page.locator('.cm-editor').boundingBox(),
    page.getByTestId('workflow-yaml-editor').boundingBox(),
  ])
  expect(cm!.height).toBeGreaterThanOrEqual(frame!.height - 4)
}

/** 페이지가 가로로 넘치지 않는다 */
async function expectNoPageHorizontalScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
}

/** 내용 끝(target 바닥) 아래에 탭 패널 스크롤 범위로 남는 여백 — 패널 아래 여백(p-4)이 남는지 본다 */
async function paneBottomGap(target: Locator) {
  return target.evaluate((node) => {
    const pane = node.closest('[role="tabpanel"]')!
    const contentEnd = node.getBoundingClientRect().bottom - pane.getBoundingClientRect().top + pane.scrollTop
    return pane.scrollHeight - contentEnd
  })
}

/** 그래프 캔버스 바닥(편집기 바닥선 기준) — 같은 창 크기의 그래프 보기에서 잰다 */
async function graphCanvasBottom(page: Page) {
  await page.getByRole('tab', { name: '그래프' }).click()
  const canvas = page.getByTestId('workflow-graph-canvas')
  await expect.poll(async () => (await canvas.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(400)
  const box = (await canvas.boundingBox())!
  await page.getByRole('tab', { name: 'YAML' }).click()
  return box.y + box.height
}

/**
 * YAML 편집기 높이 — 같은 긴 YAML 화면에서 뷰포트만 바꿔 단계로 본다.
 * 1) WP-2202: 1440×900 에서 편집기는 그래프 캔버스처럼 머리 아래 남는 높이를 채우고 페이지·본문은 세로로 넘치지 않는다. 긴 YAML 은 편집기(.cm-scroller) 안에서 스크롤하고 줄 번호가 따라온다.
 *    1024 폭은 머리가 세 줄이고 아래에 저장 줄이 있어 창 바닥과 다르다 — 같은 크기의 그래프 캔버스 바닥과 맞는지 본다.
 * 2) 넓지만 아주 낮은 창(1440×400): 편집기는 12rem 밑으로 줄지 않고, 탭 패널이 스크롤해도 아래 여백(p-4)이 남는다(리뷰 후속 ②).
 * 3) 좁은 폭(문제 패널이 아래로 내려감, 390×844·768×1024)은 최소 높이 max(24rem, 60svh) 를 지키고 탭 패널 아래 여백이 스크롤 범위에 남는다.
 *    768×1600 은 탭 패널이 내용보다 높아도 내용 묶음(grid)이 늘지 않아 문제 패널 아래에 빈 띠가 없다(리뷰 후속 ①).
 * 4) 넓은 폭에서 긴 문제 목록은 편집기 위쪽에 붙은 패널 안에서 스크롤한다(페이지가 길어지지 않는다).
 */
test('workflowYaml_heightAcrossViewports_fillsRemainingAndKeepsMinHeight_longProblemsScrollInPanel', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await mockWorkflow(page, LONG_YAML)
  // 앱 메뉴를 숨겨 1024 폭에서도 본문이 넓은 배치를 지키게 한다(WP-3398 — 좁은 창 자동 접기가 없어졌다).
  await page.addInitScript(() => localStorage.setItem('sidebar-collapsed:tasks', '1'))
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/projects/WP/workflow?view=graph')
  await expectBottomNear(page.getByTestId('workflow-graph-canvas'), 900 - 16)
  const frame = page.getByTestId('workflow-yaml-editor')
  const graphBottom = await graphCanvasBottom(page)
  await expectBottomNear(frame, 900 - 16)
  await expectBottomNear(frame, graphBottom)
  expect((await frame.boundingBox())!.height).toBeGreaterThanOrEqual(600)
  await expectEditorFillsFrame(page)
  await expectNoPageHorizontalScroll(page)
  const overflow = await page.evaluate(() => {
    const root = document.scrollingElement!
    const body = document.querySelector('[data-testid="workflow-page-body"]')!
    return { page: root.scrollHeight - window.innerHeight, body: body.scrollHeight - body.clientHeight }
  })
  expect(overflow.page).toBeLessThanOrEqual(0)
  expect(overflow.body).toBeLessThanOrEqual(0)

  // 긴 YAML 은 편집기 안에서 스크롤하고 줄 번호가 따라온다 — 480px(20줄) 내려가면 21번 줄 번호가 첫 줄 자리(패딩 8px 아래)에 온다
  await page.locator('.cm-scroller').evaluate((node) => { node.scrollTop = 480 })
  await expect.poll(() => page.locator('.cm-scroller').evaluate((node) => node.scrollTop)).toBe(480)
  await expect.poll(() => page.evaluate(() => {
    const top = document.querySelector('.cm-scroller')!.getBoundingClientRect().top
    const line = [...document.querySelectorAll('.cm-lineNumbers .cm-gutterElement')].find((el) => el.textContent === '21')
    return line ? Math.round(line.getBoundingClientRect().top - top) : null
  })).toBe(8)

  // 1024 폭은 머리가 세 줄이고 아래에 저장 줄이 있어 창 바닥과 다르다 — 같은 크기의 그래프 캔버스 바닥과 맞는지 본다
  await page.setViewportSize({ width: 1024, height: 768 })
  await expectBottomNear(frame, await graphCanvasBottom(page))
  await expectEditorFillsFrame(page)
  await expectNoPageHorizontalScroll(page)

  // 넓지만 아주 낮은 창 — 12rem 밑으로 줄지 않고 아래 여백이 남는다
  await page.setViewportSize({ width: 1440, height: 400 })
  await expect.poll(async () => (await frame.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(192 - 2)
  expect(await paneBottomGap(frame)).toBeGreaterThanOrEqual(15)
  await expectEditorFillsFrame(page)
  await expectNoPageHorizontalScroll(page)

  // 좁은 폭(문제 패널이 아래로 내려감)은 최소 높이 max(24rem, 60svh) 를 지키고, 탭 패널 아래 여백(p-4)이 스크롤 범위에 남는다
  await page.setViewportSize({ width: 390, height: 844 })
  await expect.poll(async () => (await frame.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(Math.max(384, 844 * 0.6) - 2)
  const [frameBox, problemBox] = await Promise.all([frame.boundingBox(), page.getByRole('region', { name: '문제' }).boundingBox()])
  expect(problemBox!.y).toBeGreaterThanOrEqual(frameBox!.y + frameBox!.height)
  await expectEditorFillsFrame(page)
  await expectNoPageHorizontalScroll(page)
  // 내용 끝(문제 패널 바닥) 아래에 탭 패널의 아래 여백 16px 이 스크롤 범위로 남는다
  expect(await paneBottomGap(page.getByRole('region', { name: '문제' }))).toBeGreaterThanOrEqual(15)

  // 768×1024 — 컨테이너가 @3xl 보다 좁아 쌓이므로 같은 최소 높이가 적용되고 가로로 넘치지 않는다
  await page.setViewportSize({ width: 768, height: 1024 })
  await expect.poll(async () => (await frame.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(Math.max(384, 1024 * 0.6) - 2)
  await expectEditorFillsFrame(page)
  await expectNoPageHorizontalScroll(page)

  // 768×1600 — 탭 패널이 내용보다 높아도 내용 묶음(grid)이 남는 높이로 늘지 않아 문제 패널 아래에 빈 띠가 없다
  await page.setViewportSize({ width: 768, height: 1600 })
  const problems = page.getByRole('region', { name: '문제' })
  await expect.poll(async () => (await frame.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(1600 * 0.6 - 2)
  const band = await problems.evaluate((node) => {
    const grid = node.parentElement!.getBoundingClientRect()
    const pane = node.closest('[role="tabpanel"]')!.getBoundingClientRect()
    return { band: grid.bottom - node.getBoundingClientRect().bottom, paneRoom: pane.bottom - grid.bottom }
  })
  expect(band.paneRoom).toBeGreaterThan(40)
  expect(band.band).toBeLessThanOrEqual(1)

  // 넓은 폭에서 긴 문제 목록은 편집기 위쪽에 붙은 패널 안에서 스크롤한다 — 서버 검증은 편집 뒤에 돌므로 마지막에 한 줄을 덧붙여 일으킨다
  await page.route('**/api/v1/workflows/validate', (route) => route.fulfill({
    json: {
      problems: Array.from({ length: 30 }, (_, index) => ({
        severity: 'WARNING', code: 'W' + index, message: '경고 ' + (index + 1) + ' 를 확인하세요.', line: index + 1, column: 1, nodeKey: null,
      })),
    },
  }))
  await page.setViewportSize({ width: 1440, height: 900 })
  await expectBottomNear(frame, 900 - 16)
  await yamlEditor(page).fill(LONG_YAML + '\nextra: {}')
  await expect(problems.getByText('경고 30 를 확인하세요.')).toBeAttached()
  const [wideProblemBox, wideFrameBox] = await Promise.all([problems.boundingBox(), frame.boundingBox()])
  expect(Math.abs(wideProblemBox!.y - wideFrameBox!.y)).toBeLessThanOrEqual(2)
  expect(await problems.evaluate((node) => node.scrollHeight > node.clientHeight)).toBe(true)
  expect(await page.evaluate(() => document.scrollingElement!.scrollHeight - window.innerHeight)).toBeLessThanOrEqual(0)
})

/** 관리 권한 없는 사람의 읽기 전용 YAML 도 넓은 폭은 남는 높이를 채우고, 좁은 폭은 최소 높이를 지킨다. */
test('workflowYaml_readOnly_fillsHeightAndKeepsMinHeight', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await mockWorkflow(page, LONG_YAML)
  await mockUnchangedPublished(page, LONG_YAML)
  await page.route('**/api/v1/projects/WP', (route) => route.fulfill({
    json: createProject({ id: 7, key: 'WP', viewerRole: 'MEMBER' }),
  }))
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/projects/WP/workflow?view=yaml')
  const frame = page.getByTestId('workflow-yaml-editor')
  await expect.poll(() => readEditorValue(page)).toBe(LONG_YAML)
  await expect(page.getByRole('region', { name: '문제' })).toHaveCount(0)
  await expectBottomNear(frame, 900 - 16)
  await expectEditorFillsFrame(page)
  // 넓고 낮은 창은 관리 화면 편집기와 같은 최소 12rem — 좁은 폭 최소(24rem) 로 커져 아래로 넘치지 않는다(리뷰 후속 ③)
  await page.setViewportSize({ width: 1440, height: 400 })
  await expect.poll(async () => (await frame.boundingBox())?.height ?? 0).toBeLessThan(384 - 2)
  expect((await frame.boundingBox())!.height).toBeGreaterThanOrEqual(192 - 2)
  expect(await paneBottomGap(frame)).toBeGreaterThanOrEqual(15)
  await page.setViewportSize({ width: 390, height: 844 })
  await expect.poll(async () => (await frame.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(Math.max(384, 844 * 0.6) - 2)
  await expectEditorFillsFrame(page)
  await expectNoPageHorizontalScroll(page)
})

// WP-2523 — 키보드로 노드에 포커스하면 outline 이 그려지고(React Flow 기본 `outline: none` 층을 이긴다), 마우스 클릭엔 그려지지 않는다.
// jsdom 은 계산된 스타일·CSS 층 순서를 못 재므로 실제 브라우저로 outline-style 을 본다.
test('workflowGraph_keyboardFocusNode_outlineShown_mouseClickNone', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  await mockWorkflow(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/projects/WP/workflow')
  const node = page.locator('.react-flow__node').filter({ hasText: 'review' })
  await expect(node).toBeVisible()
  // 그래프 탭에서 Tab 을 눌러 노드까지 간다 — 키보드 포커스라 :focus-visible 이다
  await page.getByRole('tab', { name: '그래프' }).focus()
  for (let i = 0; i < 30 && !(await node.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press('Tab')
  await expect(node).toBeFocused()
  await expect(node).toHaveCSS('outline-style', 'solid')
  await expect(node).toHaveCSS('outline-width', '2px')
  // 마우스로 포커스하면 :focus-visible 이 아니라 outline 이 없다.
  // 키보드로 이미 포커스된 노드는 눌러도 포커스가 안 바뀌어 :focus-visible 이 남으므로, 먼저 비어 있는 캔버스(.react-flow__pane) 한 곳을 눌러 포커스를 푼다.
  // 노드를 끝까지 클릭하면 노드 서랍이 열려 포커스가 서랍으로 가므로(그러면 outline 없음 단언이 헛통과), 누른 채로(mouse down) 포커스·outline 을 본다.
  const emptyPoint = await page.locator('.react-flow__pane').evaluate((pane) => {
    const box = pane.getBoundingClientRect()
    for (let fy = 0.5; fy < 1; fy += 0.1) {
      for (let fx = 0.5; fx < 1; fx += 0.1) {
        const x = box.left + box.width * fx
        const y = box.top + box.height * fy
        if (document.elementFromPoint(x, y) === pane) return { x, y }
      }
    }
    return null
  })
  expect(emptyPoint, '캔버스에 비어 있는 곳이 있어야 한다').not.toBeNull()
  await page.mouse.click(emptyPoint!.x, emptyPoint!.y)
  await expect(node).not.toBeFocused()
  const nodeBox = (await node.boundingBox())!
  await page.mouse.move(nodeBox.x + nodeBox.width / 2, nodeBox.y + nodeBox.height / 2)
  await page.mouse.down()
  await expect(node).toBeFocused()
  await expect(node).toHaveCSS('outline-style', 'none')
  await page.mouse.up()
})

test('workflowGraph_drawerBesideCanvasOnWide_bottomSheetOnNarrow', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await mockWorkflow(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/projects/WP/workflow')
  const canvas = page.getByTestId('workflow-graph-canvas')
  const panel = page.getByRole('complementary', { name: '노드 설정' })
  // 노드 하나를 눌러 노드 서랍을 연다 — 노드 카드 제목은 YAML 의 노드 키다
  await page.locator('.react-flow__node').filter({ hasText: 'review' }).click()
  await expect(panel).toBeVisible()

  const canvasWide = (await canvas.boundingBox())!
  const panelWide = (await panel.boundingBox())!
  expect(panelWide.x).toBeGreaterThanOrEqual(canvasWide.x + canvasWide.width)
  // 넓은 폭의 서랍 폭은 380px(@3xl:w-[380px])
  expect(Math.abs(panelWide.width - 380)).toBeLessThanOrEqual(2)
  expect(canvasWide.width).toBeGreaterThanOrEqual(300)
  expect(canvasWide.height).toBeGreaterThanOrEqual(400)

  // 좁은 폭(390×844): 서랍이 캔버스 아래 바깥이 아니라 뷰포트 바닥에 붙는 아래 시트(role=dialog)로 뜬다(WP-2178)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.reload()
  await expect.poll(async () => (await canvas.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(380)
  const canvasNarrow = (await canvas.boundingBox())!
  expect(canvasNarrow.width).toBeGreaterThanOrEqual(300)
  // 시트를 닫은 채 캔버스 높이 ≥ 380(24rem 바닥)
  expect(canvasNarrow.height).toBeGreaterThanOrEqual(380)
  await expect(page.getByRole('button', { name: '+ 노드' })).toBeVisible()
  // 좁은 캔버스에서 떠 있는 두 도구 패널(왼쪽 위 도구·배율)이 서로 겹치지 않는다
  const toolsBox = (await page.getByTestId('workflow-graph-tools').boundingBox())!
  const zoomBox = (await page.getByTestId('workflow-graph-zoom').boundingBox())!
  const overlaps = toolsBox.x < zoomBox.x + zoomBox.width && zoomBox.x < toolsBox.x + toolsBox.width && toolsBox.y < zoomBox.y + zoomBox.height && zoomBox.y < toolsBox.y + toolsBox.height
  expect(overlaps).toBe(false)
  // 미니맵은 좁은 폭에서 숨는다
  await expect(page.locator('.react-flow__minimap')).toBeHidden()

  await page.locator('.react-flow__node').filter({ hasText: 'review' }).click()
  const sheet = page.getByRole('dialog', { name: '노드 설정' })
  await expect(sheet).toBeVisible()
  await expect(page.getByRole('complementary', { name: '노드 설정' })).toHaveCount(0)
  // 시트 아래 끝이 뷰포트 바닥(844)에 붙는다 — 시트는 최대 85dvh 라 머리 줄도 뷰포트 안이다
  await expect.poll(async () => {
    const box = await sheet.boundingBox()
    return Math.abs((box?.y ?? 0) + (box?.height ?? 0) - 844)
  }).toBeLessThanOrEqual(2)
  const sheetBox = (await sheet.boundingBox())!
  expect(sheetBox.height).toBeLessThanOrEqual(Math.round(844 * 0.85) + 1)
  await expect(sheet.getByRole('button', { name: '서랍 닫기' })).toBeInViewport()
  // 일하는 노드의 시트는 탭 「설정」「흐름」「실행」을 머리 아래에 보인다(WP-2179)
  await expect(sheet.getByRole('tab')).toHaveText(['설정', '흐름', '실행'])
  // 시트가 떠도 캔버스 상자는 줄지 않는다(≥ 380)
  expect((await canvas.boundingBox())!.height).toBeGreaterThanOrEqual(380)

  // 짧은 화면(주소창이 덮는 모바일)에서도 상한이 그 화면 높이(85dvh)를 따라간다
  await page.setViewportSize({ width: 390, height: 664 })
  await expect.poll(async () => {
    const box = await sheet.boundingBox()
    return box !== null && box.height <= Math.round(664 * 0.85) + 1 && Math.abs(box.y + box.height - 664) <= 2
  }).toBe(true)

  // 서랍 닫기로 닫으면 시트가 사라진다
  await sheet.getByRole('button', { name: '서랍 닫기' }).click()
  await expect(sheet).toBeHidden()
})

// WP-2179 — 좁은 폭(390×844) 노드 시트: 머리 ✎·⋯·✕ 가 뷰포트 안에서 서로 겹치지 않고, 탭 셋이 한 줄, 시트 높이 ≤ 85dvh, 터치 대상 ≥ 40px
test('nodeSheet_narrow_tabsAndHeaderFitWithoutOverlap', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  // 긴 이름도 머리 단추를 밀어내지 않아야 한다
  await mockWorkflow(page, 'name: 작업 정리\nnodes:\n  review:\n    type: agent_task\n    name: 아주 긴 이름을 가진 검토 노드 이름이 머리 줄을 넘칠 만큼 길다')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/projects/WP/workflow')
  await page.locator('.react-flow__node').filter({ hasText: '아주 긴 이름' }).click()
  const sheet = page.getByRole('dialog', { name: '노드 설정' })
  await expect(sheet).toBeVisible()
  // 시트가 바닥에 붙어 다 올라온 뒤에 잰다
  await expect.poll(async () => {
    const box = await sheet.boundingBox()
    return Math.abs((box?.y ?? 0) + (box?.height ?? 0) - 844)
  }).toBeLessThanOrEqual(2)
  expect((await sheet.boundingBox())!.height).toBeLessThanOrEqual(Math.round(844 * 0.85) + 1)

  const buttons: Box[] = []
  for (const name of ['이름 고치기', '노드 메뉴', '서랍 닫기']) {
    const button = sheet.getByRole('button', { name })
    await expect(button).toBeInViewport({ ratio: 1 })
    const box = (await button.boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(390)
    expect(box.height, `${name} 높이`).toBeGreaterThanOrEqual(40)
    expect(box.width, `${name} 폭`).toBeGreaterThanOrEqual(40)
    buttons.push(box)
  }
  for (let i = 0; i < buttons.length; i += 1) {
    for (let j = i + 1; j < buttons.length; j += 1) expect(boxesOverlap(buttons[i], buttons[j])).toBe(false)
  }
  // 이름(제목)도 단추와 겹치지 않는다(말줄임)
  const title = (await sheet.getByRole('heading', { level: 3 }).boundingBox())!
  for (const box of buttons.slice(1)) expect(boxesOverlap(title, box)).toBe(false)

  // 탭 셋이 한 줄(같은 y)·시트 폭 안·각 40px 이상
  const tabs = sheet.getByRole('tab')
  await expect(tabs).toHaveText(['설정', '흐름', '실행'])
  const tabBoxes: Box[] = []
  for (const tab of await tabs.all()) tabBoxes.push((await tab.boundingBox())!)
  expect(Math.max(...tabBoxes.map((b) => b.y)) - Math.min(...tabBoxes.map((b) => b.y))).toBeLessThanOrEqual(1)
  for (const box of tabBoxes) {
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(390)
    expect(Math.round(box.height)).toBeGreaterThanOrEqual(40)
  }
  // 탭 줄은 머리 단추 아래 — 겹치지 않는다
  const headerBottom = Math.max(...buttons.map((b) => b.y + b.height))
  expect(Math.min(...tabBoxes.map((b) => b.y))).toBeGreaterThanOrEqual(headerBottom - 1)
})

/**
 * 시트 안 컨트롤의 터치 대상 크기를 잰다 — 단추·select·입력·링크는 높이 40 이상(글 없는 아이콘 단추는 폭도 40 이상),
 * 체크박스·라디오는 상자 자체가 작으므로 누르는 줄(감싼 label 또는 부모 줄)의 높이를 잰다. 보이지 않는 요소(숨은 bubble input 등)는 뺀다.
 */
async function smallTouchTargets(scope: ReturnType<Page['getByRole']>) {
  return scope.locator('button, select, input, a[href]').evaluateAll((elements) => {
    const small: string[] = []
    for (const el of elements) {
      const own = el.getBoundingClientRect()
      if (own.width === 0 || own.height === 0 || el.getAttribute('aria-hidden') === 'true') continue
      const role = el.getAttribute('role')
      const type = el instanceof HTMLInputElement ? el.type : ''
      const toggle = role === 'checkbox' || role === 'radio' || type === 'checkbox' || type === 'radio'
      // 체크박스·라디오는 감싼 label, 없으면 부모 줄을 누르는 자리로 본다
      const target = toggle ? (el.closest('label') ?? el.parentElement!) : el
      const box = target.getBoundingClientRect()
      const name = el.getAttribute('aria-label') ?? el.textContent?.trim() ?? el.tagName
      if (Math.round(box.height) < 40) small.push(`${name} 높이 ${box.height}`)
      const iconOnly = !toggle && el.tagName === 'BUTTON' && (el.textContent?.trim() ?? '') === ''
      if (iconOnly && Math.round(box.width) < 40) small.push(`${name} 폭 ${box.width}`)
    }
    return small
  })
}

/** 접힌 줄(aria-expanded=false 머리, 메뉴 단추는 빼고)을 모두 펼친다 — 펼친 안의 select·입력·위로/아래로까지 재려고 */
async function expandAllRows(scope: ReturnType<Page['getByRole']>) {
  const collapsed = scope.locator('button[aria-expanded="false"]:not([aria-haspopup])')
  while (await collapsed.count() > 0) await collapsed.first().click()
}

// WP-2179 라이브 검증 후속 — 터치 화면(거친 포인터)에서 노드 시트 안 모든 컨트롤(휴지통·「+ 추가」·「+ 조건」·「편집」·select·체크/라디오 줄·위로/아래로)이
// 40px 이상이다. 터치 흉내(hasTouch·isMobile) 없이 재면 pointer: fine 이라 데스크톱 밀도로 보이므로 반드시 터치 컨텍스트에서 잰다.
test.describe('노드 시트 터치 대상(거친 포인터)', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })

  test('nodeSheet_coarsePointer_controlsAtLeast40', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await mockWorkflow(page, [
      'name: 작업 정리',
      'roles:',
      '  dev: { name: AI 개발자 }',
      '  lead: { name: AI 팀장 }',
      'nodes:',
      '  start: { type: start, name: 시작 }',
      '  build:',
      '    type: agent_task',
      '    name: 개발',
      '    role: dev',
      '    requires: [repo]',
      '    instructions: 코드를 고친다',
      '    outputs: { prUrl: { type: url, required: true } }',
      '    outcomes:',
      '      ok: { to: finish }',
      '      fail: { to: finish }',
      '    maxVisits: 3',
      '  finish: { type: end, name: 끝 }',
      'start:',
      '  - { when: { assigneeRole: dev }, to: build }',
      '  - { when: { assigneeRole: lead }, to: build }',
      'triggers:',
      '  - { on: manual }',
      '  - { on: assigned, role: dev }',
    ].join('\n'))
    await page.goto('/projects/WP/workflow')
    // 거친 포인터가 실제로 켜졌는지 먼저 확인한다(아니면 아래 판정이 데스크톱 밀도를 잰다)
    expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true)

    const sheet = page.getByRole('dialog', { name: '노드 설정' })
    // 노드는 키보드로 연다 — 맞춤 배율에 따라 노드 일부가 캔버스 밖이어도 열 수 있게
    const openNode = async (text: string) => {
      const node = page.locator('.react-flow__node').filter({ hasText: text })
      await node.first().focus()
      await page.keyboard.press('Enter')
      await expect(sheet).toBeVisible()
    }

    // 설정 탭 — 담당 select·저장소 사용 줄·지시 「편집」·출력 휴지통과 펼친 안(이름·키·유형·필수)
    await openNode('개발')
    await expect(sheet.getByRole('tab', { name: '설정' })).toHaveAttribute('aria-selected', 'true')
    await expandAllRows(sheet)
    expect(await smallTouchTargets(sheet), '설정 탭').toEqual([])

    // 흐름 탭 — 「+ 추가」·결과 휴지통과 펼친 안(이름·다음·의견 필수)·조치 필요 시 라디오 줄·반복 알림 select
    await sheet.getByRole('tab', { name: '흐름' }).click()
    await expandAllRows(sheet)
    expect(await smallTouchTargets(sheet), '흐름 탭').toEqual([])

    // 시작 노드 — 「+ 조건」·줄 휴지통과 펼친 안(담당·다음·위로·아래로)
    await sheet.getByRole('button', { name: '서랍 닫기' }).click()
    await expect(sheet).toBeHidden()
    await openNode('시작')
    await expect(sheet.getByRole('region', { name: '시작 단계' })).toBeVisible()
    await expandAllRows(sheet)
    expect(await smallTouchTargets(sheet), '시작 노드').toEqual([])

    // 트리거 절(WP-2182) — 「+ 트리거」·줄 머리·휴지통과 새 줄의 펼친 안(종류·담당 역할)도 40px 이상
    const triggers = sheet.getByRole('region', { name: '트리거' })
    await expect(triggers).toBeVisible()
    const addTrigger = triggers.getByRole('button', { name: '+ 트리거' })
    expect((await addTrigger.boundingBox())!.height, '+ 트리거 높이').toBeGreaterThanOrEqual(40)
    const head = triggers.getByRole('button', { name: /수동 시작/ }).first()
    expect((await head.boundingBox())!.height, '트리거 줄 머리 높이').toBeGreaterThanOrEqual(40)
    await addTrigger.click()
    await expandAllRows(triggers)
    expect(await smallTouchTargets(triggers), '트리거 절').toEqual([])
  })
})

/** 「+ 노드」로 더한 노드가 캔버스 안에 들어온다(WP-2039) — jsdom 이 못 재는 기하라 브라우저에서 본다. */
// WP-2178 코드 리뷰 후속 — 좁은 폭의 아래 시트는 캔버스 위를 덮는다. 캔버스 아래쪽 노드를 눌러도 시트에 가리지 않고 시트 위 띠로 올라온다.
test('workflowGraph_narrow_lowerNodeRevealedAboveSheet', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  const chain = 'name: 작업 정리\nnodes:\n  first:\n    type: agent_task\n    outcomes:\n      ok: { to: second }\n  second:\n    type: agent_task\n    outcomes:\n      ok: { to: third }\n  third:\n    type: agent_task\n    outcomes:\n      ok: { to: fourth }\n  fourth:\n    type: agent_task\n    outcomes:\n      ok: { to: last }\n  last:\n    type: agent_task'
  await mockWorkflow(page, chain)
  // 390×844 에서는 노드 서랍(내용 높이 약 630px)이 캔버스 위쪽 끝까지 덮어 시트 위에 남는 띠가 머리 줄뿐이다 — 옮겨도 보일 자리가 없으므로
  // 시트 위로 캔버스 띠가 남는 세로가 긴 화면(390×1200)에서 판정한다.
  await page.setViewportSize({ width: 390, height: 1200 })
  await page.goto('/projects/WP/workflow')
  const lowest = page.locator('.react-flow__node').filter({ hasText: 'last' })
  await lowest.waitFor()
  // 시트를 열기 전, 마지막 노드는 캔버스 아래쪽 절반에 있다
  const canvas = (await page.getByTestId('workflow-graph-canvas').boundingBox())!
  const before = (await lowest.boundingBox())!
  expect(before.y).toBeGreaterThan(canvas.y + canvas.height / 2)
  // 노드를 눌러 서랍을 연다 — 오른쪽 아래 배율 도구가 노드 가운데를 덮을 수 있어 왼쪽 위 모서리 가까이를 누른다
  await lowest.click({ position: { x: 8, y: 8 } })
  const sheet = page.getByRole('dialog', { name: '노드 설정' })
  await expect(sheet).toBeVisible()
  // 시야 이동(250ms 애니메이션)과 시트 슬라이드가 끝나면 노드 아래 끝이 시트 윗 모서리 위에 있다
  await expect.poll(async () => {
    const sheetBox = await sheet.boundingBox()
    const node = await lowest.boundingBox()
    if (!sheetBox || !node) return false
    return node.y + node.height <= sheetBox.y && node.y >= canvas.y
  }, { timeout: 5000, message: '아래쪽 노드가 시트 위 띠로 올라와야 한다' }).toBe(true)
})

// WP-2195 — 좁은 폭(390) 캔버스에서 합친 간선 라벨을 실측하는 테스트의 준비.
// 모킹·뷰포트·노드 그려짐 대기까지 한 곳에서 마치고 캔버스를 돌려 준다.
async function openNarrowWorkflowCanvas(page: Page, yaml: string) {
  await mockWorkflow(page, yaml)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/projects/WP/workflow')
  const canvas = page.getByTestId('workflow-graph-canvas')
  await page.locator('.react-flow__node').first().waitFor()
  return canvas
}

/** 대상 상자가 캔버스 상자(네 변 모두, 여백 1px 허용) 안에 들어오는지 잰다. */
async function expectInsideCanvas(target: Locator, canvas: Locator) {
  const box = (await target.boundingBox())!
  const canvasBox = (await canvas.boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(canvasBox.x - 1)
  expect(box.x + box.width).toBeLessThanOrEqual(canvasBox.x + canvasBox.width + 1)
  expect(box.y).toBeGreaterThanOrEqual(canvasBox.y - 1)
  expect(box.y + box.height).toBeLessThanOrEqual(canvasBox.y + canvasBox.height + 1)
}

// WP-2195 — 같은 (출발, 도착) 선을 한 줄로 합치면 라벨이 배로 길어져 좁은 폭(390) 캔버스 밖으로 잘렸다.
// 글자 폭은 jsdom 이 못 재는 기하라 브라우저에서 재고, 합친 라벨이 길이 상한 안에 들어오는지도 한 판정에 담는다.
// 두 분기를 한 YAML 로 합치면 그래프가 넓어져 첫 맞춤 배율이 낮아지고(1.2 → 0.8) 라벨이 실제보다 작게 재어지므로, 분기마다 테스트를 나눠 각자의 맞춤 배율에서 잰다.
test('workflowGraph_mergedEdgeLabel_fitsNarrowCanvas', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  const branch = [
    'name: 분기 라벨',
    'nodes:',
    '  gate:',
    '    type: decision',
    '    name: 규모 판단',
    '    outcomes:',
    '      big:  { to: large, name: 규모가 큼 }',
    '      time: { to: large, name: 예상 시간 0.05 이상 }',
    '      area: { to: large, name: 영역 결제 포함 }',
    '      plan: { to: large, name: 기획 필요가 체크됨 }',
    '    default: large',
    '  large:',
    '    type: human_task',
    '    name: 큰 작업',
  ].join('\n')
  const canvas = await openNarrowWorkflowCanvas(page, branch)
  // 다섯 라벨(결과 넷 + 기본)이 한 선으로 합쳐진다 — 상한을 넘으면 완결된 라벨까지만 채우고 「…」로 끊는다
  const label = canvas.locator('.react-flow__edgelabel-renderer > div').filter({ hasText: '예상 시간' })
  await expect(label).toHaveText('규모가 큼 · 예상 시간 0.05 이상…')
  await expectInsideCanvas(label, canvas)
})

// WP-2195 — 한글 비중이 높은 분기 라벨은 글자 수로 상한을 잡아도 화면 폭을 넘었다(실측 360px > 356px).
// 폭(labelWidth) 기준 상한이 한글 라벨에서도 캔버스 안에 들어오는지 본다(위와 같은 이유로 따로 둔다).
test('workflowGraph_mergedKoreanEdgeLabel_fitsNarrowCanvas', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  const branch = [
    'name: 한글 분기 라벨',
    'nodes:',
    '  gate:',
    '    type: decision',
    '    name: 규모 판단',
    '    outcomes:',
    '      big:  { to: large, name: 규모가큼이고 }',
    '      time: { to: large, name: 예상시간이고 }',
    '      area: { to: large, name: 영역결제포함 }',
    '      plan: { to: large, name: 기획필요체크 }',
    '    default: large',
    '  large:',
    '    type: human_task',
    '    name: 큰 작업',
  ].join('\n')
  const canvas = await openNarrowWorkflowCanvas(page, branch)
  const label = canvas.locator('.react-flow__edgelabel-renderer > div').filter({ hasText: '예상시간이고' })
  await expect(label).toHaveText('규모가큼이고 · 예상시간이고…')
  await expectInsideCanvas(label, canvas)
})

/** 계산된 배경 색이 불투명(알파 1)인지 — 알파 표기(/ n)나 rgba·transparent 가 있으면 뒤가 비친다. 브라우저가 돌려주는 oklab·oklch·rgb 표기를 모두 다룬다. */
const isOpaque = (color: string) => {
  if (/transparent/.test(color)) return false
  const alpha = /\/\s*([\d.]+)(%?)\s*\)/.exec(color) ?? /rgba\([^)]*,\s*([\d.]+)\s*\)/.exec(color)
  if (!alpha) return true
  return Number(alpha[1]) / (alpha[2] === '%' ? 100 : 1) === 1
}

// WP-2188 — 다크의 --card 는 흰색 4.5% 알파라 떠 있는 상자에 그대로 쓰면 뒤의 노드가 비친다. 패널·범례·미니맵·도구 단추가 불투명 배경이어야 한다.
// bg-card 로 되돌리면 계산된 배경이 알파 색이 되어 이 검사가 실패한다. 꺼진 단추(저장·게시 중 readOnly)는 E2E 에서 그 순간을 잡기 어려워
// vitest readOnly_disabledToolButtons_stayOpaque 가 클래스로 본다. 다크가 실제로 켜졌는지(html.dark) 먼저 확인해 라이트에서 통과하는 일을 막는다.
test('workflowGraph_floatingPanels_areOpaqueInDark', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await withTheme(page, 'dark')
  await mockWorkflow(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/projects/WP/workflow')
  await expectTheme(page, 'dark')
  await page.locator('.react-flow__node').first().waitFor()
  const zoom = page.getByTestId('workflow-graph-zoom')
  await expect(zoom).toBeVisible()
  const surfaces = [zoom, page.getByTestId('workflow-graph-legend'), page.locator('.react-flow__minimap'), page.getByTestId('workflow-graph-tools').getByRole('button').first()]
  // 상자마다 evaluate 왕복 한 번 — 계산된 배경 색을 모아 한 번에 판정한다
  const colors = await Promise.all(surfaces.map((loc) => loc.evaluate((el) => getComputedStyle(el).backgroundColor)))
  colors.forEach((color) => expect(isOpaque(color), `배경 ${color}`).toBe(true))
})

test('workflowGraph_addNode_keepsNewNodeInsideCanvas', { tag: ['@layout'] }, async ({ authenticatedPage: page }) => {
  await mockWorkflow(page)
  await page.route('**/api/v1/workflows/42/draft', (route) => route.fulfill({ json: { draftUpdatedAt: '2026-11-24T10:00:00Z', problems: [] } }))
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/projects/WP/workflow')
  await page.getByRole('button', { name: '+ 노드' }).click()
  await page.getByRole('menuitem', { name: '시작' }).click()
  await page.getByRole('button', { name: '+ 노드' }).click()
  await page.getByRole('menuitem', { name: 'AI 작업' }).click()
  const canvas = page.locator('.react-flow')
  const added = page.locator('.react-flow__node', { hasText: '새 AI 작업' })
  await added.waitFor()
  // 시야 이동은 250ms 애니메이션으로 끝나서, 노드가 나타난 직후의 한 번 읽기는 전 중간 좌표다 — 캔버스 안에 들어올 때까지 조건 대기한다(고정 대기 지양).
  // 캔버스 상자도 매번 안에서 다시 읽는다 — 레이아웃이 그 사이 바뀌어도 지난 좌표로 판정하지 않게.
  await expect.poll(async () => {
    const box = await canvas.boundingBox()
    const node = await added.boundingBox()
    if (!box || !node) return false
    return node.x >= box.x
      && node.y >= box.y
      && node.x + node.width <= box.x + box.width
      && node.y + node.height <= box.y + box.height
  }, { timeout: 5000, message: '새 노드가 캔버스 안에 들어와야 한다' }).toBe(true)
})

// WP-2052 — 노드를 마우스로 끌기만 해서는 편집 패널이 열리지 않는다(React Flow 는 드래그 시작에도 노드를 선택한다)
test('workflowGraph_dragNode_doesNotOpenPanel', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  await mockWorkflow(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/projects/WP/workflow')
  const node = page.locator('.react-flow__node').filter({ hasText: 'review' })
  await expect(node).toBeVisible()
  const before = (await node.boundingBox())!
  const startX = before.x + before.width / 2
  const startY = before.y + before.height / 2
  await page.mouse.move(startX, startY)
  await page.mouse.down()
  await page.mouse.move(startX + 80, startY + 20, { steps: 8 })
  await page.mouse.up()
  const after = (await node.boundingBox())!
  expect(Math.abs(after.x - before.x)).toBeGreaterThan(20)
  await expect(page.getByRole('complementary', { name: '노드 설정' })).not.toBeVisible()
})

// WP-2194 — 시작 단계 줄을 키보드로 위로 옮겨도 초점이 옮겨 간 줄의 「위로」 단추에 남는다(실제 브라우저의 초점 처리)
test('startSteps_keyboardMoveUp_keepsFocus', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  await mockWorkflow(page, [
    'name: 작업 정리',
    'roles:',
    '  lead: { name: 팀장 }',
    '  planner: { name: 기획자 }',
    '  dev: { name: 개발자 }',
    'nodes:',
    '  start: { type: start, name: 시작 }',
    '  a: { type: agent_task, name: 분류, role: lead, outcomes: { ok: { to: end } } }',
    '  b: { type: agent_task, name: 기획, role: planner, outcomes: { ok: { to: end } } }',
    '  c: { type: agent_task, name: 개발, role: dev, outcomes: { ok: { to: end } } }',
    '  end: { type: end, name: 끝 }',
    'start:',
    '  - { when: { assigneeRole: lead }, to: a }',
    '  - { when: { assigneeRole: planner }, to: b }',
    '  - { when: { assigneeRole: dev }, to: c }',
  ].join('\n'))
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/projects/WP/workflow')
  const node = page.locator('.react-flow__node').filter({ hasText: '시작' }).first()
  await expect(node).toBeVisible()
  await node.focus()
  await page.keyboard.press('Enter')
  const section = page.getByRole('complementary', { name: '노드 설정' }).getByRole('region', { name: '시작 단계' })
  const heads = section.locator('button[aria-expanded]')
  await expect(heads).toHaveCount(3)
  // 마지막 줄을 펼쳐 그 줄의 「위로」에 초점을 두고 Enter
  await heads.nth(2).click()
  const up = section.getByRole('button', { name: '위로', exact: true })
  await up.focus()
  await page.keyboard.press('Enter')
  // 옮겨 간 줄(개발)이 둘째 줄이 되고, 초점은 그 줄(머리가 「개발」인 접이식)의 「위로」 에 있다
  await expect(heads.nth(1)).toContainText('개발')
  const movedUp = section.locator('[data-state]').filter({ has: page.locator('button[aria-expanded]', { hasText: '개발' }) }).getByRole('button', { name: '위로', exact: true })
  await expect(movedUp).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(heads.nth(0)).toContainText('개발')
})

// WP-2052 — 화살표로 옮긴 노드 자리는 YAML 에 저장되어, 다른 노드를 골라 다시 그려져도 되돌아가지 않는다
test('workflowGraph_keyboardMove_persistsAfterRedraw', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  await mockWorkflow(page, 'name: 작업 정리\nnodes:\n  review:\n    type: agent_task\n  other:\n    type: agent_task\nlayout:\n  review: { x: 0, y: 0 }\n  other: { x: 0, y: 200 }')
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/projects/WP/workflow')
  const review = page.locator('.react-flow__node').filter({ hasText: 'review' })
  const other = page.locator('.react-flow__node').filter({ hasText: 'other' })
  await expect(review).toBeVisible()
  await review.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('complementary', { name: '노드 설정' })).toBeVisible()
  // 서랍이 캔버스를 줄이면 고른 노드가 보이도록 시야가 옮겨진다(WP-2091) — 옮겨 끝난 자리(연속 두 표본이 같을 때)를 기준으로 삼는다.
  // 서랍 열기 전 위치(before)와 비교하면 시야 이동분이 섞여 키보드 이동량이 아니게 된다.
  let prevX = Number.NaN
  await expect.poll(async () => {
    const x = (await review.boundingBox())!.x
    const same = Math.abs(x - prevX) < 0.5
    prevX = x
    return same
  }, { intervals: [200] }).toBe(true)
  const settled = (await review.boundingBox())!
  await review.focus()
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight')
  await expect.poll(async () => (await review.boundingBox())!.x).toBeGreaterThan(settled.x + 10)
  // 다른 노드를 골라 다시 그리게 한다
  await other.focus()
  await page.keyboard.press('Enter')
  await expect(other).toHaveClass(/selected/)
  expect((await review.boundingBox())!.x).toBeGreaterThan(settled.x + 10)
  // YAML 탭에서도 새 좌표가 보인다 — review 의 x 가 0 보다 커졌음을 양성으로 단언한다(직렬화 공백이 바뀌어도 거짓 통과하지 않게)
  await page.getByRole('tab', { name: 'YAML' }).click()
  // YAML 을 파싱해 읽으므로 줄 꼴(인라인·블록)과 상관없고, 편집기 값이 늦게 채워져도 다시 읽는다
  await expect.poll(async () => Number(parse(await readEditorValue(page))?.layout?.review?.x ?? 0)).toBeGreaterThan(0)
})

// WP-2089 — 한 노드의 아래 손잡이에서 다른 노드의 위 손잡이로 끌면 앞 노드 → 뒤 노드 선이 생긴다(겹친 손잡이 때문에 거절되거나 뒤집히지 않아야 한다).
// 한 번 로드한 화면에서 두 쌍을 차례로 끈다 — 첫 쌍은 오프셋 0(손잡이 중심), 둘째 쌍은 오프셋 8(중심에서 벗어나 connectionRadius 안에 놓는 경우).
// 두 경우 모두 손잡이 id 경고가 콘솔에 없어야 한다.
test('workflowGraph_dragBottomToTopHandle_offset0And8_addsEdge', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  const warnings: string[] = []
  page.on('console', (m) => { if (m.text().includes("Couldn't create edge")) warnings.push(m.text()) })
  await mockWorkflow(page, [
    'name: 작업 정리',
    'roles:',
    '  lead: { name: 팀장 }',
    'nodes:',
    '  review:',
    '    type: agent_task',
    '    role: lead',
    '  other:',
    '    type: agent_task',
    '    role: lead',
    '  second:',
    '    type: agent_task',
    '    role: lead',
    '  third:',
    '    type: agent_task',
    '    role: lead',
    'layout:',
    '  review: { x: 0, y: 0 }',
    '  other: { x: 0, y: 200 }',
    '  second: { x: 400, y: 0 }',
    '  third: { x: 400, y: 200 }',
  ].join('\n'))
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/projects/WP/workflow')
  const bottomOf = (name: string) => page.locator('.react-flow__node').filter({ hasText: name }).locator('[data-handleid="s-bottom"]')
  const topOf = (name: string) => page.locator('.react-flow__node').filter({ hasText: name }).locator('[data-handleid="s-top"]')
  const handles = [bottomOf('review'), topOf('other'), bottomOf('second'), topOf('third')]
  await expect(handles[0]).toBeVisible()
  // 손잡이 좌표가 가라앉을 때까지(연달아 잰 두 값이 같을 때까지) 기다린다 — 이동 도중 좌표로 끌면 가끔 빗나간다
  const waitHandlesSettled = async () => {
    let previous = ''
    await expect.poll(async () => {
      const now = JSON.stringify(await Promise.all(handles.map((handle) => handle.boundingBox())))
      const settled = now === previous
      previous = now
      return settled
    }, { intervals: [200] }).toBe(true)
  }
  // 처음 맞춤(애니메이션)이 끝난 뒤에 첫 쌍을 끈다
  await waitHandlesSettled()
  const drag = async (from: Locator, to: Locator, offset: number) => {
    const a = (await from.boundingBox())!
    const b = (await to.boundingBox())!
    await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2)
    await page.mouse.down()
    await page.mouse.move(b.x + b.width / 2 + offset, b.y + b.height / 2 + offset / 2, { steps: 12 })
    await page.mouse.up()
  }
  await drag(handles[0], handles[1], 0)
  // 첫 간선 뒤 다시 그리기·시야 조정으로 손잡이가 움직일 수 있다 — 다시 가라앉은 뒤 재야 오프셋 8 이 connectionRadius 안에 놓인다
  await waitHandlesSettled()
  await drag(handles[2], handles[3], 8)
  await page.getByRole('tab', { name: 'YAML' }).click()
  const targetsOf = async (key: string) => {
    const outcomes = parse(await readEditorValue(page))?.nodes?.[key]?.outcomes ?? {}
    return Object.values(outcomes).map((o) => (o as { to: string }).to)
  }
  // 두 간선은 YAML 탭을 열기 전에 이미 그려졌다 — 한 번의 폴링에서 함께 본다.
  await expect.poll(async () => ({ review: await targetsOf('review'), second: await targetsOf('second') })).toEqual({
    review: expect.arrayContaining(['other']),
    second: expect.arrayContaining(['third']),
  })
  expect(warnings).toEqual([])
})

// WP-2090 — 그래프 캔버스는 머리 한 줄 아래 남는 화면 높이를 채우고, 페이지 자체는 세로로 넘치지 않는다. 좁은 폭에서는 머리가 줄바꿈돼도 보기 탭 4개가 보인다.
test('workflowGraph_canvasFillsRemainingHeight', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await mockWorkflow(page)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto('/projects/WP/workflow')
  const canvas = page.getByTestId('workflow-graph-canvas')
  await expect(canvas).toBeVisible()
  // 레이아웃이 자리 잡을 때까지 조건 대기 — 캔버스 아래 끝이 창 아래 여백(p-4 = 16px) 앞에 닿는다
  await expect.poll(async () => {
    const box = await canvas.boundingBox()
    return box ? Math.abs(box.y + box.height - (1000 - 16)) <= 6 : false
  }).toBe(true)
  const box = (await canvas.boundingBox())!
  expect(box.height).toBeGreaterThanOrEqual(600)
  const overflow = await page.evaluate(() => {
    const root = document.scrollingElement!
    const body = document.querySelector('[data-testid="workflow-page-body"]')!
    return { page: root.scrollHeight - window.innerHeight, body: body.scrollHeight - body.clientHeight }
  })
  expect(overflow.page).toBeLessThanOrEqual(0)
  expect(overflow.body).toBeLessThanOrEqual(0)

  await page.setViewportSize({ width: 390, height: 844 })
  const tabs = page.getByRole('tablist', { name: '워크플로우 보기' }).getByRole('tab')
  await expect(tabs).toHaveCount(4)
  for (const tab of await tabs.all()) await expect(tab).toBeInViewport()
})

/** 서랍은 AI 옆 패널과 겹치지 않고(열렸을 때 서랍 오른쪽 ≤ AI 패널 왼쪽), 선택한 노드는 캔버스 안에 머문다. */
test('workflowGraph_drawerDoesNotOverlapAiPanel', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  // AI 옆 패널(380px)이 열려도 캔버스가 768px 이상 남는 폭 — 더 좁으면 서랍이 아래 시트로 바뀐다(WP-2178)
  await mockWorkflow(page)
  await page.setViewportSize({ width: 1600, height: 900 })
  await page.goto('/projects/WP/workflow')
  const canvas = page.getByTestId('workflow-graph-canvas')
  const drawer = page.getByRole('complementary', { name: '노드 설정' })
  const node = page.locator('.react-flow__node').filter({ hasText: 'review' })

  // AI 패널을 연 채로 노드를 고른다
  await page.getByTestId('chat-launcher').click()
  const ai = page.getByTestId('ai-side-panel')
  await expect(ai).toBeVisible()
  await node.click()
  await expect(drawer).toBeVisible()
  // 두 패널의 자리는 레이아웃이 가라앉은 뒤에 재야 한다 — 한 번 재면 AI 패널이 들어오며 본문이 줄어드는 도중의 값을 볼 수 있다(드물게 14px 겹침으로 실패)
  await expect.poll(async () => {
    const aiBox = (await ai.boundingBox())!
    const drawerBox = (await drawer.boundingBox())!
    return aiBox.x + 1 - (drawerBox.x + drawerBox.width)
  }).toBeGreaterThanOrEqual(0)
  // AI 패널이 본문을 좁히면 서랍이 캔버스 옆이 아니라 아래로 쌓일 수 있고(컨테이너 폭 @3xl 미만) 그때 캔버스도 줄어든다.
  // 선택 노드는 그렇게 레이아웃이 가라앉은 뒤에도 캔버스 안에 다 보여야 한다(WP-2091 라이브 검증: 아래쪽에 반쯤 걸림).
  // 시야 이동(250ms 애니메이션)과 크기 변화가 끝나기를 poll 로 기다려 네 변 모두 잰다 — 한 번 재면 이동 도중 값을 본다.
  await expect.poll(async () => {
    const c = (await canvas.boundingBox())!
    const n = (await node.boundingBox())!
    return Math.min(n.x - c.x, c.x + c.width - (n.x + n.width), n.y - c.y, c.y + c.height - (n.y + n.height))
  }).toBeGreaterThanOrEqual(0)

  // AI 패널을 닫은 채로도 선택 노드가 캔버스 안에 있다.
  // 칩은 닫힘 → 옆 패널 → 전체 화면 → 닫힘으로 돈다 — 한 번 더 누르면 옆 패널이 사라지지만 닫힌 것이 아니라 전체 화면(캔버스를 덮는다)이다.
  // 전체 화면은 늦게 불러와 그려지므로 뜬 것을 확인한 뒤 한 번 더 눌러 닫지 않으면 노드 클릭이 덮개에 걸리는지가 타이밍에 달린다.
  await page.getByTestId('chat-launcher').click()
  const aiFullscreen = page.getByTestId('ai-fullscreen')
  await expect(aiFullscreen).toBeVisible()
  await page.getByTestId('chat-launcher').click()
  await expect(aiFullscreen).toBeHidden()
  await expect(ai).toBeHidden()
  await page.getByRole('button', { name: '서랍 닫기' }).click()
  await node.click()
  await expect(drawer).toBeVisible()
  const canvasNoAi = (await canvas.boundingBox())!
  const nodeNoAi = (await node.boundingBox())!
  expect(nodeNoAi.x).toBeGreaterThanOrEqual(canvasNoAi.x)
  expect(nodeNoAi.x + nodeNoAi.width).toBeLessThanOrEqual(canvasNoAi.x + canvasNoAi.width)
  expect(nodeNoAi.y + nodeNoAi.height).toBeLessThanOrEqual(canvasNoAi.y + canvasNoAi.height)
})

/** 1440 에서 AI 패널이 이미 열려 캔버스가 768 미만이면 노드를 눌렀을 때 서랍은 아래 시트(role=dialog)로 뜬다(WP-2178). */
test('workflowGraph_aiPanelOpen_nodeOpensBottomSheetAt1440', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await mockWorkflow(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/projects/WP/workflow')
  await page.getByTestId('chat-launcher').click()
  await expect(page.getByTestId('ai-side-panel')).toBeVisible()
  const canvas = page.getByTestId('workflow-graph-canvas')
  await expect.poll(async () => (await canvas.boundingBox())?.width ?? 9999).toBeLessThan(768)
  await page.locator('.react-flow__node').filter({ hasText: 'review' }).click()
  const sheet = page.getByRole('dialog', { name: '노드 설정' })
  await expect(sheet).toBeVisible()
  await expect(page.getByRole('complementary', { name: '노드 설정' })).toHaveCount(0)
  await expect.poll(async () => {
    const box = await sheet.boundingBox()
    return box !== null && Math.abs(box.y + box.height - 900) <= 2
  }).toBe(true)
})

/**
 * WP-2092 — 「지시 편집 ⤢」 창은 넓고(표가 실제 표로 보인다), 열린 채로 AI 옆 패널을 열어도 겹치지 않으며
 * AI 입력칸에 글을 칠 수 있다(창이 모달이 아니다).
 */
test('workflowGraph_instructionEditor_wideBesideAiPanel', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  // 1440 에서 서랍을 먼저 연 채 AI 패널을 열면 캔버스가 768 미만이 되지만 서랍은 연 순간의 옆 서랍(aside)을 지켜 지시 편집 창이 사라지지 않는다(WP-2178)
  await mockWorkflow(page, [
    'name: 작업 정리',
    'nodes:',
    '  review:',
    '    type: agent_task',
    '    instructions: |',
    '      ## 절차',
    '',
    '      | 단계 | 내용 |',
    '      | --- | --- |',
    '      | 1 | 읽기 |',
  ].join('\n'))
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/projects/WP/workflow')
  await page.locator('.react-flow__node').filter({ hasText: 'review' }).click()
  await page.getByRole('button', { name: '지시 편집' }).click()
  const dialog = page.getByRole('dialog', { name: 'review 지시' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('table')).toBeVisible()
  // 서랍(약 380px)보다 훨씬 넓다
  expect((await dialog.boundingBox())!.width).toBeGreaterThan(380 + 200)

  // 서식 편집칸에서 제목을 고친다 — 아래에서 AI 패널을 열어도(대화상자가 non-modal 로 다시 마운트) 고친 글이 남아야 한다
  await dialog.getByRole('heading', { name: '절차' }).click()
  await page.keyboard.press('End')
  await page.keyboard.type('!')

  // 창이 열린 채 AI 옆 패널을 열면 창은 패널 왼쪽에 머문다
  await page.getByTestId('chat-launcher').click()
  const ai = page.getByTestId('ai-side-panel')
  await expect(ai).toBeVisible()
  await expect.poll(async () => {
    const aiBox = (await ai.boundingBox())!
    const box = (await dialog.boundingBox())!
    return aiBox.x + 2 - (box.x + box.width)
  }).toBeGreaterThanOrEqual(0)
  // AI 입력칸에 글을 칠 수 있다
  const input = ai.getByTestId('chat-input')
  await input.fill('표 열을 하나 더해줘')
  await expect(input).toHaveValue('표 열을 하나 더해줘')

  // AI 패널을 연 뒤에도 고친 제목이 그대로 — 저장하면 서랍 요약에 반영된다
  await expect(dialog.getByRole('heading', { name: '절차!' })).toBeVisible()
  await dialog.getByRole('button', { name: '저장' }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByRole('region', { name: '지시' }).getByText(/## 절차!/)).toBeVisible()
})

/**
 * 다른 사람이 저장한 초안을 연결이 돌아오며 다시 받게 한다(나중에 등록한 라우트가 우선).
 * 화면을 열기 전에 page.clock.install() 을 해 둬야 조회 staleTime 을 시계로 넘길 수 있다.
 */
async function refetchDraft(page: Page, draftYaml: string, draftUpdatedAt: string) {
  await mockWorkflow(page, draftYaml, draftUpdatedAt)
  await page.clock.fastForward(31_000)
  await page.context().setOffline(true)
  await page.context().setOffline(false)
}

/** review 노드의 지시 창을 열고 「본문」 끝에 커서를 둔다. 조회 staleTime 을 시계로 넘기려고 화면을 열기 전에 시계를 깐다. */
async function openReviewInstruction(page: Page) {
  await page.clock.install()
  const yaml = ['name: 작업 정리', 'nodes:', '  review:', '    type: agent_task', '    instructions: |', '      ## 절차', '', '      본문'].join('\n')
  await mockWorkflow(page, yaml)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/projects/WP/workflow')
  await page.locator('.react-flow__node').filter({ hasText: 'review' }).click()
  await page.getByRole('button', { name: '지시 편집' }).click()
  const dialog = page.getByRole('dialog', { name: 'review 지시' })
  const input = dialog.getByRole('textbox', { name: '지시' })
  await input.getByText('본문').click()
  await page.keyboard.press('End')
  return { dialog, input, yaml }
}

// WP-3297 — 쓰는 중에 창이 읽기 전용으로 잠겨도(노드가 사라진 초안을 다시 받음) 초점이 지시 본문에 남고 키보드로 스크롤된다.
// 잠김 때 브라우저가 초점을 거두는지와 키 스크롤은 jsdom 이 가려 주지 못해 실제 브라우저로 본다. 다 지운 채 잠겨도 같아야 한다.
for (const { label, cleared } of [{ label: '쓰는중', cleared: false }, { label: '다지운채', cleared: true }]) {
  test(`workflowGraph_instructionEditor_keepsFocusWhenLocked_${label}`, { tag: '@input' }, async ({ authenticatedPage: page }) => {
    // 조회 staleTime(30초)을 기다리지 않고 넘기려면 화면을 열기 전에 시계를 깔아야 한다
    await page.clock.install()
    const paragraphs = Array.from({ length: 60 }, (_, i) => [`      ${i + 1}번째 단계를 읽고 확인한다.`, '']).flat()
    await mockWorkflow(page, ['name: 작업 정리', 'nodes:', '  review:', '    type: agent_task', '    instructions: |', '      ## 절차', '', ...paragraphs].join('\n'))
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto('/projects/WP/workflow')
    await page.locator('.react-flow__node').filter({ hasText: 'review' }).click()
    await page.getByRole('button', { name: '지시 편집' }).click()
    const dialog = page.getByRole('dialog', { name: 'review 지시' })
    const input = dialog.getByRole('textbox', { name: '지시' })
    await input.getByRole('heading', { name: '절차' }).click()
    if (cleared) {
      await page.keyboard.press('ControlOrMeta+A')
      await page.keyboard.press('Delete')
      await expect(input).toHaveText('')
    } else {
      await page.keyboard.type('내 글 ')
      await expect(input).toContainText('내 글')
    }
    await expect(input).toBeFocused()

    // 다른 사람이 review 노드를 없앤 초안을 저장했다
    await refetchDraft(page, 'name: 작업 정리\nnodes:\n  other:\n    type: agent_task', '2026-11-22T11:00:00Z')
    await expect(dialog.getByText('이 노드가 사라져 저장할 수 없습니다')).toBeVisible()

    const body = dialog.getByRole('document', { name: '지시' })
    await expect(body).toBeFocused()
    if (cleared) return

    const scroller = dialog.locator('.wiki-editor')
    const scrollTop = () => scroller.evaluate((el) => el.scrollTop)
    const before = await scrollTop()
    await page.keyboard.press('PageDown')
    await expect.poll(scrollTop).toBeGreaterThan(before)

    // 초점이 상자 밖(바닥 「닫기」)일 때의 그림자를 재 두고, Tab 으로 본문에 닿으면 초점 링이 더해지는지 본다
    const box = dialog.getByTestId('instruction-rich-editor')
    await dialog.getByRole('button', { name: '닫기' }).focus()
    const unfocusedShadow = await box.evaluate((el) => getComputedStyle(el).boxShadow)
    await dialog.getByRole('button', { name: '마크다운 원문' }).focus()
    await page.keyboard.press('Tab')
    await expect(body).toBeFocused()
    await expect(box).not.toHaveCSS('box-shadow', unfocusedShadow)

    // 본문에서 Esc 는 창을 닫는 길이다 — 쓴 글이 있으므로 버릴지 먼저 묻는다
    await page.keyboard.press('Escape')
    await expect(page.getByRole('alertdialog', { name: '작성 중인 내용을 버릴까요?' })).toBeVisible()
  })
}

// WP-3331 — 단추·링크 주소 칸에 초점이 있는 채 잠기면 그 자리가 사라지거나 꺼져 초점이 창 상자로 갔다.
// 꺼진 요소의 초점 처리와 Radix 초점 가두기의 순서는 실제 브라우저에서만 드러난다.
for (const { label, target } of [
  { label: '굵게', target: '굵게' },
  { label: '저장', target: '저장' },
  { label: '링크주소', target: null },
]) {
  test(`workflowGraph_instructionEditor_movesFocusToBodyWhenLocked_${label}`, { tag: '@input' }, async ({ authenticatedPage: page }) => {
    const { dialog, input } = await openReviewInstruction(page)
    await page.keyboard.type(' 내 글')
    await expect(input).toContainText('내 글')

    if (target) {
      const button = dialog.getByRole('button', { name: target, exact: true })
      await button.focus()
      await expect(button).toBeFocused()
    } else {
      await dialog.getByRole('button', { name: '링크', exact: true }).click()
      await expect(page.getByRole('textbox', { name: '링크 주소' })).toBeFocused()
    }

    // 다른 사람이 review 노드를 없앤 초안을 저장했다
    await refetchDraft(page, 'name: 작업 정리\nnodes:\n  other:\n    type: agent_task', '2026-11-22T11:00:00Z')
    await expect(dialog.getByText('이 노드가 사라져 저장할 수 없습니다')).toBeVisible()
    await expect(dialog.getByRole('document', { name: '지시' })).toBeFocused()
    if (!target) return

    await page.keyboard.press('Tab')
    await expect(dialog.getByRole('button', { name: '닫기' })).toBeFocused()
  })
}

// WP-3331 — 입력기가 확정하며 글자를 바꿔 쓰면(하→한) 그 DOM 변경이 잠긴 뒤에 읽혀 버려졌다. 화면과 「마크다운 원문」이 같아야 한다.
test('workflowGraph_instructionEditor_keepsRewrittenComposedTextWhenLocked', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  const { dialog, input } = await openReviewInstruction(page)

  const ime = await startImeComposition(page, '하')
  try {
    await expect(input).toContainText('본문하')
    // 실제 입력기처럼 확정(초점을 떼는 순간)하며 조합 글자를 바꿔 쓴다 — Chromium 의 CDP 조합은 스스로 DOM 을 바꾸지 않는다
    await input.evaluate((el) => {
      el.addEventListener(
        'blur',
        () => {
          const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
          for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
            const at = node.data.indexOf('하')
            if (at >= 0) node.replaceData(at, 1, '한')
          }
        },
        { once: true },
      )
    })
    await refetchDraft(page, 'name: 작업 정리\nnodes:\n  other:\n    type: agent_task', '2026-11-22T11:00:00Z')
    await expect(dialog.getByText('이 노드가 사라져 저장할 수 없습니다')).toBeVisible()
  } finally {
    await ime.detach()
  }

  await dialog.getByRole('button', { name: '마크다운 원문' }).click()
  const source = page.getByTestId('wiki-source-pre')
  await expect(source).toContainText('본문한')
  await expect(source).not.toContainText('본문하')
})

// WP-3297 — 한글 조합 중에 잠기면 초점이 본문에 남아 조합이 끝나지 않고, 풀린 뒤 첫 글자가 조합하던 글자를 덮어썼다.
// 조합(composing) 상태와 그 뒤의 글자 반영은 실제 브라우저에서만 생긴다.
test('workflowGraph_instructionEditor_keepsComposedTextWhenLocked', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  const { dialog, input, yaml } = await openReviewInstruction(page)

  const first = await startImeComposition(page, '한')
  try {
    await expect(input).toContainText('본문한')
    await refetchDraft(page, 'name: 작업 정리\nnodes:\n  other:\n    type: agent_task', '2026-11-22T11:00:00Z')
    await expect(dialog.getByRole('document', { name: '지시' })).toBeFocused()
    await first.commit('한')
  } finally {
    await first.detach()
  }

  // 노드가 다시 있는 초안을 받아 풀린 뒤, 본문을 누르지 않고 이어 쓴다
  await refetchDraft(page, yaml, '2026-11-22T12:00:00Z')
  await expect(input).toHaveAttribute('contenteditable', 'true')
  await expect(input).toBeFocused()
  const second = await startImeComposition(page, '글')
  try {
    await second.commit('글')
  } finally {
    await second.detach()
  }
  await expect(input).toContainText('본문한글')
})

// 빈 캔버스를 끌어 화면을 옮기기만 해서는 워크플로우 개요가 열리지 않는다(드래그 끝의 click 이 빈 곳 클릭으로 오인되면 안 된다)
test('workflowGraph_panCanvas_doesNotOpenOverview', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  await mockWorkflow(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/projects/WP/workflow')
  const canvas = page.getByTestId('workflow-graph-canvas')
  const node = page.locator('.react-flow__node').filter({ hasText: 'review' })
  await expect(node).toBeVisible()
  // 처음 맞춤(애니메이션)·레이아웃이 가라앉은 뒤 — 노드 상자가 연속 두 번 같을 때까지 기다린다
  let previous = ''
  await expect.poll(async () => {
    const now = JSON.stringify(await node.boundingBox())
    const settled = now === previous
    previous = now
    return settled
  }, { intervals: [200] }).toBe(true)
  const box = (await canvas.boundingBox())!
  // 노드·도구·미니맵과 겹치지 않는 캔버스 오른쪽 위쪽 근처에서 끈다(맞춤 뒤 노드는 가운데에 모인다)
  const startX = box.x + box.width * 0.85
  const startY = box.y + box.height * 0.35
  await page.mouse.move(startX, startY)
  await page.mouse.down()
  await page.mouse.move(startX - 90, startY - 40, { steps: 8 })
  await page.mouse.up()
  const overview = page.getByRole('complementary', { name: '워크플로우 개요' })
  await expect(overview).toHaveCount(0)
  // 양성 대조 — 같은 빈 곳을 한 번 누르면 개요가 열린다. 끌기 직후 부재 확인이 렌더 전이라 거짓으로 통과한 게 아님을 보장한다
  // (빈 캔버스 클릭 → 개요 배선 자체는 vitest graphEditor_paneClick_opensOverview 가 덮는다)
  // 끌기를 끝낸 직후의 같은 자리 누름은 React Flow 가 끌기의 일부로 삼켜 개요가 안 열릴 수 있다 — 사람이 다시 누르듯 열릴 때까지 누른다
  await expect(async () => {
    await page.mouse.click(startX - 90, startY - 40)
    await expect(overview).toBeVisible({ timeout: 1000 })
  }).toPass({ timeout: 10000 })
})

// WP-2610 — 개요 서랍을 Esc·「서랍 닫기」로 닫으면 초점이 문서 body 로 떨어지지 않는다. 캔버스 루트(.react-flow)는 tabindex 가 없어
// jsdom 은 거기에 초점을 주지만 실제 브라우저는 주지 않으므로 실제 브라우저로만 판정된다.
test('workflowGraph_closeOverview_returnsFocusToOpener', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  await mockWorkflow(page)
  // 서버가 준 초안 검사 결과가 있어야 탭 머리에 「검사 결과」 배지가 보인다(나중에 등록한 라우트가 우선)
  await page.route('**/api/v1/workflows/42', (route) => route.fulfill({
    json: {
      id: 42, projectId: 7, name: '작업 정리', enabled: false, activeVersion: null,
      draftYaml: 'name: 작업 정리\nnodes:\n  review:\n    type: agent_task', draftUpdatedAt: '2026-11-22T10:00:00Z',
      draftProblems: [{ severity: 'WARNING', code: 'REVIEW', message: '검토 단계를 확인하세요.', line: 3, column: 3, nodeKey: 'review' }],
    } satisfies WorkflowDetail,
  }))
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/projects/WP/workflow')
  const badge = page.getByRole('button', { name: /검사 결과/ })
  const overview = page.getByRole('complementary', { name: '워크플로우 개요' })
  await expect(badge).toBeVisible()
  // 배지로 열고 Esc — 열기 전 자리(배지)로 돌아온다
  await badge.click()
  await expect(overview).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(overview).toHaveCount(0)
  await expect(badge).toBeFocused()
  // 같은 배지를 키보드(Enter)로 열고 「서랍 닫기」 단추로 닫아도 같다
  await badge.press('Enter')
  await expect(overview).toBeFocused()
  await overview.getByRole('button', { name: '서랍 닫기' }).click()
  await expect(overview).toHaveCount(0)
  await expect(badge).toBeFocused()
  // 빈 캔버스를 눌러 연 서랍도 닫으면 초점이 body 로 떨어지지 않는다 — 초점이 있던 곳(앱 본문 영역)이나 없으면 캔버스의 첫 노드로 돌아간다
  // (연 요소가 없을 때 첫 노드로 가는 분기는 vitest drawer_closeOverview_afterPaneOpen_fallsBackToFirstNode 가 덮는다)
  await expect(page.locator('.react-flow__node').first()).toBeVisible()
  const pane = page.locator('.react-flow__pane')
  const box = (await pane.boundingBox())!
  await expect(async () => {
    await page.mouse.click(box.x + box.width * 0.85, box.y + box.height * 0.35)
    await expect(overview).toBeVisible({ timeout: 1000 })
  }).toPass({ timeout: 10000 })
  await page.keyboard.press('Escape')
  await expect(overview).toHaveCount(0)
  await expect(page.locator('body')).not.toBeFocused()
})

// WP-3672 — 마지막 노드를 키보드로 지우면 되돌아갈 노드가 없어 초점이 body 로 떨어졌다. 메뉴·서랍(좁은 폭은 아래 시트)이 닫히며 하는
// 자체 초점 처리까지 겹치는 자리라 실제 브라우저로 넓은·좁은 폭을 함께 본다.
for (const width of [1280, 700]) {
  test(`workflowGraph_deleteLastNode_focusesAddNodeButton (${width})`, { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await mockWorkflow(page, 'name: 작업 정리\nnodes:\n  done:\n    type: end')
    await page.setViewportSize({ width, height: 900 })
    await page.goto('/projects/WP/workflow')
    const node = page.locator('.react-flow__node[data-id="done"]')
    await node.press('Enter')
    await page.getByRole('button', { name: '노드 메뉴' }).press('Enter')
    await page.getByRole('menuitem', { name: '노드 삭제' }).press('Enter')
    await expect(page.locator('.react-flow__node')).toHaveCount(0)
    const addNode = page.getByRole('button', { name: '+ 노드' })
    await expect(addNode).toBeFocused()
    // 초점이 남아 있어 그대로 Enter 로 새 노드를 더할 수 있다
    await page.keyboard.press('Enter')
    await expect(page.getByRole('menuitem', { name: '종료' })).toBeVisible()
  })
}

/** 게시본이 있고 초안 원문 = 게시본 원문이라 변경 0 이 되도록 응답을 덧씌운다(나중에 등록한 라우트가 우선). */
async function mockUnchangedPublished(page: Page, yaml: string, name = '작업 정리') {
  await mockWorkflow(page, yaml)
  await page.route('**/api/v1/projects/7/workflows', (route) => route.fulfill({
    json: [{ id: 42, name, enabled: true, activeVersionNo: 2, draftChanged: false, manualStart: true, assignedStart: true }] satisfies WorkflowSummary[],
  }))
  await page.route('**/api/v1/workflows/42', (route) => route.fulfill({
    json: {
      id: 42, projectId: 7, name, enabled: true,
      activeVersion: { no: 2, createdAt: '2026-11-22T10:00:00Z', createdBy: null },
      draftYaml: yaml, draftUpdatedAt: '2026-11-22T10:00:00Z', draftProblems: [],
    } satisfies WorkflowDetail,
  }))
  await page.route('**/api/v1/workflows/42/versions', (route) => route.fulfill({
    json: [{ versionNo: 2, createdAt: '2026-11-22T10:00:00Z', createdBy: null, activeRuns: 0 }] satisfies WorkflowVersionSummary[],
  }))
  await page.route('**/api/v1/workflows/42/versions/2', (route) => route.fulfill({
    json: {
      versionNo: 2, sourceYaml: yaml,
      model: { schema: '', roles: [], shared: [], nodes: [], start: [], layout: [] },
    } satisfies WorkflowVersionDetail,
  }))
}

type Box = { x: number; y: number; width: number; height: number }
const centerY = (box: Box) => box.y + box.height / 2
const boxesOverlap = (a: Box, b: Box) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height

/** 배율 패널의 현재 배율(%) */
const zoomPercent = async (zoom: Locator) => Number.parseInt((await zoom.innerText()).match(/(\d+)%/)?.[1] ?? '0', 10)
/** 「축소」 가 눌려 배율이 줄어드는지 — 처음 배율이 최소면 줄 수 없으니 먼저 「확대」 한 번으로 여유를 만든 뒤 본다 */
async function expectZoomOutShrinks(zoom: Locator) {
  await zoom.getByRole('button', { name: '확대' }).click()
  const before = await zoomPercent(zoom)
  await zoom.getByRole('button', { name: '축소' }).click()
  await expect.poll(() => zoomPercent(zoom)).toBeLessThan(before)
}

/** 1440px 에서 변경이 없을 때 머리가 한 줄에 들어가는지 — 줄바꿈으로 게시 단추가 탭 아래로 밀리면 실패한다(WP-2133·WP-2178). 이어서 768 에서도 줄바꿈되지 않는다. */
test('workflowTab_noChanges_headerFitsOneLineAt1440_noWrapAt768', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await mockUnchangedPublished(page, 'name: 작업 정리\nnodes:\n  review:\n    type: agent_task')
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/projects/WP/workflow')

  // 변경이 없어 막히면 공용 DisabledReasonTooltip 감싸개가 「게시 — 사유」 이름의 막힌 단추로 노출된다
  const publish = page.getByRole('button', { name: '게시 — 바꾼 내용이 없어 게시할 것이 없습니다.', exact: true })
  // 게시본 원문을 받아 변경 0 이 확정되면 게시가 비활성으로 남는다.
  await expect(publish).toHaveAttribute('aria-disabled', 'true')
  await expect(page.getByRole('button', { name: '되돌리기' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '초안 저장' })).toHaveCount(0)
  // 옛 「게시 버전 N」·「게시 전」 알약도, 선택기 안 버전(vN)도, 「게시 안 한 변경」 글자도 머리에 보이지 않는다(WP-2178 v3)
  await expect(page.getByText(/게시 버전|게시 전/)).toHaveCount(0)
  const picker = page.getByRole('combobox', { name: '워크플로우 선택' })
  await expect(page.getByText(/^v\d+$/)).toHaveCount(0)
  await expect(page.getByText(/게시 안 한 변경/)).toBeHidden()

  const tablist = page.getByRole('tablist', { name: '워크플로우 보기' })
  // 왜: 진입 직후 머리가 다시 그려지면 상자가 null 이거나 옛 좌표라 한 번 재면 흔들린다 — 판정 전체를 재시도한다(WP-3219)
  await expect(async () => {
    const tabsBox = await measureBox(tablist, '워크플로우 보기')
    // 보기 탭(세그먼트)은 32px — ui/tabs 의 기본 h-9(36px)가 이기지 않는다
    expect(Math.round(tabsBox.height)).toBe(32)
    // 선택기·「+」·보기 탭·게시·사용 스위치의 상자 중심 y 가 ±4px 안 — 한 줄
    const boxes = [
      await measureBox(picker, '워크플로우 선택'),
      await measureBox(page.getByRole('button', { name: '워크플로우 만들기' }), '워크플로우 만들기'),
      tabsBox,
      await measureBox(publish, '게시'),
      await measureBox(page.getByRole('switch', { name: '워크플로우 사용' }), '워크플로우 사용'),
    ]
    const ys = boxes.map(centerY)
    expect(Math.max(...ys) - Math.min(...ys)).toBeLessThanOrEqual(4)
  }).toPass({ timeout: 5_000 })

  // 768 폭(변경 없음)도 머리가 줄바꿈되지 않는다 — 같은 화면에서 뷰포트만 바꿔 본다
  await page.setViewportSize({ width: 768, height: 900 })
  await expect(tablist).toBeVisible()
  await expectHeaderNotWrapped(page, [])
})

/**
 * 중간 폭(1024 편집 있음·768 깨끗)에서 머리가 줄바꿈되지 않는다(WP-2178 실화면 후속) — 한 줄(모든 항목 중심 y ±4px)이거나
 * 좁은 배치(workflow-header-main·workflow-header-views)여야 하고, 어느 쪽이든 가로로 뷰포트를 넘치지 않는다.
 *
 * 판정 전체를 toPass 로 감싼다(WP-3219) — 폭을 바꾼 뒤 useNarrowWidth 의 ResizeObserver 가 좁은 머리로 다시 그리기 전에
 * 재면 옛 배치(상자 없음·옛 좌표)를 잰다. 다시 그리기 전 null 상자는 TypeError 가 아니라 단언 실패로 바꿔 재시도하게 하고,
 * 실제 줄바꿈이면 5초 뒤 그대로 실패한다.
 */
async function expectHeaderNotWrapped(page: Page, itemNames: string[]) {
  await expect(async () => {
    const twoRow = await page.getByTestId('workflow-header-main').count()
    if (twoRow > 0) {
      // 즉시 한 번만 센다 — 재시도는 바깥 toPass 가 맡는다(expect 의 timeout 0 은 '무제한'이라 쓰지 않는다)
      // eslint-disable-next-line playwright/prefer-to-have-count -- toHaveCount 는 자체 재시도(또는 timeout 0=무제한)라 즉시 판정에 맞지 않는다
      expect(await page.getByTestId('workflow-header-views').count(), '좁은 머리의 보기 묶음 수').toBe(1)
    } else {
      const boxes: Box[] = [await measureBox(page.getByRole('combobox', { name: '워크플로우 선택' }), '워크플로우 선택'), await measureBox(page.getByRole('tablist', { name: '워크플로우 보기' }), '워크플로우 보기')]
      for (const name of itemNames) boxes.push(await measureBox(page.getByRole('button', { name, exact: true }), name))
      boxes.push(await measureBox(page.getByRole('switch', { name: '워크플로우 사용' }), '워크플로우 사용'))
      const ys = boxes.map(centerY)
      expect(Math.max(...ys) - Math.min(...ys)).toBeLessThanOrEqual(4)
    }
    const viewportWidth = page.viewportSize()!.width
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewportWidth)
  }).toPass({ timeout: 5_000 })
}

test('workflowTab_header_noWrapAt1024WithEdit', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await mockWorkflow(page)
  await page.route('**/api/v1/workflows/42/draft', (route) => route.fulfill({ json: { draftUpdatedAt: '2026-11-24T10:00:00Z', problems: [] } }))
  // 앱 메뉴를 숨긴 폭에서 본다(WP-3398) — 펼친 1024px 은 본문이 좁은 배치라 초안 저장이 이 머리에 없다.
  await page.addInitScript(() => localStorage.setItem('sidebar-collapsed:tasks', '1'))
  await page.setViewportSize({ width: 1024, height: 900 })
  await page.goto('/projects/WP/workflow')
  // 노드를 더해 저장하지 않은 편집을 만든다 — 되돌리기·초안 저장이 머리에 붙어 가장 긴 머리가 된다
  await page.getByRole('button', { name: '+ 노드' }).click()
  await page.getByRole('menuitem', { name: 'AI 작업' }).click()
  await expect(page.getByRole('button', { name: '초안 저장' })).toBeVisible()
  await expectHeaderNotWrapped(page, ['되돌리기', '초안 저장'])
})

/**
 * 좁은 화면(390×844)에서 시트가 캔버스를 거의 다 덮어도 노드를 위로 밀어 올리지 않는다 — 시트를 닫은 뒤 어떤 노드도
 * 왼쪽 위 도구 패널 밑에 남지 않는다(WP-2178 실화면 후속).
 */
test('workflowGraph_narrow844_closeSheetLeavesNoNodeUnderTools', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await mockWorkflow(page, THREE_NODE_CHAIN)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/projects/WP/workflow')
  const nodes = page.locator('.react-flow__node')
  await nodes.first().waitFor()
  const target = nodes.filter({ hasText: 'last' })
  await target.click({ position: { x: 8, y: 8 } })
  const sheet = page.getByRole('dialog', { name: '노드 설정' })
  await expect(sheet).toBeVisible()
  // 실화면 재현: 시트에서 이름을 고친 뒤 닫으면 바닥 저장 줄이 붙어 캔버스가 한 번 더 줄어든다
  // 이름은 머리 ✎ 를 눌러 고친다(WP-2179) — Enter 로 저장
  await sheet.getByRole('button', { name: '이름 고치기' }).click()
  await sheet.getByRole('textbox', { name: '노드 이름' }).fill('last 수정')
  await sheet.getByRole('textbox', { name: '노드 이름' }).press('Enter')
  await sheet.getByRole('button', { name: '서랍 닫기' }).click()
  await expect(sheet).toBeHidden()
  await expect(page.getByTestId('workflow-bottom-bar')).toBeVisible()
  // 시야 이동 애니메이션(250ms)이 끝날 때까지 조건 대기 — 모든 노드가 도구 상자와 겹치지 않아야 한다
  await expect.poll(async () => {
    const tools = await page.getByTestId('workflow-graph-tools').boundingBox()
    if (!tools) return false
    for (const node of await nodes.all()) {
      const box = await node.boundingBox()
      if (box && boxesOverlap(box, tools)) return false
    }
    return true
  }, { timeout: 5000, message: '시트를 닫은 뒤 노드가 도구 패널 밑에 깔리면 안 된다' }).toBe(true)
})

/** 노드 이름을 키보드로 고친다 — Enter 를 길게 눌러도 편집이 바로 닫히거나 다시 열리지 않고, 저장 뒤 포커스가 「이름 고치기」에 남는다. 다른 탭을 눌러 저장하면 그 탭에 남는다(WP-3569). */
test('workflowGraph_renameByKeyboard_keepsFocus', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  await mockWorkflow(page, THREE_NODE_CHAIN)
  await page.goto('/projects/WP/workflow')
  await page.locator('.react-flow__node').filter({ hasText: 'last' }).click()
  const drawer = page.getByRole('complementary', { name: '노드 설정' })
  const pencil = drawer.getByRole('button', { name: '이름 고치기' })
  const input = drawer.getByRole('textbox', { name: '노드 이름' })
  await pencil.focus()
  // 같은 키의 down 을 잇달아 부르면 두 번째부터 자동 반복(event.repeat)으로 간다
  for (let i = 0; i < 4; i += 1) await page.keyboard.down('Enter')
  await page.keyboard.up('Enter')
  await expect(input).toBeFocused()
  await input.fill('last 수정')
  for (let i = 0; i < 4; i += 1) await page.keyboard.down('Enter')
  await page.keyboard.up('Enter')
  await expect(drawer.getByRole('heading', { level: 3, name: 'last 수정' })).toBeVisible()
  await expect(input).toBeHidden()
  await expect(pencil).toBeFocused()
  // 다른 탭을 눌러 저장하면 누른 탭에 포커스가 남는다 — ✎ 로 빼앗지 않는다
  await page.keyboard.press('Enter')
  await input.fill('last 다시')
  const flowTab = drawer.getByRole('tab', { name: '흐름' })
  await flowTab.click()
  await expect(drawer.getByRole('heading', { level: 3, name: 'last 다시' })).toBeVisible()
  await expect(flowTab).toBeFocused()
})

/** 세 노드가 이어진 사슬(first → second → last) — 배율·시야 유지 시험이 함께 쓴다 */
const THREE_NODE_CHAIN = 'name: 작업 정리\nnodes:\n  first:\n    type: agent_task\n    outcomes:\n      ok: { to: second }\n  second:\n    type: agent_task\n    outcomes:\n      ok: { to: last }\n  last:\n    type: agent_task'

/**
 * 시야 애니메이션(확대·노드 보이기 이동 — 이동 중 배율이 잠깐 내려갔다 돌아온다)이 끝날 때까지 기다려 멈춘 배율(%)을 돌려준다.
 * 300ms 간격으로 두 번 같은 값을 읽으면 멈춘 것으로 본다(애니메이션 중 프레임끼리는 같을 수 있다).
 */
async function settledZoomOf(page: Page): Promise<number> {
  const zoomBox = page.getByTestId('workflow-graph-zoom')
  // 300ms 간격으로 세 번 연달아 같은 값을 읽어야 멈춘 것으로 본다 — 두 번만 보면 전체 스위트 부하로 애니메이션 프레임이 밀린 사이
  // 같은 중간 배율(2% 차)을 두 번 읽고 멈췄다고 여겨 확대 배율·닫은 뒤 배율이 어긋났다(WP-2184 커밋 훅에서 두 번 흔들림)
  const reads: number[] = []
  await expect.poll(async () => {
    reads.push(Number.parseInt(await zoomBox.locator('span').innerText(), 10))
    const tail = reads.slice(-3)
    return tail.length === 3 && tail.every((z) => z === tail[0])
  }, { intervals: [300] }).toBe(true)
  return reads[reads.length - 1]
}

/** 확대 단추로 배율을 바꾼 뒤 시트를 열고 고쳐 닫아도(바닥 줄이 붙어 캔버스가 줄어도) 자동 다시 맞춤이 그 배율을 버리지 않는다(WP-2178 리뷰). */
test('workflowGraph_narrow844_zoomKeptAfterSheetClose', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  await mockWorkflow(page, THREE_NODE_CHAIN)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/projects/WP/workflow')
  const nodes = page.locator('.react-flow__node')
  await nodes.first().waitFor()
  const zoomBox = page.getByTestId('workflow-graph-zoom')
  const fitted = await settledZoomOf(page)
  await zoomBox.getByRole('button', { name: '확대' }).click()
  await zoomBox.getByRole('button', { name: '확대' }).click()
  const zoomed = await settledZoomOf(page)
  expect(zoomed).toBeGreaterThan(fitted + 10)
  await nodes.filter({ hasText: 'second' }).click({ position: { x: 8, y: 8 } })
  const sheet = page.getByRole('dialog', { name: '노드 설정' })
  await expect(sheet).toBeVisible()
  // 시트를 연 채 고치면 닫은 뒤 바닥 저장 줄이 붙어 캔버스가 한 번 더 줄어든다(크기 변화 다시 맞춤 경로)
  await sheet.getByRole('button', { name: '이름 고치기' }).click()
  await sheet.getByRole('textbox', { name: '노드 이름' }).fill('second 수정')
  await sheet.getByRole('textbox', { name: '노드 이름' }).press('Enter')
  await sheet.getByRole('button', { name: '서랍 닫기' }).click()
  await expect(sheet).toBeHidden()
  await expect(page.getByTestId('workflow-bottom-bar')).toBeVisible()
  // 다시 맞춤이 돌았다면 처음 맞춤 배율 쪽으로 돌아간다 — 멈춘 배율이 확대한 값 그대로여야 한다(노드 보이기 이동이 배율을 건드리면 안 된다, WP-2189)
  expect(await settledZoomOf(page), '시트를 닫은 뒤 사용자가 확대한 배율이 그대로여야 한다').toBe(zoomed)
})

/** 미니맵 입력 시험의 공통 준비 — 화면을 띄우고 처음 맞춤 배율과 미니맵 가운데 좌표를 돌려준다. */
async function openMinimapCase(page: Page) {
  await mockWorkflow(page, THREE_NODE_CHAIN)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/projects/WP/workflow')
  await page.locator('.react-flow__node').first().waitFor()
  const initial = await settledZoomOf(page)
  const box = await page.locator('.react-flow__minimap svg').boundingBox()
  if (!box) throw new Error('미니맵이 보이지 않는다')
  const viewport = page.locator('.react-flow__viewport')
  const transform = () => viewport.evaluate((el) => (el as HTMLElement).style.transform)
  return { initial, cx: box.x + box.width / 2, cy: box.y + box.height / 2, transform }
}

/** 캔버스 크기를 바꾼 뒤에도 배율(±1%)과 시야 위치가 그대로인지 본다 — 처음 맞춤으로 돌아가면 실패 */
async function expectViewKeptAfterResize(page: Page, transform: () => Promise<string>, zoomed: number, what: string) {
  const before = await transform()
  await page.setViewportSize({ width: 1280, height: 820 })
  expect(Math.abs((await settledZoomOf(page)) - zoomed), `${what} 배율이 처음 맞춤으로 돌아가면 안 된다`).toBeLessThanOrEqual(1)
  await expect.poll(transform, { message: `${what} 시야가 그대로여야 한다` }).toBe(before)
}

/** 미니맵 끌기만으로 옮긴 시야도 사용자가 만진 시야다 — 캔버스 크기가 바뀌어도 처음 맞춤으로 돌아가지 않는다(WP-2191). */
test('workflowGraph_minimapDrag_viewKeptAfterResize', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  const { initial, cx, cy, transform } = await openMinimapCase(page)
  // 대조 — 만지기 전에는 크기가 바뀌면 자동으로 다시 맞춘다(자동 다시 맞춤이 살아 있음을 고정)
  await page.setViewportSize({ width: 1280, height: 820 })
  await page.setViewportSize({ width: 1440, height: 900 })
  const fitted = await settledZoomOf(page)
  expect(Math.abs(fitted - initial), '만지기 전에는 크기를 바꿔도 처음 맞춤 배율 근처여야 한다').toBeLessThanOrEqual(15)
  const fittedTransform = await transform()
  // 미니맵 가운데에서 끈다 — xyflow 미니맵은 onMoveStart 에 event 없이 시야를 바꾼다
  await page.mouse.move(cx, cy)
  await page.mouse.down()
  await page.mouse.move(cx - 20, cy - 15, { steps: 4 })
  await page.mouse.move(cx - 40, cy - 30, { steps: 4 })
  await page.mouse.up()
  await expect.poll(transform, { message: '미니맵 끌기가 시야를 옮겨야 한다' }).not.toBe(fittedTransform)
  await expectViewKeptAfterResize(page, transform, await settledZoomOf(page), '미니맵으로 끈 뒤')
})

/** 미니맵 휠 확대만으로 바뀐 시야도 사용자가 만진 시야다 — 캔버스 크기가 바뀌어도 처음 맞춤으로 돌아가지 않는다(WP-2191). */
test('workflowGraph_minimapWheel_viewKeptAfterResize', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  const { initial, cx, cy, transform } = await openMinimapCase(page)
  await page.mouse.move(cx, cy)
  await page.mouse.wheel(0, -300)
  const zoomed = await settledZoomOf(page)
  expect(zoomed, '미니맵 휠이 배율을 키워야 한다').toBeGreaterThan(initial + 10)
  await expectViewKeptAfterResize(page, transform, zoomed, '미니맵 휠로 확대한 뒤')
})

/** 처음 맞춤 뒤 어떤 노드도 캔버스 밖이거나 위·아래 떠 있는 도구·배율 패널 밑에 깔리지 않는다(WP-2178). */
for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`workflowGraph_initialFit_noNodeUnderTools_${viewport.width}`, { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    // 시작 → 두 단계 → 끝의 세로 사슬 — 좁은 폭에서 맞춤이 높이로 정해져 맨 아래 「끝」이 범례·배율 상자 쪽에 닿는 모양(실화면에서 가려졌다)
    await mockWorkflow(page, [
      'name: 작업 정리',
      'nodes:',
      '  start: { type: start, name: 시작 }',
      '  develop:',
      '    type: agent_task',
      '    name: 개발',
      '    outcomes:',
      '      done: { to: review }',
      '  review:',
      '    type: agent_task',
      '    name: 리뷰',
      '    outcomes:',
      '      done: { to: end }',
      '  end: { type: end, name: 끝 }',
      'start:',
      '  - { when: { assigneeRole: lead }, to: develop }',
    ].join('\n'))
    await page.setViewportSize(viewport)
    await page.goto('/projects/WP/workflow')
    const canvas = page.getByTestId('workflow-graph-canvas')
    const nodes = page.locator('.react-flow__node')
    await expect(nodes).toHaveCount(4)

    const assertNoNodeUnderTools = async () => {
      // 맞춤은 200ms 애니메이션 — 노드 상자가 연속 두 번 같게 가라앉은 뒤에야 판정한다(이동 중 우연히 안에 든 값을 받지 않게)
      let previous = ''
      await expect.poll(async () => {
        // 노드 상자는 이번 표본에서 한 번만 읽어 판정에도 쓴다
        const boxes = await Promise.all((await nodes.all()).map((n) => n.boundingBox()))
        const sample = JSON.stringify(boxes)
        const settled = sample === previous
        previous = sample
        if (!settled) return false
        const canvasBox = (await canvas.boundingBox())!
        const tools = (await page.getByTestId('workflow-graph-tools').boundingBox())!
        const zoom = (await page.getByTestId('workflow-graph-zoom').boundingBox())!
        // 범례(왼쪽 아래)도 노드를 가리면 안 된다 — 좁은 폭에서 「끝」 노드가 범례 밑에 숨었었다. 390 은 카드가 숨고 「범례」 단추가 그 자리다(WP-2190)
        const legend = (await page.getByTestId(viewport.width === 390 ? 'workflow-graph-legend-toggle' : 'workflow-graph-legend').boundingBox())!
        for (const box of boxes as NonNullable<(typeof boxes)[number]>[]) {
          const inside = box.x >= canvasBox.x - 1 && box.y >= canvasBox.y - 1
            && box.x + box.width <= canvasBox.x + canvasBox.width + 1 && box.y + box.height <= canvasBox.y + canvasBox.height + 1
          if (!inside || boxesOverlap(box, tools) || boxesOverlap(box, zoom) || boxesOverlap(box, legend)) return false
        }
        return true
      }, { timeout: 5000, intervals: [200], message: '모든 노드가 캔버스 안이고 도구·배율 패널과 겹치지 않아야 한다' }).toBe(true)
    }
    await assertNoNodeUnderTools()
    // 맞춤은 다음 화면 갱신 뒤에 돈다(WP-3290) — 먼저 확대해 두고 배율이 되돌아온 것을 본 뒤 판정해야 맞춤 없이 통과하지 않는다
    const zoomPanel = page.getByTestId('workflow-graph-zoom')
    const fitted = await zoomPanel.getByText(/%$/).textContent()
    await zoomPanel.getByRole('button', { name: '확대' }).click()
    await expect(zoomPanel.getByText(/%$/)).not.toHaveText(fitted!)
    const zoomed = await zoomPanel.getByText(/%$/).textContent()
    await zoomPanel.getByRole('button', { name: '맞춤' }).click()
    await expect(zoomPanel.getByText(/%$/)).not.toHaveText(zoomed!)
    await assertNoNodeUnderTools()
  })
}

/** WP-2184 데모 워크플로우 — start → 개발(질문 → 개발 질문 답변) → 리뷰·머지(changes → 개발, merged → done). */
const DEMO_YAML = [
  'schema: genia/workflow@1',
  'name: 작업 정리',
  'roles:',
  '  owner: { name: 확인자 }',
  'nodes:',
  '  start: { type: start }',
  '  dev:',
  '    type: agent_task',
  '    name: 개발',
  '    outcomes:',
  '      submitted: { to: review }',
  '      ask: { to: dev_ask }',
  '  dev_ask:',
  '    type: human_task',
  '    name: 개발 질문 답변',
  '    role: owner',
  '    returnTo: dev',
  '    outcomes:',
  '      answered: { to: dev }',
  '  review:',
  '    type: agent_task',
  '    name: 리뷰·머지',
  '    outcomes:',
  '      merged: { to: done }',
  '      changes: { to: dev }',
  '  done: { type: end }',
  'start:',
  '  - { to: dev }',
].join('\n')

/** 간선 접근 이름(「출발 → 도착 (…)」)의 이름 → 노드 키. 이름 없는 시작·끝은 키가 그대로 쓰인다. */
const DEMO_NAME_TO_KEY: Record<string, string> = {
  start: 'start', 개발: 'dev', '개발 질문 답변': 'dev_ask', '리뷰·머지': 'review', done: 'done',
}

/** WP-2184 — 메인 줄은 곧고, 질문 알약은 겹치지 않으며, 간선은 양 끝이 아닌 노드를 지나지 않는다(자동 정렬 뒤에도). */
for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`workflowGraph_straightMainLine_pillNoOverlap_curvesAvoidNodes_${viewport.width}`, { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await mockWorkflow(page, DEMO_YAML)
    await page.setViewportSize(viewport)
    await page.goto('/projects/WP/workflow')
    await page.getByRole('button', { name: '질문 경로' }).click()
    const nodes = page.locator('.react-flow__node')
    await expect(nodes).toHaveCount(5)

    const assertLayout = async () => {
      // 맞춤·배치 애니메이션이 가라앉은 뒤(노드 상자가 연속 두 번 같을 때)에만 판정한다
      let previous = ''
      await expect.poll(async () => {
        const sample = JSON.stringify(await Promise.all((await nodes.all()).map((n) => n.boundingBox())))
        const settled = sample === previous
        previous = sample
        return settled
      }, { timeout: 5000, intervals: [200] }).toBe(true)

      const nodeBox = async (key: string) => (await page.locator(`.react-flow__node[data-id="${key}"]`).boundingBox())!
      const centerX = (b: { x: number, width: number }) => b.x + b.width / 2
      // 1) 메인 노드 가운데 x — 시작·끝은 원 요소, 카드는 카드 상자
      const shapeBox = async (key: string, shape: string) =>
        (await page.locator(`.react-flow__node[data-id="${key}"] [data-shape="${shape}"]`).boundingBox())!
      const xs = [
        centerX(await shapeBox('start', 'circle')),
        centerX(await shapeBox('dev', 'card')),
        centerX(await shapeBox('review', 'card')),
        centerX(await shapeBox('done', 'circle')),
      ]
      expect(Math.max(...xs) - Math.min(...xs)).toBeLessThanOrEqual(1)

      // 2) 질문 알약은 다른 모든 노드와 겹치지 않는다
      const pill = (await page.locator('.react-flow__node [data-shape="pill"]').boundingBox())!
      for (const key of ['start', 'dev', 'review', 'done']) {
        const other = await nodeBox(key)
        const w = Math.min(pill.x + pill.width, other.x + other.width) - Math.max(pill.x, other.x)
        const h = Math.min(pill.y + pill.height, other.y + other.height) - Math.max(pill.y, other.y)
        expect(Math.max(0, w) * Math.max(0, h), `알약과 ${key} 의 교차 넓이`).toBe(0)
      }

      // 3) 간선 표본이 양 끝이 아닌 노드 상자 안쪽(2px 안으로)에 들어가지 않는다
      const boxes: Record<string, { x: number, y: number, width: number, height: number }> = {}
      for (const key of Object.keys(DEMO_NAME_TO_KEY).map((n) => DEMO_NAME_TO_KEY[n])) boxes[key] = await nodeBox(key)
      const edges = await page.locator('.react-flow__edge').evaluateAll((els) => els.map((el) => {
        const path = el.querySelector('path')!
        const ctm = (path as SVGPathElement).getScreenCTM()!
        const total = path.getTotalLength()
        const points = Array.from({ length: 40 }, (_, i) => {
          const p = path.getPointAtLength((total * i) / 39)
          return { x: p.x * ctm.a + p.y * ctm.c + ctm.e, y: p.x * ctm.b + p.y * ctm.d + ctm.f }
        })
        return { label: el.getAttribute('aria-label') ?? '', points }
      }))
      expect(edges.length).toBeGreaterThan(0)
      for (const edge of edges) {
        const [from, to] = edge.label.replace(/ \(.*\)$/, '').split(' → ').map((n) => DEMO_NAME_TO_KEY[n])
        expect(from && to, `간선 이름을 노드 키로 풀 수 있어야 한다: ${edge.label}`).toBeTruthy()
        for (const [key, box] of Object.entries(boxes)) {
          if (key === from || key === to) continue
          const hit = edge.points.some((p) => p.x > box.x + 2 && p.x < box.x + box.width - 2 && p.y > box.y + 2 && p.y < box.y + box.height - 2)
          expect(hit, `간선 ${edge.label} 이 ${key} 노드를 지난다`).toBe(false)
        }
      }
    }

    await assertLayout()
    await page.getByRole('button', { name: '자동 정렬' }).click()
    // 반영은 화면 갱신 뒤에 일어난다(WP-3290) — 「실행 취소」가 보인 뒤에 판정해 정렬 전 배치를 재지 않는다
    await expect(page.getByRole('button', { name: '실행 취소' })).toBeVisible()
    await assertLayout()
  })
}

/**
 * 범례는 폭에 따라 달라진다(WP-2190) — 같은 화면에서 뷰포트만 바꿔 세 폭을 한 번에 본다.
 * 390: 범례가 단추로 접혀 오른쪽 아래 확대 도구의 「−」 를 덮지 않는다. 768(캔버스 약 734px): 캔버스 컨테이너(@container/canvas)가 @xl(576px) 이상이라
 * 카드가 펼쳐지고 단추는 숨으며 카드는 배율 도구와 겹치지 않는다. 1440: 카드가 왼쪽 아래에 그대로 있고 단추는 숨는다.
 */
test('workflowGraph_legend_toggleAt390_cardClearOfZoomAt768_cardAtCornerAt1440', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await mockWorkflow(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/projects/WP/workflow')
  const toggle = page.getByTestId('workflow-graph-legend-toggle')
  const card = page.getByTestId('workflow-graph-legend')
  const zoom = page.getByTestId('workflow-graph-zoom')
  await expect(toggle).toBeVisible()
  await expect(card).toBeHidden()
  const toggleBox = (await toggle.boundingBox())!
  expect(boxesOverlap(toggleBox, (await zoom.boundingBox())!)).toBe(false)
  // 「−」 가 실제로 눌린다 — 예전엔 범례 카드가 「−」 를 덮어 보이지 않았다(회귀는 위 boxesOverlap 이 잡고, 여기선 클릭이 배율을 바꾸는지 본다)
  await expectZoomOutShrinks(zoom)
  await toggle.click()
  const popover = page.getByTestId('workflow-graph-legend-popover')
  await expect(popover).toBeVisible()
  const popoverBox = (await popover.boundingBox())!
  expect(popoverBox.y + popoverBox.height).toBeLessThanOrEqual(toggleBox.y + 1)
  // 다음 폭으로 넘어가기 전에 팝오버를 닫는다
  await toggle.click()
  await expect(popover).toBeHidden()

  await page.setViewportSize({ width: 768, height: 1024 })
  await expect(card).toBeVisible()
  await expect(toggle).toBeHidden()
  expect(boxesOverlap((await card.boundingBox())!, (await zoom.boundingBox())!)).toBe(false)
  await expectZoomOutShrinks(zoom)

  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(card).toBeVisible()
  await expect(toggle).toBeHidden()
  await expect.poll(async () => {
    const [cardBox, canvasBox] = (await Promise.all([card.boundingBox(), page.getByTestId('workflow-graph-canvas').boundingBox()])).map((b) => b!)
    return cardBox.x - canvasBox.x <= 16 && canvasBox.y + canvasBox.height - (cardBox.y + cardBox.height) <= 16
  }).toBe(true)
})

/**
 * 넓은 폭(1440)에서 노드 서랍을 열어 캔버스가 768 미만으로 줄어도, 확대 도구·미니맵은 편집기 폭(@3xl/editor)으로 가른다 —
 * 확대 도구는 오른쪽 위에 그대로, 미니맵도 보인다(WP-2190 리뷰: 캔버스 컨테이너가 이름 없는 @3xl 을 가로채면 아래로 내려가고 미니맵이 숨었다).
 */
test('workflowGraph_wideDrawerOpen_zoomStaysTopRight_minimapShown_1440', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await mockWorkflow(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/projects/WP/workflow')
  await page.locator('.react-flow__node').filter({ hasText: 'review' }).click()
  await expect(page.getByRole('complementary', { name: '노드 설정' })).toBeVisible()
  const canvas = page.getByTestId('workflow-graph-canvas')
  // 편집기는 @3xl/editor(768px) 이상(서랍이 옆 aside 로 열림)인데 캔버스는 768 미만으로 줄어든 경우를 본다
  expect((await canvas.locator('xpath=ancestor::div[contains(@class, "@container/editor")][1]').boundingBox())!.width).toBeGreaterThanOrEqual(768)
  await expect.poll(async () => (await canvas.boundingBox())!.width).toBeLessThan(768)
  const canvasBox = (await canvas.boundingBox())!
  const zoomBox = (await page.getByTestId('workflow-graph-zoom').boundingBox())!
  expect(zoomBox.y - canvasBox.y).toBeLessThanOrEqual(16)
  await expect(page.locator('.react-flow__minimap')).toBeVisible()
  // 단추 크기도 편집기 폭 기준(넓으면 32px 도구 단추)
  expect(zoomBox.height).toBeLessThanOrEqual(40)
})

/**
 * 그래프 툴바 배율 단추(축소·확대·맞춤) 크기·정렬(WP-3113) — 1440·1280 에서 모든 단추 높이 ≥ 32, 축소·확대 폭 ≥ 32,
 * 배율 단추의 윗선·아랫선이 왼쪽 도구 단추와 ±1px 이내다. 단추가 작거나 패널 여백 때문에 어긋나면 한 줄 툴바가 들쭉날쭉해 눌러 맞추기 어려워 계측으로 고정한다.
 */
for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 820 }]) {
  test(`workflowGraph_zoomButtons_sizeAndAlignWithTools_${viewport.width}`, { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await mockWorkflow(page)
    await page.setViewportSize(viewport)
    await page.goto('/projects/WP/workflow')
    await expect(page.locator('.react-flow__node').first()).toBeVisible()

    const zoom = page.getByTestId('workflow-graph-zoom')
    // .all() 은 기다리지 않으므로 툴바 단추가 그려진 뒤에 모은다(노드보다 늦게 그려져도 흔들리지 않게)
    await expect(page.getByTestId('workflow-graph-tools').getByRole('button').first()).toBeVisible()
    const toolButtons = await page.getByTestId('workflow-graph-tools').getByRole('button').all()
    expect(toolButtons.length).toBeGreaterThan(0)
    const toolBoxes: Box[] = []
    for (const button of toolButtons) toolBoxes.push((await button.boundingBox())!)
    const zoomBoxes: Box[] = []
    for (const name of ['축소', '확대', '맞춤']) zoomBoxes.push((await zoom.getByRole('button', { name }).boundingBox())!)

    // 모든 단추 높이 ≥ 32, 축소·확대는 폭도 ≥ 32(맞춤은 글자 단추라 폭은 따로 재지 않는다)
    for (const box of [...toolBoxes, ...zoomBoxes]) expect(box.height).toBeGreaterThanOrEqual(32)
    expect(zoomBoxes[0].width).toBeGreaterThanOrEqual(32)
    expect(zoomBoxes[1].width).toBeGreaterThanOrEqual(32)

    // 윗선·아랫선 — 왼쪽 도구 단추 모두와 배율 단추 셋이 ±1px 이내(도구끼리 어긋나도 잡는다)
    for (const reference of toolBoxes) {
      for (const box of zoomBoxes) {
        expect(Math.abs(box.y - reference.y)).toBeLessThanOrEqual(1)
        expect(Math.abs(box.y + box.height - (reference.y + reference.height))).toBeLessThanOrEqual(1)
      }
    }
  })
}

/** 공통 복구 안내가 붙는 흐름 — 세 노드의 onError 가 모두 triage 로 가고, triage 는 시작 규칙으로도 닿는다(카드에 안내 한 줄이 더해져 넓어진다). */
const RECOVERY_YAML = `schema: genia/workflow@1
name: 복구 흐름
roles:
  lead: { name: 팀장 }
nodes:
  start: { type: start }
  triage:
    type: agent_task
    name: 분류
    outcomes:
      ready: { to: dev }
  dev:
    type: agent_task
    name: 개발
    onError: { to: triage }
    outcomes:
      submitted: { to: review }
  review:
    type: agent_task
    name: 리뷰
    onError: { to: triage }
    outcomes:
      merged: { to: qa }
  qa:
    type: agent_task
    name: 검증
    onError: { to: triage }
    outcomes:
      ok: { to: done }
  done: { type: end, name: 끝 }
start:
  - { when: { assigneeRole: lead }, to: triage }
`

/**
 * 카드가 펼쳐지는 가장 좁은 캔버스(약 576~600px)에 공통 복구 안내까지 붙어도 카드가 오른쪽 아래 확대 도구 「−」 와 겹치지 않는다(WP-2190 리뷰).
 * 앱 여백 폭은 화면 규칙에 따라 바뀌므로 숫자를 박지 않고, 한 번 재어 캔버스가 그 폭이 되는 뷰포트를 정한다.
 */
test('workflowGraph_legendCardWithRecovery_clearOfZoom_canvas580', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await mockWorkflow(page, RECOVERY_YAML)
  await page.setViewportSize({ width: 560, height: 900 })
  await page.goto('/projects/WP/workflow')
  const canvas = page.getByTestId('workflow-graph-canvas')
  await expect(canvas).toBeVisible()
  // 뷰포트와 캔버스 폭의 차(앱 여백)는 이 폭대에서 일정하다 — 한 번 재어 캔버스가 약 588px 이 되는 뷰포트로 옮긴다
  const offset = 560 - (await canvas.boundingBox())!.width
  await page.setViewportSize({ width: Math.round(588 + offset), height: 900 })
  await expect.poll(async () => (await canvas.boundingBox())!.width).toBeGreaterThanOrEqual(576)
  expect((await canvas.boundingBox())!.width).toBeLessThanOrEqual(600)
  const card = page.getByTestId('workflow-graph-legend')
  await expect(card).toBeVisible()
  await expect(card).toContainText('되돌릴 수 있음')
  const zoom = page.getByTestId('workflow-graph-zoom')
  // 이 폭에서 확대 도구는 오른쪽 아래(편집기 @3xl/editor 미만)여야 겹침 판정이 뜻이 있다 — 위로 올라가 있으면 겹침이 거저 없다
  const canvasBox = (await canvas.boundingBox())!
  const zoomBox = (await zoom.boundingBox())!
  expect(canvasBox.y + canvasBox.height - (zoomBox.y + zoomBox.height)).toBeLessThanOrEqual(16)
  expect(boxesOverlap((await card.boundingBox())!, zoomBox)).toBe(false)
  await expectZoomOutShrinks(zoom)
})

/** 좁은 폭(390×844) — 세 줄 머리·터치 크기·바닥 저장 줄(WP-2178). */
test('workflowTab_narrow_headerThreeRows_touchTargets', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await mockUnchangedPublished(page, 'name: 작업 정리\nnodes:\n  review:\n    type: agent_task')
  await page.route('**/api/v1/workflows/42/draft', (route) => route.fulfill({ json: { draftUpdatedAt: '2026-11-24T10:00:00Z', problems: [] } }))
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/projects/WP/workflow')

  const tablist = page.getByRole('tablist', { name: '워크플로우 보기' })
  const tabs = tablist.getByRole('tab')
  await expect(tabs).toHaveCount(4)
  // 탭 네 칸 폭 차이 ≤ 2px, 트리거 높이 ≥ 40(목록은 46)
  const tabBoxes: Box[] = []
  for (const tab of await tabs.all()) tabBoxes.push((await tab.boundingBox())!)
  const widths = tabBoxes.map((box) => box.width)
  expect(Math.max(...widths) - Math.min(...widths)).toBeLessThanOrEqual(2)
  for (const box of tabBoxes) expect(box.height).toBeGreaterThanOrEqual(40)
  expect(Math.round((await tablist.boundingBox())!.height)).toBe(46)
  // 탭 목록은 머리 줄 전체 폭 — 선택기 줄(머리 첫 줄)과 폭이 같다
  const tablistBox = (await tablist.boundingBox())!
  const headerWidth = (await page.getByTestId('workflow-header-main').boundingBox())!.width
  expect(Math.abs(tablistBox.width - headerWidth)).toBeLessThanOrEqual(2)

  // 머리 첫 줄(선택기·「+」·「⋯」)은 한 줄, 둘째 줄(검사·사용 상태)은 그 아래, 셋째 줄(탭)은 다시 그 아래(WP-3326)
  const menu = (await page.getByTestId('workflow-header-main').getByRole('button', { name: '워크플로우 메뉴' }).boundingBox())!
  expect(menu.height).toBeGreaterThanOrEqual(40)
  expect(menu.width).toBeGreaterThanOrEqual(40)
  const plus = (await page.getByRole('button', { name: '워크플로우 만들기' }).boundingBox())!
  expect(plus.height).toBeGreaterThanOrEqual(40)
  expect(plus.width).toBeGreaterThanOrEqual(40)
  const pickerFace = (await page.getByRole('combobox', { name: '워크플로우 선택' }).boundingBox())!
  const mainBox = (await page.getByTestId('workflow-header-main').boundingBox())!
  const ys = [pickerFace, plus, menu].map(centerY)
  expect(Math.max(...ys) - Math.min(...ys)).toBeLessThanOrEqual(4)
  const statusRow = page.getByTestId('workflow-header-status')
  await expect(statusRow.getByRole('switch', { name: '워크플로우 사용' })).toBeVisible()
  const statusBox = (await statusRow.boundingBox())!
  expect(statusBox.y).toBeGreaterThanOrEqual(mainBox.y + mainBox.height - 1)
  expect((await page.getByTestId('workflow-header-views').boundingBox())!.y).toBeGreaterThanOrEqual(statusBox.y + statusBox.height - 1)

  // 캔버스 도구·배율 단추 높이 ≥ 40
  for (const testId of ['workflow-graph-tools', 'workflow-graph-zoom']) {
    for (const button of await page.getByTestId(testId).getByRole('button').all()) {
      expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(40)
    }
  }

  // 고친 것이 없으면 바닥 줄이 없고, 노드 이름을 고치면 캔버스 아래·뷰포트 안에 생긴다
  const bottomBar = page.getByTestId('workflow-bottom-bar')
  // (게시본 원문을 받아 변경 0 이 확정될 때까지 — 스크린리더용 알림이 「변경 없음」 이 된 뒤에 본다)
  await expect(page.getByTestId('workflow-change-live')).toHaveText('변경 없음')
  await expect(bottomBar).toHaveCount(0)
  await page.locator('.react-flow__node').filter({ hasText: 'review' }).click()
  const sheet = page.getByRole('dialog', { name: '노드 설정' })
  await expect(sheet).toBeVisible()
  await sheet.getByRole('button', { name: '이름 고치기' }).click()
  await sheet.getByRole('textbox', { name: '노드 이름' }).fill('검토')
  await sheet.getByRole('textbox', { name: '노드 이름' }).press('Enter')
  await sheet.getByRole('button', { name: '서랍 닫기' }).click()
  await expect(sheet).toBeHidden()
  await expect(bottomBar).toBeVisible()
  const barBox = (await bottomBar.boundingBox())!
  const canvasBox = (await page.getByTestId('workflow-graph-canvas').boundingBox())!
  expect(barBox.y).toBeGreaterThanOrEqual(canvasBox.y + canvasBox.height - 1)
  expect(barBox.y + barBox.height).toBeLessThanOrEqual(844 + 1)
  await expect(bottomBar).toBeInViewport()
  // 바닥 줄에는 변경 수 글자가 없고 알림은 머리의 sr-only 하나뿐이다
  await expect(bottomBar.getByText(/게시 안 한 변경/)).toHaveCount(0)
  await expect(page.getByTestId('workflow-change-live')).toHaveText(/^게시 안 한 변경 \d+$/)
  // 게시 단추가 화면 오른쪽 밖으로 밀리지 않는다(WP-2178) — toBeInViewport 는 일부만 보여도 통과하므로 오른쪽 끝을 직접 잰다
  const publishBox = (await bottomBar.getByRole('button', { name: '게시', exact: true }).boundingBox())!
  expect(publishBox.x + publishBox.width).toBeLessThanOrEqual(390)
})

/** 좁은 폭 둘째 줄 — 검사 배지와 안내 글이 겹치지 않고 화면을 가로로 넘치지 않는다(WP-3326). */
async function expectStatusRowFits(page: Page, viewportWidth: number) {
  const status = page.getByTestId('workflow-header-status')
  const badge = status.getByRole('button', { name: /경고/ })
  const hint = status.getByText('게시하면 켤 수 있습니다')
  await expect(badge).toBeVisible()
  await expect(hint).toBeVisible()
  await expect(async () => {
    const badgeBox = await measureBox(badge, '검사 배지')
    const switchBox = await measureBox(status.locator('label'), '사용 스위치')
    expect(boxesOverlap(badgeBox, switchBox), '검사 배지와 사용 스위치가 겹친다').toBe(false)
    expect(switchBox.x + switchBox.width).toBeLessThanOrEqual(viewportWidth)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewportWidth)
  }).toPass({ timeout: 5_000 })
}

test('workflowTab_390_nameVisibleWithWarningAndUnpublished', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await mockWorkflow(page)
  // 게시본 없음 + 경고 있는 초안 — 둘째 줄이 가장 길다
  await page.route('**/api/v1/workflows/42', (route) => route.fulfill({
    json: {
      id: 42, projectId: 7, name: '작업 정리', enabled: false, activeVersion: null,
      draftYaml: 'name: 작업 정리\nnodes:\n  review:\n    type: agent_task', draftUpdatedAt: '2026-11-22T10:00:00Z',
      draftProblems: [{ severity: 'WARNING', code: 'REVIEW', message: '검토 단계를 확인하세요.', line: 3, column: 3, nodeKey: 'review' }],
    } satisfies WorkflowDetail,
  }))
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/projects/WP/workflow')

  await expectStatusRowFits(page, 390)
  const picker = page.getByTestId('workflow-header-main').getByRole('combobox', { name: '워크플로우 선택' })
  expect((await measureBox(picker, '워크플로우 선택')).width).toBeGreaterThanOrEqual(200)

  await page.setViewportSize({ width: 360, height: 800 })
  await expectStatusRowFits(page, 360)
})

/** 게시 전·게시본 있음 공통 준비 — 저장 안 한 편집 + 경고 배지가 붙은 가장 긴 머리를 1440 에서 띄운다(WP-3326). */
async function openLongestHeader(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/projects/WP/workflow')
  await page.getByRole('button', { name: '+ 노드' }).click()
  await page.getByRole('menuitem', { name: 'AI 작업' }).click()
  await expect(page.getByRole('button', { name: '초안 저장' })).toBeVisible()
  await expect(page.getByRole('button', { name: /경고/ })).toBeVisible()
}

/** 선택 상자의 폭과, 같은 상자를 폭 제한 없이 내용에 맞췄을 때의 폭(긴 이름이 잘리지 않는 폭) */
async function pickerWidths(picker: Locator) {
  return picker.evaluate((element) => {
    const copy = element.cloneNode(true) as HTMLSelectElement
    copy.style.cssText = 'position:absolute;width:auto;max-width:none;visibility:hidden'
    element.parentElement!.append(copy)
    const content = copy.getBoundingClientRect().width
    copy.remove()
    return { width: element.getBoundingClientRect().width, content }
  })
}

/**
 * 좁은 배치 기준 바로 위에서 가장 긴 한 줄 머리(게시본 있음)가 접히지 않는다(WP-3326). 선택 상자는 줄바꿈 판정에서 160px 만 차지하고
 * 남는 폭이 있을 때만 내용 폭(최대 320px)까지 커지므로, 이름이 길어도 접히지 않고 짧은 이름은 내용보다 늘지 않는다.
 */
for (const [label, name] of [['short', '작업 정리'], ['long', '고객 문의 처리 워크플로우']]) {
  test('workflowTab_headerThreshold_noWrapJustAboveNarrow_' + label + 'Name', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await mockUnchangedPublished(page, 'name: 작업 정리\nnodes:\n  review:\n    type: agent_task', name)
    await openLongestHeader(page)
    const picker = page.getByRole('combobox', { name: '워크플로우 선택' })
    const expectPickerFitsContent = () => expect(async () => {
      const { width, content } = await pickerWidths(picker)
      // 자리가 넉넉하면 내용 폭(160~320px) 그대로다
      expect(Math.abs(width - Math.min(320, Math.max(160, content)))).toBeLessThanOrEqual(2)
    }).toPass({ timeout: 5_000 })
    await expectPickerFitsContent()

    // 사이드바를 연 1280 화면(탭 폭 1000)은 넓은 배치다
    await page.setViewportSize({ width: 1280, height: 900 })
    await expectHeaderNotWrapped(page, ['되돌리기', '초안 저장'])
    await expect(page.getByTestId('workflow-header-main')).toHaveCount(0)

    // 탭 루트 폭이 기준~기준+10 이 되도록 뷰포트를 맞춘다(사이드바 폭만큼 더한다)
    const body = page.getByTestId('workflow-page-body')
    const sidebarWidth = 1280 - (await measureBox(body, '탭 루트')).width
    await page.setViewportSize({ width: Math.round(sidebarWidth) + HEADER_NARROW_WIDTH + 5, height: 900 })
    await expect(async () => {
      const { width } = await measureBox(body, '탭 루트')
      expect(width).toBeGreaterThanOrEqual(HEADER_NARROW_WIDTH)
      expect(width).toBeLessThanOrEqual(HEADER_NARROW_WIDTH + 10)
    }).toPass({ timeout: 5_000 })
    await expect(page.getByTestId('workflow-header-main')).toHaveCount(0)
    await expectHeaderNotWrapped(page, ['되돌리기', '초안 저장'])
    const { width, content } = await pickerWidths(picker)
    expect(width).toBeGreaterThanOrEqual(160)
    expect(width).toBeLessThanOrEqual(Math.min(320, Math.max(160, content)) + 2)
  })
}

/**
 * 게시 전 초안은 「게시하면 켤 수 있습니다」만큼 더 길어 약 1125px 가 필요하다 — 기준(1000)~1124 에서는 접히는 것을 받아들이고,
 * 사이드바를 연 1440 화면(탭 폭 1160)에서 한 줄인 것만 지킨다(WP-3326).
 */
test('workflowTab_headerUnpublished_noWrapAt1440', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await mockWorkflow(page, 'name: 작업 정리\nnodes:\n  review:\n    type: agent_task')
  await openLongestHeader(page)
  await expect(page.getByTestId('workflow-header-main')).toHaveCount(0)
  await expectHeaderNotWrapped(page, ['되돌리기', '초안 저장'])
})

/** 읽기 전용 좁은 폭 — 첫 줄에는 선택기만, 둘째 줄에는 사용 상태 글자(WP-3326). */
test('workflowTab_390_readOnly_pickerAloneAndStatusRow', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await mockUnchangedPublished(page, 'name: 작업 정리\nnodes:\n  review:\n    type: agent_task')
  await page.route('**/api/v1/projects/WP', (route) => route.fulfill({ json: createProject({ id: 7, key: 'WP', viewerRole: 'MEMBER' }) }))
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/projects/WP/workflow')

  const main = page.getByTestId('workflow-header-main')
  const picker = main.getByRole('combobox', { name: '워크플로우 선택' })
  await expect(picker).toBeVisible()
  await expect(main.getByRole('button')).toHaveCount(0)
  await expect(page.getByTestId('workflow-header-status').getByText('사용 중')).toBeVisible()
  // 선택기가 첫 줄 전체 폭을 쓴다
  await expect(async () => {
    const mainBox = await measureBox(main, '머리 첫 줄')
    expect(Math.abs(mainBox.width - (await measureBox(picker, '워크플로우 선택')).width)).toBeLessThanOrEqual(2)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  }).toPass({ timeout: 5_000 })
})

/** 1154줄 정의 — 화면 밖 줄(1000번째)에만 irreversible 이 든다 */
const BIG_YAML = Array.from({ length: 1154 }, (_, index) => (index === 999 ? '  note: irreversible' : 'step' + index + ': {}')).join('\n')

/**
 * 한글 조합 입력(WP-2548) — 조합 중 글자가 깨지거나 두 번 들어가지 않는다.
 * 조합(imeSetComposition) → 확정(insertText) 은 CDP 로 만든 실제 조합 이벤트다(실제 입력기는 아님).
 * 확정 뒤 서버 검증(문서 → 부모 상태 → yaml prop 되먹임)이 돈 뒤에도 문서가 그대로여야 한다.
 */
test('workflowYamlEditor_koreanIme_doesNotBreakOrDuplicate', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  await mockWorkflow(page)
  await page.goto('/projects/WP/workflow?view=yaml')
  const editor = yamlEditor(page)
  await expect(editor).toBeVisible()
  await editor.click()
  // CodeMirror 는 전체 선택·찾기를 Mod(macOS Cmd, 그 밖 Ctrl)에 묶는다 — ControlOrMeta 로 두 환경에서 같은 키를 누른다(WP-3183).
  await page.keyboard.press('ControlOrMeta+A')
  await page.keyboard.press('Delete')
  await expect.poll(() => readEditorValue(page)).toBe('')

  const validated = page.waitForRequest('**/api/v1/workflows/validate')
  const ime = await startImeComposition(page, '하')
  try {
    await expect(page.locator('.cm-content')).toContainText('하')
    await ime.commit('한글')
  } finally {
    await ime.detach()
  }
  await validated
  expect(await readEditorValue(page)).toBe('한글')
  // 뒤이은 글자도 이어서 한 번만 들어간다
  await page.keyboard.type('x')
  await expect.poll(() => readEditorValue(page)).toBe('한글x')
})

/** Ctrl+F 찾기 창(WP-2548) — 화면 밖 줄도 찾아 그 줄이 보이는 영역으로 스크롤하고, Esc 로 닫으면 편집 영역에 초점이 돌아온다. */
test('workflowYamlEditor_ctrlF_findsOffscreenLine', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  await mockWorkflow(page, BIG_YAML)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/projects/WP/workflow?view=yaml')
  const editor = yamlEditor(page)
  await expect(editor).toBeVisible()
  expect((await readEditorValue(page)).split('\n')).toHaveLength(1154)
  await editor.click()
  await page.keyboard.press('ControlOrMeta+F')
  const search = page.locator('.cm-search')
  await expect(search).toBeVisible()
  const field = search.locator('input[name="search"]')
  await expect(field).toBeFocused()
  // 찾기 창은 질의를 치면 일치를 강조만 하고, Enter(다음 찾기)를 눌러야 그 일치로 선택·스크롤이 옮겨 간다
  await field.pressSequentially('irreversible')
  await page.keyboard.press('Enter')
  // 1000번째 줄은 처음 화면(약 30줄) 밖이다 — 찾으면 보이는 영역으로 스크롤된다
  await expect(page.locator('.cm-searchMatch-selected')).toBeInViewport()
  await expect(page.locator('.cm-searchMatch-selected')).toHaveText('irreversible')
  expect(await page.locator('.cm-scroller').evaluate((node) => node.scrollTop)).toBeGreaterThan(20000)

  await page.keyboard.press('Escape')
  await expect(search).toHaveCount(0)
  await expect(page.getByTestId('workflow-yaml-editor').locator('.cm-content')).toBeFocused()
})

// WP-2548 리뷰 후속 — 터치 화면(거친 포인터)에서 Ctrl+F 찾기·바꾸기 입력칸이 16px 이상이어야 iOS 가 초점 때 화면을 확대하지 않는다.
// 터치 흉내(hasTouch·isMobile) 없이 재면 pointer: fine 이라 의미가 없으므로 터치 컨텍스트에서 잰다.
test.describe('YAML 편집기 찾기 창 터치 글자 크기(거친 포인터)', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })

  test('workflowYamlEditor_searchPanel_coarsePointer_fieldsAtLeast16px', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    await mockWorkflow(page, 'name: 작업 정리\nnodes:\n  review: {}')
    await page.goto('/projects/WP/workflow?view=yaml')
    expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true)
    const editor = yamlEditor(page)
    await expect(editor).toBeVisible()
    await editor.click()
    await page.keyboard.press('ControlOrMeta+F')
    const fields = page.locator('.cm-search .cm-textfield')
    await expect(fields.first()).toBeVisible()
    const sizes = await fields.evaluateAll((nodes) => nodes.map((node) => parseFloat(getComputedStyle(node).fontSize)))
    expect(sizes.length).toBeGreaterThan(0)
    for (const size of sizes) expect(size).toBeGreaterThanOrEqual(16)
  })
})

// WP-2611 — 노드에 키보드 초점을 둔 채 Enter 로 연 노드 서랍을 Esc 로 닫아도 초점이 노드로 돌아온다(「서랍 닫기」 단추와 같은 자리).
// jsdom 은 실제 초점 이동(React Flow 의 Esc 처리·effect 순서)을 못 재므로 브라우저로 본다.
async function openNodeDrawerByKeyboard(page: Page, width = 1440, height = 900) {
  await mockWorkflow(page)
  await page.setViewportSize({ width, height })
  await page.goto('/projects/WP/workflow')
  const node = page.locator('.react-flow__node').filter({ hasText: 'review' })
  await expect(node).toBeVisible()
  await page.getByRole('tab', { name: '그래프' }).focus()
  for (let i = 0; i < 30 && !(await node.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press('Tab')
  await expect(node).toBeFocused()
  await page.keyboard.press('Enter')
  // 넓은 폭은 aside(complementary), 좁은 폭은 아래 시트(dialog)다
  const drawer = width >= 1024 ? page.getByRole('complementary', { name: '노드 설정' }) : page.getByRole('dialog', { name: '노드 설정' })
  await expect(drawer).toBeVisible()
  return { node, drawer }
}

test('workflowGraph_nodeDrawer_escClose_returnsFocusToNode', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  const { node, drawer } = await openNodeDrawerByKeyboard(page)
  // Enter 로 열어도 초점은 노드에 남는다 — 그 상태에서 Esc
  await expect(node).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(drawer).toBeHidden()
  await expect(node).toBeFocused()
})

test('workflowGraph_nodeDrawer_closeButton_returnsFocusToNode', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  const { node, drawer } = await openNodeDrawerByKeyboard(page)
  await drawer.getByRole('button', { name: '서랍 닫기' }).click()
  await expect(drawer).toBeHidden()
  await expect(node).toBeFocused()
})

test('workflowGraph_nodeDrawer_escInField_keepsDrawerThenSecondEscReturnsToNode', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  const { node, drawer } = await openNodeDrawerByKeyboard(page)
  await drawer.getByRole('button', { name: '이름 고치기' }).click()
  const nameInput = drawer.getByRole('textbox', { name: '노드 이름' })
  await expect(nameInput).toBeFocused()
  await page.keyboard.press('Escape')
  // 입력 칸의 Esc 는 칸 초점만 풀고(서랍 영역으로) 서랍은 남는다
  await expect(nameInput).toBeHidden()
  await expect(drawer).toBeVisible()
  await expect(drawer).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(drawer).toBeHidden()
  await expect(node).toBeFocused()
})

test('workflowGraph_nodeDrawer_narrowSheet_escReturnsFocusToNode', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  const { node, drawer } = await openNodeDrawerByKeyboard(page, 390, 844)
  await page.keyboard.press('Escape')
  await expect(drawer).toBeHidden()
  await expect(node).toBeFocused()
})

// WP-2611 — 캔버스 안이지만 노드가 아닌 곳(「+ 노드」 단추)에서 누른 Esc 는 기존 onKeyDown 경로가 서랍을 닫고, 초점은 body 가 아니라 노드로 간다.
test('workflowGraph_nodeDrawer_escFromCanvasTool_closesAndFocusesNode', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  const { node, drawer } = await openNodeDrawerByKeyboard(page)
  const tool = page.getByRole('button', { name: '+ 노드' })
  await tool.focus()
  await expect(tool).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(drawer).toBeHidden()
  await expect(node).toBeFocused()
})

// WP-2611 — 앱 전역 Esc(AI 패널 닫기, window 버블 리스너)와의 연동: 서랍이 열린 노드에서는 서랍만 닫히고, 서랍이 없을 때의 Esc 는 AI 패널을 닫는다.
test('workflowGraph_nodeDrawer_esc_closesDrawerOnlyThenAiPanel', { tag: '@input' }, async ({ authenticatedPage: page }) => {
  const { node, drawer } = await openNodeDrawerByKeyboard(page, 1600, 900)
  await page.getByTestId('chat-launcher').click()
  const ai = page.getByTestId('ai-side-panel')
  await expect(ai).toBeVisible()
  // 서랍이 열린 채 노드에 초점을 두고 Esc — 서랍만 닫힌다
  await node.focus()
  await expect(node).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(drawer).toBeHidden()
  await expect(ai).toBeVisible()
  await expect(node).toBeFocused()
  // 서랍이 없으면 같은 Esc 가 전역 리스너까지 전파돼 AI 패널이 닫힌다
  await page.keyboard.press('Escape')
  await expect(ai).toBeHidden()
})


/**
 * 머리 줄의 선택기·「+」·보기 탭 묶음이 같은 상자 모양(테두리 1px·같은 모서리·같은 높이·같은 세로 중심)이다(WP-2978).
 * 보기 탭 묶음만 테두리가 없어 따로 놀아 보이던 것을 막는다. 좁은 폭은 탭 목록 46px 을 유지한다.
 */
test('workflowTab_headerRow_pickerPlusTabsShareBoxShape', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await mockUnchangedPublished(page, 'name: 작업 정리\nnodes:\n  review:\n    type: agent_task')
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/projects/WP/workflow')

  const tablist = page.getByRole('tablist', { name: '워크플로우 보기' })
  const picker = page.getByRole('combobox', { name: '워크플로우 선택' })
  await expect(tablist).toBeVisible()
  const radiusOf = (loc: Locator) => loc.evaluate((el) => getComputedStyle(el).borderTopLeftRadius)
  await expect(tablist).toHaveCSS('border-top-width', '1px')
  expect(await radiusOf(tablist)).toBe(await radiusOf(picker))

  const tabsBox = (await tablist.boundingBox())!
  const pickerBox = (await picker.boundingBox())!
  expect(Math.abs(tabsBox.height - pickerBox.height)).toBeLessThanOrEqual(1)
  expect(Math.abs(centerY(tabsBox) - centerY(pickerBox))).toBeLessThanOrEqual(1)
  // 테두리를 더해도 선택 칩이 목록 밖으로 넘치지 않는다
  const expectActiveInside = async () => {
    const box = (await tablist.boundingBox())!
    const active = (await tablist.getByRole('tab', { selected: true }).boundingBox())!
    expect(active.x).toBeGreaterThanOrEqual(box.x)
    expect(active.y).toBeGreaterThanOrEqual(box.y)
    expect(active.x + active.width).toBeLessThanOrEqual(box.x + box.width)
    expect(active.y + active.height).toBeLessThanOrEqual(box.y + box.height)
  }
  await expectActiveInside()
  // 테두리를 더해도 선택 칩 높이(약 25px)가 줄지 않는다 — 목록 패딩을 2px 로 줄여 맞춘다
  expect((await tablist.getByRole('tab', { selected: true }).boundingBox())!.height).toBeGreaterThanOrEqual(24.5)

  // WP-2978: select 는 브라우저 기본 모양이 아닌 앱 화살표로 그린다 — 높이가 맞고 화살표가 클릭을 가로채지 않는다
  const plus = page.getByRole('button', { name: '워크플로우 만들기' })
  await expect(picker).toHaveCSS('appearance', 'none')
  expect(Math.abs(pickerBox.height - 32)).toBeLessThanOrEqual(1)
  expect(Math.abs(centerY(pickerBox) - centerY((await plus.boundingBox())!))).toBeLessThanOrEqual(1)
  await page.mouse.click(pickerBox.x + pickerBox.width - 12, centerY(pickerBox))
  await expect(picker).toBeFocused()
  await page.keyboard.press('Escape')

  // 좁은 폭 — 높이 46px 유지, 테두리 1px
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(tablist).toBeVisible()
  // 좁은 폭 전환은 폭 측정 뒤 머리 줄을 다른 트리로 다시 그리므로 높이·테두리는 조건 대기로 본다
  await expect.poll(async () => Math.abs(((await tablist.boundingBox())?.height ?? 0) - 46)).toBeLessThanOrEqual(1)
  await expect(tablist).toHaveCSS('border-top-width', '1px')
  await expectActiveInside()
  const narrowPicker = (await picker.boundingBox())!
  expect(Math.abs(narrowPicker.height - 40)).toBeLessThanOrEqual(1)
  const narrowPlus = (await plus.boundingBox())!
  expect(narrowPicker.width).toBeGreaterThan(narrowPlus.width * 3)
  // 선택기와 「+」가 겹치지 않는다
  expect(narrowPicker.x + narrowPicker.width).toBeLessThanOrEqual(narrowPlus.x)
})

/**
 * 서랍을 연 뒤 800ms 의 드러내기 마감(lateReveal)을 시계로 넘긴다(WP-3703) — 마감 안의 크기 변화는 원래도 고른 노드를 드러내 버그가 가려진다.
 * 화면을 열기 전에 page.clock.install() 을 해 둬야 한다. 시계는 그 뒤에도 실제 시간대로 흘러 시야 이동(d3 전환)은 멈추지 않는다.
 */
async function passLateReveal(page: Page) {
  await page.clock.fastForward(1000)
}

// WP-3147 — 노드 서랍(aside)이 열린 채 창 폭이 줄어도 고른 노드는 캔버스 안에 있다(서랍 폭만큼 줄어든 캔버스에 시야를 다시 맞춘다).
// 목 그래프가 넓으면 80% 하한 때문에 다 들어오지 않을 수 있어 단언은 고른 노드에만 한다.
test('workflowGraph_drawerOpen_narrowWindow_keepsSelectedNodeInCanvas', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  const wide = 'name: 작업 정리\nnodes:\n  first:\n    type: agent_task\n    outcomes:\n      ok: { to: second }\n  second:\n    type: agent_task\n    outcomes:\n      ok: { to: third }\n  third:\n    type: agent_task\n    outcomes:\n      ok: { to: last }\n  last:\n    type: agent_task\nlayout:\n  first: { x: 0, y: 0 }\n  second: { x: 300, y: 0 }\n  third: { x: 600, y: 0 }\n  last: { x: 900, y: 0 }'
  await mockWorkflow(page, wide)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.clock.install()
  await page.goto('/projects/WP/workflow')
  const canvas = page.getByTestId('workflow-graph-canvas')
  const last = page.locator('.react-flow__node[data-id="last"]')
  await last.waitFor()
  await last.click({ position: { x: 8, y: 8 } })
  const panel = page.getByRole('complementary', { name: '노드 설정' })
  await expect(panel).toBeVisible()
  await passLateReveal(page)

  await page.setViewportSize({ width: 1280, height: 900 })
  await expect.poll(async () => {
    const c = await canvas.boundingBox()
    const n = await last.boundingBox()
    const p = await panel.boundingBox()
    if (!c || !n || !p) return false
    return n.x >= c.x && n.x + n.width <= c.x + c.width && n.x + n.width <= p.x
  }, { timeout: 5000, message: '고른 노드가 줄어든 캔버스 안(서랍 왼쪽)에 있어야 한다' }).toBe(true)
})

/**
 * 서랍이 캔버스 줄(캔버스의 부모) 바닥에 붙은 시트인지 잰다(WP-3703) — 가로를 꽉 채우고, 아래 끝이 같고, 위로는 캔버스 띠가 남는다.
 * 폭 전환 직후의 배치가 가라앉도록 조건 대기로 본다.
 */
async function expectBottomSheet(page: Page, drawer: Locator) {
  const row = page.getByTestId('workflow-graph-canvas').locator('..')
  await expect.poll(async () => {
    const d = await drawer.boundingBox()
    const r = await row.boundingBox()
    if (!d || !r) return null
    return {
      left: Math.abs(d.x - r.x) <= 2,
      width: Math.abs(d.width - r.width) <= 2,
      bottom: Math.abs(d.y + d.height - (r.y + r.height)) <= 2,
      belowTop: d.y > r.y,
    }
  }).toEqual({ left: true, width: true, bottom: true, belowTop: true })
  // 시트는 손가락으로도 누르므로 「서랍 닫기」가 40px 터치 대상이다
  await expectTouchSize(drawer.getByRole('button', { name: '서랍 닫기' }))
}

/** 단추가 40×40px 터치 대상인지 잰다(WP-3703) */
async function expectTouchSize(button: Locator) {
  await expect.poll(async () => {
    const box = await button.boundingBox()
    return box && { width: box.width, height: box.height }
  }).toEqual({ width: 40, height: 40 })
}

// WP-3703 — 넓을 때 연 노드 서랍은 편집기가 좁아지면(768px 미만) 같은 요소 그대로 바닥 시트가 되어 모든 내용에 닿고, 넓어지면 옆 서랍으로 돌아온다.
test('workflowGraph_drawerOpen_narrowEditor_becomesBottomSheet', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await mockWorkflow(page)
  await page.setViewportSize({ width: 1440, height: 800 })
  await page.goto('/projects/WP/workflow')
  await page.locator('.react-flow__node[data-id="review"]').click({ position: { x: 8, y: 8 } })
  const drawer = page.getByRole('complementary', { name: '노드 설정' })
  await expect(drawer).toBeVisible()
  await expect.poll(async () => (await drawer.boundingBox())?.width).toBe(380)

  // 높이 600 — 서랍 내용이 시트 높이 상한을 넘어 안에서 스크롤해야 하는 창
  await page.setViewportSize({ width: 1024, height: 600 })
  await expectBottomSheet(page, drawer)
  await expect(page.getByRole('dialog', { name: '노드 설정' })).toHaveCount(0)
  // 머리의 다른 단추와 탭도 모달 시트와 같은 터치 크기다
  const pencil = drawer.getByRole('button', { name: '이름 고치기' })
  const menu = drawer.getByRole('button', { name: '노드 메뉴' })
  const tabList = drawer.getByRole('tablist')
  await expectTouchSize(pencil)
  await expectTouchSize(menu)
  await expect.poll(async () => (await measureBox(tabList)).height).toBe(48)

  // 서랍 안을 끝까지 내리면 마지막 내용이 화면 안에 들어온다 — 넘치지 않으면 아래 스크롤 단언이 헛돌므로 먼저 넘침을 확인한다
  await expect.poll(() => drawer.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true)
  await drawer.hover()
  await page.mouse.wheel(0, 2000)
  await expect.poll(() => drawer.evaluate((el) => Math.abs(el.scrollTop + el.clientHeight - el.scrollHeight) <= 2)).toBe(true)
  const sheetBox = await measureBox(drawer)
  expect(sheetBox.y + sheetBox.height).toBeLessThanOrEqual(600)
  await expect(drawer.locator(':scope > :last-child')).toBeInViewport()
  await page.mouse.wheel(0, -2000)
  await expect(drawer.getByRole('button', { name: '서랍 닫기' })).toBeInViewport()

  await page.setViewportSize({ width: 1440, height: 800 })
  await expect.poll(async () => {
    const d = await drawer.boundingBox()
    const c = await page.getByTestId('workflow-graph-canvas').boundingBox()
    if (!d || !c) return null
    return { width: d.width, beside: d.x >= c.x + c.width - 1 }
  }).toEqual({ width: 380, beside: true })
  // 옆 서랍으로 돌아오면 「서랍 닫기」는 원래 크기다
  expect((await measureBox(drawer.getByRole('button', { name: '서랍 닫기' }))).width).toBeLessThan(40)
  expect((await measureBox(pencil)).width).toBeLessThan(40)
  expect((await measureBox(menu)).width).toBeLessThan(40)
  expect((await measureBox(tabList)).height).toBeLessThan(48)
})

/** 노드가 바닥 시트 위에 남은 캔버스 띠 안에 다 보이는지 잰다(WP-3703) — 시야 이동이 끝나도록 조건 대기로 본다 */
async function expectNodeAboveSheet(page: Page, node: Locator, drawer: Locator) {
  const canvas = page.getByTestId('workflow-graph-canvas')
  await expect.poll(async () => {
    const n = await node.boundingBox()
    const d = await drawer.boundingBox()
    const c = await canvas.boundingBox()
    if (!n || !d || !c) return null
    return { aboveSheet: n.y + n.height <= d.y, belowCanvasTop: n.y >= c.y }
  }).toEqual({ aboveSheet: true, belowCanvasTop: true })
}

/** 캔버스 상자를 벗어난 노드의 키 — 비어 있으면 모두 보인다(여백 1px 허용) */
async function nodesOutsideCanvas(page: Page) {
  return page.getByTestId('workflow-graph-canvas').evaluate((canvas) => {
    const c = canvas.getBoundingClientRect()
    return Array.from(canvas.querySelectorAll('.react-flow__node'))
      .filter((el) => {
        const r = el.getBoundingClientRect()
        return r.left < c.left - 1 || r.right > c.right + 1 || r.top < c.top - 1 || r.bottom > c.bottom + 1
      })
      .map((el) => el.getAttribute('data-id'))
  })
}

/** 세로로 늘어선 네 노드 — 시트가 아래쪽 노드를 덮는 그래프(WP-3703) */
const VERTICAL_CHAIN = 'name: 작업 정리\nnodes:\n  first:\n    type: agent_task\n    outcomes:\n      ok: { to: second }\n  second:\n    type: agent_task\n    outcomes:\n      ok: { to: third }\n  third:\n    type: agent_task\n    outcomes:\n      ok: { to: last }\n  last:\n    type: agent_task\nlayout:\n  first: { x: 0, y: 0 }\n  second: { x: 0, y: 150 }\n  third: { x: 0, y: 300 }\n  last: { x: 0, y: 450 }'

// WP-3703 — 낮은 창에서는 캔버스 줄이 캔버스 최소 높이(24rem=384px)보다 낮아져 캔버스가 줄 아래로 넘친다.
// 바닥 시트는 줄 바닥에 붙으므로 덮은 높이는 시트 높이보다 넘친 만큼 크다 — 그래도 고른 노드는 시트 위에 보여야 한다.
test('workflowGraph_narrowEditor_dockedSheet_shortWindow_keepsNodeAboveSheet', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  const chain = 'name: 작업 정리\nnodes:\n  first:\n    type: agent_task\n    outcomes:\n      ok: { to: second }\n  second:\n    type: agent_task\n    outcomes:\n      ok: { to: third }\n  third:\n    type: agent_task\n    outcomes:\n      ok: { to: done }\n  done:\n    type: end\nlayout:\n  first: { x: 0, y: 0 }\n  second: { x: 0, y: 150 }\n  third: { x: 0, y: 300 }\n  done: { x: 0, y: 450 }'
  await mockWorkflow(page, chain)
  await page.setViewportSize({ width: 1440, height: 1200 })
  await page.clock.install()
  await page.goto('/projects/WP/workflow')
  // 종료 노드 서랍은 이름만 있어 시트가 낮다 — 시트 위에 노드가 다 들어갈 띠가 남는다
  const done = page.locator('.react-flow__node[data-id="done"]')
  await done.click({ position: { x: 8, y: 8 } })
  const drawer = page.getByRole('complementary', { name: '노드 설정' })
  await expect(drawer).toBeVisible()
  await passLateReveal(page)

  await page.setViewportSize({ width: 1024, height: 650 })
  const row = page.getByTestId('workflow-graph-canvas').locator('..')
  await expect.poll(async () => (await row.boundingBox())?.height).toBeLessThan(384)
  await expectNodeAboveSheet(page, done, drawer)
})

// WP-3703 — 바닥 시트가 된 서랍은 캔버스 아래쪽을 덮는다. 고른 노드는 시트 위 띠로 올라오고, 다시 넓어지거나 닫으면 전체가 다시 보인다.
test('workflowGraph_narrowEditor_dockedSheet_keepsNodeAboveSheet', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await mockWorkflow(page, VERTICAL_CHAIN)
  await page.setViewportSize({ width: 1440, height: 1200 })
  await page.clock.install()
  await page.goto('/projects/WP/workflow')
  const last = page.locator('.react-flow__node[data-id="last"]')
  const second = page.locator('.react-flow__node[data-id="second"]')
  await last.click({ position: { x: 8, y: 8 } })
  const drawer = page.getByRole('complementary', { name: '노드 설정' })
  await expect(drawer).toBeVisible()
  await passLateReveal(page)

  // 시트가 덮는 아래쪽 도구(배율·「맞춤」)와 범례는 옆 서랍일 때 있고, 바닥 시트가 떠 있는 동안에는 없다 — Tab 초점이 가려진 단추로 가지 않는다
  const fit = page.getByRole('button', { name: '맞춤', exact: true })
  const legend = page.getByTestId('workflow-graph-legend-toggle').or(page.getByTestId('workflow-graph-legend')).filter({ visible: true })
  await expect(fit).toBeVisible()
  await expect(legend).toHaveCount(1)
  await fit.focus()
  await page.setViewportSize({ width: 1024, height: 1200 })
  await expectNodeAboveSheet(page, last, drawer)
  await expect(fit).toHaveCount(0)
  await expect(legend).toHaveCount(0)
  // 숨은 단추에 있던 초점은 서랍으로 옮겨진다
  await expect(drawer).toBeFocused()

  // 시트가 뜬 채 다른 노드를 연다 — 띠 밖의 노드라 마우스로는 누를 수 없어 키보드로 고른다
  await second.focus()
  await page.keyboard.press('Enter')
  await expectNodeAboveSheet(page, second, drawer)

  // 다시 넓어지면 옆 서랍이 되고, 만지지 않은 시야는 전체 맞춤으로 돌아온다(시트를 뺀 띠 기준으로 밀어 올리지 않는다).
  // 1150 은 탭 머리 줄이 좁은 배치 그대로라 캔버스 크기가 한 번만 바뀌는 폭이다 — 뒤이은 크기 변화가 시야를 대신 바로잡아 주지 않는다
  await page.setViewportSize({ width: 1150, height: 1200 })
  await expect.poll(async () => (await drawer.boundingBox())?.width).toBe(380)
  await expect.poll(() => nodesOutsideCanvas(page)).toEqual([])
  await expect(drawer).toBeVisible()
  await expect(fit).toBeVisible()
  await expect(legend).toHaveCount(1)

  await page.setViewportSize({ width: 1024, height: 1200 })
  await expectNodeAboveSheet(page, second, drawer)
  await drawer.getByRole('button', { name: '서랍 닫기' }).click()
  await expect(drawer).toBeHidden()
  await expect.poll(() => nodesOutsideCanvas(page)).toEqual([])
  await expect(fit).toBeVisible()
  await expect(legend).toHaveCount(1)
})

// WP-3703 — 바닥 시트가 뜬 뒤 출력 줄을 펼쳐 시트가 높아져도 고른 노드는 시트 위에 남는다. 사용자가 시야를 옮겼으면 그대로 둔다.
test('workflowGraph_dockedSheet_growsAfterOpen_keepsNodeAboveSheet', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await mockWorkflow(page, VERTICAL_CHAIN.replace('\nlayout:', '\n    outputs: { prUrl: { type: url, required: true } }\nlayout:'))
  await page.setViewportSize({ width: 1440, height: 1200 })
  await page.clock.install()
  await page.goto('/projects/WP/workflow')
  const canvas = page.getByTestId('workflow-graph-canvas')
  const last = page.locator('.react-flow__node[data-id="last"]')
  await last.click({ position: { x: 8, y: 8 } })
  const drawer = page.getByRole('complementary', { name: '노드 설정' })
  const outputRow = drawer.locator('button[aria-expanded]:not([aria-haspopup])')
  await expect(outputRow).toHaveAttribute('aria-expanded', 'false')
  await page.setViewportSize({ width: 1024, height: 1200 })
  await expectNodeAboveSheet(page, last, drawer)
  await passLateReveal(page)
  const lowHeight = (await measureBox(drawer)).height

  await outputRow.click()
  await expect.poll(async () => (await measureBox(drawer)).height).toBeGreaterThan(lowHeight + 30)
  await expectNodeAboveSheet(page, last, drawer)

  // 시야를 직접 끌어 옮긴 뒤에는 시트가 다시 높아져도 시야를 되돌리지 않는다
  await outputRow.click()
  await expect.poll(async () => (await measureBox(drawer)).height).toBe(lowHeight)
  const c = await measureBox(canvas)
  const from = { x: c.x + c.width * 0.85, y: c.y + 120 }
  const viewport = page.locator('.react-flow__viewport')
  const revealed = await viewport.getAttribute('style')
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(from.x, from.y + 60, { steps: 5 })
  await page.mouse.up()
  // 끌기가 정말 시야를 옮겼는지 먼저 본다 — 안 옮겼으면 아래 단언이 헛돈다
  await expect(viewport).not.toHaveAttribute('style', revealed ?? '')
  const moved = await viewport.getAttribute('style')
  await outputRow.click()
  await expect.poll(async () => (await measureBox(drawer)).height).toBeGreaterThan(lowHeight + 30)
  // 드러내기 이동(250ms)이 걸렸다면 끝났을 만큼 시계를 넘긴다
  await page.clock.fastForward(500)
  await expect(viewport).toHaveAttribute('style', moved ?? '')
})

// WP-3703 — 옆 서랍 아래쪽 칸을 쓰던 중 바닥 시트로 바뀌면 그 칸이 시트의 보이는 범위 안으로 스크롤된다
test('workflowGraph_dockedSheet_keepsFocusedFieldVisible', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await mockWorkflow(page)
  await page.setViewportSize({ width: 1440, height: 800 })
  await page.goto('/projects/WP/workflow')
  await page.locator('.react-flow__node[data-id="review"]').click({ position: { x: 8, y: 8 } })
  const drawer = page.getByRole('complementary', { name: '노드 설정' })
  // 「설정」 탭 맨 아래 단추 — 넓을 때는 스크롤 없이 보인다
  const bottomField = drawer.getByRole('tabpanel').getByRole('button').last()
  await bottomField.focus()
  await expect(bottomField).toBeInViewport({ ratio: 1 })

  await page.setViewportSize({ width: 1024, height: 500 })
  await expectBottomSheet(page, drawer)
  await expect.poll(() => drawer.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true)
  await expect(bottomField).toBeFocused()
  await expect(bottomField).toBeInViewport({ ratio: 1 })

  // 초점을 둔 채 위로 올려 읽는 중 폭만 바뀌면 스크롤을 되돌리지 않는다
  await drawer.hover()
  await page.mouse.wheel(0, -2000)
  await expect.poll(() => drawer.evaluate((el) => el.scrollTop)).toBe(0)
  const sheet = await measureBox(drawer)
  // 1060 은 앱 배치와 시트 높이가 1024 와 같은 폭이다(1024 아래로는 앱 사이드바 배치가 바뀌어 높이도 달라진다)
  await page.setViewportSize({ width: 1060, height: 500 })
  await expect.poll(async () => (await measureBox(drawer)).width).toBeGreaterThan(sheet.width)
  expect((await measureBox(drawer)).height).toBe(sheet.height)
  expect(await drawer.evaluate((el) => el.scrollTop)).toBe(0)
})

// WP-3703 — AI 옆 패널의 기본 폭은 서랍 폭(380px)과 같아, 패널을 여닫으면 캔버스 크기는 그대로인 채 서랍만 바닥 시트 ↔ 옆 서랍으로 바뀐다.
// 캔버스 크기 관찰자가 돌지 않아도 시트 위로 올렸다가, 덮은 것이 사라지면 전체 맞춤으로 돌아와야 한다.
test('workflowGraph_aiPanelToggle_sameCanvasSize_revealsAndRefits', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await mockWorkflow(page, VERTICAL_CHAIN)
  // 편집기 폭이 768 이상 1000 미만인 창 — 패널 앞뒤로 탭 머리 줄 배치가 같아 캔버스 높이도 그대로다
  await page.setViewportSize({ width: 1150, height: 1200 })
  await page.clock.install()
  await page.goto('/projects/WP/workflow')
  const canvas = page.getByTestId('workflow-graph-canvas')
  const last = page.locator('.react-flow__node[data-id="last"]')
  await last.click({ position: { x: 8, y: 8 } })
  const drawer = page.getByRole('complementary', { name: '노드 설정' })
  await expect(drawer).toBeVisible()
  await expect.poll(async () => (await drawer.boundingBox())?.width).toBe(380)
  await passLateReveal(page)
  const canvasSize = async () => {
    const box = await measureBox(canvas)
    return { width: box.width, height: box.height }
  }
  const before = await canvasSize()
  const ai = page.getByTestId('ai-side-panel')
  const openAi = async () => {
    await page.getByTestId('chat-launcher').click()
    await expect(ai).toBeVisible()
    await expectBottomSheet(page, drawer)
    await expect.poll(canvasSize).toEqual(before)
  }
  const closeAi = async (open: Locator) => {
    await ai.getByRole('button', { name: '닫기', exact: true }).click()
    await expect(ai).toBeHidden()
    await expect.poll(async () => (await open.boundingBox())?.width).toBe(380)
    await expect.poll(canvasSize).toEqual(before)
  }

  await openAi()
  await expectNodeAboveSheet(page, last, drawer)
  await closeAi(drawer)
  await expect.poll(() => nodesOutsideCanvas(page)).toEqual([])

  // 시트 위로 올린 시야에서 개요로 바꾼 뒤(고른 노드 없음) 패널을 닫아도 전체가 다시 보인다
  await openAi()
  await expectNodeAboveSheet(page, last, drawer)
  const canvasBox = await measureBox(canvas)
  const sheetBox = await measureBox(drawer)
  await page.mouse.click(canvasBox.x + canvasBox.width * 0.9, canvasBox.y + (sheetBox.y - canvasBox.y) * 0.8)
  const overview = page.getByRole('complementary', { name: '워크플로우 개요' })
  await expect(overview).toBeVisible()
  await closeAi(overview)
  await expect.poll(() => nodesOutsideCanvas(page)).toEqual([])
})

// WP-3703 — 개요 서랍도 같은 바닥 시트가 된다
test('workflowGraph_overviewOpen_narrowEditor_becomesBottomSheet', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await mockWorkflow(page)
  await page.setViewportSize({ width: 1440, height: 800 })
  await page.goto('/projects/WP/workflow')
  await expect(page.locator('.react-flow__node[data-id="review"]')).toBeVisible()
  // 노드·도구·미니맵과 겹치지 않는 빈 곳(오른쪽 위쪽)을 눌러 개요를 연다
  const box = await measureBox(page.getByTestId('workflow-graph-canvas'))
  await page.mouse.click(box.x + box.width * 0.85, box.y + box.height * 0.35)
  const drawer = page.getByRole('complementary', { name: '워크플로우 개요' })
  await expect(drawer).toBeVisible()
  await expect.poll(async () => (await drawer.boundingBox())?.width).toBe(380)

  await page.setViewportSize({ width: 1024, height: 768 })
  await expectBottomSheet(page, drawer)
  await expect(page.getByRole('dialog', { name: '워크플로우 개요' })).toHaveCount(0)
  await expectTouchSize(drawer.getByRole('button', { name: '이름 바꾸기' }))
  await expectTouchSize(drawer.getByRole('button', { name: '워크플로우 메뉴' }))
})
