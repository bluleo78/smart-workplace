// 좁은 캘린더 머리 줄의 연월 표시(WP-3539) — 옆 패널이 열려 머리 줄이 좁아지면 「2026년 12월」이 「2026...」으로 잘리던 회귀를 잡는다.
// 머리 줄이 600px 이하이면 보기 단추가 선택 상자로, 460px 이하이면 이동·선택 상자가 아래 줄로 옮겨 가는 배치도 함께 본다(WP-3582).
// 사이드바 여는 단추가 머리 줄에 보이면 그 몫만큼 기준이 607px·500px 로 올라간다.
// jsdom 이 잴 수 없는 기하(말줄임·상자 겹침·단추 크기)만 본다. 상단 가운데 단추가 헤더에 들어갔는지(docked)는 연월이 보이는지의
// 근거로 삼지 않는다 — 보기 전환 단추가 좁아지면 가운데에 뜬 채로도 자리가 난다. 패널을 닫은 뒤 돌아오는지를 볼 때만 쓴다.
import type { Page } from '@playwright/test'

import { disableAssistant, expect, test } from '../../fixtures/auth.fixture'
import { mockHelpBundle, openHelpPanel } from '../../fixtures/help-bundle-mock'

/** 캘린더를 연다 — 시계를 먼저 고정해야 첫 화면의 연월이 정해진다. */
async function gotoCalendar(page: Page, width: number, now = '2026-12-10T03:00:00Z') {
  await page.clock.setFixedTime(new Date(now))
  await page.setViewportSize({ width, height: 900 })
  await mockHelpBundle(page)
  await page.goto('/calendar')
  await expect(page.getByTestId('page-header').locator('[data-ai-actions]')).toBeVisible()
}

/** 같은 프레임에서 상단 틀·제목·상단 단추·액션 묶음·보기 전환(단추·선택 상자)·아래 줄을 잰다. */
async function measure(page: Page) {
  return page.evaluate(() => {
    const box = (el: Element) => {
      const r = el.getBoundingClientRect()
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }
    }
    const visible = (el: Element) => {
      const r = el.getBoundingClientRect()
      return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'
    }
    const header = document.querySelector('[data-testid="page-header"]')!
    const h1 = header.querySelector('h1')!
    const frame = document.querySelector('[data-ai-chip]')!
    const buttons = (id: string) => [...document.querySelectorAll(`[data-testid="${id}"]`)].filter(visible).map(box)
    // 액션 묶음은 아래 줄 배치에서는 없고, 아래 줄은 그 배치에서만 있다(WP-3582).
    const actions = header.querySelector('[data-ai-actions]')
    const toolbar = document.querySelector('[data-testid="calendar-header-toolbar"]')
    return {
      // 끝나는 애니메이션(틀의 left 전환 등)이 도는 중이면 아직 자리를 잡지 않은 것이다.
      moving: frame.getAnimations({ subtree: true }).some((a) => a.playState === 'running' && a.effect?.getTiming().iterations !== Infinity),
      chip: { ...box(frame), docked: frame.hasAttribute('data-ai-docked') },
      header: box(header),
      title: { ...box(h1), text: h1.textContent, scrollWidth: h1.scrollWidth, clientWidth: h1.clientWidth },
      actions: actions ? box(actions) : null,
      toolbar: toolbar ? { ...box(toolbar), scrollWidth: toolbar.scrollWidth, clientWidth: toolbar.clientWidth } : null,
      selects: buttons('calendar-header-view-select'),
      // 사이드바 여는 단추가 보이면 배치 기준이 올라간다(WP-3582).
      opener: buttons('sidebar-open').length > 0,
      top: {
        'global-search-toggle': buttons('global-search-toggle'),
        'help-toggle': buttons('help-toggle'),
        'chat-launcher': buttons('chat-launcher'),
      },
      // 제목 앞 「오늘」·‹·› — 머리 줄이 좁을 때 간격을 줄여도 누를 자리는 남아야 한다(WP-3539).
      nav: ['calendar-today', 'calendar-prev', 'calendar-next'].flatMap(buttons),
      views: [...document.querySelectorAll('[data-testid^="calendar-view-"][data-testid$="-btn"]')].filter(visible).map(box),
    }
  })
}

