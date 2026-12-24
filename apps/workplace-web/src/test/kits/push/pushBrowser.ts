// 푸시 가능한 브라우저 가짜 — jsdom 에 없는 serviceWorker·PushManager·Notification 을 스텁한다.
// 구독 수명주기(lib/push/subscription)와 알림 설정 화면의 기기 푸시 테스트가 함께 쓴다. 정리는 테스트가 끝날 때 자동(onTestFinished).
import { onTestFinished, vi } from 'vitest'

/** 65바이트(0x04 + 0*64) base64url — 서버 VAPID 공개키 대용(e2e/fixtures/push-mock 과 같은 값). */
export const PUSH_SERVER_KEY = 'B' + 'A'.repeat(86)
/** stubPushBrowser 의 key 로 미리 만들어 두는 이전 구독의 endpoint. */
export const PUSH_ENDPOINT_OLD = 'https://push.example.test/sub/old'
/** 브라우저가 새로 구독할 때 돌려주는 endpoint. */
export const PUSH_ENDPOINT_NEW = 'https://push.example.test/sub/new'

/** 서버 키(0x04 0… 0)와 마지막 바이트만 다른 이전 키 — 서버를 다시 설치해 키가 바뀐 상황. */
export function oldPushKey(): ArrayBuffer {
  const old = new Uint8Array(65)
  old[0] = 4
  old[64] = 1
  return old.buffer
}

interface PushBrowserOptions {
  /** 이전 구독의 applicationServerKey. 생략하면 구독 없이 시작하고, null 이면 키 없는 구독이 이미 있다. */
  key?: ArrayBuffer | null
  /** Notification.permission. 기본 'default'. */
  permission?: NotificationPermission
  /** requestPermission 의 결과. 기본은 permission 그대로. */
  requested?: NotificationPermission
}

/** 푸시 가능한 브라우저를 스텁한다. 돌려주는 객체의 unsubscribed 로 해지 횟수를 본다. */
export function stubPushBrowser(opts: PushBrowserOptions = {}) {
  const permission = opts.permission ?? 'default'
  const state = { unsubscribed: 0 }
  const make = (endpoint: string, key: ArrayBuffer | null) => {
    const sub = {
      endpoint,
      options: { applicationServerKey: key },
      toJSON: () => ({ endpoint, keys: { p256dh: 'p256dh-fake', auth: 'auth-fake' } }),
      unsubscribe: async () => {
        state.unsubscribed += 1
        current = null
        return true
      },
    }
    return sub
  }
  let current: ReturnType<typeof make> | null = opts.key === undefined ? null : make(PUSH_ENDPOINT_OLD, opts.key)
  const registration = {
    pushManager: {
      getSubscription: async () => current,
      subscribe: async () => (current = make(PUSH_ENDPOINT_NEW, null)),
    },
  }
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: {
      getRegistration: async () => registration,
      ready: Promise.resolve(registration),
      // 앱 셸이 알림 클릭 메시지를 구독한다 — 페이지 테스트에서도 쓸 수 있게 빈 구현을 둔다 (WP-3461).
      addEventListener: () => {},
      removeEventListener: () => {},
    },
  })
  vi.stubGlobal('PushManager', class {})
  vi.stubGlobal('Notification', { permission, requestPermission: async () => opts.requested ?? permission })
  onTestFinished(() => {
    vi.unstubAllGlobals()
    Reflect.deleteProperty(navigator, 'serviceWorker')
  })
  return state
}
