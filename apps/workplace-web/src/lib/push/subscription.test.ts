// @vitest-environment jsdom
// 푸시 구독 수명주기 — 앱 진입 때 서버 키가 바뀐 기기의 재구독·재등록(syncPushOnLogin)과 로그아웃 직전 서버 매핑 삭제·나가 있는 요청 끊기(beginPushLogout).
// 브라우저의 serviceWorker·PushManager·Notification 은 공용 키트(stubPushBrowser)로 스텁하고 서버 호출(pushApi)만 가짜로 끊는다(e2e notification-settings 에서 옮김).
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { pushApi } from '../../api/push'
import { oldPushKey, PUSH_ENDPOINT_NEW, PUSH_ENDPOINT_OLD, PUSH_SERVER_KEY, stubPushBrowser } from '../../test/kits/push/pushBrowser'
import { gate } from '../../test/loadErrorRetry'
import { settleAbsence } from '../../test/nextFrames'
import { abortable } from '../abortableWait'
import { urlBase64ToBytes } from './keys'
import { beginPushLogout, currentSubscription, disablePush, enablePush, isPushLogoutOf, PUSH_ABORTED, syncPushOnLogin } from './subscription'

vi.mock('../../api/push', () => ({ pushApi: { config: vi.fn(), subscribe: vi.fn(), unsubscribe: vi.fn() } }))

beforeEach(() => {
  vi.mocked(pushApi.config).mockResolvedValue({ enabled: true, vapidPublicKey: PUSH_SERVER_KEY })
  vi.mocked(pushApi.subscribe).mockResolvedValue(undefined)
  vi.mocked(pushApi.unsubscribe).mockResolvedValue(undefined)
})
afterEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
})

/** 설정 조회를 붙들고, 풀어 주는 손잡이를 돌려준다(시도 도중의 상태를 만든다) (WP-3359). */
function holdConfig() {
  let release = () => {}
  vi.mocked(pushApi.config).mockReturnValue(
    new Promise((resolve) => {
      release = () => resolve({ enabled: true, vapidPublicKey: PUSH_SERVER_KEY })
    }),
  )
  return () => release()
}

/** 새 구독 만들기를 붙들고, 풀어 주는 손잡이를 돌려준다. restore 뒤의 구독은 바로 된다 (WP-3359). */
async function holdSubscribe() {
  const { pushManager } = await navigator.serviceWorker.ready
  const original = pushManager.subscribe.bind(pushManager)
  const { promise, release } = gate()
  const held = vi.fn(async (options?: PushSubscriptionOptionsInit) => {
    await promise
    return original(options)
  })
  pushManager.subscribe = held
  return { held, release, restore: () => (pushManager.subscribe = original) }
}

