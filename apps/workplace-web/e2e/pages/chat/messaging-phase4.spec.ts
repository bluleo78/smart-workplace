// messaging Phase 4 E2E — 멘션 전송 · 인라인 수정/삭제 · 사이드바 unread 배지.
// 백엔드 없이 page.route() 로 모든 API 모킹. 컴포저는 contenteditable(RichInput/TipTap).
// 남은 테스트는 삭제 실행 취소 알림의 호버·스와이프·알림 스택 같은 실제 입력·겹침이다(@input·@layout).
// 멘션 전송 payload·수정됨/삭제됨·삭제 뒤 행 포커스·수정 실패 뒤 재시도·모두 지우면 저장 비활성·4000자 카운터는 vitest 로 옮겼다(WP-2433): src/pages/chat/messageList.test.tsx.
// 삭제 실행 취소와 읽음 이벤트로 사라지는 미읽음 배지는 vitest 로 옮겼다(WP-984): src/pages/chat/messageList.test.tsx · realtime.test.tsx.
import type { Page } from '@playwright/test'

import {
  createChannel,
  createChannelMember,
  createMessage,
} from '../../factories/messaging.factory'
import { dropToastPassthrough, expect, test } from '../../fixtures/auth.fixture'
import { pauseClockAhead } from '../../fixtures/clock'
import { trackRequests } from '../../fixtures/requests'
import { expectStays, stableBox } from '../../fixtures/wait'
import { UNDO_DELETE_DELAY_MS } from '../../../src/lib/deleteWithUndo'

// auth.fixture 의 createUser() 기본 id = 1 → "본인" 메시지 판정 기준.
const ME_ID = 1

// 채널 사이드바 목록 stub. ChatModuleLayout 이 항상 부른다.
// SSE 스트림은 덮지 않고 auth.fixture 의 열린 스트림을 쓴다(WP-1866).
// channels 는 호출자가 더 구체적으로 다시 등록할 수 있게 인자로 받는다.
async function stubChannelsList(page: Page, channels: ReturnType<typeof createChannel>[]) {
  await page.route(
    (url) => url.pathname === '/api/v1/messaging/channels',
    (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify(channels),
          })
        : route.fallback(),
  )
}

async function stubDmsList(page: Page) {
  await page.route(
    (url) => url.pathname === '/api/v1/messaging/dms',
    (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) })
        : route.fallback(),
  )
}

// 채널 상세(헤더) GET stub.
async function stubChannelDetail(page: Page, channel: ReturnType<typeof createChannel>) {
  await page.route(
    (url) => url.pathname === `/api/v1/messaging/channels/${channel.id}`,
    (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(channel) })
        : route.fallback(),
  )
}

// 채널 멤버 GET stub — @멘션 후보.
async function stubMembers(
  page: Page,
  channelId: number,
  members: ReturnType<typeof createChannelMember>[],
) {
  await page.route(
    (url) => url.pathname === `/api/v1/messaging/channels/${channelId}/members`,
    (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(members) })
        : route.fallback(),
  )
}

// 메시지 히스토리 GET stub.
async function stubMessages(
  page: Page,
  channelId: number,
  items: ReturnType<typeof createMessage>[],
) {
  await page.route(
    (url) => url.pathname === `/api/v1/messaging/channels/${channelId}/messages`,
    (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ items, nextCursor: null, hasMore: false }),
          })
        : route.fallback(),
  )
}

