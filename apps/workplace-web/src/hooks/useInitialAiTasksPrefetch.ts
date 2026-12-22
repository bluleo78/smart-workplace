// 인증 뒤 첫 주소가 AI 위임 작업(/me/ai-tasks)이면 목록·건수를 미리 요청한다(WP-3218).
// 화면 청크를 받은 뒤에야 useAiTasks·useAiTaskCounts 가 요청을 내던 직렬 구간을, 청크 받기·users/me 와 나란히 돌려 첫 셸 렌더에 실제 행을 그린다.
import type { QueryClient } from '@tanstack/react-query'
import { useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'

import { useAuth } from '@/hooks/useAuth'
import { AI_TASKS_PATH } from '@/lib/aiTasksPath'
import { navigatesInPlace, peekPendingPushTarget } from '@/lib/push/openTarget'
import { removeIfUnobservedError } from '@/lib/removeIfUnobservedError'
import { registerTestReset } from '@/lib/testResets'
import { aiTaskParams } from '@/pages/me/aiTasks/aiTaskParams'

import { aiTaskCountsQuery, aiTasksListQuery } from './queries/useAiTasks'

// 문서당 한 번만 — AI 위임 작업 주소에서 요청을 보냈거나, 앱 셸(AppLayout)이 첫 커밋 뒤에 한 번 불렀으면 true 다.
// 토큰 직후 경로(AuthContext)가 해당 주소가 아닌 곳(예: /login)에서 불린 것은 소비하지 않아, 로그인 뒤 셸의 첫 호출이 이 주소면 요청할 수 있다.
// 그러나 셸의 첫 호출은 주소와 무관하게 소비한다 — 「첫 진입」 한정이라 처음 다른 화면에서 열린 뒤 나중에 옮겨 오면 요청하지 않는다.
let done = false

/** 테스트 전용 — 문서당 한 번 플래그를 되돌린다. */
export function resetInitialAiTasksPrefetchForTest(): void {
  done = false
}

// 테스트가 끝날 때마다 플래그를 되돌린다 — 이 주소로 셸을 띄우는 다른 테스트 파일이 앞 테스트 순서에 기대지 않게(WP-3218).
registerTestReset(resetInitialAiTasksPrefetchForTest)

/**
 * 첫 주소의 목록(무한 쿼리)·상태별 건수를 요청한다 — done·경로 판정 없이 요청만(호출자가 정한다).
 * 화면과 같은 쿼리 정의(aiTasksListQuery·aiTaskCountsQuery)·같은 URL→파라미터 변환(aiTaskParams)을 써 같은 키로 캐시를 채운다.
 * AI별 보기(view=agents)는 다른 데이터를 쓰므로 받지 않는다.
 */
function requestAiTasks(queryClient: QueryClient, searchString: string): void {
  const search = new URLSearchParams(searchString)
  if (search.get('view') === 'agents') return
  const { list, counts } = aiTaskParams(search)
  const listQuery = aiTasksListQuery(list)
  const countsQuery = aiTaskCountsQuery(counts)
  // 재시도는 앱 전역 정책 그대로 둔다 — 이슈 상세 미리 받기와 같은 이유(화면이 진행 중 요청에 붙으면 이 요청의 재시도 설정을 따른다).
  void queryClient.prefetchInfiniteQuery(listQuery).then(() => removeIfUnobservedError(queryClient, listQuery.queryKey))
  void queryClient.prefetchQuery(countsQuery).then(() => removeIfUnobservedError(queryClient, countsQuery.queryKey))
}

type Place = { pathname: string; search: string }

/**
 * 미리 요청할 주소를 고른다 — 대기 푸시 목적지(WP-2116)가 없으면 현재 주소, 같은 테넌트에서 제자리 이동하는 목적지면 그 주소,
 * 다른 테넌트 전환 목적지면 null(건너뜀).
 */
function pickPlace(location: Place, activeTenantId: number | null): Place | null {
  const pending = peekPendingPushTarget()
  if (!pending) return location
  if (!navigatesInPlace(pending, activeTenantId)) return null
  // safeTarget 을 거친 같은 origin 상대 경로라 new URL 이 던지지 않는다.
  const { pathname, search } = new URL(pending.url, window.location.origin)
  return { pathname, search }
}

/**
 * 첫 주소(대기 푸시 목적지가 있으면 그 목적지)가 /me/ai-tasks 면 목록·건수를 미리 요청한다 — 문서당 한 번.
 * 토큰 직후 경로(AuthContext)가 먼저 부르고, 토큰 직후 경로와 셸 훅이 모두 여기서 판정한다(startInitialHomePrefetch 와 같은 방식).
 */
export function startInitialAiTasksPrefetch(
  queryClient: QueryClient,
  location: Place = window.location,
  activeTenantId: number | null = null,
): void {
  if (done) return
  const place = pickPlace(location, activeTenantId)
  if (!place || !AI_TASKS_PATH.test(place.pathname)) return
  done = true
  requestAiTasks(queryClient, place.search)
}

/** AppLayout 첫 커밋 뒤 미리 요청 — 토큰 직후 경로가 이미 돌았으면 아무것도 하지 않는다. */
export function useInitialAiTasksPrefetch(): void {
  const queryClient = useQueryClient()
  const { activeTenant } = useAuth()
  const activeTenantId = activeTenant?.tenantId ?? null
  useEffect(() => {
    if (done) return
    startInitialAiTasksPrefetch(queryClient, window.location, activeTenantId)
    done = true
    // 첫 커밋 뒤 한 번만 — 테넌트 변경으로 다시 돌지 않게 activeTenantId 는 의존성에서 뺀다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queryClient])
}
