// 인증 뒤 첫 주소가 /calendar 면 태그·일정·공휴일을 미리 요청한다(WP-3215).
// 페이지 청크를 받아 실행한 뒤에야 쿼리가 나가던 직렬 구간을 users/me 직후로 당겨, 청크 받기와 나란히 돌린다.
import type { QueryClient } from '@tanstack/react-query'
import { startOfDay } from 'date-fns'

import { CALENDAR_ROOT_PATH } from '@/lib/calendarPath'
import { mobileWidthStore } from '@/lib/mobile/mediaQueryStore'
import type { StorageOwner } from '@/lib/userScopedKey'

import { calendarQueryRanges, initialCalendarView } from './calendarInitialRange'
import { calendarEventsQueryOptions } from './queries/useCalendarEvents'
import { calendarTagsQueryOptions } from './queries/useCalendarTags'
import { holidaysQueryOptions } from './queries/useHolidays'

// 문서당 한 번 — /calendar 주소에서 요청을 보냈으면 true. 다른 주소 호출은 소비하지 않는다(로그인 뒤 /calendar 로 올 수 있게).
let done = false

/** 테스트 전용 — 문서당 한 번 플래그를 되돌린다. */
export function resetInitialCalendarPrefetchForTest(): void {
  done = false
}

/**
 * 첫 주소가 /calendar(끝 슬래시 허용)면 tags·events·holidays 를 페이지와 같은 쿼리 키로 미리 요청한다 — 문서당 한 번.
 * 보기·기준일은 페이지의 초기값과 같게 계산한다(저장된 마지막 보기 → 기본 보기, 기준일은 오늘).
 * 모바일 목록 보기는 본문 events 조회가 꺼져 있어 events 를 보내지 않는다.
 * 딥링크 쿼리(?eventId·new 등)는 읽지 않는다 — 페이지가 늘 오늘·첫 보기로 마운트해 이 범위를 먼저 조회하므로(날짜 이동은 일정 단건 조회 뒤)
 * 미리 받은 요청이 그대로 쓰인다(WP-3215).
 *
 * 반환값: 요청을 보냈으면 모든 prefetch(와 실패 캐시 정리)가 끝날 때 resolve 하는 promise(절대 reject 하지 않는다 —
 * prefetchQuery 는 던지지 않는다). AuthContext 가 첫 마운트 전에 이를 기다려 페이지가 데이터와 함께 한 번에 그려지게 한다(WP-3236).
 * 보내지 않았으면(주소 불일치·이미 보냄) undefined.
 */
export function startInitialCalendarPrefetch(
  queryClient: QueryClient,
  owner: StorageOwner,
  opts: { pathname?: string; now?: Date; mobile?: boolean } = {},
): Promise<void> | undefined {
  if (done) return undefined
  // 모바일 판정은 페이지(useIsMobile)와 같은 스냅숏으로 읽는다 — 실시간 값(get)은 폭 경계를 넘는 순간 갈려 키가 어긋날 수 있다
  const { pathname = window.location.pathname, now = new Date(), mobile = mobileWidthStore.getSnapshot() } = opts
  if (!CALENDAR_ROOT_PATH.test(pathname)) return undefined
  const view = initialCalendarView(owner, mobile)
  const ranges = calendarQueryRanges(view, startOfDay(now), mobile)
  // 아무도 보기 전에 실패로 끝났으면 실패 캐시를 지운다 — 남겨 두면 나중에 마운트한 페이지가 오류 상태로 시작한다.
  const cleanup = (queryKey: readonly unknown[]) => {
    const cached = queryClient.getQueryCache().find({ queryKey, exact: true })
    if (cached?.state.status === 'error' && cached.getObserversCount() === 0) {
      queryClient.removeQueries({ queryKey, exact: true })
    }
  }
  // 서로 기다리지 않게 한꺼번에 보낸다 — 모바일 목록 보기면 events 는 빠진다
  const queries = [
    calendarTagsQueryOptions(),
    holidaysQueryOptions(ranges.holidays.from, ranges.holidays.to),
    ...(ranges.events ? [calendarEventsQueryOptions(ranges.events.from, ranges.events.to)] : []),
  ]
  // 동기 구간(보기·범위 계산·쿼리 옵션 구성)이 던졌을 땐 표시를 세우지 않는다 — 세우면 그 문서에서 다시 시도하지 못한다(WP-3236 리뷰 후속).
  // 그래서 요청을 보내기 직전, 동기 구간이 모두 끝난 뒤에 세운다.
  done = true
  return Promise.all(
    queries.map((query) =>
      queryClient.prefetchQuery(query as Parameters<QueryClient['prefetchQuery']>[0]).then(() => cleanup(query.queryKey)),
    ),
  ).then(() => undefined)
}