// WP-238 Undo 토스트 테스트 공용 셋업 — 본인 메시지 1건 채널을 띄우고 DELETE 는 204 로 응답한다.
// 가상 시계를 goto 전에 설치해 토스트 카운트다운을 시계로 넘긴다.
async function setupUndoChannel(page: Page, channelId: number, msgId: number) {
  const channel = createChannel({ id: channelId, name: 'Undo채널', member: true })
  await stubChannelsList(page, [channel])
  await stubDmsList(page)
  await stubChannelDetail(page, channel)
  await stubMembers(page, channelId, [createChannelMember({ userId: ME_ID, name: '나' })])
  // 목록 스텁은 요청 시점에 이 배열을 직렬화한다 — DELETE 가 배열도 삭제됨으로 바꿔, 삭제 뒤 목록 재조회가 원본을 되살리지 않게 한다(WP-85 와 같은 이유).
  const messages = [
    createMessage({ id: msgId, channelId, authorId: ME_ID, authorName: '나', body: '살아남을 메시지' }),
  ]
  await stubMessages(page, channelId, messages)
  await page.route(
    (url) => url.pathname === `/api/v1/messaging/messages/${msgId}`,
    (route) => {
      if (route.request().method() !== 'DELETE') return route.fallback()
      messages[0] = { ...messages[0], deleted: true }
      return route.fulfill({ status: 204 })
    },
  )
  await page.clock.install()
  await page.goto(`/chat/channels/${channelId}`)
  await expect(page.getByTestId(`message-body-${msgId}`)).toHaveText('살아남을 메시지')
  return msgId
}

// 메시지 툴바는 group-hover 로만 보여 hover+click 을 한 단위로 재시도한다.
async function clickDelete(page: Page, msgId: number) {
  await expect(async () => {
    await page.getByTestId(`message-${msgId}`).hover()
    await page.getByTestId(`message-delete-${msgId}`).click({ timeout: 2000 })
  }).toPass()
  await expect(page.getByText('메시지를 삭제했습니다')).toBeVisible()
}

// WP-2084 — 앞에 단추 없는 알림(수정 실패 에러), 그 뒤에 실행 취소 알림이 쌓인 스택을 만든다.
// 본인 메시지 2건: 앞 건을 지워 실행 취소 알림을, 뒤 건을 수정해 PATCH 500 에러 알림(단추 없음)을 띄운다. 가상 시계로 알림이 자동으로 사라지지 않게 한다.
async function setupUndoBehindErrorToast(page: Page, channelId: number, deleteId: number, editId: number) {
  const channel = createChannel({ id: channelId, name: '알림스택채널', member: true })
  await stubChannelsList(page, [channel])
  await stubDmsList(page)
  await stubChannelDetail(page, channel)
  await stubMembers(page, channelId, [createChannelMember({ userId: ME_ID, name: '나' })])
  const messages = [
    createMessage({ id: deleteId, channelId, authorId: ME_ID, authorName: '나', body: '지울 메시지' }),
    createMessage({ id: editId, channelId, authorId: ME_ID, authorName: '나', body: '고칠 메시지' }),
  ]
  await stubMessages(page, channelId, messages)
  // 실제 삭제 요청 수 — 실행 취소가 눌렸으면 실행 취소 창이 지나도 0 이다(눌리지 않았으면 1).
  const deletes = trackRequests(page, 'DELETE', `/api/v1/messaging/messages/${deleteId}`)
  await page.route(
    (url) => url.pathname === `/api/v1/messaging/messages/${deleteId}`,
    (route) => (route.request().method() === 'DELETE' ? route.fulfill({ status: 204 }) : route.fallback()),
  )
  await page.route(
    (url) => url.pathname === `/api/v1/messaging/messages/${editId}`,
    (route) =>
      route.request().method() === 'PATCH'
        ? route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ message: '수정 서버 오류' }) })
        : route.fallback(),
  )
  await page.clock.install()
  await page.goto(`/chat/channels/${channelId}`)
  await expect(page.getByTestId(`message-body-${editId}`)).toHaveText('고칠 메시지')
  // 지우기 → 실행 취소 알림(단추 있음) → 수정 저장 실패 → 에러 알림(단추 없음)이 맨 앞.
  await page.getByTestId(`message-delete-${deleteId}`).focus()
  await page.keyboard.press('Enter')
  await expect(page.getByText('메시지를 삭제했습니다')).toBeVisible()
  await page.getByTestId(`message-edit-${editId}`).focus()
  await page.keyboard.press('Enter')
  const editor = page.getByTestId(`message-editor-input-${editId}`)
  await editor.click()
  await page.keyboard.type('_수정')
  await page.getByTestId(`message-editor-save-${editId}`).focus()
  await page.keyboard.press('Enter')
  await expect(page.getByText('수정 서버 오류')).toBeVisible()
  // 앱 CSS 만 보려고 픽스처의 에러 알림 통과 규칙을 걷어낸다.
  await dropToastPassthrough(page)
  const front = page.locator('[data-sonner-toast][data-front="true"]')
  await expect(front).toContainText('수정 서버 오류')
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(2)
  return { deletes }
}

