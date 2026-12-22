// 메시지 목록 키보드 이동(WP-3165) — 실제 Tab 순서·스크롤 영역·호버 카드·키 반복은 브라우저만 판정한다(@input).
// tabindex·role 규칙 자체는 vitest(src/components/chat/messageListRoving.test.tsx)가 지킨다.
import type { Locator, Page } from '@playwright/test'

import {
  createChannel,
  createChannelMember,
  createMessage,
  createReaction,
} from '../../factories/messaging.factory'
import { mockApi } from '../../fixtures/api-mock'
import { expect, test } from '../../fixtures/auth.fixture'
import { trackRequests } from '../../fixtures/requests'
import { expectStays } from '../../fixtures/wait'

const CHANNEL_ID = 3165
const MY_ID = 1
const CODE_ID = 22
const REACTION_ID = 21

// 두 날짜에 걸친 24건 — 12 와 13 사이에 날짜 구분선. 3의 배수는 본인 글, 22 는 가로로 넘치는 코드 블록.
const messages = Array.from({ length: 24 }, (_, index) => {
  const id = index + 1
  const mine = id % 3 === 0
  let body = `메시지 ${id}`
  if (id === 23 || id === 24) body = `메시지 ${id} https://example.com/${id}`
  if (id === CODE_ID) body = `\`\`\`\nconst longLine = '${'abcdefgh '.repeat(60)}'\n\`\`\``
  return createMessage({
    id,
    channelId: CHANNEL_ID,
    authorId: mine ? MY_ID : 2,
    authorName: mine ? '테스트 사용자' : '동료',
    body,
    createdAt: `2026-06-0${id <= 12 ? 1 : 2}T03:${String(id).padStart(2, '0')}:00Z`,
    reactions: id === REACTION_ID ? [createReaction()] : [],
    replyCount: id === 19 || id === 20 ? 3 : 0,
  })
})

/** 스레드 부모(19·20)의 답글 3건 — id 는 부모별로 겹치지 않게. */
const repliesOf = (parentId: number) =>
  [1, 2, 3].map((n) =>
    createMessage({
      id: parentId * 100 + n,
      channelId: CHANNEL_ID,
      parentMessageId: parentId,
      authorId: 2,
      authorName: '동료',
      body: `답글 ${parentId}-${n}`,
      createdAt: `2026-06-02T04:0${n}:00Z`,
    }),
  )

const pageOf = (items: unknown[]) => ({ items, nextCursor: null, hasMore: false })

async function openChannel(page: Page) {
  // 다 읽은 채널 — 목록 위 캐치업 카드의 단추가 Tab 순서에 끼지 않게.
  const channel = createChannel({ id: CHANNEL_ID, name: '키보드', memberCount: 2, lastReadMessageId: 24 })
  const base = `/api/v1/messaging/channels/${CHANNEL_ID}`
  await mockApi(page, 'GET', '/api/v1/messaging/channels', [channel])
  await mockApi(page, 'GET', '/api/v1/messaging/dms', [])
  await mockApi(page, 'GET', base, channel)
  await mockApi(page, 'GET', `${base}/members`, [
    createChannelMember({ userId: MY_ID }),
    createChannelMember({ userId: 2, name: '동료' }),
  ])
  // 서버처럼 채널 메시지는 최신이 앞(DESC), 스레드 답글은 오래된 것이 앞(ASC).
  await mockApi(page, 'GET', `${base}/messages`, pageOf([...messages].reverse()))
  await mockApi(page, 'POST', `${base}/read`, {})
  for (const parentId of [19, 20]) {
    await mockApi(page, 'GET', `/api/v1/messaging/messages/${parentId}/replies`, pageOf(repliesOf(parentId)))
  }
  await page.goto(`/chat/channels/${CHANNEL_ID}`)
  await expect(row(page, 24)).toHaveAttribute('tabindex', '0')
  await expect(row(page, 1)).toBeAttached()
  await expect(editor(page)).toBeVisible()
}

const column = (page: Page) => page.getByTestId('channel-column')
const list = (page: Page) => column(page).getByTestId('message-list')
const row = (page: Page, id: number) => list(page).getByTestId(`message-${id}`)
const composer = (page: Page) => column(page).getByTestId('message-composer')
const editor = (page: Page) => composer(page).locator('[contenteditable="true"]')

