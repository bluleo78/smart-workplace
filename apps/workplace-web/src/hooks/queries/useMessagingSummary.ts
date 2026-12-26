import { useQuery } from '@tanstack/react-query'

import { messagingSummaryApi } from '../../api/messagingSummary'

// 홈 대시보드 대화 요약 — 최근 대화 + 회신대기/안읽음 카운트. mail-summary 패턴 미러.
// 재시도는 앱 기본(일시 실패만 한 번)을 따른다 — 메시지 이벤트마다 다시 받으므로(WP-3632) 재시도를 끄면 5xx 한 번에 위젯이 실패 안내로 바뀐다.
export function useMessagingSummary(options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: ['messaging-summary'],
    queryFn: messagingSummaryApi.get,
    staleTime: 30_000,
    enabled: options?.enabled ?? true,
  })
}
