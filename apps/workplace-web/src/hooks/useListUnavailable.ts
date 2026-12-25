// 목록이 「불러오지 못함」(첫 조회 실패·연결 끊김)인지와 그 안내(LoadErrorState)의 props — 드라이브 목록 화면과 메일(useMailListUnavailable)이 함께 쓴다(WP-3513).
import type { UseQueryResult } from '@tanstack/react-query'
import type { ReactNode } from 'react'

import { LIST_PAUSED_DESCRIPTION, LIST_PAUSED_LABEL } from '@/hooks/useNextPageRequest'
import { failedWithoutData, pausedWithoutData, useFailureKindWithoutData, useInterruptedWithoutData } from '@/lib/queryFailure'

/** 판정과 다시 시도에 쓰는 필드만 — useQuery·useInfiniteQuery 결과를 그대로 넘긴다. */
export type ListQuery = Pick<
  UseQueryResult<unknown>,
  'data' | 'errorUpdateCount' | 'isPlaceholderData' | 'fetchStatus' | 'isError' | 'isFetching' | 'refetch'
>

/** 조회 여러 개를 묶어 볼 때 쓰는 형 — 「받는 중」(isLoading)을 더한다(WP-3604). */
export type ListQueryWithLoading = ListQuery & Pick<UseQueryResult<unknown>, 'isLoading'>

/**
 * 받은 적 없이 실패했거나 끊겨 멈췄으면 errorProps(목록 대신 그릴 안내)를 준다 — 실패 ↔ 끊김이 같은 안내라 단추·초점이 이어진다.
 * 끊김 안내는 다시 연결돼 받는 동안에도 남는다. paused 는 실제로 멈춰 있는지(ListPausedStatus 가 읽는다).
 * key 는 보고 있는 대상(출처·검색어 등) — 바뀌면 앞 대상의 끊김을 잇지 않는다.
 * failedProps 는 실패 안내에만 더 싣는 것(서버 사유·해결 단추) — 없으면 LoadErrorState 기본 문구를 쓴다.
 */
export function useListUnavailable(
  query: ListQuery,
  key: unknown,
  failedTitle: string,
  failedProps?: { error: unknown; action?: ReactNode },
) {
  const interrupted = useInterruptedWithoutData(query, key)
  const paused = pausedWithoutData(query)
  if (!interrupted && !failedWithoutData(query)) return { paused, errorProps: null }
  const copy = interrupted ? { title: LIST_PAUSED_LABEL, description: LIST_PAUSED_DESCRIPTION } : { title: failedTitle, ...failedProps }
  return { paused, errorProps: { queries: [query], paused, muted: interrupted, ...copy } }
}

/**
 * {@link useListUnavailable} 에 실패 종류(kind = classify(error))를 더한다(WP-3565) — 권한 없음·만료처럼 종류마다 다른 안내를 그리는 화면용.
 * 다시 부르는 동안 error 가 비어도 앞 종류를 잇고, 끊김은 앞선 실패와 무관하게 끊김으로 알리므로 null 이다.
 * 받아 둔 데이터가 있는 재조회 실패에는 errorProps 없이 kind 만 준다.
 */
export function useListUnavailableKind<T>(
  query: ListQuery & Pick<UseQueryResult, 'error'>,
  key: unknown,
  failedTitle: string,
  classify: (error: unknown) => T,
) {
  const { paused, errorProps } = useListUnavailable(query, key, failedTitle)
  const failureKind = useFailureKindWithoutData(query, key, classify)
  return { paused, errorProps, kind: errorProps?.muted ? null : failureKind }
}
