// 임시보관함·예약됨 목록이 「불러오지 못함」인지와 그 안내(LoadErrorState)의 props(WP-3473).
import type { UseQueryResult } from '@tanstack/react-query'

import { LIST_PAUSED_LABEL } from '@/hooks/useNextPageRequest'
import { pausedWithoutData, showsLoadError, useInterruptedWithoutData } from '@/lib/queryFailure'

import { MAIL_PAUSED_DESCRIPTION } from './mailEmptyCopy'
import { useMailLoadErrorProps } from './mailLoadError'

/**
 * 실패했거나 받은 적 없이 끊겨 멈췄으면 errorProps 를, 아니면 null 을 준다 — 실패 ↔ 끊김이 같은 안내라 단추·초점이 이어진다.
 * 끊김 안내는 다시 연결돼 받는 동안에도 남는다. paused 는 실제로 멈춰 있는지(MailPausedStatus 가 읽는다).
 * key 는 보고 있는 대상(계정) — 바뀌면 앞 대상의 끊김·오류를 잇지 않는다.
 */
export function useMailListUnavailable(query: UseQueryResult<unknown>, key: unknown, failedTitle: string) {
  const interrupted = useInterruptedWithoutData(query, key)
  const failedProps = useMailLoadErrorProps(query, key)
  const paused = pausedWithoutData(query)
  if (!interrupted && !showsLoadError(query)) return { paused, errorProps: null }
  const copy = interrupted ? { title: LIST_PAUSED_LABEL, description: MAIL_PAUSED_DESCRIPTION } : { title: failedTitle, ...failedProps }
  return { paused, errorProps: { queries: [query], paused, muted: interrupted, ...copy } }
}
