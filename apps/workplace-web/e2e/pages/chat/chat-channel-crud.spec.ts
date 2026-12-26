// messaging 채널 상세 E2E — 실제 화면 폭에서 긴 채널명 잘림·헤더 높이, 보관 공개 채널 비멤버의 읽음 요청 부재(실제 화면에 보이는
// 메시지로만 읽음 표시가 나가 jsdom 에선 판정이 거짓으로 통과한다)만 남긴다(@layout). 백엔드 없이 page.route() 모킹.
// 채널 만들기·탐색·자물쇠·이름 변경·409·설정 권한·404·보관 툴바·삭제는 vitest 로 옮겼다(WP-984):
// src/pages/chat/channelSidebar.test.tsx · channelPage.test.tsx.
import type { Page } from '@playwright/test';

import { disableAssistant, expect, test } from '../../fixtures/auth.fixture';
import { closeHelpPanel, mockHelpBundle, openHelpPanel } from '../../fixtures/help-bundle-mock';
import type { DriveItemList } from '../../../src/types/drive';
import { createSpace } from '../../factories/drive.factory';
import { createChannel, createChannelDriveSpace, createMessage } from '../../factories/messaging.factory';
import { trackRequests } from '../../fixtures/requests';
import { expectStays, stableBox } from '../../fixtures/wait';
import { settleTopCenter } from '../layout/settle-top-center';

// 채널 상세(헤더·아카이브·404) E2E — stubChannelView 로 공통 라우트 설정.
async function stubChannelView(
  page: Page,
  channel: ReturnType<typeof createChannel>,
  status = 200,
  messages: ReturnType<typeof createMessage>[] = [],
) {
  await page.route(
    (url) => url.pathname === '/api/v1/messaging/channels',
    (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([channel]) })
        : route.fallback(),
  )
  await page.route(
    (url) => url.pathname === `/api/v1/messaging/channels/${channel.id}`,
    (route) => {
      if (route.request().method() !== 'GET') return route.fallback()
      return status === 200
        ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(channel) })
        : route.fulfill({ status, contentType: 'application/json', body: JSON.stringify({ message: '채널을 찾을 수 없습니다' }) })
    },
  )
  await page.route(
    (url) => url.pathname === `/api/v1/messaging/channels/${channel.id}/messages`,
    (route) =>
      route.request().method() === 'GET'
        ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items: messages, nextCursor: null, hasMore: false }) })
        : route.fallback(),
  )
}

// 서랍이 쓰는 파일 공간 라우트 — 채널 id 별로 공간을 하나씩 내준다.
async function stubDrawer(page: Page, channelId: number, spaceId: number) {
  const items: DriveItemList = { folders: [], files: [] }
  await page.route((u) => u.pathname === `/api/v1/messaging/channels/${channelId}/drive-space`, (r) =>
    r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(createChannelDriveSpace({ spaceId })) }))
  await page.route((u) => u.pathname === `/api/v1/drive/spaces/${spaceId}`, (r) =>
    r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(createSpace({ id: spaceId, type: 'CHANNEL', name: '공간', role: 'EDITOR' })) }))
  await page.route((u) => u.pathname === `/api/v1/drive/spaces/${spaceId}/items`, (r) =>
    r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(items) }))
}