/** 시작한 로그아웃들 — 끝내지 않으면 새 등록이 막힌 채 다음 테스트로 넘어간다 (WP-3461). */
const logouts: Array<ReturnType<typeof beginPushLogout>> = []
function startLogout() {
  const logout = beginPushLogout()
  logouts.push(logout)
  return logout
}
afterEach(() => logouts.splice(0).forEach((l) => l.finish()))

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
    await expect(syncPushOnLogin()).resolves.toBe('retry')
    expect(pushApi.subscribe).toHaveBeenCalledTimes(1)
    // 해지는 키가 바뀐 옛 구독 하나뿐 — 새 구독은 남는다.
    expect(browser.unsubscribed).toBe(1)
    expect((await currentSubscription())?.endpoint).toBe(PUSH_ENDPOINT_NEW)
  })

  test('끝난 상태(권한 없음·구독 없음·서버 푸시 꺼짐)는 done 이다 (WP-3359)', async () => {
    stubPushBrowser({ key: null, permission: 'default' })
    await expect(syncPushOnLogin()).resolves.toBe('done')
    stubPushBrowser({ permission: 'granted' })
    await expect(syncPushOnLogin()).resolves.toBe('done')
    stubPushBrowser({ key: null, permission: 'granted' })
    vi.mocked(pushApi.config).mockResolvedValue({ enabled: false, vapidPublicKey: null })
    await expect(syncPushOnLogin()).resolves.toBe('done')
    expect(pushApi.subscribe).not.toHaveBeenCalled()
  })

  test('설정 조회가 실패하면 retry 다 (WP-3359)', async () => {
    stubPushBrowser({ key: null, permission: 'granted' })
    vi.mocked(pushApi.config).mockRejectedValue(new Error('500'))
    await expect(syncPushOnLogin()).resolves.toBe('retry')
    expect(pushApi.subscribe).not.toHaveBeenCalled()
  })

  test('설정 조회 중에 취소되면 서버에 등록하지 않고 done 이다 (WP-3359)', async () => {
    stubPushBrowser({ key: null, permission: 'granted' })
    const release = holdConfig()
    let cancelled = false
    const result = syncPushOnLogin(() => cancelled)
    await vi.waitFor(() => expect(pushApi.config).toHaveBeenCalled())
    cancelled = true
    release()
    await expect(result).resolves.toBe('done')
    expect(pushApi.subscribe).not.toHaveBeenCalled()
  })

  test('재구독 중에 껐다가 다시 켜면 버려진 시도가 그 구독을 해지하지 않는다 (WP-3359)', async () => {
    const browser = stubPushBrowser({ key: oldPushKey(), permission: 'granted' })
    const { held, release, restore } = await holdSubscribe()
    const result = syncPushOnLogin()
    await vi.waitFor(() => expect(held).toHaveBeenCalled())
    await disablePush()
    restore()
    await enablePush(PUSH_SERVER_KEY, Promise.resolve('granted'))
    release()
    await expect(result).resolves.toBe('retry')
    // 해지는 키가 바뀐 옛 구독 하나뿐이다.
    expect(browser.unsubscribed).toBe(1)
    expect(await currentSubscription()).not.toBeNull()
  })

  test('시도 중에 알림을 끄면 다시 등록하지 않는다 (WP-3359)', async () => {
    stubPushBrowser({ key: urlBase64ToBytes(PUSH_SERVER_KEY).buffer, permission: 'granted' })
    const release = holdConfig()
    const result = syncPushOnLogin()
    await vi.waitFor(() => expect(pushApi.config).toHaveBeenCalled())
    await disablePush()
    release()
    await expect(result).resolves.toBe('retry')
    expect(pushApi.subscribe).not.toHaveBeenCalled()
    expect(await currentSubscription()).toBeNull()
  })

  // 키 교체 중(옛 구독 해지 뒤 새 구독 전)에는 구독이 없어 끄기가 지울 것이 없다 — 시도가 스스로 되돌려야 한다 (WP-3359).
  test('새로 구독하는 중에 알림을 끄면 방금 만든 구독을 해지한다 (WP-3359)', async () => {
    stubPushBrowser({ key: oldPushKey(), permission: 'granted' })
    const { held, release } = await holdSubscribe()
    const result = syncPushOnLogin()
    await vi.waitFor(() => expect(held).toHaveBeenCalled())
    await disablePush()
    release()
    await expect(result).resolves.toBe('retry')
    expect(pushApi.subscribe).not.toHaveBeenCalled()
    expect(await currentSubscription()).toBeNull()
  })
})

