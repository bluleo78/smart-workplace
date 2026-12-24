// 녹음 전문(WP-3232) — 한 줄 = 시각·화자·말. 시각을 누르면 그 자리부터 재생하고, 편집자는 화자 칸을 눌러 이름을 붙인다.
// 끝까지 스크롤하면 마지막 순번부터 이어 받는다(전문은 몇 천 줄이 될 수 있다).
import { memo, useCallback, useEffect, useMemo, useState } from 'react'

import { LoadMoreFooter } from '@/components/ui/load-more-footer'
import { useRecordingUtterances, useRenameSpeaker } from '@/hooks/queries/useWikiRecordings'
import { formatPlaybackTime } from '@/lib/recordingTime'
import { revealInScrollY } from '@/lib/revealInScrollY'
import { cn } from '@/lib/utils'
import type { Recording, Utterance } from '@/types/wikiRecording'

import { findCurrentLine, findFocusLine, type FocusPosition } from './currentLine'
import { RecordingSpeakerEditor } from './RecordingSpeakerEditor'
import type { RecordingPlayer } from './useRecordingPlayer'

interface Props {
  pageId: number
  recording: Recording
  canEdit: boolean
  /** 소리가 있으면 시각이 재생 단추가 되고, 없으면(만료) 글자로만 보인다. */
  hasAudio: boolean
  player: RecordingPlayer
  /** 재생 중이 아닐 때 강조할 자리(밀리초) — 소리 없는 녹음에서 가리킨 자리. seq 가 바뀌면 같은 자리라도 다시 그 줄로 간다. */
  focus: (FocusPosition & { seq: number }) | null
}

interface LineProps {
  u: Utterance
  /** 지금 재생 자리가 이 줄인가 — 바뀐 두 줄만 다시 그리게 불리언으로 받는다. */
  isCurrent: boolean
  hasAudio: boolean
  canEdit: boolean
  /** 화자 칸을 보일 녹음인가(화자 구분됨). */
  diarized: boolean
  /** 화자 보이는 이름(없으면 null). */
  speaker: string | null
  onPlay: (startMs: number) => void
  onEditSpeaker: (no: number) => void
}

/** 전문 한 줄 — memo 로 감싸 재생 위치가 움직여도 강조가 바뀐 줄만 다시 그린다. */
const TranscriptLine = memo(function TranscriptLine({ u, isCurrent, hasAudio, canEdit, diarized, speaker, onPlay, onEditSpeaker }: LineProps) {
  return (
    <li aria-current={isCurrent ? 'true' : undefined} className={cn('flex gap-2 rounded px-1 py-0.5 text-sm', isCurrent && 'bg-accent')}>
      {hasAudio ? (
        <button type="button" className="w-12 shrink-0 text-left text-xs tabular-nums text-primary hover:underline" onClick={() => onPlay(u.startMs)}>
          {formatPlaybackTime(u.startMs)}
        </button>
      ) : (
        <span className="w-12 shrink-0 text-xs tabular-nums text-muted-foreground">{formatPlaybackTime(u.startMs)}</span>
      )}
      {diarized &&
        u.speakerNo != null &&
        speaker != null &&
        (canEdit ? (
          <button
            type="button"
            className="max-w-24 shrink-0 truncate text-left text-xs font-medium hover:underline"
            onClick={() => onEditSpeaker(u.speakerNo as number)}
          >
            {speaker}
          </button>
        ) : (
          <span className="max-w-24 shrink-0 truncate text-xs font-medium">{speaker}</span>
        ))}
      <span className="min-w-0 flex-1 break-words">{u.text}</span>
    </li>
  )
})

