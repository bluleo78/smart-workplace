// 설정 관리 화면 라우트 가드(WP-3108) — ADMIN 역할이 아니라 「화면 → 필요한 권한」 표(lib/adminAccess)로 판정한다.
// 판정 순서: 로딩 → ADMIN(전부 열기) → 표에 없는 주소(ADMIN 만) → 권한 조회 중/실패 → 권한 보유 여부.
// 홈으로 조용히 보내지 않고 「권한 없음」을 안내한다. 권한을 못 읽은 것과 권한이 없는 것은 다른 안내로 가른다.
import { Outlet, useLocation } from 'react-router-dom'

import { LoadErrorState } from '@/components/LoadErrorState'
import { PermissionDenied } from '@/components/PermissionDenied'
import { useMyPermissions } from '@/hooks/queries/useMyPermissions'
import { canOpenAdminScreen, findAdminScreen, requiredPermissionLabel } from '@/lib/adminAccess'

import { useAuth } from '../hooks/useAuth'

/** 로딩 문구 — 인증 확인 중과 권한 조회 중이 같은 화면을 쓴다. */
function Loading() {
  return (
    <div className="flex min-h-screen items-center justify-center">
      <div className="text-muted-foreground">Loading...</div>
    </div>
  )
}

export function AdminRoute() {
  const { isAdmin, isLoading } = useAuth()
  const { pathname } = useLocation()
  // 권한 조회는 ADMIN·비로그인이면 하지 않는다(훅이 enabled 로 막는다) — 그래서 훅은 조건 없이 부른다.
  const my = useMyPermissions()

  if (isLoading) return <Loading />
  if (isAdmin) return <Outlet />

  const screen = findAdminScreen(pathname)
  // 표에 없는 관리 경로는 닫힌 쪽 — ADMIN 만 열 수 있다.
  if (!screen) return <PermissionDenied requiredLabel={requiredPermissionLabel(undefined)} />

  // 권한 조회 중에 「권한 없음」이 깜빡이지 않게 기다린다.
  if (my.isLoading) return <Loading />
  // 못 읽은 것은 권한이 없는 것이 아니다 — 다시 시도를 준다.
  if (my.isError) {
    return (
      <LoadErrorState
        title="권한을 확인하지 못했습니다"
        onRetry={my.refetch}
        testId="admin-permission-error"
        titleAs="h1"
      />
    )
  }

  if (canOpenAdminScreen(screen, { isAdmin, permissions: my.permissions })) return <Outlet />
  return <PermissionDenied requiredLabel={requiredPermissionLabel(screen)} />
}
