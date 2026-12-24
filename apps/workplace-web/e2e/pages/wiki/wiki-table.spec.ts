// 노트 에디터 표 렌더·마크다운 라운드트립 E2E (#742) — Table 확장 미도입으로 마크다운 표가
// 문단으로 합쳐져 깨지던 회귀를 막는다. AI 생성물(/ai 초안·이어쓰기)이 표를 자주 만들어 체감 결함이 컸다.
import type { Page } from '@playwright/test'
import { expect, test } from '../../fixtures/auth.fixture'
import { caretAtEnd } from '../../fixtures/collab'
import { computedBgs } from '../../fixtures/selection'
import { centerOf } from '../../fixtures/touch'
import { nextFrame } from '../../fixtures/wait'
import { mockWikiPageEditor, wikiEditorOpener, savedMarkdown } from '../../fixtures/wiki-mock'

const SPACE_ID = 1
const PAGE_ID = 300

const open = wikiEditorOpener(SPACE_ID, PAGE_ID)

const TABLE_MD = [
  '# 분기 지표',
  '',
  '| 항목 | 3분기 | 4분기 |',
  '| --- | --- | --- |',
  '| 활성 사용자 | 1,200 | 1,850 |',
  '| 응답 지연(p95) | 420ms | 310ms |',
  '',
  '표 아래 문단.',
].join('\n')

const setup = (page: Page, body: string) =>
  mockWikiPageEditor(page, { spaceId: SPACE_ID, pageId: PAGE_ID, title: '분기 지표', body })

test('표 렌더 + 마크다운 라운드트립', { tag: '@platform' }, async ({ authenticatedPage: page }) => {
  await setup(page, TABLE_MD)
  await open(page)

  // 1) 실제 table 로 렌더되는가
  const t = page.locator('.ProseMirror table')
  await expect(t).toBeVisible()
  await expect(t.locator('th')).toHaveCount(3)
  await expect(t.locator('tr')).toHaveCount(3) // 헤더 1 + 본문 2
  await expect(t.locator('td')).toHaveCount(6)
  await expect(t.locator('td').first()).toHaveText('활성 사용자')

  // 셀 경계선이 실제로 보이는지 — preflight 리셋 복원 확인(border-collapse + th 보더).
  const style = await t.evaluate((el) => {
    const th = el.querySelector('th')!
    return {
      collapse: getComputedStyle(el).borderCollapse,
      thBorder: getComputedStyle(th).borderTopWidth,
    }
  })
  expect(style.collapse).toBe('collapse')
  expect(parseFloat(style.thBorder)).toBeGreaterThan(0)

  // 2) 편집 → 동기화 저장본(마크다운)이 표를 보존하는가(라운드트립)
  await page.locator('.ProseMirror p').filter({ hasText: '표 아래 문단' }).click()
  await page.keyboard.type(' 수정')
  await expect.poll(() => savedMarkdown(page, PAGE_ID)).toContain('표 아래 문단. 수정')
  const md = await savedMarkdown(page, PAGE_ID)
  expect(md).toContain('| 항목 |')
  expect(md).toContain('활성 사용자')
  expect(md).toMatch(/\|\s*---/)
})

test('슬래시 메뉴에서 표 삽입 + 삽입 경로 마크다운 라운드트립 (#748)', { tag: '@platform' }, async ({
  authenticatedPage: page,
}) => {
  // 빈 본문에서 시작 — 삽입 결과만 검증하도록 기존 표와 섞이지 않게 한다.
  await setup(page, '')
  await open(page)

  await page.locator('.ProseMirror').click()
  await page.keyboard.type('/')
  await expect(page.getByTestId('wiki-slash-popover')).toBeVisible()

  // 표 항목이 AI 액션들과 한 메뉴에 공존하되, AI 마킹은 그룹 헤더에서 한 번만 한다
  // (07-iconography §7.2 — 메뉴가 AI 전용이 아니게 되면서 listbox aria-label 이 하던
  // 컨테이너 마킹을 group 으로 옮겼다). 표 행에는 AI 마커가 붙지 않아야 한다.
  const popover = page.getByTestId('wiki-slash-popover')
  await expect(popover.getByRole('group', { name: 'AI' })).toBeVisible()
  await expect(popover.getByRole('group', { name: 'AI' })).toContainText('AI 이어쓰기')
  await expect(popover.getByTestId('wiki-slash-option-table')).toHaveCount(1)
  await expect(popover.getByRole('group', { name: 'AI' }).getByTestId('wiki-slash-option-table')).toHaveCount(0)
  await expect(page.getByTestId('wiki-slash-option-draft')).toBeVisible()
  await page.getByTestId('wiki-slash-option-table').click()

  // 목록이 같은 팝업 안에서 그리드로 바뀐다 — 새 팝오버 레이어가 생기지 않아야 한다.
  await expect(page.getByTestId('wiki-slash-popover')).toHaveCount(1)
  const grid = page.getByTestId('wiki-table-size-grid')
  await expect(grid).toBeVisible()
  await expect(page.getByTestId('wiki-table-size-label')).toHaveText('3 × 3')

  // 4열 × 2행 선택(라벨은 행 × 열 표기).
  await page.getByTestId('wiki-table-size-cell-2-4').hover()
  await expect(page.getByTestId('wiki-table-size-label')).toHaveText('2 × 4')
  await page.getByTestId('wiki-table-size-cell-2-4').click()

  // 헤더 행 포함 2행 × 4열 이 삽입되고 '/' 트리거는 남지 않는다.
  const t = page.locator('.ProseMirror table')
  await expect(t).toBeVisible()
  await expect(t.locator('th')).toHaveCount(4)
  await expect(t.locator('tr')).toHaveCount(2)
  await expect(t.locator('td')).toHaveCount(4)
  await expect(page.locator('.ProseMirror')).not.toContainText('/')

  await page.keyboard.type('항목')
  await expect.poll(() => savedMarkdown(page, PAGE_ID)).toContain('항목')
  const md = await savedMarkdown(page, PAGE_ID)
  const delimiter = md.split('\n').find((l) => l.includes('---'))!
  expect(delimiter.split('---')).toHaveLength(5) // 4열
})

