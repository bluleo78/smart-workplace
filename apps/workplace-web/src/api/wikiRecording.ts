// 노트 회의 녹음 API(WP-3231·WP-3232) — wikiApi 와 같이 client 의 AxiosResponse 를 그대로 돌려준다.
import type {
  MinutesState,
  Recording,
  RecordingList,
  RecordingPlaybackUrl,
  RecordingPolicy,
  RecordingUploadSession,
  RetentionDays,
  UtterancePage,
} from '@/types/wikiRecording'

import { client } from './client'

export const wikiRecordingApi = {
  // 노트의 녹음 목록과 새 녹음 가능 여부.
  list: (pageId: number) => client.get<RecordingList>(`/wiki/pages/${pageId}/recordings`),

  // 녹음이 놓인 노트·공간 — 알림·링크에서 녹음 id 만으로 노트를 찾아간다.
  locate: (id: number) => client.get<{ pageId: number; spaceId: number }>(`/wiki/recordings/${id}`),

  // 전문 한 쪽 — after 는 마지막으로 받은 순번.
  utterances: (id: number, after?: number, limit?: number) =>
    client.get<UtterancePage>(`/wiki/recordings/${id}/utterances`, { params: { after, limit } }),

  // 재생·내려받기 봉인 주소 — download 면 attachment 로 내려주는 주소(서버가 감사 1건을 남긴다).
  playbackUrl: (id: number, download?: boolean) =>
    client.post<RecordingPlaybackUrl>(`/wiki/recordings/${id}/playback-url`, undefined, { params: download ? { download: true } : undefined }),

  updateStartedAt: (id: number, startedAt: string) => client.patch<Recording>(`/wiki/recordings/${id}`, { startedAt }),

  // 화자 이름 붙이기 — userId 는 구성원을 골랐을 때만.
  renameSpeaker: (id: number, no: number, body: { name: string; userId?: number | null }) =>
    client.put<Recording>(`/wiki/recordings/${id}/speakers/${no}`, body),

  remove: (id: number) => client.delete<void>(`/wiki/recordings/${id}`),

  // 실패한 녹음의 「다시 시도」·준비된 녹음의 「다시 변환」.
  retry: (id: number) => client.post<void>(`/wiki/recordings/${id}/retry`),

  // ── 회의록(WP-3234) ── 작성 상태 조회.
  minutes: (pageId: number) => client.get<MinutesState>(`/wiki/pages/${pageId}/minutes`),

  // 작성 시작 — mode 가 없으면 처음 쓰기이고, 이미 회의록이 있으면 409 MINUTES_EXISTS.
  startMinutes: (pageId: number, mode?: 'ADD' | 'REPLACE') => client.post<MinutesState>(`/wiki/pages/${pageId}/minutes`, mode ? { mode } : {}),

  // 본문에 넣은 회의록 되돌리기 — 누른 사람만.
  undoMinutes: (pageId: number, jobId: number) => client.post<MinutesState>(`/wiki/pages/${pageId}/minutes/${jobId}/undo`),

  // ── 올리기(나눠 올리기) ── signal 은 취소·신원 바뀜 때 진행 중 요청을 끊으려고 받는다.
  start: (pageId: number, body: { fileName: string; size: number }, signal?: AbortSignal) =>
    client.post<{ id: number; chunkSize: number; receivedBytes: number }>(`/wiki/pages/${pageId}/recordings`, body, { signal }),

  uploadStatus: (id: number, signal?: AbortSignal) => client.get<RecordingUploadSession>(`/wiki/recordings/${id}/upload`, { signal }),

  // 조각 하나 — 원시 바이트를 offset 위치에 잇는다. onUploaded 는 이 조각에서 보낸 바이트 수.
  putChunk: (id: number, offset: number, blob: Blob, onUploaded?: (loaded: number) => void, signal?: AbortSignal) =>
    client.put<{ receivedBytes: number }>(`/wiki/recordings/${id}/chunks`, blob, {
      params: { offset },
      headers: { 'Content-Type': 'application/octet-stream' },
      signal,
      onUploadProgress: onUploaded ? (e) => onUploaded(e.loaded) : undefined,
    }),

  complete: (id: number, signal?: AbortSignal) => client.post<Recording>(`/wiki/recordings/${id}/complete`, undefined, { signal }),

  // ── 관리자 정책 ──
  getPolicy: () => client.get<RecordingPolicy>('/admin/wiki/recording-policy'),

  savePolicy: (body: { enabled: boolean; retentionDays: RetentionDays }) => client.put<RecordingPolicy>('/admin/wiki/recording-policy', body),

  // 그 보관 기간으로 바꾸면 지금 소리가 지워질 녹음 수 — 계속 보관(null)은 쿼리를 비운다.
  previewPolicy: (retentionDays: RetentionDays) =>
    client.get<{ expiringNow: number }>('/admin/wiki/recording-policy/preview', { params: { retentionDays: retentionDays ?? undefined } }),
}
