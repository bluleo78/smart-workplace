// 도움말이 장을 보일지 판정하는 접근 정보(WP-3109) — 관리자 여부와 내 권한 코드.
// 관리자가 아니어도 권한으로 관리 화면을 연 구성원에게 그 화면의 도움말 장이 보이게 한다.
import { useMemo } from 'react'

import { useMyPermissions } from '@/hooks/queries/useMyPermissions'
import { useAuth } from '@/hooks/useAuth'

import type { HelpAccess } from './helpNav'

/** 현재 사용자의 도움말 접근 — 같은 값이면 같은 객체를 돌려줘 useCallback·useMemo 의존성이 흔들리지 않는다. */
export function useHelpAccess(): HelpAccess {
  const { isAdmin } = useAuth()
  const { permissions } = useMyPermissions()
  return useMemo(() => ({ isAdmin, permissions }), [isAdmin, permissions])
}