test('그리드 피커 — 방향키로 크기를 바꾸고 Enter 로 삽입, Escape 로 목록 복귀', { tag: '@input' }, async ({
  authenticatedPage: page,
}) => {
  await setup(page, '')
  await open(page)

  await page.locator('.ProseMirror').click()
  await page.keyboard.type('/')
  await page.getByTestId('wiki-slash-option-table').click()
  await expect(page.getByTestId('wiki-table-size-label')).toHaveText('3 × 3')

  // Escape 는 팝업을 닫지 않고 목록으로 되돌린다.
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('wiki-table-size-grid')).toHaveCount(0)
  await expect(page.getByTestId('wiki-slash-option-table')).toBeVisible()

  await page.getByTestId('wiki-slash-option-table').click()
  await page.keyboard.press('ArrowDown') // 4행
  await page.keyboard.press('ArrowRight') // 4열
  await expect(page.getByTestId('wiki-table-size-label')).toHaveText('4 × 4')
  await page.keyboard.press('Enter')

  const t = page.locator('.ProseMirror table')
  await expect(t.locator('th')).toHaveCount(4)
  await expect(t.locator('tr')).toHaveCount(4)
})

test('슬래시 메뉴 — 화살표로 고른 항목이 늘 목록 안에 보인다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await setup(page, '')
  await open(page)

  await page.locator('.ProseMirror').click()
  await page.keyboard.type('/')
  const popover = page.getByTestId('wiki-slash-popover')
  await expect(popover).toBeVisible()
  const options = popover.getByRole('option')
  const count = await options.count()
  // 목록이 넘치지 않으면 이 테스트는 아무것도 확인하지 못한다.
  expect(await popover.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true)
  // 마우스를 첫 항목에 올려 둔 채 둔다 — 목록이 스크롤돼 다른 항목이 밑에 와도 선택이 튀지 않아야 한다.
  await options.first().hover()

  /** i 번째 항목이 골라졌고 목록의 보이는 영역 안에 있는지 확인한다. */
  const expectShown = async (i: number) => {
    await expect(options.nth(i)).toHaveAttribute('aria-selected', 'true')
    // 목록에 잘린 부분은 빼고 센다. 소수점 좌표 오차만 봐준다.
    await expect(options.nth(i)).toBeInViewport({ ratio: 0.97 })
  }

  await expectShown(0)
  for (let i = 1; i < count; i++) {
    await page.keyboard.press('ArrowDown')
    await expectShown(i)
  }
  await page.keyboard.press('ArrowDown') // 끝에서 한 번 더 — 첫 항목
  await expectShown(0)
  await page.keyboard.press('ArrowUp') // 첫 항목에서 위로 — 끝 항목
  await expectShown(count - 1)
  // 굴려서 고른 항목이 가려지면 보이는 항목으로 선택이 옮겨진다 — 화면 밖 항목이 Enter 로 실행되지 않게.
  await page.mouse.wheel(0, -2000)
  await expect.poll(() => popover.evaluate((el) => el.scrollTop)).toBe(0)
  await expect(options.nth(count - 1)).toHaveAttribute('aria-selected', 'false')
  await expect(popover.locator('[aria-selected="true"]')).toBeInViewport({ ratio: 0.97 })
  // 멈춘 마우스 밑 항목(첫 항목)은 고른 항목과 다르다 — 고른 항목보다 옅은 배경으로 보인다.
  await expect(options.first()).toHaveAttribute('aria-selected', 'false')
  const [selectedBg, plainBg] = await computedBgs(popover.locator('[aria-selected="true"]'), options.nth(1))
  const hoveredBg = async () => (await computedBgs(options.first()))[0]
  await expect.poll(hoveredBg).not.toBe(plainBg)
  expect(await hoveredBg()).not.toBe(selectedBg)
  // 목록만 스크롤하고 문서는 그대로다.
  expect(await page.evaluate(() => document.scrollingElement!.scrollTop)).toBe(0)
})