describe('disablePush', () => {
  test('브라우저 해지가 실패하면 서버 등록을 지우지 않고 그 오류로 끝난다 (WP-3359)', async () => {
    stubPushBrowser({ key: null })
    const sub = await currentSubscription()
    vi.spyOn(sub!, 'unsubscribe').mockRejectedValue(new Error('unsubscribe failed'))
    await expect(disablePush()).rejects.toThrow('unsubscribe failed')
    expect(pushApi.unsubscribe).not.toHaveBeenCalled()
  })

  test('성공하면 브라우저 구독을 해지한 뒤 그 endpoint 의 서버 매핑을 지운다 (WP-3359)', async () => {
    const browser = stubPushBrowser({ key: null })
    // 서버 삭제를 부르는 시점에 브라우저 해지가 이미 끝났는지 본다(순서) (WP-3359).
    let unsubscribedAtDelete = -1
    vi.mocked(pushApi.unsubscribe).mockImplementation(async () => {
      unsubscribedAtDelete = browser.unsubscribed
    })
    await disablePush()
    expect(unsubscribedAtDelete).toBe(1)
    expect(pushApi.unsubscribe).toHaveBeenCalledWith(PUSH_ENDPOINT_OLD, expect.any(AbortSignal))
  })

  test('서버 삭제가 실패해도 끄기는 성공한다 (WP-3359)', async () => {
    stubPushBrowser({ key: null })
    vi.mocked(pushApi.unsubscribe).mockRejectedValue(new Error('500'))
    await expect(disablePush()).resolves.toBeUndefined()
  })

  // 끄기가 끝나기 전에 시작한 시도는 아직 남은 구독을 본다 — 다시 구독·등록하면 끈 알림이 되살아난다 (WP-3359).
  test('끄는 도중에 시작한 재등록은 다시 구독해 등록하지 않는다 (WP-3359)', async () => {
    stubPushBrowser({ key: urlBase64ToBytes(PUSH_SERVER_KEY).buffer, permission: 'granted' })
    const sub = (await currentSubscription())!
    const unsubscribe = sub.unsubscribe.bind(sub)
    let releaseBrowser = () => {}
    const browserGate = new Promise<void>((resolve) => {
      releaseBrowser = resolve
    })
    const held = vi.fn(async () => {
      await browserGate
      return unsubscribe()
    })
    sub.unsubscribe = held
    let releaseDelete = () => {}
    vi.mocked(pushApi.unsubscribe).mockReturnValue(
      new Promise((resolve) => {
        releaseDelete = () => resolve(undefined)
      }),
    )
    const releaseConfig = holdConfig()

    const disabling = disablePush()
    await vi.waitFor(() => expect(held).toHaveBeenCalled())
    const result = syncPushOnLogin()
    await vi.waitFor(() => expect(pushApi.config).toHaveBeenCalled())
    releaseBrowser()
    await vi.waitFor(() => expect(pushApi.unsubscribe).toHaveBeenCalled())
    releaseConfig()

    await expect(result).resolves.toBe('retry')
    expect(pushApi.subscribe).not.toHaveBeenCalled()
    expect(await currentSubscription()).toBeNull()
    releaseDelete()
    await disabling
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

describe('beginPushLogout', () => {
  test('나가 있는 재등록이 끝난 뒤 서버 매핑을 한 번 더 지운다 (WP-3359)', async () => {
    stubPushBrowser({ key: urlBase64ToBytes(PUSH_SERVER_KEY).buffer, permission: 'granted' })
    const releases = holdRegister()
    const sync = syncPushOnLogin()
    await vi.waitFor(() => expect(releases).toHaveLength(1))
    const logout = startLogout().cleared
    // 요청이 멈춰도 삭제가 남게 먼저 한 번 지운다.
    await vi.waitFor(() => expect(pushApi.unsubscribe).toHaveBeenCalledTimes(1))
    releases[0]()
    await logout
    await sync
    expect(pushApi.unsubscribe).toHaveBeenCalledTimes(2)
  })

  /** subscribe 요청을 차례로 붙든다 — releases[i]() 로 i번째를 푼다 (WP-3359). */
  function holdRegister() {
    const releases: (() => void)[] = []
    vi.mocked(pushApi.subscribe).mockImplementation(() => {
      const { promise, release } = gate()
      releases.push(release)
      return promise.then(() => undefined)
    })
    return releases
  }

  test('로그아웃이 이미 끝났으면 뒤늦은 두 번째 삭제를 보내지 않는다 — 다음 사용자의 등록을 지운다 (WP-3359)', async () => {
    stubPushBrowser({ key: urlBase64ToBytes(PUSH_SERVER_KEY).buffer, permission: 'granted' })
    const releases = holdRegister()
    const sync = syncPushOnLogin()
    await vi.waitFor(() => expect(releases).toHaveLength(1))
    const logout = startLogout()
    await vi.waitFor(() => expect(pushApi.unsubscribe).toHaveBeenCalledTimes(1))
    logout.end()
    releases[0]()
    await logout.cleared
    await sync
    expect(pushApi.unsubscribe).toHaveBeenCalledTimes(1)
  })

  test('구독 조회가 늦어 그 사이 로그아웃이 끝났으면 삭제를 보내지 않는다 (WP-3359)', async () => {
    stubPushBrowser({ key: null })
    const logout = startLogout()
    // 조회가 끝나기 전에 그만 기다리면 본문에 실을 endpoint 도 없다 (WP-3461).
    expect(logout.end()).toBeUndefined()
    await logout.cleared
    expect(pushApi.unsubscribe).not.toHaveBeenCalled()
  })

  test('첫 삭제가 실패해도 나가 있던 재등록이 끝난 뒤 다시 지운다 (WP-3359)', async () => {
    stubPushBrowser({ key: urlBase64ToBytes(PUSH_SERVER_KEY).buffer, permission: 'granted' })
    const releases = holdRegister()
    vi.mocked(pushApi.unsubscribe).mockRejectedValueOnce(new Error('500'))
    const sync = syncPushOnLogin()
    await vi.waitFor(() => expect(releases).toHaveLength(1))
    const logout = startLogout().cleared
    await vi.waitFor(() => expect(pushApi.unsubscribe).toHaveBeenCalledTimes(1))
    releases[0]()
    await logout
    await sync
    expect(pushApi.unsubscribe).toHaveBeenCalledTimes(2)
  })

  test('재등록이 둘 겹치면 먼저 끝난 쪽이 나중 요청을 잊게 하지 않는다 (WP-3359)', async () => {
    stubPushBrowser({ key: urlBase64ToBytes(PUSH_SERVER_KEY).buffer, permission: 'granted' })
    const releases = holdRegister()
    const first = syncPushOnLogin()
    const second = syncPushOnLogin()
    await vi.waitFor(() => expect(releases).toHaveLength(2))
    releases[0]()
    await first
    const logout = startLogout().cleared
    await vi.waitFor(() => expect(pushApi.unsubscribe).toHaveBeenCalledTimes(1))
    await settleAbsence()
    expect(pushApi.unsubscribe).toHaveBeenCalledTimes(1)
    releases[1]()
    await logout
    await second
    expect(pushApi.unsubscribe).toHaveBeenCalledTimes(2)
  })

  test('이 기기 구독의 endpoint 로 서버 매핑을 삭제한다', async () => {
    stubPushBrowser({ key: null })
    await startLogout().cleared
    expect(pushApi.unsubscribe).toHaveBeenCalledWith(PUSH_ENDPOINT_OLD, expect.any(AbortSignal))
  })

  test('서버 삭제가 실패해도 로그아웃을 막지 않는다(reject 하지 않는다)', async () => {
    stubPushBrowser({ key: null })
    vi.mocked(pushApi.unsubscribe).mockRejectedValue(new Error('500'))
    await expect(startLogout().cleared).resolves.toBeUndefined()
  })
})

// WP-3461 — 로그아웃은 서버 로그아웃 전에 나가 있는 푸시 요청을 끊는다. 늦게 처리된 요청이 다음 사용자의 등록을 바꾸지 않게.
describe('로그아웃이 푸시 요청을 끊는다 (WP-3461)', () => {
  const sameKey = () => urlBase64ToBytes(PUSH_SERVER_KEY).buffer
  const enable = () => enablePush(PUSH_SERVER_KEY, Promise.resolve('granted'))

  /** 신호가 끊길 때까지 끝나지 않고, 끊기면 axios 처럼 실패하는 요청. */
  const untilAborted = (signal: AbortSignal | undefined) => abortable(signal, () => () => {}) as Promise<never>

  /** 로그아웃 정리를 시작해 곧바로 끊는다. */
  async function endLogout() {
    const logout = startLogout()
    logout.end()
    logout.finish()
    await logout.cleared
  }

  test('켜기의 등록이 나가 있는 채 로그아웃하면 그 등록이 끝난 뒤 한 번 더 지운다', async () => {
    stubPushBrowser({ key: sameKey() })
    const { promise, release } = gate()
    vi.mocked(pushApi.subscribe).mockReturnValue(promise.then(() => undefined))
    const enabling = enable()
    await vi.waitFor(() => expect(pushApi.subscribe).toHaveBeenCalled())
    const logout = startLogout()
    await vi.waitFor(() => expect(pushApi.unsubscribe).toHaveBeenCalledTimes(1))
    await settleAbsence()
    expect(pushApi.unsubscribe).toHaveBeenCalledTimes(1)
    release()
    await logout.cleared
    await enabling
    expect(pushApi.unsubscribe).toHaveBeenCalledTimes(2)
  })

  test('end() 는 나가 있는 등록·삭제의 신호를 끊는다', async () => {
    stubPushBrowser({ key: sameKey() })
    vi.mocked(pushApi.subscribe).mockImplementation((_json, signal) => untilAborted(signal))
    vi.mocked(pushApi.unsubscribe).mockImplementation((_endpoint, signal) => untilAborted(signal))
    const enabling = expect(enable()).rejects.toThrow(PUSH_ABORTED)
    await vi.waitFor(() => expect(pushApi.subscribe).toHaveBeenCalled())
    const logout = startLogout()
    await vi.waitFor(() => expect(pushApi.unsubscribe).toHaveBeenCalled())
    const registerSignal = vi.mocked(pushApi.subscribe).mock.calls[0][1]
    const deleteSignal = vi.mocked(pushApi.unsubscribe).mock.calls[0][1]
    expect(registerSignal?.aborted).toBe(false)
    expect(deleteSignal?.aborted).toBe(false)
    logout.end()
    expect(registerSignal?.aborted).toBe(true)
    expect(deleteSignal?.aborted).toBe(true)
    await logout.cleared
    await enabling
    // 끊은 뒤에는 두 번째 삭제를 새로 보내지 않는다.
    expect(pushApi.unsubscribe).toHaveBeenCalledTimes(1)
  })

  test('end() 는 이 기기 endpoint 를 돌려주고, 구독이 없으면 undefined 다', async () => {
    stubPushBrowser({ key: null })
    const subscribed = startLogout()
    await subscribed.cleared
    expect(subscribed.end()).toBe(PUSH_ENDPOINT_OLD)
    stubPushBrowser()
    const none = startLogout()
    await none.cleared
    expect(none.end()).toBeUndefined()
  })

  test('권한 창을 기다리다 로그아웃한 뒤 허용하면 등록을 보내지 않는다', async () => {
    stubPushBrowser()
    let grant: (p: NotificationPermission) => void = () => {}
    const enabling = enablePush(
      PUSH_SERVER_KEY,
      new Promise((resolve) => {
        grant = resolve
      }),
    )
    await endLogout()
    grant('granted')
    await expect(enabling).rejects.toThrow(PUSH_ABORTED)
    expect(pushApi.subscribe).not.toHaveBeenCalled()
  })

  // 끊긴 켜기가 만든 구독을 남기면, 다음 사용자의 스위치는 켜짐인데 알림이 오지 않는다 (WP-3461).
  test('구독을 만드는 중에 로그아웃하면 등록을 보내지 않고 방금 만든 브라우저 구독을 해지한다', async () => {
    const browser = stubPushBrowser()
    const { held, release } = await holdSubscribe()
    const enabling = enable()
    await vi.waitFor(() => expect(held).toHaveBeenCalled())
    await endLogout()
    release()
    await expect(enabling).rejects.toThrow(PUSH_ABORTED)
    expect(pushApi.subscribe).not.toHaveBeenCalled()
    expect(browser.unsubscribed).toBe(1)
    expect(await currentSubscription()).toBeNull()
  })

  test('등록이 끊겨 실패하면 방금 만든 브라우저 구독을 해지한다', async () => {
    const browser = stubPushBrowser()
    vi.mocked(pushApi.subscribe).mockImplementation((_json, signal) => untilAborted(signal))
    const enabling = expect(enable()).rejects.toThrow(PUSH_ABORTED)
    await vi.waitFor(() => expect(pushApi.subscribe).toHaveBeenCalled())
    await endLogout()
    await enabling
    expect(browser.unsubscribed).toBe(1)
    expect(await currentSubscription()).toBeNull()
  })

  // 다음 사용자의 켜기가 같은 브라우저 구독을 쓰므로, 끊긴 앞 켜기가 해지하면 그 사람의 알림이 끊긴다 (WP-3461).
  test('끊긴 뒤 새 켜기가 시작됐으면 방금 만든 구독을 해지하지 않는다', async () => {
    const browser = stubPushBrowser()
    const { held, release } = await holdSubscribe()
    const first = expect(enable()).rejects.toThrow(PUSH_ABORTED)
    await vi.waitFor(() => expect(held).toHaveBeenCalledTimes(1))
    await endLogout()
    const second = enable()
    await vi.waitFor(() => expect(held).toHaveBeenCalledTimes(2))
    release()
    await first
    await second
    expect(browser.unsubscribed).toBe(0)
    expect((await currentSubscription())?.endpoint).toBe(PUSH_ENDPOINT_NEW)
  })

  test('끊긴 켜기라도 이미 있던 구독은 남긴다', async () => {
    const browser = stubPushBrowser({ key: sameKey() })
    vi.mocked(pushApi.subscribe).mockImplementation((_json, signal) => untilAborted(signal))
    const enabling = expect(enable()).rejects.toThrow(PUSH_ABORTED)
    await vi.waitFor(() => expect(pushApi.subscribe).toHaveBeenCalled())
    await endLogout()
    await enabling
    expect(browser.unsubscribed).toBe(0)
    expect((await currentSubscription())?.endpoint).toBe(PUSH_ENDPOINT_OLD)
  })

  test('끊긴 켜기의 해지가 실패해도 PUSH_ABORTED 로 끝난다', async () => {
    stubPushBrowser()
    const { pushManager } = await navigator.serviceWorker.ready
    const subscribe = pushManager.subscribe.bind(pushManager)
    const unsubscribe = vi.fn().mockRejectedValue(new Error('unsubscribe failed'))
    pushManager.subscribe = async (options) => Object.assign(await subscribe(options), { unsubscribe })
    vi.mocked(pushApi.subscribe).mockImplementation((_json, signal) => untilAborted(signal))
    const enabling = expect(enable()).rejects.toThrow(PUSH_ABORTED)
    await vi.waitFor(() => expect(pushApi.subscribe).toHaveBeenCalled())
    await endLogout()
    await enabling
    expect(unsubscribe).toHaveBeenCalledTimes(1)
  })

  test('로그아웃 뒤에 브라우저 구독 만들기가 실패해도 PUSH_ABORTED 다', async () => {
    stubPushBrowser()
    const { pushManager } = await navigator.serviceWorker.ready
    let fail = () => {}
    const held = vi.fn(
      () =>
        new Promise<never>((_, reject) => {
          fail = () => reject(new Error('subscribe failed'))
        }),
    )
    pushManager.subscribe = held
    const enabling = enable()
    await vi.waitFor(() => expect(held).toHaveBeenCalled())
    await endLogout()
    fail()
    await expect(enabling).rejects.toThrow(PUSH_ABORTED)
    expect(pushApi.subscribe).not.toHaveBeenCalled()
  })

  // 끊긴 신호의 요청은 서버에 나가지 않는다(api/push.test) (WP-3461).
  test('로그아웃 뒤에 이어진 끄기는 끊긴 신호로 삭제를 보낸다', async () => {
    stubPushBrowser({ key: sameKey() })
    const sub = (await currentSubscription())!
    const unsubscribe = sub.unsubscribe.bind(sub)
    const { promise, release } = gate()
    const held = vi.fn(async () => {
      await promise
      return unsubscribe()
    })
    sub.unsubscribe = held
    const disabling = disablePush()
    await vi.waitFor(() => expect(held).toHaveBeenCalled())
    await endLogout()
    release()
    await disabling
    expect(pushApi.unsubscribe).toHaveBeenCalledTimes(1)
    expect(vi.mocked(pushApi.unsubscribe).mock.calls[0][1]?.aborted).toBe(true)
  })

  test('재등록이 끊기면 다시 시도하지 않는다(done)', async () => {
    stubPushBrowser({ key: sameKey(), permission: 'granted' })
    vi.mocked(pushApi.subscribe).mockImplementation((_json, signal) => untilAborted(signal))
    const result = syncPushOnLogin()
    await vi.waitFor(() => expect(pushApi.subscribe).toHaveBeenCalled())
    await endLogout()
    await expect(result).resolves.toBe('done')
  })

  test('로그아웃 뒤의 새 재등록은 끊기지 않은 새 신호로 나간다', async () => {
    stubPushBrowser({ key: sameKey(), permission: 'granted' })
    await endLogout()
    await expect(syncPushOnLogin()).resolves.toBe('done')
    expect(pushApi.subscribe).toHaveBeenCalledTimes(1)
    expect(vi.mocked(pushApi.subscribe).mock.calls[0][1]?.aborted).toBe(false)
  })

  test('재구독하는 중에 로그아웃하면 방금 만든 브라우저 구독을 해지한다', async () => {
    const browser = stubPushBrowser({ key: oldPushKey(), permission: 'granted' })
    const { held, release } = await holdSubscribe()
    const result = syncPushOnLogin()
    await vi.waitFor(() => expect(held).toHaveBeenCalled())
    const before = browser.unsubscribed
    await endLogout()
    release()
    await expect(result).resolves.toBe('done')
    expect(pushApi.subscribe).not.toHaveBeenCalled()
    expect(browser.unsubscribed).toBe(before + 1)
    expect(await currentSubscription()).toBeNull()
  })

  test('재구독의 등록이 끊기면 방금 만든 브라우저 구독을 해지한다', async () => {
    stubPushBrowser({ key: oldPushKey(), permission: 'granted' })
    vi.mocked(pushApi.subscribe).mockImplementation((_json, signal) => untilAborted(signal))
    const result = syncPushOnLogin()
    await vi.waitFor(() => expect(pushApi.subscribe).toHaveBeenCalled())
    await endLogout()
    await expect(result).resolves.toBe('done')
    expect(await currentSubscription()).toBeNull()
  })

  // 옛 구독은 키 교체로, 새 구독은 로그아웃으로 해지돼 하나도 없다 — 표시가 없으면 알림이 조용히 꺼진 채 남는다.
  test('재구독이 로그아웃으로 끊긴 기기는 다음 로그인에 다시 구독하고, 그 뒤 끄면 되살리지 않는다', async () => {
    stubPushBrowser({ key: oldPushKey(), permission: 'granted' })
    vi.mocked(pushApi.subscribe).mockImplementationOnce((_json, signal) => untilAborted(signal))
    const result = syncPushOnLogin()
    await vi.waitFor(() => expect(pushApi.subscribe).toHaveBeenCalled())
    await endLogout()
    await result
    expect(await currentSubscription()).toBeNull()

    await expect(syncPushOnLogin()).resolves.toBe('done')
    expect(pushApi.subscribe).toHaveBeenCalledTimes(2)
    expect((await currentSubscription())?.endpoint).toBe(PUSH_ENDPOINT_NEW)

    await disablePush()
    await expect(syncPushOnLogin()).resolves.toBe('done')
    expect(pushApi.subscribe).toHaveBeenCalledTimes(2)
    expect(await currentSubscription()).toBeNull()
  })

  test('로그아웃 중에 누른 켜기는 먼저 끊긴 켜기의 구독 해지를 막지 않는다', async () => {
    const browser = stubPushBrowser()
    const { held, release } = await holdSubscribe()
    const first = expect(enable()).rejects.toThrow(PUSH_ABORTED)
    await vi.waitFor(() => expect(held).toHaveBeenCalled())
    const logout = startLogout()
    await expect(enable()).rejects.toThrow(PUSH_ABORTED)
    release()
    await first
    logout.finish()
    expect(browser.unsubscribed).toBe(1)
    expect(await currentSubscription()).toBeNull()
  })

  test('겹친 로그아웃은 모두 끝나야 새 켜기를 받는다', async () => {
    stubPushBrowser({ key: sameKey(), permission: 'granted' })
    const first = startLogout()
    const second = startLogout()
    first.finish()
    first.finish()
    await expect(enable()).rejects.toThrow(PUSH_ABORTED)
    second.finish()
    await enable()
    expect(pushApi.subscribe).toHaveBeenCalledTimes(1)
  })

  test('로그아웃이 끝날 때까지 새 켜기·재등록을 막고, 끝나면 다시 받는다', async () => {
    stubPushBrowser({ key: sameKey(), permission: 'granted' })
    const logout = startLogout()
    // 서버 매핑을 지우는 동안과 서버 로그아웃을 기다리는 동안(end 뒤) 모두 막힌다.
    await expect(enable()).rejects.toThrow(PUSH_ABORTED)
    await logout.cleared
    logout.end()
    await expect(enable()).rejects.toThrow(PUSH_ABORTED)
    await expect(syncPushOnLogin()).resolves.toBe('done')
    expect(pushApi.subscribe).not.toHaveBeenCalled()
    logout.finish()
    await enable()
    expect(pushApi.subscribe).toHaveBeenCalledTimes(1)
  })

  test('서버 로그아웃을 기다리는 동안 권한 창을 연 켜기는 로그아웃이 끝난 뒤 허용해도 등록하지 않는다', async () => {
    stubPushBrowser()
    const logout = startLogout()
    await logout.cleared
    logout.end()
    const { promise, release } = gate()
    const enabling = enablePush(PUSH_SERVER_KEY, promise.then(() => 'granted' as const))
    logout.finish()
    release()
    await expect(enabling).rejects.toThrow(PUSH_ABORTED)
    expect(pushApi.subscribe).not.toHaveBeenCalled()
  })
})

describe('isPushLogoutOf (WP-3461)', () => {
  test('적힌 사용자만 가리키고, 적히지 않은 값은 모두를 가리킨다', () => {
    expect(isPushLogoutOf('1000:7', 7)).toBe(true)
    expect(isPushLogoutOf('1000:7', 8)).toBe(false)
    expect(isPushLogoutOf('1000', 8)).toBe(true)
    expect(isPushLogoutOf(null, 8)).toBe(true)
  })
})