/**
 * 배치가 가라앉은 뒤의 측정값. 헤더 밀도는 틀이 옮겨 간 250ms 뒤에 다시 재므로(HeaderDensityContext),
 * 틀의 애니메이션이 끝난 채 400ms 간격의 연속 두 표본이 같아야 가라앉은 것으로 본다. 단언은 이 값 하나로 하고 다시 시도하지 않는다 —
 * 조건이 맞을 때까지 다시 재면 중간 프레임으로 통과해 버린다. label 은 달을 넘긴 직후 이전 화면을 재지 않기 위한 전제다.
 * (page.clock.setFixedTime 은 Date 만 고정하고 타이머는 멈추지 않아 재측정은 실제 시간대로 돈다.)
 */
async function measureSettled(page: Page, label: string) {
  let previous = ''
  let settled: Awaited<ReturnType<typeof measure>> | undefined
  await expect
    .poll(async () => {
      const m = await measure(page)
      const sample = !m.moving && m.title.text === label ? JSON.stringify(m) : ''
      const same = sample !== '' && sample === previous
      previous = sample
      if (same) settled = m
      return same
    }, { message: `${label} 배치가 가라앉는다`, intervals: [400] })
    .toBe(true)
  return settled!
}

type Measured = Awaited<ReturnType<typeof measure>>
type Box = Pick<Measured['header'], 'left' | 'right' | 'top' | 'bottom'>

/** 두 상자가 가로·세로 모두 0.5px 넘게 겹치는가 — 아래 줄은 상단 단추와 가로로는 겹쳐도 다른 줄이라 세로도 본다. */
function overlaps(a: Box, b: Box) {
  return Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5
}

/** 화면에 그려진 보기 전환의 배치 이름 — 아래 줄이 있으면 stacked, 선택 상자만 있으면 select, 그 밖은 buttons. */
function layoutOf(m: Measured) {
  if (m.toolbar) return 'stacked'
  return m.selects.length > 0 ? 'select' : 'buttons'
}

/**
 * 연월이 말줄임 없이 다 보이고, 상단 단추가 제목·이동·보기 전환을 덮지 않고, 액션이 머리 줄 밖으로 밀리지 않으며, 누를 자리는 32px 이상이다(WP-3142).
 * 보기 전환의 모양·자리는 머리 줄 폭으로 가른다(WP-3582) — 600px 초과는 단추 다섯 개, 600px 이하는 선택 상자, 460px 이하는 아래 줄(여는 단추가 보이면 607px·500px).
 */