// 표 크기 선택은 「표」를 고른 자리에 떠 멈춘 마우스 밑에 칸이 온다 — 브라우저가 내는 가짜 마우스 이벤트는 jsdom 으로 확인할 수 없다.
test('그리드 피커 — 멈춘 마우스 밑에 떠도 3 × 3 이고, 움직이면 그 칸을 고른다 (WP-3329)', { tag: '@input' }, async ({
  authenticatedPage: page,
}) => {
  await setup(page, '')
  await open(page)

  const popover = page.getByTestId('wiki-slash-popover')
  const label = page.getByTestId('wiki-table-size-label')
  const cell = page.getByTestId('wiki-table-size-cell-5-7')

  /** '/' 를 치고 Enter — 첫 항목인 「표」가 골라져 크기 선택이 열린다. */
  const openGrid = async () => {
    await page.keyboard.type('/')
    await expect(page.getByTestId('wiki-slash-option-table')).toHaveAttribute('aria-selected', 'true')
    await page.keyboard.press('Enter')
    await expect(label).toBeVisible()
  }

  /** 브라우저가 멈춘 포인터에 마우스 이벤트를 낼 시간(두 프레임)을 주고, 칸이 포인터 밑에 있는데도 3 × 3 인지 본다. */
  const expectDefaultUnderPointer = async () => {
    await nextFrame(page)
    // 칸이 포인터를 덮지 않으면 이 테스트는 아무것도 확인하지 못한다.
    await expect(page.locator('[data-testid="wiki-table-size-cell-5-7"]:hover')).toHaveCount(1)
    await expect(label).toHaveText('3 × 3')
  }

  // 1) 칸이 뜨는 자리를 먼저 잰 뒤 모두 닫고 '/' 를 지운다.
  await page.locator('.ProseMirror').click()
  await openGrid()
  const box = (await cell.boundingBox())!
  await page.keyboard.press('Escape') // 목록
  await page.keyboard.press('Escape') // 닫힘
  await page.keyboard.press('Backspace')
  await expect(popover).toHaveCount(0)

  // 2) 그 자리에 마우스를 멈춰 둔 채 다시 연다.
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await openGrid()
  await expectDefaultUnderPointer()

  // 3) 실제로 움직이면 그 칸을 고른다.
  await page.mouse.move(x + 2, y)
  await expect(label).toHaveText('5 × 7')

  // 4) 마우스를 둔 채 키보드로 닫았다 다시 열어도 기본 크기다.
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('wiki-table-size-grid')).toHaveCount(0)
  await page.keyboard.press('Enter')
  await expectDefaultUnderPointer()

  await page.keyboard.press('Enter')
  const t = page.locator('.ProseMirror table')
  await expect(t.locator('th')).toHaveCount(3)
  await expect(t.locator('tr')).toHaveCount(3)
})

/** 빈 본문에 '/' 를 쳐 목록을 열고 「표」 줄의 자리를 잰다. */
const openSlashAtTable = async (page: Page) => {
  await setup(page, '')
  await open(page)
  await page.locator('.ProseMirror').click()
  await page.keyboard.type('/')
  return (await page.getByTestId('wiki-slash-option-table').boundingBox())!
}

// 요소가 바뀌어도 이어지는 클릭 횟수는 실제 브라우저만 센다.
test('그리드 피커 — 「표」를 더블클릭해도 표가 들어가지 않고 3 × 3 으로 열려 있다 (WP-3346)', { tag: '@input' }, async ({
  authenticatedPage: page,
}) => {
  const b = await openSlashAtTable(page)
  const label = page.getByTestId('wiki-table-size-label')

  // 「표」 줄의 아래쪽 끝만 칸과 겹치므로, 칸이 오는 자리를 먼저 잰다.
  await page.keyboard.press('Enter')
  const box = (await page.getByTestId('wiki-table-size-cell-1-5').boundingBox())!
  await page.keyboard.press('Escape') // 목록
  await expect(page.getByTestId('wiki-slash-option-table')).toBeVisible()
  const x = box.x + box.width / 2
  const y = box.y + 2
  expect(y).toBeGreaterThan(b.y)
  expect(y).toBeLessThan(b.y + b.height)

  await page.mouse.dblclick(x, y)
  await expect(label).toHaveText('3 × 3')
  // 칸이 포인터 밑에 없으면 이 테스트는 아무것도 확인하지 못한다.
  await expect(page.locator('[data-testid="wiki-table-size-cell-1-5"]:hover')).toHaveCount(1)
  await expect(page.locator('.ProseMirror table')).toHaveCount(0)

  await page.getByTestId('wiki-table-size-cell-2-6').click()
  const t = page.locator('.ProseMirror table')
  await expect(t.locator('th')).toHaveCount(6)
  await expect(t.locator('tr')).toHaveCount(2)
})

