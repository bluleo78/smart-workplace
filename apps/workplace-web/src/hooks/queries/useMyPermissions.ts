// 내 권한 코드 조회(WP-3108) — 설정 관리 화면의 라우트 가드(AdminRoute)와 사이드바가 같은 쿼리 키로 한 번만 부른다.
// ADMIN 은 모든 관리 화면을 열 수 있어 물을 필요가 없고(요청 수를 그대로 둔다), 비로그인도 묻지 않는다.
import { useQuery } from '@tanstack/react-query'

import { authApi } from '@/api/auth'
import { useAuth } from '@/hooks/useAuth'

/** 로딩 전·ADMIN·비로그인에 돌려줄 빈 목록 — 렌더마다 새 배열이 되지 않게 모듈에 하나만 둔다. */
const NO_PERMISSIONS: readonly string[] = []

/** 내 권한 쿼리 키. */
export const myPermissionsKey = ['auth', 'me', 'permissions'] as const

export interface MyPermissions {
  /** 내가 가진 권한 코드. 아직 못 읽었거나 조회하지 않으면 빈 목록. */
  permissions: readonly string[]
  /** 처음 읽는 중 — 조회하지 않는 경우(ADMIN·비로그인)는 false. */
  isLoading: boolean
  /** 조회에 실패했고 받아 둔 권한도 없다 — 호출처가 「권한 없음」과 구분해 안내한다. */
  isError: boolean
  /** 다시 읽는다 — 「다시 시도」에 연결한다. */
  refetch: () => void
}

export function useMyPermissions(): MyPermissions {
  const { isAdmin, isAuthenticated } = useAuth()
  const query = useQuery({
    queryKey: myPermissionsKey,
    queryFn: authApi.myPermissions,
    enabled: isAuthenticated && !isAdmin,
    staleTime: 30_000,
  })
  return {
    permissions: query.data ?? NO_PERMISSIONS,
    // v5 의 isLoading 은 isPending && isFetching — enabled=false 면 pending 이어도 false 가 된다.
    isLoading: query.isLoading,
    // 이미 받아 둔 권한이 있으면 백그라운드 재조회만 실패해도 오류로 보지 않는다 — 열려 있던 관리 화면이 오류 화면으로 바뀌지 않게.
    isError: query.isError && query.data === undefined,
    refetch: () => void query.refetch(),
  }
}
