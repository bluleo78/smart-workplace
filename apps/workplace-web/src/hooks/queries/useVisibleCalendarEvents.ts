import { useMemo } from 'react'

import { isEventVisible } from '@/lib/calendar'

import { useCalendarEvents } from './useCalendarEvents'
import { useCalendarLayers } from './useCalendarLayers'
import { useCalendars } from './useCalendars'

/**
 * 캘린더 표시 설정을 따르는 범위 일정 조회(WP-2199) — 캘린더 화면 사이드바에서 끈 캘린더·「초대받은 일정」의 일정을 뺀다.
 * useCalendarEvents 를 그대로 불러 쿼리 키(요청 합치기·실시간 무효화)를 유지하고, 거름은 select 가 아니라 useMemo 로 한다.
 * - 내 캘린더 목록이 오기 전에는 내 캘린더/초대를 가를 수 없어 isLoading 을 true 로 둔다(숨길 일정이 잠깐 비치지 않게). data 는 원본 그대로.
 * - 목록 조회가 실패하면 거르지 않고 일정을 그대로 보인다(일정이 통째로 사라지는 것보다 낫다).
 * - enabled=false 면 두 조회 모두 따라 멈춘다.
 */
export function useVisibleCalendarEvents(from: string, to: string, opts?: { enabled?: boolean }) {
  const enabled = opts?.enabled ?? true
  const events = useCalendarEvents(from, to, { enabled })
  const calendars = useCalendars({ enabled })
  const layers = useCalendarLayers()

  const data = useMemo(() => {
    if (!events.data || !calendars.data) return events.data
    const mine = new Set(calendars.data.map((c) => c.id))
    return events.data.filter((e) => isEventVisible(layers, mine, e))
  }, [events.data, calendars.data, layers])

  // 목록 로딩 중 판정은 enabled 일 때만 — isLoading(=fetching && pending)이라 비활성 조회는 false 다.
  // isPending 도 같이 맞춘다 — 목록이 아직이면 data 가 거르지 않은 원본이라, isPending 만 보는 사용처에 숨길 일정이 비치지 않게.
  return { ...events, data, isLoading: events.isLoading || calendars.isLoading, isPending: events.isPending || (enabled && calendars.isPending) }
}
