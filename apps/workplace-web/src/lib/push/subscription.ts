// src/lib/push/subscription.ts
// 이 기기의 푸시 구독 수명주기. 브라우저 구독(PushManager)과 서버 매핑(/push/subscriptions)을 함께 관리한다.
// 로그아웃은 서버 매핑만 지운다(브라우저 구독 유지 → 다음 로그인 사용자가 재등록하면 소유자 이전).
import { pushApi } from '../../api/push'
import { writeStored } from '../storageWithFallback'
import { sameApplicationServerKey, urlBase64ToBytes } from './keys'

/** 재등록 1회 시도의 결과 — 'retry' 면 다시 시도할 가치가 있다 (WP-3359). */
export type PushSyncResult = 'done' | 'retry'

// 알림을 끈 횟수. 진행 중인 재등록이 그 사이에 껐는지 알아보는 데 쓴다 (WP-3359).
let disableCount = 0
/** 켜기 횟수 — 끈 뒤 다시 켰으면 버려진 재등록이 구독을 해지하지 않는다 (WP-3359). */
let enableCount = 0
/** 서버로 나가 있는 재등록 요청들 — 로그아웃의 삭제보다 늦게 처리되면 매핑이 되살아난다. 겹칠 수 있어 모두 모아 둔다 (WP-3359). */
const registering = new Set<Promise<void>>()
/** 로그아웃을 다른 탭에 알리는 저장 키 — 그 탭의 남은 재시도가 로그아웃한 계정으로 다시 등록하지 않게 한다 (WP-3359). */
export const PUSH_LOGOUT_KEY = 'pushLoggedOutAt'

/** 현재 기기 구독(서비스워커 미등록·미지원이면 null). */
export async function currentSubscription(): Promise<PushSubscription | null> {
  if (!('serviceWorker' in navigator)) return null
  const reg = await navigator.serviceWorker.getRegistration()
  return reg ? reg.pushManager.getSubscription() : null
}

/**
 * 브라우저 구독 확보 — 키가 다르면(서버 재설치) 해지 후 새로 구독.
 * created 는 이번 호출이 새로 구독했다는 뜻 — 서버 등록이 실패했을 때 되돌릴 대상을 가린다 (WP-3309).
 */
async function ensureSubscription(vapidPublicKey: string): Promise<{ sub: PushSubscription; created: boolean }> {
  const reg = await navigator.serviceWorker.ready
  let sub = await reg.pushManager.getSubscription()
  if (sub && !sameApplicationServerKey(sub.options.applicationServerKey, vapidPublicKey)) {
    await sub.unsubscribe()
    sub = null
  }
  if (sub) return { sub, created: false }
  sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToBytes(vapidPublicKey) })
  return { sub, created: true }
}

/** 권한 요청 — 반드시 클릭 핸들러 안에서 동기적으로 호출한다(iOS 는 사용자 제스처 밖 요청을 거부). */
export function requestPushPermission(): Promise<NotificationPermission> {
  return Notification.requestPermission()
}

/**
 * 푸시 켜기. permission 은 클릭 핸들러에서 이미 시작한 권한 요청 Promise — 여기서 요청하면 React Query 내부 await 뒤라 제스처가 끊긴다.
 * VAPID 키도 미리 로드된 config 에서 받는다.
 * 서버 등록이 실패하면 방금 만든 구독은 해지한다 — 남기면 새로고침 뒤 켜짐으로 보이는데 알림은 오지 않는다.
 * 이미 있던 구독(다른 탭에서 켠 것 등)은 서버에 등록돼 있을 수 있어 그대로 둔다 (WP-3309).
 */
export async function enablePush(vapidPublicKey: string, permission: Promise<NotificationPermission>): Promise<void> {
  enableCount += 1
  const result = await permission
  // 'denied' 만 진짜 차단이다. 권한 창을 닫기만 하면 'default' 로 남아 다시 켤 수 있으므로
  // 차단 안내가 틀린 말이 된다 — 별도 오류(PERMISSION_DISMISSED)로 구분한다 (WP-2614).
  if (result === 'denied') throw new Error('PERMISSION_DENIED')
  if (result !== 'granted') throw new Error('PERMISSION_DISMISSED')
  const { sub, created } = await ensureSubscription(vapidPublicKey)
  try {
    await pushApi.subscribe(sub.toJSON())
  } catch (e) {
    // 해지까지 실패해도 사용자에게 알릴 원인은 서버 등록 오류다 (WP-3309).
    if (created) await sub.unsubscribe().catch(() => undefined)
    throw e
  }
}