test.describe('messaging 채널 헤더·아카이브', () => {
  // WP-621: 보관된 공개 채널은 멤버가 아니어도(나간 사람) 메시지를 읽기 전용으로 본다 — 읽음 표시 요청은 보내지 않는다(멤버 전용 API).
  test('보관된 공개 채널 비멤버 → 메시지가 보이고 입력 대신 보관 안내, 읽음 요청은 없음', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    const archived = createChannel({ id: 49, name: '보관공개', visibility: 'PUBLIC', archived: true, role: null, member: false })
    const msg = createMessage({ id: 490, channelId: 49, body: '보관 전 결정 사항' })
    await stubChannelView(page, archived, 200, [msg])
    const reads = trackRequests(page, 'POST', '/api/v1/messaging/channels/49/read')
    await page.goto('/chat/channels/49')
    await expect(page.getByTestId('message-body-490')).toHaveText('보관 전 결정 사항')
    await expect(page.getByText('이 채널은 보관되었습니다')).toBeVisible()
    await expect(page.getByTestId('message-composer-input')).toHaveCount(0)
    // 채널 파일(연동 드라이브)은 멤버 전용이라 비멤버 열람자에겐 버튼이 없다.
    await expect(page.getByTestId('channel-files-button')).toHaveCount(0)
    await expectStays(page, () => reads.count(), 0, { message: '비멤버는 읽음 표시 요청을 보내지 않는다' })
  })

  test('긴 채널명 — truncate 적용 + 헤더 높이 고정 (이슈 #797)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    // 채널명이 매우 길면 <h1> 이 줄바꿈되며 h-14 고정 높이가 깨지던 회귀(#797).
    const longName = '가'.repeat(80)
    const ch = createChannel({ id: 46, name: longName, role: 'OWNER', member: true })
    await stubChannelView(page, ch)
    await page.goto('/chat/channels/46')

    const header = page.getByTestId('channel-header')
    const title = page.getByTestId('channel-header-name')
    await expect(title).toBeVisible()

    // 헤더 컨테이너가 h-14 로 고정된 채 유지되어야 한다 — 2줄로 줄바꿈되면 clientHeight 가 56px 를 초과한다.
    await expect
      .poll(async () => header.evaluate((el) => el.clientHeight))
      .toBeLessThanOrEqual(56)

    // 제목 요소 자체는 1줄로 잘려야 한다 — scrollWidth 가 clientWidth 를 넘어서면 truncate 미적용.
    const isTruncated = await title.evaluate((el) => el.scrollWidth > el.clientWidth)
    expect(isTruncated).toBe(true)

    // hover 시 전체 이름 확인 가능하도록 title 속성 보강.
    await expect(title).toHaveAttribute('title', longName)

    // 우측 고정 그룹(멤버·파일·설정)이 여전히 헤더 안에 보여야 한다 — 두 번째 줄로 밀리지 않음.
    await expect(page.getByTestId('channel-members-btn')).toBeVisible()
    await expect(page.getByTestId('channel-files-button')).toBeVisible()
  })

  // WP-2463: 헤더의 「파일」 단추가 「설정」 단추보다 4px 낮아(28px vs 32px) 나란히 놓으면 들쭉날쭉했다.
  // WP-2850: 멤버 수 단추도 raw button 이라 26×20px 로 같은 줄 단추보다 낮고 최소 32×32 히트 영역에 미달했다.
  // 셋 다 shadcn Button size="sm"(h-8 = 32px) 이어야 한다 — 클래스 문자열이 아니라 실제 렌더 크기·세로 위치를 잰다(jsdom 은 레이아웃을 못 잰다).
  test('헤더 멤버·파일·설정 단추는 높이 32px 로 같고 위아래가 맞는다 (WP-2463·WP-2850)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    const ch = createChannel({ id: 47, name: '단추높이', role: 'OWNER', member: true, memberCount: 3 })
    await stubChannelView(page, ch)
    await page.goto('/chat/channels/47')

    const members = page.getByTestId('channel-members-btn')
    const files = page.getByTestId('channel-files-button')
    const settings = page.getByTestId('channel-settings-btn')
    // 단추가 그려진 뒤에야 측정이 의미 있다 — 조건 대기(stableBox 가 null 도 다시 잰다).
    await expect(members).toBeVisible()
    await expect(files).toBeVisible()
    await expect(settings).toBeVisible()

    const membersBox = await stableBox(members)
    const filesBox = await stableBox(files)
    const settingsBox = await stableBox(settings)
    // 높이가 모두 32px(size="sm") 로 같고, 멤버 단추는 폭도 최소 히트 영역(32px) 이상이다.
    expect(membersBox.height).toBe(32)
    expect(filesBox.height).toBe(32)
    expect(settingsBox.height).toBe(32)
    expect(membersBox.width).toBeGreaterThanOrEqual(32)
    // 같은 줄에서 위쪽(y)이 같아 위아래가 맞는다.
    expect(filesBox.y).toBeCloseTo(settingsBox.y, 0)
    expect(membersBox.y).toBeCloseTo(filesBox.y, 0)
  })

  // WP-3657: 1024px 에서 도움말을 열면 본문이 384px 로 좁아져 파일·설정 단추(148px)에 밀린 채널 이름이 44px 만 남았다.
  // 접어도 상단 단추가 떠 있는 채라 긴 이름은 끝이 조금 잘릴 수 있어, 이름 칸 폭이 넓어졌는지를 본다(비서 없는 상태). 실제 폭은 jsdom 이 못 잰다.
  test('1024px 에서 도움말을 열면 파일·설정이 ⋯ 로 접혀 채널 이름 자리가 넓어진다 (WP-3657)', { tag: ['@layout', '@input'] }, async ({ authenticatedPage: page }) => {
    await disableAssistant(page)
    await page.setViewportSize({ width: 1024, height: 800 })
    await mockHelpBundle(page)
    await stubChannelView(page, createChannel({ id: 51, name: '마케팅팀-공지사항', role: 'OWNER', member: true }))
    await page.goto('/chat/channels/51')
    await expect(page.getByTestId('channel-header-name')).toBeVisible()
    await openHelpPanel(page)

    const name = page.getByTestId('channel-header-name')
    const more = page.getByTestId('mobile-header-more')
    await expect(more).toBeVisible()
    await expect.poll(async () => (await name.boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(105)
    // 여백을 줄인 멤버 수 단추도 최소 히트 영역 폭(32px)은 지킨다.
    await expect.poll(async () => (await page.getByTestId('channel-members-btn').boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(32)
    await expect(page.getByTestId('channel-settings-btn')).toHaveCount(0)

    // 키보드로 ⋯ → 「이름 변경」을 열고 Esc 로 닫으면 초점이 ⋯ 로 돌아온다.
    await more.focus()
    await page.keyboard.press('Enter')
    const rename = page.getByTestId('channel-rename-action')
    await expect(rename).toBeVisible()
    await rename.focus()
    await page.keyboard.press('Enter')
    const dialog = page.getByRole('dialog', { name: '채널 이름 변경' })
    await expect(dialog).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(more).toBeFocused()

    await closeHelpPanel(page)
    await expect(page.getByTestId('channel-files-button')).toBeVisible()
    await expect(page.getByTestId('channel-settings-btn')).toBeVisible()
    await expect(more).toHaveCount(0)
  })

  // WP-3657: 파일 창 안 드라이브의 머리 줄이 떨어지며 채널 머리 줄의 등록까지 지워, 닫은 뒤 펴진 채 상단 단추가 「파일」을 덮었다.
  test('1024px 도움말 옆에서 ⋯ 의 「파일」 창을 닫으면 다시 접히고 초점이 ⋯ 로 돌아온다 (WP-3657)', { tag: ['@layout', '@input'] }, async ({ authenticatedPage: page }) => {
    await page.setViewportSize({ width: 1024, height: 800 })
    await mockHelpBundle(page)
    await stubChannelView(page, createChannel({ id: 52, name: '마케팅팀-공지사항', role: 'OWNER', member: true }))
    await stubDrawer(page, 52, 8804)
    await page.goto('/chat/channels/52')
    await expect(page.getByTestId('channel-header-name')).toBeVisible()
    await openHelpPanel(page)

    const more = page.getByTestId('channel-header').getByTestId('mobile-header-more')
    const drawer = page.getByTestId('drive-space-drawer')
    await settleTopCenter(page)
    await more.focus()
    await page.keyboard.press('Enter')
    await page.getByTestId('channel-files-button').focus()
    await page.keyboard.press('Enter')
    await expect(drawer.getByTestId('drive-page')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(drawer).toHaveCount(0)

    await settleTopCenter(page)
    await expect(more).toBeVisible()
    await expect(more).toBeFocused()
    // 상단 가운데의 검색·「?」는 머리 줄 액션 묶음을 덮지 않는다.
    const actions = await stableBox(page.getByTestId('channel-header').locator('[data-ai-actions]'))
    for (const testId of ['global-search-toggle', 'help-toggle']) {
      const box = await stableBox(page.getByTestId(testId))
      const overlaps =
        box.x < actions.x + actions.width && actions.x < box.x + box.width && box.y < actions.y + actions.height && actions.y < box.y + box.height
      expect(overlaps, `${testId} ${JSON.stringify(box)} 와 액션 ${JSON.stringify(actions)} 겹침`).toBe(false)
    }
  })

  // WP-3141: 채널 이름이 길면 파일 서랍 헤더의 「전체에서 열기」 단추가 줄바꿈돼 두 줄로 찌그러졌다.
  // 단추는 한 줄·제 크기로 남고 제목만 말줄임돼야 한다 — 실제 렌더 기하를 잰다(jsdom 은 못 잰다).
  test('파일 서랍 헤더 — 긴 채널명에서도 「전체에서 열기」 단추가 한 줄로 남고 제목만 말줄임 (WP-3141)', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    // 서랍을 열어 「전체에서 열기」 단추의 높이와, 제목이 말줄임인지(scrollWidth > clientWidth)를 돌려준다.
    async function measureDrawer(channelId: number) {
      await page.goto(`/chat/channels/${channelId}`)
      await page.getByTestId('channel-files-button').click()
      const drawer = page.getByTestId('drive-space-drawer')
      await expect(drawer).toBeVisible()
      const openFull = drawer.getByTestId('drive-drawer-open-full')
      const box = await stableBox(openFull)
      const truncated = await drawer.getByTestId('drive-drawer-title').evaluate((el) => el.scrollWidth > el.clientWidth)
      return { height: box.height, truncated }
    }

    const longChannel = createChannel({ id: 48, name: '가'.repeat(52), role: 'OWNER', member: true })
    const shortChannel = createChannel({ id: 49, name: '짧은채널', role: 'OWNER', member: true })
    await stubChannelView(page, longChannel)
    await stubChannelView(page, shortChannel)
    await stubDrawer(page, 48, 8801)
    await stubDrawer(page, 49, 8802)

    const short = await measureDrawer(49)
    const long = await measureDrawer(48)
    // 긴 이름에서도 단추는 한 줄(높이 ≤ 32)이고 짧은 이름일 때와 높이가 같다.
    expect(long.height).toBeLessThanOrEqual(32)
    expect(long.height).toBe(short.height)
    // 줄어드는 쪽은 제목이다 — 긴 이름은 말줄임, 짧은 이름은 아니다.
    expect(long.truncated).toBe(true)
    expect(short.truncated).toBe(false)
  })

  // WP-3563: 서랍은 SheetTrigger 없이 상태로 열려, 닫으면 초점이 문서 처음으로 떨어졌다. 닫힘 애니메이션·브라우저 초점은 jsdom 이 못 본다
  // (닫기 단추·폴더 진입·다시 열기 경우는 src/pages/chat/channelPage.test.tsx).
  test('파일 서랍을 키보드로 닫으면 초점이 「파일」 단추로 돌아온다 (WP-3563)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await stubChannelView(page, createChannel({ id: 50, name: '초점', role: 'OWNER', member: true }))
    await stubDrawer(page, 50, 8803)
    await page.goto('/chat/channels/50')
    const files = page.getByTestId('channel-files-button')
    const drawer = page.getByTestId('drive-space-drawer')
    for (const close of [() => page.keyboard.press('Escape'), () => page.goBack()]) {
      await files.focus()
      await page.keyboard.press('Enter')
      await expect(drawer).toBeVisible()
      await expect(files).not.toBeFocused()
      await close()
      await expect(drawer).toHaveCount(0)
      await expect(files).toBeFocused()
    }
  })
})
