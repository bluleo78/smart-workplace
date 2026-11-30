import { useMemo } from 'react'

import { isEventVisible } from '@/lib/calendar'

import { useCalendarEvents } from './useCalendarEvents'
import { useCalendarLayers } from './useCalendarLayers'
import { useCalendars } from './useCalendars'

/**
 * 캘린더 표시 설정을 따르는 범위 일정 조회(WP-2199) — 캘린더 화면 사이드바에서 끈 캘린더·「초대받은 일정」의 일정을 뺀다.
 * useCalendarEvents 를 그대로 불러 쿼리 키(요청 합치기·실시간 무효화)를 유지하고, 거름은 select 가 아니라 useMemo 로 한다.
 * - 내 캘린더 목록을 한 번도 못 받은 동안은 내 캘린더/초대를 가를 수 없어 isLoading·isPending 을 true 로 둔다(숨길 일정이 잠깐 비치지 않게). data 는 원본 그대로.
 * - 목록 조회가 실패했으면 거르지 않고 일정을 그대로 보인다(일정이 통째로 사라지는 것보다 낫다). 실패한 뒤 포커스·재시도로 다시 읽는 동안
 *   TanStack 이 목록을 pending 으로 되돌리므로, 「한 번이라도 실패한 적(errorUpdatedAt)」으로 보아 이미 받은 일정이 스켈레톤으로 바뀌지 않게 한다.
 * - enabled=false 면 두 조회 모두 따라 멈춘다.
 * - applyLayers=false 면 표시 설정을 보지 않고 일정을 그대로 돌려준다(내 캘린더 목록도 부르지 않는다) — AI 채팅 위젯처럼 AI 가 말한 일정이 그대로 보여야 하는 곳.
 */
export function useVisibleCalendarEvents(from: string, to: string, opts?: { enabled?: boolean; applyLayers?: boolean }) {
  const enabled = opts?.enabled ?? true
  const applyLayers = opts?.applyLayers ?? true
  const events = useCalendarEvents(from, to, { enabled })
  const calendars = useCalendars({ enabled: enabled && applyLayers })
  const layers = useCalendarLayers()

  const data = useMemo(() => {
    if (!applyLayers || !events.data || !calendars.data) return events.data
    const mine = new Set(calendars.data.map((c) => c.id))
    return events.data.filter((e) => isEventVisible(layers, mine, e))
  }, [applyLayers, events.data, calendars.data, layers])

  // 목록을 아직 한 번도 못 받았고 실패한 적도 없을 때만 목록을 기다리는 중이다(비활성 조회는 기다리지 않는다).
  // 오프라인 등으로 조회가 멈춘(paused) 동안은 언제 올지 몰라 기다리지 않고 일정을 그대로 보인다 — 스켈레톤이 끝없이 남지 않게.
  const waitingCalendars = enabled && applyLayers && !calendars.data && calendars.errorUpdatedAt === 0 && calendars.fetchStatus !== 'paused'
  return { ...events, data, isLoading: events.isLoading || waitingCalendars, isPending: events.isPending || waitingCalendars }
}
