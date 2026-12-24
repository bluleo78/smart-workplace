// 노트의 녹음 칸(WP-3232) — 편집기 AI 요약 카드 아래. 녹음이 없고 올리는 중도 없으면 아무것도 그리지 않는다.
// 노트마다 <audio> 하나를 두고 줄들이 나눠 쓴다. 바깥(근거 칩 등)은 ref 의 openAt 으로 그 녹음의 그 자리를 연다.
import { useQueryClient } from '@tanstack/react-query'
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { toast } from 'sonner'

import { useWikiRecordings } from '@/hooks/queries/useWikiRecordings'
import { wikiKeys } from '@/hooks/queries/wikiKeys'
import { handleApiError } from '@/lib/api-error'
import { cn } from '@/lib/utils'
import { useRecordingUploads } from '@/lib/wikiRecordingUpload'
import type { Recording } from '@/types/wikiRecording'

import type { FocusPosition } from './currentLine'
import { MinutesButton } from './MinutesButton'
import { RecordingRow } from './RecordingRow'
import { recordingHasAudio, recordingRowState, recordingStateLabel } from './recordingStatus'
import { useRecordingPlayer } from './useRecordingPlayer'

export interface RecordingSectionHandle {
  /**
   * 그 녹음의 atMs 자리로 — 소리가 있으면 거기부터 재생하고, 없으면 전문을 펼쳐 그 줄을 강조한다.
   * 캐시의 줄로 열 수 없으면(없음·올리는 중·변환 중·실패) 목록을 한 번 다시 받아 정하고, 그래도 못 열면 까닭을 알린다(WP-3234).
   */
  openAt(recordingId: number, atMs: number): void
}

export interface WikiRecordingSectionProps {
  pageId: number
  /** 공간 편집자인가 — 아니면 보기·내려받기만. */
  canEdit: boolean
  /** 본문에 회의록을 지금 넣을 수 없는가(동기화 안 됨·수정 잠금, WP-3234). */
  minutesBlocked: boolean
  /** 회의록 결과 막대를 그릴 편집 영역의 자리(WP-3234). */
  barSlot: HTMLElement | null
}

