// e2e/fixtures/notification-settings-mock.ts
// 알림 설정 API mock(WP-913) — GET/PUT 을 한 핸들러가 상태로 처리해, PUT 의 apps·cells 가 이후 GET(새로고침)에 반영된다.
// auth.fixture 의 GET 기본 스텁 위에 나중에 등록되므로(LIFO) 이쪽이 우선한다.
import type { Page } from '@playwright/test'

import type { NotificationSettings, UpdateNotificationSettingsRequest } from '../../src/types/notificationSettings'
import { applyNotificationSettings, defaultNotificationSettings } from '../factories/notificationSettings.factory'

export const NOTIFICATION_SETTINGS_PATH = '/api/v1/notification-settings'

export async function mockNotificationSettings(page: Page, initial: NotificationSettings = defaultNotificationSettings()) {
  let state = initial
  await page.route(`**${NOTIFICATION_SETTINGS_PATH}`, async (route) => {
    const method = route.request().method()
    if (method === 'PUT') state = applyNotificationSettings(state, route.request().postDataJSON() as UpdateNotificationSettingsRequest)
    else if (method !== 'GET') return route.fallback()
    await route.fulfill({ json: state })
  })
  /** 다음 설정 PUT 요청 대기 — 클릭 전에 호출해 Promise 를 잡아 둔다. */
  const nextSettingsPut = () =>
    page.waitForRequest((r) => new URL(r.url()).pathname === NOTIFICATION_SETTINGS_PATH && r.method() === 'PUT')
  return { nextSettingsPut }
}
