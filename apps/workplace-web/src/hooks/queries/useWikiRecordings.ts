// 노트 회의 녹음 조회·고치기 훅(WP-3232) — 녹음 칸이 쓴다. 쓰기 성공은 목록 키(전문 키가 그 하위)를 무효화해 줄·화자 이름을 다시 받는다.
import {
  type InfiniteData,
  useInfiniteQuery,
  type UseInfiniteQueryResult,
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from '@tanstack/react-query'

import { wikiRecordingApi } from '@/api/wikiRecording'
import { handleApiError } from '@/lib/api-error'
import { getRecordingUploads } from '@/lib/wikiRecordingUpload'
import type { RecordingList, UtterancePage } from '@/types/wikiRecording'

import { wikiKeys } from './wikiKeys'

/** 처리 중인 녹음이 있을 때 목록을 다시 받는 간격 — 변환이 끝나면 줄이 스스로 바뀐다. */
const BUSY_REFETCH_MS = 5000

/** 전문 한 쪽 줄 수 — 서버 상한(200)과 같다. */
const UTTERANCE_PAGE_SIZE = 200

/** 노트의 녹음 목록 — 올리는 중·변환 중인 녹음이 있으면 5초마다 다시 받는다. */
export function useWikiRecordings(pageId: number, enabled: boolean): UseQueryResult<RecordingList> {
  return useQuery({
    queryKey: wikiKeys.recordings(pageId),
    queryFn: () => wikiRecordingApi.list(pageId).then((r) => r.data),
    enabled,
    // 올리는 중(UPLOADING)은 이 브라우저가 올리는 녹음일 때만 센다 — 다른 곳에서 올리거나 버려진 행 때문에 계속 받지 않게.
    refetchInterval: (q) => {
      const mine = new Set(getRecordingUploads().map((u) => u.recordingId))
      const busy = q.state.data?.items.some((r) => (r.status === 'UPLOADING' ? mine.has(r.id) : r.status !== 'READY' && r.status !== 'FAILED'))
      return busy ? BUSY_REFETCH_MS : false
    },
  })
}

/** 녹음 전문 — 펼쳤을 때(enabled)만 받고, 끝까지 스크롤하면 마지막 순번(next)부터 이어 받는다. */
export function useRecordingUtterances(pageId: number, recordingId: number, enabled: boolean): UseInfiniteQueryResult<InfiniteData<UtterancePage>> {
  return useInfiniteQuery({
    queryKey: wikiKeys.utterances(pageId, recordingId),
    queryFn: ({ pageParam }) => wikiRecordingApi.utterances(recordingId, pageParam, UTTERANCE_PAGE_SIZE).then((r) => r.data),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (p) => p.next ?? undefined,
    enabled,
  })
}

/** 화자 이름(과 구성원) 붙이기 — userId 는 구성원을 골랐을 때만 넘긴다. */
export function useRenameSpeaker(pageId: number) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (v: { id: number; no: number; name: string; userId?: number }) =>
      wikiRecordingApi.renameSpeaker(v.id, v.no, v.userId == null ? { name: v.name } : { name: v.name, userId: v.userId }),
    onSuccess: () => qc.invalidateQueries({ queryKey: wikiKeys.recordings(pageId) }),
    onError: (e) => handleApiError(e, '화자 이름을 바꾸지 못했습니다'),
  })
}

/** 녹음 시작 시각 고치기. */
export function useUpdateStartedAt(pageId: number) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (v: { id: number; startedAt: string }) => wikiRecordingApi.updateStartedAt(v.id, v.startedAt),
    onSuccess: () => qc.invalidateQueries({ queryKey: wikiKeys.recordings(pageId) }),
    onError: (e) => handleApiError(e, '시각을 고치지 못했습니다'),
  })
}

/** 녹음 삭제 — 전문·화자·소리가 함께 사라진다. onAccepted 는 서버가 받아들인 직후, 목록을 다시 받기 전에 불린다. */
export function useDeleteRecording(pageId: number, onAccepted: (id: number) => void) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: number) => wikiRecordingApi.remove(id),
    onSuccess: (_, id) => {
      onAccepted(id)
      return qc.invalidateQueries({ queryKey: wikiKeys.recordings(pageId) })
    },
    onError: (e) => handleApiError(e, '녹음을 지우지 못했습니다'),
  })
}

/** 실패한 녹음 「다시 시도」·준비된 녹음 「다시 변환」. onAccepted 는 서버가 받아들인 직후, 목록을 다시 받기 전에 불린다. */
export function useRetryRecording(pageId: number, onAccepted: (id: number) => void) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: number) => wikiRecordingApi.retry(id),
    onSuccess: (_, id) => {
      onAccepted(id)
      return qc.invalidateQueries({ queryKey: wikiKeys.recordings(pageId) })
    },
    onError: (e) => handleApiError(e, '다시 시도하지 못했습니다'),
  })
}
