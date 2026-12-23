// @vitest-environment jsdom
// 푸시 구독 수명주기 — 앱 진입 때 서버 키가 바뀐 기기의 재구독·재등록(syncPushOnLogin)과 로그아웃 직전 서버 매핑 삭제(clearPushOnLogout).
// 브라우저의 serviceWorker·PushManager·Notification 은 공용 키트(stubPushBrowser)로 스텁하고 서버 호출(pushApi)만 가짜로 끊는다(e2e notification-settings 에서 옮김).
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { pushApi } from '../../api/push'
import { oldPushKey, PUSH_ENDPOINT_NEW, PUSH_ENDPOINT_OLD, PUSH_SERVER_KEY, stubPushBrowser } from '../../test/kits/push/pushBrowser'
import { urlBase64ToBytes } from './keys'
import { clearPushOnLogout, currentSubscription, enablePush, syncPushOnLogin } from './subscription'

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

  test('재등록이 실패해도 구독을 남겨 다음 진입 때 다시 시도한다 (WP-3309)', async () => {
    const browser = stubPushBrowser({ key: oldPushKey(), permission: 'granted' })
    vi.mocked(pushApi.subscribe).mockRejectedValue(new Error('500'))
    await expect(syncPushOnLogin()).resolves.toBeUndefined()
    expect(pushApi.subscribe).toHaveBeenCalledTimes(1)
    // 해지는 키가 바뀐 옛 구독 하나뿐 — 새 구독은 남는다.
    expect(browser.unsubscribed).toBe(1)
    expect((await currentSubscription())?.endpoint).toBe(PUSH_ENDPOINT_NEW)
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

  test('서버 등록이 실패하면 방금 만든 브라우저 구독을 해지하고 그 오류로 끝난다 (WP-3309)', async () => {
    const browser = stubPushBrowser()
    vi.mocked(pushApi.subscribe).mockRejectedValue(new Error('500'))
    await expect(enablePush(PUSH_SERVER_KEY, Promise.resolve('granted'))).rejects.toThrow('500')
    expect(browser.unsubscribed).toBe(1)
    expect(await currentSubscription()).toBeNull()
  })

  test('서버 키가 바뀌어 새로 구독한 뒤 등록이 실패해도 새 구독을 해지한다 (WP-3309)', async () => {
    const browser = stubPushBrowser({ key: oldPushKey() })
    vi.mocked(pushApi.subscribe).mockRejectedValue(new Error('500'))
    await expect(enablePush(PUSH_SERVER_KEY, Promise.resolve('granted'))).rejects.toThrow('500')
    // 키가 다른 옛 구독과 방금 만든 새 구독, 둘 다 해지한다.
    expect(browser.unsubscribed).toBe(2)
    expect(await currentSubscription()).toBeNull()
  })

  test('이미 있던 구독이면 서버 등록이 실패해도 해지하지 않는다 (WP-3309)', async () => {
    const browser = stubPushBrowser({ key: urlBase64ToBytes(PUSH_SERVER_KEY).buffer })
    vi.mocked(pushApi.subscribe).mockRejectedValue(new Error('500'))
    await expect(enablePush(PUSH_SERVER_KEY, Promise.resolve('granted'))).rejects.toThrow('500')
    expect(browser.unsubscribed).toBe(0)
    expect((await currentSubscription())?.endpoint).toBe(PUSH_ENDPOINT_OLD)
  })

  test('해지까지 실패해도 원래 서버 등록 오류로 끝난다 (WP-3309)', async () => {
    stubPushBrowser()
    // 새로 만드는 구독의 해지만 실패하게 바꾼다.
    const { pushManager } = await navigator.serviceWorker.ready
    const subscribe = pushManager.subscribe.bind(pushManager)
    const unsubscribe = vi.fn().mockRejectedValue(new Error('unsubscribe failed'))
    pushManager.subscribe = async (options) => Object.assign(await subscribe(options), { unsubscribe })
    vi.mocked(pushApi.subscribe).mockRejectedValue(new Error('500'))
    await expect(enablePush(PUSH_SERVER_KEY, Promise.resolve('granted'))).rejects.toThrow('500')
    expect(unsubscribe).toHaveBeenCalledTimes(1)
  })

  test('서버 등록에 성공하면 구독을 해지하지 않는다 (WP-3309)', async () => {
    const browser = stubPushBrowser()
    await enablePush(PUSH_SERVER_KEY, Promise.resolve('granted'))
    expect(browser.unsubscribed).toBe(0)
    expect((await currentSubscription())?.endpoint).toBe(PUSH_ENDPOINT_NEW)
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
