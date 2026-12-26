// 홈 위젯 공용 「불러오지 못함」 판정(WP-3604) — 위젯이 부르는 조회들을 묶어 첫 조회 실패와 연결 끊김을 함께 본다.
import type { ListQueryWithLoading } from '@/hooks/useListUnavailable'
import { pausedWithoutData, showsLoadError, useAnyInterruptedWithoutData } from '@/lib/queryFailure'

/** WidgetError 에 그대로 펼치는 props. */
export interface WidgetLoadError {
  /** 실패가 아니라 끊김 — 다시 연결돼 받는 동안에도 참. */
  interrupted: boolean
  /** 실제로 멈춰 있다 — 「다시 시도」를 잠근다. */
  paused: boolean
  onRetry: () => void
  retrying: boolean
}

/**
 * 위젯 본문 대신 그릴 실패·끊김 안내의 props. 그릴 것이 없으면 null.
 * queries 에는 지금 화면에 쓰는 조회만 넘긴다(미리보기면 빈 배열). key 는 보고 있는 대상 — 바뀌면 앞 대상의 끊김을 잇지 않는다(내용으로 견주므로 params 객체를 그대로 넘겨도 된다).
 * 훅이라 early return 앞에서 부르고, 로딩 분기보다 먼저 본다 — 다시 부르는 동안에도 안내와 초점이 남게(WP-881).
 */
export function useWidgetLoadError(queries: ListQueryWithLoading[], key?: unknown): WidgetLoadError | null {
  const interrupted = useAnyInterruptedWithoutData(queries, JSON.stringify(key ?? null))
  const failed = queries.filter(showsLoadError)
  if (!interrupted && failed.length === 0) return null
  // 끊김은 묶음 전체의 일이라 모두 다시 부르고, 실패는 실패한 것만 다시 부른다.
  const targets = interrupted ? queries : failed
  return {
    interrupted,
    paused: queries.some(pausedWithoutData),
    onRetry: () => targets.forEach((q) => void q.refetch()),
    // 끊김 뒤에는 isLoading 도 받는 중으로 센다 — 일정을 받고 캘린더 목록만 기다리는 동안(useVisibleCalendarEvents) isFetching 은 거짓이라 단추가 풀렸다.
    retrying: targets.some((q) => q.isFetching || (interrupted && !pausedWithoutData(q) && q.isLoading)),
  }
}
