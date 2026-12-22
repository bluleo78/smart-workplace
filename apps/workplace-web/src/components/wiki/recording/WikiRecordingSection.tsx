// 노트의 녹음 칸(WP-3232) — 편집기 AI 요약 카드 아래. 녹음이 없고 올리는 중도 없으면 아무것도 그리지 않는다.
// 노트마다 <audio> 하나를 두고 줄들이 나눠 쓴다. 바깥(근거 칩 등)은 ref 의 openAt 으로 그 녹음의 그 자리를 연다.
import { useQueryClient } from '@tanstack/react-query'
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react'

import { useWikiRecordings } from '@/hooks/queries/useWikiRecordings'
import { wikiKeys } from '@/hooks/queries/wikiKeys'
import { handleApiError } from '@/lib/api-error'
import { useRecordingUploads } from '@/lib/wikiRecordingUpload'
import type { Recording } from '@/types/wikiRecording'

import { RecordingRow } from './RecordingRow'
import { recordingHasAudio, recordingRowState, recordingStateLabel } from './recordingStatus'
import { useRecordingPlayer } from './useRecordingPlayer'

export interface RecordingSectionHandle {
  /** 그 녹음의 atMs 자리로 — 소리가 있으면 거기부터 재생하고, 없으면 전문을 펼쳐 그 줄을 강조한다. 목록에 아직 없는 녹음이면 목록을 받아 온 뒤 연다. */
  openAt(recordingId: number, atMs: number): void
}

export interface WikiRecordingSectionProps {
  pageId: number
  /** 공간 편집자인가 — 아니면 보기·내려받기만. */
  canEdit: boolean
}

export const WikiRecordingSection = forwardRef<RecordingSectionHandle, WikiRecordingSectionProps>(function WikiRecordingSection(
  { pageId, canEdit },
  ref,
) {
  const qc = useQueryClient()
  const list = useWikiRecordings(pageId, true)
  const uploads = useRecordingUploads(pageId)
  const refresh = useCallback(() => void qc.invalidateQueries({ queryKey: wikiKeys.recordings(pageId) }), [qc, pageId])
  // 소리가 이미 지워진 녹음을 재생하려 했다면 목록을 다시 받아 줄이 「소리 보관 기간 만료」 로 바뀌게 한다.
  const player = useRecordingPlayer(refresh)
  const [openIds, setOpenIds] = useState<ReadonlySet<number>>(new Set())
  const [focus, setFocus] = useState<{ id: number; ms: number } | null>(null)
  const items = list.data?.items
  const refetchList = list.refetch
  const { play, reserve } = player

  // 올리기가 시작·끝나면(진행 항목의 녹음 id 집합이 바뀌면) 목록을 다시 받아 새 줄·완료 상태를 보인다. 처음 렌더는 건너뛴다.
  const uploadKey = uploads.map((u) => u.recordingId ?? 'new').join(',')
  const prevUploadKey = useRef(uploadKey)
  useEffect(() => {
    if (prevUploadKey.current === uploadKey) return
    prevUploadKey.current = uploadKey
    refresh()
  }, [uploadKey, refresh])

  // 재생 중인 녹음이 재생할 수 없게 되면(다시 변환 중·남이 지움·보관 기간으로 소리 삭제) 멈춘다 — 멈출 단추가 사라져 계속 들리는 일을 막는다.
  const playingId = player.state.id
  const isPlaying = player.state.playing
  const pausePlayer = player.pause
  useEffect(() => {
    if (playingId == null || !isPlaying || !items) return
    const r = items.find((x) => x.id === playingId)
    if (!r || !recordingHasAudio(recordingRowState(r, null, canEdit))) pausePlayer()
  }, [items, playingId, isPlaying, pausePlayer, canEdit])

  useImperativeHandle(
    ref,
    () => ({
      openAt(recordingId, atMs) {
        // 목록을 기다리는 사이 다른 자리를 열거나 사람이 재생·정지를 누르면 이 요청은 버린다.
        const isLatest = reserve()
        const open = (r: Recording) => {
          const state = recordingRowState(r, null, canEdit)
          if (recordingHasAudio(state)) {
            play(recordingId, atMs)
            return
          }
          // 올리는 중·변환 중·실패는 보일 전문이 없다 — 열어 두면 나중에 준비됐을 때 저절로 펼쳐진다.
          if (state.kind !== 'expired') return
          setOpenIds((s) => new Set(s).add(recordingId))
          setFocus({ id: recordingId, ms: atMs })
        }
        const cached = items?.find((x) => x.id === recordingId)
        if (cached) {
          open(cached)
          return
        }
        // 목록이 아직 안 왔거나(첫 요청이 도는 중이면 그 요청을 기다린다) 방금 생긴 녹음이다 — 받아 본 뒤에도 없으면 지워진 것이라 그만둔다.
        void refetchList().then((res) => {
          if (!isLatest()) return
          if (res.isError) {
            handleApiError(res.error, '녹음을 불러오지 못했습니다')
            return
          }
          const found = res.data?.items.find((x) => x.id === recordingId)
          if (found) open(found)
        })
      },
    }),
    [items, refetchList, play, reserve, canEdit],
  )

  // 아직 서버 녹음이 열리기 전(recordingId 없음)의 올리기 — 줄이 없으니 진행만 보이는 임시 줄을 둔다.
  const pending = uploads.filter((u) => u.recordingId == null)
  const empty = (items?.length ?? 0) === 0 && pending.length === 0

  // <audio> 는 줄이 있든 없든 같은 자리(둘째 자식)에 둔다 — 줄이 생기고 사라져도 요소가 새로 만들어지지 않게(재생 상태 보존).
  return (
    <>
      {empty ? null : (
        <section aria-labelledby={`wiki-recordings-${pageId}`} className="mb-4" data-testid="wiki-recordings">
          <h2 id={`wiki-recordings-${pageId}`} className="mb-2 text-sm font-medium">
            녹음
          </h2>
          <ul className="space-y-2">
            {pending.map((u, i) => (
              <li key={`pending-${i}`} className="rounded-md border bg-card px-3 py-2 text-xs text-muted-foreground">
                {recordingStateLabel({ kind: 'uploading', percent: u.percent })}
              </li>
            ))}
            {items?.map((r) => (
              <RecordingRow
                key={r.id}
                pageId={pageId}
                recording={r}
                canEdit={canEdit}
                uploadPercent={uploads.find((u) => u.recordingId === r.id)?.percent ?? null}
                player={player}
                transcriptOpen={openIds.has(r.id)}
                onToggleTranscript={(open) =>
                  setOpenIds((s) => {
                    const next = new Set(s)
                    if (open) next.add(r.id)
                    else next.delete(r.id)
                    return next
                  })
                }
                focusMs={focus?.id === r.id ? focus.ms : null}
                onCancelled={refresh}
              />
            ))}
          </ul>
        </section>
      )}
      <audio ref={player.audioRef} preload="none" className="hidden" />
    </>
  )
})
