// 녹음 한 줄(WP-3232) — ▶ 날짜 ━━━ 길이 [전문] ···. 좁은 화면(sm 미만)은 첫 줄 재생·날짜, 둘째 줄 막대·길이·전문·메뉴.
import { Loader2, Pause, Play } from 'lucide-react'
import { useState } from 'react'

import { wikiRecordingApi } from '@/api/wikiRecording'
import { Button } from '@/components/ui/button'
import { DeleteConfirmDialog } from '@/components/ui/delete-confirm-dialog'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { useDeleteRecording, useRetryRecording, useUpdateStartedAt } from '@/hooks/queries/useWikiRecordings'
import { useSaveSession } from '@/hooks/useSaveSession'
import { useSingleLineEnter } from '@/hooks/useSingleLineEnter'
import { handleApiError } from '@/lib/api-error'
import { busyPrimaryProps, lockedFieldProps } from '@/lib/busyControl'
import { formatPlaybackTime, formatRecordingDate, fromDatetimeLocalValue, toDatetimeLocalValue } from '@/lib/recordingTime'
import { cn } from '@/lib/utils'
import { cancelRecordingUpload } from '@/lib/wikiRecordingUpload'
import type { Recording } from '@/types/wikiRecording'

import type { FocusPosition } from './currentLine'
import { RecordingMenu } from './RecordingMenu'
import { recordingHasAudio, recordingRowState, recordingStateLabel } from './recordingStatus'
import { RecordingTranscript } from './RecordingTranscript'
import type { RecordingPlayer } from './useRecordingPlayer'

interface Props {
  pageId: number
  recording: Recording
  canEdit: boolean
  /** 이 브라우저가 올리는 중이면 퍼센트, 아니면 null. */
  uploadPercent: number | null
  player: RecordingPlayer
  transcriptOpen: boolean
  onToggleTranscript: (open: boolean) => void
  /** 소리 없는 녹음에서 가리킨 자리(밀리초) — seq 는 부를 때마다 는다. */
  focus: (FocusPosition & { seq: number }) | null
  /** 올리기 취소 뒤 목록을 다시 받게 알린다. */
  onCancelled: () => void
}

/** 소리를 내려받는다 — 다운로드용 봉인 주소(서버가 감사 1건)를 받아 <a download> 로 연다. */
async function downloadAudio(id: number): Promise<void> {
  try {
    const { url } = (await wikiRecordingApi.playbackUrl(id, true)).data
    const a = document.createElement('a')
    a.href = url
    a.download = ''
    document.body.appendChild(a)
    a.click()
    a.remove()
  } catch (err) {
    handleApiError(err, '소리를 내려받지 못했습니다')
  }
}

