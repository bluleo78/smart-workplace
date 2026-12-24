// src/hooks/queries/usePush.ts
// 푸시 쿼리/뮤테이션 — 서버 config 와 "이 기기" 구독 상태(브라우저 PushManager)를 함께 다룬다.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'

import { pushApi } from '../../api/push'
import { handleApiError } from '../../lib/api-error'
import { currentSubscription, disablePush, enablePush, PUSH_ABORTED } from '../../lib/push/subscription'
import { writeStored } from '../../lib/storageWithFallback'

export const pushKeys = {
  all: ['push'] as const,
  config: ['push', 'config'] as const,
  device: ['push', 'device'] as const,
  enable: ['push', 'enable'] as const,
}

// 인박스 배너의 「켜기를 눌렀는데 아직 성공하지 못했다」 표시(WP-3279). 배너가 언마운트된 사이의 성공·설정 화면에서 켠 것도
// 지워야 해서 훅 수준 onSuccess 에서 지운다. 끄기에 성공해도 지운다 — 권한은 granted 로 남아, 표시가 있으면 스스로 끈
// 사용자에게 배너가 다시 뜬다 (WP-3309).
export const PUSH_ENABLE_ATTEMPT_KEY = 'pushPromptEnableAttempted'

export function usePushConfig() {
  // React Query 가 넘기는 인자가 signal 자리에 들어가지 않게 감싼다 (WP-3461).
  return useQuery({ queryKey: pushKeys.config, queryFn: () => pushApi.config(), staleTime: 5 * 60_000 })
}

/** 이 기기 구독 여부(브라우저 기준). */
export function useDevicePush() {
  return useQuery({
    queryKey: pushKeys.device,
    queryFn: async () => ({ subscribed: (await currentSubscription()) != null }),
    staleTime: Infinity,
  })
}

/**
 * 호출자는 클릭 핸들러에서 requestPushPermission() 을 먼저 호출해 permission 으로 넘긴다.
 * successToast(기본 true): 성공 토스트를 훅 수준 onSuccess 에서 띄운다 — 호출 컴포넌트(인박스 배너 등)가 구독 도중
 * 언마운트돼도 토스트가 사라지지 않게. 설정 화면 토글은 스위치 상태 자체가 피드백이고(즉시 적용 설정 패턴)
 * 우상단 토스트가 오른쪽 끝 토글을 가리므로 false 로 끈다.
 */
export function useEnablePush({ successToast = true }: { successToast?: boolean } = {}) {
  const qc = useQueryClient()
  return useMutation({
    mutationKey: pushKeys.enable,
    mutationFn: ({ vapidPublicKey, permission }: { vapidPublicKey: string; permission: Promise<NotificationPermission> }) =>
      enablePush(vapidPublicKey, permission),
    onSuccess: () => {
      qc.setQueryData(pushKeys.device, { subscribed: true })
      writeStored(PUSH_ENABLE_ATTEMPT_KEY, null)
      if (successToast) toast.success('이 기기에서 알림을 받습니다')
    },
    onError: (e) => {
      // 권한이 denied 면 설정 > 알림·인박스 배너가 차단 안내를 보여준다.
      // 요청 창을 그냥 닫아 default 로 남은 경우는 안내 없이 다시 누를 수 있다.
      // 두 경우 모두 조용히 끝낸다 — DENIED 는 배너 안내, DISMISSED(창 닫기)는 토스트·안내 없이 토글만 꺼진 채 (WP-2614).
      if (e instanceof Error && (e.message === 'PERMISSION_DENIED' || e.message === 'PERMISSION_DISMISSED')) return
      // 로그아웃이 끊은 켜기는 실패가 아니다 (WP-3461).
      if (e instanceof Error && e.message === PUSH_ABORTED) return
      handleApiError(e, '알림을 켜지 못했습니다')
    },
  })
}

export function useDisablePush() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: disablePush,
    onSuccess: () => {
      qc.setQueryData(pushKeys.device, { subscribed: false })
      writeStored(PUSH_ENABLE_ATTEMPT_KEY, null)
    },
    onError: (e) => handleApiError(e, '알림을 끄지 못했습니다'),
  })
}
