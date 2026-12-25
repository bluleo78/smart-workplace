// 조회 실패 표시 판정(WP-881) — 실패 안내(LoadErrorState·WidgetError)를 다시 부르는 동안에도 그대로 두기 위한 공용 기준.
// TanStack Query 는 데이터 없이 실패한 쿼리를 다시 부르면 status 를 'pending' 으로 돌린다 — 그래서 isLoadingError·isError 로
// 안내를 그리면 다시 시도를 누르는 순간 안내가 사라졌다가(「불러오는 중…」·빈 상태) 다시 실패하면 새로 그려져,
// 키보드 초점이 body 로 사라졌다. 실패 횟수(errorUpdateCount)는 다시 부르는 중에도 남으므로 그것으로 판정한다.

import type { FetchStatus, QueryClient, QueryKey } from '@tanstack/react-query'
import { useState } from 'react'

import { isNotFoundError, isNotFoundOrForbiddenError } from '@/lib/api-error'

/** 판정에 쓰는 쿼리 상태 — useQuery·useInfiniteQuery 결과 그대로 넘긴다. */
export type QueryFailureState = { data?: unknown; errorUpdateCount: number; isPlaceholderData?: boolean }

/**
 * 첫 조회가 실패해 아직 (이 키의) 데이터가 없다 — 다시 부르는 중(pending)에도 참. isLoadingError 대신 쓴다.
 * placeholderData(이전 키 데이터 유지)가 있으면 data 가 차 있어도 이 키의 데이터가 아니므로 없는 것으로 본다.
 */
export function failedWithoutData(q: QueryFailureState): boolean {
  return lacksData(q) && q.errorUpdateCount > 0
}

/**
 * 첫 데이터를 받기 전에 연결이 끊겨 조회가 멈췄다(WP-3281·WP-3370) — 멈춘 조회는 실패(isError)도 받는 중도 아니라 따로 본다.
 * 이미 받은 데이터가 있는 재조회 멈춤은 아니다. 다시 연결되면 조회가 스스로 이어진다.
 */
export function pausedWithoutData(q: Omit<QueryFailureState, 'errorUpdateCount'> & { fetchStatus: FetchStatus }): boolean {
  return lacksData(q) && q.fetchStatus === 'paused'
}

/**
 * 끊겨 멈춘 적이 있고 아직 (이 키의) 데이터가 없다(WP-3473) — 다시 연결돼 받는 중(pending)에도 참이라,
 * 끊김 안내와 그 단추·초점을 뼈대로 바꾸지 않고 남긴다. 데이터가 오거나 실패(isError)하거나 key(보고 있는 대상)가
 * 바뀌면 거짓이고 기억을 지운다. 실제로 멈춰 있는지(status 안내·단추 잠금)는 {@link pausedWithoutData} 로 본다.
 */
export function useInterruptedWithoutData(
  q: Omit<QueryFailureState, 'errorUpdateCount'> & { fetchStatus: FetchStatus; isError: boolean },
  key: unknown,
): boolean {
  return useHeldWhilePending(pausedWithoutData(q), lacksData(q) && !q.isError, key)
}

/** 조회 묶음 판정에 쓰는 상태 — 홑 조회 상태에 「받는 중」 표시(isLoading)를 더한다. */
type GroupQuery = Omit<QueryFailureState, 'errorUpdateCount'> & { fetchStatus: FetchStatus; isError: boolean; isLoading: boolean }

/**
 * {@link useInterruptedWithoutData} 의 조회 여러 개 묶음판(WP-3604) — 하나라도 데이터 없이 멈춘 적이 있고 아직 받는 중인 것이 남았다.
 * 꺼져 있는(idle) 조회는 기다리지 않는다 — 앞 조회가 실패해 뒤 조회가 영영 안 켜지면 실패 안내로 넘어가야 한다.
 * isLoading 을 따로 보는 까닭: useVisibleCalendarEvents 는 일정을 받고도 캘린더 목록을 기다리는 동안 isLoading 만 참이다.
 */
export function useAnyInterruptedWithoutData(queries: GroupQuery[], key: unknown): boolean {
  const pending = queries.some((q) => q.isLoading || (lacksData(q) && !q.isError && q.fetchStatus !== 'idle'))
  return useHeldWhilePending(queries.some(pausedWithoutData), pending, key)
}

/** 목록 대신 「불러오지 못함」 안내를 그릴지 — 첫 조회 실패이거나 끊김(다시 받는 동안 포함). 안내의 문구까지 필요하면 useListUnavailable 을 쓴다(WP-3565). */
export function useUnavailableWithoutData(
  q: QueryFailureState & { fetchStatus: FetchStatus; isError: boolean },
  key: unknown,
): boolean {
  const interrupted = useInterruptedWithoutData(q, key)
  return interrupted || failedWithoutData(q)
}

/** 멈춘(paused) 적이 있으면 끝나지 않은(pending) 동안 참을 잇는다 — key(보고 있는 대상)가 바뀌거나 끝나면 기억을 지운다. */
function useHeldWhilePending(paused: boolean, pending: boolean, key: unknown): boolean {
  const [held, setHeld] = useState<{ key: unknown } | null>(null)
  const interrupted = paused || (held !== null && held.key === key && pending)
  // 렌더 중 보정 — 이미 맞는 값이면 다시 쓰지 않아 렌더가 되풀이되지 않는다.
  if (paused) {
    if (held === null || held.key !== key) setHeld({ key })
  } else if (!interrupted && held !== null) {
    setHeld(null)
  }
  return interrupted
}