export const WikiRecordingSection = forwardRef<RecordingSectionHandle, WikiRecordingSectionProps>(function WikiRecordingSection(
  { pageId, canEdit, minutesBlocked, barSlot },
  ref,
) {
  const qc = useQueryClient()
  const list = useWikiRecordings(pageId, true)
  const uploads = useRecordingUploads(pageId)
  const refresh = useCallback(() => void qc.invalidateQueries({ queryKey: wikiKeys.recordings(pageId) }), [qc, pageId])
  const [openIds, setOpenIds] = useState<ReadonlySet<number>>(new Set())
  // 소리 없는 녹음에서 가리킨 자리. seq 는 부를 때마다 늘어, 같은 자리를 다시 열어도 그 줄로 다시 간다.
  const [focus, setFocus] = useState<(FocusPosition & { id: number; seq: number }) | null>(null)
  const focusSeqRef = useRef(0)
  /** openAt 끼리의 순서 — 나중에 부른 것이 이긴다(재생기의 차례와 따로 세어, 열지 못하는 요청이 도는 재생을 끊지 않게). */
  const openSeqRef = useRef(0)
  /** openAt 이 마지막으로 낸 재생이 아직 가장 나중 요청인가 — 전문만 열 때 사람이 낸 재생까지 버리지 않게 가린다(WP-3299). */
  const openPlayRef = useRef<(() => boolean) | null>(null)
  /** openAt 이 전문을 연 뒤로 새 재생·정지가 없었는가 — 그 전에 낸 재생이 409 로 돌아와 강조를 뺏지 않게 가린다(WP-3299). */
  const openedRef = useRef<(() => boolean) | null>(null)
  const items = list.data?.items
  const refetchList = list.refetch
  // 이 노트에서 녹음이 한 번이라도 있었는가 — 마지막 녹음을 지워도 회의록 되돌리기 막대를 지키려 단추를 계속 둔다. 노트를 옮기면 잊는다(WP-3234).
  const [recordedPageId, setRecordedPageId] = useState<number | null>(null)
  if (items && items.length > 0) {
    if (recordedPageId !== pageId) setRecordedPageId(pageId)
  } else if (recordedPageId != null && recordedPageId !== pageId) setRecordedPageId(null)
  const hadRecordings = recordedPageId === pageId

  /** 전문을 펼치고 그 자리를 가리킨다. */
  const showTranscript = useCallback((recordingId: number, at: FocusPosition) => {
    setOpenIds((s) => new Set(s).add(recordingId))
    setFocus({ id: recordingId, ...at, seq: ++focusSeqRef.current })
  }, [])

  /** 열 수 없는 녹음이면 까닭을 알린다. */
  const notifyUnopenable = useCallback(
    (r: Recording) => toast.info(`녹음을 열 수 없습니다 · ${recordingStateLabel(recordingRowState(r, null, canEdit))}`),
    [canEdit],
  )

  /**
   * 목록을 한 번 다시 받아 그 녹음을 찾아 onFound 에 넘긴다. 받는 사이 다른 자리를 열었거나(openSeq) 사람이 재생·정지를
   * 눌렀으면(untouched) 버리고, 조회 실패와 지워진 녹음은 여기서 알린다.
   */
  const refindRecording = useCallback(
    (recordingId: number, openSeq: number, untouched: () => boolean, onFound: (r: Recording) => void) => {
      void refetchList().then((res) => {
        if (openSeq !== openSeqRef.current || !untouched()) return
        if (res.isError) {
          handleApiError(res.error, '녹음을 불러오지 못했습니다')
          return
        }
        const found = res.data?.items.find((x) => x.id === recordingId)
        if (!found) {
          toast.info('지워진 녹음입니다')
          return
        }
        onFound(found)
      })
    },
    [refetchList],
  )

  // 소리가 이미 지워진 녹음을 재생하려 했다면 목록을 다시 받아 줄이 「소리 보관 기간 만료」 로 바뀌게 한다.
  // 자리를 지정한 재생이었으면 소리 대신 전문의 그 자리를 연다.
  const player = useRecordingPlayer((recordingId, at) => {
    // 받는 사이 다른 자리를 열거나 사람이 재생·정지를 누르면 전문을 펼치지도 알리지도 않는다.
    refindRecording(recordingId, openSeqRef.current, player.snapshot(), (r) => {
      const state = recordingRowState(r, null, canEdit)
      // 목록이 아직 소리가 있다고 하면 할 말이 없다.
      if (recordingHasAudio(state)) return
      if (state.kind !== 'expired' || r.utteranceCount === 0) notifyUnopenable(r)
      // 이 재생을 낸 뒤 openAt 이 다른 전문을 열었으면 그 강조를 뺏지 않는다 — 목록을 받는 사이에 열었을 수도 있어 여기서 본다.
      else if (at != null && !openedRef.current?.()) showTranscript(recordingId, at)
    })
  })
  const { play, snapshot, cancelPending } = player

  // 칸이 사라지거나 노트가 바뀌면 기다리던 요청을 버린다 — 떠난 화면의 응답이 다른 화면에서 재생하거나 알리지 않게.
  useEffect(
    () => () => {
      openSeqRef.current++
      cancelPending()
    },
    [pageId, cancelPending],
  )

  // 올리기가 시작·끝나면(진행 항목의 녹음 id 집합이 바뀌면) 목록을 다시 받아 새 줄·완료 상태를 보인다. 처음 렌더는 건너뛴다.
  const uploadKey = uploads.map((u) => u.recordingId ?? 'new').join(',')
  const prevUploadKey = useRef(uploadKey)
  useEffect(() => {
    if (prevUploadKey.current === uploadKey) return
    prevUploadKey.current = uploadKey
    refresh()
  }, [uploadKey, refresh])

  // 재생 중이거나 소리 주소를 받는 중인 녹음이 재생할 수 없게 되면(다시 변환 중·남이 지움·보관 기간으로 소리 삭제) 멈춘다 — 멈출 단추가 사라져 계속 들리는 일을 막는다.
  const playingId = player.state.id
  const isLoading = player.state.loading
  const isActive = player.state.playing || isLoading
  const { pause: pausePlayer, giveUpLoading } = player
  useEffect(() => {
    if (playingId == null || !isActive || !items) return
    const r = items.find((x) => x.id === playingId)
    if (r && recordingHasAudio(recordingRowState(r, null, canEdit))) return
    // 주소를 받는 중이었으면 서버가 지워졌다고 답한 때처럼 가리킨 자리의 전문을 열거나 까닭을 알린다 — 누른 것이 조용히 사라지지 않게(WP-3377).
    if (isLoading) giveUpLoading()
    else pausePlayer()
  }, [items, playingId, isActive, isLoading, pausePlayer, giveUpLoading, canEdit])

  useImperativeHandle(
    ref,
    () => ({
      openAt(recordingId, atMs) {
        const openSeq = ++openSeqRef.current
        /** 열 수 있는 줄이면 열고 true — 소리가 있으면 재생, 만료면 전문이 있을 때만 그 자리. */
        const open = (r: Recording): boolean => {
          const state = recordingRowState(r, null, canEdit)
          if (recordingHasAudio(state)) {
            play(recordingId, atMs)
            openPlayRef.current = snapshot()
            return true
          }
          // 올리는 중·변환 중·실패는 보일 전문이 없다 — 열어 두면 나중에 준비됐을 때 저절로 펼쳐진다.
          if (state.kind !== 'expired' || r.utteranceCount === 0) return false
          // 앞선 openAt 이 낸 재생 요청은 뒤늦게 돌아와 소리를 내거나 강조를 가져가지 않게 버린다. 그 뒤 사람이 낸 요청은 둔다(WP-3299).
          if (openPlayRef.current?.()) cancelPending()
          openedRef.current = snapshot()
          showTranscript(recordingId, { ms: atMs, heard: false })
          return true
        }
        const cached = items?.find((x) => x.id === recordingId)
        if (cached && open(cached)) return
        // 캐시가 늦었을 수 있어(방금 생김·방금 변환이 끝남) 목록을 한 번 다시 받아 정한다(첫 요청이 도는 중이면 그 요청을 기다린다).
        // 기다리는 사이 다른 자리를 열거나 사람이 재생·정지를 누르면 이 요청은 버린다.
        refindRecording(recordingId, openSeq, snapshot(), (found) => {
          if (!open(found)) notifyUnopenable(found)
        })
      },
    }),
    [items, refindRecording, play, snapshot, cancelPending, showTranscript, notifyUnopenable, canEdit],
  )

  // 아직 서버 녹음이 열리기 전(recordingId 없음)의 올리기 — 줄이 없으니 진행만 보이는 임시 줄을 둔다.
  const pending = uploads.filter((u) => u.recordingId == null)
  const empty = (items?.length ?? 0) === 0 && pending.length === 0

  // <audio> 는 줄이 있든 없든 같은 자리(둘째 자식)에 둔다 — 줄이 생기고 사라져도 요소가 새로 만들어지지 않게(재생 상태 보존).
  return (
    <>
      {empty && !hadRecordings ? null : (
        // 녹음을 다 지운 뒤에는 제목·여백 없이 회의록 상태만 남는다.
        <section aria-labelledby={empty ? undefined : `wiki-recordings-${pageId}`} className={empty ? undefined : 'mb-4'} data-testid="wiki-recordings">
          <div className={cn('flex flex-wrap items-center gap-2', empty ? 'justify-end' : 'mb-2 justify-between')}>
            {!empty && (
              <h2 id={`wiki-recordings-${pageId}`} className="text-sm font-medium">
                녹음
              </h2>
            )}
            {/* 녹음이 있어야 회의록을 쓴다 — 노트를 옮기면 key 로 다시 만들어 결과 막대의 기억을 지운다(WP-3234). */}
            {items != null && hadRecordings && (
              <MinutesButton
                key={pageId}
                pageId={pageId}
                recordings={items}
                usable={list.data?.usable ?? false}
                canEdit={canEdit}
                blocked={minutesBlocked}
                barSlot={barSlot}
              />
            )}
          </div>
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
                onToggleTranscript={(open) => {
                  setOpenIds((s) => {
                    const next = new Set(s)
                    if (open) next.add(r.id)
                    else next.delete(r.id)
                    return next
                  })
                  // 접으면 가리킨 자리를 잊는다 — 다시 펼쳤을 때 옛 자리로 끌려가지 않게.
                  if (!open) setFocus((f) => (f?.id === r.id ? null : f))
                }}
                focus={focus?.id === r.id ? focus : null}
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
