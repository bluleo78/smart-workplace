// 홈 「활동 피드」 행 배치(WP-3530) — 좁은 폭에서 행위자 이름·변경 문구가 낱말 중간에서 꺾이지 않고 긴 이슈 제목만 잘린다.
import type { Page } from '@playwright/test'

import type { DashboardLayout } from '../../src/types/dashboard'
import type { ActivityEntry } from '../../src/types/home'
import { mockApi } from '../fixtures/api-mock'
import { expect, test } from '../fixtures/auth.fixture'
import { expectInside } from '../fixtures/layout'
import { measureBox } from '../fixtures/wait'

const TITLE =
  '1024px 창에서 AI 옆 패널을 열면 Microsoft 365 라이브러리 화면 머리 줄의 「SharePoint에서 열기」 단추 끝이 잘리고 가로로 넘친다'

/** 활동 항목 — 배치에 영향을 주는 필드만 바꿔 쓴다. */
function entry(id: number, over: Partial<ActivityEntry>): ActivityEntry {
  return {
    id,
    issueId: id,
    projectKey: 'WP',
    issueNumber: id,
    issueTitle: TITLE,
    actorId: 2,
    actorName: 'Work Loop Admin',
    actorKind: 'HUMAN',
    eventType: 'PRIORITY_CHANGED',
    createdAt: '2026-06-16T00:00:00Z',
    ...over,
  }
}

const ITEMS = [
  entry(1, {}),
  entry(2, { actorKind: 'AGENT', eventType: 'AGENT_WORK_CANCELED' }),
]

/** 활동 위젯 하나만 둔 홈을 연다 — 뷰포트는 부르는 쪽이 먼저 정한다. */
async function openActivity(page: Page, items: ActivityEntry[]) {
  const layout: DashboardLayout = {
    widgets: [{ id: 'activity', type: 'activity', count: 5, hidden: false }],
    version: 0,
  }
  await mockApi(page, 'GET', '/api/v1/me/dashboard', layout)
  await mockApi(page, 'GET', '/api/v1/me/activity', { items, nextCursor: null })
  await page.goto('/')
  await expect(page.getByTestId('activity-items').getByRole('listitem')).toHaveCount(items.length)
}

/** 요소 높이가 line-height 의 1.5배 미만인지(=한 줄) 판정할 비율. */
const lineRatio = (el: Element) => el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight)

/** 상자의 세로 중심 — 같은 줄인지 견줄 때 쓴다. */
const centerY = (box: { y: number; height: number }) => box.y + box.height / 2

