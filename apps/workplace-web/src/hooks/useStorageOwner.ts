// 사용자별 localStorage 설정의 주인(userScopedKey 에 넘길 값)을 로그인 상태에서 만든다.
import { useAuth } from '@/hooks/useAuth'
import type { StorageOwner } from '@/lib/userScopedKey'

/** 지금 로그인 사용자·워크스페이스의 저장 주인. 로그인 전이면 null(기록·복원하지 않는다). */
export function useStorageOwner(): StorageOwner | null {
  const { user, activeTenant } = useAuth()
  const userId = user?.id
  const tenantId = activeTenant?.tenantId ?? null
  return userId === undefined ? null : { userId, tenantId }
}
