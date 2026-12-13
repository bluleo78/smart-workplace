import { queryOptions, useQuery } from '@tanstack/react-query'

import { calendarApi } from '../../api/calendar'
import type { CalendarEvent } from '../../types/calendar'
import { calendarKeys } from './calendarKeys'

// 범위 일정 조회 옵션 — useCalendarEvents 와 모바일 목록의 청크 조회(useAgendaChunks)가 같은 키·조회 함수를 공유해
// 캐시와 실시간 무효화(calendarKeys.all 접두)가 양쪽에 똑같이 적용되게 한다(WP-136).
export function calendarEventsQueryOptions(from: string, to: string) {
  return queryOptions<CalendarEvent[]>({
    queryKey: calendarKeys.range(from, to),
    queryFn: () => calendarApi.list(from, to).then((r) => r.data),
    staleTime: 10_000,
    refetchOnWindowFocus: false,
  })
}

// 가시 범위의 일정 조회.
export function useCalendarEvents(from: string, to: string, options?: { enabled?: boolean }) {
  return useQuery({ ...calendarEventsQueryOptions(from, to), enabled: options?.enabled ?? true })
}

// 단건 일정 조회 — 알림 딥링크(?eventId=)로 특정 일정 상세를 열 때 사용 (#659).
// id 가 null 이면 비활성화. 삭제됐거나 접근 권한 없는 일정은 404/403 → 폴백 처리는 호출부(CalendarPage) 책임.
export function useCalendarEvent(id: number | null) {
  return useQuery<CalendarEvent>({
    queryKey: id != null ? calendarKeys.event(id) : ['calendar', 'events', 'none'],
    queryFn: () => calendarApi.get(id as number).then((r) => r.data),
    enabled: id != null,
    retry: false,
    // 딥링크로 들어올 때마다 서버 상태를 따른다 — 앱 기본 staleTime(30초) 안에 다시 들어와도 신선한 캐시를 쓰지 않고 재조회해
    // 그 사이 삭제·권한 상실이 반영되게 한다(WP-2789). 연 뒤엔 호출부가 id 를 null 로 꺼 추가 요청은 없다.
    staleTime: 0,
    // 다시 연결될 때 재조회하지 않는다 — 회차 찾기(목록 조회) 도중 이 조회가 다시 돌면 호출부 effect 가 다시 걸려 찾던 결과를 버리고 목록을 또 부른다.
    refetchOnReconnect: false,
  })
}
