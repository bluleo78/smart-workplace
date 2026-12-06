// 채널 화면의 상세 조회 상태 판정 — 화면 전체를 「찾을 수 없음」·「불러오기 실패」 안내로 갈아치울지 정한다.
// 왜: 이미 받아 둔 상세가 있는데 다시 받기(포커스 복귀·재연결 등)가 일시적으로 실패해도 화면 전체가
// 「채널을 찾을 수 없습니다」로 바뀌던 문제(WP-2455). 일시 오류면 화면을 두고 배너로만 알린다.
// 404·403 같은 영구 4xx 와 axios 가 아닌 오류는 존재 은닉을 위해 그대로 찾을 수 없음으로 둔다.
// 받아 둔 상세가 없는 첫 조회가 일시 오류로 실패하면 「없음」이 아니라 불러오기 실패 안내 + 다시 시도다(WP-2456).

import { isTransientRequestError } from '@/lib/api-error'
import { useFailureKindWithoutData } from '@/lib/queryFailure'

/** 채널 화면이 그릴 갈래 — 찾을 수 없음 / 불러오기 실패 안내 / 일반 화면(불러오는 중 포함). */
export type ChannelDetailView = 'not-found' | 'load-error' | 'page'

/**
 * 채널 상세 조회 상태로 갈래를 정한다(WP-2456).
 * 번호가 잘못되면 not-found, 오류가 없으면 page, 일시 오류는 받아 둔 상세가 있으면 page(배너)·없으면 load-error,
 * 그 밖의 오류(404·403·비 axios)는 not-found.
 */
export function channelDetailView(s: { validId: boolean; isError: boolean; hasData: boolean; error: unknown }): ChannelDetailView {
  if (!s.validId) return 'not-found'
  if (!s.isError) return 'page'
  if (isTransientRequestError(s.error)) return s.hasData ? 'page' : 'load-error'
  return 'not-found'
}

/**
 * channelDetailView 에 「다시 시도 중」 유지를 더한 훅.
 * 데이터 없이 실패한 쿼리를 다시 부르면 TanStack Query 가 isError·error 를 비워 안내가 「불러오는 중…」으로 번쩍 바뀐다.
 * 마지막 실패 갈래를 key(채널 id)와 함께 기억해 다시 부르는 동안 그 갈래를 잇는다(useFailureKindWithoutData).
 */
export function useChannelDetailView(
  q: { data?: unknown; isError: boolean; error: unknown; errorUpdateCount: number },
  validId: boolean,
  key: unknown,
): ChannelDetailView {
  const hasData = q.data != null
  const failure = useFailureKindWithoutData(q, key, (error) => channelDetailView({ validId, isError: true, hasData, error }))
  if (!validId) return 'not-found'
  return failure ?? 'page'
}
