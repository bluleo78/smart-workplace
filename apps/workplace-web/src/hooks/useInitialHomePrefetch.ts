// 인증 뒤 첫 주소가 홈(/)이면 대시보드 레이아웃과 알림 목록 첫 쪽을 미리 요청한다(WP-3220).
// 홈 청크 → /me/dashboard → 위젯 마운트 → 알림 목록으로 이어지던 직렬 구간을 users/me 와 나란히 돌려 첫 화면을 앞당긴다.
import type { QueryClient } from '@tanstack/react-query'
import { useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'

import { mobileWidthStore } from '@/lib/mobile/mediaQueryStore'
import { peekPendingPushTarget } from '@/lib/push/openTarget'
import { removeIfUnobservedError } from '@/lib/removeIfUnobservedError'

import { dashboardLayoutQuery } from './queries/useDashboard'
import { notificationsListQuery } from './queries/useNotifications'

// 문서당 한 번만 — 홈 주소에서 요청을 보냈거나, 앱 셸 첫 호출이 소비했으면 true 다.
// 홈이 아닌 주소(예: /login)에서 불린 것은 소비하지 않아, 로그인 뒤 처음 홈에 닿을 때 요청할 수 있다.
let done = false

/** 테스트 전용 — 문서당 한 번 플래그를 되돌린다. */
export function resetInitialHomePrefetchForTest(): void {
  done = false
}

/**
 * 첫 주소가 정확히 `/` 면 레이아웃(현재 폭의 기기)과 알림 목록 첫 쪽을 미리 요청한다 — 문서당 한 번.
 * 재시도는 앱 전역 정책 그대로 둔다(useInitialIssuePrefetch 와 같은 이유 — 화면이 진행 중 요청에 붙으면 이 요청의 설정을 따른다).
 */
export function startInitialHomePrefetch(queryClient: QueryClient, pathname: string = window.location.pathname): void {
  if (done) return
  // 홈이 아니면 done 을 세우지 않는다 — /login 에서 시작해 홈으로 오는 경우 나중 호출이 요청할 수 있어야 한다.
  if (pathname !== '/') return
  // 알림 탭으로 로그인해 대기 중인 푸시 목적지가 있으면 홈은 곧 떠난다 — 요청하지 않는다(done 도 세우지 않아 셸 훅이 소비한다).
  // 토큰 직후 경로(AuthContext)와 셸 훅이 모두 이 함수를 거치므로 여기 한 곳에서 거른다.
  if (peekPendingPushTarget()) return
  done = true
  const layout = dashboardLayoutQuery(mobileWidthStore.getSnapshot() ? 'mobile' : 'desktop')
  // 레이아웃에 알림 위젯이 있는지 기다리지 않고 함께 보낸다 — 레이아웃 응답 뒤로 미루면 다시 직렬이 된다.
  // 위젯을 뺀 사람에게는 첫 진입마다 알림 목록 한 번이 남지만, 나란히 보내는 것이 이 미리 요청의 목적이라 감수한다.
  const notifications = notificationsListQuery()
  void queryClient.prefetchQuery(layout).then(() => removeIfUnobservedError(queryClient, layout.queryKey))
  void queryClient.prefetchInfiniteQuery(notifications).then(() => removeIfUnobservedError(queryClient, notifications.queryKey))
}

/**
 * AppLayout 첫 커밋 뒤 미리 요청 — 토큰 직후 경로(AuthContext)가 이미 돌았으면 아무것도 하지 않는다(WP-3220).
 * 대기 중인 푸시 목적지가 있으면 셸이 `/` 에서 떠도 곧 그리로 이동하므로 요청하지 않는다.
 * 셸의 첫 호출은 요청 여부와 무관하게 「첫 진입」을 소비한다 — 이후 앱 안 이동·셸 재마운트에서 다시 돌지 않게(useInitialIssuePrefetch 와 같은 규칙).
 */
export function useInitialHomePrefetch(): void {
  const queryClient = useQueryClient()
  useEffect(() => {
    if (done) return
    startInitialHomePrefetch(queryClient)
    done = true
    // 첫 커밋 뒤 한 번만.
  }, [queryClient])
}
