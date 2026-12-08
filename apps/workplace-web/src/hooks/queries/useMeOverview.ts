// 「내 작업 · 개요」(WP-1484) 조회 훅 — 개요 한 화면과 홈 위젯용 어제/오늘 요약, 업무 프로파일(WP-1485) 조회·다시 분석.
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { analyzeWorkProfile, fetchMeOverview, fetchMeToday, fetchWorkProfile } from '../../api/meOverview'
import type { MeOverviewPeriod, MetricsGranularity } from '../../types/meOverview'
import { useLocalDateKey } from '../useLocalDateKey'

export const meOverviewKeys = {
  all: ['me-overview'] as const,
  overview: (period: MeOverviewPeriod, granularity: MetricsGranularity) => [...meOverviewKeys.all, period, granularity] as const,
  today: (localDate?: string) => [...meOverviewKeys.all, 'today', ...(localDate ? [localDate] : [])] as const,
  workProfile: (period: MeOverviewPeriod) => [...meOverviewKeys.all, 'work-profile', period] as const,
}

/**
 * 개요 한 화면 — 기간·칸 단위를 바꾸는 동안 앞 결과를 그대로 보여 화면이 스켈레톤으로 깜빡이지 않게 한다(keepPreviousData).
 * retry:false — 실패를 곧장 다시 시도 안내로 보인다(홈 위젯과 같은 방침, #205).
 */
export function useMeOverview(period: MeOverviewPeriod, granularity: MetricsGranularity) {
  return useQuery({
    queryKey: meOverviewKeys.overview(period, granularity),
    queryFn: () => fetchMeOverview(period, granularity),
    placeholderData: keepPreviousData,
    retry: false,
  })
}

/** 서버 오늘 재조회 주기(ms) — 서버 날짜 경계를 넘긴 뒤 옛 날짜로 세는 시간을 이 안으로 제한한다. */
const TODAY_REFETCH_MS = 5 * 60_000
/**
 * 어제/오늘 요약 — 홈 「내 작업」 위젯 한 줄·요약의 서버(워크스페이스) 「오늘」. 미리보기(카탈로그)에서는 부르지 않는다.
 * 쿼리 키에 로컬 날짜를 넣어(WP-2564) 자정을 넘겨 열어 둔 홈이 어제 날짜 캐시를 들고 있지 않고 다시 받는다 —
 * 공용 훅 한 곳이라 요약·내 작업 위젯의 키가 어긋나지 않는다. 키가 바뀌는 동안은 앞 값을 그대로 둬 스켈레톤·값 점프가 없다.
 * 그 앞 값은 어제 키의 자리 데이터(isPlaceholderData)라 날짜·요약으로는 쓰면 안 된다(WP-2571) — 소비처가 isPlaceholderData 로 거른다
 * (useSynthesisToday 기준일·MyTasksBody 요약 줄). 이슈 목록처럼 날짜에 기대지 않는 부분은 앞 값 그대로 보인다.
 * 서버 날짜 경계(타임존 차)는 주기·포커스 재조회로 따라간다. 조회는 끝까지 기다려 요약 줄(어제 완료·마감 지남…)의 데이터를 채운다 —
 * 기준일을 로컬로 확정하는 대기 상한·고정은 useSynthesisToday 몫이다(조회와 기준일 확정을 떼어 둔다).
 */
export function useMeToday(options?: { enabled?: boolean }) {
  return useMeTodayQuery(useLocalDateKey(), options)
}

/**
 * useMeToday 의 조회 본체 — 키에 쓸 로컬 날짜를 호출부가 준다. 그 날짜로 서버 값과 비교해야 하는 호출부(WP-2574 기준일 줄)가
 * 날짜 구독(useLocalDateKey)을 하나만 두고 같은 키를 쓰게 한다.
 */
export function useMeTodayQuery(localDate: string, options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: meOverviewKeys.today(localDate),
    queryFn: fetchMeToday,
    placeholderData: keepPreviousData,
    retry: false,
    enabled: options?.enabled ?? true,
    // 서버 날짜는 로컬 자정과 다른 시각(서버·브라우저 타임존 차)에도 넘어가므로, 보이는 동안 주기적으로·창이 다시 보일 때 다시 받는다.
    refetchInterval: TODAY_REFETCH_MS,
    refetchOnWindowFocus: 'always',
  })
}

/** 업무 프로파일 분석 중(PENDING)일 때 다시 읽는 간격 — 분석이 끝나면 멈춘다. */
const WORK_PROFILE_POLL_MS = 3000

/**
 * 업무 프로파일(WP-1485) — 기간마다 따로 캐시한다. PENDING 이면 3초마다 다시 읽어 끝난 결과로 바꾼다.
 * retry:false — 개요와 같은 방침으로 실패를 곧장 카드 안 다시 시도로 보인다.
 */
export function useWorkProfile(period: MeOverviewPeriod) {
  return useQuery({
    queryKey: meOverviewKeys.workProfile(period),
    queryFn: () => fetchWorkProfile(period),
    retry: false,
    refetchInterval: (q) => (q.state.data?.status === 'PENDING' ? WORK_PROFILE_POLL_MS : false),
  })
}

/** 「다시 분석」 — 응답에 실린 프로파일(STARTED 면 PENDING)로 캐시를 바로 바꿔, 카드가 곧장 분석 중으로 바뀌고 다시 읽기가 시작되게 한다. */
export function useAnalyzeWorkProfile(period: MeOverviewPeriod) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: () => analyzeWorkProfile(period),
    onSuccess: (res) => {
      queryClient.setQueryData(meOverviewKeys.workProfile(period), res.profile)
    },
  })
}