async function expectTitleShown(page: Page, label: string, ai: boolean) {
  const m = await measureSettled(page, label)
  // 실패했을 때 어느 폭이 모자랐는지 바로 보이게 측정값을 메시지에 싣는다.
  const detail = JSON.stringify({ header: m.header.width, chip: m.chip, title: m.title, actions: m.actions, toolbar: m.toolbar, nav: m.nav.map((v) => v.width), selects: m.selects.map((v) => v.width), views: m.views.map((v) => v.width) })
  expect(m.title.scrollWidth, `제목 말줄임 ${detail}`).toBeLessThanOrEqual(m.title.clientWidth)
  expect(m.top['global-search-toggle'], '보이는 검색 단추 수').toHaveLength(1)
  expect(m.top['help-toggle'], '보이는 「?」 단추 수').toHaveLength(1)
  expect(m.top['chat-launcher'], '보이는 AI 칩 수').toHaveLength(ai ? 1 : 0)
  expect(m.nav, '「오늘」·‹·› 단추 수').toHaveLength(3)
  for (const v of m.nav) {
    expect(v.width, `이동 단추 폭 ${detail}`).toBeGreaterThanOrEqual(32)
    expect(v.height, `이동 단추 높이 ${detail}`).toBeGreaterThanOrEqual(32)
  }
  const obstacles: [string, Box][] = [
    ['제목', m.title],
    ...(m.actions ? [['헤더 액션', m.actions] as [string, Box]] : []),
    ...m.nav.map((v): [string, Box] => ['이동 단추', v]),
    ...m.selects.map((v): [string, Box] => ['선택 상자', v]),
  ]
  for (const [name, list] of Object.entries(m.top)) {
    for (const rect of list) {
      for (const [obstacle, other] of obstacles) {
        expect(overlaps(rect, other), `${name} 이(가) ${obstacle} 와 겹침 ${detail}`).toBe(false)
      }
    }
  }
  if (m.actions) expect(m.actions.right, `액션이 머리 줄 밖 ${detail}`).toBeLessThanOrEqual(m.header.right + 0.5)

  // 배치 기준 — 사이드바 여는 단추가 제목 자리를 먹으면 더 일찍 접는다.
  const [selectMax, stackedMax] = m.opener ? [607, 500] : [600, 460]
  if (m.header.width > selectMax) {
    expect(m.views, `보기 전환 단추 수 ${detail}`).toHaveLength(5)
    expect(m.selects, `선택 상자 수 ${detail}`).toHaveLength(0)
  } else {
    expect(m.views, `보기 전환 단추 수 ${detail}`).toHaveLength(0)
    expect(m.selects, `선택 상자 수 ${detail}`).toHaveLength(1)
  }
  for (const v of [...m.views, ...m.selects]) {
    expect(v.width, `보기 전환 폭 ${detail}`).toBeGreaterThanOrEqual(32)
    expect(v.height, `보기 전환 높이 ${detail}`).toBeGreaterThanOrEqual(32)
  }

  if (m.header.width > stackedMax) {
    expect(m.toolbar, `아래 줄이 없어야 한다 ${detail}`).toBeNull()
  } else {
    expect(m.toolbar, `아래 줄 ${detail}`).not.toBeNull()
    const toolbar = m.toolbar!
    expect(m.actions, `머리 줄 액션이 없어야 한다 ${detail}`).toBeNull()
    expect(toolbar.height, `아래 줄 높이 ${detail}`).toBeCloseTo(48, 0)
    expect(toolbar.scrollWidth, `아래 줄 넘침 ${detail}`).toBeLessThanOrEqual(toolbar.clientWidth)
    for (const v of [...m.nav, ...m.selects]) {
      expect(v.left, `아래 줄 왼쪽 밖 ${detail}`).toBeGreaterThanOrEqual(toolbar.left - 0.5)
      expect(v.right, `아래 줄 오른쪽 밖 ${detail}`).toBeLessThanOrEqual(toolbar.right + 0.5)
      expect(v.top, `아래 줄 위 밖 ${detail}`).toBeGreaterThanOrEqual(toolbar.top - 0.5)
      expect(v.bottom, `아래 줄 아래 밖 ${detail}`).toBeLessThanOrEqual(toolbar.bottom + 0.5)
    }
  }
  return m
}

/** 앱 레일을 펼친 상태로 연다 — 화면을 열기 전에 부른다. */
async function expandRail(page: Page) {
  await page.addInitScript(() => localStorage.setItem('app-rail-expanded', 'true'))
}

/** 캘린더 사이드바를 숨긴 상태로 연다 — 화면을 열기 전에 부른다. */
async function hideSidebar(page: Page) {
  // addInitScript 를 쓴 문서는 다음 테스트에 이어 쓰지 않고 localStorage 도 비워지므로 다른 테스트로 새지 않는다.
  await page.addInitScript(() => localStorage.setItem('sidebar-collapsed:calendar', '1'))
}

/** AI 옆 패널을 연다. */
async function openAiPanel(page: Page) {
  await page.getByTestId('chat-launcher').click()
  await expect(page.getByTestId('ai-side-panel')).toBeVisible()
}

/** 선택 상자에서 보기를 고른다 — 「주」가 「작업주」에도 들어 있어 이름을 정확히 맞춘다. */
async function pickView(page: Page, name: string) {
  await page.getByTestId('calendar-header-view-select').click()
  await page.getByRole('option', { name, exact: true }).click()
  await expect(page.getByTestId('calendar-header-view-select')).toHaveText(name)
}

