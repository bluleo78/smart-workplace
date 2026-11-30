import { useEffect, useState } from 'react'

import { useAuth } from '@/hooks/useAuth'
import { type CalendarLayers, loadLayers } from '@/lib/calendar'

/**
 * 캘린더 표시 설정(끈 캘린더·초대받은 일정 토글) 읽기 훅(WP-2199).
 * 캘린더 화면이 사용자·워크스페이스별 localStorage 에 저장한 값을 홈 등 다른 화면이 같은 주인으로 읽는다.
 * 마운트 때 저장소를 읽어 캘린더 화면에서 토글한 뒤 돌아오면 바로 반영되고,
 * 다른 탭의 변경은 window 'storage' 이벤트로 따라간다(같은 탭의 쓰기에는 이벤트가 오지 않는다 — 화면이 다시 마운트될 때 읽는다).
 */
export function useCalendarLayers(): CalendarLayers {
  const { user, activeTenant } = useAuth()
  const userId = user?.id ?? 0
  const tenantId = activeTenant?.tenantId ?? null
  const [layers, setLayers] = useState<CalendarLayers>(() => loadLayers({ userId, tenantId }))
  // 주인(사용자·워크스페이스)이 바뀌면 렌더 중에 새 주인의 값으로 다시 읽는다 — 앞 사용자의 숨김 설정이 남지 않게.
  const [ownerKey, setOwnerKey] = useState(`${userId}:${tenantId}`)
  if (ownerKey !== `${userId}:${tenantId}`) {
    setOwnerKey(`${userId}:${tenantId}`)
    setLayers(loadLayers({ userId, tenantId }))
  }

  useEffect(() => {
    // 어떤 키가 바뀌었든(또는 저장소 전체 비움 key=null) 다시 읽는다 — loadLayers 가 이 주인의 키만 읽으므로 안전하다.
    const onStorage = () => setLayers(loadLayers({ userId, tenantId }))
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [userId, tenantId])

  return layers
}
