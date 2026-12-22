// 캘린더 조회 범위 계산 — CalendarPage 와 첫 진입 미리 요청(initialCalendarPrefetch)이 같은 함수를 써 쿼리 키가 어긋나지 않게 한다 (WP-3215).
import { format, startOfDay, subDays } from 'date-fns'

import { loadLastView, visibleRange } from '@/lib/calendar'
import { agendaChunkRange } from '@/lib/calendarAgenda'
import type { StorageOwner } from '@/lib/userScopedKey'
import type { CalendarViewType } from '@/types/calendar'

import { AGENDA_MAX_CHUNKS } from './queries/useAgendaChunks'

/** 공휴일 조회용 시작 날짜(yyyy-MM-dd) — 조회 범위 from(ISO)을 서버가 받는 날짜 형식으로 줄인다. */
export function holidayDateKey(iso: string): string {
  return format(new Date(iso), 'yyyy-MM-dd')
}

/** 공휴일 조회용 끝 날짜(yyyy-MM-dd) — 조회 범위 to 는 배타 끝(다음 날 00:00)이고 서버는 포함 범위라, 하루를 빼 마지막 보이는 날로 맞춘다. */
export function holidayEndDateKey(iso: string): string {
  return format(subDays(new Date(iso), 1), 'yyyy-MM-dd')
}

/**
 * 보기·기준일에서 본문이 요청하는 범위를 구한다.
 * events: 모바일 목록(agenda)은 청크 조회가 따로 하므로 본문 events 조회가 꺼져 null, 그 밖엔 visibleRange.
 * holidays: 날짜 키(yyyy-MM-dd). 모바일 목록은 기준일부터 최대 청크까지 한 번에(청크마다 키가 바뀌어 깜박이지 않게), 그 밖엔 visibleRange 를 줄인 값.
 */
export function calendarQueryRanges(
  view: CalendarViewType,
  anchor: Date,
  mobile: boolean,
): { events: { from: string; to: string } | null; holidays: { from: string; to: string } } {
  const mobileAgenda = mobile && view === 'agenda'
  const visible = visibleRange(view, anchor)
  const holidayRange = mobileAgenda
    ? { from: startOfDay(anchor).toISOString(), to: agendaChunkRange(anchor, AGENDA_MAX_CHUNKS - 1).to }
    : visible
  return {
    events: mobileAgenda ? null : visible,
    holidays: { from: holidayDateKey(holidayRange.from), to: holidayEndDateKey(holidayRange.to) },
  }
}

/** 페이지가 처음 고르는 보기 — 저장된 마지막 보기, 없으면 모바일 agenda · 데스크톱 month. */
export function initialCalendarView(owner: StorageOwner, mobile: boolean): CalendarViewType {
  return loadLastView(owner, mobile) ?? (mobile ? 'agenda' : 'month')
}
