// 요약 위젯 KPI 5종 건수(WP-142) — 모바일 접힘 한 줄용. SynthesisLayer 와 같은 훅·같은 인자(=같은 쿼리 키)를 써서
// TanStack Query 가 요청을 합친다(이중 페치 없음). 집계 규칙은 SynthesisLayer 와 같은 computeSynthesisCounts 하나를 쓴다(WP-161).
import { useMailSummary } from '@/hooks/queries/useMailSummary'
import { useMessagingSummary } from '@/hooks/queries/useMessagingSummary'
import { useMyIssueDues } from '@/hooks/queries/useMyIssueDues'
import { flattenNotificationPages, useNotifications } from '@/hooks/queries/useNotifications'
import { useVisibleCalendarEvents } from '@/hooks/queries/useVisibleCalendarEvents'
import { onTodayEvents, todayRange } from '@/lib/calendarRange'
import { pausedWithoutData } from '@/lib/queryFailure'

import { computeSynthesisCounts } from './computeSynthesisCounts'
import { dateFromKey, dueQueryFrom, dueQueryTo } from './synthesisDates'
import { useSynthesisToday } from './useSynthesisToday'

/** KPI 한 칸 — short 는 접힘 한 줄용 짧은 라벨, error 면 숫자 대신 '–'. */
export interface SynthesisCountCell {
  key: 'due' | 'mention' | 'mail' | 'event' | 'chat'
  short: string
  count: number
  error: boolean
}

/** KPI 5종 건수. 하나라도 로딩 중이면 loading(한 줄 스켈레톤), 받기 전에 끊겨 멈췄으면 paused(WP-3565 — 이때 loading 은 끝나지 않을 수 있다), 실패한 칸만 error. */
export function useSynthesisCounts(): { loading: boolean; paused: boolean; cells: SynthesisCountCell[] } {
  // 「오늘」 은 내 작업 위젯과 같은 서버(워크스페이스) 날짜(WP-2564). 값이 없으면 로컬 날짜.
  const { todayKey, ready: todayReady, localKey, waiting } = useSynthesisToday()
  // 오늘 일정 범위·거르기는 SynthesisLayer 와 같은 기기 날짜 키로 — 같은 쿼리 키로 합쳐지고 자정 직후에도 두 위젯이 같은 날을 본다(WP-2574 리뷰 후속).
  const { from, to } = todayRange(localKey)
  // SynthesisLayer 와 같은 날짜 헬퍼(synthesisDates)로 1년 전~오늘 범위를 만들어 같은 쿼리 키로 합쳐진다.
  // openOnly 도 SynthesisLayer 와 같아야 요청이 합쳐진다. 완료·취소는 서버에서 뺀다(WP-3573).
  const dues = useMyIssueDues(dueQueryFrom(dateFromKey(localKey)), dueQueryTo(todayKey, to), { enabled: todayReady, openOnly: true })
  const notifs = useNotifications(true)
  const mail = useMailSummary()
  const events = useVisibleCalendarEvents(from, to)
  const messaging = useMessagingSummary()

  // 기준일(서버 오늘)이 확정되기 전에는 마감 조회를 보류하므로 로딩으로 둔다 — 로컬 날짜로 센 값이 바뀌는 점프 방지.
  const queries = [dues, notifs, mail, events, messaging]
  const loading = !todayReady || queries.some((q) => q.isLoading)
  // 끊김은 기준일 조회까지 본다 — 기준일만 멈추면 마감 조회는 시작도 못 해 로딩이 끝나지 않는다(WP-3604).
  const paused = [...queries, ...waiting].some((q) => pausedWithoutData(q))
  const counts = computeSynthesisCounts({
    dues: dues.data ?? [],
    notifications: flattenNotificationPages(notifs.data?.pages),
    mail: mail.data,
    // 어제 종일 일정이 건수에 들어가지 않도록 오늘 날짜로 다시 거른다(WP-2198).
    events: onTodayEvents(events.data ?? [], localKey),
    messaging: messaging.data,
    todayKey,
  })
  const cells: SynthesisCountCell[] = [
    { key: 'due', short: '마감', count: counts.dueToday, error: dues.isError },
    { key: 'mention', short: '멘션', count: counts.mention, error: notifs.isError },
    { key: 'mail', short: counts.classifyOn ? '회신' : '안 읽음', count: counts.mail, error: mail.isError },
    { key: 'event', short: '일정', count: counts.event, error: events.isError },
    { key: 'chat', short: '확인', count: counts.chat, error: messaging.isError },
  ]
  return { loading, paused, cells }
}
