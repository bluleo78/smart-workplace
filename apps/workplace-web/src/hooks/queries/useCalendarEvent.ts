import { useQuery } from '@tanstack/react-query'

import { calendarApi } from '../../api/calendar'
import type { CalendarEvent } from '../../types/calendar'

// #460: 단일 일정 상세 — show_event 위젯용. eventId 없으면 비활성(상세 위젯 ID 누락 가드).
export function useCalendarEvent(eventId?: number) {
  return useQuery<CalendarEvent>({
    queryKey: ['calendar', 'event', eventId],
    queryFn: () => calendarApi.get(eventId as number).then((r) => r.data),
    enabled: typeof eventId === 'number' && Number.isFinite(eventId),
    retry: false,
    // WP-2791: 앱 기본 staleTime(30초) 이면 그 사이 삭제·권한 회수된 일정을 다시 열어도 캐시된 옛 내용이 보인다.
    // 위젯 마운트·대화상자 열기마다 서버를 다시 부르게 0 으로 둔다(캐시는 먼저 보이고 뒤에서 갱신된다).
    staleTime: 0,
  })
}
