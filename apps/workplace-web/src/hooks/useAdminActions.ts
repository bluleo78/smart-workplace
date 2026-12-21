// 관리 화면 쓰기 단추 판정 훅(WP-3109) — 내 권한(useMyPermissions)을 adminActions 표에 넣어 돌려준다.
import { useMemo } from 'react'

import { useMyPermissions } from '@/hooks/queries/useMyPermissions'
import { useAuth } from '@/hooks/useAuth'
import { type AdminActions, adminActions } from '@/lib/adminActions'

/**
 * 단추별 표시 여부 + 권한 로딩 여부(화면 테스트가 판정 완료를 기다리는 데 쓴다). ADMIN 은 권한을 조회하지 않고 전부 true.
 * 로딩·조회 실패 중에는 권한 목록이 비어 전부 false — 확인되기 전에는 닫은 쪽으로 둔다.
 */
export function useAdminActions(): AdminActions & { isLoading: boolean } {
  const { isAdmin } = useAuth()
  const { permissions, isLoading } = useMyPermissions()
  return useMemo(() => ({ ...adminActions({ isAdmin, permissions }), isLoading }), [isAdmin, permissions, isLoading])
}