/** 받아 둔 것의 다시 받기가 실패한 뒤 다시 부르다 연결이 끊겨 멈췄다(WP-3491) — 내용은 있고 실패 안내만 남은 상태. */
export function pausedAfterFailure(q: { isError: boolean; fetchStatus: FetchStatus }): boolean {
  return q.isError && q.fetchStatus === 'paused'
}

/**
 * {@link pausedAfterFailure} 인 적이 있고 아직 끝나지 않았다(WP-3491) — 다시 연결돼 받는 중에도 참이라, 끊김 안내가 그 순간 실패 안내(alert)로
 * 바뀌어 다시 읽히지 않는다. 성공하거나 다시 실패하거나 key(보고 있는 대상)가 바뀌면 거짓이고 기억을 지운다.
 */
export function useInterruptedAfterFailure(q: { isError: boolean; fetchStatus: FetchStatus }, key: unknown): boolean {
  return useHeldWhilePending(pausedAfterFailure(q), q.isError && q.fetchStatus === 'fetching', key)
}

/** 이 키의 데이터가 아직 없다 — 이전 키 데이터를 보이는 중(placeholderData)도 없는 것으로 본다. */
function lacksData(q: Pick<QueryFailureState, 'data' | 'isPlaceholderData'>): boolean {
  return q.data === undefined || q.isPlaceholderData === true
}

/**
 * 캐시에 있는 조회 상태로 {@link failedWithoutData} 를 판정한다(WP-3064 리뷰) — 렌더 밖(onMutate 등)에서
 * QueryClient 만으로 판정할 때 쓴다. `QueryState` 에는 `isPlaceholderData` 가 없어 그 필드는 넣지 않는다
 * (캐스트로 읽으면 늘 undefined — placeholder 는 쿼리 데이터가 아니라 관찰자 화면 값이라 state.data 로 드러나지 않고,
 * 없는 데이터로 이미 걸러진다).
 */
export function failedWithoutDataInCache(qc: QueryClient, key: QueryKey): boolean {
  const state = qc.getQueryState(key)
  return failedWithoutData({ data: state?.data, errorUpdateCount: state?.errorUpdateCount ?? 0 })
}

/** 실패 안내를 그릴지 — 지금 실패 상태(isError, 데이터가 남은 재조회 실패 포함)이거나 첫 실패 뒤 다시 부르는 중. isError 대신 쓴다. */
export function showsLoadError(q: QueryFailureState & { isError: boolean }): boolean {
  return q.isError || failedWithoutData(q)
}

/**
 * 대상 화면 전체를 「불러올 수 없음」 안내로 바꿀지(WP-3057) — 데이터 없이 실패했거나, 데이터가 있어도 재조회가 403·404(권한 잃음·삭제)로 실패했다.
 * 데이터가 있는 채 5xx·네트워크로 한 번 실패한 재조회는 일시 실패라 보던 화면(입력 중인 폼)을 지우지 않는다. showsLoadError 대신 쓴다.
 * 403·404 판정은 ProjectUnavailableState 와 같은 isNotFoundOrForbiddenError — 401(세션 만료)은 토큰 갱신·로그인 흐름이 처리한다.
 */
export function showsUnavailable(q: QueryFailureState & { isError: boolean; error: unknown }): boolean {
  return failedWithoutData(q) || (q.isError && isNotFoundOrForbiddenError(q.error))
}

/**
 * 데이터 없이 404(삭제·볼 수 없음)로 실패했는지 — 다시 부르는 중(pending)에도 참(WP-1937).
 * 다시 부르면 TanStack Query 가 error 를 비우므로 isError·error 만으로는 그 사이 404 안내가 일반 오류 안내로 번쩍 바뀐다.
 * 마지막 실패가 404 였는지를 key(보고 있는 대상 id 등)와 함께 기억해, failedWithoutData 인 동안 그 판정을 잇는다.
 */
export function useNotFoundWithoutData(
  q: QueryFailureState & { isError: boolean; error: unknown },
  key: unknown,
): boolean {
  return useFailureKindWithoutData(q, key, isNotFoundError) === true
}

/**
 * 실패 종류를 다시 부르는 동안에도 잇는다(WP-1937·WP-2456) — 지금 실패면 classify(error) 결과,
 * 데이터 없이 실패한 뒤 다시 부르는 중(failedWithoutData)이면 같은 key 로 마지막에 기억한 결과, 그 밖은 undefined.
 * 다시 부르면 TanStack Query 가 error 를 비우므로, 종류에 따라 다른 안내를 그리는 화면이 그 사이 번쩍 바뀌지 않게 한다.
 */
export function useFailureKindWithoutData<T>(
  q: QueryFailureState & { isError: boolean; error: unknown },
  key: unknown,
  classify: (error: unknown) => T,
): T | undefined {
  const [last, setLast] = useState<{ key: unknown; kind: T } | null>(null)
  if (q.isError) {
    // 렌더 중 보정 — 지금 실패면 그 종류를 기억한다(같으면 다시 쓰지 않아 렌더가 되풀이되지 않는다).
    const now = classify(q.error)
    if (last === null || last.key !== key || last.kind !== now) setLast({ key, kind: now })
    return now
  }
  return failedWithoutData(q) && last !== null && last.key === key ? last.kind : undefined
}