test.describe('messaging Phase 4 — 멘션·수정/삭제·unread', () => {
  // WP-238 — 삭제 시점은 토스트가 정한다. 토스트에 마우스를 올려 카운트다운이 멈춘 동안에는 지연 시간이 지나도
  // 삭제하지 않고, 그 뒤에 누른 '실행 취소'도 실제로 반영된다(예전엔 독립 타이머가 먼저 DELETE 를 보내 버렸다).
  test('토스트에 마우스를 올려 둔 동안엔 삭제되지 않고 실행 취소가 반영된다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    const MSG_ID = await setupUndoChannel(page, 210, 851)
    const deletes = trackRequests(page, 'DELETE', `/api/v1/messaging/messages/${MSG_ID}`)
    await clickDelete(page, MSG_ID)

    const undoToast = page.getByText('메시지를 삭제했습니다')
    await undoToast.hover()
    await page.clock.runFor(UNDO_DELETE_DELAY_MS * 2)
    await expect(undoToast).toBeVisible()
    await expectStays(page, deletes.count, 0, { ms: 200 })

    await page.getByRole('button', { name: '실행 취소' }).click()
    await expect(undoToast).toBeHidden()
    await page.mouse.move(0, 0)
    await page.clock.runFor(UNDO_DELETE_DELAY_MS * 2)
    await expectStays(page, deletes.count, 0, { ms: 200 })
    await expect(page.getByTestId(`message-body-${MSG_ID}`)).toHaveText('살아남을 메시지')
  })

  // WP-2084 — 단추 없는 앞 알림 뒤에 실행 취소 알림이 쌓여도, 스택을 펼치면(Alt+T) 보이는 알림이 모두 포인터를 받아
  // 알림 사이로 마우스를 옮겨도 접혔다 펴졌다 깜빡이지 않는다(예전엔 앞 알림이 통과라 ol 을 벗어나 곧바로 접혔다).
  test('단추 없는 알림 뒤에 실행 취소 알림이 있어도 펼친 스택은 호버로 접히지 않는다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await setupUndoBehindErrorToast(page, 220, 861, 862)
    const toasts = page.locator('[data-sonner-toast]')
    const back = page.locator('[data-sonner-toast][data-front="false"]')
    const front = page.locator('[data-sonner-toast][data-front="true"]')

    // 접힌 상태에선 둘 다 마우스를 받지 않는다 — 호버로는 펼칠 수 없어 Alt+T(키보드 펼치기)로 펼친다.
    await expect(toasts.first()).toHaveAttribute('data-expanded', 'false')
    await page.keyboard.press('Alt+T')
    await expect(front).toHaveAttribute('data-expanded', 'true')
    await expect(back).toHaveAttribute('data-expanded', 'true')

    // 펼친 스택에서 뒤 알림 → 앞 알림으로 마우스를 옮긴다 — 둘 다 포인터를 받으니 토스터 밖으로 나가지 않는다.
    const backBox = await stableBox(back)
    await page.mouse.move(backBox.x + 4, backBox.y + backBox.height / 2)
    const frontBox = await stableBox(front)
    await page.mouse.move(frontBox.x + 4, frontBox.y + frontBox.height / 2, { steps: 4 })
    // 약 1초 동안 펼침이 유지돼야 한다(expectStays 가 폴링 — 가상 시계와 무관하게 실제 시간으로 지켜본다).
    await expectStays(
      page,
      async () => [await front.getAttribute('data-expanded'), await back.getAttribute('data-expanded')],
      ['true', 'true'],
      { ms: 1000 },
    )
  })

  // WP-2084 — 앞 알림 뒤에 접힌 실행 취소 알림이 아래 페이지 클릭을 삼키지 않는다. 앞 알림 중앙에 놓은 페이지 단추를 실제로 눌러
  // 클릭이 그 단추에 닿고 실행 취소는 눌리지 않았는지(삭제가 취소되지 않음) 본다.
  test('접힌 뒤 실행 취소 알림은 앞 알림 아래 페이지 클릭을 삼키지 않는다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    const { deletes } = await setupUndoBehindErrorToast(page, 221, 863, 864)
    const front = page.locator('[data-sonner-toast][data-front="true"]')
    const back = page.locator('[data-sonner-toast][data-front="false"]')
    await expect(back).toHaveAttribute('data-expanded', 'false')
    const box = await stableBox(front)
    const cx = box.x + box.width / 2
    const cy = box.y + box.height / 2

    // 앞 알림 중앙 바로 아래에 페이지 단추를 심는다(알림 층 z-85 보다 낮게). 접힌 뒤 알림도 이 점을 덮고 있다.
    await page.evaluate(([x, y]) => {
      const btn = document.createElement('button')
      btn.setAttribute('data-testid', 'under-toast')
      btn.textContent = '아래 단추'
      btn.style.cssText = `position:fixed;left:${x - 40}px;top:${y - 15}px;width:80px;height:30px;z-index:10`
      btn.addEventListener('click', () => btn.setAttribute('data-clicked', 'yes'))
      document.body.appendChild(btn)
    }, [cx, cy] as const)

    await page.mouse.click(cx, cy)
    await expect(page.getByTestId('under-toast')).toHaveAttribute('data-clicked', 'yes')
    // 실행 취소가 눌렸다면 지우기 알림이 닫힌다(Sonner 가 data-removed 를 달고 200ms 뒤 걷는다). 가상 시계라 걷히는 시점이 오지 않아
    // 「보이는지」만 보면 늘 통과하므로, 시계를 흘려 보낸 뒤에도 알림 2개가 그대로고 닫힘 표시가 없는지 본다.
    await page.clock.runFor(1000)
    await expect(page.locator('[data-sonner-toast]')).toHaveCount(2)
    await expect(page.locator('[data-sonner-toast][data-removed="true"]')).toHaveCount(0)
    await expect(page.getByText('메시지를 삭제했습니다')).toBeVisible()
    // 실제로 되돌아가지 않았는지 — 실행 취소 창이 지나면 삭제 요청이 한 번 나가야 한다(실행 취소가 눌렸으면 0 이라 실패한다).
    // 앞 알림이 닫혀 실행 취소 알림이 앞으로 오면 그 자리의 포인터가 호버로 타이머를 멈추므로 먼저 포인터를 치운다.
    await page.mouse.move(2, 2)
    await page.clock.runFor(UNDO_DELETE_DELAY_MS * 2)
    await deletes.waitFor(1)
    await expectStays(page, deletes.count, 1, { ms: 200 })
  })

  // WP-238 — 토스트를 밀어서 닫으면 '취소 안 함'으로 보고 지연 시간을 기다리지 않고 바로 삭제한다.
  test('토스트를 밀어서 닫으면 바로 삭제된다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    const MSG_ID = await setupUndoChannel(page, 211, 852)
    const deletes = trackRequests(page, 'DELETE', `/api/v1/messaging/messages/${MSG_ID}`)
    await clickDelete(page, MSG_ID)

    // 시계를 멈춰 지연 시간이 흐르지 않게 한다(토스트 5초 안쪽) — 삭제가 일어난다면 스와이프 때문이다.
    await pauseClockAhead(page, 500)
    const undoToast = page.getByText('메시지를 삭제했습니다')
    // 멈춘 시점에 아직 토스트가 떠 있고 삭제 요청이 나가지 않았어야 아래 스와이프 검증이 의미가 있다.
    await expect(undoToast).toBeVisible()
    expect(deletes.count()).toBe(0)
    // 글자 위에서 끌면 텍스트가 선택되고, Sonner 는 선택 중엔 스와이프를 무시한다 → 토스트 왼쪽 여백에서 시작한다.
    const box = await stableBox(page.locator('[data-sonner-toast]'))
    await page.mouse.move(box.x + 4, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + 120, box.y + box.height / 2, { steps: 8 })
    await page.mouse.up()

    await deletes.waitFor()
    expect(deletes.count()).toBe(1)
    // 토스트 퇴장 애니메이션(Sonner 내부 타이머)만 넘긴다.
    await page.clock.runFor(500)
    await expect(undoToast).toBeHidden()
  })
})
