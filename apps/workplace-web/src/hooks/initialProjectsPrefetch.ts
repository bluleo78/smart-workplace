// 인증 뒤 첫 주소가 프로젝트 목록(/projects)이면 목록 조회를 users/me 와 나란히 미리 요청한다(WP-3204).
// 페이지 청크 → 마운트 → 목록 조회로 이어지던 직렬 구간을 줄여 카드가 일찍 그려지게 한다. 홈 미리 요청(useInitialHomePrefetch)과 같은 규칙이다.
import type { QueryClient } from '@tanstack/react-query'
import { useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'

import { peekPendingPushTarget } from '@/lib/push/openTarget'
import { removeIfUnobservedError } from '@/lib/removeIfUnobservedError'

import { allProjectsQuery } from './queries/useProjects'

// 문서당 한 번만 — /projects 에서 요청을 보냈거나, 앱 셸 첫 호출이 소비했으면 true 다.
// 대상이 아닌 주소(예: /login)에서 불린 것은 소비하지 않아, 로그인 뒤 처음 /projects 에 닿을 때 요청할 수 있다.
let done = false

// 정확히 /projects(끝 슬래시 허용) 만 대상 — /projects/WP 같은 하위 주소는 목록이 필요 없다.
const PROJECTS_PATH = /^\/projects\/?$/

/** 테스트 전용 — 문서당 한 번 플래그를 되돌린다. */
export function resetInitialProjectsPrefetchForTest(): void {
  done = false
}

/**
 * 첫 주소가 /projects 면 「내 프로젝트 전부」 목록을 미리 요청한다 — 문서당 한 번.
 * 페이지가 쓰는 allProjectsQuery 와 같은 쿼리라 캐시를 그대로 이어 받는다. 재시도는 앱 전역 정책을 따른다.
 */
export function startInitialProjectsPrefetch(queryClient: QueryClient, pathname: string = window.location.pathname): void {
  if (done) return
  // 대상 주소가 아니면 done 을 세우지 않는다 — /login 에서 시작해 /projects 로 오는 경우 나중 호출이 요청할 수 있어야 한다.
  if (!PROJECTS_PATH.test(pathname)) return
  // 대기 중인 푸시 목적지가 있으면 이 화면은 곧 떠난다 — 요청하지 않고 소비도 하지 않는다(셸 훅이 소비).
  if (peekPendingPushTarget()) return
  done = true
  const query = allProjectsQuery()
  // 실패했는데 화면이 아직 안 붙었으면 캐시에서 지워, 페이지가 오류 상태부터 그리지 않게 한다.
  void queryClient.prefetchQuery(query).then(() => removeIfUnobservedError(queryClient, query.queryKey))
}

/**
 * AppLayout 첫 커밋 뒤 미리 요청 — 토큰 직후 경로(AuthContext)가 이미 돌았으면 아무것도 하지 않는다.
 * 셸의 첫 호출은 요청 여부와 무관하게 「첫 진입」을 소비한다 — 앱 안 이동·셸 재마운트에서 다시 돌지 않게.
 */
export function useInitialProjectsPrefetch(): void {
  const queryClient = useQueryClient()
  useEffect(() => {
    if (done) return
    startInitialProjectsPrefetch(queryClient)
    done = true
    // 첫 커밋 뒤 한 번만.
  }, [queryClient])
}
