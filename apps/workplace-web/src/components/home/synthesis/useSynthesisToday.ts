// 요약 위젯의 「오늘」 기준일(WP-2564) — 서버(워크스페이스) 오늘(GET /me/overview/today 의 today)을 쓴다.
// 내 작업 위젯의 「마감 지남」이 이 값을 기준으로 세므로, 요약의 「오늘 마감」·내 작업 행도 같은 날짜로 세야 브라우저 타임존이
// 서버와 달라도 같은 이슈가 두 분류에 잡히지 않는다.
// 자정을 넘겨 쿼리 키가 바뀐 동안의 자리 데이터(어제 키의 서버 날짜, WP-2571)는 기준일로 쓰지 않고 로컬 날짜로 센다 — 새 응답이 오면 바뀐다.
// 서버 오늘 조회는 useMeToday 와 같은 쿼리 키(같은 로컬 날짜로 useMeTodayQuery 를 부르고, anchor 쿼리의 fetchQuery 도 진행 중인 그 요청에 합쳐진다)라 SynthesisLayer·useSynthesisCounts·MyTasksBody 가 함께 써도 요청은 하나다.
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'

import { fetchMeToday } from '@/api/meOverview'
import { meOverviewKeys, useMeTodayQuery } from '@/hooks/queries/useMeOverview'
import type { ListQueryWithLoading } from '@/hooks/useListUnavailable'
import { useLocalDateKey } from '@/hooks/useLocalDateKey'

/** 서버 오늘을 기다리는 상한(ms) — 넘기거나 실패하면 그 로컬 날짜 동안 기준일을 로컬로 고정한다(조회 자체는 끝까지 계속된다). */
export const TODAY_WAIT_MS = 2000

/** 기준일 출처 — server: 서버 오늘을 쓴다 / local: 응답이 늦거나 실패해 로컬 날짜로 고정했다. */
type TodayAnchor = 'server' | 'local'

/**
 * 홈 위젯 기준일 yyyy-MM-dd. enabled=false(카탈로그 미리보기)면 요청하지 않고 로컬 날짜를 쓴다.
 * ready — 기준일이 확정됐는지(서버 응답·실패·대기 상한 중 먼저 온 것, 또는 조회 안 함). false 인 동안 마감 의존 수·행은 로딩으로 둬야
 * 로컬 날짜로 센 값이 서버 날짜가 도착하며 바뀌는 깜빡임·값 점프가 없다.
 * 자리 데이터(isPlaceholderData)는 ready 로 보되 기준일은 로컬 날짜다 — 오프라인(조회 paused)이어도 목록을 가리지 않고, 어제 날짜로 세지도 않는다.
 * 같은 키 재조회가 실패해도 이미 받은 서버 날짜는 자리 데이터가 아니라 그대로 쓴다.
 * serverKey — 기준일로 확정된 서버 오늘(WP-2574). 기준이 local(지연·실패)·응답 전·자리 데이터·조회 안 함이면 null — 기준일 한 줄의 표시 조건.
 * localKey — 서버 오늘 조회 키에 쓴 이 기기 날짜. 기준일 줄은 이 값과 비교하고 오늘 일정 범위도 이 값으로 잡는다 — 렌더마다 new Date() 로
 * 다시 재면 자정 직후 조회 키가 아직 안 바뀐(최대 60초) 사이에 앞 날짜 서버 값과 새 기기 날짜를 비교하게 된다.
 * waiting — 기준일이 확정되지 않아 화면이 기다리는 조회(WP-3604). 끊김 판정에 묶어 넣는다. 확정된 뒤(자정 넘김의 자리 데이터 포함)에는 비어 목록을 가리지 않는다.
 * 기준일을 쓰는 곳은 ready 와 waiting 을 늘 함께 본다 — 끊기면 ready 는 참이 되지 않아, ready 만 보면 뼈대에 갇힌다(WP-3604).
 *
 * 기준 출처(server/local)는 로컬 날짜마다 한 번만 정해 쿼리 캐시에 둔다 — 같은 키를 쓰는 요약·내 작업 위젯이 같은 결론을 내고,
 * 실패·지연으로 local 이 된 날은 늦게 온 서버 응답으로 수·분류가 그 자리에서 바뀌지 않는다. 서버 오늘 조회(useMeToday)는 이와 별개로
 * 계속 돌아 요약 줄 데이터를 채우고(포커스·주기 재조회 포함), 기준이 server 인 날은 그 값의 날짜 변경을 그대로 따른다.
 */
export function useSynthesisToday(enabled = true): {
  todayKey: string
  ready: boolean
  serverKey: string | null
  localKey: string
  waiting: ListQueryWithLoading[]
} {
  const localDate = useLocalDateKey()
  const queryClient = useQueryClient()
  // 날짜 구독(useLocalDateKey)을 하나만 두고 그 날짜로 조회 키를 잡는다 — useMeToday 와 같은 키다.
  const server = useMeTodayQuery(localDate, { enabled })
  const anchor = useQuery<TodayAnchor>({
    queryKey: ['home-today-anchor', localDate],
    queryFn: async () => {
      // useMeToday 와 같은 키로 받는다 — 진행 중인 요청에 합쳐지고, 결과는 그 쿼리 캐시에도 들어간다.
      const answered = queryClient
        .fetchQuery({ queryKey: meOverviewKeys.today(localDate), queryFn: fetchMeToday })
        .then((): TodayAnchor => 'server', (): TodayAnchor => 'local')
      const timedOut = new Promise<TodayAnchor>((resolve) => setTimeout(() => resolve('local'), TODAY_WAIT_MS))
      return Promise.race([answered, timedOut])
    },
    enabled,
    staleTime: Infinity,
    retry: false,
    // 자정을 넘겨 키가 바뀌는 동안 앞 날짜의 확정을 그대로 두어 스켈레톤으로 돌아가지 않는다.
    placeholderData: keepPreviousData,
  })
  const ready = !enabled || anchor.isSuccess
  // 자리 데이터(앞 날짜 키의 서버 오늘, WP-2571)는 기준일로 쓰지 않는다 — anchor 도 앞 날짜 확정을 자리 데이터로 들고 있어 함께 걸러야 한다.
  const serverToday = server.isPlaceholderData ? undefined : server.data?.today
  const serverKey = enabled && anchor.data === 'server' && serverToday ? serverToday : null
  // 서버 값이 없을 때의 기준일도 조회 키의 기기 날짜다 — 렌더 시각으로 재면 자정 직후 날짜 확인 전에 마감·일정이 다른 날로 세진다(WP-2574 리뷰 후속).
  const todayKey = serverKey ?? localDate
  return { todayKey, ready, serverKey, localKey: localDate, waiting: ready ? [] : [anchor] }
}