test('그리드 피커 — 「표」 가운데를 더블클릭한 뒤에도 바로 키보드로 고른다 (WP-3346)', { tag: '@input' }, async ({
  authenticatedPage: page,
}) => {
  const b = await openSlashAtTable(page)
  const label = page.getByTestId('wiki-table-size-label')

  await page.mouse.dblclick(b.x + b.width / 2, b.y + b.height / 2)
  await expect(label).toHaveText('3 × 3')
  expect(await page.evaluate(() => window.getSelection()!.toString())).toBe('')
  await page.keyboard.press('ArrowRight')
  await expect(label).toHaveText('3 × 4')
  await page.keyboard.press('Enter')

  const t = page.locator('.ProseMirror table')
  await expect(t.locator('th')).toHaveCount(4)
  await expect(t.locator('tr')).toHaveCount(3)
})

test('그리드 피커 — 「표」를 누르고 다른 칸으로 옮겨 곧바로 눌러도 들어간다 (WP-3346)', { tag: '@input' }, async ({
  authenticatedPage: page,
}) => {
  const b = await openSlashAtTable(page)

  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2)
  const cell = await centerOf(page.getByTestId('wiki-table-size-cell-4-3'))
  await page.mouse.click(cell.x, cell.y)

  const t = page.locator('.ProseMirror table')
  await expect(t.locator('th')).toHaveCount(3)
  await expect(t.locator('tr')).toHaveCount(4)
})

// 목록이 낮은 크기 선택으로 바뀌면 상자가 커서 쪽으로 내려가 두 번째 누름이 본문에 떨어진다 — 팝업 배치는 실제 브라우저만 안다.
test('그리드 피커 — 메뉴가 위로 열려도 「표」 더블클릭에 크기 선택이 닫히지 않는다 (WP-3346)', { tag: '@input' }, async ({
  authenticatedPage: page,
}) => {
  await setup(page, Array.from({ length: 40 }, (_, i) => `문단 ${i + 1}`).join('\n\n'))
  await open(page)
  // 클릭·End 직후의 Enter 는 ProseMirror 가 selectionchange 를 읽기 전 옛 선택(문서 맨 앞)에서 줄을 나눌 수 있어,
  // 커서를 에디터 상태에 바로 둔다(WP-3452).
  await caretAtEnd(page, '문단 40')
  await page.keyboard.press('Enter')
  await page.keyboard.type('/')

  const popover = page.getByTestId('wiki-slash-popover')
  const option = page.getByTestId('wiki-slash-option-table')
  await expect(option).toBeVisible()
  // 커서 자리가 어긋났으면 상자 좌표를 재기 전에 여기서 먼저 실패한다(WP-3452).
  await expect(page.locator('.ProseMirror p').last()).toHaveText('/')
  // 위로 열리지 않으면 이 테스트는 아무것도 확인하지 못한다.
  const line = (await page.locator('.ProseMirror p').last().boundingBox())!
  await expect.poll(async () => {
    const list = (await popover.boundingBox())!
    return list.y + list.height
  }).toBeLessThanOrEqual(line.y)

  const { x, y } = await centerOf(option)
  await page.mouse.dblclick(x, y)

  await expect(page.getByTestId('wiki-table-size-label')).toHaveText('3 × 3')
  await expect(page.locator('.ProseMirror table')).toHaveCount(0)
  expect(await page.evaluate(() => window.getSelection()!.toString())).toBe('')
  // 두 번째 누름의 자리가 크기 선택 상자 안이면 이 테스트는 아무것도 확인하지 못한다.
  const size = (await popover.boundingBox())!
  expect(x < size.x || x > size.x + size.width || y < size.y || y > size.y + size.height).toBe(true)

  await page.keyboard.press('Enter')
  const t = page.locator('.ProseMirror table')
  await expect(t.locator('th')).toHaveCount(3)
  await expect(t.locator('tr')).toHaveCount(3)
})
