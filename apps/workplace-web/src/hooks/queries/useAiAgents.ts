// AI 위임 작업 「AI별」 보기(WP-1201) — 30초마다 다시 받는다(콜센터 현황판과 같은 갱신 주기).
// 연결 여부·작업 상태 변화는 이슈 변경 이벤트로 다 오지 않으므로 이슈 무효화('ai-tasks')에 묶지 않고 주기 갱신만 쓴다.
import { keepPreviousData, useQuery } from '@tanstack/react-query'

import { type AiAgentsResponse, fetchAiAgents } from '../../api/aiAgents'

// AI 진행 상태를 다시 읽는 공용 주기 — 상세 자리 조회도 쓴다(WP-1781).
export const AI_AGENTS_REFRESH_MS = 30_000

// 쿼리 키 한 곳(WP-1754) — 동시 진행 상한을 바꾼 뒤 AI별 막대를 다시 읽는 쪽(useSetAgentSlotLimit)이 같은 키를 쓴다.
export const aiAgentsKeys = {
  all: ['ai-agents'] as const,
  scope: (scope: 'MINE' | 'ALL') => ['ai-agents', scope] as const,
}

// opts.enabled — false 면 조회도 30초 주기 갱신도 하지 않는다(기본 true). 예: 결과 안내 영역이 이슈별 보기에서 끈다(WP-2877).
export function useAiAgents(scope: 'MINE' | 'ALL', opts?: { enabled?: boolean }) {
  return useQuery<AiAgentsResponse, Error>({
    queryKey: aiAgentsKeys.scope(scope),
    queryFn: () => fetchAiAgents(scope),
    placeholderData: keepPreviousData,
    refetchInterval: AI_AGENTS_REFRESH_MS,
    enabled: opts?.enabled,
  })
}