test('1024px — 이름·변경 문구는 한 줄이고 긴 제목만 줄임표로 잘린다 (WP-3530)', { tag: '@layout' }, async ({
  authenticatedPage: page,
}) => {
  await page.setViewportSize({ width: 1024, height: 800 })
  await openActivity(page, ITEMS)
  const list = page.getByTestId('activity-items')
  await expect(list.getByTestId('activity-actor')).toHaveCount(2)
  await expect(list.getByTestId('activity-phrase')).toHaveCount(2)
  await expect(list.getByRole('link')).toHaveCount(2)
  await expect(async () => {
    for (const testId of ['activity-actor', 'activity-phrase']) {
      for (const el of await list.getByTestId(testId).all()) {
        expect(await el.evaluate(lineRatio), testId).toBeLessThan(1.5)
      }
    }
    // 이름은 truncate 라 높이만으로는 잘림을 못 본다 — 평범한 이름은 온전히 보여야 한다.
    for (const actor of await list.getByTestId('activity-actor').all()) {
      expect(await actor.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    }
    for (const link of await list.getByRole('link').all()) {
      const size = await link.evaluate((el) => ({ client: el.clientWidth, scroll: el.scrollWidth }))
      expect(size.client).toBeGreaterThanOrEqual(120)
      expect(size.scroll).toBeGreaterThan(size.client)
    }
    expect(await list.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
  }).toPass()
})

test('1440px — 이름·문구는 같은 줄이고 제목 자리가 좁은 행만 제목이 다음 줄 전체를 쓴다 (WP-3530)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
  await page.setViewportSize({ width: 1440, height: 800 })
  await openActivity(page, ITEMS)
  const rows = page.getByTestId('activity-items').getByRole('listitem')
  await expect(async () => {
    // 모든 행에서 이름·문구는 같은 줄이다. 제목은 같은 줄이거나, 남는 폭이 128px 보다 좁은 행(AI 배지 + 긴 문구)은 다음 줄 전체를 쓴다.
    for (const [index, row] of (await rows.all()).entries()) {
      const actor = await measureBox(row.getByTestId('activity-actor'), '이름')
      const phrase = await measureBox(row.getByTestId('activity-phrase'), '문구')
      const link = await measureBox(row.getByRole('link'), '제목')
      expect(Math.abs(centerY(actor) - centerY(phrase))).toBeLessThanOrEqual(4)
      const sameLine = Math.abs(centerY(phrase) - centerY(link)) <= 4
      // 문구 뒤에 남는 폭(간격 8px 제외)에 제목(글자 폭, 최대 128px)이 들어가면 한 줄, 아니면 제목이 다음 줄 전체를 쓴다.
      const needed = Math.min(128, await row.getByRole('link').evaluate((el) => el.scrollWidth))
      const rowBox = await measureBox(row, '행')
      const remaining = rowBox.x + rowBox.width - (phrase.x + phrase.width) - 8
      expect(sameLine, `${index + 1}번째 행(남는 폭 ${Math.round(remaining)}px)`).toBe(remaining >= needed)
      if (!sameLine) expect(link.width).toBeGreaterThanOrEqual(rowBox.width - 1)
      // 첫 행(사람·짧은 문구)은 한 줄이어야 한다.
      if (index === 0) expect(sameLine).toBe(true)
    }
  }).toPass()
})

test('1024px — 남는 폭에 들어가는 짧은 제목은 다음 줄로 내리지 않는다 (WP-3530)', { tag: '@layout' }, async ({
  authenticatedPage: page,
}) => {
  // 남는 폭이 128px 보다 좁아도 제목(약 75px)이 들어가면 같은 줄이어야 한다.
  await page.setViewportSize({ width: 1024, height: 800 })
  await openActivity(page, [entry(1, { actorName: '김지은', issueTitle: '로그인 오류' })])
  const row = page.getByTestId('activity-items').getByRole('listitem').first()
  await expect(async () => {
    const phrase = await measureBox(row.getByTestId('activity-phrase'), '문구')
    const link = await measureBox(row.getByRole('link'), '제목')
    expect(Math.abs(centerY(phrase) - centerY(link))).toBeLessThanOrEqual(4)
    expect(await row.getByRole('link').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
  }).toPass()
})

test('1024px — 아주 긴 이름은 잘리고 위젯을 넘지 않으며 호버로 전체를 읽는다 (WP-3530)', { tag: '@layout' }, async ({
  authenticatedPage: page,
}) => {
  // 정확히 80자 — 위젯 폭을 넘기는 이름의 잘림·행 넘침을 본다.
  const actorName = 'Very Long Agent Display Name For The Release Automation Work Loop Administrators'
  await page.setViewportSize({ width: 1024, height: 800 })
  await openActivity(page, [entry(1, { actorName, actorKind: 'AGENT' })])
  const list = page.getByTestId('activity-items')
  const row = list.getByRole('listitem').first()
  const actor = row.getByTestId('activity-actor')
  const link = row.getByRole('link')
  await expect(actor).toHaveAttribute('title', actorName)
  await expect(async () => {
    expect(await actor.evaluate(lineRatio)).toBeLessThan(1.5)
    expect(await actor.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeGreaterThan(0)
    // 행(li) 자체는 가로로 넘치지 않아야 한다.
    expect(await row.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
    // 이름은 행 안에 있다.
    await expectInside(actor, row)
    const name = await measureBox(actor, '이름')
    // AI 배지는 이름과 떨어져 홀로 남지 않는다.
    const badge = await measureBox(row.getByText('AI', { exact: true }), 'AI 배지')
    expect(Math.abs(centerY(badge) - centerY(name))).toBeLessThanOrEqual(4)
    // 긴 이름이 있어도 제목 링크는 최소 120px 를 유지한다.
    expect((await measureBox(link, '제목')).width).toBeGreaterThanOrEqual(120)
  }).toPass()
})

test('1440px — 짧은 제목 오른쪽 빈 곳은 링크가 아니다 (WP-3530)', { tag: '@layout' }, async ({
  authenticatedPage: page,
}) => {
  await page.setViewportSize({ width: 1440, height: 800 })
  await openActivity(page, [entry(1, { actorName: '김지은', issueTitle: '로그인 오류' })])
  const row = page.getByTestId('activity-items').getByRole('listitem').first()
  await expect(async () => {
    const rowBox = await measureBox(row, '행')
    const link = await measureBox(row.getByRole('link'), '제목')
    // 링크는 글자 폭까지만 — 행 오른쪽 끝까지 늘어나지 않는다.
    expect(rowBox.x + rowBox.width - (link.x + link.width)).toBeGreaterThan(20)
    expect(link.width).toBeLessThan(128)
  }).toPass()
})
