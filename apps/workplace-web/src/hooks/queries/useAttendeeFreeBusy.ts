import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { addDays, isValid, startOfDay } from 'date-fns'
import { useMemo } from 'react'

import { companyHolidaysApi } from '@/api/companyHolidays'
import { freeBusyApi } from '@/api/freeBusy'
import { type BusySlot, type FreeBusyPerson, freeBusyWindowEnd, type PersonBusy, SUGGEST_DAYS } from '@/lib/attendeeFreeBusy'
import { formatDateKey } from '@/lib/formatters'

import { calendarKeys } from './calendarKeys'
import { holidaysQueryOptions } from './useHolidays'

/** 서버 FreeBusyService.MAX_USERS — 한 요청에 담을 수 있는 사람 수 */
const MAX_USERS_PER_REQUEST = 30
/** 서버가 받는 조회 창 최대 일수 */
export const MAX_WINDOW_DAYS = 31

interface Options {
  /** 대상 사람(나·중복 제외 후) — 순서가 결과 순서가 되고 이름은 여기 것을 쓴다 */
  targets: FreeBusyPerson[]
  /** 내 userId — 가능 판정에만 쓰려고 함께 조회한다(people 에는 넣지 않는다). 없으면 나는 조회하지 않는다 */
  selfId?: number
  /** 고른 날(추천 5일 창의 첫날) */
  day: Date
  /** 고른 끝 — 여러 날 일정의 요약이 끝까지 보도록 조회 창을 늘린다(없거나 잘못되면 5일 창) */
  end?: Date
  /** 편집 중인 일정 id — 자기 자신이 바쁨으로 잡히지 않게 서버에서 뺀다 */
  excludeEventId?: number
  enabled: boolean
  /** 막대가 펼쳐졌는지 — 공휴일·회사 휴무일은 추천 칩에만 쓰이므로 펼쳤을 때만 조회한다 */
  expanded?: boolean
}

/**
 * 일정 창 참석자 빈 시간(WP-3171): [day 0시, day+5일 0시) 의 바쁨 구간과 그 5일의 쉬는 날(주말 제외 — 공휴일·회사 휴무일)을 가져온다.
 * 회사 휴무일 조회 실패는 빈 집합으로 둔다 — 추천만 덜 정확할 뿐 빈 시간 표시를 막지 않으려고.
 * 키의 userIds 는 정렬해 같은 사람 묶음이면 같은 캐시를 쓴다.
 * 조회 끝은 max(day+5일, end) 를 day+31×24시간(서버 한도, 밀리초 — 서머타임 날에도 넘지 않게)으로 자른다. 사람이 30명을 넘으면 나눠 병렬로 부른 뒤 합친다.
 * 나(selfId)는 같은 요청 묶음에 더해 조회하되 people 과 분리해 self 로 돌려준다(행·인원엔 안 들고 가능 판정에만 쓰인다). 대상이 0명이면 나만으로는 조회하지 않는다.
 * windowEnd 는 실제 조회 창 끝, truncated 는 고른 끝이 그 창을 넘는지(31일 넘는 일정)로 화면이 요약을 창 안으로 자르는 데 쓴다.
 * day 가 잘못된 날짜(입력 도중의 빈 값 등)면 날짜 계산 없이 자리표시 키로 두고 조회하지 않는다(RangeError 방지).
 */