test.describe('좁은 캘린더 머리 줄의 연월', { tag: '@layout' }, () => {
  for (const ai of [true, false]) {
    test(`1024px 패널 닫힘, 비서 ${ai ? '있음' : '없음'} — 연월이 다 보인다`, async ({ authenticatedPage: page }) => {
      if (!ai) await disableAssistant(page)
      await gotoCalendar(page, 1024)
      await expectTitleShown(page, '2026년 12월', ai)
    })
  }

  // 비서 있음은 아래 「도움말을 열었다 닫으면」 이 같은 배치를 함께 본다.
  test('1280px + 도움말 패널, 비서 없음 — 연월이 다 보인다', async ({ authenticatedPage: page }) => {
    await disableAssistant(page)
    await gotoCalendar(page, 1280)
    await openHelpPanel(page)
    await expectTitleShown(page, '2026년 12월', false)
  })

  // 사이드바가 보이는 604px 머리 줄은 단추 다섯 개를 그대로 둔다(WP-3582 확정안).
  test('1280px + AI 옆 패널 — 연월이 다 보이고 단추 다섯 개다', async ({ authenticatedPage: page }) => {
    await gotoCalendar(page, 1280)
    await openAiPanel(page)
    const m = await expectTitleShown(page, '2026년 12월', true)
    expect(layoutOf(m), `머리 줄 ${m.header.width}px`).toBe('buttons')
  })

  // 사이드바를 숨기면 제목 앞에 여는 단추(40px)가 더 들어 제목 자리가 가장 빠듯하다(WP-3539).
  // 1024px 는 머리 줄 608px, 1070px 는 654px — 뒤쪽은 간격을 줄이는 구간이 너무 일찍 끝나면 다시 잘리는 폭이다.
  for (const width of [1024, 1070]) {
    test(`사이드바를 숨긴 ${width}px + 도움말 패널 — 연월이 다 보인다`, async ({ authenticatedPage: page }) => {
      await hideSidebar(page)
      await gotoCalendar(page, width)
      await expect(page.getByTestId('sidebar-open')).toBeVisible()
      await openHelpPanel(page)
      await expectTitleShown(page, '2026년 12월', true)
    })
  }

  test('창을 좁혔다 넓혀도 연월이 다 보인다', async ({ authenticatedPage: page }) => {
    await gotoCalendar(page, 1280)
    const wide = await expectTitleShown(page, '2026년 12월', true)
    await page.setViewportSize({ width: 1024, height: 900 })
    const narrow = await expectTitleShown(page, '2026년 12월', true)
    // 머리 줄이 실제로 좁아졌어야 아래의 「돌아온다」가 뜻이 있다.
    expect(narrow.header.width, '1024px 머리 줄 폭').toBeLessThan(wide.header.width)
    await page.setViewportSize({ width: 1280, height: 900 })
    const back = await expectTitleShown(page, '2026년 12월', true)
    expect(Math.abs(back.chip.width - wide.chip.width), `넓힌 뒤 칩 폭 ${back.chip.width}, 처음 ${wide.chip.width}`).toBeLessThanOrEqual(1)
  })

  test('달을 넘겨 글자가 길어져도 다 보인다', async ({ authenticatedPage: page }) => {
    await disableAssistant(page)
    await gotoCalendar(page, 1048, '2026-09-10T03:00:00Z')
    await expectTitleShown(page, '2026년 9월', false)
    for (const label of ['2026년 10월', '2026년 11월', '2026년 12월']) {
      await page.getByTestId('calendar-next').click()
      await expectTitleShown(page, label, false)
    }
  })

  // 앞 요소 몫을 푸는 문턱에도 더하면 칩이 동그라미로 남는다 — 레일 폭에 따라 남는 창 폭이 달라 함께 본다(WP-3539).
  // 앱은 시스템 글꼴로 그려 글자 폭이 컴퓨터마다 다르다 — 1200px 은 맥에서 칩이 1.7px 차이로 줄지 않아 1190px 로 본다(WP-3664).
  for (const { width, rail } of [
    { width: 1190, rail: false },
    { width: 1280, rail: false },
    { width: 1366, rail: true },
    { width: 1440, rail: true },
  ]) {
    test(`${width}px, 레일 ${rail ? '펼침' : '접힘'} — 도움말을 열었다 닫으면 AI 칩이 원래 폭으로 돌아온다`, async ({ authenticatedPage: page }) => {
      if (rail) await expandRail(page)
      await gotoCalendar(page, width)
      const before = (await expectTitleShown(page, '2026년 12월', true)).chip.width
      await openHelpPanel(page)
      // 열린 동안 칩이 실제로 줄어야 아래의 「돌아온다」가 뜻이 있다.
      const opened = (await expectTitleShown(page, '2026년 12월', true)).chip.width
      expect(opened, `도움말이 열린 동안의 칩 폭(열기 전 ${before})`).toBeLessThan(before)
      await page.getByTestId('help-toggle').click()
      await expect(page.getByTestId('help-panel')).toBeHidden()
      const closed = (await expectTitleShown(page, '2026년 12월', true)).chip.width
      expect(Math.abs(closed - before), `닫은 뒤 칩 폭 ${closed}, 열기 전 ${before}`).toBeLessThanOrEqual(1)
    })
  }

  // 사이드바 여는 단추가 자리를 먹고 보기 단추 다섯 개가 그대로인 폭(WP-3582) — 1024·1100px 에서 열린 동안 머리 줄이 608·684px 다.
  // 패널을 열면 칩이 동그라미로 줄고, 그래도 좁으면 헤더로 들어간다. 닫으면 원래 폭·자리로 나와야 한다(WP-3539).
  // 1100px 에서 헤더까지 들어가는지는 글꼴 폭에 달려(맥은 7px 남아 떠 있고 리눅스는 들어간다) 1024px 에서만 본다(WP-3664).
  for (const { width, docks } of [
    { width: 1024, docks: true },
    { width: 1100, docks: false },
  ]) {
    test(`사이드바를 숨긴 ${width}px — 도움말을 열었다 닫으면 상단 단추가 원래 폭·자리로 돌아온다`, async ({ authenticatedPage: page }) => {
      await hideSidebar(page)
      await gotoCalendar(page, width)
      const before = (await expectTitleShown(page, '2026년 12월', true)).chip
      expect(before.docked, '열기 전 헤더 넣기').toBe(false)
      await openHelpPanel(page)
      // 열린 동안 칩이 실제로 줄어야 아래의 「돌아온다」가 뜻이 있다.
      const opened = (await expectTitleShown(page, '2026년 12월', true)).chip
      expect(opened.width, `도움말이 열린 동안의 칩 폭(열기 전 ${before.width})`).toBeLessThan(before.width)
      if (docks) expect(opened.docked, '열린 동안 헤더 넣기').toBe(true)
      await page.getByTestId('help-toggle').click()
      await expect(page.getByTestId('help-panel')).toBeHidden()
      const closed = (await expectTitleShown(page, '2026년 12월', true)).chip
      expect(closed.docked, '닫은 뒤 헤더 넣기').toBe(false)
      expect(Math.abs(closed.width - before.width), `닫은 뒤 칩 폭 ${closed.width}, 열기 전 ${before.width}`).toBeLessThanOrEqual(1)
      expect(Math.abs(closed.left - before.left), `닫은 뒤 칩 자리 ${closed.left}, 열기 전 ${before.left}`).toBeLessThanOrEqual(1)
    })
  }

  // 머리 줄이 좁아지는 배치 여덟 가지(WP-3582) — 괄호는 라이브에서 잰 머리 줄 폭이다.
  for (const { name, width, rail, sidebar, panel, layout } of [
    { name: '1280px 레일 펼침 + 도움말(528)', width: 1280, rail: true, sidebar: true, panel: 'help', layout: 'select' },
    { name: '1280px 레일 펼침 + AI(508)', width: 1280, rail: true, sidebar: true, panel: 'ai', layout: 'select' },
    { name: '1200px 레일 접힘 + 도움말(544)', width: 1200, rail: false, sidebar: true, panel: 'help', layout: 'select' },
    { name: '1024px 사이드바 숨김 + AI(588)', width: 1024, rail: false, sidebar: false, panel: 'ai', layout: 'select' },
    { name: '1100px 사이드바 + 도움말(444)', width: 1100, rail: false, sidebar: true, panel: 'help', layout: 'stacked' },
    { name: '1024px 사이드바 + 도움말(368)', width: 1024, rail: false, sidebar: true, panel: 'help', layout: 'stacked' },
    { name: '1024px 사이드바 + AI(353)', width: 1024, rail: false, sidebar: true, panel: 'ai', layout: 'stacked' },
    { name: '1024px 레일 펼침 + 사이드바 + 도움말(307)', width: 1024, rail: true, sidebar: true, panel: 'help', layout: 'stacked' },
  ]) {
    test(`${name} — 연월이 다 보이고 배치는 ${layout}`, async ({ authenticatedPage: page }) => {
      if (rail) await expandRail(page)
      if (!sidebar) await hideSidebar(page)
      await gotoCalendar(page, width)
      await (panel === 'ai' ? openAiPanel(page) : openHelpPanel(page))
      const m = await expectTitleShown(page, '2026년 12월', true)
      expect(layoutOf(m), `머리 줄 ${m.header.width}px`).toBe(layout)
    })
  }

  test('아래 줄에서 다섯 보기를 골라도 연월이 다 보인다', async ({ authenticatedPage: page }) => {
    await gotoCalendar(page, 1024)
    await openHelpPanel(page)
    for (const name of ['작업주', '주', '일', '목록', '월']) {
      await pickView(page, name)
      expect(layoutOf(await expectTitleShown(page, '2026년 12월', true))).toBe('stacked')
    }
  })

  // 사이드바를 숨기면 여는 단추(40px)만큼 제목 자리가 줄어, 두 자리 달이 가장 먼저 잘리는 조건이다(WP-3582).
  test('1024px 레일 펼침 + 사이드바 숨김 + AI(492) — 아래 줄이고 다섯 보기 모두 연월이 다 보인다', async ({ authenticatedPage: page }) => {
    await expandRail(page)
    await hideSidebar(page)
    await gotoCalendar(page, 1024)
    await openAiPanel(page)
    for (const name of ['작업주', '주', '일', '목록', '월']) {
      await pickView(page, name)
      const m = await expectTitleShown(page, '2026년 12월', true)
      expect(layoutOf(m), `${name}: 머리 줄 ${m.header.width}px`).toBe('stacked')
    }
  })

  test('사이드바를 숨긴 1040px + AI(604) — 600px 을 넘어도 선택 상자이고 연월이 다 보인다', async ({ authenticatedPage: page }) => {
    await hideSidebar(page)
    await gotoCalendar(page, 1040)
    await openAiPanel(page)
    const m = await expectTitleShown(page, '2026년 12월', true)
    expect(m.header.width, '머리 줄 폭').toBeGreaterThan(600)
    expect(m.header.width, '머리 줄 폭').toBeLessThanOrEqual(607)
    expect(layoutOf(m)).toBe('select')
  })

  test('사이드바를 숨긴 1024px + AI(588) — 가장 긴 「작업주」를 골라도 연월이 다 보인다', async ({ authenticatedPage: page }) => {
    await hideSidebar(page)
    await gotoCalendar(page, 1024)
    await openAiPanel(page)
    await pickView(page, '작업주')
    expect(layoutOf(await expectTitleShown(page, '2026년 12월', true))).toBe('select')
  })

  test('1280px 레일 접힘 + 도움말 — 머리 줄이 600px 보다 넓으면 단추 다섯 개다', async ({ authenticatedPage: page }) => {
    await gotoCalendar(page, 1280)
    await openHelpPanel(page)
    const m = await expectTitleShown(page, '2026년 12월', true)
    expect(m.header.width, '머리 줄 폭').toBeGreaterThan(600)
    expect(layoutOf(m)).toBe('buttons')
  })
})

