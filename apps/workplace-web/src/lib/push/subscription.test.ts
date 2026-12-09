// @vitest-environment jsdom
// 푸시 구독 수명주기 — 앱 진입 때 서버 키가 바뀐 기기의 재구독·재등록(syncPushOnLogin)과 로그아웃 직전 서버 매핑 삭제(clearPushOnLogout).
// 브라우저의 serviceWorker·PushManager·Notification 은 공용 키트(stubPushBrowser)로 스텁하고 서버 호출(pushApi)만 가짜로 끊는다(e2e notification-settings 에서 옮김).
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { pushApi } from '../../api/push'
import { oldPushKey, PUSH_ENDPOINT_NEW, PUSH_ENDPOINT_OLD, PUSH_SERVER_KEY, stubPushBrowser } from '../../test/kits/push/pushBrowser'
import { clearPushOnLogout, enablePush, syncPushOnLogin } from './subscription'

vi.mock('../../api/push', () => ({ pushApi: { config: vi.fn(), subscribe: vi.fn(), unsubscribe: vi.fn() } }))

beforeEach(() => {
  vi.mocked(pushApi.config).mockResolvedValue({ enabled: true, vapidPublicKey: PUSH_SERVER_KEY })
  vi.mocked(pushApi.subscribe).mockResolvedValue(undefined)
  vi.mocked(pushApi.unsubscribe).mockResolvedValue(undefined)
})
afterEach(() => {
  vi.clearAllMocks()
})

describe('syncPushOnLogin', () => {
  test('서버 키가 바뀐 기기는 이전 구독을 해지하고 새로 구독해 서버에 다시 등록한다', async () => {
    const browser = stubPushBrowser({ key: oldPushKey(), permission: 'granted' })
    await syncPushOnLogin()
    expect(browser.unsubscribed).toBe(1)
    expect(pushApi.subscribe).toHaveBeenCalledTimes(1)
    expect(vi.mocked(pushApi.subscribe).mock.calls[0][0].endpoint).toBe(PUSH_ENDPOINT_NEW)
  })

  test('권한이 허용되지 않았으면 아무것도 등록하지 않는다 — 양성 대조는 위 허용 케이스', async () => {
    const browser = stubPushBrowser({ key: oldPushKey(), permission: 'default' })
    await syncPushOnLogin()
    expect(browser.unsubscribed).toBe(0)
    expect(pushApi.subscribe).not.toHaveBeenCalled()
  })
})

describe('enablePush', () => {
  test('권한 창을 닫아 default 로 남으면 PERMISSION_DISMISSED 로 끝나고 서버 구독은 하지 않는다 (WP-2614)', async () => {
    stubPushBrowser({ key: null })
    await expect(enablePush(PUSH_SERVER_KEY, Promise.resolve('default'))).rejects.toThrow('PERMISSION_DISMISSED')
    expect(pushApi.subscribe).not.toHaveBeenCalled()
  })

  test('권한이 denied 면 PERMISSION_DENIED 로 끝나고 서버 구독은 하지 않는다', async () => {
    stubPushBrowser({ key: null })
    await expect(enablePush(PUSH_SERVER_KEY, Promise.resolve('denied'))).rejects.toThrow('PERMISSION_DENIED')
    expect(pushApi.subscribe).not.toHaveBeenCalled()
  })
})

describe('clearPushOnLogout', () => {
  test('이 기기 구독의 endpoint 로 서버 매핑을 삭제한다', async () => {
    stubPushBrowser({ key: null })
    await clearPushOnLogout()
    expect(pushApi.unsubscribe).toHaveBeenCalledWith(PUSH_ENDPOINT_OLD)
  })

  test('서버 삭제가 실패해도 로그아웃을 막지 않는다(reject 하지 않는다)', async () => {
    stubPushBrowser({ key: null })
    vi.mocked(pushApi.unsubscribe).mockRejectedValue(new Error('500'))
    await expect(clearPushOnLogout()).resolves.toBeUndefined()
  })
})
