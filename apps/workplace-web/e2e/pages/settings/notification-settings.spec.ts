// e2e/pages/settings/notification-settings.spec.ts
// 설정 > 알림 — 기기 푸시 켜기(권한→구독→서버 등록, 실제 서비스워커 @platform), 매트릭스 저장·새로고침 배선(@wiring), 저장 중 키보드 초점(@input),
// 인박스 배너 터치 영역(@layout)·「알림 켜기」 거부 때 키보드 초점(@input).
// 푸시 끄기·권한 거부·iOS 안내·로그아웃 때 구독 해제와 3초 상한·서버 키 바뀐 기기 재등록은 notificationSettings.test.tsx·
// src/hooks/authIdentityChange.test.tsx·src/lib/push/subscription.test.ts 로 옮겼다.
// 매트릭스 기본값·칸 payload·앱 전체 끄기·채팅 카드 안내·서버 푸시 비활성 안내는 src/pages/settings/notificationSettings.test.tsx,
// 사이드바 「알림」 메뉴 이동은 src/pages/settings/settingsNav.test.tsx(페이지 테스트)가 지킨다.
import { mockApi } from '../../fixtures/api-mock'
import { expect, test } from '../../fixtures/auth.fixture'
import { expectFullRingInBothThemes } from '../../fixtures/focus-ring'
import {
  FAKE_ENDPOINT,
  installPushManagerStub,
  mockPushApis,
  stubNotificationPermission,
  waitForServiceWorkerReady,
} from '../../fixtures/push-mock'
import { mockNotificationSettings } from '../../fixtures/notification-settings-mock'
import { trackRequests } from '../../fixtures/requests'

test.use({ serviceWorkers: 'allow' })

test.describe('알림 설정', () => {
  test('기기 푸시를 켜면 구독이 서버에 등록된다', { tag: ['@platform', '@smoke'] }, async ({ authenticatedPage: page, context }) => {
    await context.grantPermissions(['notifications'])
    await installPushManagerStub(page)
    const { subscribe } = await mockPushApis(page)
    await mockNotificationSettings(page)

    await page.goto('/settings/notifications')
    await waitForServiceWorkerReady(page)
    const toggle = page.getByTestId('push-device-toggle')
    await expect(toggle).toHaveAttribute('aria-checked', 'false')
    await toggle.click()

    // capture:true 로 받은 요청은 { payload, url, searchParams } — 실제 Playwright Request 가 아니다(api-mock.ts).
    const req = await subscribe.waitForRequest()
    expect(req.payload).toEqual({ endpoint: FAKE_ENDPOINT, keys: { p256dh: 'p256dh-fake', auth: 'auth-fake' } })
    await expect(toggle).toHaveAttribute('aria-checked', 'true')
  })

  // WP-913: 앱별 카드 × 「사람이 / AI가」 두 열 — 칸 하나를 바꾸면 그 칸만 PUT 한다.
  test('칸을 바꾸면 그 칸만 저장되고 새로고침 뒤에도 유지된다', { tag: ['@wiring', '@smoke'] }, async ({ authenticatedPage: page }) => {
    await installPushManagerStub(page)
    await mockPushApis(page)
    const { nextSettingsPut } = await mockNotificationSettings(page)
    await page.goto('/settings/notifications')

    // 기본값 — AI 가 나를 할당·사람이 바꾼 상태 변경은 꺼짐, AI 작업 알림에는 「사람이」 칸이 없다.
    await expect(page.getByTestId('notif-cell-ISSUE_ASSIGNED-AGENT')).toHaveAttribute('aria-checked', 'false')
    await expect(page.getByTestId('notif-cell-ISSUE_STATUS_CHANGED-HUMAN')).toHaveAttribute('aria-checked', 'false')
    await expect(page.getByTestId('notif-cell-ISSUE_AI_NEEDS_INPUT-HUMAN')).toHaveCount(0)

    const put = nextSettingsPut()
    await page.getByTestId('notif-cell-ISSUE_COMMENTED-AGENT').click()
    expect((await put).postDataJSON()).toEqual({ cells: [{ item: 'ISSUE_COMMENTED', actor: 'AGENT', enabled: true }] })
    await expect(page.getByTestId('notif-cell-ISSUE_COMMENTED-AGENT')).toHaveAttribute('aria-checked', 'true')

    await page.reload()
    await expect(page.getByTestId('notif-cell-ISSUE_COMMENTED-AGENT')).toHaveAttribute('aria-checked', 'true')
  })

  // WP-847: 잠금은 disabled 가 아니라 aria-disabled + 바꾸기 무시 — disabled 로 꺼지면 키보드 초점이 body 로 사라졌다.
  test('저장 중에는 모든 스위치가 잠기고, 키보드로 바꾼 스위치에 초점이 남는다', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    await installPushManagerStub(page)
    await mockPushApis(page)
    await mockNotificationSettings(page)
    await page.goto('/settings/notifications')

    // PUT 을 붙잡아 뒀다가 나중에 풀어준다 — 한 뮤테이션을 모든 스위치가 공유하므로, 응답이 오기 전에 다른 칸을 또 누르면
    // 부분 업데이트가 겹쳐 먼저 보낸 요청 결과가 나중 응답에 덮어써질 수 있다. 풀린 뒤에는 상태 있는 mock 이 응답한다.
    let release = () => {}
    const gate = new Promise<void>((resolve) => { release = resolve })
    await page.route('**/api/v1/notification-settings', async (route) => {
      if (route.request().method() !== 'PUT') return route.fallback()
      await gate
      await route.fallback()
    })
    const puts = trackRequests(page, 'PUT', '/api/v1/notification-settings')

    const invited = page.getByTestId('notif-cell-CALENDAR_INVITED-HUMAN')
    await expect(invited).toHaveAttribute('aria-checked', 'true')
    await invited.focus()
    await page.keyboard.press('Space')
    await puts.waitFor()
    const matrix = page.getByTestId('notif-settings-matrix')
    const switches = matrix.getByRole('switch')
    const n = await switches.count()
    expect(n).toBeGreaterThan(20)
    for (let i = 0; i < n; i++) await expect(switches.nth(i)).toHaveAttribute('aria-disabled', 'true')
    await expect(invited).toBeFocused()
    // 저장 중에도 초점 링은 흐려지지 않는다 — 라이트·다크(WP-3328). 스위치는 틈까지 5px.
    await expect(invited).toHaveAttribute('aria-busy', 'true')
    await expectFullRingInBothThemes(invited, '5px')

    // 잠긴 동안 다시 누르거나 다른 칸을 눌러도 요청을 더 보내지 않고 값도 그대로다.
    await page.keyboard.press('Space')
    // aria-disabled 요소는 Playwright 가 click 을 기다리므로, 초점을 옮기지 않는 클릭 이벤트로 누름을 흉내 낸다.
    const dm = page.getByTestId('notif-cell-CHAT_DM-HUMAN')
    await dm.dispatchEvent('click')
    await expect(dm).toHaveAttribute('aria-checked', 'true')

    release()
    await expect(dm).not.toHaveAttribute('aria-disabled', 'true')
    await expect(invited).toHaveAttribute('aria-checked', 'false')
    await expect(invited).toBeFocused()
    expect(puts.count()).toBe(1)
  })
})