export function RecordingRow({
  pageId,
  recording: r,
  canEdit,
  uploadPercent,
  player,
  transcriptOpen,
  onToggleTranscript,
  focus,
  onCancelled,
}: Props) {
  const [dialog, setDialog] = useState<'delete' | 'time' | null>(null)
  const del = useDeleteRecording(pageId)
  const retry = useRetryRecording(pageId)
  const state = recordingRowState(r, uploadPercent, canEdit)
  // 보기 권한은 「다시 시도」 를 못 하므로(상태 판정이 canRetry 를 끈다) 안내도 「변환 실패」 로만 보인다.
  const label = recordingStateLabel(state)
  const hasAudio = recordingHasAudio(state)
  const hasTranscript = state.kind === 'ready' || (state.kind === 'expired' && r.utteranceCount > 0)
  const active = player.state.id === r.id
  // 소리 주소를 받는 중에도 「일시 정지」여야 그 재생 요청을 멈출 수 있다(WP-3369).
  const playing = active && (player.state.playing || player.state.loading)
  const duration = r.durationMs ?? 0
  // 화면이 가리키지 않는 줄이라도 남겨 둔 고른 자리가 있으면 막대에 보인다(WP-3377).
  const keptMs = player.state.kept?.id === r.id ? player.state.kept.positionMs : 0
  // 다시 변환·삭제가 받아들여지면 이 녹음의 재생을 멈춘다(목록이 새로 오기 전에도 소리가 이어지지 않게).
  const pauseIfActive = () => {
    if (player.state.id === r.id) player.pause()
  }

  return (
    <li className="rounded-md border bg-card" data-testid={`recording-row-${r.id}`}>
      <div className="flex flex-col gap-1 px-3 py-2 sm:flex-row sm:items-center sm:gap-2">
        <div className="flex items-center gap-2">
          {hasAudio ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-7"
              aria-label={playing ? '일시 정지' : '재생'}
              onClick={() => (playing ? player.pause() : player.play(r.id))}
            >
              {playing ? <Pause className="size-4" aria-hidden="true" /> : <Play className="size-4" aria-hidden="true" />}
            </Button>
          ) : (
            <span className="size-7 shrink-0" aria-hidden="true" />
          )}
          <span className="text-sm">{formatRecordingDate(r.startedAt)}</span>
          {label != null &&
            (state.kind === 'failed' && state.canRetry ? (
              <button type="button" className="text-xs text-destructive underline" disabled={retry.isPending} onClick={() => retry.mutate(r.id, { onSuccess: pauseIfActive })}>
                {label}
              </button>
            ) : (
              <span className={cn('text-xs', state.kind === 'failed' ? 'text-destructive' : 'text-muted-foreground')}>{label}</span>
            ))}
        </div>
        <div className="flex flex-1 items-center gap-2">
          {hasAudio && duration > 0 ? (
            <input
              type="range"
              aria-label="재생 위치"
              className="h-1 min-w-0 flex-1 accent-primary"
              min={0}
              max={duration}
              step={1000}
              value={Math.min(active ? player.state.positionMs : keptMs, duration)}
              onChange={(e) => (active ? player.seek(Number(e.target.value)) : player.play(r.id, Number(e.target.value)))}
            />
          ) : (
            <span className="flex-1" />
          )}
          {r.durationMs != null && <span className="text-xs tabular-nums text-muted-foreground">{formatPlaybackTime(r.durationMs)}</span>}
          {/* 이 브라우저가 올리는 줄에만 — 다른 편집자의 올리는 중 줄은 취소할 수단이 없다. */}
          {state.kind === 'uploading' && canEdit && uploadPercent != null && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                cancelRecordingUpload(r.id).then(onCancelled, (err) => handleApiError(err, '올리기를 취소하지 못했습니다'))
              }}
            >
              올리기 취소
            </Button>
          )}
          {hasTranscript && (
            <Button type="button" variant="ghost" size="sm" aria-expanded={transcriptOpen} onClick={() => onToggleTranscript(!transcriptOpen)}>
              전문
            </Button>
          )}
          {(state.kind === 'converting' || retry.isPending) && <Loader2 className="size-3.5 animate-spin text-muted-foreground" aria-hidden="true" />}
          <RecordingMenu
            state={state}
            canEdit={canEdit}
            hasAudio={hasAudio}
            audioExpiresAt={r.audioDeletedAt ? null : r.audioExpiresAt}
            hasTranscript={hasTranscript}
            diarized={r.diarized}
            onEditTime={() => setDialog('time')}
            onOpenTranscript={() => onToggleTranscript(true)}
            onReconvert={() => retry.mutate(r.id, { onSuccess: pauseIfActive })}
            onDownload={() => void downloadAudio(r.id)}
            onDelete={() => setDialog('delete')}
          />
        </div>
      </div>
      {transcriptOpen && hasTranscript && (
        <RecordingTranscript pageId={pageId} recording={r} canEdit={canEdit} hasAudio={hasAudio} player={player} focus={focus} />
      )}
      <DeleteConfirmDialog
        entityName="녹음"
        itemName={formatRecordingDate(r.startedAt)}
        open={dialog === 'delete'}
        onOpenChange={(o) => !o && setDialog(null)}
        onConfirm={() => del.mutate(r.id, { onSuccess: pauseIfActive })}
        description="전문·화자·소리가 모두 지워지고 되돌릴 수 없습니다."
      />
      {dialog === 'time' && <StartedAtDialog pageId={pageId} recording={r} onClose={() => setDialog(null)} />}
    </li>
  )
}

/** 녹음 시작 시각 고치기 창 — 로컬 시각을 받아 ISO 로 보낸다. */
function StartedAtDialog({ pageId, recording, onClose }: { pageId: number; recording: Recording; onClose: () => void }) {
  const [value, setValue] = useState(toDatetimeLocalValue(recording.startedAt))
  const update = useUpdateStartedAt(pageId)
  const iso = fromDatetimeLocalValue(value)
  // 시각 칸 Enter 제출 — 자동 반복 Enter 를 거른다(WP-3427).
  const enterKey = useSingleLineEnter()
  // 저장 회차(WP-3427) — 저장을 한 번만 시작한다. 닫으면 이 창이 언마운트되어 아래 mutate 콜백이 불리지 않으므로 늦은 닫기는 없다.
  const { saving, begin } = useSaveSession()
  // 「저장」 단추와 Enter 가 함께 쓰는 저장 — 단추의 비활성 조건을 여기서도 본다(WP-3427).
  const save = () => {
    if (iso == null) return
    const attempt = begin()
    if (!attempt) return
    update.mutate(
      { id: recording.id, startedAt: iso },
      {
        onSuccess: onClose,
        onError: attempt.release,
      },
    )
  }
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>시각 고치기</DialogTitle>
          <DialogDescription>녹음을 시작한 시각을 바로잡습니다.</DialogDescription>
        </DialogHeader>
        <Input
          type="datetime-local"
          aria-label="녹음 시작 시각"
          value={value}
          {...lockedFieldProps(saving)}
          onChange={(e) => setValue(e.target.value)}
          onCompositionEnd={enterKey.onCompositionEnd}
          onKeyDown={(e) => enterKey.handleEnter(e, save)}
        />
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            취소
          </Button>
          <Button type="button" disabled={iso == null} {...busyPrimaryProps(saving)} onClick={save}>
            저장
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
