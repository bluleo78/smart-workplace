// 임시보관함·예약됨·할 일 제안 목록과 메일 상세가 「불러오지 못함」인지와 그 안내(LoadErrorState)의 props(WP-3473·WP-3491).
import type { UseQueryResult } from '@tanstack/react-query'

import { LIST_PAUSED_LABEL } from '@/hooks/useNextPageRequest'
import {
  failedWithoutData,
  pausedAfterFailure,
  pausedWithoutData,
  useInterruptedAfterFailure,
  useInterruptedWithoutData,
} from '@/lib/queryFailure'

import { MAIL_PAUSED_DESCRIPTION } from './mailEmptyCopy'
import { useMailLoadErrorProps } from './mailLoadError'

/** 재조회 실패 배너의 다시 시도가 끊긴 모양(WP-3517) — 서버 사유는 빼고 해결 단추는 남겨 다시 시도 단추가 다시 마운트되지 않는다. */
export function interruptedBannerProps<T>(action: T) {
  return { title: LIST_PAUSED_LABEL, muted: true, action }
}

/**
 * 받은 적 없이 실패했거나 끊겨 멈췄으면 errorProps(목록 대신 그릴 안내)를 준다 — 실패 ↔ 끊김이 같은 안내라 단추·초점이 이어진다.
 * 받아 둔 것의 재조회 실패는 내용을 지우지 않고, refetchFailedTitle 이 있으면 bannerProps(목록 위 배너)를 준다(WP-3491).
 * 그 배너의 다시 시도가 끊겨 멈추면 배너가 끊김을 말한다(서버 사유는 빼고 해결 단추는 남긴다).
 * 끊김 안내는 다시 연결돼 받는 동안에도 남는다. paused 는 실제로 멈춰 있는지(MailPausedStatus 가 읽는다).
 * key 는 보고 있는 대상(계정·할 일 탭·메일) — 바뀌면 앞 대상의 끊김·오류를 잇지 않는다.
 */
export function useMailListUnavailable(
  query: UseQueryResult<unknown>,
  key: unknown,
  failedTitle: string,
  refetchFailedTitle?: string,
) {
  const interrupted = useInterruptedWithoutData(query, key)
  const failedProps = useMailLoadErrorProps(query, key)
  const bannerInterrupted = useInterruptedAfterFailure(query, key)
  const paused = pausedWithoutData(query)
  if (!interrupted && !failedWithoutData(query)) {
    if (!refetchFailedTitle || !query.isError) return { paused, errorProps: null, bannerProps: null }
    const stalled = pausedAfterFailure(query)
    const bannerProps = {
      queries: [query],
      paused: stalled,
      ...(bannerInterrupted ? interruptedBannerProps(failedProps.action) : { title: refetchFailedTitle, ...failedProps }),
    }
    return { paused: stalled, errorProps: null, bannerProps }
  }
  const copy = interrupted ? { title: LIST_PAUSED_LABEL, description: MAIL_PAUSED_DESCRIPTION } : { title: failedTitle, ...failedProps }
  return { paused, errorProps: { queries: [query], paused, muted: interrupted, ...copy }, bannerProps: null }
}
