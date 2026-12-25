// 좁은 캘린더 머리 줄의 연월 표시(WP-3539) — 옆 패널이 열려 머리 줄이 좁아지면 「2026년 12월」이 「2026...」으로 잘리던 회귀를 잡는다.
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

/** 같은 프레임에서 상단 틀·제목·상단 단추·액션 묶음·보기 전환 단추를 잰다. */
async function measure(page: Page) {
  return page.evaluate(() => {
    const box = (el: Element) => {
      const r = el.getBoundingClientRect()
      return { left: r.left, right: r.right, width: r.width, height: r.height }
    }
    const visible = (el: Element) => {
      const r = el.getBoundingClientRect()
      return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden'
    }
    const header = document.querySelector('[data-testid="page-header"]')!
    const h1 = header.querySelector('h1')!
    const frame = document.querySelector('[data-ai-chip]')!
    const buttons = (id: string) => [...document.querySelectorAll(`[data-testid="${id}"]`)].filter(visible).map(box)
    return {
      // 끝나는 애니메이션(틀의 left 전환 등)이 도는 중이면 아직 자리를 잡지 않은 것이다.
      moving: frame.getAnimations({ subtree: true }).some((a) => a.playState === 'running' && a.effect?.getTiming().iterations !== Infinity),
      chip: { ...box(frame), docked: frame.hasAttribute('data-ai-docked') },
      header: box(header),
      title: { ...box(h1), text: h1.textContent, scrollWidth: h1.scrollWidth, clientWidth: h1.clientWidth },
      actions: box(header.querySelector('[data-ai-actions]')!),
      top: {
        'global-search-toggle': buttons('global-search-toggle'),
        'help-toggle': buttons('help-toggle'),
        'chat-launcher': buttons('chat-launcher'),
      },
      // 제목 앞 「오늘」·‹·› — 머리 줄이 좁을 때 간격을 줄여도 누를 자리는 남아야 한다(WP-3539).
      nav: ['calendar-today', 'calendar-prev', 'calendar-next'].flatMap(buttons),
      views: [...header.querySelectorAll('[data-testid^="calendar-view-"][data-testid$="-btn"]')].map(box),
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

/** 연월이 말줄임 없이 다 보이고, 상단 단추가 제목·액션을 덮지 않고, 액션이 머리 줄 밖으로 밀리지 않으며, 보기 전환 단추는 32px 이상이다(WP-3142). */
async function expectTitleShown(page: Page, label: string, ai: boolean) {
  const m = await measureSettled(page, label)
  // 실패했을 때 어느 폭이 모자랐는지 바로 보이게 측정값을 메시지에 싣는다.
  const detail = JSON.stringify({ header: m.header.width, chip: m.chip, title: m.title, actions: m.actions, nav: m.nav.map((v) => v.width), views: m.views.map((v) => v.width) })
  expect(m.title.scrollWidth, `제목 말줄임 ${detail}`).toBeLessThanOrEqual(m.title.clientWidth)
  expect(m.top['global-search-toggle'], '보이는 검색 단추 수').toHaveLength(1)
  expect(m.top['help-toggle'], '보이는 「?」 단추 수').toHaveLength(1)
  expect(m.top['chat-launcher'], '보이는 AI 칩 수').toHaveLength(ai ? 1 : 0)
  for (const [name, list] of Object.entries(m.top)) {
    for (const rect of list) {
      for (const [obstacle, other] of [['제목', m.title], ['헤더 액션', m.actions]] as const) {
        expect(Math.min(rect.right, other.right) - Math.max(rect.left, other.left), `${name} 이(가) ${obstacle} 와 겹침 ${detail}`).toBeLessThanOrEqual(0.5)
      }
    }
  }
  expect(m.actions.right, `액션이 머리 줄 밖 ${detail}`).toBeLessThanOrEqual(m.header.right + 0.5)
  expect(m.nav, '「오늘」·‹·› 단추 수').toHaveLength(3)
  for (const v of m.nav) {
    expect(v.width, `이동 단추 폭 ${detail}`).toBeGreaterThanOrEqual(32)
    expect(v.height, `이동 단추 높이 ${detail}`).toBeGreaterThanOrEqual(32)
  }
  expect(m.views, '보기 전환 단추 수').toHaveLength(5)
  for (const v of m.views) {
    expect(v.width, `보기 단추 폭 ${detail}`).toBeGreaterThanOrEqual(32)
    expect(v.height, `보기 단추 높이 ${detail}`).toBeGreaterThanOrEqual(32)
  }
  return m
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

  test('1280px + AI 옆 패널 — 연월이 다 보인다', async ({ authenticatedPage: page }) => {
    await gotoCalendar(page, 1280)
    await page.getByTestId('chat-launcher').click()
    await expect(page.getByTestId('ai-side-panel')).toBeVisible()
    await expectTitleShown(page, '2026년 12월', true)
  })

  // 사이드바를 숨기면 제목 앞에 여는 단추(40px)가 더 들어 제목 자리가 가장 빠듯하다(WP-3539).
  // 1024px 는 머리 줄 608px, 1070px 는 654px — 뒤쪽은 간격을 줄이는 구간이 너무 일찍 끝나면 다시 잘리는 폭이다.
  for (const width of [1024, 1070]) {
    test(`사이드바를 숨긴 ${width}px + 도움말 패널 — 연월이 다 보인다`, async ({ authenticatedPage: page }) => {
      // addInitScript 를 쓴 문서는 다음 테스트에 이어 쓰지 않고 localStorage 도 비워지므로 다른 테스트로 새지 않는다.
      await page.addInitScript(() => localStorage.setItem('sidebar-collapsed:calendar', '1'))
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
  // 1200px 는 열린 동안 머리 줄이 600px 보다 좁아 연월이 잘리는 폭이라(WP-3582) 그동안은 칩 폭만 본다.
  for (const { width, rail, cutWhileOpen } of [
    { width: 1200, rail: false, cutWhileOpen: true },
    { width: 1280, rail: false, cutWhileOpen: false },
    { width: 1366, rail: true, cutWhileOpen: false },
    { width: 1440, rail: true, cutWhileOpen: false },
  ]) {
    test(`${width}px, 레일 ${rail ? '펼침' : '접힘'} — 도움말을 열었다 닫으면 AI 칩이 원래 폭으로 돌아온다`, async ({ authenticatedPage: page }) => {
      if (rail) await page.addInitScript(() => localStorage.setItem('app-rail-expanded', 'true'))
      await gotoCalendar(page, width)
      const before = (await expectTitleShown(page, '2026년 12월', true)).chip.width
      await openHelpPanel(page)
      // 열린 동안 칩이 실제로 줄어야 아래의 「돌아온다」가 뜻이 있다.
      const opened = (cutWhileOpen ? await measureSettled(page, '2026년 12월') : await expectTitleShown(page, '2026년 12월', true)).chip.width
      expect(opened, `도움말이 열린 동안의 칩 폭(열기 전 ${before})`).toBeLessThan(before)
      await page.getByTestId('help-toggle').click()
      await expect(page.getByTestId('help-panel')).toBeHidden()
      const closed = (await expectTitleShown(page, '2026년 12월', true)).chip.width
      expect(Math.abs(closed - before), `닫은 뒤 칩 폭 ${closed}, 열기 전 ${before}`).toBeLessThanOrEqual(1)
    })
  }

  // 칩이 처음부터 동그라미인 폭 — 패널을 열면 헤더로 들어갔다가 닫으면 가운데로 나와야 한다(WP-3539).
  // 칩 폭은 내내 32px 라 들어갔는지(docked)를 본다. 열린 동안은 머리 줄이 600px 보다 좁아 연월을 보지 않는다(WP-3582).
  for (const { width, rail } of [{ width: 1100, rail: false }, { width: 1280, rail: true }]) {
    test(`${width}px, 레일 ${rail ? '펼침' : '접힘'} — 도움말을 열었다 닫으면 상단 단추가 헤더에서 가운데로 돌아온다`, async ({ authenticatedPage: page }) => {
      if (rail) await page.addInitScript(() => localStorage.setItem('app-rail-expanded', 'true'))
      await gotoCalendar(page, width)
      expect((await expectTitleShown(page, '2026년 12월', true)).chip.docked, '열기 전 헤더 넣기').toBe(false)
      await openHelpPanel(page)
      expect((await measureSettled(page, '2026년 12월')).chip.docked, '열린 동안 헤더 넣기').toBe(true)
      await page.getByTestId('help-toggle').click()
      await expect(page.getByTestId('help-panel')).toBeHidden()
      expect((await expectTitleShown(page, '2026년 12월', true)).chip.docked, '닫은 뒤 헤더 넣기').toBe(false)
    })
  }
})