test.describe('좁은 캘린더 머리 줄의 보기 선택 상자', { tag: '@input' }, () => {
  test('키보드로 보기를 고르면 바뀌고 초점이 선택 상자에 남는다', async ({ authenticatedPage: page }) => {
    await expandRail(page)
    await gotoCalendar(page, 1280)
    await openHelpPanel(page)
    const select = page.getByTestId('calendar-header-view-select')
    await select.focus()
    await page.keyboard.press('Enter')
    // 목록이 열려 지금 보기에 초점이 간 뒤에 화살표를 누른다.
    await expect(page.getByRole('option', { name: '월', exact: true })).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(page.getByRole('option', { name: '작업주', exact: true })).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('listbox')).toBeHidden()
    await expect(select).toHaveText('작업주')
    await expect(select).toBeFocused()
  })

  // 배치가 바뀌면 단추가 새로 그려져 초점이 본문으로 빠지던 회귀(WP-3582 리뷰 후속).
  test('사이드바를 숨겼다 고정해 배치가 바뀌어도 › 의 초점이 남아 이어서 누를 수 있다', async ({ authenticatedPage: page }) => {
    await gotoCalendar(page, 1100)
    await openHelpPanel(page)
    await expect(page.getByTestId('calendar-header-toolbar')).toBeVisible()
    const next = page.getByTestId('calendar-next')
    await next.focus()
    await page.keyboard.press('Control+\\')
    await expect(page.getByTestId('calendar-header-toolbar')).toBeHidden()
    await expect(next).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('calendar-title')).toHaveText('2027년 1월')
    await page.keyboard.press('Control+\\')
    await expect(page.getByTestId('calendar-header-toolbar')).toBeVisible()
    await expect(next).toBeFocused()
  })
})
