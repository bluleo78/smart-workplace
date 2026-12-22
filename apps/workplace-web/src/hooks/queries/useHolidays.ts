import { keepPreviousData, queryOptions, useQuery } from '@tanstack/react-query'

import { holidayApi } from '@/api/holidays'
import { EMPTY_HOLIDAYS, type HolidayMap, holidaysByDate } from '@/lib/restDays'

import { calendarKeys } from './calendarKeys'

/** 공휴일 쿼리 옵션 — 페이지(useHolidays)와 첫 진입 미리 요청이 같은 키·함수·신선도를 쓴다. */
export function holidaysQueryOptions(from: string, to: string) {
  return queryOptions({
    queryKey: calendarKeys.holidays(from, to),
    queryFn: () => holidayApi.list(from, to).then((r) => holidaysByDate(r.data)),
    staleTime: 60 * 60 * 1000,
  })
}

/**
 * [from,to](yyyy-MM-dd) 범위의 공휴일 맵. 공휴일 표는 거의 바뀌지 않아 1시간 동안 신선하게 둔다.
 * 로딩·실패면 빈 맵 — 캘린더는 토·일 색만 보이고 이름만 빠진 채 깨지지 않는다.
 * enabled 가 false 면 조회하지 않는다(쓰지 않는 범위를 받지 않으려고 — 모바일에서 닫힌 작은 달력 등).
 * 범위가 바뀌면(달 넘기기·날짜 고르기) 새 응답이 올 때까지 앞 범위의 맵을 그대로 보인다 — 겹치는 날의 색·이름이 잠깐 사라졌다
 * 돌아오는 깜빡임을 막으려고(keepPreviousData). 앞 맵은 날짜 키라 새 범위 밖 날은 그 칸이 없어 영향이 없다.
 */
export function useHolidays(from: string, to: string, { enabled = true }: { enabled?: boolean } = {}): HolidayMap {
  const { data } = useQuery({
    ...holidaysQueryOptions(from, to),
    placeholderData: keepPreviousData,
    enabled,
  })
  return data ?? EMPTY_HOLIDAYS
}