/** 전문 목록. 열린 동안만 마운트되어 그때 처음 받는다. */
export function RecordingTranscript({ pageId, recording, canEdit, hasAudio, player, focus }: Props) {
  const q = useRecordingUtterances(pageId, recording.id, true)
  const rename = useRenameSpeaker(pageId)
  // LoadMoreFooter 가 이 스크롤 칸 안에서 끝을 감시하도록 칸 요소를 root 로 넘긴다.
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null)
  const [editingNo, setEditingNo] = useState<number | null>(null)
  const lines = useMemo(() => q.data?.pages.flatMap((p) => p.items) ?? [], [q.data])
  // 소리가 지워진 녹음은 재생기에 옛 자리가 남아 있어도 가리킨 자리를 본다.
  const following = hasAudio && player.state.id === recording.id
  const cur = following ? player.state.positionMs : null
  const focusSeq = focus?.seq
  const { hasNextPage, isFetching, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = q
  // 가리킨 자리는 초로 내림한 시각일 수 있어 재생 따라가기와 다른 규칙으로 고른다.
  const focused = !following && focus ? findFocusLine(lines, focus, hasNextPage) : null
  const currentSeq = focused ? focused.line?.seq : findCurrentLine(lines, cur)?.seq
  // 화자 번호 → 보이는 이름(이름이 없으면 「화자 N」) — 줄마다 speakers 를 뒤지지 않게 한 번만 만든다.
  const speakerLabels = useMemo(() => new Map(recording.speakers.map((sp) => [sp.no, sp.name || `화자 ${sp.no}`])), [recording.speakers])
  const labelOf = (no: number) => speakerLabels.get(no) ?? `화자 ${no}`
  const recordingId = recording.id
  const play = player.play
  const onPlay = useCallback((ms: number) => play(recordingId, ms), [play, recordingId])

  // 재생 자리가 받은 마지막 줄 뒤거나 가리킨 자리의 줄이 뒤쪽에 있을 수 있으면 이어 받는다. 실패하면 멈춘다(아래 「다시 시도」 로만 잇는다).
  const lastEndMs = lines.at(-1)?.endMs
  const needMore = focused ? focused.needMore : cur != null && lastEndMs != null && cur >= lastEndMs
  useEffect(() => {
    if (!needMore) return
    // 다시 받는 중(isFetching)에는 기다린다 — 끝나면 이 효과가 다시 돈다.
    if (!hasNextPage || isFetching || isFetchingNextPage || isFetchNextPageError) return
    void fetchNextPage()
  // lines.length — 한 쪽을 더 받고도 더 필요하면 다시 돈다.
  }, [needMore, lines.length, hasNextPage, isFetching, isFetchingNextPage, isFetchNextPageError, fetchNextPage])

  // 강조한 줄이 보이게 스크롤. 재생을 따라갈 때는 전문 칸만 움직인다 — 바깥(본문)까지 움직이면 읽던 자리에서 끌려간다.
  // 가리켜 연 자리는 바깥까지 움직여 보여 준다.
  useEffect(() => {
    if (currentSeq == null || !scroller) return
    const line = scroller.querySelector('[aria-current="true"]')
    if (!line) return
    if (following) revealInScrollY(scroller, line)
    else line.scrollIntoView?.({ block: 'nearest' })
  }, [currentSeq, focusSeq, following, scroller])

  return (
    <div ref={setScroller} className="max-h-[50vh] overflow-y-auto border-t px-3 py-2" data-testid={`recording-transcript-${recording.id}`}>
      {q.isPending ? (
        <p className="py-2 text-xs text-muted-foreground">불러오는 중…</p>
      ) : q.isError && lines.length === 0 ? (
        <p className="py-2 text-xs text-destructive">전문을 불러오지 못했습니다</p>
      ) : (
        <ul className="space-y-1.5">
          {lines.map((u) => (
            <TranscriptLine
              key={u.seq}
              u={u}
              isCurrent={u.seq === currentSeq}
              hasAudio={hasAudio}
              canEdit={canEdit}
              diarized={recording.diarized}
              speaker={u.speakerNo != null ? labelOf(u.speakerNo) : null}
              onPlay={onPlay}
              onEditSpeaker={setEditingNo}
            />
          ))}
        </ul>
      )}
      <LoadMoreFooter query={q} root={scroller} />
      <RecordingSpeakerEditor
        open={editingNo != null}
        initialName={editingNo == null ? '' : labelOf(editingNo)}
        pending={rename.isPending}
        onClose={() => setEditingNo(null)}
        onSave={(v) => {
          if (editingNo == null) return
          rename.mutate({ id: recording.id, no: editingNo, ...v }, { onSuccess: () => setEditingNo(null) })
        }}
      />
    </div>
  )
}