/** 초점이 영역 안에 있는가. */
const hasFocusWithin = (area: Locator) => area.evaluate((el) => el.contains(document.activeElement))

/** 마지막 행에 키보드 초점을 둔다 — 작성기에서 Shift+Tab 으로 정지점 행에 든 뒤 End. */
async function focusLastRow(page: Page) {
  await editor(page).focus()
  const onRow = () => list(page).evaluate(() => !!document.activeElement?.hasAttribute('data-message-id'))
  for (let i = 0; i < 5 && !(await onRow()); i++) await page.keyboard.press('Shift+Tab')
  expect(await onRow()).toBe(true)
  await page.keyboard.press('End')
  await expect(row(page, 24)).toBeFocused()
}

/** 마지막 행에서 위로 옮겨 id 행에 초점을 둔다. */
async function focusRowByKeys(page: Page, id: number) {
  await focusLastRow(page)
  for (let i = 24; i > id; i--) await page.keyboard.press('ArrowUp')
  await expect(row(page, id)).toBeFocused()
}

test.describe('메시지 목록 키보드 이동', { tag: '@input' }, () => {
  test('채널 머리에서 Tab 으로 마지막 행에 들고, 한 번 더 누르면 작성기', async ({ authenticatedPage: page }) => {
    await openChannel(page)
    await page.getByTestId('channel-members-btn').focus()
    let tabs = 0
    while (tabs < 5 && !(await row(page, 24).evaluate((el) => el === document.activeElement))) {
      await page.keyboard.press('Tab')
      tabs++
    }
    await expect(row(page, 24)).toBeFocused()
    await page.keyboard.press('Tab')
    tabs++
    expect(await hasFocusWithin(composer(page))).toBe(true)
    expect(tabs).toBeLessThanOrEqual(5)
  })

  test('↑↓·Home·End 로 옮기고 끝에서 멈추며 날짜 구분선은 건너뛴다', async ({ authenticatedPage: page }) => {
    await openChannel(page)
    await focusLastRow(page)
    await page.keyboard.press('ArrowDown')
    await expect(row(page, 24)).toBeFocused()
    await page.keyboard.press('Home')
    await expect(row(page, 1)).toBeFocused()
    await expect(row(page, 1)).toBeInViewport()
    await page.keyboard.press('ArrowUp')
    await expect(row(page, 1)).toBeFocused()
    for (let i = 1; i < 12; i++) await page.keyboard.press('ArrowDown')
    await expect(row(page, 12)).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(row(page, 13)).toBeFocused()
    await page.keyboard.press('ArrowUp')
    await expect(row(page, 12)).toBeFocused()
    await page.keyboard.press('End')
    await expect(row(page, 24)).toBeFocused()
    await expect(row(page, 24)).toBeInViewport()
  })

  test('초점 행의 도구 줄이 보인다', async ({ authenticatedPage: page }) => {
    await openChannel(page)
    // 호버로 보이는 것이 아니게 마우스를 목록 밖에 둔다.
    await page.mouse.move(0, 0)
    await focusLastRow(page)
    await expect(row(page, 24).getByTestId('message-toolbar-24')).toHaveCSS('opacity', '1')
    await page.keyboard.press('ArrowUp')
    await expect(row(page, 23).getByTestId('message-toolbar-23')).toHaveCSS('opacity', '1')
    await expect(row(page, 24).getByTestId('message-toolbar-24')).toHaveCSS('opacity', '0')
  })

  test('Enter 로 행 안을 돌고 마지막에서 Tab 은 작성기, Esc 는 행으로', async ({ authenticatedPage: page }) => {
    await openChannel(page)
    await focusRowByKeys(page, 23)
    await page.keyboard.press('Enter')
    expect(await hasFocusWithin(row(page, 23))).toBe(true)
    await expect(row(page, 23)).not.toBeFocused()
    await page.keyboard.press('Escape')
    await expect(row(page, 23)).toBeFocused()

    await page.keyboard.press('Enter')
    let tabs = 0
    while (tabs < 20 && (await hasFocusWithin(row(page, 23)))) {
      await page.keyboard.press('Tab')
      tabs++
    }
    expect(tabs).toBeGreaterThan(1)
    // 다른 행(24)의 요소를 거치지 않고 작성기로 간다.
    expect(await hasFocusWithin(composer(page))).toBe(true)
  })

  test('작성기에서 Shift+Tab 은 마지막으로 둔 행, 행에서 Shift+Tab 은 목록 앞', async ({ authenticatedPage: page }) => {
    await openChannel(page)
    await focusRowByKeys(page, 17)
    await page.keyboard.press('Tab')
    expect(await hasFocusWithin(composer(page))).toBe(true)
    await page.keyboard.press('Shift+Tab')
    await expect(row(page, 17)).toBeFocused()
    await page.keyboard.press('Shift+Tab')
    expect(await hasFocusWithin(list(page))).toBe(false)
  })

  test('가로로 넘치는 코드 블록은 Tab 정지점이 아니고, Enter 로 들어가면 닿는다', async ({ authenticatedPage: page }) => {
    await openChannel(page)
    const pre = row(page, CODE_ID).locator('pre')
    expect(await pre.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true)

    for (const id of [CODE_ID, CODE_ID - 1]) {
      await focusRowByKeys(page, id)
      await page.keyboard.press('Tab')
      expect(await hasFocusWithin(composer(page))).toBe(true)
    }

    await focusRowByKeys(page, CODE_ID)
    await page.keyboard.press('Enter')
    let found = false
    for (let i = 0; i < 10 && !found; i++) {
      found = await pre.evaluate((el) => el === document.activeElement)
      if (!found) await page.keyboard.press('Tab')
    }
    expect(found).toBe(true)
    await page.keyboard.press('Escape')
    await expect(row(page, CODE_ID)).toBeFocused()
  })

  test('Enter 로 들어가 지워도 초점이 그 행에 남는다', async ({ authenticatedPage: page }) => {
    await page.clock.install()
    await openChannel(page)
    await mockApi(page, 'DELETE', '/api/v1/messaging/messages/24', {})
    await focusLastRow(page)
    await page.keyboard.press('Enter')
    const remove = row(page, 24).getByTestId('message-delete-24')
    for (let i = 0; i < 10; i++) {
      if (await remove.evaluate((el) => el === document.activeElement)) break
      await page.keyboard.press('Tab')
    }
    await expect(remove).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(page.getByText('메시지를 삭제했습니다')).toBeVisible()
    await page.clock.runFor(6000)
    await expect(row(page, 24)).toContainText('(삭제됨)')
    await expect(row(page, 24)).toBeFocused()
    await page.keyboard.press('ArrowUp')
    await expect(row(page, 23)).toBeFocused()
  })

  test('행 본문을 클릭해도 행이 초점을 갖지 않는다', async ({ authenticatedPage: page }) => {
    await openChannel(page)
    const body = row(page, 24).getByTestId('message-body-24')
    await body.click({ position: { x: 16, y: 10 } })
    await expect(row(page, 24)).not.toBeFocused()
    await expect(row(page, 24)).toHaveAttribute('tabindex', '0')

    // 행 안에 초점이 있던 중 본문 클릭.
    await focusLastRow(page)
    await page.keyboard.press('Enter')
    await body.click({ position: { x: 16, y: 10 } })
    await expect(row(page, 24)).not.toBeFocused()

    // 코드 블록을 클릭해도 행에 초점이 남지 않는다.
    const pre = row(page, CODE_ID).locator('pre')
    await pre.click({ position: { x: 10, y: 10 } })
    await expect(row(page, CODE_ID)).not.toBeFocused()
    expect(await hasFocusWithin(row(page, CODE_ID))).toBe(false)

    // 다른 행의 안쪽 단추에 초점이 있을 때 코드 블록을 눌러도 코드 행은 초점을 받지 않는다.
    await focusLastRow(page)
    await page.keyboard.press('Enter')
    await pre.click({ position: { x: 10, y: 10 } })
    expect(await hasFocusWithin(row(page, CODE_ID))).toBe(false)
  })

  test('이모지 팝오버에서 Esc 는 팝오버만 닫고, 다음 Esc 에 행으로', async ({ authenticatedPage: page }) => {
    await openChannel(page)
    await focusLastRow(page)
    await page.keyboard.press('Enter')
    const trigger = row(page, 24).getByRole('button', { name: '이모지 추가' })
    for (let i = 0; i < 10; i++) {
      if (await trigger.evaluate((el) => el === document.activeElement)) break
      await page.keyboard.press('Tab')
    }
    await expect(trigger).toBeFocused()
    await page.keyboard.press('Enter')
    const popover = page.getByRole('dialog', { name: '이모지 선택' })
    await expect(popover).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(popover).toBeHidden()
    await expect(trigger).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(row(page, 24)).toBeFocused()
  })

  test('반응 칩의 호버 카드가 열려 있으면 Esc 는 카드를 먼저 닫고, 다음 Esc 에 행으로', async ({
    authenticatedPage: page,
  }) => {
    await openChannel(page)
    await page.mouse.move(0, 0)
    await focusRowByKeys(page, REACTION_ID)
    await page.keyboard.press('Enter')
    const chip = row(page, REACTION_ID).getByTestId(`reaction-pill-${REACTION_ID}-👍`)
    for (let i = 0; i < 10; i++) {
      if (await chip.evaluate((el) => el === document.activeElement)) break
      await page.keyboard.press('Tab')
    }
    await expect(chip).toBeFocused()
    const card = page.locator('[data-slot="hover-card-content"]')
    await expect(card).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(card).toBeHidden()
    await expect(chip).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(row(page, REACTION_ID)).toBeFocused()
  })

  test('스레드 패널 답글에서도 ↑↓·Tab 이 되고, 스레드를 바꾸면 정지점은 마지막 답글', async ({
    authenticatedPage: page,
  }) => {
    await openChannel(page)
    const panel = page.getByTestId('thread-panel')
    const reply = (id: number) => panel.getByTestId(`message-${id}`)
    const openThread = (parentId: number) => row(page, parentId).getByTestId(`message-thread-link-${parentId}`).click()

    // 두 스레드를 먼저 한 번씩 열어 캐시를 채운다 — 전환 때 목록이 다시 마운트되지 않아야 판정이 유효하다.
    await openThread(20)
    await expect(reply(2003)).toBeVisible()
    await openThread(19)
    await expect(reply(1903)).toHaveAttribute('tabindex', '0')

    await reply(1903).focus()
    await page.keyboard.press('ArrowUp')
    await expect(reply(1902)).toBeFocused()
    await page.keyboard.press('Home')
    await expect(reply(1901)).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect(reply(1902)).toBeFocused()
    await page.keyboard.press('Tab')
    expect(await hasFocusWithin(panel.getByTestId('message-list').last())).toBe(false)
    await page.keyboard.press('Shift+Tab')
    await expect(reply(1902)).toBeFocused()

    await openThread(20)
    await expect(reply(2003)).toHaveAttribute('tabindex', '0')
    await expect(panel.getByTestId('message-list').last().locator('[data-message-id][tabindex="0"]')).toHaveCount(1)
  })

  test('수정 중 행에서 Enter 를 누른 채로 들어가도 저장되지 않는다', async ({ authenticatedPage: page }) => {
    await openChannel(page)
    const patches = trackRequests(page, 'PATCH', '/api/v1/messaging/messages/24')
    const puts = trackRequests(page, 'PUT', '/api/v1/messaging/messages/24')
    await mockApi(page, 'PATCH', '/api/v1/messaging/messages/24', messages[23])
    await mockApi(page, 'PUT', '/api/v1/messaging/messages/24', messages[23])
    await row(page, 24).hover()
    await row(page, 24).getByTestId('message-edit-24').click()
    const input = row(page, 24).getByTestId('message-editor-input-24')
    await expect(input).toBeFocused()
    await page.keyboard.press('End')
    await page.keyboard.type(' 고침')

    // 편집기에서 Shift+Tab 으로 행까지 나온다.
    for (let i = 0; i < 20; i++) {
      if (await row(page, 24).evaluate((el) => el === document.activeElement)) break
      await page.keyboard.press('Shift+Tab')
    }
    await expect(row(page, 24)).toBeFocused()

    await page.keyboard.down('Enter')
    // 들어가지 못해도 아래 「저장 0건」은 통과하므로, 편집기에 들어갔는지 먼저 확인한다.
    await expect(input).toBeFocused()
    await page.keyboard.down('Enter')
    await page.keyboard.down('Enter')
    await page.keyboard.up('Enter')
    await expectStays(page, () => patches.count() + puts.count(), 0, { ms: 500 })
    await expect(row(page, 24)).toHaveAttribute('data-editing', 'true')
  })
})