export function useAttendeeFreeBusy({ targets, selfId, day, end, excludeEventId, enabled, expanded = false }: Options) {
  const dayValid = isValid(day)
  const from = dayValid ? startOfDay(day) : null
  const to = from ? freeBusyWindowEnd(from, end, SUGGEST_DAYS, MAX_WINDOW_DAYS) : null
  const fromIso = from ? from.toISOString() : 'invalid'
  const toIso = to ? to.toISOString() : 'invalid'
  const fromKey = from ? formatDateKey(from) : 'invalid'
  const toKey = from ? formatDateKey(addDays(from, SUGGEST_DAYS - 1)) : 'invalid'
  const userIds = targets.map((t) => t.userId)
  // 조회 대상 = 대상 사람 + 나(중복이면 한 번만). 나를 맨 뒤에 둬 응답 순서·키가 대상 순서를 해치지 않게 한다
  const queryIds = selfId != null && !userIds.includes(selfId) ? [...userIds, selfId] : userIds
  const active = enabled && dayValid

  const query = useQuery({
    queryKey: calendarKeys.freeBusy(queryIds, fromIso, toIso, excludeEventId),
    queryFn: async () => {
      // 서버는 한 번에 30명까지만 받으므로 묶음으로 나눠 병렬 조회하고 users 를 이어 붙인다
      const chunks: number[][] = []
      for (let i = 0; i < queryIds.length; i += MAX_USERS_PER_REQUEST) chunks.push(queryIds.slice(i, i + MAX_USERS_PER_REQUEST))
      const results = await Promise.all(
        chunks.map((ids) => freeBusyApi.query({ userIds: ids, from: fromIso, to: toIso, excludeEventId }).then((r) => r.data)),
      )
      return { users: results.flatMap((r) => r.users) }
    },
    enabled: active && userIds.length > 0,
    // 실패 안내를 너무 늦게 보이지 않게 한 번만 다시 시도한다(기본 3회는 몇 초 동안 불러오는 중으로 남는다).
    // 날짜가 바뀌어 새 응답을 기다리는 동안 앞 응답을 그대로 둔다 — 펼친 막대가 통째로 사라졌다 돌아오며 깜빡이지 않게.
    // 앞 응답은 isPlaceholderData 로 알리고, 화면이 요약을 「불러오는 중…」으로 바꾸고 막대를 흐리게 보인다.
    placeholderData: keepPreviousData,
    retry: 1,
  })

  // 공휴일은 앞 범위 맵을 placeholder 로 쓰지 않는다 — 날짜를 바꾼 직후 옛 범위 맵으로 추천 칩을 그리면 새 범위의 공휴일이 빠진다(WP-3171 리뷰 후속)
  // 회사 휴무일처럼 다시 시도하지 않는다 — 실패를 끝난 것으로 보고 칩을 곧바로 보이게(다시 시도 동안 칩이 숨지 않게)
  const publicHolidays = useQuery({ ...holidaysQueryOptions(fromKey, toKey), enabled: active && expanded, retry: false })
  const company = useQuery({
    queryKey: calendarKeys.companyHolidayDays(fromKey, toKey),
    queryFn: () => companyHolidaysApi.listDays(fromKey, toKey),
    staleTime: 60 * 60 * 1000,
    enabled: active && expanded,
    retry: false,
  })

  // 쉬는 날 — 두 조회(공휴일·회사 휴무일)가 이 범위로 끝나기 전엔 null 이고, 화면은 그동안 추천 칩을 그리지 않는다(빈 집합이면 쉬는 날을 추천하므로).
  // 실패도 끝난 것으로 본다(실패는 빈 집합 — 추천만 덜 정확할 뿐 칩을 영영 막지 않게).
  const restDaysSettled = expanded && !publicHolidays.isPending && !company.isPending
  const restDays = useMemo(() => {
    if (!restDaysSettled) return null
    const set = new Set<string>(publicHolidays.data?.keys() ?? [])
    for (const h of company.data ?? []) set.add(h.date)
    return set
  }, [restDaysSettled, publicHolidays.data, company.data])

  // 응답을 targets 순서로 맞춘다 — 응답에 없는 사람은 바쁨 없음으로 본다.
  // 이름·순서가 바뀌어도 따라가도록 targets 자체를 의존성으로 둔다(호출처가 targets 를 메모해 넘긴다).
  // 내 바쁨(self)은 응답에 내가 없거나 selfId 가 없으면 바쁨 없음으로 본다. 한 번 만든 byId 에서 둘 다 뽑는다.
  const { people, self } = useMemo<{ people: PersonBusy[] | undefined; self: BusySlot[] }>(() => {
    if (!query.data) return { people: undefined, self: [] }
    const byId = new Map(query.data.users.map((u) => [u.userId, u]))
    return {
      people: targets.map((t) => ({ userId: t.userId, name: t.name, busy: byId.get(t.userId)?.busy ?? [] })),
      self: selfId == null ? [] : (byId.get(selfId)?.busy ?? []),
    }
  }, [query.data, targets, selfId])

  return { people, self, windowEnd: to ?? day, truncated: !!end && isValid(end) && !!to && end.getTime() > to.getTime(), isLoading: query.isLoading, isPlaceholderData: query.isPlaceholderData, isError: query.isError, refetch: query.refetch, restDays }
}
