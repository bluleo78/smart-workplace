// 워크스페이스 회의 녹음 정책(WP-3232) — 「설정 › 앱 설정 › 노트」의 「회의 녹음」 구역이 쓴다.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { wikiRecordingApi } from '@/api/wikiRecording'
import type { RecordingPolicy, RetentionDays } from '@/types/wikiRecording'

import { wikiKeys } from './wikiKeys'

/** 정책과 붙은 엔진(종류·호스트)을 읽는다. */
export function useRecordingPolicy() {
  return useQuery({ queryKey: wikiKeys.recordingPolicy(), queryFn: () => wikiRecordingApi.getPolicy().then((r) => r.data) })
}

/** 정책 저장 — 성공하면 응답을 캐시에 바로 넣어 다시 받지 않는다(실패 안내는 호출부가 한다). */
export function useSaveRecordingPolicy() {
  const qc = useQueryClient()
  return useMutation<RecordingPolicy, unknown, { enabled: boolean; retentionDays: RetentionDays }>({
    mutationFn: (body) => wikiRecordingApi.savePolicy(body).then((r) => r.data),
    onSuccess: (data) => qc.setQueryData(wikiKeys.recordingPolicy(), data),
  })
}
