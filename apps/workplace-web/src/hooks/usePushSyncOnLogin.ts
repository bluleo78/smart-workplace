// 앱 진입(로그인·새로고침·테넌트 전환) 때 이 기기의 푸시 구독을 서버에 다시 등록한다.
// 한 번의 실패로 스위치는 켜짐인데 알림이 오지 않는 상태가 남지 않게, 앱을 열어 둔 채 성공할 때까지 다시 시도한다 (WP-3359).
import { useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'

import { onIdentityChange } from '../lib/auth/identityChange'
import { abortPushRequests, isPushLogoutOf, PUSH_LOGOUT_KEY, syncPushOnLogin } from '../lib/push/subscription'
import { pushKeys } from './queries/usePush'

/** 실패 뒤 다시 시도하기까지의 대기 — 마지막 간격은 성공할 때까지 반복한다 (WP-3359). */
const PUSH_SYNC_RETRY_DELAYS_MS = [5_000, 30_000, 120_000, 600_000]

/** 사용자가 바뀌면 처음부터 다시 시도한다 — 계정 전환 시 구독 소유자 이전·VAPID 키 변경 재구독 (WP-3359). */
export function usePushSyncOnLogin(userId: number | undefined): void {
  const qc = useQueryClient()

  useEffect(() => {
    if (userId === undefined) return
    let cancelled = false
    // 다시 시도를 기다리는 동안에만 값이 있다 — 시도 중에는 undefined 라 겹쳐 시도하지 않는다 (WP-3359).
    let timer: number | undefined
    let failures = 0

    const attempt = async () => {
      timer = undefined
      const result = await syncPushOnLogin(() => cancelled)
      // 'retry' 만 실패다 (WP-3359).
      if (cancelled || result !== 'retry') return
      // 서버 키 교체 중 실패하면 브라우저 구독이 없을 수 있다 — 스위치가 실제 상태를 다시 읽게 한다 (WP-3359).
      void qc.invalidateQueries({ queryKey: pushKeys.device })
      const delay = PUSH_SYNC_RETRY_DELAYS_MS[Math.min(failures, PUSH_SYNC_RETRY_DELAYS_MS.length - 1)]
      failures += 1
      timer = window.setTimeout(() => void attempt(), delay)
    }

    // 네트워크가 돌아오면 남은 대기를 건너뛴다 (WP-3359).
    const onOnline = () => {
      if (cancelled || timer === undefined) return
      window.clearTimeout(timer)
      void attempt()
    }

    const stop = () => {
      cancelled = true
      window.clearTimeout(timer)
    }
    // 다른 탭에서 로그아웃하면 이 탭의 토큰이 남아 있어도 다시 등록하지 않고(WP-3359), 나가 있는 등록도 끊는다(WP-3461).
    // 다른 사용자의 로그아웃이면 그대로 둔다 — 만료된 옛 탭의 로그아웃이 지금 사용자의 등록을 막지 않게 (WP-3461).
    const onStorage = (e: StorageEvent) => {
      if (e.key !== PUSH_LOGOUT_KEY || !isPushLogoutOf(e.newValue, userId)) return
      stop()
      abortPushRequests()
    }

    // 로그아웃은 서버 매핑을 지운 뒤에야 user 를 비운다 — 그 사이의 다시 시도가 등록을 되살리지 않게 시작하는 즉시 멈춘다 (WP-3359).
    const offIdentityChange = onIdentityChange(stop)
    window.addEventListener('storage', onStorage)
    window.addEventListener('online', onOnline)
    void attempt()
    return () => {
      stop()
      offIdentityChange()
      window.removeEventListener('storage', onStorage)
      window.removeEventListener('online', onOnline)
    }
  }, [userId, qc])
}