/**
 * 푸시 끄기 — 브라우저 구독을 먼저 해지하고 서버 매핑을 지운다.
 * 해지가 실패하면 서버 매핑을 남긴 채 오류로 끝난다 — 먼저 지우면 스위치는 켜짐인데 알림은 오지 않는다 (WP-3359).
 * 서버 삭제 실패는 무시한다 — 해지된 구독의 매핑은 발송이 닿지 않는다.
 */
export async function disablePush(): Promise<void> {
  // 구독 조회보다 먼저 센다 — 키 교체 중이라 지울 구독이 없어도 진행 중인 재등록은 버려져야 한다 (WP-3359).
  disableCount += 1
  let endpoint: string
  try {
    const sub = await currentSubscription()
    if (!sub) return
    endpoint = sub.endpoint
    await sub.unsubscribe()
  } finally {
    // 끄는 도중에 시작한 재등록도 버린다 — 아직 남은 구독을 보고 다시 등록할 수 있다 (WP-3359).
    // 서버 삭제보다 먼저 센다 — 삭제가 늦으면 그 사이에 재등록이 끝난다.
    disableCount += 1
  }
  await pushApi.unsubscribe(endpoint).catch(() => undefined)
}

/**
 * 앱 진입(로그인·새로고침·테넌트 전환) 시 서버 매핑 재등록 1회 시도 — 권한과 구독이 이미 있을 때만. reject 하지 않는다.
 * 'retry' 는 서버·브라우저 호출이 실패했거나 시도 중 알림을 꺼서 버린 경우뿐이고, 더 할 일이 없으면(취소 포함) 'done' 이다 (WP-3359).
 */
export async function syncPushOnLogin(isCancelled: () => boolean = () => false): Promise<PushSyncResult> {
  const startedAt = disableCount
  const enabledAt = enableCount
  // 이 시도를 여기서 그만둬야 하면 그 결과, 계속해도 되면 null — await 를 넘을 때마다 다시 본다 (WP-3359).
  const abandoned = (): PushSyncResult | null => {
    if (isCancelled()) return 'done'
    return disableCount !== startedAt ? 'retry' : null
  }
  try {
    if (!('Notification' in window) || Notification.permission !== 'granted') return 'done'
    const existing = await currentSubscription()
    const afterLookup = abandoned()
    if (afterLookup) return afterLookup
    if (!existing) return 'done'
    const cfg = await pushApi.config()
    const afterConfig = abandoned()
    if (afterConfig) return afterConfig
    if (!cfg.enabled || !cfg.vapidPublicKey) return 'done'
    const { sub, created } = await ensureSubscription(cfg.vapidPublicKey)
    // 구독을 만드는 사이에 껐으면 끄기는 이 구독을 못 봤을 수 있다 — 방금 만든 것은 되돌린다.
    // 취소만 된 경우는 남긴다(다음 진입의 재등록 대상) (WP-3359).
    if (created && disableCount !== startedAt && enableCount === enabledAt) await sub.unsubscribe().catch(() => undefined)
    const beforeRegister = abandoned()
    if (beforeRegister) return beforeRegister
    const request = pushApi.subscribe(sub.toJSON())
    registering.add(request)
    try {
      await request
    } finally {
      registering.delete(request)
    }
    return abandoned() ?? 'done'
  } catch {
    // best-effort — 호출자가 결과를 보고 다시 시도한다 (WP-3359).
    return isCancelled() ? 'done' : 'retry'
  }
}

/**
 * 로그아웃 직전 — 이 기기의 서버 매핑만 삭제.
 * 나가 있는 재등록이 있으면 끝난 뒤 한 번 더 지운다. 먼저 한 번 지워 두므로 그 요청이 멈춰도 삭제는 남는다 (WP-3359).
 * isLogoutOver 가 참이면 삭제를 새로 보내지 않는다 — 로그아웃이 토큰을 비운 뒤의 삭제는 다음 사용자의 토큰으로 나가
 * 그 사람의 등록을 지우거나, 401 로 로그인 화면을 다시 띄운다 (WP-3359).
 */
export async function clearPushOnLogout(isLogoutOver: () => boolean = () => false): Promise<void> {
  writeStored(PUSH_LOGOUT_KEY, String(Date.now()))
  const pending = [...registering]
  try {
    const sub = await currentSubscription()
    if (!sub || isLogoutOver()) return
    // 첫 삭제의 실패는 따로 삼킨다 — 나가 있는 재등록 뒤의 삭제는 그래도 해야 한다 (WP-3359).
    await pushApi.unsubscribe(sub.endpoint).catch(() => undefined)
    if (pending.length === 0) return
    await Promise.allSettled(pending)
    if (isLogoutOver()) return
    await pushApi.unsubscribe(sub.endpoint)
  } catch {
    // 로그아웃을 막지 않는다
  }
}