test.describe('인박스 배너', () => {
  test.use({ serviceWorkers: 'allow' })

  // 배너 노출·닫음 저장·거부 안내는 src/components/layout/pushPromptBanner.test.tsx 가 본다.
  // 여기선 jsdom 이 못 재는 ::after 터치 영역과 요청 중 초점 유지만 본다.
  test('알림 켜기 배너의 두 버튼은 ::after 로 넓힌 터치 영역이 44px 이상이다', { tag: '@layout' }, async ({ authenticatedPage: page }) => {
    // headless Chromium 은 알림 권한 기본값이 'denied' 라(grantPermissions 미호출 시) 배너 조건(permission
    // 'default')을 충족 못 한다. 배너를 띄우려는 목적이므로 permission getter 만 'default' 로 스텁.
    await stubNotificationPermission(page, 'default')
    await installPushManagerStub(page)
    await mockPushApis(page)
    await mockApi(page, 'GET', '/api/v1/notifications', [])
    await page.goto('/')
    await page.getByTestId('inbox-trigger').click()
    await expect(page.getByTestId('push-prompt-banner')).toBeVisible()
    // WP-922: 「알림 켜기」·「배너 닫기」 모두 ::after 확장으로 손가락 터치 영역이 44px 이상이다.
    for (const id of ['push-prompt-enable', 'push-prompt-dismiss']) {
      const hit = await page.getByTestId(id).evaluate((el) => {
        const s = getComputedStyle(el, '::after')
        const r = el.getBoundingClientRect()
        return { w: r.width - parseFloat(s.left) - parseFloat(s.right), h: r.height - parseFloat(s.top) - parseFloat(s.bottom) }
      })
      expect(hit.w, id).toBeGreaterThanOrEqual(44)
      expect(hit.h, id).toBeGreaterThanOrEqual(44)
    }
  })

  // WP-3266: jsdom 은 disabled 가 된 단추에서 초점을 빼지 않아 거짓으로 통과하므로 실제 브라우저에서 본다.
  test('키보드로 알림 켜기를 눌러 거부되면 초점이 요청 중에는 단추에, 끝나면 알림 설정 링크에 있다 (WP-3266)', { tag: '@input' }, async ({ authenticatedPage: page }) => {
    // 권한 창을 흉내 낸다 — 테스트가 풀 때까지 붙들었다가 거부로 바꾼다. 요청 횟수도 센다.
    await page.addInitScript(() => {
      let permission: NotificationPermission = 'default'
      let release = () => {}
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      const state = { requests: 0, release: () => release() }
      Object.assign(window, { __permissionPrompt: state })
      Object.defineProperty(Notification, 'permission', { get: () => permission, configurable: true })
      Notification.requestPermission = async () => {
        state.requests += 1
        await gate
        permission = 'denied'
        return permission
      }
    })
    await installPushManagerStub(page)
    await mockPushApis(page)
    await mockApi(page, 'GET', '/api/v1/notifications', [])
    await page.goto('/')
    await page.getByTestId('inbox-trigger').click()

    const enable = page.getByTestId('push-prompt-enable')
    await enable.focus()
    await page.keyboard.press('Enter')
    await expect(enable).toHaveAttribute('aria-disabled', 'true')
    await expect(enable).toBeFocused()
    await page.keyboard.press('Enter')

    await page.evaluate(() => (window as unknown as { __permissionPrompt: { release: () => void } }).__permissionPrompt.release())

    await expect(page.getByTestId('push-prompt-denied')).toHaveAttribute('role', 'status')
    await expect(page.getByTestId('push-prompt-settings-link')).toBeFocused()
    expect(await page.evaluate(() => (window as unknown as { __permissionPrompt: { requests: number } }).__permissionPrompt.requests)).toBe(1)
  })
})
