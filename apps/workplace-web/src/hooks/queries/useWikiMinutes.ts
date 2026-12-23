// 노트 회의록 작성 상태 조회·작성·되돌리기 훅(WP-3234) — 녹음 칸의 「회의록 작성」 단추가 쓴다.
import { useMutation, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query'

import { wikiRecordingApi } from '@/api/wikiRecording'
import type { MinutesState } from '@/types/wikiRecording'

import { wikiKeys } from './wikiKeys'

/** 작성 중일 때 상태를 다시 받는 간격 — 녹음 알림을 놓쳐도 끝난 것을 알게 한다. */
const BUSY_REFETCH_MS = 5000

/** 아직 끝나지 않은 작업인가(항목 뽑는 중·본문에 넣는 중). */
export function isMinutesActive(state: MinutesState | undefined): boolean {
  return state?.status === 'RUNNING' || state?.status === 'GENERATED'
}

/** 노트의 회의록 작성 상태 — 작성 중이면 5초마다 다시 받는다. */
export function useWikiMinutes(pageId: number, enabled: boolean): UseQueryResult<MinutesState> {
  return useQuery({
    queryKey: wikiKeys.minutes(pageId),
    queryFn: () => wikiRecordingApi.minutes(pageId).then((r) => r.data),
    enabled,
    refetchInterval: (q) => (isMinutesActive(q.state.data) ? BUSY_REFETCH_MS : false),
  })
}

/** 쓰기 응답을 상태 캐시에 넣는다 — 돌던 조회는 버려, 늦게 온 옛 상태가 덮지 않게 한다. */
function useSetMinutes(pageId: number) {
  const qc = useQueryClient()
  return async (state: MinutesState) => {
    await qc.cancelQueries({ queryKey: wikiKeys.minutes(pageId) })
    qc.setQueryData(wikiKeys.minutes(pageId), state)
  }
}

/** 회의록 작성 시작 — 오류(409 MINUTES_EXISTS 포함)는 부르는 쪽이 정한다. */
export function useStartMinutes(pageId: number) {
  const setMinutes = useSetMinutes(pageId)
  return useMutation({
    mutationFn: (mode?: 'ADD' | 'REPLACE') => wikiRecordingApi.startMinutes(pageId, mode).then((r) => r.data),
    onSuccess: setMinutes,
  })
}

/** 회의록 되돌리기. */
export function useUndoMinutes(pageId: number) {
  const setMinutes = useSetMinutes(pageId)
  return useMutation({
    mutationFn: (jobId: number) => wikiRecordingApi.undoMinutes(pageId, jobId).then((r) => r.data),
    onSuccess: setMinutes,
  })
}
